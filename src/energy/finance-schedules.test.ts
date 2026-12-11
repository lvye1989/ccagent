import assert from "node:assert/strict";
import test from "node:test";
import { buildConstructionPlan } from "./finance-construction.js";
import { netPresentValue } from "./finance-math.js";
import { projectInvestment, projectOperations, type ProjectionInputs } from "./finance-projection.js";
import { financeSchedules } from "./finance-schedules.js";

const construction = 2_000, equipment = 1_000, otherConstruction = 300;
const investment = projectInvestment({
  engineering: construction + equipment, otherConstruction, contingencyRate: 0, workingCapital: 0,
  equityRate: 1, shareholderDebt: 0, bankRate: 0, shareholderRate: 0, constructionMonths: 3,
});
const projection: ProjectionInputs = {
  years: 3, investment, income: 600, payroll: 350, power: 100, utilities: 50, maintenance: 250,
  otherOperating: 0, management: 100, incomeGrowth: 0, operatingGrowth: 0, vatOutput: 0.06,
  vatPower: 0, vatUtilities: 0, vatMaintenance: 0, vatOther: 0, initialVatCredit: 50,
  surtax: 0.12, incomeTaxRate: 0.25, recoverWorkingCapital: false, residual: 0,
  depreciableBase: 3_000, depreciationYears: 3, lossYears: 5, bankRate: 0, bankTerm: 0,
  bankMethod: "principal", shareholderRate: 0, shareholderTerm: 0, reserveRate: 0.1, reserveCapRate: 0.5,
  dividendRate: 1,
};
const schedule = [100, 0, 0];
const constructionPlan = buildConstructionPlan({
  construction, equipment, otherConstruction, engineering: investment.engineering, contingency: 0,
  workingCapital: 0, interest: 0, monthlySchedule: schedule,
  payment: { progressRate: 0.75, acceptanceRate: 0.95, retentionRate: 0.05 },
});
const tax = { engineering: 3_000 / 11, construction: 2_000 / 11, equipment: 1_000 / 11,
  otherConstruction: 300 / 11, contingency: 0 };
type Schedules = ReturnType<typeof financeSchedules>;
const values = (schedules: Schedules, section: string, label: string) =>
  schedules.find(item => item.id === section)?.rows.find(row => row.label === label)?.values.map(value => {
    assert.ok(value === null || typeof value === "number");
    return value;
  });

function close(value: number | null | undefined, expected: number) {
  assert.ok(typeof value === "number" && Math.abs(value - expected) < 1e-8, `${value} ≠ ${expected}`);
}

function fixture(overrides: Partial<Parameters<typeof financeSchedules>[0]> = {}) {
  const model = { ...projection, deferredConstructionPayment: constructionPlan.retainedConstruction,
    deferredConstructionVat: 100 / 11, ...overrides.projection };
  return financeSchedules({
    projection: model, operations: projectOperations(model), schedule, discount: 0.042,
    constructionCosts: [construction, equipment], engineeringItems: [], engineeringSplit: {
      id: "engineering-split", label: "测算前置条件", columns: ["合计"], rows: [],
    },
    constructionVat: 3_300 / 11, adjustedConstructionVat: 50, workbookInvestmentTax: tax,
    constructionPlan, annualSavings: [], ...overrides,
  });
}

test("construction payments carry retention into the first operation and preserve adopted credits separately", () => {
  const sections = fixture();
  assert.deepEqual(sections.find(section => section.id === "construction-payments")?.columns, ["合计", "第1季度", "第2季度", "运营首年"]);
  assert.deepEqual(values(sections, "construction-payments", "建安工程费付款（含税）"), [2_000, 1_500, 400, 100]);
  const paymentVat = values(sections, "construction-payments", "建安工程费增值税");
  close(paymentVat?.[3], 100 / 11);
  const estimatedCredit = values(sections, "construction-payments", "调整后可抵扣进项税估算");
  close(estimatedCredit?.[0], 3_300 / 11);
  const adoptedCredit = values(sections, "construction-payments", "采用的建设期进项税");
  close(adoptedCredit?.[0], 50);
  close((adoptedCredit?.[1] ?? NaN) + (adoptedCredit?.[2] ?? NaN), 50);
  close(adoptedCredit?.[3], 0);
  assert.deepEqual(values(sections, "funding", "累计资金余额"), [0, 500, 100, 0]);
  assert.deepEqual(values(sections, "full-investment", "建设投资（含税）"), [3_300, 3_200, 100, 0, 0]);
  close(values(sections, "equity", "资本金")?.[1], 3_300);
  const actualVat = values(sections, "vat", "应纳增值税");
  const comparisonVat = values(sections, "vat-cash-adjustment", "模拟增值税现金流调整");
  assert.notEqual(actualVat?.[2], comparisonVat?.[2]);
});

test("profit, income-tax relief, both cash flow tracks and sensitivity use the recalculated periods", () => {
  const model = { ...projection, income: 1_000, incomeGrowth: 1, incomeTaxRelief: [0, 0, 50] };
  const sections = fixture({ projection: model, operations: projectOperations(model), incomeSensitivity: -0.12, costSensitivity: 0.2 });
  const previousLoss = values(sections, "loss-offset", "弥补1年前的亏损");
  assert.ok((previousLoss?.[2] ?? 0) > 0);
  close(values(sections, "profit", "所得税减免")?.at(-1), 50);
  close(values(sections, "lifetime-profit", "净利润")?.[0], values(sections, "profit", "净利润")![0]!);
  const base = values(sections, "sensitivity", "基准");
  const costs = values(sections, "sensitivity", "运营成本上升20%");
  close(costs?.[5], 20);
  const stressRows = projectOperations(model, 1, 1.2);
  close(values(sections, "sensitivity-investment", "净现值（所得税后）")?.[0],
    netPresentValue(investment.unleveredInvestment, stressRows.map(row => row.comparisonProjectFlow), 0.042));
  close(values(sections, "sensitivity", "运营成本敏感系数")?.[1], (costs![1]! - base![1]!) / base![1]! / 0.2);
  assert.deepEqual(values(fixture({ costSensitivity: 0 }), "sensitivity", "运营成本敏感系数"), [null, null, null, null, null, null]);
});
