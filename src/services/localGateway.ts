import { createHash } from "node:crypto";
import { readLocalModelJson } from "./localModelDiscovery.js";

export function isLocalGatewayModel(id: string): boolean {
  return /^local-gateway-[a-f0-9]{24}$/.test(id);
}

export function localGatewayTicket(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9_-]{32}$/.test(value) ? value : undefined;
}

export function localGatewayBaseURL(): string {
  const port = Number(process.env.CCAGENT_LOCAL_GATEWAY_PORT ?? 17860);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("本地模型网关端口无效。");
  return `http://127.0.0.1:${port}/v1`;
}

export async function readLocalGatewayModel(value: unknown) {
  const ticket = localGatewayTicket(value);
  if (!ticket) throw new Error("无效的本地模型连接，请从网关重新选择。");
  const baseURL = localGatewayBaseURL();
  const signal = AbortSignal.timeout(8000);
  const response = await fetch(new URL("/api/ccagent/model", baseURL), {
    headers: { accept: "application/json", authorization: `Bearer ${ticket}` },
    redirect: "error", signal,
  }).catch(() => { throw new Error("无法连接本地模型网关，请确认网关正在运行。"); });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error("连接已过期或模型已停止，请从本地模型网关重新选择。");
  }
  const selected = await readLocalModelJson(response, signal).catch(() => null) as {
    alias?: unknown; name?: unknown; contextWindow?: unknown;
  } | null;
  if (typeof selected?.alias !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(selected.alias)
      || typeof selected.name !== "string" || !selected.name.trim() || selected.name.length > 200) {
    throw new Error("本地模型网关返回了无效的模型信息。");
  }
  const id = "local-gateway-" + createHash("sha256").update(selected.alias).digest("hex").slice(0, 24);
  const contextWindow = Number(selected.contextWindow);
  return { id, baseURL, model: selected.alias, name: selected.name.trim(),
    ...(Number.isSafeInteger(contextWindow) && contextWindow > 0 && contextWindow <= 10000000 ? { contextWindow } : {}) };
}
