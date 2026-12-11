import assert from "node:assert/strict";
import test from "node:test";
import { buildConstructionPlan, readConstructionQuarterShares, validConstructionPaymentTerms } from "./finance-construction.js";

const project = {
  engineering: 400, construction: 100, equipment: 300, otherConstruction: 30, contingency: 20,
  monthlySchedule: [25, 25, 50], workingCapital: 0, interest: 0,
};
const worksheetPaymentTerms = { progressRate: 0.8, acceptanceRate: 0.95, retentionRate: 0.05 };
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} ≠ ${expected}`);
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

test("construction shares use percentages and a trailing idle display quarter is permitted", () => {
  assert.deepEqual(readConstructionQuarterShares("１００％，０", 1), [100]);
  assert.deepEqual(readConstructionQuarterShares("20; 80", 2), [20, 80]);
  assert.equal(readConstructionQuarterShares("75,20", 2), null);
  assert.equal(readConstructionQuarterShares("110,-10", 2), null);
  assert.equal(readConstructionQuarterShares("90,10", 1), null);
  assert.equal(readConstructionQuarterShares("100", 2), null);
  assert.equal(readConstructionQuarterShares("100,future", 1), null);
  assert.equal(validConstructionPaymentTerms(worksheetPaymentTerms), true);
  assert.equal(validConstructionPaymentTerms({ ...worksheetPaymentTerms, progressRate: 0.99 }), false);
  assert.equal(validConstructionPaymentTerms({ ...worksheetPaymentTerms, retentionRate: 0.1 }), false);
});

test("Table 03 completion, Table 04 progress, acceptance and operating-year retention reconcile", () => {
  const plan = buildConstructionPlan({ ...project, payment: worksheetPaymentTerms });
  assert.deepEqual(plan.periods.map(period => period.progress.construction), [100, 0]);
  assert.deepEqual(plan.periods.map(period => period.payments.construction), [80, 15]);
  assert.deepEqual(plan.periods.map(period => period.payments.equipment), [300, 0]);
  assert.deepEqual(plan.periods.map(period => period.plannedTotal), [450, 0]);
  assert.deepEqual(plan.periods.map(period => period.cashTotal), [430, 15]);
  assert.deepEqual(plan.periods.map(period => period.capitalShare), [100, 0]);
  assert.equal(plan.retainedConstruction, 5);
  assert.equal(sum(plan.periods.map(period => period.cashTotal)) + plan.retainedConstruction, 450);
  near(plan.fundingMonths, (430 / 445 + 1) * 3);
});

test("category schedules and quarter funding exposure recompute when progress or payments change", () => {
  const plan = buildConstructionPlan({
    ...project, monthlySchedule: [20, 20, 20, 20, 20], minimumQuarters: 3, interest: 8,
    payment: worksheetPaymentTerms, shares: { construction: [40, 60], equipment: [0, 100] },
  });
  assert.deepEqual(plan.periods.map(period => period.progress.engineering), [40, 360, 0]);
  assert.deepEqual(plan.periods.map(period => period.payments.engineering), [32, 363, 0]);
  assert.deepEqual(plan.periods.map(period => period.payments.otherConstruction), [18, 12, 0]);
  near(plan.fundingMonths, 3 * 62 / 445 + 2);
  near(plan.periods[0]!.interest, 8 * 3 * 62 / (2 * 445 + 3 * 62));
  near(plan.periods[1]!.interest, 8 * 2 * 445 / (2 * 445 + 3 * 62));
  assert.equal(plan.periods[2]!.interest, 0);
  near(sum(plan.periods.map(period => period.cashTotal)) + plan.retainedConstruction, 458);
  near(sum(plan.periods.map(period => period.capitalShare)), 100);
});

test("partial and instantaneous construction use actual elapsed borrowing time", () => {
  const short = buildConstructionPlan({ ...project, monthlySchedule: [50, 50], minimumQuarters: 2 });
  near(short.fundingMonths, 2);
  const instant = buildConstructionPlan({ ...project, monthlySchedule: [100], constructionMonths: 0, payment: worksheetPaymentTerms });
  assert.equal(instant.fundingMonths, 0);
  assert.equal(instant.periods.length, 1);
  assert.equal(instant.periods[0]!.payments.construction, 95);
});

test("unknown components keep detailed cash pending but preserve same-timing engineering totals", () => {
  const unresolved = { ...project, construction: NaN, equipment: NaN };
  const plan = buildConstructionPlan({ ...unresolved, minimumQuarters: 2 });
  assert.ok(Number.isNaN(plan.periods[0]!.progress.construction));
  assert.ok(Number.isNaN(plan.periods[0]!.payments.equipment));
  assert.deepEqual(plan.periods.map(period => period.cashTotal), [450, 0]);
  assert.equal(plan.fundingMonths, 3);
  assert.equal(plan.retainedConstruction, 0);
  const staged = buildConstructionPlan({ ...unresolved, payment: worksheetPaymentTerms });
  assert.ok(Number.isNaN(staged.retainedConstruction));
  assert.equal(staged.periods[0]!.plannedTotal, 450);
  assert.ok(Number.isNaN(staged.periods[0]!.cashTotal));
  assert.ok(Number.isNaN(staged.fundingMonths));
});
