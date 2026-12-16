import { officeTemplate } from "./template.js";
import { buildingFieldDefinitions } from "./energy-building-fields.js";
import { annualBillUsageAliases, defaultLightingInstallationUnitCost } from "./office-fields.js";
import type { EnergyCalculations, EnergyField } from "./types.js";

const groups = [
  {
    id: "project", name: "项目基本信息与现状", section: /^1\.1/u,
    match: /^(?:(?:staff|resident|visitor)Occupants|acType|acCount|acGroup\dHorsepower|acSmallCount|acLargeCount)$/u,
    evidence: "可用项目批复、权属资料、竣工图、设备台账或现场记录核对，注明对应的楼栋及使用范围。",
  },
  {
    id: "baseline", name: "基准年、近三年账单与单价", section: /^1\.2\.1/u,
    match: /^(?:baselineYear|statisticsPeriod|electricityKwh|electricityCost|electricityPrice|waterM3|waterCost|waterPrice|history(?:Year|Electricity(?:Kwh|Cost)|Water(?:M3|Cost))\d)$/u,
    evidence: "从同一计量边界的完整年度账单填报，注明年度、账期和费用所含项目。",
  },
  {
    id: "electric", name: "月度与分项用电、用电诊断", section: /^1\.2\.[23]/u,
    match: /^electricityIssue$/u,
    evidence: "优先取分项电表和负荷记录。使用估算时附运行时长、设备输入功率和分摊方法，避免分项与总表重复计量。",
  },
  {
    id: "water", name: "用水现状与需求", section: /^1\.2\.4/u,
    match: /^(?:greenWater(?:M3|Source)|(?:domestic|nonDomestic)WaterM3|previousYearWaterM3|highWaterM3|waterEquipmentState|waterIssue|waterSaving[A-Z]\w+)$/u,
    evidence: "按总表、分表或现场调查记录填报，采用与基准年相同的统计边界，并注明水源、用途和计量周期。",
  },
  {
    id: "heatBase", name: "基准供热、燃气与车辆燃料", section: /^1\.2\.5/u,
    match: /^(?:heatGj|measuredBaselineHeatGj|heatCost|heatPrice|heatingEquivalentHeatPrice|heatingDailyPrice|heatingBillingArea|heatingSeasonPrice|gasM3|gasolineL|gasolineCost)$/u,
    evidence: "以供热结算、热量表、燃气账单或车辆油耗台账为依据，注明供暖季、计费方式及统计边界。",
  },
  {
    id: "benchmark", name: "折标准煤、碳排放因子与能耗定额", section: /^1\.5/u,
    match: /^(?:(?:electricity|heat|gas|gasoline)(?:Coal|Carbon)Factor|waterCarbonFactor|(?:coal|carbon|otherCarbon)FactorSource|heating(?:SupplementCoal|ElectricityKwh|GasM3)|correctionClause|areaCorrectionFactor|benchmarkAnnualUseHours|benchmark\d)/u,
    evidence: "带默认值的常用系数一般无需修改。当地标准、供能单位或项目核定另有取值时，填写适用值并记录版本、地区、年度及对应条款。",
  },
  {
    id: "policy", name: "公共机构政策目标与改造后对标", section: /^1\.4/u,
    match: /^(?:targetYear|energyPolicy|targetDescription|retrofitEnergyTce|retrofitBuildingArea|retrofitOccupants|policy)/u,
    evidence: "以同口径的基期统计、改造后核验资料及适用政策为依据，注明统计边界。",
  },
  {
    id: "contract", name: "合作模式、托管费用、结算与移交", section: /^(?:1\.2\.6|2(?:\.|\s))/u,
    match: /^(?:assetTransferMode|service|sharedBenefit|companyInvestment|companySharePct|measurementMethod|tieredSettlement|settlementInterim|settlementFinal|energyPriceAdjustmentRule|salaryStartSuffix)/u,
    evidence: "采用合同、双方确认的报价或会议纪要所载口径，注明计费期间、责任主体及费用包含范围。",
  },
  {
    id: "lighting", name: "照明改造", section: /^3\.1/u,
    match: /^(?:lighting(?:Issue|MeasureName|GroupCount|Count|OldRatedKw|Type|LegacyCount|Hours|HoursSource|RetrofitBaselineKwh|InstallationCost|InstallationUnitCost|Investment)|lamp[1-5]\w+)$/u,
    evidence: "以灯具台账、铭牌、回路测量或确认的采购清单为依据，注明灯具类别和改造范围。",
  },
  {
    id: "pv", name: "分布式光伏", section: /^3\.2/u,
    match: /^(?:roofUtilization|solar(?!(?:BudgetTotal|IncrementalOpexWan|NetSavingWan)$)[A-Z]\w+)$/u,
    evidence: "依据屋顶、地面和建筑墙面的勘测资料、分项报价、并网接入资料、设备清单或发电测算填写，注明方案版本和计量点。",
  },
  {
    id: "rain", name: "雨水回收与实际回用", section: /^3\.3/u,
    match: /^(?:rain[A-Z]\w+|water(?:MeasureName|TargetPct|Investment))$/u,
    evidence: "按项目设计、核定的设备清单和报价填写方案数据，实测记录注明计量点与年份。",
  },
  {
    id: "meter", name: "计量设备与能源监测平台", section: /^3\.4/u,
    match: /^(?:electricMeterCount|waterMeterCount|heatMeterCount|offlineMeter(?:Scope|Count)|monitor[A-Z]\w+|meteringMethod|meter\d+\w+)$/u,
    evidence: "用计量点位表、仪表铭牌、系统拓扑或工程量清单核对，注明计量对象、安装状态及数据接口。",
  },
  {
    id: "heating", name: "供暖气候补偿", section: /^3\.5/u,
    match: /^(?:heating(?:Issue|MeasureName|Investment|InvestmentBasis|Location|\w+UnitCost|IntegrationCost|OtherMeasuresBaseCost|TargetPct|TargetSource|(?:Cold|Warm)?(?:Outdoor|Supply)TempC|VerificationConditionsConfirmed|AdjustedBaselineHeatGj|ReportingMeasuredHeatGj|VerificationSource)|heatRealizableSavingWan|solarBudgetTotal)$/u,
    evidence: "根据供热水力图、室温及供回水记录、调试方案或合同核定资料填报。",
  },
  {
    id: "transformer", name: "变压器改造与计量", section: /^3\.6/u,
    match: /^(?:distributionIssue|transformer(?:Count|Model|(?:Old|New)(?:Model|IdleW|LoadW)|MeasureName|RetrofitCount|RetrofitScope|Survey|Hours|TotalCapacity|Capacity|LoadPct|InputKw|InBaseline|OutputKw|ActiveKw|ApparentKva|ActualKva|LossSource|Investment|RefLoadPct|AuditSavingKwh|AuditElectricityPrice))$/u,
    evidence: "核对设备台账、出厂试验、配电图、典型负荷记录和核定报价，注明测点、运行工况及购电计量和报价范围。",
  },
  {
    id: "finance", name: "其他措施、分项投资与节能收益", section: /^3\.[78]/u,
    match: /^(?:otherHeatRealizableSavingWan|otherMeasuresSelected|otherSavingsElectricityKwh|annualCashFlows|discountPct|annualNetSaving|annualIncrementalOpexWan|(?:lighting|solar|water|heating|transformer|other)(?:IncrementalOpexWan|NetSavingWan))$/u,
    evidence: "依据含税报价、核定收益或净现金流台账填报，按同一边界统计并避免与已列分项重复。",
  },
  {
    id: "delivery", name: "实施进度、施工、运维与核验", section: /^4(?:\.|\s)/u,
    match: /$^/u,
    evidence: "按已确认的施工、运行维护或验收方案填报，记录责任主体、起算条件和时间单位。",
  },
] as const;

type Group = typeof groups[number];
type SurveyField = Pick<EnergyField, "id" | "label" | "unit"> & {
  group: string;
  subgroup?: string;
  description: string;
  archiveOnly?: true;
};

// Keep legacy labels and IDs available to imports and saved projects.
const archiveOnlyOfficeSurveyFields = new Set([
  "acType",
  "acGroup1Horsepower",
  "acSmallCount",
  "acGroup2Horsepower",
  "acLargeCount",
  "highElectricityMonths",
  "sizeStandardClause",
  "serviceTeamDescription",
  "salaryStartSuffix",
  "targetDescription",
  "lightingType",
  "lightingInstallationCost",
  "solarYieldSource",
  "solarInvestmentBasis",
  "solarBaseUnitCost",
  "solarOtherMeasuresBaseCost",
  "rainEffectiveReuseM3",
  "rainReplaceableDemandM3",
  "rainSavingsSource",
]);

const fieldHelp: Record<string, string> = {
  projectName: "填立项、招采或业主确认的项目全称。名称用于方案标题和公开资料检索。",
  projectAddress: "填项目所在地的省、市、区县、道路及门牌号。只掌握部分地址时可先填已确认部分，用于匹配适用地区、政策及气候资料。",
  owner: "填用能单位或合同甲方的法定全称。多单位共用时写明牵头单位及覆盖对象。",
  author: "填写承担本项目前期方案编制工作的单位全称，与封面及签署单位信息对应。",
  issueDate: "填方案编制或定稿日期，与封面署期保持一致。",
  facilityUse: "填建筑的主要使用功能。不同楼栋功能不同时，说明各用途所覆盖的楼栋。",
  buildingCount: "统计项目边界内的独立建筑栋数，附纳入和排除的楼栋清单。",
  buildingArea: "填纳入基准年能源和水资源统计边界的总建筑面积，用于计算单位面积能耗和碳排放。依据产权、竣工或核定面积资料。",
  heatingArea: "填实际供暖覆盖的建筑面积，说明楼栋或楼层范围。需要按面积计热费时，先核对合同计费面积。",
  coolingArea: "填实际由制冷设备覆盖的建筑面积，注明空调系统和使用区域。",
  occupants: "填相同统计边界内的日均用能人数，注明在编、常驻及流动人员的计入规则。用于核算人均能耗和用水。",
  staffOccupants: "填在编人员规模，并说明其是否已包含在日均用能人数。",
  residentOccupants: "填物业、后勤等常驻服务人员规模，避免与在编人员重复。",
  visitorOccupants: "填统计期间日均流动人员。可依据访客、门禁或接待台账，注明平均方法。",
  buildingComposition: "逐栋写明名称、使用功能及是否纳入本次统计与改造。",
  structure: "注明各栋主要承重结构体系，可依据竣工图、建筑结构说明或现场复核资料。",
  roofType: "注明各栋屋顶形态、结构或屋面材料，为屋顶光伏布置和施工条件核查提供依据。",
  powerCompany: "从购电合同或电费账单确认供电单位全称。存在多个供电主体时分别注明覆盖建筑。",
  powerLine: "填进线回路、供电来源及供电范围，可附配电单线图。",
  waterCompany: "从供水合同或水费账单确认供水主体，说明市政供水、自备供水等情况。",
  waterUse: "列出生活、绿化、冲洗等用水用途，说明是否有分表以及相同总表覆盖范围。",
  fuelTypes: "列出项目核算范围内其他用能品种和能源来源，并在相应用量栏填写实际消耗量。",
  fuelUse: "填写各燃料用于供暖、办公、车辆或其他设备的用途，明确是否纳入统计边界。",
  heatSource: "填集中供热、锅炉、热泵或其他供热方式，说明覆盖建筑和运行边界。",
  coolingType: "填写冷源形式和冷量供应方式，注明集中、分体或混合系统覆盖的建筑。",
  acType: "按空调台账填写系统或设备主要类型，区分分体、柜式、集中系统等。",
  acCount: "按设备台账核对纳入统计的空调设备总数。各类设备的型号、规格和台数记录在设备台账中。",
  exchangerCount: "按热力站及现场设备台账核对在运换热器数量，说明备用设备是否纳入。",
  exchangerType: "填换热器的技术类型、规格或型号，可对照铭牌和设备台账。",
  equipmentLedger: "填供核对的主要设备台账名称、版本或日期，并注明覆盖的设备系统。",
  mainEnergySystems: "按设备台账和使用现状列出主要用能系统，注明对应建筑及主要能源品种。",
  incomingVoltage: "从变配电单线图查进线处的标称电压等级，注明测点或回路。",
  supplyVoltage: "填写供给项目内设备的配电电压等级。多级配电时分别注明用途和范围。",
  coolingPeriod: "根据运行记录填制冷季起止时间，以及日常启停时段和运行例外情况。",
  coolingDays: "统计制冷设备在记录期内的实际运行天数，说明采用的冷季和办公日口径。",
  coolingHoursPerDay: "填写制冷运行日的日平均运行小时数，依据启停台账或设备监测数据。",
  waterReuseStatus: "说明现有雨水、中水回收设施的位置、用途、计量覆盖和实际在运情况。",
  sewageDestination: "注明污水接入的市政管网、处理设施或其他去向，以及相应排放边界。",
  baselineYear: "填用于改造前后比较的公历年度。项目基准按实际账期核定，政策 2025 年参考值另设字段。",
  statisticsPeriod: "填用于汇总能源费用的完整账单年数，注明各年起止时间或账期边界。",
  electricityKwh: "汇总基准年在统计边界内的购电量，注明总表是否覆盖变压器原损耗。也可填写同年度账单用电量或完整月度明细，由模块汇总。",
  electricityCost: "填与基准年用电量对应的结算电费合计，注明基本电费、峰谷和附加费的包含口径。",
  electricityPrice: "填经确认的项目测算电价，用于节电收益。缺少该单价时，模块尝试使用近三年加权电价或基准年平均电价。",
  waterM3: "填基准年水表或账单的总用水量，采用同一统计边界。可用该年度账单或完整 12 个月用水量作为备用输入。",
  waterCost: "填同一基准年水费合计，注明污水处理费等费用的包含口径。",
  waterPrice: "填可用于核算节水收益的确认水价，注明适用水类及是否包含随用量变化的费用。",
  heatGj: "已有同口径实测基准供热量或当年供热量记录时自动引用。需补录时填写核定的实际供热量。热费折算的热量只用于初算。",
  heatCost: "与基准年对应的年度热费账单已经填写时自动引用。缺少该记录时可补录实际结算费用，注明计费方式。",
  heatPrice: "仅填以单位供热量计收的热价。面积计费按对应面积单价字段填报。",
  heatingEquivalentHeatPrice: "填适用于该基准期和计费边界、可追溯的单位热量折算价格。用基准年热费除以该值初算热量，供热核验和实际热费结算采用单独确认的数据。",
  heatBillingMode: "按供热合同填热量计费、面积计费或其他。同一项目有不同方式时注明各自计费边界。",
  heatingDailyPrice: "填面积计费时每平方米、每天的供热单价，与供热计费面积及采暖期天数一起计算热费。",
  heatingSeasonPrice: "填整个采暖季每平方米的供热单价，配合同期计费面积核算费用。",
  heatingBillingArea: "填供热合同采用的计费面积，确认是否含公共区域、附属建筑或分摊面积。",
  heatingDays: "填同一采暖期实际计费或运行天数，与起止日期核对，用于按面积每天计热费。",
  heatingPeriod: "依据供热通知或运行记录填写采暖期首日和末日，例如 2025-11-15 至 2026-03-15。气象数据库按该日期范围查询，包含起止两天。",
  gasM3: "填基准年纳入项目能源核算的燃气量，使用同一年度燃气表或账单。",
  gasolineL: "填基准年纳入核算的公务车辆汽油量，注明车辆范围和油卡统计周期。",
  gasolineCost: "填与公务车辆汽油量对应的同期实际费用合计，依据油卡或报销台账。",
  gasolineBasis: "说明统计的公务车辆范围、燃料品种、账期以及里程或油卡记录的汇总办法。",
  heatQuantityBasis: "注明供热量采用热量表、账单直接值或费用折算。折算时写明计费方式和核定单价。",
  heatCostBasis: "注明热费来自结算账单还是按核定费率测算，并记录含税、调价和采暖期口径。",
  gasolineCostBasis: "填写能够核对燃油费用的账单、油卡或报销凭证名称和覆盖时段。",
  electricityCarbonFactor: "按项目所在地及基准年采用适用的省级电力平均二氧化碳排放因子。全国平均值和跨年因子可供初算，正式核算依据适用公告复核。",
  waterCarbonFactor: "填写同一计量范围内供水的核定排放因子，注明供水环节、年度和来源编号。器具节水分档用节水量乘该系数估算减排。",
  heatCarbonFactor: "根据项目适用的外购热力排放因子填报。外购热力暂无适用因子时可参考 110 kgCO₂/GJ，自备供热按对应能源核算。",
  gasCarbonFactor: "根据实际燃气品种和适用依据填报。天然气可参考 2.184 kgCO₂/m³，其他气种核对对应排放因子。",
  carbonFactorSource: "填电力碳排放因子取值的文件名、发布日期、数据表和适用年份或地区。",
  highWaterMonths: "填连续月份的范围，例如 6—8。确保月度用水全部来自同一年度。",
  highWaterM3: "已填旺季月份范围和各月同口径用水量时自动汇总。只有月度资料不齐时才补录核定的旺季用水合计。",
  domesticWaterM3: "填同一基准年可归为生活用途的用水量。",
  nonDomesticWaterM3: "填同一基准年绿化、设备等非生活用水的合计，可用于由总用水量分离生活用水。",
  greenWaterM3: "填基准年用于绿化浇洒的用水量，注明按分表或按浇灌频率、面积和定额估算。",
  previousYearWaterM3: "有与基准年前一年对应的完整年度账单时自动取值。缺少该年度账单时才补录同口径核定用水量。",
  greenWaterSource: "记录绿化目前使用的市政水、回用雨水、中水或其他来源，说明能否分开计量。",
  waterIssue: "记录用水器具、运行用水量与替代需求，给出观察时间、位置和对应台账。",
  waterEquipmentState: "记录主要用水器具的数量、节水等级、运行异常、漏损或改造条件。",
  waterSavingMeterScope: "明确器具及检漏改造采用的基准年自来水总表或分表、所覆盖楼栋，与基准年用水账单一致。",
  waterSavingTargetRatePct: "填写本次器具或检漏改造针对同一计量范围的目标节水率。雨水回收目标应填入雨水回收组。",
  waterSavingFixedCost: "填写整项器具或检漏改造共用的含税施工费用。已计入设备安装单价或分区检测费的部分不重复填写。无共用费时填 0。",
  waterSavingContingencyRatePct: "填写报价或项目预算核定的预备费率。确认不计取时填 0。",
  waterSavingFaucetSpecification: "填写拟采用的水嘴类别、水效等级和有无压力补偿。同一组的水嘴规格须一致。",
  waterSavingFaucetCount: "填写同一计量范围内同类水嘴可实施改造的数量。按现场点位清单核对。",
  waterSavingFaucetBeforeLpm: "填写现场实测的改造前单只流量，注明水压、阀位和测量位置。",
  waterSavingFaucetAfterLpm: "填写拟选产品检测报告或样板实测的单只流量。明确选用无压力补偿的二级水效洗面器水嘴且缺少产品数据时，可按 6 L/min 等级上限初算，选型后按项目水压复核。",
  waterSavingFaucetMinutesPerDay: "填写单只每日实际出水分钟数，按用水记录或有代表性的现场抽样测定。",
  waterSavingFaucetDaysPerYear: "填写该组水嘴有实际用水的年天数，可据运行台账汇总。",
  waterSavingFaucetUnitCost: "填写同组水嘴含税的单只设备及安装价格，按同一报价范围核对。",
  distributionKwh: "填配电系统中变压器及线路的年度损耗电量，说明由进出线电表差值还是基于负载估算，并标注是否已含在总表。",
  dominantElectricityUse: "填用电占比较高的主要系统，依据基准年同边界的分项计量或估算。",
  highElectricityMonths: "依据月度账单或抄表找出用电集中的月份，说明其占全年用量的统计口径。",
  electricitySeasonalCause: "结合空调、办公日、设备运行或季节记录，说明月度用电变化的可核验原因。",
  electricityIssue: "记录非工作时段负荷等用电异常，注明所涉设备、测点、发生时段及依据。",
  heatRealizableSavingWan: "填合同约定实际可兑现的气候补偿年热费节约额。面积计费时应附费用核定依据。",
  otherHeatRealizableSavingWan: "填其他措施可按合同兑现的年热费节约额，避免和气候补偿热费节约重复。",
  policy2025EnergyIntensity: "填项目 2025 年同口径的单位建筑面积能耗。用于按 5% 降幅计算 2030 年的目标参考值。",
  policy2025CarbonIntensity: "填项目 2025 年同口径的单位建筑面积碳排放。用于按 8.5% 降幅计算 2030 年的目标参考值。",
  policy2025WaterPerPerson: "填项目 2025 年同口径的人均用水量。用于按 3% 降幅计算 2030 年的目标参考值。",
  retrofitEnergyTce: "填改造后实际核验期间的综合能耗折标准煤量。注明时期及能源品种，供单位面积能耗核验使用。",
  retrofitBuildingArea: "填改造后纳入核验的建筑面积，尽量保持与基准年能源和碳排放统计边界可比。",
  retrofitOccupants: "填写改造后核验期同口径的日均用能人数，供核算人均用水。",
  facilitySize: "依据项目所在地适用的能耗定额确认建筑规模分类，注明采用的建筑面积和对应条款。",
  climate: "填适用能耗定额所采用的项目所在气候分区，附标准及地区对应依据。",
  energyPolicy: "填项目实际适用的节能降碳政策文件名称和文号，确认其适用主体及实施年份。",
  areaCorrectionFactor: "在对应规模和气候、供暖分类条件下填写面积能耗修正系数，附定额中的适用条款。",
  benchmarkAnnualUseHours: "填写基准年实际使用小时数，依据运行记录核定，用于计算定额对标的使用时间修正系数。",
  heatingSupplementCoal: "仅沿用历史已核定的供暖扣除折标总量。填报任一分项后改按供暖专用电量和天然气量联动计算。",
  heatingElectricityKwh: "填写已计入基准年用电量、经分表或运行记录核实且按统计口径应扣除的供暖专用电量。确认无对应扣除项时填0，用量未核实则留空。",
  heatingGasM3: "填写已计入基准年用气量、按同一统计口径应扣除的供暖天然气量。确认无对应扣除项时填0，用量未核实则留空。",
  sizeStandardClause: "填能耗定额中机关建筑规模划分所在的条款或表号，便于复核分类。",
  applicableBenchmark: "填地区和建筑类型实际适用的能耗定额全称、标准编号和版本。",
  heatClass: "依据供热方式及地方定额的分类条件，填适用于项目的供暖类型。",
  correctionClause: "填适用于本项目的面积指标修正公式或定额条款，并注明应用条件。",
  coalFactorSource: "注明各热力和燃料折标准煤系数的发布文件、适用地区及能源品种。",
  otherCarbonFactorSource: "注明供热、燃气或燃油碳排放因子的取值文件、发布单位和统计年份。",
  targetYear: "填适用政策或经确认改造目标的目标年度，与基期和核算范围配套。",
  targetDescription: "简述适用的考核指标、基准年、目标年和单位，注明法规或项目批准文件。",
  policyOtherBaselineYear: "项目另有适用政策目标时填写该政策的基准年份，核对对应指标和目标年。",
  policyEnergyIntensityTargetPct: "另有项目适用政策时，填该政策规定的单位建筑面积能耗降幅。",
  policyCarbonIntensityTargetPct: "另有项目适用政策时，填该政策规定的单位建筑面积碳排放降幅。",
  contractMode: "按双方约定填写能源费用托管、节能效益分享或其他合同模式，明确计算和结算适用范围。",
  contractYears: "填合同约定的运营期限，注明建设期和改造验收期是否计入。",
  paymentMode: "填能源费用、项目服务费或节能效益的付款方式，注明结算根据及付款方。",
  assetTransferMode: "填合同期满设备权属及移交方式，写清接收主体、移交条件及剩余责任。",
  serviceEnergyScope: "逐项列出纳入托管的电、水、热力等能源品种，并注明不纳入的部分。",
  serviceBoundary: "写明托管覆盖的建筑、用能系统、设备、总表或分表位置，并与基准账单对照。",
  serviceExclusions: "按合同写明不纳入托管费的能源资源或支出项目，以及由哪方承担。",
  serviceHeatCost: "填托管基准费用中约定纳入的年度供暖费，与托管边界和基准热费区分。",
  serviceBaseEnergyCost: "填合同核定的托管基准能源费用，说明基准年度和所含费项。",
  serviceAdjustmentPct: "填合同中托管费相对基准能源费用的调整率，核对约定的升降方向。",
  serviceStaff: "填本项目合同覆盖的年度运维岗位人数，和费用中实际包含的人数保持一致。",
  serviceStaffCost: "填纳入托管费用的每人年度工资及福利，注明社保等费用的包含口径。",
  serviceRiskPct: "填双方约定的风险与管理费比例，以托管基础费用为测算基数，并核对是否重复计入固定费用。",
  serviceHeatIncluded: "根据合同边界填写“是”或“否”，模块据此处理供暖费用是否纳入托管费。",
  measurementMethod: "说明节能量采用的测量、调整和核定方法，标注前后测点、基期及异常工况处理。",
  tieredSettlement: "逐档写明触发条件、各方分享比例、档位生效的顺序及同一效益的统计口径。",
  settlementInterim: "填合同确定的预结算时间间隔，注明起算日期或触发条件。",
  settlementFinal: "填双方最终清算的周期、资料确认时间和结算截止时间。",
  energyPriceAdjustmentRule: "记录适用调价机制、触发条件、价格来源和费用调整公式。",
  existingMaintenanceStaff: "填现有水电班组的在岗人数，注明归属、班次以及拟纳入托管的人数。",
  investmentParty: "填写承担改造出资义务的主体全称，联合出资时说明各方承担范围。",
  operatingParty: "填写承担改造后运营和维护责任的主体全称，分别说明各方分工。",
  serviceEquipmentScope: "依据合同列出纳入托管的系统、设备和计量点，可按楼栋和设备清单定位。",
  serviceStaffScope: "记录纳入托管的岗位、职责和对应人数，并核对哪些费用随人员一并纳入。",
  serviceScope: "概述托管方服务内容、责任边界和业主保留的管理事项。",
  settlementShareRule: "写明双方效益分配比例、阶梯条件及不同时段规则，依据经确认的合同条款。",
  settlementCycle: "同时说明预结与最终清算的周期、时间节点和起算规则。",
  transferLeadMonths: "填合同期满前需启动移交准备的月份数，并注明与验收、交接的关系。",
  warrantyMonths: "填移交后继续承担质保的月份数，并说明质保期起算点。",
  serviceTeamDescription: "写明运维班组、各岗位配置、在班人数及交接班安排。",
  salaryStartSuffix: "填写费用统计起始年份的后两位，例如 2023 年填写 23。",
  serviceRepairBasis: "注明维修费用统计包含的维修类别、支付主体和对应账期。",
  sharedBenefit: "填经合同确认可分享的节能效益，核对计价、扣费及统计周期。",
  companySharePct: "填写节能服务公司在合同确认可分享效益中的占比。",
  lightingHours: "由拟改造范围内原照明年用电量除以同范围改造前灯具总输入功率。资料不齐时可补填核定等效时长，各灯型实测时长在对应灯具行单列。",
  lightingRetrofitBaselineKwh: "填实际拟改造回路的基准年电量，用作节电合理性校验。照明总表含非改造回路时应先明确边界。",
  lightingOldRatedKw: "按灯具台账汇总原有灯具的铭牌输入功率，统计范围须与基准年照明用电量一致。",
  lightingGroupCount: "填照明设备调查后归纳的灯具类别数量，每一种规格或用途的口径保持一致。",
  lightingCount: "填照明台账总数量，按实际使用的盏或支汇总。拟改造数量由各类别改造行分别填写。",
  lightingType: "列出主要灯具类型及现状控制或使用场景，说明对应的楼栋、区域或改造回路。",
  lightingLegacyCount: "填现场确认的低效在役灯具数量，剔除已退役、闲置或不在技改范围的设备。",
  lightingInstallationCost: "填历史报价中单列的安装及配套总额，供核对原报价。明细估算使用单盏安装及配套费用。",
  lightingInstallationUnitCost: `填每盏或每支灯具的安装、配线及配套费用，默认 ${defaultLightingInstallationUnitCost} 元/盏（支）。核对灯具含税单价的费用范围，避免重复计价。`,
  lightingInvestment: "填只有投资总额的历史资料中已确认的报价。录入灯具改造数量后，按各类灯具含税单价和单盏安装及配套费用重新估算。",
  lightingIssue: "记录低效照明问题所涉灯具、功率、照度或点亮时间，注明测点和现场记录。",
  lightingSurvey: "记录调查所见灯具类型、数量、控制及照度，附铭牌、测量或查勘结论。",
  lightingHoursSource: "说明照明运行时长由回路计量、开关台账、运营排班还是核定假设得出。",
  solarAnnualElectricityKwh: "填同一计量边界内已核定的年均用电量。留空时，方案根据三个完整年度的用电账单取平均。",
  solarDaytimeLoadPct: "填白天用电量占全年用电量的比例。可根据分时电表或配电负荷记录核对，留空采用默认值。",
  solarTargetDaytimeCoveragePct: "填计划用光伏自用电量覆盖的白天用电比例。分项装机均留空时，用该目标自动估算装机容量及对应的发电量、自用电量和投资。留空采用默认值。",
  solarMountType: "采用单一方式自动估算时填写“屋顶”“地面”或“建筑墙面”。录入任一方式的分项装机容量后，按填写的各项容量分别计价并汇总。",
  solarRoofCapacityKw: "填屋顶方案核定的组件直流总装机容量。分项容量有任一项已填时，本项留空或填零表示不采用。",
  solarGroundCapacityKw: "填地面方案核定的组件直流总装机容量。分项容量有任一项已填时，本项留空或填零表示不采用。",
  solarWallCapacityKw: "填建筑墙面方案核定的组件直流总装机容量。分项容量有任一项已填时，本项留空或填零表示不采用。",
  solarRoofUnitCost: "填屋顶光伏每瓦装机的含税综合单价，核对组件、逆变器、屋面支架、固定防水、电气及安装费用。共用费用只归入一个分项。屋顶分项容量大于零时须填单价，仅单一方式自动估算可采用默认单价。",
  solarGroundUnitCost: "填地面光伏每瓦装机的含税综合单价，核对组件、逆变器、地面支架、基础、电气及安装费用。共用费用只归入一个分项。地面分项容量大于零时须填单价，仅单一方式自动估算可采用默认单价。",
  solarWallUnitCost: "填建筑墙面光伏每瓦装机的含税综合单价，按附墙式或建筑一体化方案核对组件、逆变器、龙骨或锚固、电气及安装费用。共用费用只归入一个分项。采用建筑墙面铺设时需提供核定报价。",
  solarRoofArea: "填扣除检修通道、遮挡、防火要求和结构限制后可布置的屋面面积，注明适用楼栋。",
  solarGroundArea: "填扣除建筑、树木等遮挡及排水、道路、检修和用地限制后可净布置的地面面积，注明位置和用地条件。",
  solarWallArea: "填扣除门窗、消防限制、遮挡及面层或主体承载限制后可布置的外墙净面积，按楼栋和朝向记录。",
  solarPanelSurfaceArea: "按拟安装组件的总板面面积填报。面积不含屋面排间距、消防及检修通道。",
  solarEquivalentHours: "留空采用方案默认值。已有所在地和系统配置的发电模拟资料时，填写已核定的年等效满发小时数。",
  solarSelfUsePct: "留空采用方案默认值。已有核定数据时，填写同一计量边界内光伏发电量中自发自用的比例。",
  solarActualKwh: "填投运后的光伏实测发电量，和理论发电量采用相同期间及计量边界。仅有预测时填理论发电量栏。",
  solarTheoryKwh: "填可核验的光伏理论发电量，记录模拟周期和工况。与实测发电量对照时采用同一时期。",
  solarHorizontalIrradiation: "填所在地多年或目标年度的水平面太阳总辐照量，附数据集、参考年份和地理位置。",
  solarStorageMode: "按选定方案填“无储能”或“有储能”，组件和逆变器配比按相应条件核对。",
  solarCountsForEnergy: "依据适用统计规则填“是”或“否”。模块据此确认自用电量是否纳入综合节能量。",
  solarPanelWp: "留空采用方案默认值。完成组件选型后，按产品铭牌或技术规格填写单块组件峰值功率。",
  solarInverterCount: "填写设计接入的逆变器台数，与采购工程量及电气接线图核对。",
  solarInverterKw: "填写同型号单台逆变器的交流额定功率，配合台数计算逆变器容量。",
  roofUtilization: "说明屋面当前占用、荷载、防水、遮挡和接入点负荷条件，附查勘、鉴定或配电依据。",
  solarRoofSetup: "按屋顶、地面、建筑墙面列出拟安装位置，注明可布置范围、承载或基础条件、朝向、遮挡和既有设施。",
  solarGridSource: "注明并网申请、配电图或供电方接入意见，记录接入位置、容量和计量方案。",
  solarLinkCount: "按并网方案统计独立接入单元的数量，对照接入点和电气图。",
  solarSeriesCount: "填写设计中组件串数，和组件总数及单串组件数核对。",
  solarPanelsPerSeries: "填写每串相同规格组件的数量，有不同串型时注明对应配置。",
  solarGridMeterCount: "按并网接入方案核对保护计量柜配置数量及所属接入回路。",
  solarYieldSource: "记录辐照数据集、发电模拟所用地点和时间范围，以及遮挡、效率和损耗的主要假设。",
  solarBaseUnitCost: "填写旧版概算底稿中的每瓦直流装机基础投资单价，注明原报价版本及费用范围。",
  solarBudgetTotal: "填用于分摊的项目总预算，含基本预备费和单列能源监测平台投资。以预算依据为准。",
  solarOtherMeasuresBaseCost: "填写旧版光伏分摊底稿中其他措施基础成本合计，注明原底稿版本和涉及措施。",
  solarInvestmentBasis: "填写光伏报价、工程量清单、铺设位置、估算版本及费用范围。",
  rainTotalUnits: "按核定的设备清单填写项目雨水回收设备总套数，注明设备清单版本。",
  rainTankVolume: "填单套设备的公称容积，用于测算调蓄设施规模。",
  rainCatchmentRoofType: "填写实际接入雨水系统的屋面材质，例如硬质无砾屋面、铺砾石的平屋面，或覆土厚度明确的绿化屋面。混合屋面另填按各材质汇水面积加权的综合径流系数。",
  rainRoofProjectedM2: "取汇水范围屋面的水平投影面积。按竣工图或现场勘测记录填写，与实际接入面积使用同一边界。",
  rainConnectedRoofM2: "填实际接到水箱的落水管汇水面积，采用水平投影。按屋面分区和落水管覆盖范围核定。",
  rainRunoffCoefficient: "填 0 到 1 的雨量径流系数。实际汇水屋面材质明确且缺少项目值时，可采用有来源的初算值。",
  rainFirstFlushM3: "填逐日水量平衡模型每个有雨日扣除的初期弃流量。项目无数据且有核定接入面积时，可按屋面弃流厚度折算。逐日近似需结合逐场降雨和现场设施核验。",
  rainTankEffectiveM3: "按水箱最高和最低运行水位之间的可用储水容积填写。与方案设备表的公称容积分开填报。",
  rainDailyDemandM3: "填同一套共用回用系统可替代自来水的日需求量，依据绿化、冲洗等用水记录核定。",
  rainPumpM3PerDay: "填本组设备按运行时间和输送能力核定的日供水上限。无泵供水时可按重力管路的实际限制核定。",
  rainUnitAnnualM3: "只有各套设备的屋面与用水端互相独立时才填入经核定的单套年回用量。共用屋面或用水端采用逐日模拟。",
  rainUnitCost: "填同时包含设备与安装的单套项目含税报价。总投资另填核定总额。",
  rainMaxUnits: "按布置、承重、排水和维护条件核定现场可安装套数上限。实际拟配置套数另填设备总套数。",
  rainAnnualFixedOperatingCost: "填写与配置套数无关的核定年度运维费用。可按运维合同或报价核验，确认没有该项费用时填 0。",
  rainAnnualOperatingCostPerUnit: "填写每增加一套设备所需的年度运维费用。与整项固定运维费采用相同费用边界，避免重计。",
  rainNetEnergySavingKwhPerM3: "按同口径每立方米回用水填写扣除雨水收集、处理和输送耗电后的净节电量。净耗电时填负数，并提供实测或核定依据。",
  rainNetCarbonReductionKgCo2ePerM3: "按每立方米回用水填写包含系统运行排放后的净减排量。净增排时填负数，注明排放因子、边界和来源。",
  waterTargetPct: "填写雨水回收的设计节水率。基准年用水量乘以该比例得到设计年节水量，再乘以测算水价得到预计年节约水费。",
  rainEffectiveReuseM3: "归档回用端水表或计量记录中的年有效回用量，并标注统计周期。拟建项目可归档有依据的预测值。",
  rainReplaceableDemandM3: "归档可由雨水替代的自来水需求记录，注明经确认的用途、季节和统计周期。",
  rainSavingsSource: "记录回用端水表及台账位置，或附降雨、有效集水面积、调蓄、设备运行损失和用水需求的测算资料。",
  waterInvestment: "按核定的报价或投资清单填写雨水回收项目总投资，注明设备、施工和配套费用的含税口径。",
  meteringMethod: "说明现场表计数据通过人工抄报、网关采集或平台接口获得，注明读数周期和覆盖范围。",
  monitorGatewayCount: "依据监测平台拓扑和网络规划核对采集网关台数，注明所接计量点。",
  offlineMeterScope: "列出未联网的表计、所在楼栋或回路，以及缺失的统计数据和拟补点。",
  offlineMeterCount: "填现有未联网仪表数量，注明离线期间和是否仍可人工抄读。",
  monitorSoftwareCount: "填写拟采购的能源监测软件数量和许可范围，核对项目使用端点或套数。",
  monitorServerCount: "按监测系统方案核对边缘主机与 UPS 的建设数量和技术清单。",
  monitorElectricMeters: "按点位表填写实际拟接入平台的已有电表数量，核对接口条件及计量范围。",
  monitorWaterMeters: "按点位表填写实际拟接入平台的已有水表数量，核对接口条件及计量范围。",
  monitorNewElectricMeters: "填写根据计量缺口拟新增的照明回路测点数量，并附回路或楼层清单。",
  monitorNewWaterMeters: "填写拟新增的用水计量点数量，注明覆盖的楼栋、用水设备或分区。",
  heatingTargetPct: "填按设计或现场对比确认的年节热百分比，用于将基准年供热量折算为预计年节热量。",
  heatingTargetSource: "注明估算节热率的实测基期、设计工况、同类项目或供热单位确认资料。",
  heatingInvestmentBasis: "已有核定总额时填‘按总额计列’，并填写供暖气候补偿投资。按分项工程量、含税报价及配套费用计价时填‘按明细估算’。仅复核辉县政府大院《测算.xlsx》M13 时填‘按辉县原表复核’。",
  heatingLocation: "填写采暖季分析地点的名称，例如‘辉县’。",
  heatingIssue: "记录供暖不均、室温过高或运行异常，附对应楼栋、时段和测量点位。",
  heatingSurvey: "说明现有供热的调度方式、供回水和室内外温度实测情况，附调查时段。",
  heatingBranchCount: "按一次侧水力图或阀门台账填写独立供暖支路数，注明施工影响范围。",
  heatAdjustedBuildings: "填写气候补偿联调与水力平衡涉及的实际建筑数量，注明验收范围。",
  transformerCapacity: "填测算对象的单台额定视在容量，取设备铭牌。与实际负载应采用同一设备和口径。",
  transformerTotalCapacity: "按院区设备台账汇总现有配电变压器的铭牌容量，用于描述供配电现状。",
  transformerCount: "填写已配置的设备台数，注明实际在运和备用的区分。",
  transformerModel: "按院区台账列出各型号及在役台数，供院区概况使用。拟更换的单台设备型号另填在改造参数中。",
  transformerOldModel: "填写本次改造对象的原设备完整型号。单台额定容量、实际负载和原设备损耗以该设备为准。",
  transformerNewModel: "填写与改造对象对应的拟选单台设备完整型号，用于核对容量、额定损耗和投资清单。",
  transformerInvestment: "按核定报价或投资清单填写本次变压器改造含税总额，核对设备购置、运输、安装及试验调试的费用范围。",
  transformerRefLoadPct: "填写原概算采用的假设负载率，供底稿复算；实测负载率录入变压器实际负载率栏。",
  transformerAuditSavingKwh: "填写能源审计报告的同一设备年节电量，供与初算结果比较。",
  transformerAuditElectricityPrice: "填写第 3.6.2 节采用的综合到户电价，用于按审计报告节电量初估费用。",
  measuredBaselineHeatGj: "填写经热量表或同口径计量台账核定的基准年原始实测供热量。实施后如需在报告期工况下核验，请另填同口径修正后实测基线热量；未作修正但确认工况一致时，可在该栏填入原值。",
  heatingColdOutdoorTempC: "从本项目调试曲线取冷端室外温度，可填负值。",
  heatingColdSupplyTempC: "填同一条调试曲线在冷端室外温度对应的目标供水温度。",
  heatingWarmOutdoorTempC: "填调试曲线暖端室外温度，须高于冷端室外温度。",
  heatingWarmSupplyTempC: "填同一条调试曲线暖端的目标供水温度，须低于或等于冷端供水温度。",
  heatingOutdoorTempC: "填本次要计算供水设定值的室外温度，适用于供暖运行时段。",
  heatingVerificationConditionsConfirmed: "核对改造前后热表边界、供暖范围、报告期时段和室内温度，差异已按约定修正或确认无需修正时填“是”，否则填“否”或留空。",
  heatingAdjustedBaselineHeatGj: "填以同边界的热表实测基线为依据，修正到报告期工况并核定后的热量。无须修正时填经确认的原值。",
  heatingReportingMeasuredHeatGj: "填同计量边界的报告期热表实际累计用热量，覆盖完整采暖周期。",
  heatingVerificationSource: "填写核验引用的热表台账、工况修正计算或签认记录的来源编号，多个编号可分行填写。",
  monitorInvestmentBasis: "记录六项工程量的清单依据、含税单价的取价来源和报价范围。",
  heatingOtherMeasuresBaseCost: "仅供辉县原表复核。填底稿中除供暖气候补偿和单列能源监测平台外，其他参与预算分摊措施的基础成本合计。",
  heatingTemperaturePointUnitCost: "按核定报价填写供回水温度控制测点的基础单价。热量表随表配置的计量探头已含在热量表报价时，其费用无需列入本项。",
  heatingIntegrationCost: "填各分项单价之外的安装、保温、电气配套及系统联调等费用。确认相关费用已包含在分项报价中时填0。",
  transformerInputKw: "填写同一工况下的变压器输入有功功率，与输出功率配对用于计算效率。",
  transformerOutputKw: "填写同一工况下的变压器输出有功功率，与输入功率采用同期测量。",
  transformerActiveKw: "填与视在功率对应的实际有功功率，明确测点和工况，用于计算功率因数。",
  transformerApparentKva: "填与有功功率同测点、同时期的实际视在功率，用于计算功率因数。",
  distributionIssue: "记录配电系统能效及损耗问题，注明仪表、测点、代表性负荷和数据时段。",
  transformerRetrofitScope: "列出拟更换设备的型号、台数及配电位置，和原损耗纳入购电的边界对应。",
  transformerSurvey: "记录现场核查的设备铭牌、接线关系、负荷和现有计量点，特别注明证据缺口。",
  transformerLoadPct: "填本次拟更换单台原设备的等效负载率。按实际负载计算时，单台实际负载除以该台额定容量再乘以 100%。",
  transformerHours: "填拟更换单台设备的全年实际通电时间，计入通电空载时段，注明停运或季节运行周期。",
  transformerRetrofitCount: "填使用同一组单台参数的改造台数。节电量按单台损耗差和运行时间计算，再乘以改造台数。",
  transformerInBaseline: "依据购电表位置和接线图核对，填“是”或“否”。确认旧设备原损耗已计入购电基准后，才将节电量计入购电节约。",
  transformerActualKva: "填拟更换的这一台原设备的代表性实际视在负载。缺少该台实测记录时按单台额定容量乘以参考负载率初算。",
  transformerLossSource: "记录新旧设备铭牌、型式试验、损耗测点、负荷记录及统计时间。涉及不同型号时分设备核对。",
  annualCashFlows: "从运营第 1 年起按年份顺序输入净现金流，初始投资单列。各年金额用逗号分隔，负值用负号，数字内部不加千位分隔符。",
  annualNetSaving: "填已实测或核定的年度净费用节约，明确是否已扣除改造新增运维成本。",
  annualIncrementalOpexWan: "填项目改造后每年相对基准新增的运行维护总支出，优先核对各分项是否已经计入。",
  discountPct: "按费用测算口径填折现率，用于净现值和动态回收期核算。",
  contingencyPct: "填基本预备费占纳入测算的分项投资之和的比例，核对报价是否已含预备费。",
  otherMeasures: "填写未在既有技术章节单列的拟选节能措施名称。",
  otherMeasureQuantity: "记录其他节能措施的主要设备数量或工程量明细，并附技术清单。",
  otherMeasuresSelected: "注明其他技术措施是否选用。暂未确认的措施可留待核实，确认为不实施时说明。",
  workNoticeDays: "填计划停电、停水前须向业主发出书面通知的最少提前天数。",
  normalFaultResponseHours: "填一般故障从接报起的约定处理时限，并注明是响应、修复还是恢复供能。",
  urgentFaultResponseHours: "填紧急故障接报至运维人员到场的最长期限，以合同和应急预案为依据。",
  annualReportDays: "填年度运行或节能成效报告的提交时限，注明从统计期结束或业主确认起算。",
  trialRunDays: "填系统联调后按验收要求连续试运行的天数，说明试运行的起算条件。",
};

const historicalHelp: Record<string, string> = {
  Year: "填写账单实际覆盖的完整年度，各年度不得重复。热费、燃料、工资或维修费用应与相应年度一致。",
  ElectricityKwh: "填该年度完整账期的购电量。原账单采用万千瓦时的，换算为千瓦时后填写。",
  ElectricityCost: "填该年度实际结算电费，确保对应同年度的用电量和同一计价边界。",
  WaterM3: "填该年度完整账期的用水量。原账单采用万立方米的，换算为立方米后填写。",
  WaterCost: "填该年度水费实际结算额，与水量账期一致，并注明附加费用的包含口径。",
  Heat: "填同年经计量或核定的供热量，注明采暖期及其归属年度。",
  HeatCost: "填同年供热费用实际结算额，注明采暖季及热量或面积计费方式。",
  Gasoline: "填同年纳入项目边界的车辆汽油消耗量，依据车辆或油卡台账。",
  GasolineCost: "填同年纳入统计边界的公务车辆汽油费用，与燃油量来源一致。",
  Salary: "填同年运维相关工资及福利，按合同覆盖岗位统计。",
  Repair: "填同年维修费用，备注承担主体、维修范围以及大修费用是否计入。",
};

const lampHelp: Record<string, string> = {
  Name: "填该拟改造灯具类别的确认名称，可附新旧规格或采购清单。",
  Count: "填该类别实际改造数量，用于节电和设备投资测算。现场确认不改造的类别可填零。",
  BeforeW: "填该类原灯具单件输入功率，依据铭牌或实测，并记录是否包含驱动或镇流器。",
  AfterW: "填该类拟选灯具单件输入功率，应与原灯采用相同计量口径。",
  UnitCost: "填该类灯具的单件含税设备价格，注明报价是否已含安装费。",
  Hours: "填该类灯具年等效点亮小时数。无分型号数据时可使用能代表该类别的公共时长，注明依据。",
};

function getDescription(field: EnergyField, group: Group) {
  const { id, label, unit } = field;
  const history = /^history(.+)[1-3]$/u.exec(id);
  const lamp = /^lamp\d+(\w+)$/u.exec(id);
  let help = fieldHelp[id] ?? (history && historicalHelp[history[1]]) ?? (lamp && lampHelp[lamp[1]]);
  if (!help && /^(?:electricity|water)Month\d+$/u.test(id)) {
    help = `填同一统计范围内的${label}。采用当月实际抄表或账单数据，跨月出账时注明归集口径。完整的 12 个月数值可用于补足年度基准量。`;
  }
  if (!help && /^meter\d+(?:Target|Installed)$/u.test(id)) {
    help = id.endsWith("Target")
      ? "按计量配置要求统计这一类别应装的点位数。与已装数量使用相同的设施边界，供计算配备率。"
      : "按现场核查记录填写这一类别已经安装的表计数。注明停用或离线点位，并与应装范围对应。";
  }
  if (!help && /^transformer(?:Old|New)(?:Idle|Load)W$/u.test(id)) {
    const kind = id.includes("Idle") ? "空载损耗" : "额定负载损耗";
    help = `取对应${id.includes("Old") ? "原" : "新"}设备铭牌、型式试验或现场检测报告中的${kind}。比较新旧设备时核对容量和检测工况。`;
  }
  if (!help && /(?:Coal|Carbon)Factor$/u.test(id)) {
    help = `常用系数一般无需修改。项目另有适用取值时，按适用标准或因子文件填写${label}，并核对计量单位、版本及地区。`;
  }
  if (!help && /(?:IncrementalOpexWan|NetSavingWan)$/u.test(id)) {
    help = id.endsWith("NetSavingWan")
      ? "填该措施按合同或实测核定的年净节约金额，明确已扣除的新增运维费用。用于分项投资回收测算。"
      : "填该措施运行后每年的新增维护、耗材或服务支出。它可用于由节约费用计算可兑现的年净收益。";
  }
  if (!help && /^monitor\w+UnitCost$/u.test(id)) {
    help = "按核定的设备或施工报价填写对应工程量的含税单价，注明单价已包含的安装、接入与调试项目。";
  }
  if (!help && /^heating\w+UnitCost$/u.test(id)) {
    help = "按核定的设备清单或施工报价填写对应工程量的含税基础单价，注明已经包含的安装与调试范围。";
  }
  if (!help && /Investment$/u.test(id)) {
    help = `以已确认的投资估算或报价填报${label}，核对设备、施工、配套费用和含税口径，避免与其他投资项重复。`;
  }
  if (!help && /^schedule\d+Weeks$/u.test(id)) {
    help = `填计划中的${label}，注明从哪一工作完成或批准后起算，并核对前后阶段的衔接。`;
  }
  if (!help && group.id === "electric" && /Kwh$/u.test(id)) {
    help = `填与基准总购电量同一年且同一边界的${label}。如无分项表，注明用额定输入功率、负载率和实际运行时长估算的方法。`;
  }
  if (!help && /^electricitySplitSource\d$/u.test(id)) {
    help = `记录${label.replace("用电数据来源或估算方法", "")}分项的仪表、台账、时间范围或估算过程，以便复核分项占比。`;
  }
  if (!help && /^benchmark\d+\w+Confirmed$/u.test(id)) {
    help = `填适用定额中“${label.replace("其他适用标准的", "")}”对应的数值。注明标准编号、适用分类和表格位置。`;
  }
  if (!help && /MeasureName$/u.test(id)) {
    help = "填写最终纳入本次方案的改造措施名称，与工程量清单及方案中相应技术章节一致。";
  }
  if (!help && /InspectionCycle$/u.test(id)) {
    help = `依据业主运维要求与产品说明填写${label}，例如每月一次。季节性设备应注明运行期和停运期的频次。`;
  }
  if (!help && /^ac(?:Group\dHorsepower|SmallCount|LargeCount)$/u.test(id)) {
    help = `按台账填写${label}。规格查设备铭牌，台数按同型号清点并与空调总数核对。`;
  }
  if (!help && /^(?:electric|water|heat)MeterCount$/u.test(id)) {
    help = `按项目计量清单统计现有${label}，说明在线、离线及停用表计是否分别统计。`;
  }
  if (!help && /^heat(?:ControlCount|ValveCount|UltrasonicCount|OutdoorSensors|IndoorSensors|IoTemperature|PressurePoints)$/u.test(id)) {
    help = `按供热水力图及气候补偿系统点位配置核对${label}，区分已装可复用、新增和更换点位。`;
  }
  if (!help && /(?:Cable|CableTray)$/u.test(id)) {
    help = `按经确认的设备位置和敷设路线核算${label}，注明线路范围、预留长度及是否包含配套安装。`;
  }
  if (!help && /^otherSavings(?:ElectricityKwh|HeatGj|WaterM3)$/u.test(id)) {
    help = `填同一核算年度可确认的${label}。项目汇总会合并各措施，须注明核验依据及与其他分项的去重口径。`;
  }
  return (help || `按实际项目情况核定“${label}”。${group.evidence}`) +
    (unit ? `填写单位为 ${unit}。` : "");
}

function getSubgroup(id: string, group: Group["id"]) {
  const year = /^history.+([1-3])$/u.exec(id)?.[1];
  if (year && group === "baseline") return `第 ${year} 个账单年度`;
  if (year && group === "heatBase") return `第 ${year} 个供热与燃料统计年度`;
  if (year && group === "contract") return `第 ${year} 个运维费用统计年度`;
  if (group === "electric" && /^electricityMonth\d/u.test(id)) return "同一年度 1—12 月用电量";
  if (group === "water" && /^waterMonth\d/u.test(id)) return "同一年度 1—12 月用水量";
  if (group === "water" && /^waterSaving/u.test(id)) return /^waterSavingFaucet/u.test(id) ? "同类拟改造水嘴" : "节水改造项目条件";
  if (group === "lighting" && /^lamp[1-5]/u.test(id)) return `拟改造灯具第 ${id[4]} 类`;
  if (group === "heating" && id.endsWith("TempC")) return "供水温度补偿曲线";
  if (group === "heating" && /^heating(?:Verification|AdjustedBaseline|ReportingMeasured)/u.test(id)) return "节热量实测核验";
  if (group === "rain" && /^rain(?:Annual|Net)/u.test(id)) return "雨水回用年度运维与净减排";
  if (group === "rain" && /^rain(?:CatchmentRoofType|RoofProjectedM2|ConnectedRoofM2|RunoffCoefficient|FirstFlushM3|TankEffectiveM3|DailyDemandM3|PumpM3PerDay|UnitAnnualM3|UnitCost|MaxUnits)$/u.test(id)) {
    return "雨水回用工具测算参数";
  }
  if (group === "pv") {
    if (/^solarRoof(?:Area|CapacityKw|UnitCost)$/u.test(id)) return "屋顶铺设";
    if (/^solarGround(?:Area|CapacityKw|UnitCost)$/u.test(id)) return "地面铺设";
    if (/^solarWall(?:Area|CapacityKw|UnitCost)$/u.test(id)) return "建筑墙面铺设";
    if (/^solar(?:DaytimeLoadPct|TargetDaytimeCoveragePct|EquivalentHours|SelfUsePct|PanelWp|HorizontalIrradiation|StorageMode)$/u.test(id)) return "发电、消纳与设备测算参数";
  }
  if (group === "meter" && /^meter\d/u.test(id)) return "分类计量设备应装与已装";
  if (group === "benchmark" && /^benchmark\d/u.test(id)) return "项目适用的定额限值、参考值和目标值";
  if (group === "finance" && /(?:IncrementalOpexWan|NetSavingWan)$/u.test(id)) return "分项运维成本和净收益";
  return undefined;
}

function makeSurveyFields(): SurveyField[] {
  const specialty = new Map(buildingFieldDefinitions.map(item => [item.id, item]));
  const sections = new Map<string, string>();
  let section = "";
  for (const block of officeTemplate.blocks) {
    if (block.kind === "paragraph" && ["h1", "h2", "h3"].includes(block.style)) {
      section = block.parts.filter(part => typeof part === "string").join("");
    }
    for (const paragraph of block.kind === "paragraph" ? [block] : block.rows.flat(2)) {
      for (const part of paragraph.parts) {
        if (typeof part !== "string" && !sections.has(part.field)) sections.set(part.field, section);
      }
    }
  }
  const byGroup = new Map<Group, SurveyField[]>();
  for (const field of officeTemplate.fields.filter(field => field.classification === "input" && !annualBillUsageAliases.has(field.id))) {
    const group = groups.find(group => group.match.test(field.id))
      ?? groups.find(group => group.section.test(sections.get(field.id) ?? ""))
      ?? groups[0];
    const category = byGroup.get(group) ?? [];
    const buildingField = specialty.get(field.id);
    const description = buildingField?.description
      ? `${buildingField.description}${field.unit ? `填写单位为 ${field.unit}。` : ""}` : getDescription(field, group);
    category.push({
      id: field.id, label: field.label, ...(field.unit && { unit: field.unit }),
      group: group.name, subgroup: buildingField?.buildingLabel ?? getSubgroup(field.id, group.id), description,
      ...(archiveOnlyOfficeSurveyFields.has(field.id) && { archiveOnly: true }),
    });
    byGroup.set(group, category);
  }
  return groups.flatMap(group => {
    const fields = byGroup.get(group) ?? [];
    const subgroupOrder = [...new Set(fields.map(field => field.subgroup))];
    return fields.sort((a, b) => subgroupOrder.indexOf(a.subgroup) - subgroupOrder.indexOf(b.subgroup));
  });
}

export const officeSurveyGroups = groups.map(group => group.name);
export const officeSurveyFields: readonly SurveyField[] = makeSurveyFields();

// These are alternative data-entry fields. Keep explicit values editable, and rely
// on the calculation engine to verify that the raw inputs can replace a blank field.
const baselineSurveyAlternatives = [
  ["electricityKwh", "baselineElectricity"],
  ["electricityCost", "baselineElectricityCost"],
  ["waterM3", "baselineWater"],
  ["waterCost", "baselineWaterCost"],
  ["heatGj", "statedBaselineHeat"],
  ["heatCost", "heatCostFromAnnualBills"],
  ["gasolineL", "baselineGasoline"],
] as const;

const surveyFormulaAlternatives = [
  ...baselineSurveyAlternatives,
  ["previousYearWaterM3", "previousYearWaterFromBills"],
  ["highWaterM3", "highWaterFromMonthlyBills"],
  ["lightingHours", "lightingEquivalentHoursFromBaseline"],
  ["solarAnnualElectricityKwh", "solarAnnualElectricityUsedKwh"],
  ["electricMeterCount", "electricMeterCountFromInventory"],
  ["waterMeterCount", "waterMeterCountFromInventory"],
  ["heatMeterCount", "heatMeterCountFromInventory"],
  ["transformerLoadPct", "transformerVerifiedLoadPct"],
  ["lightingInvestment", "lightingInvestmentUsed"],
  ["solarInvestment", "solarInvestmentUsed"],
  ["monitorInvestment", "monitorInvestmentUsed"],
  ["heatingInvestment", "heatingInvestmentUsed"],
  ["policy2025WaterPerPerson", "policy2025WaterPerPersonUsed"],
] as const;

function derivedSurveyValue([id, metric]: typeof surveyFormulaAlternatives[number],
  values: Readonly<Record<string, string>>, calculations: EnergyCalculations): number | undefined {
  const result = calculations[metric];
  const value = result?.value;
  if (values[id]?.trim() || typeof value !== "number" || !Number.isFinite(value)
    || result?.missing.length || result?.issues?.length) return;
  if (id === "transformerLoadPct" && (!values.transformerActualKva?.trim() || !values.transformerCapacity?.trim())) return;
  return value;
}

export function derivedSurveyFieldIds(values: Readonly<Record<string, string>>, calculations: EnergyCalculations): string[] {
  return surveyFormulaAlternatives.filter(entry => derivedSurveyValue(entry, values, calculations) !== undefined)
    .map(([id]) => id);
}

export function derivedSurveyValues(values: Readonly<Record<string, string>>, calculations: EnergyCalculations): Record<string, string> {
  return Object.fromEntries(baselineSurveyAlternatives.flatMap(entry => {
    const value = derivedSurveyValue(entry, values, calculations);
    return value === undefined ? [] : [[entry[0], String(value)]];
  }));
}
