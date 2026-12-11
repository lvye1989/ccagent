const waterUtility = {
  label: "广州花都自来水公司 2025—2026 年远传水表招标第 3 项",
  url: "https://www.gzsun.com.cn/cgdt/001001/001001001/20250415/1441938f-3d3e-4608-913d-8c6b04a82fe3.html",
};
const heatingStation = {
  label: "渑池县 2025 年城区供暖改造招标文件第 24 页",
  url: "https://sanmenxia.zfcg.henan.gov.cn/cmsweb81e27e/nas/webfile2024/sanmenxia/rootfiles/2025/09/23/bf338095b127412493cb2a877a2d2422.pdf#page=26",
};
const heatingControls = {
  label: "中央音乐学院供暖分时分区系统维保设备单价清单",
  url: "https://www.ccom.edu.cn/info/6251/71591.htm",
};
const heatMeter = {
  label: "北京建设工程造价协会 2026 年 4 月信息价 24130003-6",
  url: "https://bcebca.org.cn/HelpUpFile/20260423/%E5%8D%8F%E4%BC%9A%E4%BF%A1%E6%81%AF%E4%BB%B7%EF%BC%882026%E5%B9%B44%E6%9C%88%EF%BC%89.pdf#page=117",
};
const heatMeterOptions = {
  label: "新天科技大口径超声波热量表 DN50 参数示例",
  url: "https://www.suntront.com/iheating/page/BulkUltrasonicHeatMeter1.html",
};

export const heatingProductMarketReferences = {
  "EMC-M05": {
    price: "240.35", unit: "元/个",
    pricingBasis: "广州花都 2025 年 4 月招标的 DN25 NB 无线远传水表附止回铜管件，共 2,000 个的综合单价最高限价。该项未列安装费，税额未单列。小批补点、现有平台对接及施工按实际询价。",
    quotes: [waterUtility],
    specs: [
      { label: "参考口径", value: "DN25，含止回铜管件" },
      { label: "参考传输方式", value: "NB 无线远传。有线场景可另比光电直读方案" },
      { label: "选型资料", value: "核对量程、供水压力、型式批准及通信接入证明" },
    ],
  },
  "EMC-M06": {
    price: "1482.56", unit: "元/块",
    pricingBasis: "北京协会 2026 年 4 月 DN50 超声波热量表含税材料信息价，未包含仪表安装和系统接入费用，所需远传模块按型号核价。与供暖超声波热量表属于同一计量点时只计一次。",
    quotes: [heatMeter, heatMeterOptions],
    specs: [
      { label: "参考口径", value: "DN50，供热用超声波表" },
      { label: "表具规格示例", value: "常用流量 15 m³/h，最大流量 30 m³/h，准确度 2 级，最大允许工作压力 1.6 MPa" },
      { label: "通信选配", value: "按现有平台选 RS485、M-Bus 或 NB-IoT，核对是否含通信模块" },
    ],
  },
  "EMC-M07": {
    price: "350", unit: "元/只",
    pricingBasis: "2023 年 4 月维君瑞 WJ63-485 通用脉冲计数采集模块公开标价，税额未单列。仅供已有授权脉冲输出时的非危险区接口硬件初估。燃气表整表、防爆或本安配套、布线及平台对接单独核价。",
    quotes: [
      { label: "维君瑞 WJ63-485 脉冲计数采集模块标价", url: "https://shenzhen.11467.com/info/6900911.htm" },
    ],
    specs: [
      { label: "接口示例", value: "脉冲计数转 RS485，Modbus RTU 或 ASCII，输入输出隔离" },
      { label: "接入条件", value: "取得供气单位许可，核对原表脉冲当量、电平、协议和安装区域" },
    ],
  },
  "EMC-M08": {
    price: "2.65–6", unit: "元/米",
    pricingBasis: "2025 年 10 月河南采购报价明细 RVSP 2×1.0 为 2.65 元/米，2024 年 6 月南阳采购分项 RVSP 2×1 为 6 元/米，分项税额未单列。仅参考电缆材料。桥架、管件和敷设施工按工程量计入。",
    quotes: [
      { label: "河南 2025 年 10 月通信用 RVSP 2×1.0 分项报价第 25 项", url: "https://puyang.zfcg.henan.gov.cn/cmsweb81e27e/henan/rootfiles/2025/10/13/c290dd3ef20f45baafd8c3ed8b205102.pdf#page=17" },
      { label: "南阳 2024 年物联网通讯线缆分项报价 2.1.14", url: "https://zfcg.henan.gov.cn/cmsweb81e27e/nanyang/rootfiles/2024/06/04/f2db9f58fd564da1a5cd488c3b3733f0.pdf#page=65" },
    ],
    specs: [
      { label: "参考规格", value: "RVSP 2×1.0 mm² 屏蔽双绞通信电缆" },
      { label: "选型资料", value: "按总线协议核对传输距离、阻燃要求、敷设环境及配套桥架" },
    ],
  },
  "EMC-H01": {
    price: "15000–32500", unit: "元/套",
    pricingBasis: "中央音乐学院 2021 年分时分温控制柜清单参考单价 15,000 元，税额未单列。渑池 2025 年热力站 PLC 数据传输柜含设备、平台上传调试的含税分项限价为 32,500 元。根据柜内配置及软件、调试边界比选。",
    quotes: [heatingControls, heatingStation],
    specs: [
      { label: "柜型参考", value: "ACME-FSFW-C201 分时分温控制柜或同类热力站 PLC 柜" },
      { label: "功能配置", value: "水泵和电动调节阀控制，温度、压力、热量及电量采集，预留变频与平台接口" },
      { label: "工程量核对", value: "分开列柜内硬件、控制逻辑、数据上传调试和控制线安装" },
    ],
  },
  "EMC-H02": {
    price: "1776–5200", unit: "元/台",
    pricingBasis: "陕西省建设工程造价服务中心 2025 年 9 月 DN50 VB3200-16T 电动调节阀材料信息价 1,776 元，中央音乐学院 2021 年供暖 DN50 电动调节阀设备清单参考 5,200 元，两处未单列税额。按报价核对执行器配置与安装边界。",
    quotes: [
      { label: "陕西工程造价信息 2025 年 9 月 VB3200-16T DN50", url: "https://js.shaanxi.gov.cn/sy/yw/zjglfw/zjxx/202509/P020251125693950790524.pdf#page=111" },
      heatingControls,
    ],
    specs: [
      { label: "参考阀型和口径", value: "DN50 电动调节阀，VB3200-16T 为信息价样本" },
      { label: "执行器参数", value: "核对阀体及执行器成套供货，按控制柜选择供电、控制信号及故障位置" },
      { label: "水力参数", value: "按实际流量、介质、工作压差和阀权度核定 Kv 及连接形式" },
    ],
  },
  "EMC-H03": {
    price: "1482.56", unit: "元/块",
    pricingBasis: "北京协会 2026 年 4 月 DN50 超声波热量表含税材料信息价。安装、附加通信模块、系统接入和检定费用按实际询价。若已在监测清单列入同一计量点，不重复计价。",
    quotes: [heatMeter, heatMeterOptions],
    specs: [
      { label: "常用型号配置", value: "DN50 管段式超声波热量表，配对温度探头" },
      { label: "表具规格示例", value: "常用流量 15 m³/h，最大 30 m³/h，准确度 2 级，最大允许工作压力 1.6 MPa" },
      { label: "计量核对", value: "复核供回水测点、直管段、选型流量和检定要求" },
    ],
  },
  "EMC-H04": {
    price: "400–500", unit: "元/只",
    pricingBasis: "中央音乐学院 2021 年公开设备清单 4–20 mA 室外温度传感器为 400 元。上海泽火 ATF 室外探头网页在 2026 年 12 月 12 日查见 500 元标价。两种输出配置不同，税额及安装费用未单列。",
    quotes: [heatingControls,
      { label: "上海泽火 ATF 室外温度传感器报价及技术参数", url: "https://m.instrument.com.cn/netshow/SH104827/C455511.html" },
    ],
    specs: [
      { label: "信号选型", value: "按 PLC 输入选 4–20 mA 变送型或 Pt100 等电阻探头" },
      { label: "室外探头示例", value: "ATF 标称 −50 至 +90℃，外壳 IP65。该参数随实际型号复核" },
    ],
  },
  "EMC-H05": {
    price: "225–380", unit: "元/点",
    pricingBasis: "呼和浩特市室温采集项目 2024 年项目编号对应成交明细中 NB 室温采集器 225 元/台，税额未单列。渑池 2025 年供回水温度变送器含税分项限价 380 元/只。各测点按设备类型分别套价，区间为两种报价样本。",
    quotes: [
      { label: "呼和浩特室温采集与安防视频监控政府采购成交明细", url: "https://www.ccgp-neimenggu.gov.cn/gpx-bid-file/ZF_JGBM_000001/150101/2024/12/9/402881e292d833dc0193a9808ccc50b1/gpx-bidconfirm/402881cc93bfddc50194259c41381162.pdf?accessCode=393a8f28d58852f179dba3859a9d6841#page=1" },
      heatingStation,
    ],
    specs: [
      { label: "室内测点", value: "HTSW-K-Ⅳ-NB-LCD 开关型或 HTSW-C-Ⅳ-NB-LCD 插座型示例" },
      { label: "供回水测点", value: "0–150℃、LCD、4–20 mA、G1/2 接口的管道温度变送器示例" },
      { label: "计价方式", value: "一个独立测点计一台或一只，室温、供水、回水分列核价" },
    ],
  },
  "EMC-H06": {
    price: "400", unit: "元/点",
    pricingBasis: "渑池 2025 年 8 月供暖改造招标中的 1.6 MPa 压力变送器含税分项限价。控制线、仪表焊接安装在该项目的安装分项另列。",
    quotes: [heatingStation],
    specs: [
      { label: "参考压力规格", value: "1.6 MPa 规格，量程按现场正常工作压力选定" },
      { label: "信号和接口", value: "LCD 显示，4–20 mA 输出，G1/2 接口" },
      { label: "测点配置", value: "按供水和回水点位分别计量，复核需要的隔离阀及引压件" },
    ],
  },
  "EMC-H07": {
    price: "4800", unit: "元/站",
    pricingBasis: "渑池 2025 年 8 月热力站安装分项含税限价 4,800 元/站，包含控制线、桥架布接线和仪表焊接安装。水力平衡调试另按规模计，北京造价 2025 年 4 月公共建筑采暖调试费用指标可参考 1.1–2.2 元/㎡，计税方式按项目核对。已包干的工作避免重复计入。",
    quotes: [heatingStation,
      { label: "北京工程造价信息 2025 年 4 月公共建筑采暖工程系统调试费", url: "https://bcebca.org.cn/HelpUpFile/20250423/2025%E5%B9%B404%E6%9C%88%E5%8C%97%E4%BA%AC%E5%B7%A5%E7%A8%8B%E9%80%A0%E4%BB%B7%E4%BF%A1%E6%81%AF.pdf#page=122" },
    ],
    specs: [
      { label: "布线样本范围", value: "100×50 控制线用桥架，变送器、电调阀、热量表及 PLC 至变频柜的线缆与接线" },
      { label: "调试工程量", value: "另行核定支路数量或供暖面积，按项目合同确认水力平衡、整定和验收范围" },
    ],
  },
};
