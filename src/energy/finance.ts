import { cashPayback, internalRateReview, netPresentValue, parseCashFlowSeries, parseFinanceNumber, separateVat, type DebtMethod, type InternalRateReview } from "./finance-math.js";
import { projectInvestment, projectOperations, type ProjectionInputs } from "./finance-projection.js";
import { financeSchedules } from "./finance-schedules.js";
import { buildConstructionPlan, constructionQuarterCount, readConstructionQuarterShares, validConstructionPaymentTerms } from "./finance-construction.js";
import { financeWorkbookDefaults, officeFinanceWorkbookInvestmentReference } from "./finance-workbook-defaults.js";
import { calculateOfficeFields, hasPendingBudgetInvestment, usesBudgetInvestmentEstimate, usesSolarInvestmentEstimate } from "./office-formulas.js";
import { officeFields } from "./office-fields.js";
import type { EnergyCalculations } from "./types.js";

type Values = Record<string, string>;
type FinanceValue = string | number | null;
type Choice = { value: string; label: string };
export type FinanceSection = { id: string; label: string; columns: string[]; note?: string;
  rows: { label: string; unit: string; values: FinanceValue[]; pending?: boolean }[] };
export type EnergyFinance = {
  groups: { id: string; label: string; help?: string; fields: FinanceField[] }[];
  metrics: { id: string; label: string; unit: string; value: number | null; irrStatus?: InternalRateReview["status"] }[];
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
  calculated?: boolean; missing?: string[];
  defaultValue?: string; defaultSource?: string; usingDefault?: boolean;
};
type Group = { id: string; label: string; help?: string; fields: Definition[] };
const numeric = (id: string, label: string, unit = "元", options: Omit<Definition, "id" | "label" | "unit"> = {}): Definition => ({ id, label, unit, ...options });
const linked = (id: string, label: string, unit = "元", options: Omit<Definition, "id" | "label" | "unit" | "proposalField"> = {}) => numeric(id, label, unit, { proposalField: id, ...options });

const componentFields = [
  linked("lightingInvestment", "照明改造投资", "元", { proposalCalculation: "lightingInvestmentUsed" }),
  linked("solarInvestment", "光伏投资", "元", { proposalCalculation: "solarInvestmentUsed" }),
  linked("waterInvestment", "雨水回收投资", "元", { proposalCalculation: "waterInvestmentUsed" }),
  linked("monitorInvestment", "能源监测平台投资", "元", { proposalCalculation: "monitorInvestmentUsed" }),
  linked("heatingInvestment", "供暖气候补偿投资", "元", { proposalCalculation: "heatingInvestmentUsed" }),
  linked("transformerInvestment", "变压器改造投资", "元", { proposalCalculation: "transformerInvestmentUsed" }),
  linked("otherInvestment", "其他改造投资", "元", { proposalCalculation: "otherInvestmentUsed" }),
];
const componentConstructionFields = componentFields.map(({ id, label }) => {
  const component = id === "otherInvestment" ? "OtherMeasure" : id[0]!.toUpperCase() + id.slice(1, -"Investment".length);
  return numeric(`finance${component}Construction`, label.replace(/投资$/u, "建安工程费"));
});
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
  { id: "engineering-split", label: "工程费分项拆分（含税）",
    help: "按本次报价填写各项核定建安工程费，明确无建安费时填 0。同项设备购置费按投资差额计算。",
    fields: componentConstructionFields },
  { id: "operating", label: "营业收入与运营成本", fields: [
    numeric("financeIncome", "首年托管收入（含税）", "元/年", { required: true }),
    numeric("financePayroll", "首年人员工资及福利", "元/年", { required: true }),
    linked("serviceStaff", "运维人员", "人", { integer: true }),
    linked("serviceStaffCost", "人均工资及福利", "元/人·年", { proposalCalculation: "serviceStaffCostPerPerson" }),
    numeric("financePower", "首年电费（含税）", "元/年", { required: true }),
    numeric("financeUtilities", "首年水、气、暖费（含税）", "元/年", { required: true }),
    numeric("financeMaintenance", "首年维修运维费（含税）", "元/年"),
    numeric("financeMaintenancePct", "首年维修运维费率", "%", { initial: "1", maximum: 100 }),
    numeric("financeOtherOperating", "首年其他运营费（含税）", "元/年", { initial: "0" }),
    numeric("financeManagement", "首年项目公司管理费", "元/年", { initial: "0" }),
    numeric("financeIncomeGrowthPct", "收入年变动率", "%", { initial: "0", minimum: -100, maximum: 100 }),
    numeric("financeOperatingGrowthPct", "运营成本年变动率", "%", { initial: "0", minimum: -100, maximum: 100 }),
    linked("annualIncrementalOpexWan", "改造新增年运维费用", "元/年", { required: true }),
    linked("annualNetSaving", "测算年净节约费用", "元/年", { minimum: -Infinity }),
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
    numeric("financeConstructionQuarterShares", "建安工程各季度完成比例（逗号分隔）", "%", { type: "text" }),
    numeric("financeEquipmentQuarterShares", "设备购置各季度完成比例（逗号分隔）", "%", { type: "text" }),
    numeric("financeOtherConstructionQuarterShares", "工程建设其他费各季度比例（逗号分隔）", "%", { type: "text" }),
    numeric("financeContingencyQuarterShares", "预备费各季度比例（逗号分隔）", "%", { type: "text" }),
    numeric("financeConstructionProgressPaymentPct", "建安进度款支付比例", "%", { maximum: 100 }),
    numeric("financeConstructionAcceptancePaymentPct", "建安验收累计支付比例", "%", { maximum: 100 }),
    numeric("financeConstructionRetentionPct", "建安质保金比例（运营首年支付）", "%", { maximum: 100 }),
    numeric("financeReservePct", "盈余公积提取比例", "%", { initial: "10", maximum: 100 }),
    numeric("financeReserveCapPct", "盈余公积占资本金上限", "%", { initial: "50", maximum: 100 }),
    numeric("financeDividendPct", "可分配利润的分红比例", "%", { initial: "100", maximum: 100 }),
  ] },
  { id: "tax", label: "税费与抵扣", fields: [
    numeric("financeVatOutputPct", "托管收入销项增值税率", "%", { initial: "6", maximum: 100 }),
    numeric("financeVatConstructionPct", "建安工程进项增值税率", "%", { initial: "13", maximum: 100 }),
    numeric("financeVatEquipmentPct", "设备购置进项增值税率", "%", { initial: "13", maximum: 100 }),
    numeric("financeVatOtherConstructionPct", "建设其他费进项增值税率", "%", { initial: "13", maximum: 100 }),
    numeric("financeVatContingencyPct", "投资估算预备费进项税率", "%", { initial: "13", maximum: 100 }),
    numeric("financeVatContingencyPaymentPct", "施工付款预备费进项税率", "%", { maximum: 100 }),
    numeric("financeVatAdjustmentPct", "施工付款进项税调整率", "%", { maximum: 100 }),
    numeric("financeVatPowerPct", "电费进项增值税率", "%", { initial: "13", maximum: 100 }),
    numeric("financeVatUtilitiesPct", "水气暖费进项增值税率", "%", { initial: "9", maximum: 100 }),
    numeric("financeVatMaintenancePct", "维保进项增值税率", "%", { initial: "9", maximum: 100 }),
    numeric("financeVatOtherPct", "其他运营费进项增值税率", "%", { initial: "0", maximum: 100 }),
    numeric("financeVatSurtaxPct", "增值税附加率", "%", { initial: "12", maximum: 100 }),
    numeric("financeIncomeTaxPct", "企业所得税率", "%", { initial: "25", maximum: 100 }),
    numeric("financeIncomeTaxReliefSchedule", "各运营年所得税减免额（逗号分隔，数字无千分位）", "元", { type: "text" }),
    numeric("financeLossYears", "亏损结转年限", "年", { initial: "5", maximum: 40, integer: true }),
    numeric("financeVatCreditMode", "建设期进项税抵扣", "", { initial: "carry", choices: [{ value: "carry", label: "结转抵扣" }, { value: "off", label: "不结转" }] }),
    numeric("financeInitialVatCredit", "核定建设期可抵扣进项税"),
  ] },
  { id: "sensitivity", label: "敏感性分析", fields: [
    numeric("financeIncomeSensitivityPct", "收入情景变动率", "%", { initial: "-10", minimum: -100, maximum: 100 }),
    numeric("financeOperatingCostSensitivityPct", "运营成本情景变动率", "%", { initial: "5", minimum: -100, maximum: 100 }),
  ] },
];

export const financeCoefficientDefinitions = groupDefinitions.flatMap(group => group.fields)
  .filter(field => field.unit === "%" && field.id.startsWith("finance"))
  .map(({ id, label, initial }) => ({ id, label, initial }));
export const energyFinanceInputIds = new Set(groupDefinitions.flatMap(group => group.fields.map(field => field.id)));
const definitions = new Map(groupDefinitions.flatMap(group => group.fields).map(field => [field.id, field]));
export const financeMonetaryInputUnits = new Map(groupDefinitions.flatMap(group => group.fields)
  .filter(field => field.type !== "text" && /^元(?:\/|$)/u.test(field.unit)).map(field => [field.id, field.unit]));

const baseDataFields = [
  "financeConstructionMonths", "contractYears", "discountPct", "financeEngineering", "financeConstruction", "financeEquipment",
  "financeOtherConstructionPct", "contingencyPct", "financeWorkingCapital", "financeResidual", "financeDepreciationYears",
  "financeEquityPct", "financeShareholderDebt", "financeShareholderRatePct", "financeBankConstructionRatePct",
  "financeBankRatePct", "financeBankTerm", "financeBankMethod",
  "financeVatConstructionPct", "financeVatEquipmentPct", "financeVatOtherConstructionPct", "financeVatContingencyPct",
  "financeVatContingencyPaymentPct", "financeVatAdjustmentPct", "financeInitialVatCredit", "financeDepreciableBase",
  "financeVatOutputPct", "financeVatPowerPct", "financeVatUtilitiesPct", "financeVatMaintenancePct", "financeVatSurtaxPct",
  "financeIncomeTaxPct", "financeLossYears", "financeVatCreditMode",
] as const;

function financeInputSummary(fields: ReadonlyMap<string, FinanceField>, entered: Values): FinanceSection {
  return {
    id: "base-data", label: "表01 基础数据表", columns: ["测算取值", "取值依据"],
    rows: baseDataFields.flatMap(id => {
      const field = fields.get(id);
      const definition = definitions.get(id);
      if (!field || !definition) return [];
      const value = !field.value || field.error ? null : field.choices
        ? field.choices.find(choice => choice.value === field.value)?.label ?? null : financeNumber(readNumber(definition, field.value));
      const source = field.error ?? (value === null ? field.required ? "待补" : "未填写"
        : field.usingDefault ? field.defaultSource ?? "默认值"
          : field.proposalValue && field.value === field.proposalValue ? "编辑方案联动"
            : entered[id]?.trim() === field.value ? "投资运营测算填报"
              : definition.initial === field.value ? "通用初始值" : "按项目参数计算");
      return [{ label: field.label, unit: field.unit, values: [value, source],
        pending: Boolean(field.error || field.required && value === null) }];
    }),
  };
}

const workbookProposalInputs = new Set(["contractYears", "discountPct", "contingencyPct"]);
const calculatedWorkbookDefaults = new Set([
  "financeConstruction", "financeEquipment", "financeOtherConstruction", "financeConstructionInterest",
  "financeDepreciationYears",
]);
const optionalWorkbookFields = new Set([
  "serviceStaff", "serviceStaffCost", "financeMaintenancePct", "financeOtherOperating", "financeVatOtherPct",
]);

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

export function getFinanceProposalInputs(values: Values, financeValues: Values, useWorkbookDefaults = true): Values {
  const additions: Values = {};
  const workbook = useWorkbookDefaults ? financeWorkbookDefaults(values.projectName) : undefined;
  let originalCalculations: EnergyCalculations | undefined;
  const hasPlanInput = (id: string) => Boolean(valueFor(values, id));
  for (const definition of definitions.values()) {
    const key = definition.proposalField;
    if (!key || valueFor(values, key)) continue;
    if (key === "solarInvestment" && usesSolarInvestmentEstimate(hasPlanInput)
      || usesBudgetInvestmentEstimate(key, hasPlanInput)) continue;
    const financeValue = valueFor(financeValues, definition.id)
      || (workbookProposalInputs.has(key) ? workbook?.[definition.id]?.value ?? "" : "");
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

export function calculateEnergyFinance(rawPlan: Values, proposal: EnergyCalculations, financeValues: Values = {},
  useWorkbookDefaults = true): EnergyFinance {
  const fields = new Map<string, FinanceField>();
  const conflicts: EnergyFinance["conflicts"] = [];
  const hasPlanInput = (id: string) => Boolean(valueFor(rawPlan, id));
  const workbook = useWorkbookDefaults ? financeWorkbookDefaults(rawPlan.projectName) : undefined;
  const engineeringSource = "proposalInvestmentSubtotal";
  const solarEstimateApplicable = usesSolarInvestmentEstimate(hasPlanInput);
  const investmentPending = hasPendingBudgetInvestment(id => proposalAmount(proposal, id), hasPlanInput,
    id => parseFinanceNumber(valueFor(rawPlan, id), officeFields.get(id)?.unit));
  const sharedEngineering = solarEstimateApplicable || componentFields.some(field => usesBudgetInvestmentEstimate(field.id, hasPlanInput))
    || finite(proposalAmount(proposal, engineeringSource));
  const missing = (...ids: string[]) => [...new Set(ids.flatMap(id => {
    const calculation = proposal[id];
    return calculation?.value != null ? [] : [...calculation?.missing ?? [], ...calculation?.issues?.flatMap(issue => issue.fields) ?? []];
  }))];
  function compare(id: string, proposalValue: string, financeValue: string, planField?: string) {
    const field = fields.get(id)!;
    if (proposalValue) field.proposalValue = proposalValue;
    if (!financeValue || field.error) return;
    if (!proposalValue) {
      if (field.calculated) {
        field.conflict = true;
        conflicts.push({ id, label: field.label, proposal: "待核", finance: financeValue });
      }
      return;
    }
    const planNumber = readNumber(definitions.get(id)!, proposalValue);
    const financeNumber = readNumber(definitions.get(id)!, financeValue);
    if (!finite(planNumber) || finite(financeNumber) && near(planNumber, financeNumber)) return;
    field.conflict = true;
    conflicts.push({ id, label: field.label, proposal: proposalValue, finance: financeValue, ...(planField && { proposalField: planField }) });
  }
  function suggest(id: string, candidate: number) {
    if (!finite(candidate) || candidate < 0) return;
    const field = fields.get(id)!;
    const manual = valueFor(financeValues, id);
    const text = numberString(candidate);
    compare(id, text, manual);
    if (!manual) {
      field.value = text;
      if (field.usingDefault) field.usingDefault = false;
    }
  }
  function useCalculation(id: string, candidate: number, sources: string[] = []) {
    const field = fields.get(id)!;
    field.calculated = true;
    delete field.proposalField;
    delete field.error;
    if (field.usingDefault) field.usingDefault = false;
    const calculatedText = numberString(candidate);
    field.value = finite(readNumber(definitions.get(id)!, calculatedText)) ? calculatedText : "";
    if (!field.value && sources.length) field.missing = sources;
    compare(id, field.value, valueFor(financeValues, id));
  }
  function error(id: string, message: string) { fields.get(id)!.error = message; }
  function useWorkbookDefault(id: string, value = workbook?.[id]?.value) {
    const field = fields.get(id)!;
    if (!field.defaultSource || !value || valueFor(financeValues, id)) return;
    field.value = value;
    field.defaultValue = value;
    field.usingDefault = true;
  }
  function n(id: string) {
    const field = fields.get(id)!;
    return field.error ? NaN : readNumber(definitions.get(id)!, field.value);
  }
  const rate = (id: string) => n(id) / 100;
  const amounts = (ids: string[]) => ids.map(n).reduce((total, value) => total + value, 0);

  const groups = groupDefinitions.map(group => ({ id: group.id, label: group.label, help: group.help, fields: group.fields.map(definition => {
    const { id, label, unit, proposalField, proposalCalculation, choices, type, required } = definition;
    const calculationId = id === "annualNetSaving" ? "annualRealizableNetSaving" : proposalCalculation;
    const amount = calculationId ? proposalAmount(proposal, calculationId) : NaN;
    const estimate = numberString(amount);
    const calculated = id === "annualNetSaving" || id === "solarInvestment" && solarEstimateApplicable
      || usesBudgetInvestmentEstimate(id, hasPlanInput) || id === "serviceStaffCost" && estimate !== "";
    const proposalValue = calculated ? estimate : estimate || (proposalField ? valueFor(rawPlan, proposalField) : "");
    const manual = valueFor(financeValues, id);
    const reference = workbook?.[id];
    const basisDefault = !calculatedWorkbookDefaults.has(id) ? reference?.value : undefined;
    const value = proposalValue || manual || basisDefault || definition.initial || "";
    const field: FinanceField = { id, label, unit, proposalField, choices, type, value, required: Boolean(required), error: validateField(definition, value),
      ...(reference && { defaultValue: reference.value, defaultSource: reference.source, usingDefault: Boolean(!proposalValue && !manual && basisDefault) }) };
    fields.set(id, field);
    if (calculated) useCalculation(id, amount, calculationId ? missing(calculationId) : []);
    else if (proposalField) compare(id, proposalValue, manual, proposalField);
    return field;
  }) }));

  const listedCosts = componentFields.map(field => n(field.id));
  const listedSum = !investmentPending && listedCosts.some(finite) && componentFields.every(field => !fields.get(field.id)!.error)
    ? listedCosts.filter(finite).reduce((total, value) => total + value, 0) : NaN;
  const rawListed = componentFields.map(definition => {
    const entered = fields.get(definition.id)!.proposalValue ?? "";
    return { entered, value: readNumber(definition, entered) };
  });
  const rawListedCost = !investmentPending && rawListed.some(item => item.entered) && rawListed.every(item => !item.entered || finite(item.value))
    ? rawListed.reduce((total, item) => total + (item.entered ? item.value : 0), 0) : NaN;
  const planLinked = first(proposalAmount(proposal, "proposalInvestmentSubtotal"), rawListedCost, proposalAmount(proposal, "investmentSubtotal"));
  const splitIds = ["financeConstruction", "financeEquipment"] as const;
  const taxableSplit = splitIds.map(n);
  const splitTotal = taxableSplit.every(finite) ? taxableSplit[0]! + taxableSplit[1]! : NaN;
  const engineeringField = fields.get("financeEngineering")!;
  const explicitEngineering = valueFor(financeValues, "financeEngineering") ? n("financeEngineering") : NaN;
  const linkedLineEdited = componentFields.some(field => valueFor(financeValues, field.id));
  const planHasInvestmentAmounts = componentFields.some(({ id }) => hasPlanInput(id) || valueFor(financeValues, id)
    || proposalAmount(proposal, `${id}Used`) > 0);
  if (investmentPending || sharedEngineering && !(workbook && !solarEstimateApplicable && !planHasInvestmentAmounts && !finite(planLinked))) {
    useCalculation("financeEngineering", proposalAmount(proposal, engineeringSource), missing(engineeringSource));
  } else {
    suggest("financeEngineering", first(planLinked, listedSum));
    if (finite(explicitEngineering) && finite(splitTotal) && !near(explicitEngineering, splitTotal)) {
      error("financeEngineering", "工程费合计须与建安工程费、设备购置费之和一致");
    }
    if (!engineeringField.error && !valueFor(financeValues, "financeEngineering")) {
      const inferred = first(splitTotal, linkedLineEdited ? listedSum : NaN, planLinked, listedSum);
      if (finite(inferred)) {
        engineeringField.value = numberString(inferred);
        if (engineeringField.usingDefault) engineeringField.usingDefault = false;
      } else useWorkbookDefault("financeEngineering");
      if (finite(splitTotal) && !linkedLineEdited) compare("financeEngineering", numberString(planLinked), engineeringField.value);
    }
  }
  engineeringField.required = true;
  const engineering = n("financeEngineering");
  if (workbook && near(engineering, officeFinanceWorkbookInvestmentReference.engineering)
      && splitIds.every(id => !valueFor(financeValues, id))) {
    for (const id of splitIds) useWorkbookDefault(id);
  }
  if (sharedEngineering && finite(engineering) && finite(splitTotal) && !near(engineering, splitTotal)) {
    for (const id of splitIds) error(id, "建安工程费及设备购置费之和须与方案工程费合计一致");
  }
  for (const [index, id] of splitIds.entries()) {
    const cost = taxableSplit[index]!;
    if (cost > engineering && !near(cost, engineering)) error(id, "分项金额须小于或等于工程费合计");
    if (!valueFor(financeValues, id) && finite(taxableSplit[1 - index]!) && !fields.get(splitIds[1 - index]!)!.error && finite(engineering)) {
      useCalculation(id, Math.max(0, engineering - taxableSplit[1 - index]!));
    }
  }
  const lightingInstallation = proposalAmount(proposal, "lightingInstallationCostUsed");
  const lightingEquipment = proposalAmount(proposal, "lightingEquipmentCost");
  const lightingConstructionId = componentConstructionFields[0]!.id;
  if (!valueFor(financeValues, lightingConstructionId) && lightingInstallation >= 0 && lightingEquipment >= 0
      && near(lightingInstallation + lightingEquipment, n("lightingInvestment"))) {
    suggest(lightingConstructionId, lightingInstallation);
  }
  const engineeringBreakdown = componentFields.map(({ id, label }, index) => {
    const splitId = componentConstructionFields[index]!.id;
    const entered = Boolean(valueFor(financeValues, splitId));
    // The proposal treats an omitted, unselected other measure as zero.
    const cost = id === "otherInvestment" && !hasPlanInput("otherMeasures") && !fields.get(id)!.value && sharedEngineering
      && !fields.get(id)!.error ? 0 : n(id);
    if (cost === 0 && !entered) useCalculation(splitId, 0);
    if (n(splitId) > cost && !near(n(splitId), cost)) error(splitId, "建安工程费须小于或等于同项投资");
    const construction = cost === 0 && !fields.get(splitId)!.error ? 0 : n(splitId);
    const equipment = finite(cost) && finite(construction) ? Math.max(0, cost - construction) : NaN;
    return { label, splitId, cost, construction: finite(cost) ? construction : NaN, equipment, entered };
  });
  const reviewedCost = engineeringBreakdown.reduce((total, item) => total + item.cost, 0);
  const reviewedConstruction = engineeringBreakdown.reduce((total, item) => total + item.construction, 0);
  const remaining = engineeringBreakdown.filter(item => !finite(item.construction)).map(item => item.splitId);
  const reconciled = finite(reviewedCost) && finite(engineering) && near(reviewedCost, engineering);
  const useBreakdown = engineeringBreakdown.some(item => item.entered)
    || reconciled && !remaining.length && splitIds.every(id => !valueFor(financeValues, id));
  if (useBreakdown) {
    useCalculation("financeConstruction", reconciled ? reviewedConstruction : NaN, remaining.length ? remaining : ["financeEngineering"]);
    useCalculation("financeEquipment", reconciled ? Math.max(0, engineering - reviewedConstruction) : NaN, remaining.length ? remaining : ["financeEngineering"]);
    if (!remaining.length && finite(engineering) && !reconciled) {
      error("financeConstruction", "各项改造投资合计须与本次工程费合计一致");
      error("financeEquipment", "各项改造投资合计须与本次工程费合计一致");
    }
  } else if (finite(engineering)) {
    for (const id of splitIds) if (!fields.get(id)!.value && remaining.length) fields.get(id)!.missing = remaining;
  }
  const constructionCosts = splitIds.map(n);
  const engineeringSplit: FinanceSection = {
    id: "engineering-split", label: "工程费分项拆分表", columns: ["含税合计", "建安工程费", "设备购置费"],
    rows: [...engineeringBreakdown.map(({ label, cost, construction, equipment }) => ({
      label, unit: "元", values: [cost, construction, equipment].map(financeNumber), pending: true,
    })), { label: "合计", unit: "元", values: [engineering, ...constructionCosts].map(financeNumber), pending: true }],
  };

  const otherCost = fields.get("financeOtherConstruction")!;
  if (!otherCost.value) {
    otherCost.value = numberString(engineering * rate("financeOtherConstructionPct"));
    if (fields.get("financeOtherConstructionPct")?.usingDefault) useWorkbookDefault("financeOtherConstruction", otherCost.value);
  }
  const entrustedScope = hasPlanInput("serviceEnergyScope");
  const electricityBasis = entrustedScope ? "historyElectricityCostAverage" : "baselineElectricityCost";
  const waterBasis = entrustedScope ? "historyWaterCostAverage" : "baselineWaterCost";
  const heatBasis = "serviceHeatCostUsed";
  const electricitySaving = "annualElectricitySavingCost";
  const waterSaving = "annualWaterSavingCost";
  const heatSaving = "annualHeatSavingCost";
  const heatIncluded = valueFor(rawPlan, "serviceHeatIncluded");
  const scope = valueFor(rawPlan, "serviceEnergyScope");
  const heatExcluded = heatIncluded === "否" || !hasPlanInput("serviceHeatCost") && heatIncluded !== "是" &&
    (!/[热暖]/u.test(scope) || /(?:不含|不包括|不计入|不纳入|排除)[^，。；、]{0,8}(?:热|暖)/u.test(scope));
  const heatAfter = heatExcluded ? 0 : proposalAmount(proposal, heatBasis) - proposalAmount(proposal, heatSaving);
  for (const [id, amount, sources] of [
    ["financeIncome", proposalAmount(proposal, "serviceFee"), ["serviceFee"]],
    ["financePayroll", first(proposalAmount(proposal, "serviceAnnualStaffCost"), n("serviceStaff") === 0 ? 0 : n("serviceStaff") * n("serviceStaffCost")), ["serviceAnnualStaffCost"]],
    ["financePower", proposalAmount(proposal, electricityBasis) - proposalAmount(proposal, electricitySaving),
      [electricityBasis, electricitySaving]],
    ["financeUtilities", proposalAmount(proposal, waterBasis) - proposalAmount(proposal, waterSaving) + heatAfter,
      [waterBasis, waterSaving, ...(heatExcluded ? [] : [heatBasis, heatSaving])]],
  ] as const) {
    if (workbook?.[id] && !finite(amount)) continue;
    if (finite(amount) || entrustedScope) {
      useCalculation(id, amount, missing(...sources));
    }
  }
  const maintenance = fields.get("financeMaintenance")!;
  const maintenanceRate = rate("financeMaintenancePct");
  if (!maintenance.calculated && !maintenance.value) maintenance.value = numberString(maintenanceRate === 0 ? 0 : engineering * maintenanceRate);

  const constructionMonths = n("financeConstructionMonths");
  const scheduleField = fields.get("financeInvestmentSchedule")!;
  let schedule = scheduleField.value ? scheduleField.value.split(/[，,；;]+/).map(value => parseFinanceNumber(value, "%"))
    : Array.from({ length: finite(constructionMonths) ? Math.max(1, constructionMonths) : 0 }, () => 100 / Math.max(1, constructionMonths));
  if (scheduleField.value && (!finite(constructionMonths) || schedule.length !== Math.max(1, constructionMonths)
    || schedule.some(value => !finite(value) || value < 0) || !near(schedule.reduce((sum, value) => sum + value, 0), 100))) {
    error("financeInvestmentSchedule", "月数须与建设期一致，各月比例合计须为100%");
    schedule = [];
  }
  const quarterlyFields = {
    construction: "financeConstructionQuarterShares",
    equipment: "financeEquipmentQuarterShares",
    otherConstruction: "financeOtherConstructionQuarterShares",
    contingency: "financeContingencyQuarterShares",
  } as const;
  const quarterlyShares: NonNullable<Parameters<typeof buildConstructionPlan>[0]["shares"]> = {};
  for (const category of Object.keys(quarterlyFields) as (keyof typeof quarterlyFields)[]) {
    const id = quarterlyFields[category];
    const entered = fields.get(id)!.value;
    if (!entered) continue;
    const shares = readConstructionQuarterShares(entered, Math.max(1, constructionQuarterCount(constructionMonths)));
    if (shares) quarterlyShares[category] = shares;
    else error(id, "季度数须覆盖建设期，各季比例合计须为100%");
  }
  const paymentFields = ["financeConstructionProgressPaymentPct", "financeConstructionAcceptancePaymentPct", "financeConstructionRetentionPct"] as const;
  const hasPaymentTerms = paymentFields.some(id => Boolean(fields.get(id)!.value));
  const payment = hasPaymentTerms ? {
    progressRate: rate(paymentFields[0]), acceptanceRate: rate(paymentFields[1]), retentionRate: rate(paymentFields[2]),
  } : undefined;
  if (payment && !validConstructionPaymentTerms(payment)) {
    for (const id of paymentFields) error(id, "请填齐三项比例。进度款不得超过验收累计比例，验收累计比例与质保金合计须为100%");
  }
  const otherConstruction = n("financeOtherConstruction"), contingencyRate = rate("contingencyPct");
  const workingCapital = n("financeWorkingCapital");
  const constructionInput = {
    engineering, construction: constructionCosts[0]!, equipment: constructionCosts[1]!, otherConstruction,
    contingency: (engineering + otherConstruction) * contingencyRate, workingCapital, interest: 0,
    constructionMonths, monthlySchedule: [...Object.values(quarterlyFields), ...paymentFields].some(id => fields.get(id)!.error) ? [] : schedule,
    minimumQuarters: workbook ? 2 : undefined, shares: quarterlyShares, payment,
  };
  const scheduled = buildConstructionPlan(constructionInput);
  const hasQuarterlyTerms = hasPaymentTerms || Object.keys(quarterlyShares).length > 0;
  const fundingMonths = scheduleField.value && schedule.length && !hasQuarterlyTerms
    ? schedule.reduce((sum, value, index) => sum + value / 100 * Math.max(0, constructionMonths - index), 0)
    : scheduled.fundingMonths;
  const equityRate = rate("financeEquityPct");
  const shareholderDebt = n("financeShareholderDebt");
  const noDebt = equityRate === 1 && shareholderDebt === 0;
  const interestField = fields.get("financeConstructionInterest")!;
  const investment = projectInvestment({
    engineering, otherConstruction, contingencyRate,
    workingCapital, equityRate, shareholderDebt, bankRate: rate("financeBankConstructionRatePct"),
    shareholderRate: rate("financeShareholderRatePct"), constructionMonths: fundingMonths,
    explicitInterest: interestField.value ? n(interestField.id) : undefined,
  });
  const constructionPlan = buildConstructionPlan({ ...constructionInput, interest: investment.interest });
  if (!interestField.value) interestField.value = numberString(investment.interest);
  if (investment.interest === 0 && investment.bank === 0 && investment.shareholderDebt === 0) useWorkbookDefault(interestField.id, "0");
  if (finite(investment.total) && !finite(investment.bank)) error("financeShareholderDebt", "股东借款超过资本金以外的资金需求");
  const years = n("contractYears");
  const taxRelief = fields.get("financeIncomeTaxReliefSchedule")!;
  let incomeTaxRelief: number[] | undefined;
  if (taxRelief.value) {
    incomeTaxRelief = taxRelief.value.split(/[,，;；]|\r?\n/u).map(value => parseFinanceNumber(value, "元"));
    if (incomeTaxRelief.length !== years || incomeTaxRelief.some(amount => !finite(amount) || amount < 0)) {
      error(taxRelief.id, "请按运营年数逐年填写非负减免额，无减免的年度填0");
      incomeTaxRelief = [NaN];
    }
  }
  const depreciation = fields.get("financeDepreciationYears")!;
  if (!depreciation.value) depreciation.value = numberString(years);
  if (!valueFor(financeValues, depreciation.id)) useWorkbookDefault(depreciation.id, depreciation.value);
  const bankTerm = fields.get("financeBankTerm")!, shareholderTerm = fields.get("financeShareholderTerm")!;
  bankTerm.required = investment.bank > 0;
  shareholderTerm.required = investment.shareholderDebt > 0;
  for (const field of [bankTerm, shareholderTerm]) {
    if (field.required && n(field.id) > years) error(field.id, "偿还期须在运营期内");
  }
  const recoverable = (type: "Construction" | "Equipment" | "OtherConstruction" | "Contingency", gross: number) => separateVat(gross, rate("financeVat" + type + "Pct"));
  const [, specifiedEquipment] = constructionCosts;
  const equipmentForVat = finite(specifiedEquipment) ? specifiedEquipment : finite(constructionCosts[0]!) ? Math.max(0, engineering - constructionCosts[0]!) : NaN;
  const baseCredit = splitIds.some(id => fields.get(id)!.error) ? NaN : finite(equipmentForVat)
    ? recoverable("Equipment", equipmentForVat) + recoverable("Construction", engineering - equipmentForVat)
    : rate("financeVatEquipmentPct") === rate("financeVatConstructionPct") ? recoverable("Equipment", engineering) : NaN;
  const investmentTax = {
    engineering: baseCredit,
    construction: recoverable("Construction", constructionCosts[0]!),
    equipment: recoverable("Equipment", constructionCosts[1]!),
    otherConstruction: recoverable("OtherConstruction", investment.otherConstruction),
    contingency: recoverable("Contingency", investment.contingency),
  };
  const invoiceVat = investmentTax.engineering + investmentTax.otherConstruction + investmentTax.contingency;
  const contingencyPaymentRate = fields.get("financeVatContingencyPaymentPct")!.value
    ? rate("financeVatContingencyPaymentPct") : rate("financeVatContingencyPct");
  const constructionPaymentTax = { ...investmentTax, contingency: separateVat(investment.contingency, contingencyPaymentRate) };
  const deferredConstructionPayment = hasPaymentTerms ? constructionPlan.retainedConstruction : 0;
  const deferredConstructionVat = deferredConstructionPayment === 0 ? 0 : recoverable("Construction", deferredConstructionPayment);
  const hasVatAdjustment = Boolean(fields.get("financeVatAdjustmentPct")!.value);
  const constructionVatAdjustmentRate = hasVatAdjustment ? rate("financeVatAdjustmentPct") : undefined;
  const grossConstructionPayments = investment.capital - deferredConstructionPayment;
  const builtInCredit = constructionVatAdjustmentRate === undefined
    ? investmentTax.engineering + investmentTax.otherConstruction + constructionPaymentTax.contingency - deferredConstructionVat
    : separateVat(grossConstructionPayments, constructionVatAdjustmentRate);
  const credit = fields.get("financeInitialVatCredit")!;
  if (!credit.value) credit.value = numberString(builtInCredit);
  if (n(credit.id) > investment.capital) error(credit.id, "进项税额须小于或等于资本性支出");
  const creditMode = fields.get("financeVatCreditMode")!;
  credit.required = creditMode.value === "carry";
  const initialVatCredit = creditMode.error ? NaN : creditMode.value === "off" ? 0 : n(credit.id);
  const basis = fields.get("financeDepreciableBase")!;
  const grossDepreciableCost = investment.capital + investment.interest;
  if (!basis.value) basis.value = numberString(grossDepreciableCost - invoiceVat);
  if (n(basis.id) > grossDepreciableCost) error(basis.id, "资产摊销计税基础须小于或等于资本性支出及资本化利息");
  if (n("financeResidual") > n(basis.id)) error("financeResidual", "期末资产回收残值须小于或等于资产摊销计税基础");
  const bankMethod = fields.get("financeBankMethod")!;
  const projection: ProjectionInputs = {
    years, investment, income: n("financeIncome"), payroll: n("financePayroll"), power: n("financePower"), utilities: n("financeUtilities"),
    maintenance: n("financeMaintenance"), otherOperating: n("financeOtherOperating"), management: n("financeManagement"),
    incomeGrowth: rate("financeIncomeGrowthPct"), operatingGrowth: rate("financeOperatingGrowthPct"),
    vatOutput: rate("financeVatOutputPct"), vatPower: rate("financeVatPowerPct"), vatUtilities: rate("financeVatUtilitiesPct"),
    vatMaintenance: rate("financeVatMaintenancePct"), vatOther: rate("financeVatOtherPct"),
    initialVatCredit, comparisonVatCredit: n(credit.id), deferredConstructionPayment, deferredConstructionVat,
    surtax: rate("financeVatSurtaxPct"), incomeTaxRate: rate("financeIncomeTaxPct"), incomeTaxRelief,
    recoverWorkingCapital: true, residual: n("financeResidual"), depreciableBase: n(basis.id),
    depreciationYears: n(depreciation.id), lossYears: n("financeLossYears"),
    bankRate: rate("financeBankRatePct"), bankTerm: investment.bank === 0 || noDebt ? 1 : bankMethod.error ? NaN : n(bankTerm.id),
    bankMethod: bankMethod.value as DebtMethod,
    shareholderRate: rate("financeShareholderRatePct"), shareholderTerm: investment.shareholderDebt === 0 ? 1 : n(shareholderTerm.id),
    reserveRate: rate("financeReservePct"), reserveCapRate: rate("financeReserveCapPct"), dividendRate: rate("financeDividendPct"),
  };
  const operations = projectOperations(projection);
  const discount = rate("discountPct");
  const initialProjectInvestment = investment.unleveredInvestment - deferredConstructionPayment;
  const projectFlows = operations.map(row => row.projectFlow);
  const equityFlows = operations.map(row => row.equityFlow);
  const beforeTaxFlows = operations.map(row => row.beforeTaxProjectFlow);
  const beforeEquityTaxFlows = operations.map(row => row.beforeIncomeTaxEquityFlow);
  const metrics = ([
    ["totalInvestment", "项目总投资", "元", investment.total],
    ["projectNpv", "全投资净现值（税后）", "元", netPresentValue(initialProjectInvestment, projectFlows, discount)],
    ["projectIrr", "全投资内部收益率（税后）", "%", internalRateReview(initialProjectInvestment, projectFlows)],
    ["equityIrr", "资本金内部收益率（税后）", "%", internalRateReview(investment.equity, equityFlows)],
    ["staticPayback", "全投资静态回收期（税后）", "年", cashPayback(initialProjectInvestment, projectFlows)],
    ["discountedPayback", "全投资动态回收期（税后）", "年", cashPayback(initialProjectInvestment, projectFlows, discount)],
    ["projectIrrBeforeTax", "全投资内部收益率（税前）", "%", internalRateReview(initialProjectInvestment, beforeTaxFlows)],
    ["equityIrrBeforeTax", "资本金内部收益率（税前）", "%", internalRateReview(investment.equity, beforeEquityTaxFlows)],
    ["equityNpv", "资本金净现值（税后）", "元", netPresentValue(investment.equity, equityFlows, discount)],
    ["netProfit", "运营期累计净利润", "元", operations.length ? operations.reduce((sum, row) => sum + row.netProfit, 0) : NaN],
  ] as const).map(([id, label, unit, result]) => ({
    id, label, unit, ...(typeof result === "number" ? { value: financeNumber(result) } : { value: result.value, irrStatus: result.status }),
  }));

  const proposalValues: Values = {};
  const incompatibleProjection = conflicts.some(({ id, proposal: source }) => {
    const field = fields.get(id)!;
    const definition = definitions.get(id)!;
    return !field.calculated && !near(readNumber(definition, field.value), readNumber(definition, source));
  });
  if (!incompatibleProjection && ![...fields.values()].some(field => field.error) && finite(engineering)) {
    if (!valueFor(rawPlan, "contingencyPct") && !valueFor(financeValues, "contingencyPct")) {
      proposalValues.contingencyPct = fields.get("contingencyPct")!.value;
    }
    proposalValues._financeEngineeringInvestment = numberString(engineering);
    for (const [key, value] of Object.entries({ _financeOtherConstruction: investment.otherConstruction, _financeWorkingCapital: investment.workingCapital,
      _financeConstructionInterest: investment.interest })) {
      if (finite(value)) proposalValues[key] = numberString(value);
    }
    if (finite(initialProjectInvestment) && projectFlows.length && projectFlows.every(finite)) {
      proposalValues._financeInitialProject = numberString(initialProjectInvestment);
      proposalValues._financeProjectCashFlows = projectFlows.map(numberString).join(", ");
      if (sharedEngineering || entrustedScope) proposalValues._financeLinkedCashFlows = "是";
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
  const entrustmentItems = [
    ["托管收入构成 · 电费及自来水费", proposalAmount(proposal, "serviceWaterElectricityFee")],
    ["托管收入构成 · 人员工资及福利", proposalAmount(proposal, "serviceAnnualStaffCost")],
    ["托管收入构成 · 维修费用", proposalAmount(proposal, "repairAverage")],
  ] as const;
  const entrustmentBreakdown = entrustmentItems.every(([, amount]) => finite(amount) && amount >= 0) &&
    near(entrustmentItems.reduce((total, [, amount]) => total + amount, 0), projection.income)
    ? entrustmentItems : undefined;
  const sections = financeSchedules({
    projection, operations, schedule, discount, workbookLayout: Boolean(workbook),
    constructionCosts, engineeringSplit,
    constructionPlan, adjustedConstructionVat: n(credit.id), constructionVatAdjustmentRate, constructionPaymentTax,
    incomeSensitivity: rate("financeIncomeSensitivityPct"), costSensitivity: rate("financeOperatingCostSensitivityPct"),
    financeInputSummary: financeInputSummary(fields, financeValues),
    entrustmentBreakdown,
    engineeringItems: componentFields.map(field => [field.label, n(field.id)]),
    constructionVat: invoiceVat,
    workbookInvestmentTax: investmentTax,
    annualSavings: [
      ["可兑现年节约电费", proposalAmount(proposal, electricitySaving)],
      ["预计年节约水费", proposalAmount(proposal, waterSaving)],
      ["可兑现年节约热费", proposalAmount(proposal, heatSaving)],
      ["改造新增年运维费用", proposalAmount(proposal, "annualIncrementalOpexUsed")],
      ["测算年净节约费用", n("annualNetSaving")],
    ],
  });
  const shownGroups = workbook ? groups.map(group => ({ ...group,
    fields: group.fields.filter(field => !optionalWorkbookFields.has(field.id) || valueFor(financeValues, field.id)),
  })) : groups;
  return { groups: shownGroups, metrics, sections, conflicts, proposalValues };
}
