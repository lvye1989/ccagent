import { cashPayback, internalRate, netPresentValue } from "./finance-math.js";
import { projectOperations, type ProjectionInputs } from "./finance-projection.js";
import type { FinanceSection } from "./finance.js";

type Operation = ReturnType<typeof projectOperations>[number];
const NUMERIC_TOLERANCE = 1e-10;
const normalized = (value: number) => Math.abs(value) < NUMERIC_TOLERANCE ? 0 : Number.isFinite(value) ? value : null;
const total = (entries: number[]) => entries.length ? entries.reduce((sum, value) => sum + value, 0) : NaN;
const seriesRow = (label: string, values: number[], mode: "sum" | "last" | "first" = "sum", unit = "元"): FinanceSection["rows"][number] => {
  const result = mode === "last" ? values.at(-1) : mode === "first" ? values[0] : total(values);
  return { label, unit, values: [normalized(result ?? NaN), ...values.map(normalized)] };
};

export function financeSchedules(input: {
  projection: ProjectionInputs; operations: Operation[]; schedule: number[]; discount: number;
  constructionCosts: number[]; engineeringItems: [string, number][]; constructionVat: number; annualNetSaving: number;
}): FinanceSection[] {
  const { projection, operations, schedule, discount, constructionCosts, engineeringItems, constructionVat, annualNetSaving } = input;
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
    ["核定年净节约费用", annualNetSaving],
  ].map(([label, value]) => ({ label: String(label), unit: label === "核定年净节约费用" ? "元/年" : "元", values: [normalized(Number(value))] }));
  const beforeTaxProject = operations.map(row => row.beforeTaxProjectFlow);
  const afterTaxProject = operations.map(row => row.projectFlow);
  const equityFlow = operations.map(row => row.equityFlow);
  const sensitivityMetrics = (rows: Operation[]) => {
    const projectValues = rows.map(row => row.projectFlow);
    return [total(rows.map(row => row.netProfit)), netPresentValue(initialGross, projectValues, discount),
      cashPayback(initialGross, projectValues), internalRate(investment.equity, rows.map(row => row.equityFlow)), internalRate(initialGross, projectValues)].map(normalized);
  };
  const alternateVat = projectOperations({ ...projection, initialVatCredit: projection.initialVatCredit > 0 ? 0 : constructionVat });

  return [
    { id: "investment", label: "总投资估算表", columns: ["金额"], rows: investmentRows },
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
}
