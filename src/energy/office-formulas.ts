import type { EnergyCalculation, EnergyCalculations } from "./types.js";
import { investmentRows, lightingRows, meterRows, officeField, officeFields } from "./office-fields.js";
import { cashPayback, internalRate, netPresentValue, parseCashFlowSeries, parseFinanceNumber as parseOfficeNumber } from "./finance-math.js";

type NumberReader = (field: string) => number;
type Rule = {
  label: string;
  unit: string;
  expression: string;
  run: (read: NumberReader, supplied: NumberReader, text: (field: string) => string) => number;
};

const rules = new Map<string, Rule>();
function rule(id: string, label: string, unit: string, expression: string, run: Rule["run"]) {
  officeField(id, label, unit);
  rules.set(id, { label, unit, expression, run });
}

const sum = (numbers: number[]) => numbers.reduce((total, value) => total + value, 0);
const fraction = (numerator: number, denominator: number) => denominator > 0 ? numerator / denominator : NaN;
const pct = (value: number) => value >= 0 && value <= 100 ? value / 100 : NaN;
const optional = (value: number, fallback = 0) => Number.isFinite(value) ? value : fallback;
const average = (numbers: number[]) => sum(numbers) / numbers.length;
const sequence = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);

function scaled(id: string, label: string, unit: string, input: string, scale: number, expression: string) {
  rule(id, label, unit, expression, read => read(input) * scale);
}
function ratio(id: string, label: string, unit: string, numerator: string, denominator: string, expression: string, scale = 1) {
  rule(id, label, unit, expression, read => fraction(read(numerator), read(denominator)) * scale);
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

function annualBasis(provided: NumberReader, field: string, historyField: string, multiplier = 1) {
  const input = provided(field), year = provided("baselineYear");
  if (Number.isFinite(input)) return input;
  if (!Number.isFinite(year)) return NaN;
  const matching = [1, 2, 3].filter(index => provided(`historyYear${index}`) === year);
  return matching.length === 1 ? provided(`${historyField}${matching[0]}`) * multiplier : NaN;
}

for (const [id, label, prefix, unit] of [
  ["historyElectricityAverage", "三年平均年用电量", "historyElectricity", "万kWh"],
  ["historyElectricityCostAverage", "三年平均年电费", "historyElectricityCost", "万元"],
  ["historyWaterAverage", "三年平均年用水量", "historyWater", "万m³"],
  ["historyWaterCostAverage", "三年平均年水费", "historyWaterCost", "万元"],
  ["salaryAverage", "三年平均工资及福利", "historySalary", "元/年"],
] as const) rule(id, label, unit, "三年合计 ÷ 3", read => average(sequence(prefix, 3).map(read)));

rule("repairAverage", "最近两年平均维修费用", "元/年", "后两年维修费用合计 ÷ 2", r => average([r("historyRepair2"), r("historyRepair3")]));
scaled("repairAverageWan", "最近两年平均维修费用", "万元/年", "repairAverage", .0001, "维修费用（元）÷ 10,000");
scaled("repair2Wan", "维修费用（第2年）", "万元", "historyRepair2", .0001, "维修费用（元）÷ 10,000");
scaled("repair3Wan", "维修费用（第3年）", "万元", "historyRepair3", .0001, "维修费用（元）÷ 10,000");
scaled("salaryAnnualWan", "平均年工资及福利", "万元/年", "salaryAverage", .0001, "平均年工资及福利（元）÷ 10,000");
rule("weightedElectricityPrice", "三年电量加权平均电价", "元/kWh", "三年电费合计 ÷ 三年用电量合计；缺少完整账单时采用项目确认电价", r => optional(fraction(r("historyElectricityCostAverage"), r("historyElectricityAverage")), r("electricityPrice")));
rule("weightedWaterPrice", "三年水量加权平均水价", "元/m³", "三年水费合计 ÷ 三年用水量合计；缺少完整账单时采用项目确认水价", r => optional(fraction(r("historyWaterCostAverage"), r("historyWaterAverage")), r("waterPrice")));
rule("baselineElectricity", "基准年用电量", "kWh", "基准年实报电量；或对应年度账单；或完整月度电量之和", (r, supplied) => {
  const historical = annualBasis(supplied, "electricityKwh", "historyElectricity", 10000);
  return Number.isFinite(historical) ? historical : r("electricityKwh") || r("electricityMonthTotal");
});
rule("baselineWater", "基准年用水量", "m³", "基准年实报用水量；或对应年度账单；或完整月度用水量之和", (r, supplied) => {
  const historical = annualBasis(supplied, "waterM3", "historyWater", 10000);
  return Number.isFinite(historical) ? historical : r("waterM3") || r("waterMonthTotal");
});
rule("baselineElectricityCost", "基准年电费", "元", "基准年实报电费；或对应年度账单 × 10,000", (r, supplied) => {
  const value = annualBasis(supplied, "electricityCost", "historyElectricityCost", 10000);
  return Number.isFinite(value) ? value : r("electricityCost");
});
rule("baselineWaterCost", "基准年水费", "元", "基准年实报水费；或对应年度账单 × 10,000", (r, supplied) => {
  const value = annualBasis(supplied, "waterCost", "historyWaterCost", 10000);
  return Number.isFinite(value) ? value : r("waterCost");
});
rule("baselineElectricityPrice", "基准年平均电价", "元/kWh", "基准年账单电费 ÷ 基准年电量", r => fraction(r("baselineElectricityCost"), r("baselineElectricity")));
rule("basisElectricityPrice", "测算电价", "元/kWh", "优先使用项目确认电价，再以三年加权电价或基准年平均电价折算", (r, supplied) => {
  const stated = supplied("electricityPrice");
  if (Number.isFinite(stated)) return stated;
  const weighted = r("weightedElectricityPrice");
  if (Number.isFinite(weighted)) return weighted;
  return r("baselineElectricityPrice");
});
rule("basisWaterPrice", "测算水价", "元/m³", "优先使用项目确认水价，再以三年加权水价或基准年平均水价折算", (r, supplied) => {
  const stated = supplied("waterPrice");
  if (Number.isFinite(stated)) return stated;
  const weighted = r("weightedWaterPrice");
  if (Number.isFinite(weighted)) return weighted;
  return fraction(r("baselineWaterCost"), r("baselineWater"));
});

for (const [prefix, annual, label, unit] of [["electricity", "baselineElectricity", "用电量", "kWh"], ["water", "baselineWater", "用水量", "m³"]] as const) {
  rule(`${prefix}MonthTotal`, `各月${label}合计`, unit, `Σ 各月${label}`, r => sum(sequence(`${prefix}Month`, 12).map(r)));
  for (let month = 1; month <= 12; month++) {
    ratio(`${prefix}Share${month}`, `${month}月${label}占比`, "%", `${prefix}Month${month}`, annual, `该月${label} ÷ 基准年${label} × 100%`, 100);
  }
}
rule("summerElectricity", "6—8月用电量", "kWh", "6—8月用电量合计", r => sum([6, 7, 8].map(month => r(`electricityMonth${month}`))));
ratio("summerElectricityPct", "6—8月用电占比", "%", "summerElectricity", "baselineElectricity", "6—8月用电量 ÷ 全年用电量 × 100%", 100);
rule("highWaterTotal", "用水旺季用水量", "m³", "项目核定旺季用水量，或按确认的月份范围汇总月度用水量", (r, supplied, text) => {
  const stated = supplied("highWaterM3");
  if (Number.isFinite(stated)) return stated;
  const range = /^(1[0-2]|[1-9])月?\s*[-—–至~～]\s*(1[0-2]|[1-9])月?$/u.exec(text("highWaterMonths"));
  if (!range) return r("highWaterM3");
  const start = Number(range[1]), end = Number(range[2]);
  const months = Array.from({ length: ((end + 12 - start) % 12) + 1 }, (_, index) => ((start - 1 + index) % 12) + 1);
  return sum(months.map(month => r(`waterMonth${month}`)));
});
ratio("highWaterPct", "用水旺季水量占比", "%", "highWaterTotal", "baselineWater", "旺季用水量 ÷ 全年用水量 × 100%", 100);
ratio("perPersonWater", "人均年用水量", "m³/人", "baselineWater", "occupants", "基准年用水量 ÷ 用能人数");
ratio("electricityIntensity", "单位建筑面积电耗", "kWh/㎡", "baselineElectricity", "buildingArea", "基准年用电量 ÷ 建筑面积");
ratio("greenWaterPct", "绿化用水量占比", "%", "greenWaterM3", "baselineWater", "绿化用水量 ÷ 基准年用水量 × 100%", 100);
export const meteredUse = ["hvacKwh", "lightingKwh", "officeKwh", "pumpKwh", "miscElectricityKwh", "distributionKwh"];
for (const id of meteredUse) ratio(`${id}Share`, `${officeFields.get(id)?.label}占比`, "%", id, "baselineElectricity", "分项用电量 ÷ 全年用电量 × 100%", 100);
rule("meteredElectricityTotal", "分项电量合计", "kWh", "Σ 分项用电量", r => sum(meteredUse.map(r)));
for (const [i, name] of meterRows.entries()) {
  const prefix = `meter${i + 1}`;
  ratio(`${prefix}Pct`, `${name}配备率`, "%", `${prefix}Installed`, `${prefix}Target`, "已装数量 ÷ 应装数量 × 100%", 100);
  rule(`${prefix}Gap`, `${name}缺口`, "块", "应装数量减已装数量（最小为零）", r => Math.max(0, r(`${prefix}Target`) - r(`${prefix}Installed`)));
}

rule("heatingCostCalculated", "按面积及采暖期估算的年热费", "元", "供热单价 × 供热面积 × 采暖期天数", r => r("heatingDailyPrice") * r("heatingArea") * r("heatingDays"));
rule("basisHeatCost", "基准年热费", "元", "账单热费，或依据面积与供暖期核算", (r, supplied) => {
  const value = annualBasis(supplied, "heatCost", "historyHeatCost", 10000);
  return Number.isFinite(value) ? value : r("heatingCostCalculated");
});
rule("heatingAreaFee", "单位面积热费", "元/㎡", "每日单位面积热费 × 采暖期天数", r => r("heatingDailyPrice") * r("heatingDays"));
ratio("heatFromInvoice", "按账单折算年供热量", "GJ", "basisHeatCost", "heatPrice", "年供热费用 ÷ 单位热量热价");
rule("baselineHeat", "基准年供热量", "GJ", "实测供热量；或对应年度热量；或按账单折算", (r, supplied) => {
  const value = annualBasis(supplied, "heatGj", "historyHeat");
  return Number.isFinite(value) ? value : r("heatFromInvoice");
});
scaled("basisHeatCostWan", "基准年供热费用", "万元", "basisHeatCost", .0001, "基准年供热费用（元）÷ 10,000");
scaled("gasolineCostWan", "公务车辆汽油费用", "万元", "gasolineCost", .0001, "汽油费用（元）÷ 10,000");

rule("electricityCoalFactorUsed", "电力折标准煤计算系数", "kgce/kWh", "优先采用项目确认的系数；未填写时按方案模板电力当量值 0.1229 kgce/kWh", (_, supplied) => optional(supplied("electricityCoalFactor"), .1229));
function coalElectricity(read: NumberReader, field: string) {
  return read(field) * read("electricityCoalFactorUsed") / 1000;
}
function converted(read: NumberReader, field: string, factor: string) {
  const quantity = read(field);
  return quantity === 0 ? 0 : quantity * read(factor) / 1000;
}
for (const i of [1, 2, 3]) {
  rule(`historyCoal${i}`, `第${i}年电力折标煤`, "tce", "用电量 × 电力折标煤系数（未填写时取模板当量值 0.1229 kgce/kWh）", r => 10000 * coalElectricity(r, `historyElectricity${i}`));
  rule(`operationsTotal${i}`, `第${i}年运维费用合计`, "元", "工资及福利＋维修费用", r => r(`historySalary${i}`) + r(`historyRepair${i}`));
}
rule("historyCoalAverage", "三年平均电力折标煤", "tce", "三年折标煤合计 ÷ 3", r => average(sequence("historyCoal", 3).map(r)));
rule("operationsTotalAverage", "平均运维费用合计", "元/年", "三年平均工资及福利＋最近两年平均维修费用", r => r("salaryAverage") + r("repairAverage"));
rule("baselineCoal", "基准年综合能耗", "tce", "Σ 能源用量 × 对应折标煤系数 ÷ 1,000", r => coalElectricity(r, "baselineElectricity") + converted(r, "baselineHeat", "heatCoalFactor") + converted(r, "gasM3", "gasCoalFactor") + converted(r, "gasolineL", "gasolineCoalFactor"));
ratio("energyIntensity", "单位建筑面积能耗", "kgce/㎡", "baselineCoal", "buildingArea", "基准年综合能耗 × 1,000 ÷ 建筑面积", 1000);
ratio("perPersonEnergy", "人均综合能耗", "kgce/人", "baselineCoal", "occupants", "基准年综合能耗 × 1,000 ÷ 用能人数", 1000);
rule("noHeatEnergyIntensity", "单位面积非供暖能耗", "kgce/㎡", "扣除供暖与交通工具之后的能耗 ÷ 建筑面积", r => 1000 * fraction(coalElectricity(r, "baselineElectricity") + converted(r, "gasM3", "gasCoalFactor") - r("heatingSupplementCoal"), r("buildingArea")));
amount("correctedEnergyIntensity", "修正后单位面积非供暖能耗", "kgce/㎡", "noHeatEnergyIntensity", "areaCorrectionFactor", "非供暖单位面积能耗 × 面积指标修正系数");
rule("baselineCarbon", "基准年碳排放", "tCO₂", "Σ 能源用量 × 对应碳排放因子 ÷ 1,000", r => converted(r, "baselineElectricity", "electricityCarbonFactor") + converted(r, "baselineHeat", "heatCarbonFactor") + converted(r, "gasM3", "gasCarbonFactor") + converted(r, "gasolineL", "gasolineCarbonFactor"));
ratio("carbonIntensity", "单位建筑面积碳排放", "kgCO₂/㎡", "baselineCarbon", "buildingArea", "基准年碳排放 × 1,000 ÷ 建筑面积", 1000);

rule("contractAdjustedFee", "按合同系数调整的能源托管费", "元", "基准能源费用 ×（1＋调整系数）", r => {
  const adjustment = 1 + r("serviceAdjustmentPct") / 100;
  return adjustment >= 0 ? r("serviceBaseEnergyCost") * adjustment : NaN;
});
amount("serviceAnnualStaffCost", "托管范围内人员工资及福利", "万元", "serviceStaff", "serviceStaffCost", "托管人数 × 人均工资及福利");
rule("serviceSubtotal", "托管基础费用小计", "万元", "三年平均电费＋平均水费＋纳入托管的热费＋人员费＋维修费", (r, s) => r("historyElectricityCostAverage") + r("historyWaterCostAverage") + optional(s("serviceHeatCost")) + r("serviceAnnualStaffCost") + r("repairAverageWan"));
rule("serviceRiskCost", "风险与管理费", "万元", "托管基础费用小计 × 风险与管理费率", r => r("serviceSubtotal") * pct(r("serviceRiskPct")));
rule("serviceFee", "年度托管费", "万元", "托管基础费用小计＋风险与管理费", r => r("serviceSubtotal") + r("serviceRiskCost"));
export const serviceLineIds = ["historyElectricityCostAverage", "historyWaterCostAverage", "serviceHeatCost", "serviceAnnualStaffCost", "repairAverageWan", "serviceRiskCost"];
for (const [index, id] of serviceLineIds.entries()) ratio(`serviceLine${index + 1}Pct`, `${officeFields.get(id)?.label}占年度托管费比例`, "%", id, "serviceFee", "分项费用 ÷ 年度托管费 × 100%", 100);
ratio("companyShareCalculatedPct", "按投资占比推算的服务方分享比例", "%", "companyInvestment", "totalInvestment", "节能服务公司投资额 ÷ 项目总投资 × 100%", 100);
rule("ownerSharePct", "合同业主方效益分享比例", "%", "100% − 合同约定服务方分享比例", r => (1 - pct(r("companySharePct"))) * 100);
rule("serviceCompanyBenefit", "节能服务公司收益", "元", "可分享节能效益 × 合同约定服务方分享比例", r => r("sharedBenefit") * pct(r("companySharePct")));
rule("ownerBenefit", "用能单位节能收益", "元", "可分享节能效益 ×（1 − 合同约定服务方分享比例）", r => r("sharedBenefit") * (1 - pct(r("companySharePct"))));

const lampIds = lightingRows.map((_, i) => `lamp${i + 1}`);
for (const [index, name] of lightingRows.entries()) {
  const prefix = lampIds[index];
  rule(`${prefix}Cost`, `${name}设备投资`, "元", "改造数量 × 含税单价", r => {
    const count = r(`${prefix}Count`);
    return count === 0 ? 0 : count * r(`${prefix}UnitCost`);
  });
}
rule("lightingRetrofitCount", "拟改造灯具数量", "盏/支", "Σ 各类灯具改造数量", r => sum(lampIds.map(id => r(`${id}Count`))));
rule("lightingEquipmentCost", "灯具设备投资合计", "元", "Σ 各类灯具设备投资", r => sum(lampIds.map(id => r(`${id}Cost`))));
for (const [id, label, suffix] of [["lightingBeforeKw", "纳入改造灯具总输入功率", "BeforeW"], ["lightingAfterKw", "改造后灯具总输入功率", "AfterW"]] as const) {
  rule(id, label, "kW", "Σ（单灯功率 × 数量）÷ 1,000", r => sum(lampIds.map(lamp => {
    const count = r(`${lamp}Count`);
    return count === 0 ? 0 : count * r(`${lamp}${suffix}`);
  })) / 1000);
}
rule("lightingDeltaKw", "照明减少输入功率", "kW", "改造范围原总功率 − 改造后总功率", r => r("lightingBeforeKw") - r("lightingAfterKw"));
ratio("lightingLegacyPct", "低效在役灯具占比", "%", "lightingLegacyCount", "lightingCount", "低效灯具数量 ÷ 现有灯具总数 × 100%", 100);
rule("lightingEquivalentHours", "照明年等效运行时长", "h", "项目确认的等效时长；或改造范围照明用电量 ÷ 原总功率", (r, s) => {
  const stated = s("lightingHours");
  return Number.isFinite(stated) ? stated : fraction(r("lightingKwh"), r("lightingBeforeKw"));
});
rule("lightingSavingKwh", "照明年节电量", "kWh", "改造范围功率差 × 年等效运行时长", r => {
  const power = r("lightingDeltaKw");
  return power === 0 ? 0 : power * r("lightingEquivalentHours");
});
scaled("lightingSavingWan", "照明年节电量", "万kWh", "lightingSavingKwh", .0001, "照明年节电量（kWh）÷ 10,000");
rule("lightingSavingCoal", "照明年节约标煤量", "tce", "照明年节电量 × 电力折标煤系数 ÷ 1,000", r => coalElectricity(r, "lightingSavingKwh"));
rule("lightingSavingCarbon", "照明年减碳量", "tCO₂", "照明年节电量 × 电网排放因子 ÷ 1,000", r => converted(r, "lightingSavingKwh", "electricityCarbonFactor"));
amount("lightingSavingCost", "照明年节约电费", "元", "lightingSavingKwh", "basisElectricityPrice", "年节电量 × 测算电价");

amount("solarGenerationKwh", "光伏年发电量", "kWh", "solarCapacityKw", "solarEquivalentHours", "装机容量 × 年等效利用小时数");
scaled("solarGenerationWan", "光伏年发电量", "万kWh", "solarGenerationKwh", .0001, "光伏年发电量（kWh）÷ 10,000");
rule("solarSelfUseKwh", "光伏自用电量", "kWh", "预计年发电量 × 自用率", r => {
  const generation = r("solarGenerationKwh");
  return generation === 0 ? 0 : generation * pct(r("solarSelfUsePct"));
});
scaled("solarSelfUseWan", "光伏自用电量", "万kWh", "solarSelfUseKwh", .0001, "光伏年自用电量（kWh）÷ 10,000");
rule("solarCurtailedWan", "光伏限发电量", "万kWh", "光伏发电量 − 自用电量（全部自用、不外售方案）", r => r("solarGenerationWan") - r("solarSelfUseWan"));
rule("solarSavingCoal", "光伏年节约标煤量", "tce", "减少外购电量 × 电力折标煤系数 ÷ 1,000", r => coalElectricity(r, "solarSelfUseKwh"));
rule("solarSavingCarbon", "光伏年减碳量", "tCO₂", "自发自用电量 × 电网排放因子 ÷ 1,000", r => converted(r, "solarSelfUseKwh", "electricityCarbonFactor"));
amount("solarGenerationValue", "光伏年发电理论价值", "元", "solarGenerationKwh", "basisElectricityPrice", "预计年发电量 × 测算电价");
amount("solarRealizedValue", "光伏自用年减少电费", "元", "solarSelfUseKwh", "basisElectricityPrice", "自用电量 × 测算电价");
efficiency("solarEfficiency", "光伏发电系统效率", "%", "solarActualKwh", "solarTheoryKwh", "实际发电量 ÷ 理论发电量 × 100%");

amount("rainTotalUnits", "雨水回收设备数量", "套", "rainBuildings", "rainUnitsPerBuilding", "配置楼栋数量 × 每栋套数");
amount("rainTotalVolume", "雨水回收公称总容积", "m³", "rainTotalUnits", "rainTankVolume", "配置总套数 × 每套公称容积");
rule("rainSavedWater", "雨水回收年节水量", "m³", "基准年用水量 × 设计目标节水率", r => {
  const rate = pct(r("waterTargetPct"));
  return rate === 0 ? 0 : r("baselineWater") * rate;
});
amount("rainWaterValue", "雨水回收年节约水费", "元", "rainSavedWater", "basisWaterPrice", "年节水量 × 测算水价");
scaled("rainWaterValueWan", "雨水回收年节约水费", "万元", "rainWaterValue", .0001, "年节约水费（元）÷ 10,000");

rule("heatingSavedGj", "气候补偿年节热量", "GJ", "基准年供热量 × 设计目标节热率", r => {
  const rate = pct(r("heatingTargetPct"));
  return rate === 0 ? 0 : r("baselineHeat") * rate;
});
rule("heatingSavingCoal", "气候补偿年节约标煤量", "tce", "节热量 × 热力折标煤系数 ÷ 1,000", r => converted(r, "heatingSavedGj", "heatCoalFactor"));
rule("heatingSavingCarbon", "气候补偿年减碳量", "tCO₂", "节热量 × 供热碳排放因子 ÷ 1,000", r => converted(r, "heatingSavedGj", "heatCarbonFactor"));
amount("heatingSavingCost", "气候补偿年节约热费", "元", "heatingSavedGj", "heatPrice", "可结算节热量 × 单位热量热价");

ratio("transformerLoadCalculatedPct", "按计量推算的变压器负载系数", "%", "transformerActualKva", "transformerCapacity", "实际负载 ÷ 额定容量 × 100%", 100);
rule("transformerLoadUsedPct", "损耗测算用平均负载率", "%", "优先取实测负载率，或按实际负载与容量折算", (r, s) => optional(s("transformerLoadPct"), r("transformerLoadCalculatedPct")));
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
scaled("transformerSavingWan", "变压器年节电量", "万kWh", "transformerSavingKwh", .0001, "变压器年节电量（kWh）÷ 10,000");
rule("transformerSavingCoal", "变压器年节约标煤量", "tce", "年节电量 × 电力折标煤系数 ÷ 1,000", r => coalElectricity(r, "transformerSavingKwh"));
rule("transformerSavingCarbon", "变压器年减碳量", "tCO₂", "年节电量 × 电网排放因子 ÷ 1,000", r => converted(r, "transformerSavingKwh", "electricityCarbonFactor"));
amount("transformerSavingCost", "变压器年节约电费", "元", "transformerSavingKwh", "basisElectricityPrice", "年节电量 × 测算电价");
scaled("transformerSavingCostWan", "变压器年节约电费", "万元", "transformerSavingCost", .0001, "年节约电费（元）÷ 10,000");

rule("annualElectricitySaving", "年外购电量减少量", "kWh", "照明节电＋光伏自用＋已纳入基线的变压器节电＋其他措施节电", (r, s, text) => {
  const transformerSaving = r("transformerSavingKwh");
  const included = transformerSaving === 0 ? "否" : text("transformerInBaseline");
  const eligible = transformerSaving === 0 || included === "否" ? 0 : included === "是" ? transformerSaving : NaN;
  return r("lightingSavingKwh") + r("solarSelfUseKwh") + eligible + optional(s("otherSavingsElectricityKwh"));
});
scaled("annualElectricitySavingWan", "年外购电量减少量", "万kWh", "annualElectricitySaving", .0001, "年外购电量减少量（kWh）÷ 10,000");
ratio("annualElectricitySavingsPct", "外购电量下降率", "%", "annualElectricitySaving", "baselineElectricity", "外购电量减少量 ÷ 基准年用电量 × 100%", 100);
rule("annualWaterSaving", "年节水量", "m³", "雨水回收年节水量＋其他措施节水量", (r, s) => r("rainSavedWater") + optional(s("otherSavingsWaterM3")));
rule("annualHeatSaving", "年节热量", "GJ", "气候补偿年节热量＋其他措施节热量", (r, s) => r("heatingSavedGj") + optional(s("otherSavingsHeatGj")));
ratio("waterSavingsPct", "节水率", "%", "annualWaterSaving", "baselineWater", "年节水量 ÷ 基准年用水量 × 100%", 100);
ratio("heatSavingsPct", "节热率", "%", "annualHeatSaving", "baselineHeat", "年节热量 ÷ 基准年供热量 × 100%", 100);
rule("projectedCoalSaving", "预计年节约标煤", "tce", "节电量 × 电力折标煤系数＋节热量 × 热力折标煤系数（转换为 tce）", r => coalElectricity(r, "annualElectricitySaving") + converted(r, "annualHeatSaving", "heatCoalFactor"));
rule("annualCarbonSaving", "年减排二氧化碳", "tCO₂", "节电量 × 电网排放因子＋节热量 × 热力碳排放因子（转换为 tCO₂）", r => converted(r, "annualElectricitySaving", "electricityCarbonFactor") + converted(r, "annualHeatSaving", "heatCarbonFactor"));
ratio("carbonSavingsPct", "碳排放下降率", "%", "annualCarbonSaving", "baselineCarbon", "年减碳量 ÷ 基准年碳排放量 × 100%", 100);

for (const [id, label, unit, baseline, savings] of [
  ["retrofitElectricityWan", "改造后预测外购电量", "万kWh", "baselineElectricity", "annualElectricitySaving"],
  ["retrofitWaterWan", "改造后预测用水量", "万m³", "baselineWater", "annualWaterSaving"],
  ["retrofitHeat", "改造后预测供热量", "GJ", "baselineHeat", "annualHeatSaving"],
  ["projectedRetrofitCoal", "改造后预测综合能耗", "tce", "baselineCoal", "projectedCoalSaving"],
  ["retrofitCarbon", "改造后预测碳排放量", "tCO₂", "baselineCarbon", "annualCarbonSaving"],
] as const) rule(id, label, unit, "基准年值 − 年节约量", r => {
  const value = r(baseline) - r(savings);
  return value >= 0 ? value / (unit.startsWith("万") ? 10000 : 1) : NaN;
});
scaled("baselineElectricityWan", "基准年外购电量", "万kWh", "baselineElectricity", .0001, "基准年电量（kWh）÷ 10,000");
scaled("baselineWaterWan", "基准年用水量", "万m³", "baselineWater", .0001, "基准年水量（m³）÷ 10,000");
rule("actualOrProjectedRetrofitCoal", "改造后综合能耗", "tce", "实测值优先；前期方案取改造后预测值", (r, s) => {
  const stated = s("retrofitEnergyTce");
  return Number.isFinite(stated) ? stated : r("projectedRetrofitCoal");
});
rule("annualCoalSaving", "年综合节能量", "tce", "基准年综合能耗 − 改造后综合能耗", r => r("baselineCoal") - r("actualOrProjectedRetrofitCoal"));
ratio("energySavingsPct", "综合节能率", "%", "annualCoalSaving", "baselineCoal", "年综合节能量 ÷ 基准年综合能耗 × 100%", 100);
ratio("retrofitEnergyIntensity", "改造后单位面积能耗", "kgce/㎡", "actualOrProjectedRetrofitCoal", "buildingArea", "改造后综合能耗 × 1,000 ÷ 建筑面积", 1000);

rule("investmentSubtotal", "分项投资合计", "万元", "Σ 已纳入方案的分项投资，或投资运营测算中的建安与设备投资合计", (r, s) => {
  const subtotal = sum(investmentRows.map(id => r(`${id}Investment`))) + optional(s("otherInvestment"));
  return optional(subtotal, s("_financeEngineeringInvestment"));
});
rule("contingencyCost", "基本预备费", "万元", "（分项投资合计＋工程建设其他费）× 基本预备费率", (r, s) => (r("investmentSubtotal") + optional(s("_financeOtherConstruction"))) * pct(r("contingencyPct")));
rule("totalInvestment", "总投资", "万元", "分项投资合计＋工程建设其他费＋基本预备费＋建设期利息＋流动资金", (r, s) => r("investmentSubtotal") + r("contingencyCost")
  + optional(s("_financeOtherConstruction")) + optional(s("_financeConstructionInterest")) + optional(s("_financeWorkingCapital")));
rule("technologyCount", "实施技术措施数量", "项", "已填报且投资为正的分项数量", (r, s) => {
  const investments = investmentRows.map(id => r(`${id}Investment`));
  return investments.every(Number.isFinite) ? investments.filter(value => value > 0).length + (s("otherInvestment") > 0 ? 1 : 0) : NaN;
});
for (const id of investmentRows) ratio(`${id}InvestmentPct`, `${officeFields.get(`${id}Investment`)?.label}占比`, "%", `${id}Investment`, "totalInvestment", "分项投资 ÷ 项目总投资 × 100%", 100);

amount("annualElectricitySavingCost", "年节约电费", "元", "annualElectricitySaving", "basisElectricityPrice", "减少外购电量 × 测算电价");
amount("annualWaterSavingCost", "年节约水费", "元", "annualWaterSaving", "basisWaterPrice", "年节水量 × 测算水价");
amount("annualHeatSavingCost", "年节约热费", "元", "annualHeatSaving", "heatPrice", "年核定节热量 × 单位热量热价");
rule("annualProjectSaving", "年节约费用", "万元/年", "优先采用核定年净节约费用；否则按预计电、水、热费用节约合计扣除已填新增运维费用", (r, s) => {
  const stated = s("annualNetSaving");
  return Number.isFinite(stated) ? stated : (r("annualElectricitySavingCost") + r("annualWaterSavingCost") + r("annualHeatSavingCost")) / 10000 - optional(s("annualIncrementalOpexWan"));
});
rule("staticPayback", "静态投资回收期", "年", "累计净现金流首次回收时按当年净现金流量折算；尚无现金流量时按总投资 ÷ 年节约费用估算", (r, s, text) => {
  if (text("annualCashFlows") || text("_financeProjectCashFlows")) return cashPayback(...projectCashFlows(r, s, text));
  return fraction(r("totalInvestment"), r("annualProjectSaving"));
});
for (const [id, savings] of [["lighting", "lightingSavingCost"], ["solar", "solarRealizedValue"], ["heating", "heatingSavingCost"], ["transformer", "transformerSavingCost"]]) {
  ratio(`${id}Payback`, `${officeFields.get(`${id}Investment`)?.label}回收期`, "年", `${id}Investment`, savings, "分项投资 ÷ 分项年节约费用（统一为万元）", 10000);
}

function projectCashFlows(r: NumberReader, s: NumberReader, text: (field: string) => string): [number, number[]] {
  const projected = text("_financeProjectCashFlows");
  const manual = text("annualCashFlows");
  if (projected && !manual) return [s("_financeInitialProject"), parseCashFlowSeries(projected)];
  return [r("totalInvestment"), parseCashFlowSeries(manual)];
}
rule("netPresentValue", "净现值（NPV）", "万元", "Σ 各年净现金流量现值 − 初始投资", (r, s, text) => netPresentValue(...projectCashFlows(r, s, text), r("discountPct") / 100));
rule("discountedPayback", "动态投资回收期", "年", "累计现金流量现值首次回收时，按上一年尚未收回金额 / 当年净现金流量现值折算", (r, s, text) => cashPayback(...projectCashFlows(r, s, text), r("discountPct") / 100));
rule("internalRateOfReturn", "内部收益率（IRR）", "%", "使净现值为零的折现率（要求现金流仅发生一次正负转换）", (r, s, text) => internalRate(...projectCashFlows(r, s, text)));

export function calculateOfficeFields(values: Record<string, string>): EnergyCalculations {
  const calculated = new Map<string, EnergyCalculation>();
  const getText = (field: string) => (Object.hasOwn(values, field) ? values[field] : "")?.trim() ?? "";
  const supplied = (field: string) => {
    const value = parseOfficeNumber(getText(field), officeFields.get(field)?.unit);
    const signed = /^(?:discountPct|serviceAdjustmentPct|annualNetSaving|otherSavings|.*Saving|.*SavingsPct)/u.test(field);
    const percent = /^(?:serviceRiskPct|companySharePct|solarSelfUsePct|waterTargetPct|heatingTargetPct|transformerLoadPct|contingencyPct)$/u.test(field);
    if ((value < 0 && !signed) || (value > 100 && percent)) return NaN;
    return value;
  };
  function compute(id: string): EnergyCalculation {
    const existing = calculated.get(id);
    if (existing) return existing;
    const { label, unit, expression, run } = rules.get(id)!;
    const missing = new Set<string>();
    const read: NumberReader = field => {
      const result = rules.has(field) ? compute(field) : undefined;
      if (result?.value != null) return result.value;
      const stated = supplied(field);
      if (Number.isFinite(stated)) return stated;
      for (const key of result?.missing ?? [field]) missing.add(key);
      return NaN;
    };
    const text = (field: string) => {
      const value = getText(field);
      if (!value) missing.add(field);
      return value;
    };
    const raw = run(read, supplied, text);
    const value = Number.isFinite(raw) ? raw : null;
    const result = { label, unit, expression, value, missing: value === null ? [...missing] : [] };
    calculated.set(id, result);
    return result;
  }
  for (const id of rules.keys()) compute(id);
  return Object.fromEntries(calculated);
}
