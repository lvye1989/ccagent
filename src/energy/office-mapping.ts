import { investmentRows, officeField as field } from "./office-fields.js";
import { meteredUse } from "./office-formulas.js";
import { officeAnnualCostFields, officeBenchmarkDeductionFields, officeCoalNoteFields, officePhotovoltaicInvestmentParagraph,
  transformerTableNoteParts, transformerUnitBasisParts } from "./office-proposal-revision.js";

const equipmentLedger = field("equipmentLedger", "设备台账名称");
const mainEnergySystems = field("mainEnergySystems", "主要用能系统");

export const paragraphFields: Record<string, string[]> = {
  p3: ["projectName"],
  p12: ["author"],
  p13: ["issueDate"],
  p96: ["projectName", "projectAddress", "owner", "facilityUse", "buildingCount", "buildingArea", "occupants", "buildingComposition"],
  p99: ["structure", "roofType", "coolingType", equipmentLedger, "heatSource", "exchangerCount", "exchangerType",
    "transformerCount", "transformerModel", "transformerTotalCapacity", mainEnergySystems, "fuelTypes"],
  p101: ["powerCompany", "powerLine", field("incomingVoltage", "进线电压"), field("supplyVoltage", "供电电压"),
    field("coolingPeriod", "制冷运行时段"), field("coolingDays", "制冷运行天数", "天"), field("coolingHoursPerDay", "日均制冷时长", "h"),
    "lightingGroupCount", "lightingCount", "lightingOldRatedKw"],
  p102: ["waterCompany", "waterUse", field("waterReuseStatus", "雨水及中水回用设施现状"), field("sewageDestination", "污水去向")],
  p103: ["fuelUse"],
  p104: ["electricMeterCountUsed", "waterMeterCountUsed", "heatMeterCountUsed", "meteringMethod"],
  p112: ["historyYear1", "historyYear3", "baselineYearUsed", "historyElectricityAverage", "historyElectricityCostAverage",
    "historyWaterAverageM3", "historyWaterCostAverage"],
  p114: [...officeCoalNoteFields],
  p115: ["weightedElectricityPrice", "weightedWaterPrice"],
  p117: ["baselineYearUsed", "baselineElectricity", "baselineElectricityCost", "baselineElectricityPrice",
    "summerElectricity", "summerElectricityPct", field("electricitySeasonalCause", "用电变化原因")],
  p118: ["baselineYearUsed"],
  p121: ["hvacKwhWan", "hvacKwhShare", "lightingKwhWan", "lightingKwhShare", "officeKwhWan", "officeKwhShare", "dominantElectricityUse"],
  p125: ["baselineWater", "baselineWaterChangeDirection",
    "baselineWaterChange", "highWaterMonths", "highWaterTotal", "highWaterPct"],
  p126: ["baselineYearUsed"],
  p129: ["heatSource", "heatBillingMode", "basisHeatCost", "heatingBillingAreaUsed", "heatingPeriod", "heatingDays",
    "baselineHeat", "baselineGasoline", "baselineGasolineCostWan"],
  p133: [field("existingMaintenanceStaff", "现有水电班组人数", "人", ["运维人数"]), "salaryAverage",
    "historyYear2", "historyYear3", "repairAverage"],
  p140: [field("heatingIssue", "供暖不均或过量供热现象与依据", undefined, ["供暖问题", "供热问题"]), "baselineHeat"],
  p141: [field("lightingIssue", "低效灯具及功率、照度或时长实测记录"), "lightingKwh", "lightingKwhShare"],
  p142: [field("electricityIssue", "异常负荷及涉及设备和记录依据"), "summerElectricity", "summerElectricityPct"],
  p143: [field("waterIssue", "节水器具、用水和可替代需求记录"), "baselineWater"],
  p144: [field("roofUtilization", "光伏场地利用情况、建设条件及接入点负荷"), "solarRoofArea"],
  p145: [field("distributionIssue", "变压器能效或损耗实测情况"), "meter6Gap", "meter6Pct"],
  p149: [field("lightingMeasureName", "照明系统节能改造名称")],
  p150: [field("solarMeasureName", "分布式光伏发电建设名称")],
  p151: [field("waterMeasureName", "雨水回收系统建设名称")],
  p152: [field("monitorMeasureName", "能源监测平台建设名称")],
  p153: [field("heatingMeasureName", "供暖系统气候补偿改造名称")],
  p154: [field("transformerMeasureName", "变压器能效提升改造名称")],
  p155: ["annualElectricitySavingWan", "waterTargetPct", "proposalEnergySavingsPct", "proposalCarbonSavingsPct"],
  p157: ["carbonFactorSource", field("otherCarbonFactorSource", "热力及燃料排放因子及依据"),
    "policy2030CarbonIntensityLimit", "policy2030EnergyIntensityLimit", "policy2030WaterPerPersonLimit",
    "policy2030CarbonIntensityComparison", "policy2030EnergyIntensityComparison", "policy2030WaterPerPersonComparison"],
  p160: ["projectAddress", "buildingArea", "applicableBenchmark", "climate", "heatClass", "facilitySize"],
  p163: ["baselineYearUsed", "buildingArea", "occupants", "baselineElectricity", "baselineGasoline", "baselineHeat",
    ...officeBenchmarkDeductionFields, "perPersonEnergy", "noHeatEnergyIntensity", "benchmarkAnnualUseHours",
    "benchmarkDensityCorrectionFactor", "correctedEnergyIntensity"],
  p169: ["contractMode", "serviceFeeWan", "serviceWaterElectricityFeeWan", "servicePayrollWan", "serviceRepairWan",
    "paymentMode", "contractYears", "assetTransferMode"],
  p175: ["historyYear1", "historyYear3", "historyElectricityCostAverage", "historyWaterCostAverage", "serviceWaterElectricityAverage",
    "serviceWaterElectricityFeeWan", "historyYear1", "historyYear3", "serviceAnnualStaffCost", "serviceStaff", "historyYear2",
    "historyYear3", "repairAverage", "serviceFeeWan", "serviceExclusions"],
  p177: ["serviceExclusions"],
  p186: ["lightingGroupCount", "lightingCount", "lightingOldRatedKw", equipmentLedger, field("lightingSurvey", "照明现场核查结果")],
  p190: ["lightingRetrofitCount"],
  p193: ["lightingEquipmentCost", "lightingInstallationUnitCostUsed", "lightingInstallationCostUsed", "lightingInvestmentUsed"],
  p195: ["lightingBeforeKw", "lightingAfterKw", field("lightingHoursSource", "照明运行时长依据"),
    "lightingSavingKwh", "lightingSavingCoal", "lightingSavingCarbon"],
  p200: ["buildingCount", field("solarRoofSetup", "拟布置光伏的屋顶、地面或建筑墙面", undefined, ["拟布置光伏的屋顶或地面"]),
    field("solarGridSource", "光伏接入与配电资料"), "solarRoofArea", field("solarGroundArea", "光伏可布置地面面积", "㎡"),
    field("solarWallArea", "光伏可布置建筑墙面面积", "㎡")],
  p204: ["solarCapacityKw", "solarPanelCount", "solarPanelWp", "solarInverterCount", "solarInverterKw",
    field("solarLinkCount", "光伏接入单元数量"), field("solarSeriesCount", "光伏组件串数", "串"),
    field("solarPanelsPerSeries", "每串组件数量", "块"), field("solarDcCable", "光伏直流电缆长度", "m"),
    field("solarAcCable", "光伏交流电缆长度", "m"), field("solarCableTray", "光伏电缆桥架长度", "m"),
    field("solarGridMeterCount", "并网保护计量柜数量", "套"), "solarHorizontalIrradiation", "solarStorageMode", "solarMaxDcAcRatio",
    "solarDcCapacity", "solarAcCapacity", "solarDcAcRatio", "solarDcAcRatioCheck", "solarMinAcCapacity", "solarMinInverterCount"],
  p206: ["solarAnnualElectricityUsedKwh", "solarDaytimeLoadPct", "solarTargetDaytimeCoveragePct", "solarEquivalentHours",
    "solarSelfUsePct", "solarCapacityKw", "solarMountTypeUsed",
    "solarComprehensiveUnitCost", "solarInvestmentUsedWan", "solarGenerationKwh", "solarGenerationWan", "solarGenerationAnnualUsePct",
    "solarSummerMonthlyElectricityWan", "solarSelfUseWan", "solarCurtailedWan", "solarPanelSurfaceArea", "roofType"],
  [officePhotovoltaicInvestmentParagraph]: ["solarRoofCapacityUsedKw", "solarRoofUnitCostUsed", "solarRoofInvestment", "solarGroundCapacityUsedKw", "solarGroundUnitCostUsed",
    "solarGroundInvestment", "solarWallCapacityUsedKw", "solarWallUnitCostUsed", "solarWallInvestment", "solarInvestmentUsed"],
  p211: ["baselineWater", "greenWaterM3", "greenWaterPct"],
  p215: ["rainTotalUnits", "rainTankVolume", "rainTotalVolume"],
  p217: ["waterTargetPct", "rainSavedWater", "waterInvestmentUsed"],
  p222: ["electricMeterCountUsed", "waterMeterCountUsed", "heatMeterCountUsed", field("offlineMeterScope", "未联网计量点及统计缺口")],
  p226: [field("monitorSoftwareCount", "能源监测软件数量", "套"), field("monitorServerCount", "边缘主机及 UPS 数量", "套"),
    "monitorGatewayCount", field("monitorElectricMeters", "平台接入的既有电表", "块"), field("monitorWaterMeters", "平台接入的既有水表", "块"),
    field("monitorNewElectricMeters", "新增照明回路计量点", "块"), field("monitorNewWaterMeters", "用水计量补点", "处"),
    field("monitorCable", "能源监测通信线缆", "m"), "monitorInvestmentUsed"],
  p235: [field("heatingSurvey", "供暖运行及室温实测记录")],
  p237: ["heatingColdOutdoorTempC", "heatingColdSupplyTempC", "heatingWarmOutdoorTempC", "heatingWarmSupplyTempC", "heatingOutdoorTempC", "heatingTargetSupplyTempC"],
  p239: [field("heatingBranchCount", "供暖一次侧独立支路数", "条"), field("heatControlCount", "气候补偿主控柜数量", "套"),
    field("heatValveCount", "电动调节阀数量", "套"), field("heatUltrasonicCount", "超声波热量表数量", "套"),
    field("heatOutdoorSensors", "室外温度传感器数量", "套"), field("heatIndoorSensors", "室内温度点位数量", "个"),
    field("heatIoTemperature", "供回水温度点位数量", "个"), field("heatPressurePoints", "供热压力测点数量", "个"),
    field("heatControlCable", "供暖控制线缆长度", "m"), field("heatAdjustedBuildings", "调试平衡的建筑数量", "栋")],
  p241: ["heatingInvestmentUsedWan", "heatControlCount", "heatValveCount", "heatUltrasonicCount", "heatAdjustedBuildings",
    "heatingLocation", "heatingTargetPct", "baselineHeat", "heatingSavedGj", "heatingOnlyRetrofitGj", "heatingForecastSavingCoal", "heatingForecastSavingCarbon",
    "heatingVerifiedSavingGj"],
  p246: ["transformerCount", field("transformerRetrofitScope", "变压器改造范围", undefined, ["拟更换变压器型号及数量"]), field("transformerSurvey", "配电设备核查结果"),
    ...transformerUnitBasisParts.flatMap(part => typeof part === "string" ? [] : [part.field])],
  p248: ["transformerOldModel", "transformerNewModel", "transformerOldIdleW", "transformerNewIdleW", "transformerOldLoadW", "transformerNewLoadW",
    "transformerRefLoadPct", "transformerHours", "transformerRouteLossBeforeKwh", "transformerRouteLossAfterKwh", "transformerRouteSavingKwh",
    "transformerRefIdleSavingKwh", "transformerRefLoadSavingKwh", "transformerAuditSavingKwh", "transformerAuditTotalSavingKwh", "transformerAuditElectricityPrice",
    "transformerAuditSavingCost", "transformerAuditSavingCostDisplayWan", "transformerAuditSavingCoal", "transformerAuditSavingCarbon"],
  p250: ["transformerOldModel", "transformerNewModel", "transformerRetrofitCount", "transformerOldIdleW", "transformerNewIdleW", "transformerOldLoadW", "transformerNewLoadW", "transformerInvestmentUsed"],
  p252: ["transformerRefLoadPct", "transformerHours", "transformerRouteLossBeforeKwh", "transformerRouteLossAfterKwh",
    "transformerRefIdleSavingKwh", "transformerRefLoadSavingKwh", "transformerAuditTotalSavingKwh", "transformerRouteSavingKwh", "transformerAuditSavingDeltaKwh",
    "transformerVerifiedLoadPct", "transformerBaselineBoundaryReview", "transformerBasisSavingKwh", "transformerBasisSavingCoal",
    "transformerBasisSavingCarbon", "transformerSavingCost"],
  p257: [field("otherMeasures", "其他技术措施名称"), "solarInvestmentUsed"],
  p259: ["proposalTotalInvestment", "contingencyPct"],
  p264: ["lightingSolarSavingKwh", "lightingSolarSavingCarbon", "baselineYearUsed",
    ...transformerTableNoteParts.flatMap(part => typeof part === "string" ? [] : [part.field]), ...officeAnnualCostFields],
  p265: ["lightingInvestmentUsed", "lightingSavingWan", "lightingSavingCarbon", "baselineYearUsed", "lightingRetrofitElectricityKwh",
    "lightingBeforeKw", "lightingEquivalentHours", "lightingAfterKw", "lightingDeltaKw", "lightingSavingKwh",
    "electricityCoalFactorUsed", "lightingSavingCoal", "electricityCarbonFactor"],
  p266: ["solarInvestmentUsed", "solarSelfUseWan", "solarSavingCarbon", "solarPanelCount", "solarPanelWp", "solarDcCapacity",
    "solarEquivalentHours", "solarGenerationKwh", "solarSelfUsePct", "solarSelfUseKwh", "electricityCarbonFactor"],
  p267: ["waterInvestmentUsed", "waterTargetPct", "baselineYearUsed", "baselineWater", "proposalTargetWaterSaving",
    "rainTotalUnits", "rainTotalVolume", "proposalTargetWaterSaving", "proposalWaterTargetPct"],
  p268: ["monitorInvestmentUsed"],
  p269: ["heatingInvestmentUsed", "heatingSavedGj", "heatingSavingCarbon", "baselineHeat", "heatingTargetPct", "retrofitHeat",
    "heatingSavingCoal", "heatCoalFactor", "heatCarbonFactor"],
  p270: ["transformerOldModel", "transformerNewModel", "transformerRetrofitCount", "transformerInvestmentUsed", "transformerAuditTotalSavingKwh", "transformerRouteSavingKwh", "transformerAuditSavingDeltaKwh",
    "transformerVerifiedLoadPct", "transformerBaselineBoundaryReview", "transformerBasisSavingWan", "transformerBasisSavingCoal",
    "transformerBasisSavingCarbon", "transformerSavingCost"],
  p271: ["proposalTotalInvestment", "baselineYearUsed", "annualElectricitySavingWan", "proposalAnnualHeatSaving", "proposalTargetAnnualWaterSaving",
    "proposalAnnualCoalSaving", "proposalAnnualCarbonSaving", "retrofitElectricityWan", "annualElectricitySavingsPct",
    "proposalRetrofitHeat", "proposalHeatSavingsPct", "proposalTotalRetrofitWater", "proposalTotalWaterSavingsPct", "proposalWaterTargetPct",
    "proposalRetrofitCoal", "proposalEnergySavingsPct", "proposalRetrofitCarbon", "proposalCarbonSavingsPct",
    "proposalRetrofitEnergyIntensity", "proposalRetrofitCarbonIntensity", "proposalTotalRetrofitWaterPerPerson"],
  p279: [field("workNoticeDays", "停电停水作业书面通知提前天数", "天")],
  p283: [field("normalFaultResponseHours", "一般故障处理时限", "h"), field("urgentFaultResponseHours", "紧急故障到场时限", "h"),
    field("lightingInspectionCycle", "照明巡检保养周期"), field("solarInspectionCycle", "光伏巡检保养周期"),
    field("heatingInspectionCycle", "换热站巡检保养周期"), field("monitorInspectionCycle", "能源监测平台巡检保养周期"),
    field("transformerInspectionCycle", "变压器巡检保养周期"), field("annualReportDays", "年度报告提交时限", "天")],
};

function cell(table: number, row: number, column: number, fields: string[], paragraph = 0) {
  paragraphFields[`t${table}-r${row}-c${column}-p${paragraph}`] = fields;
}

for (const [index, fields] of [
  ["projectName"], ["projectAddress"], ["owner"], ["buildingComposition"], ["structure", "roofType"],
  ["buildingArea", "heatingArea", field("coolingArea", "空调面积", "㎡")], ["occupants", "residentOccupants"],
  ["transformerCount", "transformerModel", "transformerTotalCapacity"], ["heatSource", "coolingType", "exchangerCount", "exchangerType"],
  [mainEnergySystems], ["fuelTypes"],
].entries()) cell(0, index + 1, 1, fields);

for (let row = 1; row <= 8; row++) {
  ["Target", "Installed", "Pct", "Gap"].forEach((suffix, column) => cell(1, row, column + 2, [`meter${row}${suffix}`]));
}

for (const [index, fields] of [
  ["historyYear1", "historyElectricityKwh1", "historyElectricityCost1", "historyWaterM31", "historyWaterCost1", "historyCoal1"],
  ["historyYear2", "historyElectricityKwh2", "historyElectricityCost2", "historyWaterM32", "historyWaterCost2", "historyCoal2"],
  ["historyYear3", "historyElectricityKwh3", "historyElectricityCost3", "historyWaterM33", "historyWaterCost3", "historyCoal3"],
  ["", "historyElectricityKwhAverage", "historyElectricityCostAverage", "historyWaterAverageM3", "historyWaterCostAverage", "historyCoalAverage"],
].entries()) fields.forEach((key, column) => { if (key) cell(2, index + 1, column, [key]); });

for (const [table, prefix] of [[3, "electricity"], [5, "water"]] as const) {
  for (let row = 1; row <= 6; row++) {
    cell(table, row, 1, [`${prefix}Month${row}`]); cell(table, row, 2, [`${prefix}Share${row}`]);
    cell(table, row, 4, [`${prefix}Month${row + 6}`]); cell(table, row, 5, [`${prefix}Share${row + 6}`]);
  }
  cell(table, 7, 1, [`${prefix}MonthTotal`]);
  cell(table, 7, 2, [`${prefix}MonthTotalShare`]);
}

const meteredUseLabels = ["空调通风", "照明", "办公及会议设备", "给排水及水系统", "电梯、厨房等其他", "变压器及线路损耗"];
for (const [index, key] of meteredUse.entries()) {
  const row = index + 1;
  cell(4, row, 1, [key]);
  cell(4, row, 2, [`${key}Share`]);
  cell(4, row, 3, [field(`electricitySplitSource${row}`, `${meteredUseLabels[index]}用电数据来源或估算方法`)]);
}
cell(4, 7, 1, ["meteredElectricityTotal"]);
cell(4, 7, 2, ["meteredElectricityTotalShare"]);

for (const [index, yearField] of ["historyYear1", "historyYear2", "historyYear3"].entries()) {
  cell(6, 0, index + 2, [yearField]);
  cell(7, 0, index + 1, [yearField]);
  cell(7, 1, index + 1, [`historySalary${index + 1}`]);
  cell(7, 2, index + 1, [`historyRepair${index + 1}`]);
}
for (const [index, prefix] of ["historyHeat", "historyHeatCost", "historyGasoline", "historyGasolineCost"].entries()) {
  for (let year = 1; year <= 3; year++) cell(6, index + 1, year + 1, [`${prefix}${year}`]);
}
cell(6, 1, 5, [field("heatQuantityBasis", "供热量采用口径")]);
cell(6, 2, 5, [field("heatCostBasis", "热费采用口径")]);
cell(6, 3, 5, ["gasolineBasis"]);
cell(6, 4, 5, [field("gasolineCostBasis", "公务车辆燃油费用凭据")]);
cell(7, 1, 4, ["salaryAverage"]);
cell(7, 2, 4, ["repairAverage"]);

for (const [index, fields] of [
  ["baselineElectricityWan", "retrofitElectricityWan", "annualElectricitySavingsPct"],
  ["baselineWater", "proposalRetrofitWater", "proposalWaterTargetPct"],
  ["baselineHeat", "proposalRetrofitHeat", "proposalHeatSavingsPct"],
  ["baselineCoal", "proposalRetrofitCoal", "proposalEnergySavingsPct"],
  ["energyIntensity", "proposalRetrofitEnergyIntensity", "proposalRetrofitEnergyIntensitySavingsPct"],
  ["baselineCarbon", "proposalRetrofitCarbon", "proposalCarbonSavingsPct"],
  ["carbonIntensity", "proposalRetrofitCarbonIntensity", "proposalCarbonIntensitySavingsPct"],
  ["baselineWaterPerPerson", "proposalRetrofitWaterPerPerson", "proposalWaterPerPersonSavingsPct"],
].entries()) fields.forEach((key, column) => cell(8, index + 1, column + 2, [key]));

for (const [table, current] of [
  [9, "benchmarkAreaCurrent"],
  [10, "perPersonEnergy"],
] as const) {
  const fields = ["climate", "heatClass", "facilitySize", `benchmark${table}Limit`, `benchmark${table}Reference`,
    `benchmark${table}Target`, current, `benchmark${table}Outcome`];
  fields.forEach((key, column) => cell(table, 1, column, [key]));
}

cell(11, 1, 1, ["serviceWaterElectricityAverage"]);
cell(11, 1, 2, ["serviceWaterElectricityFee"]);
cell(11, 1, 3, ["serviceElectricityWaterSharePct"]);
cell(11, 4, 1, ["serviceStaff"]);
cell(11, 4, 2, ["serviceAnnualStaffCost"]);
cell(11, 4, 3, ["servicePayrollSharePct"]);
cell(11, 5, 2, ["repairAverage"]);
cell(11, 5, 3, ["serviceRepairSharePct"]);
cell(11, 7, 2, ["serviceFee"]);
cell(11, 7, 3, ["serviceFeeSharePct"]);

for (const [index, lamp] of [1, 2, 3, 5, 4].entries()) {
  ["Name", "Count", "BeforeW", "AfterW", "UnitCost", "Cost", "Hours"].forEach((suffix, column) =>
    cell(12, index + 1, column, [`lamp${lamp}${suffix}`]));
}
cell(12, 6, 1, ["lightingRetrofitCount"]);
cell(12, 6, 5, ["lightingEquipmentCost"]);

for (const [index, key] of [...investmentRows, "other"].entries()) {
  cell(14, index + 1, 2, [`${key}InvestmentUsed`]); cell(14, index + 1, 3, [`${key}InvestmentPct`]);
}
for (const [index, fields] of [
  ["lightingRetrofitCount"], ["solarCapacityKw", "solarPanelCount", "solarInverterCount"], ["rainTotalUnits", "rainTankVolume"],
  ["monitorSoftwareCount", "monitorGatewayCount"], ["heatControlCount", "heatValveCount", "heatUltrasonicCount"],
  ["transformerOldModel", "transformerNewModel", "transformerCapacity", "transformerRetrofitCount"], [field("otherMeasureQuantity", "其他技术措施主要工程量")], ["contingencyPct"],
].entries()) cell(14, index + 1, 1, fields);
cell(14, 7, 0, ["otherMeasures"]);
cell(14, 8, 2, ["proposalContingencyCost"]);
cell(14, 8, 3, ["contingencyInvestmentPct"]);
cell(14, 9, 2, ["proposalTotalInvestment"]);
cell(14, 9, 3, ["proposalTotalInvestmentPct"]);

for (const [index, fields] of [
  ["lightingSavingWan", "", "", "lightingSavingCoal", "lightingSavingCarbon", "lightingInvestmentUsed", "lightingPayback"],
  ["solarSelfUseWan", "", "", "solarSavingCoal", "solarSavingCarbon", "solarInvestmentUsed", "solarPayback"],
  ["", "", "proposalTargetWaterSaving", "", "", "waterInvestmentUsed", "rainDesignPayback"],
  ["", "", "", "", "", "monitorInvestmentUsed"],
  ["", "heatingSavedGj", "", "tableHeatingSavingCoal", "tableHeatingSavingCarbon", "heatingInvestmentUsed", "heatingPayback"],
  ["transformerBasisSavingWan", "", "", "transformerBasisSavingCoal", "transformerBasisSavingCarbon", "transformerInvestmentUsed", "transformerPayback"],
  ["otherSavingsElectricityWan", "otherSavingsHeatGjUsed", "otherSavingsWaterM3Used", "otherSavingCoal", "otherSavingCarbon", "otherInvestmentUsed", "otherPayback"],
  ["annualElectricitySavingWan", "proposalAnnualHeatSaving", "proposalTargetAnnualWaterSaving", "proposalAnnualCoalSaving", "proposalAnnualCarbonSaving", "proposalInvestmentSubtotal"],
].entries()) fields.forEach((key, column) => { if (key) cell(15, index + 1, column + 1, [key]); });
cell(15, 7, 0, ["otherMeasures"]);

const scheduleStages = ["资料与现场核定", "深化设计", "设备采购", "分区安装", "联动调试", "试运行与验收"];
for (const [index, stage] of scheduleStages.entries()) cell(16, index + 1, 2, [field(`schedule${index + 1}Weeks`, `${stage}周期`, "周")]);
cell(16, 6, 1, [field("trialRunDays", "试运行时长", "天")]);

// Keep named input IDs previously used by existing workspaces whose fields are no longer printed.
for (const [key, label, unit] of [
  ["serviceTeamDescription", "运维班组与在岗情况", ""], ["salaryStartSuffix", "统计起始年份后两位", ""],
  ["waterEquipmentState", "节水器具运行状态", ""], ["greenWaterSource", "绿化浇灌水源", ""],
  ["serviceRepairBasis", "运维维修费用核算口径", ""], ["offlineMeterCount", "未联网表计数量", "块"],
  ["transformerLossSource", "变压器损耗参数来源", ""], ["otherMeasuresSelected", "其他技术措施选用情况", ""],
] as const) field(key, label, unit || undefined);

export const paragraphFormulas: Record<string, string[]> = {
  p108: ["meter6Pct", "meter6Gap"],
  p114: ["electricityCoalFactorUsed", "baselineCoal"],
  p115: ["weightedElectricityPrice", "weightedWaterPrice"],
  p117: ["electricityIntensity", "summerElectricity", "summerElectricityPct"],
  p121: ["meteredElectricityTotal"],
  p129: ["heatingCostCalculated", "heatFromInvoice"],
  p133: ["operationsTotalAverage"],
  p155: ["annualElectricitySavingWan", "proposalWaterTargetPct", "proposalEnergySavingsPct", "proposalCarbonSavingsPct"],
  p157: ["baselineCarbon", "carbonIntensity", "policy2030CarbonIntensityLimit", "policy2030EnergyIntensityLimit", "policy2030WaterPerPersonLimit",
    "policy2030CarbonIntensityComparison", "policy2030EnergyIntensityComparison", "proposalWaterTargetPct"],
  p163: ["perPersonEnergy", "heatingDeductionCoal", "noHeatEnergyIntensity", "benchmarkTimeCorrectionFactor",
    "benchmarkDensityCorrectionFactor", "correctedEnergyIntensity"],
  p175: ["historyElectricityCostAverage", "historyWaterCostAverage", "serviceWaterElectricityFeeWan",
    "serviceAnnualStaffCost", "repairAverage", "serviceFeeWan"],
  p192: ["lightingEquipmentCost"],
  p193: ["lightingInvestmentUsed"],
  p195: ["lightingEquivalentHours", "lightingSavingKwh", "lightingSavingCost"],
  p204: ["solarPanelCount", "solarMaxDcAcRatio", "solarMinAcCapacity", "solarMinInverterCount"],
  p206: ["solarAnnualElectricityUsedKwh", "solarCapacityKw", "solarMountTypeUsed", "solarComprehensiveUnitCost", "solarInvestmentUsedWan",
    "solarGenerationKwh", "solarGenerationWan", "solarGenerationAnnualUsePct", "solarSummerMonthlyElectricityWan", "solarSelfUseKwh", "solarSelfUseWan",
    "solarCurtailedWan"],
  [officePhotovoltaicInvestmentParagraph]: ["solarRoofInvestment", "solarGroundInvestment", "solarWallInvestment", "solarInvestmentUsed"],
  p215: ["rainTotalVolume"],
  p217: ["rainSavedWater", "rainDesignSavingCost", "waterInvestmentUsed"],
  p226: ["monitorInvestmentUsed"],
  p237: ["heatingTargetSupplyTempC"],
  p241: ["heatingInvestmentUsedWan", "baselineHeat", "heatingSavedGj", "heatingOnlyRetrofitGj", "heatingForecastSavingCoal",
    "heatingForecastSavingCarbon", "heatingMeasuredBaselineReview", "heatingVerifiedSavingGj", "heatingSavingCost"],
  p246: ["transformerLoadUsedPct"],
  p248: ["transformerRouteLossBeforeKwh", "transformerRouteLossAfterKwh", "transformerRouteSavingKwh", "transformerRefIdleSavingKwh", "transformerAuditTotalSavingKwh",
    "transformerRefLoadSavingKwh", "transformerAuditSavingDeltaKwh", "transformerAuditSavingCost", "transformerAuditSavingCostDisplayWan",
    "transformerAuditSavingCoal", "transformerAuditSavingCarbon", "transformerBasisSavingKwh"],
  p252: ["transformerRouteLossBeforeKwh", "transformerRouteLossAfterKwh", "transformerRouteSavingKwh", "transformerAuditSavingDeltaKwh",
    "transformerVerifiedLoadPct", "transformerBaselineBoundaryReview", "transformerBasisSavingKwh", "transformerBasisSavingCoal",
    "transformerBasisSavingCarbon", "transformerSavingCost"],
  p270: ["transformerBasisSavingWan", "transformerBasisSavingCoal", "transformerBasisSavingCarbon", "transformerSavingCost", "transformerPayback"],
  p259: ["proposalInvestmentSubtotal", "proposalContingencyCost", "proposalTotalInvestment"],
  p264: ["rainDesignPayback", ...new Set(officeAnnualCostFields),
    "staticPayback", "discountedPayback", "internalRateOfReturn", "netPresentValue"],
};
