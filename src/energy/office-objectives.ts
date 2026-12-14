import { z } from "zod";
import type { PortfolioFinanceReview } from "./office-portfolio-finance.js";
import type { PortfolioCandidate } from "./portfolio.js";
import { internalRateReview } from "./finance-math.js";

export const objectiveCodes = ["npv", "equity_npv", "project_irr", "equity_irr", "fast_payback", "discounted_payback", "economy", "carbon", "balanced"] as const;
export const objectiveSchema = z.enum(objectiveCodes);
export type Objective = typeof objectiveCodes[number];
export function isIrrObjective(code: Objective) { return code === "project_irr" || code === "equity_irr"; }
export const objectiveLabels: Record<Objective, string> = {
  npv: "全投资 NPV 最大", equity_npv: "资本金 NPV 最大", project_irr: "全投资 IRR 最高", equity_irr: "资本金 IRR 最高",
  fast_payback: "静态回收期最短", discounted_payback: "动态回收期最短", economy: "总投资最低", carbon: "年减碳量最大", balanced: "综合评分最高",
};
type Criterion = "npv" | "payback" | "investment" | "carbon" | "risk";
export type ObjectiveWeights = Partial<Record<Criterion, number>>;
export const defaultWeights = { npv: 40, payback: 20, investment: 20, carbon: 20 };
export type ObjectiveEntry = { id: string; metrics: PortfolioCandidate; financialReview: PortfolioFinanceReview;
  risk: { level: "low" | "medium" | "high" | "blocking"; tierId: string }[] };

function metric(entry: ObjectiveEntry, code: Exclude<Objective, "balanced">): number | null {
  const f = entry.financialReview;
  if (f.status !== "verified") return null;
  switch (code) {
    case "npv": return f.projectNpv;
    case "equity_npv": return f.equityNpv;
    case "project_irr": return f.projectIrr;
    case "equity_irr": return f.equityIrr;
    case "fast_payback": return f.staticPayback;
    case "discounted_payback": return f.discountedPayback;
    case "economy": return f.totalInvestment;
    case "carbon": return entry.metrics.annualCarbonReductionTons;
  }
}
export function irrReason(flows: number[]) {
  const status = internalRateReview(-flows[0]!, flows.slice(1)).status;
  return { multiple: "IRR 多解", none: "IRR 无解", unverified: "IRR 未核定", unique: "IRR 待核" }[status];
}

function normalize(values: (number | null)[], lower: boolean) {
  const valid = values.filter((v): v is number => v !== null);
  const min = Math.min(...valid), max = Math.max(...valid);
  return values.map(v => v === null ? null : max === min ? 100 : 100 * (lower ? max - v : v - min) / (max - min));
}

// All goals use the same candidate set. Missing metrics never turn into zero IRR or instant payback.
export function evaluateObjectives(entries: ObjectiveEntry[], weights: ObjectiveWeights = defaultWeights) {
  const eligible = entries.filter(e => e.financialReview.status === "verified" && e.metrics.tierIds.length
    && e.metrics.checks.every(c => c.passed) && !e.risk.some(r => r.level === "blocking"));
  const contribution = eligible.map(() => 0);
  const missing = new Set<number>();
  // Make the comparison set identical for every active criterion. An option
  // that cannot be scored must not stretch another criterion's range.
  const columns = (Object.entries(weights) as [Criterion, number][]).filter(([, w]) => w > 0).map(([key, weight]) => {
    const values = eligible.map(e => {
      if (key === "risk") return e.metrics.tierIds.some(id => !e.risk.some(r => r.tierId === id)) ? null
        : Math.min(...e.risk.map(r => ({ low: 3, medium: 2, high: 1, blocking: 0 })[r.level]));
      return metric(e, key === "payback" ? "fast_payback" : key === "investment" ? "economy" : key);
    });
    values.forEach((v,i) => { if (!Number.isFinite(v)) missing.add(i); });
    return { values, lower: key === "payback" || key === "investment", weight };
  });
  const total = columns.reduce((sum, col) => sum + col.weight, 0);
  for (const { values, lower, weight } of columns) {
    normalize(values.map((v,i) => missing.has(i) ? null : v), lower).forEach((value, i) => {
      if (value !== null) contribution[i] += weight * value;
    });
  }
  return objectiveCodes.map(code => {
    const lower = ["fast_payback", "discounted_payback", "economy"].includes(code);
    const values = eligible.map((e, i) => code === "balanced" ? total && !missing.has(i) ? contribution[i] / total : null : metric(e, code));
    const scores = normalize(values, lower);
    const ranking = eligible.flatMap((e, i) => {
      const value = values[i];
      if (value === null || !Number.isFinite(value)) return [];
      return [{ id: e.id, value, score: code === "balanced" ? value : scores[i]!, npv: metric(e, "npv")!, cost: metric(e, "economy")! }];
    }).sort((a,b) => (lower ? a.value - b.value : b.value - a.value) || b.npv - a.npv || a.cost - b.cost || a.id.localeCompare(b.id, "en", { numeric: true }));
    const first = ranking[0];
    const ties = ranking.filter(r => r.value === first?.value).map(r => r.id);
    const reason = !eligible.length ? "没有通过约束、风险和财务复核的候选"
      : !first ? isIrrObjective(code) ? "无唯一可核定的 IRR" : code === "balanced" ? "综合评分所需指标不完整" : "测算期内未回收"
      : objectiveLabels[code] + (ties.length > 1 ? "，同值依次按全投资 NPV、总投资和候选编号排序" : "");
    return { code, label: objectiveLabels[code], candidateId: first?.id ?? null, value: first?.value ?? null, ties, reason,
      eligible: eligible.length, comparable: ranking.length, ranking };
  });
}
export type ObjectiveResult = Omit<ReturnType<typeof evaluateObjectives>[number], "ranking">;
