import { createHash, randomUUID } from "node:crypto";
import { link, mkdtemp, open, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CadcraftOperation } from "../tools/cadcraftTools.js";
import { resolveWorkspaceFile } from "./webFiles.js";

const MAX_DRAWING_BYTES = 32 * 1024 * 1024;
export const CADCRAFT_BODY_LIMIT = Math.ceil(MAX_DRAWING_BYTES / 3) * 4 + 8192;
const DRAWING = /\.(?:dxf|dwg)$/i;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export class CadcraftError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

const ASSET_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".wasm": "application/wasm",
};

export async function serveCadcraftAsset(res: ServerResponse, route: string, webRoot: string): Promise<void> {
  const file = route.slice("/cadcraft-assets/".length);
  if (!/^(?:index\.html|cadcraft-web-[\da-f]+(?:_bg\.wasm|\.js)|snippets\/[a-z0-9-]+\/inline\d+\.js)$/.test(file)) {
    throw new CadcraftError("找不到 CADCraft 资源。", 404);
  }
  const bytes = await readFile(path.join(webRoot, "../dist/cadcraft", file)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new CadcraftError("CADCraft 网页组件尚未构建。", 503);
    throw error;
  });
  const headers: Record<string, string> = {
    "content-type": ASSET_TYPES[path.extname(file)]!, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "cache-control": file === "index.html" ? "no-store" : "private, max-age=31536000, immutable",
  };
  if (file === "index.html") {
    const bootstrap = bytes.toString().match(/<script type="module">([\s\S]*?)<\/script>/)?.[1]?.replace(/\r\n?/g, "\n");
    if (!bootstrap) throw new CadcraftError("CADCraft 网页组件缺少启动脚本。", 503);
    const hash = createHash("sha256").update(bootstrap).digest("base64");
    headers["content-security-policy"] = `default-src 'none'; script-src 'self' 'sha256-${hash}' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; frame-ancestors 'self'; base-uri 'none'`;
  }
  res.writeHead(200, headers);
  res.end(bytes);
}

export async function openCadcraftFile(workspace: string, relative: unknown) {
  if (typeof relative !== "string" || !DRAWING.test(relative) || relative.includes(":")) throw new CadcraftError("请选择工作区内的 DXF 或 DWG 文件。");
  const file = await resolveWorkspaceFile(workspace, relative);
  const handle = await open(file.filePath, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size < 1 || info.size > MAX_DRAWING_BYTES) throw new CadcraftError("图纸大小须在 1 字节至 32 MiB 之间。");
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read({ buffer: bytes, position: 0 });
    if (bytesRead !== info.size) throw new CadcraftError("图纸在读取时发生变化，请重新打开。", 409);
    return { name: path.basename(file.relative), data: bytes.subarray(0, bytesRead).toString("base64") };
  } finally { await handle.close(); }
}

function decodeDrawing(data: unknown, description: string) {
  if (typeof data !== "string" || !data.length || data.length > CADCRAFT_BODY_LIMIT) throw new CadcraftError(`${description}无效。`);
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.length > MAX_DRAWING_BYTES || bytes.toString("base64") !== data) throw new CadcraftError(`${description}无效或超过 32 MiB。`);
  return bytes;
}

export async function importCadcraftDrawing(webRoot: string, name: unknown, data: unknown) {
  if (typeof name !== "string" || typeof data !== "string" || !DRAWING.test(name) || /[\\/:\x00-\x1f]/.test(name) || name.length > 255) throw new CadcraftError("请选择 DXF 或 DWG 图纸。");
  if (!/\.dwg$/i.test(name)) return { name, data, source: null };
  if (process.platform !== "win32" || !["arm64", "x64"].includes(process.arch)) throw new CadcraftError("此平台的 CAD 画布需要 DXF 文件。请先将 DWG 转为 DXF。", 415);
  const bytes = decodeDrawing(data, "DWG 文件");
  const base = await realpath(os.tmpdir());
  const folder = await mkdtemp(path.join(base, "ccagent-cad-import-"));
  const input = path.join(folder, "drawing.dwg"), output = path.join(folder, "drawing.dxf");
  const executable = path.join(webRoot, "../dist/cadcraft/native", process.arch, "cadcraft-cli.exe");
  const client = new Client({ name: "ccagent-dwg-import", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: executable, args: ["mcp", "--config-dir", folder, "--automation-read-root", folder, "--automation-write-root", folder], cwd: folder, stderr: "ignore",
  });
  const signal = AbortSignal.timeout(50_000);
  try {
    await writeFile(input, bytes, { flag: "wx", mode: 0o600 });
    await client.connect(transport, { signal });
    async function call(tool: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name: tool, arguments: args }, undefined, { signal });
      const content = Array.isArray(result.content) ? result.content.find(item => item.type === "text") : undefined;
      if (result.isError) throw new CadcraftError((content?.text || "CADCraft 无法转换此 DWG 文件。").split(folder).join("").slice(0, 500), 422);
      return content?.text;
    }
    await call("open", { path: input });
    const details = JSON.parse(await call("inspect_drawing", { entities: false }) || "{}");
    await call("save", { path: output });
    const drawing = await openCadcraftFile(folder, "drawing.dxf");
    return { name: name.replace(/\.dwg$/i, ".dxf"), data: drawing.data, source: {
      name, skipped: details.skipped, readNotes: Array.isArray(details.readNotes) ? details.readNotes.slice(0, 12) : [],
    } };
  } catch (error) {
    if (error instanceof CadcraftError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new CadcraftError("当前版本缺少 DWG 导入组件。请重新构建或安装 CCAGENT。", 503);
    throw new CadcraftError(signal.aborted ? "DWG 转换超时。" : "无法打开此 DWG。请在原 CAD 软件另存为 DXF 后重试。", 422);
  } finally {
    await client.close().catch(() => undefined);
    if (path.dirname(folder) === base && path.basename(folder).startsWith("ccagent-cad-import-")) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function saveCadcraftFile(workspace: string, relative: unknown, data: unknown, assertCurrent: () => void = () => {}, renameOnConflict = false) {
  if (typeof relative !== "string" || relative.length > 1024 || !/\.dxf$/i.test(relative) || path.isAbsolute(relative) ||
    relative.split(/[\\/]/).some(part => !part || /^\.+$/.test(part) || /[<>:"|?*\x00-\x1f]|[. ]$/.test(part))) {
    throw new CadcraftError("请输入工作区内的新 DXF 相对路径。");
  }
  const bytes = decodeDrawing(data, "DXF 导出数据");
  const normalized = relative.replaceAll("\\", "/");
  const directory = await resolveWorkspaceFile(workspace, path.posix.dirname(normalized), true);
  const basename = path.posix.basename(normalized);
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\./i.test(basename)) throw new CadcraftError("请选择其他 DXF 名称。");
  const temp = path.join(directory.filePath, `.ccagent-cad-${randomUUID()}.tmp`);
  assertCurrent();
  try {
    await writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
    const { name, ext } = path.parse(basename);
    for (let index = 0; index < (renameOnConflict ? 100 : 1); index++) {
      const filename = index ? `${name.slice(0, 239)}-${index + 1}${ext}` : basename;
      assertCurrent();
      try {
        await link(temp, path.join(directory.filePath, filename));
        return { path: path.posix.join(path.posix.dirname(normalized), filename), bytes: bytes.length };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    throw new CadcraftError("DXF 文件已存在，请换一个文件名。", 409);
  } finally { await unlink(temp).catch(() => undefined); }
}

type CanvasOperation = Exclude<CadcraftOperation, { kind: "export" }> | { kind: "export" };
interface PendingCadcraftCommand {
  id: string;
  operation: CanvasOperation;
  expiresAt: number;
  delivered: boolean;
  finish: (result: unknown, error?: Error) => void;
}

interface CadcraftChannel {
  accountId: string;
  turnId: string;
  sessionId: string;
  pending?: PendingCadcraftCommand;
  wake?: () => void;
}

export function createCadcraftBridge(workspace: string) {
  const channels = new Map<string, CadcraftChannel>();
  function end(token: string) {
    const channel = channels.get(token);
    channels.delete(token);
    channel?.wake?.();
    channel?.pending?.finish(undefined, new CadcraftError("CAD 画布已断开。请检查当前图纸后重新发出指令。", 409));
  }
  return {
    start(token: unknown, owner: CadcraftChannel) {
      if (typeof token !== "string" || !UUID.test(token) || channels.has(token)) throw new CadcraftError("无效的 CAD 画布连接。");
      channels.set(token, owner);
      return token;
    },
    end,
    async poll(token: string, accountId: string, response: ServerResponse) {
      const channel = channels.get(token);
      if (!channel || channel.accountId !== accountId) return { done: true };
      if (!channel.pending || channel.pending.delivered) {
        channel.wake?.();
        await new Promise<void>(resolve => {
          const timer = setTimeout(wake, 12_000);
          function wake() {
            clearTimeout(timer);
            response.off("close", wake);
            if (channel!.wake === wake) channel!.wake = undefined;
            resolve();
          }
          channel.wake = wake;
          response.once("close", wake);
        });
      }
      if (channels.get(token) !== channel) return { done: true };
      const pending = channel.pending;
      if (response.destroyed || !pending || pending.delivered) return {};
      pending.delivered = true;
      return { id: pending.id, operation: pending.operation, expiresAt: pending.expiresAt };
    },
    receive(body: Record<string, unknown>, accountId: string) {
      const channel = channels.get(String(body.token));
      if (!channel || channel.accountId !== accountId) return;
      if (body.close === true) { end(String(body.token)); return; }
      const pending = channel.pending;
      if (!pending?.delivered || pending.id !== body.id || Date.now() > pending.expiresAt) return;
      pending.finish(body.result, typeof body.error === "string" ? new CadcraftError(body.error.slice(0, 1000)) : undefined);
    },
    async command(token: string | undefined, sessionId: string, turnId: string | undefined, operation: CadcraftOperation, signal?: AbortSignal) {
      const channel = token ? channels.get(token) : undefined;
      if (!token || !channel || sessionId !== channel.sessionId || turnId !== channel.turnId) {
        throw new CadcraftError("请在 CCAGENT 左侧打开 CAD，从目标图纸旁的聊天重新发送指令。", 409);
      }
      const assertCurrent = () => {
        signal?.throwIfAborted();
        if (channels.get(token) !== channel) throw new CadcraftError("CAD 画布已断开。", 409);
      };
      assertCurrent();
      if (channel.pending) throw new CadcraftError("画布正在执行另一项操作。", 409);
      const canvasOperation = operation.kind === "export" ? { kind: "export" } as const : operation;
      const result = await new Promise<unknown>((resolve, reject) => {
        const analysis = operation.kind === "spaceSyntax" || operation.kind === "parkingPreview";
        const opening = operation.kind === "open";
        const timeout = analysis ? 120_000 : opening || operation.kind === "edit" ? 90_000 : 46_000;
        const onAbort = () => finish(undefined, new CadcraftError("已取消 CAD 操作。请重新检查图纸。", 409));
        const timer = setTimeout(() => finish(undefined, new CadcraftError(
          operation.kind === "parkingPreview" ? "停车排布超时。请检查图纸范围或减少候选模板。"
            : analysis ? "空间句法分析超时。请缩小分析范围或减少分析半径后重试。"
            : opening ? "打开 CAD 图纸超时。请重新打开，或将 DWG 另存为 DXF 后重试。"
            : "CAD 操作超时。请重新检查图纸后再操作。", 504,
        )), timeout);
        function finish(value: unknown, error?: Error) {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          channel!.pending = undefined;
          if (error) reject(error); else resolve(value);
        }
        channel.pending = { id: randomUUID(), operation: canvasOperation, expiresAt: Date.now() + timeout, delivered: false, finish };
        signal?.addEventListener("abort", onAbort, { once: true });
        channel.wake?.();
      });
      assertCurrent();
      if (operation.kind !== "export") return result;
      const data = (result as { data?: unknown } | null)?.data;
      return saveCadcraftFile(workspace, operation.path, data, assertCurrent, true);
    },
  };
}
