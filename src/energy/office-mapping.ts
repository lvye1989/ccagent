import { investmentRows, officeField as field } from "./office-fields.js";
import { meteredUse, serviceLineIds } from "./office-formulas.js";

const equipmentLedger = field("equipmentLedger", "设备台账名称");
const mainEnergySystems = field("mainEnergySystems", "主要用能系统");

export const paragraphFields: Record<string, string[]> = {
  p3: ["projectName"],
  p12: ["author"],
  p13: ["issueDate"],
  p96: ["projectName", "projectAddress", "owner", "facilityUse", "buildingCount", "buildingArea", "occupants", "buildingComposition"],
  p99: ["structure", "roofType", "coolingType", equipmentLedger, "heatSource", "exchangerCount", "exchangerType",
    "transformerCount", "transformerModel", "transformerCapacity", mainEnergySystems, "fuelTypes"],
  p101: ["powerCompany", "powerLine", field("incomingVoltage", "进线电压"), field("supplyVoltage", "供电电压"),
    field("coolingPeriod", "制冷运行时段"), field("coolingDays", "制冷运行天数", "天"), field("coolingHoursPerDay", "日均制冷时长", "h"),
    "lightingGroupCount", "lightingCount", "lightingOldRatedKw"],
  p102: ["waterCompany", "waterUse", field("waterReuseStatus", "雨水及中水回用设施现状"), field("sewageDestination", "污水去向")],
  p103: ["fuelUse"],
  p104: ["electricMeterCountUsed", "waterMeterCountUsed", "heatMeterCountUsed", "meteringMethod"],
  p112: ["historyYear1", "historyYear3", "baselineYearUsed", "historyElectricityAverage", "historyElectricityCostAverage",
    "historyWaterAverageM3", "historyWaterCostAverage"],
  p114: [field("coalFactorSource", "热力及燃料折标煤系数及依据")],
  p115: ["weightedElectricityPrice", "weightedWaterPrice"],
  p117: ["baselineYearUsed", "baselineElectricity", "baselineElectricityCost", "baselineElectricityPrice",
    "summerElectricity", "summerElectricityPct", field("electricitySeasonalCause", "用电变化原因")],
  p118: ["baselineYearUsed"],
  p121: ["hvacKwhWan", "hvacKwhShare", "lightingKwhWan", "lightingKwhShare", "officeKwhWan", "officeKwhShare", "dominantElectricityUse"],
  p125: ["baselineWater", "baselineWaterChangeDirection",
    "baselineWaterChange", "perPersonWater", "highWaterMonths", "highWaterTotal", "highWaterPct"],
  p126: ["baselineYearUsed"],
  p129: ["heatSource", "heatBillingMode", "basisHeatCost", "heatingBillingAreaUsed", "heatingPeriod", "heatingDays",
    "baselineHeat", "baselineGasoline", "baselineGasolineCostWan"],
  p133: [field("existingMaintenanceStaff", "现有水电班组人数", "人", ["运维人数"]), "salaryAverage",
    "historyYear2", "historyYear3", "repairAverage"],
  p137: ["baselineYearUsed"],
  p140: [field("heatingIssue", "供暖不均或过量供热现象与依据", undefined, ["供暖问题", "供热问题"]), "baselineHeat"],
  p141: [field("lightingIssue", "低效灯具及功率、照度或时长实测记录"), "lightingKwh", "lightingKwhShare"],
  p142: [field("electricityIssue", "异常负荷及涉及设备和记录依据"), "summerElectricity", "summerElectricityPct"],
  p143: [field("waterIssue", "节水器具、用水和可替代需求记录"), "baselineWater", "greenWaterM3"],
  p144: [field("roofUtilization", "屋面资源利用情况、结构条件及接入点负荷"), "solarRoofArea"],
  p145: [field("distributionIssue", "变压器能效或损耗实测情况"), "meter6Gap", "meter6Pct", "transformerCount", "transformerCapacity"],
  p147: ["energyPolicy", field("policyOtherBaselineYear", "其他适用政策基期", "年"), "targetYear",
    field("policyEnergyIntensityTargetPct", "政策能耗强度降幅", "%"),
    field("policyCarbonIntensityTargetPct", "政策碳排放强度降幅", "%")],
  p149: [field("lightingMeasureName", "照明系统节能改造名称")],
  p150: [field("solarMeasureName", "屋面分布式光伏发电建设名称")],
  p151: [field("waterMeasureName", "雨水回收系统建设名称")],
  p152: [field("monitorMeasureName", "能源监测平台建设名称")],
  p153: [field("heatingMeasureName", "供暖系统气候补偿改造名称")],
  p154: [field("transformerMeasureName", "变压器能效提升改造名称")],
  p155: ["annualElectricitySavingWan", "waterSavingsPct", "energySavingsPct", "carbonSavingsPct"],
  p157: ["carbonFactorSource", field("otherCarbonFactorSource", "热力及燃料排放因子及依据"),
    "policy2030CarbonIntensityLimit", "policy2030EnergyIntensityLimit", "policy2030WaterPerPersonLimit",
    "policy2030CarbonIntensityComparison", "policy2030EnergyIntensityComparison", "policy2030WaterPerPersonComparison"],
  p160: ["projectAddress", "buildingArea", "applicableBenchmark", "climate", "heatClass", "facilitySize"],
  p163: ["perPersonEnergy", "noHeatEnergyIntensity"],
  p169: ["contractMode", field("investmentParty", "投资方"), field("operatingParty", "运营方"), "contractYears", "paymentMode"],
  p172: ["serviceEnergyScope", field("serviceEquipmentScope", "纳入托管的系统和设备"),
    field("serviceStaffScope", "纳入托管的岗位及人数"), field("serviceScope", "托管约定服务范围"), "serviceExclusions"],
  p173: ["serviceBoundary"],
  p175: ["serviceFee"],
  p179: [field("settlementShareRule", "双方分配比例或阶梯规则"), field("settlementCycle", "预结及清算周期")],
  p181: [field("transferLeadMonths", "移交准备期", "月"), field("warrantyMonths", "移交后质保期限", "月")],
  p186: ["lightingGroupCount", "lightingCount", "lightingOldRatedKw", equipmentLedger, field("lightingSurvey", "照明现场核查结果")],
  p190: ["lightingRetrofitCount"],
  p193: ["lightingInvestmentUsed", "lightingInstallationCost"],
  p195: ["lightingBeforeKw", "lightingAfterKw", field("lightingHoursSource", "照明运行时长依据"),
    "lightingSavingKwh", "lightingSavingCoal", "lightingSavingCarbon"],
  p200: ["buildingCount", field("solarRoofSetup", "拟布置光伏的建筑及屋面"), "solarRoofArea", field("solarGridSource", "光伏接入与配电资料")],
  p204: ["solarCapacityKw", "solarPanelCount", "solarPanelWp", "solarInverterCount", "solarInverterKw",
    field("solarLinkCount", "光伏接入单元数量"), field("solarSeriesCount", "光伏组件串数", "串"),
    field("solarPanelsPerSeries", "每串组件数量", "块"), field("solarDcCable", "光伏直流电缆长度", "m"),
    field("solarAcCable", "光伏交流电缆长度", "m"), field("solarCableTray", "光伏电缆桥架长度", "m"),
    field("solarGridMeterCount", "并网保护计量柜数量", "套"), "solarHorizontalIrradiation", "solarStorageMode", "solarMaxDcAcRatio",
    "solarDcCapacity", "solarAcCapacity", "solarDcAcRatio", "solarDcAcRatioCheck", "solarMinAcCapacity", "solarMinInverterCount"],
  p206: ["solarGenerationCapacity", "solarEquivalentHours", field("solarYieldSource", "辐照数据及发电模拟资料"), "solarSelfUsePct",
    "solarSelfUseWan", "solarCurtailedWan", "solarInvestment", field("solarInvestmentBasis", "光伏投资估算依据")],
  p211: ["baselineWater", "greenWaterM3", "greenWaterPct", "rainReplaceableDemandM3"],
  p215: ["rainBuildings", "rainUnitsPerBuilding", "rainTankVolume", "rainTotalVolume"],
  p217: ["waterTargetPct", "rainSavedWater", field("rainSavingsSource", "降雨、集水面积和调蓄利用测算资料"), "waterInvestment"],
  p222: ["electricMeterCountUsed", "waterMeterCountUsed", "heatMeterCountUsed", field("offlineMeterScope", "未联网计量点及统计缺口")],
  p226: [field("monitorSoftwareCount", "能源监测软件数量", "套"), field("monitorServerCount", "边缘主机及 UPS 数量", "套"),
    "monitorGatewayCount", field("monitorElectricMeters", "平台接入的既有电表", "块"), field("monitorWaterMeters", "平台接入的既有水表", "块"),
    field("monitorNewElectricMeters", "新增照明回路计量点", "块"), field("monitorNewWaterMeters", "用水计量补点", "处"),
    field("monitorCable", "能源监测通信线缆", "m"), "monitorInvestment"],
  p235: [field("heatingSurvey", "供暖运行及室温实测记录")],
  p239: [field("heatingBranchCount", "供暖一次侧独立支路数"), field("heatControlCount", "气候补偿主控柜数量", "套"),
    field("heatValveCount", "电动调节阀数量", "套"), field("heatUltrasonicCount", "超声波热量表数量", "套"),
    field("heatOutdoorSensors", "室外温度传感器数量", "套"), field("heatIndoorSensors", "室内温度点位数量", "个"),
    field("heatIoTemperature", "供回水温度点位数量", "个"), field("heatPressurePoints", "供热压力测点数量", "个"),
    field("heatControlCable", "供暖控制线缆长度", "m"), field("heatAdjustedBuildings", "调试平衡的建筑数量", "栋")],
  p241: ["heatingTargetPct", field("heatingTargetSource", "节热率取值依据"), "heatingSavedGj", "heatingSavingCoal",
    "heatingSavingCarbon", "heatingInvestment"],
  p246: ["transformerCount", field("transformerRetrofitScope", "拟更换变压器型号及数量"), field("transformerSurvey", "配电设备核查结果")],
  p248: ["transformerNewModel"],
  p250: ["transformerOldIdleW", "transformerNewIdleW", "transformerOldLoadW", "transformerNewLoadW", "transformerInvestment"],
  p252: ["transformerLoadUsedPct", "transformerHours", "transformerSavingWan", "transformerSavingCoal", "transformerSavingCarbon"],
  p257: [field("otherMeasures", "其他技术措施名称")],
  p259: ["proposalTotalInvestment", "contingencyPct"],
  p265: ["lightingInvestmentUsed", "lightingSavingWan", "lightingSavingCarbon"],
  p266: ["solarInvestment", "solarSelfUseWan", "solarSavingCarbon"],
  p267: ["waterInvestment", "waterTargetPct", "rainSavedWater"],
  p268: ["monitorInvestment"],
  p269: ["heatingInvestment", "heatingSavedGj", "heatingSavingCarbon"],
  p270: ["transformerInvestment", "transformerBasisSavingWan", "transformerBasisSavingCarbon"],
  p271: ["proposalTotalInvestment", "baselineYearUsed", "annualElectricitySavingWan", "annualHeatSaving", "annualWaterSaving",
    "annualCoalSaving", "annualCarbonSaving"],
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
  ["transformerCount", "transformerModel", "transformerCapacity"], ["heatSource", "coolingType", "exchangerCount", "exchangerType"],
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
  ["baselineWater", "retrofitWater", "waterSavingsPct"],
  ["baselineHeat", "retrofitHeat", "heatSavingsPct"],
  ["baselineCoal", "actualOrProjectedRetrofitCoal", "energySavingsPct"],
  ["energyIntensity", "retrofitEnergyIntensity", "retrofitEnergyIntensitySavingsPct"],
  ["baselineCarbon", "retrofitCarbon", "carbonSavingsPct"],
  ["carbonIntensity", "retrofitCarbonIntensity", "carbonIntensitySavingsPct"],
  ["baselineWaterPerPerson", "retrofitWaterPerPerson", "waterPerPersonSavingsPct"],
].entries()) fields.forEach((key, column) => cell(8, index + 1, column + 2, [key]));

for (const [table, current] of [
  [9, "benchmarkAreaCurrent"],
  [10, "perPersonEnergy"],
] as const) {
  const fields = ["climate", "heatClass", "facilitySize", `benchmark${table}Limit`, `benchmark${table}Reference`,
    `benchmark${table}Target`, current, `benchmark${table}Outcome`];
  fields.forEach((key, column) => cell(table, 1, column, [key]));
}

for (const [index, key] of serviceLineIds.entries()) {
  cell(11, index + 1, 2, [key]);
  cell(11, index + 1, 3, [`serviceLine${index + 1}Pct`]);
}
cell(11, 1, 1, ["historyElectricityCostAverage"]);
cell(11, 2, 1, ["historyWaterCostAverage"]);
cell(11, 4, 1, ["serviceStaff", "serviceStaffCost"]);
cell(11, 5, 1, ["repairAverage"]);
cell(11, 6, 1, ["serviceRiskPct"]);
cell(11, 7, 2, ["serviceFee"]);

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
  ["lightingRetrofitCount"], ["solarGenerationCapacity", "solarPanelCount", "solarInverterCount"], ["rainTotalUnits", "rainTankVolume"],
  ["monitorSoftwareCount", "monitorGatewayCount"], ["heatControlCount", "heatValveCount", "heatUltrasonicCount"],
  ["transformerNewModel", "transformerRetrofitCount"], [field("otherMeasureQuantity", "其他技术措施主要工程量")], ["contingencyPct"],
].entries()) cell(14, index + 1, 1, fields);
cell(14, 7, 0, ["otherMeasures"]);
cell(14, 8, 2, ["proposalContingencyCost"]);
cell(14, 8, 3, ["contingencyInvestmentPct"]);
cell(14, 9, 2, ["proposalTotalInvestment"]);

for (const [index, fields] of [
  ["lightingSavingWan", "", "", "lightingSavingCoal", "lightingSavingCarbon", "lightingInvestmentUsed", "lightingPayback"],
  ["solarSelfUseWan", "", "", "solarSavingCoal", "solarSavingCarbon", "solarInvestment", "solarPayback"],
  ["", "", "rainSavedWater", "", "", "waterInvestment", "waterPayback"],
  ["", "", "", "", "", "monitorInvestment"],
  ["", "heatingSavedGj", "", "heatingSavingCoal", "heatingSavingCarbon", "heatingInvestment", "heatingPayback"],
  ["transformerBasisSavingWan", "", "", "transformerBasisSavingCoal", "transformerBasisSavingCarbon", "transformerInvestment", "transformerPayback"],
  ["otherSavingsElectricityWan", "otherSavingsHeatGj", "otherSavingsWaterM3", "otherSavingCoal", "otherSavingCarbon", "otherInvestment", "otherPayback"],
  ["annualElectricitySavingWan", "annualHeatSaving", "annualWaterSaving", "annualCoalSaving", "annualCarbonSaving", "proposalInvestmentSubtotal"],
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
  p125: ["perPersonWater"],
  p129: ["heatingCostCalculated", "heatFromInvoice"],
  p133: ["operationsTotalAverage"],
  p155: ["annualCoalSaving", "energySavingsPct", "waterSavingsPct", "carbonSavingsPct"],
  p157: ["baselineCarbon", "carbonIntensity", "policy2030CarbonIntensityLimit", "policy2030EnergyIntensityLimit", "policy2030WaterPerPersonLimit",
    "policy2030CarbonIntensityComparison", "policy2030EnergyIntensityComparison", "policy2030WaterPerPersonComparison"],
  p163: ["energyIntensity", "perPersonEnergy", "noHeatEnergyIntensity", "correctedEnergyIntensity"],
  p175: ["serviceFee", "contractAdjustedFee"],
  p179: ["companyShareCalculatedPct", "serviceCompanyBenefit", "ownerBenefit"],
  p192: ["lightingEquipmentCost"],
  p195: ["lightingEquivalentHours", "lightingSavingKwh", "lightingSavingCost"],
  p204: ["solarMaxDcAcRatio", "solarMinAcCapacity", "solarMinInverterCount"],
  p206: ["solarGenerationWan", "solarRealizedValue", "solarGenerationValue", "solarEfficiency"],
  p215: ["rainTotalVolume"],
  p217: ["rainSavedWater", "rainWaterValue", "waterSavingsPct"],
  p241: ["heatingSavedGj", "heatingSavingCost"],
  p252: ["transformerEfficiency", "powerFactor", "transformerLoadCalculatedPct", "transformerLossBeforeWan", "transformerLossAfterWan", "transformerSavingWan", "transformerSavingCost"],
  p259: ["proposalInvestmentSubtotal", "proposalContingencyCost", "proposalTotalInvestment"],
  p264: ["annualElectricitySavingCost", "annualWaterSavingCost", "annualHeatSavingCost", "annualProjectSaving",
    "staticPayback", "discountedPayback", "internalRateOfReturn", "netPresentValue"],
};
