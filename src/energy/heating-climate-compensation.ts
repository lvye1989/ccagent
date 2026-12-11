import { z } from "zod";
import { netPresentValue } from "./finance-math.js";

const amount = z.number().nonnegative();
const identifier = z.string().trim().min(1).max(160).regex(/^[^\u0000-\u001f\u007f]+$/u);
const sourceIds = z.array(identifier).max(20);

const temperatureSchema = z.strictObject({
  outdoorTempC: z.number().describe("待测算的室外温度（℃）。仅计算供暖运行时的目标水温。"),
  coldOutdoorTempC: z.number().describe("气候补偿曲线冷端室外温度（℃）。"),
  coldSupplyTempC: z.number().describe("冷端对应的目标供水温度（℃）。"),
  warmOutdoorTempC: z.number().describe("气候补偿曲线暖端室外温度（℃）。"),
  warmSupplyTempC: z.number().describe("暖端对应的目标供水温度（℃）。"),
}).refine(input => input.coldOutdoorTempC < input.warmOutdoorTempC, {
  path: ["warmOutdoorTempC"], message: "暖端室外温度须高于冷端室外温度。",
}).refine(input => input.warmSupplyTempC <= input.coldSupplyTempC, {
  path: ["warmSupplyTempC"], message: "暖端供水温度不得高于冷端供水温度。",
});

const estimateSchema = z.strictObject({
  designSavingRatePct: amount.max(100).describe("本档的设计年节热率（%）。"),
  baselineHeatGj: amount.optional().describe("已掌握的初算基准年供热量（GJ）。有值时优先，包括明确核定的零。"),
  annualHeatBill: amount.optional().describe("基准年热费（元）。缺少基准热量时可用于折算初算量。"),
  equivalentHeatPricePerGj: z.number().positive().optional().describe("用于热费折算的等效热价（元/GJ），须大于零，仅用于初算。"),
});

const verificationSchema = z.strictObject({
  conditionsConfirmed: z.boolean().optional().describe("确认改造前后热表的计量边界一致，且报告期供暖范围、时段、室温等差异已核对或修正。"),
  adjustedBaselineHeatGj: amount.optional().describe("修正到报告期工况的年度基线热量（GJ），来自同边界的实测基线及约定修正。直接填已核定值，同工况无需修正时填经核定的原值。"),
  reportingMeasuredHeatGj: amount.optional().describe("报告期实际热表用量（GJ），覆盖完整年度供暖周期。"),
  hddModel: z.strictObject({
    interceptGjPerPeriod: z.number().describe("已用改造前同边界热表数据拟合和验证的每计量周期截距（GJ）。"),
    slopeGjPerDegreeDay: amount.describe("拟合得到的供暖度日数系数（GJ/(℃·d)）。"),
    reportingPeriodHdd: z.array(amount).min(1).max(366).describe("报告期各计量周期的供暖度日数（℃·d），周期粒度和基准温度应与模型拟合一致，覆盖全年供暖周期。"),
  }).optional().describe("未直接提供核定基线时，可用已验证的采暖度日数模型重算。"),
});

const billingSchema = z.strictObject({
  mode: z.enum(["area", "metered", "two_part"]).optional().describe("area 按面积，metered 按热量，two_part 基本热费与计量热费两部制。"),
  confirmed: z.boolean().optional().describe("依据有效账单或合同确认了计费方式时填 true。"),
  meteredPricePerGj: amount.optional().describe("实际计量热价（元/GJ）。"),
  settlementSavingGj: z.number().optional().describe("合同认可的计费边界内节热量（GJ）。未填时采用本档核定节热量。使用此字段仍要求实测核验完成。"),
  fixedChargeUnchanged: z.boolean().optional().describe("两部制下，比较前后的基本热费保持相同，且可按计量部分差额结算时填 true。"),
  approvedContractSavingAmount: z.number().optional().describe("合同已核定的年热费收益、返还或分成（元/年）。填入正负金额或明确核定的零。计费方式须已确认。"),
});

const tierSchema = z.strictObject({
  id: identifier.describe("本次比选内唯一的档位编号。"),
  name: identifier.optional().describe("档位名称。"),
  investment: amount.optional().describe("本档含税建设投资总额（元）。有值时直接采用。"),
  investmentItems: z.array(z.strictObject({
    name: identifier,
    quantity: amount,
    unitPrice: amount.describe("含税单价（元/计量单位）。配套费可按工程量 1 单列。"),
  })).min(1).max(100).optional().describe("本档完整投资明细，按工程量 × 含税单价求和，包含安装、调试和配套费用。"),
  annualOperatingCost: amount.optional().describe("本档新增年运维费用（元/年）。核定无新增费用时填 0。"),
  temperatureCompensation: temperatureSchema.optional(),
  estimate: estimateSchema.optional(),
  verification: verificationSchema.optional(),
  billing: billingSchema.optional(),
  carbonFactorKgPerGj: amount.optional().describe("本档经核定的外购热力排放因子（kgCO₂e/GJ），有值时覆盖全局值。"),
  sourceIds: sourceIds.optional().describe("本档报价、热表台账、热价或合同等资料的来源编号。"),
});

export const heatingClimateCompensationSchema = z.strictObject({
  tiers: z.array(tierSchema).min(1).max(20).describe("按调用方提供的档位逐档计算。可单独提供某一个档位。"),
  finance: z.strictObject({
    analysisYears: z.number().int().min(1).max(40).optional().describe("财务测算期（年）。"),
    discountRatePct: z.number().gt(-100).optional().describe("年折现率（%），须大于 -100。"),
  }).optional().describe("统一财务参数。NPV 按每年年末净收益相同计算。"),
  carbonFactorKgPerGj: amount.optional().describe("各档共用的外购热力排放因子（kgCO₂e/GJ）。"),
  sourceIds: sourceIds.optional().describe("各档共用的项目资料来源编号。"),
}).refine(input => new Set(input.tiers.map(tier => tier.id)).size === input.tiers.length, {
  path: ["tiers"], message: "档位编号不能重复。",
});

type ToolInput = z.infer<typeof heatingClimateCompensationSchema>;
type Tier = ToolInput["tiers"][number];
type Settlement = {
  billingStatus: "pending" | "confirmed";
  settlementBasis: "pending" | "contract" | "area_fixed" | "metered" | "two_part_metered";
  annualHeatSavingAmount: number | null;
};

const formulaSources = {
  "GB/T50893-2013-C": { label: "供热系统节能改造技术规范附录 C", url: "https://gf.cabr-fire.com/article-16982.htm" },
  "EPLUS-23.1-OutdoorAirReset": { label: "EnergyPlus 两点线性气候补偿", url: "https://bigladdersoftware.com/epx/docs/23-1/input-output-reference/group-setpoint-managers.html#setpointmanageroutdoorairreset" },
  "CCAGENT-HEAT-ESTIMATE": { label: "合同能源方案第 3.5.4 节节热初算" },
  "GB/T50893-2013-7": { label: "供热系统节能改造技术规范第 7 章节能效果评价", url: "https://gf.cabr-fire.com/article-16954.htm" },
  "FEMP-MV-5.0-C": { label: "FEMP 计量核验指南 Option C 采暖度日数基线", url: "https://www.energy.gov/sites/default/files/2024-10/mv_guide_5_0.pdf#page=30" },
  "JS/T301-2024-6.2-6.3": { label: "公共机构能源费用托管实施规程第 6.2、6.3 条", url: "https://www.ggj.gov.cn/ecpi/ggjxw/202412/P020241217425480848510.pdf#page=10" },
  "发改价格〔2007〕1195号-15-16": { label: "城市供热价格管理暂行办法第 15、16 条", url: "https://zfxxgk.ndrc.gov.cn/web/iteminfo.jsp?id=20052" },
  "CCAGENT-FINANCE-NPV": { label: "恒定年末净现金流净现值及静态投资回收期" },
} as const;

function supplySetpoint({ outdoorTempC, coldOutdoorTempC, warmOutdoorTempC, coldSupplyTempC, warmSupplyTempC }: NonNullable<Tier["temperatureCompensation"]>) {
  if (outdoorTempC <= coldOutdoorTempC) return coldSupplyTempC;
  if (outdoorTempC >= warmOutdoorTempC) return warmSupplyTempC;
  const fraction = (outdoorTempC - coldOutdoorTempC) / (warmOutdoorTempC - coldOutdoorTempC);
  return coldSupplyTempC * (1 - fraction) + warmSupplyTempC * fraction;
}

function estimateHeat(input: NonNullable<Tier["estimate"]>, missing: string[]) {
  let baselineHeatGj = input.baselineHeatGj ?? null;
  let baselineBasis: "provided" | "bill_conversion" | "pending" = baselineHeatGj === null ? "pending" : "provided";
  if (baselineHeatGj === null && input.annualHeatBill !== undefined && input.equivalentHeatPricePerGj !== undefined) {
    baselineHeatGj = represent(input.annualHeatBill / input.equivalentHeatPricePerGj, "热费折算基准供热量", missing);
    if (baselineHeatGj !== null) baselineBasis = "bill_conversion";
  }
  if (baselineHeatGj === null) missing.push("初算基准供热量或用于折算的基准热费和等效热价");
  const annualHeatSavingGj = baselineHeatGj === null ? null : baselineHeatGj * (input.designSavingRatePct / 100);
  return {
    baselineBasis, baselineHeatGj, designSavingRatePct: input.designSavingRatePct, annualHeatSavingGj,
    annualAfterHeatGj: baselineHeatGj === null || annualHeatSavingGj === null ? null : baselineHeatGj - annualHeatSavingGj,
  };
}

function verifyHeat(input: Tier["verification"], missing: string[]) {
  let adjustedBaselineHeatGj: number | null = null;
  let annualHeatSavingGj: number | null = null;
  let savingRatePct: number | null = null;
  const reportingMeasuredHeatGj = input?.reportingMeasuredHeatGj ?? null;
  if (input?.conditionsConfirmed !== true) {
    missing.push("同一计量边界及报告期供暖工况确认");
  } else {
    adjustedBaselineHeatGj = input.adjustedBaselineHeatGj ?? null;
    if (adjustedBaselineHeatGj === null && input.hddModel) {
      const { interceptGjPerPeriod, slopeGjPerDegreeDay, reportingPeriodHdd } = input.hddModel;
      const modeled = reportingPeriodHdd.map(hdd => interceptGjPerPeriod + slopeGjPerDegreeDay * hdd);
      if (modeled.some(value => value < 0 || !Number.isFinite(value))) {
        missing.push("采暖度日数模型产生负数或无效热量，请核对模型和时段");
      } else {
        adjustedBaselineHeatGj = represent(modeled.reduce((sum, value) => sum + value, 0), "修正基线供热量", missing);
      }
    }
    if (adjustedBaselineHeatGj === null) missing.push("同口径修正后的实测基线供热量或已验证的采暖度日数模型");
    if (reportingMeasuredHeatGj === null) missing.push("报告期热表实测用热量");
    if (adjustedBaselineHeatGj !== null && reportingMeasuredHeatGj !== null) {
      annualHeatSavingGj = adjustedBaselineHeatGj - reportingMeasuredHeatGj;
      if (adjustedBaselineHeatGj > 0) savingRatePct = represent(annualHeatSavingGj / adjustedBaselineHeatGj * 100, "核定节热率", missing);
    }
  }
  return {
    status: annualHeatSavingGj === null ? "pending" as const : "verified" as const,
    adjustedBaselineHeatGj, reportingMeasuredHeatGj, annualHeatSavingGj, savingRatePct,
  };
}

function settleHeat(input: Tier["billing"], verifiedSavingGj: number | null, missing: string[]): Settlement {
  const pending: Settlement = { billingStatus: "pending", settlementBasis: "pending", annualHeatSavingAmount: null };
  if (input?.confirmed !== true || input.mode === undefined) {
    missing.push("经账单或合同确认的供热计费方式");
    return pending;
  }
  if (input.approvedContractSavingAmount !== undefined) {
    return { billingStatus: "confirmed", settlementBasis: "contract", annualHeatSavingAmount: input.approvedContractSavingAmount };
  }
  if (input.mode === "area") {
    return { billingStatus: "confirmed", settlementBasis: "area_fixed", annualHeatSavingAmount: 0 };
  }
  if (verifiedSavingGj === null) missing.push("计量热费结算所需的核定节热量");
  if (input.meteredPricePerGj === undefined) missing.push("实际计量热价");
  if (input.mode === "two_part" && input.fixedChargeUnchanged !== true) missing.push("两部制基本热费保持一致的确认或合同核定热费收益");
  if (verifiedSavingGj === null || input.meteredPricePerGj === undefined || input.mode === "two_part" && input.fixedChargeUnchanged !== true) return pending;

  const annualHeatSavingAmount = represent((input.settlementSavingGj ?? verifiedSavingGj) * input.meteredPricePerGj, "年节约热费", missing);
  return annualHeatSavingAmount === null ? pending : {
    billingStatus: "confirmed", settlementBasis: input.mode === "metered" ? "metered" : "two_part_metered", annualHeatSavingAmount,
  };
}

function represent(value: number, label: string, missing: string[]): number | null {
  if (Number.isFinite(value)) return value === 0 ? 0 : value;
  missing.push(`${label}超出计算范围`);
  return null;
}

export function calculateHeatingClimateCompensation(value: unknown) {
  const inputs = heatingClimateCompensationSchema.parse(value);
  const { analysisYears, discountRatePct } = inputs.finance ?? {};
  const tiers = inputs.tiers.map(tier => {
    const missing: string[] = [];
    const targetSupplyTempC = tier.temperatureCompensation
      ? represent(supplySetpoint(tier.temperatureCompensation), "目标供水温度", missing) : null;
    const estimate = tier.estimate ? estimateHeat(tier.estimate, missing) : null;
    const verification = verifyHeat(tier.verification, missing);
    if (!tier.estimate && verification.status === "pending") missing.push("设计节热率和初算基准热量");
    const verified = verification.annualHeatSavingGj;
    const annualHeatSavingGj = verified ?? estimate?.annualHeatSavingGj ?? null;
    const heatSavingBasis = verified !== null ? "verified" : annualHeatSavingGj !== null ? "estimate" : "pending";
    const settlement = settleHeat(tier.billing, verified, missing);
    const { annualHeatSavingAmount } = settlement;

    if (tier.investment === undefined && !tier.investmentItems) missing.push("含税投资总额或投资明细");
    const investment = tier.investment ?? (tier.investmentItems
      ? represent(tier.investmentItems.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0), "投资", missing) : null);
    const annualOperatingCost = tier.annualOperatingCost ?? null;
    if (annualOperatingCost === null) missing.push("新增年运维费用");
    const annualNetBenefit = annualHeatSavingAmount === null || annualOperatingCost === null ? null
      : represent(annualHeatSavingAmount - annualOperatingCost, "年净收益", missing);
    const carbonFactor = tier.carbonFactorKgPerGj ?? inputs.carbonFactorKgPerGj;
    if (carbonFactor === undefined) missing.push("外购热力排放因子");
    const annualCarbonReductionTons = annualHeatSavingGj === null || carbonFactor === undefined ? null
      : represent(annualHeatSavingGj / 1000 * carbonFactor, "年减碳量", missing);

    if (analysisYears === undefined) missing.push("财务测算期");
    if (discountRatePct === undefined) missing.push("折现率");
    const npv = investment === null || annualNetBenefit === null || analysisYears === undefined || discountRatePct === undefined ? null
      : represent(netPresentValue(investment, Array.from({ length: analysisYears }, () => annualNetBenefit), discountRatePct / 100), "净现值", missing);
    const paybackYears = investment !== null && annualNetBenefit !== null && annualNetBenefit > 0
      ? represent(investment / annualNetBenefit, "静态回收期", missing) : null;
    const paybackStatus = paybackYears !== null ? "recoverable"
      : investment === null || annualNetBenefit === null || annualNetBenefit > 0 ? "pending"
        : investment === 0 && annualNetBenefit === 0 ? "not_applicable" : "no_recovery";

    const projectSourceIds = [...new Set([...(inputs.sourceIds ?? []), ...(tier.sourceIds ?? [])])];
    if (!projectSourceIds.length) missing.push("项目资料来源编号");
    const methodSourceIds: Array<keyof typeof formulaSources> = ["GB/T50893-2013-7", "JS/T301-2024-6.2-6.3", "发改价格〔2007〕1195号-15-16", "CCAGENT-FINANCE-NPV"];
    if (tier.temperatureCompensation) methodSourceIds.push("GB/T50893-2013-C", "EPLUS-23.1-OutdoorAirReset");
    if (tier.estimate) methodSourceIds.push("CCAGENT-HEAT-ESTIMATE");
    if (tier.verification?.hddModel && tier.verification.adjustedBaselineHeatGj === undefined) methodSourceIds.push("FEMP-MV-5.0-C");
    const sourceIds = [...new Set([...projectSourceIds, ...methodSourceIds])];

    return {
      id: tier.id, name: tier.name ?? tier.id, targetSupplyTempC, estimate, verification, ...settlement,
      investment, annualOperatingCost, annualNetBenefit, annualHeatSavingGj, heatSavingBasis, annualCarbonReductionTons,
      carbonReductionBasis: annualCarbonReductionTons === null ? "pending" : heatSavingBasis,
      npv, paybackYears, paybackStatus, projectSourceIds, sourceIds, missing,
    };
  });
  return {
    units: { investment: "元", annualOperatingCost: "元/年", annualHeatSavingAmount: "元/年", annualNetBenefit: "元/年",
      annualHeatSavingGj: "GJ/年", annualCarbonReductionTons: "tCO₂e/年", targetSupplyTempC: "℃", npv: "元", paybackYears: "年" },
    finance: { analysisYears: analysisYears ?? null, discountRatePct: discountRatePct ?? null, paybackMethod: "静态回收期" },
    formulaSources, tiers,
  };
}
