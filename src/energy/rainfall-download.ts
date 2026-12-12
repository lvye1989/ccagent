import { EnergyError } from "./energy-error.js";
import { downloadMirrorEarthRainfall } from "./rainfall-mirror-earth.js";
import {
  exactRainfallLocality, fetchRainfallJson, matchesRainfallLocality, normalRainfallLocality,
  rainfallLocalityAmbiguous, rainfallLocalityUnavailable, stripRainfallAdminSuffix,
  type RainfallLocality, type RainfallPoint,
} from "./rainfall-provider-utils.js";

const wikidataApi = "https://www.wikidata.org/w/api.php";
const nasaDailyApi = "https://power.larc.nasa.gov/api/temporal/daily/point";
const dayMs = 86_400_000;
const administrativeType = /(?:直辖市|地级市|地级行政区|县级市|市辖区|自治县|自治州|自治旗|县级行政管理区|县级行政区|下辖的县|辖县|省辖县)/u;
// Common current Chinese administrative entities, including districts and municipalities.
const administrativeInstances = new Set([
  "Q748149", "Q1070990", "Q1065118", "Q1208802", "Q1066538", "Q106342591",
  "Q1289426", "Q1336099", "Q806869", "Q834614", "Q288653", "Q4259749", "Q2301018", "Q113414331",
]);
const country = "Q148";
const entityId = /^Q[1-9]\d{0,11}$/u;
const userAgent = "CCAGENT-Rainfall/1.0 (https://github.com/lvye1989/ccagent)";
const primaryTimeLimitMs = 24_000;
const backupTimeLimitMs = 60_000;
export const RAINFALL_DOWNLOAD_TIMEOUT_MS = 90_000;

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function endpoint(origin: string, parameters: Record<string, string>) {
  const url = new URL(origin);
  url.search = new URLSearchParams(parameters).toString();
  return url;
}

async function fetchObject(fetcher: typeof fetch, url: URL, signal: AbortSignal, service: string, maxBytes: number) {
  return fetchRainfallJson(fetcher, url, signal, {
    service, maxBytes, timeoutMs: 16_000, headers: { "User-Agent": userAgent },
  });
}

function claimValues(claims: JsonObject, property: string) {
  const rows = claims[property];
  if (!Array.isArray(rows)) return [];
  const statements = rows.map(object).filter(row => row && row.rank !== "deprecated" &&
    !(Array.isArray(object(row.qualifiers)?.P582)));
  const preferred = statements.filter(row => row?.rank === "preferred");
  return (preferred.length ? preferred : statements).map(row => object(object(row?.mainsnak)?.datavalue)?.value);
}

function administrativeParents(claims: JsonObject) {
  return claimValues(claims, "P131").flatMap(value => {
    const id = object(value)?.id;
    return typeof id === "string" && entityId.test(id) && id !== country ? [id] : [];
  });
}

type AdministrativeNames = { names: unknown[]; parents: string[] };
type PlaceCandidate = RainfallPoint & { description: string; parents: string[] };
const administrativeDepth = 3;

function matchesAdministrativeChain(parents: string[], expected: readonly string[], graph: ReadonlyMap<string, AdministrativeNames>, depth = 0): boolean {
  if (!expected.length) return true;
  if (depth >= administrativeDepth) return false;
  return parents.some(id => {
    const place = graph.get(id);
    if (!place) return false;
    const found = place.names.some(name => matchesRainfallLocality(name, expected.at(-1)!));
    return matchesAdministrativeChain(place.parents, found ? expected.slice(0, -1) : expected, graph, depth + 1);
  });
}

async function qualifyInteractivePlaces(places: PlaceCandidate[], qualifiers: string[], fetcher: typeof fetch, signal: AbortSignal) {
  if (!qualifiers.length) return places;
  const explicitlyDescribed = (place: PlaceCandidate) => qualifiers.every(part => place.description.includes(normalRainfallLocality(part)));
  const graph = new Map<string, AdministrativeNames>();
  const unchecked = places.filter(place => !explicitlyDescribed(place));
  let frontier = unchecked.flatMap(place => place.parents);
  for (let depth = 0; depth < administrativeDepth; depth++) {
    const ids = [...new Set(frontier)].filter(id => !graph.has(id));
    if (!ids.length) break;
    if (ids.length > 50) throw rainfallLocalityAmbiguous();
    const response = await fetchObject(fetcher, endpoint(wikidataApi, {
      action: "wbgetentities", ids: ids.join("|"), props: "claims|labels|aliases", format: "json",
      languages: "zh|zh-cn|zh-hans", languagefallback: "",
    }), signal, "Wikidata 上级行政区", 4 * 1024 * 1024);
    const entities = object(response.entities);
    frontier = [];
    for (const id of ids) {
      const entity = object(entities?.[id]);
      const names = [...Object.values(object(entity?.labels) ?? {}),
        ...Object.values(object(entity?.aliases) ?? {}).flatMap(items => Array.isArray(items) ? items : [])]
        .map(entry => object(entry)?.value);
      const parents = administrativeParents(object(entity?.claims) ?? {});
      graph.set(id, { names, parents });
      frontier.push(...parents);
    }
    if (unchecked.every(place => matchesAdministrativeChain(place.parents, qualifiers, graph))) break;
  }
  return places.filter(place => explicitlyDescribed(place) || matchesAdministrativeChain(place.parents, qualifiers, graph));
}

export async function resolvePlace(locality: RainfallLocality, fetcher: typeof fetch, signal: AbortSignal,
  { interactive = false }: { interactive?: boolean } = {}): Promise<RainfallPoint> {
  const { name, qualifiers } = locality;
  // MediaWiki's maxlag admission control is intended for automated background jobs.
  const maxlag: Record<string, string> = interactive ? {} : { maxlag: "5" };
  const search = await fetchObject(fetcher, endpoint(wikidataApi, {
    action: "wbsearchentities", type: "item", format: "json", language: "zh-cn", uselang: "zh-cn",
    limit: "35", search: name, ...maxlag,
  }), signal, "Wikidata 地点检索", 768 * 1024);
  const results = Array.isArray(search.search) ? search.search : [];
  const candidates = results.flatMap(value => {
    const row = object(value);
    if (!row || typeof row.id !== "string" || !entityId.test(row.id) || typeof row.label !== "string") return [];
    const aliases = Array.isArray(row.aliases) ? row.aliases : [];
    if (![row.label, object(row.match)?.text, ...aliases].some(alias => matchesRainfallLocality(alias, name))) return [];
    const description = normalRainfallLocality(row.description);
    if (!interactive && qualifiers.some(part => !description.includes(stripRainfallAdminSuffix(part)))) return [];
    return [{ id: row.id, name: row.label, description }];
  });
  if (!candidates.length) throw rainfallLocalityUnavailable();
  if (candidates.length > 12) throw rainfallLocalityAmbiguous();
  const details = await fetchObject(fetcher, endpoint(wikidataApi, {
    action: "wbgetentities", ids: [...new Set(candidates.map(row => row.id))].join("|"), props: "claims", format: "json", ...maxlag,
  }), signal, "Wikidata 地点坐标", 4 * 1024 * 1024);
  const entities = object(details.entities);
  const places: PlaceCandidate[] = candidates.flatMap(candidate => {
    const claims = object(object(entities?.[candidate.id])?.claims);
    if (!claims || claimValues(claims, "P576").length || !claimValues(claims, "P17").some(value => object(value)?.id === country)) return [];
    const isAdministrative = administrativeType.test(candidate.description) || claimValues(claims, "P31")
      .some(value => administrativeInstances.has(String(object(value)?.id ?? "")));
    if (!isAdministrative) return [];
    const coordinates = claimValues(claims, "P625").flatMap(value => {
      const position = object(value);
      if (!position || (typeof position.globe === "string" && !/\/Q2$/u.test(position.globe))) return [];
      const { latitude, longitude } = position;
      if (typeof latitude !== "number" || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
        typeof longitude !== "number" || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return [];
      return [{ latitude, longitude }];
    });
    if (coordinates.length !== 1) return [];
    return [{ ...candidate, ...coordinates[0]!, parents: interactive ? administrativeParents(claims) : [] }];
  });
  const qualified = interactive ? await qualifyInteractivePlaces(places, qualifiers, fetcher, signal) : places;
  const unique = [...new Map(qualified.map(place => [place.id, place])).values()];
  if (!unique.length) throw rainfallLocalityUnavailable();
  if (unique.length > 1) throw rainfallLocalityAmbiguous();
  const { id, name: label, latitude, longitude } = unique[0]!;
  return { id, name: label, latitude, longitude };
}

function rainfallCsv(data: JsonObject, firstYear: number, lastYear: number) {
  const observations = object(object(object(data.properties)?.parameter)?.PRECTOTCORR);
  const unit = object(object(data.parameters)?.PRECTOTCORR)?.units;
  const timeStandard = object(data.header)?.time_standard;
  const makeInvalid = () => new EnergyError("NASA POWER 返回的降水单位、日序列或数据范围无法核验，请上传可核对的逐日降水 CSV。", 502,
    "ENERGY_RAINFALL_DATA");
  if (!observations || unit !== "mm/day" || timeStandard !== "LST") throw makeInvalid();
  const start = Date.UTC(firstYear, 0, 1);
  const stop = Date.UTC(lastYear + 1, 0, 1);
  if (Object.keys(observations).length !== (stop - start) / dayMs) throw makeInvalid();
  const rows = ["date,mm"];
  let total = 0;
  for (let day = start; day < stop; day += dayMs) {
    const date = new Date(day).toISOString().slice(0, 10);
    const amount = observations[date.replaceAll("-", "")];
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) throw makeInvalid();
    total += amount;
    if (!Number.isFinite(total)) throw makeInvalid();
    rows.push(`${date},${amount}`);
  }
  return rows.join("\n");
}

async function downloadNasaRainfall(locality: string, terms: RainfallLocality, place: RainfallPoint, signal: AbortSignal,
  fetcher: typeof fetch, now: Date) {
  const lastYear = now.getUTCFullYear() - 1;
  const firstYear = lastYear - 9;
  const latitude = place.latitude.toFixed(5);
  const longitude = place.longitude.toFixed(5);
  const source = endpoint(nasaDailyApi, {
    parameters: "PRECTOTCORR", community: "SB", latitude, longitude,
    start: `${firstYear}0101`, end: `${lastYear}1231`, format: "JSON", "time-standard": "LST",
  });
  const payload = await fetchObject(fetcher, source, signal, "NASA POWER 降水下载", 768 * 1024);
  const version = object(object(payload.header)?.api)?.version;
  const edition = typeof version === "string" && /^v?\d+(?:\.\d+){1,3}$/u.test(version) ? ` ${version}` : "";
  const city = [...terms.qualifiers, place.name].join("");
  return {
    city,
    aliases: normalRainfallLocality(city) === normalRainfallLocality(locality) ? [] : [locality.trim()],
    location: `${city}代表点（Wikidata ${place.id}，${latitude}° N，${longitude}° E）`,
    label: `NASA POWER PRECTOTCORR 校正逐日降水（网格再分析，地方太阳时）${edition}`,
    sourceUrl: source.toString(),
    csv: rainfallCsv(payload, firstYear, lastYear),
  };
}

/** The caller obtains consent and stores a complete series from a single provider. */
export async function downloadHistoricalRainfall(locality: string, signal: AbortSignal, fetcher: typeof fetch = fetch,
  now = new Date(), backupApiKey = process.env.MIRROR_EARTH_API_KEY ?? "") {
  signal.throwIfAborted();
  const terms = exactRainfallLocality(locality);
  const key = backupApiKey.trim();
  const primarySignal = key ? AbortSignal.any([signal, AbortSignal.timeout(primaryTimeLimitMs)]) : signal;
  let place: RainfallPoint | undefined;
  try {
    place = await resolvePlace(terms, fetcher, primarySignal);
    return await downloadNasaRainfall(locality, terms, place, primarySignal, fetcher, now);
  } catch (error) {
    signal.throwIfAborted();
    const canTryBackup = primarySignal.aborted || error instanceof EnergyError &&
      ["ENERGY_RAINFALL_PROVIDER", "ENERGY_RAINFALL_DATA", "ENERGY_RAINFALL_LOCALITY"].includes(error.code);
    if (!canTryBackup) throw error;
    if (!key) {
      if (!(error instanceof EnergyError) || error.code === "ENERGY_RAINFALL_LOCALITY") throw error;
      throw new EnergyError(`${error.message}部署者可设置 MIRROR_EARTH_API_KEY 启用国内备用下载。`, error.status, error.code);
    }
  }
  const backupSignal = AbortSignal.any([signal, AbortSignal.timeout(backupTimeLimitMs)]);
  try {
    return await downloadMirrorEarthRainfall(locality, backupSignal, fetcher, now, key, place);
  } catch (error) {
    signal.throwIfAborted();
    if (backupSignal.aborted) throw new EnergyError("国内备用降水服务响应超时，请稍后重试。", 504, "ENERGY_RAINFALL_PROVIDER");
    if (error instanceof EnergyError) throw error;
    throw new EnergyError("国内备用降水服务暂未返回可用记录。", 502, "ENERGY_RAINFALL_PROVIDER");
  }
}
