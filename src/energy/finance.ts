import { cashPayback, internalRate, netPresentValue, parseCashFlowSeries, parseFinanceNumber, separateVat, type DebtMethod } from "./finance-math.js";
import { projectInvestment, projectOperations, type ProjectionInputs } from "./finance-projection.js";
import { financeSchedules } from "./finance-schedules.js";
import { calculateOfficeFields } from "./office-formulas.js";
import type { EnergyCalculations } from "./types.js";

type Values = Record<string, string>;
type FinanceValue = string | number | null;
type Choice = { value: string; label: string };
export type FinanceSection = { id: string; label: string; columns: string[]; rows: { label: string; unit: string; values: FinanceValue[] }[] };
export type EnergyFinance = {
  groups: { id: string; label: string; fields: FinanceField[] }[];
  metrics: { id: string; label: string; unit: string; value: number | null }[];
  sections: FinanceSection[];
  conflicts: { id: string; label: string; proposal: string; finance: string; proposalField?: string }[];
  proposalValues: Values;
};

type Definition = {
  id: string; label: string; unit: string; proposalField?: string;
  proposalCalculation?: string;
  initial?: string; minimum?: number; maximum?: number; integer?: boolean; required?: boolean; choices?: Choice[]; type?: "text";
};
type FinanceField = Pick<Definition, "id" | "label" | "unit" | "proposalField" | "choices" | "type"> & {
  value: string; proposalValue?: string; required: boolean; conflict?: boolean; error?: string;
};
type Group = { id: string; label: string; fields: Definition[] };
const numeric = (id: string, label: string, unit = "元", options: Omit<Definition, "id" | "label" | "unit"> = {}): Definition => ({ id, label, unit, ...options });
const linked = (id: string, label: string, unit = "元", options: Omit<Definition, "id" | "label" | "unit" | "proposalField"> = {}) => numeric(id, label, unit, { proposalField: id, ...options });

const componentFields = [
  linked("lightingInvestment", "照明改造投资", "元", { proposalCalculation: "lightingInvestmentUsed" }),
  linked("solarInvestment", "屋顶分布式光伏投资"),
  linked("waterInvestment", "雨水回收投资"),
  linked("monitorInvestment", "能源监测平台投资"),
  linked("heatingInvestment", "供暖气候补偿投资"),
  linked("transformerInvestment", "变压器改造投资"),
  linked("otherInvestment", "其他改造投资"),
];
const groupDefinitions: Group[] = [
  { id: "basic", label: "项目周期", fields: [
    linked("contractYears", "运营期", "年", { minimum: 1, maximum: 40, integer: true, required: true }),
    numeric("financeConstructionMonths", "建设期", "月", { minimum: 0, maximum: 60, integer: true, required: true }),
    linked("discountPct", "折现率", "%", { minimum: -99.99, required: true }),
  ] },
  { id: "investment", label: "总投资估算", fields: [
    numeric("financeEngineering", "工程费合计（含税）"),
    numeric("financeConstruction", "其中建安工程费（含税）"),
    numeric("financeEquipment", "其中设备购置费（含税）"),
    ...componentFields,
    numeric("financeOtherConstruction", "工程建设其他费（含税）"),
    numeric("financeOtherConstructionPct", "工程建设其他费率", "%", { initial: "0", maximum: 100 }),
    linked("contingencyPct", "基本预备费率", "%", { initial: "5", maximum: 100 }),
    numeric("financeConstructionInterest", "核定建设期利息"),
    numeric("financeWorkingCapital", "流动资金", "元", { initial: "0" }),
    numeric("financeResidual", "期末资产回收残值（不含增值税）", "元", { initial: "0" }),
    numeric("financeDepreciableBase", "核定资产摊销计税基础"),
    numeric("financeDepreciationYears", "资产摊销期", "年", { minimum: 1, maximum: 60, integer: true }),
  ] },
  { id: "operating", label: "营业收入与运营成本", fields: [
    numeric("financeIncome", "首年托管收入（含税）", "元/年", { required: true }),
    numeric("financePayroll", "首年人员工资及福利", "元/年", { required: true }),
    linked("serviceStaff", "运维人员", "人", { integer: true }),
    linked("serviceStaffCost", "人均工资及福利", "元/人·年"),
    numeric("financePower", "首年电费（含税）", "元/年", { required: true }),
    numeric("financeUtilities", "首年水、气、暖费（含税）", "元/年", { required: true }),
    numeric("financeMaintenance", "首年维修运维费（含税）", "元/年"),
    numeric("financeMaintenancePct", "首年维修运维费率", "%", { initial: "1", maximum: 100 }),
    numeric("financeOtherOperating", "首年其他运营费（含税）", "元/年", { initial: "0" }),
    numeric("financeManagement", "首年项目公司管理费", "元/年", { initial: "0" }),
    numeric("financeIncomeGrowthPct", "收入年变动率", "%", { initial: "0", minimum: -100, maximum: 100 }),
    numeric("financeOperatingGrowthPct", "运营成本年变动率", "%", { initial: "0", minimum: -100, maximum: 100 }),
    linked("annualNetSaving", "核定年净节约费用", "元/年", { minimum: -Infinity }),
  ] },
  { id: "funding", label: "资金筹措与偿还", fields: [
    numeric("financeEquityPct", "资本金比例", "%", { initial: "100", maximum: 100 }),
    numeric("financeShareholderDebt", "股东借款", "元", { initial: "0" }),
    numeric("financeBankRatePct", "银行贷款年利率", "%", { initial: "3.2", maximum: 100 }),
    numeric("financeBankConstructionRatePct", "银行贷款建设期年利率", "%", { initial: "6", maximum: 100 }),
    numeric("financeBankTerm", "银行贷款偿还期", "年", { minimum: 1, maximum: 40, integer: true }),
    numeric("financeBankMethod", "银行偿还方式", "", { initial: "annuity", choices: [
      { value: "annuity", label: "等额本息" }, { value: "principal", label: "等额本金" }, { value: "cashCapacity", label: "按还款能力" },
    ] }),
    numeric("financeShareholderRatePct", "股东借款年利率", "%", { initial: "3.5", maximum: 100 }),
    numeric("financeShareholderTerm", "股东借款偿还期", "年", { minimum: 1, maximum: 40, integer: true }),
    numeric("financeInvestmentSchedule", "各月投资比例（逗号分隔）", "%", { type: "text" }),
    numeric("financeReservePct", "盈余公积提取比例", "%", { initial: "10", maximum: 100 }),
    numeric("financeReserveCapPct", "盈余公积占资本金上限", "%", { initial: "50", maximum: 100 }),
    numeric("financeDividendPct", "可分配利润的分红比例", "%", { initial: "100", maximum: 100 }),
  ] },
  { id: "tax", label: "税费与抵扣", fields: [
    numeric("financeVatOutputPct", "托管收入销项增值税率", "%", { initial: "6", maximum: 100 }),
    numeric("financeVatConstructionPct", "建安工程进项增值税率", "%", { initial: "13", maximum: 100 }),
    numeric("financeVatEquipmentPct", "设备购置进项增值税率", "%", { initial: "13", maximum: 100 }),
    numeric("financeVatOtherConstructionPct", "建设其他费进项增值税率", "%", { initial: "13", maximum: 100 }),
    numeric("financeVatContingencyPct", "预备费进项增值税率", "%", { initial: "13", maximum: 100 }),
    numeric("financeVatPowerPct", "电费进项增值税率", "%", { initial: "13", maximum: 100 }),
    numeric("financeVatUtilitiesPct", "水气暖费进项增值税率", "%", { initial: "9", maximum: 100 }),
    numeric("financeVatMaintenancePct", "维保进项增值税率", "%", { initial: "9", maximum: 100 }),
    numeric("financeVatOtherPct", "其他运营费进项增值税率", "%", { initial: "0", maximum: 100 }),
    numeric("financeVatSurtaxPct", "增值税附加率", "%", { initial: "12", maximum: 100 }),
    numeric("financeIncomeTaxPct", "企业所得税率", "%", { initial: "25", maximum: 100 }),
    numeric("financeLossYears", "亏损结转年限", "年", { initial: "5", maximum: 40, integer: true }),
    numeric("financeVatCreditMode", "建设期进项税抵扣", "", { initial: "carry", choices: [{ value: "carry", label: "结转抵扣" }, { value: "off", label: "不结转" }] }),
    numeric("financeInitialVatCredit", "核定建设期可抵扣进项税"),
  ] },
];

export const energyFinanceInputIds = new Set(groupDefinitions.flatMap(group => group.fields.map(field => field.id)));
const definitions = new Map(groupDefinitions.flatMap(group => group.fields).map(field => [field.id, field]));
export const financeMonetaryInputUnits = new Map(groupDefinitions.flatMap(group => group.fields)
  .filter(field => /^元(?:\/|$)/u.test(field.unit)).map(field => [field.id, field.unit]));

function valueFor(values: Values, key: string): string { return Object.hasOwn(values, key) ? values[key]!.trim() : ""; }
const finite = (value: number) => Number.isFinite(value);
export const financeNumber = (value: number) => finite(value) ? value : null;
const first = (...values: number[]) => values.find(finite) ?? NaN;
const near = (left: number, right: number) => Math.abs(left - right) <= Math.max(1e-7, Math.abs(left) * 1e-8, Math.abs(right) * 1e-8);
const numberString = (value: number) => finite(value) ? String(Number(value.toPrecision(14))) : "";

function readNumber(definition: Definition, value: string): number {
  const result = parseFinanceNumber(value, definition.unit);
  if (!finite(result) || result < (definition.minimum ?? 0) || result > (definition.maximum ?? Infinity) || (definition.integer && !Number.isInteger(result))) return NaN;
  return result;
}

export function getFinanceProposalInputs(values: Values, financeValues: Values): Values {
  const additions: Values = {};
  let originalCalculations: EnergyCalculations | undefined;
  for (const definition of definitions.values()) {
    const key = definition.proposalField;
    if (!key || valueFor(values, key)) continue;
    const financeValue = valueFor(financeValues, definition.id);
    if (!finite(readNumber(definition, financeValue))) continue;
    if (definition.proposalCalculation) {
      originalCalculations ??= calculateOfficeFields(values);
      if (finite(proposalAmount(originalCalculations, definition.proposalCalculation))) continue;
    }
    additions[key] = financeValue;
  }
  return { ...values, ...additions };
}

function proposalAmount(proposal: EnergyCalculations, key: string): number {
  return proposal[key]?.value ?? NaN;
}

function validateField(definition: Definition, value: string): string | undefined {
  if (!value || definition.type === "text") return undefined;
  if (definition.choices) return definition.choices.some(choice => choice.value === value) ? undefined : "请选择有效选项";
  return finite(readNumber(definition, value)) ? undefined : definition.integer ? "请输入有效的整数" : "请输入有效的数值";
}

export function calculateEnergyFinance(rawPlan: Values, proposal: EnergyCalculations, financeValues: Values = {}): EnergyFinance {
  const fields = new Map<string, FinanceField>();
  const conflicts: EnergyFinance["conflicts"] = [];
  function compare(id: string, proposalValue: string, financeValue: string, planField?: string) {
    const field = fields.get(id)!;
    if (proposalValue) field.proposalValue = proposalValue;
    if (!proposalValue || !financeValue || field.error) return;
    const planNumber = readNumber(definitions.get(id)!, proposalValue);
    const financeNumber = readNumber(definitions.get(id)!, financeValue);
    if (!finite(planNumber) || !finite(financeNumber) || near(planNumber, financeNumber)) return;
    field.conflict = true;
    conflicts.push({ id, label: field.label, proposal: proposalValue, finance: financeValue, ...(planField && { proposalField: planField }) });
  }
  function suggest(id: string, candidate: number) {
    if (!finite(candidate) || candidate < 0) return;
    const field = fields.get(id)!;
    const manual = valueFor(financeValues, id);
    const text = numberString(candidate);
    compare(id, text, manual);
    if (!manual) field.value = text;
  }
  function error(id: string, message: string) { fields.get(id)!.error = message; }
  function n(id: string) {
    const field = fields.get(id)!;
    return field.error ? NaN : readNumber(definitions.get(id)!, field.value);
  }
  const rate = (id: string) => n(id) / 100;
  const amounts = (ids: string[]) => ids.map(n).reduce((total, value) => total + value, 0);

  const groups = groupDefinitions.map(group => ({ id: group.id, label: group.label, fields: group.fields.map(definition => {
    const { id, label, unit, proposalField, proposalCalculation, choices, type, required } = definition;
    const estimate = proposalCalculation ? numberString(proposalAmount(proposal, proposalCalculation)) : "";
    const proposalValue = estimate || (proposalField ? valueFor(rawPlan, proposalField) : "");
    const manual = valueFor(financeValues, id);
    const value = manual || proposalValue || definition.initial || "";
    const field: FinanceField = { id, label, unit, proposalField, choices, type, value, required: Boolean(required), error: validateField(definition, value) };
    fields.set(id, field);
    if (proposalField) compare(id, proposalValue, manual, proposalField);
    return field;
  }) }));

  const listedCosts = componentFields.map(field => n(field.id));
  const listedSum = listedCosts.some(finite) && componentFields.every(field => !fields.get(field.id)!.error)
    ? listedCosts.filter(finite).reduce((total, value) => total + value, 0) : NaN;
  const rawListed = componentFields.map(definition => {
    const entered = fields.get(definition.id)!.proposalValue ?? "";
    return { entered, value: readNumber(definition, entered) };
  });
  const rawListedCost = rawListed.some(item => item.entered) && rawListed.every(item => !item.entered || finite(item.value))
    ? rawListed.reduce((total, item) => total + (item.entered ? item.value : 0), 0) : NaN;
  const planLinked = first(proposalAmount(proposal, "proposalInvestmentSubtotal"),
    rawListedCost,
    proposalAmount(proposal, "investmentSubtotal"));
  const splitIds = ["financeConstruction", "financeEquipment"] as const;
  const taxableSplit = splitIds.map(n);
  const splitTotal = taxableSplit.every(finite) ? taxableSplit[0]! + taxableSplit[1]! : NaN;
  suggest("financeEngineering", first(planLinked, listedSum));
  const engineeringField = fields.get("financeEngineering")!;
  const explicitEngineering = valueFor(financeValues, "financeEngineering") ? n("financeEngineering") : NaN;
  const linkedLineEdited = componentFields.some(field => valueFor(financeValues, field.id));
  if (finite(explicitEngineering) && finite(splitTotal) && !near(explicitEngineering, splitTotal)) {
    error("financeEngineering", "工程费合计须与建安工程费、设备购置费之和一致");
  }
  if (!engineeringField.error && !valueFor(financeValues, "financeEngineering")) {
    engineeringField.value = numberString(first(splitTotal, linkedLineEdited ? listedSum : NaN, planLinked, listedSum));
    if (finite(splitTotal) && !linkedLineEdited) compare("financeEngineering", numberString(planLinked), engineeringField.value);
  }
  engineeringField.required = true;
  const engineering = n("financeEngineering");
  for (const [index, id] of splitIds.entries()) {
    const cost = taxableSplit[index]!;
    if (cost > engineering && !near(cost, engineering)) error(id, "分项金额须小于或等于工程费合计");
  }

  const otherCost = fields.get("financeOtherConstruction")!;
  if (!otherCost.value) otherCost.value = numberString(engineering * rate("financeOtherConstructionPct"));
  suggest("financeIncome", proposalAmount(proposal, "serviceFee"));
  suggest("financePayroll", n("serviceStaff") === 0 ? 0 : n("serviceStaff") * n("serviceStaffCost"));
  suggest("financePower", proposalAmount(proposal, "baselineElectricityCost") - proposalAmount(proposal, "annualElectricitySavingCost"));
  const waterAfter = proposalAmount(proposal, "baselineWaterCost") - proposalAmount(proposal, "annualWaterSavingCost");
  const heatAfter = proposalAmount(proposal, "basisHeatCost") - proposalAmount(proposal, "annualHeatSavingCost");
  suggest("financeUtilities", waterAfter + heatAfter);
  if (!fields.get("financeMaintenance")!.value) fields.get("financeMaintenance")!.value = numberString(engineering * rate("financeMaintenancePct"));

  const constructionMonths = n("financeConstructionMonths");
  const scheduleField = fields.get("financeInvestmentSchedule")!;
  let schedule = scheduleField.value ? scheduleField.value.split(/[，,；;]+/).map(value => parseFinanceNumber(value, "%"))
    : Array.from({ length: finite(constructionMonths) ? Math.max(1, constructionMonths) : 0 }, () => 100 / Math.max(1, constructionMonths));
  if (scheduleField.value && (!finite(constructionMonths) || schedule.length !== Math.max(1, constructionMonths)
    || schedule.some(value => !finite(value) || value < 0) || !near(schedule.reduce((sum, value) => sum + value, 0), 100))) {
    error("financeInvestmentSchedule", "月数须与建设期一致，各月比例合计须为100%");
    schedule = [];
  }
  const fundingMonths = schedule.length ? schedule.reduce((sum, value, index) => sum + value / 100 * Math.max(0, constructionMonths - index), 0) : NaN;
  const equityRate = rate("financeEquityPct");
  const shareholderDebt = n("financeShareholderDebt");
  const noDebt = equityRate === 1 && shareholderDebt === 0;
  const interestField = fields.get("financeConstructionInterest")!;
  const investment = projectInvestment({
    engineering, otherConstruction: n("financeOtherConstruction"), contingencyRate: rate("contingencyPct"),
    workingCapital: n("financeWorkingCapital"), equityRate, shareholderDebt, bankRate: rate("financeBankConstructionRatePct"),
    shareholderRate: rate("financeShareholderRatePct"), constructionMonths: fundingMonths,
    explicitInterest: interestField.value ? n(interestField.id) : undefined,
  });
  if (!interestField.value) interestField.value = numberString(investment.interest);
  if (finite(investment.total) && !finite(investment.bank)) error("financeShareholderDebt", "股东借款超过资本金以外的资金需求");
  const years = n("contractYears");
  const depreciation = fields.get("financeDepreciationYears")!;
  if (!depreciation.value) depreciation.value = numberString(years);
  const bankTerm = fields.get("financeBankTerm")!, shareholderTerm = fields.get("financeShareholderTerm")!;
  bankTerm.required = investment.bank > 0;
  shareholderTerm.required = investment.shareholderDebt > 0;
  for (const field of [bankTerm, shareholderTerm]) {
    if (field.required && n(field.id) > years) error(field.id, "偿还期须在运营期内");
  }
  const recoverable = (type: "Construction" | "Equipment" | "OtherConstruction" | "Contingency", gross: number) => separateVat(gross, rate("financeVat" + type + "Pct"));
  const [, specifiedEquipment] = taxableSplit;
  const equipmentForVat = finite(specifiedEquipment) ? specifiedEquipment : finite(taxableSplit[0]!) ? Math.max(0, engineering - taxableSplit[0]!) : NaN;
  const baseCredit = splitIds.some(id => fields.get(id)!.error) ? NaN : finite(equipmentForVat)
    ? recoverable("Equipment", equipmentForVat) + recoverable("Construction", engineering - equipmentForVat)
    : rate("financeVatEquipmentPct") === rate("financeVatConstructionPct") ? recoverable("Equipment", engineering) : NaN;
  const credit = fields.get("financeInitialVatCredit")!;
  if (!credit.value) credit.value = numberString(baseCredit + recoverable("OtherConstruction", investment.otherConstruction) + recoverable("Contingency", investment.contingency));
  if (n(credit.id) > investment.capital) error(credit.id, "进项税额须小于或等于资本性支出");
  const creditMode = fields.get("financeVatCreditMode")!;
  credit.required = creditMode.value === "carry";
  const initialVatCredit = creditMode.error ? NaN : creditMode.value === "off" ? 0 : n(credit.id);
  const basis = fields.get("financeDepreciableBase")!;
  const statedBasis = Boolean(basis.value);
  if (!statedBasis) basis.value = numberString(investment.capital - initialVatCredit);
  if (n(basis.id) > investment.capital) error(basis.id, "资产摊销计税基础须小于或等于资本性支出");
  if (n("financeResidual") > n(basis.id)) error("financeResidual", "期末资产回收残值须小于或等于资产摊销计税基础");
  const bankMethod = fields.get("financeBankMethod")!;
  const projection: ProjectionInputs = {
    years, investment, income: n("financeIncome"), payroll: n("financePayroll"), power: n("financePower"), utilities: n("financeUtilities"),
    maintenance: n("financeMaintenance"), otherOperating: n("financeOtherOperating"), management: n("financeManagement"),
    incomeGrowth: rate("financeIncomeGrowthPct"), operatingGrowth: rate("financeOperatingGrowthPct"),
    vatOutput: rate("financeVatOutputPct"), vatPower: rate("financeVatPowerPct"), vatUtilities: rate("financeVatUtilitiesPct"),
    vatMaintenance: rate("financeVatMaintenancePct"), vatOther: rate("financeVatOtherPct"),
    initialVatCredit,
    surtax: rate("financeVatSurtaxPct"), incomeTaxRate: rate("financeIncomeTaxPct"),
    recoverWorkingCapital: true, residual: n("financeResidual"), depreciableBase: statedBasis ? n(basis.id) : undefined,
    depreciationYears: n(depreciation.id), lossYears: n("financeLossYears"),
    bankRate: rate("financeBankRatePct"), bankTerm: investment.bank === 0 || noDebt ? 1 : bankMethod.error ? NaN : n(bankTerm.id),
    bankMethod: bankMethod.value as DebtMethod,
    shareholderRate: rate("financeShareholderRatePct"), shareholderTerm: investment.shareholderDebt === 0 ? 1 : n(shareholderTerm.id),
    reserveRate: rate("financeReservePct"), reserveCapRate: rate("financeReserveCapPct"), dividendRate: rate("financeDividendPct"),
  };
  const operations = projectOperations(projection);
  const discount = rate("discountPct");
  const projectFlows = operations.map(row => row.projectFlow);
  const equityFlows = operations.map(row => row.equityFlow);
  const beforeTaxFlows = operations.map(row => row.beforeTaxProjectFlow);
  const beforeEquityTaxFlows = operations.map(row => row.beforeIncomeTaxEquityFlow);
  const metrics = [
    ["totalInvestment", "项目总投资", "元", investment.total],
    ["projectNpv", "全投资净现值（税后）", "元", netPresentValue(investment.unleveredInvestment, projectFlows, discount)],
    ["projectIrr", "全投资内部收益率（税后）", "%", internalRate(investment.unleveredInvestment, projectFlows)],
    ["equityIrr", "资本金内部收益率（税后）", "%", internalRate(investment.equity, equityFlows)],
    ["staticPayback", "全投资静态回收期（税后）", "年", cashPayback(investment.unleveredInvestment, projectFlows)],
    ["discountedPayback", "全投资动态回收期（税后）", "年", cashPayback(investment.unleveredInvestment, projectFlows, discount)],
    ["projectIrrBeforeTax", "全投资内部收益率（税前）", "%", internalRate(investment.unleveredInvestment, beforeTaxFlows)],
    ["equityIrrBeforeTax", "资本金内部收益率（税前）", "%", internalRate(investment.equity, beforeEquityTaxFlows)],
    ["equityNpv", "资本金净现值（税后）", "元", netPresentValue(investment.equity, equityFlows, discount)],
    ["netProfit", "运营期累计净利润", "元", operations.length ? operations.reduce((sum, row) => sum + row.netProfit, 0) : NaN],
  ].map(([id, label, unit, value]) => ({ id: String(id), label: String(label), unit: String(unit), value: financeNumber(Number(value)) }));

  const proposalValues: Values = {};
  if (!conflicts.length && ![...fields.values()].some(field => field.conflict || field.error) && finite(engineering)) {
    if (!valueFor(rawPlan, "contingencyPct") && !valueFor(financeValues, "contingencyPct")) {
      proposalValues.contingencyPct = fields.get("contingencyPct")!.value;
    }
    proposalValues._financeEngineeringInvestment = numberString(engineering);
    for (const [key, value] of Object.entries({ _financeOtherConstruction: investment.otherConstruction, _financeWorkingCapital: investment.workingCapital,
      _financeConstructionInterest: investment.interest })) {
      if (finite(value)) proposalValues[key] = numberString(value);
    }
    if (finite(investment.unleveredInvestment) && projectFlows.length && projectFlows.every(finite)) {
      proposalValues._financeInitialProject = numberString(investment.unleveredInvestment);
      proposalValues._financeProjectCashFlows = projectFlows.map(numberString).join(", ");
    }
  }
  const statedFlows = parseCashFlowSeries(valueFor(rawPlan, "annualCashFlows"));
  if (statedFlows.length && statedFlows.every(finite) && projectFlows.length && projectFlows.every(finite)) {
    const mismatch = statedFlows.findIndex((cash, index) => index < projectFlows.length && !near(cash, projectFlows[index]!));
    if (statedFlows.length !== projectFlows.length || mismatch >= 0) {
      const yearLabel = (cash: number[]) => statedFlows.length === projectFlows.length
        ? `第${mismatch + 1}年 ${numberString(cash[mismatch]!)} 元` : `${cash.length} 年`;
      conflicts.push({ id: "annualCashFlows", label: "运营期净现金流量", proposal: yearLabel(statedFlows), finance: yearLabel(projectFlows), proposalField: "annualCashFlows" });
    }
  }
  const sections = financeSchedules({
    projection, operations, schedule, discount,
    constructionCosts: taxableSplit,
    engineeringItems: componentFields.map(field => [field.label, n(field.id)]),
    constructionVat: n(credit.id),
    annualNetSaving: first(n("annualNetSaving"), proposalAmount(proposal, "annualProjectSaving")),
  });
  return { groups, metrics, sections, conflicts, proposalValues };
}
