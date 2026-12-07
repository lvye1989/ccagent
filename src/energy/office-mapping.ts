import { investmentRows, officeField } from "./office-fields.js";
import { meteredUse, serviceLineIds } from "./office-formulas.js";

const id = officeField;

export const paragraphFields: Record<string, string[]> = {
  p3: ["projectName"],
  p12: ["author"],
  p13: ["issueDate"],
  p96: ["projectName", "projectAddress", "owner", "facilityUse", "buildingCount", "buildingArea", "heatingArea", "occupants"],
  p98: ["structure", "roofType", "acType", "acCount", "acGroup1Horsepower", "acSmallCount", "acGroup2Horsepower", "acLargeCount", "heatSource", "exchangerCount", "exchangerType", "transformerCount", "transformerModel", "transformerCapacity"],
  p100: ["powerCompany", "powerLine", "waterCompany", "waterUse", "fuelTypes", "fuelUse", "electricMeterCount", "waterMeterCount", "heatMeterCount", "meteringMethod"],
  p108: ["statisticsPeriod", "baselineYear", "historyElectricityAverage", "historyElectricityCostAverage", "historyWaterAverage", "historyWaterCostAverage"],
  p111: ["weightedElectricityPrice", "weightedWaterPrice"],
  p113: ["baselineElectricity", "baselineElectricityCost", "baselineElectricityPrice", "summerElectricity", "summerElectricityPct"],
  p114: ["baselineYear"],
  p117: ["hvacKwh", "hvacKwhShare", "lightingKwh", "lightingKwhShare", "officeKwh", "officeKwhShare", "dominantElectricityUse"],
  p121: ["baselineWater", "perPersonWater", "highWaterMonths", "highWaterTotal", "highWaterPct"],
  p122: ["baselineYear"],
  p125: ["heatSource", "basisHeatCostWan", "heatingDailyPrice", "heatingPeriod", "heatingDays", "heatingAreaFee", "heatingArea", "baselineHeat", "gasolineL", "gasolineCostWan", "gasolineBasis"],
  p129: [id("serviceTeamDescription", "运维班组与在岗情况"), id("salaryStartSuffix", "统计起始年份后两位"), id("salaryAnnualWan", "现有工资及福利", "万元/年"), "historyYear2", "historyYear3", "repair2Wan", "repair3Wan", "repairAverageWan"],
  p136: [id("heatingIssue", "供暖不均问题", undefined, ["供暖问题", "供热问题"])],
  p137: ["lightingType"], p138: ["acType"],
  p139: [id("waterEquipmentState", "节水器具运行状态"), id("greenWaterSource", "绿化浇灌水源"), "greenWaterM3"],
  p140: [id("roofUtilization", "屋面资源利用情况")], p141: ["meter6Gap", "meter6Pct"],
  p143: ["energyPolicy", "baselineYear", "targetYear", "targetDescription"],
  p151: ["annualElectricitySavingWan", "waterSavingsPct", "energySavingsPct", "carbonSavingsPct"], p153: ["carbonFactorSource"],
  p156: ["buildingArea", "facilitySize", "sizeStandardClause", "projectAddress", "applicableBenchmark", "climate", "heatSource", "heatClass"],
  p159: ["perPersonEnergy", "noHeatEnergyIntensity", "correctionClause", "areaCorrectionFactor", "correctedEnergyIntensity"],
  p165: ["contractMode", "contractYears", "totalInvestment", "paymentMode", "assetTransferMode"],
  p168: ["serviceEnergyScope", "serviceStaff"], p169: ["serviceBoundary"],
  p171: ["serviceFee", "statisticsPeriod", "historyElectricityCostAverage", "historyWaterCostAverage", "serviceStaff", "serviceStaffCost", id("serviceRepairBasis", "运维维修费用核算口径"), "serviceExclusions"],
  p175: ["measurementMethod", "companySharePct", "ownerSharePct", "tieredSettlement", "settlementInterim", "settlementFinal", "energyPriceAdjustmentRule"],
  p177: [id("transferLeadMonths", "移交准备期", "月"), id("warrantyMonths", "移交后质保期限", "月")],
  p182: ["lightingGroupCount", "lightingCount", "lightingOldRatedKw", "lightingType", "lightingLegacyCount", "lightingLegacyPct"],
  p186: ["lightingRetrofitCount"], p189: ["lightingInvestment"],
  p191: ["lightingBeforeKw", "lightingAfterKw", "lightingDeltaKw", "lightingKwh", "lightingEquivalentHours", "lightingSavingWan", "lightingSavingCoal", "lightingSavingCarbon"],
  p196: ["buildingCount", "solarRoofArea", "roofType", id("solarGridSource", "光伏接入与配电资料")],
  p200: ["solarCapacityKw", "solarPanelCount", "solarPanelWp", "solarInverterCount", "solarInverterKw", id("solarLinkCount", "光伏接入单元数量"), id("solarSeriesCount", "光伏组件串数", "串"), id("solarPanelsPerSeries", "每串组件数量", "块"), id("solarDcCable", "光伏直流电缆长度", "m"), id("solarAcCable", "光伏交流电缆长度", "m"), id("solarCableTray", "光伏电缆桥架长度", "m"), id("solarGridMeterCount", "并网保护计量柜数量", "套")],
  p202: ["solarCapacityKw", "solarEquivalentHours", "solarGenerationWan", "solarSelfUsePct", "solarSelfUseWan", "solarCurtailedWan", "solarSavingCarbon", "solarInvestment", id("solarInvestmentBasis", "光伏投资估算基础")],
  p207: ["baselineWater", "greenWaterM3", "greenWaterPct"],
  p211: ["rainBuildings", "rainUnitsPerBuilding", "rainTankVolume", "rainTotalVolume"],
  p213: ["waterTargetPct", "rainSavedWater", "rainWaterValueWan", "waterInvestment"],
  p218: ["electricMeterCount", "waterMeterCount", "heatMeterCount", id("offlineMeterCount", "未联网表计数量", "块")],
  p222: [id("monitorSoftwareCount", "能源监测软件数量", "套"), id("monitorServerCount", "边缘主机及 UPS 数量", "套"), "monitorGatewayCount", id("monitorElectricMeters", "平台接入的既有电表", "块"), id("monitorWaterMeters", "平台接入的既有水表", "块"), id("monitorNewElectricMeters", "新增照明回路计量点", "块"), id("monitorNewWaterMeters", "用水计量补点", "处"), id("monitorCable", "能源监测通信线缆", "m"), "monitorInvestment"],
  p235: [id("heatingBranchCount", "供暖一次侧独立支路数"), id("heatControlCount", "气候补偿主控柜数量", "套"), id("heatValveCount", "电动调节阀数量", "套"), id("heatUltrasonicCount", "超声波热量表数量", "套"), id("heatOutdoorSensors", "室外温度传感器数量", "套"), id("heatIndoorSensors", "室内温度点位数量", "个"), id("heatIoTemperature", "供回水温度点位数量", "个"), id("heatPressurePoints", "供热压力测点数量", "个"), id("heatControlCable", "供暖控制线缆长度", "m"), id("heatAdjustedBuildings", "调试平衡的建筑数量", "栋")],
  p237: ["heatingTargetPct", "baselineHeat", "heatingTargetPct", "heatingSavedGj", "heatingSavingCoal", "heatingSavingCarbon", "heatingInvestment"],
  p242: ["transformerCount", "transformerModel"], p244: ["transformerNewModel"],
  p246: [id("transformerLossSource", "变压器损耗参数来源"), "transformerOldIdleW", "transformerNewIdleW", "transformerOldLoadW", "transformerNewLoadW", "transformerInvestment"],
  p248: ["transformerLoadUsedPct", "transformerHours", "transformerLossBefore", "transformerLossAfter", "transformerSavingKwh", "transformerSavingCoal", "transformerSavingCarbon", "basisElectricityPrice", "transformerSavingCostWan"],
  p253: [id("otherMeasuresSelected", "其他技术措施选用情况"), id("otherMeasures", "其他技术措施名称")],
  p255: ["totalInvestment", "technologyCount", "contingencyPct"],
  p261: ["lightingInvestment", "lightingSavingWan", "lightingSavingCarbon"], p262: ["solarInvestment", "solarSelfUseWan", "solarSavingCarbon"],
  p263: ["waterInvestment", "waterTargetPct", "rainSavedWater"], p264: ["monitorInvestment"],
  p265: ["heatingInvestment", "heatingSavedGj", "heatingSavingCarbon"], p266: ["transformerInvestment", "transformerSavingWan", "transformerSavingCarbon"],
  p267: ["totalInvestment", "annualElectricitySavingWan", "annualElectricitySavingsPct", "annualWaterSaving", "annualCoalSaving", "energySavingsPct", "annualCarbonSaving", "carbonSavingsPct"],
};

function cell(table: number, row: number, column: number, fields: string[], paragraph = 0) {
  paragraphFields[`t${table}-r${row}-c${column}-p${paragraph}`] = fields;
}

for (const [row, fields] of [
  [1, ["projectName"]], [2, ["projectAddress"]], [3, ["owner"]], [4, ["buildingComposition"]], [5, ["structure", "roofType"]],
  [6, ["buildingArea", "heatingArea"]], [7, ["occupants", "staffOccupants", "residentOccupants", "visitorOccupants"]],
  [8, ["transformerCount", "transformerModel", "transformerCapacity"]], [9, ["heatSource", "exchangerCount", "acType", "acCount"]], [11, ["fuelTypes"]],
] as const) cell(0, row, 1, [...fields]);

for (let row = 1; row <= 8; row++) {
  ["Target", "Installed", "Pct", "Gap"].forEach((suffix, index) => cell(1, row, index + 2, [`meter${row}${suffix}`]));
}

const histories = ["historyElectricity", "historyElectricityCost", "historyWater", "historyWaterCost", "historyCoal"];
for (let row = 1; row <= 4; row++) {
  if (row < 4) cell(2, row, 0, [`historyYear${row}`]);
  histories.forEach((prefix, i) => cell(2, row, i + 1, [`${prefix}${row === 4 ? "Average" : row}`]));
}

for (const [table, prefix] of [[3, "electricity"], [5, "water"]] as const) {
  for (let row = 1; row <= 6; row++) {
    cell(table, row, 1, [`${prefix}Month${row}`]); cell(table, row, 2, [`${prefix}Share${row}`]);
    cell(table, row, 4, [`${prefix}Month${row + 6}`]); cell(table, row, 5, [`${prefix}Share${row + 6}`]);
  }
  cell(table, 7, 1, [`${prefix}MonthTotal`]);
}

for (const [index, key] of meteredUse.entries()) {
  cell(4, index + 1, 1, [key]); cell(4, index + 1, 2, [`${key}Share`]);
}
cell(4, 7, 1, ["meteredElectricityTotal"]);

for (let year = 1; year <= 3; year++) {
  for (const table of [6, 7]) cell(table, 0, year + 1, [`historyYear${year}`]);
  for (const [index, key] of ["historyHeat", "historyHeatCost", "historyGasoline", "historyGasolineCost"].entries()) cell(6, index + 1, year + 1, [`${key}${year}`]);
  for (const [index, key] of ["historySalary", "historyRepair", "operationsTotal"].entries()) cell(7, index + 1, year, [`${key}${year}`]);
}
cell(6, 3, 5, ["gasolineBasis"]); cell(6, 4, 5, ["gasolineBasis"]);
cell(7, 1, 4, ["salaryAverage"]); cell(7, 2, 4, ["repairAverage"]); cell(7, 3, 4, ["operationsTotalAverage"]);

for (const [i, fields] of [
  ["baselineElectricityWan", "retrofitElectricityWan", "annualElectricitySavingsPct"], ["baselineWaterWan", "retrofitWaterWan", "waterSavingsPct"],
  ["baselineHeat", "retrofitHeat", "heatSavingsPct"], ["baselineCoal", "actualOrProjectedRetrofitCoal", "energySavingsPct"],
  ["energyIntensity", "retrofitEnergyIntensity", "energySavingsPct"], ["baselineCarbon", "retrofitCarbon", "carbonSavingsPct"],
].entries()) fields.forEach((field, col) => cell(8, i + 1, col + 2, [field]));

for (const [table, current, label, unit] of [[9, "noHeatEnergyIntensity", "单位面积非供暖能耗", "kgce/㎡"], [10, "perPersonEnergy", "人均综合能耗", "kgce/人"]] as const) {
  for (const [col, field] of ["climate", "heatClass", "facilitySize", id(`benchmark${table}Limit`, `${label}约束值`, unit), id(`benchmark${table}Reference`, `${label}基准值`, unit), id(`benchmark${table}Target`, `${label}引导值`, unit), current, id(`benchmark${table}Outcome`, `${label}对标结论`)].entries()) cell(table, 1, col, [field]);
}

for (const [index, key] of serviceLineIds.entries()) {
  cell(11, index + 1, 2, [key]); cell(11, index + 1, 3, [`serviceLine${index + 1}Pct`]);
}
for (const [row, fields] of [[1, ["historyElectricityCostAverage"]], [2, ["historyWaterCostAverage"]], [3, ["heatingArea", "heatingAreaFee"]], [4, ["serviceStaff", "serviceStaffCost"]], [5, ["repairAverageWan"]], [6, ["serviceRiskPct"]]] as const) cell(11, row, 1, [...fields]);
cell(11, 7, 2, ["serviceFee"]);

for (let row = 1; row <= 4; row++) {
  ["Name", "Count", "BeforeW", "AfterW", "UnitCost", "Cost"].forEach((suffix, index) => cell(12, row, index, [`lamp${row}${suffix}`]));
}
cell(12, 5, 1, ["lightingRetrofitCount"]); cell(12, 5, 5, ["lightingEquipmentCost"]);

investmentRows.forEach((prefix, index) => {
  cell(14, index + 1, 2, [`${prefix}Investment`]); cell(14, index + 1, 3, [`${prefix}InvestmentPct`]);
});
for (const [index, keys] of [
  ["lightingRetrofitCount"], ["solarCapacityKw", "solarPanelCount", "solarInverterCount"], ["rainTotalUnits", "rainTankVolume"],
  ["monitorSoftwareCount", "monitorGatewayCount"], ["heatControlCount", "heatValveCount", "heatUltrasonicCount"], ["transformerRetrofitCount", "transformerNewModel"], ["contingencyPct"],
].entries()) cell(14, index + 1, 1, keys);
cell(14, 7, 2, ["contingencyCost"]); cell(14, 8, 2, ["totalInvestment"]);

for (const [index, keys] of [
  ["lightingSavingWan", "", "", "lightingSavingCoal", "lightingSavingCarbon", "lightingInvestment", "lightingPayback"],
  ["solarSelfUseWan", "", "", "solarSavingCoal", "solarSavingCarbon", "solarInvestment", "solarPayback"],
  ["", "", "rainSavedWater", "", "", "waterInvestment"], ["", "", "", "", "", "monitorInvestment"],
  ["", "heatingSavedGj", "", "heatingSavingCoal", "heatingSavingCarbon", "heatingInvestment", "heatingPayback"],
  ["transformerSavingWan", "", "", "transformerSavingCoal", "transformerSavingCarbon", "transformerInvestment", "transformerPayback"],
  ["annualElectricitySavingWan", "annualHeatSaving", "annualWaterSaving", "annualCoalSaving", "annualCarbonSaving", "totalInvestment"],
].entries()) keys.forEach((key, col) => { if (key) cell(15, index + 1, col + 1, [key]); });

export const paragraphFormulas: Record<string, string[]> = {
  p104: ["meter6Pct", "meter6Gap"],
  p110: ["electricityCoalFactorUsed", "baselineCoal"], p111: ["weightedElectricityPrice", "weightedWaterPrice"],
  p113: ["electricityIntensity", "summerElectricityPct"], p117: ["meteredElectricityTotal"], p121: ["perPersonWater"],
  p125: ["heatingCostCalculated", "heatFromInvoice"], p129: ["operationsTotalAverage"],
  p151: ["annualCoalSaving", "energySavingsPct", "waterSavingsPct", "carbonSavingsPct"],
  p153: ["baselineCarbon", "carbonIntensity"], p159: ["energyIntensity", "perPersonEnergy", "noHeatEnergyIntensity"],
  p171: ["serviceFee", "contractAdjustedFee"], p175: ["companyShareCalculatedPct", "serviceCompanyBenefit", "ownerBenefit"],
  p187: ["lightingEquipmentCost"], p191: ["lightingSavingKwh", "lightingSavingCost"],
  p202: ["solarGenerationKwh", "solarRealizedValue", "solarGenerationValue", "solarEfficiency"],
  p211: ["rainTotalVolume"], p213: ["rainSavedWater", "rainWaterValue", "waterSavingsPct"],
  p237: ["heatingSavedGj", "heatingSavingCost"], p248: ["transformerEfficiency", "powerFactor", "transformerLoadCalculatedPct", "transformerSavingKwh", "transformerSavingCost"],
  p255: ["investmentSubtotal", "contingencyCost", "totalInvestment"],
  p260: ["annualElectricitySavingCost", "annualWaterSavingCost", "annualHeatSavingCost", "annualProjectSaving", "staticPayback", "discountedPayback", "internalRateOfReturn", "netPresentValue"],
};
