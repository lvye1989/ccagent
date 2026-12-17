import { z } from "zod";
import { calculateHeatSourceComparison, heatSourceComparisonSchema } from "./heat-source-comparison.js";
import type { PortfolioBenefit } from "./portfolio-input.js";

const money = z.number().nonnegative().max(1e10);
const common = {
  units: z.number().int().positive().max(1e6), unitPrice: money, installation: money,
  baselineKwh: z.number().positive().max(1e12), sameServiceConfirmed: z.literal(true),
};
const controls = z.strictObject({ ...common, savingPct: z.number().positive().max(100), continuousLoadsExcluded: z.boolean().optional() });
const measured = z.strictObject({ ...common, bins: z.array(z.strictObject({
  beforeKw: money, afterKw: money, hours: z.number().positive().max(8784),
})).min(1).max(500) });

export function endUseTier(id: string, value: unknown, baseline: number | undefined, missing: string[]) {
  const input = id === "ac-control" || id === "office-control" ? controls.parse(value) : measured.parse(value);
  const investment = input.units * input.unitPrice + input.installation;
  if (investment > 1e12 || !investment) missing.push("核实设备报价和安装工程费");
  if (!baseline || input.baselineKwh > baseline) missing.push("分项基准超过签认购电量或缺少基线");
  if (id === "office-control" && !("continuousLoadsExcluded" in input && input.continuousLoadsExcluded)) missing.push("须排除常供电设备");
  let saving = 0;
  if ("bins" in input) {
    const before = input.bins.reduce((s,b) => s + b.beforeKw*b.hours, 0);
    if (input.bins.reduce((s,b) => s + b.hours, 0) > 8784 || before > input.baselineKwh + 1e-6) missing.push("分档时长或能耗超出基准");
    saving = before - input.bins.reduce((s,b) => s + b.afterKw*b.hours, 0);
  } else saving = input.baselineKwh * input.savingPct / 100;
  if (saving <= 0 || saving > input.baselineKwh + 1e-6) missing.push("未验证正向节电量");
  return { investment, saving, units: input.units };
}

const option = z.strictObject({ scenarioId: z.string().min(1), input: heatSourceComparisonSchema });
export function heatTier(value: unknown, finance: { analysisYears: number; discountRatePct: number } | undefined, missing: string[]) {
  const { input, scenarioId } = option.parse(value);
  const result = calculateHeatSourceComparison({ ...input, finance: finance ?? input.finance });
  const row = result.scenarios.find(x => x.id === scenarioId && x.kind !== "existing");
  if (!result.basis || !row || row.feasibility !== "feasible" || result.scenarios[0]?.feasibility !== "feasible" ||
      row.grossAnnualSaving === null || row.carbonSavingTons === null || row.annualOperatingCost === null || row.investment === null) {
    missing.push("热源基准、可行性、造价、排放或结算口径待核", ...(row?.missing ?? []));
    return { investment: null, annualOperatingCost: null, benefits: null };
  }
  const { saved, delta } = row;
  const benefits: PortfolioBenefit[] = [
    { driver: "electricity", annualRevenue: delta.electric!, annualElectricitySavingKwh: saved.electricityKwh!,
      annualCarbonReductionTons: saved.electricityKwh! * (input.electricity?.carbonKgPerKwh ?? 0) / 1000 },
    { driver: "gas", annualRevenue: delta.gas!, annualGasSavingM3: saved.gasM3!,
      annualCarbonReductionTons: saved.gasM3! * (input.gas?.carbonKgPerM3 ?? 0) / 1000 },
    { driver: "heat", annualRevenue: delta.purchased!, annualHeatSavingGj: saved.purchasedHeatGj!,
      annualCarbonReductionTons: saved.purchasedHeatGj! * (input.existing.carbonKgPerGj ?? 0) / 1000 },
  ];
  return { investment: row.investment, annualOperatingCost: row.annualOperatingCost, benefits, extraSources: [result.basis] };
}
