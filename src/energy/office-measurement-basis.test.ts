import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { approveOfficeDatabaseBaseline } from "./office-database-baseline.js";
import { measurementData } from "./office-measurement-basis.js";
import { EnergyWorkbench } from "./workbench.js";

async function setup(hooks: import("node:test").TestContext) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ccagent-measurement-basis-"));
  hooks.after(() => rm(folder, { recursive: true, force: true }));
  const workbench = new EnergyWorkbench(path.join(folder, "account"), folder, path.resolve(import.meta.dirname, "../../web"));
  const context = { signal: new AbortController().signal, assertCurrent: async () => {} };
  return { workbench, context };
}

test("signed field sources apply only to matching current data, and unresolved inputs block derived prefill", () => {
  const values = {
    projectName: "测试办公楼", facilityUse: "公共办公", buildingArea: "1200", baselineYear: "2025",
    electricityKwh: "100000", electricityCost: "82000", waterM3: "2220",
  };
  const provenance = { waterM3: "原始账单", electricityCost: "电费账单" };
  const evidence = Object.fromEntries(Object.entries({
    buildingArea: "面积核定表", baselineYear: "账单覆盖年度", electricityKwh: "电量台账",
    waterM3: "水量核定单", electricityCost: "电费核定单",
  }).map(([key, source]) => [key, { source, date: "2026-01-05", kind: "actual" as const }]));
  const fixture = { revision: 0, values, provenance, conflicts: [] };
  const approved = approveOfficeDatabaseBaseline(fixture, {
    revision: 0, reviewer: "核定工程师", boundary: "办公楼用水与供电总表",
    periodStart: "2025-01-01", periodEnd: "2025-12-31", evidence,
  });
  const stored = { provenance, evidence: {}, databaseBaselines: [approved],
    state: { revision: 0, values, edits: {}, exhibits: [], messages: [], conflicts: [], sources: [], savedAt: null } };
  const data = measurementData(stored, true);
  assert.match(data.surveySources.baselineWater ?? "", /已签认.*v1.*水量核定单/u);
  assert.match(data.surveySources.basisElectricityPrice ?? "", /电费核定单/u);
  const changed = measurementData({ ...stored, state: { ...stored.state, values: { ...values, waterM3: "2221" }, conflicts: [
    { id: "expense", field: "electricityCost", label: "电费", options: [] },
  ] } }, true);
  assert.equal(changed.surveySources.baselineWater, "原始账单");
  assert.equal(changed.state.values.electricityCost, undefined);
  assert.equal(changed.calculations.basisElectricityPrice, undefined);
  assert.equal(stored.state.values.electricityCost, "82000");
});

test("conversation cards leave unknown water inputs blank instead of filling the sample", async hooks => {
  const { workbench, context } = await setup(hooks);
  const saving = await workbench.mutate("chat", { message: "打开节水改造参数卡", revision: 0 }, context);
  assert.equal(saving.waterSaving?.status, "choose");
  assert.equal(saving.waterSaving.inputs.baselineM3, undefined);
  assert.deepEqual(saving.waterSaving.inputs.toilets, []);

  const rain = await workbench.mutate("chat", { message: "打开雨水回用参数卡", revision: saving.state.revision }, context);
  assert.equal(rain.rainwater?.status, "choose");
  assert.equal(rain.rainwater.inputs.mode, "simulated");
  assert.equal(rain.rainwater.inputs.baselineM3, undefined);
  assert.equal(rain.rainwater.inputs.city, undefined);
});

test("database values prefill the draft, retain their sources, and stay pending until the latest review is confirmed", async hooks => {
  const { workbench, context } = await setup(hooks);
  const project = {
    projectName: "测试办公楼", electricityPrice: "0.8", lamp1Count: "10", lamp1BeforeW: "60",
    lamp1AfterW: "30", lamp1UnitCost: "30", lamp1Hours: "600", lightingInstallationUnitCost: "40",
  };
  const saved = await workbench.mutate("survey-save", { revision: 0, values: project }, context);
  const start = async (revision: number) => workbench.mutate("chat", { message: "打开照明优化参数卡", revision }, context);
  const opened = await start(saved.state.revision);
  const card = opened.lightingOptimization!;
  assert.equal(card.status, "choose");
  assert.equal(card.inputs.groups[0]?.count, 10);
  assert.match(card.sources["groups.lamp1.beforeW"] ?? "", /手动填写/u);
  const command = (op: string, active: typeof card, inputs?: typeof card.inputs) => ({
    op, id: active.id, lightingOptimizationRevision: active.revision, ...(inputs && { inputs }),
  });
  await assert.rejects(workbench.mutate("lighting-optimization", command("confirm", card), context), { code: "ENERGY_LIGHTING_OPTIMIZATION_CONFIRM" });
  const updated = structuredClone(card.inputs);
  updated.groups[0]!.candidates![0]!.unitCost = 33;
  const checked = await workbench.mutate("lighting-optimization", command("review", card, updated), context);
  assert.equal(checked.lightingOptimization?.result, undefined);
  const candidateId = updated.groups[0]!.candidates![0]!.id;
  assert.equal(checked.lightingOptimization?.sources[`candidates.${candidateId}.unitCost`], "本次输入");
  assert.match(checked.lightingOptimization?.sources[`candidates.${candidateId}.afterW`] ?? "", /手动填写/u);
  assert.match(checked.lightingOptimization?.sources["groups.lamp1.beforeW"] ?? "", /手动填写/u);

  const revised = await workbench.mutate("survey-save", {
    revision: checked.state.revision, values: { ...project, lamp1Count: "12" },
  }, context);
  await assert.rejects(workbench.mutate("lighting-optimization", command("confirm", checked.lightingOptimization!), context),
    { code: "ENERGY_TOOL_INPUTS_CHANGED" });
  const fresh = await workbench.mutate("lighting-optimization", command("refresh", checked.lightingOptimization!), context);
  assert.equal(fresh.lightingOptimization?.inputs.groups[0]?.count, 12);
  assert.equal(fresh.lightingOptimization?.id, card.id);
  assert.equal(fresh.lightingOptimization?.revision, checked.lightingOptimization!.revision + 1);
  assert.equal(fresh.state.revision, revised.state.revision + 1);
  const reviewed = await workbench.mutate("lighting-optimization", command("review", fresh.lightingOptimization!, fresh.lightingOptimization!.inputs), context);
  await workbench.mutate("survey-save", { revision: reviewed.state.revision, values: { ...project, lamp1Count: "12", buildingArea: "1200" } }, context);
  const confirmed = await workbench.mutate("lighting-optimization", command("confirm", reviewed.lightingOptimization!), context);
  assert.equal(confirmed.lightingOptimization?.status, "done");
  assert.equal(confirmed.lightingOptimization?.result?.annualSavingKwh, 216);
});
