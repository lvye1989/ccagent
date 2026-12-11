import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLightingOptimization,
  previewLightingOptimization,
  reviewLightingOptimizationInputs,
} from "./lighting-optimization.js";

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);
}

function candidates(targetKwh = 60) {
  return reviewLightingOptimizationInputs({
    baselineKwh: 400, electricityPrice: 0.8, targetKwh,
    groups: [
      { id: "corridor", name: "走廊", count: 5, beforeW: 40, candidates: [
        { id: "efficient", name: "高效灯", afterW: 20, unitCost: 20, maxUnits: 2 },
        { id: "standard", name: "标准灯", afterW: 30, unitCost: 10 },
      ] },
      { id: "office", name: "办公室", count: 5, beforeW: 40, candidates: [
        { id: "office-led", name: "办公灯", afterW: 30, unitCost: 50 },
      ] },
    ],
  });
}

test("estimates the reviewed full-scope lighting example with the same baseline at every step", async () => {
  const input = reviewLightingOptimizationInputs({
    baselineKwh: 13704, electricityPrice: 0.6818,
    groups: [{ id: "whole", name: "照明改造范围", count: 1000, beforeW: 46.218, candidates: [
      { id: "led", name: "灯具样板", afterW: 23.484, unitCost: 50, quantity: 1000 },
    ] }],
  });
  const preview = previewLightingOptimization(input);
  near(preview.beforeKw, 46.218);
  near(preview.equivalentHours, 13704 / 46.218);

  const result = await calculateLightingOptimization(input);
  assert.equal(result.status, "estimate");
  near(result.afterKw, 23.484);
  near(result.reducedKw, 22.734);
  near(result.annualSavingKwh, 22.734 * preview.equivalentHours);
  assert.equal(result.annualSavingCost, Number((result.annualSavingKwh * 0.6818).toFixed(2)));
  assert.equal(result.installationCost, 34930);
  assert.equal(result.deviceCost, 50000);
  assert.equal(result.investment, 84930);
  assert.equal(result.rows[0]?.subtotal, 84930);
});

test("finds the lowest investment reaching a target across compatible alternatives with shared stock", async () => {
  const result = await calculateLightingOptimization(candidates());
  assert.equal(result.status, "optimal");
  assert.equal(result.equivalentHours, 1000);
  assert.deepEqual(result.rows.map(row => [row.groupId, row.id, row.quantity]), [
    ["corridor", "efficient", 2], ["corridor", "standard", 2],
  ]);
  assert.equal(result.annualSavingKwh, 60);
  assert.equal(result.annualSavingCost, 48);
  assert.equal(result.replacedCount, 4);
  assert.equal(result.investment, 199.72);
  near(result.afterKw, 0.34);
  assert.equal(result.shortfallKwh, 0);
});

test("chooses lower integer investment over a better price per kWh when either plan reaches the target", async () => {
  const result = await calculateLightingOptimization(reviewLightingOptimizationInputs({
    baselineKwh: 200, electricityPrice: 1, installationUnitCost: 0, targetKwh: 8,
    groups: [
      { id: "a", name: "A", count: 1, beforeW: 100, candidates: [{ id: "A", name: "A 灯", afterW: 89, unitCost: 10 }] },
      { id: "b", name: "B", count: 1, beforeW: 100, candidates: [{ id: "B", name: "B 灯", afterW: 92, unitCost: 8 }] },
    ],
  }));
  assert.deepEqual(result.rows.map(row => row.id), ["B"]);
  assert.equal(result.investment, 8);
});

test("preserves fractional quote precision until the monetary totals are calculated", async () => {
  const result = await calculateLightingOptimization(reviewLightingOptimizationInputs({
    baselineKwh: 100, electricityPrice: 0.5, targetKwh: 20,
    groups: [{ id: "group", name: "样板", count: 2, beforeW: 50, candidates: [
      { id: "option-1", name: "同功率报价较高", afterW: 40, unitCost: 2.3676 },
      { id: "option-2", name: "同功率报价较低", afterW: 40, unitCost: 2.3674 },
    ] }],
  }));
  assert.deepEqual(result.rows.map(row => row.id), ["option-2"]);
  assert.equal(result.deviceCost, 4.73);
  assert.equal(result.installationCost, 69.86);
  assert.equal(result.investment, 74.59);
});

test("uses metered group hours and assigns residual baseline to unmetered groups before optimizing", async () => {
  const input = reviewLightingOptimizationInputs({
    baselineKwh: 80, electricityPrice: 0.5, targetKwh: 25,
    groups: [
      { id: "brief", name: "低时长", count: 1, beforeW: 40, baselineKwh: 4, candidates: [
        { id: "brief-option", name: "灯具 A", afterW: 20, unitCost: 10 },
      ] },
      { id: "long", name: "高时长", count: 1, beforeW: 40, candidates: [
        { id: "long-option", name: "灯具 B", afterW: 20, unitCost: 16 },
      ] },
    ],
  });
  const preview = previewLightingOptimization(input);
  assert.equal(preview.equivalentHours, 1000);
  assert.deepEqual(preview.rows.map(row => row.equivalentHours), [100, 1900]);
  const result = await calculateLightingOptimization(input);
  assert.equal(result.status, "optimal");
  assert.deepEqual(result.rows.map(row => [row.id, row.equivalentHours]), [["long-option", 1900]]);
  assert.equal(result.investment, 50.93);
  assert.equal(result.annualSavingKwh, 38);
  near(result.afterKw, 0.06);
});

test("rejects inconsistent grouped baselines and verifies hours for every metering scope", () => {
  const plan = candidates();
  plan.groups[0]!.baselineKwh = 190;
  plan.groups[1]!.baselineKwh = 100;
  assert.throws(() => reviewLightingOptimizationInputs(plan), /合计与.*不一致/u);
  plan.groups[1]!.baselineKwh = 211;
  assert.throws(() => reviewLightingOptimizationInputs(plan), /合计超过/u);
  delete plan.groups[1]!.baselineKwh;
  plan.groups[1]!.count = 0;
  assert.throws(() => reviewLightingOptimizationInputs(plan), /合计与.*不一致/u);
  plan.baselineKwh = 2000;
  plan.groups[1]!.count = 5;
  assert.throws(() => reviewLightingOptimizationInputs(plan), /未填写分组电量的灯具折算年运行时间超过/u);
});

test("derives missing baseline from complete operating schedules and accepts zero annual hours", () => {
  const input = candidates();
  const planned = { ...input, baselineKwh: undefined, fallbackHours: 500 };
  planned.groups[0]!.annualHours = 0;
  const reviewed = reviewLightingOptimizationInputs(planned);
  assert.equal(reviewed.baselineKwh, 100);
  assert.deepEqual(previewLightingOptimization(reviewed).rows.map(row => row.equivalentHours), [0, 0, 500]);
  assert.throws(() => reviewLightingOptimizationInputs({ ...planned, fallbackHours: undefined }), /同范围原照明年用电量/u);
  assert.throws(() => reviewLightingOptimizationInputs({ ...planned, fallbackHours: 9000 }), /改造范围确认的年等效运行时间/u);
});

test("reports the best attainable savings and the shortfall if the target exceeds stock", async () => {
  const result = await calculateLightingOptimization(candidates(130));
  assert.equal(result.status, "infeasible");
  assert.equal(result.annualSavingKwh, 120);
  assert.equal(result.shortfallKwh, 10);
  assert.deepEqual(result.rows.map(row => [row.id, row.quantity]), [
    ["efficient", 2], ["standard", 3], ["office-led", 5],
  ]);
});

test("keeps unchanged inventory in the calculation and exposes an increase in a fixed estimate", async () => {
  const input = reviewLightingOptimizationInputs({
    baselineKwh: 100, electricityPrice: 0.5,
    groups: [
      { id: "a", name: "换灯范围", count: 2, beforeW: 30, candidates: [
        { id: "A", name: "拟选灯", afterW: 40, unitCost: 20, quantity: 1 },
      ] },
      { id: "b", name: "原样保留", count: 1, beforeW: 40, candidates: [] },
    ],
  });
  const result = await calculateLightingOptimization(input);
  assert.equal(result.status, "estimate");
  near(result.beforeKw, 0.1);
  near(result.afterKw, 0.11);
  assert.equal(result.annualSavingKwh, -10);
  assert.equal(result.annualSavingCost, -5);
  const optimized = await calculateLightingOptimization({ ...input, targetKwh: 1 });
  assert.equal(optimized.status, "infeasible");
  assert.equal(optimized.investment, 0);
});

test("validates same-scope operating hours and explicit fixed-plan quantities", () => {
  assert.throws(() => reviewLightingOptimizationInputs({ ...candidates(), baselineKwh: 4000 }), /全年小时数/u);
  const { targetKwh: _, ...fixed } = candidates();
  assert.throws(() => reviewLightingOptimizationInputs(fixed), /拟更换数量/u);
  for (const group of fixed.groups) for (const candidate of group.candidates) candidate.quantity = 0;
  fixed.groups[0]!.candidates[0]!.quantity = 2;
  fixed.groups[0]!.candidates[1]!.quantity = 4;
  assert.throws(() => reviewLightingOptimizationInputs(fixed), /合计超过原灯具数量/u);
});

test("handles zero target, zero baseline and cancellation without initiating a solve", async () => {
  const zeroTarget = await calculateLightingOptimization(candidates(0));
  assert.equal(zeroTarget.status, "optimal");
  assert.equal(zeroTarget.investment, 0);
  const noBaseline = await calculateLightingOptimization({ ...candidates(), baselineKwh: 0 });
  assert.equal(noBaseline.status, "infeasible");
  assert.equal(noBaseline.shortfallKwh, 60);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(calculateLightingOptimization(candidates(), abort.signal), { name: "AbortError" });
});
