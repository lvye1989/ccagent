import { debtPayment, separateVat, type DebtMethod } from "./finance-math.js";

export type InvestmentInputs = {
  engineering: number;
  otherConstruction: number;
  contingencyRate: number;
  workingCapital: number;
  equityRate: number;
  shareholderDebt: number;
  bankRate: number;
  shareholderRate: number;
  constructionMonths: number;
  explicitInterest?: number;
};

export function projectInvestment(input: InvestmentInputs) {
  const cost = input.engineering + input.otherConstruction;
  const contingency = cost * input.contingencyRate;
  const capital = cost + contingency;
  const unleveredInvestment = capital + input.workingCapital;
  const fundingMonths = input.constructionMonths / 12;
  const bankFraction = 1 - input.equityRate;
  const noDebt = bankFraction === 0 && input.shareholderDebt === 0;
  const withoutInterest = unleveredInvestment * bankFraction - input.shareholderDebt;
  const interestOnEquityBasis = withoutInterest === 0 ? 0 : withoutInterest * input.bankRate * fundingMonths;
  const shareholderInterest = input.shareholderDebt === 0 ? 0 : input.shareholderDebt * input.shareholderRate * fundingMonths;
  const multiplier = bankFraction * input.bankRate * fundingMonths;
  const modeledInterest = noDebt || fundingMonths === 0 ? 0
    : multiplier < 1 && withoutInterest >= -1e-9 ? (interestOnEquityBasis + shareholderInterest) / (1 - multiplier) : NaN;
  const interest = input.explicitInterest ?? modeledInterest;
  const total = unleveredInvestment + interest;
  const equity = total * input.equityRate;
  const bankBalance = total - equity - input.shareholderDebt;
  const bank = bankBalance >= -1e-9 ? Math.max(0, bankBalance) : NaN;
  return { engineering: input.engineering, otherConstruction: input.otherConstruction, capital, unleveredInvestment,
    workingCapital: input.workingCapital, contingency, interest, total, equity, bank, shareholderDebt: input.shareholderDebt };
}

type Investment = ReturnType<typeof projectInvestment>;

export type ProjectionInputs = {
  years: number;
  investment: Investment;
  income: number;
  payroll: number;
  power: number;
  utilities: number;
  maintenance: number;
  otherOperating: number;
  management: number;
  incomeGrowth: number;
  operatingGrowth: number;
  vatOutput: number;
  vatPower: number;
  vatUtilities: number;
  vatMaintenance: number;
  vatOther: number;
  initialVatCredit: number;
  comparisonVatCredit?: number;
  deferredConstructionPayment?: number;
  deferredConstructionVat?: number;
  surtax: number;
  incomeTaxRate: number;
  incomeTaxRelief?: readonly number[];
  recoverWorkingCapital: boolean;
  residual: number;
  depreciableBase?: number;
  depreciationYears: number;
  lossYears: number;
  bankRate: number;
  bankTerm: number;
  bankMethod: DebtMethod;
  shareholderRate: number;
  shareholderTerm: number;
  reserveRate: number;
  reserveCapRate: number;
  dividendRate: number;
};

function taxableAfterLosses(profit: number, year: number, lossYears: number, losses: { year: number; amount: number }[]) {
  const offsets: Record<number, number> = {};
  if (!Number.isFinite(profit)) return { income: NaN, offsets };
  let income = Math.max(0, profit);
  if (lossYears > 0) {
    while (losses.length && year - losses[0]!.year > lossYears) losses.shift();
    if (profit < 0) losses.push({ year, amount: -profit });
    while (income > 0 && losses.length) {
      const loss = losses[0]!;
      const applied = Math.min(income, loss.amount);
      income -= applied;
      loss.amount -= applied;
      offsets[year - loss.year] = applied;
      if (loss.amount <= 1e-9) losses.shift();
    }
  }
  return { income, offsets };
}

export function projectOperations(input: ProjectionInputs, incomeScale = 1, costScale = 1) {
  const { investment } = input;
  const losses: { year: number; amount: number }[] = [];
  const retainedConstruction = input.deferredConstructionPayment ?? 0;
  let openingBank = investment.bank, openingShareholder = investment.shareholderDebt, carriedVat = input.initialVatCredit;
  let projectCumulative = -(investment.unleveredInvestment - retainedConstruction);
  let cashBalance = retainedConstruction, equityCumulative = -investment.equity;
  let retainedProfit = 0, accumulatedReserve = 0;
  // The workbook accounts for asset basis separately from opening VAT credit.
  const depreciableCost = input.depreciableBase ?? Math.max(0, investment.capital - input.initialVatCredit);
  const annualDepreciation = (depreciableCost - input.residual) / input.depreciationYears;
  return Array.from({ length: Number.isInteger(input.years) && input.years >= 1 && input.years <= 40 ? input.years : 0 }, (_, index) => {
    const year = index + 1, finalYear = year === input.years;
    const grossIncome = input.income * incomeScale * (1 + input.incomeGrowth) ** index;
    const costMultiplier = costScale * (1 + input.operatingGrowth) ** index;
    const payroll = input.payroll * costMultiplier, power = input.power * costMultiplier, utilities = input.utilities * costMultiplier;
    const maintenance = input.maintenance * costMultiplier, other = input.otherOperating * costMultiplier, management = input.management * costMultiplier;
    const grossOperating = payroll + power + utilities + maintenance + other;
    const outputVat = separateVat(grossIncome, input.vatOutput);
    const operatingInputVat = separateVat(power, input.vatPower) + separateVat(utilities, input.vatUtilities)
      + separateVat(maintenance, input.vatMaintenance) + separateVat(other, input.vatOther);
    const deferredConstruction = index === 0 ? retainedConstruction : 0;
    const deferredConstructionVat = index === 0 ? input.deferredConstructionVat ?? 0 : 0;
    const inputVat = operatingInputVat + deferredConstructionVat;
    const openingVatCredit = carriedVat;
    const vatPayable = Math.max(0, outputVat - inputVat - openingVatCredit);
    carriedVat = Math.max(0, openingVatCredit + inputVat - outputVat);
    const surtax = vatPayable * input.surtax;
    const netIncome = grossIncome - outputVat, netOperating = grossOperating - operatingInputVat;
    const depreciation = year <= input.depreciationYears ? annualDepreciation : 0;
    const recovery = finalYear && input.recoverWorkingCapital ? investment.workingCapital : 0;
    const residualIncome = finalYear ? input.residual : 0;
    const taxableDisposal = finalYear ? residualIncome - (depreciableCost - Math.min(input.depreciationYears, year) * annualDepreciation) : 0;
    const beforeTaxOperatingCash = grossIncome + recovery + residualIncome - grossOperating - management - vatPayable - surtax;
    const beforeTaxProjectFlow = beforeTaxOperatingCash - deferredConstruction;
    const shareholder = debtPayment(openingShareholder, input.shareholderRate, input.shareholderTerm, year, "principal", investment.shareholderDebt, 0);
    // Capacity uses cash after the current tax shield. Interest is a function of opening debt, independent of principal repayment.
    const estimatedBankInterest = openingBank === 0 ? 0 : openingBank * input.bankRate;
    const interest = estimatedBankInterest + shareholder.interest;
    const companyPretax = netIncome - netOperating - management - depreciation - surtax + taxableDisposal - interest;
    const { income: companyTaxable, offsets: lossOffsetByAge } = taxableAfterLosses(companyPretax, year, input.lossYears, losses);
    const taxBeforeRelief = companyTaxable * input.incomeTaxRate;
    const incomeTaxRelief = input.incomeTaxRelief ? Math.min(taxBeforeRelief, input.incomeTaxRelief[index] ?? NaN) : 0;
    const companyTax = taxBeforeRelief - incomeTaxRelief;
    // 表11调整所得税引用项目公司的当期所得税，建设与运营的贷款现金流仍由资本金表反映。
    const projectFlow = beforeTaxProjectFlow - companyTax;
    const bank = debtPayment(openingBank, input.bankRate, input.bankTerm, year, input.bankMethod, investment.bank,
      beforeTaxProjectFlow - companyTax - shareholder.principal - shareholder.interest);
    openingBank = bank.closing;
    openingShareholder = shareholder.closing;
    const principal = bank.principal + shareholder.principal;
    const netProfit = companyPretax - companyTax;
    // 股本在建设期已筹足合同尾款，年度股本流量不重复扣除这笔已预筹的支出。
    const beforeIncomeTaxEquityFlow = beforeTaxOperatingCash - principal - interest;
    const equityFlow = beforeIncomeTaxEquityFlow - companyTax;
    projectCumulative += projectFlow;
    equityCumulative += equityFlow;
    const openingRetainedProfit = retainedProfit;
    const availableProfit = openingRetainedProfit + netProfit;
    const positiveProfit = Math.max(0, availableProfit);
    const reserve = Math.min(positiveProfit * input.reserveRate, Math.max(0, investment.equity * input.reserveCapRate - accumulatedReserve));
    accumulatedReserve += reserve;
    const availableDistribution = Math.max(0, availableProfit - reserve);
    const dividends = Math.min(availableDistribution * input.dividendRate, Math.max(0, cashBalance + equityFlow - deferredConstruction));
    retainedProfit = availableProfit - reserve - dividends;
    cashBalance += equityFlow - deferredConstruction - dividends;
    // 表08的现金流对照在首年一次计入可用进项，不改变利润表所得税。
    const comparisonVatPayable = outputVat - inputVat - (index === 0 ? input.comparisonVatCredit ?? input.initialVatCredit : 0);
    const comparisonSurtax = comparisonVatPayable * input.surtax;
    const comparisonDelta = vatPayable + surtax - comparisonVatPayable - comparisonSurtax;
    return { grossIncome, netIncome, payroll, power, utilities, maintenance, other, management, grossOperating, netOperating,
      openingVatCredit, inputVat, outputVat, vatPayable, carriedVat, surtax, companyTax, companyTaxable, netProfit, companyPretax,
      lossOffsetByAge, taxBeforeRelief, incomeTaxRelief, operatingInputVat, deferredConstruction, deferredConstructionVat, comparisonVatPayable, comparisonSurtax,
      comparisonProjectFlow: projectFlow + comparisonDelta, comparisonEquityFlow: equityFlow + comparisonDelta,
      depreciation, residualIncome, recovery, bank, shareholder, principal, interest, projectFlow, projectCumulative, beforeTaxProjectFlow,
      equityFlow, equityCumulative, cashBalance, beforeIncomeTaxEquityFlow, openingRetainedProfit, availableProfit, availableDistribution, reserve, dividends, retainedProfit };
  });
}
