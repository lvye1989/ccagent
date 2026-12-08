import { SecureCredentialStore } from "../platform/secureStore.js";
import { getCCAgentPath } from "../utils/paths.js";

export const AMAP_CONFIG_PATH = "/api/gis/amap/config";
export const AMAP_SERVICE_PREFIX = "/_AMapService/";
export const AMAP_FRAME_PATH = "/gis-amap.html";

const amapOrigins = "https://*.amap.com https://*.autonavi.com https://*.amapdata.com";
export const AMAP_FRAME_HEADERS = {
  "content-security-policy": [
    "default-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval' ${amapOrigins}`,
    `style-src 'self' 'unsafe-inline' ${amapOrigins}`,
    `connect-src 'self' ${amapOrigins}`,
    `img-src 'self' data: blob: ${amapOrigins}`,
    `font-src data: ${amapOrigins}`,
    "worker-src 'self' blob:",
    "frame-src 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join("; "),
  "permissions-policy": "camera=(), geolocation=(), microphone=()",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "SAMEORIGIN",
};

const MAX_QUERY_LENGTH = 8192;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

type Credentials = { key: string; securityCode: string };
type ConfigView = { configured: false } | { configured: true; key: string };

export class AmapError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function parseCredentials(body: Record<string, unknown>): Credentials | null {
  const key = typeof body.key === "string" ? body.key.trim() : "";
  const securityCode = typeof body.securityCode === "string" ? body.securityCode.trim() : "";
  const token = /^[A-Za-z0-9_-]{8,128}$/;
  return token.test(key) && token.test(securityCode) ? { key, securityCode } : null;
}

function configView(credentials: Credentials | null): ConfigView {
  return credentials ? { configured: true, key: credentials.key } : { configured: false };
}

export function isAmapFrameRequest(site: string | undefined, referer?: string): boolean {
  if (site !== "same-origin" || !referer || !URL.canParse(referer)) return false;
  const url = new URL(referer);
  return url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === AMAP_FRAME_PATH;
}

/** Match the fixed JS API security proxy routes documented by AMap. */
function serviceUrl(request: URL, credentials: Credentials): URL {
  const pathname = request.pathname.slice(AMAP_SERVICE_PREFIX.length - 1);
  if (request.search.length > MAX_QUERY_LENGTH || !/^\/v[345](?:\/[\w-]+){1,6}$/.test(pathname)) {
    throw new AmapError(404, "高德地图服务路径无效。");
  }
  const origin = pathname === "/v4/map/styles" ? "https://webapi.amap.com"
    : pathname === "/v3/vectormap" ? "https://fmap01.amap.com" : "https://restapi.amap.com";
  const upstream = new URL(pathname + request.search, origin);
  const keys = upstream.searchParams.getAll("key");
  if (keys.some((key) => key !== credentials.key)) throw new AmapError(403, "高德地图 Key 与当前配置不符。");
  for (const name of [...upstream.searchParams.keys()]) {
    if (name.toLowerCase() === "jscode") upstream.searchParams.delete(name);
  }
  upstream.searchParams.set("key", credentials.key);
  upstream.searchParams.set("jscode", credentials.securityCode);
  return upstream;
}

async function readProviderResponse(response: Response): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      size += part.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new AmapError(502, "高德地图响应超过大小限制。");
      chunks.push(Buffer.from(part.value));
    }
    return Buffer.concat(chunks, size);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createAmapService(request = fetch, credentialFile = getCCAgentPath("gis-amap.json")) {
  const store = new SecureCredentialStore<Credentials>(credentialFile);

  async function credentials(): Promise<Credentials | null> {
    const stored = await store.read().catch(() => {
      throw new AmapError(500, "无法读取高德地图配置，请重新保存密钥。");
    });
    return stored ?? parseCredentials({ key: process.env.CCAGENT_AMAP_WEB_KEY, securityCode: process.env.CCAGENT_AMAP_SECURITY_CODE });
  }

  return {
    async config(): Promise<ConfigView> { return configView(await credentials()); },
    async save(body: Record<string, unknown>, assertCurrent: () => Promise<void>): Promise<ConfigView> {
      const entry = parseCredentials(body);
      if (!entry) throw new AmapError(400, "请输入有效的高德 Web 端 JS API Key 和安全密钥。");
      await store.write(entry, assertCurrent);
      return configView(entry);
    },
    async proxy(url: URL, referer: string, signal: AbortSignal): Promise<{ body: Buffer; contentType: string }> {
      const entry = await credentials();
      if (!entry) throw new AmapError(412, "请先配置高德地图密钥。");
      const upstream = serviceUrl(url, entry);
      try {
        const response = await request(upstream, {
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
          headers: { referer: new URL(referer).origin + "/" },
        });
        const contentType = response.headers.get("content-type") || "application/octet-stream";
        if (!response.ok || !/^(application\/(?:json|javascript|x-javascript|octet-stream|protobuf|x-protobuf)|text\/(?:plain|javascript))(?:\s*;|$)/i.test(contentType)) {
          await response.body?.cancel();
          throw new AmapError(502, "高德地图服务返回了无效响应。");
        }
        const body = await readProviderResponse(response);
        if (body.includes(entry.securityCode)) throw new AmapError(502, "高德地图服务返回了无效响应。");
        return { body, contentType };
      } catch (error) {
        if (error instanceof AmapError) throw error;
        // Upstream errors can include the request URL, which carries the security code.
        throw new AmapError(502, "无法连接高德地图服务，请检查网络后重试。");
      }
    },
  };
}
