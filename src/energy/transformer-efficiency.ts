import { parseFinanceNumber } from "./finance-math.js";
import { officeFields } from "./office-fields.js";
import { calculateOfficeFields } from "./office-formulas.js";
import type { EnergyCalculations } from "./types.js";

export const transformerEfficiencyInputFields = [
  "transformerOldModel", "transformerNewModel", "transformerRetrofitCount", "transformerCapacity", "transformerHours",
  "transformerOldIdleW", "transformerNewIdleW", "transformerOldLoadW", "transformerNewLoadW",
  "transformerRefLoadPct", "transformerAuditSavingKwh", "transformerAuditElectricityPrice",
  "transformerActualKva", "transformerLoadPct", "transformerInBaseline",
  "electricityCoalFactor", "electricityCarbonFactor", "electricityPrice", "transformerInvestment",
] as const;

const inputFields = new Set<string>(transformerEfficiencyInputFields);
const coreResults = [
  "transformerAuditTotalSavingKwh", "transformerAuditSavingCoal", "transformerAuditSavingCarbon",
  "transformerRefLossBeforeKwh", "transformerRefLossAfterKwh", "transformerRefSavingKwh",
  "transformerRefSavingCoal", "transformerRefSavingCarbon", "transformerAuditSavingDeltaKwh",
  "transformerBaselineBoundaryReview", "transformerBasisSavingKwh", "transformerBasisSavingCoal", "transformerBasisSavingCarbon",
  "transformerInvestmentUsed",
] as const;
const resultFields = [
  ...coreResults,
  "transformerAuditSavingCost", "transformerRefIdleSavingKwh", "transformerRefLoadSavingKwh",
  "transformerLoadCalculatedPct", "transformerLoadUsedPct", "transformerVerifiedLoadPct",
  "transformerLossBefore", "transformerLossAfter", "transformerSavingKwh", "transformerSavingCoal", "transformerSavingCarbon",
  "transformerSavingCost", "electricityCoalFactorUsed",
] as const;

export type TransformerEfficiencyInputs = Partial<Record<typeof transformerEfficiencyInputFields[number], string>>;
export type TransformerEfficiencyResult = { status: "complete" | "partial"; calculations: EnergyCalculations };

export function reviewTransformerEfficiencyInputs(raw: unknown): TransformerEfficiencyInputs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("请提供变压器能效提升测算参数。");
  const inputs: Record<string, string> = {};
  for (const [id, input] of Object.entries(raw)) {
    if (!inputFields.has(id)) throw new Error("变压器能效提升测算包含不支持的参数。");
    const field = officeFields.get(id)!;
    if (typeof input !== "string" || input.length > 160) throw new Error(`请填写有效的${field.label}。`);
    const value = input.trim();
    if (!value) continue;
    if (id === "transformerInBaseline") {
      if (!/^(?:是|否|待核)$/u.test(value)) throw new Error("购电计量边界请选择“是”“否”或“待核”。");
    } else if (id === "transformerOldModel" || id === "transformerNewModel") {
      if (/[\u0000-\u001f\u007f]/u.test(value)) throw new Error(`请填写有效的${field.label}。`);
    } else {
      const amount = parseFinanceNumber(value, field.unit);
      if (!Number.isFinite(amount) || amount < 0 || (field.unit === "%" && amount > 100)
        || (id === "transformerRetrofitCount" && !Number.isSafeInteger(amount))
        || (id === "transformerCapacity" && amount <= 0) || (id === "transformerHours" && amount > 366 * 24)) {
        throw new Error(`请核对${field.label}的数值及单位。`);
      }
    }
    inputs[id] = value;
  }
  return inputs;
}

export function calculateTransformerEfficiency(inputs: TransformerEfficiencyInputs): TransformerEfficiencyResult {
  const all = calculateOfficeFields(inputs);
  const calculations = Object.fromEntries(resultFields.map(id => [id, all[id]!]));
  const status = coreResults.every(id => calculations[id]?.value != null || calculations[id]?.displayValue) ? "complete" : "partial";
  return { status, calculations };
}
