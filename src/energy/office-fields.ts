import type { EnergyField } from "./types.js";

export const officeFields = new Map<string, EnergyField>();

export function officeField(id: string, label: string, unit?: string, aliases?: string[]) {
  if (!officeFields.has(id)) officeFields.set(id, { id, label, ...(unit ? { unit } : {}), ...(aliases?.length ? { aliases } : {}) });
  return id;
}

const inputs: [id: string, label: string, unit?: string, aliases?: string[]][] = [
  ["projectName", "项目名称", undefined, ["项目全称"]], ["projectAddress", "项目地址", undefined, ["详细地址", "项目所在地"]],
  ["owner", "业主单位", undefined, ["用能单位", "委托方名称", "建设单位"]], ["author", "编制单位"], ["issueDate", "编制日期"],
  ["facilityUse", "项目功能", undefined, ["项目类型", "建筑用途"]], ["buildingCount", "建筑栋数", "栋", ["建筑总栋数"]],
  ["buildingArea", "总建筑面积", "㎡", ["建筑总面积", "建筑面积"]], ["heatingArea", "供暖面积", "㎡", ["供热面积", "供暖（空调）面积", "计费面积"]],
  ["occupants", "用能人数", "人", ["日常用能人数", "日平均用能人数"]],
  ["staffOccupants", "在编人员", "人"], ["residentOccupants", "常驻服务人员", "人"], ["visitorOccupants", "日均流动人员", "人"],
  ["buildingComposition", "建筑组成"], ["structure", "建筑结构"], ["roofType", "屋顶类型", undefined, ["屋面结构"]],
  ["powerCompany", "供电公司"], ["powerLine", "供电线路"], ["waterCompany", "供水公司"], ["waterUse", "用水用途"],
  ["fuelTypes", "其他用能品种"], ["fuelUse", "燃料用途"], ["meteringMethod", "计量数据采集方式"],
  ["electricMeterCount", "电表数量", "块"], ["waterMeterCount", "水表数量", "块"], ["heatMeterCount", "热量表数量", "块"],
  ["baselineYear", "基准年", "年", ["改造前基准年"]], ["targetYear", "目标年", "年"], ["energyPolicy", "政策文件名称"],
  ["targetDescription", "节能降碳政策目标"], ["statisticsPeriod", "账单统计期", "年"],
  ["electricityKwh", "基准年用电量", "kWh", ["基准年购电量", "年度用电量", "基准年电量"]], ["electricityCost", "基准年电费", "元", ["基准年电费合计"]],
  ["electricityPrice", "电价", "元/kWh", ["平均电价", "加权平均电价", "综合到户电价"]], ["waterM3", "基准年用水量", "m³", ["基准年用水", "年度用水量"]],
  ["waterCost", "基准年水费", "元"], ["waterPrice", "水价", "元/m³", ["平均水价", "加权平均水价"]],
  ["heatGj", "基准年供热量", "GJ", ["年供热量"]], ["heatCost", "基准年热费", "元", ["年供热费用", "年应付热费"]],
  ["heatPrice", "热价", "元/GJ", ["单位热量热价", "按热量计费单价"]], ["heatingDailyPrice", "按面积每日供热单价", "元/(㎡·天)", ["供热单价", "供热价格"]],
  ["heatBillingMode", "供热计费方式（热量计费、面积计费或其他）"], ["heatingBillingArea", "供热计费面积", "㎡"],
  ["heatingSeasonPrice", "按采暖季面积计费单价", "元/㎡"],
  ["heatRealizableSavingWan", "按合同可兑现的气候补偿年热费节约额", "元/年"],
  ["otherHeatRealizableSavingWan", "按合同可兑现的其他措施年热费节约额", "元/年"],
  ["heatingDays", "采暖期天数", "天"], ["heatingPeriod", "采暖期起止日期"], ["heatSource", "供热方式", undefined, ["供暖方式"]],
  ["gasM3", "燃气消耗量", "m³", ["天然气用量"]], ["gasolineL", "汽油消耗量", "L", ["公务车辆汽油消耗量", "汽油用量"]],
  ["gasolineCost", "汽油费用", "元"], ["gasolineBasis", "公务车辆用能统计口径"],
  ["electricityCoalFactor", "电力折标准煤系数", "kgce/kWh"], ["heatCoalFactor", "热力折标准煤系数", "kgce/GJ"],
  ["gasCoalFactor", "燃气折标准煤系数", "kgce/m³"], ["gasolineCoalFactor", "汽油折标准煤系数", "kgce/L"],
  ["electricityCarbonFactor", "电网二氧化碳排放因子", "kgCO₂/kWh", ["电力碳排放因子", "电网排放因子"]], ["heatCarbonFactor", "供热碳排放因子", "kgCO₂/GJ"],
  ["gasCarbonFactor", "燃气碳排放因子", "kgCO₂/m³"], ["gasolineCarbonFactor", "汽油碳排放因子", "kgCO₂/L"], ["carbonFactorSource", "碳排放因子取值来源"],
  ["heatingSupplementCoal", "其他应扣除供暖能耗折标煤量", "tce"],
  ["coolingType", "制冷方式"], ["acType", "空调类型"], ["acCount", "空调数量", "台", ["空调设备总台数", "空调总台数"]],
  ["acGroup1Horsepower", "第一类空调规格", "匹"], ["acSmallCount", "1.5匹挂机数量", "台"], ["acGroup2Horsepower", "第二类空调规格", "匹"], ["acLargeCount", "2匹柜机数量", "台"],
  ["exchangerCount", "换热器数量", "台"], ["exchangerType", "换热器类型"],
  ["lightingKwh", "照明分项年用电量", "kWh", ["照明年用电量", "照明用电量", "分项用电量照明"]],
  ["hvacKwh", "空调分项年用电量", "kWh", ["空调年用电量", "空调通风用电量"]], ["officeKwh", "办公设备分项用电量", "kWh"],
  ["pumpKwh", "给排水及水系统年用电量", "kWh"], ["miscElectricityKwh", "电梯及厨房等年用电量", "kWh"], ["distributionKwh", "变压器及线路损耗电量", "kWh"],
  ["dominantElectricityUse", "主要用电系统"], ["greenWaterM3", "绿化用水量", "m³"], ["highWaterMonths", "用水旺季月份范围", "月"],
  ["highElectricityMonths", "用电集中月份"], ["domesticWaterM3", "基准年生活用水量", "m³"],
  ["nonDomesticWaterM3", "基准年非生活用水量合计", "m³"],
  ["previousYearWaterM3", "上一完整年度用水量", "m³"],
  ["highWaterM3", "用水旺季用水量", "m³"],
  ["facilitySize", "机关建筑规模"], ["sizeStandardClause", "建筑规模分类条文"], ["applicableBenchmark", "适用能耗定额标准"],
  ["climate", "气候区域"], ["heatClass", "供暖类型分类"], ["correctionClause", "面积指标修正条文"], ["areaCorrectionFactor", "面积指标修正系数"],
  ["contractMode", "合同模式", undefined, ["合同能源管理模式"]], ["contractYears", "合同期限", "年", ["合同期", "合同期年限"]],
  ["paymentMode", "合同付费方式"], ["assetTransferMode", "期满资产处置方式"], ["serviceEnergyScope", "托管能源品种"],
  ["serviceBoundary", "托管计量边界"], ["serviceExclusions", "托管费不包含费用"], ["serviceStaff", "运维人员数量", "人"],
  ["serviceStaffCost", "人均年度工资及福利", "元/人·年"], ["serviceHeatCost", "纳入托管的供暖费", "元"], ["serviceRiskPct", "风险与管理费率", "%"],
  ["serviceHeatIncluded", "供暖费用是否纳入托管（是/否）"],
  ["serviceBaseEnergyCost", "基准能源费用", "元"], ["serviceAdjustmentPct", "能源托管费调整系数", "%"],
  ["sharedBenefit", "合同确认可分享节能效益", "元"], ["companyInvestment", "节能服务公司投资额", "元"], ["companySharePct", "合同约定服务方效益分享比例", "%"],
  ["measurementMethod", "节能量核定方法"], ["tieredSettlement", "节能效益阶梯分享比例"], ["settlementInterim", "预结算周期"],
  ["settlementFinal", "清算周期"], ["energyPriceAdjustmentRule", "单价调整计算规则"],
  ["lightingGroupCount", "灯具类型数量", "类"], ["lightingCount", "灯具总数", "盏/支", ["灯具总数量"]], ["lightingType", "灯具类型", undefined, ["现有灯具类型"]],
  ["lightingOldRatedKw", "现状灯具铭牌总功率", "kW"], ["lightingLegacyCount", "低效在役灯具数量", "盏"],
  ["lightingHours", "照明年等效运行时长", "h", ["照明改造运行小时数", "照明年运行时长"]],
  ["lightingRetrofitBaselineKwh", "拟改造回路基准年用电量", "kWh"],
  ["lightingInstallationCost", "照明安装及配套费用", "元"],
  ["lightingInvestment", "照明改造投资", "元"], ["solarInvestment", "光伏投资", "元"], ["waterInvestment", "雨水回收投资", "元"],
  ["monitorInvestment", "能源监测平台投资", "元"], ["heatingInvestment", "供暖气候补偿投资", "元"], ["transformerInvestment", "变压器改造投资", "元"],
  ["otherInvestment", "其他选用措施投资", "元"], ["contingencyPct", "基本预备费率", "%"],
  ["solarRoofArea", "光伏可布置屋面面积", "㎡"], ["solarCapacityKw", "光伏装机容量", "kWp", ["装机容量"]], ["solarEquivalentHours", "光伏年等效利用小时数", "h"],
  ["solarSelfUsePct", "光伏自用率", "%"], ["solarActualKwh", "实际发电量", "kWh"], ["solarTheoryKwh", "理论发电量", "kWh"],
  ["solarPanelCount", "光伏组件数量", "块"], ["solarPanelWp", "光伏单块组件功率", "Wp"],
  ["solarInverterCount", "逆变器数量", "台"], ["solarInverterKw", "单台逆变器额定功率", "kW"],
  ["solarHorizontalIrradiation", "项目所在地年水平面太阳总辐照量", "kWh/㎡", ["年水平面总辐照量", "太阳总辐照量"]],
  ["solarStorageMode", "光伏是否配置储能（无储能/有储能）"],
  ["rainBuildings", "安装雨水回收设备的楼栋数量", "栋"], ["rainUnitsPerBuilding", "每栋雨水回收设备数量", "套/栋"], ["rainTankVolume", "雨水回收桶单套容积", "m³"],
  ["waterTargetPct", "雨水回收目标节水率", "%"], ["heatingTargetPct", "供暖目标节热率", "%"], ["monitorGatewayCount", "采集网关数量", "台"],
  ["rainEffectiveReuseM3", "年有效雨水回用量", "m³"], ["rainReplaceableDemandM3", "年可替代自来水需求", "m³"],
  ["transformerCount", "变压器数量", "台"], ["transformerModel", "变压器型号"], ["transformerCapacity", "变压器容量", "kVA", ["变压器额定容量"]],
  ["transformerNewModel", "拟选变压器型号"], ["transformerOldIdleW", "原变压器空载损耗", "W", ["空载损耗"]], ["transformerNewIdleW", "新变压器空载损耗", "W"],
  ["transformerOldLoadW", "原变压器额定负载损耗", "W", ["负载损耗"]], ["transformerNewLoadW", "新变压器额定负载损耗", "W"],
  ["transformerLoadPct", "变压器实际负载率", "%", ["变压器负载率", "负载率"]], ["transformerHours", "变压器年带电时间", "h"],
  ["transformerRetrofitCount", "更换变压器数量", "台"], ["transformerInputKw", "变压器输入功率", "kW"],
  ["transformerInBaseline", "原变压器损耗是否计入基准购电量（是/否）"],
  ["transformerOutputKw", "变压器输出功率", "kW"], ["transformerActiveKw", "变压器有功功率", "kW"], ["transformerApparentKva", "变压器视在功率", "kVA"],
  ["transformerActualKva", "变压器实际负载", "kVA"],
  ["otherSavingsElectricityKwh", "其他措施节电量", "kWh"], ["otherSavingsHeatGj", "其他措施节热量", "GJ"], ["otherSavingsWaterM3", "其他措施节水量", "m³"],
  ["annualCashFlows", "各年净现金流（逗号分隔，数字内不加千分位）", "元"], ["discountPct", "折现率", "%"],
  ["annualNetSaving", "实测或核定年净节约费用", "元/年"],
  ["annualIncrementalOpexWan", "改造新增年运维成本", "元/年"],
  ["solarCountsForEnergy", "按适用统计规则光伏自用是否计入综合节能量（是/否）"],
  ["retrofitEnergyTce", "改造后实测综合能耗", "tce"],
  ["retrofitBuildingArea", "改造后核验范围建筑面积", "㎡"],
  ["retrofitOccupants", "改造后日平均用能人数", "人"],
  ["policy2025EnergyIntensity", "2025年政策基准单位建筑面积能耗", "kgce/㎡"],
  ["policy2025CarbonIntensity", "2025年政策基准单位建筑面积碳排放", "kgCO₂/㎡"],
  ["policy2025WaterPerPerson", "2025年政策基准人均用水量", "m³/人"],
];
for (const input of inputs) officeField(...input);

const historical = [
  ["historyYear", "年份", "年"], ["historyElectricity", "用电量", "万kWh"], ["historyElectricityCost", "电费", "元"],
  ["historyWater", "用水量", "万m³"], ["historyWaterCost", "水费", "元"], ["historyHeat", "供热量", "GJ"],
  ["historyElectricityKwh", "账单用电量", "kWh"], ["historyWaterM3", "账单用水量", "m³"],
  ["historyHeatCost", "供热费", "元"], ["historyGasoline", "汽油用量", "L"], ["historyGasolineCost", "汽油费用", "元"],
  ["historySalary", "工资及福利", "元"], ["historyRepair", "维修费用", "元"],
] as const;
for (let index = 1; index <= 3; index++) {
  for (const [prefix, label, unit] of historical) officeField(`${prefix}${index}`, `近三年（第${index}年）${label}`, unit);
}
for (let month = 1; month <= 12; month++) {
  officeField(`electricityMonth${month}`, `${month}月用电量`, "kWh");
  officeField(`waterMonth${month}`, `${month}月用水量`, "m³");
}

export const lightingRows = ["600×600mm 平板灯", "1.2m LED 灯管", "600×300mm 平板灯", "吸顶灯", "600×800mm吸顶灯"];
for (const [index, name] of lightingRows.entries()) {
  const prefix = `lamp${index + 1}`;
  officeField(`${prefix}Name`, `拟改造灯具${index + 1}名称`, undefined, [name]);
  officeField(`${prefix}Count`, `${name}改造数量`, "盏/支");
  officeField(`${prefix}BeforeW`, `${name}原功率`, "W");
  officeField(`${prefix}AfterW`, `${name}拟选功率`, "W");
  officeField(`${prefix}UnitCost`, `${name}含税单价`, "元");
  officeField(`${prefix}Hours`, `${name}年等效运行时长`, "h");
}

export const meterRows = ["分户电表", "分区电表", "用能设备电表", "分户水表", "分区水表", "用水设备水表", "楼栋与支路热量表", "燃气表"];
for (const [index, name] of meterRows.entries()) {
  officeField(`meter${index + 1}Target`, `${name}应装数量`, "块");
  officeField(`meter${index + 1}Installed`, `${name}已装数量`, "块");
}

export const investmentRows = ["lighting", "solar", "water", "monitor", "heating", "transformer"] as const;
for (const [id, label] of [["lighting", "照明"], ["solar", "光伏"], ["water", "雨水回收"], ["heating", "气候补偿"], ["transformer", "变压器"], ["other", "其他技术措施"]] as const) {
  officeField(`${id}IncrementalOpexWan`, `${label}新增年运维成本`, "元/年");
  officeField(`${id}NetSavingWan`, `${label}实测或核定年净节约费用`, "元/年");
}
