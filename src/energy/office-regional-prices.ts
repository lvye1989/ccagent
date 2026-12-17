// Public transactions stay separate from the editable, project-specific catalog.
export const regionalPrices = [
  {id:"GD-ZH-20250821-02",region:"广东珠海",date:"2025-08-21",category:"lighting",brand:"雪莱特",
    type:"三管灯盘更换灯管及镇流器",model:"BPT2000-950 G13.1200 18W 6500K",price:"32",unit:"元/清单计量项",
    basis:"拱北海关业务技术综合楼，清单第 2 项，数量 1020。含更换工作，不能按裸灯管套价。",
    url:"https://www.ccgp.gov.cn/cggg/zygg/cjgg/202508/t20250821_25209480.htm"},
  {id:"GD-ZS-20250709-18",region:"广东中山",date:"2025-07-09",category:"lighting",brand:"翰仁",
    type:"LED 平板灯",model:"定制",price:"229",unit:"元/盏",
    basis:"中山市第一中学，9 盏。未明确尺寸、功率和建安拆分。",
    url:"https://www.ccgp.gov.cn/cggg/dfgg/zbgg/202507/t20250709_24937213.htm"},
  {id:"GD-ZQ-20260206-01",region:"广东肇庆",date:"2026-02-06",category:"heating",brand:"奥德绅",
    type:"空气源热泵",model:"KFXRS-76II",price:"34000",unit:"元/台",
    basis:"肇庆市公共卫生临床医疗中心，合同包 1，4 台。现场配套工程另核。",
    url:"https://www.ccgp.gov.cn/cggg/dfgg/zbgg/202602/t20260206_26154935.htm"},
  {id:"GD-ZQ-20260206-02",region:"广东肇庆",date:"2026-02-06",category:"heating",brand:"亚美",
    type:"电加热器",model:"QHW-2-40",price:"1980",unit:"元/台",
    basis:"肇庆市公共卫生临床医疗中心，合同包 1，2 台。现场配套工程另核。",
    url:"https://www.ccgp.gov.cn/cggg/dfgg/zbgg/202602/t20260206_26154935.htm"},
  {id:"HE-CZ-20260109-01",region:"河北沧州",date:"2026-01-09",category:"heating",brand:"美的",
    type:"超低温空气源热泵采购及安装",model:"DNLE1600/NSN8-H3（T）",price:"1870536.60",unit:"元/项目",
    basis:"沧州市税务局东院办公区，数量 1，采购安装合并口径，禁止按单台设备套价。",
    url:"https://www.ccgp.gov.cn/cggg/zygg/cjgg/202601/t20260109_26056592.htm"},
] as const;

