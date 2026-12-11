import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { strToU8, zipSync } from "fflate";
import { WORD_NS } from "./sourceDocuments.js";
import { EnergyWorkbench } from "./workbench.js";

const context = { signal: new AbortController().signal, assertCurrent: async () => {} };
const values = {
  projectName: "测试办公楼",
  facilityUse: "机关办公",
  buildingArea: "12000",
  baselineYear: "2025",
  electricityKwh: "250000",
  waterM3: "3000",
};

async function fixture(hooks: TestContext) {
  const parent = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(parent, "ccagent-office-agent-workflow-"));
  hooks.after(async () => {
    const resolved = await realpath(directory);
    assert.equal(path.dirname(resolved), parent);
    assert.match(path.basename(resolved), /^ccagent-office-agent-workflow-/u);
    await rm(resolved, { recursive: true, force: true, maxRetries: 5 });
  });
  const account = path.join(directory, "account");
  const workspace = path.join(directory, "workspace");
  const webRoot = path.resolve(import.meta.dirname, "../../web");
  const taskId = randomUUID();
  return { open: (id = taskId) => new EnergyWorkbench(account, workspace, webRoot, id) };
}

function waterSurvey(name: string, waterM3: string) {
  const paragraph = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
  const rows = [["数据项", "填写值", "单位"], ["基准年用水量", waterM3, "m³"]];
  const cells = (row: string[]) => row.map(value => `<w:tc>${paragraph(value)}</w:tc>`).join("");
  const table = `<w:tbl>${rows.map(row => `<w:tr>${cells(row)}</w:tr>`).join("")}</w:tbl>`;
  const document = zipSync({ "word/document.xml": strToU8(
    `<w:document xmlns:w="${WORD_NS}"><w:body>${paragraph("合同能源管理项目调研模板")}${table}</w:body></w:document>`,
  ) });
  return { name, data: Buffer.from(document).toString("base64") };
}

test("the agent reports each missing baseline field and distinguishes an invalid survey input", async hooks => {
  const { open } = await fixture(hooks);
  const workbench = open();
  const blank = await workbench.agentWorkflow();
  assert.equal(blank.revision, 0);
  assert.equal(blank.status, "needs-data");
  assert.deepEqual(new Set(blank.fields.map(field => field.id)), new Set(Object.keys(values)));
  assert.ok(blank.fields.every(field => field.issue === "missing" && !field.value));
  assert.equal(blank.review, undefined);

  const saved = await workbench.mutate("survey-save", {
    revision: blank.revision, values: { ...values, buildingArea: "-1" },
  }, context);
  const invalid = await workbench.agentWorkflow();
  assert.equal(invalid.revision, saved.state.revision);
  assert.equal(invalid.status, "needs-data");
  assert.equal(invalid.fields.find(field => field.id === "buildingArea")?.issue, "invalid");
  assert.ok(invalid.fields.filter(field => field.id !== "buildingArea").every(field => !field.issue));
  await assert.rejects(workbench.confirmAgentWorkflow({ revision: invalid.revision, reviewer: "项目工程师" }, context), { code: "ENERGY_WORKFLOW_DATA" });
  assert.deepEqual(await workbench.agentWorkflow(), invalid);
});

test("a project review persists in its task, survives unrelated edits, and becomes stale after a baseline change", async hooks => {
  const { open } = await fixture(hooks);
  const workbench = open();
  const saved = await workbench.mutate("save", { revision: 0, values }, context);
  assert.equal(saved.state.surveySavedAt, undefined);
  const ready = await workbench.agentWorkflow();
  assert.equal(ready.status, "ready");
  assert.equal(ready.revision, saved.state.revision);
  assert.ok(ready.fields.every(field => !field.issue && field.source));
  await assert.rejects(workbench.confirmAgentWorkflow({ revision: 0, reviewer: "项目工程师" }, context), { code: "ENERGY_REVISION" });

  const confirmation = { revision: ready.revision, reviewer: "项目工程师" };
  const verified = await workbench.confirmAgentWorkflow(confirmation, context);
  assert.equal(verified.status, "verified");
  assert.equal(verified.revision, ready.revision + 1);
  assert.equal(verified.review?.reviewer, "项目工程师");
  assert.ok(Number.isFinite(Date.parse(verified.review?.reviewedAt ?? "")));
  const project = await workbench.view();
  assert.equal(project.state.revision, verified.revision);
  assert.equal(project.state.savedAt, null);
  assert.deepEqual(await open().confirmAgentWorkflow(confirmation, context), verified);
  assert.deepEqual(await open().agentWorkflow(), verified);
  const other = open(randomUUID());
  const otherState = await other.agentWorkflow();
  assert.equal(otherState.status, "needs-data");
  assert.equal(otherState.review, undefined);

  const unrelated = await workbench.mutate("survey-save", {
    revision: verified.revision, values: { ...values, projectAddress: "测试地址" },
  }, context);
  const stillVerified = await workbench.agentWorkflow();
  assert.equal(stillVerified.revision, unrelated.state.revision);
  assert.equal(stillVerified.status, "verified");
  assert.deepEqual(stillVerified.review, verified.review);

  await workbench.mutate("survey-save", {
    revision: stillVerified.revision, values: { ...unrelated.state.values, buildingArea: "12500" },
  }, context);
  const stale = await workbench.agentWorkflow();
  assert.equal(stale.status, "stale");
  assert.equal(stale.fields.find(field => field.id === "buildingArea")?.value, "12500");
  await assert.rejects(workbench.confirmAgentWorkflow({ revision: stillVerified.revision, reviewer: "复核工程师" }, context), { code: "ENERGY_REVISION" });
  const reverified = await workbench.confirmAgentWorkflow({ revision: stale.revision, reviewer: "复核工程师" }, context);
  assert.equal(reverified.status, "verified");
  assert.equal(reverified.review?.reviewer, "复核工程师");
});

test("an unresolved document conflict blocks review, and replacing the original source invalidates a review", async hooks => {
  const { open } = await fixture(hooks);
  const workbench = open();
  const { waterM3, ...otherValues } = values;
  const saved = await workbench.mutate("survey-save", { revision: 0, values: otherValues }, context);
  const firstSource = "基准年水费账单.docx";
  const imported = await workbench.mutate("import", {
    revision: saved.state.revision, files: [waterSurvey(firstSource, waterM3)],
  }, context);
  const ready = await workbench.agentWorkflow();
  assert.equal(ready.revision, imported.state.revision);
  assert.equal(ready.status, "ready");
  assert.equal(ready.fields.find(field => field.id === "waterM3")?.source, firstSource);
  const verified = await workbench.confirmAgentWorkflow({ revision: ready.revision, reviewer: "项目工程师" }, context);

  const conflicting = await workbench.mutate("import", {
    revision: verified.revision, files: [waterSurvey("另一份水费账单.docx", "3500")],
  }, context);
  const blocked = await workbench.agentWorkflow();
  const conflict = conflicting.state.conflicts.find(item => item.field === "waterM3");
  assert.ok(conflict);
  assert.equal(blocked.status, "resolve-conflicts");
  assert.deepEqual(blocked.conflicts, [{ id: conflict.id, label: conflict.label }]);
  await assert.rejects(workbench.confirmAgentWorkflow({ revision: blocked.revision, reviewer: "项目工程师" }, context), { code: "ENERGY_WORKFLOW_CONFLICT" });

  const resolved = await workbench.mutate("resolve", { revision: blocked.revision, conflictId: conflict.id, value: "3500" }, context);
  const restoredValue = await workbench.mutate("survey-save", { revision: resolved.state.revision, values }, context);
  const stale = await workbench.agentWorkflow();
  assert.equal(stale.revision, restoredValue.state.revision);
  assert.deepEqual(stale.conflicts, []);
  assert.equal(stale.status, "stale");
  const field = stale.fields.find(item => item.id === "waterM3");
  assert.equal(field?.value, waterM3);
  assert.equal(field?.source, "手动填写");
});

test("the agent accepts exact matching annual bills and complete monthly totals", async hooks => {
  const { open } = await fixture(hooks);
  const workbench = open();
  const { electricityKwh, waterM3, ...otherValues } = values;
  const bills = {
    ...otherValues,
    historyYear1: "2024", historyElectricityKwh1: "200000",
    historyYear2: "2025", historyElectricityKwh2: electricityKwh,
    historyYear3: "2026", historyElectricityKwh3: "260000",
    ...Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`waterMonth${index + 1}`, "250"])),
  };
  const incomplete = await workbench.mutate("survey-save", { revision: 0, values: bills }, context);
  const missing = await workbench.agentWorkflow();
  assert.equal(missing.status, "needs-data");
  assert.equal(missing.fields.find(field => field.id === "waterM3")?.issue, "missing");

  await workbench.mutate("survey-save", {
    revision: incomplete.state.revision, values: { ...bills, waterMonth12: "250" },
  }, context);
  const ready = await workbench.agentWorkflow();
  assert.equal(ready.status, "ready");
  for (const [id, expected] of Object.entries({ electricityKwh, waterM3 })) {
    const field = ready.fields.find(item => item.id === id);
    assert.equal(field?.value, expected);
    assert.ok(field?.source);
  }
});
