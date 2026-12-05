import { validateServiceUrl } from "./rag.js";

export const DEFAULT_LLAMACPP_URL = "http://127.0.0.1:8080";
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_LOCAL_MODELS = 200;

export async function readLocalModelJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new Error("Model response exceeds 2 MB");
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    if (bytes > MAX_RESPONSE_BYTES) throw new Error("Model response exceeds 2 MB");
    chunks.push(chunk);
  }
  signal.throwIfAborted();
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function normalizeLlamaCppBaseURL(value: unknown = DEFAULT_LLAMACPP_URL): string {
  if (typeof value !== "string" || value.length > 4096 || /[\u0000-\u0020\u007f\\]/.test(value.trim())) {
    throw new Error("请输入有效的 llama.cpp HTTP(S) 服务地址。");
  }
  try {
    const url = new URL(validateServiceUrl(value.trim() || DEFAULT_LLAMACPP_URL));
    if (url.search || /%2f|%5c|%00/i.test(url.pathname)) throw new Error();
    url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/v1(?:\/(?:models|chat\/completions))?$/i, "") + "/v1";
    return url.toString();
  } catch {
    throw new Error("llama.cpp 地址须为 HTTP(S)，不能包含账户、密码、查询参数或片段。");
  }
}

export async function discoverLlamaCppModels(value: unknown, apiKey?: string) {
  const baseURL = normalizeLlamaCppBaseURL(value);
  const signal = AbortSignal.timeout(8000);
  let response: Response;
  try {
    response = await fetch(baseURL + "/models", {
      headers: { accept: "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      redirect: "error", signal,
    });
  } catch {
    throw new Error("无法连接 llama.cpp。请确认 llama-server 已启动，并检查服务地址。");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`llama.cpp 服务返回 HTTP ${response.status}。请检查服务地址和 API 密钥。`);
  }
  const raw = await readLocalModelJson(response, signal).catch(() => {
    throw new Error("llama.cpp 模型列表无效、过大或读取超时。");
  }) as { data?: unknown } | null;
  if (!Array.isArray(raw?.data)) throw new Error("此地址没有返回 llama.cpp 兼容的模型列表。");
  const names = new Set<string>();
  let truncated = false;
  for (const item of raw.data) {
    const name: unknown = item?.id;
    if (typeof name !== "string" || !name.trim() || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name) || names.has(name)) continue;
    const outputs: unknown = item.architecture?.output_modalities;
    if (Array.isArray(outputs) && !outputs.includes("text")) continue;
    if (names.size >= MAX_LOCAL_MODELS) { truncated = true; break; }
    names.add(name);
  }
  return { baseURL, models: [...names].map(name => ({ name })), truncated };
}
