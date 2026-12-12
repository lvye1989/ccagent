import { parseFinanceNumber } from "./finance-math.js";
import { officeFields } from "./office-fields.js";
import { calculateOfficeFields } from "./office-formulas.js";
import { officePvPlacements, pvInvestmentByArea, pvMountType, type PvAreaInvestment, type PvAreaInvestmentInput } from "./office-pv.js";
import type { EnergyCalculations } from "./types.js";

export const solarPvInputFields = [
  "solarAnnualElectricityKwh", "solarDaytimeLoadPct", "solarTargetDaytimeCoveragePct",
  "solarMountType", "solarEquivalentHours", "solarSelfUsePct", "solarPanelWp",
  ...officePvPlacements.flatMap(site => [site.capacityField, site.priceField]),
] as const;

const inputFields = new Set<string>(solarPvInputFields);
const percentageFields = new Set<string>(["solarDaytimeLoadPct", "solarTargetDaytimeCoveragePct", "solarSelfUsePct"]);
const coreResults = ["solarCapacityKw", "solarPanelCount", "solarGenerationKwh", "solarSelfUseKwh", "solarCurtailedWan", "solarInvestmentUsed"];
const resultFields = [
  ...coreResults,
  "solarAnnualElectricityUsedKwh", "solarMountTypeUsed", "solarComprehensiveUnitCost", "solarDcCapacity",
  "solarGenerationWan", "solarGenerationAnnualUsePct", "solarSelfUseWan", "solarInvestmentUsedWan",
  ...officePvPlacements.flatMap(({ suffix }) => [`solar${suffix}CapacityUsedKw`, `solar${suffix}UnitCostUsed`, `solar${suffix}Investment`]),
];

export type SolarPvInputs = Partial<Record<typeof solarPvInputFields[number], string>>;
export type SolarPvResult = { status: "complete" | "partial"; calculations: EnergyCalculations };

export function reviewSolarPvInputs(raw: unknown): SolarPvInputs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("请提供分布式光伏测算参数。");
  const inputs: Record<string, string> = {};
  for (const [id, input] of Object.entries(raw)) {
    if (!inputFields.has(id)) throw new Error("分布式光伏测算包含不支持的参数。");
    const field = officeFields.get(id)!;
    if (typeof input !== "string" || input.length > 100) throw new Error(`请填写有效的${field.label}。`);
    const value = input.trim();
    if (!value) continue;
    if (id === "solarMountType") {
      const placement = pvMountType(value);
      if (!placement) throw new Error("请选择屋顶、地面或建筑墙面。组合铺设请分方式填写容量。");
      inputs[id] = placement;
      continue;
    }
    const amount = parseFinanceNumber(value, field.unit);
    if (!Number.isFinite(amount) || amount < 0 || (percentageFields.has(id) && amount > 100)
      || (id === "solarEquivalentHours" && amount > 366 * 24)) {
      throw new Error(`请核对${field.label}的数值及单位。`);
    }
    inputs[id] = value;
  }
  return inputs;
}

export function calculateSolarPv(inputs: SolarPvInputs): SolarPvResult {
  const all = calculateOfficeFields(inputs);
  const calculations = Object.fromEntries(resultFields.map(id => [id, all[id]!]));
  const status = coreResults.every(id => calculations[id]?.value != null) ? "complete" : "partial";
  return { status, calculations };
}

export type SolarPvMethodComparison = {
  /** 负荷法：按年均用电量与白天覆盖目标定容（原有方法）。 */
  loadMethod: { status: SolarPvResult["status"]; capacityKw: number; investmentYuan: number; generationKwh: number };
  /** 面积法：按可利用面积定容（正式测算方法之一）。 */
  areaMethod: PvAreaInvestment;
  /** 面积法相对负荷法的差值（面积法 − 负荷法）。 */
  delta: { capacityKw: number; investmentYuan: number };
  /** 约束判定：面积容量小于负荷容量为面积受限，反之为负荷受限，两者接近（±5%）为基本匹配。 */
  constraint: "area_limited" | "load_limited" | "matched" | "undetermined";
  /** 推荐容量取两法较小者（受限侧决定可建规模）；任一法无有效结果时为 NaN。 */
  recommendedCapacityKw: number;
};

/**
 * 光伏双法对比测算：负荷法（原有）与面积法（新增）同为正式测算，平行计算、对照呈现。
 * 面积受限说明屋顶/场地装不下负荷所需容量，应按面积法规模建设并复核自用率；
 * 负荷受限说明面积有富余，按负荷法规模建设即可，扩容需先落实消纳。
 */
export function compareSolarPvMethods(inputs: SolarPvInputs, areaInput: PvAreaInvestmentInput): SolarPvMethodComparison {
  const load = calculateSolarPv(inputs);
  const loadMethod = {
    status: load.status,
    capacityKw: load.calculations.solarCapacityKw?.value ?? NaN,
    investmentYuan: load.calculations.solarInvestmentUsed?.value ?? NaN,
    generationKwh: load.calculations.solarGenerationKwh?.value ?? NaN,
  };
  const areaMethod = pvInvestmentByArea(areaInput);
  const bothValid = Number.isFinite(loadMethod.capacityKw) && Number.isFinite(areaMethod.capacityKw);
  const ratio = bothValid && loadMethod.capacityKw > 0 ? areaMethod.capacityKw / loadMethod.capacityKw : NaN;
  const constraint = !bothValid ? "undetermined"
    : ratio < 0.95 ? "area_limited"
    : ratio > 1.05 ? "load_limited"
    : "matched";
  return {
    loadMethod,
    areaMethod,
    delta: {
      capacityKw: bothValid ? areaMethod.capacityKw - loadMethod.capacityKw : NaN,
      investmentYuan: Number.isFinite(loadMethod.investmentYuan) && Number.isFinite(areaMethod.investmentYuan)
        ? areaMethod.investmentYuan - loadMethod.investmentYuan : NaN,
    },
    constraint,
    recommendedCapacityKw: bothValid ? Math.min(loadMethod.capacityKw, areaMethod.capacityKw) : NaN,
  };
}
