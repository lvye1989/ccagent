import { EnergyError } from "./energy-error.js";
import { getRetryDelay, sleep } from "../services/api/withRetry.js";

const adminSuffix = /(?:特别行政区|自治区|自治州|自治县|自治旗|新区|地区|林区|特区|[省市区县盟旗])$/u;

export type RainfallLocality = { name: string; qualifiers: string[] };
export type RainfallPoint = { id: string; name: string; latitude: number; longitude: number };

const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
const transientNetworkCodes = new Set([
  "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "EPIPE", "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
]);

function transientNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = error.cause instanceof Error ? error.cause : error;
  return error.name === "TimeoutError" || transientNetworkCodes.has((cause as NodeJS.ErrnoException).code ?? "");
}

async function readRainfallResponse(response: Response, maxBytes: number): Promise<Record<string, unknown>> {
  if (!response.body) throw new Error("Missing rainfall response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("Oversized rainfall response");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const data = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data) || data.error) throw new Error("Invalid rainfall response");
  return data;
}

/** Retry individual GETs within their original deadline. Never repeat an import or approval. */
export async function fetchRainfallJson(fetcher: typeof fetch, url: URL, signal: AbortSignal, settings: {
  service: string; timeoutMs: number; maxBytes: number; headers?: Record<string, string>;
}) {
  const deadline = Date.now() + settings.timeoutMs;
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(settings.timeoutMs)]);
  const headers = { Accept: "application/json", ...settings.headers };
  for (let attempt = 1; attempt <= 3 && !requestSignal.aborted; attempt++) {
    let retryAfterMs: number | undefined;
    try {
      const response = await fetcher(url, { method: "GET", signal: requestSignal, redirect: "error", headers });
      if (response.ok) {
        const result = await readRainfallResponse(response, settings.maxBytes);
        requestSignal.throwIfAborted();
        return result;
      }
      await response.body?.cancel().catch(() => {});
      if (!transientStatuses.has(response.status)) break;
      const directive = response.headers.get("Retry-After");
      if (directive) retryAfterMs = /^\d+$/u.test(directive) ? Number(directive) * 1000 : Date.parse(directive) - Date.now();
    } catch (error) {
      if (requestSignal.aborted || !transientNetworkError(error)) break;
    }
    if (attempt === 3) break;
    const delayMs = getRetryDelay(attempt, retryAfterMs);
    if (Date.now() + delayMs >= deadline) break;
    await sleep(delayMs, requestSignal);
  }
  signal.throwIfAborted();
  // Provider URLs can carry a key. Keep fetch exceptions and raw URLs out of diagnostics.
  throw new EnergyError(`${settings.service}暂未返回可用数据，请稍后重试或上传逐日降水 CSV。`, 502, "ENERGY_RAINFALL_PROVIDER");
}

export function normalRainfallLocality(value: unknown): string {
  return typeof value === "string" ? value.normalize("NFKC").replace(/\s+/gu, "").toLowerCase() : "";
}

export function stripRainfallAdminSuffix(value: unknown): string {
  return normalRainfallLocality(value).replace(adminSuffix, "");
}

export function exactRainfallLocality(raw: string): RainfallLocality {
  const parts = raw.normalize("NFKC").trim().split(/[\s,，、/]+/u);
  if (parts.length === 1) {
    const prefix = /[\p{Script=Han}·]{1,25}?(?:特别行政区|自治区|自治州|自治县|自治旗|新区|地区|林区|特区|县市|[省市区县盟旗])/gu;
    const split = [...parts[0]!.matchAll(prefix)].map(([part]) => part);
    if (split.length && split.join("") === parts[0]) parts.splice(0, 1, ...split);
  }
  if (parts.length > 4 || parts.some(part => !/^[\p{Script=Han}·]{2,24}$/u.test(part)
    || /(?:街道|街|巷|大道|号|小区|大厦|路|楼|项目|公司|大学|学校|医院|建筑|中心|企业)$/u.test(part)) || !parts.at(-1)) {
    throw new EnergyError("请填写中国城市或区县名称。可加省市限定，例如「吉林省长春市朝阳区」。", 400, "ENERGY_RAINFALL_LOCALITY");
  }
  return { name: parts.at(-1)!, qualifiers: parts.slice(0, -1) };
}

export function matchesRainfallLocality(value: unknown, name: string): boolean {
  const key = normalRainfallLocality(value);
  const expected = normalRainfallLocality(name);
  return key === expected || !adminSuffix.test(expected) && key.replace(adminSuffix, "") === expected;
}

export function rainfallLocalityUnavailable() {
  return new EnergyError("未找到可核验的地点坐标。请在调研报告补充省市或区县名称，或上传该地逐日降水 CSV。", 422, "ENERGY_RAINFALL_LOCALITY");
}

export function rainfallLocalityAmbiguous() {
  return new EnergyError("存在同名地点。请在调研报告补充所在省市后重试，或上传该地逐日降水 CSV。", 409, "ENERGY_RAINFALL_AMBIGUOUS");
}
