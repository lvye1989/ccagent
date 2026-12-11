import assert from "node:assert/strict";
import test from "node:test";
import { netPresentValue } from "./finance-math.js";
import { energyPortfolioInputSchema, type PortfolioInput } from "./portfolio-input.js";
import { runPortfolioSensitivity } from "./portfolio-sensitivity.js";
import type { PortfolioCandidate } from "./portfolio.js";

function evaluate(input: PortfolioInput, tierIds: readonly string[]): PortfolioCandidate {
  const tiers = input.tiers.filter(tier => tierIds.includes(tier.id));
  const investment = tiers.reduce((total, tier) => total + (tier.investment ?? 0), 0);
  const annualOperatingCost = tiers.reduce((total, tier) => total + (tier.annualOperatingCost ?? 0), 0);
  const benefits = tiers.flatMap(tier => tier.benefits ?? []);
  const annualGrossBenefit = benefits.reduce((total, benefit) => total + benefit.annualRevenue, 0);
  const annualNetBenefit = annualGrossBenefit - annualOperatingCost;
  const npv = netPresentValue(investment, Array.from({ length: input.finance.analysisYears }, () => annualNetBenefit), input.finance.discountRatePct / 100);
  const paybackYears = annualNetBenefit > 0 ? investment / annualNetBenefit : null;
  const budget = input.constraints.budget;
  return {
    tierIds: [...tierIds], measures: tiers, sourceIds: tiers.flatMap(tier => tier.sourceIds ?? []), overlaps: [],
    investment, annualOperatingCost, annualGrossBenefit, annualNetBenefit,
    annualElectricitySavingKwh: benefits.reduce((total, benefit) => total + (benefit.annualElectricitySavingKwh ?? 0), 0),
    annualWaterSavingM3: benefits.reduce((total, benefit) => total + (benefit.annualWaterSavingM3 ?? 0), 0),
    annualHeatSavingGj: 0, annualGasSavingM3: 0,
    annualCarbonReductionTons: benefits.reduce((total, benefit) => total + benefit.annualCarbonReductionTons, 0),
    pvGenerationKwh: tiers.reduce((total, tier) => total + (tier.pv?.generationKwh ?? 0), 0),
    pvRoofAreaM2: tiers.reduce((total, tier) => total + (tier.pv?.roofAreaM2 ?? 0), 0),
    pvCapacityKw: tiers.reduce((total, tier) => total + (tier.pv?.capacityKw ?? 0), 0),
    npv, paybackYears, checks: [{ id: "budget", label: "预算", relation: "<=", value: investment, limit: budget, passed: investment <= budget }],
  };
}

function getOptimum(input: PortfolioInput, candidates: readonly (readonly string[])[]) {
  return candidates.map(ids => evaluate(input, ids)).filter(item => item.checks.every(check => check.passed))
    .sort((a, b) => b.npv - a.npv)[0] ?? null;
}

const sourceIds = ["示例-1"];
const water = { id: "water", measureId: "water", investment: 40, annualOperatingCost: 10,
  status: "confirmed", sourceIds, benefits: [{ driver: "water", annualRevenue: 25, annualWaterSavingM3: 5, annualCarbonReductionTons: 0 }] } as const;

test("re-optimizes all documented shocks and identifies a budget-forced PV downshift", async () => {
  const input = energyPortfolioInputSchema.parse({ finance: { analysisYears: 10, discountRatePct: 6 }, constraints: { budget: 230, maxPaybackYears: 6 }, waterPricePerM3: 5,
    tiers: [
      { id: "pv-small", measureId: "pv", capacity: 10, capacityUnit: "kWp", investment: 90, annualOperatingCost: 0, status: "confirmed", sourceIds,
        pv: { generationKwh: 120, variableInvestment: 50 }, benefits: [{ driver: "pv_electricity", annualRevenue: 18, annualElectricitySavingKwh: 100, annualCarbonReductionTons: 1 }] },
      { id: "pv-large", measureId: "pv", capacity: 20, capacityUnit: "kWp", investment: 180, annualOperatingCost: 0, status: "confirmed", sourceIds,
        pv: { generationKwh: 275, variableInvestment: 100 }, benefits: [{ driver: "pv_electricity", annualRevenue: 55, annualElectricitySavingKwh: 250, annualCarbonReductionTons: 3 }] },
      water,
    ],
  });
  const options = [["pv-large", "water"], ["pv-small", "water"], ["water"]];
  const base = evaluate(input, options[0]!);
  const output = await runPortfolioSensitivity(input, base, { evaluate, reoptimize: async scenario => getOptimum(scenario, options) });
  assert.equal(output.cases.length, 13);
  assert.deepEqual(output.skipped, []);

  const pvPlus20 = output.cases.find(item => item.parameter === "pv_unit_price" && item.value === 20)!;
  assert.equal(pvPlus20.baseline.investment, 240);
  assert.equal(pvPlus20.best?.investment, 140);
  assert.deepEqual(pvPlus20.best?.tierIds, ["pv-small", "water"]);
  assert.equal(pvPlus20.transition, "tier_switch");
  assert.deepEqual(pvPlus20.tierChanges, [{ measureId: "pv", oldCapacity: 20, newCapacity: 10, unit: "kWp", reason: "budget_forced_downshift" }]);

  const electricMinus20 = output.cases.find(item => item.parameter === "electricity_price" && item.value === -20)!;
  assert.equal(electricMinus20.baseline.annualNetBenefit, 59);
  assert.equal(electricMinus20.baseline.annualElectricitySavingKwh, 250);
  const sunshineMinus10 = output.cases.find(item => item.parameter === "peak_sunshine" && item.value === -10)!;
  assert.equal(sunshineMinus10.baseline.annualNetBenefit, 64.5);
  assert.equal(sunshineMinus10.baseline.annualElectricitySavingKwh, 225);
  assert.equal(sunshineMinus10.baseline.annualCarbonReductionTons, 2.7);
  assert.equal(sunshineMinus10.baseline.pvGenerationKwh, 247.5);
  assert.equal(output.robustness.compositionStability, "stable");
  assert.deepEqual(output.robustness.capacityBands.find(item => item.measureId === "pv")?.availableValues, [10, 20]);
  assert.ok(output.robustness.baselineNpvBand!.min < base.npv);
  assert.ok(output.robustness.baselineNpvBand!.max > base.npv);
  assert.equal(input.tiers[1]!.investment, 180);
});

test("solves water-price NPV and payback thresholds on the same baseline and reports skipped data", async () => {
  const input = energyPortfolioInputSchema.parse({ finance: { analysisYears: 10, discountRatePct: 0 }, constraints: { budget: 100, maxPaybackYears: 5 }, waterPricePerM3: 8,
    tiers: [{ ...water, investment: 100, benefits: [{ ...water.benefits[0], annualRevenue: 80, annualWaterSavingM3: 10 }] }],
  });
  const base = evaluate(input, ["water"]);
  const output = await runPortfolioSensitivity(input, base, { evaluate, reoptimize: async scenario => evaluate(scenario, ["water"]) });
  assert.equal(output.cases.length, 3);
  assert.deepEqual(output.skipped.map(item => item.parameter), ["electricity_price", "pv_unit_price", "peak_sunshine"]);
  assert.equal(output.waterPriceBreakEven.npv.pricePerM3, 2);
  assert.equal(output.waterPriceBreakEven.npv.baseline?.npv, 0);
  assert.equal(output.waterPriceBreakEven.payback.pricePerM3, 3);
  assert.equal(output.waterPriceBreakEven.payback.baseline?.paybackYears, 5);
  assert.ok(output.waterPriceBreakEven.payback.bestAtThreshold);
  assert.equal(output.robustness.compositionStability, "insufficient_coverage");
});

test("records a change of measures and distinguishes infeasibility and no proof", async () => {
  const input = energyPortfolioInputSchema.parse({ finance: { analysisYears: 10, discountRatePct: 6 }, constraints: { budget: 230 },
    tiers: [water, { ...water, id: "heat", measureId: "heat" }],
  });
  const output = await runPortfolioSensitivity(input, evaluate(input, ["water"]), {
    evaluate, reoptimize: async scenario => scenario.finance.discountRatePct === 4 ? evaluate(scenario, ["heat"])
      : scenario.finance.discountRatePct === 6 ? "unresolved" : null,
  });
  assert.equal(output.robustness.compositionSwitches, 1);
  assert.equal(output.robustness.infeasibleCases, 1);
  assert.equal(output.robustness.unresolvedCases, 1);
  assert.deepEqual(output.cases.map(item => item.transition), ["measure_switch", "unresolved", "infeasible"]);
  assert.equal(output.waterPriceBreakEven.npv.pricePerM3, null);
});
