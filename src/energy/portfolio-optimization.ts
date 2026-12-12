import type { LegacyHighsSolution } from "highs";
import { solveHighs } from "./highs.js";
import { netPresentValue } from "./finance-math.js";

/**
 * 跨措施统一组合比选层。
 *
 * 各分项测算（照明、光伏、雨水、节水、变压器等）先逐档算出系数，
 * 本模块在预算、回收期、节电/节水目标等硬约束下用 MILP 求最优组合，
 * 并给出双视角结果：价值视角（预算内 NPV 最大）与合规视角（达目标最小投资），
 * 以及预算扫描得到的 Pareto 候选和参数敏感性翻转分析。
 * 系数必须来自各分项测算的真实输出；本模块不估算、不改写任何数字。
 */

export interface PortfolioTier {
  id: string;
  measureId: string;
  name: string;
  investment: number;
  annualSavingYuan: number;
  annualKwhSaved?: number;
  annualWaterSavedM3?: number;
  co2ReductionT?: number;
  lifeYears: number;
  exclusiveGroup?: string;
}

export interface PortfolioInputs {
  tiers: PortfolioTier[];
  budgetYuan: number;
  discountRate?: number;
  maxPaybackYears?: number;
  minKwhSaved?: number;
  minWaterSavedM3?: number;
  minCo2ReductionT?: number;
}

export interface PortfolioTierRow extends PortfolioTier {
  npvYuan: number;
  selected: boolean;
}

export interface PortfolioResult {
  status: "optimal" | "infeasible";
  objective: "maxNpv" | "minInvestment";
  investment: number;
  annualSavingYuan: number;
  annualKwhSaved: number;
  annualWaterSavedM3: number;
  co2ReductionT: number;
  npvYuan: number;
  paybackYears: number | null;
  rows: PortfolioTierRow[];
}

export interface PortfolioParetoCandidate {
  budgetYuan: number;
  result: PortfolioResult;
}

export interface PortfolioSensitivityRow {
  scenario: string;
  status: "optimal" | "infeasible";
  selectedTierIds: string[];
  measureSelectionFlips: string[];
  tierFlips: string[];
  forcedDowngrade: boolean;
  npvYuan: number;
  investment: number;
}

export interface PortfolioSensitivityResult {
  base: PortfolioResult;
  rows: PortfolioSensitivityRow[];
}

const maxTiers = 512;

function record(value: unknown, context: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`请填写${context}。`);
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 200) {
    throw new Error(`${label}须为 1 至 200 个字符。`);
  }
  return value.trim();
}

function optionalText(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return requiredText(value, label);
}

function nonnegative(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`${label}须为有限的非负数。`);
  return value === 0 ? 0 : value;
}

function optionalNonnegative(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  return nonnegative(value, label);
}

function positive(value: unknown, label: string): number {
  const amount = nonnegative(value, label);
  if (amount === 0) throw new Error(`${label}须大于 0。`);
  return amount;
}

export function reviewPortfolioInputs(value: unknown): PortfolioInputs {
  const input = record(value, "组合比选输入");
  if (!Array.isArray(input.tiers) || !input.tiers.length || input.tiers.length > maxTiers) {
    throw new Error(`组合比选至少需要 1 个措施档位，且不超过 ${maxTiers} 个。`);
  }
  const ids = new Set<string>();
  const tiers = input.tiers.map((raw, index) => {
    const tier = record(raw, `第 ${index + 1} 个措施档位`);
    const id = requiredText(tier.id, `第 ${index + 1} 个档位的编号`);
    if (ids.has(id)) throw new Error(`措施档位编号「${id}」重复。`);
    ids.add(id);
    const lifeYears = positive(tier.lifeYears, `档位「${id}」的寿命`);
    if (!Number.isInteger(lifeYears) || lifeYears > 100) throw new Error(`档位「${id}」的寿命须为 1 至 100 的整数年。`);
    return {
      id,
      measureId: requiredText(tier.measureId, `档位「${id}」的措施编号`),
      name: requiredText(tier.name, `档位「${id}」的名称`),
      investment: nonnegative(tier.investment, `档位「${id}」的投资`),
      annualSavingYuan: nonnegative(tier.annualSavingYuan, `档位「${id}」的年节约金额`),
      annualKwhSaved: optionalNonnegative(tier.annualKwhSaved, `档位「${id}」的年节电量`),
      annualWaterSavedM3: optionalNonnegative(tier.annualWaterSavedM3, `档位「${id}」的年节水量`),
      co2ReductionT: optionalNonnegative(tier.co2ReductionT, `档位「${id}」的年减碳量`),
      lifeYears,
      exclusiveGroup: optionalText(tier.exclusiveGroup, `档位「${id}」的互斥组`),
    } satisfies PortfolioTier;
  });
  const discountRate = input.discountRate === undefined || input.discountRate === null ? 0.06 : nonnegative(input.discountRate, "折现率");
  if (discountRate >= 1) throw new Error("折现率须小于 100%。");
  return {
    tiers,
    budgetYuan: positive(input.budgetYuan, "项目预算"),
    discountRate,
    maxPaybackYears: optionalNonnegative(input.maxPaybackYears, "回收期上限"),
    minKwhSaved: optionalNonnegative(input.minKwhSaved, "年节电量下限"),
    minWaterSavedM3: optionalNonnegative(input.minWaterSavedM3, "年节水量下限"),
    minCo2ReductionT: optionalNonnegative(input.minCo2ReductionT, "年减碳量下限"),
  };
}

function tierNpv(tier: PortfolioTier, discountRate: number): number {
  const flows = Array.from({ length: tier.lifeYears }, () => tier.annualSavingYuan);
  const npv = netPresentValue(tier.investment, flows, discountRate);
  if (!Number.isFinite(npv)) throw new Error(`档位「${tier.id}」的净现值无法计算，请核对投资、年节约与寿命。`);
  return npv;
}

function terms(coefficients: readonly number[]): string {
  const parts = coefficients.flatMap((coefficient, index) => coefficient ? [{ coefficient, index }] : []);
  if (!parts.length) return "0 x0";
  return parts.map(({ coefficient, index }, position) => {
    const magnitude = Math.abs(coefficient);
    const term = `${magnitude} x${index}`;
    if (position === 0) return coefficient < 0 ? `- ${term}` : term;
    return coefficient < 0 ? `- ${term}` : `+ ${term}`;
  }).join(" ");
}

function portfolioModel(inputs: PortfolioInputs, objective: "maxNpv" | "minInvestment", budgetYuan: number): string {
  const tiers = inputs.tiers;
  const npvs = tiers.map(tier => tierNpv(tier, inputs.discountRate!));
  const constraints: string[] = [
    ` budget: ${terms(tiers.map(tier => tier.investment))} <= ${budgetYuan}`,
  ];
  if (inputs.maxPaybackYears !== undefined) {
    // 回收期约束线性化：总投资 <= 回收期上限 × 总年节约
    const paybackTerms = tiers.map(tier => tier.investment - inputs.maxPaybackYears! * tier.annualSavingYuan);
    constraints.push(` payback: ${terms(paybackTerms)} <= 0`);
  }
  if (inputs.minKwhSaved !== undefined) {
    constraints.push(` kwh_floor: ${terms(tiers.map(tier => tier.annualKwhSaved ?? 0))} >= ${inputs.minKwhSaved}`);
  }
  if (inputs.minWaterSavedM3 !== undefined) {
    constraints.push(` water_floor: ${terms(tiers.map(tier => tier.annualWaterSavedM3 ?? 0))} >= ${inputs.minWaterSavedM3}`);
  }
  if (inputs.minCo2ReductionT !== undefined) {
    constraints.push(` co2_floor: ${terms(tiers.map(tier => tier.co2ReductionT ?? 0))} >= ${inputs.minCo2ReductionT}`);
  }
  const groups = new Map<string, string[]>();
  tiers.forEach((tier, index) => {
    const measure = groups.get(`measure:${tier.measureId}`) ?? [];
    measure.push(`x${index}`);
    groups.set(`measure:${tier.measureId}`, measure);
    if (tier.exclusiveGroup) {
      const exclusive = groups.get(`exclusive:${tier.exclusiveGroup}`) ?? [];
      exclusive.push(`x${index}`);
      groups.set(`exclusive:${tier.exclusiveGroup}`, exclusive);
    }
  });
  [...groups.values()].filter(variables => variables.length > 1)
    .forEach((variables, index) => constraints.push(` group_${index}: ${variables.join(" + ")} <= 1`));
  return [
    objective === "maxNpv" ? "Maximize" : "Minimize",
    ` obj: ${objective === "maxNpv" ? terms(npvs) : terms(tiers.map(tier => tier.investment))}`,
    "Subject To",
    ...constraints,
    "Bounds",
    ...tiers.map((_, index) => ` 0 <= x${index} <= 1`),
    "Generals",
    ...tiers.map((_, index) => ` x${index}`),
    "End",
  ].join("\n");
}

function chosenSelection(solution: LegacyHighsSolution, tiers: PortfolioTier[]): Set<string> {
  if (solution.Status !== "Optimal") throw new Error("求解器未能证明最优组合，请核对输入参数后重试。");
  const selected = new Set<string>();
  tiers.forEach((tier, index) => {
    const column = solution.Columns[`x${index}`];
    const value = column && "Primal" in column ? column.Primal : NaN;
    const rounded = Math.round(value);
    if (!Number.isSafeInteger(rounded) || Math.abs(value - rounded) > 1e-6 || rounded < 0 || rounded > 1) {
      throw new Error(`档位「${tier.name}」未得到有效的 0/1 选择结果。`);
    }
    if (rounded === 1) selected.add(tier.id);
  });
  return selected;
}

function buildResult(inputs: PortfolioInputs, objective: "maxNpv" | "minInvestment", selected: Set<string> | null): PortfolioResult {
  const rows = inputs.tiers.map(tier => ({
    ...tier,
    npvYuan: tierNpv(tier, inputs.discountRate!),
    selected: selected?.has(tier.id) ?? false,
  }));
  const chosen = rows.filter(row => row.selected);
  const sum = (pick: (row: PortfolioTierRow) => number) => chosen.reduce((total, row) => total + pick(row), 0);
  const investment = sum(row => row.investment);
  const annualSavingYuan = sum(row => row.annualSavingYuan);
  return {
    status: selected ? "optimal" : "infeasible",
    objective,
    investment,
    annualSavingYuan,
    annualKwhSaved: sum(row => row.annualKwhSaved ?? 0),
    annualWaterSavedM3: sum(row => row.annualWaterSavedM3 ?? 0),
    co2ReductionT: sum(row => row.co2ReductionT ?? 0),
    npvYuan: sum(row => row.npvYuan),
    paybackYears: annualSavingYuan > 0 ? investment / annualSavingYuan : null,
    rows,
  };
}

async function solvePortfolio(inputs: PortfolioInputs, objective: "maxNpv" | "minInvestment", budgetYuan: number, signal?: AbortSignal): Promise<PortfolioResult> {
  signal?.throwIfAborted();
  const solution = await solveHighs(portfolioModel(inputs, objective, budgetYuan), {
    output_flag: false, time_limit: 30, mip_abs_gap: 0, mip_rel_gap: 0, mip_feasibility_tolerance: 1e-9,
  }, signal);
  signal?.throwIfAborted();
  if (solution.Status === "Infeasible") return buildResult(inputs, objective, null);
  const result = buildResult(inputs, objective, chosenSelection(solution, inputs.tiers));
  const selected = result.rows.filter(row => row.selected);
  const measures = selected.map(row => row.measureId);
  const groups = selected.flatMap(row => row.exclusiveGroup ? [row.exclusiveGroup] : []);
  const tolerance = 1e-6;
  if (new Set(measures).size !== measures.length || new Set(groups).size !== groups.length
    || result.investment > budgetYuan + tolerance
    || result.annualKwhSaved + tolerance < (inputs.minKwhSaved ?? 0)
    || result.annualWaterSavedM3 + tolerance < (inputs.minWaterSavedM3 ?? 0)
    || result.co2ReductionT + tolerance < (inputs.minCo2ReductionT ?? 0)
    || inputs.maxPaybackYears !== undefined && result.investment > inputs.maxPaybackYears * result.annualSavingYuan + tolerance) {
    throw new Error("求解组合未通过互斥、预算、节约目标或回收期复核。");
  }
  return result;
}

/** 价值视角：预算与回收期等硬约束下 NPV 最大的组合。 */
export async function calculatePortfolioOptimization(value: PortfolioInputs, signal?: AbortSignal): Promise<PortfolioResult> {
  signal?.throwIfAborted();
  const inputs = reviewPortfolioInputs(value);
  return solvePortfolio(inputs, "maxNpv", inputs.budgetYuan, signal);
}

/** 合规视角：满足节电/节水/减碳下限的最小投资组合（预算仍为硬约束）。 */
export async function calculatePortfolioCompliance(value: PortfolioInputs, signal?: AbortSignal): Promise<PortfolioResult> {
  signal?.throwIfAborted();
  const inputs = reviewPortfolioInputs(value);
  return solvePortfolio(inputs, "minInvestment", inputs.budgetYuan, signal);
}

/** ε-约束扫描：按预算比例逐档求 NPV 最优，得到 Pareto 候选（去重）。 */
export async function calculatePortfolioPareto(
  value: PortfolioInputs,
  budgetFractions: readonly number[] = [0.3, 0.5, 0.7, 0.85, 1],
  signal?: AbortSignal,
): Promise<PortfolioParetoCandidate[]> {
  signal?.throwIfAborted();
  const inputs = reviewPortfolioInputs(value);
  const fractions = [...new Set(budgetFractions)].sort((a, b) => a - b);
  if (!fractions.length || fractions.some(fraction => !Number.isFinite(fraction) || fraction <= 0 || fraction > 1)) {
    throw new Error("Pareto 预算比例须为 0 到 1 之间的数。");
  }
  const candidates: PortfolioParetoCandidate[] = [];
  const seen = new Set<string>();
  for (const fraction of fractions) {
    const budgetYuan = Math.round(inputs.budgetYuan * fraction);
    const result = await solvePortfolio(inputs, "maxNpv", budgetYuan, signal);
    if (result.status !== "optimal") continue;
    const key = result.rows.filter(row => row.selected).map(row => row.id).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ budgetYuan, result });
  }
  return candidates;
}

function measureSelection(result: PortfolioResult): Set<string> {
  return new Set(result.rows.filter(row => row.selected).map(row => row.measureId));
}

function tierSelection(result: PortfolioResult): Set<string> {
  return new Set(result.rows.filter(row => row.selected).map(row => row.id));
}

function flips(base: Set<string>, current: Set<string>): string[] {
  return [...base].filter(id => !current.has(id)).concat([...current].filter(id => !base.has(id))).sort();
}

function perturbed(inputs: PortfolioInputs, investmentScale: (tier: PortfolioTier) => number, savingScale: (tier: PortfolioTier) => number): PortfolioInputs {
  return {
    ...inputs,
    tiers: inputs.tiers.map(tier => ({
      ...tier,
      investment: Math.round(tier.investment * investmentScale(tier)),
      annualSavingYuan: tier.annualSavingYuan * savingScale(tier),
    })),
  };
}

/**
 * 敏感性分析：逐措施扰动投资与年节约（±10%/±20% 及组合不利/有利），
 * 区分“措施构成翻转”（措施进出组合）与“档位翻转”（同措施换档），
 * 并标记基准组合在扰动下超预算被迫降档的情形。
 */
export async function calculatePortfolioSensitivity(value: PortfolioInputs, signal?: AbortSignal): Promise<PortfolioSensitivityResult> {
  signal?.throwIfAborted();
  const inputs = reviewPortfolioInputs(value);
  const base = await solvePortfolio(inputs, "maxNpv", inputs.budgetYuan, signal);
  if (base.status !== "optimal") return { base, rows: [] };
  const baseMeasures = measureSelection(base);
  const baseTiers = tierSelection(base);
  const baseInvestment = base.investment;
  const measureIds = [...new Set(inputs.tiers.map(tier => tier.measureId))];
  const scenarios: { name: string; inputs: PortfolioInputs }[] = [];
  for (const measureId of measureIds) {
    for (const scale of [1.1, 1.2, 0.9]) {
      scenarios.push({
        name: `${measureId} 投资${scale > 1 ? "+" : ""}${Math.round((scale - 1) * 100)}%`,
        inputs: perturbed(inputs, tier => tier.measureId === measureId ? scale : 1, () => 1),
      });
    }
    for (const scale of [0.9, 0.8]) {
      scenarios.push({
        name: `${measureId} 年节约${Math.round((scale - 1) * 100)}%`,
        inputs: perturbed(inputs, () => 1, tier => tier.measureId === measureId ? scale : 1),
      });
    }
  }
  scenarios.push(
    { name: "组合不利（全部投资+10%、年节约-10%）", inputs: perturbed(inputs, () => 1.1, () => 0.9) },
    { name: "组合有利（全部投资-10%、年节约+10%）", inputs: perturbed(inputs, () => 0.9, () => 1.1) },
  );
  const rows: PortfolioSensitivityRow[] = [];
  for (const scenario of scenarios) {
    const result = await solvePortfolio(scenario.inputs, "maxNpv", inputs.budgetYuan, signal);
    const selectedTierIds = result.rows.filter(row => row.selected).map(row => row.id);
    const perturbedBaseInvestment = scenario.inputs.tiers
      .filter(tier => baseTiers.has(tier.id))
      .reduce((total, tier) => total + tier.investment, 0);
    rows.push({
      scenario: scenario.name,
      status: result.status,
      selectedTierIds,
      measureSelectionFlips: result.status === "optimal" ? flips(baseMeasures, measureSelection(result)) : [],
      tierFlips: result.status === "optimal" ? flips(baseTiers, tierSelection(result)) : [],
      forcedDowngrade: perturbedBaseInvestment > inputs.budgetYuan && baseInvestment <= inputs.budgetYuan,
      npvYuan: result.npvYuan,
      investment: result.investment,
    });
  }
  return { base, rows };
}
