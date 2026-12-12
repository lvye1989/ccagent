import { setImmediate as yieldToIO } from "node:timers/promises";
import { EnergyError } from "./energy-error.js";
import { evaluateObjectives, defaultWeights, type ObjectiveWeights } from "./office-objectives.js";
import { simulateCandidateFinance, type PortfolioFinanceReview } from "./office-portfolio-finance.js";
import { enumeratePortfolioCandidates, type PortfolioCandidate } from "./portfolio.js";
import { studyInputSchema, type StudyInput } from "./office-study-input.js";

export type StudyCandidate = { id: string; metrics: PortfolioCandidate; financialReview: Extract<PortfolioFinanceReview, { status: "verified" }> };

export function outsideBoundary(input: StudyInput, metrics: Pick<PortfolioCandidate, "annualElectricitySavingKwh" | "annualWaterSavingM3" | "annualHeatSavingGj">) {
  if (metrics.annualElectricitySavingKwh > input.electricityKwh + 1e-6) return "组合节电量超过基准购电量";
  if (metrics.annualWaterSavingM3 > input.waterM3 + 1e-6) return "组合节水量超过基准用水量";
  if (metrics.annualHeatSavingGj > (input.heatGj ?? 0) + 1e-6) return "组合节热量超出已知供热基准";
}

export async function evaluateStudy(value: unknown, signal?: AbortSignal, weights: ObjectiveWeights = defaultWeights) {
  const parsed = studyInputSchema.safeParse(value);
  if (!parsed.success) throw new EnergyError(parsed.error.issues.slice(0, 4).map(i => i.path.join(".") + " " + i.message).join("，"), 422);
  const input = parsed.data;
  const { portfolio, financialReview } = input;
  const { maxPaybackYears: _, ...constraints } = portfolio.constraints;
  const result = await enumeratePortfolioCandidates({ ...portfolio, constraints }, signal);
  const candidates: StudyCandidate[] = [], exclusions: { tierIds: string[]; issues: string[] }[] = [];
  for (const [index, metrics] of result.candidates.entries()) {
    if (!(index % 8)) { await yieldToIO(); signal?.throwIfAborted(); }
    const issue = outsideBoundary(input, metrics);
    if (issue) { exclusions.push({ tierIds: metrics.tierIds, issues: [issue] }); continue; }
    const finance = simulateCandidateFinance(metrics, portfolio, financialReview);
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
