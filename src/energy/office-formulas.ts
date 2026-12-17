import type { EnergyCalculation, EnergyCalculationInput, EnergyCalculationIssue, EnergyCalculations } from "./types.js";
import { defaultLightingInstallationUnitCost, investmentRows, lightingRows, meterRows, noMeteringPoint, officeField, officeFields } from "./office-fields.js";
import { isOfficeBenchmarkStandard, officeBenchmark } from "./office-benchmark.js";
import { officePvDefaults, officePvPlacements, pvAcCapacityKw, pvDcAcRatio, pvDcAcRatioConclusion, pvDcCapacityKw, pvMinimumAcKw, pvMinimumInverters, pvMountType, pvPanelCount, pvRecommendedMaxRatio } from "./office-pv.js";
import { cashPayback, internalRate, netPresentValue, parseCashFlowSeries, parseFinanceNumber as parseOfficeNumber } from "./finance-math.js";
import { meterCoveragePct, meterShortfall, monitorCostItems, workItemSubtotal } from "./monitoring-platform-formulas.js";
import { calculateHeatingClimateCompensation, heatingClimateCompensationSchema } from "./heating-climate-compensation.js";
import { isHuixianOfficeProject } from "./finance-workbook-defaults.js";
import { buildingFieldDefinitions, buildingRatioDefinitions } from "./energy-building-fields.js";

export { monitorCostItems } from "./monitoring-platform-formulas.js";

type NumberReader = (field: string) => number;
type InputPresence = (field: string) => boolean;
const lampIds = lightingRows.map((_, index) => `lamp${index + 1}`);
export const heatingCostItems = [
  ["heatControlCount", "heatingControlUnitCost"],
  ["heatValveCount", "heatingValveUnitCost"],
  ["heatUltrasonicCount", "heatingUltrasonicUnitCost"],
  ["heatOutdoorSensors", "heatingOutdoorSensorUnitCost"],
  ["heatIndoorSensors", "heatingIndoorPointUnitCost"],
  ["heatIoTemperature", "heatingTemperaturePointUnitCost"],
  ["heatPressurePoints", "heatingPressurePointUnitCost"],
  ["heatControlCable", "heatingCableUnitCost"],
  ["heatAdjustedBuildings", "heatingBalanceUnitCost"],
] as const;
export const huixianHeatingWorkbookBasis = "按辉县原表复核";
const budgetInvestmentInputs = new Map<string, string[]>([
  ["lightingInvestment", ["lightingInstallationUnitCost", ...lampIds.map(id => `${id}Count`)]],
  ["monitorInvestment", [...monitorCostItems.map(([, price]) => price), "monitorInvestmentBasis"]],
  ["heatingInvestment", ["heatingInvestmentBasis", ...heatingCostItems.map(([, price]) => price), "heatingIntegrationCost", "heatingOtherMeasuresBaseCost"]],
]);
export function usesBudgetInvestmentEstimate(field: string, hasInput: InputPresence): boolean {
  return budgetInvestmentInputs.get(field)?.some(hasInput) ?? false;
}

const solarBillFields = ["historyElectricityKwh1", "historyElectricityKwh2", "historyElectricityKwh3"];
const hasSolarBills = (hasInput: InputPresence) => solarBillFields.every((field, index) =>
  hasInput(field) || hasInput(`historyElectricity${index + 1}`));
const solarEstimateInputs = ["solarAnnualElectricityKwh", "solarMountType", "solarMeasureName", "solarRoofSetup",
  "solarCapacityKw", "solarPanelCount", "solarBaseUnitCost", "solarOtherMeasuresBaseCost",
  ...officePvPlacements.flatMap(({ capacityField, priceField }) => [capacityField, priceField])];
export function usesSolarInvestmentEstimate(hasInput: InputPresence): boolean {
  return solarEstimateInputs.some(hasInput) || hasSolarBills(hasInput);
}

export function hasPendingBudgetInvestment(read: NumberReader, hasInput: InputPresence, readInput = read): boolean {
  // Read every configured line so totals report all outstanding inputs.
  const estimates = [...budgetInvestmentInputs.keys()].filter(field => usesBudgetInvestmentEstimate(field, hasInput))
    .map(field => read(`${field}Used`));
  if (usesSolarInvestmentEstimate(hasInput)) estimates.push(read("solarInvestmentUsed"));
  if (hasInput("rainTotalUnits")) estimates.push(read("waterInvestmentUsed"));
  if (hasInput("transformerRetrofitCount") && readInput("transformerRetrofitCount") > 0) estimates.push(read("transformerInvestmentUsed"));
  return estimates.some(value => !Number.isFinite(value));
}
type NotApplicable = { displayValue: string };
type Rule = {
  label: string;
  unit: string;
  expression: string;
  run: (read: NumberReader, supplied: NumberReader, text: (field: string) => string, hasInput: InputPresence, hasConfirmedInput: InputPresence, estimating: boolean) =>
    number | NotApplicable | { issue: EnergyCalculationIssue };
  display?: (value: number) => string;
  directInput?: EnergyCalculationInput;
};

const rules = new Map<string, Rule>();
function rule(id: string, label: string, unit: string, expression: string, calculation: Rule["run"] | EnergyCalculationInput, display?: Rule["display"]) {
  officeField(id, label, unit);
  if (typeof calculation === "function") {
    rules.set(id, { label, unit, expression, run: calculation, display });
  } else {
    rules.set(id, { label, unit, expression, run: read => read(calculation.field), directInput: calculation });
  }
}

export function isOfficeCalculatedField(id: string) {
  return rules.has(id);
}

const sum = (numbers: number[]) => numbers.reduce((total, value) => total + value, 0);
const fraction = (numerator: number, denominator: number) => denominator > 0 ? numerator / denominator : NaN;
for (const { id, label, unit, numerator, denominator, scale } of buildingRatioDefinitions) {
  const name = (id: string) => buildingFieldDefinitions.find(input => input.id === id)?.label ?? id;
  rule(id, label, unit ?? "", `${name(numerator)} ÷ ${name(denominator)} × ${scale}`,
    read => {
      const n = read(numerator), d = read(denominator);
      if (n < 0 || unit === "%" && n > d) return NaN;
      return fraction(n, d) * scale;
    });
}
const pct = (value: number) => value >= 0 && value <= 100 ? value / 100 : NaN;
const optional = (value: number, fallback = 0) => Number.isFinite(value) ? value : fallback;
const inputOrDefault = (read: NumberReader, hasInput: InputPresence, field: string, fallback = 0) => hasInput(field) ? read(field) : fallback;
const average = (numbers: number[]) => sum(numbers) / numbers.length;
const sequence = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
const notApplicable = { displayValue: "—" };
const maximumAnnualHours = 366 * 24;
const validAnnualHours = (value: number) => value >= 0 && value <= maximumAnnualHours ? value : NaN;
const atMost = (value: number, ceiling: number) => {
  if (!Number.isFinite(ceiling) || value <= ceiling) return value;
  return value - ceiling <= Math.abs(ceiling) * Number.EPSILON * 4 ? ceiling : NaN;
};

function scaled(id: string, label: string, unit: string, input: string, scale: number, expression: string) {
  rule(id, label, unit, expression, read => read(input) * scale);
}
function pricedWorks(read: NumberReader, items: readonly (readonly [string, string])[]): number {
  return sum(items.map(([quantityField, price]) => workItemSubtotal(read(quantityField), () => read(price))));
}
function ratio(id: string, label: string, unit: string, numerator: string, denominator: string, expression: string, scale = 1) {
  rule(id, label, unit, expression, read => fraction(read(numerator), read(denominator)) * scale);
}
function changeRate(numerator: number, baseline: number) {
  return baseline === 0 && Number.isFinite(numerator) ? notApplicable : 100 * fraction(numerator, baseline);
}
function savingsRatio(id: string, label: string, numerator: string, denominator: string, expression: string) {
  rule(id, label, "%", expression, r => changeRate(r(numerator), r(denominator)));
}
function partShare(id: string, label: string, numerator: string, denominator: string, expression: string) {
  rule(id, label, "%", expression, r => {
    const total = r(denominator);
    return changeRate(atMost(r(numerator), total), total);
  });
}
function efficiency(id: string, label: string, unit: string, measured: string, reference: string, expression: string, scale = 100) {
  rule(id, label, unit, expression, read => {
    const value = fraction(read(measured), read(reference));
    return value >= 0 && value <= 1 ? value * scale : NaN;
  });
}
function amount(id: string, label: string, unit: string, input: string, price: string, expression: string) {
  rule(id, label, unit, expression, read => {
    const quantity = read(input);
    return quantity === 0 ? 0 : quantity * read(price);
  });
}

function historyValue(provided: NumberReader, historyField: string, year: number) {
  if (!Number.isFinite(year)) return NaN;
  const matching = [1, 2, 3].filter(index => provided(`historyYear${index}`) === year);
  return matching.length === 1 ? provided(`${historyField}${matching[0]}`) : NaN;
}

function annualBasis(provided: NumberReader, hasInput: InputPresence, field: string, historyField: string) {
  if (hasInput(field)) return provided(field);
  const year = provided(hasInput("baselineYear") ? "baselineYear" : "historyYear3");
  return historyValue(provided, historyField, year);
}

rule("baselineYearUsed", "改造前基准年", "年", "经确认的基准年；未填写时取第3个账单统计年", (r, _, __, hasInput) =>
  hasInput("baselineYear") ? r("baselineYear") : r("historyYear3"), String);

for (const [id, label, prefix, unit] of [
  ["historyElectricityKwhAverage", "三年平均年用电量", "historyElectricityKwh", "kWh"],
  ["historyElectricityCostAverage", "三年平均年电费", "historyElectricityCost", "元"],
  ["historyWaterAverageM3", "三年平均年用水量", "historyWaterM3", "m³"],
  ["historyWaterCostAverage", "三年平均年水费", "historyWaterCost", "元"],
  ["salaryAverage", "三年平均工资及福利", "historySalary", "元/年"],
] as const) rule(id, label, unit, "三年合计 ÷ 3", read => average(sequence(prefix, 3).map(read)));

scaled("historyElectricityAverage", "三年平均年用电量", "万kWh", "historyElectricityKwhAverage", .0001, "三年平均年用电量（kWh）÷ 10,000");
scaled("historyWaterAverage", "三年平均年用水量", "万m³", "historyWaterAverageM3", .0001, "三年平均年用水量（m³）÷ 10,000");

rule("repairAverage", "最近两年平均维修费用", "元/年", "后两年维修费用合计 ÷ 2", r => average([r("historyRepair2"), r("historyRepair3")]));
scaled("repairAverageWan", "最近两年平均维修费用", "元/年", "repairAverage", 1, "按元计列");
scaled("repair2Wan", "维修费用（第2年）", "元", "historyRepair2", 1, "按元计列");
scaled("repair3Wan", "维修费用（第3年）", "元", "historyRepair3", 1, "按元计列");
scaled("salaryAnnualWan", "平均年工资及福利", "元/年", "salaryAverage", 1, "按元计列");
rule("weightedElectricityPrice", "三年电量加权平均电价", "元/kWh", "三年账单电费合计（元）÷ 同期用电量合计（kWh）",
  read => fraction(sum(sequence("historyElectricityCost", 3).map(read)), sum(sequence("historyElectricityKwh", 3).map(read))));
rule("weightedWaterPrice", "三年水量加权平均水价", "元/m³", "三年账单水费合计（元）÷ 同期用水量合计（m³）",
  read => fraction(sum(sequence("historyWaterCost", 3).map(read)), sum(sequence("historyWaterM3", 3).map(read))));
rule("baselineElectricity", "基准年用电量", "kWh", "基准年实报电量；或对应年度账单；或完整月度电量之和", (r, supplied, _, hasInput) => {
  if (hasInput("electricityKwh")) return r("electricityKwh");
  const historical = annualBasis(supplied, hasInput, "electricityKwh", "historyElectricityKwh");
  if (Number.isFinite(historical)) return historical;
  r("electricityKwh");
  return r("electricityMonthTotal");
});
rule("baselineWater", "基准年用水量", "m³", "基准年实报用水量；或对应年度账单；或完整月度用水量之和", (r, supplied, _, hasInput) => {
  if (hasInput("waterM3")) return r("waterM3");
  const historical = annualBasis(supplied, hasInput, "waterM3", "historyWaterM3");
  if (Number.isFinite(historical)) return historical;
  r("waterM3");
  return r("waterMonthTotal");
});
rule("baselineElectricityCost", "基准年电费", "元", "基准年实报电费，或对应年度账单", (r, supplied, _, hasInput) => {
  if (hasInput("electricityCost")) return r("electricityCost");
  const value = annualBasis(supplied, hasInput, "electricityCost", "historyElectricityCost");
  return Number.isFinite(value) ? value : r("electricityCost");
});
rule("baselineWaterCost", "基准年水费", "元", "基准年实报水费，或对应年度账单", (r, supplied, _, hasInput) => {
  if (hasInput("waterCost")) return r("waterCost");
  const value = annualBasis(supplied, hasInput, "waterCost", "historyWaterCost");
  return Number.isFinite(value) ? value : r("waterCost");
});
scaled("baselineElectricityCostWan", "基准年电费", "元", "baselineElectricityCost", 1, "按元计列");
scaled("baselineWaterCostWan", "基准年水费", "元", "baselineWaterCost", 1, "按元计列");
rule("previousYearWaterFromBills", "账单中的上一完整年度用水量", "m³", "取基准年前一年唯一匹配的年度账单用水量", (r, s) =>
  historyValue(s, "historyWaterM3", r("baselineYearUsed") - 1));
rule("baselineWaterDifference", "与上一完整年度用水量之差", "m³", "基准年用水量 − 上一完整年度用水量", (r, _, __, hasInput) => {
  if (hasInput("previousYearWaterM3")) return r("baselineWater") - r("previousYearWaterM3");
  const previous = r("previousYearWaterFromBills");
  return r("baselineWater") - (Number.isFinite(previous) ? previous : r("previousYearWaterM3"));
});
rule("baselineWaterChange", "与上一完整年度用水量的变动幅度", "m³", "基准年用水量差的绝对值", r => Math.abs(r("baselineWaterDifference")));
rule("baselineWaterChangeDirection", "与上一完整年度用水量的变动方向", "", "按基准年与上一完整年度用水量差的正负判断", r => Math.sign(r("baselineWaterDifference")), value => value > 0 ? "增加" : value < 0 ? "减少" : "变化");
rule("baselineElectricityPrice", "基准年平均电价", "元/kWh", "基准年账单电费 ÷ 基准年电量", r => fraction(r("baselineElectricityCost"), r("baselineElectricity")));
rule("basisElectricityPrice", "测算电价", "元/kWh", "优先使用项目确认电价，再以三年加权电价或基准年平均电价折算", (r, _, __, hasInput) => {
  if (hasInput("electricityPrice")) return r("electricityPrice");
  const weighted = r("weightedElectricityPrice");
  if (Number.isFinite(weighted)) return weighted;
  return r("baselineElectricityPrice");
});
rule("basisWaterPrice", "测算水价", "元/m³", "优先使用项目确认水价，再以三年加权水价或基准年平均水价折算", (r, _, __, hasInput) => {
  if (hasInput("waterPrice")) return r("waterPrice");
  const weighted = r("weightedWaterPrice");
  if (Number.isFinite(weighted)) return weighted;
  return fraction(r("baselineWaterCost"), r("baselineWater"));
});

for (const [prefix, annual, label, unit] of [["electricity", "baselineElectricity", "用电量", "kWh"], ["water", "baselineWater", "用水量", "m³"]] as const) {
  rule(`${prefix}MonthTotal`, `各月${label}合计`, unit, `Σ 各月${label}`, r => sum(sequence(`${prefix}Month`, 12).map(r)));
  partShare(`${prefix}MonthTotalShare`, `各月${label}合计占比`, `${prefix}MonthTotal`, annual, `各月${label}合计 ÷ 基准年${label} × 100%`);
  for (let month = 1; month <= 12; month++) {
    partShare(`${prefix}Share${month}`, `${month}月${label}占比`, `${prefix}Month${month}`, annual, `该月${label} ÷ 基准年${label} × 100%`);
  }
}
function monthRange(value: string): number[] | null {
  value = value.normalize("NFKC");
  const range = /^(1[0-2]|[1-9])月?\s*[-—–至~～]\s*(1[0-2]|[1-9])月?$/u.exec(value);
  if (range) {
    const start = Number(range[1]), end = Number(range[2]);
    return Array.from({ length: ((end + 12 - start) % 12) + 1 }, (_, i) => ((start - 1 + i) % 12) + 1);
  }
  const single = /^(1[0-2]|[1-9])月?$/u.exec(value);
  return single ? [Number(single[1])] : null;
}
rule("summerElectricity", "6—8月用电量", "kWh", "6月用电量＋7月用电量＋8月用电量", r =>
  r("electricityMonth6") + r("electricityMonth7") + r("electricityMonth8"));
scaled("summerElectricityWan", "6—8月用电量", "万kWh", "summerElectricity", .0001, "6—8月用电量（kWh）÷ 10,000");
partShare("summerElectricityPct", "6—8月用电量占全年比例", "summerElectricity", "baselineElectricity", "6—8月用电量 ÷ 全年用电量 × 100%");
rule("highWaterFromMonthlyBills", "账单中的旺季用水量", "m³", "按确认的旺季月份范围汇总完整的月度用水量", (r, _, text) => {
  const months = monthRange(text("highWaterMonths"));
  return months ? sum(months.map(month => r(`waterMonth${month}`))) : NaN;
});
rule("highWaterTotal", "用水旺季用水量", "m³", "项目核定旺季用水量，或按确认的月份范围汇总月度用水量", (r, _, text, hasInput) => {
  if (hasInput("highWaterM3")) return r("highWaterM3");
  return monthRange(text("highWaterMonths")) ? r("highWaterFromMonthlyBills") : r("highWaterM3");
});
partShare("highWaterPct", "用水旺季水量占比", "highWaterTotal", "baselineWater", "旺季用水量 ÷ 全年用水量 × 100%");
ratio("electricityIntensity", "单位建筑面积电耗", "kWh/㎡", "baselineElectricity", "buildingArea", "基准年用电量 ÷ 建筑面积");
partShare("greenWaterPct", "绿化用水量占比", "greenWaterM3", "baselineWater", "绿化用水量 ÷ 基准年用水量 × 100%");
export const meteredUse = ["hvacKwh", "lightingKwh", "officeKwh", "pumpKwh", "miscElectricityKwh", "distributionKwh"];
rule("meteredElectricityTotal", "分项电量合计", "kWh", "Σ 分项用电量", r => sum(meteredUse.map(r)));
rule("meteredElectricityBasis", "分项占比采用的全年用电量", "kWh", "优先取基准年全年用电量，缺少时取完整分项合计", r =>
  optional(r("baselineElectricity"), r("meteredElectricityTotal")));
for (const id of [...meteredUse, "meteredElectricityTotal"]) {
  partShare(`${id}Share`, `${officeFields.get(id)?.label}占比`, id, "meteredElectricityBasis", "分项用电量 ÷ 全年用电量 × 100%");
}
for (const id of ["hvacKwh", "lightingKwh", "officeKwh"]) {
  scaled(`${id}Wan`, officeFields.get(id)!.label, "万kWh", id, .0001, "分项用电量（kWh）÷ 10,000");
}
for (const [i, name] of meterRows.entries()) {
  const prefix = `meter${i + 1}`, target = `${prefix}Target`, installed = `${prefix}Installed`;
  function measure(calculate: (targetCount: number, installedCount: number) => number | NotApplicable): Rule["run"] {
    return (r, _, text, hasInput) => {
      if (noMeteringPoint(text(target)) || noMeteringPoint(text(installed))) return notApplicable;
      const targetCount = inputOrDefault(r, hasInput, target);
      const installedCount = inputOrDefault(r, hasInput, installed);
      return Number.isFinite(targetCount) && Number.isFinite(installedCount) ? calculate(targetCount, installedCount) : NaN;
    };
  }
  rule(`${prefix}Pct`, `${name}配备率`, "%", "已装数量 ÷ 应装数量 × 100%。未填数量按0，应装为0时用“—”", measure(
    (targetCount, installedCount) => meterCoveragePct(targetCount, installedCount) ?? notApplicable));
  rule(`${prefix}Gap`, `${name}缺口`, "块", "应装数量减已装数量（最小为零，未填数量按0）", measure(meterShortfall));
}
for (const [field, label, rows] of [
  ["electricMeterCount", "电表", [1, 2, 3]],
  ["waterMeterCount", "水表", [4, 5, 6]],
  ["heatMeterCount", "热量表", [7]],
] as const) {
  const installedFields = rows.map(index => `meter${index}Installed`);
  rule(`${field}FromInventory`, `分类计量台账已装${label}数量`, "块", "汇总所有相关类别的已装数量，明确不适用的类别计为 0", (r, _, text) =>
    sum(installedFields.map(installed => noMeteringPoint(text(installed)) ? 0 : r(installed))));
  rule(`${field}Used`, `现有${label}数量`, "块", "优先使用核定的已装总量，缺少时汇总表1-2相应已装数量（未填数量按0）", (r, _, text, hasInput) => {
    if (hasInput(field)) return noMeteringPoint(text(field)) ? notApplicable : r(field);
    return sum(installedFields.map(installed => noMeteringPoint(text(installed)) ? 0 : inputOrDefault(r, hasInput, installed)));
  });
}

rule("heatingBillingAreaUsed", "供热计费面积", "㎡", "采用确认的计费面积；旧资料未单列时使用供暖面积", (r, _, __, hasInput) =>
  hasInput("heatingBillingArea") ? r("heatingBillingArea") : r("heatingArea"));
rule("heatingAreaFee", "单位面积采暖季热费", "元/㎡", "采暖季单价，或每日单位面积热费 × 采暖期天数", (r, _, __, hasInput) =>
  hasInput("heatingSeasonPrice") ? r("heatingSeasonPrice") : r("heatingDailyPrice") * r("heatingDays"));
amount("heatingCostCalculated", "按计费面积估算的年热费", "元", "heatingBillingAreaUsed", "heatingAreaFee", "计费面积 × 采暖季面积单价");
rule("heatCostFromAnnualBills", "年度账单中的基准年热费", "元", "取基准年对应的热费账单金额", (_, supplied, __, hasInput) =>
  annualBasis(supplied, hasInput, "heatCost", "historyHeatCost"));
rule("basisHeatCost", "基准年热费", "元", "账单热费优先；按适用的面积或热量计价核算", (r, supplied, text, hasInput) => {
  if (hasInput("heatCost")) return r("heatCost");
  const value = annualBasis(supplied, hasInput, "heatCost", "historyHeatCost");
  if (Number.isFinite(value)) return value;
  const billing = text("heatBillingMode");
  if (/^(?:按)?(?:热量|计量)/u.test(billing)) {
    const heat = hasInput("heatGj") ? r("heatGj") : annualBasis(supplied, hasInput, "heatGj", "historyHeat");
    return heat === 0 ? 0 : heat * r("heatPrice");
  }
  return !billing || billing.includes("面积") ? r("heatingCostCalculated") : r("heatCost");
});
rule("heatFromInvoice", "按账单折算年供热量", "GJ", "年供热费用 ÷ 折算用等效热价；兼容旧资料中的单位热量热价",
  (r, _, __, hasInput) => fraction(r("basisHeatCost"), r(hasInput("heatingEquivalentHeatPrice") ? "heatingEquivalentHeatPrice" : "heatPrice")));
function statedHeatBaseline(read: NumberReader, supplied: NumberReader, hasInput: InputPresence): number | undefined {
  if (hasInput("measuredBaselineHeatGj")) return read("measuredBaselineHeatGj");
  if (hasInput("heatGj")) return read("heatGj");
  const value = annualBasis(supplied, hasInput, "heatGj", "historyHeat");
  return Number.isFinite(value) ? value : undefined;
}
rule("statedBaselineHeat", "核定的基准年供热量", "GJ", "取实测或基准年对应年度的热量记录", (r, supplied, _, hasInput) =>
  statedHeatBaseline(r, supplied, hasInput) ?? NaN);
rule("baselineHeat", "基准年供热量", "GJ", "实测供热量；或对应年度热量；或按账单折算", (r, supplied, _, hasInput) =>
  statedHeatBaseline(r, supplied, hasInput) ?? r("heatFromInvoice"));
scaled("basisHeatCostWan", "基准年供热费用", "元", "basisHeatCost", 1, "按元计列");
scaled("gasolineCostWan", "公务车辆汽油费用", "元", "gasolineCost", 1, "按元计列");
rule("baselineGasoline", "基准年公务车辆汽油用量", "L", "基准年实报用量或对应年度台账", (r, s, _, hasInput) =>
  optional(annualBasis(s, hasInput, "gasolineL", "historyGasoline"), r("gasolineL")));
rule("baselineGasolineCostWan", "基准年公务车辆汽油费用", "元", "基准年实报费用，或对应年度台账", (r, s, _, hasInput) =>
  optional(annualBasis(s, hasInput, "gasolineCost", "historyGasolineCost"), r("gasolineCost")));

rule("electricityCoalFactorUsed", "电力折标准煤计算系数", "kgce/kWh", "优先采用项目确认的系数；未填写时按方案模板电力当量值 0.1229 kgce/kWh", (r, _, text) =>
  text("electricityCoalFactor") ? r("electricityCoalFactor") : .1229);
function coalElectricity(read: NumberReader, field: string) {
  return read(field) * read("electricityCoalFactorUsed") / 1000;
}
function converted(read: NumberReader, field: string, factor: string) {
  const quantity = read(field);
  return quantity === 0 ? 0 : quantity * read(factor) / 1000;
}
for (const i of [1, 2, 3]) {
  rule(`historyCoal${i}`, `第${i}年电力折标煤`, "tce", "年用电量（kWh）× 电力折标煤系数（kgce/kWh）÷ 1,000", r => coalElectricity(r, `historyElectricityKwh${i}`));
  rule(`operationsTotal${i}`, `第${i}年运维费用合计`, "元", "工资及福利＋维修费用", r => r(`historySalary${i}`) + r(`historyRepair${i}`));
}
rule("historyCoalAverage", "三年平均电力折标煤", "tce", "三年折标煤合计 ÷ 3", r => average(sequence("historyCoal", 3).map(r)));
rule("baselineElectricityCoal", "基准年电力折标煤", "tce", "基准年用电量（kWh）× 电力折标煤系数 ÷ 1,000", r => coalElectricity(r, "baselineElectricity"));
rule("operationsTotalAverage", "平均运维费用合计", "元/年", "三年平均工资及福利＋最近两年平均维修费用", r => r("salaryAverage") + r("repairAverage"));
rule("baselineCoal", "基准年综合能耗", "tce", "Σ 能源用量 × 对应折标煤系数 ÷ 1,000", r => r("baselineElectricityCoal") + converted(r, "baselineHeat", "heatCoalFactor") + converted(r, "gasM3", "gasCoalFactor") + converted(r, "baselineGasoline", "gasolineCoalFactor"));
ratio("energyIntensity", "单位建筑面积能耗", "kgce/㎡", "baselineCoal", "buildingArea", "基准年综合能耗 × 1,000 ÷ 建筑面积", 1000);
rule("perPersonEnergy", "人均综合能耗", "kgce/人", "基准年综合能耗 × 1,000 ÷ 用能人数",
  r => 1000 * fraction(r("baselineCoal"), r("occupants")), value => value.toFixed(2));
rule("benchmarkGasCoalFactorUsed", "对标用天然气折标煤系数", "kgce/m³",
  "采用项目核定系数。适用 DB41/T 1960.1—2020 且未核定时，采用附录 B 表 B.1 参考值 1.2143 kgce/m³",
  (r, _, text, hasInput) => hasInput("gasCoalFactor") || !isOfficeBenchmarkStandard(text("applicableBenchmark"))
    ? r("gasCoalFactor") : 1.2143);
const heatingDeductionItems = [
  { input: "heatingElectricityKwh", baseline: "baselineElectricity", factor: "electricityCoalFactorUsed",
    label: "应扣除的供暖专用电量", baselineLabel: "基准年用电量" },
  { input: "heatingGasM3", baseline: "gasM3", factor: "benchmarkGasCoalFactorUsed",
    label: "应扣除的供暖天然气量", baselineLabel: "基准年用气量" },
] as const;
rule("heatingDeductionCoal", "应扣除供暖用能折标煤量", "tce",
  "（应扣供暖天然气量 × 同口径天然气折标煤系数＋应扣供暖专用电量 × 同口径电力折标煤系数）÷ 1,000。附录 B 表 B.1 的参考系数分别为 1.2143 kgce/m³ 和 0.1229 kgce/kWh。两项均未填时可沿用已核定的历史扣除总量", (r, _, __, hasInput) => {
    if (!heatingDeductionItems.some(item => hasInput(item.input)) && hasInput("heatingSupplementCoal")) return r("heatingSupplementCoal");
    let sum = 0;
    for (const { input, baseline, factor, label, baselineLabel } of heatingDeductionItems) {
      const available = r(baseline);
      const quantity = available === 0 && !hasInput(input) ? 0 : r(input);
      if (quantity > available) {
        return { issue: { message: `${label}不能超过${baselineLabel}，请核对计量边界。`, fields: [input] } };
      }
      if (quantity === 0) continue;
      sum += Number.isFinite(available) && Number.isFinite(quantity) ? quantity * r(factor) / 1000 : NaN;
    }
    return sum;
  });
rule("noHeatEnergyIntensity", "单位面积非供暖能耗", "kgce/㎡",
  "（基准用电、用气折标煤合计－其中应扣供暖折标煤量）× 1,000 ÷ 同口径建筑面积。单列市政供热和车辆燃料不计入", r => {
    const total = r("baselineElectricityCoal") + converted(r, "gasM3", "benchmarkGasCoalFactorUsed");
    const deduction = atMost(r("heatingDeductionCoal"), total);
    return 1000 * fraction(total - deduction, r("buildingArea"));
}, value => value.toFixed(3));
rule("benchmarkTimeCorrectionFactor", "使用时间修正系数", "", "DB41/T 1960.1—2020 第5.6条：0.3＋0.7 × 2,500 ÷ 实际年使用时间（h）", (r, _, text) =>
  isOfficeBenchmarkStandard(text("applicableBenchmark")) ? .3 + .7 * fraction(2500, r("benchmarkAnnualUseHours")) : NaN);
rule("benchmarkDensityCorrectionFactor", "人员密度修正系数", "", "DB41/T 1960.1—2020 第5.6条：0.7＋0.3 × 实际人均建筑面积 ÷ 30", (r, _, text) => {
  if (!isOfficeBenchmarkStandard(text("applicableBenchmark"))) return NaN;
  const area = r("buildingArea");
  return area > 0 ? .7 + .3 * fraction(area, r("occupants")) / 30 : NaN;
}, value => value.toFixed(3));
rule("correctedEnergyIntensity", "修正后单位面积非供暖能耗", "kgce/㎡",
  "扣除供暖用能后的单位面积非供暖能耗 ×〔项目核定的综合修正系数，或第5.6条使用时间修正系数 × 人员密度修正系数〕", (r, _, text, hasInput) => {
    const current = r("noHeatEnergyIntensity");
    const factor = hasInput("areaCorrectionFactor") || !isOfficeBenchmarkStandard(text("applicableBenchmark"))
      ? r("areaCorrectionFactor") : r("benchmarkTimeCorrectionFactor") * r("benchmarkDensityCorrectionFactor");
    return factor > 0 ? current * factor : NaN;
  }, value => value.toFixed(3));
rule("benchmarkAreaCurrent", "用于对标的单位面积非供暖能耗", "kgce/㎡", "采用修正时使用修正值，未采用修正时使用现状值", (r, _, text, hasInput) => {
  const applyCorrection = hasInput("areaCorrectionFactor") || isOfficeBenchmarkStandard(text("applicableBenchmark"))
    && (hasInput("correctionClause") || hasInput("benchmarkAnnualUseHours"));
  return r(applyCorrection ? "correctedEnergyIntensity" : "noHeatEnergyIntensity");
}, value => value.toFixed(3));
for (const [table, metric, label, unit, current] of [
  [9, "area", "单位建筑面积非供暖能耗", "kgce/㎡", "benchmarkAreaCurrent"],
  [10, "person", "人均综合能耗", "kgce/人", "perPersonEnergy"],
] as const) {
  for (const [index, [suffix, threshold]] of [["Limit", "约束值"], ["Reference", "基准值"], ["Target", "引导值"]].entries()) {
    const id = `benchmark${table}${suffix}`;
    rule(id, `${label}${threshold}`, unit, "按适用标准、气候区域、供暖类型与建筑规模匹配定额；其他标准使用项目核定值", (r, _, t) => {
      const matched = officeBenchmark(metric, t("applicableBenchmark"), t("climate"), t("heatClass"), t("facilitySize"));
      return matched?.[index] ?? r(id + "Confirmed");
    });
    officeField(id + "Confirmed", `其他适用标准的${label}${threshold}`, unit);
  }
  rule(`benchmark${table}Outcome`, `${label}对标结论`, "", "依次与引导值、基准值及约束值比较", r => {
    const constraint = r(`benchmark${table}Limit`), baseline = r(`benchmark${table}Reference`);
    const target = r(`benchmark${table}Target`), value = r(current);
    if (![constraint, baseline, target, value].every(Number.isFinite) || target > baseline || baseline > constraint) return NaN;
    if (value <= target) return 1;
    if (value <= baseline) return 2;
    return value <= constraint ? 3 : 4;
  }, value => ["", "达到引导值", "达到基准值", "达到约束值", "高于约束值"][value]);
}
rule("baselineCarbon", "基准年碳排放", "tCO₂", "Σ 能源用量 × 对应碳排放因子 ÷ 1,000", r => converted(r, "baselineElectricity", "electricityCarbonFactor") + converted(r, "baselineHeat", "heatCarbonFactor") + converted(r, "gasM3", "gasCarbonFactor") + converted(r, "baselineGasoline", "gasolineCarbonFactor"));
ratio("carbonIntensity", "单位建筑面积碳排放", "kgCO₂/㎡", "baselineCarbon", "buildingArea", "基准年碳排放 × 1,000 ÷ 建筑面积", 1000);

rule("contractAdjustedFee", "按合同系数调整的能源托管费", "元", "基准能源费用 ×（1＋调整系数）", r => {
  const adjustment = 1 + r("serviceAdjustmentPct") / 100;
  return adjustment >= 0 ? r("serviceBaseEnergyCost") * adjustment : NaN;
});
scaled("serviceAnnualStaffCost", "托管范围内人员工资及福利", "元", "salaryAverage", 1, "三个统计年度的水电班组工资及福利合计 ÷ 3");
ratio("serviceStaffCostPerPerson", "托管运维人均工资及福利", "元/人·年", "serviceAnnualStaffCost", "serviceStaff", "水电班组年均工资福利 ÷ 托管运维人数");
rule("serviceHeatCostUsed", "纳入托管的供暖费", "元", "按合同范围计入确认热费；未纳入时为零", (r, _, text, hasInput) => {
  const included = text("serviceHeatIncluded");
  if (included === "否") return 0;
  if (hasInput("serviceHeatCost")) return r("serviceHeatCost");
  if (included === "是") return r("basisHeatCostWan");
  const scope = text("serviceEnergyScope");
  if (!scope) return r("serviceHeatCost");
  const excludeHeat = /(?:不含|不包括|不计入|不纳入|排除)[^，。；、]{0,8}(?:热|暖)/u.test(scope);
  return /[热暖]/u.test(scope) && !excludeHeat ? r("basisHeatCostWan") : 0;
}, value => value === 0 ? "—" : value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
rule("serviceSubtotal", "托管基础费用小计", "元", "三年平均电费＋平均水费＋纳入托管的热费＋人员费＋维修费", r => r("historyElectricityCostAverage") + r("historyWaterCostAverage") + r("serviceHeatCostUsed") + r("serviceAnnualStaffCost") + r("repairAverage"));
rule("serviceRiskCost", "风险与管理费", "元", "托管基础费用小计 × 风险与管理费率", r => r("serviceSubtotal") * pct(r("serviceRiskPct")));
rule("serviceWaterElectricityAverage", "电费及自来水费年均合计", "元", "三年平均年电费＋三年平均年水费",
  r => r("historyElectricityCostAverage") + r("historyWaterCostAverage"));
rule("serviceWaterElectricityFee", "计取的年度电费及自来水费", "元", "电费及自来水费年均合计四舍五入至百元",
  r => Math.round(r("serviceWaterElectricityAverage") / 100) * 100);
rule("serviceFee", "年度托管费", "元", "计取的年电费及自来水费＋水电班组年均工资福利＋水电年均维修费用",
  r => r("serviceWaterElectricityFee") + r("serviceAnnualStaffCost") + r("repairAverage"));
rule("serviceWaterElectricityFeeWan", "计取的年度电费及自来水费", "万元", "电费及自来水费年均合计（元）÷ 10,000，四舍五入至小数点后两位",
  r => r("serviceWaterElectricityFee") / 10000, value => value.toFixed(2));
scaled("servicePayrollWan", "水电班组年均工资福利", "万元", "serviceAnnualStaffCost", 0.0001, "三年平均工资及福利（元）÷ 10,000");
scaled("serviceRepairWan", "水电年均维修费用", "万元", "repairAverage", 0.0001, "最近两年平均维修费用（元）÷ 10,000");
scaled("serviceFeeWan", "年度托管费", "万元", "serviceFee", 0.0001, "计取的年电费及自来水费、年均工资福利、年均维修费用之和（元）÷ 10,000");
const serviceLineIds = ["historyElectricityCostAverage", "historyWaterCostAverage", "serviceHeatCostUsed", "serviceAnnualStaffCost", "repairAverage", "serviceRiskCost"];
for (const [index, id] of serviceLineIds.entries()) ratio(`serviceLine${index + 1}Pct`, `${officeFields.get(id)?.label}占年度托管费比例`, "%", id, "serviceFee", "分项费用 ÷ 年度托管费 × 100%", 100);
for (const [id, label, amountId] of [
  ["serviceElectricityWaterSharePct", "电费及自来水费占比", "serviceWaterElectricityFee"],
  ["servicePayrollSharePct", "人员工资及福利占比", "serviceAnnualStaffCost"],
  ["serviceRepairSharePct", "维修费用占比", "repairAverage"],
  ["serviceFeeSharePct", "年度托管费合计占比", "serviceFee"],
] as const) partShare(id, label, amountId, "serviceFee", "该项计取金额 ÷ 年度托管费 × 100%");
partShare("companyShareCalculatedPct", "按投资占比推算的服务方分享比例", "companyInvestment", "totalInvestment", "节能服务公司投资额 ÷ 项目总投资 × 100%");
rule("ownerSharePct", "合同业主方效益分享比例", "%", "100% − 合同约定服务方分享比例", r => (1 - pct(r("companySharePct"))) * 100);
rule("serviceCompanyBenefit", "节能服务公司收益", "元", "可分享节能效益 × 合同约定服务方分享比例", r => r("sharedBenefit") * pct(r("companySharePct")));
rule("ownerBenefit", "用能单位节能收益", "元", "可分享节能效益 ×（1 − 合同约定服务方分享比例）", r => r("sharedBenefit") * (1 - pct(r("companySharePct"))));

rule("lamp5CountUsed", "新增灯具类别改造数量", "盏/支", "勾选该灯具类别或填报参数时计入数量", (r, s, text) => {
  const count = s("lamp5Count");
  if (Number.isFinite(count)) return count;
  if (["Name", "Count", "BeforeW", "AfterW", "UnitCost", "Hours"].some(suffix => text(`lamp5${suffix}`))) return r("lamp5Count");
  return 0;
});
const lampCountField = (id: string) => id === "lamp5" ? "lamp5CountUsed" : `${id}Count`;
for (const [index, name] of lightingRows.entries()) {
  const prefix = lampIds[index];
  amount(`${prefix}Cost`, `${name}设备投资`, "元", lampCountField(prefix), `${prefix}UnitCost`, "改造数量 × 含税单价");
}
rule("lightingRetrofitCount", "拟改造灯具数量", "盏/支", "Σ 各类灯具改造数量", r => sum(lampIds.map(id => r(lampCountField(id)))));
rule("lightingEquipmentCost", "灯具设备投资合计", "元", "Σ 各类灯具设备投资", r =>
  sum(lampIds.map(id => r(`${id}Cost`))));
scaled("lightingEquipmentCostWan", "灯具设备投资合计", "元", "lightingEquipmentCost", 1, "按元计列");
rule("lightingInstallationUnitCostUsed", "照明单盏安装及配套费用", "元/盏",
  `取填报的单盏安装及配套费用，默认 ${defaultLightingInstallationUnitCost} 元/盏（支）`,
  (r, _, __, hasInput) => inputOrDefault(r, hasInput, "lightingInstallationUnitCost", defaultLightingInstallationUnitCost));
amount("lightingInstallationCostUsed", "照明安装及配套费用合计", "元", "lightingRetrofitCount", "lightingInstallationUnitCostUsed",
  `灯具改造数量合计 × 单盏安装及配套费用（默认 ${defaultLightingInstallationUnitCost} 元/盏（支））`);
rule("lightingInvestmentUsed", "照明改造投资", "元",
  `Σ（各类灯具改造数量 × 含税单价）＋改造数量合计 × 单盏安装及配套费用（默认 ${defaultLightingInstallationUnitCost} 元/盏（支））`, (r, _, __, hasInput) =>
  !usesBudgetInvestmentEstimate("lightingInvestment", hasInput) && hasInput("lightingInvestment")
    ? r("lightingInvestment") : r("lightingEquipmentCost") + r("lightingInstallationCostUsed"));
for (const [id, label, suffix] of [["lightingBeforeKw", "纳入改造灯具总输入功率", "BeforeW"], ["lightingAfterKw", "改造后灯具总输入功率", "AfterW"]] as const) {
  rule(id, label, "kW", "Σ（单灯功率 × 数量）÷ 1,000", r => sum(lampIds.map(lamp => {
    const count = r(lampCountField(lamp));
    return count === 0 ? 0 : count * r(`${lamp}${suffix}`);
  })) / 1000);
}
rule("lightingDeltaKw", "照明减少输入功率", "kW", "改造范围原总功率 − 改造后总功率", r => r("lightingBeforeKw") - r("lightingAfterKw"));
partShare("lightingLegacyPct", "低效在役灯具占比", "lightingLegacyCount", "lightingCount", "低效灯具数量 ÷ 现有灯具总数 × 100%");
function fullLightingRetrofit(read: NumberReader) {
  const existing = read("lightingCount");
  return existing > 0 && read("lightingRetrofitCount") === existing;
}
rule("lightingRetrofitElectricityKwh", "改造范围照明基准用电量", "kWh",
  "优先采用改造回路基准用电量；全量改造时引用全范围基准照明用电量；其他情况下按原总输入功率占比分摊估算",
  (r, _, __, hasInput) => {
    if (hasInput("lightingRetrofitBaselineKwh")) return r("lightingRetrofitBaselineKwh");
    if (fullLightingRetrofit(r)) return r("lightingKwh");
    if (hasInput("lightingOldRatedKw") && hasInput("lightingKwh")) {
      const hours = validAnnualHours(fraction(r("lightingKwh"), r("lightingOldRatedKw")));
      return r("lightingBeforeKw") * hours;
    }
    return r("lightingRetrofitBaselineKwh");
  });
rule("lightingEquivalentHoursFromBaseline", "按基准照明用电推算的年等效运行时长", "h", "同一改造范围内照明基准用电量 ÷ 原总输入功率",
  (r, _, __, ___, hasConfirmedInput) => {
    let field = "lightingRetrofitBaselineKwh";
    if (!hasConfirmedInput(field)) {
      if (!hasConfirmedInput("lightingKwh") || !hasConfirmedInput("lightingCount") || !fullLightingRetrofit(r)) return NaN;
      field = "lightingKwh";
    }
    return validAnnualHours(fraction(r(field), r("lightingBeforeKw")));
  });
rule("lightingEquivalentHours", "照明年等效运行时长", "h", "项目确认的等效时长；或改造范围照明基准用电量（可按原功率占比分摊估算）÷ 原总输入功率", (r, _, __, hasInput) =>
  hasInput("lightingHours") ? r("lightingHours") : validAnnualHours(fraction(r("lightingRetrofitElectricityKwh"), r("lightingBeforeKw"))));
rule("lightingSavingKwh", "照明年节电量", "kWh", "Σ（单灯输入功率差（W）× 数量 × 对应年等效运行小时）÷ 1,000", (r, _, __, hasInput) =>
  sum(lampIds.map(id => {
    const count = r(lampCountField(id));
    if (count === 0) return 0;
    const watts = r(`${id}BeforeW`) - r(`${id}AfterW`);
    if (watts === 0) return 0;
    const hours = hasInput(`${id}Hours`) ? r(`${id}Hours`) : r("lightingEquivalentHours");
    return watts * count * hours / 1000;
  })));
scaled("lightingSavingWan", "照明年节电量", "万kWh", "lightingSavingKwh", .0001, "照明年节电量（kWh）÷ 10,000");
rule("lightingSavingCoal", "照明年节约标煤量", "tce", "照明年节电量 × 电力折标煤系数 ÷ 1,000", r => coalElectricity(r, "lightingSavingKwh"));
rule("lightingSavingCarbon", "照明年减碳量", "tCO₂", "照明年节电量 × 电网排放因子 ÷ 1,000", r => converted(r, "lightingSavingKwh", "electricityCarbonFactor"));
amount("lightingSavingCost", "照明年节约电费", "元", "lightingSavingKwh", "basisElectricityPrice", "年节电量 × 测算电价");

const hasSolarAnnualElectricity = (hasInput: InputPresence) => hasInput("solarAnnualElectricityKwh") || hasSolarBills(hasInput);
const pvHours = (r: NumberReader, hasInput: InputPresence) => inputOrDefault(r, hasInput, "solarEquivalentHours", officePvDefaults.equivalentHours);
const pvSelfUse = (r: NumberReader, hasInput: InputPresence) => pct(inputOrDefault(r, hasInput, "solarSelfUsePct", officePvDefaults.selfUsePct));
const pvPanelPower = (r: NumberReader, hasInput: InputPresence) => inputOrDefault(r, hasInput, "solarPanelWp", officePvDefaults.panelWp);
const hasPvCapacityBreakdown = (hasInput: InputPresence) => officePvPlacements.some(site => hasInput(site.capacityField));
const selectedPvMount = (text: (field: string) => string, hasInput: InputPresence) => {
  if (hasInput("solarMountType")) return pvMountType(text("solarMountType"));
  const proposal = ["solarMeasureName", "solarRoofSetup"].filter(hasInput).map(text).join(" ");
  return pvMountType("", proposal, hasInput("_solarProjectMeasure") ? text("_solarProjectMeasure") : "");
};
const pendingPvPlacement = { issue: {
  message: "请选择单一铺设位置，或按屋顶、地面、建筑墙面分别填写装机容量。",
  fields: ["solarMountType", ...officePvPlacements.map(site => site.capacityField)],
} };
rule("solarAnnualElectricityUsedKwh", "光伏测算年均用电量", "kWh", "取填写的年均用电量，未填写时取前三个统计年度的年用电量平均值",
  (r, _, __, hasInput) => hasInput("solarAnnualElectricityKwh") || !hasSolarBills(hasInput)
    ? r("solarAnnualElectricityKwh") : r("historyElectricityKwhAverage"));
rule("solarCapacityKw", "光伏装机容量", "kWp",
  "分方式填报时取各方式装机容量之和；自动估算时按年均用电量 × 白天用电占比 × 目标白天用电覆盖率 ÷（年等效满发小时 × 光伏自用率）",
  (r, _, __, hasInput) => {
    if (hasPvCapacityBreakdown(hasInput)) {
      return sum(officePvPlacements.map(({ capacityField }) => inputOrDefault(r, hasInput, capacityField)));
    }
    const annualElectricity = r("solarAnnualElectricityUsedKwh");
    const daytimeShare = pct(inputOrDefault(r, hasInput, "solarDaytimeLoadPct", officePvDefaults.daytimeLoadPct));
    const coverage = pct(inputOrDefault(r, hasInput, "solarTargetDaytimeCoveragePct", officePvDefaults.targetDaytimeCoveragePct));
    const hours = pvHours(r, hasInput);
    const selfUse = pvSelfUse(r, hasInput);
    if (hours === 0 || selfUse === 0) return { issue: {
      message: "年等效满发小时和光伏自用率均须大于 0，才能推算装机容量。",
      fields: ["solarEquivalentHours", "solarSelfUsePct"],
    } };
    return fraction(annualElectricity * daytimeShare * coverage, hours * selfUse);
  });
rule("solarPanelCount", "光伏组件数量", "块",
  `装机容量（kWp）× 1,000 ÷ 单块组件额定功率（默认 ${officePvDefaults.panelWp} Wp），分方式向上取整后相加`,
  (r, _, __, hasInput) => {
    const power = pvPanelPower(r, hasInput);
    if (!hasPvCapacityBreakdown(hasInput)) return pvPanelCount(r("solarCapacityKw"), power);
    return sum(officePvPlacements.map(site => pvPanelCount(r(`solar${site.suffix}CapacityUsedKw`), power)));
  });
for (const site of officePvPlacements) {
  const capacity = `solar${site.suffix}CapacityUsedKw`;
  const price = `solar${site.suffix}UnitCostUsed`;
  rule(capacity, `${site.name}光伏计列装机容量`, "kWp", "采用分方式填报的容量；自动估算时全部容量归入选中的一种铺设方式",
    (r, _, t, hasInput) => {
      if (hasPvCapacityBreakdown(hasInput)) return inputOrDefault(r, hasInput, site.capacityField);
      const mount = selectedPvMount(t, hasInput);
      if (!mount) return pendingPvPlacement;
      return mount === site.name ? r("solarCapacityKw") : 0;
    });
  rule(price, `${site.name}光伏计列综合单价`, "元/Wp",
    site.defaultPrice === undefined ? "采用该方式核定的综合单价" : `优先取分方式填写的综合单价；自动单一方式估算可取 ${site.defaultPrice} 元/Wp`,
    (r, _, t, hasInput) => {
      if (hasPvCapacityBreakdown(hasInput)) return r(capacity) === 0 ? 0 : r(site.priceField);
      const mount = selectedPvMount(t, hasInput);
      if (!mount) return pendingPvPlacement;
      if (mount !== site.name) return 0;
      return site.defaultPrice === undefined ? r(site.priceField) : inputOrDefault(r, hasInput, site.priceField, site.defaultPrice);
    });
  rule(`solar${site.suffix}Investment`, `${site.name}光伏投资`, "元", `${site.name}装机容量（kWp）× 1,000 × 该方式综合单价（元/Wp）`, r => {
    const size = r(capacity);
    if (size === 0) return 0;
    const cents = size * 100_000 * r(price);
    return Math.round(cents + cents * Number.EPSILON) / 100;
  });
}
rule("solarMountTypeUsed", "测算采用的光伏铺设位置", "", "按分方式填报容量确定，未分项时采用选定位置或方案描述",
  (r, _, t, hasInput) => {
    if (hasPvCapacityBreakdown(hasInput)) {
      if (!Number.isFinite(r("solarCapacityKw"))) return NaN;
      const names = officePvPlacements.filter(site => r(`solar${site.suffix}CapacityUsedKw`) > 0).map(site => site.name);
      return { displayValue: names.join("、") || "不配置" };
    }
    const mount = selectedPvMount(t, hasInput);
    return mount ? { displayValue: mount } : pendingPvPlacement;
  });
rule("solarComprehensiveUnitCost", "光伏综合单价", "元/Wp", "采用单一方式的单价；组合方式按各方式装机容量加权",
  (r, _, t, hasInput) => {
    if (hasPvCapacityBreakdown(hasInput)) {
      const capacity = r("solarCapacityKw");
      return capacity === 0 ? 0 : fraction(r("solarInvestmentEstimate"), capacity * 1_000);
    }
    const site = officePvPlacements.find(site => site.name === selectedPvMount(t, hasInput));
    return site ? r(`solar${site.suffix}UnitCostUsed`) : pendingPvPlacement;
  });
rule("solarInvestmentEstimate", "光伏投资估算", "元", "屋顶光伏投资＋地面光伏投资＋建筑墙面光伏投资", r => {
  if (r("solarCapacityKw") === 0) return 0;
  return sum(officePvPlacements.map(site => r(`solar${site.suffix}Investment`)));
});
scaled("solarInvestmentEstimateWan", "光伏投资估算", "万元", "solarInvestmentEstimate", .0001, "光伏投资估算（元）÷ 10,000");
rule("solarInvestmentUsed", "光伏投资", "元", "求和各铺设方式投资；既有项目仅填核定总额时直接引用",
  (r, s, _, hasInput) => {
    if (hasPvCapacityBreakdown(hasInput)) return r("solarInvestmentEstimate");
    if (!hasSolarAnnualElectricity(hasInput) &&
      (s("solarPanelCount") === 0 || (!hasInput("solarPanelCount") && s("solarCapacityKw") === 0))) return 0;
    if (!usesSolarInvestmentEstimate(hasInput) && hasInput("solarInvestment")) return r("solarInvestment");
    return r("solarInvestmentEstimate");
  });
rule("solarInvestmentUsedWan", "光伏投资合计", "万元", "光伏投资合计（元）÷ 10,000",
  r => r("solarInvestmentUsed") / 10_000, value => value.toLocaleString("zh-CN", { maximumFractionDigits: 6 }));
rule("solarDcCapacity", "组件直流标称容量合计", "kWp", "组件数量 × 单块组件标称功率（Wp）÷ 1,000", (r, s, _, hasInput) =>
  pvDcCapacityKw(!hasPvCapacityBreakdown(hasInput) && !hasSolarAnnualElectricity(hasInput) && hasInput("solarPanelCount") ? s("solarPanelCount") : r("solarPanelCount"),
    pvPanelPower(r, hasInput)));
rule("solarGenerationCapacity", "光伏发电测算容量", "kWp", "采用分方式容量合计或按年均用电量估算的容量，保留历史工程配置", (r, s, _, hasInput) => {
  if (hasPvCapacityBreakdown(hasInput) || hasSolarAnnualElectricity(hasInput)) return r("solarCapacityKw");
  if (hasInput("solarPanelCount")) return r("solarDcCapacity");
  return hasInput("solarCapacityKw") ? s("solarCapacityKw") : r("solarCapacityKw");
});
rule("solarAcCapacity", "逆变器交流额定容量合计", "kW", "逆变器数量 × 单台逆变器交流额定功率", r =>
  pvAcCapacityKw(r("solarInverterCount"), r("solarInverterKw")));
rule("solarMaxDcAcRatio", "标准推荐直交流容配比上限", "", "GB 50797—2012（2024年版）第6.1.4条，按无储能时的年水平面辐照量确定", (r, _, t) =>
  pvRecommendedMaxRatio(r("solarHorizontalIrradiation"), t("solarStorageMode")));
rule("solarDcAcRatio", "实际配置直交流容配比", "", "组件直流标称容量 ÷ 逆变器交流额定容量", r =>
  pvDcAcRatio(r("solarDcCapacity"), r("solarAcCapacity")));
rule("solarDcAcRatioCheck", "容配比校核结论", "", "与标准推荐上限比较；有储能时按耦合方式另行比较确定", (r, _, t) => {
  const result = pvDcAcRatioConclusion(r("solarDcAcRatio"), r("solarMaxDcAcRatio"), t("solarStorageMode"));
  return result ? { displayValue: result } : NaN;
});
rule("solarMinAcCapacity", "按推荐容配比初估的交流容量下限", "kW", "拟用的直流装机容量 ÷ 推荐直交流容配比上限", r =>
  pvMinimumAcKw(r("solarGenerationCapacity"), r("solarMaxDcAcRatio")));
rule("solarMinInverterCount", "按推荐容配比初估的逆变器数量下限", "台", "交流容量下限 ÷ 单台逆变器交流额定功率，向上取整", r =>
  pvMinimumInverters(r("solarGenerationCapacity"), r("solarMaxDcAcRatio"), r("solarInverterKw")));
rule("solarGenerationKwh", "光伏年可发电量", "kWh", "装机容量 × 年等效利用小时数", (r, _, __, hasInput) => {
  const capacity = r("solarGenerationCapacity");
  return capacity === 0 ? 0 : capacity * pvHours(r, hasInput);
});
scaled("solarGenerationWan", "光伏年可发电量", "万kWh", "solarGenerationKwh", .0001, "可发电量（kWh）÷ 10,000");
rule("solarGenerationAnnualUsePct", "光伏可发电量占年均用电量比例", "%", "光伏年可发电量 ÷ 年均用电量 × 100%",
  r => fraction(r("solarGenerationKwh"), r("solarAnnualElectricityUsedKwh")) * 100, value => String(Math.round(value)));
rule("solarSummerMonthlyElectricityWan", "6—9月月均用电量", "万kWh", "6—9月用电量合计（kWh）÷ 4 ÷ 10,000", r =>
  average([6, 7, 8, 9].map(month => r(`electricityMonth${month}`))) / 10_000);
rule("solarSelfUseKwh", "光伏自用电量", "kWh", "预计年发电量 × 自用率", (r, _, __, hasInput) => {
  const generation = r("solarGenerationKwh");
  return generation === 0 ? 0 : generation * pvSelfUse(r, hasInput);
});
scaled("solarSelfUseWan", "光伏自用电量", "万kWh", "solarSelfUseKwh", .0001, "光伏年自用电量（kWh）÷ 10,000");
rule("solarCurtailedWan", "光伏限发电量", "万kWh", "光伏发电量 − 自用电量（全部自用、不外售方案）", r => r("solarGenerationWan") - r("solarSelfUseWan"));
rule("solarEligibleEnergyKwh", "纳入综合节能量的光伏自用电量", "kWh", "按项目适用统计规则决定是否纳入光伏自用电量", (r, _, text) => {
  const selfUse = r("solarSelfUseKwh");
  if (selfUse === 0) return 0;
  const eligible = text("solarCountsForEnergy");
  return eligible === "是" ? selfUse : eligible === "否" ? 0 : NaN;
});
rule("solarSavingCoal", "光伏年节约标煤量", "tce", "按适用统计口径纳入的自用电量 × 电力折标煤系数 ÷ 1,000", r => coalElectricity(r, "solarEligibleEnergyKwh"));
rule("solarSavingCarbon", "光伏年减碳量", "tCO₂", "自发自用电量 × 电网排放因子 ÷ 1,000", r => converted(r, "solarSelfUseKwh", "electricityCarbonFactor"));
amount("solarGenerationValue", "光伏年发电理论价值", "元", "solarGenerationKwh", "basisElectricityPrice", "预计年发电量 × 测算电价");
amount("solarRealizedValue", "光伏自用年减少电费", "元", "solarSelfUseKwh", "basisElectricityPrice", "自用电量 × 测算电价");
efficiency("solarEfficiency", "光伏发电系统效率", "%", "solarActualKwh", "solarTheoryKwh", "实际发电量 ÷ 理论发电量 × 100%");

amount("rainTotalVolume", "雨水回收公称总容积", "m³", "rainTotalUnits", "rainTankVolume", "配置总套数 × 每套公称容积");
rule("waterInvestmentUsed", "雨水回收投资", "元", "取核定的雨水回收投资总额",
  { field: "waterInvestment", label: "雨水回收投资总额" });
rule("rainInvestmentEstimateWan", "雨水回收投资", "", "投资总额（元）÷ 10,000",
  r => r("waterInvestmentUsed") / 10000, value => `${value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 6, useGrouping: false })} 万元`);
scaled("rainSavedWater", "雨水回收设计年节水量", "m³", "proposalTargetWaterSaving", 1, "基准年用水量 × 设计节水率");
scaled("rainWaterValue", "雨水回收预计年节约水费", "元", "rainDesignSavingCost", 1, "设计年节水量 × 测算水价");
scaled("rainWaterValueWan", "雨水回收年节约水费", "元", "rainWaterValue", 1, "按元计列");

rule("monitorInvestmentUsed", "能源监测平台投资", "元",
  "Σ（工程量 × 含税单价），按能源监测软件、边缘主机及 UPS、采集网关、新增照明回路电表、新增用水计量补点和通信线缆六项汇总。",
  (r, _, __, hasInput) => {
    if (!usesBudgetInvestmentEstimate("monitorInvestment", hasInput) && hasInput("monitorInvestment")) return r("monitorInvestment");
    return pricedWorks(r, monitorCostItems);
  });

rule("heatingSavedGj", "气候补偿年节热量", "GJ", "基准年供热量 × 设计目标节热率", r => {
  const rate = pct(r("heatingTargetPct"));
  return rate === 0 ? 0 : r("baselineHeat") * rate;
});
rule("heatingSavingCoal", "气候补偿年节约标煤量", "tce", "节热量 × 热力折标煤系数 ÷ 1,000", r => converted(r, "heatingSavedGj", "heatCoalFactor"));
rule("heatingSavingCarbon", "气候补偿年减碳量", "tCO₂", "节热量 × 供热碳排放因子 ÷ 1,000", r => converted(r, "heatingSavedGj", "heatCarbonFactor"));
for (const [id, source] of [["heatingForecastSavingCoal", "heatingSavingCoal"], ["heatingForecastSavingCarbon", "heatingSavingCarbon"]] as const) {
  const { label, unit, expression } = rules.get(source)!;
  rule(id, label, unit, expression, r => r(source), value => value.toFixed(2));
}
rule("heatingOnlyRetrofitGj", "气候补偿改造后预计供热量", "GJ", "基准年供热量 − 气候补偿年节热量",
  r => r("baselineHeat") - r("heatingSavedGj"));
rule("heatingMeasuredBaselineReview", "同计量边界实测供热基线", "GJ", "按基准年热量表或同口径计量台账核定",
  { field: "measuredBaselineHeatGj", label: "经核定的同口径基准年实测供热量" });
const heatingSupplyInputs = {
  outdoorTempC: "heatingOutdoorTempC",
  coldOutdoorTempC: "heatingColdOutdoorTempC",
  coldSupplyTempC: "heatingColdSupplyTempC",
  warmOutdoorTempC: "heatingWarmOutdoorTempC",
  warmSupplyTempC: "heatingWarmSupplyTempC",
} as const;
rule("heatingTargetSupplyTempC", "气候补偿目标供水温度", "℃", "在冷、暖端室外温度之间线性插值；超出区间时取对应端点供水设定值", r => {
  const temperatureCompensation = {
    outdoorTempC: r(heatingSupplyInputs.outdoorTempC),
    coldOutdoorTempC: r(heatingSupplyInputs.coldOutdoorTempC),
    coldSupplyTempC: r(heatingSupplyInputs.coldSupplyTempC),
    warmOutdoorTempC: r(heatingSupplyInputs.warmOutdoorTempC),
    warmSupplyTempC: r(heatingSupplyInputs.warmSupplyTempC),
  };
  if (Object.values(temperatureCompensation).some(value => !Number.isFinite(value))) return NaN;
  const parsed = heatingClimateCompensationSchema.safeParse({ tiers: [{ id: "proposal", temperatureCompensation }] });
  if (!parsed.success) return { issue: {
    message: parsed.error.issues.map(issue => issue.message).join(""), fields: Object.values(heatingSupplyInputs),
  } };
  return calculateHeatingClimateCompensation(parsed.data).tiers[0]?.targetSupplyTempC ?? NaN;
});
const heatingVerificationStatus = "heatingVerificationConditionsConfirmed";
const heatingVerificationReadings = ["heatingAdjustedBaselineHeatGj", "heatingReportingMeasuredHeatGj"] as const;
function heatingConditionsConfirmed(text: (field: string) => string, hasConfirmedInput: InputPresence) {
  return hasConfirmedInput(heatingVerificationStatus) && /^(?:是|已确认|true|yes)$/iu.test(text(heatingVerificationStatus).normalize("NFKC"));
}
rule("heatingVerifiedSavingGj", "气候补偿核定年节热量", "GJ", "同边界、同报告期工况修正后的实测基线热量 − 报告期热表实测用热量",
  (r, _, text, __, hasConfirmedInput) => {
    if (!heatingConditionsConfirmed(text, hasConfirmedInput)) return { issue: {
      message: "供热核验待核，请确认改造前后的计量边界和报告期工况。", fields: [heatingVerificationStatus],
    } };
    const adjustedBaselineHeatGj = r(heatingVerificationReadings[0]);
    const reportingMeasuredHeatGj = r(heatingVerificationReadings[1]);
    if (!(adjustedBaselineHeatGj >= 0) || !(reportingMeasuredHeatGj >= 0)) return NaN;
    const calculation = calculateHeatingClimateCompensation({ tiers: [{ id: "proposal",
      verification: { conditionsConfirmed: true, adjustedBaselineHeatGj, reportingMeasuredHeatGj },
    }] });
    return calculation.tiers[0]?.verification.annualHeatSavingGj ?? NaN;
  });
function heatingVerifiedSavingsIfProvided(read: NumberReader, text: (field: string) => string, hasConfirmedInput: InputPresence) {
  return heatingConditionsConfirmed(text, hasConfirmedInput) && heatingVerificationReadings.every(hasConfirmedInput)
    ? read("heatingVerifiedSavingGj") : NaN;
}
function heatSavingCost(read: NumberReader, text: (field: string) => string, hasInput: InputPresence, hasConfirmedInput: InputPresence,
  savedHeat: () => number, contractValue: string, verifiedHeat = false) {
  if (hasInput(contractValue)) {
    if (hasConfirmedInput(contractValue)) return read(contractValue);
    return { issue: { message: "默认值用于初步预算，请按合同填写已核定的可结算金额。", fields: [contractValue] } };
  }
  const heat = savedHeat();
  if (heat === 0 && !verifiedHeat) return 0;
  const billing = text("heatBillingMode");
  if (!hasConfirmedInput("heatBillingMode") || /待核|未知|未确认|未定/u.test(billing)) {
    return { issue: { message: "供热计费方式待核，请按供热合同确认计费方式。", fields: ["heatBillingMode"] } };
  }
  if (!/^(?:按)?(?:热量(?:计量)?|热计量|表计量|计量)(?:计费|收费|计价|结算)?$/u.test(billing)) return read(contractValue);
  if (hasInput("heatPrice") && !hasConfirmedInput("heatPrice")) return { issue: {
    message: "实际计量热价待核，请填供热合同或账单确认的热量单价。", fields: ["heatPrice"],
  } };
  return heat * read("heatPrice");
}
rule("heatingSavingCost", "气候补偿年节约热费", "元", "取合同核定的可结算收益。确认按热量计价时以核定节热量 × 实际计量热价计算；未完成核验且基线有实测依据时，可按预测节热量估算。",
  (r, _, t, hasInput, hasConfirmedInput) => {
    const verified = heatingVerifiedSavingsIfProvided(r, t, hasConfirmedInput);
    const hasVerifiedHeat = Number.isFinite(verified);
    return heatSavingCost(r, t, hasInput, hasConfirmedInput,
      () => hasVerifiedHeat ? verified : r("heatingTargetPct") === 0 ? 0 : r("proposalHeatingSavedGj"),
      "heatRealizableSavingWan", hasVerifiedHeat);
  });

rule("heatingBaseInvestment", "供暖气候补偿基础投资", "元",
  "主控柜、阀门、热量表、测点、控制线缆及分栋平衡调试的工程量分别乘含税基础单价，再加安装、局部保温及培训等未含配套费用。",
  r => pricedWorks(r, heatingCostItems) + r("heatingIntegrationCost"));
const heatingInvestmentMethod = "按明细估算时，汇总各项工程量乘含税单价的金额，再加配套费用。按总额计列时取核定的供暖改造投资。";
rule("heatingInvestmentUsed", "供暖气候补偿投资", "元", heatingInvestmentMethod,
  (r, _, text, hasInput) => {
    const basis = hasInput("heatingInvestmentBasis") ? text("heatingInvestmentBasis") : "";
    if (basis === "按总额计列") return r("heatingInvestment");
    // Isolate the historical M13 worksheet calculation. Neither the project
    // name nor a stale budget from an earlier draft may enable it on its own.
    if (basis === huixianHeatingWorkbookBasis) {
      if (!isHuixianOfficeProject(text("projectName"))) return { issue: {
        message: "仅辉县政府大院原表可用此方式。请核对项目名称，或改用按明细估算、按总额计列。",
        fields: ["projectName", "heatingInvestmentBasis"],
      } };
      const base = r("heatingBaseInvestment");
      const available = r("solarBudgetTotal") / (1 + pct(r("contingencyPct"))) - r("monitorInvestmentUsed");
      const allocated = fraction(available * base, base + r("heatingOtherMeasuresBaseCost"));
      return available >= 0 ? Math.round(allocated / 100) * 100 : NaN;
    }
    if (basis && basis !== "按明细估算") return { issue: {
      message: "请核对供暖改造投资计列方式，选择按明细估算或按总额计列。", fields: ["heatingInvestmentBasis"],
    } };
    if (!usesBudgetInvestmentEstimate("heatingInvestment", hasInput) && hasInput("heatingInvestment")) return r("heatingInvestment");
    return r("heatingBaseInvestment");
  });
scaled("heatingInvestmentUsedWan", "供热气候补偿改造投资", "万元", "heatingInvestmentUsed", .0001,
  heatingInvestmentMethod + "计列金额（元）÷ 10,000 换算为万元。");

rule("transformerInvestmentUsed", "变压器改造投资", "元", "取核定的变压器改造投资总额",
  { field: "transformerInvestment", label: "变压器改造投资总额" });

rule("transformerLoadCalculatedPct", "按计量推算的单台负载率", "%", "该台实际负载 ÷ 该台额定容量 × 100%", r => {
  const actual = r("transformerActualKva"), capacity = r("transformerCapacity");
  if (!Number.isFinite(actual) || !Number.isFinite(capacity)) return NaN;
  if (capacity > 0 && actual <= capacity) return actual / capacity * 100;
  const format = (value: number) => value.toLocaleString("zh-CN", { maximumFractionDigits: 6 });
  const reason = capacity === 0 ? "拟改造单台变压器的额定容量须大于 0 kVA。"
    : `填写的实际负载 ${format(actual)} kVA 超过拟改造单台的额定容量 ${format(capacity)} kVA。`;
  return { issue: {
    message: `${reason}请核对同一台设备的容量和实际负载，或填写经核定的实际负载率。`,
    fields: ["transformerActualKva", "transformerCapacity", "transformerLoadPct"],
  } };
});
rule("transformerLoadUsedPct", "单台损耗测算用等效负载率", "%", "取核定的单台负载率，或以该台实际负载除以该台额定容量折算。两项实测数据应一致。", (r, supplied, _, __, hasConfirmedInput) => {
  if (!hasConfirmedInput("transformerLoadPct")) return r("transformerLoadCalculatedPct");
  const rate = r("transformerLoadPct");
  if (hasConfirmedInput("transformerActualKva")) {
    const actual = supplied("transformerActualKva"), capacity = supplied("transformerCapacity");
    if (capacity > 0 && actual <= capacity && Math.abs(actual / capacity * 100 - rate) > 0.01) {
      return { issue: { message: "填写的单台负载率与该台实际负载÷额定容量不一致。请核对两项输入，或清空其中一项以自动换算。",
        fields: ["transformerActualKva", "transformerCapacity", "transformerLoadPct"] } };
    }
  }
  return rate;
});
const pendingTransformerLoad = { issue: {
  message: "当前负载为初算默认值，请填写实测负载或已核定的负载率。", fields: ["transformerActualKva", "transformerLoadPct"],
} };
rule("transformerVerifiedLoadPct", "汇总采用的核定单台负载率", "%", "取已核定的单台负载率，或将实测负载除以同一台变压器的额定容量", (r, _, __, hasInput, hasConfirmedInput, estimating) => {
  if (!estimating && !hasConfirmedInput("transformerLoadPct") && hasInput("transformerActualKva") && !hasConfirmedInput("transformerActualKva")) return pendingTransformerLoad;
  return r("transformerLoadUsedPct");
});
const invalidTransformerBoundary = { issue: { message: "请填写‘是’或‘否’，确认原变压器损耗是否纳入基准年购电量。", fields: ["transformerInBaseline"] } };
const pendingTransformerBoundary = { issue: { message: "请核对计费表位置和基准年电费清单，确认原变压器损耗是否计入购电基线。", fields: ["transformerInBaseline"] } };
rule("transformerBaselineBoundaryReview", "变压器购电计量边界核定结论", "", "对照计量位置及基准年购电记录，确认原变压器损耗是否计入", (r, supplied, text) => {
  if (supplied("transformerRetrofitCount") === 0) return notApplicable;
  const included = text("transformerInBaseline");
  if (included === "是") return { displayValue: "原损耗已计入" };
  if (included === "否") return { displayValue: "原损耗未计入" };
  if (included === "待核") return pendingTransformerBoundary;
  return included ? invalidTransformerBoundary : NaN;
});
efficiency("transformerEfficiency", "单台变压器实测效率", "%", "transformerOutputKw", "transformerInputKw", "同一台变压器同时段输出功率 ÷ 输入功率 × 100%");
efficiency("powerFactor", "单台变压器实测功率因数", "", "transformerActiveKw", "transformerApparentKva", "同一台变压器同时段有功功率 ÷ 视在功率", 1);
function transformerAnnualLoss(r: NumberReader, suffix: "Old" | "New", loadField: string) {
  const count = r("transformerRetrofitCount");
  if (count === 0) return 0;
  const load = pct(r(loadField));
  return (r(`transformer${suffix}IdleW`) + r(`transformer${suffix}LoadW`) * load ** 2) * r("transformerHours") * count / 1000;
}
for (const [id, label, suffix, loadField] of [
  ["transformerLossBefore", "原变压器年损耗电量", "Old", "transformerLoadUsedPct"],
  ["transformerLossAfter", "新变压器年损耗电量", "New", "transformerLoadUsedPct"],
  ["transformerRefLossBeforeKwh", "原变压器初算年损耗电量", "Old", "transformerRefLoadPct"],
  ["transformerRefLossAfterKwh", "新变压器初算年损耗电量", "New", "transformerRefLoadPct"],
] as const) {
  rule(id, label, "kWh", "（单台空载损耗＋单台额定负载损耗×该台负载率²）×单台年带电时间×同型号同工况更换台数÷1,000", r => transformerAnnualLoss(r, suffix, loadField));
}
rule("transformerRefSavingKwh", "变压器按底稿参考负载率初算的年节电量", "kWh", "原初算年损耗量－新初算年损耗量",
  r => r("transformerRefLossBeforeKwh") - r("transformerRefLossAfterKwh"));
rule("transformerRefSavingCoal", "按参考负载率复算的年节约标准煤量", "tce", "复算年节电量 × 电力折标煤系数 ÷ 1,000",
  r => coalElectricity(r, "transformerRefSavingKwh"));
rule("transformerRefSavingCarbon", "按参考负载率复算的年减碳量", "tCO₂", "复算年节电量 × 电网排放因子 ÷ 1,000",
  r => converted(r, "transformerRefSavingKwh", "electricityCarbonFactor"));
rule("transformerAuditTotalSavingKwh", "按审计参数折算的改造年节电量", "kWh", "审计报告载明单台年节电量 × 同型号同工况更换台数", r => {
  const count = r("transformerRetrofitCount");
  return count === 0 ? 0 : r("transformerAuditSavingKwh") * count;
});
rule("transformerAuditSavingDeltaKwh", "能源审计报告与本次初算的节电量差额", "kWh", "按审计参数折算的改造年节电量－本次初算年节电量",
  r => r("transformerAuditTotalSavingKwh") - r("transformerRefSavingKwh"));
for (const [id, source] of [["transformerRouteLossBeforeKwh", "transformerRefLossBeforeKwh"],
  ["transformerRouteLossAfterKwh", "transformerRefLossAfterKwh"], ["transformerRouteSavingKwh", "transformerRefSavingKwh"]] as const) {
  const { label, unit, expression } = rules.get(source)!;
  rule(id, label, unit, expression, r => r(source), value => value.toFixed(0));
}
for (const [id, label, suffix, includeLoad, expression] of [
  ["transformerRefIdleSavingKwh", "空载损耗下降贡献", "Idle", false, "（原空载损耗 − 新空载损耗）× 年带电时间 × 更换数量 ÷ 1,000"],
  ["transformerRefLoadSavingKwh", "负载损耗下降贡献", "Load", true, "（原额定负载损耗 − 新额定负载损耗）× 参考负载率² × 年带电时间 × 更换数量 ÷ 1,000"],
] as const) {
  rule(id, label, "kWh", expression, r => {
    const count = r("transformerRetrofitCount");
    if (count === 0) return 0;
    const adjustment = includeLoad ? pct(r("transformerRefLoadPct")) ** 2 : 1;
    return (r(`transformerOld${suffix}W`) - r(`transformerNew${suffix}W`)) * adjustment * r("transformerHours") * count / 1000;
  }, value => value.toFixed(0));
}
rule("transformerAuditSavingCost", "按审计节电量初估的年节约电费", "元", "审计报告载明节电量 × 本节综合到户电价",
  r => r("transformerAuditTotalSavingKwh") * r("transformerAuditElectricityPrice"), value => value.toFixed(0));
rule("transformerAuditSavingCostDisplayWan", "按审计节电量初估的年节约电费", "万元", "审计口径年节约电费（元）÷ 10,000",
  r => r("transformerAuditSavingCost") / 10_000, value => value.toFixed(2));
rule("transformerAuditSavingCoal", "按审计节电量初估的年节约标准煤", "tce", "审计报告载明节电量 × 电力折标煤系数 ÷ 1,000",
  r => coalElectricity(r, "transformerAuditTotalSavingKwh"), value => value.toFixed(2));
rule("transformerAuditSavingCarbon", "按审计节电量初估的年减排二氧化碳", "tCO₂", "审计报告载明节电量 × 电网排放因子 ÷ 1,000",
  r => converted(r, "transformerAuditTotalSavingKwh", "electricityCarbonFactor"), value => value.toFixed(2));
rule("transformerSavingKwh", "变压器年节电量", "kWh", "原损耗电量 − 新损耗电量", r => r("transformerLossBefore") - r("transformerLossAfter"));
scaled("transformerLossBeforeWan", "原变压器年损耗电量", "万kWh", "transformerLossBefore", .0001, "原年损耗电量（kWh）÷ 10,000");
scaled("transformerLossAfterWan", "新变压器年损耗电量", "万kWh", "transformerLossAfter", .0001, "新年损耗电量（kWh）÷ 10,000");
scaled("transformerSavingWan", "变压器年节电量", "万kWh", "transformerSavingKwh", .0001, "变压器年节电量（kWh）÷ 10,000");
rule("transformerSavingCoal", "变压器年节约标煤量", "tce", "年节电量 × 电力折标煤系数 ÷ 1,000", r => coalElectricity(r, "transformerSavingKwh"));
rule("transformerSavingCarbon", "变压器年减碳量", "tCO₂", "年节电量 × 电网排放因子 ÷ 1,000", r => converted(r, "transformerSavingKwh", "electricityCarbonFactor"));
rule("transformerBasisSavingKwh", "纳入基准范围的变压器年节电量", "kWh", "原损耗计入基准购电量时，取核定负载下的改造前后年损耗差。计量边界明确排除时计为 0。", (r, supplied, text, _hasInput, _confirmed, estimating) => {
  if (supplied("transformerRetrofitCount") === 0) return 0;
  const included = text("transformerInBaseline");
  if (included === "否") return 0;
  if (included === "待核") return estimating && supplied("transformerRetrofitCount") > 0 ? 0 : pendingTransformerBoundary;
  const savings = transformerAnnualLoss(r, "Old", "transformerVerifiedLoadPct") - transformerAnnualLoss(r, "New", "transformerVerifiedLoadPct");
  if (included && included !== "是") return invalidTransformerBoundary;
  return included === "是" ? savings : NaN;
});
scaled("transformerBasisSavingWan", "变压器年减少购电量", "万kWh", "transformerBasisSavingKwh", .0001, "纳入基准范围的变压器年节电量（kWh）÷ 10,000");
rule("transformerBasisSavingCoal", "基准范围内的变压器节约标煤量", "tce", "纳入基准范围的节电量 × 电力折标煤系数 ÷ 1,000", r => coalElectricity(r, "transformerBasisSavingKwh"));
rule("transformerBasisSavingCarbon", "基准范围内的变压器减碳量", "tCO₂", "纳入基准范围的节电量 × 电网排放因子 ÷ 1,000", r => converted(r, "transformerBasisSavingKwh", "electricityCarbonFactor"));
amount("transformerSavingCost", "变压器年节约电费", "元", "transformerBasisSavingKwh", "basisElectricityPrice", "纳入基准范围的年节电量 × 测算电价");
scaled("transformerSavingCostWan", "变压器年节约电费", "元", "transformerSavingCost", 1, "按元计列");

rule("annualElectricitySaving", "年外购电量减少量", "kWh", "照明节电＋光伏自用＋已纳入基线的变压器节电＋去重后其他措施节电，校验不超过外购电基准", (r, _, __, hasInput) => {
  const total = r("lightingSavingKwh") + r("solarSelfUseKwh") + r("transformerBasisSavingKwh") + inputOrDefault(r, hasInput, "otherSavingsElectricityKwh");
  return atMost(total, r("baselineElectricity"));
});
scaled("annualElectricitySavingWan", "年外购电量减少量", "万kWh", "annualElectricitySaving", .0001, "年外购电量减少量（kWh）÷ 10,000");
rule("lightingSolarSavingKwh", "照明与光伏减少外购电量小计", "kWh", "照明年节电量＋光伏年自用电量",
  r => r("lightingSavingKwh") + r("solarSelfUseKwh"));
rule("lightingSolarSavingCarbon", "照明与光伏电力减排小计", "tCO₂", "照明减排量＋光伏替代外购电减排量",
  r => r("lightingSavingCarbon") + r("solarSavingCarbon"));
savingsRatio("annualElectricitySavingsPct", "外购电量下降率", "annualElectricitySaving", "baselineElectricity", "外购电量减少量 ÷ 基准年用电量 × 100%");
scaled("annualWaterSaving", "预计年节水量", "m³", "proposalTargetAnnualWaterSaving", 1, "雨水回收设计年节水量＋其他措施节水量");
rule("annualHeatSaving", "年节热量", "GJ", "气候补偿年节热量＋其他措施节热量，校验不超过用热基准", (r, _, __, hasInput) =>
  atMost(r("heatingSavedGj") + inputOrDefault(r, hasInput, "otherSavingsHeatGj"), r("baselineHeat")));
savingsRatio("waterSavingsPct", "节水率", "annualWaterSaving", "baselineWater", "年节水量 ÷ 基准年用水量 × 100%");
rule("proposalWaterTargetPct", "节水率目标", "%", "节水率＝目标节水率", { field: "waterTargetPct", label: "目标节水率" });
rule("proposalTargetWaterSaving", "设计目标对应的年节水量", "m³", "基准年用水量×设计节水率", r => {
  const rate = pct(r("proposalWaterTargetPct"));
  return rate === 0 ? 0 : r("baselineWater") * rate;
});
amount("rainDesignSavingCost", "按设计节水率预计的雨水回收年节约水费", "元", "proposalTargetWaterSaving", "basisWaterPrice",
  "基准年用水量 × 设计节水率 × 测算水价");
rule("rainDesignPayback", "雨水回收设计回收期", "年", "雨水回收投资 ÷（基准年用水量 × 设计节水率 × 测算水价）", r => {
  const investment = r("waterInvestmentUsed");
  const saving = r("rainDesignSavingCost");
  return Number.isFinite(investment) && saving === 0 ? notApplicable : fraction(investment, saving);
});
rule("proposalTargetAnnualWaterSaving", "表3-4年节水合计", "m³", "雨水回收设计节水量＋其他措施节水量，校验不超过基准年用水量",
  (r, _, __, hasInput) => atMost(r("proposalTargetWaterSaving") + inputOrDefault(r, hasInput, "otherSavingsWaterM3"), r("baselineWater")));
rule("proposalTotalRetrofitWater", "各项措施改造后预计年用水量", "m³", "基准年用水量 − 表3-4设计年节水合计",
  r => r("baselineWater") - r("proposalTargetAnnualWaterSaving"));
savingsRatio("proposalTotalWaterSavingsPct", "各项措施预计节水率", "proposalTargetAnnualWaterSaving", "baselineWater", "表3-4设计年节水合计 ÷ 基准年用水量 × 100%");
rule("proposalTotalRetrofitWaterPerPerson", "各项措施改造后预计人均用水量", "m³/人", "改造后预计年用水量 ÷ 同期日平均用能人数",
  (r, _, __, hasInput) => fraction(r("proposalTotalRetrofitWater"), r(hasInput("retrofitOccupants") ? "retrofitOccupants" : "occupants")));
rule("proposalRetrofitWater", "按目标节水率预测的年用水量", "m³", "基准年用水量 ×（1 − 目标节水率 ÷ 100）",
  r => r("baselineWater") * (1 - pct(r("proposalWaterTargetPct"))));
rule("proposalRetrofitWaterPerPerson", "按目标节水率预测的人均用水量", "m³/人", "按目标节水率预测的年用水量 ÷ 同期日平均用能人数；缺少改造后人数时取基准年人数",
  (r, _, __, hasInput) => fraction(r("proposalRetrofitWater"), hasInput("retrofitOccupants") ? r("retrofitOccupants") : r("occupants")));
savingsRatio("heatSavingsPct", "节热率", "annualHeatSaving", "baselineHeat", "年节热量 ÷ 基准年供热量 × 100%");
function otherMeasuresExcluded(text: (field: string) => string, hasInput: InputPresence) {
  const field = hasInput("otherMeasuresSelected") ? "otherMeasuresSelected" : "otherMeasures";
  return hasInput(field) && /^(?:否|无|不适用|未采用|不采用|未选用|(?:无|未列|未采用|未选用)其他(?:独立)?(?:技术|改造)措施)$/u.test(text(field));
}

rule("otherSavingsElectricityWan", "其他措施年减少购电量", "万kWh", "其他措施年节电量（kWh）÷ 10,000，明确未选用时不适用", (r, _, text, hasInput) =>
  !hasInput("otherSavingsElectricityKwh") && otherMeasuresExcluded(text, hasInput) ? notApplicable : r("otherSavingsElectricityKwh") / 10000);
for (const [field, label, unit] of [
  ["otherSavingsHeatGj", "其他措施年节热量", "GJ"], ["otherSavingsWaterM3", "其他措施年节水量", "m³"],
] as const) {
  rule(`${field}Used`, label, unit, "取已核定的其他措施效益，明确未选用时不适用", (r, _, text, hasInput) =>
    !hasInput(field) && otherMeasuresExcluded(text, hasInput) ? notApplicable : r(field));
}
function convertedOptional(read: NumberReader, hasInput: InputPresence, field: string, factor: string) {
  return hasInput(field) ? converted(read, field, factor) : 0;
}
const hasOtherSavings = (hasInput: InputPresence) => ["otherSavingsElectricityKwh", "otherSavingsHeatGj", "otherSavingsWaterM3"].some(hasInput);
for (const [id, label, unit, electricFactor, heatFactor] of [
  ["otherSavingCoal", "其他措施年节约标煤量", "tce", "electricityCoalFactorUsed", "heatCoalFactor"],
  ["otherSavingCarbon", "其他措施年减碳量", "tCO₂", "electricityCarbonFactor", "heatCarbonFactor"],
] as const) {
  rule(id, label, unit, "其他措施节电量和节热量按相应因子折算，明确未选用时不适用", (r, _, text, hasInput) => {
    if (hasOtherSavings(hasInput)) return convertedOptional(r, hasInput, "otherSavingsElectricityKwh", electricFactor)
      + convertedOptional(r, hasInput, "otherSavingsHeatGj", heatFactor);
    if (otherMeasuresExcluded(text, hasInput)) return notApplicable;
    return r("otherSavingsElectricityKwh") + r("otherSavingsHeatGj");
  });
}
rule("projectedCoalSaving", "预计年节约标煤", "tce", "（外购电量减少量 − 光伏自用电量＋按规则纳入的自用电量）及年节热量按相应系数折标煤", r => {
  const electricity = r("annualElectricitySaving") - r("solarSelfUseKwh") + r("solarEligibleEnergyKwh");
  return (electricity === 0 ? 0 : electricity * r("electricityCoalFactorUsed") / 1000) + converted(r, "annualHeatSaving", "heatCoalFactor");
});
rule("annualCarbonSaving", "年减排二氧化碳", "tCO₂", "节电量 × 电网排放因子＋节热量 × 热力碳排放因子（转换为 tCO₂）", r => converted(r, "annualElectricitySaving", "electricityCarbonFactor") + converted(r, "annualHeatSaving", "heatCarbonFactor"));
savingsRatio("carbonSavingsPct", "碳排放下降率", "annualCarbonSaving", "baselineCarbon", "年减碳量 ÷ 基准年碳排放量 × 100%");

for (const [id, label, unit, baseline, savings] of [
  ["retrofitElectricityWan", "改造后预测外购电量", "万kWh", "baselineElectricity", "annualElectricitySaving"],
  ["retrofitWaterWan", "改造后预测用水量", "万m³", "baselineWater", "annualWaterSaving"],
  ["retrofitWater", "改造后预测用水量", "m³", "baselineWater", "annualWaterSaving"],
  ["retrofitHeat", "改造后预测供热量", "GJ", "baselineHeat", "annualHeatSaving"],
  ["projectedRetrofitCoal", "改造后预测综合能耗", "tce", "baselineCoal", "projectedCoalSaving"],
  ["retrofitCarbon", "改造后预测碳排放量", "tCO₂", "baselineCarbon", "annualCarbonSaving"],
] as const) rule(id, label, unit, "基准年值 − 年节约量", r => {
  const value = r(baseline) - r(savings);
  return value >= 0 ? value / (unit.startsWith("万") ? 10000 : 1) : NaN;
});
scaled("baselineElectricityWan", "基准年外购电量", "万kWh", "baselineElectricity", .0001, "基准年电量（kWh）÷ 10,000");
scaled("baselineWaterWan", "基准年用水量", "万m³", "baselineWater", .0001, "基准年水量（m³）÷ 10,000");
rule("actualOrProjectedRetrofitCoal", "改造后综合能耗", "tce", "实测值优先；前期方案取改造后预测值", (r, _, __, hasInput) =>
  hasInput("retrofitEnergyTce") ? r("retrofitEnergyTce") : r("projectedRetrofitCoal"));
rule("annualCoalSaving", "年综合节能量", "tce", "有改造后实测值时取基准年与改造后综合能耗之差，否则按同口径节电量、节热量折标煤汇总", (r, _, __, hasInput) =>
  hasInput("retrofitEnergyTce") ? r("baselineCoal") - r("actualOrProjectedRetrofitCoal") : r("projectedCoalSaving"));
savingsRatio("energySavingsPct", "综合节能率", "annualCoalSaving", "baselineCoal", "年综合节能量 ÷ 基准年综合能耗 × 100%");
rule("retrofitEnergyIntensity", "改造后单位面积能耗", "kgce/㎡", "改造后综合能耗 × 1,000 ÷ 同期建筑面积", (r, _, __, hasInput) =>
  1000 * fraction(r("actualOrProjectedRetrofitCoal"), hasInput("retrofitBuildingArea") ? r("retrofitBuildingArea") : r("buildingArea")));
rule("retrofitCarbonIntensity", "改造后单位面积碳排放", "kgCO₂/㎡", "改造后碳排放 × 1,000 ÷ 同期建筑面积", (r, _, __, hasInput) =>
  1000 * fraction(r("retrofitCarbon"), hasInput("retrofitBuildingArea") ? r("retrofitBuildingArea") : r("buildingArea")));
const proposalHeatBaselineRules = [
  ["proposalHeatingSavedGj", "heatingSavedGj"], ["proposalHeatingSavingCoal", "heatingSavingCoal"],
  ["proposalHeatingSavingCarbon", "heatingSavingCarbon"],
  ["proposalAnnualHeatSaving", "annualHeatSaving"], ["proposalRetrofitHeat", "retrofitHeat"],
  ["proposalHeatSavingsPct", "heatSavingsPct"], ["proposalAnnualCoalSaving", "annualCoalSaving"],
  ["proposalAnnualCarbonSaving", "annualCarbonSaving"], ["proposalEnergySavingsPct", "energySavingsPct"],
  ["proposalCarbonSavingsPct", "carbonSavingsPct"],
  ["proposalRetrofitCoal", "actualOrProjectedRetrofitCoal"], ["proposalRetrofitCarbon", "retrofitCarbon"],
  ["proposalRetrofitEnergyIntensity", "retrofitEnergyIntensity"], ["proposalRetrofitCarbonIntensity", "retrofitCarbonIntensity"],
  ["proposalRetrofitEnergyIntensitySavingsPct", "retrofitEnergyIntensitySavingsPct"], ["proposalCarbonIntensitySavingsPct", "carbonIntensitySavingsPct"],
] as const;
for (const [id, verified, estimated] of [
  ["tableHeatingSavingCoal", "proposalHeatingSavingCoal", "heatingSavingCoal"],
  ["tableHeatingSavingCarbon", "proposalHeatingSavingCarbon", "heatingSavingCarbon"],
] as const) {
  const { label, unit } = rules.get(estimated)!;
  rule(id, label, unit, "按同计量边界实测基线测算。基线待核时列示第3.5.4节初算，纳入合计前核定实测基线。", r => {
    const result = r(verified);
    if (Number.isFinite(result)) return result;
    const forecast = r(estimated);
    if (!Number.isFinite(forecast)) return NaN;
    return { displayValue: `初算 ${forecast.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}` };
  });
}
ratio("baselineWaterPerPerson", "基准年人均用水量", "m³/人", "baselineWater", "occupants", "同范围基准年总用水量 ÷ 基准年日平均用能人数");
rule("proposalWaterPerPersonSavingsPct", "人均用水量预测降幅", "%", "（基准年人均用水量 − 改造后预测人均用水量）÷ 基准年人均用水量 × 100%",
  r => {
    const baseline = r("baselineWaterPerPerson");
    return changeRate(baseline - r("proposalRetrofitWaterPerPerson"), baseline);
  }, value => value.toLocaleString("zh-CN", { maximumFractionDigits: 2, useGrouping: false }));
rule("retrofitWaterPerPerson", "改造后人均用水量", "m³/人", "改造后总用水量 ÷ 同期日平均用能人数", (r, _, __, hasInput) =>
  fraction(r("retrofitWater"), hasInput("retrofitOccupants") ? r("retrofitOccupants") : r("occupants")));
for (const [id, label, baseline, retrofit] of [
  ["retrofitEnergyIntensitySavingsPct", "单位建筑面积能耗下降率", "energyIntensity", "retrofitEnergyIntensity"],
  ["carbonIntensitySavingsPct", "单位建筑面积碳排放下降率", "carbonIntensity", "retrofitCarbonIntensity"],
  ["waterPerPersonSavingsPct", "人均用水量下降率", "baselineWaterPerPerson", "retrofitWaterPerPerson"],
] as const) rule(id, label, "%", "（基准年强度 − 改造后同口径强度）÷ 基准年强度 × 100%", r => changeRate(r(baseline) - r(retrofit), r(baseline)));
for (const [id, source] of proposalHeatBaselineRules) {
  const field = rules.get(source)!;
  rule(id, field.label, field.unit, `${field.expression}。供热基线按费用折算时列示初算值，实测热量核定后重算。`, (r, supplied, text, hasInput, _confirmed, estimating) => {
    const value = r(source);
    if (estimating || hasInput("measuredBaselineHeatGj")) return value;
    const markedAsEstimate = hasInput("heatQuantityBasis") && /(?:费用|热费|账单).*折算/u.test(text("heatQuantityBasis"));
    const fromInvoice = statedHeatBaseline(supplied, supplied, hasInput) === undefined && Number.isFinite(r("baselineHeat"));
    if (markedAsEstimate || fromInvoice) return r("measuredBaselineHeatGj");
    return value;
  });
}
for (const [metric, label, unit, projectBaseline, projection, multiplier] of [
  ["EnergyIntensity", "单位建筑面积能耗", "kgce/㎡", "energyIntensity", "retrofitEnergyIntensity", .95],
  ["CarbonIntensity", "单位建筑面积碳排放", "kgCO₂/㎡", "carbonIntensity", "retrofitCarbonIntensity", .915],
  ["WaterPerPerson", "人均用水量", "m³/人", "baselineWaterPerPerson", "retrofitWaterPerPerson", .97],
] as const) {
  const field = `policy2025${metric}`;
  const reference = `${field}Used`;
  const target = `policy2030${metric}Limit`;
  rule(reference, `政策2025年基准${label}`, unit, "填报的2025年同口径参考值；项目基准确认为2025年时可用项目实际值", (r, _, __, hasInput) => {
    if (hasInput(field)) return r(field);
    return r("baselineYearUsed") === 2025 ? r(projectBaseline) : r(field);
  });
  rule(target, `政策2030年${label}目标参考值`, unit, `2025年同口径基准值 × ${Math.round(multiplier * 1000) / 10}%`, r => {
    const baseline = r(reference);
    return baseline > 0 ? baseline * multiplier : NaN;
  });
  rule(`policy2030${metric}Comparison`, `政策2030年${label}预测对标`, "", "同口径改造后预测值不高于2030年目标参考值时，预计达到参考目标", r => {
    const projected = r(projection), limit = r(target);
    if (!Number.isFinite(projected) || projected < 0 || !Number.isFinite(limit)) return NaN;
    return { displayValue: Number.isFinite(atMost(projected, limit)) ? "预计达到参考目标" : "预计未达到参考目标" };
  });
}

for (const id of investmentRows) {
  const input = `${id}Investment`;
  if (isOfficeCalculatedField(`${input}Used`)) continue;
  const label = officeFields.get(input)!.label;
  scaled(`${input}Used`, label, "元", input, 1, "取相应技术措施已填写的投资金额");
}
rule("otherInvestmentUsed", "其他改造投资", "元", "取选用措施的核定投资，明确未选用且无分项投资时为零", (r, _, text, hasInput) =>
  !hasInput("otherInvestment") && otherMeasuresExcluded(text, hasInput) ? 0 : r("otherInvestment"));
const investmentField = (id: string) => `${id}InvestmentUsed`;
rule("investmentSubtotal", "分项投资合计", "元", "Σ 已纳入方案的分项投资，或投资运营测算中的建安与设备投资合计", (r, s, _, hasInput) => {
  const subtotal = sum(investmentRows.map(id => r(investmentField(id)))) + inputOrDefault(r, hasInput, "otherInvestment");
  if (hasPendingBudgetInvestment(r, hasInput)) return NaN;
  return optional(subtotal, s("_financeEngineeringInvestment"));
});
rule("contingencyCost", "基本预备费", "元", "（分项投资合计＋工程建设其他费）× 基本预备费率", (r, s) => (r("investmentSubtotal") + optional(s("_financeOtherConstruction"))) * pct(r("contingencyPct")));
rule("totalInvestment", "总投资", "元", "分项投资合计＋工程建设其他费＋基本预备费＋建设期利息＋流动资金", (r, s) => r("investmentSubtotal") + r("contingencyCost")
  + optional(s("_financeOtherConstruction")) + optional(s("_financeConstructionInterest")) + optional(s("_financeWorkingCapital")));
rule("proposalInvestmentSubtotal", "前期方案分项投资合计", "元", "Σ 前期方案选用的各项技术措施投资", (r, _, text, hasInput) => {
  const investments = investmentRows.map(id => r(investmentField(id)));
  const includesOther = hasInput("otherMeasures") && !otherMeasuresExcluded(text, hasInput);
  const other = includesOther ? r("otherInvestment") : inputOrDefault(r, hasInput, "otherInvestment");
  return sum(investments) + other;
});
rule("proposalContingencyCost", "前期方案基本预备费", "元", "分项投资合计 × 基本预备费率", r => r("proposalInvestmentSubtotal") * pct(r("contingencyPct")));
rule("proposalTotalInvestment", "前期方案总投资", "元", "分项投资合计＋基本预备费", r => r("proposalInvestmentSubtotal") + r("proposalContingencyCost"));
rule("proposalTotalInvestmentPct", "总投资占比", "%", "已核定总投资占总投资的比例",
  r => r("proposalTotalInvestment") > 0 ? 100 : NaN, value => value.toFixed(2));
rule("technologyCount", "实施技术措施数量", "项", "已填报且投资为正的分项数量", (r, _, __, hasInput) => {
  const investments = investmentRows.map(id => r(investmentField(id)));
  const other = inputOrDefault(r, hasInput, "otherInvestment");
  return investments.every(Number.isFinite) && Number.isFinite(other) ? investments.filter(value => value > 0).length + (other > 0 ? 1 : 0) : NaN;
});
for (const id of [...investmentRows, "other"]) partShare(`${id}InvestmentPct`, `${officeFields.get(investmentField(id))?.label}占比`, investmentField(id), "proposalTotalInvestment", "分项投资 ÷ 前期方案总投资 × 100%");
ratio("contingencyInvestmentPct", "基本预备费占比", "%", "proposalContingencyCost", "proposalTotalInvestment", "基本预备费 ÷ 前期方案总投资 × 100%", 100);

amount("annualElectricitySavingCost", "年节约电费", "元", "annualElectricitySaving", "basisElectricityPrice", "减少外购电量 × 测算电价");
amount("annualWaterSavingCost", "预计年节约水费", "元", "proposalTargetAnnualWaterSaving", "basisWaterPrice",
  "表3-4年节水合计（基准年用水量 × 设计节水率 ＋ 其他措施节水量）× 测算水价");
rule("otherHeatingSavingCost", "其他措施年节约热费", "元", "按合同实际可兑现的收益；按热量计价时用节热量 × 热量单价", (r, _, t, hasInput, hasConfirmedInput) => {
  if (!hasInput("otherSavingsHeatGj") && !hasInput("otherHeatRealizableSavingWan")) return 0;
  return heatSavingCost(r, t, hasInput, hasConfirmedInput, () => r("otherSavingsHeatGj"), "otherHeatRealizableSavingWan");
});
rule("annualHeatSavingCost", "年节约热费", "元", "汇总各项措施按合同可兑现的热费节约；按量计价时以同口径节热量为依据", (r, _, t, hasInput, hasConfirmedInput) => {
  const heating = r("heatingSavingCost"), other = r("otherHeatingSavingCost");
  const total = heating + other;
  if (!Number.isFinite(total)) return NaN;
  const otherUsesVolume = other !== 0 && !hasInput("otherHeatRealizableSavingWan");
  const heatingUsesForecast = heating !== 0 && !hasInput("heatRealizableSavingWan") &&
    !Number.isFinite(heatingVerifiedSavingsIfProvided(r, t, hasConfirmedInput));
  const usesVolume = heatingUsesForecast || otherUsesVolume;
  return !usesVolume || Number.isFinite(r("proposalAnnualHeatSaving")) ? total : NaN;
});
rule("annualIncrementalOpexUsed", "改造新增年运维费用", "元/年", "取核定的新增年运维费用总额。确认无新增费用时填 0。",
  { field: "annualIncrementalOpexWan", label: "改造新增年运维费用总额" });
rule("annualRealizableNetSaving", "测算年净节约费用", "元/年", "年节约电费＋预计年节约水费＋可结算年节约热费－改造新增年运维费用",
  r => r("annualElectricitySavingCost") + r("annualWaterSavingCost") + r("annualHeatSavingCost") - r("annualIncrementalOpexUsed"));
const paybackMeasures = [["lighting", "lightingSavingCost"], ["solar", "solarRealizedValue"], ["water", "rainWaterValue"], ["heating", "heatingSavingCost"], ["transformer", "transformerSavingCost"], ["other", "otherMeasureSavingCost"]] as const;
rule("otherMeasureSavingCost", "其他技术措施年节约费用", "元", "其他措施去重后节电、节热和节水的可实现费用节约", (r, _, __, hasInput) => {
  const electric = inputOrDefault(r, hasInput, "otherSavingsElectricityKwh");
  const water = inputOrDefault(r, hasInput, "otherSavingsWaterM3");
  return (electric === 0 ? 0 : electric * r("basisElectricityPrice"))
    + (water === 0 ? 0 : water * r("basisWaterPrice")) + r("otherHeatingSavingCost");
});
rule("annualProjectSaving", "年节约费用", "元/年", "优先采用核定年净节约费用；否则按预计电、水、热费用节约合计扣除已填新增运维费用", (r, _, __, hasInput) => {
  if (hasInput("annualNetSaving")) return r("annualNetSaving");
  const incremental = hasInput("annualIncrementalOpexWan") ? r("annualIncrementalOpexWan")
    : sum(paybackMeasures.map(([id]) => inputOrDefault(r, hasInput, `${id}IncrementalOpexWan`)));
  return r("annualElectricitySavingCost") + r("annualWaterSavingCost") + r("annualHeatSavingCost") - incremental;
});
rule("staticPayback", "静态投资回收期", "年", "累计净现金流首次回收时按当年净现金流量折算；尚无现金流量时按总投资 ÷ 年节约费用估算", (r, s, text, hasInput) => {
  if (text("annualCashFlows") || text("_financeProjectCashFlows")) return cashPayback(...projectCashFlows(r, s, text, hasInput));
  const investment = r("totalInvestment"), netSavings = r("annualProjectSaving");
  return Number.isFinite(investment) && Number.isFinite(netSavings) && netSavings <= 0 ? notApplicable : fraction(investment, netSavings);
});
for (const [id, savings] of paybackMeasures) {
  const expression = id === "water"
    ? "雨水回收投资 ÷ 年净节约水费（优先取核定净额，否则取预计节约水费扣除新增运维成本）"
    : "分项投资 ÷ 可兑现的年净节约费用（扣除新增运维成本）";
  rule(`${id}Payback`, `${officeFields.get(`${id}Investment`)?.label}回收期`, "年", expression, (r, _, __, hasInput) => {
    const netKey = `${id}NetSavingWan`;
    const investment = r(investmentField(id));
    const verifiedNet = hasInput(netKey);
    const gross = verifiedNet ? 0 : r(savings);
    const operatingCost = `${id}IncrementalOpexWan`;
    const net = verifiedNet ? r(netKey) : gross - ((id === "water" || id === "heating") && gross > 0
      ? r(operatingCost) : inputOrDefault(r, hasInput, operatingCost));
    return Number.isFinite(investment) && Number.isFinite(net) && net <= 0 ? notApplicable : fraction(investment, net);
  });
}

function projectCashFlows(r: NumberReader, s: NumberReader, text: (field: string) => string, hasInput: InputPresence): [number, number[]] {
  const projected = text("_financeProjectCashFlows");
  const manual = text("annualCashFlows");
  if (hasPendingBudgetInvestment(r, hasInput)) return [NaN, []];
  if (projected && (!manual || text("_financeLinkedCashFlows") === "是")) {
    return [s("_financeInitialProject"), parseCashFlowSeries(projected)];
  }
  return [r("totalInvestment"), parseCashFlowSeries(manual)];
}
rule("netPresentValue", "净现值（NPV）", "元", "Σ 各年净现金流量现值 − 初始投资", (r, s, text, hasInput) => netPresentValue(...projectCashFlows(r, s, text, hasInput), r("discountPct") / 100));
rule("discountedPayback", "动态投资回收期", "年", "累计现金流量现值首次回收时，按上一年尚未收回金额 / 当年净现金流量现值折算", (r, s, text, hasInput) => cashPayback(...projectCashFlows(r, s, text, hasInput), r("discountPct") / 100));
rule("internalRateOfReturn", "内部收益率（IRR）", "%", "使净现值为零的折现率（须大于 −100% 且有唯一可核定解）", (r, s, text, hasInput) => internalRate(...projectCashFlows(r, s, text, hasInput)));

const displayInputs = new Map<string, [field: string, scale: number][]>([
  ["baselineYear", [["baselineYearUsed", 1]]],
  ["electricityKwh", [["baselineElectricity", 1], ["baselineElectricityWan", 10000]]],
  ["electricityCost", [["baselineElectricityCostWan", 1]]],
  ["waterM3", [["baselineWater", 1], ["baselineWaterWan", 10000]]],
  ["waterCost", [["baselineWaterCostWan", 1]]],
  ["heatGj", [["baselineHeat", 1]]],
  ["heatCost", [["basisHeatCostWan", 1]]],
  ["gasolineL", [["baselineGasoline", 1]]],
  ["gasolineCost", [["baselineGasolineCostWan", 1]]],
  ["heatingBillingArea", [["heatingBillingAreaUsed", 1]]],
  ...["hvacKwh", "lightingKwh", "officeKwh"].map((id): [string, [string, number][]] => [id, [[`${id}Wan`, 10000]]]),
]);
for (const year of [1, 2, 3]) {
  displayInputs.set(`historyElectricityKwh${year}`, [[`historyElectricity${year}`, 10000]]);
  displayInputs.set(`historyWaterM3${year}`, [[`historyWater${year}`, 10000]]);
}

for (const table of [9, 10]) {
  for (const suffix of ["Limit", "Reference", "Target"]) {
    const id = `benchmark${table}${suffix}`;
    displayInputs.set(`${id}Confirmed`, [[id, 1]]);
  }
}

const wholeCount = /^(?:(?:building|electricMeter|waterMeter|heatMeter|ac|acSmall|acLarge|exchanger|lightingGroup|lighting|lightingLegacy|solarPanel|solarInverter|monitorGateway|monitorSoftware|monitorServer|transformer|transformerRetrofit|lamp[1-5])Count|monitorNew(?:Electric|Water)Meters|meter\d+(?:Target|Installed)|rainTotalUnits|heat(?:(?:Control|Valve|Ultrasonic)Count|OutdoorSensors|IndoorSensors|IoTemperature|PressurePoints|AdjustedBuildings)|serviceStaff)$/u;
const annualHours = /^(?:lightingHours|lamp[1-5]Hours|solarEquivalentHours|transformerHours|benchmarkAnnualUseHours)$/u;
const calendarYear = /^(?:baselineYear|targetYear|historyYear[1-3])$/u;
const signedAmount = /^(?:discountPct|serviceAdjustmentPct|annualNetSaving|otherSavings(?:ElectricityKwh|HeatGj|WaterM3)|(?:lighting|solar|water|heating|transformer|other)NetSavingWan|(?:heat|otherHeat)RealizableSavingWan|heating(?:(?:Cold|Warm)?Outdoor|(?:Cold|Warm)Supply)TempC)$/u;
const boundedPercent = /^(?:serviceRiskPct|companySharePct|solar(?:SelfUse|DaytimeLoad|TargetDaytimeCoverage)Pct|waterTargetPct|heatingTargetPct|transformer(?:Ref)?LoadPct|contingencyPct)$/u;

const proposalEstimateFields = ["annualElectricitySavingWan", "annualElectricitySavingsPct", "retrofitElectricityWan",
  ...proposalHeatBaselineRules.map(([id]) => id)];

export function calculateOfficeFields(values: Record<string, string>, dependencies?: Map<string, Set<string>>, defaultedInputs?: ReadonlySet<string>): EnergyCalculations {
  const calculated = new Map<string, EnergyCalculation>();
  const estimates = new Map<string, EnergyCalculation>();
  const getText = (field: string) => (Object.hasOwn(values, field) ? values[field] : "")?.trim() ?? "";
  const parse = (field: string) => parseOfficeNumber(getText(field), officeFields.get(field)?.unit);
  const findAlias = (field: string) => displayInputs.get(field)?.find(([displayId]) => getText(displayId));
  const hasInput = (field: string) => Boolean(getText(field) || findAlias(field));
  const supplied = (field: string) => {
    const alias = getText(field) ? undefined : findAlias(field);
    const value = alias ? parse(alias[0]) * alias[1] : parse(field);
    if (!Number.isFinite(value) || (value < 0 && !signedAmount.test(field)) || (value > 100 && boundedPercent.test(field))) return NaN;
    if (wholeCount.test(field) && !Number.isSafeInteger(value)) return NaN;
    if (calendarYear.test(field) && (!Number.isInteger(value) || value < 1 || value > 9999)) return NaN;
    if (field === "heatingDays" && (value > 366 || !Number.isInteger(value))) return NaN;
    if (field === "discountPct" && value <= -100 || field === "serviceAdjustmentPct" && value < -100) return NaN;
    if (annualHours.test(field)) return validAnnualHours(value);
    return value;
  };
  function compute(id: string, estimating = false): EnergyCalculation {
    const cache = estimating ? estimates : calculated;
    const existing = cache.get(id);
    if (existing) return existing;
    const { label, unit, expression, run, display, directInput } = rules.get(id)!;
    const missing = new Set<string>();
    const issues = new Map<string, EnergyCalculationIssue>();
    const used = dependencies && !estimating ? new Set<string>() : undefined;
    if (used) dependencies!.set(id, used);
    const track = (field: string) => {
      if (!used) return;
      const alias = getText(field) ? undefined : findAlias(field);
      used.add(alias?.[0] ?? field);
    };
    const read: NumberReader = field => {
      track(field);
      if (isOfficeCalculatedField(field)) {
        const result = compute(field, estimating);
        if (result.value != null) return result.value;
        for (const key of result.missing) missing.add(key);
        for (const issue of result.issues ?? []) issues.set(issue.message, issue);
        return NaN;
      }
      const stated = supplied(field);
      if (Number.isFinite(stated)) return stated;
      missing.add(field);
      return NaN;
    };
    const text = (field: string) => {
      track(field);
      const value = getText(field);
      if (!value) missing.add(field);
      return value;
    };
    const inputPresent = (field: string) => { track(field); return hasInput(field); };
    const raw = run(read, field => { track(field); return supplied(field); }, text, inputPresent,
      field => inputPresent(field) && !defaultedInputs?.has(field), estimating);
    const value = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
    if (typeof raw === "object" && "issue" in raw) issues.set(raw.issue.message, raw.issue);
    const displayValue = typeof raw === "object" && "displayValue" in raw ? raw.displayValue : value !== null ? display?.(value) : undefined;
    const pending = value === null && !displayValue;
    const result = { label, unit, expression, value, missing: pending ? [...missing] : [],
      ...(displayValue && { displayValue }), ...(pending && issues.size ? { issues: [...issues.values()] } : {}),
      ...(directInput && { directInput }) };
    cache.set(id, result);
    return result;
  }
  for (const id of rules.keys()) compute(id);
  if (getText("heatingInvestmentBasis") === huixianHeatingWorkbookBasis && isHuixianOfficeProject(getText("projectName"))) {
    const historicalMethod = "辉县《测算.xlsx》测算前置条件 M13 复核金额＝（项目总预算÷（1＋基本预备费率）－单列能源监测平台投资）×供暖基础投资÷（供暖基础投资＋其他参与分摊措施的基础成本），按百元取整。";
    calculated.get("heatingInvestmentUsed")!.expression = historicalMethod;
    calculated.get("heatingInvestmentUsedWan")!.expression = historicalMethod + "复核金额（元）÷ 10,000 换算为万元。";
  }
  // Keep accounting and cash-flow formulas on the verified graph. Only report fields
  // expose a separate estimate, using the same equations with explicit design assumptions.
  for (const id of proposalEstimateFields) {
    const result = calculated.get(id)!;
    if (result.value !== null || result.displayValue) continue;
    const issues = result.issues ?? [];
    if (issues.some(issue => issue !== pendingTransformerBoundary.issue && issue !== pendingTransformerLoad.issue) ||
      result.missing.some(field => field !== "measuredBaselineHeatGj")) continue;
    const basis: string[] = [];
    if (issues.includes(pendingTransformerBoundary.issue)) basis.push("变压器计量边界待核，初算暂不计入变压器节电量。");
    if (issues.includes(pendingTransformerLoad.issue)) basis.push("原变压器损耗已计入购电基准，初算采用项目默认负载，实测负载核定后重算。");
    if (result.missing.includes("measuredBaselineHeatGj") && !hasInput("measuredBaselineHeatGj")) {
      basis.push("供热基线暂取费用折算热量，实测热量核定后重算。");
    }
    if (!basis.length) continue;
    const estimate = compute(id, true).value;
    if (estimate === null) continue;
    result.estimate = estimate;
    result.estimateBasis = basis.join("");
    const formatted = estimate.toLocaleString("zh-CN", { maximumFractionDigits: result.unit === "%" ? 2 : 4 });
    result.displayValue = `【待核】初算 ${formatted}`;
  }
  return Object.fromEntries(calculated);
}
