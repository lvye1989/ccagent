import { EnergyError } from "./energy-error.js";
import {
  exactRainfallLocality, matchesRainfallLocality, normalRainfallLocality,
  rainfallLocalityAmbiguous, rainfallLocalityUnavailable,
  type RainfallLocality, type RainfallPoint,
} from "./rainfall-provider-utils.js";

const geocodingApi = "https://api.mirror-earth.com/api/geo/v1/search";
const archiveApi = "https://api.mirror-earth.com/v1/archive";
const documentation = "https://mirror-earth.com/docs/open/get-started/4-history-api";
const timezone = "Asia/Shanghai";
const dayMs = 86_400_000;
const resultLimit = 50;

type JsonObject = Record<string, unknown>;
type AdministrativePoint = RainfallPoint & { city: string; identifier: string };

function object(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function endpoint(origin: string, parameters: Record<string, string>): URL {
  const url = new URL(origin);
  url.search = new URLSearchParams(parameters).toString();
  return url;
}

function validLatitude(value: unknown): value is number {
  return typeof value === "number" && value >= 17 && value <= 54;
}

function validLongitude(value: unknown): value is number {
  return typeof value === "number" && value >= 73 && value <= 135.1;
}

async function fetchJson(fetcher: typeof fetch, url: URL, signal: AbortSignal, service: string, apiKey?: string) {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKey) headers["X-API-Key"] = apiKey;
    const response = await fetcher(url, { signal: requestSignal, redirect: "error", headers });
    if (!response.ok || !response.body) throw new Error("Invalid HTTP response");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 512 * 1024) {
          await reader.cancel();
          throw new Error("Oversized response");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    requestSignal.throwIfAborted();
    const data = object(JSON.parse(Buffer.concat(chunks, size).toString("utf8")));
    if (!data || data.error) throw new Error("Invalid JSON response");
    return data;
  } catch {
    signal.throwIfAborted();
    // The upstream API requires a query parameter key, so avoid exposing URLs or upstream errors.
    throw new EnergyError(`镜像地球${service}暂未返回可用数据，请稍后重试或上传逐日降水 CSV。`, 502, "ENERGY_RAINFALL_PROVIDER");
  }
}

function qualifiersMatch(fullPath: string, name: string, qualifiers: string[]): boolean {
  if (!fullPath.endsWith(name)) return false;
  if (!qualifiers.length) return true;
  const parentPath = fullPath.slice(0, -name.length);
  if (!parentPath) return false;
  const parent = exactRainfallLocality(parentPath);
  const hierarchy = [...parent.qualifiers, parent.name];
  let matched = 0;
  for (const part of hierarchy) {
    const qualifier = qualifiers[matched];
    if (qualifier && matchesRainfallLocality(part, qualifier)) matched += 1;
  }
  return matched === qualifiers.length;
}

async function resolvePoint(locality: RainfallLocality, fetcher: typeof fetch, signal: AbortSignal, apiKey: string) {
  const url = endpoint(geocodingApi, {
    q: locality.name, scope: "cn", country: "CN", max_level: "3", limit: String(resultLimit), fallback: "none",
  });
  const data = await fetchJson(fetcher, url, signal, "地点检索", apiKey);
  if (!Array.isArray(data.items)) {
    throw new EnergyError("镜像地球地点检索暂未返回可用数据。", 502, "ENERGY_RAINFALL_PROVIDER");
  }
  if (data.items.length >= resultLimit) throw rainfallLocalityAmbiguous();
  const points = new Map<string, AdministrativePoint>();
  for (const item of data.items) {
    const row = object(item);
    if (!row || row.country_code !== "CN" || typeof row.admin_level !== "number" || ![1, 2, 3].includes(row.admin_level)) continue;
    const { canonical_code: canonicalCode, name_zh: name, full_path_zh: fullPath, lat, lon } = row;
    const code = canonicalCode ?? row.code;
    if (typeof code !== "string" || !/^(?!(?:71|81|82))\d{6}$/u.test(code)) continue;
    if (typeof name !== "string" || !matchesRainfallLocality(name, locality.name)) continue;
    if (typeof fullPath !== "string" || !/^[\p{Script=Han}·]{2,96}$/u.test(fullPath) || !validLatitude(lat) || !validLongitude(lon)) continue;
    const city = fullPath.replace(/^中国/u, "");
    if (!qualifiersMatch(city, name, locality.qualifiers)) continue;
    const previous = points.get(code);
    if (previous && (previous.city !== city || previous.latitude !== lat || previous.longitude !== lon)) throw rainfallLocalityAmbiguous();
    points.set(code, { id: code, name, city, latitude: lat, longitude: lon, identifier: `行政区划 ${code}` });
  }
  if (!points.size) throw rainfallLocalityUnavailable();
  if (points.size !== 1) throw rainfallLocalityAmbiguous();
  return [...points.values()][0]!;
}

function invalidData() {
  return new EnergyError("镜像地球 ERA5 返回的降水单位、时区、网格位置或逐日数据无法核验，请上传可核对的逐日降水 CSV。",
    502, "ENERGY_RAINFALL_DATA");
}

function parseYear(data: JsonObject, year: number, point: AdministrativePoint) {
  const daily = object(data.daily);
  const dates = daily?.time;
  const values = daily?.precipitation_sum;
  const units = object(data.daily_units);
  const start = Date.UTC(year, 0, 1);
  const length = (Date.UTC(year + 1, 0, 1) - start) / dayMs;
  const { latitude, longitude } = data;
  if (data.timezone !== timezone || (data.utc_offset_seconds !== undefined && data.utc_offset_seconds !== 28_800)
    || units?.precipitation_sum !== "mm" || !Array.isArray(dates) || dates.length !== length
    || !Array.isArray(values) || values.length !== length || !validLatitude(latitude) || !validLongitude(longitude)
    || Math.abs(latitude - point.latitude) > 0.5 || Math.abs(longitude - point.longitude) > 0.5) {
    throw invalidData();
  }
  let total = 0;
  const rows = values.map((amount: unknown, index) => {
    const date = new Date(start + index * dayMs).toISOString().slice(0, 10);
    if (dates[index] !== date || typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) throw invalidData();
    total += amount;
    if (!Number.isFinite(total)) throw invalidData();
    return `${date},${amount}`;
  });
  return { rows, latitude, longitude };
}

/** Fetch complete daily ERA5 years from a mainland weather provider. */
export async function downloadMirrorEarthRainfall(locality: string, signal: AbortSignal, fetcher: typeof fetch,
  now: Date, apiKey: string, place?: RainfallPoint) {
  signal.throwIfAborted();
  const terms = exactRainfallLocality(locality);
  const key = apiKey.trim();
  if (!key) throw new EnergyError("镜像地球备用降水下载尚未配置。", 502, "ENERGY_RAINFALL_PROVIDER");
  if (/香港|澳门|台湾/u.test([...terms.qualifiers, terms.name].join(""))) throw rainfallLocalityUnavailable();
  const point: AdministrativePoint = place && /^Q[1-9]\d{0,11}$/u.test(place.id)
    && matchesRainfallLocality(place.name, terms.name) && validLatitude(place.latitude) && validLongitude(place.longitude)
    ? { ...place, city: [...terms.qualifiers, place.name].join(""), identifier: `Wikidata ${place.id}` }
    : await resolvePoint(terms, fetcher, signal, key);

  const lastYear = now.getUTCFullYear() - 1;
  const firstYear = lastYear - 9;
  const latitude = point.latitude.toFixed(5);
  const longitude = point.longitude.toFixed(5);
  const stopOtherRequests = new AbortController();
  const downloadSignal = AbortSignal.any([signal, stopOtherRequests.signal]);
  const rows = ["date,mm"];
  let grid: { latitude: number; longitude: number } | undefined;
  try {
    // Request one year at a time per request and stay within the provider's entry-plan concurrency limit.
    for (let first = firstYear; first <= lastYear; first += 2) {
      const years = await Promise.all([first, first + 1].map(async year => {
        const url = endpoint(archiveApi, {
          latitude, longitude, start_date: `${year}-01-01`, end_date: `${year}-12-31`, models: "era5",
          daily: "precipitation_sum", precipitation_unit: "mm", timezone, apikey: key,
        });
        const data = await fetchJson(fetcher, url, downloadSignal, "逐日降水下载");
        return parseYear(data, year, point);
      }));
      for (const year of years) {
        grid ??= year;
        if (grid.latitude !== year.latitude || grid.longitude !== year.longitude) throw invalidData();
        rows.push(...year.rows);
      }
    }
  } finally {
    stopOtherRequests.abort();
  }
  signal.throwIfAborted();
  if (!grid) throw invalidData();
  const gridLocation = `${grid.latitude.toFixed(5)}° N，${grid.longitude.toFixed(5)}° E`;
  return {
    city: point.city,
    aliases: normalRainfallLocality(point.city) === normalRainfallLocality(locality) ? [] : [locality.trim()],
    location: `${point.city}代表点（${point.identifier}，${latitude}° N，${longitude}° E），ERA5 网格 ${gridLocation}`,
    label: "镜像地球 ERA5 网格再分析逐日降水总量（北京时间）",
    sourceUrl: documentation,
    csv: rows.join("\n"),
  };
}
