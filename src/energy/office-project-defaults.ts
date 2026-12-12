import { parseFinanceNumber } from "./finance-math.js";
import type { EnergyProjectInputDefault } from "./types.js";
import { isHuixianOfficeProject } from "./finance-workbook-defaults.js";
import { defaultLightingInstallationUnitCost } from "./office-fields.js";
import { usesBudgetInvestmentEstimate } from "./office-formulas.js";
import { officePvDefaults } from "./office-pv.js";
import { officeSurveyCoefficientDefaults } from "./office-survey-coefficients.js";
import { rainwaterSurveyFirstFlushDefault, rainwaterSurveyRunoffDefault } from "./rainwater-survey-defaults.js";
import { waterSavingSurveyFaucetFlowDefault } from "./water-saving-survey-defaults.js";

const solarDefaults: Record<string, EnergyProjectInputDefault> = {
  solarDaytimeLoadPct: { value: String(officePvDefaults.daytimeLoadPct), description: "按调研测算表中的白天用电占比 70% 初算，有分时计量记录时可填核定比例。" },
  solarTargetDaytimeCoveragePct: { value: String(officePvDefaults.targetDaytimeCoveragePct), description: "默认目标为用光伏自用电量覆盖 78% 的白天用电量，可按项目的消纳目标调整。" },
  solarEquivalentHours: { value: String(officePvDefaults.equivalentHours), description: "按方案约定的年等效满发小时数初算，取得项目所在地发电模拟后可填写核定值。" },
  solarSelfUsePct: { value: String(officePvDefaults.selfUsePct), description: "按方案约定的光伏自用率初算，取得改造后逐时负荷和光伏出力数据后可填写核定值。" },
  solarPanelWp: { value: String(officePvDefaults.panelWp), description: "按方案约定的单块组件峰值功率初算，选型确认后可按产品铭牌调整。" },
};

const lightingInstallationDefault: EnergyProjectInputDefault = {
  value: String(defaultLightingInstallationUnitCost),
  description: "灯具改造数量合计乘以该单价，计算安装及配套费用。取得核定报价后可调整单价。",
};

const huixianSolarIrradiation: EnergyProjectInputDefault = {
  value: "1360",
  description: "取辉县城区代表点（北纬 35.46°、东经 113.80°）多年平均水平面太阳总辐照量。Global Solar Atlas（2007—2025 年）约 1,359.3 kWh/㎡·年。NASA POWER（2001—2025 年）的日均值 3.727 kWh/(㎡·日) 按 365 天折算约 1,360.4 kWh/㎡·年。初设取整为 1,360 kWh/㎡·年。",
  sources: [
    { label: "Global Solar Atlas 辉县代表点 GHI 数据", url: "https://api.globalsolaratlas.info/data/lta?loc=35.46,113.80" },
    { label: "NASA POWER 辉县代表点全天空水平面辐照数据", url: "https://power.larc.nasa.gov/api/temporal/climatology/point?parameters=ALLSKY_SFC_SW_DWN&community=RE&longitude=113.80&latitude=35.46&format=JSON" },
  ],
};

const huixianSolarStorage: EnergyProjectInputDefault = {
  value: "无储能",
  description: "按辉县项目屋顶分布式光伏的无储能初设方案计算。调整储能配置后，按对应方案校核容配比。",
};

const huixianUseHours: EnergyProjectInputDefault = {
  value: "2500",
  description: "按项目提出的每年使用 2,500 小时作为定额对标初算条件，用于 DB41/T 1960.1—2020 第 5.6 条的使用时间修正。可按运行记录更新。",
};

const huixianWaterTarget: EnergyProjectInputDefault = {
  value: "3",
  description: "辉县项目第 3.3.4 节的设计节水率为 3%。第 3.8 节按基准年用水量乘以该比例估算年节水量，再乘以测算水价估算年节约水费。表 3-4 采用同一比例。",
};

const huixianHeatDefault: EnergyProjectInputDefault = {
  value: (436_800 / 6_115.2).toFixed(8),
  description: "辉县项目《总技术方案》第 1.2.5 节的基准年应付热费 436,800 元 ÷ 初估供热量 6,115.2 GJ，得等效热价约 71.43 元/GJ。用于按费用折算热量，供热费仍按面积核算，实际节费按合同核定。",
  sources: [{ label: "上交所披露的辉县非居民面积计费资料", url: "https://static.sse.com.cn/bond/bridge2/disclosure/announcement/c/202607/aa1a50_20260720_8UV9.pdf#page=34" }],
};

const huixianContractHeatingSaving: EnergyProjectInputDefault = {
  value: "0",
  description: "项目供热按面积收费，合同结算金额待核，初步预算暂列 0 元/年。《测算.xlsx》「表06-营业收入表」J20:J23 曾试算 4,725.81 元/年，折减系数 6.47 的结算依据待核，该试算额未进入底稿营业收入合计。实际金额按双方核定的结算条款和单据填写。",
  sources: [{ label: "《公共机构能源费用托管实施规程》第 6.2 条", url: "https://www.ggj.gov.cn/tzgg/202412/P020241216589966396873.pdf#page=10" }],
  requiresVerification: true,
};

const huixianHeatingPriceLines = [
  ["heatingControlUnitCost", "1800", "气候补偿主控柜"],
  ["heatingValveUnitCost", "800", "电动调节阀"],
  ["heatingUltrasonicUnitCost", "1200", "超声波热量表"],
  ["heatingOutdoorSensorUnitCost", "200", "室外温度传感器"],
  ["heatingIndoorPointUnitCost", "100", "室内温度测点"],
  ["heatingTemperaturePointUnitCost", "100", "供回水温度测点"],
  ["heatingPressurePointUnitCost", "100", "压力测点"],
  ["heatingCableUnitCost", "2", "供暖控制线缆"],
  ["heatingBalanceUnitCost", "100", "单栋支路平衡调试"],
  ["heatingIntegrationCost", "1700", "设备安装、局部保温及培训配套"],
] as const;
const huixianHeatingDefaults: Record<string, EnergyProjectInputDefault> = {
  ...Object.fromEntries(huixianHeatingPriceLines.map(([id, value, item]) => [id, { value,
    description: `按《总技术方案》第 3.5 节工程量和《测算.xlsx》「测算前置条件」D13 的 12,000 元基础概算，暂估${item}含税费用。` }])),
  heatingInvestment: { value: "18500", description: "本项目第 3.5.4 节原列 18,500 元。选择按总额计列时可采用该金额。" },
  heatingInvestmentBasis: { value: "按明细估算", description: "按工程量、含税单价与配套费用汇总，底稿估价须核对报价。如需复核《测算.xlsx》测算前置条件 M13，填‘按辉县原表复核’。" },
  heatingOtherMeasuresBaseCost: { value: "351600", description: "《测算.xlsx》「测算前置条件」D9:D11、D14 的原分摊基数，含照明 74,000 元、光伏 237,600 元、雨水 10,000 元和箱变 30,000 元。" },
  heatingTargetPct: { value: "10", description: "按本项目第 3.5.4 节采用的初步目标节热率，实施后以同口径热量计量和修正结果核验。" },
  heatControlCount: { value: "1", description: "按本项目改造初设配置 1 套气候补偿主控柜。" },
  heatValveCount: { value: "2", description: "按本项目改造初设配置 2 套调节阀。" },
  heatUltrasonicCount: { value: "2", description: "按本项目改造初设配置 2 套热量表。" },
  heatOutdoorSensors: { value: "1", description: "《总技术方案》第 3.5.3 节配置 1 套室外温度传感器。" },
  heatIndoorSensors: { value: "12", description: "《总技术方案》第 3.5.3 节配置 12 个室内温度测点。" },
  heatIoTemperature: { value: "4", description: "《总技术方案》第 3.5.3 节配置 4 个供回水温度测点。" },
  heatPressurePoints: { value: "4", description: "《总技术方案》第 3.5.3 节配置 4 个压力测点。" },
  heatControlCable: { value: "600", description: "《总技术方案》第 3.5.3 节配置约 600 米供暖控制线缆。" },
  heatAdjustedBuildings: { value: "11", description: "按本项目初设将院区 11 栋建筑的供暖支路纳入调试。" },
  heatingLocation: { value: "辉县", description: "本项目的采暖季分析地区。" },
};

const huixianTransformerCapacity = {
  value: "100", description: "《能源审计报告》第 7.4.4 节及表 7-5 列明组织部原 S9-100/10-0.4 和拟选 S20-M-100/10 的单台额定容量均为 100 kVA。",
};
const huixianTransformerRefLoad = {
  value: "70", description: "《能源审计报告》表 7-5 按参考负载率 70% 初算。实测负载率另行核定。",
};
const huixianTransformerTotalCapacity = {
  value: "1045", description: "《总技术方案》院区供配电现状为 3 台 315 kVA 和 1 台 100 kVA，额定容量合计 1,045 kVA。",
};
const huixianTransformerDefaults: Record<string, EnergyProjectInputDefault> = {
  transformerCapacity: huixianTransformerCapacity,
  transformerInBaseline: {
    value: "待核",
    description: "《能源审计报告》图 6-2 和表 5-6 提供供电线路及购电统计。核定基准购电量是否含原变压器损耗，需核对计费表位置、产权分界及电费清单中的变损电量。核定后填写“是”或“否”。",
    sources: [{ label: "国家发展改革委《供电营业规则》第七十七条", url: "https://zfxxgk.ndrc.gov.cn/web/iteminfo.jsp?id=20347" }],
  },
  transformerOldModel: { value: "S9-100/10-0.4", description: "《能源审计报告》第 7.4.4 节列明本次改造对象为组织部供电的这台 100 kVA 变压器。" },
  transformerNewModel: { value: "S20-M-100/10", description: "《总技术方案》第 3.6 节拟选的同容量二级能效油浸式配电变压器，最终选型可按采购结果修改。" },
  transformerRetrofitScope: { value: "组织部供电变压器，同容量更换本体", description: "《总技术方案》第 3.6 节界定的本次改造范围。" },
  transformerSurvey: { value: "组织部原设备长期带电，实施前核对计费表位置、设备铭牌及单台运行记录", description: "依据《总技术方案》第 3.6 节的运行情况和复核事项。" },
  transformerLossSource: { value: "能源审计报告表7-5，采用单台铭牌或试验损耗和同一台设备的运行记录复核", description: "按《能源审计报告》表 7-5 的单台损耗参数初算。" },
  transformerRetrofitCount: { value: "1", description: "第 3.6.2 节按一台拟更换变压器复算其年损耗。" },
  transformerOldIdleW: { value: "290", description: "辉县项目能源审计报告表 7-5 原变压器空载损耗测算取值。" },
  transformerNewIdleW: { value: "135", description: "辉县项目能源审计报告表 7-5 拟选变压器空载损耗测算取值。" },
  transformerOldLoadW: { value: "1500", description: "辉县项目能源审计报告表 7-5 原变压器额定负载损耗测算取值。" },
  transformerNewLoadW: { value: "1265", description: "辉县项目能源审计报告表 7-5 拟选变压器额定负载损耗测算取值。" },
  transformerRefLoadPct: huixianTransformerRefLoad,
  transformerHours: { value: "8760", description: "辉县项目变压器按全年带电 8,760 小时初算，运行记录核定后可调整。" },
  transformerAuditSavingKwh: { value: "2397", description: "辉县项目能源审计报告表 7-5 载明该台设备年节电 2,397 kWh，用于审计口径的效益初估。" },
  transformerAuditElectricityPrice: { value: "0.6818", description: "按第 3.6.2 节给出的综合到户电价作审计口径效益初估。" },
};

function huixianTransformerLoadDefaults(values: Record<string, string>): Record<string, EnergyProjectInputDefault> {
  const capacity = parseFinanceNumber(values.transformerCapacity?.trim() || huixianTransformerCapacity.value, "kVA");
  const referenceRate = parseFinanceNumber(values.transformerRefLoadPct?.trim() || huixianTransformerRefLoad.value, "%");
  const actual = values.transformerActualKva?.trim();
  const rate = actual ? parseFinanceNumber(actual, "kVA") / capacity * 100 : referenceRate;
  const loadRate = parseFinanceNumber(values.transformerLoadPct?.trim() || String(referenceRate), "%");
  return {
    ...(rate >= 0 && rate <= 100 && (!actual || capacity > 0) ? { transformerLoadPct: {
      value: String(rate), requiresVerification: true,
      description: actual ? "按同一台设备的实际负载 ÷ 单台额定容量 × 100% 折算。"
        : "按《能源审计报告》表 7-5 的参考负载率初算，现场实测后可填写核定值。",
    } } : {}),
    ...(capacity > 0 && loadRate >= 0 && loadRate <= 100 ? { transformerActualKva: {
      value: String(capacity * loadRate / 100), requiresVerification: true,
      description: `初算负载 = 单台额定容量 ${capacity} kVA × ${loadRate}%。现场实测后可填写同一台设备的核定负载。`,
    } } : {}),
  };
}

const laibinProcurement = { label: "来宾市税务局节约型机关设备成交公告", url: "https://guangxi.chinatax.gov.cn/laibin/xxgk_15578/lbzfcg/202203/t20220328_363511.html" };
const monitoringLines = [
  {
    id: "monitorSoftwareUnitCost", price: 114_900,
    description: "参考深圳科学城体育中心智能化询价清单第 225 项的智慧建筑能源管理软件含税限价。",
    sources: [{ label: "科学城体育中心智能化询价采购清单第 225 项", url: "https://www.arrbid.com/biddetail/2026-DE080306C8B744CC99060170D086C174.html#:~:text=114%2C900" }],
  },
  {
    id: "monitorServerUnitCost", price: 7_500 + 3_100,
    description: "按公开价格将数据传输工控机 7,500 元与 1 kVA 在线式 UPS 3,100 元合并计为一套。",
    sources: [
      { label: "陕西省政府采购分项报价（工控机）", url: "https://www.ccgp-shaanxi.gov.cn/gpx-bid-file/ZF_JGBM_000003/610001/2024/5/23/8a69c7168f8bee78018fa3ad3d236db2/gpx-template/8a69c0e68fe15aee01902a286a6c608f.pdf?accessCode=50587f2eda7c0eb8685c01c120b329bd#page=2" },
      { label: "淳安炉形供水站设计概算（UPS）", url: "https://zjjcmspublic.oss-cn-hangzhou-zwynet-d01-a.internet.cloud.zj.gov.cn/jcms_files/jcms1/web2241/site/attach/0/032fe8c00cc04f6bb90c9f42019bd747.pdf#page=16" },
    ],
  },
  {
    id: "monitorGatewayUnitCost", price: 2_500,
    description: "参考东华大学能耗管理设备采购的 4G 双路及四路网关预算（2,145 至 2,950 元），按 2,500 元估列。",
    sources: [{ label: "东华大学能源管理平台网关采购公告", url: "https://ztb.dhu.edu.cn/2026/0922/c27265a380972/page.htm" }],
  },
  {
    id: "monitorElectricMeterUnitCost", price: 780,
    description: "参考来宾市税务局能耗监测采购第 8 项三相智能电能表的成交单价。",
    sources: [laibinProcurement],
  },
  {
    id: "monitorWaterPointUnitCost", price: 2_700,
    description: "参考来宾市税务局同类采购第 7 项 DN25 智能远传水表。现场口径和接入方式核定后可调整。",
    sources: [laibinProcurement],
  },
  {
    id: "monitorCableUnitCost", price: 6,
    description: "参考河南省政府采购网公开分项报价第 30 页 RVSP 2×1 物联网通信线缆的单价。",
    sources: [{ label: "河南省政府采购网南阳项目分项报价第 30 页", url: "https://zfcg.henan.gov.cn/cmsweb81e27e/nanyang/rootfiles/2024/06/04/f2db9f58fd564da1a5cd488c3b3733f0.pdf#page=30" }],
  },
];
const huixianMonitoringDefaults: Record<string, EnergyProjectInputDefault> =
  Object.fromEntries(monitoringLines.map(({ id, price, description, sources }) => [
    id, { value: String(price), description: `${description}用于辉县项目含税投资初估。`, sources },
  ]));

export function officeProjectInputDefaults(values: Record<string, string>): Record<string, EnergyProjectInputDefault> {
  const runoff = rainwaterSurveyRunoffDefault(values.rainCatchmentRoofType, values.rainRunoffCoefficient);
  const firstFlush = rainwaterSurveyFirstFlushDefault(parseFinanceNumber(values.rainConnectedRoofM2, "㎡"), values.rainFirstFlushM3);
  const faucetFlow = waterSavingSurveyFaucetFlowDefault(values.waterSavingFaucetSpecification, values.waterSavingFaucetAfterLpm);
  const defaults = {
    ...officeSurveyCoefficientDefaults(values),
    ...solarDefaults,
    ...(runoff && { rainRunoffCoefficient: runoff }),
    ...(firstFlush && { rainFirstFlushM3: firstFlush }),
    ...(faucetFlow && { waterSavingFaucetAfterLpm: faucetFlow }),
    ...(usesBudgetInvestmentEstimate("lightingInvestment", id => Boolean(values[id]?.trim()))
      ? { lightingInstallationUnitCost: lightingInstallationDefault } : {}),
  };
  if (!isHuixianOfficeProject(values.projectName)) return defaults;
  const heatBilling = values.heatBillingMode?.trim();
  const areaHeatBilling = heatBilling ? heatBilling.includes("面积") && !/^(?:按)?(?:热量|计量)/u.test(heatBilling)
    : Boolean(values.heatingSeasonPrice?.trim() || values.heatingDailyPrice?.trim());
  return {
    ...defaults,
    benchmarkAnnualUseHours: huixianUseHours,
    transformerCount: { value: "4", description: "《总技术方案》院区供配电现状统计 4 台在役设备。" },
    transformerModel: { value: "3台S11-315/10型，1台S9-100/10型", description: "《总技术方案》列出的全院在役变压器型号与台数，用于院区概况。" },
    transformerTotalCapacity: huixianTransformerTotalCapacity,
    solarHorizontalIrradiation: huixianSolarIrradiation,
    solarStorageMode: huixianSolarStorage,
    waterTargetPct: huixianWaterTarget,
    ...huixianMonitoringDefaults,
    ...huixianHeatingDefaults,
    ...(areaHeatBilling ? { heatRealizableSavingWan: huixianContractHeatingSaving } : {}),
    ...huixianTransformerDefaults,
    ...huixianTransformerLoadDefaults(values),
    ...(areaHeatBilling && (!values.heatPrice?.trim() || values.heatingEquivalentHeatPrice?.trim())
      ? { heatingEquivalentHeatPrice: huixianHeatDefault } : {}),
  };
}
