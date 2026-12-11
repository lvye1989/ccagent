import { cashPayback, internalRate, netPresentValue } from "./finance-math.js";
import { projectOperations, type ProjectionInputs } from "./finance-projection.js";
import { officeFinanceWorkbookInvestmentReference } from "./finance-workbook-defaults.js";
import type { FinanceSection } from "./finance.js";

type Operation = ReturnType<typeof projectOperations>[number];
const NUMERIC_TOLERANCE = 1e-10;
const normalized = (value: number) => Math.abs(value) < NUMERIC_TOLERANCE ? 0 : Number.isFinite(value) ? value : null;
const total = (entries: number[]) => entries.length ? entries.reduce((sum, value) => sum + value, 0) : NaN;
const seriesRow = (label: string, values: number[], mode: "sum" | "last" | "first" = "sum", unit = "元"): FinanceSection["rows"][number] => {
  const result = mode === "last" ? values.at(-1) : mode === "first" ? values[0] : total(values);
  return { label, unit, values: [normalized(result ?? NaN), ...values.map(normalized)] };
};

type FinanceScheduleInputs = {
  projection: ProjectionInputs; operations: Operation[]; schedule: number[]; discount: number;
  constructionCosts: number[]; engineeringItems: [string, number][]; engineeringSplit: FinanceSection; constructionVat: number;
  annualSavings: readonly (readonly [label: string, amount: number])[];
  workbookLayout?: boolean;
  workbookInvestmentTax?: { engineering: number; construction: number; equipment: number; otherConstruction: number; contingency: number };
};

export function financeSchedules(input: FinanceScheduleInputs): FinanceSection[] {
  const { projection, operations, schedule, discount, constructionCosts, engineeringItems, engineeringSplit, constructionVat, annualSavings } = input;
  const { investment } = projection;
  const [construction, equipment] = constructionCosts;
  const periodNames = operations.map((_, index) => `第${index + 1}年`);
  const yearColumns = ["合计", ...periodNames];
  const year = (label: string, collect: (row: Operation) => number, mode?: "sum" | "last" | "first") => seriesRow(label, operations.map(collect), mode);
  const capital = (label: string, value: number) => seriesRow(label, schedule.map(share => value * share / 100));
  const atStart = (label: string, start: number, collect: (row: Operation) => number, mode?: "sum" | "last" | "first") =>
    seriesRow(label, [start, ...operations.map(collect)], mode);
  const initialGross = investment.unleveredInvestment;
  const investmentRows: FinanceSection["rows"] = [
    ["工程费（含税）", investment.engineering],
    ...engineeringItems,
    ["建安工程费", construction ?? NaN],
    ["设备购置费", equipment ?? NaN],
    ["工程建设其他费用", investment.otherConstruction],
    ["基本预备费", investment.contingency],
    ["建设投资", investment.capital],
    ["建设期利息", investment.interest],
    ["流动资金", investment.workingCapital],
    ["动态总投资", investment.total],
    ["建设期进项税", constructionVat],
  ].map(([label, value]) => ({ label: String(label), unit: "元", values: [normalized(Number(value))],
    ...((label === "建安工程费" || label === "设备购置费") && { pending: true }) }));
  investmentRows.push(...annualSavings.map(([label, amount]) => ({ label, unit: "元/年", values: [normalized(amount)], pending: true })));
  const beforeTaxProject = operations.map(row => row.beforeTaxProjectFlow);
  const afterTaxProject = operations.map(row => row.projectFlow);
  const equityFlow = operations.map(row => row.equityFlow);
  const sensitivityMetrics = (rows: Operation[]) => {
    const projectValues = rows.map(row => row.projectFlow);
    return [total(rows.map(row => row.netProfit)), netPresentValue(initialGross, projectValues, discount),
      cashPayback(initialGross, projectValues), internalRate(investment.equity, rows.map(row => row.equityFlow)), internalRate(initialGross, projectValues)].map(normalized);
  };
  const alternateVat = projectOperations({ ...projection, initialVatCredit: projection.initialVatCredit > 0 ? 0 : constructionVat });

  const sections: FinanceSection[] = [
    { id: "investment", label: "总投资估算表", columns: ["金额"], rows: investmentRows },
    engineeringSplit,
    { id: "plan", label: "投资计划表", columns: ["合计", ...schedule.map((_, index) => `第${index + 1}月`)], rows: [
      seriesRow("当月完成投资比例", schedule, "sum", "%"),
      capital("工程费（含税）", investment.engineering), capital("工程建设其他费用", investment.otherConstruction),
      capital("基本预备费", investment.contingency), capital("建设期利息", investment.interest), capital("流动资金", investment.workingCapital),
      capital("投资额合计", investment.total),
    ] },
    { id: "funding", label: "资金使用及筹措表", columns: ["合计", ...schedule.map((_, index) => `第${index + 1}月`)], rows: [
      capital("资金需求", investment.total), capital("资本金投入", investment.equity),
      capital("银行借款", investment.bank), capital("股东借款", investment.shareholderDebt),
      capital("资金筹措", investment.equity + investment.bank + investment.shareholderDebt),
      capital("资金余额", investment.equity + investment.bank + investment.shareholderDebt - investment.total),
      capital("建安工程付款", construction ?? NaN), capital("设备购置付款", equipment ?? NaN),
      capital("其他建设费用付款", investment.otherConstruction), capital("预备费付款", investment.contingency),
      capital("建设期进项税", constructionVat),
    ] },
    { id: "debt", label: "还本付息表", columns: yearColumns, rows: [
      year("银行借款期初余额", row => row.bank.opening, "first"), year("银行归还本金", row => row.bank.principal),
      year("银行贷款利息", row => row.bank.interest), year("银行借款期末余额", row => row.bank.closing, "last"),
      year("股东借款期初余额", row => row.shareholder.opening, "first"), year("股东借款归还本金", row => row.shareholder.principal),
      year("股东借款利息", row => row.shareholder.interest), year("股东借款期末余额", row => row.shareholder.closing, "last"),
      year("当期还本付息", row => row.principal + row.interest),
    ] },
    { id: "income", label: "营业收入表", columns: yearColumns, rows: [
      year("托管能源费收入（含税）", row => row.grossIncome), year("收入销项增值税", row => row.outputVat), year("营业收入（不含税）", row => row.netIncome),
    ] },
    { id: "operating-costs", label: "运营成本表", columns: yearColumns, rows: [
      year("人员工资及福利", row => row.payroll), year("电费（含税）", row => row.power), year("水、气、暖费（含税）", row => row.utilities),
      year("维修运维费（含税）", row => row.maintenance), year("其他运营成本（含税）", row => row.other),
      year("项目公司管理费", row => row.management), year("运营成本（含税）", row => row.grossOperating), year("运营成本（不含税）", row => row.netOperating),
    ] },
    { id: "sources-and-uses", label: "项目公司资金来源与运用表", columns: ["合计", "建设期", ...periodNames], rows: [
      atStart("资本金", investment.equity, () => 0), atStart("银行借款", investment.bank, () => 0),
      atStart("股东借款", investment.shareholderDebt, () => 0), atStart("营业收入（含税）", 0, row => row.grossIncome),
      atStart("回收流动资金及残值", 0, row => row.recovery + row.residualIncome),
      atStart("资金来源小计", investment.equity + investment.bank + investment.shareholderDebt, row => row.grossIncome + row.recovery + row.residualIncome),
      atStart("建设投资及流动资金", initialGross, () => 0), atStart("建设期利息", investment.interest, () => 0),
      atStart("运营成本及管理费（含税）", 0, row => row.grossOperating + row.management),
      atStart("归还本金", 0, row => row.principal), atStart("支付利息", 0, row => row.interest),
      atStart("增值税及附加", 0, row => row.vatPayable + row.surtax), atStart("企业所得税", 0, row => row.companyTax), atStart("股东分红", 0, row => row.dividends),
      atStart("资金运用小计", investment.total, row => row.grossOperating + row.management + row.principal + row.interest + row.vatPayable + row.surtax + row.companyTax + row.dividends),
      atStart("累计资金盈余", investment.equity + investment.bank + investment.shareholderDebt - investment.total, row => row.cashBalance, "last"),
    ] },
    { id: "vat", label: "项目公司增值税计算表", columns: yearColumns, rows: [
      year("期初待抵扣进项税", row => row.openingVatCredit, "first"), year("当年进项税", row => row.inputVat),
      year("当年销项税", row => row.outputVat), year("应纳增值税", row => row.vatPayable),
      year("期末待抵扣进项税", row => row.carriedVat, "last"), year("增值税附加", row => row.surtax),
    ] },
    { id: "profit", label: "利润分配表", columns: yearColumns, rows: [
      year("营业收入（不含税）", row => row.netIncome), year("运营成本（不含税）", row => row.netOperating),
      year("资产摊销", row => row.depreciation), year("财务费用", row => row.interest), year("增值税附加", row => row.surtax),
      year("项目公司管理费用", row => row.management), year("利润总额", row => row.companyPretax),
      year("税前弥补亏损", row => Math.max(0, row.companyPretax) - row.companyTaxable),
      year("调整后应纳税所得额", row => row.companyTaxable), year("企业所得税", row => row.companyTax), year("净利润", row => row.netProfit),
      year("期初未分配利润", row => row.openingRetainedProfit, "first"), year("可分配利润（提取前）", row => row.availableProfit, "last"),
      year("盈余公积提取", row => row.reserve), year("可供股东分配利润", row => row.availableDistribution, "last"),
      year("实际分红", row => row.dividends), year("期末未分配利润", row => row.retainedProfit, "last"),
    ] },
    { id: "equity", label: "资本金现金流量表", columns: ["合计", "建设期", ...periodNames], rows: [
      atStart("营业收入（含税）", 0, row => row.grossIncome), atStart("回收流动资金及残值", 0, row => row.recovery + row.residualIncome),
      atStart("资本金投入", investment.equity, () => 0), atStart("运营成本和管理费", 0, row => row.grossOperating + row.management),
      atStart("借款还本付息", 0, row => row.principal + row.interest), atStart("增值税及附加", 0, row => row.vatPayable + row.surtax),
      atStart("企业所得税", 0, row => row.companyTax), atStart("税前净现金流量", -investment.equity, row => row.beforeIncomeTaxEquityFlow),
      atStart("税后净现金流量", -investment.equity, row => row.equityFlow), atStart("税后累计现金流量", -investment.equity, row => row.equityCumulative, "last"),
    ] },
    { id: "full-investment", label: "全投资现金流量表", columns: ["合计", "建设期", ...periodNames], rows: [
      atStart("建设投资", investment.capital, () => 0), atStart("投入流动资金", investment.workingCapital, () => 0),
      atStart("营业收入（含税）", 0, row => row.grossIncome), atStart("回收流动资金及残值", 0, row => row.recovery + row.residualIncome),
      atStart("运营成本和管理费", 0, row => row.grossOperating + row.management), atStart("增值税及附加", 0, row => row.vatPayable + row.surtax),
      atStart("税前净现金流量", -initialGross, row => row.beforeTaxProjectFlow), atStart("调整所得税", 0, row => row.unleveredTax),
      atStart("税后净现金流量", -initialGross, row => row.projectFlow), atStart("累计净现金流量", -initialGross, row => row.projectCumulative, "last"),
      { label: "税前净现值", unit: "元", values: [normalized(netPresentValue(initialGross, beforeTaxProject, discount))] },
      { label: "税后净现值", unit: "元", values: [normalized(netPresentValue(initialGross, afterTaxProject, discount))] },
      { label: "资本金净现值", unit: "元", values: [normalized(netPresentValue(investment.equity, equityFlow, discount))] },
    ] },
    { id: "vat-comparison", label: "建设期进项税抵扣对比", columns: ["合计", "建设期", ...periodNames], rows: [
      atStart(projection.initialVatCredit > 0 ? "抵扣后净现金流" : "当前净现金流", -initialGross, row => row.projectFlow),
      seriesRow(projection.initialVatCredit > 0 ? "无建设期抵扣净现金流" : "结转抵扣净现金流", [-initialGross, ...alternateVat.map(row => row.projectFlow)]),
    ] },
    { id: "participant", label: "投资各方现金流量表", columns: ["合计", "建设期", ...periodNames], rows: [
      atStart("资本金投资者现金流", -investment.equity, row => row.dividends),
      atStart("银行资金现金流", -investment.bank, row => row.bank.principal + row.bank.interest),
      atStart("股东借款现金流", -investment.shareholderDebt, row => row.shareholder.principal + row.shareholder.interest),
      atStart("项目公司资金盈余", 0, row => row.cashBalance, "last"),
    ] },
    { id: "sensitivity", label: "敏感性分析", columns: ["净利润（元）", "净现值（元）", "回收期（年）", "资本金IRR（%）", "全投资IRR（%）"], rows: [
      { label: "基准", unit: "", values: sensitivityMetrics(operations) },
      { label: "收入下降10%", unit: "", values: sensitivityMetrics(projectOperations(projection, 0.9, 1)) },
      { label: "运营成本上升5%", unit: "", values: sensitivityMetrics(projectOperations(projection, 1, 1.05)) },
    ] },
  ];
  return input.workbookLayout ? workbookFinanceSchedules(input, sections) : sections;
}

function workbookFinanceSchedules(input: FinanceScheduleInputs, standard: FinanceSection[]): FinanceSection[] {
  const { projection, operations, schedule, discount, constructionCosts, constructionVat, annualSavings, workbookInvestmentTax: tax } = input;
  const { investment } = projection;
  const [construction = NaN, equipment = NaN] = constructionCosts;
  const reference = officeFinanceWorkbookInvestmentReference;
  const existing = (id: string, label: string): FinanceSection => ({ ...standard.find(section => section.id === id)!, label });
  const yearly = ["合计", ...operations.map((_, index) => `第${index + 1}年`)];
  const byPhase = ["合计", "建设期", ...yearly.slice(1)];
  const periodRow = (label: string, initial: number, get: (row: Operation, index: number) => number, mode?: "sum" | "last") =>
    seriesRow(label, [initial, ...operations.map(get)], mode);
  const quarterShares = schedule.length ? Array.from({ length: Math.max(2, Math.ceil(schedule.length / 3)) }, (_, index) =>
    schedule.slice(index * 3, index * 3 + 3).reduce((sum, share) => sum + share, 0)) : [];
  const quarterly = (label: string, amount: number) => seriesRow(label, quarterShares.map(share => share === 0 ? 0 : amount * share / 100));
  const incomeSources = (row: Operation) => row.grossIncome + row.recovery + row.residualIncome;
  const investmentRows = [
    ["工程费用", investment.engineering, tax?.engineering, reference.engineering],
    ["建安工程费", construction, tax?.construction, reference.construction],
    ["设备购置费", equipment, tax?.equipment, reference.equipment],
    ["工程建设其他费", investment.otherConstruction, tax?.otherConstruction, reference.otherConstruction],
    ["预备费", investment.contingency, tax?.contingency, reference.contingency],
    ["建设期利息", investment.interest, 0, reference.interest],
    ["流动资金", investment.workingCapital, 0, reference.workingCapital],
    ["项目总投资", investment.total, tax && tax.engineering + tax.otherConstruction + tax.contingency, reference.total],
  ] as const;
  const funding = existing("funding", "表04-1 资金使用及筹措表");
  const income = existing("income", "表06-1 营业收入表");
  const costs = existing("operating-costs", "表07 运营成本表");
  const profit = existing("profit", "表09-1 项目公司利润分配表");
  const capitalRaised = investment.equity + investment.bank + investment.shareholderDebt;
  const uses = (row: Operation) => row.grossOperating + row.management + row.principal + row.interest + row.vatPayable + row.surtax + row.companyTax + row.dividends;

  // The workbook comparison realizes opening construction VAT in year one. Its adjustment does not change base income tax.
  const workbookVat = (row: Operation, index: number) => row.outputVat - row.inputVat - (index === 0 ? constructionVat : 0);
  const workbookVatAndSurtax = (row: Operation, index: number) => workbookVat(row, index) * (1 + projection.surtax);
  const ordinaryVatAndSurtax = (row: Operation) => row.vatPayable + row.surtax;
  const cashFlowAdjustment = (row: Operation, index: number) => ordinaryVatAndSurtax(row) - workbookVatAndSurtax(row, index);
  const capitalAfterTax = operations.map((row, index) => row.equityFlow + cashFlowAdjustment(row, index));
  const capitalBeforeTax = operations.map((row, index) => row.beforeIncomeTaxEquityFlow + cashFlowAdjustment(row, index));
  const cumulative = (label: string, investmentAmount: number, cashFlows: number[]) => {
    let balance = -investmentAmount;
    return seriesRow(label, [balance, ...cashFlows.map(flow => balance += flow)], "last");
  };
  const indicator = (label: string, unit: string, value: number) => ({ label, unit, values: [normalized(value)] });
  const cashFlowIndicators = (name: string, initial: number, beforeTax: number[], afterTax: number[]) => [
    indicator(`${name}IRR（所得税前）`, "%", internalRate(initial, beforeTax)),
    indicator(`${name}IRR（所得税后）`, "%", internalRate(initial, afterTax)),
    indicator("投资回收期（所得税前）", "年", cashPayback(initial, beforeTax)),
    indicator("投资回收期（所得税后）", "年", cashPayback(initial, afterTax)),
    indicator("净现值（所得税后）", "元", netPresentValue(initial, afterTax, discount)),
  ];
  const projectCashFlow = (id: string, label: string, applyWorkbookVat: boolean): FinanceSection => {
    const initial = investment.unleveredInvestment;
    const vat = applyWorkbookVat ? workbookVatAndSurtax : ordinaryVatAndSurtax;
    const beforeTax = operations.map((row, index) => row.beforeTaxProjectFlow + (applyWorkbookVat ? cashFlowAdjustment(row, index) : 0));
    const afterTax = beforeTax.map((before, index) => before - operations[index]!.unleveredTax);
    return { id, label, columns: byPhase, rows: [
      periodRow("现金流入", 0, incomeSources),
      periodRow("营业收入（含税）", 0, row => row.grossIncome), periodRow("回收固定资产余值", 0, row => row.residualIncome),
      periodRow("回收流动资金", 0, row => row.recovery),
      periodRow("现金流出", initial, (row, index) => row.grossOperating + row.management + vat(row, index)),
      periodRow("建设投资（含税）", investment.capital, () => 0), periodRow("流动资金", investment.workingCapital, () => 0),
      periodRow("运营成本（含税）", 0, row => row.grossOperating + row.management), periodRow("增值税金及附加", 0, vat),
      seriesRow("所得税前净现金流量", [-initial, ...beforeTax]), cumulative("累计所得税前净现金流量", initial, beforeTax),
      periodRow("调整所得税", 0, row => row.unleveredTax), seriesRow("调整所得税后净现金流量", [-initial, ...afterTax]),
      cumulative("累计所得税后净现金流量", initial, afterTax), ...cashFlowIndicators("全投资", initial, beforeTax, afterTax),
    ] };
  };
  const annualSaving = (label: string, source: string, workbookAmount: number) => {
    const amount = annualSavings.find(([name]) => source === name)?.[1];
    return amount !== undefined && Number.isFinite(amount)
      ? { label, unit: "元/年", values: [normalized(amount)] }
      : { label: `${label}（原表默认值）`, unit: "元/年", values: [workbookAmount] };
  };

  return [
    existing("engineering-split", "测算前置条件"),
    { id: "investment", label: "表02 投资估算表", columns: ["本期含税金额", "本期不含税金额", "本期增值税", "原测算表含税金额"],
      rows: investmentRows.map(([label, amount, vat, source]) => ({ label, unit: "元", pending: true,
        values: [normalized(amount), normalized(amount - (vat ?? NaN)), normalized(vat ?? NaN), source] })) },
    { id: "plan", label: "表03 投资计划表", columns: ["合计", ...quarterShares.map((_, index) => `第${index + 1}季度`)], rows: [
      seriesRow("投资比例", quarterShares, "sum", "%"), quarterly("工程费用", investment.engineering),
      quarterly("建安工程费", construction), quarterly("设备购置费", equipment), quarterly("工程建设其他费", investment.otherConstruction),
      quarterly("预备费", investment.contingency), quarterly("建设期利息", investment.interest), quarterly("流动资金", investment.workingCapital),
      quarterly("资本金投入", investment.equity), quarterly("完成投资额合计", investment.total),
    ] },
    funding,
    existing("debt", "表05 还本付息表"),
    income,
    { ...costs, rows: [...costs.rows, annualSaving("节约电费", "可兑现年节约电费", 59_358.7417544074),
      annualSaving("节约水费", "预计年节约水费", 664.125)] },
    { id: "sources-and-uses", label: "表08-1 项目公司资金来源与运用表", columns: byPhase, rows: [
      periodRow("资金来源", capitalRaised, incomeSources), periodRow("资本金", investment.equity, () => 0),
      periodRow("银行贷款", investment.bank, () => 0), periodRow("股东借款", investment.shareholderDebt, () => 0),
      periodRow("运营收入（含税）", 0, row => row.grossIncome), periodRow("回收固定资产残值", 0, row => row.residualIncome),
      periodRow("回收流动资金", 0, row => row.recovery), periodRow("资金运用", investment.total, uses),
      periodRow("工程投资（含税）", investment.capital, () => 0), periodRow("建安工程费", construction, () => 0),
      periodRow("设备购置费", equipment, () => 0), periodRow("工程建设其他费", investment.otherConstruction, () => 0),
      periodRow("预备费", investment.contingency, () => 0), periodRow("建设期利息", investment.interest, () => 0),
      periodRow("流动资金", investment.workingCapital, () => 0), periodRow("项目公司运营期管理费", 0, row => row.management),
      periodRow("贷款还本付息", 0, row => row.principal + row.interest), periodRow("本金偿还", 0, row => row.principal),
      periodRow("利息", 0, row => row.interest), periodRow("运营成本（含税）", 0, row => row.grossOperating),
      periodRow("增值税", 0, row => row.vatPayable), periodRow("增值税附加税", 0, row => row.surtax),
      periodRow("所得税", 0, row => row.companyTax), periodRow("股东分红", 0, row => row.dividends),
      periodRow("资金盈余", capitalRaised - investment.total, row => incomeSources(row) - uses(row)),
      periodRow("累计资金盈余", capitalRaised - investment.total, row => row.cashBalance, "last"),
    ] },
    existing("vat", "表08-2 项目公司增值税计算表"),
    profit,
    { id: "equity", label: "表10 项目公司资本金现金流量表（首年进项税抵扣）", columns: byPhase, rows: [
      periodRow("现金流入", 0, incomeSources), periodRow("营业收入（含税）", 0, row => row.grossIncome),
      periodRow("回收流动资金", 0, row => row.recovery), periodRow("回收固定资产残值", 0, row => row.residualIncome),
      periodRow("现金流出", investment.equity, (row, index) => row.grossOperating + row.management + row.principal + row.interest
        + workbookVatAndSurtax(row, index) + row.companyTax),
      periodRow("资本金", investment.equity, () => 0), periodRow("运营成本（含税）", 0, row => row.grossOperating),
      periodRow("项目公司运营期管理费", 0, row => row.management), periodRow("借款还本付息", 0, row => row.principal + row.interest),
      periodRow("增值税金及附加", 0, workbookVatAndSurtax), periodRow("企业所得税", 0, row => row.companyTax),
      seriesRow("净现金流量", [-investment.equity, ...capitalAfterTax]), cumulative("累计净现金流量", investment.equity, capitalAfterTax),
      seriesRow("净现金流量（税前）", [-investment.equity, ...capitalBeforeTax]), cumulative("累计净现金流量（税前）", investment.equity, capitalBeforeTax),
      ...cashFlowIndicators("项目公司自有资金", investment.equity, capitalBeforeTax, capitalAfterTax),
    ] },
    projectCashFlow("full-investment", "表11 项目公司全投资现金流量表", false),
    projectCashFlow("vat-comparison", "表13 项目公司全投资现金流量表（首年进项税抵扣）", true),
    existing("sensitivity", "敏感性分析（按本期参数复算）"),
  ];
}
