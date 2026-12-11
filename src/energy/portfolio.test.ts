import assert from "node:assert/strict";
import test from "node:test";
import { compareEnergyPortfolio } from "./portfolio.js";
import type { PortfolioBenefit, PortfolioInput, PortfolioTier } from "./portfolio-input.js";

const finance = { analysisYears: 10, discountRatePct: 6 };
const electricity = (annualRevenue: number, annualElectricitySavingKwh: number, annualCarbonReductionTons: number, overlapKey?: string): PortfolioBenefit =>
  ({ driver: "electricity", annualRevenue, annualElectricitySavingKwh, annualCarbonReductionTons, overlapKey });

function tier(id: string, measureId: string, investment: number, benefits: PortfolioBenefit[], annualOperatingCost = 0): PortfolioTier {
  return { id, measureId, investment, annualOperatingCost, benefits, sourceIds: [`DOC-${id}`] };
}

test("solves the four orientations from the project specification and records scenario constraints", async () => {
  const result = await compareEnergyPortfolio({ finance, sensitivity: false,
    constraints: { budget: 100, maxPaybackYears: 4, minElectricitySavingKwh: 100 },
    tiers: [
      tier("fast", "lighting", 100, [electricity(35.4, 110, 1)]),
      tier("carbon", "lighting", 90, [electricity(28, 120, 9)]),
      tier("npv", "lighting", 55, [electricity(30, 100, 2)]),
      tier("economy", "lighting", 48, [electricity(22, 60, 1)]),
    ],
  } satisfies PortfolioInput);
  assert.equal(result.status, "optimal");
  assert.deepEqual(result.scenarios.map(item => [item.orientation, item.candidate?.tierIds]), [
    ["npv", ["npv"]], ["carbon", ["carbon"]], ["fast_payback", ["fast"]], ["economy", ["economy"]],
  ]);
  assert.deepEqual(result.scenarios[3]?.constraints, { budget: 50, maxPaybackYears: 4, minElectricitySavingKwh: 50 });
  assert.equal(result.assumptions.carbonWeight, 30000);
  assert.equal(result.candidates.length, 4);
  assert.ok(result.candidates.every(candidate => candidate.checks.every(check => check.passed)));
});

test("deduplicates quantities and gross benefit for the same scope and retains all incurred costs", async () => {
  const lighting = tier("lighting", "lighting", 1500, [electricity(1000, 1000, 4, "METER-A")], 100);
  const monitoring = tier("monitor", "monitor", 1000, [electricity(900, 900, 7, "METER-A"),
    { annualRevenue: 40, annualWaterSavingM3: 20, annualCarbonReductionTons: 1, driver: "water" }], 25);
  const input: PortfolioInput = { finance: { analysisYears: 10, discountRatePct: 0 }, sensitivity: false,
    constraints: { budget: 6000, maxPaybackYears: 3, requiredMeasures: ["monitor", "lighting"] }, tiers: [monitoring, lighting] };
  const result = await compareEnergyPortfolio(input);
  const candidate = result.scenarios[0]?.candidate;
  assert.ok(candidate);
  assert.deepEqual(candidate.tierIds, ["lighting", "monitor"]);
  assert.equal(candidate.investment, 2500);
  assert.equal(candidate.annualOperatingCost, 125);
  assert.equal(candidate.annualGrossBenefit, 1040);
  assert.equal(candidate.annualNetBenefit, 915);
  assert.equal(candidate.annualElectricitySavingKwh, 1000);
  assert.equal(candidate.annualWaterSavingM3, 20);
  assert.equal(candidate.annualCarbonReductionTons, 5);
  assert.equal(candidate.npv, 6650);
  assert.equal(candidate.paybackYears, 2500 / 915);
  assert.deepEqual(candidate.overlaps, [{ key: "METER-A", countedTierId: "lighting", excludedTierIds: ["monitor"], excludedAnnualRevenue: 900 }]);
  assert.deepEqual(candidate.sourceIds, ["DOC-lighting", "DOC-monitor"]);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.orientations.length, 4);

  const beyondCombinedBaseline = await compareEnergyPortfolio({ ...input, constraints: { ...input.constraints, minElectricitySavingKwh: 1500 } });
  assert.equal(beyondCombinedBaseline.baselineStatus, "infeasible");
  const target = beyondCombinedBaseline.scenarios[0]?.conflicts?.conflicts.find(item => item.id === "electricity_target");
  assert.equal(target?.relaxation.status, "feasible");
  if (target?.relaxation.status === "feasible") assert.equal(target.relaxation.suggestedLimit, 1000);
});

test("enforces across-measure compatibility, PV resource limits and source completeness", async () => {
  const pv = (id: string, cost: number, generation: number, capacity: number, roofAreaM2?: number): PortfolioTier => ({
    ...tier(id, "solar-pv", cost, [{ ...electricity(generation, generation, capacity), driver: "pv_electricity" }]),
    pv: { generationKwh: generation, capacityKw: capacity, roofAreaM2 },
  });
  const result = await compareEnergyPortfolio({ finance, sensitivity: false,
    constraints: { budget: 400, maxPvGenerationKwh: 90, maxPvCapacityKw: 25, maxPvRoofAreaM2: 80, requiredMeasures: ["lighting", "solar-pv"] },
    mutualExclusions: [{ id: "work-zone", tierIds: ["l", "s-incompatible"] }],
    tiers: [tier("l", "lighting", 50, [electricity(20, 50, 1)]), pv("s-capacity", 40, 85, 30, 75), pv("s-generation", 40, 110, 20, 75),
      pv("s-roof", 40, 85, 20, 85), pv("s-incompatible", 35, 80, 24, 70), pv("s-open", 50, 85, 20), pv("s-valid", 85, 65, 20, 75)],
  } satisfies PortfolioInput);
  assert.equal(result.status, "optimal");
  assert.deepEqual(result.scenarios[0]?.candidate?.tierIds, ["l", "s-valid"]);
  assert.deepEqual(result.excludedTiers, [{ id: "s-open", measureId: "solar-pv", missing: ["光伏屋顶占用面积"] }]);
});

test("reports proven budget and payback shortfalls and keeps pending inputs distinct", async () => {
  const a = tier("a", "heat", 600, [{ driver: "heat", annualRevenue: 200, annualHeatSavingGj: 20, annualCarbonReductionTons: 2 }], 50);
  const common = { tiers: [a], finance, sensitivity: false };
  const budget = await compareEnergyPortfolio({ ...common, constraints: { budget: 550 } });
  assert.equal(budget.status, "infeasible");
  const suggestion = budget.scenarios[0]?.conflicts?.conflicts.find(row => row.id === "budget")?.relaxation;
  assert.equal(suggestion?.status, "feasible");
  if (suggestion?.status === "feasible") assert.equal(suggestion.suggestedLimit, 600);
  const payback = await compareEnergyPortfolio({ ...common, constraints: { budget: 1000, maxPaybackYears: 3 } });
  assert.equal(payback.status, "infeasible");
  const relax = payback.scenarios[0]?.conflicts?.conflicts.find(row => row.id === "payback")?.relaxation;
  assert.equal(relax?.status, "feasible");
  if (relax?.status === "feasible") assert.equal(relax.suggestedLimit, 4);
  const pending = await compareEnergyPortfolio({ ...common, constraints: { budget: 1000, requiredMeasures: ["solar-pv"] },
    tiers: [a, { id: "pv-tbd", measureId: "solar-pv", status: "pending", investment: null }] });
  assert.equal(pending.status, "pending");
  assert.deepEqual(pending.scenarios[0]?.missingRequired, ["solar-pv"]);
  assert.equal(pending.scenarios[0]?.candidate, null);
});

test("reruns the solver per shock, identifying an actual budget-forced photovoltaic downshift", async () => {
  const pv = (id: string, investment: number, capacityKw: number, annualRevenue: number): PortfolioTier => ({
    ...tier(id, "solar-pv", investment, [{ ...electricity(annualRevenue, 200 * capacityKw, capacityKw / 4), driver: "pv_electricity" }]),
    pv: { generationKwh: 600 * capacityKw, capacityKw, variableInvestment: investment },
  });
  const result = await compareEnergyPortfolio({ finance,
    constraints: { budget: 1000, maxPaybackYears: 8 }, tiers: [pv("small", 500, 10, 150), pv("large", 950, 20, 280)] });
  assert.deepEqual(result.scenarios[0]?.candidate?.tierIds, ["large"]);
  const shock = result.sensitivity?.cases.find(item => item.parameter === "pv_unit_price" && item.value === 20);
  assert.equal(shock?.transition, "tier_switch");
  assert.deepEqual(shock?.best?.tierIds, ["small"]);
  assert.equal(shock?.tierChanges[0]?.reason, "budget_forced_downshift");
  assert.equal(result.sensitivity?.cases.length, 13);
  assert.ok(result.sensitivity?.robustness.baselineNpvBand);
});

test("reports an economy-only result separately when the baseline target is infeasible", async () => {
  const result = await compareEnergyPortfolio({ finance, sensitivity: false,
    constraints: { budget: 100, minElectricitySavingKwh: 120 }, tiers: [tier("low", "lighting", 40, [electricity(15, 80, 1)])] });
  assert.equal(result.status, "partial");
  assert.equal(result.baselineStatus, "infeasible");
  assert.deepEqual(result.scenarios[3]?.candidate?.tierIds, ["low"]);
  assert.deepEqual(result.candidates[0]?.orientations, ["economy"]);
});
