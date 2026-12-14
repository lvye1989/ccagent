import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, rmdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { accountHome, accountKey } from "../platform/account.js";
import { auditProcessingScopeKey } from "../services/data/audit-report-processing.js";
import { writeJsonAtomically } from "../utils/fileTransaction.js";
import { energyWorkspaceFolder } from "./office-workbench-input.js";

const sha = z.string().regex(/^[a-f0-9]{64}$/u);
const accountDigest = z.string().regex(/^[a-f0-9]{32}$/u);
const taskId = z.union([z.literal("default"), z.string().regex(/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu)]);
const logicalPath = z.string().min(1).max(4096);
const archiveEntry = z.discriminatedUnion("kind", [
  z.strictObject({ path: logicalPath, kind: z.literal("directory") }),
  z.strictObject({ path: logicalPath, kind: z.literal("file"), bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), sha256: sha }),
]);
const manifestSchema = z.strictObject({
  schemaVersion: z.literal(1), createdAt: z.iso.datetime(), platform: z.string().min(1).max(12),
  account: accountDigest, workspace: z.string().min(1).max(4096), scope: sha, auditScope: sha,
  taskIds: z.array(taskId).max(10000), entries: z.array(archiveEntry).min(1).max(200000),
});
const catalogTasks = z.array(z.object({ id: taskId, title: z.string() })).max(10000);
const manifestFile = "manifest.json";
const snapshot = "snapshot";
const archiveData = "payload";
const inputs = "inputs";
const maxManifestBytes = 44 * 1024 * 1024;
const stageName = ".ccae-";
const notFound = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

type Manifest = z.infer<typeof manifestSchema>;
type Entry = z.infer<typeof archiveEntry>;
type Member = { path: string; source: string; kind: Entry["kind"] };
type Scope = Omit<Manifest, "schemaVersion" | "createdAt" | "entries">;
type NormalizedScope = { accountId: string; workspace: string };

function samePath(a: string, b: string) {
  const fold = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
  return fold(a) === fold(b);
}

function inside(base: string, target: string) {
  const relative = path.relative(base, target);
  return relative === "" || !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

function segments(logical: string) {
  const parts = logical.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || /[\\<>:"|?*\u0000-\u001f\u007f]|[ .]$/u.test(part)
        || /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(part)) {
      throw new Error("备份包含 Windows 不安全的文件名。");
    }
  }
  return parts;
}

function scopedPath(root: string, logical: string) {
  return path.join(root, ...segments(logical));
}

async function statMaybe(filename: string) {
  return lstat(filename, { bigint: true }).catch(error => {
    if (!notFound(error)) throw error;
    return undefined;
  });
}

async function pathInfo(filename: string, info?: BigIntStats): Promise<BigIntStats> {
  const checked = info ?? await lstat(filename, { bigint: true });
  if (checked.isSymbolicLink() || !samePath(filename, await realpath(filename))
      || !(checked.isDirectory() || checked.isFile() && checked.nlink === 1n)) {
    throw new Error("备份路径含链接、重解析点或特殊文件。");
  }
  return checked;
}

async function directory(filename: string) {
  if (!(await pathInfo(filename)).isDirectory()) throw new Error("备份需要有效目录。");
  return filename;
}

function unchanged(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

async function readChecked(filename: string, limit: number, streamInto?: string) {
  const before = await pathInfo(filename);
  if (!before.isFile() || before.size > BigInt(limit)) throw new Error("备份文件格式或大小不符合要求。");
  const source = await open(filename, constants.O_RDONLY | (process.platform === "win32" ? 0 : (constants.O_NOFOLLOW ?? 0)));
  try {
    const initial = await source.stat({ bigint: true });
    if (initial.nlink !== 1n || !unchanged(before, initial)) throw new Error("备份处理中源文件已变化。");
    const output = streamInto ? await open(streamInto, "wx", 0o600) : undefined;
    const hash = createHash("sha256");
    let bytes = 0;
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of source.createReadStream({ autoClose: false })) {
        const buffer: Buffer = chunk;
        bytes += buffer.length;
        if (bytes > limit || bytes > Number(initial.size)) throw new Error("备份处理中源文件已变化。");
        hash.update(buffer);
        if (output) await output.writeFile(buffer);
        else if (limit < Number.MAX_SAFE_INTEGER) chunks.push(buffer);
      }
      if (output) await output.sync();
    } finally { await output?.close(); }
    if (!unchanged(initial, await source.stat({ bigint: true })) || !unchanged(initial, await pathInfo(filename))
      || bytes !== Number(initial.size)) throw new Error("备份处理中源文件已变化。");
    return { bytes, sha256: hash.digest("hex"), contents: Buffer.concat(chunks) };
  } finally { await source.close(); }
}

function projectMembers(scope: Scope, basePlatform: string, baseAudit: string): Member[] {
  const account = path.join(basePlatform, "accounts", scope.account);
  const accountRoot = `home/accounts/${scope.account}/energy-proposals`;
  return [
    ...[...new Set(["default", ...scope.taskIds])].map(id => {
      const source = energyWorkspaceFolder(account, scope.workspace, id === "default" ? undefined : id);
      return { source, path: `${accountRoot}/${path.basename(source)}`, kind: "directory" as const };
    }),
    { source: path.join(basePlatform, "energy-report-templates", scope.scope + ".json"),
      path: `home/energy-report-templates/${scope.scope}.json`, kind: "file" },
    { source: path.join(baseAudit, "data-processing", scope.auditScope),
      path: `home/data-processing/${scope.auditScope}`, kind: "directory" },
    { source: path.join(scope.workspace, "合同能源资料"), path: `${inputs}/合同能源资料`, kind: "directory" },
    { source: path.join(scope.workspace, ".ccagent", "energy", "rainfall"), path: `${inputs}/.ccagent/energy/rainfall`, kind: "directory" },
  ];
}

function idsFromCatalog(raw: unknown) {
  if (raw === undefined) return ["default"];
  const legacy = Array.isArray(raw);
  const data = legacy ? { tasks: raw, deleting: [] } : raw;
  const catalog = z.object({ tasks: catalogTasks, deleting: z.array(taskId) }).parse(data);
  if (catalog.deleting.length) throw new Error("任务删除尚未完成，当前无法创建一致性备份。");
  const ids = [...(legacy ? ["default"] : []), ...catalog.tasks.map(task => task.id)];
  if (new Set(ids).size !== ids.length) throw new Error("任务索引含重复编号。");
  return ids;
}

async function readCatalog(filename: string) {
  if (!await statMaybe(filename)) return undefined;
  return JSON.parse((await readChecked(filename, 16 * 1024 * 1024)).contents.toString("utf8"));
}

function scopeFor({ accountId, workspace }: NormalizedScope): Omit<Scope, "taskIds"> {
  if (!accountId.trim() || accountId !== accountId.trim()) throw new Error("请提供原 CCAGENT 账户 ID。");
  return { platform: process.platform, account: accountKey(accountId), workspace,
    scope: path.basename(energyWorkspaceFolder("", workspace)), auditScope: auditProcessingScopeKey(accountId, workspace) };
}

type InventoryRow = { path: string; source: string; info: BigIntStats; kind: Entry["kind"] };

async function scan(source: string, logical: string, inventory: InventoryRow[], managed: boolean): Promise<void> {
  segments(logical);
  const info = await pathInfo(source);
  const name = path.basename(source);
  if (managed && (/(?:\.lock|\.tmp|\.deleting)$/u.test(name) || /^\.batch-/u.test(name))) {
    throw new Error("项目仍有未完成的写入或恢复，请先退出 CCAGENT 并完成当前操作。");
  }
  if (managed && name.endsWith(".transaction") && info.isFile()) return;
  const kind = info.isDirectory() ? "directory" : "file";
  inventory.push({ path: logical, source, info, kind });
  if (inventory.length > 200000) throw new Error("备份包含过多文件。");
  if (kind === "directory") {
    for (const child of (await readdir(source)).sort()) await scan(path.join(source, child), `${logical}/${child}`, inventory, managed);
  }
}

async function scopeInventory(members: readonly Member[]) {
  const inventory: InventoryRow[] = [];
  for (const member of members) {
    const info = await statMaybe(member.source);
    if (!info) continue;
    if (member.kind === "directory" ? !info.isDirectory() : !info.isFile()) throw new Error("合同能源数据路径格式无效。");
    await scan(member.source, member.path, inventory, !member.path.startsWith(inputs + "/"));
  }
  validateNames(inventory);
  for (const row of inventory) {
    if (!/^home\/data-processing\/[\da-f]{64}\/[\da-f-]{36}\.json$/iu.test(row.path) || row.kind !== "file") continue;
    const run = JSON.parse((await readChecked(row.source, 12 * 1024 * 1024)).contents.toString("utf8"));
    if (["queued", "parsing", "extracting"].includes(run.status)) throw new Error("审计报告仍在处理中，请完成后再备份。");
  }
  return inventory;
}

function validateNames(entries: readonly { path: string }[]) {
  const found = new Set<string>();
  for (const entry of entries) {
    segments(entry.path);
    const key = entry.path.normalize("NFC").toLowerCase();
    if (found.has(key)) throw new Error("备份包含冲突的文件名。");
    found.add(key);
  }
}

function directoryParents(logical: string) {
  const parts = segments(logical);
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
}

async function freshSnapshot(destination: string, work: (stage: string) => Promise<void>) {
  const parent = await directory(path.dirname(destination));
  segments(path.basename(destination));
  if (await statMaybe(destination)) throw new Error("目标目录已存在，请选择新的路径。");
  const stage = await mkdtemp(path.join(parent, stageName));
  let reserved = false, committed = false;
  try {
    await work(stage);
    await directory(parent);
    await mkdir(destination, { mode: 0o700 });
    reserved = true;
    await rename(await directory(stage), path.join(await directory(destination), snapshot));
    committed = true;
  } finally {
    const stageInfo = committed ? undefined : await statMaybe(stage);
    if (stageInfo?.isDirectory() && !stageInfo.isSymbolicLink() && inside(parent, stage) && path.dirname(stage) === parent
      && path.basename(stage).startsWith(stageName) && samePath(stage, await realpath(stage))) {
      await rm(stage, { recursive: true, force: true });
    }
    if (reserved && !committed) await rmdir(destination).catch(() => {});
  }
}

function verifiedRecord(manifest: Manifest, members: readonly Member[]) {
  validateNames(manifest.entries);
  const dirs = new Set(manifest.entries.filter(entry => entry.kind === "directory").map(entry => entry.path));
  for (const entry of manifest.entries) {
    if (!directoryParents(entry.path).every(parent => dirs.has(parent)) || !members.some(member =>
      entry.path === member.path ? entry.kind === member.kind
        : entry.path.startsWith(member.path + "/") ? member.kind === "directory"
          : member.path.startsWith(entry.path + "/") && entry.kind === "directory")) {
      throw new Error("备份清单包含不属于当前项目范围的文件。");
    }
  }
}

async function checkedSnapshot(root: string, expectedDigest?: string) {
  const data = path.join(await directory(root), archiveData);
  await directory(data);
  if ((await readdir(root)).sort().join("\0") !== [manifestFile, archiveData].sort().join("\0")) {
    throw new Error("备份目录内容与清单格式不一致。");
  }
  const manifestRecord = await readChecked(path.join(path.dirname(data), manifestFile), maxManifestBytes);
  if (expectedDigest !== undefined && (!sha.safeParse(expectedDigest).success || expectedDigest !== manifestRecord.sha256)) {
    throw new Error("清单 SHA-256 与预期不一致。");
  }
  const manifest = manifestSchema.parse(JSON.parse(manifestRecord.contents.toString("utf8")));
  if (manifest.platform !== process.platform || !path.isAbsolute(manifest.workspace) ||
      path.basename(energyWorkspaceFolder("", manifest.workspace)) !== manifest.scope ||
      new Set(manifest.taskIds).size !== manifest.taskIds.length) throw new Error("备份的工作区标识无效。");
  verifiedRecord(manifest, projectMembers(manifest, "", ""));
  const inventory: InventoryRow[] = [];
  for (const entry of (await readdir(data)).sort()) await scan(path.join(data, entry), entry, inventory, false);
  validateNames(inventory);
  const actual = new Map(inventory.map(row => [row.path, row]));
  if (actual.size !== manifest.entries.length || manifest.entries.some(entry => actual.get(entry.path)?.kind !== entry.kind)) {
    throw new Error("备份文件与清单不一致。");
  }
  const catalog = await readCatalog(scopedPath(data, `home/accounts/${manifest.account}/energy-proposals/${manifest.scope}/tasks.json`));
  if (JSON.stringify(idsFromCatalog(catalog)) !== JSON.stringify(manifest.taskIds)) throw new Error("任务索引与备份范围不一致。");
  return { manifest, data, manifestSha256: manifestRecord.sha256 };
}

async function checkedArchive(backup: string, expectedDigest?: string) {
  return checkedSnapshot(path.join(await directory(backup), snapshot), expectedDigest);
}

async function checkFiles(archive: Awaited<ReturnType<typeof checkedSnapshot>>, target?: string) {
  const { manifest, data } = archive;
  for (const entry of manifest.entries) {
    const destination = target && scopedPath(target, entry.path);
    if (entry.kind === "directory") {
      if (destination) await mkdir(destination, { recursive: true, mode: 0o700 });
      continue;
    }
    if (destination) await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    const copied = await readChecked(scopedPath(data, entry.path), Number.MAX_SAFE_INTEGER, destination);
    if (copied.bytes !== entry.bytes || copied.sha256 !== entry.sha256) throw new Error(`文件 SHA-256 或大小与清单不一致：${entry.path}`);
  }
}

function receipt({ manifest, manifestSha256 }: Awaited<ReturnType<typeof checkedArchive>>) {
  const files = manifest.entries.filter((entry): entry is Extract<Entry, { kind: "file" }> => entry.kind === "file");
  return { workspace: manifest.workspace, account: manifest.account, manifestSha256, files: files.length,
    bytes: files.reduce((sum, entry) => sum + entry.bytes, 0), tasks: manifest.taskIds.length };
}

export async function createOfficeWorkspaceBackup(options: NormalizedScope & { platformHome: string; auditHome: string; backup: string }) {
  const workspace = await directory(path.resolve(options.workspace));
  const platformHome = await directory(path.resolve(options.platformHome));
  const auditHome = path.resolve(options.auditHome);
  if (await statMaybe(auditHome)) await directory(auditHome);
  const project = await directory(energyWorkspaceFolder(accountHome(platformHome, options.accountId), workspace));
  const catalogFile = path.join(project, "tasks.json");
  const scope = { ...scopeFor({ ...options, workspace }), taskIds: idsFromCatalog(await readCatalog(catalogFile)) };
  const members = projectMembers(scope, platformHome, auditHome);
  const backup = path.resolve(options.backup);
  if (members.some(member => inside(member.source, backup) || inside(backup, member.source))) throw new Error("备份目录与源数据重叠。");
  let verified: ReturnType<typeof receipt> | undefined;
  await freshSnapshot(backup, async stage => {
    const data = path.join(stage, archiveData);
    await mkdir(data, { mode: 0o700 });
    const before = await scopeInventory(members);
    const entries = new Map<string, Entry>();
    for (const item of before) {
      for (const parent of directoryParents(item.path)) entries.set(parent, { path: parent, kind: "directory" });
      const target = scopedPath(data, item.path);
      if (item.kind === "directory") {
        await mkdir(target, { recursive: true, mode: 0o700 });
        entries.set(item.path, { path: item.path, kind: "directory" });
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const { bytes, sha256 } = await readChecked(item.source, Number.MAX_SAFE_INTEGER, target);
      entries.set(item.path, { path: item.path, kind: "file", bytes, sha256 });
    }
    const after = await scopeInventory(members);
    if (before.length !== after.length || before.some((row, index) => row.path !== after[index]?.path || !unchanged(row.info, after[index]!.info))
        || JSON.stringify(idsFromCatalog(await readCatalog(catalogFile))) !== JSON.stringify(scope.taskIds)) {
      throw new Error("备份期间项目资料有改动，请退出 CCAGENT 后重试。");
    }
    await writeJsonAtomically(path.join(stage, manifestFile), manifestSchema.parse({ schemaVersion: 1, createdAt: new Date().toISOString(),
      ...scope, entries: [...entries.values()].sort((a, b) => a.path.localeCompare(b.path)) }));
    const archive = await checkedSnapshot(stage);
    await checkFiles(archive);
    verified = receipt(archive);
  });
  return verified!;
}

export async function verifyOfficeWorkspaceBackup(backup: string, expectedDigest?: string) {
  const archive = await checkedArchive(path.resolve(backup), expectedDigest);
  await checkFiles(archive);
  return receipt(archive);
}

export async function restoreOfficeWorkspaceBackup(options: NormalizedScope & { backup: string; destination: string; expectedDigest?: string }) {
  const backup = path.resolve(options.backup), destination = path.resolve(options.destination), workspace = path.resolve(options.workspace);
  if (inside(backup, destination) || inside(destination, backup) || inside(destination, workspace) || inside(workspace, destination)) {
    throw new Error("恢复目录与备份或原工作区重叠。");
  }
  if (await statMaybe(workspace)) await directory(workspace);
  const archive = await checkedArchive(backup, options.expectedDigest);
  const scope = scopeFor({ accountId: options.accountId, workspace });
  if (!samePath(archive.manifest.workspace, workspace) || scope.account !== archive.manifest.account || scope.auditScope !== archive.manifest.auditScope) {
    throw new Error("恢复范围必须对应原账户及原工作区路径。");
  }
  await freshSnapshot(destination, async stage => {
    await checkFiles(archive, stage);
    await mkdir(path.join(stage, inputs), { recursive: true, mode: 0o700 });
    await writeJsonAtomically(path.join(stage, "restored.json"), { ...receipt(archive), restoredAt: new Date().toISOString() });
  });
  return { ...receipt(archive), home: path.join(destination, snapshot, "home"), projectInputs: path.join(destination, snapshot, inputs) };
}
