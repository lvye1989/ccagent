import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { read } from "xlsx";
import { OfficeDraftStore } from "./office-draft-store.js";
import { buildFeedbackExport } from "./office-feedback-export.js";
import { queryFeedback, recordCardFeedback, recordSurveyFeedback, surveyBefore, type FeedbackJournal } from "./office-feedback-log.js";
import { toolCards } from "./office-tool-runtime.js";
import type { OfficeToolId } from "./office-chat-intent.js";

const signal = new AbortController().signal;
const ctx = { signal, assertCurrent: async () => {}, actor: "local-test-account" };
async function fixture(t: TestContext) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ccagent-feedback-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = new OfficeDraftStore(folder);
  const draft = await store.read();
  const query = (params = "", log = draft.feedbackLog) => queryFeedback(store.file, log, new URLSearchParams(params), signal);
  return { folder, store, draft, query };
}

test("saved corrections are atomic, ignore equivalent numbers, preserve zero and distinguish reverting a correction", async t => {
  const { store, draft, query } = await fixture(t);
  const save = async (value: string) => {
    draft.state.values.buildingArea = value;
    await store.commit(draft, draft.state.revision, ctx, new Map(), undefined, "保存调研");
  };
  const stale = await store.read();
  await save("0");
  await save("0.0");
  await save("220");
  await save("0");
  await save("");
  await assert.rejects(store.commit(stale, 0, ctx, new Map(), undefined, "保存调研"));
  const saved = (await store.read()).feedbackLog!;
  assert.equal(saved.recent.length, 4);
  assert.doesNotMatch(JSON.stringify(saved), /local-test-account/u);
  assert.deepEqual((await query("", saved)).items.map(row => [row.after, row.change]), [
    ["", "清除"], ["0", "修正"], ["220", "修正"], ["0", "新增"],
  ]);
  const duplicate: FeedbackJournal = { ...saved, recent: [...saved.recent, ...saved.recent] };
  assert.equal((await query("", duplicate)).counts.total, 4);
  const sample = saved.recent[0]!;
  sample.time = "2026-12-16T16:00:00.000Z";
  const single = { recent: [sample], blocks: [] };
  assert.equal((await query("to=2026-12-16", single)).counts.total, 0);
  assert.equal((await query("from=2026-12-17&to=2026-12-17", single)).counts.total, 1);
});

test("a task can page past its recent history, reject a damaged block and export text without executing formulas", async t => {
  const { folder, store, draft, query } = await fixture(t);
  for (let i = 0; i < 260; i++) {
    const before = surveyBefore(draft);
    draft.state.values.projectName = i === 259 ? '=HYPERLINK("example")' : "第" + i + "次";
    await recordSurveyFeedback(store.file, draft, before, "保存调研");
    draft.state.revision++;
  }
  assert.equal(draft.feedbackLog!.recent.length, 4);
  assert.equal(draft.feedbackLog!.blocks.length, 1);
  assert.equal((await query("offset=259")).items[0]?.after, "第0次");
  const data = { ...await query("limit=1&format=xlsx"), taskId: "demo" };
  assert.equal(data.items.length, 260);
  const sheet = read(buildFeedbackExport(data, "xlsx").data).Sheets["数据回流日志"]!;
  assert.equal(sheet.I2.f, undefined);
  assert.equal(sheet.I2.v, draft.state.values.projectName);
  assert.match(buildFeedbackExport(data, "csv").data.toString(), /"'=HYPERLINK/u);
  assert.equal(JSON.parse(buildFeedbackExport(data, "json").data.toString()).items[0].after, draft.state.values.projectName);
  await writeFile(path.join(folder, "feedback-log", draft.feedbackLog!.blocks[0] + ".json"), "[]");
  await assert.rejects(query(), { code: "ENERGY_FEEDBACK_ARCHIVE" });
});

test("six confirmation cards count only submitted changes from first prefill to final confirmation", async t => {
  const { store, draft, query } = await fixture(t);
  const fields: Record<OfficeToolId, string> = {
    "solar-pv": "solarPanelWp", rainwater: "unitCost", "lighting-optimization": "installationUnitCost",
    "monitoring-platform": "investment.total", "transformer-efficiency": "transformerLoadPct", "water-saving": "baselineM3",
  };
  for (const tool of Object.keys(fields) as OfficeToolId[]) {
    const field = fields[tool];
    const input = (value: number) => tool === "monitoring-platform" ? { investment: { total: value } } : { [field]: value };
    const step = async (op: string, status: string, inputs: object) => {
      const last = structuredClone(draft);
      Object.assign(draft.state, { [toolCards[tool]]: { inputs, id: tool + "-test", sources: { [field]: op === "start" ? "数据库" : "本次输入" }, status } });
      await recordCardFeedback(store.file, draft, last, tool, { op, inputs }, ctx.actor);
      draft.state.revision++;
    };
    await step("start", "choose", { ...input(20), hidden: 10 });
    await step("review", "review", input(25));
    await step("cancel", "cancelled", input(25));
    await step("start", "choose", { ...input(20), hidden: 10 });
    await step("review", "review", input(30));
    await step("edit", "choose", input(30));
    await step("review", "review", input(40));
    assert.equal((await query("tool=" + tool)).counts.total, 0);
    await step("confirm", "done", input(40));
    await step("confirm", "done", input(40));
    const result = await query("tool=" + tool);
    assert.equal(result.counts.total, 1);
    const row = result.items[0]!;
    assert.deepEqual([row.field, row.before, row.after, row.source, row.newSource], [field, "20", "40", "数据库", "本次输入"]);
  }
  assert.equal((await query()).counts.corrections, 6);
});

test("lighting groups match by ID when reordered and keep per-candidate provenance", async t => {
  const { store, draft, query } = await fixture(t);
  const group = (id: string, watts: number) => ({ id, name: "灯组" + id, candidates: [{ id: "c" + id, afterW: watts }] });
  const original = { groups: [group("1", 25), group("2", 30)] };
  const inputs = { groups: [group("2", 30), group("1", 20)] };
  const card = { id: "lighting", status: "choose", inputs: original, sources: { "candidates.c1.afterW": "图纸" } };
  Object.assign(draft.state, { lightingOptimization: card });
  for (const status of ["review", "done"]) {
    const last = structuredClone(draft);
    Object.assign(card, { status, inputs, sources: {} });
    await recordCardFeedback(store.file, draft, last, "lighting-optimization", { op: status, inputs });
  }
  const data = await query();
  assert.equal(data.counts.total, 1);
  assert.equal(data.items[0]?.source, "图纸");
  assert.equal(data.items[0]?.field, "groups.1.candidates.c1.afterW");
});
