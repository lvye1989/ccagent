import { strict as assert } from "node:assert";
import { test } from "node:test";
import { fixture } from "./office-study-workbook-fixture.js";
import { readStudyWorkbook } from "./office-study-workbook.js";
import { evaluateStudy } from "./office-study-evaluation.js";

test("Hui county study preserves the uploaded equity discrepancy and reconciles the project each year", async () => {
  const input = readStudyWorkbook(fixture());
  assert.equal(input.portfolio.tiers.length, 5);
  assert.equal(input.portfolio.constraints.minElectricitySavingKwh, 6822.55);
  assert.equal(input.financialReview.projectMaintenance, 40_000);
  assert.equal(input.portfolio.tiers.find(t => t.measureId === "heating-climate-compensation")?.benefits?.[0].annualRevenue, 0);
  const run = await evaluateStudy(input);
  assert.equal(run.combinations, 31);
  assert.equal(run.candidates.length, 20);
  assert.equal(run.reconciliation?.projectDeltas.length, 11);
  assert.ok(run.reconciliation?.projectDeltas.every(n => Math.abs(n) < .005));
  assert.ok(Math.abs(input.reference!.equityIrr - 9.86723635) < 1e-7);
  assert.ok(Math.abs(input.reference!.projectIrr - 9.12475443) < 1e-7);
  const revised = readStudyWorkbook(fixture(false));
  assert.deepEqual(revised.reference!.equityFlows, revised.reference!.projectFlows);
});

test("a foreign project, wrong unit, absent cache, inconsistent cash flow or mixed tax link is rejected", () => {
  assert.throws(() => readStudyWorkbook(fixture(true, base => { base.B1.v = "项目名称：其他大院"; })), /项目/);
  assert.throws(() => readStudyWorkbook(fixture(true, base => { base.E19.v = "元"; })), /单位/);
  assert.throws(() => readStudyWorkbook(fixture(true, (_, cost) => { delete cost.C42; })), /C42/);
  assert.throws(() => readStudyWorkbook(fixture(true, (_, cost) => { cost.C44.v++; })), /C44/);
  assert.throws(() => readStudyWorkbook(fixture(true, (_, __, e) => { e.O29.v++; })), /O19|O29/);
  assert.throws(() => readStudyWorkbook(fixture(true, (_, __, e) => { e.O17.f = "1+2"; })), /O17/);
});

test("workbook-only studies never infer equipment counts or credit unverified heat savings", async () => {
  const input = readStudyWorkbook(fixture(true, (_, __, ___, service) => {
    service.J20 = { t: "n", v: 100 };
    service.J23 = { t: "n", v: 5 };
  }));
  const tiers = input.portfolio.tiers;
  assert.equal(input.heatGj, undefined);
  assert.ok(tiers.filter(t => t.measureId !== "solar-pv").every(t => t.capacity === undefined && t.capacityUnit === undefined));
  assert.equal(tiers.find(t => t.measureId === "solar-pv")?.capacity, 88);
  assert.doesNotMatch(JSON.stringify(input.sources), /总技术方案/);
  const heat = tiers.find(t => t.measureId === "heating-climate-compensation")!;
  assert.ok(heat.investment! > 0);
  assert.deepEqual(heat.benefits, [{ driver: "heat", annualRevenue: 0, annualCarbonReductionTons: 0 }]);
  const result = await evaluateStudy(input);
  const all = result.candidates.find(c => c.metrics.tierIds.length === tiers.length)!;
  const withoutHeat = result.candidates.find(c => c.metrics.tierIds.length === tiers.length - 1 && !c.metrics.tierIds.includes(heat.id))!;
  assert.equal(all.metrics.annualCarbonReductionTons, withoutHeat.metrics.annualCarbonReductionTons);
  assert.equal(all.metrics.annualGrossBenefit, withoutHeat.metrics.annualGrossBenefit);
  assert.ok(all.financialReview.totalInvestment > withoutHeat.financialReview.totalInvestment);
});

test("differences in historical averages and fee assumptions are visible without overriding source amounts", () => {
  const input = readStudyWorkbook(fixture(true, (_, __, ___, service) => {
    for (const [row, value] of [[26, 100000], [28, 110000], [32, 110000], [27, 3000], [29, 2000], [33, 3008]]) {
      service["F" + row] = { t: "n", v: value };
    }
  }));
  const notes = input.notes.join(" ");
  assert.match(notes, /F32.*115483\.67 kWh/);
  assert.doesNotMatch(notes, /F33/);
  assert.match(notes, /G32:G33.*14133\.33.*C39:D39.*14100\.00/);
  assert.equal(input.electricityKwh, 136451);
  assert.equal(input.waterM3, 4025);
});
