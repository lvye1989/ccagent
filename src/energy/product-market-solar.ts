const hangzhouEstimate = {
  label: "杭州滨江浦沿坚塔地块光伏工程交易文件及清单控制价",
  url: "https://zhejiang.jianyu360.cn/jybx/20261031_26103099214194.html",
};
const laibinAward = {
  label: "来宾市税务局节约型机关创建设备采购成交公告",
  url: "https://guangxi.chinatax.gov.cn/laibin/xxgk_15578/lbzfcg/202203/t20220328_363511.html",
};
const donghuaBudget = {
  label: "东华大学 4G 智能网关采购预算及技术参数",
  url: "https://ztb.dhu.edu.cn/2026/0922/c27265a380972/page.htm",
};

export const solarProductMarketReferences = {
  "EMC-P01": {
    price: "0.77",
    unit: "元/Wp",
    pricingBasis: "2025-10-20 滁州三污厂屋面光伏设备采购限价，含组件及配套支架供货，分项税额未单列。另参考 2026-10-30 杭州滨江组件含支架及安装清单 597.55 元/块 ÷ 650 Wp ≈ 0.92 元/Wp，税金另列。逆变器、并网柜及屋面加固另计。",
    quotes: [
      { label: "滁州市城投：屋面光伏组件及配套支架采购限价", url: "https://www.czctgczx.com/czsctgc/08304eb3-7769-4293-b48f-2ed991100967/b3c2702f-dea0-43e3-bf36-712e841f1391/%E6%8B%9B%E6%A0%87%E6%96%87%E4%BB%B6%E6%AD%A3%E6%96%87.pdf#page=48" },
      hangzhouEstimate,
    ],
    specs: [
      { label: "对应规格", value: "组件功率密度 ≥233 W/m²，2382 × 1134 × 30 mm，按直流侧峰值功率计价" },
      { label: "供货清单构成", value: "组件、配套屋面支架，安装作业按实际施工清单计取" },
      { label: "选型复核", value: "按实际组件尺寸、屋面承载、防水做法、固定方式及风雪荷载确认" },
    ],
  },
  "EMC-P02": {
    price: "0.92–1.00",
    unit: "元/Wp",
    pricingBasis: "材料组合估算：2026-10-09 中国能建 TOPCon 组件集采投标 0.69–0.77 元/Wp，另加 2025 年地面光伏固定支架参考 2.77 元/W × 8.3% ≈ 0.23 元/Wp。两来源税口径未分别披露，基础、安装、线缆和并网另计。",
    quotes: [
      { label: "索比光伏网：中国能建 2026 年度组件集采开标数据", url: "https://carbon.solarbe.com/article/50030081" },
      { label: "国际新能源网转载中国光伏行业协会：地面固定支架成本构成", url: "https://mnewenergy.in-en.com/html/newenergy-2454806.shtml" },
    ],
    specs: [
      { label: "对应组件", value: "N 型 TOPCon 框架采购类型，按实际组件铭牌 Wp 汇总" },
      { label: "地面支架", value: "常规固定式，结合热镀锌防腐、风雪荷载及场地地勘选择支架与基础" },
      { label: "估价范围", value: "组件加地面固定支架，土建、线缆以及逆变器按项目核定" },
    ],
  },
  "EMC-P03": {
    price: "5.31",
    unit: "元/Wp",
    pricingBasis: "2026-01-15 珠海兴业园区 7# 楼立面 BIPV 光伏玻璃采购成交 156205.80 元，以建设方公布的同项目 29.42 kWp 折算。该值是货物分项按建成容量折算的初估，公示未单列税费，骨架、安装、加固与用电接入另核。",
    quotes: [
      { label: "珠海兴业园区 7# 楼光伏玻璃采购成交公示", url: "https://m.yfbzb.com/winbid/detail/20260115_570722807.html" },
      { label: "水发兴业能源：7# 楼外立面 BIPV 改造和装机容量", url: "https://www.sfsyenergy.com/index.php/news/?aid=4962&tid=190" },
    ],
    specs: [
      { label: "对应案例", value: "外立面局部 BIPV 和遮阳改造，项目总直流峰值 29.42 kWp" },
      { label: "组件参数", value: "按目标立面明确玻璃规格、每块额定功率、透光率、边框和防火做法，按铭牌容量报价" },
      { label: "选型复核", value: "附加式外墙或建筑一体化、可用立面面积、遮挡、抗风、防水防火和连接节点" },
    ],
  },
  "EMC-P04": {
    price: "5400",
    unit: "元/台",
    pricingBasis: "2026-07-21 中国铁塔重庆框架招标标包 2 的 50 kW 设备不含税基准价 4778.76 元，按含税总价 43199.99 元 ÷ 8 台取约 5400 元/台。这是设备基准价，支架、安装与调试另计。",
    quotes: [{ label: "中国铁塔重庆分公司 2026 年逆变器集采分规格基准价", url: "https://ebid.chinatowercom.cn/zgtt/gggs/003001/20260721/b6738ccf-9231-4944-8c1e-57676076826d.html" }],
    specs: [
      { label: "对应规格", value: "50 kW 交流额定功率设备参考档，可按 30 kW、50 kW、100 kW 等设计容量重新计价" },
      { label: "设计匹配", value: "交流接入电压、直流组串电压及电流、MPPT 路数与输入范围、协议及防护等级" },
      { label: "案例质保", value: "整机至少 5 年，IGBT、电容等核心部件 10 年" },
    ],
  },
  "EMC-P05": {
    price: "3500",
    unit: "元/套",
    pricingBasis: "2026-10-30 杭州滨江交易文件第 03B013 项清单控制价，适用于 0.4 kV 防逆流装置，含逆流箱和基础制安，税金在汇总表另列。外置表计、互感器和调试工作量按实际设备清单核定。",
    quotes: [
      hangzhouEstimate,
      { label: "IRTM Solar 防逆流控制器典型构成及接口规格", url: "https://irtmsolar.com/zh/library/mon-export-limiter" },
    ],
    specs: [
      { label: "报价设备边界", value: "0.4 kV 防逆流装置、配套箱体及基础制安" },
      { label: "组网参考", value: "并网点三相计量、按回路选互感器，常见安装为 RS485 Modbus 或以太网接入逆变器" },
      { label: "现场联调", value: "记录限发响应、总量或分相限制、通讯中断后安全动作" },
    ],
  },
  "EMC-P06": {
    price: "6514.36–7514.36",
    unit: "元/台",
    pricingBasis: "2026-10-30 杭州滨江交易文件第 030404017008、030404017007 项控制价，30 kW 与 40 kW 并网柜含发电计量、防孤岛保护、电能质量在线监测及安装调试，税金在汇总表另列。",
    quotes: [hangzhouEstimate],
    specs: [
      { label: "对应规格", value: "30 kW 并网柜 6514.36 元/台，40 kW 并网柜 7514.36 元/台" },
      { label: "报价含主要元件", value: "发电计量表、防孤岛装置、多功能表、电能质量在线监测设备" },
      { label: "现场复核", value: "接入电压、柜体防护等级、断路器额定电流和开断能力、通讯方式及落地条件" },
    ],
  },
  "EMC-M01": {
    price: "40000–50000",
    unit: "元/套",
    pricingBasis: "2022-03-28 来宾市税务局单列定制能耗监测管理平台 40000 元/套，2021-07-05 苏州海关单列 EMS 之星软件平台 50000 元/项。均为成交分项，税额未单列，服务器、网关及仪表另计。",
    quotes: [laibinAward, { label: "苏州海关能耗监测软件平台成交明细", url: "https://czju.suzhou.gov.cn/zfcg/html/project/5f9ba30749664a41ba313ecde35d814b.shtml" }],
    specs: [
      { label: "对应配置", value: "基础分项能耗管理软件，浏览器访问、数据查询、用户权限、用能告警、报表和对比分析" },
      { label: "授权及边界", value: "核定接入对象、点位授权数量、数据周期和留存期限、部署方式、第三方接口及持续服务费" },
      { label: "采购内容", value: "平台软件 1 套，现场设备安装、接入与集成调试按实施范围另计" },
    ],
  },
  "EMC-M02": {
    price: "14080",
    unit: "元/套",
    pricingBasis: "2025-08-19 准格尔旗政府采购合同，VIPC-610SH 工业控制计算机 7500 元加 C6K UPS 6580 元，合计作为一主机加一 UPS 的参考。表内税额未单列，电池扩容和接入集成按需求另行核定。",
    quotes: [{ label: "准格尔旗干部人事档案室智能化建设政府采购合同第 3 页", url: "https://www.ccgp-neimenggu.gov.cn/ecms-econtract/contract/signing/2025/8/19/a57f8487a7be4c1e86ca7d8425ea19ee9aeea334340e424b8002d0bb1b6c170a.pdf#page=3" }],
    specs: [
      { label: "对应组合", value: "工业控制计算机 VIPC-610SH ×1、UPS C6K ×1，同批采购分项合计" },
      { label: "主机选型参数", value: "CPU、内存、存储、网络和串口、设备数量、协议转换以及断网缓存" },
      { label: "UPS 选型参数", value: "按负载功率、输出制式和要求的后备供电时间核定主机与电池组" },
    ],
  },
  "EMC-M03": {
    price: "2145–2950",
    unit: "元/台",
    pricingBasis: "2026-09-22 东华大学 4G 双路及四路网关采购预算单价分别为 2145 元和 2950 元，项目要求运输、安装、配套采集箱电源及平台对接，预算表税额未单列。",
    quotes: [donghuaBudget],
    specs: [
      { label: "对应规格", value: "4G 双路为 1 个 RJ45、2 个 RS485，四路为 2 个 RJ45、4 个 RS485" },
      { label: "供电与网络", value: "95–250 V AC/DC（允许偏差 ±10%）或 12–36 V DC，支持 4G" },
      { label: "现场条件", value: "核对串口协议、网关带载点位、既有平台兼容性、4G 覆盖与断点续传能力" },
    ],
  },
  "EMC-M04": {
    price: "1260",
    unit: "元/套",
    pricingBasis: "2026-10-20 上海外国语大学能源管理系统项目中标分项，ADL400 智能表 900 元/只加 AKH-0.66 开启式电流互感器 120 元/只 × 3，只按一表三互感器试算。公告税额未单列，柜体、接线和平台集成另计。",
    quotes: [
      { label: "中国政府采购网：上海外国语大学能源管理系统一期中标分项", url: "https://www.ccgp.gov.cn/cggg/zygg/zbgg/202610/t20261020_27529157.htm" },
      donghuaBudget,
    ],
    specs: [
      { label: "对应组合", value: "导轨式智能三相电表 ADL400 ×1，开启式电流互感器 AKH-0.66 ×3" },
      { label: "接入参考", value: "35 mm DIN 导轨、RS485 Modbus-RTU；实际表型按配电额定电流和直入式或互感器式计量核定" },
      { label: "现场复核", value: "核定一次电流、变比、互感器开闭口方式、准确度等级和现有箱体尺寸" },
    ],
  },
};
