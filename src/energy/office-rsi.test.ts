import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { AuditProcessingRun } from "../services/data/audit-report-processing.js";
import { OfficeDraftStore } from "./office-draft-store.js";
import { recordCardFeedback } from "./office-feedback-log.js";
import { extractionEvents, rsiArchive, splitGroups } from "./office-rsi-archive.js";
import { baselineDifferences, evaluateRsi } from "./office-rsi-eval.js";
import { recordRoute } from "./office-rsi-journal.js";
import { OfficeEnergyTasks } from "./office-task-catalog.js";
import { energyWorkspaceFolder } from "./office-workbench-input.js";
import { enforceReportValidation, ReportPreflightError, validateNamedReportTables } from "./report-checklist.js";

const signal = new AbortController().signal;
const assertCurrent = async () => {};
async function setup(t: TestContext) {
  const home = await mkdtemp(path.join(os.tmpdir(), "rsi-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const tasks = new OfficeEnergyTasks(home, home, "web");
  const create = async () => (await tasks.create(assertCurrent, signal)).taskId;
  const audits: AuditProcessingRun[] = [];
  const query = (params = "", catalog = tasks) => rsiArchive(catalog, async () => audits, new URLSearchParams(params), signal);
  return { tasks, create, query, audits, home };
}

function report(): AuditProcessingRun {
  const at = "2025-01-01T00:00:00.000Z";
  const field = { id: "area", fieldId: "buildingArea", value: "1200", label: "建筑面积", unit: "㎡",
    reportedValue: "1200", confidence: 0.91, reviewable: true, reasons: [], evidence: { chunkId: "a",
      section: "概况", page: 1, startLine: 1, endLine: 2, quote: "不可导出原文" } };
  return { id: randomUUID(), createdAt: at, updatedAt: at, name: "私有项目名称", revision: 2, parser: "markdown",
    notices: [], status: "completed", fields: [{ ...field, status: "accepted", humanReview: {
      reviewerId: "私有账号", reviewedAt: at, inputRevision: 1, inputStatus: "review", outcome: "approve",
      proposed: { ...field, id: "old", value: "120" }, verified: field, alternatives: [] } }] };
}

test("one reviewed extraction is linked across renamed tasks without copying labels, with account and workspace isolation", async t => {
  const { tasks, create, query, audits, home } = await setup(t);
  const audit = report();
  audits.push(audit);
  const ids = [await create(), await create()];
  for (const id of ids) {
    const filled = await tasks.use(id, true, bench => bench.fillSurveyFromAudit(audit, { signal, assertCurrent }));
    assert.equal(filled.applied, 1);
  }
  const first = await query("kind=extraction");
  assert.equal(first.total, 1);
  assert.equal(first.items[0]!.projectIds.length, 2);
  assert.equal(first.items[0]!.evidence, "reviewed");
  assert.equal(first.items[0]!.confidence, 0.91);
  assert.deepEqual(JSON.parse(JSON.stringify(first.items[0]!.correction)), { value: "1200", unit: "㎡" });
  assert.doesNotMatch(JSON.stringify(first), /不可导出原文|私有账号|私有项目名称/u);
  const related = first.projects.filter(row => ids.includes(row.taskId));
  assert.equal(new Set(related.map(row => row.splitGroup)).size, 1);
  assert.equal(new Set(related.map(row => row.projectId)).size, 2);
  const project = related[0]!.projectId;
  assert.equal((await query("projectId=" + project)).total, 2);
  await tasks.rename(ids[0]!, "新名称", assertCurrent, signal);
  assert.deepEqual(await query("kind=extraction", new OfficeEnergyTasks(home, home, "web")), first);
  for (const other of [new OfficeEnergyTasks(home + "/b", home, "web"), new OfficeEnergyTasks(home, home + "/b", "web")]) {
    const isolated = await rsiArchive(other, async () => [], new URLSearchParams(), signal);
    assert.equal(isolated.total, 0);
  }
  await tasks.delete(ids[0]!, assertCurrent, signal);
  assert.equal((await query("kind=extraction")).items[0]!.projectIds.length, 1);
  audits.length = 0;
  assert.equal((await query("kind=extraction")).total, 0);
});

test("repeated uploads of the same bytes keep distinct human reviews in one split", async t => {
  const { tasks, create, query, audits } = await setup(t);
  for (const id of [await create(), await create()]) {
    const audit = { ...report(), sourceFingerprint: "a".repeat(64) };
    audits.push(audit);
    await tasks.use(id, true, bench => bench.fillSurveyFromAudit(audit, { signal, assertCurrent }));
  }
  const result = await query("kind=extraction");
  assert.equal(result.total, 2);
  assert.ok(result.items.every(row => row.projectIds.length === 1));
  assert.notDeepEqual(result.items[0]!.projectIds, result.items[1]!.projectIds);
  assert.equal(new Set(result.projects.filter(p => p.taskId !== "default").map(p => p.splitGroup)).size, 1);
  assert.equal((await query("runId=" + audits[0]!.id)).counts.correction, 1);
});

test("absence of review stays unlabeled and related tasks share a transitive split group", () => {
  const audit = report();
  delete audit.fields[0]!.humanReview;
  const [sample] = extractionEvents(audit);
  assert.equal(sample?.evidence, "unverified");
  assert.equal(sample?.outcome, null);
  const groups = splitGroups(["a","b","c","d"].map(id => ({ taskId: id, projectId: id,
    associations: ["a","b"].includes(id) ? ["shared"] : [] })), new Map([["x", new Set(["b","c"])]]));
  assert.equal(groups[0]!.splitGroup, groups[2]!.splitGroup);
  assert.notEqual(groups[0]!.splitGroup, groups[3]!.splitGroup);
});

test("unchanged confirmation is a sample, duplicate confirmation and stale saves add nothing", async t => {
  const { create, query, home } = await setup(t);
  const store = new OfficeDraftStore(energyWorkspaceFolder(home, home, await create()));
  const draft = await store.read();
  const step = async (op: string, status: string) => {
    const previous = structuredClone(draft);
    const inputs = { unitCost: 100, dailyRainCsv: "rainfall-private" };
    Object.assign(draft.state, { rainwater: { inputs, id: "same", status, sources: {}, result: { total: 0 } } });
    await recordCardFeedback(store.file, draft, previous, "rainwater", { op, inputs });
  };
  await step("start", "choose");
  await step("review", "review");
  await step("confirm", "done");
  await step("confirm", "done");
  assert.equal((await query()).total, 0);
  await store.commit(draft, 0, { signal, assertCurrent }, new Map());
  await assert.rejects(store.commit(draft, 0, { signal, assertCurrent }, new Map()));
  const result = await query();
  assert.equal(result.total, 1);
  assert.equal(result.items[0]?.evidence, "confirmed");
  assert.deepEqual(result.items[0]?.correction, { fields: [], recommended: [] });
  assert.doesNotMatch(JSON.stringify(result), /rainfall-private/u);
});

test("preflight exceptions and concurrent route logs survive restart, paging, invalid filters and damaged blocks", async t => {
  const { tasks, create, query, home } = await setup(t);
  const task = await create();
  const validation = validateNamedReportTables([], [{ name: "投资" }]);
  await assert.rejects(tasks.use(task, true, async () => enforceReportValidation(validation, "formal", "export")), ReportPreflightError);
  const write = () => tasks.use(task, false, async () => {
    recordRoute("chat", "secret user prompt", { kind: "open", tool: "rainwater", parameters: { city: "hidden-city" } });
  });
  await Promise.all([write(), write(), write()]);
  const page = await query("limit=2");
  assert.equal(page.total, 4);
  assert.equal(page.counts.report, 1);
  assert.deepEqual(page.items[0]?.outcome, { blocked: true });
  assert.doesNotMatch(JSON.stringify(page), /secret user prompt|hidden-city/u);
  const second = await query("limit=2&offset=2&snapshot=" + page.snapshot, new OfficeEnergyTasks(home, home, "web"));
  assert.equal(new Set([...page.items, ...second.items].map(item => item.id)).size, 4);
  for (const p of ["offset=-1","kind=bogus","limit=501","format=json&limit=5","kind=report&kind=decision","origin=simulated","origin=actual&origin=actual"]) {
    await assert.rejects(query(p), { code: "ENERGY_RSI_FILTER" });
  }
  await tasks.use(task, true, async () => {
    for (let i = 0; i < 65; i++) enforceReportValidation(validation, "draft", "export");
  });
  assert.equal((await query("format=json")).total, 69);
  await assert.rejects(query("snapshot=" + page.snapshot), { code: "ENERGY_RSI_CHANGED" });
  const dir = path.join(energyWorkspaceFolder(home, home, task), "rsi-v1");
  const index = JSON.parse(await readFile(path.join(dir, "events.json"), "utf8"));
  await writeFile(path.join(dir, index.journal.blocks[0] + ".json"), "[]");
  await assert.rejects(query(), { code: "ENERGY_RSI_ARCHIVE" });
});

test("the four pinned offline suites match the reviewed baseline and detect metric and corpus drift", async () => {
  const baseline = JSON.parse(await readFile(new URL("./office-rsi-baseline.v1.json", import.meta.url), "utf8"));
  const result = await evaluateRsi();
  assert.deepEqual(baselineDifferences(baseline, result), []);
  assert.equal(result.calibration.status, "validated");
  assert.equal(result.calibration.reversedStatus, "holdout_failed");
  assert.equal(result.reports.missed + result.reports.falseBlocks + result.routing.tools.falseStarts, 0);
  assert.equal(result.extraction.correct, result.extraction.expected);
  result.reports.missed++;
  result.routing.study.digest = "changed";
  assert.deepEqual(baselineDifferences(baseline, result).map(s => s.split(" ")[0]), ["routing.study.digest", "reports.missed"]);
});
