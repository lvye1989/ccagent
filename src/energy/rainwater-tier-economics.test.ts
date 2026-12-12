import assert from "node:assert/strict";
import test from "node:test";
import { calculateRainwaterTierEconomics, reviewRainwaterTierAssumptions } from "./rainwater-tier-economics.js";

test("reviews explicit zero, units, signs and deduplicated source IDs", () => {
  const reviewed = reviewRainwaterTierAssumptions({
    waterPrice: " 5.25 元/m³ ", annualFixedOperatingCost: "0 元/年", annualOperatingCostPerUnit: "2 元/(套·年)",
    analysisYears: "10 年", discountRatePct: 4.2, netEnergySavingKwhPerM3: "-1 kWh/m³",
    netCarbonReductionKgCo2ePerM3: "-0.2 kgCO₂e/m³", sourceIds: [" 资料-12 ", "资料-12", "Q-004", ""],
  });
  assert.deepEqual(reviewed, {
    waterPrice: 5.25, annualFixedOperatingCost: 0, annualOperatingCostPerUnit: 2,
    analysisYears: 10, discountRatePct: 4.2, netEnergySavingKwhPerM3: -1,
    netCarbonReductionKgCo2ePerM3: -0.2, sourceIds: ["资料-12", "Q-004"],
  });
  assert.equal(reviewRainwaterTierAssumptions({ waterPrice: " ", annualFixedOperatingCost: null, sourceIds: [] }), undefined);
  assert.throws(() => reviewRainwaterTierAssumptions({ annualOperatingCostPerUnit: -1 }), /非负/u);
  assert.equal(reviewRainwaterTierAssumptions({ annualOperatingCostPerUnit: "2 元/桶·年" })?.annualOperatingCostPerUnit, 2);
  assert.throws(() => reviewRainwaterTierAssumptions({ analysisYears: 41 }), /1 至 40/u);
  assert.throws(() => reviewRainwaterTierAssumptions({ analysisYears: 1.25 }), /整数/u);
  assert.throws(() => reviewRainwaterTierAssumptions({ discountRatePct: -100 }), /-99.99/u);
  assert.throws(() => reviewRainwaterTierAssumptions({ netEnergySavingKwhPerM3: Infinity }), /有限/u);
  assert.throws(() => reviewRainwaterTierAssumptions({ sourceIds: ["额外\n信息"] }), /一行/u);
  assert.throws(() => reviewRainwaterTierAssumptions({ sourceIds: "Q-001" }), /清单/u);
});

test("calculates signed savings, discounted flat cashflows and static payback", () => {
  const measured = calculateRainwaterTierEconomics(10, 1200, 100, {
    waterPrice: 5, annualFixedOperatingCost: 100, annualOperatingCostPerUnit: 10,
    analysisYears: 4, discountRatePct: 10, netEnergySavingKwhPerM3: -0.25, netCarbonReductionKgCo2ePerM3: 0.5,
  });
  assert.equal(measured.annualOperatingCost, 200);
  assert.equal(measured.annualNetBenefit, 300);
  assert.equal(measured.annualEnergySavingKwh, -25);
  assert.equal(measured.annualCarbonReductionTons, 0.05);
  assert.equal(measured.paybackYears, 4);
  assert.equal(measured.paybackStatus, "recoverable");
  assert.ok(Math.abs(measured.npv! - -249.0403660952) < 1e-9);
  assert.deepEqual(measured.missing, []);
});

test("keeps unknown costs pending and represents the no-installation baseline explicitly", () => {
  assert.deepEqual(calculateRainwaterTierEconomics(0, 0, 0), {
    annualOperatingCost: 0, annualNetBenefit: 0, annualEnergySavingKwh: 0, annualCarbonReductionTons: 0,
    npv: 0, paybackYears: null, paybackStatus: "not_applicable", missing: [],
  });
  const pending = calculateRainwaterTierEconomics(11, 36674, 76.5, {
    annualFixedOperatingCost: 0, waterPrice: 5.5, netEnergySavingKwhPerM3: 0,
  });
  assert.equal(pending.annualOperatingCost, null);
  assert.equal(pending.annualNetBenefit, null);
  assert.equal(pending.annualEnergySavingKwh, 0);
  assert.equal(pending.annualCarbonReductionTons, null);
  assert.equal(pending.npv, null);
  assert.equal(pending.paybackStatus, "pending");
  assert.deepEqual(pending.missing, ["单套年新增运维费", "净减碳系数", "测算年限", "折现率"]);
});

test("retains negative annual benefits and identifies an investment with no payback", () => {
  const result = calculateRainwaterTierEconomics(2, 100, 10, {
    waterPrice: 1, annualFixedOperatingCost: 5, annualOperatingCostPerUnit: 4,
    analysisYears: 5, discountRatePct: 0, netCarbonReductionKgCo2ePerM3: -0.3,
  });
  assert.equal(result.annualNetBenefit, -3);
  assert.equal(result.annualCarbonReductionTons, -0.003);
  assert.equal(result.npv, -115);
  assert.equal(result.paybackYears, null);
  assert.equal(result.paybackStatus, "no_recovery");
});
