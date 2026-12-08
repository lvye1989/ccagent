import type { EnergyCalculation, EnergyCalculations } from "./types.js";
import { investmentRows, lightingRows, meterRows, officeField, officeFields } from "./office-fields.js";
import { officeBenchmark } from "./office-benchmark.js";
import { pvAcCapacityKw, pvDcAcRatio, pvDcAcRatioConclusion, pvDcCapacityKw, pvMinimumAcKw, pvMinimumInverters, pvRecommendedMaxRatio } from "./office-pv.js";
import { cashPayback, internalRate, netPresentValue, parseCashFlowSeries, parseFinanceNumber as parseOfficeNumber } from "./finance-math.js";

type NumberReader = (field: string) => number;
type InputPresence = (field: string) => boolean;
type NotApplicable = { displayValue: string };
type Rule = {
  label: string;
  unit: string;
  expression: string;
  run: (read: NumberReader, supplied: NumberReader, text: (field: string) => string, hasInput: InputPresence) => number | NotApplicable;
  display?: (value: number) => string;
};

const rules = new Map<string, Rule>();
function rule(id: string, label: string, unit: string, expression: string, run: Rule["run"], display?: Rule["display"]) {
  officeField(id, label, unit);
  rules.set(id, { label, unit, expression, run, display });
}

export function isOfficeCalculatedField(id: string) {
  return rules.has(id);
}

const sum = (numbers: number[]) => numbers.reduce((total, value) => total + value, 0);
const fraction = (numerator: number, denominator: number) => denominator > 0 ? numerator / denominator : NaN;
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
  hasInput("baselineYear") ? r("baselineYear") : r("historyYear3"));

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
ratio("weightedElectricityPrice", "三年电量加权平均电价", "元/kWh", "historyElectricityCostAverage", "historyElectricityKwhAverage", "三年账单电费合计（元）÷ 同期用电量合计（kWh）");
ratio("weightedWaterPrice", "三年水量加权平均水价", "元/m³", "historyWaterCostAverage", "historyWaterAverageM3", "三年账单水费合计（元）÷ 同期用水量合计（m³）");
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
rule("baselineWaterDifference", "与上一完整年度用水量之差", "m³", "基准年用水量 − 上一完整年度用水量", (r, s, _, hasInput) => {
  if (hasInput("previousYearWaterM3")) return r("baselineWater") - r("previousYearWaterM3");
  const previous = historyValue(s, "historyWaterM3", r("baselineYearUsed") - 1);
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
rule("highWaterTotal", "用水旺季用水量", "m³", "项目核定旺季用水量，或按确认的月份范围汇总月度用水量", (r, _, text, hasInput) => {
  if (hasInput("highWaterM3")) return r("highWaterM3");
  const months = monthRange(text("highWaterMonths"));
  return months ? sum(months.map(month => r(`waterMonth${month}`))) : r("highWaterM3");
});
partShare("highWaterPct", "用水旺季水量占比", "highWaterTotal", "baselineWater", "旺季用水量 ÷ 全年用水量 × 100%");
rule("perPersonWater", "基准年人均年生活用水量", "m³/人", "生活用水量（或用水总量扣除非生活用水）÷ 日平均用能人数", (r, _, __, hasInput) => {
  const annual = r("baselineWater");
  const domestic = hasInput("domesticWaterM3") ? r("domesticWaterM3") : annual - r("nonDomesticWaterM3");
  return domestic >= 0 && (!Number.isFinite(annual) || domestic <= annual) ? fraction(domestic, r("occupants")) : NaN;
});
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
  const prefix = `meter${i + 1}`;
  savingsRatio(`${prefix}Pct`, `${name}配备率`, `${prefix}Installed`, `${prefix}Target`, "已装数量 ÷ 应装数量 × 100%");
  rule(`${prefix}Gap`, `${name}缺口`, "块", "应装数量减已装数量（最小为零）", r => Math.max(0, r(`${prefix}Target`) - r(`${prefix}Installed`)));
}
for (const [field, label, rows] of [
  ["electricMeterCount", "电表", [1, 2, 3]],
  ["waterMeterCount", "水表", [4, 5, 6]],
  ["heatMeterCount", "热量表", [7]],
] as const) {
  rule(`${field}Used`, `现有${label}数量`, "块", "优先使用核定的已装总量，缺少时汇总表1-2相应已装数量", (r, _, __, hasInput) =>
    hasInput(field) ? r(field) : sum(rows.map(index => r(`meter${index}Installed`))));
}

rule("heatingBillingAreaUsed", "供热计费面积", "㎡", "采用确认的计费面积；旧资料未单列时使用供暖面积", (r, _, __, hasInput) =>
  hasInput("heatingBillingArea") ? r("heatingBillingArea") : r("heatingArea"));
rule("heatingAreaFee", "单位面积采暖季热费", "元/㎡", "采暖季单价，或每日单位面积热费 × 采暖期天数", (r, _, __, hasInput) =>
  hasInput("heatingSeasonPrice") ? r("heatingSeasonPrice") : r("heatingDailyPrice") * r("heatingDays"));
amount("heatingCostCalculated", "按计费面积估算的年热费", "元", "heatingBillingAreaUsed", "heatingAreaFee", "计费面积 × 采暖季面积单价");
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
ratio("heatFromInvoice", "按账单折算年供热量", "GJ", "basisHeatCost", "heatPrice", "年供热费用 ÷ 单位热量热价");
rule("baselineHeat", "基准年供热量", "GJ", "实测供热量；或对应年度热量；或按账单折算", (r, supplied, _, hasInput) => {
  if (hasInput("heatGj")) return r("heatGj");
  const value = annualBasis(supplied, hasInput, "heatGj", "historyHeat");
  return Number.isFinite(value) ? value : r("heatFromInvoice");
});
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
ratio("perPersonEnergy", "人均综合能耗", "kgce/人", "baselineCoal", "occupants", "基准年综合能耗 × 1,000 ÷ 用能人数", 1000);
rule("noHeatEnergyIntensity", "单位面积非供暖能耗", "kgce/㎡", "电力及燃气折标煤量扣除已计入的供暖能耗，再除以同口径建筑面积；不计外购热量及交通能耗", r => {
  const coal = coalElectricity(r, "baselineElectricity") + converted(r, "gasM3", "gasCoalFactor") - r("heatingSupplementCoal");
  return coal >= 0 ? 1000 * fraction(coal, r("buildingArea")) : NaN;
});
amount("correctedEnergyIntensity", "修正后单位面积非供暖能耗", "kgce/㎡", "noHeatEnergyIntensity", "areaCorrectionFactor", "非供暖单位面积能耗 × 面积指标修正系数");
rule("benchmarkAreaCurrent", "用于对标的单位面积非供暖能耗", "kgce/㎡", "按项目确认的修正系数调整现状值，未采用修正时取现状值", (r, _, __, hasInput) =>
  hasInput("areaCorrectionFactor") ? r("correctedEnergyIntensity") : r("noHeatEnergyIntensity"));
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
amount("serviceAnnualStaffCost", "托管范围内人员工资及福利", "元", "serviceStaff", "serviceStaffCost", "托管人数 × 人均工资及福利");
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
rule("serviceFee", "年度托管费", "元", "托管基础费用小计＋风险与管理费", r => r("serviceSubtotal") + r("serviceRiskCost"));
export const serviceLineIds = ["historyElectricityCostAverage", "historyWaterCostAverage", "serviceHeatCostUsed", "serviceAnnualStaffCost", "repairAverage", "serviceRiskCost"];
for (const [index, id] of serviceLineIds.entries()) ratio(`serviceLine${index + 1}Pct`, `${officeFields.get(id)?.label}占年度托管费比例`, "%", id, "serviceFee", "分项费用 ÷ 年度托管费 × 100%", 100);
partShare("companyShareCalculatedPct", "按投资占比推算的服务方分享比例", "companyInvestment", "totalInvestment", "节能服务公司投资额 ÷ 项目总投资 × 100%");
rule("ownerSharePct", "合同业主方效益分享比例", "%", "100% − 合同约定服务方分享比例", r => (1 - pct(r("companySharePct"))) * 100);
rule("serviceCompanyBenefit", "节能服务公司收益", "元", "可分享节能效益 × 合同约定服务方分享比例", r => r("sharedBenefit") * pct(r("companySharePct")));
rule("ownerBenefit", "用能单位节能收益", "元", "可分享节能效益 ×（1 − 合同约定服务方分享比例）", r => r("sharedBenefit") * (1 - pct(r("companySharePct"))));

const lampIds = lightingRows.map((_, i) => `lamp${i + 1}`);
rule("lamp5CountUsed", "新增灯具类别改造数量", "盏/支", "勾选该灯具类别或填报参数时计入数量", (r, s, text) => {
  const count = s("lamp5Count");
  if (Number.isFinite(count)) return count;
  if (["Name", "Count", "BeforeW", "AfterW", "UnitCost", "Hours"].some(suffix => text(`lamp5${suffix}`))) return r("lamp5Count");
  return 0;
});
const lampCountField = (id: string) => id === "lamp5" ? "lamp5CountUsed" : `${id}Count`;
for (const [index, name] of lightingRows.entries()) {
  const prefix = lampIds[index];
  rule(`${prefix}Cost`, `${name}设备投资`, "元", "改造数量 × 含税单价", r => {
    const count = r(`${prefix}Count`);
    return count === 0 ? 0 : count * r(`${prefix}UnitCost`);
  });
}
rule("lightingRetrofitCount", "拟改造灯具数量", "盏/支", "Σ 各类灯具改造数量", r => sum(lampIds.map(id => r(lampCountField(id)))));
rule("lightingEquipmentCost", "灯具设备投资合计", "元", "Σ 各类灯具设备投资", r =>
  sum(lampIds.map(id => r(lampCountField(id)) === 0 ? 0 : r(`${id}Cost`))));
scaled("lightingEquipmentCostWan", "灯具设备投资合计", "元", "lightingEquipmentCost", 1, "按元计列");
rule("lightingInvestmentUsed", "照明改造投资", "元", "已确认的照明改造总投资，或灯具设备投资合计加安装及配套费用", (r, _, __, hasInput) =>
  hasInput("lightingInvestment") ? r("lightingInvestment") : r("lightingEquipmentCost") + r("lightingInstallationCost"));
for (const [id, label, suffix] of [["lightingBeforeKw", "纳入改造灯具总输入功率", "BeforeW"], ["lightingAfterKw", "改造后灯具总输入功率", "AfterW"]] as const) {
  rule(id, label, "kW", "Σ（单灯功率 × 数量）÷ 1,000", r => sum(lampIds.map(lamp => {
    const count = r(lampCountField(lamp));
    return count === 0 ? 0 : count * r(`${lamp}${suffix}`);
  })) / 1000);
}
rule("lightingDeltaKw", "照明减少输入功率", "kW", "改造范围原总功率 − 改造后总功率", r => r("lightingBeforeKw") - r("lightingAfterKw"));
partShare("lightingLegacyPct", "低效在役灯具占比", "lightingLegacyCount", "lightingCount", "低效灯具数量 ÷ 现有灯具总数 × 100%");
rule("lightingEquivalentHours", "照明年等效运行时长", "h", "项目确认的等效时长；或改造范围照明用电量 ÷ 原总功率", (r, _, __, hasInput) => {
  if (hasInput("lightingHours")) return r("lightingHours");
  const sameScope = !hasInput("lightingRetrofitBaselineKwh") && r("lightingRetrofitCount") === r("lightingCount");
  const baseline = !sameScope
    ? r("lightingRetrofitBaselineKwh") : r("lightingKwh");
  return validAnnualHours(fraction(baseline, r("lightingBeforeKw")));
});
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

rule("solarDcCapacity", "组件直流标称容量合计", "kWp", "组件数量 × 单块组件标称功率（Wp）÷ 1,000", r =>
  pvDcCapacityKw(r("solarPanelCount"), r("solarPanelWp")));
rule("solarGenerationCapacity", "光伏发电测算容量", "kWp", "优先采用组件配置的直流标称容量，配置待定时采用拟定装机容量", (r, s, _, hasInput) => {
  const count = s("solarPanelCount"), watts = s("solarPanelWp");
  if ((hasInput("solarPanelCount") && !Number.isFinite(count)) || (hasInput("solarPanelWp") && !(watts > 0))) return r("solarDcCapacity");
  return optional(r("solarDcCapacity"), r("solarCapacityKw"));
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
amount("solarGenerationKwh", "光伏年可发电量", "kWh", "solarGenerationCapacity", "solarEquivalentHours", "装机容量 × 年等效利用小时数");
scaled("solarGenerationWan", "光伏年可发电量", "万kWh", "solarGenerationKwh", .0001, "可发电量（kWh）÷ 10,000");
rule("solarSelfUseKwh", "光伏自用电量", "kWh", "预计年发电量 × 自用率", r => {
  const generation = r("solarGenerationKwh");
  return generation === 0 ? 0 : generation * pct(r("solarSelfUsePct"));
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

amount("rainTotalUnits", "雨水回收设备数量", "套", "rainBuildings", "rainUnitsPerBuilding", "配置楼栋数量 × 每栋套数");
amount("rainTotalVolume", "雨水回收公称总容积", "m³", "rainTotalUnits", "rainTankVolume", "配置总套数 × 每套公称容积");
rule("rainSavedWater", "雨水回收年节水量", "m³", "取基准年用水量 × 目标节水率、有效雨水回用量、可替代自来水需求三者较小值", r => {
  const rate = pct(r("waterTargetPct"));
  return rate === 0 ? 0 : Math.min(r("baselineWater") * rate, r("rainEffectiveReuseM3"), r("rainReplaceableDemandM3"));
});
amount("rainWaterValue", "雨水回收年节约水费", "元", "rainSavedWater", "basisWaterPrice", "年节水量 × 测算水价");
scaled("rainWaterValueWan", "雨水回收年节约水费", "元", "rainWaterValue", 1, "按元计列");

rule("heatingSavedGj", "气候补偿年节热量", "GJ", "基准年供热量 × 设计目标节热率", r => {
  const rate = pct(r("heatingTargetPct"));
  return rate === 0 ? 0 : r("baselineHeat") * rate;
});
rule("heatingSavingCoal", "气候补偿年节约标煤量", "tce", "节热量 × 热力折标煤系数 ÷ 1,000", r => converted(r, "heatingSavedGj", "heatCoalFactor"));
rule("heatingSavingCarbon", "气候补偿年减碳量", "tCO₂", "节热量 × 供热碳排放因子 ÷ 1,000", r => converted(r, "heatingSavedGj", "heatCarbonFactor"));
function heatSavingCost(read: NumberReader, hasInput: InputPresence, text: (field: string) => string, volume: string, contractValue: string) {
  if (hasInput(contractValue)) return read(contractValue);
  const heat = read(volume);
  if (heat === 0) return 0;
  const billing = text("heatBillingMode");
  const areaRates = hasInput("heatingSeasonPrice") || hasInput("heatingDailyPrice");
  return /^(?:按)?(?:热量|计量)/u.test(billing) || (!billing && !areaRates) ? heat * read("heatPrice") : read(contractValue);
}
rule("heatingSavingCost", "气候补偿年节约热费", "元", "按合同实际可兑现的收益；按热量计价时用节热量 × 热量单价", (r, _, t, hasInput) => heatSavingCost(r, hasInput, t, "heatingSavedGj", "heatRealizableSavingWan"));

efficiency("transformerLoadCalculatedPct", "按计量推算的变压器负载系数", "%", "transformerActualKva", "transformerCapacity", "实际负载 ÷ 额定容量 × 100%");
rule("transformerLoadUsedPct", "损耗测算用等效负载率", "%", "优先取实测等效负载率，或按实际负载与容量折算", (r, _, __, hasInput) =>
  hasInput("transformerLoadPct") ? r("transformerLoadPct") : r("transformerLoadCalculatedPct"));
efficiency("transformerEfficiency", "变压器效率", "%", "transformerOutputKw", "transformerInputKw", "输出功率 ÷ 输入功率 × 100%");
efficiency("powerFactor", "功率因数", "", "transformerActiveKw", "transformerApparentKva", "有功功率 ÷ 视在功率", 1);
for (const [id, label, suffix] of [["transformerLossBefore", "原变压器年损耗电量", "Old"], ["transformerLossAfter", "新变压器年损耗电量", "New"]] as const) {
  rule(id, label, "kWh", "（空载损耗＋额定负载损耗×负载率²）×年带电时间×更换数量÷1,000", r => {
    const count = r("transformerRetrofitCount");
    if (count === 0) return 0;
    const load = pct(r("transformerLoadUsedPct"));
    return (r(`transformer${suffix}IdleW`) + r(`transformer${suffix}LoadW`) * load ** 2) * r("transformerHours") * count / 1000;
  });
}
rule("transformerSavingKwh", "变压器年节电量", "kWh", "原损耗电量 − 新损耗电量", r => r("transformerLossBefore") - r("transformerLossAfter"));
scaled("transformerLossBeforeWan", "原变压器年损耗电量", "万kWh", "transformerLossBefore", .0001, "原年损耗电量（kWh）÷ 10,000");
scaled("transformerLossAfterWan", "新变压器年损耗电量", "万kWh", "transformerLossAfter", .0001, "新年损耗电量（kWh）÷ 10,000");
scaled("transformerSavingWan", "变压器年节电量", "万kWh", "transformerSavingKwh", .0001, "变压器年节电量（kWh）÷ 10,000");
rule("transformerSavingCoal", "变压器年节约标煤量", "tce", "年节电量 × 电力折标煤系数 ÷ 1,000", r => coalElectricity(r, "transformerSavingKwh"));
rule("transformerSavingCarbon", "变压器年减碳量", "tCO₂", "年节电量 × 电网排放因子 ÷ 1,000", r => converted(r, "transformerSavingKwh", "electricityCarbonFactor"));
rule("transformerBasisSavingKwh", "纳入基准范围的变压器年节电量", "kWh", "原变压器损耗计入购电基准时纳入技改节电量", (r, _, text) => {
  const savings = r("transformerSavingKwh");
  if (savings === 0) return 0;
  const included = text("transformerInBaseline");
  return included === "否" ? 0 : included === "是" ? savings : NaN;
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
savingsRatio("annualElectricitySavingsPct", "外购电量下降率", "annualElectricitySaving", "baselineElectricity", "外购电量减少量 ÷ 基准年用电量 × 100%");
rule("annualWaterSaving", "年节水量", "m³", "雨水回收年节水量＋其他措施节水量，校验不超过用水基准", (r, _, __, hasInput) =>
  atMost(r("rainSavedWater") + inputOrDefault(r, hasInput, "otherSavingsWaterM3"), r("baselineWater")));
rule("annualHeatSaving", "年节热量", "GJ", "气候补偿年节热量＋其他措施节热量，校验不超过用热基准", (r, _, __, hasInput) =>
  atMost(r("heatingSavedGj") + inputOrDefault(r, hasInput, "otherSavingsHeatGj"), r("baselineHeat")));
savingsRatio("waterSavingsPct", "节水率", "annualWaterSaving", "baselineWater", "年节水量 ÷ 基准年用水量 × 100%");
savingsRatio("heatSavingsPct", "节热率", "annualHeatSaving", "baselineHeat", "年节热量 ÷ 基准年供热量 × 100%");
function otherMeasuresExcluded(text: (field: string) => string, hasInput: InputPresence) {
  const field = hasInput("otherMeasuresSelected") ? "otherMeasuresSelected" : "otherMeasures";
  return hasInput(field) && /^(?:否|无|不适用|未采用|不采用|未选用|(?:无|未列|未采用|未选用)其他(?:独立)?(?:技术|改造)措施)$/u.test(text(field));
}

rule("otherSavingsElectricityWan", "其他措施年减少购电量", "万kWh", "其他措施年节电量（kWh）÷ 10,000，明确未选用时不适用", (r, _, text, hasInput) =>
  !hasInput("otherSavingsElectricityKwh") && otherMeasuresExcluded(text, hasInput) ? notApplicable : r("otherSavingsElectricityKwh") / 10000);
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
ratio("baselineWaterPerPerson", "基准年人均用水量", "m³/人", "baselineWater", "occupants", "同范围基准年总用水量 ÷ 基准年日平均用能人数");
rule("retrofitWaterPerPerson", "改造后人均用水量", "m³/人", "改造后总用水量 ÷ 同期日平均用能人数", (r, _, __, hasInput) =>
  fraction(r("retrofitWater"), hasInput("retrofitOccupants") ? r("retrofitOccupants") : r("occupants")));
for (const [id, label, baseline, retrofit] of [
  ["retrofitEnergyIntensitySavingsPct", "单位建筑面积能耗下降率", "energyIntensity", "retrofitEnergyIntensity"],
  ["carbonIntensitySavingsPct", "单位建筑面积碳排放下降率", "carbonIntensity", "retrofitCarbonIntensity"],
  ["waterPerPersonSavingsPct", "人均用水量下降率", "baselineWaterPerPerson", "retrofitWaterPerPerson"],
] as const) rule(id, label, "%", "（基准年强度 − 改造后同口径强度）÷ 基准年强度 × 100%", r => changeRate(r(baseline) - r(retrofit), r(baseline)));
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

for (const id of [...investmentRows, "other"]) {
  if (id === "lighting") continue;
  const input = `${id}Investment`;
  const label = officeFields.get(input)!.label;
  scaled(`${input}Used`, label, "元", input, 1, "取相应技术措施已填写的投资金额");
}
const investmentField = (id: string) => `${id}InvestmentUsed`;
rule("investmentSubtotal", "分项投资合计", "元", "Σ 已纳入方案的分项投资，或投资运营测算中的建安与设备投资合计", (r, s, _, hasInput) => {
  const subtotal = sum(investmentRows.map(id => r(investmentField(id)))) + inputOrDefault(r, hasInput, "otherInvestment");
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
rule("technologyCount", "实施技术措施数量", "项", "已填报且投资为正的分项数量", (r, _, __, hasInput) => {
  const investments = investmentRows.map(id => r(investmentField(id)));
  const other = inputOrDefault(r, hasInput, "otherInvestment");
  return investments.every(Number.isFinite) && Number.isFinite(other) ? investments.filter(value => value > 0).length + (other > 0 ? 1 : 0) : NaN;
});
for (const id of [...investmentRows, "other"]) partShare(`${id}InvestmentPct`, `${officeFields.get(investmentField(id))?.label}占比`, investmentField(id), "proposalTotalInvestment", "分项投资 ÷ 前期方案总投资 × 100%");
ratio("contingencyInvestmentPct", "基本预备费占比", "%", "proposalContingencyCost", "proposalTotalInvestment", "基本预备费 ÷ 前期方案总投资 × 100%", 100);

amount("annualElectricitySavingCost", "年节约电费", "元", "annualElectricitySaving", "basisElectricityPrice", "减少外购电量 × 测算电价");
amount("annualWaterSavingCost", "年节约水费", "元", "annualWaterSaving", "basisWaterPrice", "年节水量 × 测算水价");
rule("otherHeatingSavingCost", "其他措施年节约热费", "元", "按合同实际可兑现的收益；按热量计价时用节热量 × 热量单价", (r, _, t, hasInput) => {
  if (!hasInput("otherSavingsHeatGj") && !hasInput("otherHeatRealizableSavingWan")) return 0;
  return heatSavingCost(r, hasInput, t, "otherSavingsHeatGj", "otherHeatRealizableSavingWan");
});
rule("annualHeatSavingCost", "年节约热费", "元", "汇总各项措施按合同可兑现的热费节约，按量估计时校核节热量", (r, _, __, hasInput) => {
  const heating = r("heatingSavingCost"), other = r("otherHeatingSavingCost");
  const total = heating + other;
  if (!Number.isFinite(total)) return NaN;
  const usesVolume = (heating !== 0 && !hasInput("heatRealizableSavingWan")) || (other !== 0 && !hasInput("otherHeatRealizableSavingWan"));
  return !usesVolume || Number.isFinite(r("annualHeatSaving")) ? total : NaN;
});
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
rule("staticPayback", "静态投资回收期", "年", "累计净现金流首次回收时按当年净现金流量折算；尚无现金流量时按总投资 ÷ 年节约费用估算", (r, s, text) => {
  if (text("annualCashFlows") || text("_financeProjectCashFlows")) return cashPayback(...projectCashFlows(r, s, text));
  const investment = r("totalInvestment"), netSavings = r("annualProjectSaving");
  return Number.isFinite(investment) && Number.isFinite(netSavings) && netSavings <= 0 ? notApplicable : fraction(investment, netSavings);
});
for (const [id, savings] of paybackMeasures) {
  rule(`${id}Payback`, `${officeFields.get(`${id}Investment`)?.label}回收期`, "年", "分项投资 ÷ 可兑现的年净节约费用（扣除新增运维成本）", (r, _, __, hasInput) => {
    const netKey = `${id}NetSavingWan`;
    const net = hasInput(netKey) ? r(netKey) : r(savings) - inputOrDefault(r, hasInput, `${id}IncrementalOpexWan`);
    const investment = r(investmentField(id));
    return Number.isFinite(investment) && Number.isFinite(net) && net <= 0 ? notApplicable : fraction(investment, net);
  });
}

function projectCashFlows(r: NumberReader, s: NumberReader, text: (field: string) => string): [number, number[]] {
  const projected = text("_financeProjectCashFlows");
  const manual = text("annualCashFlows");
  if (projected && !manual) return [s("_financeInitialProject"), parseCashFlowSeries(projected)];
  return [r("totalInvestment"), parseCashFlowSeries(manual)];
}
rule("netPresentValue", "净现值（NPV）", "元", "Σ 各年净现金流量现值 − 初始投资", (r, s, text) => netPresentValue(...projectCashFlows(r, s, text), r("discountPct") / 100));
rule("discountedPayback", "动态投资回收期", "年", "累计现金流量现值首次回收时，按上一年尚未收回金额 / 当年净现金流量现值折算", (r, s, text) => cashPayback(...projectCashFlows(r, s, text), r("discountPct") / 100));
rule("internalRateOfReturn", "内部收益率（IRR）", "%", "使净现值为零的折现率（要求现金流仅发生一次正负转换）", (r, s, text) => internalRate(...projectCashFlows(r, s, text)));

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

const wholeCount = /^(?:(?:building|electricMeter|waterMeter|heatMeter|ac|acSmall|acLarge|exchanger|lightingGroup|lighting|lightingLegacy|solarPanel|solarInverter|monitorGateway|transformer|transformerRetrofit|lamp[1-5])Count|meter\d+(?:Target|Installed)|rainBuildings|rainUnitsPerBuilding|serviceStaff)$/u;
const annualHours = /^(?:lightingHours|lamp[1-5]Hours|solarEquivalentHours|transformerHours)$/u;
const calendarYear = /^(?:baselineYear|targetYear|historyYear[1-3])$/u;
const signedAmount = /^(?:discountPct|serviceAdjustmentPct|annualNetSaving|otherSavings(?:ElectricityKwh|HeatGj|WaterM3)|(?:lighting|solar|water|heating|transformer|other)NetSavingWan|(?:heat|otherHeat)RealizableSavingWan)$/u;
const boundedPercent = /^(?:serviceRiskPct|companySharePct|solarSelfUsePct|waterTargetPct|heatingTargetPct|transformerLoadPct|contingencyPct)$/u;

export function calculateOfficeFields(values: Record<string, string>): EnergyCalculations {
  const calculated = new Map<string, EnergyCalculation>();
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
  function compute(id: string): EnergyCalculation {
    const existing = calculated.get(id);
    if (existing) return existing;
    const { label, unit, expression, run, display } = rules.get(id)!;
    const missing = new Set<string>();
    const read: NumberReader = field => {
      if (isOfficeCalculatedField(field)) {
        const result = compute(field);
        if (result.value != null) return result.value;
        for (const key of result.missing) missing.add(key);
        return NaN;
      }
      const stated = supplied(field);
      if (Number.isFinite(stated)) return stated;
      missing.add(field);
      return NaN;
    };
    const text = (field: string) => {
      const value = getText(field);
      if (!value) missing.add(field);
      return value;
    };
    const raw = run(read, supplied, text, hasInput);
    const value = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
    const displayValue = typeof raw === "object" ? raw.displayValue : value !== null ? display?.(value) : undefined;
    const result = { label, unit, expression, value, missing: value === null && !displayValue ? [...missing] : [], ...(displayValue && { displayValue }) };
    calculated.set(id, result);
    return result;
  }
  for (const id of rules.keys()) compute(id);
  return Object.fromEntries(calculated);
}
