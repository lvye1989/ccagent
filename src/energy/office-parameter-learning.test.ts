import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { writeJsonAtomically } from "../utils/fileTransaction.js";
import type { OfficeToolId } from "./office-chat-intent.js";
import { OfficeDraftStore } from "./office-draft-store.js";
import type { FeedbackEvent } from "./office-feedback-log.js";
import { toolCards } from "./office-tool-runtime.js";
import { energyWorkspaceFolder } from "./office-workbench-input.js";
import { EnergyWorkbench } from "./workbench.js";

const signal = new AbortController().signal;
const ctx = { signal, assertCurrent: async () => {}, actor: "learning-account" };

async function setup(t: TestContext) {
  const home = await mkdtemp(path.join(os.tmpdir(), "energy-learning-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const task = randomUUID();
  const store = new OfficeDraftStore(energyWorkspaceFolder(home, home, task));
  const bench = new EnergyWorkbench(home, home, "web", task);
  const board = async () => {
    const result = await bench.learning(new URLSearchParams(), signal);
    assert("items" in result);
    return result;
  };
  return { store, bench, board };
}

test("each tool applies only an explicitly approved numeric parameter to the matching editable card", async t => {
  const { store, bench, board } = await setup(t);
  const samples: [OfficeToolId, string, string][] = [
    ["water-saving", "targetRatePct", "13.5"],
    ["rainwater", "unitCost", "3201"],
    ["lighting-optimization", "installationUnitCost", "37.85"],
    ["monitoring-platform", "investment.items.monitorCable.unitCost", "4.3"],
    ["solar-pv", "solarPanelWp", "577"],
    ["transformer-efficiency", "electricityPrice", "0.625"],
  ];
  const blank = await store.read();
  const recent = samples.map(([tool, field, after], i): FeedbackEvent => ({
    id: randomUUID(), field, tool, kind: "tool", change: "修正", label: field, unit: "", before: "1", after,
    source: "数据库", newSource: "本次输入", reason: "确认测算", time: new Date().toISOString(),
    actor: "本机用户", operationId: randomUUID(), revision: i + 1,
  }));
  blank.feedbackLog = { recent, blocks: [] };
  blank.state.revision = samples.length;
  await store.commit(blank, 0, ctx, new Map());
  const initial = await board();
  assert.equal(initial.items.length, 6);
  for (const [tool, field, proposed] of samples) {
    const item = initial.items.find(row => row.tool === tool)!;
    assert.equal(item.field, field);
    const previous = await store.read();
    await bench.reviewLearning({ candidateId: item.id, previousId: null, action: "approve" }, ctx);
    const reviewed = await store.read();
    assert.deepEqual(reviewed.state.values, previous.state.values);
    const key = toolCards[tool];
    const card = (await bench.mutate(tool, { op: "start", revision: reviewed.state.revision }, ctx))[key]!;
    const params = new URLSearchParams({ tool, operationId: card.id, cardRevision: String(card.revision) });
    const offer = await bench.learning(params, signal);
    assert("recommendations" in offer);
    assert.equal(offer.recommendations.length, 1, tool);
    const pick = offer.recommendations[0]!;
    assert.equal(pick.value, proposed);
    const filled = (await bench.mutate(tool, { op: "apply-recommendations", id: card.id, [key + "Revision"]: card.revision,
      recommendations: [pick.token], acceptRecommendations: true }, ctx))[key]!;
    assert.equal(filled.status, "choose");
    assert.equal(filled.revision, card.revision + 1);
    assert.equal(filled.result, undefined);
    const expected = structuredClone(card.inputs);
    if (tool === "monitoring-platform") {
      assert("investment" in expected);
      expected.investment.items.find(row => row.id === "monitorCable")!.unitCost = Number(proposed);
    } else {
      Object.assign(expected, { [field]: ["solar-pv", "transformer-efficiency"].includes(tool) ? proposed : Number(proposed) });
    }
    assert.deepEqual(filled.inputs, expected);
    assert.match(filled.sources[field]!, /^学习推荐 · /u);
    await assert.rejects(bench.learning(params, signal), { code: "ENERGY_LEARNING_CHANGED" });
    const same = await bench.learning(new URLSearchParams({ tool, operationId: card.id, cardRevision: String(filled.revision) }), signal);
    assert.deepEqual(same, { recommendations: [] });
  }
  assert.equal((await board()).history.filter(row => row.action === "apply").length, 6);
  assert.equal((await store.read()).feedbackLog?.recent.length, 6);
});

test("a new survey correction needs fresh review, invalid inputs, conflicts and clearance block reuse", async t => {
  const { store, bench, board } = await setup(t);
  async function survey(price: string) {
    const current = await store.read();
    await bench.mutate("survey-save", { revision: current.state.revision, values: { rainUnitCost: price,
      projectName: "测试样本", buildingArea: "13000" } }, ctx);
  }
  await survey("2200");
  const first = await board();
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0]!.samples[0]!.kind, "survey");
  const approve = { action: "approve", candidateId: first.items[0]!.id, previousId: null };
  const concurrent = await Promise.allSettled([bench.reviewLearning(approve, ctx), bench.reviewLearning(approve, ctx)]);
  assert.equal(concurrent.filter(row => row.status === "fulfilled").length, 1);
  await survey("2200");
  assert.equal((await board()).items[0]?.latest?.action, "approve");
  await survey("2350");
  const updated = (await board()).items[0]!;
  assert.equal(updated.latest, undefined);
  assert.equal(updated.supporting, 1);
  assert.equal(updated.value, "2350");
  assert.equal(updated.samples.length, 2);
  await assert.rejects(bench.reviewLearning(approve, ctx), { code: "ENERGY_LEARNING_CHANGED" });
  const blocked = await store.read();
  blocked.state.conflicts = [{ id: randomUUID(), field: "rainUnitCost", label: "报价", options: [] }];
  await writeJsonAtomically(store.file, blocked);
  assert.deepEqual((await board()).items, []);
  blocked.state.conflicts = [];
  blocked.feedbackLog!.recent.at(-1)!.after = "-22";
  await writeJsonAtomically(store.file, blocked);
  assert.deepEqual((await board()).items, []);
  await survey("");
  assert.deepEqual((await board()).items, []);
  await survey("0");
  assert.equal((await board()).items[0]?.value, "0");
  assert.equal((await board()).items[0]?.samples.length, 1);
});
