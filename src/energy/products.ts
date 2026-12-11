import { heatingProductMarketReferences } from "./product-market-heating.js";
import { lightingTransformerMarketReferences } from "./product-market-lighting-transformer.js";
import { solarProductMarketReferences } from "./product-market-solar.js";
import { waterProductMarketReferences } from "./product-market-water.js";
import type { EnergyProduct, EnergyProductCategory, EnergyProductPriceReference } from "./types.js";

const marketReferences: Partial<Record<string, EnergyProductPriceReference & { specs: EnergyProduct["parameters"] }>> = {
  ...lightingTransformerMarketReferences, ...waterProductMarketReferences, ...solarProductMarketReferences, ...heatingProductMarketReferences,
};

// Type-level specifications from the lighting retrofit schedule in 总技术方案.docx, 表3-1.
// The images illustrate generic fixtures. The quoted prices are source estimates.
const fixtures: { id: string; type: string; original: number; target: number; price: number; usage: string }[] = [
  { id: "EMC-L01", type: "600 × 600 mm LED 平板灯", original: 60, target: 30, price: 180, usage: "采用 600 × 600 mm 吊顶格栅的办公室和会议室，复用合格开孔和线路。" },
  { id: "EMC-L02", type: "1.2 m LED 灯管", original: 30, target: 15, price: 28, usage: "设有 1.2 m 直管灯的办公室及公共区域。复核灯座、接线方式和配光后原位替换。" },
  { id: "EMC-L03", type: "600 × 300 mm LED 平板灯", original: 30, target: 18, price: 120, usage: "采用 600 × 300 mm 开孔的走廊和小型办公区。" },
  { id: "EMC-L04", type: "600 × 800 mm LED 吸顶灯", original: 75, target: 36, price: 180, usage: "已有同规格明装灯位的办公室和会议室，复核安装承载、照度及眩光。" },
  { id: "EMC-L05", type: "普通 LED 吸顶灯", original: 24, target: 15, price: 60, usage: "走廊、楼梯前室及一般辅助用房，按现场条件核对防护等级和照度。" },
];

function catalogImage(id: string): string {
  return `/energy/product-${id.toLowerCase()}.jpg`;
}

export const originalLightingProducts: EnergyProduct[] = fixtures.map(({ id, type, original, target, price, usage }) => ({
  id, type, image: catalogImage(id), usage, category: "lighting", referenceOnly: true,
  parameters: [
    { label: "参考原功率", value: `${original} W` },
    { label: "拟选功率", value: `${target} W` },
    { label: "报告参考单价", value: `${price} 元/件（含税）` },
  ],
  source: "《总技术方案》表3-1 照明节能改造配置 · 图片为类型示意",
}));

function reference(category: EnergyProductCategory, id: string, type: string, usage: string,
  specifications: Record<string, string>, source: string): EnergyProduct {
  return {
    id, type, category, referenceOnly: true, image: catalogImage(id), usage, source,
    parameters: Object.entries(specifications).map(([label, value]) => ({ label, value })),
  };
}

const waterSource = "合同能源管理节水改造投资比选";
const flushingValveStandard = "GB 28379-2022 https://openstd.samr.gov.cn/bzgk/std/nd?no=1921";
const toiletStandard = "GB 25502-2024 https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno=7C70C7431652B855174583F1C5536D03";
const faucetStandard = "GB 25501-2019 https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno=0B6F7A388693FB78DBF34C03E12C492D";
const rainSource = "合同能源管理第3.3节及雨水回用测算";
const rainStandard = "GB 50400-2016 第7章 https://ebook.chinabuilding.com.cn/zbooklib/book/detail/show?SiteID=1&bookID=61622";
const solarSource = "合同能源管理第3.2节分布式光伏";
const monitorSource = "合同能源管理第3.4节及能源监测平台工程量清单";
const heatSource = "《总技术方案》第3.5节供暖气候补偿配置";
const transformerStandard = "GB 20052-2024 https://std.samr.gov.cn/gb/search/gbDetailed?id=174881CA8A3A51C6E06397BE0A0A0EBB";

export const retrofitReferenceProducts = [
  reference("water-saving", "EMC-W01", "节水型便器冲洗阀",
    "现有便器本体可保留且进水接口、供水压力与冲洗能力适配时，可比选单独更换冲洗阀。",
    { "现场核对": "进水口径、动压范围、便器配套要求、单次冲洗量和故障保护",
      "辉县项目试算": "原 6 L/次，拟 5 L/次，500 元/件为概算参数", "采购核对": "适用时查验 GB 28379-2022 水效资料" },
    `${waterSource}辉县示例 · ${flushingValveStandard}`),
  reference("water-saving", "EMC-W02", "节水坐便器或成套蹲便器",
    "本体漏损或冲洗阀与原便器不兼容时，可比选成套更换。",
    { "现场核对": "蹲便或坐便、排水方式、坑距、冲洗量、接口、无障碍要求及安装空间",
      "节水测算": "用实测原用水量与拟购器具适用的冲洗档位核算", "采购核对": "坐便器查验 GB 25502-2024 水效资料" },
    `${waterSource}器具替换口径 · ${toiletStandard}`),
  reference("water-saving", "EMC-W03", "水嘴限流器及节水水嘴",
    "现有水嘴可复用时比选起泡器或恒流限流件，接口或使用工况不适配时比选更换水嘴。",
    { "现场核对": "内外螺纹、供水动压、实测流量、可拆卸清洗与冲洗要求",
      "辉县项目试算": "原 6 L/min，拟 4 L/min，50 元/件为限流件概算参数",
      "采购核对": "选用成套水嘴时核对 GB 25501-2019 的适用性和水效资料" },
    `${waterSource}辉县示例 · ${faucetStandard}`),
  reference("water-saving", "EMC-W04", "给水管网声学检漏设备",
    "用于定位暗漏。结合分区水表和夜间最小流量确认有持续漏损后，再安排检漏与维修。",
    { "候选设备": "听漏仪、漏水相关仪或噪声记录仪", "现场核对": "管材、管径、可接近测点、背景噪声及定位条件",
      "费用口径": "检测服务按区域询价，维修数量及单价按查漏结果另计" },
    waterSource),
  reference("water-saving", "EMC-W05", "匹配原管的给水抢修接头与换管配件",
    "用于已定位漏点的修复，按故障原因在接头修复、局部换管与阀门更换之间选择。",
    { "现场核对": "原管材、直径、压力等级、连接方式和开挖恢复条件",
      "节水测算": "以修复前后同边界测得的漏量差核算" }, waterSource),

  reference("rainwater", "EMC-R01", "小型地上雨水收集桶",
    "适用于分散接入落水管的屋面雨水回用，按汇水面积、季节、储水空间与用水去向选配。",
    { "项目试算有效容积": "1 m³/桶，仅为辉县工具示例",
      "现场核对": "溢流排水、过滤、排空检修、固定和现场防冻条件" }, `${rainSource}辉县示例 · ${rainStandard}`),
  reference("rainwater", "EMC-R02", "集中式雨水蓄水罐或蓄水池",
    "适用于多栋联网集中回用。由调蓄容积计算及日用水需求决定规模。",
    { "现场核对": "有效容积、检修空间、承载、抗浮条件、溢流及排泥",
      "选型参数": "地上组装罐或地埋蓄水池，容积按项目设计" }, `${rainSource} · ${rainStandard}`),
  reference("rainwater", "EMC-R03", "雨水格栅过滤及初期弃流装置",
    "用于雨水落水管或汇水总管的预处理，按来水水质、峰值流量和维护要求选型。",
    { "现场核对": "接入管径、过滤精度、设计流量、弃流容积、清洗及排水路径",
      "搭配设备": "按回用途径核对是否需要后续过滤或消毒" }, `${rainSource} · ${rainStandard}`),
  reference("rainwater", "EMC-R04", "雨水回用供水泵及液位控制",
    "按回用给水管网的工况选择泵组，适用于集中绿化灌溉、保洁等经项目确认的回用场景。",
    { "现场核对": "设计流量、扬程、电机输入功率、液位控制和水泵可维护性",
      "测算输入": "采用泵每日供水能力和实测运行用电" }, `${rainSource} · ${rainStandard}`),
  reference("rainwater", "EMC-R05", "雨水回用计量表及监测点",
    "设置在经确认的回用计量边界，用于验证有效回用量和可替代自来水需求。",
    { "现场核对": "表计口径、流量范围、数据接口、防护和安装条件" }, rainSource),

  reference("solar-pv", "EMC-P01", "屋顶铺设光伏组件与屋面支架",
    "办公楼屋面按结构、消防和检修要求比选屋面固定方案，分栋核对荷载和电气接入。",
    { "辉县屋面组件参考": "550 Wp/块，实际取组件铭牌",
      "现场核对": "屋面防水、构件承载、朝向、遮挡、风雪条件和支架传力路径",
      "投资口径": "容量与屋顶综合单价分别填报" }, solarSource),
  reference("solar-pv", "EMC-P02", "地面铺设光伏组件与固定支架",
    "适用于具备可利用空地的院区，先确认场地边界、阴影和接入距离。",
    { "现场核对": "基础及地勘条件、组件排间距、通道、排水和线缆路由",
      "投资口径": "容量与地面综合单价分别填报，按项目明确基础及线路费用" }, solarSource),
  reference("solar-pv", "EMC-P03", "建筑墙面铺设光伏组件及立面支撑",
    "用于外墙、立面或幕墙光伏比选，按建筑条件比较附加式安装与建筑一体化方案。",
    { "现场核对": "立面朝向、遮挡、围护构造、连接节点、防水与防火条件",
      "投资口径": "墙面综合单价须按专项报价核定" }, solarSource),
  reference("solar-pv", "EMC-P04", "并网组串式逆变器",
    "屋顶、地面及建筑墙面方案均可按组串和接入条件比选。",
    { "主要参数": "交流额定功率、MPPT 输入范围和路数、组串电压电流、通讯和防护等级",
      "现场核对": "保护配置、容配比、接入点和计量要求" }, solarSource),
  reference("solar-pv", "EMC-P05", "防逆流计量与控制设备",
    "适用于明确采用自发自用、不上网的项目，需核对逆变器和接入点的控制方案。",
    { "主要参数": "计量表接口、控制器与逆变器兼容性、跨接入点联动和响应要求",
      "现场核对": "计量位置、反向功率调节及投运联调报告" }, solarSource),
  reference("solar-pv", "EMC-P06", "光伏并网配电箱及监测装置",
    "适用于接入点低压并网及运行监测，按电气设计清单配置。",
    { "主要参数": "额定容量、开断能力、配套保护、计量、通讯和布线条件" }, solarSource),

  reference("monitoring", "EMC-M01", "能源监测管理软件",
    "汇总电、水、热、气能耗数据，按总表、分项和设备层级管理。",
    { "选型参数": "接入点数、通信协议、历史数据保存、数据导出、用户权限和软件授权范围" }, monitorSource),
  reference("monitoring", "EMC-M02", "边缘主机及 UPS",
    "现场采集汇聚与短时供电保障，按点位规模和运行条件配置。",
    { "选型参数": "终端数量、缓存容量、端口、负荷功率和 UPS 设计后备时间" }, monitorSource),
  reference("monitoring", "EMC-M03", "多协议能耗采集网关",
    "接入现有及新增的远传表计，按仪表协议与管辖点位划分分组。",
    { "选型参数": "仪表协议、串口数量、上行网络、接入容量、断网缓存和适配范围" }, monitorSource),
  reference("monitoring", "EMC-M04", "远传电能表及配套电流互感器",
    "用于总表、分区或照明回路电计量补点。",
    { "现场核对": "单相或三相、直连或互感器式、变比、准确度、箱内位置和通讯协议" }, monitorSource),
  reference("monitoring", "EMC-M05", "带远传接口的用水计量表",
    "用于楼栋和用水设备自来水水表补点，区分现有表读数接入和整表更换。",
    { "现场核对": "管径、量程、压力、安装条件、协议和计量范围" }, monitorSource),
  reference("monitoring", "EMC-M06", "供热支路远传热量表",
    "用于楼栋、支路或换热站分项热量计量，与现有监测点位兼容。",
    { "现场核对": "供回水测点、流量范围、管径、通讯协议和与供暖控制系统的接入边界" }, monitorSource),
  reference("monitoring", "EMC-M07", "燃气远传计量接入接口",
    "按现有燃气总表或分表的许可接口接入数据，按项目适用情况配置。",
    { "现场核对": "供气单位授权、计量边界、原表接口、通讯方式和安装环境" }, monitorSource),
  reference("monitoring", "EMC-M08", "仪表通信线缆及配套设施",
    "用于采集网关、表计及机房之间的布线。",
    { "选型参数": "协议介质、长度、敷设环境、桥架与施工清单" }, monitorSource),

  reference("heating", "EMC-H01", "供暖气候补偿主控柜",
    "按室外温度和代表性室温联动供暖设备，匹配既有换热站控制系统。",
    { "选型参数": "控制策略、点位和接口数量、阀门接口、运行记录、故障回退",
      "辉县项目初设": "1 套" }, heatSource),
  reference("heating", "EMC-H02", "供暖电动调节阀及执行器",
    "用于换热站或支路流量调节，按控制逻辑及安装位置选型。",
    { "选型参数": "连接尺寸、介质条件、流量系数、压差、阀权度、执行器和控制信号",
      "辉县项目初设": "2 套" }, heatSource),
  reference("heating", "EMC-H03", "供暖超声波热量表",
    "用于建立改造前后同边界热量基线及投运后的热量核验。",
    { "选型参数": "设计流量、管径、压力温度、成对温度探头、计量及通讯要求",
      "辉县项目初设": "2 套" }, heatSource),
  reference("heating", "EMC-H04", "室外温度传感器",
    "用于气候补偿的室外气温输入，按现场有代表性的测点位置配置。",
    { "选型参数": "测量范围、精度、防护、信号方式与电缆路径",
      "辉县项目初设": "1 套" }, heatSource),
  reference("heating", "EMC-H05", "室内及供回水温度测点",
    "采集代表房间室温和供回水温度，用于控制整定及节热核验。",
    { "选型参数": "室温和水温探头分别选型，核对安装位置、量程、精度和通讯",
      "辉县项目初设": "室内 12 个，供回水 4 个" }, heatSource),
  reference("heating", "EMC-H06", "供暖压力测点",
    "供暖支路的供回水压力测量，选型与控制回路及现场支路相匹配。",
    { "选型参数": "压力范围、温度和压力等级、安装接口、精度和信号",
      "辉县项目初设": "4 个压力测点" }, heatSource),
  reference("heating", "EMC-H07", "供暖控制线缆及支路平衡调试配套",
    "用于设备安装、控制接线、支路整定、调试及交付培训。",
    { "工程核对": "控制回路布线、局部保温、竣工测点表、分栋调试范围及记录",
      "辉县项目初设": "控制线约 600 m，纳入 11 栋支路调试" }, heatSource),

  reference("transformer", "EMC-T01", "S20-M-100/10 型油浸配电变压器（辉县参考）",
    "辉县原 S9-100/10-0.4 的同容量更换候选，按拟更换单台的铭牌、电价及计量边界核验效益。",
    { "审计参考": "100 kVA，拟选空载损耗 135 W、额定负载损耗 1,265 W",
      "选型核对": "供货试验报告、实际损耗、容量、联结组及安装条件",
      "投资口径": "单独填入项目核定总额" }, `《能源审计报告》表7-5及《总技术方案》第3.6节 · ${transformerStandard}`),
  reference("transformer", "EMC-T02", "高能效油浸式配电变压器",
    "既有油浸式配电设备更新时，核对设备位置和接入条件，再比选同容量或经负荷论证的容量。",
    { "选型参数": "容量、高低压额定电压、联结组、阻抗、空载负载损耗和试验条件",
      "投资口径": "单独填入项目核定总额" }, `合同能源管理第3.6节 · ${transformerStandard}`),
  reference("transformer", "EMC-T03", "高能效干式配电变压器",
    "用于需比较干式设备的机房或楼内配电条件，按荷载和安装空间进行比选。",
    { "选型参数": "容量、电压、联结组、阻抗、冷却、防护、噪声、空载和负载损耗",
      "投资口径": "单独填入项目核定总额" }, `合同能源管理第3.6节 · ${transformerStandard}`),
];

export const energyProducts: EnergyProduct[] = [...originalLightingProducts, ...retrofitReferenceProducts].map(product => {
  const reference = marketReferences[product.id];
  if (!reference) return product;
  const { specs, ...marketReference } = reference;
  const labels = new Set(product.parameters.map(({ label }) => label));
  return { ...product, marketReference, parameters: [...product.parameters, ...specs.filter(({ label }) => !labels.has(label))] };
});
