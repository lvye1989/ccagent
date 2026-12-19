import { EnergyError } from "./energy-error.js";
import { implementationPlan } from "./measure-rules.js";
import { netPresentValue } from "./finance-math.js";
import { solveHighs } from "./highs.js";
import { energyPortfolioInputSchema, type PortfolioBenefit, type PortfolioInput, type PortfolioTier } from "./portfolio-input.js";
import { diagnosePortfolioConflict } from "./portfolio-conflicts.js";
import { runPortfolioSensitivity } from "./portfolio-sensitivity.js";

type Measure = Pick<PortfolioTier, "id" | "measureId" | "name" | "capacity" | "capacityUnit">;
type Check = { id: string; label: string; value: number | null; limit: number; relation: "<=" | ">="; passed: boolean };
export type PortfolioCandidate = {
  tierIds: string[]; measures: Measure[]; sourceIds: string[];
  implementation?: ReturnType<typeof implementationPlan>;
  investment: number; annualOperatingCost: number; annualGrossBenefit: number; annualNetBenefit: number;
  annualElectricitySavingKwh: number; annualWaterSavingM3: number; annualHeatSavingGj: number;
  annualGasSavingM3: number; annualCarbonReductionTons: number; pvGenerationKwh: number; pvRoofAreaM2: number; pvCapacityKw: number;
  npv: number; paybackYears: number | null; checks: Check[];
  overlaps: { key: string; countedTierId: string; excludedTierIds: string[]; excludedAnnualRevenue: number }[];
};

type ReviewedTier = PortfolioTier & { investment: number; annualOperatingCost: number; benefits: PortfolioBenefit[]; sourceIds: string[] };
type Metric = "investment" | "annualOperatingCost" | "annualGrossBenefit" | "annualNetBenefit" | "annualElectricitySavingKwh"
  | "annualWaterSavingM3" | "annualHeatSavingGj" | "annualGasSavingM3" | "annualCarbonReductionTons" | "pvGenerationKwh" | "pvRoofAreaM2" | "pvCapacityKw";
type Terms = Map<string, number>;
type Claim = { tier: ReviewedTier; benefit: PortfolioBenefit; variable: string };
type Row = Pick<Check, "id" | "label" | "limit" | "relation"> & { terms: Terms };
type SolveResult = { status: "optimal"; candidate: PortfolioCandidate } | { status: "infeasible" | "unresolved"; candidate?: undefined };

const orientations = [
  ["npv", "净现值最大"], ["carbon", "年减碳量最大"], ["fast_payback", "静态回收期最短"], ["economy", "投资最少"],
] as const;
type Orientation = typeof orientations[number][0];
const metricNames: Metric[] = ["investment", "annualOperatingCost", "annualGrossBenefit", "annualNetBenefit", "annualElectricitySavingKwh",
  "annualWaterSavingM3", "annualHeatSavingGj", "annualGasSavingM3", "annualCarbonReductionTons", "pvGenerationKwh", "pvRoofAreaM2", "pvCapacityKw"];
const claimMetrics = ["annualElectricitySavingKwh", "annualWaterSavingM3", "annualHeatSavingGj", "annualGasSavingM3", "annualCarbonReductionTons"] as const;
const minPositiveCash = 0.000001;

export function reviewedTiers(input: PortfolioInput) {
  const eligible: ReviewedTier[] = [];
  const excluded: { id: string; measureId: string; missing: string[] }[] = [];
  for (const tier of input.tiers) {
    const { investment, annualOperatingCost, benefits, sourceIds } = tier;
    const missing: string[] = [];
    if (tier.status === "pending") missing.push("档位参数待核");
    if (investment == null) missing.push("投资");
    if (annualOperatingCost == null) missing.push("年运维");
    if (benefits === undefined) missing.push("分项年收益和物理节约量");
    if (benefits?.some(b => b.driver === "gas" && (b.annualRevenue > 0 || b.annualCarbonReductionTons > 0)
      && (b.annualGasSavingM3 ?? 0) <= 0)) missing.push("燃气节费或减碳对应的正年节气量");
    if (!sourceIds?.length) missing.push("项目来源编号");
    if (tier.pv || /(?:^pv$|^solar(?:[-_ ]?pv)?$|光伏)/iu.test(tier.measureId) || benefits?.some(benefit => benefit.driver === "pv_electricity")) {
      if (!tier.pv) missing.push("光伏发电量");
      if (input.constraints.maxPvRoofAreaM2 !== undefined && tier.pv?.roofAreaM2 === undefined) missing.push("光伏屋顶占用面积");
      if (input.constraints.maxPvCapacityKw !== undefined && tier.pv?.capacityKw === undefined) missing.push("光伏并网容量");
    }
    if (missing.length) excluded.push({ id: tier.id, measureId: tier.measureId, missing });
    if (!missing.length && investment != null && annualOperatingCost != null && benefits && sourceIds) {
      eligible.push({ ...tier, investment, annualOperatingCost, benefits, sourceIds });
    }
  }
  eligible.sort((a, b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
  return { eligible, excluded };
}

function add(terms: Terms, variable: string, coefficient: number) {
  if (!coefficient) return;
  const total = (terms.get(variable) ?? 0) + coefficient;
  if (total) terms.set(variable, total);
  else terms.delete(variable);
}

function combine(...parts: [Terms, number][]) {
  const terms: Terms = new Map();
  for (const [part, factor] of parts) for (const [variable, coefficient] of part) add(terms, variable, coefficient * factor);
  return terms;
}

function group<T>(items: readonly T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item), values = groups.get(id) ?? [];
    values.push(item);
    groups.set(id, values);
  }
  return groups;
}

function portfolioModel(input: PortfolioInput) {
  const { eligible: tiers, excluded } = reviewedTiers(input);
  const tierVariables = new Map(tiers.map((tier, index) => [tier.id, `x${index}`]));
  const select = (ids: readonly string[]) => new Map(ids.flatMap(id => tierVariables.has(id) ? [[tierVariables.get(id)!, 1] as const] : []));
  const measureGroups = group(tiers, tier => tier.measureId);
  const variables = [...tierVariables.values()];
  const constraints: Row[] = [], overlapRules: Row[] = [];
  const row = (id: string, label: string, terms: Terms, relation: Row["relation"], limit: number) => constraints.push({ id, label, terms, relation, limit });
  const metric = Object.fromEntries(metricNames.map(key => [key, new Map<string, number>()])) as Record<Metric, Terms>;
  const claims: Claim[] = [];
  const shared = new Map<string, Claim[]>();

  tiers.forEach(tier => {
    const variable = tierVariables.get(tier.id)!;
    add(metric.investment, variable, tier.investment);
    add(metric.annualOperatingCost, variable, tier.annualOperatingCost);
    add(metric.pvGenerationKwh, variable, tier.pv?.generationKwh ?? 0);
    add(metric.pvRoofAreaM2, variable, tier.pv?.roofAreaM2 ?? 0);
    add(metric.pvCapacityKw, variable, tier.pv?.capacityKw ?? 0);
    for (const benefit of tier.benefits) {
      const claim = { tier, benefit, variable };
      if (!benefit.overlapKey) { claims.push(claim); continue; }
      const list = shared.get(benefit.overlapKey) ?? [];
      list.push(claim);
      shared.set(benefit.overlapKey, list);
    }
  });

  for (const list of shared.values()) {
    list.sort((a, b) => b.benefit.annualRevenue - a.benefit.annualRevenue);
    const previous: string[] = [];
    for (const claim of list) {
      const variable = `b${variables.length}`;
      variables.push(variable);
      const x = claim.variable;
      claim.variable = variable;
      claims.push(claim);
      // Retain the largest selected claim for each proven overlap, keeping all capital and operating costs.
      overlapRules.push({ id: "", label: "", terms: new Map([[variable, 1], [x, -1]]), relation: "<=", limit: 0 });
      overlapRules.push({ id: "", label: "", terms: new Map([[variable, 1], [x, -1], ...previous.map(item => [item, 1] as const)]), relation: ">=", limit: 0 });
      previous.push(x);
    }
    overlapRules.push({ id: "", label: "", terms: new Map(list.map(claim => [claim.variable, 1])), relation: "<=", limit: 1 });
  }
  for (const { benefit, variable } of claims) {
    add(metric.annualGrossBenefit, variable, benefit.annualRevenue);
    for (const key of claimMetrics) add(metric[key], variable, benefit[key] ?? 0);
  }
  metric.annualNetBenefit = combine([metric.annualGrossBenefit, 1], [metric.annualOperatingCost, -1]);

  const settings = input.constraints;
  row("choose_one", "至少采用一个档位", select(tiers.map(tier => tier.id)), ">=", 1);
  row("budget", "总投资预算", metric.investment, "<=", settings.budget);
  if (settings.maxPaybackYears !== undefined) row("payback", "静态回收期上限", new Map(), "<=", settings.maxPaybackYears);
  const limits = [
    ["electricity_target", "年节电目标", "annualElectricitySavingKwh", ">=", settings.minElectricitySavingKwh],
    ["water_target", "年节水目标", "annualWaterSavingM3", ">=", settings.minWaterSavingM3],
    ["carbon_target", "年减碳目标", "annualCarbonReductionTons", ">=", settings.minCarbonReductionTons],
    ["pv_generation", "光伏发电消纳上限", "pvGenerationKwh", "<=", settings.maxPvGenerationKwh],
    ["pv_roof_area", "光伏屋顶面积", "pvRoofAreaM2", "<=", settings.maxPvRoofAreaM2],
    ["pv_capacity", "光伏并网容量", "pvCapacityKw", "<=", settings.maxPvCapacityKw],
  ] as const;
  for (const [id, label, key, relation, limit] of limits) if (limit !== undefined) row(id, label, metric[key], relation, limit);
  for (const [measureId, members] of measureGroups) {
    if (members.length > 1) row(`same_measure:${measureId}`, `同一措施档位互斥（${measureId}）`, select(members.map(item => item.id)), "<=", 1);
  }
  for (const id of new Set(settings.requiredMeasures ?? [])) {
    row(`required:${id}`, `必须包含措施（${id}）`, select((measureGroups.get(id) ?? []).map(item => item.id)), ">=", 1);
  }
  // Until separately metered incremental savings are available, avoid crediting the same heating or motor load twice.
  for (const pair of [["heat-source", "heating-climate-compensation"], ["central-ac", "variable-drive"],
    ["envelope","heat-source"], ["envelope","heating-climate-compensation"], ["envelope","ac-control"],
    ["heat-recovery","hot-water"], ["heat-recovery","heat-source"], ["heat-recovery","envelope"],
    ["heat-recovery","heating-climate-compensation"], ["solar-storage","solar-pv"]]) {
    const groups = pair.map(id => measureGroups.get(id) ?? []);
    if (groups.every(g => g.length)) row("service:" + pair.join(":"), "共用负荷互斥", select(groups.flat().map(t => t.id)), "<=", 1);
  }
  for (const t of tiers) for (const prior of t.incrementalAfter ?? []) {
    const terms:Terms=select([t.id]);
    const x=tierVariables.get(prior);
    if (x) terms.set(x,-1);
    row("prerequisite:"+t.id+":"+prior,"增量收益须包含前置档位 "+prior,terms,"<=",0);
  }
  for (const rule of implementationPlan([...measureGroups.keys()]).rules) {
    if (rule.kind==="sequence") continue;
    for (const a of measureGroups.get(rule.before)!) for (const b of measureGroups.get(rule.after)!) {
      if (rule.kind==="increment" && (b.incrementalAfter?.includes(a.id) || !a.benefits.length || !b.benefits.length ||
          b.benefits.every(c=>c.overlapKey && a.benefits.some(d=>d.overlapKey===c.overlapKey)))) continue;
      row("coupling:"+a.id+":"+b.id,rule.before+" / "+rule.after+" "+rule.reason,select([a.id,b.id]),"<=",1);
    }
  }
  for (const { id, tierIds } of input.mutualExclusions ?? []) {
    const terms = select(tierIds);
    if (terms.size > 1) row(`exclusive:${id}`, `跨措施互斥（${id}）`, terms, "<=", 1);
  }
  const presentValueFactor = netPresentValue(0, Array.from({ length: input.finance.analysisYears }, () => 1), input.finance.discountRatePct / 100);
  const npv = combine([metric.annualNetBenefit, presentValueFactor], [metric.investment, -1]);
  return { tiers, excluded, tierVariables, variables, shared, constraints, overlapRules, metric, npv, input };
}

type Model = ReturnType<typeof portfolioModel>;

function passes(value: number | null, relation: Row["relation"], limit: number) {
  if (value === null) return false;
  const delta = relation === "<=" ? value - limit : limit - value;
  return delta <= Math.max(1e-8, Math.max(Math.abs(value), Math.abs(limit)) * Number.EPSILON * 32);
}

function evaluate(model: Model, ids: readonly string[], rows = model.constraints): PortfolioCandidate {
  const selected = new Set(ids);
  const tiers = model.tiers.filter(tier => selected.has(tier.id));
  if (tiers.length !== selected.size) throw new Error("组合包含未核定或不存在的档位。");
  const active = new Set(tiers.map(tier => model.tierVariables.get(tier.id)!));
  const overlaps: PortfolioCandidate["overlaps"] = [];
  for (const [key, members] of model.shared) {
    const [first, ...rest] = members.filter(({ tier }) => selected.has(tier.id));
    if (!first) continue;
    active.add(first.variable);
    if (rest.length) overlaps.push({ key, countedTierId: first.tier.id, excludedTierIds: rest.map(({ tier }) => tier.id),
      excludedAnnualRevenue: rest.reduce((sum, item) => sum + item.benefit.annualRevenue, 0) });
  }
  const sum = (terms: Terms) => [...terms].reduce((total, [variable, coefficient]) => active.has(variable) ? total + coefficient : total, 0);
  const totals = Object.fromEntries(metricNames.map(key => [key, sum(model.metric[key])])) as Record<Metric, number>;
  // Use the same convention and threshold as the linearized hard constraint.
  const paybackYears = totals.annualNetBenefit >= minPositiveCash ? totals.investment / totals.annualNetBenefit : null;
  const npv = netPresentValue(totals.investment, Array.from({ length: model.input.finance.analysisYears }, () => totals.annualNetBenefit), model.input.finance.discountRatePct / 100);
  const checks = rows.map(({ id, label, terms, relation, limit }) => {
    const value = id === "payback" ? paybackYears : sum(terms);
    return { id, label, value, limit, relation, passed: passes(value, relation, limit) };
  });
  const measures = tiers.map(({ id, measureId, name, capacity, capacityUnit, pv }) => ({ id, measureId, name: name ?? id,
    capacity: capacity ?? pv?.capacityKw, capacityUnit: capacityUnit ?? (capacity === undefined && pv?.capacityKw !== undefined ? "kW" : undefined) }));
  const plan=implementationPlan(measures.map(m=>m.measureId));
  return { tierIds: tiers.map(tier => tier.id), measures, sourceIds: [...new Set(tiers.flatMap(tier => tier.sourceIds))], ...totals, npv, paybackYears, checks, overlaps,
    ...(plan.rules.length ? {implementation:plan} : {}) };
}

/** Full financial reviews need every eligible combination, including those that win no linear objective. */
export async function enumeratePortfolioCandidates(input: PortfolioInput, signal?: AbortSignal): Promise<{
  candidates: PortfolioCandidate[]; combinations: number;
}> {
  signal?.throwIfAborted();
  const model = portfolioModel(energyPortfolioInputSchema.parse(input));
  const groups = [...group(model.tiers, tier => tier.measureId).values()];
  const limit = 4096;
  let combinations = 1;
  for (const options of groups) {
    combinations *= options.length + 1;
    if (combinations - 1 > limit) {
      throw new EnergyError(`非空档位组合超过 ${limit} 组，请合并或减少档位后重新比选。`, 422, "ENERGY_PORTFOLIO_ENUMERATION_LIMIT");
    }
  }
  combinations--; // All zero digits would select nothing.
  const candidates: PortfolioCandidate[] = [];
  for (let index = 1; index <= combinations; index++) {
    signal?.throwIfAborted();
    // Each mixed-radix digit is zero (omit the measure) or a unique one-based tier ID within its group.
    let digits = index;
    const ids: string[] = [];
    for (const options of groups) {
      const radix = options.length + 1;
      const digit = digits % radix;
      if (digit) ids.push(options[digit - 1]!.id);
      digits = Math.floor(digits / radix);
    }
    const candidate = evaluate(model, ids);
    if (candidate.checks.every(check => check.passed)) candidates.push(candidate);
    if (index % 32 === 0) await new Promise<void>(resolve => setImmediate(resolve));
  }
  signal?.throwIfAborted();
  return { candidates, combinations };
}

function expression(terms: Terms, fallback: string) {
  return [...terms].map(([variable, coefficient], index) => `${coefficient < 0 ? "- " : index ? "+ " : ""}${Math.abs(coefficient)} ${variable}`).join(" ") || `0 ${fallback}`;
}

async function solve(model: Model, objective: Terms, direction: "min" | "max", signal?: AbortSignal, active?: ReadonlySet<string>, paybackCap?: number): Promise<SolveResult> {
  signal?.throwIfAborted();
  const rows = model.constraints.filter(row => !active || active.has(row.id)).map(row => row.id === "payback" && paybackCap !== undefined ? { ...row, limit: paybackCap } : row);
  const lpRows = [...model.overlapRules, ...rows.flatMap(row => row.id === "payback" ? [
    { ...row, terms: combine([model.metric.investment, 1], [model.metric.annualNetBenefit, -row.limit]), limit: 0 },
    { ...row, terms: model.metric.annualNetBenefit, limit: minPositiveCash, relation: ">=" as const },
  ] : [row])];
  if (lpRows.some(row => !row.terms.size && !passes(0, row.relation, row.limit))) return { status: "infeasible" };
  const variable = model.variables[0];
  if (!variable) return { status: "optimal", candidate: evaluate(model, [], rows) };
  const retained = lpRows.filter(row => row.terms.size);
  const text = [direction === "min" ? "Minimize" : "Maximize", ` obj: ${expression(objective, variable)}`, "Subject To",
    ...(retained.length ? retained.map((row, index) => ` c${index}: ${expression(row.terms, variable)} ${row.relation} ${row.limit}`) : [` c0: ${variable} <= 1`]),
    "Binary", ...model.variables.map(name => ` ${name}`), "End"].join("\n");
  const result = await solveHighs(text, {
    output_flag: false, time_limit: 2, mip_abs_gap: 0, mip_rel_gap: 0, mip_feasibility_tolerance: 1e-9,
  }, signal).catch(error => {
    if (error instanceof EnergyError && error.code === "ENERGY_SOLVER_TIMEOUT") return null;
    throw error;
  });
  signal?.throwIfAborted();
  if (!result) return { status: "unresolved" };
  if (result.Status === "Infeasible") return { status: "infeasible" };
  if (result.Status !== "Optimal") return { status: "unresolved" };
  const ids: string[] = [];
  for (const [id, variable] of model.tierVariables) {
    const value = result.Columns[variable]?.Primal;
    if (value === undefined || !Number.isFinite(value) || Math.min(Math.abs(value), Math.abs(1 - value)) > 1e-6) {
      return { status: "unresolved" };
    }
    if (value > 0.5) ids.push(id);
  }
  const candidate = evaluate(model, ids, rows);
  if (candidate.checks.some(check => !check.passed)) return { status: "unresolved" };
  return { status: "optimal", candidate };
}

async function shortestPayback(model: Model, signal?: AbortSignal): Promise<SolveResult> {
  const { investment, annualNetBenefit } = model.metric;
  const initial = await solve(model, annualNetBenefit, "max", signal);
  if (initial.status !== "optimal") return initial;
  let best = initial.candidate;
  // Dinkelbach's method. For positive cash flow B and current ratio q, only I - qB < 0 improves I/B.
  for (let step = 0; step < 64; step++) {
    const years = best.paybackYears;
    if (years === null) return { status: "unresolved" };
    if (years === 0) return { status: "optimal", candidate: best };
    const next = await solve(model, combine([investment, 1], [annualNetBenefit, -years]), "min", signal);
    if (next.status !== "optimal" || next.candidate.paybackYears === null) return { status: "unresolved" };
    if (next.candidate.paybackYears >= years) return { status: "optimal", candidate: best };
    best = next.candidate;
  }
  return { status: "unresolved" };
}

function optimize(model: Model, orientation: Orientation, signal?: AbortSignal) {
  switch (orientation) {
    case "carbon": return solve(model, model.metric.annualCarbonReductionTons, "max", signal);
    case "fast_payback": return shortestPayback(model, signal);
    case "economy": return solve(model, model.metric.investment, "min", signal);
    case "npv": return solve(model, model.npv, "max", signal);
  }
}

export async function compareEnergyPortfolio(value: unknown, signal?: AbortSignal) {
  const input = energyPortfolioInputSchema.parse(value);
  const base = portfolioModel(input);
  const payback: Model = input.constraints.maxPaybackYears === undefined
    ? { ...base, constraints: [...base.constraints, { id: "positive_cash", label: "静态回收期要求年净收益为正",
      terms: base.metric.annualNetBenefit, relation: ">=", limit: minPositiveCash }] }
    : base;
  const scenarios = [];
  const unique = new Map<string, PortfolioCandidate & { orientations: Orientation[] }>();
  const infeasibleModels = new Map<Model, Awaited<ReturnType<typeof diagnosePortfolioConflict>>>();
  for (const [orientation, label] of orientations) {
    const model = orientation === "fast_payback" ? payback : base;
    const knownInfeasible = infeasibleModels.get(base) ?? infeasibleModels.get(model);
    const result: SolveResult = knownInfeasible ? { status: "infeasible" }
      : await optimize(model, orientation, signal);
    const candidate = result.candidate ?? null;
    const missingRequired = (model.input.constraints.requiredMeasures ?? []).filter(id => !model.tiers.some(tier => tier.measureId === id)
      && model.excluded.some(tier => tier.measureId === id));
    const pendingTiers = model.excluded.length > 0;
    const status = result.status === "infeasible" && pendingTiers ? "pending" : result.status;
    const conflicts = result.status === "infeasible" ? knownInfeasible ?? await diagnosePortfolioConflict(model.constraints, {
      solve: (activeIds, objective, paybackCap) => solve(model, objective ? model.metric[objective.metric] : new Map(), objective?.direction ?? "max", signal, activeIds, paybackCap), signal,
    }) : null;
    if (conflicts && !knownInfeasible) infeasibleModels.set(model, conflicts);
    scenarios.push({ orientation, label, status, candidate, conflicts, missingRequired, constraints: model.input.constraints });
    if (candidate) {
      const key = JSON.stringify(candidate.tierIds);
      const current = unique.get(key);
      if (current) current.orientations.push(orientation);
      else unique.set(key, { ...candidate, orientations: [orientation] });
    }
  }
  const primary = scenarios[0]?.candidate;
  const sensitivity = input.sensitivity !== false && primary ? await runPortfolioSensitivity({ ...input, tiers: base.tiers }, primary, {
    reoptimize: async scenario => {
      const model = portfolioModel(scenario);
      const solved = await solve(model, model.npv, "max", signal);
      if (solved.status === "unresolved") return "unresolved";
      return solved.candidate ?? null;
    },
    evaluate: (scenario, ids) => evaluate(portfolioModel(scenario), ids), signal,
  }) : null;
  const baselineStatus = scenarios[0]?.status ?? "unresolved";
  return {
    status: primary ? "optimal" : unique.size ? "partial" : baselineStatus, baselineStatus, scenarios,
    candidates: [...unique.values()], sensitivity, excludedTiers: base.excluded,
    assumptions: { finance: input.finance, paybackBasis: "静态回收期＝组合投资÷正年净收益", sensitivityOrientation: "npv",
      ignoredLegacyOptions: (["carbonWeight", "economyBudgetPct", "economyElectricityTargetPct"] as const).filter(key => input[key] !== undefined),
      objectiveFastPayback: "最小化静态回收期", overlapBasis: "同编号计入年毛收益最高的一项及其物理节约量和减碳量，保留所有入选档位的投资和运维" },
  };
}
