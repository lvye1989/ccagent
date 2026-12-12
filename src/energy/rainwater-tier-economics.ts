import { netPresentValue, parseFinanceNumber } from "./finance-math.js";

export type RainwaterTierAssumptions = {
  waterPrice?: number;
  annualFixedOperatingCost?: number;
  annualOperatingCostPerUnit?: number;
  analysisYears?: number;
  discountRatePct?: number;
  netEnergySavingKwhPerM3?: number;
  netCarbonReductionKgCo2ePerM3?: number;
  sourceIds?: string[];
};

export const rainwaterProjectAssumptionFields = [
  ["annualFixedOperatingCost", "rainAnnualFixedOperatingCost", false],
  ["annualOperatingCostPerUnit", "rainAnnualOperatingCostPerUnit", false],
  ["netEnergySavingKwhPerM3", "rainNetEnergySavingKwhPerM3", true],
  ["netCarbonReductionKgCo2ePerM3", "rainNetCarbonReductionKgCo2ePerM3", true],
] as const;

export type RainwaterTierEconomics = {
  annualOperatingCost: number | null;
  annualNetBenefit: number | null;
  annualEnergySavingKwh: number | null;
  annualCarbonReductionTons: number | null;
  npv: number | null;
  paybackYears: number | null;
  paybackStatus: "pending" | "recoverable" | "no_recovery" | "not_applicable";
  missing: string[];
};

const assumptionLabels = {
  waterPrice: "测算水价",
  annualFixedOperatingCost: "年固定新增运维费",
  annualOperatingCostPerUnit: "单套年新增运维费",
  analysisYears: "测算年限",
  discountRatePct: "折现率",
  netEnergySavingKwhPerM3: "净节能系数",
  netCarbonReductionKgCo2ePerM3: "净减碳系数",
} as const;

function assumedNumber(value: unknown, label: string, unit: string, oldUnit?: string): number | undefined {
  if (value == null || typeof value === "string" && !value.trim()) return undefined;
  let amount = typeof value === "number" ? value : typeof value === "string" ? parseFinanceNumber(value, unit) : NaN;
  if (Number.isNaN(amount) && typeof value === "string" && oldUnit) amount = parseFinanceNumber(value, oldUnit);
  if (!Number.isFinite(amount)) throw new Error(`${label}须为有限数值。`);
  return amount === 0 ? 0 : amount;
}

function reviewedSourceIds(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 100) throw new Error("来源编号须填写为编号清单。");
  const ids = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim().length > 160 || /[\u0000-\u001f\u007f]/u.test(entry)) {
      throw new Error("每条来源编号须为一行，且不能超过 160 个字符。");
    }
    if (entry.trim()) ids.add(entry.trim());
  }
  if (ids.size > 20) throw new Error("来源编号最多填写 20 条。");
  return [...ids];
}

export function reviewRainwaterTierAssumptions(value: unknown): RainwaterTierAssumptions | undefined {
  if (value == null) return undefined;
  if (Array.isArray(value) || typeof value !== "object") throw new Error("请核对雨水分档测算参数。");
  const input = value as Record<string, unknown>;
  const assumptions: RainwaterTierAssumptions = {};
  for (const [key, unit, oldUnit] of [
    ["waterPrice", "元/m³"], ["annualFixedOperatingCost", "元/年"], ["annualOperatingCostPerUnit", "元/(套·年)", "元/桶·年"],
  ] as const) {
    const amount = assumedNumber(input[key], assumptionLabels[key], unit, oldUnit);
    if (amount !== undefined) {
      if (amount < 0) throw new Error(`${assumptionLabels[key]}须为非负数。`);
      assumptions[key] = amount;
    }
  }
  const analysisYears = assumedNumber(input.analysisYears, assumptionLabels.analysisYears, "年");
  if (analysisYears !== undefined) {
    if (!Number.isInteger(analysisYears) || analysisYears < 1 || analysisYears > 40) {
      throw new Error("测算年限须为 1 至 40 年的整数。");
    }
    assumptions.analysisYears = analysisYears;
  }
  const discountRatePct = assumedNumber(input.discountRatePct, assumptionLabels.discountRatePct, "%");
  if (discountRatePct !== undefined) {
    if (discountRatePct < -99.99) throw new Error("折现率不得低于 -99.99%。");
    assumptions.discountRatePct = discountRatePct;
  }
  for (const [key, unit] of [
    ["netEnergySavingKwhPerM3", "kWh/m³"], ["netCarbonReductionKgCo2ePerM3", "kgCO₂e/m³"],
  ] as const) {
    const amount = assumedNumber(input[key], assumptionLabels[key], unit);
    if (amount !== undefined) assumptions[key] = amount;
  }
  const sourceIds = reviewedSourceIds(input.sourceIds);
  if (sourceIds.length) assumptions.sourceIds = sourceIds;
  return Object.keys(assumptions).length ? assumptions : undefined;
}

export function calculateRainwaterTierEconomics(
  units: number, investment: number, annualWaterSavingM3: number, assumptions?: RainwaterTierAssumptions,
): RainwaterTierEconomics {
  if (!Number.isSafeInteger(units) || units < 0 || !Number.isFinite(investment) || investment < 0
    || !Number.isFinite(annualWaterSavingM3) || annualWaterSavingM3 < 0) {
    throw new Error("雨水分档投资、桶数或年节水量无效。");
  }
  if (units === 0) return {
    annualOperatingCost: 0, annualNetBenefit: 0, annualEnergySavingKwh: 0, annualCarbonReductionTons: 0,
    npv: 0, paybackYears: null, paybackStatus: "not_applicable", missing: [],
  };

  const settings = reviewRainwaterTierAssumptions(assumptions) ?? {};
  const missing: string[] = [];
  function assumption(key: keyof typeof assumptionLabels) {
    const value = settings[key];
    if (value === undefined) missing.push(assumptionLabels[key]);
    return value;
  }
  function represent(amount: number, label: string): number | null {
    if (!Number.isFinite(amount)) {
      missing.push(`${label}超出计算范围`);
      return null;
    }
    return amount === 0 ? 0 : amount;
  }

  const waterPrice = assumption("waterPrice");
  const fixedCost = assumption("annualFixedOperatingCost");
  const unitCost = assumption("annualOperatingCostPerUnit");
  const annualOperatingCost = fixedCost === undefined || unitCost === undefined ? null
    : represent(fixedCost + units * unitCost, "年新增运维费用");
  const annualNetBenefit = annualOperatingCost === null || waterPrice === undefined ? null
    : represent(annualWaterSavingM3 * waterPrice - annualOperatingCost, "年净收益");
  const energyFactor = assumption("netEnergySavingKwhPerM3");
  const annualEnergySavingKwh = energyFactor === undefined ? null : represent(annualWaterSavingM3 * energyFactor, "年净节能量");
  const carbonFactor = assumption("netCarbonReductionKgCo2ePerM3");
  const annualCarbonReductionTons = carbonFactor === undefined ? null : represent(annualWaterSavingM3 / 1000 * carbonFactor, "年净减碳量");
  const years = assumption("analysisYears");
  const discount = assumption("discountRatePct");
  const npv = years === undefined || discount === undefined || annualNetBenefit === null ? null
    : represent(netPresentValue(investment, Array.from({ length: years }, () => annualNetBenefit), discount / 100), "净现值");
  const paybackYears = annualNetBenefit !== null && annualNetBenefit > 0 ? represent(investment / annualNetBenefit, "静态回收期") : null;
  const paybackStatus = paybackYears !== null ? "recoverable"
    : annualNetBenefit !== null && annualNetBenefit <= 0 ? "no_recovery" : "pending";

  return { annualOperatingCost, annualNetBenefit, annualEnergySavingKwh, annualCarbonReductionTons,
    npv, paybackYears, paybackStatus, missing };
}
