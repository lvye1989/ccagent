import { z } from "zod";
import { energyPortfolioInputSchema } from "./portfolio-input.js";
import { portfolioFinanceReviewSchema } from "./office-portfolio-finance.js";

const label = z.string().trim().min(1).max(160).regex(/^[^\u0000-\u001f\u007f]+$/u);
const description = z.string().trim().min(1).max(900).regex(/^[^\u0000-\u001f\u007f]+$/u);
const quantity = z.number().nonnegative().max(1e12);
const flows = z.array(z.number()).min(2).max(41);

// This manifest is a scenario, never a signed baseline, even when a quote is described as actual.
export const studyInputSchema = z.strictObject({
  projectName: label, boundary: description, year: z.number().int().min(1900).max(2200),
  electricityKwh: quantity, waterM3: quantity, heatGj: quantity.optional(), gasM3: quantity.optional(), baselineSourceId: label.optional(),
  portfolio: energyPortfolioInputSchema, financialReview: portfolioFinanceReviewSchema,
  sources: z.array(z.strictObject({ id: label, title: description, kind: z.enum(["audit", "estimate", "design", "actual", "assumption"]) })).min(1).max(500),
  notes: z.array(description).max(80),
  guarantee: z.strictObject({ guaranteedKwh: quantity.positive(), compensationPerKwh: quantity, cap: quantity }).optional(),
  reference: z.strictObject({ equityFlows: flows, projectFlows: flows, equityIrr: z.number(), projectIrr: z.number(), sourceId: label }).optional(),
}).superRefine(({ portfolio, financialReview, sources, baselineSourceId, reference, guarantee }, ctx) => {
  const ids = new Set(sources.map(s => s.id));
  const error = (message: string) => ctx.addIssue({ code: "custom", message });
  if (guarantee && (financialReview.contract.type !== "shared" || financialReview.contract.companySharePct !== 100 ||
    Number(financialReview.values.financeIncomeGrowthPct) !== 0)) error("保证情景须按业主留存全部收益且无收入增长复算");
  if (ids.size !== sources.length) error("资料编号重复");
  for (const id of [financialReview.sourceId, financialReview.contract.sourceId, baselineSourceId, reference?.sourceId,
    ...portfolio.tiers.flatMap(t => t.sourceIds ?? []), ...financialReview.costs.map(c => c.sourceId)]) {
    if (id && !ids.has(id)) error("未登记的证据编号 " + id);
  }
  if (reference && [reference.equityFlows, reference.projectFlows].some(v => v.length !== portfolio.finance.analysisYears + 1)) {
    error("原表现金流须包含建设期和全部运营年");
  }
  if (financialReview.costs.some(c => !portfolio.tiers.find(t => t.id === c.tierId)?.sourceIds?.includes(c.sourceId))) {
    error("建安拆分须引用同一档位的报价");
  }
  for (const t of portfolio.tiers) {
    if (t.status === "pending") continue;
    if (!t.sourceIds?.length || t.investment == null || t.annualOperatingCost == null || !t.benefits) error("请补齐报价、运维、收益及来源或标记待核 " + t.id);
    if (t.pv && (t.benefits ?? []).reduce((v, b) => v + (b.driver === "pv_electricity" ? b.annualElectricitySavingKwh ?? 0 : 0), 0)
      > t.pv.generationKwh + 1e-6) error("光伏自用量超过发电量 " + t.id);
  }
});
export type StudyInput = z.infer<typeof studyInputSchema>;
