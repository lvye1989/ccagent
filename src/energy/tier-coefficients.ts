import { createHash } from "node:crypto";
import { setImmediate as yieldToIO } from "node:timers/promises";
import { z } from "zod";
import { EnergyError } from "./energy-error.js";
import { netPresentValue, parseFinanceNumber } from "./finance-math.js";
import { specialNames, specialSchema, specialTier } from "./office-special-measures.js";
import { heatTier, endUseTier } from "./office-additional-measures.js";
import { calculateHeatingClimateCompensation } from "./heating-climate-compensation.js";
import { calculateLightingOptimization, reviewLightingOptimizationInputs } from "./lighting-optimization.js";
import { calculateMonitoringPlatform, reviewMonitoringPlatformInputs } from "./monitoring-platform.js";
import { officeContractTypeSchema, officeContractView, resolveOfficeContractType } from "./office-contract-type.js";
import { officePvPlacements } from "./office-pv.js";
import type { PortfolioBenefit, PortfolioTier } from "./portfolio-input.js";
import { calculateRainwater, RainwaterInputError, reviewRainwaterInputs, type RainwaterResult } from "./rainwater.js";
import { MissingRainfallCoverageError, projectRainfallRequest, RainfallDatabase, type RainfallReader } from "./rainfall-database.js";
import { calculateRainwaterTierEconomics, rainwaterProjectAssumptionFields } from "./rainwater-tier-economics.js";
import { calculateSolarPv, reviewSolarPvInputs } from "./solar-pv.js";
import { calculateTransformerEfficiency, reviewTransformerEfficiencyInputs } from "./transformer-efficiency.js";
import { calculateWaterSaving, reviewWaterSavingInputs } from "./water-saving.js";

export const tierMeasureIds = ["water-saving", "rainwater", "lighting", "solar-pv", "monitoring-platform", "heating-climate-compensation", "transformer-efficiency", "heat-source", "ac-control", "office-control", "central-ac", "variable-drive", "envelope", "hot-water", "heat-recovery", "solar-storage"] as const;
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
  enabledDirections: z.array(z.enum(tierMeasureIds)).max(tierMeasureIds.length).optional(),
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

const maxExpansion = 16;
const construction = z.strictObject({ amount, sourceId: text });
const pvSpace = z.strictObject({ roofAreaM2: amount.optional(), gridCapacityKw: amount.optional() });
const units = z.number().int().min(1).max(10_000);
const expansion = z.strictObject({
  enabled: z.boolean().describe("显式开启后保留原档，并派生同方向互斥档。每档最多增加 16 个，合计不超过 120 个。"),
  products: z.boolean().optional().describe("照明按每组单一产品组合、节水按每种启用产品分别复算。各产品填 sourceId 或用共同报价编号。节水单产品方案可填该档建安费总额 constructionAmount。"),
  quoteSourceId: text.optional().describe("自动产品档共用的已核定报价编号。照明含单盏安装费时也可用于建安拆分。"),
  installationSourceId: text.optional().describe("照明单盏安装费的单独报价编号。"),
  alternatives: z.array(z.strictObject({
    id: text, name: text.optional(), sourceIds: sourceIds.optional(),
    inputs: z.record(z.string(), z.unknown()).describe("本档已核定的差异参数，覆盖原档同名字段，数组整体替换。"),
    annualOperatingCost: amount.optional(), rainwaterUnits: units.optional(), pv: pvSpace.optional(),
    construction: construction.optional().describe("该档建安费及其报价编号，须在本档 sourceIds 中。"),
  })).max(maxExpansion).optional().describe("各方向均可列出有独立报价依据的规格，编号须全局唯一。"),
});

const tierSchema = z.strictObject({
  id: text, name: text.optional(), measureId: z.enum(tierMeasureIds),
  inputs: z.record(z.string(), z.unknown()).describe("专项措施传 baselineKwh、unitPrice、installation 和 sameServiceConfirmed:true，围护结构另填 area、beforeU、afterU、heatingDegreeDays、cop，热水另填 dailyM3、days、riseC、beforeCop、afterCop、auxiliaryKwh，余热另填 availableKw、demandKw、efficiencyPct、hours、cop、auxiliaryKwh，既有光伏配储另填 usableKwh、powerKw、chargePct、dischargePct、days、curtailmentConfirmed:true、profile 为 24 组 [净弃光,净购电] kWh。热源传 {scenarioId,input}，input 为完整热源比选参数。空调和办公控制传 {baselineKwh,savingPct,units,unitPrice,installation,sameServiceConfirmed:true}，办公需 continuousLoadsExcluded:true。中央空调、变频用 bins:[{beforeKw,afterKw,hours}] 取代 savingPct。对应单措施测算器的技术参数。供热传单个档位的技术参数，监测平台传点位和投资参数。"),
  basis: z.enum(["approved_design", "estimate"]).optional().describe("仅经工程师确认口径和工程参数的方案用 approved_design。"),
  sourceIds: sourceIds.optional().describe("本档报价、设计或核验资料的来源编号。"),
  annualOperatingCost: amount.optional().describe("元/年，确认无新增运维时填 0。供热可沿用单措施档位运维，雨水可按已有固定及单套运维计算。"),
  overlapKey: text.optional().describe("完全重合的收益和节约量共用同一核定编号。"),
  overlapShares: z.array(z.strictObject({ overlapKey: text, sharePct: z.number().gt(0).max(100), sourceId: text })).min(1).max(11).optional()
    .describe("部分重合时逐项登记同口径量价和减碳的占比、范围编号及核定依据，剩余比例保留为独立收益，投资与运维仍为同一个档位。"),
  assumptions: assumptionsSchema.optional(),
  rainwaterUnits: units.optional().describe("本档明确采用的设备数量。省略按单措施节水目标确定。"),
  pv: pvSpace.optional(),
  expansion: expansion.optional(),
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
  contractType: officeContractTypeSchema.optional(),
  finance: financeSchema.optional(), assumptions: assumptionsSchema.optional(),
  tiers: z.array(tierSchema).min(1).max(120),
}).refine(({ tiers }) => new Set(tiers.map(tier => tier.id)).size === tiers.length, { path: ["tiers"], message: "档位编号不得重复。" });

type Request = z.infer<typeof energyTierCoefficientTableSchema>;
type Tier = Request["tiers"][number];
type ExpandedTier = Tier & {
  parentTierId?: string; productOption?: boolean; quoteMissing?: boolean;
  construction?: z.infer<typeof construction>;
};
type ProductItem = { groupId?: string; id: string; name: string; quantity: number; unitCost: number; subtotal: number };
type Assumption = Exclude<keyof z.infer<typeof assumptionsSchema>, "sourceIds">;
type Qty = "annualElectricitySavingKwh" | "annualWaterSavingM3" | "annualGasSavingM3" | "annualHeatSavingGj";
type UsableBenefit = Omit<PortfolioBenefit, "annualRevenue" | "annualCarbonReductionTons"> & {
  annualRevenue: number | null; annualCarbonReductionTons: number | null;
};
type Result = {
  investment: number | null; annualOperatingCost?: number | null; benefits: UsableBenefit[] | null;
  capacity?: number; capacityUnit?: string; pv?: PortfolioTier["pv"]; extraSources?: string[];
  associatedEnergySavingKwh?: number | null;
  rainfall?: RainwaterResult["rainfall"];
  rainfallFingerprint?: string;
  items?: ProductItem[];
  installationCost?: number;
  commonWaterCosts?: { fixed: number; contingency: number; detection: { id: string; name: string; cost: number }[] };
};
type Context = { workspace?: string; signal?: AbortSignal; rainfall?: RainfallReader };

// Keep a single daily series for all capacity options of this run, even during a concurrent upload.
function rainfallForTable(context: Context) {
  const reader = context.rainfall ?? RainfallDatabase.workspaceReader(context.workspace ?? process.cwd());
  const load = async (request: Parameters<RainfallReader["read"]>[0]) => {
    const profile = await reader.read(request, context.signal).catch(error => {
      // The built-in reader parses an inline CSV instead of opening the database.
      if (!context.rainfall && request.dailyRainCsv?.trim() && error instanceof Error && error.constructor === Error) {
        throw new RainwaterInputError(error.message);
      }
      throw error;
    });
    context.signal?.throwIfAborted();
    return { ...profile, fingerprint: createHash("sha256").update(JSON.stringify(profile.days)).digest("hex") };
  };
  const series = new Map<string, ReturnType<typeof load>>();
  return (input: Parameters<typeof projectRainfallRequest>[0]) => {
    const request = projectRainfallRequest(input);
    const key = JSON.stringify(request);
    const profile = series.get(key) ?? load(request);
    series.set(key, profile);
    return profile;
  };
}

const names: Record<TierMeasureId, string> = {
  "water-saving": "节水改造", rainwater: "雨水回用", lighting: "照明优化", "solar-pv": "分布式光伏",
  "heat-source": "热源改造", "ac-control": "分体空调控制", "office-control": "办公回路控制",
  ...specialNames, "central-ac": "中央空调优化", "variable-drive": "水泵与风机变频",
  "monitoring-platform": "能源监测平台", "heating-climate-compensation": "供热气候补偿", "transformer-efficiency": "变压器能效提升",
};
const quantities: Qty[] = ["annualElectricitySavingKwh", "annualWaterSavingM3", "annualGasSavingM3", "annualHeatSavingGj"];

type ProductInput = Record<string, unknown>;
const records = (input: unknown): ProductInput[] => Array.isArray(input) && input.every(row => row && typeof row === "object" && !Array.isArray(row)) ? input : [];
const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const waterCategories = [["toilets", "toiletEnabled"], ["faucets", "faucetEnabled"], ["leaks", "leakEnabled"]] as const;

function productOptions(tier: Tier): ExpandedTier[] {
  const { inputs } = tier;
  const option = (changes: ProductInput, selection: ProductInput[]): ExpandedTier => {
    const key = digest([tier.id, selection.map(item => item.id)]).slice(0, 16);
    return { ...tier, parentTierId: tier.id, productOption: true, id: `${tier.id.slice(0, 120)}-P-${key}`,
      name: [tier.name ?? names[tier.measureId], ...selection.map(item => item.name)].join(" · ").slice(0, 140),
      inputs: { ...inputs, ...changes } };
  };
  if (tier.measureId === "lighting") {
    let combinations: ProductInput[][] = [[]];
    const groups = records(inputs.groups);
    if (groups.length > 100) return []; // Leave oversized or malformed base designs to the lighting validator.
    for (const group of groups) {
      const choices = records(group.candidates);
      if (combinations.length * choices.length > maxExpansion) throw expansionLimit();
      combinations = combinations.flatMap(groups => choices.length
        ? choices.map(candidate => [...groups, { ...group, candidates: [candidate] }]) : [[...groups, group]]);
    }
    return combinations.length < 2 ? [] : combinations.map(groups =>
      option({ groups }, groups.flatMap(group => records(group.candidates))));
  }
  if (tier.measureId === "water-saving") {
    const choices = waterCategories.flatMap(([key, flag]) => inputs[flag] === true
      ? records(inputs[key]).map(item => ({ key, flag, item })) : []);
    if (choices.length > maxExpansion) throw expansionLimit();
    return choices.length < 2 ? [] : choices.map(({ key, flag, item }) => option({
      toilets: [], faucets: [], leaks: [], toiletEnabled: false, faucetEnabled: false, leakEnabled: false,
      [key]: [item], [flag]: true,
    }, [item]));
  }
  throw new EnergyError("只有照明和节水支持按产品扩档，其他方向请提供已核定的备选参数表。", 400, "ENERGY_TIER_PRODUCTS");
}

function expansionLimit() {
  return new EnergyError("单档最多派生 16 个备选规格，全部档位合计不得超过 120 个。", 400, "ENERGY_TIER_LIMIT");
}

function expandTiers(tiers: Tier[]) {
  const expanded: ExpandedTier[] = [];
  for (const tier of tiers) {
    expanded.push(tier);
    const config = tier.expansion;
    if (!config?.enabled) continue;
    const products = config.products ? productOptions(tier) : [];
    const alternatives = config.alternatives ?? [];
    if (products.length + alternatives.length > maxExpansion) throw expansionLimit();
    expanded.push(...products);
    for (const { inputs, sourceIds, construction, ...option } of alternatives) {
      if (construction && !sourceIds?.includes(construction.sourceId)) {
        throw new EnergyError(`备选档 ${option.id} 的建安费须引用本档报价。`, 400, "ENERGY_TIER_CONSTRUCTION");
      }
      expanded.push({ ...tier, ...option, name: option.name ?? option.id, parentTierId: tier.id,
        inputs: { ...tier.inputs, ...inputs }, sourceIds: [...new Set([...(tier.sourceIds ?? []), ...(sourceIds ?? [])])],
        quoteMissing: !sourceIds?.length, construction });
    }
    if (expanded.length > 120) throw expansionLimit();
  }
  if (expanded.length > 120) throw expansionLimit();
  if (new Set(expanded.map(item => item.id)).size !== expanded.length) {
    throw new EnergyError("派生档编号与其他档位重复，请核对产品编号和备选规格编号。", 400, "ENERGY_TIER_ID");
  }
  return expanded;
}

function quotedProduct(tier: Tier, item: ProductItem) {
  const row = item.groupId
    ? records(records(tier.inputs.groups).find(group => group.id === item.groupId)?.candidates).find(product => product.id === item.id)
    : waterCategories.flatMap(([key]) => records(tier.inputs[key])).find(product => product.id === item.id);
  const sourceId = text.safeParse(row?.sourceId ?? tier.expansion?.quoteSourceId).data;
  const installation = item.groupId && typeof tier.inputs.installationUnitCost === "number" ? tier.inputs.installationUnitCost : undefined;
  return { ...item, sourceId,
    ...(installation !== undefined && { installationUnitCost: installation }),
    ...(!item.groupId && row?.constructionAmount !== undefined && { constructionAmount: amount.safeParse(row.constructionAmount).data ?? null }) };
}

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

function baselineAssumption(request: Request, key: string, allowsNegative = false) {
  const field = request.baseline?.projectData?.fields.find(item => item.id === key && item.kind === "actual" && item.evidenceSource && item.sourceDate);
  if (!field) return undefined;
  const amount = parseFinanceNumber(field.value, field.unit);
  return Number.isFinite(amount) && (allowsNegative || amount >= 0) && Math.abs(amount) <= maxCoefficient
    ? { amount, source: field.evidenceSource! } : undefined;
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

// Some legacy input validators throw plain Error. Limit conversion strictly
// to the validation call so solver failures and programming errors propagate.
function validateInputs<T>(validate: () => T): T {
  try { return validate(); }
  catch (error) {
    if (error instanceof Error && error.constructor === Error) throw new EnergyError(error.message, 422, "ENERGY_TIER_INPUT");
    throw error;
  }
}

async function calculateTier(tier: ExpandedTier, request: Request, missing: string[], context: { signal?: AbortSignal; rainfall: ReturnType<typeof rainfallForTable> }): Promise<Result> {
  const inputs = tier.inputs;
  const { assumption, used } = inputAssumptions(tier, request);
  const calculate = async (): Promise<Result> => {
    switch (tier.measureId) {
      case "water-saving": {
        const total = approvedMetric(request, "waterM3");
        const reviewed = validateInputs(() => reviewWaterSavingInputs({ ...inputs, baselineM3: total ?? inputs.baselineM3,
          baselineYear: request.baseline ? Number(request.baseline.periodStart.slice(0, 4)) : inputs.baselineYear }));
        const outcome = await calculateWaterSaving(reviewed, context.signal);
        if (outcome.status === "infeasible") missing.push("档位节水目标超过已核实的可施工措施能力");
        if (!outcome.rows.some(row => row.quantity > 0)) missing.push("档位没有计划实施的节水措施");
        const quantity = value(outcome.annualSavingM3);
        return { investment: value(outcome.investment), items: outcome.rows,
          commonWaterCosts: { fixed: outcome.projectFixedCost, contingency: outcome.contingency, detection: outcome.detectionCosts },
          benefits: primary(tier, quantity, apply(quantity, assumption("waterPrice")),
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
        const rainfall = reviewed.mode === "simulated" ? await context.rainfall(reviewed) : undefined;
        const result = calculateRainwater(reviewed, rainfall, tier.rainwaterUnits);
        if (tier.rainwaterUnits === undefined && result.status === "unattainable") missing.push("档位雨水回用目标超过已核实能力");
        if (result.units === 0) missing.push("档位没有计划安装的雨水回用设备");
        const refs = [...(reviewed.tierAssumptions?.sourceIds ?? []), ...(result.rainfall?.datasetId ? [result.rainfall.datasetId] : [])];
        const settings = { ...reviewed.tierAssumptions };
        for (const [key, fieldId, allowsNegative] of rainwaterProjectAssumptionFields) {
          const usesTierOperatingCost = tier.annualOperatingCost !== undefined
            && (key === "annualFixedOperatingCost" || key === "annualOperatingCostPerUnit");
          if (settings[key] !== undefined || usesTierOperatingCost) continue;
          const signed = baselineAssumption(request, fieldId, allowsNegative);
          if (signed) {
            settings[key] = signed.amount;
            refs.push(signed.source);
          }
        }
        const economics = calculateRainwaterTierEconomics(result.units, result.investment, result.annualReuseM3, settings);
        const quantity = value(result.annualReuseM3);
        const carbon = settings.netCarbonReductionKgCo2ePerM3 === undefined
          ? apply(quantity, assumption("waterCarbonFactor"), 1000)
          : value(economics.annualCarbonReductionTons);
        return { investment: value(result.investment), annualOperatingCost: economics.annualOperatingCost, capacity: result.units, capacityUnit: "套",
          benefits: primary(tier, quantity, apply(quantity, assumption("waterPrice") ?? settings.waterPrice), carbon, "annualWaterSavingM3", "water"),
          ...(rainfall && { rainfall: result.rainfall, rainfallFingerprint: rainfall.fingerprint }),
          extraSources: refs, associatedEnergySavingKwh: value(economics.annualEnergySavingKwh) };
      }
      case "lighting": {
        const price = inputs.electricityPrice ?? assumption("electricityPrice");
        // Price does not drive the physical calculation or the existing least-investment selection.
        const reviewed = validateInputs(() => reviewLightingOptimizationInputs({ ...inputs, electricityPrice: price ?? 0 }));
        const output = await calculateLightingOptimization(reviewed, context.signal);
        if (typeof inputs.installationUnitCost !== "number") missing.push("核定照明单盏安装及配套费");
        if (output.status === "infeasible") missing.push("档位节电目标超过核定的可施工灯具能力");
        if (output.replacedCount === 0) missing.push("档位没有计划更换的照明灯具");
        const quantity = value(output.annualSavingKwh);
        return { investment: value(output.investment), capacity: output.replacedCount, capacityUnit: "盏", items: output.rows,
          ...(typeof inputs.installationUnitCost === "number" && { installationCost: output.installationCost }),
          benefits: primary(tier, quantity, quantity === 0 || price !== undefined ? value(output.annualSavingCost) : null,
            apply(quantity, assumption("electricityCarbonFactor"), 1000), "annualElectricitySavingKwh", "electricity") };
      }
      case "solar-pv": {
        const reviewed = validateInputs(() => reviewSolarPvInputs(inputs));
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
        const outcome = calculateMonitoringPlatform(validateInputs(() => reviewMonitoringPlatformInputs(inputs)));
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
      case "envelope": case "hot-water": case "heat-recovery": case "solar-storage": {
        const params = specialSchema.parse({...inputs,kind:tier.measureId});
        const {saving,detail,...cost} = specialTier(params, approvedMetric(request,"electricityKwh"));
        if (tier.construction && tier.construction.amount !== params.installation) missing.push("专项建安费拆分与报价不符");
        return {...cost, benefits: primary(tier,saving,apply(saving,assumption("electricityPrice")),
          apply(saving,assumption("electricityCarbonFactor"),1000),"annualElectricitySavingKwh","electricity")};
      }
      case "heat-source": {
        if (tier.overlapKey || tier.overlapShares) missing.push("热源分能源结算不可合并重叠收益");
        const result = heatTier(inputs, request.finance, missing);
        if (tier.annualOperatingCost !== undefined && tier.annualOperatingCost !== result.annualOperatingCost) missing.push("运维与热源档位不一致");
        for (const [id, quantity] of [["gasM3", "annualGasSavingM3"], ["heatGj", "annualHeatSavingGj"], ["electricityKwh", "annualElectricitySavingKwh"]] as const) {
          if (result.benefits?.some(b => (b[quantity] ?? 0) > (approvedMetric(request,id) ?? 0) + 1e-6)) missing.push("节约量缺少对应基准或超过基准 " + id);
        }
        return result;
      }
      case "ac-control": case "office-control": case "central-ac": case "variable-drive": {
        const output = endUseTier(tier.measureId, inputs, approvedMetric(request,"electricityKwh"), missing);
        return { investment: output.investment, capacity: output.units, capacityUnit: "套",
          benefits: primary(tier, output.saving, apply(output.saving, assumption("electricityPrice")),
            apply(output.saving, assumption("electricityCarbonFactor"), 1000), "annualElectricitySavingKwh", "electricity") };
      }
      case "transformer-efficiency": {
        const price = assumption("electricityPrice"), factor = assumption("electricityCarbonFactor");
        const checked = validateInputs(() => reviewTransformerEfficiencyInputs({ ...(price !== undefined && { electricityPrice: String(price) }),
          ...(factor !== undefined && { electricityCarbonFactor: String(factor) }), ...inputs }));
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

async function calculateTiers(request: Request, context: Context) {
  const tiers = expandTiers(request.tiers);
  const stop = new AbortController();
  const signal = context.signal ? AbortSignal.any([context.signal, stop.signal]) : stop.signal;
  const run = { signal, rainfall: rainfallForTable({ ...context, signal }) };
  const results = new Array<{ tier: ExpandedTier; calculated: Result; issues: string[] }>(tiers.length);
  let next = 0;
  async function worker() {
    while (next < tiers.length) {
      const index = next++, tier = tiers[index]!;
      await yieldToIO();
      signal.throwIfAborted();
      const issues: string[] = [];
      try {
        const calculated = await calculateTier(tier, request, issues, run);
        results[index] = { tier, calculated, issues };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof RainwaterInputError || error instanceof MissingRainfallCoverageError
          || error instanceof EnergyError && [400, 404, 422].includes(error.status)) issues.push(error.message);
        else if (error instanceof z.ZodError) issues.push(...error.issues.map(issue => "请核对档位参数 " + issue.path.join(".")));
        else throw error;
        results[index] = { tier, calculated: { investment: null, benefits: null }, issues };
      }
    }
  }
  // The solver pool owns the two independent HiGHS heaps. Never bypass its
  // queue. Only the pure calculations overlap; de-duplication stays ordered.
  try {
    await Promise.all(Array.from({ length: Math.min(2, tiers.length) }, worker));
    signal.throwIfAborted();
    return results;
  } catch (error) {
    stop.abort(error);
    throw error;
  }
}

export async function buildEnergyTierCoefficientTable(valueToReview: unknown, context: Context = {}) {
  context.signal?.throwIfAborted();
  const request = energyTierCoefficientTableSchema.parse(valueToReview);
  const contractType = resolveOfficeContractType(request.baseline?.projectData?.fields, request.contractType);
  const baseline = request.baseline && {
    version: request.baseline.version, fingerprint: request.baseline.fingerprint, approvalFingerprint: request.baseline.approvalFingerprint, inputRevision: request.baseline.inputRevision,
    boundary: request.baseline.boundary, periodStart: request.baseline.periodStart, periodEnd: request.baseline.periodEnd,
    reviewer: request.baseline.reviewer, reviewedAt: request.baseline.reviewedAt, enabledDirections: request.baseline.enabledDirections,
  };
  const rows = [];
  const portfolioTiers: PortfolioTier[] = [];
  const sourceCatalog: Record<string, string> = {};
  const selectedProducts = new Set<string>();
  for (const { tier, calculated, issues } of await calculateTiers(request, context)) {
    context.signal?.throwIfAborted();
    const missing: string[] = [];
    if (!baseline?.reviewer || !baseline.reviewedAt || !validDate(baseline.periodStart) || !validDate(baseline.periodEnd) || baseline.periodStart > baseline.periodEnd) missing.push("当前签认基线及计量期");
    if (!baseline?.enabledDirections?.includes(tier.measureId)) missing.push("基线尚未启用该措施方向");
    if (!request.finance) missing.push("项目统一财务期和折现率");
    if (tier.basis !== "approved_design") missing.push("经工程师确认的档位和测算参数");
    missing.push(...issues);

    const config = tier.expansion?.enabled ? tier.expansion : undefined;
    const productRun = config?.products && (!tier.parentTierId || tier.productOption);
    const items = productRun ? calculated.items?.map(({ groupId, id, name, quantity, unitCost, subtotal }) =>
      quotedProduct(tier, { groupId, id, name, quantity, unitCost, subtotal })) : undefined;
    if (items?.length) {
      const signature = digest([tier.parentTierId ?? tier.id, items]);
      if (selectedProducts.has(signature)) continue;
      selectedProducts.add(signature);
    }
    const single = items?.length === 1 ? items[0] : undefined;
    if (single?.constructionAmount === null) missing.push("单项节水产品建安费总额");
    const installationSource = config?.installationSourceId ?? (productRun ? config?.quoteSourceId : undefined);
    const split = tier.construction ?? (installationSource && calculated.installationCost !== undefined
      ? { amount: calculated.installationCost, sourceId: installationSource }
      : single?.sourceId && single.constructionAmount != null ? { amount: single.constructionAmount, sourceId: single.sourceId } : undefined);
    const tierSources = [...new Set([...(tier.sourceIds ?? []), ...(items ?? []).flatMap(item => item.sourceId ? [item.sourceId] : []),
      ...(split ? [split.sourceId] : [])])];
    if (tier.quoteMissing || items && items.some(item => !item.sourceId)) missing.push("备选产品或规格的报价来源编号");
    if (split && calculated.investment !== null && split.amount > calculated.investment) missing.push("建安费超出本档投资");
    const rainfall = calculated.rainfall;
    if (rainfall?.datasetId) {
      sourceCatalog[rainfall.datasetId] = [rainfall.label, rainfall.location, rainfall.years.join("、") + " 年",
        rainfall.sourceUrl, `逐日序列 SHA-256 ${calculated.rainfallFingerprint}`].filter(Boolean).join(" · ");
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
    const sourceIds = [...new Set([...tierSources, ...(tier.overlapShares?.map(share => share.sourceId) ?? []), ...(calculated.extraSources ?? [])])].map(source => {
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
      ...(contractType && { contractType }),
      annualElectricitySavingKwh: aggregate(calculated.benefits, quantities[0]!), annualWaterSavingM3: aggregate(calculated.benefits, quantities[1]!),
      annualGasSavingM3: aggregate(calculated.benefits, quantities[2]!), annualHeatSavingGj: aggregate(calculated.benefits, quantities[3]!),
      associatedEnergySavingKwh: calculated.associatedEnergySavingKwh ?? null,
      ...(rainfall && { rainfall, rainfallFingerprint: calculated.rainfallFingerprint }),
      ...(config && { inputFingerprint: digest(tier.inputs) }),
      ...(tier.parentTierId && { parentTierId: tier.parentTierId }),
      ...(items && { quotedItems: items }),
      ...(items && calculated.commonWaterCosts && { commonWaterCosts: calculated.commonWaterCosts }),
      ...(split && { construction: split }),
      annualCarbonReductionTons, npv, paybackYears, paybackStatus, sourceIds,
      ...(tierSources.length && { tierSourceIds: tierSources }), missing: [...new Set(missing)] });
  }
  const data = { schemaVersion: 1 as const, baseline: baseline ?? null, finance: request.finance ?? null,
    ...(contractType && { contractType, viewpoint: officeContractView[contractType] }), rows, portfolioTiers, sourceCatalog };
  return { ...data, fingerprint: createHash("sha256").update(JSON.stringify(data)).digest("hex") };
}

export type EnergyTierCoefficientTable = Awaited<ReturnType<typeof buildEnergyTierCoefficientTable>>;
