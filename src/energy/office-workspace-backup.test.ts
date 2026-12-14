import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { accountHome } from "../platform/account.js";
import { auditProcessingScopeKey } from "../services/data/audit-report-processing.js";
import { OfficeEnergyTasks } from "./office-task-catalog.js";
import { OfficePortfolioReview } from "./office-portfolio-review.js";
import { createOfficeWorkspaceBackup, restoreOfficeWorkspaceBackup, verifyOfficeWorkspaceBackup } from "./office-workspace-backup.js";
import { energyWorkspaceFolder } from "./office-workbench-input.js";

const ownedTask = "5aa66b5e-9a54-44a9-a840-f4170407a05b";
const otherTask = "a9476f53-53e9-4c12-8353-2d7e30cd54bf";
const schemeId = "c589564a-d2b7-4870-8d31-98eedb93ee41";
const auditId = "89f76ea8-c4f1-4f20-bb6a-87c22503ea5b";
const accountId = "fabricated-backup-user";
const foreignId = "fabricated-unrelated-user";

async function put(filename: string, data: string | Buffer) {
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, data);
}

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccae-rehearse-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, "客户虚构工作区");
  const platformHome = path.join(root, "platform-source"), auditHome = path.join(root, "audit-source");
  const owner = accountHome(platformHome, accountId);
  const base = energyWorkspaceFolder(owner, workspace), task = energyWorkspaceFolder(owner, workspace, ownedTask);
  const auditScope = auditProcessingScopeKey(accountId, workspace);
  const auditRoot = path.join(auditHome, "data-processing", auditScope);
  const report = Buffer.from([0x50, 0x4b, 0x09, 0x09, 0x2e, 0xf0]);
  const catalog = { tasks: [{ id: ownedTask, title: "虚构验收任务" }], deleting: [] };
  const bareScheme = { id: schemeId, schemaVersion: 1, revision: 2, approval: { candidateId: "C1", reviewer: "演练签认" } };
  const fingerprint = createHash("sha256").update(JSON.stringify(bareScheme)).digest("hex");
  const document = path.join(task, "report-composition", "outputs", schemeId, "report.docx");
  const required = [
    [path.join(base, "tasks.json"), JSON.stringify(catalog)],
    [path.join(base, "database", "products.json"), '{"products":[]}'],
    [path.join(task, "schemes", schemeId + ".json"), JSON.stringify({ ...bareScheme, fingerprint })],
    [path.join(task, "mv", schemeId + ".json"), '{"fakeMeasured":1200}'],
    [path.join(task, "survey-staging", "batch", "file.json"), '{"facts":[{"field":"waterM3","value":"100"}]}'],
    [path.join(task, "project-library", "items", "甲方票据.pdf"), "fictional source"],
    [document, report],
    [path.join(platformHome, "energy-report-templates", path.basename(base) + ".json"), '{"version":"test-template"}'],
    [path.join(auditRoot, auditId + ".json"), '{"status":"completed","fields":[{"id":"manual-review"}]}'],
    [path.join(auditRoot, auditId + ".source"), "fictional audit"],
    [path.join(workspace, "合同能源资料", "原始票据.pdf"), "fictional invoice"],
    [path.join(workspace, ".ccagent", "energy", "rainfall", "区站.csv"), "date,amount\n2026-01-01,2\n"],
  ] as const;
  const excluded = [
    path.join(platformHome, "platform", "session.json"),
    path.join(owner, "settings.json"),
    path.join(workspace, ".env"),
    path.join(energyWorkspaceFolder(owner, workspace, otherTask), "office.json"),
    path.join(energyWorkspaceFolder(accountHome(platformHome, foreignId), workspace), "office.json"),
    path.join(auditHome, "data-processing", auditProcessingScopeKey(foreignId, workspace), auditId + ".source"),
  ];
  await Promise.all(required.map(([name, bytes]) => put(name, bytes)));
  await Promise.all(excluded.map(name => put(name, "DO NOT COPY")));
  await put(path.join(task, "office.json.transaction"), "");
  return { root, workspace, platformHome, auditHome, base, task, auditScope, auditRoot, document, accountId, report, catalog,
    fingerprint, required, backup: path.join(root, "备份") };
}

test("offline scoped project backup stages a byte-for-byte restore into a new data home", async t => {
  const common = await fixture(t);
  const created = await createOfficeWorkspaceBackup(common);
  const verified = await verifyOfficeWorkspaceBackup(common.backup, created.manifestSha256);
  assert.deepEqual(created, verified);
  assert.equal(created.files, common.required.length);
  assert.equal(created.tasks, 1);
  const destination = path.join(common.root, "已核验恢复");
  const restored = await restoreOfficeWorkspaceBackup({ ...common, destination, expectedDigest: created.manifestSha256 });
  const owner = accountHome(restored.home, accountId);
  const base = energyWorkspaceFolder(owner, common.workspace), task = energyWorkspaceFolder(owner, common.workspace, ownedTask);
  const migrated = new OfficeEnergyTasks(owner, common.workspace, path.resolve("web"));
  assert.deepEqual((await migrated.list()).tasks, common.catalog.tasks);
  const signed = await new OfficePortfolioReview(path.join(task, "schemes")).read(schemeId);
  assert.equal(signed.fingerprint, common.fingerprint);
  assert.deepEqual(await readFile(path.join(task, "report-composition", "outputs", schemeId, "report.docx")), common.report);
  assert.equal(await readFile(path.join(task, "mv", schemeId + ".json"), "utf8"), '{"fakeMeasured":1200}');
  assert.equal(await readFile(path.join(task, "survey-staging", "batch", "file.json"), "utf8"), '{"facts":[{"field":"waterM3","value":"100"}]}');
  assert.equal(await readFile(path.join(task, "project-library", "items", "甲方票据.pdf"), "utf8"), "fictional source");
  assert.equal(await readFile(path.join(restored.home, "energy-report-templates", path.basename(base) + ".json"), "utf8"), '{"version":"test-template"}');
  assert.equal(await readFile(path.join(restored.home, "data-processing", common.auditScope, auditId + ".source"), "utf8"), "fictional audit");
  assert.equal(await readFile(path.join(restored.projectInputs, "合同能源资料", "原始票据.pdf"), "utf8"), "fictional invoice");
  assert.equal(await readFile(path.join(restored.projectInputs, ".ccagent", "energy", "rainfall", "区站.csv"), "utf8"), "date,amount\n2026-01-01,2\n");
  for (const name of [path.join(restored.home, "platform", "session.json"), path.join(owner, "settings.json"),
    path.join(restored.projectInputs, ".env"), path.join(energyWorkspaceFolder(owner, common.workspace, otherTask), "office.json"),
    path.join(energyWorkspaceFolder(accountHome(restored.home, foreignId), common.workspace), "office.json"),
    path.join(restored.home, "data-processing", auditProcessingScopeKey(foreignId, common.workspace), auditId + ".source"),
    path.join(task, "office.json.transaction")]) {
    await assert.rejects(access(name), { code: "ENOENT" });
  }
  await assert.rejects(restoreOfficeWorkspaceBackup({ ...common, destination }), /目标目录已存在/u);
  await assert.rejects(restoreOfficeWorkspaceBackup({ ...common, destination: path.join(common.root, "wrong-account"), accountId: foreignId }), /原账户/u);
  await assert.rejects(restoreOfficeWorkspaceBackup({ ...common, destination: path.join(common.root, "wrong-workspace"),
    workspace: path.join(common.root, "另一个原项目") }), /原账户及原工作区/u);
});

test("backup refuses a modified payload or manifest and removes only its own staging files", async t => {
  const common = await fixture(t);
  const created = await createOfficeWorkspaceBackup(common);
  const source = path.join(common.backup, "snapshot");
  const manifestPath = path.join(source, "manifest.json");
  const original = await readFile(manifestPath);
  const manifest = JSON.parse(original.toString("utf8"));
  const entry = manifest.entries.find((row: { path: string }) => row.path.endsWith("report.docx"));
  const document = path.join(source, "payload", ...entry.path.split("/"));
  await writeFile(document, Buffer.from([0x50, 0x4b, 0x09, 0x09, 0x2e, 0xf1]));
  await assert.rejects(verifyOfficeWorkspaceBackup(common.backup, created.manifestSha256), /SHA-256/u);
  const destination = path.join(common.root, "拒绝发布");
  await assert.rejects(restoreOfficeWorkspaceBackup({ ...common, destination }), /SHA-256/u);
  await assert.rejects(access(destination), { code: "ENOENT" });
  assert.deepEqual(await readFile(common.document), common.report);
  await writeFile(document, common.report);
  for (const injected of ["../outside", "home/accounts/CON.txt", "home/accounts/x.txt:alternate", "C:\\Temp\\wrong"]) {
    await writeFile(manifestPath, JSON.stringify({ ...manifest, entries: [...manifest.entries, { ...entry, path: injected }] }));
    await assert.rejects(restoreOfficeWorkspaceBackup({ ...common, destination }), /Windows 不安全/u);
    await assert.rejects(access(destination), { code: "ENOENT" });
  }
  await assert.rejects(verifyOfficeWorkspaceBackup(common.backup, created.manifestSha256), /清单 SHA-256/u);
  await writeFile(manifestPath, original);
  await put(path.join(source, "payload", "unlisted-file"), "unlisted");
  await assert.rejects(verifyOfficeWorkspaceBackup(common.backup), /文件与清单不一致/u);
});

test("backup blocks links, hard links and unfinished work inside the selected scope", async t => {
  const common = await fixture(t);
  const jump = path.join(common.task, "linked-data");
  await symlink(common.auditRoot, jump, "junction");
  await assert.rejects(createOfficeWorkspaceBackup(common), /路径含链接/u);
  await rm(jump, { force: true, recursive: true });
  const alias = path.join(common.task, "hard-linked-report");
  await link(common.document, alias);
  await assert.rejects(createOfficeWorkspaceBackup(common), /路径含链接/u);
  await rm(alias);
  const lock = path.join(common.task, "office.json.transaction.lock");
  await mkdir(lock);
  await assert.rejects(createOfficeWorkspaceBackup(common), /未完成的写入/u);
  await rm(lock, { recursive: true });
  const audit = path.join(common.auditRoot, auditId + ".json");
  await writeFile(audit, '{"status":"extracting"}');
  await assert.rejects(createOfficeWorkspaceBackup(common), /审计报告仍在处理/u);
  assert.equal(await readFile(audit, "utf8"), '{"status":"extracting"}');
  await assert.rejects(access(common.backup), { code: "ENOENT" });
});
