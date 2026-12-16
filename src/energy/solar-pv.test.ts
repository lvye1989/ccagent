import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { distributedPhotovoltaicTool } from "../tools/distributedPhotovoltaicTool.js";
import { SOLAR_PV_TOOL_REQUEST } from "./office-chat-intent.js";
import { calculateOfficeFields } from "./office-formulas.js";
import { pvInvestmentByArea } from "./office-pv.js";
import { calculateSolarPv, compareSolarPvMethods, reviewSolarPvInputs } from "./solar-pv.js";
import { EnergyWorkbench, publicEnergySnapshot } from "./workbench.js";

test("solar measurement reuses proposal figures for a combination of three placements", () => {
  const inputs = reviewSolarPvInputs({
    solarRoofCapacityKw: "40 kWp", solarRoofUnitCost: "1.9 元/Wp",
    solarGroundCapacityKw: "30", solarGroundUnitCost: "2.7",
    solarWallCapacityKw: "20", solarWallUnitCost: "3.5",
  });
  const result = calculateSolarPv(inputs);
  assert.equal(result.status, "complete");
  assert.equal(result.calculations.solarCapacityKw?.value, 90);
  assert.equal(result.calculations.solarGenerationKwh?.value, 99_000);
  assert.equal(result.calculations.solarSelfUseKwh?.value, 79_200);
  assert.equal(result.calculations.solarRoofInvestment?.value, 76_000);
  assert.equal(result.calculations.solarGroundInvestment?.value, 81_000);
  assert.equal(result.calculations.solarWallInvestment?.value, 70_000);
  assert.equal(result.calculations.solarInvestmentUsed?.value, 227_000);
  const proposal = calculateOfficeFields(inputs);
  for (const [id, calculated] of Object.entries(result.calculations)) assert.deepEqual(calculated, proposal[id]);
  assert.equal(result.calculations.totalInvestment, undefined);
});

test("automatic sizing uses existing defaults and retains a pending wall price", () => {
  const roof = calculateSolarPv(reviewSolarPvInputs({ solarAnnualElectricityKwh: "88,000 kWh" }));
  assert.equal(roof.status, "complete");
  assert.equal(roof.calculations.solarInvestmentUsed?.value, 103_740);
  const wall = calculateSolarPv(reviewSolarPvInputs({ solarAnnualElectricityKwh: "88000", solarMountType: "立面", solarWallUnitCost: " " }));
  assert.equal(wall.status, "partial");
  assert.equal(wall.calculations.solarMountTypeUsed?.displayValue, "建筑墙面");
  assert.equal(wall.calculations.solarRoofInvestment?.value, 0);
  assert.equal(wall.calculations.solarInvestmentUsed?.value, null);
  assert.ok(wall.calculations.solarInvestmentUsed?.missing.includes("solarWallUnitCost"));
  assert.equal(wall.calculations.solarGenerationKwh?.value, roof.calculations.solarGenerationKwh?.value);
});

test("solar input review rejects invalid and non-measurement fields", () => {
  assert.throws(() => reviewSolarPvInputs({ solarGroundCapacityKw: "-3" }), /地面光伏装机容量/u);
  assert.throws(() => reviewSolarPvInputs({ solarDaytimeLoadPct: "110%" }), /白天用电占比/u);
  assert.throws(() => reviewSolarPvInputs({ solarEquivalentHours: "9500h" }), /光伏年等效利用小时数/u);
  assert.throws(() => reviewSolarPvInputs({ solarMountType: "屋顶、地面" }), /组合铺设/u);
  assert.throws(() => reviewSolarPvInputs({ solarInvestment: "76000" }), /不支持的参数/u);
});

test("solar card prefills survey data and preserves the proposal through result confirmation", async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-solar-pv-")));
  try {
    const context = { signal: new AbortController().signal, assertCurrent: async () => {} };
    const workspace = path.join(home, "workspace");
    const workbench = new EnergyWorkbench(home, workspace, "");
    const saved = await workbench.mutate("save", { revision: 0, values: {
      historyElectricityKwh1: "84000", historyElectricityKwh2: "88000", historyElectricityKwh3: "92000",
      solarRoofSetup: "西侧建筑立面", solarWallUnitCost: "3.5", solarTargetDaytimeCoveragePct: "70%",
    } }, context);
    const opened = await workbench.mutate("chat", { revision: saved.state.revision, message: SOLAR_PV_TOOL_REQUEST }, context);
    const card = publicEnergySnapshot(opened).solarPv!;
    assert.equal(card.inputs.solarAnnualElectricityKwh, "88000");
    assert.equal(card.sources.solarAnnualElectricityKwh, "当前项目 · 三年平均年用电量（手动填写）");
    assert.equal(card.inputs.solarMountType, "建筑墙面");
    assert.equal(card.inputs.solarWallUnitCost, "3.5");
    const request = { id: card.id, solarPvRevision: card.revision };
    await assert.rejects(workbench.mutate("solar-pv", { ...request, op: "confirm" }, context), { code: "ENERGY_SOLAR_PV_CONFIRM" });
    const reviewed = await workbench.mutate("solar-pv", { ...request, op: "review", inputs: { ...card.inputs, solarWallCapacityKw: "20" } }, context);
    assert.equal(reviewed.solarPv?.preview?.calculations.solarInvestmentUsed?.value, 70_000);
    const confirmed = await workbench.mutate("solar-pv", { ...request, op: "confirm", solarPvRevision: reviewed.solarPv!.revision }, context);
    assert.deepEqual(confirmed.solarPv?.result, reviewed.solarPv?.preview);
    assert.deepEqual(confirmed.state.values, saved.state.values);
    const fresh = await workbench.mutate("solar-pv", { op: "start", revision: confirmed.state.revision }, context);
    assert.deepEqual(fresh.solarPv?.previousResult, { operationId: card.id, result: confirmed.solarPv?.result });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("pv investment by area: roof and ground defaults", () => {
  const roof = pvInvestmentByArea({ areaM2: 1000 });
  assert.equal(roof.mountType, "屋顶");
  assert.equal(roof.usableAreaM2, 650);
  assert.equal(roof.panelCount, 251);
  assert.equal(roof.capacityKw, 138.05);
  assert.equal(roof.investmentYuan, 262_295);

  const ground = pvInvestmentByArea({ areaM2: 1000, mountType: "地面" });
  assert.equal(ground.panelCount, 193);
  assert.equal(ground.capacityKw, 106.15);
  assert.equal(ground.investmentYuan, 286_605);
});

test("pv investment by area: wall needs explicit unit cost, invalid input is NaN", () => {
  assert.ok(Number.isNaN(pvInvestmentByArea({ areaM2: 500, mountType: "建筑墙面" }).investmentYuan));
  const wall = pvInvestmentByArea({ areaM2: 500, mountType: "建筑墙面", unitCostYuanPerW: 3.5 });
  assert.equal(wall.panelCount, 164);
  assert.equal(wall.investmentYuan, 164 * 550 * 3.5);

  const custom = pvInvestmentByArea({ areaM2: 2000, usableRatio: 0.8, unitCostYuanPerW: 2 });
  assert.equal(custom.panelCount, Math.floor(1600 / 2.58));
  assert.ok(Number.isNaN(pvInvestmentByArea({ areaM2: 0 }).investmentYuan));
  assert.ok(Number.isNaN(pvInvestmentByArea({ areaM2: 100, usableRatio: 1.5 }).panelCount));
});

test("pv dual-method comparison: area method vs load method", () => {
  const inputs = reviewSolarPvInputs({ solarAnnualElectricityKwh: "400000" });
  const areaLimited = compareSolarPvMethods(inputs, { areaM2: 1000 });
  assert.equal(areaLimited.areaMethod.capacityKw, 138.05);
  assert.ok(Number.isFinite(areaLimited.loadMethod.capacityKw));
  assert.ok(["area_limited", "load_limited", "matched"].includes(areaLimited.constraint));
  assert.equal(areaLimited.recommendedCapacityKw,
    Math.min(areaLimited.loadMethod.capacityKw, areaLimited.areaMethod.capacityKw));
  assert.ok(Math.abs(areaLimited.delta.capacityKw
    - (areaLimited.areaMethod.capacityKw - areaLimited.loadMethod.capacityKw)) < 1e-9);

  const huge = compareSolarPvMethods(inputs, { areaM2: 100000 });
  assert.equal(huge.constraint, "load_limited");
  assert.equal(huge.recommendedCapacityKw, huge.loadMethod.capacityKw);
});

test("direct PV tools preserve estimates and pending load values and honor cancellation", async () => {
  const context = { cwd: process.cwd() };
  const estimate = { operation: "estimate_by_area", areaM2: 1000 };
  const compare = { operation: "compare_methods", areaM2: 1000 };
  const estimated = await distributedPhotovoltaicTool.call(estimate, context);
  assert(typeof estimated.content === "string");
  assert.equal(JSON.parse(estimated.content).investmentYuan, 262_295);
  const compared = await distributedPhotovoltaicTool.call(compare, context);
  assert(typeof compared.content === "string");
  const pending = JSON.parse(compared.content);
  assert.equal(pending.areaMethod.investmentYuan, 262_295);
  assert.equal(pending.loadMethod.status, "partial");
  assert.equal(pending.recommendedCapacityKw, null);
  assert.equal((await distributedPhotovoltaicTool.call({ ...estimate, areaM2: -1 }, context)).isError, true);
  const signal = AbortSignal.abort(new Error("cancel PV"));
  await assert.rejects(distributedPhotovoltaicTool.call(estimate, { ...context, abortSignal: signal }), { message: "cancel PV" });
  await assert.rejects(distributedPhotovoltaicTool.call(compare, { ...context, abortSignal: signal }), { message: "cancel PV" });
});
