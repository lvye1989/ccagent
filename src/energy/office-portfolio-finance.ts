import { z } from "zod";
import { calculateEnergyFinance, energyFinanceInputIds, type EnergyFinance } from "./finance.js";
import { netPresentValue, parseFinanceNumber } from "./finance-math.js";
import type { OfficeDatabaseBaselineVersion } from "./office-database-baseline.js";
import type { PortfolioInput } from "./portfolio-input.js";
import type { PortfolioCandidate } from "./portfolio.js";
import type { EnergyTierCoefficientTable } from "./tier-coefficients.js";

const money = z.number().nonnegative().max(1e12);
const source = z.string().trim().min(1).max(160).regex(/^[^\u0000-\u001f\u007f]+$/u);
const requiredFinanceFields = [
  "financeConstructionMonths", "financePayroll", "financeOtherConstructionPct", "contingencyPct",
  "financeWorkingCapital", "financeResidual", "financeOtherOperating", "financeManagement",
  "financeIncomeGrowthPct", "financeOperatingGrowthPct", "financeEquityPct", "financeShareholderDebt",
  "financeVatConstructionPct", "financeVatEquipmentPct", "financeVatOtherConstructionPct", "financeVatContingencyPct",
  "financeVatOutputPct", "financeVatPowerPct", "financeVatUtilitiesPct", "financeVatMaintenancePct",
  "financeVatOtherPct", "financeVatSurtaxPct", "financeIncomeTaxPct", "financeLossYears", "financeVatCreditMode",
];
const acceptedFields = new Set([...requiredFinanceFields,
  "financeBankRatePct", "financeBankConstructionRatePct", "financeBankTerm", "financeBankMethod",
  "financeShareholderRatePct", "financeShareholderTerm", "financeInvestmentSchedule",
  "financeConstructionQuarterShares", "financeEquipmentQuarterShares", "financeOtherConstructionQuarterShares",
  "financeContingencyQuarterShares", "financeConstructionProgressPaymentPct", "financeConstructionAcceptancePaymentPct",
  "financeConstructionRetentionPct", "financeVatAdjustmentPct", "financeVatContingencyPaymentPct",
  "financeDepreciationYears", "financeIncomeTaxReliefSchedule", "financeReservePct", "financeReserveCapPct", "financeDividendPct",
]);

// Only project-wide assumptions may be supplied. Engineering costs and
// incremental operating costs come from the selected tiers.
export const portfolioFinanceReviewSchema = z.strictObject({
  sourceId: source.describe("已核定的项目投融资、税费、经营参数和折现率依据编号。"),
  projectMaintenance: money.optional().describe("项目公共运维费（首年含税，元/年），不含各档位新增运维费。"),
  contract: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("shared"), sourceId: source, companySharePct: z.number().min(0).max(100) }),
    z.strictObject({ type: z.literal("entrusted"), sourceId: source, annualServiceFee: money.optional(),
      costPlus: z.strictObject({ annualCostBasis: money, markupPct: z.number().min(0).max(100) }).optional()
        .describe("托管合同核定的年成本基数和加成比例，按年成本×（1＋加成率）计算年托管费。"),
      baselinePowerCost: money, baselineUtilitiesCost: money }),
  ]).describe("效益分享按去重后的年毛收益分成。托管填写签认年服务费或成本加成条款，以及基准能源费。金额用元。"),
  costs: z.array(z.strictObject({ tierId: source, construction: money, sourceId: source })).max(120)
    .describe("每档含税建安费和对应的报价来源编号。设备费由该档投资扣除建安费取得。"),
  values: z.record(z.string(), z.string().trim().min(1).max(1000))
    .describe("经核定的投资运营测算字段，金额用元，明确为零时填 0。必填 " + requiredFinanceFields.join("、")),
}).superRefine(({ contract, costs, values }, ctx) => {
  if (contract.type === "entrusted") {
    const fee = entrustedAnnualServiceFee(contract);
    if (!Number.isFinite(fee) || fee > 1e12 || contract.annualServiceFee !== undefined && contract.costPlus &&
      Math.abs(contract.annualServiceFee - fee) > 0.005) {
      ctx.addIssue({ code: "custom", path: ["contract", "annualServiceFee"], message: "请填写签认年服务费或成本加成条款。两项并填时金额须一致。" });
    }
  }
  if (new Set(costs.map(item => item.tierId)).size !== costs.length) {
    ctx.addIssue({ code: "custom", path: ["costs"], message: "档位建安费不可重复。" });
  }
  for (const id of Object.keys(values)) {
    if (!acceptedFields.has(id) || !energyFinanceInputIds.has(id)) {
      ctx.addIssue({ code: "custom", path: ["values", id], message: "请使用项目公共财务参数。组合金额由档位自动计算。" });
    }
  }
});
export type PortfolioFinanceInputs = z.infer<typeof portfolioFinanceReviewSchema>;
type EntrustedTerms = Extract<PortfolioFinanceInputs["contract"], { type: "entrusted" }>;
export function entrustedAnnualServiceFee(contract: EntrustedTerms): number {
  if (!contract.costPlus) return contract.annualServiceFee ?? NaN;
  const { annualCostBasis, markupPct } = contract.costPlus;
  return Number((annualCostBasis * (1 + markupPct / 100)).toFixed(2));
}
export type PortfolioFinanceReview = { status: "pending"; issues: string[] } | {
  status: "verified"; projectNpv: number; equityNpv: number; totalInvestment: number;
  projectIrr: number | null; equityIrr: number | null; staticPayback: number | null; discountedPayback: number | null;
  projectFlows: number[]; equityFlows: number[]; sourceIds: string[]; modelInputs: Record<string, string>; assumptions: string[];
};

function afterTaxFlows(finance: EnergyFinance, sectionId: string, label: string, years: number) {
  // Finance schedule rows begin with the row total, followed by year zero and the operating years.
  const section = finance.sections.find(item => item.id === sectionId);
  const series = section?.rows.find(row => row.label === label)?.values.slice(1);
  if (series?.length === years + 1 && series.every(value => typeof value === "number" && Number.isFinite(value))) {
    return (series as number[]).map(value => value === 0 ? 0 : value);
  }
}

function missingFinanceInputs(values: Record<string, string>) {
  const required = [...requiredFinanceFields];
  if (parseFinanceNumber(values.financeEquityPct, "%") < 100) {
    required.push("financeBankConstructionRatePct", "financeBankRatePct", "financeBankMethod");
  }
  if (parseFinanceNumber(values.financeShareholderDebt, "元") > 0) required.push("financeShareholderRatePct");
  return required.filter(id => !values[id]);
}

export function reviewCandidateFinance(candidate: PortfolioCandidate, portfolio: PortfolioInput, baseline: OfficeDatabaseBaselineVersion,
  coefficients: EnergyTierCoefficientTable, input?: PortfolioFinanceInputs): PortfolioFinanceReview {
  if (!input) return { status: "pending", issues: ["待补签认合同、分档报价拆分和项目财务参数。"] };
  if (!baseline || !coefficients) return { status: "pending", issues: ["缺少签认基线或档位系数表。"] };
  const issues = baselineConsumptionIssues(candidate, baseline);
  if (issues.length) return { status: "pending", issues };
  return calculateCandidateFinance(candidate, portfolio, input, { baseline, coefficients });
}

export function gasConsumptionIssue(savingM3: number, baselineM3?: number) {
  if (savingM3 <= 0) return;
  if (baselineM3 === undefined) return "组合申报节气量，缺少基准用气量";
  if (baselineM3 === 0 || savingM3 > baselineM3 + 1e-6) return "组合节气量超过基准用气量";
}

export function baselineConsumptionIssues(candidate: PortfolioCandidate, baseline: OfficeDatabaseBaselineVersion) {
  const issues: string[] = [];
  for (const [id, actual] of [["electricityKwh", candidate.annualElectricitySavingKwh], ["waterM3", candidate.annualWaterSavingM3],
    ["heatGj", candidate.annualHeatSavingGj]] as const) {
    const metric = baseline.metrics.find(m => m.id === id);
    if (metric?.value !== undefined && actual > metric.value + 1e-6) issues.push("组合节约量超过" + metric.label + "，请核对计量边界和重叠效益。");
  }
  const gas = gasConsumptionIssue(candidate.annualGasSavingM3, baseline.metrics.find(m => m.id === "gasM3")?.value);
  if (gas) issues.push(gas);
  return issues;
}

// This verifies arithmetic and tier references only. Approval must go through reviewCandidateFinance.
export function simulateCandidateFinance(candidate: PortfolioCandidate, portfolio: PortfolioInput,
  input: PortfolioFinanceInputs, compensation = 0): PortfolioFinanceReview {
  const parsed = portfolioFinanceReviewSchema.safeParse(input);
  if (!parsed.success) return { status: "pending", issues: parsed.error.issues.map(issue => issue.path.join(".") + " " + issue.message) };
  return calculateCandidateFinance(candidate, portfolio, parsed.data, undefined, compensation);
}

function calculateCandidateFinance(candidate: PortfolioCandidate, portfolio: PortfolioInput, input: PortfolioFinanceInputs,
  signed?: { baseline: OfficeDatabaseBaselineVersion; coefficients: EnergyTierCoefficientTable }, compensation = 0): PortfolioFinanceReview {
  const { contract, costs, values } = input;
  const { analysisYears, discountRatePct } = portfolio.finance;
  const issues: string[] = [];
  const missing = missingFinanceInputs(values);
  if (missing.length) issues.push("财务参数待核 " + missing.join("、"));
  const sources = new Set([input.sourceId, contract.sourceId, ...candidate.sourceIds]);
  for (const field of signed?.baseline.projectData.fields ?? []) {
    if (field.kind !== "actual" || !field.evidenceSource) continue;
    if (field.id === "companySharePct" && contract.type === "shared" && parseFinanceNumber(field.value, "%") !== contract.companySharePct) {
      issues.push("服务方分享比例与签认基线不一致。");
    }
    if (field.id === "contractYears" && parseFinanceNumber(field.value, "年") !== analysisYears) issues.push("测算期与签认合同期不一致。");
  }
  let construction = 0, avoidedPower = 0, avoidedUtilities = 0;
  for (const id of candidate.tierIds) {
    const tier = portfolio.tiers.find(item => item.id === id);
    const declaredSources = signed?.coefficients.rows.find(item => item.id === id)?.tierSourceIds;
    const breakdown = costs.find(item => item.tierId === id);
    if (!breakdown || tier?.investment == null || (signed && !declaredSources?.includes(breakdown.sourceId))
      || !tier.sourceIds?.includes(breakdown.sourceId) || breakdown.construction > tier.investment) {
      issues.push("请核对档位建安费及同版报价来源 " + id);
      continue;
    }
    construction += breakdown.construction;
    for (const benefit of tier.benefits ?? []) {
      if (benefit.overlapKey && candidate.overlaps.some(item => item.key === benefit.overlapKey && item.excludedTierIds.includes(id))) continue;
      if (benefit.driver === "electricity" || benefit.driver === "pv_electricity") avoidedPower += benefit.annualRevenue;
      else if (benefit.driver === "other" && benefit.annualRevenue && contract.type === "entrusted") issues.push("托管口径须先明确其他收益的费用归属。");
      else avoidedUtilities += benefit.annualRevenue;
    }
  }
  if (Math.abs(avoidedPower + avoidedUtilities - candidate.annualGrossBenefit) > 0.005) issues.push("组合收益与分项合计不一致。");
  if (issues.length) return { status: "pending", issues };
  const income = contract.type === "shared" ? candidate.annualGrossBenefit * contract.companySharePct / 100 + compensation : entrustedAnnualServiceFee(contract);
  const power = contract.type === "entrusted" ? contract.baselinePowerCost - avoidedPower : 0;
  const utilities = contract.type === "entrusted" ? contract.baselineUtilitiesCost - avoidedUtilities : 0;
  if ([power, utilities, income].some(amount => !Number.isFinite(amount) || amount < 0)) return { status: "pending", issues: ["请核对节约费用与签认托管范围或分享收益。"] };
  const modelInputs = {
    ...values, contractYears: String(analysisYears), discountPct: String(discountRatePct),
    financeEngineering: String(candidate.investment), financeConstruction: String(construction),
    financeEquipment: String(Math.max(0, candidate.investment - construction)), financeIncome: String(income),
    financePower: String(power), financeUtilities: String(utilities),
    financeMaintenance: String((input.projectMaintenance ?? 0) + candidate.annualOperatingCost),
    annualIncrementalOpexWan: String(candidate.annualOperatingCost),
  };
  const finance = calculateEnergyFinance({}, {}, modelInputs, false);
  for (const field of finance.groups.flatMap(group => group.fields)) {
    if (field.error || field.conflict || field.required && !field.value) issues.push(field.label + " " + (field.error ?? "待核"));
  }
  const metric = (id: string) => finance.metrics.find(item => item.id === id)?.value ?? null;
  const totalInvestment = metric("totalInvestment"), projectNpv = metric("projectNpv"), equityNpv = metric("equityNpv");
  const projectFlows = afterTaxFlows(finance, "full-investment", "调整所得税后净现金流量", analysisYears);
  const equityFlows = afterTaxFlows(finance, "equity", "净现金流量", analysisYears);
  if (totalInvestment === null || projectNpv === null || equityNpv === null || !projectFlows || !equityFlows) {
    return { status: "pending", issues: [...issues, "投资或逐年税后现金流待核。"] };
  }
  for (const [flows, npv] of [[projectFlows, projectNpv], [equityFlows, equityNpv]] as const) {
    const recomputed = netPresentValue(-flows[0]!, flows.slice(1), discountRatePct / 100);
    if (!Number.isFinite(recomputed) || Math.abs(recomputed - npv) > 0.005) issues.push("税后现金流与净现值不一致。");
  }
  const budget = candidate.checks.find(item => item.id === "budget")?.limit ?? portfolio.constraints.budget;
  if (totalInvestment > budget + 0.005) issues.push("计入建设其他费用、预备费、利息及流动资金后超过预算。");
  const staticPayback = metric("staticPayback");
  if (portfolio.constraints.maxPaybackYears !== undefined && (staticPayback === null || staticPayback > portfolio.constraints.maxPaybackYears)) {
    issues.push("税后全投资静态回收期未满足上限。");
  }
  if (issues.length) return { status: "pending", issues };
  const assumptions = [];
  if (compensation) assumptions.push("首年节电量差额补偿 " + compensation.toFixed(2) + " 元，仅计现金流。");
  if (contract.type === "entrusted" && contract.costPlus) assumptions.push("年托管费按签认年成本和加成比例计列。");
  if (!signed) assumptions.push("情景试算，未核验签认基线及档位系数表");
  if (!values.financeDepreciationYears) assumptions.push("摊销期默认与运营期一致");
  if (!values.financeInvestmentSchedule && parseFinanceNumber(values.financeConstructionMonths, "月") > 1) {
    assumptions.push("未指定分项进度的投资按建设月数均摊");
  }
  if (!values.financeConstructionProgressPaymentPct) assumptions.push("建安款默认随工程进度支付，无质保金延付");
  if (!values.financeIncomeTaxReliefSchedule) assumptions.push("默认无所得税减免");
  return { status: "verified", projectNpv, equityNpv, totalInvestment, projectIrr: metric("projectIrr"), equityIrr: metric("equityIrr"),
    staticPayback, discountedPayback: metric("discountedPayback"), projectFlows, equityFlows, sourceIds: [...sources], modelInputs, assumptions };
}
