import assert from "node:assert/strict";
import test from "node:test";
import { compareEnergyPortfolio, enumeratePortfolioCandidates } from "./portfolio.js";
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
      tier("fast", "lighting", 50, [electricity(30, 110, 1)]),
      tier("carbon", "lighting", 90, [electricity(28, 120, 9)]),
      tier("npv", "lighting", 100, [electricity(40, 100, 2)]),
      tier("economy", "lighting", 48, [electricity(13, 100, 1)]),
      tier("low", "lighting", 10, [electricity(12, 60, 10)]),
    ],
  } satisfies PortfolioInput);
  assert.equal(result.status, "optimal");
  assert.deepEqual(result.scenarios.map(item => [item.orientation, item.candidate?.tierIds]), [
    ["npv", ["npv"]], ["carbon", ["carbon"]], ["fast_payback", ["fast"]], ["economy", ["economy"]],
  ]);
  for (const scenario of result.scenarios) assert.deepEqual(scenario.constraints, { budget: 100, maxPaybackYears: 4, minElectricitySavingKwh: 100 });
  assert.equal(result.scenarios[2]?.candidate?.paybackYears, 50 / 30);
  assert.deepEqual(result.assumptions.ignoredLegacyOptions, []);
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
  const enumeration = await enumeratePortfolioCandidates(input);
  assert.equal(enumeration.combinations, 3);
  assert.deepEqual(enumeration.candidates, [candidate]);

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

test("no objective relaxes a baseline target, including historical percentage inputs", async () => {
  const result = await compareEnergyPortfolio({ finance, sensitivity: false,
    economyBudgetPct: 50, economyElectricityTargetPct: 50,
    constraints: { budget: 100, minElectricitySavingKwh: 120 }, tiers: [tier("low", "lighting", 40, [electricity(15, 80, 1)])] });
  assert.equal(result.status, "infeasible");
  assert.equal(result.baselineStatus, "infeasible");
  assert.ok(result.scenarios.every(item => !item.candidate && item.constraints.minElectricitySavingKwh === 120));
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(result.assumptions.ignoredLegacyOptions, ["economyBudgetPct", "economyElectricityTargetPct"]);
});

test("payback needs positive net cash, while other objectives still choose nonempty combinations", async () => {
  const input = { finance, sensitivity: false, constraints: { budget: 100 }, tiers: [
    tier("loss", "heat", 10, [electricity(10, 50, 5)], 15),
    tier("even", "heat", 20, [electricity(10, 50, 1)], 10),
  ] };
  const result = await compareEnergyPortfolio(input);
  assert.deepEqual(result.scenarios.map(item => item.status), ["optimal", "optimal", "infeasible", "optimal"]);
  assert.ok(result.scenarios[2]?.conflicts?.conflicts.some(item => item.id === "positive_cash"));
  assert.ok(result.candidates.every(item => item.tierIds.length === 1 && item.paybackYears === null));
  const zero = await compareEnergyPortfolio({ ...input, tiers: [...input.tiers, tier("free", "heat", 0, [electricity(1, 50, 0)])] });
  assert.equal(zero.scenarios[2]?.candidate?.paybackYears, 0);
});

test("enumeration includes non-winning options once, checking budget, payback, target, exclusion and PV capacity", async () => {
  const input: PortfolioInput = { finance, constraints: { budget: 100, minElectricitySavingKwh: 50, maxPaybackYears: 4, maxPvCapacityKw: 5 },
    mutualExclusions: [{ id: "shared-roof", tierIds: ["a", "d"] }], tiers: [
      tier("a", "light", 30, [electricity(15, 50, 2)]),
      tier("b", "light", 40, [electricity(15, 55, 1)]),
      tier("c", "light", 60, [electricity(30, 100, 4)]),
      tier("d", "heat", 50, [electricity(1, 40, 0)]),
      { ...tier("pv", "solar-pv", 0, [electricity(200, 500, 1)]), pv: { generationKwh: 500, capacityKw: 10 } },
      { ...tier("pending", "light", 1, [electricity(100, 1000, 6)]), status: "pending" },
    ] };
  const { combinations, candidates } = await enumeratePortfolioCandidates(input);
  assert.equal(combinations, 15);
  assert.deepEqual(candidates.map(item => item.tierIds), [["a"], ["b"], ["c"]]);
  const { maxPaybackYears, ...constraints } = input.constraints;
  const uncapped = await enumeratePortfolioCandidates({ ...input, constraints });
  assert.deepEqual(uncapped.candidates.map(item => item.tierIds), [["a"], ["b"], ["c"], ["b", "d"]]);
  const winners = await compareEnergyPortfolio({ ...input, sensitivity: false });
  assert.ok(winners.candidates.every(item => !item.tierIds.includes("b")));
});

test("enumeration rejects oversized jobs before returning any partial set and yields for cancellation", async () => {
  const input: PortfolioInput = { finance, constraints: { budget: 100 }, tiers:
    Array.from({ length: 13 }, (_, i) => tier(String(i), String(i), 1, [electricity(1, 1, 1)])) };
  await assert.rejects(enumeratePortfolioCandidates(input), { code: "ENERGY_PORTFOLIO_ENUMERATION_LIMIT", status: 422 });
  const abort = new AbortController();
  setImmediate(() => abort.abort());
  await assert.rejects(enumeratePortfolioCandidates({ ...input, tiers: input.tiers.slice(0, 12) }, abort.signal), { name: "AbortError" });
  await assert.rejects(enumeratePortfolioCandidates(input, abort.signal), { name: "AbortError" });
});
