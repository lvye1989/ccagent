import type { EnergyField } from "./types.js";

export const officeFields = new Map<string, EnergyField>();
export const noMeteringPoint = (input: string) => /^(?:[-—–]+|不适用|无适用计量点)$/u.test(input);
export const defaultLightingInstallationUnitCost = 34.93;

export function officeField(id: string, label: string, unit?: string, aliases?: string[]) {
  if (!officeFields.has(id)) officeFields.set(id, { id, label, ...(unit ? { unit } : {}), ...(aliases?.length ? { aliases } : {}) });
  return id;
}

const inputs: [id: string, label: string, unit?: string, aliases?: string[]][] = [
  ["projectName", "项目名称", undefined, ["项目全称"]], ["projectAddress", "项目地址", undefined, ["详细地址", "项目所在地"]],
  ["owner", "业主单位", undefined, ["用能单位", "委托方名称", "建设单位"]], ["author", "编制单位"], ["issueDate", "编制日期"],
  ["facilityUse", "项目功能", undefined, ["项目类型", "建筑用途"]], ["buildingCount", "建筑栋数", "栋", ["建筑总栋数"]],
  ["buildingArea", "总建筑面积", "㎡", ["建筑总面积", "建筑面积"]], ["heatingArea", "供暖面积", "㎡", ["供热面积", "供暖（空调）面积"]],
  ["occupants", "用能人数", "人", ["日常用能人数", "日平均用能人数"]],
  ["staffOccupants", "在编人员", "人"], ["residentOccupants", "常驻服务人员", "人"], ["visitorOccupants", "日均流动人员", "人"],
  ["buildingComposition", "建筑组成"], ["structure", "建筑结构"], ["roofType", "屋顶类型", undefined, ["屋面结构"]],
  ["powerCompany", "供电公司"], ["powerLine", "供电线路"], ["waterCompany", "供水公司"], ["waterUse", "用水用途"],
  ["fuelTypes", "其他用能品种"], ["fuelUse", "燃料用途"], ["meteringMethod", "计量数据采集方式"],
  ["electricMeterCount", "电表数量", "块"], ["waterMeterCount", "水表数量", "块"], ["heatMeterCount", "热量表数量", "块"],
  ["baselineYear", "基准年", "年", ["改造前基准年"]], ["targetYear", "目标年", "年"], ["energyPolicy", "政策文件名称"],
  ["policyOtherBaselineYear", "其他适用政策基期", "年"], ["policyEnergyIntensityTargetPct", "政策能耗强度降幅", "%"],
  ["policyCarbonIntensityTargetPct", "政策碳排放强度降幅", "%"],
  ["targetDescription", "节能降碳政策目标"], ["statisticsPeriod", "账单统计期", "年"],
  ["electricityKwh", "基准年用电量", "kWh", ["基准年购电量", "年度用电量", "基准年电量"]], ["electricityCost", "基准年电费", "元", ["基准年电费合计"]],
  ["electricityPrice", "电价", "元/kWh", ["平均电价", "加权平均电价", "综合到户电价"]], ["waterM3", "基准年用水量", "m³", ["基准年用水", "年度用水量"]],
  ["waterCost", "基准年水费", "元"], ["waterPrice", "水价", "元/m³", ["平均水价", "加权平均水价"]],
  ["heatGj", "基准年供热量", "GJ", ["年供热量"]], ["measuredBaselineHeatGj", "经核定的同口径基准年实测供热量", "GJ"],
  ["heatCost", "基准年热费", "元", ["年供热费用", "年应付热费"]],
  ["heatPrice", "实际计量热价", "元/GJ", ["热价", "单位热量热价", "按热量计费单价"]],
  ["heatingEquivalentHeatPrice", "热费折算用等效热价", "元/GJ", ["折算等效热价", "供热等效单价"]],
  ["heatingDailyPrice", "按面积每日供热单价", "元/(㎡·天)", ["供热单价", "供热价格"]],
  ["heatBillingMode", "供热计费方式（热量计费、面积计费或其他）"], ["heatingBillingArea", "供热计费面积", "㎡", ["计费面积", "采暖计费面积"]],
  ["heatingSeasonPrice", "按采暖季面积计费单价", "元/㎡"],
  ["heatRealizableSavingWan", "按合同可兑现的气候补偿年热费节约额", "元/年"],
  ["otherHeatRealizableSavingWan", "按合同可兑现的其他措施年热费节约额", "元/年"],
  ["heatingDays", "采暖期天数", "天"], ["heatingPeriod", "采暖期起止日期"], ["heatSource", "供热方式", undefined, ["供暖方式"]],
  ["gasM3", "燃气消耗量", "m³", ["天然气用量"]], ["gasolineL", "汽油消耗量", "L", ["公务车辆汽油消耗量", "汽油用量"]],
  ["gasolineCost", "汽油费用", "元"], ["gasolineBasis", "公务车辆用能统计口径"],
  ["electricityCoalFactor", "电力折标准煤系数", "kgce/kWh"], ["heatCoalFactor", "热力折标准煤系数", "kgce/GJ"],
  ["gasCoalFactor", "燃气折标准煤系数", "kgce/m³"], ["gasolineCoalFactor", "汽油折标准煤系数", "kgce/L"],
  ["coalFactorSource", "热力及燃料折标煤系数及依据"],
  ["electricityCarbonFactor", "电网二氧化碳排放因子", "kgCO₂/kWh", ["电力碳排放因子", "电网排放因子"]], ["heatCarbonFactor", "供热碳排放因子", "kgCO₂/GJ"],
  ["gasCarbonFactor", "燃气碳排放因子", "kgCO₂/m³"], ["gasolineCarbonFactor", "汽油碳排放因子", "kgCO₂/L"], ["carbonFactorSource", "碳排放因子取值来源"],
  ["heatingSupplementCoal", "其他应扣除供暖能耗折标煤量", "tce"],
  ["heatingElectricityKwh", "应扣除的基准年供暖专用电量", "kWh", ["应扣供暖专用电量"]],
  ["heatingGasM3", "应扣除的基准年供暖天然气量", "m³", ["应扣供暖天然气量"]],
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
  ["waterSavingMeterScope", "节水改造的基准年自来水计量范围", undefined, ["节水基准计量边界"]],
  ["waterSavingTargetRatePct", "器具与检漏节水改造目标率", "%"],
  ["waterSavingFixedCost", "节水改造共用施工费", "元"],
  ["waterSavingContingencyRatePct", "节水改造预备费率", "%"],
  ["waterSavingFaucetCount", "同类拟改造水嘴数量", "只"],
  ["waterSavingFaucetBeforeLpm", "改造前水嘴实测流量", "L/min"],
  ["waterSavingFaucetAfterLpm", "拟用水嘴流量", "L/min"],
  ["waterSavingFaucetMinutesPerDay", "单只水嘴日均出水时间", "min/日"],
  ["waterSavingFaucetDaysPerYear", "同类水嘴年使用日数", "日/年"],
  ["waterSavingFaucetUnitCost", "水嘴含税单只改造价", "元/只"],
  ["waterSavingFaucetSpecification", "拟用水嘴类型和水效等级"],
  ["waterCarbonFactor", "节约自来水减碳系数", "kgCO₂e/m³", ["自来水排放因子", "节水减碳系数"]],
  ["facilitySize", "机关建筑规模"], ["sizeStandardClause", "建筑规模分类条文"], ["applicableBenchmark", "适用能耗定额标准"],
  ["climate", "气候区域"], ["heatClass", "供暖类型分类"], ["correctionClause", "面积指标修正条文"], ["areaCorrectionFactor", "面积指标修正系数"],
  ["benchmarkAnnualUseHours", "能耗定额对标实际年使用时间", "h", ["实际年使用时间", "实际年使用小时数"]],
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
  ["lightingInstallationUnitCost", "照明单盏安装及配套费用", "元/盏", ["灯具安装及配套单价", "照明安装及配套单价"]],
  ["lightingInvestment", "照明改造投资", "元"], ["solarInvestment", "光伏投资", "元"], ["waterInvestment", "雨水回收投资", "元"],
  ["monitorInvestment", "能源监测平台投资", "元"], ["heatingInvestment", "供暖气候补偿投资", "元"], ["transformerInvestment", "变压器改造投资", "元", ["变压器改造投资总额"]],
  ["otherInvestment", "其他选用措施投资", "元"], ["contingencyPct", "基本预备费率", "%"],
  ["solarAnnualElectricityKwh", "年均用电量", "kWh", ["平均年用电量", "年平均用电量", "三年平均年用电量", "光伏测算年均用电量"]],
  ["solarDaytimeLoadPct", "白天用电占比", "%", ["光伏测算白天用电占比", "白天用电量占比"]],
  ["solarTargetDaytimeCoveragePct", "目标白天用电覆盖率", "%", ["白天用电目标覆盖率", "目标白天用电覆盖比例"]],
  ["solarMountType", "光伏铺设位置", undefined, ["光伏安装位置", "光伏安装类型", "光伏铺设方式"]],
  ["solarRoofArea", "光伏可布置屋面面积", "㎡"], ["solarCapacityKw", "光伏装机容量", "kWp", ["装机容量"]], ["solarEquivalentHours", "光伏年等效利用小时数", "h", ["年等效满发小时", "年等效满发小时数"]],
  ["solarRoofCapacityKw", "屋顶光伏装机容量", "kWp"], ["solarRoofUnitCost", "屋顶光伏综合单价", "元/Wp"],
  ["solarGroundCapacityKw", "地面光伏装机容量", "kWp"], ["solarGroundUnitCost", "地面光伏综合单价", "元/Wp"],
  ["solarWallCapacityKw", "建筑墙面光伏装机容量", "kWp", ["墙面光伏装机容量", "立面光伏装机容量"]],
  ["solarWallUnitCost", "建筑墙面光伏综合单价", "元/Wp", ["墙面光伏综合单价", "立面光伏综合单价"]],
  ["solarPanelSurfaceArea", "光伏组件总板面面积", "㎡", ["光伏组件板面面积", "组件板面面积"]],
  ["solarYieldSource", "辐照数据及发电模拟资料"], ["solarInvestmentBasis", "光伏投资估算依据"],
  ["solarSelfUsePct", "光伏自用率", "%"], ["solarActualKwh", "实际发电量", "kWh"], ["solarTheoryKwh", "理论发电量", "kWh"],
  ["solarPanelCount", "光伏组件数量", "块"], ["solarPanelWp", "光伏单块组件功率", "Wp", ["光伏组件Wp"]],
  ["solarBaseUnitCost", "光伏基础投资单价", "元/Wp"],
  ["solarBudgetTotal", "预算分摊采用的项目总预算（含预备费）", "元", ["光伏分摊采用的项目总预算（含预备费）"]],
  ["solarOtherMeasuresBaseCost", "参与分摊的其他措施基础成本合计", "元"],
  ["solarInverterCount", "逆变器数量", "台"], ["solarInverterKw", "单台逆变器额定功率", "kW"],
  ["solarHorizontalIrradiation", "项目所在地年水平面太阳总辐照量", "kWh/㎡", ["年水平面总辐照量", "太阳总辐照量"]],
  ["solarStorageMode", "光伏是否配置储能（无储能/有储能）"],
  ["rainTotalUnits", "雨水回收设备数量", "套", ["雨水回收设备总套数", "雨水回收设备总数量"]], ["rainTankVolume", "雨水回收桶单套容积", "m³"],
  ["waterTargetPct", "雨水回收目标节水率", "%"], ["heatingTargetPct", "供暖目标节热率", "%"], ["monitorGatewayCount", "采集网关数量", "台"],
  ["heatingInvestmentBasis", "供热气候补偿投资计列方式"], ["heatingTargetSource", "节热率取值依据"], ["heatingLocation", "采暖季分析地区"],
  ["heatingColdOutdoorTempC", "气候补偿冷端室外温度", "℃"], ["heatingColdSupplyTempC", "气候补偿冷端供水温度", "℃"],
  ["heatingWarmOutdoorTempC", "气候补偿暖端室外温度", "℃"], ["heatingWarmSupplyTempC", "气候补偿暖端供水温度", "℃"],
  ["heatingOutdoorTempC", "待测算室外温度", "℃"],
  ["heatingVerificationConditionsConfirmed", "供热核验边界及工况已确认（是或否）", undefined, ["供热核验边界及工况已确认"]],
  ["heatingAdjustedBaselineHeatGj", "同口径修正后实测基线热量", "GJ"], ["heatingReportingMeasuredHeatGj", "报告期热表实测用热量", "GJ"],
  ["heatingVerificationSource", "供热核验资料来源编号"],
  ["monitorSoftwareUnitCost", "能源监测软件含税单价", "元/套"],
  ["monitorServerUnitCost", "边缘主机及UPS含税单价", "元/套"],
  ["monitorGatewayUnitCost", "采集网关含税单价", "元/台"],
  ["monitorElectricMeterUnitCost", "新增照明回路电表含税单价", "元/块"],
  ["monitorWaterPointUnitCost", "新增用水计量补点含税单价", "元/处"],
  ["monitorCableUnitCost", "监测通信线路含税单价", "元/m"],
  ["monitorInvestmentBasis", "能源监测平台投资测算依据"],
  ["heatingControlUnitCost", "气候补偿主控柜含税基础单价", "元/套"],
  ["heatingValveUnitCost", "电动调节阀含税基础单价", "元/套"],
  ["heatingUltrasonicUnitCost", "超声波热量表含税基础单价", "元/套"],
  ["heatingOutdoorSensorUnitCost", "室外温度传感器含税基础单价", "元/套"],
  ["heatingIndoorPointUnitCost", "室内温度测点含税基础单价", "元/个"],
  ["heatingTemperaturePointUnitCost", "供回水温度测点含税基础单价", "元/个"],
  ["heatingPressurePointUnitCost", "压力测点含税基础单价", "元/个"],
  ["heatingCableUnitCost", "供暖控制线缆含税基础单价", "元/m"],
  ["heatingBalanceUnitCost", "单栋支路平衡调试含税基础费用", "元/栋"],
  ["heatingIntegrationCost", "供暖气候补偿其余安装及配套基础费用", "元"],
  ["heatingOtherMeasuresBaseCost", "供暖气候补偿分摊时其他措施基础成本合计", "元"],
  ["rainEffectiveReuseM3", "年有效雨水回用量", "m³"], ["rainReplaceableDemandM3", "年可替代自来水需求", "m³"],
  ["rainSavingsSource", "降雨、集水面积和调蓄利用测算资料"],
  ["rainCatchmentRoofType", "实际汇水屋面材质", undefined, ["接入水箱的屋面材质", "雨水汇水屋面材质"]],
  ["rainRoofProjectedM2", "拟汇水屋面投影总面积", "㎡", ["雨水项目屋面投影面积"]],
  ["rainConnectedRoofM2", "实际接入水箱的汇水屋面面积", "㎡", ["有效汇水屋面面积", "雨水实际汇水面积"]],
  ["rainRunoffCoefficient", "汇水屋面雨量径流系数", undefined, ["雨量径流系数", "屋面径流系数"]],
  ["rainFirstFlushM3", "每个降雨日初期弃流量", "m³", ["雨水初期弃流量"]],
  ["rainTankEffectiveM3", "雨水单套水箱有效容积", "m³", ["单套雨水有效调蓄容积"]],
  ["rainDailyDemandM3", "雨水可替代自来水的日需求量", "m³/日", ["雨水日回用需求"]],
  ["rainPumpM3PerDay", "雨水系统日供水上限", "m³/日"],
  ["rainUnitAnnualM3", "独立汇用单元核定单套年回用量", "m³/年", ["雨水单套年有效回用量"]],
  ["rainUnitCost", "雨水设备单套含税供装价", "元/套", ["雨水设备单套投资", "雨水设备供装单价"]],
  ["rainMaxUnits", "雨水设备现场可安装套数上限", "套", ["雨水设备最大可安装套数"]],
  ["rainAnnualFixedOperatingCost", "雨水系统年固定新增运维费", "元/年"],
  ["rainAnnualOperatingCostPerUnit", "雨水设备单套年新增运维费", "元/(套·年)"],
  ["rainNetEnergySavingKwhPerM3", "雨水回用净节能系数", "kWh/m³"],
  ["rainNetCarbonReductionKgCo2ePerM3", "雨水回用净减碳系数", "kgCO₂e/m³"],
  ["transformerCount", "院区在役变压器总台数", "台", ["变压器数量"]], ["transformerModel", "院区在役变压器型号清单", undefined, ["变压器型号"]],
  ["transformerTotalCapacity", "院区在役变压器总容量", "kVA", ["变压器总容量", "配电变压器总容量", "院区变压器总容量"]],
  ["transformerOldModel", "拟更换的单台原变压器型号", undefined, ["原变压器型号", "拟更换原变压器型号"]],
  ["transformerCapacity", "拟改造变压器单台额定容量", "kVA", ["变压器容量", "变压器额定容量"]],
  ["transformerNewModel", "拟选的单台新变压器型号", undefined, ["拟选变压器型号"]], ["transformerOldIdleW", "原变压器单台空载损耗", "W", ["原变压器空载损耗", "空载损耗"]], ["transformerNewIdleW", "新变压器单台空载损耗", "W", ["新变压器空载损耗"]],
  ["transformerOldLoadW", "原变压器单台额定负载损耗", "W", ["原变压器额定负载损耗", "负载损耗"]], ["transformerNewLoadW", "新变压器单台额定负载损耗", "W", ["新变压器额定负载损耗"]],
  ["transformerLoadPct", "拟改造原变压器单台实际负载率", "%", ["变压器实际负载率", "变压器负载率", "负载率"]], ["transformerHours", "单台变压器年带电时间", "h", ["变压器年带电时间"]],
  ["transformerRefLoadPct", "单台变压器底稿复算参考负载率", "%", ["变压器底稿复算参考负载率"]],
  ["transformerAuditSavingKwh", "能源审计报告载明的单台变压器年节电量", "kWh", ["能源审计报告载明的变压器年节电量"]],
  ["transformerAuditElectricityPrice", "变压器审计效益初估综合到户电价", "元/kWh"],
  ["transformerRetrofitCount", "同型号同工况变压器更换台数", "台", ["更换变压器数量"]], ["transformerInputKw", "拟改造单台变压器输入功率", "kW", ["变压器输入功率"]],
  ["transformerInBaseline", "该台原变压器损耗是否计入基准购电量（是/否）", undefined, ["原变压器损耗是否计入基准购电量（是/否）"]],
  ["transformerOutputKw", "拟改造单台变压器输出功率", "kW", ["变压器输出功率"]], ["transformerActiveKw", "拟改造单台变压器有功功率", "kW", ["变压器有功功率"]], ["transformerApparentKva", "拟改造单台变压器实测视在功率", "kVA", ["变压器视在功率"]],
  ["transformerActualKva", "拟改造原变压器单台实际负载", "kVA", ["变压器实际负载"]],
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
for (const id of ["transformerInputKw", "transformerOutputKw", "transformerActiveKw", "transformerApparentKva"]) {
  officeFields.get(id)!.placeholder = "待实测（同一台设备、同一工况）";
}

const historical = [
  ["historyYear", "年份", "年"], ["historyElectricity", "用电量", "万kWh"], ["historyElectricityCost", "电费", "元"],
  ["historyWater", "用水量", "万m³"], ["historyWaterCost", "水费", "元"], ["historyHeat", "供热量", "GJ"],
  ["historyElectricityKwh", "账单用电量", "kWh"], ["historyWaterM3", "账单用水量", "m³"],
  ["historyHeatCost", "供热费", "元"], ["historyGasoline", "汽油用量", "L"], ["historyGasolineCost", "汽油费用", "元"],
  ["historySalary", "工资及福利", "元"], ["historyRepair", "维修费用", "元"],
] as const;
export const annualBillUsageAliases = new Map<string, string>();
for (let index = 1; index <= 3; index++) {
  for (const [prefix, label, unit] of historical) officeField(`${prefix}${index}`, `近三年（第${index}年）${label}`, unit);
  annualBillUsageAliases.set(`historyElectricity${index}`, `historyElectricityKwh${index}`);
  annualBillUsageAliases.set(`historyWater${index}`, `historyWaterM3${index}`);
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
