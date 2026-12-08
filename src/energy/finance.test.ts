import { strict as assert } from "node:assert";
import { test } from "node:test";
import { calculateEnergyFinance, energyFinanceInputIds, getFinanceProposalInputs, type EnergyFinance } from "./finance.js";
import { calculateOfficeFields } from "./office-formulas.js";
import { exportEnergyFinance } from "./finance-export.js";
import { migrateOfficeDraft, OFFICE_DRAFT_TEMPLATE_VERSION, type StoredEnergy } from "./office-draft-migration.js";
import { officeFields } from "./office-fields.js";
import { strFromU8, unzipSync } from "fflate";

const yuan = (wan: number) => String(wan * 10000);

// Government office compound case in 测算.xlsx tables 01, 06–09 and 11.
const workbookInputs = {
  contractYears: "10", discountPct: "4.2", financeConstructionMonths: "3", financeEngineering: yuan(36.36),
  financeOtherConstruction: yuan(3.636), financeIncome: yuan(21.4811333333333), financePayroll: yuan(4.94),
  financePower: yuan(3.78412582455926), financeUtilities: yuan(1.3435875), financeMaintenance: yuan(4),
  financeInitialVatCredit: yuan(3.46754311926606), financeDepreciableBase: yuan(37.3944902654867),
};

function evaluate(plan: Record<string, string>, inputs: Record<string, string>) {
  const linked = getFinanceProposalInputs(plan, inputs);
  const finance = calculateEnergyFinance(plan, calculateOfficeFields(linked), inputs);
  const calculations = calculateOfficeFields({ ...linked, ...finance.proposalValues });
  return { finance, calculations };
}

function close(actual: string | number | null | undefined, expected: number) {
  assert.ok(typeof actual === "number" && Math.abs(actual - expected) < Math.max(1e-8, Math.abs(expected) * 1e-11), `${actual} ≠ ${expected}`);
}

const metric = (result: EnergyFinance, id: string) => result.metrics.find(item => item.id === id)?.value;
const field = (result: EnergyFinance, id: string) => result.groups.flatMap(group => group.fields).find(item => item.id === id);
const row = (result: EnergyFinance, section: string, label: string) => result.sections.find(item => item.id === section)?.rows.find(item => item.label === label)?.values ?? [];

test("office workbook assumptions reproduce the project investment, operating flows, VAT, returns and recovery", () => {
  const { finance, calculations } = evaluate({}, workbookInputs);
  assert.equal(finance.sections.length, 14);
  assert.deepEqual(finance.conflicts, []);
  close(metric(finance, "totalInvestment"), 419958);
  close(row(finance, "investment", "基本预备费")[0], 19998);
  close(row(finance, "income", "营业收入（不含税）")[1], 202652.201257862);
  close(row(finance, "operating-costs", "运营成本（含税）")[1], 140677.133245593);
  close(row(finance, "vat", "期初待抵扣进项税")[1], 34675.4311926606);
  close(row(finance, "vat", "当年进项税")[1], 8765.55555809083);
  close(row(finance, "vat", "应纳增值税")[1], 0);
  close(row(finance, "profit", "资产摊销")[1], 37394.4902654867);
  close(row(finance, "profit", "企业所得税")[1], 8336.53332621832);
  close(row(finance, "profit", "盈余公积提取")[1], 2500.9599978655);
  close(row(finance, "full-investment", "税前净现金流量")[2], 74134.2000877404);
  close(row(finance, "full-investment", "税后净现金流量")[2], 65797.6667615221);
  close(metric(finance, "projectNpv"), 108445.968301924);
  close(metric(finance, "projectIrr"), 9.12475442763065);
  close(metric(finance, "staticPayback"), 6.38256674848519);
  close(metric(finance, "equityIrr"), 9.12475442763065);
  close(metric(finance, "equityNpv"), 108445.968301924);
  const equityCashFlows = row(finance, "equity", "税后净现金流量");
  const equityVat = row(finance, "equity", "增值税及附加");
  const closingCredit = row(finance, "vat", "期末待抵扣进项税");
  assert.equal(equityCashFlows.length, 12);
  close(equityCashFlows[1], -419958);
  // Table 10 must follow payable VAT in Table 08, across all ten years.
  // The alternate workbook sheet moves the opening credit into year-one cash.
  for (let year = 1; year <= 10; year++) {
    close(closingCredit[year], 10000 * (3.46754311926606 - year * (1.21591320754717 - 0.876555555809083)));
    close(equityVat[year + 1], 0);
    close(equityCashFlows[year + 1], 65797.6667615221);
  }
  close(calculations.totalInvestment.value, 419958);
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
  const withCashConflict = evaluate({ annualCashFlows: "420000,420000" }, workbookInputs);
  assert.deepEqual(withCashConflict.finance.conflicts.map(item => [item.id, item.proposal, item.finance]), [["annualCashFlows", "2 年", "10 年"]]);
  close(withCashConflict.calculations.netPresentValue.value, -419958 + 420000 / 1.042 + 420000 / 1.042 ** 2);
});

test("proposal equipment estimate and finance schedule share investment lines in yuan", async () => {
  const plan = {
    lamp1Count: "100", lamp1UnitCost: "80", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", lamp5Count: "0",
    lightingInstallationCost: "2000元", solarInvestment: "20000", waterInvestment: "0",
    monitorInvestment: "0", heatingInvestment: "0", transformerInvestment: "0", contingencyPct: "5",
  };
  const inputs = { contractYears: "10", financeConstructionMonths: "1" };
  const { calculations, finance } = evaluate(plan, inputs);
  close(calculations.lightingInvestmentUsed.value, 10000);
  close(calculations.proposalInvestmentSubtotal.value, 30000);
  close(calculations.proposalContingencyCost.value, 1500);
  close(calculations.proposalTotalInvestment.value, 31500);
  assert.equal(field(finance, "financeEngineering")?.value, "30000");
  assert.equal(field(finance, "lightingInvestment")?.unit, "元");
  close(row(finance, "investment", "照明改造投资")[0], 10000);
  close(row(finance, "investment", "屋顶分布式光伏投资")[0], 20000);
  close(metric(finance, "totalInvestment"), 31500);
  const conflict = evaluate(plan, { ...inputs, lightingInvestment: "11000" });
  assert.ok(conflict.finance.conflicts.some(item => item.id === "lightingInvestment"));
  const adopted = evaluate({ ...plan, lightingInvestment: "11000" }, { ...inputs, lightingInvestment: "11000" });
  assert.deepEqual(adopted.finance.conflicts, []);
  close(adopted.calculations.proposalTotalInvestment.value, 32550);
  const revision = await exportEnergyFinance(finance, { format: "docx", signal: new AbortController().signal });
  const rendered = strFromU8(unzipSync(revision.bytes)["word/document.xml"]!);
  assert.match(rendered, /31,500\.00/);
  assert.doesNotMatch(rendered, /万元/);
});

test("previous drafts scale saved yuan amounts and physical history once", () => {
  const legacy: StoredEnergy = {
    templateVersion: 2, evidence: {}, provenance: {},
    state: {
      revision: 2, values: {
        historyElectricity1: "10.5", historyElectricityKwh1: "100000", historyWater2: "0.86",
        historySalaryWan1: "3.54 万元", historyRepair1: "6600", historyRepairWan1: "0.5",
        lightingInvestment: "3.3万元", solarInvestment: "30000元", annualCashFlows: "2, 3.25万元", lamp1CostWan: "0.08",
        electricityCost: "2000", contingencyPct: "5",
      },
      financeValues: { financeEngineering: "13.35", financePayroll: "5.5 万元/年", financeEquityPct: "50" },
      edits: {}, exhibits: [], messages: [], sources: [], savedAt: null,
      conflicts: [{ id: "1", field: "lightingInvestment", label: "照明改造投资", options: [{ value: "3.3", source: "工程清单" }], resolved: "3.3" }],
    },
  };
  const template = { title: "办公楼方案", blocks: [], fields: [...officeFields.values()] };
  const migrated = migrateOfficeDraft(legacy, template);
  assert.equal(migrated.templateVersion, OFFICE_DRAFT_TEMPLATE_VERSION);
  assert.deepEqual(migrated.state.values, {
    historyElectricityKwh1: "105000", historyWaterM32: "8600", historySalary1: "35400", historyRepair1: "6600",
    lightingInvestment: "33000", solarInvestment: "30000", annualCashFlows: "20000, 32500", lamp1Cost: "800",
    electricityCost: "2000", contingencyPct: "5",
  });
  assert.deepEqual(migrated.state.financeValues, { financeEngineering: "133500", financePayroll: "55000", financeEquityPct: "50" });
  assert.equal(migrated.state.conflicts[0]!.options[0]!.value, "33000");
  assert.equal(migrated.state.conflicts[0]!.resolved, "33000");
  assert.equal(migrated.retiredTemplateData?.values.historyElectricityKwh1, "100000");
  assert.equal(migrated.retiredTemplateData?.values.historyRepairWan1, "0.5");
  assert.equal(migrateOfficeDraft(migrated, template), migrated);
});

test("project cash flows retain a different view from equity and financing schedules balance", () => {
  const { finance } = evaluate({}, {
    ...workbookInputs, contractYears: "4", financeEngineering: yuan(100), financeOtherConstruction: "0", contingencyPct: "0",
    financeConstructionMonths: "2", financeInvestmentSchedule: "60,40", financeEquityPct: "60", financeBankTerm: "2",
    financeBankMethod: "principal", financeShareholderDebt: yuan(10), financeShareholderTerm: "2", financeWorkingCapital: yuan(2),
    financeInitialVatCredit: "0", financeDepreciableBase: yuan(100), financeIncome: yuan(60),
  });
  const weightedYear = (0.6 * 2 + 0.4) / 12;
  const constructionInterest = (30.8 * 0.06 * weightedYear + 10 * 0.035 * weightedYear) / (1 - 0.4 * 0.06 * weightedYear);
  const initialInvestment = 102 + constructionInterest;
  const openingBank = initialInvestment * 0.4 - 10;
  close(metric(finance, "totalInvestment"), initialInvestment * 10000);
  close(row(finance, "plan", "建设期利息")[0], constructionInterest * 10000);
  close(row(finance, "plan", "投资额合计")[1], initialInvestment * 6000);
  for (const value of row(finance, "funding", "资金余额")) close(value, 0);
  close(row(finance, "debt", "银行贷款利息")[1], openingBank * 320);
  close(row(finance, "debt", "银行归还本金")[1], openingBank * 5000);
  close(row(finance, "debt", "银行借款期末余额")[2], 0);
  close(row(finance, "debt", "股东借款利息")[1], 3500);
  close(row(finance, "debt", "股东借款归还本金")[1], 50000);
  close(row(finance, "full-investment", "回收流动资金及残值").at(-1), 20000);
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

test("an incomplete construction split cannot stand in for the engineering total", () => {
  const inputs = { contractYears: "10", financeConstructionMonths: "0", contingencyPct: "0" };
  const incomplete = evaluate({}, { ...inputs, financeConstruction: "40" });
  assert.equal(field(incomplete.finance, "financeEngineering")?.value, "");
  assert.equal(metric(incomplete.finance, "totalInvestment"), null);

  const linked = evaluate({ lightingInvestment: "100" }, { ...inputs, financeConstruction: "40" });
  close(metric(linked.finance, "totalInvestment"), 100);
  const complete = evaluate({}, { ...inputs, financeConstruction: "40", financeEquipment: "60" });
  close(metric(complete.finance, "totalInvestment"), 100);
  const exceedsTotal = evaluate({}, { ...inputs, financeEngineering: "50", financeEquipment: "60" });
  assert.ok(field(exceedsTotal.finance, "financeEquipment")?.error);
  assert.deepEqual(exceedsTotal.finance.proposalValues, {});
});

test("invalid proposal investment lines are excluded from inferred finance estimates until corrected", () => {
  const inputs = { contractYears: "10", financeConstructionMonths: "0", contingencyPct: "0" };
  const invalid = evaluate({ lightingInvestment: "100", solarInvestment: "-50" }, inputs);
  assert.ok(field(invalid.finance, "solarInvestment")?.error);
  assert.equal(metric(invalid.finance, "totalInvestment"), null);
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
  assert.equal(calculateOfficeFields({ ...base, annualNetSaving: "-1" }).staticPayback.displayValue, "—");
});
