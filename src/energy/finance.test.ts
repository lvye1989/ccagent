import { strict as assert } from "node:assert";
import { test } from "node:test";
import { calculateEnergyFinance, energyFinanceInputIds, getFinanceProposalInputs, type EnergyFinance } from "./finance.js";
import { internalRate, internalRateReview, netPresentValue } from "./finance-math.js";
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

test("IRR certifies distinct positive discount factors, including repeated roots and zero returns", () => {
  for (const [flows, expected] of [
    [[100, -10, 10], 0], [[120, -10, 12], 20], [[90, -10, 9], -10],
    [[220, -121], 10], [[22, -1.21], -89], [[202, -102.01], 1], [[198, -98.01], -1], [[100, 0, 0], 0],
  ] as const) {
    const result = internalRateReview(100, flows);
    assert.equal(result.status, "unique");
    close(result.value, expected);
    close(netPresentValue(100, flows, internalRate(100, flows) / 100), 0);
  }
  const form = calculateOfficeFields({
    lightingInvestment: "100", solarInvestment: "0", waterInvestment: "0", monitorInvestment: "0",
    heatingInvestment: "0", transformerInvestment: "0", contingencyPct: "0", annualCashFlows: "100,-10,10",
  });
  close(form.internalRateOfReturn.value, 0);
});

test("IRR distinguishes multiple solutions, no solution, and unverified data without selecting a rate", () => {
  for (const [flows, status] of [
    [[230, -132], "multiple"], [[210, -110], "multiple"], [[100, -50], "none"],
    [[200, -99.9999999999], "multiple"], [[200, -100.0000000001], "none"],
    [[0, 0], "none"], [[NaN, 20], "unverified"], [[], "unverified"],
  ] as const) {
    assert.deepEqual(internalRateReview(100, flows), { status, value: null });
    assert.ok(Number.isNaN(internalRate(100, flows)));
  }
});

test("office workbook assumptions reproduce the project investment, operating flows, VAT, returns and recovery", () => {
  const { finance, calculations } = evaluate({}, workbookInputs);
  const sectionIds = new Set(finance.sections.map(section => section.id));
  assert.equal(sectionIds.size, finance.sections.length);
  for (const id of ["construction-payments", "sources-and-uses-vat-comparison", "loss-offset",
    "equity-vat-comparison", "sensitivity-investment", "lifetime-profit", "sensitivity"]) assert.ok(sectionIds.has(id), id);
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
  close(row(finance, "full-investment", "所得税前净现金流量")[2], 74134.2000877404);
  close(row(finance, "full-investment", "调整所得税后净现金流量")[2], 65797.6667615221);
  close(metric(finance, "projectNpv"), 108445.968301924);
  close(metric(finance, "projectIrr"), 9.12475442763065);
  assert.equal(finance.metrics.find(item => item.id === "projectIrr")?.irrStatus, "unique");
  close(metric(finance, "staticPayback"), 6.38256674848519);
  close(metric(finance, "equityIrr"), 9.12475442763065);
  close(metric(finance, "equityNpv"), 108445.968301924);
  const equityCashFlows = row(finance, "equity", "净现金流量");
  const equityVat = row(finance, "equity", "增值税金及附加");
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
  assert.equal(conflict.finance.proposalValues._financeEngineeringInvestment, "100");
  assert.equal(field(conflict.finance, "contractYears")?.conflict, true);
  close(metric(conflict.finance, "totalInvestment"), 100);
  const withCashConflict = evaluate({ annualCashFlows: "420000,420000" }, workbookInputs);
  assert.deepEqual(withCashConflict.finance.conflicts.map(item => [item.id, item.proposal, item.finance]), [["annualCashFlows", "2 年", "10 年"]]);
  close(withCashConflict.calculations.netPresentValue.value, -419958 + 420000 / 1.042 + 420000 / 1.042 ** 2);
});

test("Hui County blank finance uses spreadsheet defaults with provenance and reproduces the original reference case", async () => {
  const { finance, calculations } = evaluate({ projectName: "辉县市市委政府大院" }, {});
  for (const [id, value, cell] of [
    ["financeConstructionMonths", "3", "表01 D5"],
    ["discountPct", "4.2", "表11 E29"],
    ["financeMaintenance", "40000", "表07 D25"],
    ["financeConstruction", "0", "表02 E6"],
  ]) {
    const input = field(finance, id!);
    assert.equal(input?.value, value);
    assert.equal(input?.usingDefault, true);
    assert.ok(input?.defaultSource?.includes(cell!));
  }
  assert.equal(calculations.annualRealizableNetSaving.value, null);
  assert.equal(field(finance, "financeMaintenancePct"), undefined);
  close(metric(finance, "totalInvestment"), 419958);
  close(metric(finance, "projectNpv"), 108445.968301924);
  close(metric(finance, "projectIrr"), 9.12475442763065);
  close(metric(finance, "staticPayback"), 6.38256674848519);
  const word = await exportEnergyFinance(finance, { format: "docx", signal: new AbortController().signal });
  const xml = strFromU8(unzipSync(word.bytes)["word/document.xml"]!);
  assert.match(xml, /建设期（默认值）.*表01 D5/u);
});

test("workbook defaults do not overwrite a newer investment or typed operating assumptions", () => {
  const plan = {
    projectName: "辉县市市委政府大院", lightingInvestment: "114400", solarInvestment: "367200", waterInvestment: "11539",
    monitorInvestment: "200000", heatingInvestment: "18500", transformerInvestment: "46400",
    serviceEnergyScope: "电力和自来水", serviceHeatIncluded: "否", historyRepair2: "54078", historyRepair3: "54078",
  };
  const { finance } = evaluate(plan, { financeMaintenance: "41000", discountPct: "4.5", financeLightingConstruction: "49352" });
  assert.equal(field(finance, "financeEngineering")?.value, "758039");
  assert.equal(field(finance, "financeEngineering")?.usingDefault, false);
  assert.equal(field(finance, "financeConstruction")?.value, "");
  assert.equal(field(finance, "financeEquipment")?.value, "");
  assert.equal(field(finance, "financeMaintenance")?.value, "41000");
  assert.equal(field(finance, "financeMaintenance")?.usingDefault, false);
  assert.equal(field(finance, "discountPct")?.value, "4.5");
  assert.equal(field(finance, "financeOtherConstruction")?.value, "75803.9");
  assert.ok(!field(finance, "financeInitialVatCredit")?.usingDefault);
  assert.equal(field(finance, "financePower")?.value, "37841.2582455926");
  assert.equal(field(finance, "financePower")?.usingDefault, true);
  assert.equal(field(finance, "annualNetSaving")?.value, "");
  assert.equal(field(evaluate({ ...plan, projectName: "另一办公楼" }, {}).finance, "financeConstructionMonths")?.value, "");
});

test("base data shows effective input provenance and operating costs reconcile by tax category", async () => {
  const { finance } = evaluate({ projectName: "独立办公楼", contractYears: "2" }, {
    ...workbookInputs, contractYears: "2", financeBankRatePct: "0",
  });
  assert.deepEqual(row(finance, "base-data", "运营期"), [2, "编辑方案联动"]);
  assert.deepEqual(row(finance, "base-data", "银行贷款年利率"), [0, "投资运营测算填报"]);
  assert.deepEqual(row(finance, "base-data", "银行贷款偿还期"), [null, "未填写"]);
  const names = ["人员工资及福利", "电费", "水、气、暖费", "维修运维费", "其他运营成本"];
  for (let year = 1; year <= 2; year++) {
    close(row(finance, "operating-costs", "运营成本进项税合计")[year],
      names.reduce((sum, name) => sum + Number(row(finance, "operating-costs", `${name}（进项税）`)[year]), 0));
    close(row(finance, "operating-costs", "运营成本（不含税）")[year],
      names.reduce((sum, name) => sum + Number(row(finance, "operating-costs", `${name}（不含税）`)[year]), 0));
  }
  const manualIncome = finance.sections.find(section => section.id === "income")!;
  assert.match(manualIncome.note ?? "", /托管费总额/u);
  assert.ok(manualIncome.rows.every(item => !item.label.startsWith("托管收入构成")));
  const { bytes } = await exportEnergyFinance(finance, { format: "docx", signal: new AbortController().signal });
  const word = strFromU8(unzipSync(bytes)["word/document.xml"]!);
  assert.match(word, /表01 基础数据表[\s\S]*投资运营测算填报/u);
  assert.ok(word.includes(manualIncome.note!));
});

test("the finance net saving uses the section 3.8 realizable amounts and requires an explicit incremental cost", () => {
  const plan = {
    electricityKwh: "2000", electricityPrice: "2", waterM3: "1000", waterPrice: "5", heatGj: "100",
    lamp1Count: "0", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", lamp5Count: "0",
    solarCapacityKw: "0", transformerRetrofitCount: "0", waterTargetPct: "0", heatingTargetPct: "10",
    otherSavingsElectricityKwh: "100", otherSavingsWaterM3: "10", heatRealizableSavingWan: "30", annualNetSaving: "999",
  };
  const pending = evaluate(plan, {});
  assert.equal(pending.calculations.annualRealizableNetSaving.value, null);
  assert.deepEqual(field(pending.finance, "annualNetSaving")?.missing, ["annualIncrementalOpexWan"]);
  assert.deepEqual(row(pending.finance, "investment", "测算年净节约费用"), [null]);
  assert.deepEqual(row(pending.finance, "investment", "可兑现年节约电费"), [200]);
  assert.deepEqual(row(pending.finance, "investment", "预计年节约水费"), [50]);
  assert.deepEqual(row(pending.finance, "investment", "可兑现年节约热费"), [30]);

  const zero = evaluate(plan, { annualIncrementalOpexWan: "0" });
  assert.equal(zero.calculations.annualRealizableNetSaving.value, 280);
  assert.deepEqual(row(zero.finance, "investment", "测算年净节约费用"), [280]);
  const changed = evaluate({ ...plan, annualIncrementalOpexWan: "300" }, {});
  assert.equal(changed.calculations.annualRealizableNetSaving.value, -20);
  assert.deepEqual(row(changed.finance, "investment", "改造新增年运维费用"), [300]);
  assert.deepEqual(row(changed.finance, "investment", "测算年净节约费用"), [-20]);
  const unverifiedHeat = evaluate({ ...plan, annualIncrementalOpexWan: "0", heatRealizableSavingWan: "", heatPrice: "75",
    heatBillingMode: "按热量计费", heatQuantityBasis: "热费折算" }, {});
  assert.deepEqual(field(unverifiedHeat.finance, "annualNetSaving")?.missing, ["measuredBaselineHeatGj"]);
  assert.deepEqual(row(unverifiedHeat.finance, "investment", "测算年净节约费用"), [null]);
});

test("section 3.8 shares the design water forecast with table 3-4 and the Hui County operating budget", () => {
  const plan = { projectName: "辉县市市委政府大院", waterM3: "4025", waterTargetPct: "3", waterPrice: "5.5",
    waterCost: "22137.5", serviceHeatIncluded: "否", occupants: "1500", waterInvestment: "11539" };
  for (const [rate, other, saving] of [[3, 0, 120.75], [4, 20, 181], [0, 0, 0]] as const) {
    const { calculations, finance } = evaluate({ ...plan, waterTargetPct: String(rate), otherSavingsWaterM3: String(other) }, {});
    close(calculations.rainDesignSavingCost.value, (saving - other) * 5.5);
    close(calculations.proposalTargetAnnualWaterSaving.value, saving);
    close(calculations.proposalTotalRetrofitWater.value, 4025 - saving);
    close(calculations.proposalTotalWaterSavingsPct.value, 100 * saving / 4025);
    close(calculations.proposalTotalRetrofitWaterPerPerson.value, (4025 - saving) / 1500);
    close(calculations.annualWaterSavingCost.value, saving * 5.5);
    assert.deepEqual(row(finance, "operating-costs", "节约水费"), [saving * 5.5]);
    close(Number(field(finance, "financeUtilities")?.value), 22137.5 - saving * 5.5);
  }
  const archivedMeasurements = evaluate({ ...plan, rainEffectiveReuseM3: "10", rainReplaceableDemandM3: "15" }, {});
  close(archivedMeasurements.calculations.annualWaterSavingCost.value, 664.125);
  close(archivedMeasurements.calculations.rainDesignSavingCost.value, 664.125);
  close(archivedMeasurements.calculations.rainDesignPayback.value, 11539 / 664.125);
  assert.equal(archivedMeasurements.finance.sections.find(section => section.id === "investment")?.rows
    .some(item => item.label === "可兑现年节约水费"), false);
  const omitted = calculateOfficeFields({ waterTargetPct: "0" });
  assert.equal(omitted.rainDesignSavingCost.value, 0);
  assert.equal(omitted.annualWaterSavingCost.value, 0);
});

test("proposal equipment estimate and finance schedule share investment lines in yuan", async () => {
  const plan = {
    lamp1Count: "100", lamp1UnitCost: "80", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", lamp5Count: "0",
    lightingInstallationUnitCost: "20", solarInvestment: "20000", waterInvestment: "0",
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
  close(row(finance, "investment", "光伏投资")[0], 20000);
  close(metric(finance, "totalInvestment"), 31500);
  const conflict = evaluate(plan, { ...inputs, lightingInvestment: "11000" });
  assert.ok(conflict.finance.conflicts.some(item => item.id === "lightingInvestment"));
  const adopted = evaluate({ ...plan, lightingInstallationUnitCost: "30" }, { ...inputs, lightingInvestment: "11000" });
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

  const lastVersion: StoredEnergy = {
    ...migrated, templateVersion: 3, state: {
      ...migrated.state, values: {
        historyElectricity1: "10.5", historyElectricityKwh1: "100000", historyElectricity2: "14.3726",
        historyWater1: "2250", historyWater2: "0.144", historyElectricityCost1: "102147.82",
      },
    },
    provenance: { historyElectricityKwh1: "原账单", historyElectricity2: "万千瓦时填报" },
  };
  const reconciled = migrateOfficeDraft(lastVersion, template);
  assert.deepEqual(reconciled.state.values, {
    historyElectricityKwh1: "100000", historyElectricityKwh2: "143726",
    historyWaterM31: "22500000", historyWaterM32: "1440", historyElectricityCost1: "102147.82",
  });
  assert.equal(reconciled.provenance.historyElectricityKwh1, "原账单");
  assert.equal(reconciled.provenance.historyElectricityKwh2, "万千瓦时填报");
  assert.equal(reconciled.retiredTemplateData?.values.historyWater1, "2250");
  assert.deepEqual(reconciled.state.financeValues, migrated.state.financeValues);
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
  assert.deepEqual(finance.sections.find(section => section.id === "plan")?.columns, ["合计", "第1季度"]);
  close(row(finance, "plan", "完成投资额合计")[1], initialInvestment * 10000);
  for (const value of row(finance, "funding", "资金余额")) close(value, 0);
  close(row(finance, "debt", "银行贷款利息")[1], openingBank * 320);
  close(row(finance, "debt", "银行归还本金")[1], openingBank * 5000);
  close(row(finance, "debt", "银行借款期末余额")[2], 0);
  close(row(finance, "debt", "股东借款利息")[1], 3500);
  close(row(finance, "debt", "股东借款归还本金")[1], 50000);
  close(row(finance, "full-investment", "回收流动资金").at(-1), 20000);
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

const huiInvestmentPlan = {
  lamp1Count: "62", lamp1UnitCost: "180", lamp2Count: "1136", lamp2UnitCost: "28", lamp3Count: "33", lamp3UnitCost: "120",
  lamp4Count: "122", lamp4UnitCost: "60", lamp5Count: "60", lamp5UnitCost: "180", lightingInvestment: "114400",
  solarInvestment: "367200", waterInvestment: "11539", monitorInvestment: "200000",
  heatingInvestment: "18500", transformerInvestment: "46400", contingencyPct: "5",
};

test("engineering split uses default per-lamp installation and verified amounts for other measures", () => {
  const plan = huiInvestmentPlan;
  const inputs = { contractYears: "10", financeConstructionMonths: "0" };
  const { finance: partial, calculations } = evaluate(plan, inputs);
  close(calculations.lightingRetrofitCount.value, 1413);
  close(calculations.lightingInstallationCostUsed.value, 49356.09);
  close(calculations.lightingInvestmentUsed.value, 114404.09);
  assert.deepEqual(row(partial, "engineering-split", "照明改造投资"), [114404.09, 49356.09, 65048]);
  assert.deepEqual(row(partial, "engineering-split", "光伏投资"), [367200, null, null]);
  assert.deepEqual(row(partial, "engineering-split", "合计"), [758043.09, null, null]);
  assert.deepEqual(row(partial, "investment", "建安工程费"), [null]);
  close(metric(partial, "totalInvestment"), 795945.2445);

  const entered = { ...inputs, financeSolarConstruction: "100000", financeWaterConstruction: "0",
    financeMonitorConstruction: "10000", financeHeatingConstruction: "1500", financeTransformerConstruction: "6000" };
  const complete = evaluate(plan, entered).finance;
  assert.deepEqual(row(complete, "engineering-split", "雨水回收投资"), [11539, 0, 11539]);
  assert.deepEqual(row(complete, "engineering-split", "合计"), [758043.09, 166856.09, 591187]);
  assert.deepEqual(row(complete, "investment", "设备购置费"), [591187]);

  const invalid = evaluate(plan, { ...entered, financeSolarConstruction: "367201" }).finance;
  assert.match(field(invalid, "financeSolarConstruction")?.error ?? "", /同项投资/u);
  assert.deepEqual(row(invalid, "engineering-split", "合计"), [758043.09, null, null]);
  const verifiedTotals = evaluate(plan, { ...inputs, financeConstruction: "200000", financeEquipment: "558043.09" }).finance;
  assert.deepEqual(row(verifiedTotals, "engineering-split", "合计"), [758043.09, 200000, 558043.09]);
});

test("lighting quantity and price edits recalculate engineering, savings and finance on the same inputs", () => {
  const plan = {
    ...huiInvestmentPlan,
    lamp1BeforeW: "60", lamp1AfterW: "30", lamp2BeforeW: "30", lamp2AfterW: "15", lamp3BeforeW: "30", lamp3AfterW: "18",
    lamp4BeforeW: "24", lamp4AfterW: "15", lamp5BeforeW: "75", lamp5AfterW: "36",
    lightingCount: "1413", lightingOldRatedKw: "46.218", lightingKwh: "13704", electricityPrice: "0.6818", electricityCarbonFactor: "0.5897",
  };
  const inputs = { contractYears: "10", financeConstructionMonths: "0" };
  const baseline = evaluate(plan, inputs);
  close(baseline.calculations.lightingSavingKwh.value, 6740.809554718939);

  const changedQuantity = evaluate({ ...plan, lamp1Count: "61" }, inputs);
  const quantity = changedQuantity.calculations;
  close(quantity.lamp1Cost.value, 10980);
  close(quantity.lightingRetrofitCount.value, 1412);
  close(quantity.lightingEquipmentCost.value, 64868);
  close(quantity.lightingInstallationCostUsed.value, 49321.16);
  close(quantity.lightingInvestmentUsed.value, 114189.16);
  close(quantity.lightingBeforeKw.value, 46.158);
  close(quantity.lightingAfterKw.value, 23.454);
  close(quantity.lightingSavingKwh.value, 6731.914319096455);
  close(quantity.lightingSavingCarbon.value, 3.9698098739711796);
  close(quantity.lightingPayback.value, 114189.16 / (6731.914319096455 * 0.6818));
  assert.deepEqual(row(changedQuantity.finance, "engineering-split", "照明改造投资"), [114189.16, 49321.16, 64868]);
  close(metric(changedQuantity.finance, "totalInvestment"), 795719.568);

  const changedUnitPrice = evaluate({ ...plan, lamp1Count: "61", lamp1UnitCost: "185" }, inputs);
  const price = changedUnitPrice.calculations;
  close(price.lamp1Cost.value, 11285);
  close(price.lightingEquipmentCost.value, 65173);
  close(price.lightingInvestmentUsed.value, 114494.16);
  close(price.lightingPayback.value, 114494.16 / (6731.914319096455 * 0.6818));
  for (const id of ["lightingRetrofitCount", "lightingInstallationCostUsed", "lightingBeforeKw", "lightingAfterKw", "lightingSavingKwh", "lightingSavingCarbon"]) {
    assert.equal(price[id]!.value, quantity[id]!.value, id);
  }
  assert.deepEqual(row(changedUnitPrice.finance, "engineering-split", "照明改造投资"), [114494.16, 49321.16, 65173]);
  close(metric(changedUnitPrice.finance, "totalInvestment"), 796039.818);
});

test("invalid proposal investment lines are excluded from inferred finance estimates until corrected", () => {
  const inputs = { contractYears: "10", financeConstructionMonths: "0", contingencyPct: "0" };
  const invalid = evaluate({ lightingInvestment: "100", solarInvestment: "-50" }, inputs);
  assert.ok(field(invalid.finance, "solarInvestment")?.error);
  assert.equal(metric(invalid.finance, "totalInvestment"), null);
});

test("finance uses the annual-use PV estimate and keeps configured PV costs pending without that use", () => {
  const plan = {
    solarPanelCount: "160", solarPanelWp: "550", solarInvestment: "367200", solarBudgetTotal: "800000",
    solarOtherMeasuresBaseCost: "126000", contingencyPct: "5", lightingInvestment: "114400",
    waterInvestment: "15500", monitorInvestment: "200000", heatingInvestment: "18500", transformerInvestment: "46400",
  };
  const { financeEngineering, ...operations } = workbookInputs;
  const inputs = { ...operations, financeOtherConstruction: "0", financeIncome: "300000" };
  const pending = evaluate(plan, inputs);
  assert.equal(field(pending.finance, "solarInvestment")?.value, "");
  assert.equal(field(pending.finance, "financeEngineering")?.value, "");
  assert.equal(metric(pending.finance, "totalInvestment"), null);

  const priorInputs = { ...inputs, financeEngineering, financeConstruction: "100000", financeEquipment: "263600", solarInvestment: "400000" };
  const priorEstimate = evaluate(plan, priorInputs);
  assert.deepEqual(priorEstimate.finance.proposalValues, {});
  assert.equal(metric(priorEstimate.finance, "totalInvestment"), null);
  assert.equal(field(priorEstimate.finance, "financeEngineering")?.calculated, true);
  assert.equal(field(priorEstimate.finance, "solarInvestment")?.calculated, true);
  assert.ok(field(priorEstimate.finance, "financeEngineering")?.missing?.includes("solarAnnualElectricityKwh"));
  assert.ok(priorEstimate.finance.conflicts.some(item => item.id === "financeEngineering" && item.proposal === "待核"));
  assert.ok(priorEstimate.finance.conflicts.some(item => item.id === "solarInvestment" && item.proposal === "待核"));
  const { solarInvestment: _legacySolar, ...noManualSolar } = plan;
  assert.equal(getFinanceProposalInputs(noManualSolar, priorInputs).solarInvestment, undefined);
  const workbookPending = evaluate({ projectName: "辉县市市委政府大院", solarMountType: "地面" }, {}).finance;
  assert.equal(field(workbookPending, "financeEngineering")?.value, "");
  for (const { calculations } of [pending, priorEstimate]) {
    for (const result of [calculations.proposalTotalInvestment, calculations.totalInvestment, calculations.staticPayback, calculations.discountedPayback]) {
      assert.equal(result.value, null, result.label);
      assert.ok(result.missing.includes("solarAnnualElectricityKwh"), result.label);
    }
  }

  const verified = evaluate({ ...plan, solarAnnualElectricityKwh: "88000" }, inputs);
  assert.equal(field(verified.finance, "solarInvestment")?.value, "103740");
  assert.equal(field(verified.finance, "financeEngineering")?.value, "498540");
  close(metric(verified.finance, "totalInvestment"), 523467);
  close(verified.calculations.proposalTotalInvestment.value, 523467);
  close(verified.calculations.staticPayback.value, metric(verified.finance, "staticPayback")!);

  const ground = evaluate({ ...plan, solarAnnualElectricityKwh: "88000", solarMountType: "地面" }, { ...inputs, solarInvestment: "400000" });
  assert.equal(field(ground.finance, "solarInvestment")?.value, "147420");
  close(row(ground.finance, "investment", "光伏投资")[0], 147420);
  close(metric(ground.finance, "totalInvestment"), 569331);
});

test("finance and proposal calculations share the entered total rainwater investment", () => {
  const plan = {
    rainTotalUnits: "11", rainBuildings: "11", rainUnitsPerBuilding: "1", rainOtherMeasuresBaseCost: "353600",
    rainBaseUnitCost: "1000",
    solarInvestment: "0", solarBudgetTotal: "800000", contingencyPct: "5", lightingInvestment: "114400",
    monitorInvestment: "200000", heatingInvestment: "18500", transformerInvestment: "46400",
  };
  const { financeEngineering, ...operations } = workbookInputs;
  const inputs = { ...operations, financeOtherConstruction: "0", financeIncome: "300000" };
  const pending = evaluate(plan, inputs);
  assert.equal(field(pending.finance, "solarInvestment")?.value, "0");
  assert.equal(field(pending.finance, "waterInvestment")?.value, "");
  assert.equal(field(pending.finance, "financeEngineering")?.value, "");
  assert.equal(metric(pending.finance, "totalInvestment"), null);

  const priorEstimate = evaluate(plan, { ...inputs, financeEngineering });
  assert.equal(metric(priorEstimate.finance, "totalInvestment"), null);
  for (const { calculations } of [pending, priorEstimate]) {
    for (const result of [calculations.proposalTotalInvestment, calculations.totalInvestment, calculations.staticPayback, calculations.discountedPayback]) {
      assert.equal(result.value, null, result.label);
      assert.ok(result.missing.includes("waterInvestment"), result.label);
    }
  }

  const verified = evaluate({ ...plan, waterInvestment: "11539", solarBudgetTotal: "" }, inputs);
  assert.equal(field(verified.finance, "waterInvestment")?.value, "11539");
  assert.equal(field(verified.finance, "financeEngineering")?.value, "390839");
  close(metric(verified.finance, "totalInvestment"), 410380.95);
  close(verified.calculations.proposalTotalInvestment.value, 410380.95);
  close(verified.calculations.staticPayback.value, metric(verified.finance, "staticPayback")!);
  const amendedLegacyBasis = evaluate({ ...plan, waterInvestment: "11539", rainBaseUnitCost: "1", rainOtherMeasuresBaseCost: "1" }, inputs);
  assert.equal(field(amendedLegacyBasis.finance, "waterInvestment")?.value, "11539");
  close(metric(amendedLegacyBasis.finance, "totalInvestment"), 410380.95);

  const revised = evaluate({ ...plan, waterInvestment: "11000" }, inputs);
  assert.equal(field(revised.finance, "waterInvestment")?.value, "11000");
  assert.equal(field(revised.finance, "financeEngineering")?.value, "390300");
  close(metric(revised.finance, "totalInvestment"), 409815);
});

test("transformer investment remains pending until its confirmed amount is entered", () => {
  const plan = {
    transformerRetrofitCount: "2", transformerBaseUnitCost: "30000", transformerOtherMeasuresBaseCost: "333600", solarBudgetTotal: "800000",
    lightingInvestment: "100", solarInvestment: "0", waterInvestment: "0", monitorInvestment: "0", heatingInvestment: "0", contingencyPct: "5",
  };
  const inputs = { contractYears: "10", financeConstructionMonths: "0", financeOtherConstruction: "0" };
  const pending = evaluate(plan, { ...inputs, financeEngineering: "55000" });
  assert.equal(field(pending.finance, "transformerInvestment")?.value, "");
  assert.deepEqual(row(pending.finance, "investment", "变压器改造投资"), [null]);
  assert.equal(field(pending.finance, "financeEngineering")?.value, "");
  assert.ok(field(pending.finance, "financeEngineering")?.missing?.includes("transformerInvestment"));
  assert.equal(metric(pending.finance, "totalInvestment"), null);
  assert.deepEqual(pending.calculations.transformerInvestmentUsed.missing, ["transformerInvestment"]);

  const verified = evaluate({ ...plan, transformerInvestment: "46400" }, { ...inputs, transformerInvestment: "80000" });
  close(verified.calculations.transformerInvestmentUsed.value, 46400);
  assert.equal(field(verified.finance, "transformerInvestment")?.value, "46400");
  assert.deepEqual(row(verified.finance, "investment", "变压器改造投资"), [46400]);
  assert.ok(verified.finance.conflicts.some(item => item.id === "transformerInvestment" && item.proposal === "46400" && item.finance === "80000"));
  assert.equal(field(verified.finance, "financeEngineering")?.value, "46500");
  close(metric(verified.finance, "totalInvestment"), 48825);
  close(verified.calculations.proposalTotalInvestment.value, 48825);

  const enteredInFinance = evaluate(plan, { ...inputs, transformerInvestment: "42000" });
  close(enteredInFinance.calculations.transformerInvestmentUsed.value, 42000);
  assert.deepEqual(row(enteredInFinance.finance, "investment", "变压器改造投资"), [42000]);
  const zero = evaluate({ ...plan, transformerInvestment: "0" }, inputs);
  close(zero.calculations.transformerInvestmentUsed.value, 0);
  assert.deepEqual(row(zero.finance, "investment", "变压器改造投资"), [0]);
  close(metric(zero.finance, "totalInvestment"), 105);
});

test("climate compensation shares direct line costs with finance and keeps Huixian workbook replay explicit", () => {
  const plan = {
    projectName: "辉县市市委政府大院", heatingInvestmentBasis: "按辉县原表复核", heatingInvestment: "17500",
    heatControlCount: "1", heatValveCount: "2", heatUltrasonicCount: "2", heatOutdoorSensors: "1",
    heatIndoorSensors: "12", heatIoTemperature: "4", heatPressurePoints: "4", heatControlCable: "600", heatAdjustedBuildings: "11",
    heatingControlUnitCost: "1800", heatingValveUnitCost: "800", heatingUltrasonicUnitCost: "1200",
    heatingOutdoorSensorUnitCost: "200", heatingIndoorPointUnitCost: "100", heatingTemperaturePointUnitCost: "100",
    heatingPressurePointUnitCost: "100", heatingCableUnitCost: "2", heatingBalanceUnitCost: "100", heatingIntegrationCost: "1700",
    heatingOtherMeasuresBaseCost: "351600", solarBudgetTotal: "800000", contingencyPct: "5",
    lightingInvestment: "114400", solarInvestment: "367200", waterInvestment: "11539", monitorInvestment: "200000", transformerInvestment: "46400",
  };
  const { financeEngineering, ...operations } = workbookInputs;
  const inputs = { ...operations, financeOtherConstruction: "0", financeIncome: "300000", heatingInvestment: "19000" };
  const current = { ...plan, projectName: "市机关办公楼", heatingInvestmentBasis: "按明细估算" };
  for (const solarBudgetTotal of ["", "800000", "880000"]) {
    const direct = evaluate({ ...current, solarBudgetTotal }, inputs);
    close(direct.calculations.heatingInvestmentUsedWan.value, 1.2);
    assert.equal(field(direct.finance, "heatingInvestment")?.value, "12000");
    assert.equal(field(direct.finance, "financeEngineering")?.value, "751539");
    close(metric(direct.finance, "totalInvestment"), 789115.95);
    close(direct.calculations.proposalTotalInvestment.value, 789115.95);
  }
  const original = evaluate(plan, inputs);
  close(original.calculations.heatingInvestmentUsedWan.value, 1.85);
  assert.equal(field(original.finance, "heatingInvestment")?.value, "18500");
  assert.equal(field(original.finance, "heatingInvestment")?.calculated, true);
  assert.ok(original.finance.conflicts.some(item => item.id === "heatingInvestment" && item.proposal === "18500" && item.finance === "19000"));
  assert.equal(field(original.finance, "financeEngineering")?.value, "758039");
  close(metric(original.finance, "totalInvestment"), 795940.95);
  close(original.calculations.proposalTotalInvestment.value, 795940.95);

  const revised = evaluate({ ...plan, heatingValveUnitCost: "900" }, inputs);
  close(revised.calculations.heatingInvestmentUsedWan.value, 1.88);
  assert.equal(field(revised.finance, "heatingInvestment")?.value, "18800");
  assert.equal(field(revised.finance, "financeEngineering")?.value, "758339");
  close(metric(revised.finance, "totalInvestment"), 796255.95);
  close(revised.calculations.proposalTotalInvestment.value, 796255.95);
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

test("an entrusted operating model uses the plan formulas and flags stale ledger overrides", () => {
  const plan = {
    serviceEnergyScope: "电力、自来水", serviceHeatIncluded: "否", contractYears: "10", contingencyPct: "5", serviceStaff: "2",
    historyYear1: "2023", historyYear2: "2024", historyYear3: "2025", baselineYear: "2025",
    historyElectricityCost1: "1000", historyElectricityCost2: "1100", historyElectricityCost3: "1200",
    historyWaterCost1: "100", historyWaterCost2: "200", historyWaterCost3: "300",
    historySalary1: "240", historySalary2: "240", historySalary3: "240",
    historyRepair2: "150", historyRepair3: "250", electricityKwh: "2000", waterM3: "1000",
    electricityPrice: "1", waterPrice: "2", heatCost: "5000", heatBillingMode: "面积计费",
    solarInvestment: "0", waterInvestment: "0",
    monitorInvestment: "0", heatingInvestment: "0", transformerInvestment: "0",
    lamp1Count: "100", lamp1BeforeW: "18", lamp1AfterW: "18", lamp1UnitCost: "30", lightingInstallationUnitCost: "70",
    lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", lamp5Count: "0",
    solarCapacityKw: "0", transformerRetrofitCount: "0", waterTargetPct: "0",
  };
  const overrides = {
    financeConstructionMonths: "0", financeEngineering: "20000", financeEquipment: "3000",
    financeIncome: "999", financePayroll: "999", financePower: "999", financeUtilities: "999", financeMaintenance: "999",
    serviceStaffCost: "999",
  };
  const { finance } = evaluate(plan, overrides);
  for (const [id, value] of [
    ["financeEngineering", "10000"], ["financeIncome", "1740"], ["financePayroll", "240"],
    ["financePower", "1100"], ["financeUtilities", "200"], ["serviceStaffCost", "120"],
  ]) {
    assert.equal(field(finance, id!)?.value, value, id);
    assert.equal(field(finance, id!)?.calculated, true, id);
    assert.ok(finance.conflicts.some(item => item.id === id && item.proposal === value));
  }
  assert.equal(field(finance, "financeMaintenance")?.value, "999");
  assert.equal(field(finance, "financeMaintenance")?.calculated, undefined);
  assert.ok(!finance.conflicts.some(item => item.id === "financeMaintenance"));
  assert.equal(field(finance, "financeConstruction")?.value, "7000");
  close(metric(finance, "totalInvestment"), 10500);
  assert.equal(finance.proposalValues._financeEngineeringInvestment, "10000");
  const components = finance.sections.find(section => section.id === "income")!.rows
    .filter(item => item.label.startsWith("托管收入构成"));
  assert.deepEqual(components.map(item => item.values[1]), [1300, 240, 200]);
  assert.equal(components.reduce((sum, item) => sum + Number(item.values[1]), 0),
    row(finance, "income", "托管能源费收入（含税）")[1]);
  const grew = evaluate(plan, { ...overrides, financeIncomeGrowthPct: "10" }).finance;
  const grewComponents = grew.sections.find(section => section.id === "income")!.rows
    .filter(item => item.label.startsWith("托管收入构成"));
  close(grewComponents.reduce((sum, item) => sum + Number(item.values[2]), 0), 1914);
  close(row(grew, "income", "托管能源费收入（含税）")[2], 1914);

  const linkedFlows = evaluate({ ...plan, discountPct: "5", annualCashFlows: "999999,999999" }, overrides);
  assert.equal(linkedFlows.finance.proposalValues._financeLinkedCashFlows, "是");
  close(linkedFlows.calculations.netPresentValue.value, metric(linkedFlows.finance, "projectNpv")!);
  assert.ok(linkedFlows.finance.conflicts.some(item => item.id === "annualCashFlows"));

  const pendingPlan = { ...plan, transformerRetrofitCount: "1", waterTargetPct: "3" };
  const pending = evaluate(pendingPlan, overrides).finance;
  assert.equal(field(pending, "financePower")?.value, "");
  assert.equal(field(pending, "financeUtilities")?.value, "140");
  assert.ok(pending.conflicts.some(item => item.id === "financeUtilities" && item.proposal === "140"));
  assert.equal(metric(pending, "projectNpv"), null);
});

test("the workbook payment rules recalculate construction VAT and annual cash flows on changed project inputs", () => {
  const inputs = {
    contractYears: "2", discountPct: "5", financeConstructionMonths: "6", financeConstruction: "80000",
    financeEquipment: "20000", financeOtherConstruction: "20000", contingencyPct: "10",
    financeConstructionQuarterShares: "75,25", financeEquipmentQuarterShares: "20,80",
    financeOtherConstructionQuarterShares: "40,60", financeContingencyQuarterShares: "50,50",
    financeConstructionProgressPaymentPct: "80", financeConstructionAcceptancePaymentPct: "95", financeConstructionRetentionPct: "5",
    financeVatAdjustmentPct: "9", financeVatContingencyPct: "0", financeVatContingencyPaymentPct: "13",
    financeIncome: "100000", financePayroll: "0", financePower: "0", financeUtilities: "0", financeMaintenance: "0",
    financeIncomeTaxReliefSchedule: "500,0",
  };
  const { finance, calculations } = evaluate({}, inputs);
  close(metric(finance, "totalInvestment"), 132000);
  close(Number(field(finance, "financeInitialVatCredit")?.value), 128000 * 0.09 / 1.09);
  close(Number(field(finance, "financeDepreciableBase")?.value), 132000 - 120000 * 0.13 / 1.13);
  assert.equal(finance.proposalValues._financeInitialProject, "128000");
  close(metric(finance, "projectNpv"), calculations.netPresentValue.value!);
  assert.ok(finance.sections.some(section => section.id === "construction-payments"));
  const noCredit = evaluate({}, { ...inputs, financeInitialVatCredit: "0", financeIncomeTaxReliefSchedule: "0,0" }).finance;
  assert.equal(field(noCredit, "financeInitialVatCredit")?.value, "0");
  assert.equal(field(noCredit, "financeDepreciableBase")?.value, field(finance, "financeDepreciableBase")?.value);
  assert.ok(metric(finance, "projectNpv")! > metric(noCredit, "projectNpv")!);
  const withPaymentsChanged = evaluate({}, { ...inputs, financeConstruction: "100000" }).finance;
  close(Number(field(withPaymentsChanged, "financeInitialVatCredit")?.value), (154000 - 5000) * 0.09 / 1.09);

  const invalidTerms = evaluate({}, { ...inputs, financeConstructionRetentionPct: "10" }).finance;
  assert.ok(field(invalidTerms, "financeConstructionRetentionPct")?.error);
  assert.equal(metric(invalidTerms, "projectNpv"), null);
  const invalidRelief = evaluate({}, { ...inputs, financeIncomeTaxReliefSchedule: "500" }).finance;
  assert.ok(field(invalidRelief, "financeIncomeTaxReliefSchedule")?.error);
  assert.equal(metric(invalidRelief, "projectNpv"), null);
});

test("Hui County workbook views compare current investment and model the source quarterly and VAT treatments", () => {
  const plan = { projectName: "辉县市市委政府大院" };
  const { finance } = evaluate(plan, workbookInputs);
  const section = (id: string) => finance.sections.find(item => item.id === id);
  assert.equal(finance.sections[0]?.label, "测算前置条件");
  assert.deepEqual(section("investment")?.columns, ["本期含税金额", "本期不含税金额", "本期增值税", "原测算表含税金额"]);
  const engineering = row(finance, "investment", "工程费用");
  assert.equal(engineering[0], 363600);
  close(engineering[1], 321769.911504425);
  close(engineering[2], 41830.0884955752);
  assert.equal(engineering[3], 363600);
  const totalInvestment = row(finance, "investment", "项目总投资");
  assert.equal(totalInvestment[0], 419958);
  close(totalInvestment[1], 373944.902654867);
  close(totalInvestment[2], 46013.0973451327);
  assert.equal(totalInvestment[3], 419958);
  assert.deepEqual(row(finance, "investment", "测算年净节约费用"), []);
  assert.deepEqual(section("plan")?.columns, ["合计", "第1季度", "第2季度"]);
  assert.deepEqual(row(finance, "plan", "投资比例"), [100, 100, 0]);
  assert.deepEqual(row(finance, "plan", "完成投资额合计"), [419958, 419958, 0]);
  assert.equal(section("participant"), undefined);
  assert.equal(section("vat-comparison")?.columns.length, 12);
  close(row(finance, "equity", "增值税金及附加")[2], 0);
  close(row(finance, "equity", "净现金流量")[2], 65797.6667615221);
  close(row(finance, "equity-vat-comparison", "增值税金及附加")[2], -35035.6772363133);
  close(row(finance, "equity-vat-comparison", "净现金流量")[2], 100833.343997835);
  close(row(finance, "full-investment", "调整所得税后净现金流量")[2], 65797.6667615221);
  close(row(finance, "vat-comparison", "调整所得税后净现金流量")[2], 100833.343997835);
  close(row(finance, "vat-comparison", "调整所得税后净现金流量").at(-1), 61996.8610620551);

  const amended = evaluate(plan, { ...workbookInputs, financeEngineering: "758039", financeConstructionMonths: "4",
    financeInvestmentSchedule: "10,20,30,40" }).finance;
  const amendedEngineering = row(amended, "investment", "工程费用");
  assert.equal(amendedEngineering[0], 758039);
  assert.equal(amendedEngineering[3], 363600);
  assert.deepEqual(row(amended, "plan", "投资比例"), [100, 60, 40]);
  assert.deepEqual(row(amended, "operating-costs", "节约水费（原表默认值）"), [664.125]);
  assert.deepEqual(row(amended, "operating-costs", "节约电费（原表默认值）"), [59358.7417544074]);
  assert.equal(field(amended, "annualNetSaving")?.value, "");

  const calculated = calculateOfficeFields(plan);
  const verified = calculateEnergyFinance(plan, {
    ...calculated, annualWaterSavingCost: { ...calculated.annualWaterSavingCost!, value: 0 },
    annualElectricitySavingCost: { ...calculated.annualElectricitySavingCost!, value: 500 },
  }, workbookInputs);
  assert.deepEqual(row(verified, "operating-costs", "节约水费"), [0]);
  assert.deepEqual(row(verified, "operating-costs", "节约电费"), [500]);
  assert.deepEqual(row(verified, "operating-costs", "节约水费（原表默认值）"), []);
  assert.deepEqual(row(verified, "operating-costs", "节约电费（原表默认值）"), []);
});
