import { utils } from "xlsx";
import { cashPayback, internalRate, netPresentValue } from "./finance-math.js";
import { studyInputSchema, type StudyInput } from "./office-study-input.js";
import { officeSurveyCoefficientDefaults } from "./office-survey-coefficients.js";
import type { PortfolioBenefit, PortfolioTier } from "./portfolio-input.js";
import { readEnergyWorkbook } from "./sourceDocuments.js";

const sheets = {
  前置: "测算前置条件", 表01: "表01-基础数据表", 表02: "表02-总投资估算表",
  表04: "表04-资金使用及筹措表", 表05: "表05-还本付息表", 表06: "表06-营业收入表",
  表07: "表07-运营成本表", 表08: "表08-项目公司资金来源与运用表", 抵扣: "表08-项目公司资金来源与运用表 (增值税抵扣)",
  表09: "表09-利润分配表", 表10: "表10-项目公司资本金现金流量表", 表11: "表11-项目公司全投资现金流量表",
};
type Sheet = keyof typeof sheets;
const yuan = (wan: number) => Number((wan * 10_000).toFixed(9));

// Only read fixed coordinates and cached values. Never evaluate formula text or open external links.
function openStudy(bytes: Uint8Array) {
  if (bytes.length > 24 * 1024 * 1024) throw new Error("测算工作簿超过 24 MB。");
  const workbook = readEnergyWorkbook(bytes, true);
  const inputs = workbook.SheetNames.filter(name => Object.values(sheets).includes(name.trim()));
  const data = new Map(inputs.map(name => [name.trim(), workbook.Sheets[name]["!data"]]));
  if (data.size !== inputs.length) throw new Error("测算表名称重复，请核对工作簿。");
  for (const name of Object.values(sheets)) {
    const rows = data.get(name);
    if (!rows || rows.length > 2000 || rows.some(row => row && row.length > 128)) {
      throw new Error("缺少工作表或范围异常，请核对辉县《测算.xlsx》的" + name + "。");
    }
  }
  const cell = (sheet: Sheet, address: string) => {
    const { r, c } = utils.decode_cell(address);
    return data.get(sheets[sheet])?.[r]?.[c];
  };
  function num(sheet: Sheet, address: string) {
    const item = cell(sheet, address);
    if (item?.t !== "n" || typeof item.v !== "number" || !Number.isFinite(item.v)) {
      throw new Error(sheet + " " + address + " 缺少有效数值，请在电子表格软件中重算并保存。");
    }
    return item.v;
  }
  function check(sheet: Sheet, address: string, expected: number, tolerance = 1e-7) {
    const value = num(sheet, address);
    if (!Number.isFinite(expected) || Math.abs(value - expected) > tolerance) {
      throw new Error(sheet + " " + address + " 与辉县测算口径或关联数据不一致，请核对并重算。");
    }
    return value;
  }
  function label(sheet: Sheet, address: string, expected: RegExp) {
    const value = cell(sheet, address)?.v;
    const text = typeof value === "string" ? value.normalize("NFKC").replace(/\s+/gu, "") : "";
    if (!expected.test(text)) throw new Error(sheet + " " + address + " 的项目、字段或单位不符合辉县测算模板。");
    return text;
  }
  return { cell, num, check, label };
}
type Cells = ReturnType<typeof openStudy>;

function readReference(book: Cells, budget: number, discountRatePct: number) {
  const { cell, num, check } = book;
  const equityFlows = [yuan(check("表10", "F29", -budget / 10_000))];
  const projectFlows = [yuan(check("表11", "E26", -budget / 10_000))];
  const original = cell("表10", "G17")?.f?.includes(sheets.抵扣);
  const vatSheet = original ? "抵扣" : "表08";
  for (let i = 0; i < 10; i++) {
    const op = "DEFGHIJKLM"[i], e = "GHIJKLMNOP"[i], p = "FGHIJKLMNO"[i];
    const income = check("表06", op + 5, num("表06", "G21"));
    const cost = [22, 23, 24, 25].reduce((sum, row) => sum + check("表07", op + row, num("表07", "D" + row)), 0);
    check("表07", op + 26, cost);
    check("表11", p + 5, income);
    check("表11", p + 11, cost);
    const vat = num("表08", e + 25) + num("表08", e + 26);
    check("表11", p + 13, vat);
    const project = check("表11", p + 17, income - cost - vat - num("表11", p + 16));
    projectFlows.push(yuan(check("表11", p + 26, project)));

    // The historical sensitivity sheet ends at year 9. Excel reads the two absent P cells as zero.
    const link = cell("表10", e + 17)?.f?.replace(/['$\s]/gu, "");
    const target = sheets[vatSheet].replace(/\s/gu, "") + "!" + e;
    if (link !== target + "25+" + target + "26") throw new Error("表10 " + e + "17 的增值税来源与测算模板不一致。");
    const absent = original && e === "P" && [25, 26].every(row => cell("抵扣", e + row)?.v == null);
    const equityVat = check("表10", e + 17, absent ? 0 : num(vatSheet, e + 25) + num(vatSheet, e + 26));
    check("表10", e + 5, income);
    check("表10", e + 13, cost);
    const tax = check("表10", e + 18, num("表11", p + 16));
    const equity = check("表10", e + 19, income - cost - equityVat - tax);
    equityFlows.push(yuan(check("表10", e + 29, equity)));
  }
  function metrics(sheet: "表10" | "表11", irr: string, npv: string, payback: string, flows: number[]) {
    const years = flows.slice(1);
    const rate = check(sheet, irr, internalRate(budget, years) / 100);
    check(sheet, npv, netPresentValue(budget, years, discountRatePct / 100) / 10_000);
    check(sheet, payback, cashPayback(budget, years));
    return rate * 100;
  }
  const equityIrr = metrics("表10", "F31", "F32", "F33", equityFlows);
  const projectIrr = metrics("表11", "E28", "E29", "E30", projectFlows);
  check("表10", "E24", equityIrr / 100);
  check("前置", "K5", projectIrr / 100);
  return { original, reference: { sourceId: "现金流", equityFlows, projectFlows, equityIrr, projectIrr } };
}

function financeValues({ num, check, label }: Cells) {
  const pct = (address: string) => String(Number((num("表01", address) * 100).toFixed(9)));
  check("表01", "D27", 1);
  check("表01", "D33", 0);
  check("表01", "D35", 0);
  check("表02", "G11", 0);
  check("表09", "C31", 0);
  check("表09", "E12", 0);
  check("表09", "E9", num("表02", "F14") / num("表01", "D6"));
  label("表09", "B36", /第5年亏损/u);
  label("表09", "B40", /第1年亏损/u);
  return {
    financeConstructionMonths: String(num("表01", "D5") * 12), financePayroll: String(yuan(num("表07", "D22"))),
    financeOtherConstructionPct: "10", contingencyPct: "5", financeWorkingCapital: "0", financeResidual: "0",
    financeOtherOperating: "0", financeManagement: "0", financeIncomeGrowthPct: "0", financeOperatingGrowthPct: "0",
    financeEquityPct: pct("D27"), financeShareholderDebt: "0", financeBankRatePct: pct("D34"),
    financeBankConstructionRatePct: String(num("表05", "C16") * 100), financeShareholderRatePct: pct("D32"),
    financeVatConstructionPct: pct("D57"), financeVatEquipmentPct: pct("D58"), financeVatOtherConstructionPct: pct("D59"),
    financeVatContingencyPct: "0", financeVatContingencyPaymentPct: pct("D60"),
    financeVatAdjustmentPct: String(num("表04", "C47") * 100), financeVatOutputPct: pct("D63"),
    financeVatMaintenancePct: pct("D64"), financeVatPowerPct: pct("D65"), financeVatUtilitiesPct: pct("G65"),
    financeVatOtherPct: "0", financeVatSurtaxPct: pct("D68"), financeIncomeTaxPct: pct("D71"),
    financeLossYears: "5", financeVatCreditMode: "carry", financeDepreciationYears: String(num("表01", "D6")),
  };
}

function basisNotes({ cell, num }: Cells, powerCost: number, waterCost: number) {
  const notes: string[] = [];
  for (const [label, row, unit] of [["用电", 32, "kWh"], ["用水", 33, "m³"]] as const) {
    const columns = [row - 6, row - 4, row - 2, row].map(r => "F" + r);
    if (columns.every(address => cell("表06", address)?.v != null)) {
      const [a, b, c, stated] = columns.map(address => num("表06", address));
      const mean = (a + b + c) / 3;
      if (Math.abs(mean - stated) > .5) {
        notes.push(`表06 F${row} 的${label}均值为 ${stated} ${unit}，按三年明细复算为 ${mean.toFixed(2)} ${unit}。请核对，基准仍取 2025 年。`);
      }
    }
  }
  const power = yuan(num("表06", "G32")), water = yuan(num("表06", "G33"));
  if (Math.abs(power - powerCost) > .005 || Math.abs(water - waterCost) > .005) {
    notes.push(`表06 G32:G33 托管收入所用电费、水费分别为 ${power.toFixed(2)}、${water.toFixed(2)} 元，表07 C39:D39 成本基数分别为 ${powerCost.toFixed(2)}、${waterCost.toFixed(2)} 元。复算保留各表原值，签约前须核对。`);
  }
  return notes;
}

export function readStudyWorkbook(bytes: Uint8Array): StudyInput {
  const book = openStudy(bytes);
  const { num, check, cell, label } = book;
  const projectName = label("表01", "B1", /^项目名称:辉县市?(?:市委市?)?政府(?:办公)?大院$/u).slice(5);
  for (const sheet of ["表06", "表07", "表10", "表11"] as const) {
    const column = sheet === "表06" || sheet === "表07" ? "A" : "B";
    if (label(sheet, column + 1, /^项目名称:/u).slice(5) !== projectName) throw new Error(sheet + " 项目名称不一致。");
    label(sheet, sheet === "表07" ? "A19" : column + 2, /单位:万元/u);
  }
  label("前置", "D7", /设备购置费\(万元\)/u);
  label("表01", "E19", /^万元$/u);
  label("表02", "B2", /单位:万元/u);
  label("表06", "E30", /^kW[·⋅]?h$/iu);
  label("表06", "E31", /^m3$/iu);
  const year = typeof cell("表06", "C30")?.v === "number" ? check("表06", "C30", 2025)
    : Number(label("表06", "C30", /^2025$/u));
  const electricityKwh = num("表06", "F30"), waterM3 = num("表06", "F31");
  check("表07", "C55", waterM3);
  const analysisYears = check("表01", "D6", 10);
  const discount = /\bNPV\((\d+(?:\.\d+)?)%,/iu.exec(cell("表11", "E29")?.f ?? "");
  if (!discount) throw new Error("表11 E29 缺少可核对的净现值折现率。");
  const discountRatePct = Number(discount[1]);
  const engineering = [9, 10, 11, 12, 13, 14].reduce((sum, i) => sum + num("前置", "D" + i), 0);
  check("前置", "D8", engineering);
  label("前置", "B12", /监测/u);
  check("前置", "D12", 0);
  check("表01", "D9", engineering);
  check("表01", "D10", 0);
  check("表01", "D11", engineering);
  check("表01", "D14", engineering * .1);
  check("表01", "D15", engineering * 1.1 * .05);
  check("表01", "D16", 0);
  check("表01", "D17", 0);
  check("表02", "E6", 0);
  check("表02", "E7", engineering);
  const budget = yuan(check("表01", "D19", engineering * 1.1 * 1.05));
  check("表02", "E14", budget / 10_000);
  check("前置", "L3", budget / 10_000);
  const { original, reference } = readReference(book, budget, discountRatePct);

  const powerPrice = num("表07", "C42"), waterPrice = num("表07", "C53");
  const lighting = check("表07", "C46", num("表07", "C50") * (1 - num("表07", "C48") / num("表07", "C47")));
  const transformer = num("表07", "C51");
  const solarKw = num("前置", "F10");
  const generationKwh = check("前置", "N22", solarKw * num("前置", "M22"));
  const solar = check("表07", "C44", check("前置", "P22", generationKwh * num("前置", "O22")));
  check("前置", "D10", solarKw * num("前置", "Q22") / 10);
  const water = check("表07", "C54", waterM3 * num("表07", "C56"));
  const power = check("表07", "C43", lighting + transformer + solar);
  if (power > electricityKwh || water > waterM3 || [solarKw, lighting, transformer, solar, water, powerPrice, waterPrice].some(n => n <= 0)) {
    throw new Error("请核对表07节约量、基准用量及能源单价。");
  }
  const baselinePowerCost = yuan(num("表07", "C39")), baselineUtilitiesCost = yuan(num("表07", "D39"));
  check("表07", "D23", check("表07", "C38", (baselinePowerCost - power * powerPrice) / 10_000));
  check("表07", "D24", check("表07", "D38", (baselineUtilitiesCost - water * waterPrice) / 10_000));
  const utilities = check("表06", "D21", num("表06", "G32") + num("表06", "G33"));
  const payroll = check("表07", "D22", num("表06", "E21"));
  const annualServiceFee = yuan(check("表06", "G21", utilities + payroll + num("表06", "F21")));
  const projectMaintenance = yuan(num("表07", "D25"));
  const factors = officeSurveyCoefficientDefaults({ baselineYear: String(year), projectAddress: "河南省辉县市" });
  const grid = Number(factors.electricityCarbonFactor.value);
  const electric = (kwh: number, pv = false): PortfolioBenefit => ({
    driver: pv ? "pv_electricity" : "electricity", annualElectricitySavingKwh: kwh,
    annualRevenue: kwh * powerPrice, annualCarbonReductionTons: kwh * grid / 1000,
  });
  const tier = (id: string, row: number, match: RegExp, name: string, source: string, benefit: PortfolioBenefit): PortfolioTier => {
    label("前置", "B" + row, match);
    const investment = yuan(num("前置", "D" + row));
    if (investment <= 0) throw new Error("测算前置条件 D" + row + " 缺少正数投资估算。");
    return { id, measureId: id, name, investment, annualOperatingCost: 0,
      sourceIds: ["工程估算", source, "运营", ...(benefit.annualElectricitySavingKwh !== undefined ? ["排放"] : [])], benefits: [benefit] };
  };
  const tiers: PortfolioTier[] = [
    tier("lighting", 9, /照明/u, "照明系统优化", "照明", electric(lighting)),
    { ...tier("solar-pv", 10, /光伏/u, "屋顶分布式光伏", "光伏", electric(solar, true)),
      capacity: solarKw, capacityUnit: "kWp", pv: { generationKwh, capacityKw: solarKw } },
    tier("rainwater", 11, /雨水/u, "雨水回收节水", "雨水", {
      driver: "water", annualWaterSavingM3: water, annualRevenue: water * waterPrice, annualCarbonReductionTons: 0 }),
    // The investment is in the quote. No verified heat baseline or contract proceeds are linked to this measure.
    tier("heating-climate-compensation", 13, /供热/u, "供热气候补偿", "供热", {
      driver: "heat", annualRevenue: 0, annualCarbonReductionTons: 0 }),
    tier("transformer-efficiency", 14, /S20-100/u, "S20-100 变压器更换", "变压器", electric(transformer)),
  ];
  return studyInputSchema.parse({
    projectName, year, electricityKwh, waterM3, baselineSourceId: "基线",
    boundary: "院区电力、自来水及水电运维托管。光伏限发部分无收益，供热另行核定，汽油不计入。",
    portfolio: { finance: { analysisYears, discountRatePct }, constraints: { budget, minElectricitySavingKwh: electricityKwh * .05 },
      tiers, sensitivity: false, waterPricePerM3: waterPrice },
    financialReview: { sourceId: "财务", projectMaintenance, values: financeValues(book),
      contract: { type: "entrusted", sourceId: "运营", annualServiceFee, baselinePowerCost, baselineUtilitiesCost },
      costs: tiers.map(t => ({ tierId: t.id, sourceId: "工程估算", construction: 0 })) },
    reference,
    sources: [
      { id: "基线", kind: "actual", title: "表06 C30:F31 的 2025 年电水记录。" },
      { id: "工程估算", kind: "estimate", title: "测算前置条件 D9:D14 含税设备投资估算，表01 D9:D19 建安费为零，金额由万元换算为元。" },
      { id: "运营", kind: "estimate", title: "表06 D21:G21 年托管费，表07 D22:D25、C38:D39、C42、C53 人员、能源及运维费用与单价。" },
      { id: "照明", kind: "estimate", title: "表07 C46:C50 按功率降幅及照明电量测算。" },
      { id: "光伏", kind: "design", title: "测算前置条件 F10、M22:Q22 装机、利用小时、自用率及单价，表07 C44 仅计自用电。" },
      { id: "雨水", kind: "design", title: "表07 C52:C56 按设计节水率估算。" },
      { id: "供热", kind: "estimate", title: "测算前置条件 D13 供热气候补偿投资，缺少实测用热基准和结算依据。" },
      { id: "变压器", kind: "estimate", title: "表07 C51 变压器节电量，需核对原始测量记录及计量边界。" },
      { id: "排放", kind: "assumption", title: "项目因子库，河南电力 " + grid + " kgCO₂/kWh，待核实。" },
      { id: "财务", kind: "estimate", title: "表01 工期及费税、表02 投资、表04 C47、表08 留抵结转、表09 摊销、表11 E29 折现率。" },
      { id: "现金流", kind: "estimate", title: "上传表10 F29:P29、F31 资本金与表11 E26:O26、E28 全投资税后现金流及 IRR。" },
    ],
    notes: [
      "按表01 总投资设预算。年减少购电量至少为基准年用电量的 5%，仅为比选假设，未列为合同目标。",
      "前置条件费用为工程估算，尚无签认分档报价。D12 监测投资为零，未列为免费措施。其他建设费按工程费 10%，预备费按两项之和的 5%。",
      "各组合沿用表06 托管费及表07 的原水电费基数。项目公共运维每年 " + projectMaintenance + " 元只计一次，未另计分项新增运维。",
      ...basisNotes(book, baselinePowerCost, baselineUtilitiesCost),
      "供热仅计工程投资。表06 G21 未单列供热收益，缺少实测用热基准及结算依据，节热量与减碳贡献暂不计入比选。",
      "仅计减少购电的运行减碳。光伏自用与节电按原表相加，须核对逐时消纳及变压器损耗计量边界。雨水节水率及未列示的设备数量待核。",
      original ? "上传表10 第17行引用增值税抵扣分表，首年含负税且第10年引用空列。比选采用表08 留抵结转，保留原表现金流供对照。"
        : "表10 第17行引用表08 应缴增值税及附加，按留抵结转口径复核。",
    ],
  });
}
