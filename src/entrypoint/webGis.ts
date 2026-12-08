export type GisBounds = [west: number, south: number, east: number, north: number];

type Poi = { id: string; name: string; lon: number; lat: number; category: string; type: string; tag: string };
type PoiResult = { items: Poi[]; source: string; truncated: boolean };
export type GisPilot = { extent: GisBounds; extractedAt: string; poi: Poi[] };
type OsmElement = { id?: unknown; type?: unknown; lon?: unknown; lat?: unknown; center?: { lon?: unknown; lat?: unknown }; tags?: Record<string, unknown> };

const OVERPASS = "https://overpass.private.coffee/api/interpreter";
const SOURCED_BY = "OpenStreetMap / Overpass";
const POI_LIMIT = 250;
const WEB_MERCATOR_LATITUDE = 85.051129;
const POI_TAGS = {
  historic: "历史遗产", tourism: "旅游", amenity: "公共设施",
  shop: "商业", leisure: "休闲", public_transport: "公共交通",
} as const;

export class GisPoiError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function parseGisBounds(raw: string | null): GisBounds {
  const fields = raw?.split(",") ?? [];
  if (fields.length !== 4 || fields.some(value => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))) {
    throw new GisPoiError("请在地图上框选一块要查询的区域。");
  }
  const [west, south, east, north] = fields.map(Number);
  if (!fields.every((value) => Number.isFinite(Number(value))) || west < -180 || east > 180 ||
      south < -WEB_MERCATOR_LATITUDE || north > WEB_MERCATOR_LATITUDE || east <= west || north <= south) {
    throw new GisPoiError("查询范围的经纬度不正确。");
  }
  const width = (east - west) * 111.32 * Math.cos((south + north) * Math.PI / 360);
  const height = (north - south) * 111.32;
  if (width * height > 6 || width > 5 || height > 5) {
    throw new GisPoiError("请缩小框选范围。一次查询最多覆盖 6 平方公里，单边不超过 5 公里。");
  }
  return [west, south, east, north];
}

function label(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 160) : "";
}

export function overpassPoiResult(raw: unknown, bounds: GisBounds, limit = POI_LIMIT): PoiResult {
  const input = raw as { elements?: OsmElement[]; remark?: unknown } | null;
  if (!Array.isArray(input?.elements) || input.remark) throw new GisPoiError("POI 数据源未能完成查询。请缩小框选范围后重试。", 502);
  const [west, south, east, north] = bounds;
  const items = new Map<string, Poi>();
  for (const element of input.elements) {
    const { id, type, tags } = element ?? {};
    const lon = element?.lon ?? element?.center?.lon, lat = element?.lat ?? element?.center?.lat;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || (type !== "node" && type !== "way" && type !== "relation") ||
        typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat) ||
        lon < west || lon > east || lat < south || lat > north || !tags) continue;
    const key = (Object.keys(POI_TAGS) as Array<keyof typeof POI_TAGS>).find(name => label(tags[name]));
    if (!key) continue;
    const tag = label(tags[key]), category = POI_TAGS[key];
    const poiId = `${type}/${id}`;
    items.set(poiId, { id: poiId, name: label(tags["name:zh"]) || label(tags.name) || label(tags.brand) || `未命名${category}`, lon, lat, category, type, tag });
  }
  return {
    items: Array.from(items.values()).slice(0, limit),
    source: SOURCED_BY,
    truncated: input.elements.length > limit || items.size > limit,
  };
}

export function pilotPoiResult(pilot: GisPilot, bounds: GisBounds): PoiResult | undefined {
  const [west, south, east, north] = bounds;
  if (!Array.isArray(pilot.extent) || !Array.isArray(pilot.poi) || west < pilot.extent[0] ||
      south < pilot.extent[1] || east > pilot.extent[2] || north > pilot.extent[3]) return;
  const items = pilot.poi.filter(({ lon, lat }) => lon >= west && lon <= east && lat >= south && lat <= north);
  return {
    items: items.slice(0, POI_LIMIT),
    source: `OpenStreetMap · 什刹海离线节点快照（${pilot.extractedAt}）`,
    truncated: items.length > POI_LIMIT,
  };
}

export function createGisPoiService(request = fetch, loadPilot?: () => Promise<GisPilot>) {
  const cache = new Map<string, { expiry: number; result: PoiResult }>();
  return async (bounds: GisBounds, signal?: AbortSignal): Promise<PoiResult> => {
    signal?.throwIfAborted();
    const [west, south, east, north] = bounds;
    const bbox = [south, west, north, east].map(value => value.toFixed(6)).join(",");
    const cached = cache.get(bbox);
    if (cached && cached.expiry > Date.now()) return cached.result;

    const tagPattern = Object.keys(POI_TAGS).join("|");
    const query = `[out:json][timeout:9];nwr[~"^(${tagPattern})$"~"."](${bbox});out center ${POI_LIMIT + 1};`;
    const url = new URL(OVERPASS);
    url.searchParams.set("data", query);
    const timeout = AbortSignal.timeout(13_000);
    let result: PoiResult;
    let ttl = 5 * 60_000;
    try {
      const response = await request(url, {
        headers: { Accept: "application/json", "User-Agent": "CCAGENT GIS (https://github.com/lvye1989/ccagent)" },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (response.status === 429 || response.status === 504) {
        throw new GisPoiError("OpenStreetMap POI 服务繁忙，请稍后重试或缩小框选范围。", 503);
      }
      if (!response.ok) throw new GisPoiError("OpenStreetMap POI 服务暂时不可用，请稍后重试。", 502);
      result = overpassPoiResult(await response.json(), bounds);
    } catch (error) {
      signal?.throwIfAborted();
      const pilot = await loadPilot?.().catch(() => undefined);
      signal?.throwIfAborted();
      const fallback = pilot && pilotPoiResult(pilot, bounds);
      if (!fallback) {
        if (error instanceof GisPoiError) throw error;
        throw new GisPoiError(timeout.aborted ? "POI 查询超时，请缩小框选范围后重试。" : "无法连接 OpenStreetMap POI 服务。", 502);
      }
      result = fallback;
      ttl = 30_000;
    }
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    cache.set(bbox, { result, expiry: Date.now() + ttl });
    return result;
  };
}
