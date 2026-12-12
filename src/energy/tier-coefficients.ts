import { createHash } from "node:crypto";
import { z } from "zod";
import { netPresentValue, parseFinanceNumber } from "./finance-math.js";
import { calculateHeatingClimateCompensation } from "./heating-climate-compensation.js";
import { calculateLightingOptimization, reviewLightingOptimizationInputs } from "./lighting-optimization.js";
import { calculateMonitoringPlatform, reviewMonitoringPlatformInputs } from "./monitoring-platform.js";
import { officePvPlacements } from "./office-pv.js";
import type { PortfolioBenefit, PortfolioTier } from "./portfolio-input.js";
import { calculateRainwater, reviewRainwaterInputs } from "./rainwater.js";
import { readRainfall } from "./rainwater-data.js";
import { calculateRainwaterTierEconomics } from "./rainwater-tier-economics.js";
import { calculateSolarPv, reviewSolarPvInputs } from "./solar-pv.js";
import { calculateTransformerEfficiency, reviewTransformerEfficiencyInputs } from "./transformer-efficiency.js";
import { calculateWaterSaving, reviewWaterSavingInputs } from "./water-saving.js";

export const tierMeasureIds = ["water-saving", "rainwater", "lighting", "solar-pv", "monitoring-platform", "heating-climate-compensation", "transformer-efficiency"] as const;
export type TierMeasureId = typeof tierMeasureIds[number];

const maxCoefficient = 1e12;
const amount = z.number().nonnegative().max(maxCoefficient);
const text = z.string().trim().min(1).max(140).regex(/^[^\u0000-\u001f\u007f]+$/u);
const sourceIds = z.array(text).max(20);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const baselineSchema = z.object({
  version: z.number().int().positive(), fingerprint: z.string().regex(/^[\da-f]{64}$/iu),
  approvalFingerprint: z.string().regex(/^[\da-f]{64}$/iu).optional(),
  inputRevision: z.number().int().nonnegative().optional(),
  boundary: z.string().trim().min(1).max(500), periodStart: date, periodEnd: date,
  reviewer: text.optional(), reviewedAt: z.iso.datetime({ offset: true }).optional(),
  enabledDirections: z.array(z.enum(tierMeasureIds)).max(7).optional(),
  projectData: z.object({ fields: z.array(z.object({
    id: text, value: z.string(), unit: z.string().optional(), kind: z.enum(["actual", "estimate", "demo", "unverified"]),
    evidenceSource: z.string().trim().min(1).max(500).optional(), sourceDate: date.optional(),
  })).max(1000) }).optional(),
  metrics: z.array(z.object({ id: text, value: z.number().optional() })).max(100).optional(),
});
const financeSchema = z.strictObject({ analysisYears: z.number().int().min(1).max(40), discountRatePct: z.number().nonnegative().max(100) });
const assumptionsSchema = z.strictObject({
  electricityPrice: amount.optional(), waterPrice: amount.optional(),
  electricityCarbonFactor: amount.optional().describe("kgCO₂e/kWh"), heatCarbonFactor: amount.optional().describe("kgCO₂e/GJ"),
  waterCarbonFactor: amount.optional().describe("项目确认的净用水排放因子，kgCO₂e/m³。没有可核定减排时可明确为 0。"),
  sourceIds: sourceIds.optional(),
});

const tierSchema = z.strictObject({
  id: text, name: text.optional(), measureId: z.enum(tierMeasureIds),
  inputs: z.record(z.string(), z.unknown()).describe("对应单措施测算器的技术参数。供热传单个档位的技术参数，监测平台传点位和投资参数。"),
  basis: z.enum(["approved_design", "estimate"]).optional().describe("仅经工程师确认口径和工程参数的方案用 approved_design。"),
  sourceIds: sourceIds.optional().describe("本档报价、设计或核验资料的来源编号。"),
  annualOperatingCost: amount.optional().describe("元/年，确认无新增运维时填 0。供热可沿用单措施档位运维，雨水可按已有固定及单套运维计算。"),
  overlapKey: text.optional().describe("完全重合的收益和节约量共用同一核定编号。"),
  overlapShares: z.array(z.strictObject({ overlapKey: text, sharePct: z.number().gt(0).max(100), sourceId: text })).min(1).max(11).optional()
    .describe("部分重合时逐项登记同口径量价和减碳的占比、范围编号及核定依据，剩余比例保留为独立收益，投资与运维仍为同一个档位。"),
  assumptions: assumptionsSchema.optional(),
  rainwaterUnits: z.number().int().min(1).max(10_000).optional().describe("本档明确采用的设备数量。省略按单措施节水目标确定。"),
  pv: z.strictObject({ roofAreaM2: amount.optional(), gridCapacityKw: amount.optional() }).optional(),
  monitoringHasNoSeparateBenefits: z.boolean().optional().describe("已确认监测仅提供计量能力，项目节能由具体措施归属时填 true。"),
}).superRefine((tier, ctx) => {
  if (!tier.overlapShares) return;
  const ids = new Set(tier.overlapShares.map(share => share.overlapKey));
  const total = tier.overlapShares.reduce((sum, share) => sum + share.sharePct, 0);
  if (tier.overlapKey || ids.size !== tier.overlapShares.length || total > 100 + 1e-10) {
    ctx.addIssue({ code: "custom", path: ["overlapShares"], message: "部分重合占比合计不得超过 100%，编号不得重复，且不能与整档重合编号并用。" });
  }
});

export const energyTierCoefficientTableSchema = z.strictObject({
  baseline: baselineSchema.optional().describe("项目数据库签认的原始基线版本和已启用方向。不传时系数只能预览。"),
  finance: financeSchema.optional(), assumptions: assumptionsSchema.optional(),
  tiers: z.array(tierSchema).min(1).max(120),
}).refine(({ tiers }) => new Set(tiers.map(tier => tier.id)).size === tiers.length, { path: ["tiers"], message: "档位编号不得重复。" });

type Request = z.infer<typeof energyTierCoefficientTableSchema>;
type Tier = Request["tiers"][number];
type Assumption = Exclude<keyof z.infer<typeof assumptionsSchema>, "sourceIds">;
type Qty = "annualElectricitySavingKwh" | "annualWaterSavingM3" | "annualGasSavingM3" | "annualHeatSavingGj";
type UsableBenefit = Omit<PortfolioBenefit, "annualRevenue" | "annualCarbonReductionTons"> & {
  annualRevenue: number | null; annualCarbonReductionTons: number | null;
};
type Result = {
  investment: number | null; annualOperatingCost?: number | null; benefits: UsableBenefit[] | null;
  capacity?: number; capacityUnit?: string; pv?: PortfolioTier["pv"]; extraSources?: string[];
  associatedEnergySavingKwh?: number | null;
};
type Context = { workspace?: string; signal?: AbortSignal };

const names: Record<TierMeasureId, string> = {
  "water-saving": "节水改造", rainwater: "雨水回用", lighting: "照明优化", "solar-pv": "分布式光伏",
  "monitoring-platform": "能源监测平台", "heating-climate-compensation": "供热气候补偿", "transformer-efficiency": "变压器能效提升",
};
const quantities: Qty[] = ["annualElectricitySavingKwh", "annualWaterSavingM3", "annualGasSavingM3", "annualHeatSavingGj"];

function value(value: number | null | undefined) {
  return value != null && Number.isFinite(value) && Math.abs(value) <= maxCoefficient ? value || 0 : null;
}

function apply(number: number | null, multiplier?: number, divisor = 1) {
  return number === 0 ? 0 : number === null || multiplier === undefined ? null : value(number * multiplier / divisor);
}

function validDate(value: string) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(value);
}

function baselineAssumption(request: Request, key: Assumption) {
  const field = request.baseline?.projectData?.fields.find(item => item.id === key && item.kind === "actual" && item.evidenceSource && item.sourceDate);
  if (!field) return undefined;
  const amount = parseFinanceNumber(field.value, field.unit);
  return Number.isFinite(amount) && amount >= 0 && amount <= maxCoefficient ? { amount, source: field.evidenceSource! } : undefined;
}

function inputAssumptions(tier: Tier, request: Request) {
  const used = new Set<string>();
  const assumption = (key: Assumption) => {
    const override = tier.assumptions?.[key];
    if (override !== undefined) {
      tier.assumptions?.sourceIds?.forEach(id => used.add(id));
      return override;
    }
    const signed = baselineAssumption(request, key);
    if (signed) {
      used.add(signed.source);
      return signed.amount;
    }
    const shared = request.assumptions?.[key];
    if (shared !== undefined) request.assumptions?.sourceIds?.forEach(id => used.add(id));
    return shared;
  };
  return { assumption, used };
}

function primary(tier: Tier, amount: number | null, revenue: number | null, carbon: number | null,
  metric: Qty, driver: PortfolioBenefit["driver"]): UsableBenefit[] | null {
  if (amount === null) return null;
  const name = tier.name ?? names[tier.measureId];
  if (!tier.overlapShares) return [{ name, driver, ...(tier.overlapKey && { overlapKey: tier.overlapKey }),
    [metric]: amount, annualRevenue: revenue, annualCarbonReductionTons: carbon }];

  let remainder = 1;
  const parts: UsableBenefit[] = tier.overlapShares.map(({ overlapKey, sharePct }) => {
    const fraction = Math.min(remainder, sharePct / 100);
    remainder -= fraction;
    return { name, driver, overlapKey, [metric]: amount * fraction,
      annualRevenue: apply(revenue, fraction), annualCarbonReductionTons: apply(carbon, fraction) };
  });
  if (remainder > 1e-12) parts.push({ name, driver, [metric]: amount * remainder,
    annualRevenue: apply(revenue, remainder), annualCarbonReductionTons: apply(carbon, remainder) });
  return parts;
}

function approvedMetric(request: Request, id: string) {
  return request.baseline?.metrics?.find(row => row.id === id)?.value;
}

async function calculateTier(tier: Tier, request: Request, missing: string[], context: Context): Promise<Result> {
  const inputs = tier.inputs;
  const { assumption, used } = inputAssumptions(tier, request);
  const calculate = async (): Promise<Result> => {
    switch (tier.measureId) {
      case "water-saving": {
        const total = approvedMetric(request, "waterM3");
        const reviewed = reviewWaterSavingInputs({ ...inputs, baselineM3: total ?? inputs.baselineM3,
          baselineYear: request.baseline ? Number(request.baseline.periodStart.slice(0, 4)) : inputs.baselineYear });
        const outcome = await calculateWaterSaving(reviewed, context.signal);
        if (outcome.status === "infeasible") missing.push("档位节水目标超过已核实的可施工措施能力");
        if (!outcome.rows.some(row => row.quantity > 0)) missing.push("档位没有计划实施的节水措施");
        const quantity = value(outcome.annualSavingM3);
        return { investment: value(outcome.investment), benefits: primary(tier, quantity, apply(quantity, assumption("waterPrice")),
          apply(quantity, assumption("waterCarbonFactor"), 1000), "annualWaterSavingM3", "water") };
      }
      case "rainwater": {
        const total = approvedMetric(request, "waterM3");
        const reviewed = reviewRainwaterInputs({ ...inputs, baselineM3: total ?? inputs.baselineM3 });
        if (reviewed.mode === "sample") missing.push("辉县雨水示例只可用于初算");
        else {
          if (total === undefined && inputs.baselineM3 == null) missing.push("核定年基准用水量");
          if (inputs.unitCost == null) missing.push("已核定设备单价");
          if (inputs.maxUnits == null) missing.push("可安装设备数量上限");
          if (!inputs.city) missing.push("项目地点");
          if (reviewed.mode === "simulated") {
            for (const [field, label] of [["runoffCoefficient", "径流系数"], ["firstFlushM3", "弃流量"], ["tankM3", "单套水箱容积"], ["dailyDemandM3", "可替代用水需求"]] as const) {
              if (inputs[field] == null) missing.push(`核定${label}`);
            }
            if (inputs.roofProjectedM2 == null && inputs.connectedRoofM2 == null) missing.push("核定汇水屋面面积");
          }
        }
        const rainfall = reviewed.mode === "simulated" ? await readRainfall(reviewed, context.workspace ?? process.cwd(), context.signal) : undefined;
        const result = calculateRainwater(reviewed, rainfall, tier.rainwaterUnits);
        if (tier.rainwaterUnits === undefined && result.status === "unattainable") missing.push("档位雨水回用目标超过已核实能力");
        if (result.units === 0) missing.push("档位没有计划安装的雨水回用设备");
        const refs = [...(reviewed.tierAssumptions?.sourceIds ?? []), ...(result.rainfall?.datasetId ? [result.rainfall.datasetId] : [])];
        const economics = calculateRainwaterTierEconomics(result.units, result.investment, result.annualReuseM3, reviewed.tierAssumptions);
        const quantity = value(result.annualReuseM3);
        return { investment: value(result.investment), annualOperatingCost: economics.annualOperatingCost, capacity: result.units, capacityUnit: "套",
          benefits: primary(tier, quantity, apply(quantity, assumption("waterPrice") ?? reviewed.tierAssumptions?.waterPrice),
            apply(quantity, assumption("waterCarbonFactor"), 1000) ?? value(economics.annualCarbonReductionTons), "annualWaterSavingM3", "water"),
          extraSources: refs, associatedEnergySavingKwh: value(economics.annualEnergySavingKwh) };
      }
      case "lighting": {
        const price = inputs.electricityPrice ?? assumption("electricityPrice");
        // Price does not drive the physical calculation or the existing least-investment selection.
        const reviewed = reviewLightingOptimizationInputs({ ...inputs, electricityPrice: price ?? 0 });
        const output = await calculateLightingOptimization(reviewed, context.signal);
        if (inputs.installationUnitCost == null) missing.push("核定照明单盏安装及配套费");
        if (output.status === "infeasible") missing.push("档位节电目标超过核定的可施工灯具能力");
        if (output.replacedCount === 0) missing.push("档位没有计划更换的照明灯具");
        const quantity = value(output.annualSavingKwh);
        return { investment: value(output.investment), capacity: output.replacedCount, capacityUnit: "盏",
          benefits: primary(tier, quantity, quantity === 0 || price !== undefined ? value(output.annualSavingCost) : null,
            apply(quantity, assumption("electricityCarbonFactor"), 1000), "annualElectricitySavingKwh", "electricity") };
      }
      case "solar-pv": {
        const reviewed = reviewSolarPvInputs(inputs);
        const output = calculateSolarPv(reviewed).calculations;
        const quantity = value(output.solarSelfUseKwh?.value);
        const investment = value(output.solarInvestmentUsed?.value);
        const capacity = value(output.solarCapacityKw?.value);
        const generation = value(output.solarGenerationKwh?.value);
        if (capacity === null || generation === null) missing.push("光伏装机容量和年发电量");
        if (capacity === 0) missing.push("档位没有计划安装的光伏容量");
        if (capacity && !reviewed.solarSelfUsePct) missing.push("项目核定自用率");
        if (capacity && !reviewed.solarEquivalentHours) missing.push("项目核定的年等效发电小时数");
        if (output.solarAnnualElectricityUsedKwh?.value != null && !officePvPlacements.some(site => reviewed[site.capacityField])) {
          if (!reviewed.solarMountType || !reviewed.solarDaytimeLoadPct || !reviewed.solarTargetDaytimeCoveragePct) missing.push("自动估算装机采用的铺设方式、日间负荷占比和覆盖率");
        }
        for (const site of officePvPlacements) {
          if ((output[`solar${site.suffix}CapacityUsedKw`]?.value ?? 0) > 0 && !reviewed[site.priceField]) missing.push(`核定${site.name}光伏综合单价`);
        }
        const siteElectricity = approvedMetric(request, "electricityKwh");
        if (quantity != null && siteElectricity !== undefined && quantity > siteElectricity) missing.push("光伏自用电量超过已签认年度购电基线");
        return { investment, capacity: capacity ?? undefined, capacityUnit: "kWp",
          benefits: primary(tier, quantity, apply(quantity, assumption("electricityPrice")), apply(quantity, assumption("electricityCarbonFactor"), 1000), "annualElectricitySavingKwh", "pv_electricity"),
          pv: generation === null ? undefined : { generationKwh: generation, ...(investment !== null && { variableInvestment: investment }),
            ...(tier.pv?.roofAreaM2 !== undefined ? { roofAreaM2: tier.pv.roofAreaM2 }
              : output.solarRoofCapacityUsedKw?.value === 0 ? { roofAreaM2: 0 } : {}),
            ...(tier.pv?.gridCapacityKw !== undefined && { capacityKw: tier.pv.gridCapacityKw }) } };
      }
      case "monitoring-platform": {
        const outcome = calculateMonitoringPlatform(reviewMonitoringPlatformInputs(inputs));
        missing.push(...outcome.investment.missing);
        if (tier.monitoringHasNoSeparateBenefits !== true) missing.push("监测平台的收益归属，需确认是否由实际实施的节能措施列计");
        return { investment: value(outcome.investment.total), benefits: tier.monitoringHasNoSeparateBenefits === true ? [] : null };
      }
      case "heating-climate-compensation": {
        const output = calculateHeatingClimateCompensation({ finance: request.finance,
          carbonFactorKgPerGj: assumption("heatCarbonFactor"), tiers: [{ ...inputs, id: tier.id, name: tier.name,
            ...(tier.annualOperatingCost !== undefined && { annualOperatingCost: tier.annualOperatingCost }) }] }).tiers[0]!;
        if (output.heatSavingBasis !== "verified") missing.push("同口径实测节热量尚未核验");
        if (output.billingStatus !== "confirmed") missing.push("供热结算方式或可结算收益尚未核定");
        return { investment: value(output.investment), annualOperatingCost: value(output.annualOperatingCost),
          benefits: primary(tier, value(output.annualHeatSavingGj), value(output.annualHeatSavingAmount), value(output.annualCarbonReductionTons), "annualHeatSavingGj", "heat"),
          extraSources: output.projectSourceIds };
      }
      case "transformer-efficiency": {
        const price = assumption("electricityPrice"), factor = assumption("electricityCarbonFactor");
        const checked = reviewTransformerEfficiencyInputs({ ...(price !== undefined && { electricityPrice: String(price) }),
          ...(factor !== undefined && { electricityCarbonFactor: String(factor) }), ...inputs });
        const result = calculateTransformerEfficiency(checked).calculations;
        const quantity = value(result.transformerBasisSavingKwh?.value);
        const priceKnown = checked.electricityPrice !== undefined;
        const factorKnown = checked.electricityCarbonFactor !== undefined;
        const capacity = value(parseFinanceNumber(checked.transformerRetrofitCount, "台"));
        if (quantity === null) missing.push("变压器负载和购电计量边界尚未核验");
        if (capacity === 0) missing.push("档位没有计划更换的变压器");
        return { investment: value(result.transformerInvestmentUsed?.value), capacity: capacity ?? undefined,
          capacityUnit: "台", benefits: primary(tier, quantity, quantity === 0 ? 0 : priceKnown ? value(result.transformerSavingCost?.value) : null,
            quantity === 0 ? 0 : factorKnown ? value(result.transformerBasisSavingCarbon?.value) : null, "annualElectricitySavingKwh", "electricity") };
      }
    }
  };
  const result = await calculate();
  return { ...result, extraSources: [...(result.extraSources ?? []), ...used] };
}

function aggregate(benefits: UsableBenefit[] | null, metric: "annualRevenue" | "annualCarbonReductionTons" | Qty) {
  if (!benefits || benefits.some(benefit => benefit[metric] === null)) return null;
  return value(benefits.reduce((total, benefit) => total + (benefit[metric] ?? 0), 0));
}

export async function buildEnergyTierCoefficientTable(valueToReview: unknown, context: Context = {}) {
  const request = energyTierCoefficientTableSchema.parse(valueToReview);
  const baseline = request.baseline && {
    version: request.baseline.version, fingerprint: request.baseline.fingerprint, approvalFingerprint: request.baseline.approvalFingerprint, inputRevision: request.baseline.inputRevision,
    boundary: request.baseline.boundary, periodStart: request.baseline.periodStart, periodEnd: request.baseline.periodEnd,
    reviewer: request.baseline.reviewer, reviewedAt: request.baseline.reviewedAt, enabledDirections: request.baseline.enabledDirections,
  };
  const rows = [];
  const portfolioTiers: PortfolioTier[] = [];
  const sourceCatalog: Record<string, string> = {};
  for (const tier of request.tiers) {
    context.signal?.throwIfAborted();
    const missing: string[] = [];
    if (!baseline?.reviewer || !baseline.reviewedAt || !validDate(baseline.periodStart) || !validDate(baseline.periodEnd) || baseline.periodStart > baseline.periodEnd) missing.push("当前签认基线及计量期");
    if (!baseline?.enabledDirections?.includes(tier.measureId)) missing.push("基线尚未启用该措施方向");
    if (!request.finance) missing.push("项目统一财务期和折现率");
    if (tier.basis !== "approved_design") missing.push("经工程师确认的档位和测算参数");
    let calculated: Result;
    try { calculated = await calculateTier(tier, request, missing, context); }
    catch (error) {
      context.signal?.throwIfAborted();
      missing.push(error instanceof Error ? error.message : "单措施参数待核");
      calculated = { investment: null, benefits: null };
    }

    const investment = calculated.investment;
    const annualOperatingCost = tier.annualOperatingCost ?? calculated.annualOperatingCost ?? null;
    const annualGrossBenefit = aggregate(calculated.benefits, "annualRevenue");
    const annualCarbonReductionTons = aggregate(calculated.benefits, "annualCarbonReductionTons");
    const annualNetBenefit = annualOperatingCost === null || annualGrossBenefit === null ? null : value(annualGrossBenefit - annualOperatingCost);
    const npv = investment === null || annualNetBenefit === null || !request.finance ? null : value(netPresentValue(investment,
      Array.from({ length: request.finance.analysisYears }, () => annualNetBenefit), request.finance.discountRatePct / 100));
    const paybackYears = investment !== null && annualNetBenefit !== null && annualNetBenefit > 0 ? value(investment / annualNetBenefit) : null;
    const paybackStatus = paybackYears !== null ? "recoverable" as const : investment === null || annualNetBenefit === null || annualNetBenefit > 0
      ? "pending" as const : investment === 0 && annualNetBenefit === 0 ? "not_applicable" as const : "no_recovery" as const;
    if (calculated.benefits?.length === 0 && (tier.overlapKey || tier.overlapShares)) missing.push("无直接收益的档位无法登记重合收益");
    const sourceIds = [...new Set([...(tier.sourceIds ?? []), ...(tier.overlapShares?.map(share => share.sourceId) ?? []), ...(calculated.extraSources ?? [])])].map(source => {
      const id = text.safeParse(source);
      if (id.success) return id.data;
      const reference = `SOURCE-${createHash("sha256").update(source).digest("hex").slice(0, 24)}`;
      sourceCatalog[reference] = source;
      return reference;
    });
    if (!tier.sourceIds?.length) missing.push("档位工程、报价及参数来源编号");
    if (sourceIds.length > 20) missing.push("供组合比选的来源编号超过 20 项，请合并同一证据组");
    if (investment === null) missing.push("档位投资");
    if (annualOperatingCost === null) missing.push("新增年运维费用");
    if (annualGrossBenefit === null) missing.push("与计量边界一致的年毛收益或结算价格");
    if (annualCarbonReductionTons === null) missing.push("与节约量同口径的减碳量或排放因子");
    if (npv === null && investment !== null && annualNetBenefit !== null && request.finance) missing.push("净现值超出测算范围");
    if (paybackStatus === "pending" && annualNetBenefit !== null && annualNetBenefit > 0) missing.push("静态回收期待核");

    const status = missing.length ? "pending" as const : "confirmed" as const;
    const name = tier.name ?? names[tier.measureId];
    const canonical: PortfolioTier = {
      id: tier.id, measureId: tier.measureId, name, status, investment, annualOperatingCost,
      ...(calculated.capacity !== undefined && { capacity: calculated.capacity, capacityUnit: calculated.capacityUnit }),
      ...(calculated.pv && { pv: calculated.pv }), ...(sourceIds.length && sourceIds.length <= 20 ? { sourceIds } : {}),
      ...(calculated.benefits?.every(benefit => benefit.annualRevenue !== null && benefit.annualCarbonReductionTons !== null)
        && { benefits: calculated.benefits as PortfolioBenefit[] }),
    };
    portfolioTiers.push(canonical);
    rows.push({ id: tier.id, measureId: tier.measureId, name, status, investment, annualOperatingCost, annualGrossBenefit, annualNetBenefit,
      annualElectricitySavingKwh: aggregate(calculated.benefits, quantities[0]!), annualWaterSavingM3: aggregate(calculated.benefits, quantities[1]!),
      annualGasSavingM3: aggregate(calculated.benefits, quantities[2]!), annualHeatSavingGj: aggregate(calculated.benefits, quantities[3]!),
      associatedEnergySavingKwh: calculated.associatedEnergySavingKwh ?? null,
      annualCarbonReductionTons, npv, paybackYears, paybackStatus, sourceIds,
      ...(tier.sourceIds?.length && { tierSourceIds: [...new Set(tier.sourceIds)] }), missing: [...new Set(missing)] });
  }
  const data = { schemaVersion: 1 as const, baseline: baseline ?? null, finance: request.finance ?? null, rows, portfolioTiers, sourceCatalog };
  return { ...data, fingerprint: createHash("sha256").update(JSON.stringify(data)).digest("hex") };
}

export type EnergyTierCoefficientTable = Awaited<ReturnType<typeof buildEnergyTierCoefficientTable>>;
