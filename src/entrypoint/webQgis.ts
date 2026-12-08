import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ConnectedMcpServer } from "../types/mcp.js";

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Confirm a response from QGIS Desktop, separately from the MCP subprocess handshake. */
export async function runQgisWebTest(connection: Pick<ConnectedMcpServer, "client" | "signal">) {
  try {
    const result = await connection.client.request(
      { method: "tools/call", params: { name: "get_qgis_info", arguments: {} } },
      CallToolResultSchema,
      { timeout: 12_000, signal: connection.signal },
    );
    if (result.isError) throw new Error("QGIS MCP test failed");
    let info = record(result.structuredContent);
    if (!info && result.content.length === 1) {
      const block = result.content[0];
      if (block?.type === "text" && block.text.length <= 16_384) info = record(JSON.parse(block.text));
    }
    const version = info?.qgis_version;
    if (typeof version !== "string" || !/^\d+\.\d+(?:\.\d+)?(?:[-+ ][\p{L}\p{N} ._+-]{1,64})?$/u.test(version)) {
      throw new Error("unrecognized QGIS response");
    }
    return { ok: true, qgisConnected: true, version, message: "已读取 QGIS Desktop 的程序版本，对话可调用当前 QGIS 会话。" };
  } catch {
    return { ok: false, qgisConnected: false, message: "MCP 服务已连接。请开启 QGIS 插件的本机服务，核对端口和令牌后重试。" };
  }
}
