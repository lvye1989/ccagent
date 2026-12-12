import type { AuditEvidence } from "./office-audit-extraction.js";
import { studyInputSchema, type StudyInput } from "./office-study-input.js";

type Source = StudyInput["sources"][number];
type Tier = StudyInput["portfolio"]["tiers"][number];
const term = 10, discount = 3.5;
const prices = { wall: 500, cabinet: 670, panel: 180, tube: 24 };
const basis: Source[] = [
  { id: "owner", kind: "assumption", title: "业主自投税前代理。年末留存全部节省，无债务、残值及新增运维。合同条件、税费和全成本尚待确认。" },
  { id: "period", kind: "design", title: "国管局 JS/T 301—2024 第6.1条，托管履行期一般5至10年。仅借用上限作比较期。https://www.ggj.gov.cn/tzgg/202412/P020241216589966396873.pdf#page=10" },
  { id: "discount", kind: "estimate", title: "人民银行2026年11月20日公布5年期以上LPR 3.5%，仅作折现参照。https://dfjrjgj.hlj.gov.cn/hljjrjd/c113136/202611/c00_31997117.shtml" },
  { id: "control-price", kind: "estimate", title: "阜阳市委市政府办公区 AHCZ-CG2023009，2023年5月磋商文件第3页。220V挂机500、柜机670元/台，含网关、管理系统、安装与人工的采购限价。https://fysgj.fy.gov.cn/ckfinder/userfiles/files/20230511/1683788215136983.pdf#page=3" },
  { id: "panel-price", kind: "estimate", title: "淮北工程造价2024年8月补充材料信息价第15项，600×600 mm、36 W平板灯含税180元/套。https://hbzjj.huaibei.gov.cn/group3/M00/03/F8/CqETMmcEjHyABTPTAICDu8EFl38486.pdf#page=64" },
  { id: "tube-price", kind: "estimate", title: "郑州市城乡建设局2026年1月27日发布2025年第四季度材料价，附件3第85页第3020项，T8 1.2 m LED灯管含税24元/支，功率待核。https://zzjsj.zhengzhou.gov.cn/zjxx/9869260.jhtml" },
];
const format = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4, useGrouping: false });
const show = (n: number) => format.format(n);
const positive = (v?: number): v is number => v !== undefined && Number.isFinite(v) && v > 0;
const range = (v?: [number, number]): v is [number, number] => !!v && positive(v[0]) && v[0] <= v[1] && v[1] <= 100;

// Use the audited end-use split only. Neither total billed kWh nor the project budget
// establishes savings or a unit cost for a particular item.
export function auditStudyInput(e: AuditEvidence): StudyInput {
  const sources: Source[] = e.sources.map(s => ({
    id: s.id, kind: "audit", title: s.title + (s.pages.length ? "（审计报告第" + [...new Set(s.pages)].join("、") + "页）" : ""),
  }));
  const auditIds = new Set(sources.map(s => s.id));
  sources.push(...basis);
  const tiers: Tier[] = [], costs: StudyInput["financialReview"]["costs"] = [];
  const notes = [
    "各措施以" + e.year + "年用电分项为基准，按购电均价" + show(e.electricityPrice) + "元/kWh和用水均价" + show(e.waterPrice) + "元/m³估算，未考虑分时电价、基本电费及价格调整。",
    "业主自投税前试算。以100%留存节约额模拟，无贷款，第0期一次出资，连续" + term + "年年末等额节省。全投资与资本金现金流相同。按5年期以上LPR参照折现" + discount + "%，未核定资本成本。",
    "未计新增运维、人员、税费、更新、预备费、流动资金与残值。现有人员及维修费不作为节省。外地历史价格仅供初筛，不能作为本项目报价。托管须另核基准、服务费、期限、调价、风险分担与税务处理。",
  ];
  const factor = e.gridKgPerKwh;
  const gridReference = factor === 0.5897 && /河南|辉县|新乡/u.test(e.projectName);
  if (gridReference) sources.push({ id: "grid-reference", kind: "design",
    title: "生态环境部、国家统计局2025年12月31日公布2023年河南省电力平均排放因子0.5897 kgCO₂/kWh。https://www.mee.gov.cn/xxgk2018/xxgk/xxgk01/202512/W020251231726284332528.pdf#page=2" });
  if (positive(factor)) notes.push("按同一边界的审计购电因子" + show(factor) + " kgCO₂/kWh折算年减排，节电量乘以该值再除以1000得吨数。仅计购电减排。");
  else notes.push("缺同边界购电排放因子，无法比较减碳量。请核对项目所在地区、年度与购电凭证。");

  function add(id: string, name: string, count: number, unit: string, investment: number, kwh: number, source: string, price: string) {
    const required = ["balance", "carbon", source];
    if (!positive(factor) || !positive(e.electricityPrice) || !positive(kwh) || kwh > e.electricityKwh ||
      required.some(key => !auditIds.has(key)) || (!auditIds.has("baseline") && !auditIds.has("bills"))) {
      notes.push(name + "暂不参选，分项、电价、排放因子或来源未通过核对。");
      return;
    }
    tiers.push({
      id, measureId: id, name, capacity: count, capacityUnit: unit, investment, annualOperatingCost: 0,
      sourceIds: [...required, ...["baseline", "bills"].filter(key => auditIds.has(key)), price, "owner", "discount", "period",
        ...(gridReference ? ["grid-reference"] : [])],
      benefits: [{ driver: "electricity", name, annualElectricitySavingKwh: kwh,
        annualRevenue: kwh * e.electricityPrice, annualCarbonReductionTons: kwh * factor / 1000 }],
    });
    costs.push({ tierId: id, construction: 0, sourceId: price });
  }

  const countAC = (pattern: RegExp) => e.acUnits.filter(u => pattern.test(u.name)).reduce((n,u) => n + u.count, 0);
  const wall = countAC(/挂机/u), cabinet = countAC(/柜机/u);
  if (positive(e.acKwh) && range(e.acSavingPct) && positive(e.acCount) && e.acCount === wall + cabinet &&
    e.acUnits.every(u => Number.isInteger(u.count) && positive(u.count) && /挂机|柜机/u.test(u.name))) {
    const [low, high] = e.acSavingPct, saving = e.acKwh * low / 100, cost = wall * prices.wall + cabinet * prices.cabinet;
    const voltages = [...new Set(e.acUnits.map(u => u.voltageV).filter(positive))];
    add("ac-control", "分体空调末端控制与组网", e.acCount, "台", cost, saving, "ac", "control-price");
    notes.push("空调按审计节电率" + low + "%至" + high + "%的下限测算，" + e.acKwh + "×" + low + "%＝" + show(saving)
      + " kWh/年。挂机" + wall + "×" + prices.wall + "＋柜机" + cabinet + "×" + prices.cabinet + "＝" + cost
      + "元。" + (voltages.length ? "台账电压为" + voltages.join("、") + " V。" : "")
      + "比价对象为220 V，含人工的整包价暂列设备，建安未拆。须核对铭牌、传感器、控制协议和维保年限，按现场规格询价并试点验证节电率。");
  } else notes.push("空调分项、节电率或挂机与柜机台账未核齐，暂不计入。");

  const l = e.lighting;
  const lampCount = (pattern: RegExp, watts: number) => e.lamps.filter(a => a.watts === watts &&
    pattern.test(a.name.replace(/\s/g,""))).reduce((n,a) => n + a.count, 0);
  const panels = lampCount(/(?:0\.6m?[*×x]0\.6m?|600[*×x]600).*平板灯/iu, 60);
  const tubes = lampCount(/1\.2m.*灯管/iu, 30);
  const watts = e.lamps.reduce((n,a) => n + a.count * a.watts, 0);
  const yearHours = new Date(Date.UTC(e.year, 1, 29)).getUTCMonth() === 1 ? 8784 : 8760;
  if (l && positive(e.lightingKwh) && positive(watts) && e.lightingKwh <= watts / 1000 * yearHours &&
    e.lamps.every(a => positive(a.watts) && positive(a.count) && Number.isInteger(a.count)) &&
    l.beforeW === 60 && l.afterW === 36 && l.savingPct === 40 && tubes % 2 === 0 && panels + tubes / 2 === l.count && l.count > 0) {
    const hours = e.lightingKwh * 1000 / watts;
    const panelKwh = panels * (l.beforeW - l.afterW) * hours / 1000;
    const tubeKwh = tubes * (l.beforeW - l.afterW) / 2 * hours / 1000;
    if (panels) add("lighting-panel", "600×600 mm平板灯 60 W改36 W", panels, "套", panels * prices.panel, panelKwh, "lighting", "panel-price");
    if (tubes) add("lighting-tube", "1.2 m双管灯每支30 W改18 W", tubes, "支", tubes * prices.tube, tubeKwh, "lighting", "tube-price");
    notes.push("照明按装机容量分摊。全量灯具" + watts + " W，" + e.lightingKwh + " kWh÷" + show(watts / 1000) + " kW＝"
      + show(hours) + "等效小时。平板灯" + panels + "套加" + tubes + "支灯管按双管折" + l.count + "组。"
      + (l.totalW === l.count * l.beforeW ? "" : "原表" + l.totalW + " W与组数×功率不符，按" + l.count * l.beforeW + " W试算。"));
    notes.push("平板灯" + panels + "×" + prices.panel + "元，按每套降24 W年节" + show(panelKwh) + " kWh。灯管" + tubes + "×" + prices.tube
      + "元，按每支降12 W年节" + show(tubeKwh) + " kWh。两项均限材料费，缺拆装费。双管分组、T8灯座、分区时长与照度须现场核验。");
  } else notes.push("照明清单与拟更换分组、规格、节电率或分项用量未能匹配，未对全部照明套用节电率。");

  notePending(e, sources, notes);
  const budget = tiers.reduce((total,t) => total + (t.investment ?? 0), 0);
  notes.push("未提供预算及最低节能目标。以可比措施合计" + show(budget) + "元为枚举上限，非批复预算。排除空方案，最低投资仅比较单项或组合，不保证达到指定节能率。");
  if (!tiers.length) tiers.push({ id: "pending", measureId: "pending", status: "pending", name: "待补齐分项、因子和适用报价" });
  return studyInputSchema.parse({
    projectName: e.projectName, year: e.year, electricityKwh: e.electricityKwh, waterM3: e.waterM3,
    ...(e.heatGj !== undefined && { heatGj: e.heatGj }),
    boundary: "审计基准年购电及用水边界。仅对可辨识的用电分项按业主自投、税前等额节省试算，未签认托管条件。",
    baselineSourceId: ["baseline","bills"].find(id => auditIds.has(id)), sources, notes,
    portfolio: { tiers, finance: { analysisYears: term, discountRatePct: discount }, constraints: { budget }, waterPricePerM3: e.waterPrice },
    financialReview: { sourceId: "owner", contract: { type: "shared", companySharePct: 100, sourceId: "owner" }, costs,
      projectMaintenance: 0, values: {
        financeConstructionMonths: "1", financePayroll: "0", financeOtherConstructionPct: "0", contingencyPct: "0",
        financeWorkingCapital: "0", financeResidual: "0", financeOtherOperating: "0", financeManagement: "0",
        financeIncomeGrowthPct: "0", financeOperatingGrowthPct: "0", financeEquityPct: "100", financeShareholderDebt: "0",
        financeVatConstructionPct: "0", financeVatEquipmentPct: "0", financeVatOtherConstructionPct: "0", financeVatContingencyPct: "0",
        financeVatOutputPct: "0", financeVatPowerPct: "0", financeVatUtilitiesPct: "0", financeVatMaintenancePct: "0",
        financeVatOtherPct: "0", financeVatSurtaxPct: "0", financeIncomeTaxPct: "0", financeLossYears: "5", financeVatCreditMode: "carry",
        financeDepreciationYears: String(term),
      } },
  });
}

function notePending(e: AuditEvidence, sources: Source[], notes: string[]) {
  if (positive(e.officeKwh) && range(e.officeSavingPct)) {
    const [low, high] = e.officeSavingPct;
    notes.push("办公断路器仅按办公分项" + e.officeKwh + " kWh×" + low + "%至" + high + "%，理论年节"
      + show(e.officeKwh * low / 100) + "至" + show(e.officeKwh * high / 100) + " kWh。缺独立回路清单、常供电设备边界及报价，不以电脑数代替断路器数。");
  } else notes.push("办公回路及待机用电证据不足，暂不估算办公控制收益。");
  const t = e.transformer;
  if (t) {
    const saved = (t.beforeIdleW - t.afterIdleW + (t.beforeLoadW - t.afterLoadW) * (t.loadPct / 100) ** 2) * 8760 / 1000;
    notes.push("变压器按空载损耗差" + (t.beforeIdleW - t.afterIdleW) + " W加负载损耗差" + (t.beforeLoadW - t.afterLoadW)
      + " W×(" + t.loadPct + "%)²，假设全年8760小时运行，估计年节" + show(saved) + " kWh。报告给出" + t.savingKwh
      + " kWh。" + (e.lossKwh !== undefined ? "损耗分项仅" + e.lossKwh + " kWh。" : "")
      + "未核对变压器产权、负载曲线与结算边界，暂不计入。");
    if (/S20(?:-?M)?-?100(?:\D|$)/iu.test(t.newModel)) {
      sources.push({ id: "transformer-price", kind: "estimate", title: "广西政府采购计价清单9.3.2，2025年12月，10 kV S20-M-100 kVA油浸式。https://obs.gcy.zfcg.gxzf.gov.cn/guangxi-gov-open-doc/1035IC/undefined/450105/10007863844/202512/a6a39b80-6df7-4427-af59-6bfce6bf1b95.pdf#page=58" });
      notes.push("变压器仅作询价参考。广西清单设备27558元、安装1000.61元，合计28558.61元/台，未含拆旧、试验及配套改造。");
    }
  }
  if (positive(e.platformPowerPct) && positive(e.platformWaterPct)) {
    notes.push("能碳平台单列潜力。年购电×" + e.platformPowerPct + "%＝" + show(e.electricityKwh * e.platformPowerPct / 100)
      + " kWh，年用水×" + e.platformWaterPct + "%＝" + show(e.waterM3 * e.platformWaterPct / 100)
      + " m³。缺计量点位及造价，与分项节省可能重合，排除整项。");
  } else notes.push("能碳平台缺可独立归因的节能量与报价，未叠加收益。");
  notes.push("节水须核对既有器具、实测流量及使用频次。雨水回用缺逐日降雨、汇水面积、储水规模和非饮用需求。供热须核对热量、计费方式和实付金额，未将热量降幅直接计作收入。");
  if (/河南|辉县|新乡/u.test(e.projectName)) {
    sources.push({ id: "pv-cost", kind: "estimate", title: "河南省公共资源交易中心2024年11月22日焦作12 MWp园区项目第2.5项，光伏预算3.1元/W，储能另计。https://hnsggzyjy.henan.gov.cn/jyxx/002001/002001001/20241122/228ea41d-b1a3-4e23-9729-837add6766fe.html" },
      { id: "pv-yield", kind: "estimate", title: "河南省机关事务管理局2025年4月10日两校屋顶项目，2366.8 kW、预计年发电260万kWh。https://www.hnjgsw.gov.cn/2025/04-10/3490530.html" });
    notes.push("光伏可比项目预算3.1元/W，另两校项目预计年利用小时为2600000÷2366.8≈1098.53 h。不同场地与规模仅供参考，缺屋面承载、可用面积、遮挡、逐时自用及并网条件，暂不纳入。");
  } else notes.push("光伏缺屋面可用面积、承载、发电与自用证据，未计入。");
  if (/辉县/u.test(e.projectName)) {
    sources.push({ id: "rain-reference", kind: "estimate", title: "新乡市生态环境局公开的九峰山工程环境影响报告书第119页，辉县气象站1981—2010年平均降雨587 mm。https://sthjj.xinxiang.gov.cn/oldfiles/sthjjoldfiles/Uploads/file/20220830/1661827871229647.pdf#page=119" });
    notes.push("辉县气象站1981至2010年年均降雨587 mm，仅作区域参考，不能替代项目逐日雨量与水量平衡。");
  }
}
