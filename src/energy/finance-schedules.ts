import { cashPayback, internalRate, netPresentValue, separateVat } from "./finance-math.js";
import { projectOperations, type ProjectionInputs } from "./finance-projection.js";
import { officeFinanceWorkbookInvestmentReference } from "./finance-workbook-defaults.js";
import type { ConstructionPlan } from "./finance-construction.js";
import type { FinanceSection } from "./finance.js";

type Operation = ReturnType<typeof projectOperations>[number];
type InvestmentTax = { engineering: number; construction: number; equipment: number; otherConstruction: number; contingency: number };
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
  financeInputSummary?: FinanceSection;
  entrustmentBreakdown?: readonly (readonly [label: string, amount: number])[];
  workbookLayout?: boolean;
  workbookInvestmentTax?: InvestmentTax;
  constructionPaymentTax?: InvestmentTax;
  constructionPlan?: ConstructionPlan;
  adjustedConstructionVat?: number;
  constructionVatAdjustmentRate?: number;
  incomeSensitivity?: number;
  costSensitivity?: number;
};

export function financeSchedules(input: FinanceScheduleInputs): FinanceSection[] {
  const { projection, operations, schedule, constructionCosts, engineeringItems, engineeringSplit, constructionVat, annualSavings } = input;
  const { investment } = projection;
  const [construction, equipment] = constructionCosts;
  const periodNames = operations.map((_, index) => `第${index + 1}年`);
  const yearColumns = ["合计", ...periodNames];
  const year = (label: string, collect: (row: Operation, index: number) => number, mode?: "sum" | "last" | "first") =>
    seriesRow(label, operations.map(collect), mode);
  const capital = (label: string, value: number) => seriesRow(label, schedule.map(share => value * share / 100));
  const atStart = (label: string, start: number, collect: (row: Operation) => number, mode?: "sum" | "last" | "first") =>
    seriesRow(label, [start, ...operations.map(collect)], mode);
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
  const operatingItems = [
    { label: "人员工资及福利", amount: (row: Operation) => row.payroll },
    { label: "电费", amount: (row: Operation) => row.power, rate: projection.vatPower },
    { label: "水、气、暖费", amount: (row: Operation) => row.utilities, rate: projection.vatUtilities },
    { label: "维修运维费", amount: (row: Operation) => row.maintenance, rate: projection.vatMaintenance },
    { label: "其他运营成本", amount: (row: Operation) => row.other, rate: projection.vatOther },
  ];
  const operatingInputVat = ({ amount, rate }: typeof operatingItems[number], row: Operation) =>
    rate === undefined ? 0 : separateVat(amount(row), rate);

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
    { id: "income", label: "营业收入表", columns: yearColumns,
      note: input.entrustmentBreakdown ? "托管费构成按方案的电费及自来水费、人员工资福利、维修费列示，随收入年变动率分期测算。"
        : Number.isFinite(projection.income) ? "当前按托管费总额测算。方案分项齐备且与托管费总额一致时，列示收入构成。"
          : "首年托管费待填，可填报含税总额或由方案联动取值。",
      rows: [
      year("托管能源费收入（含税）", row => row.grossIncome), year("收入销项增值税", row => row.outputVat), year("营业收入（不含税）", row => row.netIncome),
      ...(input.entrustmentBreakdown?.map(([label, initial]) => year(label,
        (_, index) => initial * (1 + projection.incomeGrowth) ** index)) ?? []),
    ] },
    { id: "operating-costs", label: "运营成本表", columns: yearColumns,
      note: "按支出性质列示含税成本、进项税和不含税成本。项目公司管理费单列，计入各期现金流。",
      rows: [
      year("运营成本（含税）", row => row.grossOperating),
      ...operatingItems.map(item => year(item.rate === undefined ? item.label : `${item.label}（含税）`, item.amount)),
      year("运营成本进项税合计", row => row.inputVat),
      ...operatingItems.map(item => year(`${item.label}（进项税）`, row => operatingInputVat(item, row))),
      year("运营成本（不含税）", row => row.netOperating),
      ...operatingItems.map(item => year(`${item.label}（不含税）`, row => item.amount(row) - operatingInputVat(item, row))),
      year("项目公司管理费", row => row.management),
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
      year("税前弥补亏损", row => total([0, ...Object.values(row.lossOffsetByAge)])),
      year("调整后应纳税所得额", row => row.companyTaxable), year("应纳所得税（减免前）", row => row.taxBeforeRelief),
      year("所得税减免", row => row.incomeTaxRelief), year("企业所得税", row => row.companyTax), year("净利润", row => row.netProfit),
      year("期初未分配利润", row => row.openingRetainedProfit, "first"), year("可分配利润（提取前）", row => row.availableProfit, "last"),
      year("盈余公积提取", row => row.reserve), year("可供股东分配利润", row => row.availableDistribution, "last"),
      year("实际分红", row => row.dividends), year("期末未分配利润", row => row.retainedProfit, "last"),
    ] },
    { id: "participant", label: "投资各方现金流量表", columns: ["合计", "建设期", ...periodNames], rows: [
      atStart("资本金投资者现金流", -investment.equity, row => row.dividends),
      atStart("银行资金现金流", -investment.bank, row => row.bank.principal + row.bank.interest),
      atStart("股东借款现金流", -investment.shareholderDebt, row => row.shareholder.principal + row.shareholder.interest),
      atStart("项目公司资金盈余", 0, row => row.cashBalance, "last"),
    ] },
  ];
  return workbookFinanceSchedules(input, sections);
}

const paymentItems = [
  ["construction", "建安工程费"], ["equipment", "设备购置费"],
  ["otherConstruction", "工程建设其他费"], ["contingency", "预备费"],
] as const;

function workbookConstructionSections(input: FinanceScheduleInputs, standard: FinanceSection[]) {
  const { investment } = input.projection;
  const [construction = NaN, equipment = NaN] = input.constructionCosts;
  const periods = input.constructionPlan?.periods ?? [];
  const plan = standard.find(section => section.id === "plan")!;
  const funding = standard.find(section => section.id === "funding")!;
  if (!periods.length) return { plan, funding, payments: undefined, debt: undefined, periods };

  const columns = ["合计", ...periods.map((_, index) => `第${index + 1}季度`)];
  const progress = (label: string, get: (phase: typeof periods[number]) => number) => seriesRow(label, periods.map(get));
  const capital = periods.map(phase => phase.fundingShare / 100);
  const bank = capital.map(share => share * investment.bank);
  const shareholder = capital.map(share => share * investment.shareholderDebt);
  const equity = periods.map(phase => phase.capitalShare / 100 * investment.equity);
  const raised = capital.map((_, index) => bank[index]! + shareholder[index]! + equity[index]!);
  const purposes = periods.map(phase => phase.cashTotal);
  const balance = purposes.map((amount, index) => raised[index]! - amount);
  const retained = input.projection.deferredConstructionPayment ?? input.constructionPlan?.retainedConstruction ?? 0;
  const operation = "运营首年";
  const fundingRows = [
    seriesRow("资金需求", [...purposes, retained]), seriesRow("资本金投入", [...equity, 0]),
    seriesRow("银行借款", [...bank, 0]), seriesRow("股东借款", [...shareholder, 0]),
    seriesRow("资金筹措", [...raised, 0]), seriesRow("资金余额", [...balance, -retained]),
  ];
  let cash = 0;
  fundingRows.push(seriesRow("累计资金余额", [...balance, -retained].map(amount => cash += amount), "last"));

  const byPayment = { construction, equipment, otherConstruction: investment.otherConstruction, contingency: investment.contingency };
  const tax = input.constructionPaymentTax ?? input.workbookInvestmentTax;
  const grossTotals = periods.map(phase => phase.payments.engineering + phase.payments.otherConstruction + phase.payments.contingency);
  const allocateTax = (amount: number, gross: number, taxValue: number | undefined) =>
    amount === 0 ? 0 : amount * (taxValue ?? NaN) / gross;
  const rate = input.constructionVatAdjustmentRate;
  const adjusted = input.adjustedConstructionVat ?? input.constructionVat;
  const adjustedByPeriod = grossTotals.map((amount, index) => {
    if (rate !== undefined) return amount * rate / (1 + rate);
    const paid = periods[index]!.payments;
    const itemizedEngineering = allocateTax(paid.construction, construction, tax?.construction)
      + allocateTax(paid.equipment, equipment, tax?.equipment);
    const engineeringTax = Number.isFinite(itemizedEngineering) ? itemizedEngineering
      : allocateTax(paid.engineering, investment.engineering, tax?.engineering);
    return engineeringTax + allocateTax(paid.otherConstruction, investment.otherConstruction, tax?.otherConstruction)
      + allocateTax(paid.contingency, investment.contingency, tax?.contingency);
  });
  // A confirmed carry-in can be used even if the estimate differs.
  const weights = total(adjustedByPeriod) > 0 ? adjustedByPeriod : grossTotals;
  const weight = total(weights);
  const adopted = adjusted === 0 ? weights.map(() => 0) : weights.map(value => weight > 0 ? value * adjusted / weight : NaN);
  const adoptedCredit = (label: string) => ({ label, unit: "元", pending: true, values: [normalized(adjusted), ...adopted.map(normalized), 0] });
  const creditBasis = weight > 0
    ? "采用的建设期进项税合计按各期估算金额分摊。运营首年尾款进项税随当期付款计列。"
    : "仅在各期分摊依据可核时列示建设期进项税分期金额。";
  const deferredVat = input.operations[0]?.deferredConstructionVat ?? (rate !== undefined ? retained * rate / (1 + rate)
    : allocateTax(retained, construction, tax?.construction));
  for (const [id, label] of paymentItems) {
    fundingRows.push(seriesRow(`${label}付款`, [...periods.map(phase => phase.payments[id]), id === "construction" ? retained : 0]));
  }
  fundingRows.push(seriesRow("建设期利息", [...periods.map(phase => phase.interest), 0]),
    seriesRow("流动资金", [...periods.map(phase => phase.workingCapital), 0]),
    adoptedCredit("建设期采用的进项税"));
  const paymentRows = [seriesRow("总包完成施工产值（含税）", [...periods.map(phase => phase.progress.construction), 0]),
    ...paymentItems.flatMap(([id, label]) => {
      const amounts = [...periods.map(phase => phase.payments[id]), id === "construction" ? retained : 0];
      const vat = amounts.map(amount => allocateTax(amount, byPayment[id], tax?.[id]));
      return [seriesRow(`${label}付款（含税）`, amounts),
        seriesRow(`${label}付款（不含税）`, amounts.map((amount, index) => amount - vat[index]!)),
        seriesRow(`${label}增值税`, vat)];
    })];
  paymentRows.push(seriesRow("调整后可抵扣进项税估算", [...adjustedByPeriod, deferredVat]), adoptedCredit("采用的建设期进项税"));
  let outstandingDebt = 0;
  const closingDebt = bank.map((amount, index) => outstandingDebt += amount + shareholder[index]!);
  return {
    plan: { id: "plan", label: "表03 投资计划表", columns, rows: [
      seriesRow("投资比例", periods.map(phase => phase.capitalShare), "sum", "%"),
      progress("工程费用", phase => phase.progress.engineering),
      ...paymentItems.map(([id, label]) => progress(label, phase => phase.progress[id])),
      progress("建设期利息", phase => phase.interest), progress("流动资金", phase => phase.workingCapital),
      progress("资本金投入", phase => phase.capitalShare / 100 * investment.equity),
      progress("完成投资额合计", phase => phase.plannedTotal),
    ] },
    funding: { id: "funding", label: "表04-1 资金使用及筹措表", columns: [...columns, operation], rows: fundingRows, note: creditBasis },
    payments: { id: "construction-payments", label: "表04-2 施工付款表", columns: [...columns, operation], rows: paymentRows, note: creditBasis },
    debt: { id: "construction-debt", label: "表05 还本付息表（建设期）", columns, rows: [
      seriesRow("期初借款余额", closingDebt.map((_, index) => index === 0 ? 0 : closingDebt[index - 1]!), "first"),
      seriesRow("本期银行借款", bank), seriesRow("本期股东借款", shareholder),
      progress("建设期利息", phase => phase.interest), seriesRow("期末借款余额", closingDebt, "last"),
    ] },
    periods,
  };
}

function workbookFinanceSchedules(input: FinanceScheduleInputs, standard: FinanceSection[]): FinanceSection[] {
  const { projection, operations, discount, constructionCosts, annualSavings, workbookLayout, workbookInvestmentTax: tax } = input;
  const { investment } = projection;
  const deferred = projection.deferredConstructionPayment ?? 0;
  const initialProject = investment.unleveredInvestment - deferred;
  const [construction = NaN, equipment = NaN] = constructionCosts;
  const reference = officeFinanceWorkbookInvestmentReference;
  const existing = (id: string, label: string): FinanceSection => ({ ...standard.find(section => section.id === id)!, label });
  const years = operations.map((_, index) => `第${index + 1}年`);
  const yearly = ["合计", ...years];
  const byPhase = ["合计", "建设期", ...years];
  const periodRow = (label: string, initial: number, get: (row: Operation) => number, rows = operations) =>
    seriesRow(label, [initial, ...rows.map(get)]);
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
  const constructionSections = workbookConstructionSections(input, standard);
  const ordinaryVat = (row: Operation) => row.vatPayable + row.surtax;
  const comparisonVat = (row: Operation) => row.comparisonVatPayable + row.comparisonSurtax;
  const cumulative = (label: string, principal: number, cashFlows: number[]) => {
    let balance = -principal;
    return seriesRow(label, [balance, ...cashFlows.map(flow => balance += flow)], "last");
  };
  const indicator = (label: string, unit: string, value: number) => ({ label, unit, values: [normalized(value)] });
  const cashFlowIndicators = (name: string, initial: number, beforeTax: number[], afterTax: number[]) => [
    indicator(`${name}IRR（所得税前）`, "%", internalRate(initial, beforeTax)),
    indicator(`${name}IRR（所得税后）`, "%", internalRate(initial, afterTax)),
    indicator("投资回收期（所得税前）", "年", cashPayback(initial, beforeTax)),
    indicator("投资回收期（所得税后）", "年", cashPayback(initial, afterTax)),
    indicator("净现值（所得税前）", "元", netPresentValue(initial, beforeTax, discount)),
    indicator("净现值（所得税后）", "元", netPresentValue(initial, afterTax, discount)),
  ];
  const projectCashFlow = (id: string, label: string, comparison: boolean, rows = operations): FinanceSection => {
    const vat = comparison ? comparisonVat : ordinaryVat;
    const afterTax = rows.map(row => comparison ? row.comparisonProjectFlow : row.projectFlow);
    const beforeTax = afterTax.map((flow, index) => flow + rows[index]!.companyTax);
    return { id, label, columns: byPhase, rows: [
      periodRow("现金流入", 0, incomeSources, rows),
      periodRow("营业收入（含税）", 0, row => row.grossIncome, rows),
      periodRow("回收固定资产余值", 0, row => row.residualIncome, rows), periodRow("回收流动资金", 0, row => row.recovery, rows),
      periodRow("现金流出（所得税前）", initialProject, row => row.grossOperating + row.management + row.deferredConstruction + vat(row), rows),
      periodRow("建设投资（含税）", investment.capital - deferred, row => row.deferredConstruction, rows),
      periodRow("流动资金", investment.workingCapital, () => 0, rows),
      periodRow("运营成本及管理费（含税）", 0, row => row.grossOperating + row.management, rows),
      periodRow("增值税金及附加", 0, vat, rows),
      seriesRow("所得税前净现金流量", [-initialProject, ...beforeTax]),
      cumulative("累计所得税前净现金流量", initialProject, beforeTax),
      periodRow("企业所得税（资金运用表）", 0, row => row.companyTax, rows),
      seriesRow("调整所得税后净现金流量", [-initialProject, ...afterTax]),
      cumulative("累计所得税后净现金流量", initialProject, afterTax),
      ...cashFlowIndicators("全投资", initialProject, beforeTax, afterTax),
    ] };
  };
  const equityCashFlow = (id: string, label: string, comparison: boolean): FinanceSection => {
    const vat = comparison ? comparisonVat : ordinaryVat;
    const afterTax = operations.map(row => comparison ? row.comparisonEquityFlow : row.equityFlow);
    const beforeTax = afterTax.map((flow, index) => flow + operations[index]!.companyTax);
    return { id, label, columns: byPhase, rows: [
      periodRow("现金流入", 0, incomeSources),
      periodRow("营业收入（含税）", 0, row => row.grossIncome), periodRow("回收流动资金", 0, row => row.recovery),
      periodRow("回收固定资产残值", 0, row => row.residualIncome),
      periodRow("现金流出", investment.equity, row => row.grossOperating + row.management + row.principal + row.interest + vat(row) + row.companyTax),
      periodRow("资本金", investment.equity, () => 0), periodRow("运营成本（含税）", 0, row => row.grossOperating),
      periodRow("项目公司运营期管理费", 0, row => row.management), periodRow("借款还本付息", 0, row => row.principal + row.interest),
      periodRow("增值税金及附加", 0, vat), periodRow("企业所得税", 0, row => row.companyTax),
      seriesRow("净现金流量", [-investment.equity, ...afterTax]), cumulative("累计净现金流量", investment.equity, afterTax),
      seriesRow("净现金流量（税前）", [-investment.equity, ...beforeTax]), cumulative("累计净现金流量（税前）", investment.equity, beforeTax),
      ...cashFlowIndicators("项目公司自有资金", investment.equity, beforeTax, afterTax),
    ] };
  };

  const { periods } = constructionSections;
  const constructionValues = (full: number, pick: (phase: typeof periods[number]) => number) => periods.length ? periods.map(pick) : [full];
  const allocated = (amount: number) => constructionValues(amount, phase => amount * phase.fundingShare / 100);
  const allocatedEquity = constructionValues(investment.equity, phase => investment.equity * phase.capitalShare / 100);
  const zero = constructionValues(0, () => 0);
  const initialUses = constructionValues(investment.total - deferred, phase => phase.cashTotal);
  const raisedDebt = allocated(investment.bank + investment.shareholderDebt);
  const raised = raisedDebt.map((amount, index) => amount + allocatedEquity[index]!);
  const cashForSourceUse = [...raised.map((amount, index) => amount - initialUses[index]!)];
  const sourceUse = (id: string, label: string, comparison: boolean): FinanceSection => {
    const phaseCols = periods.length ? periods.map((_, index) => `建设第${index + 1}季度`) : ["建设期"];
    const vat = (row: Operation) => comparison ? row.comparisonVatPayable : row.vatPayable;
    const surtax = (row: Operation) => comparison ? row.comparisonSurtax : row.surtax;
    const uses = (row: Operation) => row.deferredConstruction + row.grossOperating + row.management
      + row.principal + row.interest + vat(row) + surtax(row) + row.companyTax;
    const timeline = (name: string, initial: number[], get: (row: Operation) => number) => seriesRow(name, [...initial, ...operations.map(get)]);
    const surplus = [...cashForSourceUse, ...operations.map(row => incomeSources(row) - uses(row))];
    let balance = 0, remainingCash = 0;
    return { id, label, columns: ["合计", ...phaseCols, ...years], rows: [
      timeline("资金来源", raised, incomeSources),
      timeline("资本金", allocatedEquity, () => 0), timeline("银行贷款", allocated(investment.bank), () => 0),
      timeline("股东借款", allocated(investment.shareholderDebt), () => 0),
      timeline("运营收入（含税）", zero, row => row.grossIncome), timeline("回收固定资产残值", zero, row => row.residualIncome),
      timeline("回收流动资金", zero, row => row.recovery), timeline("资金运用（分红前）", initialUses, uses),
      timeline("工程投资（含税）", constructionValues(investment.capital - deferred,
        phase => phase.payments.engineering + phase.payments.otherConstruction + phase.payments.contingency), row => row.deferredConstruction),
      timeline("建安工程费", constructionValues(construction - deferred, phase => phase.payments.construction), row => row.deferredConstruction),
      timeline("设备购置费", constructionValues(equipment, phase => phase.payments.equipment), () => 0),
      timeline("工程建设其他费", constructionValues(investment.otherConstruction, phase => phase.payments.otherConstruction), () => 0),
      timeline("预备费", constructionValues(investment.contingency, phase => phase.payments.contingency), () => 0),
      timeline("建设期利息", constructionValues(investment.interest, phase => phase.interest), () => 0),
      timeline("流动资金", constructionValues(investment.workingCapital, phase => phase.workingCapital), () => 0),
      timeline("项目公司运营期管理费", zero, row => row.management),
      timeline("贷款还本付息", zero, row => row.principal + row.interest), timeline("本金偿还", zero, row => row.principal),
      timeline("利息", zero, row => row.interest), timeline("运营成本（含税）", zero, row => row.grossOperating),
      timeline(comparison ? "增值税现金流调整" : "应缴增值税", zero, vat), timeline("增值税附加税", zero, surtax),
      timeline("所得税", zero, row => row.companyTax), timeline("股东分红", zero, row => row.dividends),
      seriesRow("资金盈余（分红前）", surplus), seriesRow("累计资金盈余（分红前）", surplus.map(value => balance += value), "last"),
      seriesRow("累计资金余额（分红后）", [...cashForSourceUse,
        ...operations.map(row => incomeSources(row) - uses(row) - row.dividends)].map(value => remainingCash += value), "last"),
    ] };
  };

  const year = (label: string, get: (row: Operation) => number) => seriesRow(label, operations.map(get));
  const lossYears = Number.isSafeInteger(projection.lossYears) && projection.lossYears > 0 ? projection.lossYears : 0;
  const lossRows: FinanceSection["rows"] = [
    year("本期利润总额", row => row.companyPretax),
    ...Array.from({ length: lossYears }, (_, index) => lossYears - index).map(age =>
      year(`弥补${age}年前的亏损`, row => row.lossOffsetByAge[age] ?? 0)),
    year("当期弥补亏损合计", row => total([0, ...Object.values(row.lossOffsetByAge)])),
    year("当期应纳税所得额", row => row.companyTaxable),
    year("当期企业所得税", row => row.companyTax),
  ];
  const operatingProfit = (row: Operation) => row.netIncome - row.netOperating - row.management - row.depreciation - row.interest - row.surtax;
  const life = (label: string, get: (row: Operation) => number) => indicator(label, "元", total(operations.map(get)));
  const earnings: FinanceSection = { id: "lifetime-profit", label: "表15 项目公司损益表", columns: ["运营期合计"], rows: [
    life("营业收入（不含税）", row => row.netIncome), life("营业成本（不含税）", row => row.netOperating),
    life("资产摊销", row => row.depreciation), life("项目公司运营期管理费", row => row.management),
    life("财务费用", row => row.interest), life("增值税附加", row => row.surtax),
    life("营业利润", operatingProfit), life("营业外净损益", row => row.companyPretax - operatingProfit(row)),
    life("利润总额", row => row.companyPretax), life("企业所得税", row => row.companyTax), life("净利润", row => row.netProfit),
    indicator("项目公司自有资金IRR", "%", internalRate(investment.equity, operations.map(row => row.equityFlow))),
    indicator("全投资IRR", "%", internalRate(initialProject, operations.map(row => row.projectFlow))),
    indicator("全投资静态回收期", "年", cashPayback(initialProject, operations.map(row => row.projectFlow))),
  ] };

  const incomeChange = input.incomeSensitivity ?? -0.1, costChange = input.costSensitivity ?? 0.05;
  const incomeStressRows = projectOperations(projection, 1 + incomeChange, 1);
  const costStressRows = projectOperations(projection, 1, 1 + costChange);
  const sensitivityMetrics = (rows: Operation[]) => {
    const flows = rows.map(row => row.projectFlow);
    return [total(rows.map(row => row.netProfit)), netPresentValue(initialProject, flows, discount), cashPayback(initialProject, flows),
      internalRate(investment.equity, rows.map(row => row.equityFlow)), internalRate(initialProject, flows)].map(normalized);
  };
  const base = sensitivityMetrics(operations), incomeStress = sensitivityMetrics(incomeStressRows), costStress = sensitivityMetrics(costStressRows);
  const elasticity = (scenario: (number | null)[], variation: number) => base.map((value, index) => {
    const stressed = scenario[index];
    return value != null && value !== 0 && stressed != null && variation !== 0
      ? normalized((stressed - value) / value / variation) : null;
  });
  const scenarioLabel = (label: string, change: number) => {
    const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 4 });
    return Number.isFinite(change) ? `${label}${change < 0 ? "下降" : change > 0 ? "上升" : "不变"}${change ? percent.format(Math.abs(change)) : ""}`
      : `${label}变幅待核`;
  };
  const incomeScenario = scenarioLabel("收入", incomeChange);
  const costScenario = scenarioLabel("运营成本", costChange);
  const sensitivity: FinanceSection = { id: "sensitivity", label: "敏感性分析（按应缴增值税复算）",
    columns: ["净利润（元）", "净现值（元）", "回收期（年）", "资本金IRR（%）", "全投资IRR（%）", "变动比例（%）"], rows: [
      { label: "基准", unit: "", values: [...base, 0] },
      { label: incomeScenario, unit: "", values: [...incomeStress, normalized(incomeChange * 100)] },
      { label: costScenario, unit: "", values: [...costStress, normalized(costChange * 100)] },
      { label: "收入敏感系数", unit: "", values: [...elasticity(incomeStress, incomeChange), null] },
      { label: "运营成本敏感系数", unit: "", values: [...elasticity(costStress, costChange), null] },
    ] };
  const costs = existing("operating-costs", "表07 运营成本表");
  const annualSaving = (label: string, source: string, referenceValue: number): FinanceSection["rows"] => {
    const amount = annualSavings.find(([name]) => source === name)?.[1];
    if (amount !== undefined && Number.isFinite(amount)) return [{ label, unit: "元/年", values: [normalized(amount)] }];
    return workbookLayout ? [{ label: `${label}（原表默认值）`, unit: "元/年", values: [referenceValue] }] : [];
  };
  const fullInvestment = projectCashFlow("full-investment", "表11 项目公司全投资现金流量表", false);
  const equity = equityCashFlow("equity", "表10 项目公司资本金现金流量表", false);
  return [
    existing("engineering-split", "测算前置条件"),
    ...(input.financeInputSummary ? [input.financeInputSummary] : []),
    workbookLayout ? { id: "investment", label: "表02 投资估算表", columns: ["本期含税金额", "本期不含税金额", "本期增值税", "原测算表含税金额"],
      rows: investmentRows.map(([label, amount, vat, source]) => ({ label, unit: "元", pending: true,
        values: [normalized(amount), normalized(amount - (vat ?? NaN)), normalized(vat ?? NaN), source] })) }
      : existing("investment", "表02 投资估算表"),
    constructionSections.plan, constructionSections.funding, ...(constructionSections.payments ? [constructionSections.payments] : []),
    ...(constructionSections.debt ? [constructionSections.debt] : []), existing("debt", "表05 还本付息表（运营期）"),
    existing("income", "表06-1 营业收入表"),
    { ...costs, rows: [...costs.rows, ...annualSaving("节约电费", "可兑现年节约电费", 59_358.7417544074),
      ...annualSaving("节约水费", "预计年节约水费", 664.125)] },
    sourceUse("sources-and-uses", "表08-1 项目公司资金来源与运用表", false),
    existing("vat", "表08-2 项目公司增值税计算表"),
    sourceUse("sources-and-uses-vat-comparison", "表08-1 资金来源与运用表（首年进项税调整模拟）", true),
    { id: "vat-cash-adjustment", label: "表08-2 增值税现金流（首年进项税调整模拟）", columns: yearly, rows: [
      year("当年进项税", row => row.inputVat), year("其中运营首年尾款进项税", row => row.deferredConstructionVat),
      year("当年销项税", row => row.outputVat), year("应缴增值税", row => row.vatPayable),
      year("模拟增值税现金流调整", row => row.comparisonVatPayable), year("模拟附加税现金流调整", row => row.comparisonSurtax),
    ] },
    existing("profit", "表09-1 项目公司利润分配表"),
    { id: "loss-offset", label: "表09-2 项目公司利润补亏计算表", columns: yearly, rows: lossRows },
    equity, equityCashFlow("equity-vat-comparison", "表10 资本金现金流量表（首年进项税调整模拟）", true),
    fullInvestment,
    projectCashFlow("sensitivity-investment", `表12 全投资现金流量表（${costScenario}，首年进项税调整模拟）`, true, costStressRows),
    projectCashFlow("vat-comparison", "表13 全投资现金流量表（首年进项税调整模拟）", true),
    earnings,
    ...(!workbookLayout ? [standard.find(section => section.id === "participant")!] : []),
    sensitivity,
  ];
}
