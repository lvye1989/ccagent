import assert from "node:assert/strict";
import test from "node:test";
import { calculateWaterSaving, defaultWaterSavingInputs, reviewWaterSavingInputs } from "./water-saving.js";

const leak = {
  name: "确认漏点", beforeLpm: 0.1, afterLpm: 0.05, hoursPerDay: 24, daysPerYear: 365,
  repairCost: 200, pipeLengthM: 0, pipeUnitCost: 0, detectionAreaId: "huixian-light",
};

test("repairs share the detection charge and include pipe replacement", async () => {
  const input = reviewWaterSavingInputs({
    ...defaultWaterSavingInputs,
    baselineM3: 100, targetRatePct: 50, fixedCost: 0, contingencyRatePct: 0,
    faucetEnabled: false, toiletEnabled: false, leakEnabled: true,
    leaks: [{ ...leak, id: "first", pipeLengthM: 4, pipeUnitCost: 50 }, { ...leak, id: "second" }],
  });
  const result = await calculateWaterSaving(input);
  assert.equal(result.status, "optimal");
  assert.ok(Math.abs(result.annualSavingM3 - 52.56) < 1e-9);
  assert.equal(result.investment, 2100);
  assert.equal(result.detectionCosts.length, 1);
  assert.equal(result.rows.find(row => row.id === "first")?.pipeLengthM, 4);
});

test("fixture and valve choices share stock and an overlapping leak is credited once", async () => {
  const valve = defaultWaterSavingInputs.toilets[0]!;
  const faucet = defaultWaterSavingInputs.faucets[0]!;
  const input = reviewWaterSavingInputs({
    ...defaultWaterSavingInputs,
    baselineM3: 100, targetRatePct: 100, leakEnabled: true,
    toilets: [
      { ...valve, id: "valve", stockGroup: "wc-a", stockLimit: 2 },
      { ...valve, id: "fixture", method: "fixture", afterL: 4, stockGroup: "wc-a", stockLimit: 2 },
    ],
    faucets: [{ ...faucet, exclusiveGroup: "faucet-a" }],
    leaks: [{ ...leak, id: "same-faucet-repair", exclusiveGroup: "faucet-a" }],
  });
  const result = await calculateWaterSaving(input);
  assert.equal(result.status, "infeasible");
  assert.equal(result.annualSavingM3, 56.28);
  assert.deepEqual(result.rows.map(row => [row.id, row.quantity]), [["fixture", 2], ["same-faucet-repair", 1]]);
});

test("review rejects incomplete measured leak pairs and unresolved detection areas", () => {
  const base = { ...defaultWaterSavingInputs, leakEnabled: true };
  assert.throws(() => reviewWaterSavingInputs({ ...base, leaks: [{ ...leak, id: "leak", afterLpm: undefined }] }), /修复后漏失流量/);
  assert.throws(() => reviewWaterSavingInputs({ ...base, leaks: [{ ...leak, id: "leak", detectionAreaId: "missing" }] }), /检测区域/);
});
