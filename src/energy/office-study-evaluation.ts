import { setImmediate as yieldToIO } from "node:timers/promises";
import { EnergyError } from "./energy-error.js";
import { evaluateObjectives, defaultWeights, type ObjectiveWeights } from "./office-objectives.js";
import { gasConsumptionIssue, simulateCandidateFinance, type PortfolioFinanceReview } from "./office-portfolio-finance.js";
import { enumeratePortfolioCandidates, reviewedTiers, type PortfolioCandidate } from "./portfolio.js";
import { studyInputSchema, type StudyInput } from "./office-study-input.js";

export type StudyCandidate = { id: string; metrics: PortfolioCandidate; financialReview: Extract<PortfolioFinanceReview, { status: "verified" }> };

type Savings = Pick<PortfolioCandidate, "annualElectricitySavingKwh" | "annualWaterSavingM3" | "annualHeatSavingGj" | "annualGasSavingM3">;

function exceedsBaseline(savings: number, baseline?: number) {
  return savings > 0 && (baseline === undefined || baseline === 0 || savings > baseline + 1e-6);
}

export function outsideBoundary(input: StudyInput, metrics: Savings) {
  if (exceedsBaseline(metrics.annualElectricitySavingKwh, input.electricityKwh)) return "组合节电量超过基准购电量";
  if (exceedsBaseline(metrics.annualWaterSavingM3, input.waterM3)) return "组合节水量超过基准用水量";
  if (exceedsBaseline(metrics.annualHeatSavingGj, input.heatGj)) return "组合节热量超出已知供热基准";
  return gasConsumptionIssue(metrics.annualGasSavingM3, input.gasM3);
}

// A different measure's additional consumption or overlapping claim cannot
// establish that the original tier's savings were physically achievable.
export function reviewStudyTiers(input: StudyInput): ReturnType<typeof reviewedTiers> {
  const { eligible, excluded } = reviewedTiers(input.portfolio);
  const sources = new Set(input.sources.map(source => source.id));
  const costs = new Map(input.financialReview.costs.map(cost => [cost.tierId, cost]));
  const checked = eligible.filter(tier => {
    const missing = new Set<string>();
    if (!input.baselineSourceId || !sources.has(input.baselineSourceId)) missing.add("项目基准来源");
    if (!tier.sourceIds.every(id => sources.has(id))) missing.add("已登记的档位依据");
    const cost = costs.get(tier.id);
    if (!cost || !tier.sourceIds.includes(cost.sourceId) || cost.construction > tier.investment) {
      missing.add("同版报价及建安费拆分");
    }
    for (const benefit of tier.benefits) {
      if (benefit.annualRevenue <= 0 && benefit.annualCarbonReductionTons <= 0) continue;
      if ((benefit.driver === "electricity" || benefit.driver === "pv_electricity") && (benefit.annualElectricitySavingKwh ?? 0) <= 0) {
        missing.add("节费或减碳对应的正年节电量");
      }
      if (benefit.driver === "water" && (benefit.annualWaterSavingM3 ?? 0) <= 0) missing.add("节费或减碳对应的正年节水量");
      if (benefit.driver === "heat" && (benefit.annualHeatSavingGj ?? 0) <= 0) missing.add("节费或减碳对应的正年节热量");
    }
    const sum = (key: keyof Savings) => tier.benefits.reduce((total, item) => total + (item[key] ?? 0), 0);
    const issue = outsideBoundary(input, {
      annualElectricitySavingKwh: sum("annualElectricitySavingKwh"),
      annualWaterSavingM3: sum("annualWaterSavingM3"),
      annualHeatSavingGj: sum("annualHeatSavingGj"),
      annualGasSavingM3: sum("annualGasSavingM3"),
    });
    if (issue) missing.add(issue.replace(/^组合/u, "单档"));
    if (missing.size) excluded.push({ id: tier.id, measureId: tier.measureId, missing: [...missing] });
    return !missing.size;
  });
  return { eligible: checked, excluded };
}

export async function evaluateStudy(value: unknown, signal?: AbortSignal, weights: ObjectiveWeights = defaultWeights) {
  const parsed = studyInputSchema.safeParse(value);
  if (!parsed.success) throw new EnergyError(parsed.error.issues.slice(0, 4).map(i => i.path.join(".") + " " + i.message).join("，"), 422);
  const input = parsed.data;
  const { portfolio, financialReview } = input;
  const pending = new Map(reviewStudyTiers(input).excluded.map(tier => [tier.id, tier.missing]));
  const { maxPaybackYears: _, ...constraints } = portfolio.constraints;
  const result = await enumeratePortfolioCandidates({ ...portfolio, constraints }, signal);
  const candidates: StudyCandidate[] = [], exclusions: { tierIds: string[]; issues: string[] }[] = [];
  for (const [index, metrics] of result.candidates.entries()) {
    if (!(index % 8)) { await yieldToIO(); signal?.throwIfAborted(); }
    const issues = metrics.tierIds.flatMap(id => pending.get(id)?.map(reason => id + "：" + reason) ?? []);
    if (issues.length) { exclusions.push({ tierIds: metrics.tierIds, issues }); continue; }
    const issue = outsideBoundary(input, metrics);
    if (issue) { exclusions.push({ tierIds: metrics.tierIds, issues: [issue] }); continue; }
    const g = input.guarantee;
    const compensation = g ? Math.min(g.cap, Math.max(0, g.guaranteedKwh - metrics.annualElectricitySavingKwh) * g.compensationPerKwh) : 0;
    const finance = simulateCandidateFinance(metrics, portfolio, financialReview, compensation);
    if (finance.status === "pending") { exclusions.push({ tierIds: metrics.tierIds, issues: finance.issues }); continue; }
    candidates.push({ id: "C" + (index + 1), metrics, financialReview: finance });
  }
  const objectives = evaluateObjectives(candidates.map(c => ({ ...c, risk: [] })), weights).map(({ ranking: _, ...goal }) => goal);
  const benchmark = candidates.find(c => c.metrics.tierIds.length === portfolio.tiers.length);
  const reference = input.reference;
  const reconciliation = benchmark && reference ? {
    id: benchmark.id, ...reference, equityIrrDelta: benchmark.financialReview.equityIrr === null ? null : benchmark.financialReview.equityIrr - reference.equityIrr,
    equityDeltas: benchmark.financialReview.equityFlows.map((n,i) => n - reference.equityFlows[i]),
    projectDeltas: benchmark.financialReview.projectFlows.map((n,i) => n - reference.projectFlows[i]),
  } : undefined;
  return { input, candidates, objectives, weights, combinations: result.combinations, exclusions,
    constraintRejected: result.combinations - result.candidates.length, ...(reconciliation && { reconciliation }) };
}
export type StudyEvaluation = Awaited<ReturnType<typeof evaluateStudy>>;
