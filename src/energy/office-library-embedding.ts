import { createHash } from "node:crypto";

export type OfficeEmbedding = {
  id: string;
  model?: string;
  embed: (input: readonly string[], signal?: AbortSignal) => Promise<number[][]>;
};

const defaultBase = "https://dashscope.aliyuncs.com/compatible-mode/v1";
const defaultModel = "text-embedding-v4";
const dimensions = 1024;
const batchSize = 10;
const maxInputBytes = 7800;
const requestTimeoutMs = 8000;
const dashscopeHost = /^(?:dashscope(?:-[a-z\d-]+)?|[a-z\d-]+\.dashscope)\.aliyuncs\.com$|^[a-z\d-]+\.[a-z\d-]+\.maas\.aliyuncs\.com$/u;
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

function inputText(text: string) {
  const trimmed = text.trim();
  const bytes = Buffer.from(trimmed);
  if (bytes.length <= maxInputBytes) return trimmed;
  // A UTF-8 byte budget fits the token limit even for unusual mixed-language text.
  let end = maxInputBytes;
  while ((bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.toString("utf8", 0, end);
}

function readVectors(response: unknown, count: number): number[][] {
  const invalid = () => new Error("千问向量接口返回了无效结果。");
  const data = (response as { data?: unknown } | null)?.data;
  if (!Array.isArray(data) || data.length !== count) throw invalid();
  const result = new Map<number, number[]>();
  for (const row of data) {
    const { index, embedding } = (row ?? {}) as { index?: number; embedding?: number[] };
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= count || result.has(index) ||
      !Array.isArray(embedding) || embedding.length !== dimensions || !embedding.every(value => Number.isFinite(value))) throw invalid();
    result.set(index, embedding);
  }
  return Array.from({ length: count }, (_, index) => result.get(index)!);
}

/** The same embedding configuration is used for indexed text and local retrieval queries. */
export function officeEmbeddingFromEnv(env: NodeJS.ProcessEnv = process.env): OfficeEmbedding | undefined {
  if (env.CCAGENT_ENERGY_EMBEDDING?.trim() !== "1") return;
  const dedicatedBase = env.CCAGENT_ENERGY_EMBEDDING_BASE_URL?.trim();
  const configuredBase = dedicatedBase || env.DASHSCOPE_BASE_URL?.trim() || defaultBase;
  let endpoint: URL;
  try { endpoint = new URL(configuredBase); }
  catch { return; }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return;
  const official = endpoint.protocol === "https:" && !endpoint.port && dashscopeHost.test(endpoint.hostname);
  const local = Boolean(dedicatedBase) && ["http:", "https:"].includes(endpoint.protocol) && loopbackHosts.has(endpoint.hostname);
  if (!official && !local) return;
  const basePath = endpoint.pathname.replace(/\/+$/u, "");
  endpoint.pathname = basePath.endsWith("/embeddings") ? basePath : `${basePath || (official ? "/compatible-mode/v1" : "/v1")}/embeddings`;

  const dedicatedKey = env.CCAGENT_ENERGY_EMBEDDING_API_KEY?.trim();
  const key = dedicatedKey || (official ? env.DASHSCOPE_API_KEY?.trim() : undefined);
  if (official && !key) return;
  const model = env.CCAGENT_ENERGY_EMBEDDING_MODEL?.trim() || defaultModel;
  const id = createHash("sha256").update(JSON.stringify([endpoint.href, model, dimensions])).digest("hex");
  return {
    id, model,
    async embed(input, signal) {
      signal?.throwIfAborted();
      const texts = input.map(inputText);
      if (texts.some(text => !text)) throw new Error("向量化文本不能为空。");
      const vectors: number[][] = [];
      for (let start = 0; start < texts.length; start += batchSize) {
        const batch = texts.slice(start, start + batchSize);
        const timeout = AbortSignal.timeout(requestTimeoutMs);
        const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", ...(key && { authorization: `Bearer ${key}` }) },
          body: JSON.stringify({ model, input: batch, dimensions, encoding_format: "float" }),
          redirect: "error",
          signal: requestSignal,
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw new Error(`千问向量接口返回 HTTP ${response.status}。`);
        }
        const payload: unknown = await response.json().catch(error => {
          requestSignal.throwIfAborted();
          if (error instanceof SyntaxError) throw new Error("千问向量接口返回了无效结果。");
          throw error;
        });
        vectors.push(...readVectors(payload, batch.length));
      }
      return vectors;
    },
  };
}
