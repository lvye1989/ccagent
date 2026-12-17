import type { AuditEvidence } from "./office-audit-extraction.js";
import type { StudyRun } from "./office-study.js";
import type { EnergyPdfPage } from "./sourceDocuments.js";

type HistoricalEnergy = { heatGj?: number; heatCost?: number; gasolineL?: number; gasolineCost?: number };
type QuotaRow = { current: string; limit: string; reference: string; target: string; result: string };
type AuditQuota = {
  page: number; year: number; area: number; size: string; climate: string; standard: string;
  nonHeating: QuotaRow; perPerson: QuotaRow; electricity: QuotaRow;
};
export type AuditSiteFacts = {
  pages: Record<string, number>;
  quota?: AuditQuota;
  projectAddress?: string; summaryAddress?: string; buildingComposition?: string;
  structure?: string; roofType?: string; coolingType?: string; heatSource?: string;
  exchangerCount?: number; exchangerType?: string; transformerModel?: string;
  transformerCount?: number; transformerTotalCapacity?: number; mainEnergySystems?: string;
  powerSupplier?: string; powerLine?: string; waterSupplier?: string; fuelTypes?: string;
  coalKgPerKwh?: number; meters?: { target: number; installed: number }[];
  history?: Record<number, HistoricalEnergy>; heatConflictGj?: number; partialRepairYear?: number;
};

function readQuota(lines: string, text: string, page: number): AuditQuota | undefined {
  const title = "主要能耗指标对标分析表";
  const table = text.split(title)[1]?.split("从表中")[0];
  if (!table?.includes("约束值基准值引导值") || !table.includes("非供暖能耗") ||
      !table.includes("人均综合能耗") || !table.includes("电耗")) return;
  const year = /(\d{4})年数值/u.exec(table);
  const standard = /DB\d+\/T\d+(?:\.\d+)?[-—]\d{4}/u.exec(table.replace(/指标名称单位\d{4}年数值/u, ""))?.[0];
  const scope = /总建筑面积为(\d+(?:\.\d+)?)m2,属([大中小]型)党政机关,按照([\p{Script=Han}]{2,8})地区能耗定额/u.exec(text);
  if (!year || !standard || !scope || +scope[1] <= 0) return;
  // Depending on the PDF text layer, a wrapped indicator label can precede or follow its numeric row.
  const section = lines.split(/主要能耗指标对标分析表/u)[1]?.split("从表中")[0];
  if (!section) return;
  const rows = new Map<string, QuotaRow>();
  for (const match of section.matchAll(/(kgce\/m2|kgce\/\(p·a\)|kWh\/m2)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(未?达到(?:引导|基准|约束)值)/gu)) {
    const [, unit, current, limit, reference, target, result] = match;
    if (rows.has(unit) || +limit < +reference || +reference < +target) return;
    rows.set(unit, { current, limit, reference, target, result });
  }
  const nonHeating = rows.get("kgce/m2"), perPerson = rows.get("kgce/(p·a)"), electricity = rows.get("kWh/m2");
  if (!nonHeating || !perPerson || !electricity) return;
  return { page, year: +year[1], area: +scope[1], size: scope[2], climate: scope[3], standard,
    nonHeating, perPerson, electricity };
}

function readMeters(text: string) {
  const meters: NonNullable<AuditSiteFacts["meters"]> = [];
  for (const resource of ["电力", "自来水"]) {
    const line = text.split("\n").find(line => line.split(/\s+/u)[1] === resource);
    const cells = line?.split(/\s+/u).slice(2).map(Number);
    if (!cells || cells.length !== 12) return;
    for (const i of [0, 4, 8]) {
      const [target, installed, percent] = cells.slice(i, i + 3);
      if (!Number.isInteger(target) || !Number.isInteger(installed) || installed < 0 || target < installed ||
        !Number.isFinite(percent) || (target && Math.abs(installed * 100 / target - percent) > .51)) return;
      meters.push({ target, installed });
    }
  }
  return meters;
}

/** Physical page numbers are retained separately from printable text. */
export function auditSiteFacts(pages: readonly EnergyPdfPage[]): AuditSiteFacts {
  const facts: AuditSiteFacts = { pages: {} };
  const history: Record<number, HistoricalEnergy> = {};
  for (const [index, page] of pages.entries()) {
    const lines = page.text.normalize("NFKC").split(/\r?\n/u).map(s => s.trim()).join("\n");
    const text = lines.replace(/\s+/gu, "");
    function add<K extends Exclude<keyof AuditSiteFacts, "pages" | "history">>(key: K, value: AuditSiteFacts[K]) {
      if (value === undefined || facts[key] !== undefined) return;
      facts[key] = value;
      facts.pages[key] = index + 1;
    }
    if (text.includes("能源审计报告摘要表")) {
      const address = /地址([\p{Script=Han}0-9]{4,60}?)隶属关系/u.exec(text)?.[1];
      // A narrow address column can wrap above and below its field label in the PDF text layer.
      const wrapped = /^([^\s]{2,32}(?:省|市)[^\s]{1,25})\n[^\n]{1,50}\n地址\s+([^\s]{2,30})\s+隶属关系\n[^\n]{1,20}\n公共\s+([^\s]{1,10})$/mu.exec(lines);
      const location = wrapped ? wrapped.slice(1).join("") : address;
      if (location && /省|市|县|区/u.test(location)) add("summaryAddress", location);
    }
    if (text.includes("公共机构基本情况") && text.includes("建筑面积")) {
      add("projectAddress", /位于([^,。]{2,60}),建筑面积/u.exec(text)?.[1]);
      add("buildingComposition", /共\d+栋建筑,包括([^。]{2,180})。/u.exec(text)?.[1]);
      const modes = /使用([^,。]{2,18})进行夏季(?:供冷|制冷),(?:使用)?([^,。]{2,18})进行冬季供暖/u.exec(text);
      add("coolingType", modes?.[1]); add("heatSource", modes?.[2]);
    }
    if (text.includes("建筑围护结构信息表")) {
      add("structure", /建筑结构\s+([^\s]+?)结构/u.exec(lines)?.[1]);
      add("roofType", /(?:屋顶\s+建筑材料\s+([^\s]+)|建筑材料\s+([^\s]+)\s+\d+\s+屋顶)/u.exec(lines)?.slice(1).find(Boolean));
      add("mainEnergySystems", /用能系统主要包括:([^。]{2,150})。/u.exec(text)?.[1]);
    }
    const power = /所用电力由([^,。]{2,50})提供,从([^,。]{2,36})接入/u.exec(text);
    add("powerSupplier", power?.[1]); add("powerLine", power?.[2]);
    const units = /内配置((?:\d+台[A-Z0-9-]+\/\d+型变压器[,和、]?)+)将\d+kV/u.exec(text);
    if (units) {
      const rows = [...units[1].matchAll(/(\d+)台([A-Z0-9]+-(\d+)\/\d+)型变压器/gu)];
      if (rows.length && rows.length === units[1].split("型变压器").length - 1) {
        add("transformerModel", rows.map(r => r[2] + "×" + r[1] + "台").join("、"));
        add("transformerCount", rows.reduce((a,r) => a + Number(r[1]), 0));
        add("transformerTotalCapacity", rows.reduce((a,r) => a + Number(r[1]) * Number(r[3]), 0));
      }
    }
    const exchanger = /采用(\d+)台([^。,.]{1,12}换热器)/u.exec(text);
    if (exchanger) { add("exchangerCount", +exchanger[1]); add("exchangerType", exchanger[2]); }
    add("waterSupplier", /所用自来水由([^,。]{2,50})提供/u.exec(text)?.[1]);
    add("fuelTypes", /消耗的主要能源种类有([^。]{2,60})。/u.exec(text)?.[1]);
    if (text.includes("能源计量器具配备率表")) add("meters", readMeters(lines));
    if (text.includes("主要能耗指标对标分析表")) add("quota", readQuota(lines, text, index + 1));
    const coal = /^电力\s+kW[·.]?h\s+[\d.]+\s+[\d.]+\s+3600\s+(0\.\d+)\s/mu.exec(lines);
    if (coal && text.includes("能源折标系数表")) add("coalKgPerKwh", +coal[1]);
    const years = /(\d{4})年(\d{4})年(\d{4})年三年平均/u.exec(text)?.slice(1).map(Number);
    if (years && years.every((y,i) => y === years[0] + i)) {
      const heat = /热力\s+GJ\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/u.exec(lines);
      const cost = /应交热力\s*(?:\(元\)\s*)?([\d.]+)\s+([\d.]+)\s+([\d.]+)/u.exec(lines);
      for (const [key, row] of [["heatGj", heat], ["heatCost", cost]] as const) {
        if (!row || !row.slice(1).every(v => Number.isFinite(+v))) continue;
        years.forEach((year, i) => { (history[year] ??= {})[key] = +row[i+1]; });
        facts.pages[key] = index + 1;
      }
    }
    const gas = /(\d{4})年[-至~](\d{4})年[^。]{1,80}购入汽油量分别是:?(\d+(?:\.\d+)?)L、(\d+(?:\.\d+)?)L,油费分别是(\d+(?:\.\d+)?)元、(\d+(?:\.\d+)?)元/u.exec(text);
    if (gas && +gas[1] + 1 === +gas[2]) {
      for (const i of [1,2]) {
        const row = history[+gas[i]] ??= {};
        row.gasolineL = +gas[i+2]; row.gasolineCost = +gas[i+4];
      }
      facts.pages.gasolineL = facts.pages.gasolineCost = index + 1;
    }
    const heatClaim = /每年取暖量为[\d.]+kWh,合(\d+(?:\.\d+)?)GJ/u.exec(text);
    if (heatClaim && Object.values(history).some(row => row.heatGj !== undefined && row.heatGj !== +heatClaim[1])) {
      add("heatConflictGj", +heatClaim[1]);
    }
    const partial = /(\d{4})年仅有[^。]{1,12}维修单据/u.exec(text);
    if (partial) add("partialRepairYear", +partial[1]);
  }
  if (Object.keys(history).length) facts.history = history;
  return facts;
}

const missing = "未列明";
const fmt = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2, useGrouping: false });
export function auditQuota(run: StudyRun): { paragraphs: Record<string,string>; tables: Record<string,string[][]> } {
  const quota = run.audit?.siteFacts?.quota, e = run.audit?.evidence;
  if (!quota || !e || quota.year !== e.year || !e.areaM2 || quota.area !== e.areaM2) {
    return { paragraphs: { p160: "缺少与基准年、建筑面积一致且可核对的定额对标资料。请核实适用标准、用能边界及修正参数后再作评价。" }, tables: {} };
  }
  const table = (row: QuotaRow) => [
    ["气候区域", "供暖方式", "建筑规模", "约束值", "基准值", "引导值", "审计原值", "审计原评"],
    [quota.climate, run.audit?.siteFacts?.heatSource ?? missing, quota.size, row.limit, row.reference, row.target, row.current, row.result],
  ];
  const original = quota.electricity.current;
  const calculated = e.electricityKwh / e.areaM2;
  const delta = calculated - Number(original);
  const comparison = Math.abs(delta) < .005 ? "按两位小数与原值一致" :
    "比审计原值" + (delta > 0 ? "高" : "低") + Math.abs(delta).toFixed(2) + " kWh/㎡，需核对购电范围、面积及修正系数";
  return {
    paragraphs: {
      p160: "审计报告第" + quota.page + "页按" + quota.climate + "地区" + quota.size + "党政机关对标，表头列明" +
        quota.standard + "。表1-10、表1-11保留审计原值及评价。供热量及折标口径待核，本方案不作达标认定。",
      p161: "表1-10  单位建筑面积非供暖能耗对标（kgce/㎡）",
      p163: "另据对标表，单位建筑面积电耗原列" + original + " kWh/㎡。按" + e.year + "年逐月账单合计购电量" +
        fmt.format(e.electricityKwh) + " kWh除以总建筑面积" + fmt.format(e.areaM2) + "㎡，复算为" +
        calculated.toFixed(2) + " kWh/㎡，" + comparison + "。面积电耗与非供暖能耗分项列示。",
      p164: "表1-11  人均综合能耗对标（kgce/人·年）",
    },
    tables: { t9: table(quota.nonHeating), t10: table(quota.perPerson) },
  };
}

const show = (value?: number) => value !== undefined && Number.isFinite(value) ? fmt.format(value) : missing;
const share = (value?: number, total?: number) => value !== undefined && total && total > 0
  ? (value / total * 100).toFixed(2) : missing;
const mean = (numbers: (number | undefined)[]) => {
  const known = numbers.filter((n): n is number => n !== undefined && Number.isFinite(n));
  return known.length ? known.reduce((a,b) => a+b, 0) / known.length : undefined;
};

function monthly(e: AuditEvidence, resource: "electricity" | "water") {
  const title = resource === "electricity" ? "用电量（kWh）" : "用水量（m³）";
  const base = resource === "electricity" ? e.electricityKwh : e.waterM3;
  const bills = e.bills.filter(b => b.resource === resource && b.year === e.year);
  const month = (i: number) => {
    const amount = bills.find(b => b.month === i)?.quantity;
    return [i + "月", show(amount), share(amount, base)];
  };
  const annual = bills.length === 12 && new Set(bills.map(b => b.month)).size === 12
    ? bills.reduce((total, b) => total + b.quantity, 0) : undefined;
  return [["月份", title, "占比（%）", "月份", title, "占比（%）"],
    ...Array.from({ length: 6 }, (_, i) => [...month(i + 1), ...month(i + 7)]),
    ["合计", show(annual), share(annual, base), "—", "—", "—"]];
}

function electricityBreakdown(e: AuditEvidence) {
  const sourcePage = e.sources.find(s => s.id === "balance")?.pages[0];
  const source = sourcePage ? "审计第" + sourcePage + "页" + (e.balanceCaption ?? "能源平衡表") : "审计能源平衡表";
  const amounts = [e.acKwh, e.lightingKwh, e.officeKwh, e.waterSystemKwh, e.otherKwh, e.lossKwh];
  const labels = ["空调通风", "照明", "办公系统", "水系统", "其他", "配电损耗"];
  const total = amounts.every((n): n is number => n !== undefined) ? amounts.reduce((a,b) => a+b, 0) : undefined;
  return [["用电分项", "年用电量（kWh）", "占全年（%）", "数据来源或估算方法"],
    ...amounts.map((q,i) => [labels[i], show(q), share(q, e.electricityKwh), q === undefined ? missing : source]),
    ["合计", show(total), share(total, e.electricityKwh), total !== undefined && Math.abs(total - e.electricityKwh) < .005
      ? "与基准年购电量相符" : "待核对分项与购电量"]];
}

export function auditBaselineTables(run: StudyRun, fields: Record<string, string>): Record<string, string[][]> {
  if (!run.audit) throw new Error("缺少审计资料，无法生成用能基线。");
  const { evidence: e, siteFacts: site } = run.audit;
  const text = (id: string) => fields[id]?.trim() || undefined;
  const numeric = (id: string) => {
    const value = text(id)?.replace(/[,，]/gu, "");
    return value && /^\d+(?:\.\d+)?$/u.test(value) ? Number(value) : undefined;
  };
  const address = site?.projectAddress && site.summaryAddress && site.summaryAddress !== site.projectAddress
    ? "正文为" + site.projectAddress + "，摘要为" + site.summaryAddress + "，待核实"
    : text("projectAddress") ?? site?.projectAddress ?? site?.summaryAddress;
  const composition = text("buildingComposition") ?? site?.buildingComposition;
  const model = site?.transformerModel ?? text("transformerModel");
  const capacity = site?.transformerTotalCapacity ?? numeric("transformerTotalCapacity");
  const roof = text("roofType") ?? site?.roofType;
  const structure = text("structure") ?? site?.structure;
  const exchange = site?.exchangerType ?? text("exchangerType");
  const t0 = [
    ["项目", "内容"], ["项目名称", e.projectName], ["项目地址", address ?? missing],
    ["业主单位", text("owner") ?? missing],
    ["建筑组成", [e.buildings ? e.buildings + "栋" : "", composition].filter(Boolean).join("，") || missing],
    ["建筑结构与屋顶", [structure && structure.replace(/结构$/u, "") + "结构", roof && "屋顶为" + roof].filter(Boolean).join("，") || missing],
    ["建筑面积", [e.areaM2 ? "总建筑面积" + show(e.areaM2) + "㎡" : "", e.acAreaM2 ? "采暖制冷面积" + show(e.acAreaM2) + "㎡" : "采暖制冷面积待核"].filter(Boolean).join("，")],
    ["用能人数", e.people ? show(e.people) + "人" : missing],
    ["供配电", [model, capacity && "按型号合计" + show(capacity) + " kVA"].filter(Boolean).join("，") || missing],
    ["供暖与制冷", [site?.heatSource ?? text("heatSource"), site?.coolingType ?? text("coolingType"),
      exchange && exchange + (site?.exchangerCount ? site.exchangerCount + "台" : "")].filter(Boolean).join("，") || missing],
    ["主要用能系统", site?.mainEnergySystems ?? text("mainEnergySystems") ?? missing],
    ["能源种类", site?.fuelTypes ?? text("fuelTypes") ?? missing],
  ];
  const levels = [["电力","分户"],["电力","分区"],["电力","主要用能设备"],["自来水","分户"],["自来水","分区"],
    ["自来水","主要用水设备"],["热力","楼栋或支路"],["燃气","总表或分表"]];
  const t1 = [["能源", "计量层级", "应装数量（块）", "已装数量（块）", "配备率（%）", "缺口（块）"],
    ...levels.map(([fuel, level], i) => {
      const meter = site?.meters?.[i];
      const target = meter?.target ?? numeric("meter" + (i+1) + "Target");
      const installed = meter?.installed ?? numeric("meter" + (i+1) + "Installed");
      const gap = target !== undefined && installed !== undefined ? Math.max(target - installed, 0) : undefined;
      return [fuel, level, show(target), show(installed), share(installed, target), show(gap)];
    })];

  // The native report has three year columns, even when an audit covers fewer years.
  const years = [e.year - 2, e.year - 1, e.year];
  const rows = years.map(year => e.annual.find(a => a.year === year));
  const factor = numeric("electricityCoalFactor") ?? site?.coalKgPerKwh;
  const energy = (kwh?: number, cost?: number, water?: number, waterCost?: number) => [
    show(kwh), show(cost), show(water), show(waterCost), show(kwh !== undefined && factor ? kwh * factor / 1000 : undefined)];
  const electricityCost = mean(rows.map(r => r?.electricityCost));
  const waterCost = mean(rows.map(r => r?.waterCost));
  const count = rows.filter(Boolean).length;
  const t2 = [["年度", "用电量（kWh）", "电费（元）", "用水量（m³）", "水费（元）", "电力折标煤（tce）"],
    ...rows.map((r,i) => [years[i] + "年", ...energy(r?.electricityKwh, r?.electricityCost, r?.waterM3, r?.waterCost)]),
    [count === 3 ? "三年平均" : count + "年平均", ...energy(mean(rows.map(r => r?.electricityKwh)), electricityCost,
      mean(rows.map(r => r?.waterM3)), waterCost)]];
  const history = (key: keyof HistoricalEnergy, field: string, fallback?: number) => years.map((year, i) =>
    show(site?.history?.[year]?.[key] ?? numeric(field + (i + 1)) ?? (year === e.year ? fallback : undefined)));
  const ref = (key: keyof HistoricalEnergy) => site?.pages[key] ? "审计第" + site.pages[key] + "页" : "审计资料";
  const t6 = [["项目","单位",...years.map(y => y + "年"),"采用口径"],
    ["供热量","GJ",...history("heatGj", "historyHeat", e.heatGj), site?.heatConflictGj
      ? "摘要值，与第" + site.pages.heatConflictGj + "页不符，待核" : e.heatGj ? "审计列值，待核" : missing],
    ["年应付热费","元",...history("heatCost", "historyHeatCost", e.heatCost), e.heatUnpaid ? "按面积计费，未缴纳" : ref("heatCost")],
    ["汽油用量","L",...history("gasolineL", "historyGasoline", e.gasolineL), ref("gasolineL")],
    ["汽油费用","元",...history("gasolineCost", "historyGasolineCost"), site?.pages.gasolineCost ? ref("gasolineCost") : missing]];
  const operations = years.map(year => e.operatingHistory.find(r => r.year === year));
  const wage = operations.map(r => r?.payroll), repair = operations.map(r => r?.maintenance);
  const known = (xs: (number | undefined)[]) => xs.filter(v => v !== undefined).length;
  const avg = (xs: (number | undefined)[]) => known(xs) ? show(mean(xs)) + "（" + known(xs) + "年）" : missing;
  const t7 = [["费用项目", ...years.map(y => y + "年（元）"), "统计平均（元/年）"],
    ["工资及福利", ...wage.map(show), avg(wage)],
    ["维修费用", ...repair.map(show), avg(repair)]];
  const utilities = electricityCost === undefined || waterCost === undefined ? undefined : electricityCost + waterCost;
  const salary = mean(wage), maintenance = mean(repair);
  const total = utilities !== undefined && salary !== undefined && maintenance !== undefined && count === 3 &&
    known(wage) === 3 && known(repair) >= 2 ? utilities + salary + maintenance : undefined;
  const fee = (label: string, basis: string, amount?: number) => [label, basis, show(amount), share(amount, total)];
  // These five rows correspond to physical template rows 0, 1, 4, 5 and 7.
  const t11 = [["费用项目", "计算依据", "年金额（元）", "占比（%）"],
    fee("电费及自来水费", "表1-3按月账单汇总后取年均值", utilities),
    fee("人员工资及福利", "表1-8工资福利年均值" + (e.staff ? "，共" + e.staff + "人" : ""), salary),
    fee("维修费用", "表1-8有记录年度均值" + (site?.partialRepairYear ? "，" + site.partialRepairYear + "年凭证不全" : ""), maintenance),
    fee("合计", "历史费用参考，合同价格待核", total)];
  return { t0, t1, t2, t3: monthly(e, "electricity"), t4: electricityBreakdown(e), t5: monthly(e, "water"), t6, t7, t11 };
}
