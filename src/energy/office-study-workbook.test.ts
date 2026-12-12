import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { sampleAuditPages } from "./office-audit-fixture.js";
import { OfficeStudy } from "./office-study.js";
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

// Interleave two independent clients after source loading and before the first client's commit.
// No wall-clock delay or assumption about the speed of PDF parsing or the solver is needed.
function whileCalculating(write: () => Promise<void>) {
  let checks = 0;
  return { actor: "first", async assertCurrent() { if (++checks === 2) await write(); } };
}

test("concurrent workbook calculations protect the first commit and share identical results", async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ccagent-compare-race-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const first = new OfficeStudy(folder), second = new OfficeStudy(folder);
  const source = { name: "测算.xlsx", data: Buffer.from(fixture()).toString("base64") };
  const ctx = { actor: "second" };
  const inspected = await first.execute({ operation: "inspect", ...source }, ctx);
  assert.ok("digest" in inspected);
  const request = { operation: "compare", ...source, digest: inspected.digest, budget: 419958, minElectricitySavingKwh: 6822.55 };
  const commit = async (budget: number) => {
    const response = await second.execute({ ...request, budget }, ctx);
    assert.ok("run" in response);
    return response.run.fingerprint;
  };
  let published = "";
  await assert.rejects(first.execute(request, whileCalculating(async () => { published = await commit(300000); })),
    { code: "ENERGY_STUDY_STALE", status: 409 });
  assert.equal((await first.read())?.fingerprint, published);
  const repeat = await first.execute(request, whileCalculating(async () => { published = await commit(request.budget); }));
  assert.ok("run" in repeat && repeat.run.fingerprint === published);
  assert.equal((await second.read())?.fingerprint, published);
});

test("audit import and reassessment reject competing changes but accept exact retries", async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ccagent-audit-race-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const audit = { operation: "audit", name: "样本.pdf", data: Buffer.from("%PDF-1.7\nSynthetic\n%%EOF").toString("base64") };
  const client = () => new OfficeStudy(folder, undefined, async () => sampleAuditPages());
  const first = client(), second = client(), ctx = { actor: "second" };
  const initial = await first.execute(audit, ctx);
  assert.ok("run" in initial && initial.run.audit);
  const retry = await second.execute(audit, ctx);
  assert.ok("run" in retry && retry.run.fingerprint === initial.run.fingerprint);
  const reassess = { operation: "reassess", fingerprint: initial.run.fingerprint, budget: 100000, minElectricitySavingKwh: 100 };
  let published = "";
  const commit = async () => {
    const response = await second.execute(reassess, ctx);
    assert.ok("run" in response);
    published = response.run.fingerprint;
  };
  await assert.rejects(first.execute(audit, whileCalculating(commit)), { code: "ENERGY_STUDY_STALE", status: 409 });
  assert.equal((await first.read())?.fingerprint, published);
  const repeated = await first.execute(reassess, ctx);
  assert.ok("run" in repeated && repeated.run.fingerprint === published);
  await assert.rejects(first.execute({ ...reassess, budget: 50000 }, ctx), { code: "ENERGY_STUDY_STALE" });
  reassess.fingerprint = published;
  reassess.budget = 60000;
  await assert.rejects(first.execute({ ...reassess, budget: 50000 }, whileCalculating(commit)), { code: "ENERGY_STUDY_STALE" });
  assert.equal((await second.read())?.fingerprint, published);
  reassess.fingerprint = published;
  reassess.budget = 40000;
  const duplicate = await first.execute(reassess, whileCalculating(commit));
  assert.ok("run" in duplicate && duplicate.run.fingerprint === published);
});
