import { parseFinanceNumber } from "./finance-math.js";
import { officeFields } from "./office-fields.js";
import { calculateOfficeFields } from "./office-formulas.js";
import { officePvPlacements, pvMountType } from "./office-pv.js";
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
