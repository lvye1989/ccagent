import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fixture } from "./office-study-workbook-fixture.js";
import { OfficeStudy } from "./office-study.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateStudy } from "./office-study-evaluation.js";
import { diagnoseStudy } from "./office-study-diagnostics.js";
import type { StudyInput } from "./office-study-input.js";

const simpleStudy: StudyInput = {
  projectName: "甲单位", year: 2025, electricityKwh: 150, waterM3: 0, boundary: "办公区", baselineSourceId: "a",
  notes: [], sources: [{ id: "a", title: "预算与审计", kind: "audit" }],
  portfolio: { constraints: { budget: 1000 }, finance: { discountRatePct: 4.2, analysisYears: 10 },
    tiers: ["lighting","transformer-efficiency"].map((id,i) => ({ id, measureId: id, investment: 250 + i * 50, sourceIds: ["a"], annualOperatingCost: 0,
      benefits: [{ driver: "electricity", annualRevenue: 100, annualElectricitySavingKwh: 100, annualCarbonReductionTons: 0.05 }] })) },
  financialReview: { sourceId: "a", contract: { type: "shared", sourceId: "a", companySharePct: 100 },
    costs: ["lighting","transformer-efficiency"].map(tierId => ({ tierId, construction: 0, sourceId: "a" })),
    values: { financeConstructionMonths: "1", financePayroll: "0", financeOtherConstructionPct: "10", contingencyPct: "5",
      financeWorkingCapital: "0", financeResidual: "0", financeOtherOperating: "0", financeManagement: "0",
      financeIncomeGrowthPct: "0", financeOperatingGrowthPct: "0", financeEquityPct: "100", financeShareholderDebt: "0",
      financeVatConstructionPct: "13", financeVatEquipmentPct: "13", financeVatOtherConstructionPct: "13", financeVatContingencyPct: "0",
      financeVatOutputPct: "6", financeVatPowerPct: "13", financeVatUtilitiesPct: "9", financeVatMaintenancePct: "9",
      financeVatOtherPct: "0", financeVatSurtaxPct: "12", financeIncomeTaxPct: "25", financeLossYears: "5", financeVatCreditMode: "carry" } },
};
test("cross-measure consumption, evidence and the all-in budget constrain every study goal", async () => {
  const study = await evaluateStudy(simpleStudy);
  assert.equal(study.combinations, 3);
  assert.equal(study.candidates.length, 2, JSON.stringify(study.exclusions));
  assert.match(study.exclusions[0].issues[0], /基准购电量/);
  assert.equal(study.objectives.length, 9);
  assert.equal(study.objectives.find(g => g.code === "carbon")?.ties.length, 2);
  await assert.rejects(evaluateStudy({ ...simpleStudy, baselineSourceId: "x" }), /未登记/);
  const budget = await evaluateStudy({ ...simpleStudy, portfolio: { ...simpleStudy.portfolio, constraints: { budget: 270 } } });
  assert.equal(budget.candidates.length, 0);
  assert.equal(budget.objectives.every(g => !g.candidateId), true);
  await assert.rejects(evaluateStudy(simpleStudy, AbortSignal.abort()), { name: "AbortError" });
});

test("gas savings require a known baseline and stay within it across the whole combination", async () => {
  const input = structuredClone(simpleStudy);
  for (const tier of input.portfolio.tiers) tier.benefits = [
    { driver: "gas", annualRevenue: 100, annualGasSavingM3: 40, annualCarbonReductionTons: 0.1 },
  ];
  for (const gasM3 of [undefined, 0, 39]) {
    const result = await evaluateStudy({ ...input, gasM3 });
    assert.equal(result.candidates.length, 0);
    assert.ok(result.objectives.every(goal => !goal.candidateId));
    assert.match(JSON.stringify(result.exclusions), gasM3 === undefined ? /缺少基准用气量/ : /超过基准用气量/);
  }
  const single = await evaluateStudy({ ...input, gasM3: 40 });
  assert.equal(single.candidates.length, 2);
  assert.deepEqual(single.exclusions.map(e => e.tierIds.length), [2]);
  assert.match(single.exclusions[0]!.issues[0]!, /节气量超过/);
  const both = await evaluateStudy({ ...input, gasM3: 80 });
  assert.equal(both.candidates.length, 3);
  assert.equal(both.objectives.find(g => g.code === "carbon")?.value, 0.2);
  await assert.rejects(evaluateStudy({ ...input, gasM3: -1 }), /gasM3/);
});

test("workspace import only accepts the fixed workbook and detects a changed file", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ccagent-source-"));
  try {
    const service = new OfficeStudy(path.join(folder,"task"), folder);
    const ctx = { actor: "local" }, source = { operation: "inspect", workspaceWorkbook: true };
    await assert.rejects(service.execute(source, ctx), { code: "ENERGY_STUDY_WORKSPACE" });
    await mkdir(path.join(folder, "合同能源资料"));
    const file = path.join(folder, "合同能源资料", "测算.xlsx");
    await writeFile(file, fixture());
    await assert.rejects(service.execute({ ...source, path: file }, ctx), /确认上传文件/);
    const inspection = await service.execute(source, ctx);
    assert.ok("digest" in inspection);
    const request = { ...source, operation: "compare", digest: inspection.digest, budget: 419958, minElectricitySavingKwh: 6822.55 };
    const result = await service.execute(request, ctx);
    assert.ok("run" in result && result.run.candidates.length === 20);
    await writeFile(file, fixture(false));
    await assert.rejects(service.execute(request, ctx), /重新核对/);
  } finally { await rm(folder, {recursive:true, force:true}); }
});

test("task-scoped workflow binds the uploaded bytes, persists a repeatable draft and blocks stale exports", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ccagent-study-"));
  try {
    const service = new OfficeStudy(folder);
    const upload = { name: "sample.json", data: Buffer.from(JSON.stringify(simpleStudy)).toString("base64") };
    const ctx = { actor: "test" };
    const inspected = await service.execute({ ...upload, operation: "inspect" }, ctx);
    assert.ok("digest" in inspected);
    assert.equal(await service.read(), null);
    const request = { operation: "compare", ...upload, digest: inspected.digest, budget: 1000, minElectricitySavingKwh: 5 };
    await assert.rejects(service.execute({ ...request, digest: "a".repeat(64) }, ctx), /重新核对/);
    const first = await service.execute(request, ctx);
    assert.ok("run" in first);
    assert.equal(first.run.status, "draft");
    assert.equal(first.run.diagnoses.length, 7);
    const repeat = await service.execute(request, ctx);
    assert.ok("run" in repeat && repeat.run.fingerprint === first.run.fingerprint);
    await assert.rejects(service.execute(request, { ...ctx, signal: AbortSignal.abort() }), { name: "AbortError" });
    await assert.rejects(service.read("stale"), /已变化/);
    assert.equal(await new OfficeStudy(path.join(folder, "other")).read(), null);
    await writeFile(path.join(folder, "scenario", "latest.json"), JSON.stringify({ ...first.run, status: "approved" }));
    await assert.rejects(service.read(), /已变更/);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("an over-baseline tier stays excluded when another measure increases consumption", async () => {
  const input = structuredClone(simpleStudy);
  const [lamp, transformer] = input.portfolio.tiers;
  input.portfolio.tiers.push({ ...lamp, id: "lower-power" });
  input.financialReview.costs.push({ tierId: "lower-power", sourceId: "a", construction: 0 });
  lamp.benefits = [lamp.benefits![0], { ...lamp.benefits![0], annualElectricitySavingKwh: 60 }];
  transformer.benefits = [{ driver: "electricity", annualRevenue: -10, annualElectricitySavingKwh: -20, annualCarbonReductionTons: -0.01 }];
  const diagnosis = diagnoseStudy(input).find(item => item.measureId === "lighting")!;
  assert.deepEqual(diagnosis.tierIds, ["lower-power"]);
  assert.match(diagnosis.action, /单档节电量超过基准购电量/);
  const study = await evaluateStudy(input);
  assert.ok(study.candidates.some(c => c.metrics.tierIds.includes("lower-power")));
  assert.ok(study.candidates.every(c => !c.metrics.tierIds.includes(lamp.id)));
  const offset = study.exclusions.find(e => e.tierIds.includes(lamp.id) && e.tierIds.includes(transformer.id));
  assert.match(offset!.issues.join(" "), /lighting.*单档节电量超过基准购电量/);
  assert.equal(study.combinations, study.constraintRejected + study.exclusions.length + study.candidates.length);
});

test("baseline links, quoted construction costs and physical savings gate diagnosis and all rankings", async () => {
  const unlinked = { ...simpleStudy, baselineSourceId: undefined };
  assert.ok(diagnoseStudy(unlinked).every(row => row.status === "pending"));
  const pending = await evaluateStudy(unlinked);
  assert.equal(pending.candidates.length, 0);
  assert.ok(pending.objectives.every(goal => !goal.candidateId));
  assert.match(pending.exclusions[0].issues[0], /项目基准来源/);
  const input = structuredClone(simpleStudy);
  input.financialReview.costs.pop();
  input.portfolio.tiers[0].benefits = [{ driver: "heat", annualRevenue: 100, annualCarbonReductionTons: 0 }];
  assert.ok(diagnoseStudy(input).every(row => row.status === "pending"));
  const empty = await evaluateStudy(input);
  assert.equal(empty.candidates.length, 0);
  assert.match(JSON.stringify(empty.exclusions), /同版报价/);
  assert.match(JSON.stringify(empty.exclusions), /正年节热量/);
});

test("rounding tolerance never supplies missing or zero metered consumption", async () => {
  const input = structuredClone(simpleStudy);
  input.portfolio.tiers[0].benefits = [{ driver: "heat", annualHeatSavingGj: 1e-8, annualRevenue: 5, annualCarbonReductionTons: 0 }];
  input.portfolio.tiers[1].benefits = [{ driver: "water", annualWaterSavingM3: 1e-8, annualRevenue: 1, annualCarbonReductionTons: 0 }];
  assert.ok(diagnoseStudy(input).every(row => row.status === "pending"));
  const result = await evaluateStudy(input);
  assert.equal(result.candidates.length, 0);
  assert.match(JSON.stringify(result.exclusions), /单档节热量超出/);
  assert.match(JSON.stringify(result.exclusions), /单档节水量超过/);
});
