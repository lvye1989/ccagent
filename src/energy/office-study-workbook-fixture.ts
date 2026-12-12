import { utils, write, type CellObject, type WorkSheet } from "xlsx";
import { cashPayback, internalRate, netPresentValue } from "./finance-math.js";

// Build a small workbook of numeric caches only. No local user files or live spreadsheet engine required.
export function fixture(original = true, patch?: (base: WorkSheet, cost: WorkSheet, equity: WorkSheet, service: WorkSheet) => void) {
  const workbook = utils.book_new();
  const cell = (v: number, f?: string): CellObject => ({ t: "n", v, ...(f && { f }) });
  function sheet(name: string, values: Record<string, string | number | CellObject>) {
    const s: WorkSheet = { "!ref": "A1:Q72" };
    for (const [address, item] of Object.entries(values)) {
      s[address] = typeof item === "number" ? cell(item) : typeof item === "string" ? { t: "s", v: item } : item;
    }
    utils.book_append_sheet(workbook, s, name);
    return s;
  }
  const project = "项目名称：辉县政府大院", money = "单位：万元";
  const capital = 41.9958, payroll = 4.94, income = 21.4811333333333, water = 1.3435875, electricity = 3.78412582455926;
  const costs = payroll + electricity + water + 4, tax = .8336533326218314, annual = income - costs - tax;
  const vat = [ -3.503567723631325, ...Array<number>(8).fill(.3800805699466586), 0 ];
  const equityFlows = vat.map(value => annual - (original ? value : 0));
  const projectFlows = Array<number>(10).fill(annual);
  const rate = internalRate(capital, projectFlows) / 100, equityRate = internalRate(capital, equityFlows) / 100;
  sheet("测算前置条件", { D7: "设备购置费（万元）", D8: 36.36, B9: "照明", D9: 7.4, B10: "光伏", D10: 23.76,
    F10: 88, B11: "雨水回收", D11: 1, B12: "监测", D12: 0, B13: "供热", D13: 1.2, B14: "S20-100", D14: 3,
    M22: 1100, N22: 96800, O22: .805, P22: 77924, Q22: 2.7, K5: rate, L3: capital });
  const base = sheet("表01-基础数据表", { B1: project, D5: .25, D6: 10, E19: "万元", D9: 36.36, D10: 0, D11: 36.36,
    D14: 3.636, D15: 1.9998, D16: 0, D17: 0, D19: capital, D27: 1, D32: .035, D33: 0, D34: .032, D35: 0,
    D57: .13, D58: .13, D59: .13, D60: .13, D63: .06, D64: .09, D65: .13, G65: .09, D68: .12, D71: .25 });
  sheet("表02-总投资估算表", { B2: money, E6: 0, E7: 36.36, E14: capital, F14: 37.39449026548674, G11: 0 });
  sheet("表04-资金使用及筹措表", { C47: .09 });
  sheet("表05-还本付息表", { C16: .06 });
  const service = sheet("表06-营业收入表", { A1: project, A2: money, E30: "kW·h", E31: "m³", C30: "2025",
    F30: 136451, F31: 4025, D21: 11.1333333333333, E21: payroll, F21: 5.4078, G21: income, G32: 9.72, G33: 1.4133333333333 });
  const cost = sheet("表07-运营成本表 ", { A1: project, A19: money, C38: electricity, D38: water, C39: 9.72, D39: 1.41,
    C42: .6818, C43: 87061.80955471894, C44: 77924, C46: 6740.80955471894, C47: 46.218, C48: 23.484, C50: 13704,
    C51: 2397, C53: 5.5, C54: 120.75, C55: 4025, C56: .03 });
  const main = "表08-项目公司资金来源与运用表", other = main + " (增值税抵扣)";
  const carry = sheet(main, {}), sensitivity = sheet(other, {});
  sheet("表09-利润分配表 ", { C31: 0, E12: 0, E9: 3.739449026548674, B36: "弥补第5年亏损", B40: "弥补第1年亏损" });
  const equity = sheet("表10-项目公司资本金现金流量表", { B1: project, B2: money, F29: -capital, F31: equityRate,
    E24: equityRate, F32: netPresentValue(capital, equityFlows, .042), F33: cashPayback(capital, equityFlows) });
  const full = sheet("表11-项目公司全投资现金流量表", { B1: project, B2: money, E26: -capital, E28: rate,
    E29: cell(netPresentValue(capital, projectFlows, .042), "E26+NPV(4.2%,F26:O26)"), E30: cashPayback(capital, projectFlows) });
  for (let i = 0; i < 10; i++) {
    const op = "DEFGHIJKLM"[i], p = "FGHIJKLMNO"[i], e = "GHIJKLMNOP"[i];
    service[op + 5] = cell(income);
    [payroll, electricity, water, 4, costs].forEach((value, row) => { cost[op + (22 + row)] = cell(value); });
    carry[e + 25] = carry[e + 26] = cell(0);
    if (i < 9) { sensitivity[e + 25] = cell(vat[i]); sensitivity[e + 26] = cell(0); }
    full[p + 5] = cell(income);
    full[p + 11] = cell(costs);
    full[p + 13] = cell(0);
    full[p + 16] = cell(tax);
    full[p + 17] = full[p + 26] = cell(annual);
    const link = "'" + (original ? other : main) + "'!" + e;
    equity[e + 5] = cell(income);
    equity[e + 13] = cell(costs);
    equity[e + 17] = cell(original ? vat[i] : 0, link + "25+" + link + "26");
    equity[e + 18] = cell(tax);
    equity[e + 19] = equity[e + 29] = cell(equityFlows[i]);
  }
  patch?.(base, cost, equity, service);
  return write(workbook, { type: "buffer", bookType: "xlsx" }) as Uint8Array;
}
