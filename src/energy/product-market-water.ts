const spongeCitySample = "https://www.zjtcn.cn/jianshi/jskx4644329.html";

export const waterProductMarketReferences = {
  "EMC-W01": {
    price: "79.10—175.15",
    unit: "元/件",
    pricingBasis: "北京造价协会2025年8月厂家含税参考信息价，第51、52及56—60项。适用于普通手按、脚踏和同类冲洗阀本体，拆装、接管和辅材另核。",
    quotes: [{ label: "北京造价协会2025年8月厂家参考价·卫生洁具", url: "https://www.bcebca.org.cn/ShowMaterialPrice.aspx?id=14537#page=116" }],
    specs: [
      { label: "市场样本型号", value: "WZ-D003为手按式79.10元，WZ-D005为脚踏式84.75元，WZ-S216为175.15元" },
      { label: "冲水与通径", value: "项目暂按5 L/次比选。按原便器进水接口、供水动压和安装方式核定，核验水效标识" },
    ],
  },
  "EMC-W02": {
    price: "840.27—1360",
    unit: "元/组",
    pricingBasis: "璧山2022年公共场所节水工程蹲便器含自动冲洗水箱及安装，招标控制价分项840.27元/组，税金另计。宝鸡2024年第4期节水坐便器AD1008-1材料价1360元/个，税费未明，另核安装。",
    quotes: [
      { label: "璧山区健龙镇厕所节水工程·蹲便器控制价", url: "https://www.bishan.gov.cn/zwgk_241/gsgg/lxgc/202211/W020221101608592911204.pdf#page=29" },
      { label: "宝鸡建筑动态与材料信息2024年第4期·节水坐便器", url: "https://zjj.baoji.gov.cn/col1025/col1078/202412/P020241228807811775779.pdf#page=70" },
    ],
    specs: [
      { label: "采购配置", value: "坐便选陶瓷或适用材质成套器具，蹲便选陶瓷蹲便盆加兼容的自动冲洗水箱" },
      { label: "安装选型", value: "量取排水方向、坑距及供水接口。按现行水效标准核验证书和冲水档位" },
    ],
  },
  "EMC-W03": {
    price: "185.50—418",
    unit: "元/件",
    pricingBasis: "璧山2022年公厕节水型龙头含安装分项185.50元/个，税金另计。临夏县2024年11月采购带标称流量的恒流装置418元/件，公告未单列税费。普通起泡器价格见参数栏。",
    quotes: [
      { label: "璧山区健龙镇节水工程·节水型龙头控制价", url: "https://www.bishan.gov.cn/zwgk_241/gsgg/lxgc/202211/W020221101608592911204.pdf#page=29" },
      { label: "临夏县水务局2024年采购中标公告·节水改造装置", url: "https://wrkj-tradeform-test.oss.aliyuncs.com/TP_AttachmentTest/linxia/2024-11/e5851adc-3d3f-4cbd-bc1d-826c350f5c08.pdf#page=3" },
      { label: "京东消费决策中心·M24普通起泡器参考价", url: "https://dir.jd.com/guide/jd-geo-guide-qi-pao-guo-lv-qi-v1" },
    ],
    specs: [
      { label: "恒流装置样本", value: "1.8—3.0 L/min，动压0.08—1.0 MPa，按原水嘴实测流量与动压比选" },
      { label: "常见样本接口", value: "M24×1外螺纹、M20×1内螺纹、G1/2内螺纹或M28×1外螺纹，核对是否需要转接头" },
      { label: "普通起泡器参考价", value: "截至2026年12月查询，普通M24零售参考8—14.63元/件，税费口径未明，无恒流承诺。用于节水测算时需另核改造前后实测流量" },
    ],
  },
  "EMC-W04": {
    price: "61800",
    unit: "元/套",
    pricingBasis: "绍兴市上虞区供水有限公司2026年10月竞价成交公告，LDR-20C听漏仪2套成交123600元，公告单列单价61800元/套，税费未单列。现场检漏服务、定位仪或相关仪单独询价。",
    quotes: [
      { label: "绍兴市上虞区供水有限公司·2026年10月听漏仪成交", url: "https://www.yfbzb.com/winbid/detail/20261023_641127039.html" },
      { label: "富士设备类别和中国市场样本型号", url: "https://www.fujitecom.com/products/wld.html" },
      { label: "捷通智创·LDR-20C设备参数", url: "https://www.quickdetection.com/listn/products/id/2/cate_id/30/n_id/664" },
    ],
    specs: [
      { label: "成交型号和配置", value: "LDR-20C地面声学听漏设备，按项目核对主机、拾音器与耳机配置" },
      { label: "滤波参考", value: "供应商样本55种滤波组合，现场按管材、管径、噪声与测点条件核对" },
    ],
  },
  "EMC-W05": {
    price: "43.85—69",
    unit: "元/个",
    pricingBasis: "金溪润泉2026年12月抢修器货物询比控制价第37—39项，DN100钢板抢修节按轴向长度100、200、300 mm分别43.85、48、69元/个，含税货物限价，安装及换管另核。",
    quotes: [{ label: "江西省金溪润泉供水有限公司·抢修器公开询比控制价", url: "https://www.arrbid.com/biddetail/2026-147C8B444197405CAEFDB492039E3A52.html" }],
    specs: [
      { label: "价格对应规格", value: "DN100×100/200/300 mm钢板抢修节，按漏点范围与原管实际外径选型" },
      { label: "产品核验", value: "管材、压力等级、密封件与防腐要求按项目确认。哈夫节、承插接口与其他材质配件单独询价" },
    ],
  },
  "EMC-R01": {
    price: "350—400",
    unit: "元/件",
    pricingBasis: "信诚塑业2024年10月1000 L地上聚乙烯桶公开挂牌价350元/件、建议零售价400元/件，税费未明。按桶体概算，进水分流、过滤、溢流、防冻、基础纳入项目另核。",
    quotes: [{ label: "信诚塑业·1000 L储水桶公开挂牌", url: "https://www.21food.cn/productshow/4021387.html" }],
    specs: [
      { label: "公称容积、材质", value: "1000 L，无缝滚塑LLDPE，可按落水管位置核定有效容积与进出水孔位" },
      { label: "样本外形", value: "外径1030 mm，总高1310 mm。确定安装空间时另留顶盖检修和溢流排放位置" },
    ],
  },
  "EMC-R02": {
    price: "2200—2600",
    unit: "元/个",
    pricingBasis: "地上5 m³ PE罐体公开供应商报价按订购量计。谦源2023年9月一至三件2200元/个，赛普2025年9月两件起2600元/个，挂牌税费未明。地埋蓄水池须另核抗浮、承载及土建费用。",
    quotes: [
      { label: "谦源·5 m³地上PE罐体挂牌", url: "https://www.21food.cn/productshow/6859177.html" },
      { label: "赛普·PT-5000地上PE水箱挂牌", url: "https://www.21food.cn/productshow/8564801.html" },
      { label: "造价通·地埋PP模块蓄水池设备报价样表", url: spongeCitySample },
    ],
    specs: [
      { label: "容量与类型", value: "地上公称5 m³，滚塑聚乙烯、立式圆筒罐。按设计调蓄量及空余容量核定有效容积" },
      { label: "外形参考", value: "赛普PT-5000约1810×2370 mm。开孔、罐体遮光、基础承载与检修设计按项目确认" },
      { label: "地埋模块备选参考", value: "造价通2026年11月更新的工程样表，141 m³规格PP模块池设备价560元/m³含土工布、土工膜。开挖、回填、抗浮、安装与税另核" },
    ],
  },
  "EMC-R03": {
    price: "2000—7800",
    unit: "元/套",
    pricingBasis: "造价通海绵城市公开工程样表，页面更新于2026年11月，样表原报价日期未列。小规格分体截污1000元和弃流1000元合计2000元，1200×1500 mm一体装置7800元。单列设备材料费，安装与税费另核。",
    quotes: [{ label: "造价通·海绵城市截污及初期弃流分项报价样表", url: spongeCitySample }],
    specs: [
      { label: "分体与一体样本", value: "分体样表截污和弃流设备均为Φ630×300 mm，另一档为1200×1500 mm截污弃流一体设备" },
      { label: "关键选型参数", value: "汇水面积、设计流量、进出水管径、挂篮或格栅、有效弃流容积与清掏空间" },
    ],
  },
  "EMC-R04": {
    price: "5680",
    unit: "元/套",
    pricingBasis: "造价通海绵城市公开工程样表，页面更新于2026年11月，样表原报价日期未列。雨水回用潜水泵5600元/台加1个液位浮球开关80元，合计5680元。按单泵及浮球材料计，控制柜、安装和税费另核。",
    quotes: [{ label: "造价通·雨水回用泵与浮球开关的工程分项报价", url: spongeCitySample }],
    specs: [
      { label: "价格对应泵组", value: "设计流量15 m³/h、扬程40 m、额定功率5.5 kW的潜水泵" },
      { label: "液位控制", value: "样表0—5 m低液位停泵浮球。成套配电、启停保护及值守策略按项目设计另核" },
    ],
  },
  "EMC-R05": {
    price: "535—850",
    unit: "元/套",
    pricingBasis: "温岭供水2024年度DN32机械远传表带上传模块设备上限535元/套，法兰另列20元。河北道成截至2026年12月查询的DN32超声波表无阀780元、阀控850元。明细税费不明确，安装与平台接入另核。",
    quotes: [
      { label: "温岭市供水有限公司2024年度DN32智能远传水表采购上限", url: "https://zjjcmspublic.oss-cn-hangzhou-zwynet-d01-a.internet.cloud.zj.gov.cn/jcms_files/jcms1/web2760/site/attach/-1/2412181748055149032.pdf#page=64" },
      { label: "河北道成·DN32远传超声波水表公开挂牌", url: "https://dcwatermete.com/products/dn32" },
    ],
    specs: [
      { label: "计量与通讯样本", value: "DN32机械直读远传或DN32超声波远传，供应商超声波样本为4G-CAT.1、IP68，可选阀控" },
      { label: "计量边界", value: "核对处理后回用水水质、常用与最小流量、口径、安装位置及平台接入协议" },
    ],
  },
};
