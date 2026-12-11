import type { PortfolioInput } from "./portfolio-input.js";
import type { PortfolioCandidate } from "./portfolio.js";

type Tier = PortfolioInput["tiers"][number];
type Benefit = NonNullable<Tier["benefits"]>[number];
type Parameter = "electricity_price" | "discount_rate" | "pv_unit_price" | "peak_sunshine";
type Scenario = {
  parameter: Parameter;
  value: number;
  unit: "%";
  basis: "relative_change" | "nominal_rate";
  apply: (input: PortfolioInput) => PortfolioInput;
};
type Callbacks = {
  reoptimize(input: PortfolioInput): Promise<PortfolioCandidate | null | "unresolved">;
  evaluate(input: PortfolioInput, tierIds: readonly string[]): PortfolioCandidate;
  signal?: AbortSignal;
};

type Candidate = ReturnType<typeof compactCandidate>;
type Capacity = { amount: number; unit: string | null };
type Transition = "unchanged" | "measure_switch" | "tier_switch" | "infeasible" | "unresolved";
type TierChange = {
  measureId: string;
  oldCapacity: number | null;
  newCapacity: number | null;
  unit: string | null;
  reason: "budget_forced_downshift" | "constraint_forced_downshift" | "return_driven_upgrade" | "return_driven_downshift" | "other_tier_change";
};

const priceOffsets = [-20, -10, 10, 20] as const;
const nominalDiscountRates = [4, 6, 8] as const;
const sunshineOffsets = [-10, 10] as const;
const factor = (changePct: number) => 1 + changePct / 100;
const electricityDrivers = new Set<Benefit["driver"]>(["electricity", "pv_electricity"]);

function ready(tier: Tier) {
  return tier.status !== "pending" && typeof tier.investment === "number" && typeof tier.annualOperatingCost === "number" && tier.benefits !== undefined && !!tier.sourceIds?.length;
}

function mapBenefits(tier: Tier, map: (benefit: Benefit) => Benefit): Tier {
  return tier.benefits ? { ...tier, benefits: tier.benefits.map(map) } : tier;
}

function electricityPrice(tier: Tier, multiplier: number) {
  return mapBenefits(tier, claim => electricityDrivers.has(claim.driver)
    ? { ...claim, annualRevenue: claim.annualRevenue * multiplier }
    : claim);
}

function pvUnitPrice(tier: Tier, changePct: number): Tier {
  if (tier.pv?.variableInvestment === undefined || typeof tier.investment !== "number") return tier;
  return { ...tier, investment: tier.investment + tier.pv.variableInvestment * changePct / 100,
    pv: { ...tier.pv, variableInvestment: tier.pv.variableInvestment * factor(changePct) } };
}

function peakSunshine(tier: Tier, multiplier: number) {
  const updated = mapBenefits(tier, claim => claim.driver === "pv_electricity" ? {
    ...claim,
    annualRevenue: claim.annualRevenue * multiplier,
    annualCarbonReductionTons: claim.annualCarbonReductionTons * multiplier,
    ...(claim.annualElectricitySavingKwh !== undefined && { annualElectricitySavingKwh: claim.annualElectricitySavingKwh * multiplier }),
  } : claim);
  return updated.pv ? { ...updated, pv: { ...updated.pv, generationKwh: updated.pv.generationKwh * multiplier } } : updated;
}

function atWaterPrice(input: PortfolioInput, price: number, basePrice: number): PortfolioInput {
  return { ...input, waterPricePerM3: price, tiers: input.tiers.map(tier => mapBenefits(tier, claim => {
    if (claim.driver !== "water" || claim.annualWaterSavingM3 === undefined) return claim;
    return { ...claim, annualRevenue: claim.annualRevenue + (price - basePrice) * claim.annualWaterSavingM3 };
  })) };
}

function makeScenarios(input: PortfolioInput) {
  const scenarios: Scenario[] = [];
  const skipped: { parameter: Parameter; reason: string }[] = [];
  const tiers = input.tiers.filter(ready);
  const claims = tiers.flatMap(tier => tier.benefits ?? []);
  const pv = tiers.filter(tier => tier.pv || tier.benefits?.some(claim => claim.driver === "pv_electricity"));
  function byTier(parameter: Parameter, offsets: readonly number[], transform: (tier: Tier, value: number) => Tier) {
    for (const value of offsets) scenarios.push({
      parameter, value, unit: "%", basis: "relative_change",
      apply: source => ({ ...source, tiers: source.tiers.map(tier => transform(tier, value)) }),
    });
  }

  if (claims.some(claim => electricityDrivers.has(claim.driver) && claim.annualRevenue !== 0)) {
    byTier("electricity_price", priceOffsets, (tier, value) => electricityPrice(tier, factor(value)));
  } else skipped.push({ parameter: "electricity_price", reason: "缺少明确按电价变化的收益项。" });

  for (const value of nominalDiscountRates) scenarios.push({
    parameter: "discount_rate", value, unit: "%", basis: "nominal_rate",
    apply: source => ({ ...source, finance: { ...source.finance, discountRatePct: value } }),
  });

  if (pv.length && pv.every(tier => tier.pv?.variableInvestment !== undefined) && pv.some(tier => tier.pv!.variableInvestment! > 0)) {
    byTier("pv_unit_price", priceOffsets, pvUnitPrice);
  } else skipped.push({ parameter: "pv_unit_price", reason: "各个可比光伏档位需列出随单价变化的投资额，且至少一档有可变投资。" });

  if (pv.length && pv.every(tier => !!tier.pv && tier.benefits?.some(claim => claim.driver === "pv_electricity")) && pv.some(tier => tier.pv!.generationKwh > 0)) {
    byTier("peak_sunshine", sunshineOffsets, (tier, value) => peakSunshine(tier, factor(value)));
  } else skipped.push({ parameter: "peak_sunshine", reason: "各个可比光伏档位需提供发电量及其对应的收益、节电和减碳口径。" });

  return { scenarios, skipped };
}

function compactCandidate(candidate: PortfolioCandidate) {
  return {
    tierIds: candidate.tierIds,
    investment: candidate.investment,
    annualGrossBenefit: candidate.annualGrossBenefit,
    annualNetBenefit: candidate.annualNetBenefit,
    annualElectricitySavingKwh: candidate.annualElectricitySavingKwh,
    annualWaterSavingM3: candidate.annualWaterSavingM3,
    annualCarbonReductionTons: candidate.annualCarbonReductionTons,
    pvGenerationKwh: candidate.pvGenerationKwh,
    npv: candidate.npv,
    paybackYears: candidate.paybackYears,
    failedChecks: candidate.checks.filter(check => !check.passed),
  };
}

function groupMeasures(input: PortfolioInput, tierIds: readonly string[]) {
  const byId = new Map(input.tiers.map(tier => [tier.id, tier]));
  const groups = new Map<string, Tier[]>();
  for (const tierId of tierIds) {
    const tier = byId.get(tierId);
    if (!tier) continue;
    const group = groups.get(tier.measureId) ?? [];
    group.push(tier);
    groups.set(tier.measureId, group);
  }
  return groups;
}

function capacity(tiers: readonly Tier[]): Capacity | null {
  const first = tiers[0];
  if (!first) return null;
  const unit = first.capacityUnit ?? (first.capacity === undefined && first.pv?.capacityKw !== undefined ? "kW" : null);
  if (!unit) return null;
  let amount = 0;
  for (const tier of tiers) {
    const value = tier.capacity ?? tier.pv?.capacityKw;
    const valueUnit = tier.capacityUnit ?? (tier.capacity === undefined && tier.pv?.capacityKw !== undefined ? "kW" : null);
    if (value === undefined || valueUnit !== unit) return null;
    amount += value;
  }
  return { amount, unit };
}

function sameIds(left: readonly string[], right: readonly string[]) {
  const keys = new Set(right);
  return left.length === right.length && left.every(id => keys.has(id));
}

function comparison(input: PortfolioInput, baseline: Candidate, best: Candidate | null): { transition: Transition; tierChanges: TierChange[] } {
  if (!best) return { transition: "infeasible", tierChanges: [] };
  if (sameIds(baseline.tierIds, best.tierIds)) return { transition: "unchanged", tierChanges: [] };

  const before = groupMeasures(input, baseline.tierIds), after = groupMeasures(input, best.tierIds);
  const transition = sameIds([...before.keys()], [...after.keys()]) ? "tier_switch" : "measure_switch";
  const tierChanges: TierChange[] = [];
  const budgetBound = baseline.failedChecks.length === 1 && baseline.failedChecks[0]?.id === "budget";
  for (const [measureId, oldTiers] of before) {
    const newTiers = after.get(measureId);
    if (!newTiers || sameIds(oldTiers.map(tier => tier.id), newTiers.map(tier => tier.id))) continue;
    const oldCapacity = capacity(oldTiers), newCapacity = capacity(newTiers);
    let reason: TierChange["reason"] = "other_tier_change";
    const comparable = !!oldCapacity && !!newCapacity && oldCapacity.unit === newCapacity.unit;
    if (comparable && newCapacity.amount < oldCapacity.amount) {
      reason = budgetBound ? "budget_forced_downshift"
        : baseline.failedChecks.length ? "constraint_forced_downshift" : "return_driven_downshift";
    } else if (comparable && newCapacity.amount > oldCapacity.amount && !baseline.failedChecks.length) {
      reason = "return_driven_upgrade";
    }
    tierChanges.push({ measureId, oldCapacity: oldCapacity?.amount ?? null, newCapacity: newCapacity?.amount ?? null,
      unit: comparable ? oldCapacity.unit : null, reason });
  }
  return { transition, tierChanges };
}

function band(values: readonly number[]) {
  return values.length ? { min: Math.min(...values), max: Math.max(...values) } : null;
}

type SensitivityCase = Pick<Scenario, "parameter" | "value" | "unit" | "basis"> & {
  baseline: Candidate;
  best: Candidate | null;
  transition: Transition;
  tierChanges: TierChange[];
};

function capacityBands(input: PortfolioInput, baselineTierIds: string[], cases: SensitivityCase[]) {
  const optima = [baselineTierIds, ...cases.flatMap(item => item.best ? [item.best.tierIds] : [])];
  const estimates = new Map<string, { measureId: string; unit: string | null; values: number[] }>();
  for (const tiers of optima) {
    for (const [measureId, selected] of groupMeasures(input, tiers)) {
      const result = capacity(selected);
      if (!result) continue;
      const key = JSON.stringify([measureId, result.unit]);
      const record = estimates.get(key) ?? { measureId, unit: result.unit, values: [] };
      record.values.push(result.amount);
      estimates.set(key, record);
    }
  }
  return [...estimates.values()].map(({ measureId, unit, values }) => ({
    measureId, unit, ...band(values)!, availableValues: [...new Set(values)].sort((a, b) => a - b),
    selectedCaseCount: values.length, feasibleCaseCount: optima.length,
  }));
}

type WaterThreshold = {
  pricePerM3: number | null;
  reason?: string;
  baseline?: Candidate;
  bestAtThreshold?: Candidate | null;
};

async function waterBreakEven(input: PortfolioInput, base: PortfolioCandidate, callbacks: Callbacks) {
  const basePrice = input.waterPricePerM3;
  const unavailable = (reason: string) => ({ unit: "元/m³", basePricePerM3: basePrice ?? null,
    npv: { pricePerM3: null, reason } satisfies WaterThreshold,
    payback: { pricePerM3: null, reason } satisfies WaterThreshold });
  if (basePrice === undefined) return unavailable("缺少已核定的基准水价。");

  const ids = new Set(base.tierIds);
  const waterClaims = input.tiers.filter(tier => ids.has(tier.id)).flatMap(tier => (tier.benefits ?? []).filter(claim => claim.driver === "water"));
  if (!waterClaims.some(claim => (claim.annualWaterSavingM3 ?? 0) > 0)
    || waterClaims.some(claim => claim.annualWaterSavingM3 === undefined || claim.annualWaterSavingM3 < 0)) {
    return unavailable("基准组合缺少完整、可随水价重算的节水收益及节水量。");
  }

  const canReoptimize = input.tiers.filter(ready).every(tier => tier.benefits?.every(claim => claim.driver !== "water" || claim.annualWaterSavingM3 !== undefined));
  const paybackLimit = input.constraints.maxPaybackYears;
  const evaluations = new Map<number, PortfolioCandidate>();
  const solvedAtThreshold = new Map<number, PortfolioCandidate | null | "unresolved">();

  function at(price: number) {
    callbacks.signal?.throwIfAborted();
    const known = evaluations.get(price);
    if (known) return known;
    const result = callbacks.evaluate(atWaterPrice(input, price, basePrice!), base.tierIds);
    evaluations.set(price, result);
    return result;
  }

  async function threshold(passes: (trial: PortfolioCandidate) => boolean): Promise<WaterThreshold> {
    let left = 0;
    let right = Math.max(1, basePrice!);
    if (passes(at(0))) right = 0;
    else {
      for (let attempt = 0; attempt < 60 && !passes(at(right)); attempt++) right *= 2;
      if (!passes(at(right))) return { pricePerM3: null, reason: "在数值搜索范围内未满足本项判据。" };
      for (let step = 0; step < 56 && right - left > 1e-8 * Math.max(1, right); step++) {
        const midpoint = (left + right) / 2;
        if (passes(at(midpoint))) right = midpoint;
        else left = midpoint;
      }
    }
    const baseline = compactCandidate(at(right));
    if (!canReoptimize) return { pricePerM3: right, baseline, reason: "其他候选档位存在未分解的节水收益，只计算基准组合的临界水价。" };
    if (!solvedAtThreshold.has(right)) solvedAtThreshold.set(right, await callbacks.reoptimize(atWaterPrice(input, right, basePrice!)));
    const optimal = solvedAtThreshold.get(right);
    if (optimal === "unresolved") return { pricePerM3: right, baseline, reason: "临界水价已计算，求解器未能证明该水价下的组合最优性。" };
    return { pricePerM3: right, baseline, bestAtThreshold: optimal ? compactCandidate(optimal) : null };
  }

  const npv = await threshold(trial => trial.npv >= 0);
  const payback = paybackLimit === undefined ? { pricePerM3: null, reason: "未设置回收期上限。" }
    : await threshold(trial => trial.paybackYears !== null && trial.paybackYears <= paybackLimit);
  return { unit: "元/m³", basePricePerM3: basePrice, npv, payback };
}

export async function runPortfolioSensitivity(input: PortfolioInput, base: PortfolioCandidate, callbacks: Callbacks) {
  const { scenarios, skipped } = makeScenarios(input);
  const cases: SensitivityCase[] = [];
  for (const { parameter, value, unit, basis, apply } of scenarios) {
    callbacks.signal?.throwIfAborted();
    const perturbed = apply(input);
    const baseline = compactCandidate(callbacks.evaluate(perturbed, base.tierIds));
    const optimum = await callbacks.reoptimize(perturbed);
    if (optimum === "unresolved") {
      cases.push({ parameter, value, unit, basis, baseline, best: null, transition: "unresolved", tierChanges: [] });
      continue;
    }
    const best = optimum ? compactCandidate(optimum) : null;
    cases.push({ parameter, value, unit, basis, baseline, best, ...comparison(perturbed, baseline, best) });
  }
  const baselineCases = [compactCandidate(base), ...cases.map(item => item.baseline)];
  const paybacks = baselineCases.flatMap(item => item.paybackYears === null ? [] : [item.paybackYears]);
  const infeasibleCases = cases.filter(item => item.transition === "infeasible").length;
  const unresolvedCases = cases.filter(item => item.transition === "unresolved").length;
  const compositionSwitches = cases.filter(item => item.transition === "measure_switch").length;
  const tierSwitches = cases.filter(item => item.transition === "tier_switch").length;
  return {
    cases, skipped, waterPriceBreakEven: await waterBreakEven(input, base, callbacks),
    robustness: {
      recommendedMeasureIds: [...groupMeasures(input, base.tierIds).keys()],
      compositionStability: compositionSwitches ? "changed" : infeasibleCases || unresolvedCases || skipped.length ? "insufficient_coverage" : "stable",
      compositionSwitches, tierSwitches, infeasibleCases, unresolvedCases,
      capacityBands: capacityBands(input, base.tierIds, cases),
      baselineNpvBand: band(baselineCases.map(item => item.npv)), baselinePaybackBand: band(paybacks),
      baselineNoPaybackCases: baselineCases.length - paybacks.length,
    },
  };
}
