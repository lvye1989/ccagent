import { strict as assert } from "node:assert";
import { test } from "node:test";
import { calculateEnergyFinance, energyFinanceInputIds, getFinanceProposalInputs, type EnergyFinance } from "./finance.js";
import { calculateOfficeFields } from "./office-formulas.js";

// Government office compound case in 测算.xlsx tables 01, 06–09 and 11.
const workbookInputs = {
  contractYears: "10", discountPct: "4.2", financeConstructionMonths: "3", financeEngineering: "36.36",
  financeOtherConstruction: "3.636", financeIncome: "21.4811333333333", financePayroll: "4.94",
  financePower: "3.78412582455926", financeUtilities: "1.3435875", financeMaintenance: "4",
  financeInitialVatCredit: "3.46754311926606", financeDepreciableBase: "37.3944902654867",
};

function evaluate(plan: Record<string, string>, inputs: Record<string, string>) {
  const linked = getFinanceProposalInputs(plan, inputs);
  const finance = calculateEnergyFinance(plan, calculateOfficeFields(linked), inputs);
  const calculations = calculateOfficeFields({ ...linked, ...finance.proposalValues });
  return { finance, calculations };
}

function close(actual: string | number | null | undefined, expected: number) {
  assert.ok(typeof actual === "number" && Math.abs(actual - expected) < 1e-8, `${actual} ≠ ${expected}`);
}

const metric = (result: EnergyFinance, id: string) => result.metrics.find(item => item.id === id)?.value;
const field = (result: EnergyFinance, id: string) => result.groups.flatMap(group => group.fields).find(item => item.id === id);
const row = (result: EnergyFinance, section: string, label: string) => result.sections.find(item => item.id === section)?.rows.find(item => item.label === label)?.values ?? [];

test("office workbook assumptions reproduce the project investment, operating flows, VAT, returns and recovery", () => {
  const { finance, calculations } = evaluate({}, workbookInputs);
  assert.equal(finance.sections.length, 14);
  assert.deepEqual(finance.conflicts, []);
  close(metric(finance, "totalInvestment"), 41.9958);
  close(row(finance, "investment", "基本预备费")[0], 1.9998);
  close(row(finance, "income", "营业收入（不含税）")[1], 20.2652201257862);
  close(row(finance, "operating-costs", "运营成本（含税）")[1], 14.0677133245593);
  close(row(finance, "vat", "期初待抵扣进项税")[1], 3.46754311926606);
  close(row(finance, "vat", "当年进项税")[1], 0.876555555809083);
  close(row(finance, "vat", "应纳增值税")[1], 0);
  close(row(finance, "profit", "资产摊销")[1], 3.73944902654867);
  close(row(finance, "profit", "企业所得税")[1], 0.833653332621832);
  close(row(finance, "profit", "盈余公积提取")[1], 0.25009599978655);
  close(row(finance, "full-investment", "税前净现金流量")[2], 7.41342000877404);
  close(row(finance, "full-investment", "税后净现金流量")[2], 6.57976667615221);
  close(metric(finance, "projectNpv"), 10.8445968301924);
  close(metric(finance, "projectIrr"), 9.12475442763065);
  close(metric(finance, "staticPayback"), 6.38256674848519);
  close(metric(finance, "equityIrr"), 9.12475442763065);
  close(calculations.totalInvestment.value, 41.9958);
  close(calculations.staticPayback.value, metric(finance, "staticPayback")!);
  close(calculations.discountedPayback.value, metric(finance, "discountedPayback")!);
  close(calculations.netPresentValue.value, metric(finance, "projectNpv")!);
  close(calculations.internalRateOfReturn.value, metric(finance, "projectIrr")!);
  const scenarios = finance.sections.find(section => section.id === "sensitivity")!.rows;
  assert.ok(Number(scenarios[0]?.values[1]) > Number(scenarios[1]?.values[1]));
  assert.ok(Number(scenarios[0]?.values[1]) > Number(scenarios[2]?.values[1]));
});

test("changes to proposal fields and finance overrides link both ways and identify inconsistencies", () => {
  assert.ok(energyFinanceInputIds.has("financeDepreciableBase"));
  const plan = { lightingInvestment: "100", contingencyPct: "0", serviceStaff: "2", serviceStaffCost: "4", annualNetSaving: "50" };
  const financeInputs = { contractYears: "10", discountPct: "4.2", financeConstructionMonths: "3" };
  const { finance, calculations } = evaluate(plan, financeInputs);
  assert.equal(field(finance, "financeEngineering")?.value, "100");
  assert.equal(field(finance, "financePayroll")?.value, "8");
  close(calculations.totalInvestment.value, 100);
  assert.equal(getFinanceProposalInputs(plan, financeInputs).contractYears, "10");
  const conflict = evaluate({ ...plan, contractYears: "8" }, { ...financeInputs, lightingInvestment: "107" });
  assert.deepEqual(conflict.finance.conflicts.map(item => [item.id, item.proposal, item.finance]), [
    ["contractYears", "8", "10"], ["lightingInvestment", "100", "107"],
  ]);
  assert.deepEqual(conflict.finance.proposalValues, {});
  assert.equal(field(conflict.finance, "contractYears")?.conflict, true);
  close(metric(conflict.finance, "totalInvestment"), 107);
  const withCashConflict = evaluate({ annualCashFlows: "42,42" }, workbookInputs);
  assert.deepEqual(withCashConflict.finance.conflicts.map(item => [item.id, item.proposal, item.finance]), [["annualCashFlows", "2 年", "10 年"]]);
  close(withCashConflict.calculations.netPresentValue.value, -41.9958 + 42 / 1.042 + 42 / 1.042 ** 2);
});

test("project cash flows retain a different view from equity and financing schedules balance", () => {
  const { finance } = evaluate({}, {
    ...workbookInputs, contractYears: "4", financeEngineering: "100", financeOtherConstruction: "0", contingencyPct: "0",
    financeConstructionMonths: "2", financeInvestmentSchedule: "60,40", financeEquityPct: "60", financeBankTerm: "2",
    financeBankMethod: "principal", financeShareholderDebt: "10", financeShareholderTerm: "2", financeWorkingCapital: "2",
    financeInitialVatCredit: "0", financeDepreciableBase: "100", financeIncome: "60",
  });
  const weightedYear = (0.6 * 2 + 0.4) / 12;
  const constructionInterest = (30.8 * 0.06 * weightedYear + 10 * 0.035 * weightedYear) / (1 - 0.4 * 0.06 * weightedYear);
  const initialInvestment = 102 + constructionInterest;
  const openingBank = initialInvestment * 0.4 - 10;
  close(metric(finance, "totalInvestment"), initialInvestment);
  close(row(finance, "plan", "建设期利息")[0], constructionInterest);
  close(row(finance, "plan", "投资额合计")[1], initialInvestment * 0.6);
  for (const value of row(finance, "funding", "资金余额")) close(value, 0);
  close(row(finance, "debt", "银行贷款利息")[1], openingBank * 0.032);
  close(row(finance, "debt", "银行归还本金")[1], openingBank / 2);
  close(row(finance, "debt", "银行借款期末余额")[2], 0);
  close(row(finance, "debt", "股东借款利息")[1], 0.35);
  close(row(finance, "debt", "股东借款归还本金")[1], 5);
  close(row(finance, "full-investment", "回收流动资金及残值").at(-1), 2);
  assert.notEqual(metric(finance, "projectIrr"), metric(finance, "equityIrr"));
});

test("unfinished or invalid inputs keep return metrics unknown and preserve entered zero", () => {
  const incomplete = evaluate({}, { contractYears: "10", financeEngineering: "0", financeConstructionMonths: "0", financePayroll: "0" });
  close(metric(incomplete.finance, "totalInvestment"), 0);
  assert.equal(field(incomplete.finance, "financePayroll")?.value, "0");
  assert.equal(metric(incomplete.finance, "projectNpv"), null);
  assert.equal(metric(incomplete.finance, "equityIrr"), null);
  const invalid = evaluate({}, { ...workbookInputs, financeConstructionInterest: "abc", financeInvestmentSchedule: "60,40" });
  assert.equal(metric(invalid.finance, "totalInvestment"), null);
  assert.equal(field(invalid.finance, "financeInvestmentSchedule")?.error, "月数须与建设期一致，各月比例合计须为100%");
});

test("proposal static recovery follows explicit cash flows and falls back to stated annual savings", () => {
  const base = {
    lightingInvestment: "120", solarInvestment: "0", waterInvestment: "0", monitorInvestment: "0", heatingInvestment: "0",
    transformerInvestment: "0", contingencyPct: "0", discountPct: "0", annualNetSaving: "40",
  };
  const withFlows = calculateOfficeFields({ ...base, annualCashFlows: "60,100" });
  close(withFlows.staticPayback.value, 1.6);
  close(withFlows.netPresentValue.value, 40);
  close(calculateOfficeFields(base).staticPayback.value, 3);
});
