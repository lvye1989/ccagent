import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateRainwater, defaultRainwaterInputs, reviewRainwaterInputs } from "./rainwater.js";

test("defaults connected roof to exactly one third of projection and honors real area", () => {
  assert.equal(reviewRainwaterInputs({ mode: "simulated", roofProjectedM2: 550 }).connectedRoofM2, 550 / 3);
  assert.equal(reviewRainwaterInputs({ mode: "simulated", roofProjectedM2: 600, connectedRoofM2: 435 }).connectedRoofM2, 435);
  assert.equal(reviewRainwaterInputs({ mode: "simulated", roofProjectedM2: 600, connectedRoofM2: 0 }).connectedRoofM2, 0);
  assert.throws(
    () => reviewRainwaterInputs({ mode: "simulated", roofProjectedM2: 100, connectedRoofM2: 120 }),
    /不能大于屋面投影面积/u,
  );
});

test("sizes independent units from eligible annual savings and checks installation limits", () => {
  const inputs = reviewRainwaterInputs({
    ...defaultRainwaterInputs, mode: "known", unitAnnualM3: 10, equipmentName: " K-100 ", fixedCost: 300,
  });
  assert.equal(Object.hasOwn(inputs, "fixedCost"), false);
  const proposal = calculateRainwater(inputs);
  assert.equal(proposal.targetM3, 120.75);
  assert.equal(proposal.status, "feasible");
  assert.equal(proposal.units, 13);
  assert.equal(proposal.unitCost, 3334);
  assert.equal(proposal.tiers, undefined);
  assert.equal(proposal.investment, 13 * 3334);
  assert.equal(proposal.items[0]?.label, "K-100");
  const limited = calculateRainwater({ ...inputs, maxUnits: 12 });
  assert.equal(limited.status, "unattainable");
  assert.equal(limited.maxAnnualReuseM3, 120);
  assert.equal(limited.shortfallM3, 0.75);
  assert.equal(calculateRainwater({ ...inputs, targetRatePct: 0 }).investment, 0);
  assert.equal(calculateRainwater({ ...inputs, unitAnnualM3: 125, unitCost: 4.015 }).investment, 4.02);
});

test("sizes the approved Hui County tiers and prices them at the confirmed unit price", () => {
  const proposal = calculateRainwater(defaultRainwaterInputs);
  assert.equal(proposal.units, 16);
  assert.equal(proposal.annualReuseM3, 121.49185);
  assert.equal(proposal.unitCost, 3334);
  assert.equal(proposal.investment, 53344);
  assert.deepEqual(proposal.tiers?.map(tier => [tier.units, tier.selected, tier.annualOperatingCost]), [
    [0, false, 0], [11, false, null], [16, true, null], [22, false, null],
  ]);
  for (const tier of proposal.tiers?.slice(1) ?? []) {
    assert.equal(tier.annualEnergySavingKwh, null);
    assert.equal(tier.annualCarbonReductionTons, null);
    assert.equal(tier.npv, null);
    assert.equal(tier.paybackStatus, "pending");
    assert.deepEqual(tier.sourceIds, ["RAINWATER-HUIXIAN-PRESET-V1"]);
    assert.ok(tier.missing.includes("测算参数来源编号"));
  }
  assert.deepEqual(proposal.items, [{
    label: "雨水回用设备", quantity: 16, unit: "桶", unitCost: 3334, subtotal: 53344,
  }]);
  const quoted = calculateRainwater({ ...defaultRainwaterInputs, unitCost: 4321.239 });
  assert.equal(quoted.units, 16);
  assert.equal(quoted.unitCost, 4321.239);
  assert.equal(quoted.investment, 69139.82);
  assert.equal(reviewRainwaterInputs({ mode: "sample", city: "河南省 新乡市 辉县市" }).city, "辉县市");
  assert.throws(() => reviewRainwaterInputs({ mode: "sample", city: "天津市" }), /辉县示例对应辉县市/u);
});

const rainfall = {
  location: "测试地点",
  label: "手算测试数据",
  years: [2025],
  days: [{ date: "2025-01-01", mm: 20 }, { date: "2025-01-02", mm: 0 }, { date: "2025-01-03", mm: 0 }],
};

test("models overflow, carryover and unmet demand without multiplying shared roof inflow", () => {
  const inputs = reviewRainwaterInputs({
    mode: "simulated", city: rainfall.location, baselineM3: 100, targetRatePct: 5,
    roofProjectedM2: 1000, connectedRoofM2: 1000, runoffCoefficient: 0.8, firstFlushM3: 0,
    tankM3: 5, dailyDemandM3: 2, unitCost: 4000, maxUnits: 3,
  });
  const proposal = calculateRainwater(inputs, rainfall);
  assert.equal(proposal.units, 1);
  assert.equal(proposal.annualReuseM3, 5);
  assert.equal(proposal.maxAnnualReuseM3, 6);
  assert.deepEqual(proposal.annualBreakdown, [{ year: 2025, reuseM3: 5, overflowM3: 11, unmetDemandM3: 1 }]);
  assert.equal(proposal.investment, 4000);
  const impossible = calculateRainwater({ ...inputs, targetRatePct: 7 }, rainfall);
  assert.equal(impossible.status, "unattainable");
  assert.equal(impossible.units, 2);
  assert.equal(impossible.shortfallM3, 1);
  assert.equal(impossible.investment, 2 * impossible.unitCost);
  const roofLimited = calculateRainwater({ ...inputs, connectedRoofM2: 100, targetRatePct: 3 }, rainfall);
  assert.equal(roofLimited.maxAnnualReuseM3, 1.6);
  assert.equal(roofLimited.status, "unattainable");
  const disconnected = calculateRainwater({ ...inputs, connectedRoofM2: 0 }, rainfall);
  assert.equal(disconnected.units, 0);
  assert.equal(disconnected.maxAnnualReuseM3, 0);
  assert.equal(disconnected.investment, 0);
});
