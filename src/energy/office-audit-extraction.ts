import type { EnergyPdfPage } from "./sourceDocuments.js";

export type AuditBill = {
  year: number; month: number; resource: "electricity" | "water"; quantity: number; amount: number; price: number; page: number;
};
export type AuditEvidence = {
  projectName: string; year: number; areaM2?: number; people?: number; buildings?: number;
  balanceCaption?: string;
  electricityKwh: number; electricityCost: number; electricityPrice: number; waterM3: number; waterCost: number; waterPrice: number;
  bills: AuditBill[]; annual: { year: number; electricityKwh: number; electricityCost: number; waterM3: number; waterCost: number }[];
  heatGj?: number; heatCost?: number; heatUnpaid?: boolean; gasolineL?: number; gridKgPerKwh?: number;
  payroll?: number; maintenance?: number; staff?: number;
  operatingHistory: { year: number; payroll?: number; maintenance?: number }[];
  acDays?: number; acHoursPerDay?: number; acAreaM2?: number; heatPricePerM2Day?: number;
  heatCarbonTonsPerTj?: number; reportedCarbonTons?: number;
  waterBreakdown?: { supply: number; office: number; other: number; loss: number };
  acKwh?: number; lightingKwh?: number; officeKwh?: number; lossKwh?: number; waterSystemKwh?: number; otherKwh?: number;
  acCount?: number; acSavingPct?: [number, number]; officeSavingPct?: [number, number];
  acUnits: { name: string; count: number; model: string; coolingKw: number; voltageV?: number; page: number }[];
  officeDevices: { name: string; count: number; hours: number; page: number }[];
  lamps: { name: string; count: number; watts: number; page: number }[];
  lighting?: { count: number; beforeW: number; afterW: number; totalW: number; savingPct: number };
  transformer?: { oldModel: string; newModel: string; beforeIdleW: number; afterIdleW: number; beforeLoadW: number;
    afterLoadW: number; loadPct: number; savingKwh: number };
  platformPowerPct?: number; platformWaterPct?: number; missingWaterMeters?: number;
  sources: { id: string; title: string; pages: number[] }[];
  issues: string[]; missing: string[]; diagnostics: string[];
};

type Page = { n: number; text: string; compact: string };
const sum = (xs: number[]) => Number(xs.reduce((a,b) => a+b, 0).toFixed(8));
const near = (a: number, b: number) => Number.isFinite(a) && Math.abs(a - b) < .005;
const field = (value: string | undefined) => value && /^\d{1,12}(?:\.\d{1,8})?$/u.test(value) ? Number(value) : undefined;
const pagesOf = (...pages: (Page | undefined)[]) => pages.flatMap(p => p ? [p.n] : []);
const where = (n: number) => "第" + n + "页";

function extractBills(pages: Page[], name: string, start: number, year: number, issues: string[]) {
  const bills: AuditBill[] = [];
  const totals = new Map<string, { quantity: number; amount: number; price: number; page: number }>();
  const seen = new Set<string>();
  let resource: AuditBill["resource"] | undefined, currentYear: number | undefined;
  const starts = new Set<string>();
  const billPages = new Set<number>();
  const completed = (type: string, y: number) => {
    const result = totals.get(type + y);
    if (!result) throw new Error(y + " 年" + (type === "electricity" ? "电力" : "自来水") + "月度账单或年度合计缺失。");
    return result;
  };
  for (const page of pages) {
    for (const line of page.text.split("\n")) {
      const compact = line.replace(/\s+/gu, "");
      const billTitle = compact.replace(/(?<![\d~至—–-])(\d{4})年(?=(?:逐月|月度)?(?:电力|用电|自来水|用水))/u, "$1至$1年");
      const title = /^(?:表\d+(?:[.﹣—-]\d+)*[:、]?)?(.{1,140}?)(\d{4})[~至—–-](\d{4})年(?:逐月|月度)?(电力|用电|自来水|用水)(?:消耗数据|账单|消耗统计|量及费用|费用明细)(?:表)?$/u.exec(billTitle);
      if (title) {
        resource = /电/u.test(title[4]) ? "electricity" : "water";
        if (starts.has(resource) || title[1] !== name || +title[2] !== start || +title[3] !== year) {
          throw new Error(where(page.n) + "账单表重复，或项目名称、审计年度与封面不一致。");
        }
        const header = page.text.split(line + "\n").at(-1)?.split("\n").slice(0, 4).join("").replace(/\s+/gu, "") ?? "";
        if (!/(?:发票金额|金额|费用|电费|水费)\(元\)/u.test(header) || !(resource === "water"
          ? /用水量\(m3\)/iu : /用电量\((?:kW[·⋅]?h|m3|度)\)/iu).test(header)) {
          throw new Error(where(page.n) + "账单缺少可核对的用量或金额单位。");
        }
        if (resource === "electricity" && /用电量\(m3\)/iu.test(header)) {
          issues.push(where(page.n) + "电量列标成 m³。已核对平衡表的电力单位及购电量，按 kWh 读取。");
        }
        starts.add(resource);
        billPages.add(page.n);
        continue;
      }
      if (!resource) continue;
      if (/^(?:表\d+-\d|5\.3)/u.test(compact)) { resource = undefined; continue; }
      const row = /^(?:\d+\s+)?(\d{4})\s*(?:年|[-/.])\s*(\d{1,2})\s*月?\s+(\S+)\s+(\S+)(?:\s+(\S+))?$/u.exec(line);
      const total = /^(?:合计|年度合计|全年合计|总计)\s+(\S+)\s+(\S+)(?:\s+(\S+))?$/u.exec(line);
      if (!row && !total) continue;
      const [q, a, provided] = row ? row.slice(3) : total!.slice(1);
      const p = provided ?? (Number(q) > 0 ? (Number(a) / Number(q)).toFixed(8) : "0");
      const quantity = field(q), amount = field(a), price = field(p);
      if (quantity === undefined || amount === undefined || price === undefined || (quantity === 0 ? amount > 0
        : Math.abs(amount / quantity - price) > .5 * 10 ** -(p.split(".")[1]?.length ?? 0) + .005 / quantity + 1e-9)) {
        throw new Error(where(page.n) + "账单用量、金额或单价无法核对，请复核发票。");
      }
      billPages.add(page.n);
      if (row) {
        const y = +row[1], month = +row[2], id = resource + y + "-" + month;
        if (y < start || y > year || month < 1 || month > 12 || seen.has(id) || totals.has(resource + y)) {
          throw new Error(where(page.n) + "存在重复账单或异常月份，请按月核对。");
        }
        seen.add(id);
        bills.push({ resource, year: y, month, quantity, amount, price, page: page.n });
        currentYear = y;
      } else {
        const months = bills.filter(b => b.resource === resource && b.year === currentYear);
        if (!currentYear || months.length !== 12 || !near(sum(months.map(b => b.quantity)), quantity) ||
            !near(sum(months.map(b => b.amount)), amount)) throw new Error(where(page.n) + "月度账单不足12个月或与年度合计不符。");
        totals.set(resource + currentYear, { quantity, amount, price, page: page.n });
        currentYear = undefined;
      }
    }
  }
  if (starts.size !== 2) throw new Error("未识别办公楼能源审计报告的逐月电水账单，请核对报告格式。");
  const annual: AuditEvidence["annual"] = [];
  for (let y = start; y <= year; y++) {
    const power = completed("electricity", y), water = completed("water", y);
    annual.push({ year: y, electricityKwh: power.quantity, electricityCost: power.amount, waterM3: water.quantity, waterCost: water.amount });
  }
  const electricityPrice = completed("electricity", year).price, waterPrice = completed("water", year).price;
  if (!electricityPrice || !waterPrice) throw new Error("基准年电水单价为零，请确认是否存在减免或漏项。");
  return { bills, annual, ...annual.at(-1)!, electricityPrice, waterPrice, billPages: [...billPages] };
}

function checkBalance(pages: Page[], e: AuditEvidence) {
  const balances = pages.filter(p => /^(?:表\s*\d+(?:[.﹣—-]\d+)*[:、]?\s*)?\d{4}年[^\n]*(?:能源资源实物消费|能源消费|水电)平衡表\s*$/mu.test(p.text));
  const b = balances[0];
  if (balances.length !== 1 || !["能源资源实物消费","能源消费","水电"].some(title => b.compact.includes(e.year + "年" + e.projectName + title + "平衡表"))
    || !(b.compact.includes("电力天然气热力汽油自来水") && /计量单位kW[·⋅]?hm3GJLm3/iu.test(b.compact)
      || /电力自来水(?:\d+)?计量单位kW[·⋅]?hm3/iu.test(b.compact))) {
    throw new Error("未识别同一项目和基准年度的电水平衡表及单位，无法自动比选。");
  }
  const caption = /^(表\s*\d+(?:[.﹣—-]\d+)*)[:、]?\s*\d{4}年[^\n]*平衡表\s*$/mu.exec(b.text);
  if (caption) e.balanceCaption = caption[1].replace(/\s+/gu, "");
  const row = (name: string) => {
    const rows = b.text.split("\n").map(line => line.replace(/^\d+\s+/u, "").split(/\s+/u))
      .filter(parts => parts[0] === name || name === "企业期内购入" && ["购入量","购入合计"].includes(parts[0]));
    if (rows.length > 1) throw new Error(where(b.n) + "平衡表重复行，请复核" + name);
    return rows[0]?.slice(1) ?? [];
  };
  const purchased = row("企业期内购入");
  if (field(purchased[0]) !== e.electricityKwh || field(purchased.at(-1)) !== e.waterM3) {
    throw new Error(where(b.n) + "购电或购水量与基准年月度发票合计不一致，需先确认边界。");
  }
  const take = (name: string, i = 0) => field(row(name)[i]?.replace(/^[-−]/u, ""));
  const ac = take("空调通风系统"), lighting = take("照明系统"), office = take("办公系统");
  const water = take("水系统"), other = take("其它"), loss = take("损耗");
  if (ac !== undefined && lighting !== undefined && office !== undefined && water !== undefined && other !== undefined &&
    loss !== undefined && near(ac + lighting + office + water + other + loss, e.electricityKwh)) {
    Object.assign(e, { acKwh: ac, lightingKwh: lighting, officeKwh: office, waterSystemKwh: water, otherKwh: other, lossKwh: loss });
  } else {
    e.issues.push(where(b.n) + "分项用电缺失或合计与总表不符，未采用分项节电量。");
  }
  const [s, o, r, l] = ["水系统", "办公系统", "其它", "损耗"].map(name => take(name, 1));
  if ([s,o,r,l].every(v => v !== undefined) && near(s! + o! + r! + l!, e.waterM3)) {
    e.waterBreakdown = { supply: s!, office: o!, other: r!, loss: l! };
  } else e.issues.push(where(b.n) + "用水分项待核。");
  e.sources.push({ id: "balance", title: (e.balanceCaption ?? "") + " 基准年能源资源实物消费平衡表", pages: [b.n] });
  const summary = pages.find(p => p.compact.includes("表5-2") && p.compact.includes("三年平均"));
  if (summary && e.annual.length === 3) {
    const mean = /电力\s+kW·?h\s+([\d.]+)\s+[\d.]+\s+三年平均\s+自来水\s+m3\s+([\d.]+)/iu.exec(summary.text);
    const avgPower = sum(e.annual.map(a => a.electricityKwh)) / 3;
    const avgWater = sum(e.annual.map(a => a.waterM3)) / 3;
    if (mean && (Math.abs(+mean[1] - avgPower) > .5 || Math.abs(+mean[2] - avgWater) > .5)) {
      e.issues.push(where(summary.n) + "表5-2三年均值为 " + mean[1] + " kWh、" + mean[2] + " m³，逐月合计后年均为 "
        + avgPower.toFixed(2) + " kWh、" + avgWater.toFixed(2) + " m³。基准采用末年发票合计。");
    }
  }
}

function readSite(pages: Page[], e: AuditEvidence) {
  const site = pages.find(p => p.compact.includes("公共机构基本情况") && p.compact.includes("栋建筑"));
  const area = pages.find(p => p.compact.includes("建筑物概况") && p.compact.includes("使用面积约为"));
  if (site) {
    e.areaM2 = field(/建筑面积(\d+(?:\.\d+)?)平方米/u.exec(site.compact)?.[1]);
    e.people = field(/用能人数(\d+)人/u.exec(site.compact)?.[1]);
    e.buildings = field(/共(\d+)栋建筑/u.exec(site.compact)?.[1]);
    const primary = field(/制冷总面积(\d+)平方米/u.exec(site.compact)?.[1]);
    const second = field(/使用面积约为(\d+)平方米/u.exec(area?.compact ?? "")?.[1]);
    if (primary && second && primary !== second) {
      e.issues.push(where(site.n) + "及" + where(area!.n) + "办公使用或空调面积分别为 " + primary + " 和 " + second + " ㎡，不得与总建筑面积混用。");
    } else e.acAreaM2 = primary;
    e.sources.push({ id: "site", title: "建筑规模及用能人数", pages: pagesOf(site, area) });
  }
  if (!e.areaM2 || !e.people || !e.buildings) e.missing.push("建筑面积、栋数或用能人数缺失，需核对基本情况表。");
  const profile = pages.find(p => p.compact.includes("各类能源消耗详细情况") && p.compact.includes("年消耗电力"));
  if (profile) {
    for (const row of profile.compact.matchAll(/(\d{4})年消耗电力为[^。]{1,85}年消耗自来水为([\d.]+)m3[^。]{1,35}年消耗热力([\d.]+)GJ,年热力费用([\d.]+)万元([^。;]*)/gu)) {
      const bill = e.annual.find(a => a.year === +row[1]);
      if (bill && bill.waterM3 !== +row[2]) e.issues.push(where(profile.n) + "正文" + row[1] + "年用水 " + row[2]
        + " m³ 与账单 " + bill.waterM3 + " m³ 不符，采用月账单合计。");
      if (+row[1] !== e.year) continue;
      e.heatGj = field(row[3]);
      const cost = field(row[4]);
      if (cost !== undefined) e.heatCost = cost * 10000;
      if (/未缴纳|未结算/u.test(row[5])) e.heatUnpaid = true;
      if (e.heatUnpaid) e.diagnostics.push("供热按面积列示，年费用 " + e.heatCost + " 元尚未缴纳，未计入节约现金。");
    }
  }
  const heat = pages.find(p => p.compact.includes("结算面积按建筑面积计费"));
  e.heatPricePerM2Day = field(/按建筑面积计费([\d.]+)元/u.exec(heat?.compact ?? "")?.[1]);
  const problem = pages.find(p => p.compact.includes("远冷近热"));
  if (problem) e.diagnostics.push("供暖存在远冷近热，需补充分栋热计量、结算价格及可兑现收益依据。");
  if (profile || heat || problem) e.sources.push({ id: "heat", title: "供热计费、费用与运行状况", pages: pagesOf(profile, heat, problem) });
  const carbon = pages.find(p => p.compact.includes(e.year + "年碳排放量计算表"));
  if (carbon) {
    const power = /(?:^|\n)([\d.]+)\s+外购电力\s+([\d.]+)\s*kWh\s+([\d.]+)\s*tCO2\s*\(tCO2\/MW·?h\)/iu.exec(carbon.text);
    if (power && +power[2] === e.electricityKwh && near(+power[3], +power[2] * +power[1] / 1000)) e.gridKgPerKwh = field(power[1]);
    e.gasolineL = field(/汽油燃烧([\d.]+)L/u.exec(carbon.compact)?.[1]);
    e.reportedCarbonTons = field(/合计([\d.]+)tCO2/u.exec(carbon.compact)?.[1]);
    e.heatCarbonTonsPerTj = field(/(?:^|\n)([\d.]+)\s+外购热力[^\n]*\n\(tCO2\/TJ\)/u.exec(carbon.text)?.[1]);
    if (e.heatCarbonTonsPerTj) e.issues.push(where(carbon.n) + "热力排放因子单位为 tCO₂/TJ，热量使用 GJ，须核对换算和适用口径。");
    e.sources.push({ id: "carbon", title: "碳排放量及因子", pages: [carbon.n] });
  }
  if (!e.gridKgPerKwh) e.missing.push("电力排放因子或同边界校验值缺失，减碳量待核。");
}

function operations(pages: Page[], e: AuditEvidence) {
  const payroll = pages.find(p => /^(?:表\s*\d+(?:[.﹣—-]\d+)*)?[^\n]{0,80}工资福利费用统计表[ \t]*$/mu.test(p.text));
  const maintenance = pages.find(p => /^(?:表\s*\d+(?:[.﹣—-]\d+)*)?[^\n]{0,80}维修费用统计表[ \t]*$/mu.test(p.text));
  if (payroll) {
    const text = payroll.text + "\n" + (pages[payroll.n]?.text ?? "");
    for (const m of text.matchAll(/^\d+\s+(\d{4})\s+([\d.]+)\s+(\d+)人$/gmu)) {
      const row = e.operatingHistory.find(a => a.year === +m[1]);
      if (row) row.payroll = field(m[2]);
    }
    const average = /^\d+\s+\S+平均\s+([\d.]+)\s+(\d+)人$/mu.exec(text);
    const amounts = e.operatingHistory.flatMap(r => r.payroll === undefined ? [] : [r.payroll]);
    if (average && amounts.length === e.annual.length && near(+average[1],sum(amounts) / amounts.length)) {
      e.payroll = field(average[1]);
      e.staff = field(average[2]);
    }
  }
  if (maintenance) {
    const rows = /^年份\s+([^\n]*平均值)\n元\s+([^\n]+)/mu.exec(maintenance.text);
    if (rows) {
      const years = [...rows[1].matchAll(/(\d{4})\s*年/gu)].map(v => +v[1]);
      const values = rows[2].split(/\s+/u);
      const mean = field(values.pop());
      if (years.length === values.length) {
        const costs: number[] = [];
        for (const [i,y] of years.entries()) {
          const row = e.operatingHistory.find(r => r.year === y);
          const value = field(values[i]);
          if (row && value !== undefined) { row.maintenance = value; costs.push(value); }
          else e.missing.push(y + "年水电维修费用缺失，未按零元计。");
        }
        if (mean !== undefined && costs.length && near(mean, sum(costs) / costs.length)) e.maintenance = mean;
      }
    }
  }
  if (e.payroll === undefined || e.maintenance === undefined) e.missing.push("工资及维修费用基准缺失或无法勾稽。");
  if (payroll || maintenance) e.sources.push({ id: "operations", title: "历史人员与维修费，非改造后的承诺成本",
    pages: [...new Set(pagesOf(payroll, payroll && pages[payroll.n], maintenance))] });
}

function readEquipment(pages: Page[], e: AuditEvidence) {
  const table = (key: RegExp) => pages.find(p => key.test(p.text));
  function rates(match: RegExpExecArray | null): [number, number] | undefined {
    if (match && +match[1] > 0 && +match[1] <= +match[2] && +match[2] <= 100) return [+match[1], +match[2]];
  }
  const units = table(/^(?:表\s*\d+(?:[.﹣—-]\d+)*)?[^\n]{0,80}空调机组主要设备统计表[ \t]*$/mu);
  const ac = pages.find(p => p.compact.includes("空调智能末端控制器后"));
  if (units) {
    for (const row of units.text.matchAll(/^\d+\s+(\S+匹(?:柜机|挂机))\s+(\d+)\s+([A-Za-z0-9()./\-_]+)\s+[\d.]+\/[\d.]+\s+(?:(?:[\d.]+|\/)\s+)?([\d.]+)\/[\d.]+\s+(\d+)$/gmu)) {
      if (field(row[4]) && +row[2] > 0) e.acUnits.push({ name: row[1], count: +row[2], model: row[3],
        coolingKw: +row[4], voltageV: +row[5], page: units.n });
    }
    const counts = [...units.compact.matchAll(/(?:挂机|柜机)空调(\d+)台/gu)].map(r => +r[1]);
    const total = sum(e.acUnits.map(r => r.count));
    if (total && (!counts.length || sum(counts) === total)) e.acCount = total;
    else e.issues.push(where(units.n) + "空调设备台账与正文数量无法核对。");
    e.acDays = field(/制冷运行天数(\d+)天/u.exec(units.compact)?.[1]);
    e.acHoursPerDay = field(/每天运行时间([\d.]+)小时/u.exec(units.compact)?.[1]);
    const other = pages.find(p => p !== units && p.compact.includes("匹柜") && p.compact.includes("KFR-") && p.compact.includes("天"));
    const days = field(/匹柜(?:机)?(\d+)天/u.exec(other?.compact ?? "")?.[1]);
    if (days && e.acDays && days !== e.acDays) e.issues.push(where(other!.n) + "空调运行 " + days + " 天与" + where(units.n)
      + "基准年 " + e.acDays + " 天不同，优先按平衡表用电分项估算。");
  }
  e.acSavingPct = rates(/空调系统的整体节电率[^\d]{0,8}([\d.]+)%[~至—-]([\d.]+)%/u.exec(ac?.compact ?? ""));
  if (ac || units) e.sources.push({ id: "ac", title: "空调设备及分体空调控制节电率", pages: pagesOf(units, ac) });
  if (!e.acCount || !e.acSavingPct || !e.acKwh) e.missing.push("空调数量、基准分项或节电率待核。");
  else e.diagnostics.push("空调末端缺少统一管控，按 " + e.acCount + " 台校核温度、作息和无人停机策略，节电率为市场估计。");

  const devices = table(/^(?:表\s*\d+(?:[.﹣—-]\d+)*)?[^\n]{0,80}办公设备统计表[ \t]*$/mu);
  const office = pages.find(p => p.compact.includes("智能断路器后") && p.compact.includes("办公系统的节能率"));
  if (devices) {
    let conflict = false;
    for (const row of devices.text.matchAll(/^(\S+(?:电脑|印机))\s+(\d+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)$/gmu)) {
      if (!near(+row[2] * +row[3] / 1000, +row[4])) conflict = true;
      e.officeDevices.push({ name: row[1], count: +row[2], hours: +row[5], page: devices.n });
    }
    if (conflict) e.issues.push(where(devices.n) + "办公设备额定功率与总功率不符，未用设备功率推算分项用量。");
  }
  e.officeSavingPct = rates(/办公系统的节能率[^\d]{0,8}([\d.]+)%[~至—-]([\d.]+)%/u.exec(office?.compact ?? ""));
  if (devices || office) e.sources.push({ id: "office", title: "办公设备及智能断路器节电率", pages: pagesOf(devices, office) });
  if (office) {
    e.missing.push("办公配电箱可控回路数量及连续供电负荷清单待核，设备台数不可代替断路器数量。");
    e.diagnostics.push("非工作时间待机耗电，分回路核验智能断路器可控边界。");
  }

  const lamps = table(/^(?:表\s*\d+(?:[.﹣—-]\d+)*)?[^\n]{0,80}灯具统计表[ \t]*$/mu);
  const lighting = table(/^(?:表\s*\d+(?:[.﹣—-]\d+)*)?[^\n]{0,80}灯具节电量计算表[ \t]*$/mu);
  if (lamps) {
    for (const m of lamps.text.matchAll(/^([^\n]{1,60}?灯(?:管)?)\s+([\d.]+)\s+(\d+)\s+([\d.]+)$/gmu)) {
      if (!near(+m[2] * +m[3], +m[4])) e.issues.push(where(lamps.n) + "灯具数量与功率乘积不符。");
      else e.lamps.push({ name: m[1], count: +m[3], watts: +m[2], page: lamps.n });
    }
  }
  const row = /^(\d+)\s+([\d.]+)\s+([\d.]+)\s+高效LED\S*灯具\s+([\d.]+)\s+([\d.]+)%?$/imu.exec(lighting?.text ?? "");
  if (row && lighting) {
    const [count, beforeW, totalW, afterW, savingPct] = row.slice(1).map(Number);
    e.lighting = { count, beforeW, totalW, afterW, savingPct };
    if (!near(count * beforeW, totalW) || !near(100 * (1 - afterW / beforeW), savingPct)) {
      e.issues.push(where(lighting.n) + "照明 " + count + " 盏 × " + beforeW + " W = " + count * beforeW
        + " W，表列 " + totalW + " W。更换数量及对应节电率须核验。");
    }
    if (e.lamps.length && count > sum(e.lamps.filter(l => l.watts === beforeW).map(l => l.count))) {
      e.issues.push("拟更换数量超过同功率灯具数，不能将该节电率直接套用全院照明。");
    }
  }
  if (lamps || lighting) e.sources.push({ id: "lighting", title: "灯具台账及拟改造方案", pages: pagesOf(lamps, lighting) });
  if (!e.lamps.length || !e.lighting) e.missing.push("现有灯具分项台账或拟替换参数不完整。");
  if (e.lamps.length) e.diagnostics.push("灯具台账共 " + sum(e.lamps.map(l => l.count)) + " 盏，输入功率 "
    + sum(e.lamps.map(l => l.count * l.watts)) + " W，须核实替换范围及照度。");
}

function readOtherMeasures(pages: Page[], e: AuditEvidence) {
  const xf = pages.find(p => /^(?:表\s*\d+(?:[.﹣—-]\d+)*)?[^\n]{0,80}变压器节电量计算表[ \t]*$/mu.test(p.text));
  if (xf) {
    const next = pages[xf.n];
    const rows = xf.text + "\n" + (next?.text ?? "");
    const names = /^参数\s+(\S+)\s+(\S+)$/mu.exec(rows);
    const idle = /^空载损耗P0\s+([\d.]+)W\s+([\d.]+)W$/imu.exec(rows);
    const load = /^负载损耗Pk\s+([\d.]+)W\s+([\d.]+)W$/imu.exec(rows);
    const rate = /^负载率\s+([\d.]+)%\s+([\d.]+)%$/mu.exec(rows);
    const savingKwh = field(/^节电量\s+([\d.]+)\s*kWh$/imu.exec(rows)?.[1]);
    if (names && idle && load && rate && +rate[1] === +rate[2] && +rate[1] <= 100 && savingKwh) {
      e.transformer = { oldModel: names[1], newModel: names[2], beforeIdleW: +idle[1], afterIdleW: +idle[2],
        beforeLoadW: +load[1], afterLoadW: +load[2], loadPct: +rate[1], savingKwh };
      if (e.lossKwh !== undefined && savingKwh > e.lossKwh) {
        e.issues.push("变压器节电 " + savingKwh + " kWh 超出全院损耗 " + e.lossKwh + " kWh，须核实计量边界。");
      }
      e.diagnostics.push("建议将 " + names[1] + " 更换为 " + names[2] + "，需核对原设备负荷曲线与计费范围。");
    }
    e.sources.push({ id: "transformer", title: "变压器损耗与节电量", pages: pagesOf(xf, next) });
  }
  if (!e.transformer) e.missing.push("变压器损耗、负载率或节电量待核。");
  const platform = pages.find(p => p.compact.includes("数字能碳管理平台") && p.compact.includes("年节电率"));
  if (platform) {
    const match = /年节电率约?([\d.]+)%,年节水率约?([\d.]+)%/u.exec(platform.compact);
    if (match && +match[1] <= 100 && +match[2] <= 100) {
      e.platformPowerPct = field(match[1]);
      e.platformWaterPct = field(match[2]);
      e.issues.push(where(platform.n) + "平台按全院用能估算节电、节水，与分系统措施可能重叠，须去重。");
    }
    e.sources.push({ id: "platform", title: "能碳管理平台设计节约率", pages: [platform.n] });
  }
  const water = pages.find(p => p.compact.includes("能源计量器具配备率表"));
  const row = /^\d+\s+自来水\s+([\d \t.]+)$/mu.exec(water?.text ?? "")?.[1].split(/\s+/u).map(Number);
  if (row?.length === 12 && row[8] >= row[9]) {
    e.missingWaterMeters = row[8] - row[9];
    e.diagnostics.push("用水主要设备应装 " + row[8] + " 台表计，已装 " + row[9] + " 台，缺 " + e.missingWaterMeters + " 台。");
  }
  const rain = pages.find(p => p.compact.includes("安装节水阀件") && p.compact.includes("雨水"));
  if (water || rain) e.sources.push({ id: "water", title: "计量配置与节水潜力", pages: pagesOf(water, rain) });
  if (rain) e.missing.push("节水阀件及雨水回收需核实器具流量、集水面积、降雨时序和替代需求。");
}

export function extractAuditEvidence(input: readonly EnergyPdfPage[]): AuditEvidence {
  const pages = input.map(({ text }, i) => {
    const lines = text.normalize("NFKC").split(/\r?\n/u).map(line => line.trim()).join("\n");
    return { text: lines, compact: lines.replace(/\s+/gu, ""), n: i + 1 };
  });
  const normalized = pages[0]?.compact.replace(/能源审计报告[(]?([0-9]{4})年(?:度)?[)]?$/u, "能源审计报告($1至$1年度)") ?? "";
  const cover = /^(.{1,100}?)能源审计报告\((\d{4})[~至—–-](\d{4})年度\)/u.exec(normalized);
  if (!cover || +cover[2] > +cover[3] || +cover[3] - +cover[2] > 10 || !pages.some(p => /办公楼|办公建筑|办公系统/u.test(p.compact))) {
    throw new Error("未识别办公楼能源审计报告的项目名称或审计年度，请提供带封面、月账单及分项平衡表的原文。");
  }
  const issues: string[] = [];
  const { billPages, ...details } = extractBills(pages, cover[1], +cover[2], +cover[3], issues);
  const e: AuditEvidence = { ...details, projectName: cover[1], issues, missing: [], diagnostics: [],
    operatingHistory: details.annual.map(({ year }) => ({ year })), acUnits: [], officeDevices: [], lamps: [],
    sources: [{ id: "baseline", title: "报告封面及基准年电水账单", pages: [1, ...billPages] },
      { id: "bills", title: "电水逐月发票与年度合计", pages: billPages }] };
  checkBalance(pages, e);
  readSite(pages, e);
  operations(pages, e);
  readEquipment(pages, e);
  readOtherMeasures(pages, e);
  e.missing.push("需补充本次分项工程报价、改造后运维成本、托管金额和期限、融资税费及折现率。历史账单不能代替合同条款。");
  return e;
}
