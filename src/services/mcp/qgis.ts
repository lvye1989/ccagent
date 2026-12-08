import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { McpStdioServerConfig } from "../../types/mcp.js";

export const QGIS_MCP_VERSION = "0.15.2";
export const QGIS_MCP_COMMIT = "dae432367fcb2873a151b94c4faaadef2033cf9f";
export const QGIS_MCP_SOURCE = `https://github.com/nkarasiak/qgis-mcp/archive/${QGIS_MCP_COMMIT}.zip`;
export const DEFAULT_QGIS_MCP_PORT = 9876;

export function normalizeQgisMcpPort(value: unknown): number {
  if (value === undefined || value === "") return DEFAULT_QGIS_MCP_PORT;
  const port = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new Error("QGIS MCP 端口须为 1 到 65535 的整数。");
  return Number(port);
}

async function executable(value: unknown, name: "qgis-mcp-server" | "uvx"): Promise<string | undefined> {
  if (value === undefined || value === "") return;
  if (typeof value !== "string" || /[\x00-\x1f]/.test(value)) throw new Error(`请填写 ${name} 的本机绝对路径。`);
  const file = value.trim();
  const validFile = path.isAbsolute(file) && (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(file))
    && [name, `${name}.exe`].includes(path.basename(file).toLowerCase())
    && await stat(file).then(info => info.isFile(), () => false);
  if (!validFile) throw new Error(`请填写 ${name} 的本机绝对路径。`);
  return file;
}

export function normalizeQgisMcpToken(value: unknown): string {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || !/^[\x21-\x7e]{1,512}$/.test(value.trim())) throw new Error("请填写有效的 QGIS MCP 连接令牌。");
  return value.trim();
}

/** Pin the upstream stdio launcher and select the QGIS plugin on this computer. */
export async function buildQgisMcpConfig(options: Record<string, unknown> = {}, tokenReference = ""): Promise<McpStdioServerConfig> {
  const port = normalizeQgisMcpPort(options.port);
  const selected = options.mcpExecutable === undefined || options.mcpExecutable === ""
    ? process.env.CCAGENT_QGIS_MCP_EXECUTABLE : options.mcpExecutable;
  const entry = await executable(selected, "qgis-mcp-server");
  let runner: string | undefined, integration: string | undefined;
  if (!entry) {
    runner = await executable(process.env.CCAGENT_UVX_EXECUTABLE, "uvx");
    if (!runner && process.platform === "win32") {
      const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
      const root = path.join(local, "CCAGENT", "integrations", "qgis-mcp", QGIS_MCP_VERSION);
      const installed = path.join(root, "tools", "uvx.exe");
      const standalone = path.join(os.homedir(), ".local", "bin", "uvx.exe");
      if (await stat(installed).then(info => info.isFile(), () => false)) {
        runner = installed;
        integration = root;
      } else if (await stat(standalone).then(info => info.isFile(), () => false)) runner = standalone;
    }
  }
  return {
    type: "stdio",
    command: entry || runner || "uvx",
    args: entry ? [] : ["--no-config", "--python", "3.12", "--from", QGIS_MCP_SOURCE, "qgis-mcp-server"],
    connectTimeoutMs: 180_000,
    toolTimeoutMs: 120_000,
    env: {
      QGIS_MCP_HOST: "127.0.0.1",
      QGIS_MCP_PORT: String(port),
      QGIS_MCP_INSTANCES: "",
      QGIS_MCP_TOKEN: tokenReference,
      QGIS_MCP_TRANSPORT: "stdio",
      QGIS_MCP_TOOL_MODE: "granular",
      QGIS_MCP_LOG_FILE: "",
      PYTHONUTF8: "1",
      ...(integration ? {
        UV_CACHE_DIR: path.join(integration, "uv-cache"),
        UV_PYTHON_INSTALL_DIR: path.join(integration, "python"),
      } : {}),
    },
  };
}
