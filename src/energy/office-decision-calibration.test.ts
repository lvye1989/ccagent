import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { test } from "node:test";
import { buildDecisionCalibration, type DecisionCalibrationSample } from "./office-decision-calibration.js";
import { decideScheme, type DecisionBackend } from "./decision-layer.js";
import { searchOfficeDiagnosisCases } from "./office-diagnosis-cases.js";
import { matchingOfficeFallbackErrors, officeFeedbackSignals } from "./office-feedback-signals.js";
import { customerChoice, OfficeCustomerOutcomes } from "./office-project-feedback.js";
import type { OfficePortfolioRun } from "./office-portfolio-review.js";
import { officeProjectInputDefaults } from "./office-project-defaults.js";
import { EnergyError } from "./energy-error.js";

const key = { scope: "financial", backend: "rule", model: "test-fixture", policyVersion: "energy-scheme-v1" } as const;
const synthetic = Array.from({ length: 60 }, (_, index): DecisionCalibrationSample => {
  const outcome = index % 4 > 0;
  return { ...key, id: "run" + index, project: "project" + index, observedAt: new Date(Date.UTC(2025, 0, 1 + index)).toISOString(),
    choiceProbability: outcome ? 0.85 : 0.55, acceptanceProbability: outcome ? 0.79 : 0.21,
    engineerAgreed: outcome, customerAccepted: outcome };
});

test("requires a chronological holdout across unique projects and rejects a failed holdout", () => {
  const duplicates = synthetic.map(row => ({ ...row, project: "same" }));
  assert.equal(buildDecisionCalibration(duplicates).groups[0]?.status, "insufficient_projects");
  assert.equal(buildDecisionCalibration(synthetic.slice(0, -1)).groups[0]?.status, "insufficient_projects");
  const changed = synthetic.map((row, index) => index < 40 ? row : { ...row,
    engineerAgreed: !row.engineerAgreed, customerAccepted: !row.customerAccepted });
  assert.equal(buildDecisionCalibration(changed).groups[0]?.status, "holdout_failed");
  assert.equal(buildDecisionCalibration(changed).score(key, 0.85, 0.79), undefined);
});

test("calibrates a synthetic test gate only for the matching backend, policy and observed score support", async () => {
  const calibration = buildDecisionCalibration(synthetic);
  const group = calibration.groups[0]!;
  assert.equal(group.status, "validated");
  assert.equal(group.trainingProjects, 40);
  assert.equal(group.holdoutProjects, 20);
  assert.equal("acceptance" in group ? group.acceptance?.calibrated.brier : undefined, 0);
  assert.equal("choice" in group ? group.choice?.calibrated.bins.at(-1)?.observedRate : undefined, 1);
  assert.equal(calibration.score({ ...key, model: "different" }, 0.85, 0.79), undefined);
  assert.equal(calibration.score(key, 0.99, 0.79), undefined);
  const backend: DecisionBackend = { kind: "rule", calibrated: false, decide: async () => ({ model: key.model, answers: {
    best_scheme: { type: "choice", choice: "A", probabilities: { A: 0.85, B: 0.15 } },
    accepts_A: { type: "noul", noul: 0.79 }, score_A: { type: "score", score: 8 }, score_B: { type: "score", score: 5 },
  } }) };
  const candidates = ["A", "B"].map(id => ({ id, name: id, investment: 100, npvYuan: 8, paybackYears: 4, riskLevel: 0.3 }));
  const gate = { calibrate: ({ choiceProbability, acceptanceProbability }: { choiceProbability: number; acceptanceProbability: number }) =>
    calibration.score(key, choiceProbability, acceptanceProbability) };
  const result = await decideScheme(candidates, undefined, backend, gate);
  assert.equal(result.gate.autoRecommend, true);
  assert.equal(result.rawAcceptanceProbability, 0.79);
  assert.equal(result.acceptanceProbability, 1);
  assert.equal((await decideScheme(candidates, undefined, { ...backend, calibrated: true }, { calibrate: () => undefined })).gate.autoRecommend, false);
  assert.equal((await decideScheme([{ ...candidates[0]!, riskLevel: undefined }, candidates[1]!], undefined, backend, gate)).gate.autoRecommend, false);
});

function signedRunFixture(number = 1) {
  const id = "00000000-0000-4000-8000-" + String(number).padStart(12, "0"), fingerprint = "c".repeat(64);
  const run = { id, fingerprint, baseline: { approvalFingerprint: "d".repeat(64),
    projectData: { fields: [{ id: "projectName", value: "PRIVATE TEST " + number }] } },
    review: { decision: { status: "evaluated", scope: "financial", result: { ...key, choice: "C1", acceptanceProbability: 0.9,
      rawAcceptanceProbability: 0.63, rows: [{ candidateId: "C1", probability: 0.76 }, { candidateId: "C2", probability: 0.24 }] } },
      ranking: [{ id: "C1" }, { id: "C2" }] }, approval: { candidateId: "C1", scope: "financial", approvedAt: "2025-06-03T04:00:00Z" } } as unknown as OfficePortfolioRun;
  const input = { origin: "actual", id, fingerprint, candidateId: "C1", accepted: false, selectedCandidateId: "C2",
    observedAt: "2025-06-04T04:00:00Z", sourceRef: "客户书面拒绝记录 A-2" };
  return { run, input };
}

test("records verified customer choices independently and idempotently, with no calibration from lone labels", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ccagent-customer-outcome-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "samples.json");
  const outcomes = new OfficeCustomerOutcomes(file);
  const { run, input } = signedRunFixture(), { id, fingerprint } = input;
  assert.deepEqual((await outcomes.calibration()).groups, []);
  await assert.rejects(outcomes.record({ ...input, fingerprint: "0".repeat(64) }, { actor: "Reviewer" }, async () => run), { code: "ENERGY_PROJECT_FEEDBACK" });
  await assert.rejects(outcomes.record({ ...input, accepted: true }, { actor: "Reviewer" }, async () => run), { status: 400 });
  await assert.rejects(outcomes.record(input, { actor: "Reviewer", assertCurrent: async () => { throw Error("revoked"); } }, async () => run), /revoked/);
  assert.equal(await outcomes.get(id, fingerprint), null);
  const [saved, replayed] = await Promise.all([outcomes, new OfficeCustomerOutcomes(file)]
    .map(store => store.record(input, { actor: "Reviewer" }, async () => run)));
  assert.deepEqual(saved, replayed);
  assert.equal(saved.acceptanceProbability, 0.63);
  assert.equal(saved.engineerAgreed, true);
  assert.equal(saved.accepted, false);
  assert.equal(customerChoice(saved).finalCandidateId, "C2");
  assert.equal(customerChoice({ ...saved, selectedCandidateId: undefined }).finalCandidateId, null);
  assert.equal(customerChoice({ ...saved, origin: undefined }).origin, "legacy_verified");
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE TEST/u);
  const report = await outcomes.calibration();
  assert.equal(report.groups[0]?.status, "insufficient_projects");
  assert.equal(report.score(key, 0.76, 0.63), undefined);
});

test("previews historical outcomes, then imports the whole valid task batch once even under concurrent retry", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ccagent-history-outcomes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "samples.json");
  const outcomes = new OfficeCustomerOutcomes(file);
  const first = signedRunFixture(), second = signedRunFixture(2);
  const archived = new Map([first, second].map(item => [item.run.id, item.run]));
  const readRun = async (id: string) => {
    const run = archived.get(id);
    if (!run) throw new EnergyError("未找到方案比选记录。", 404, "ENERGY_PORTFOLIO_REVIEW_NOT_FOUND");
    return run;
  };
  const context = { actor: "Reviewer" };
  for (const origin of [undefined, "simulation", "synthetic"]) {
    const bad = { ...first.input, origin };
    await assert.rejects(outcomes.record(bad, context, readRun), { status: 400 });
    const blocked = await outcomes.importHistorical({ mode: "apply", observations: [bad, second.input] }, context, readRun);
    assert.equal(blocked.rejected, 1);
    assert.equal(blocked.imported, 0);
    assert.equal((await outcomes.calibration()).groups.length, 0);
  }
  const observations = [first.input, { ...second.input, accepted: true, selectedCandidateId: "C1", sourceRef: "客户书面接受记录 B-1" }];
  assert.deepEqual(await outcomes.importHistorical({ mode: "preview", observations }, context, readRun), {
    mode: "preview", canApply: true, rejected: 0, ready: 2, alreadyRecorded: 0, imported: 0,
    results: [{ row: 1, status: "ready" }, { row: 2, status: "ready" }],
  });
  await assert.rejects(readFile(file), { code: "ENOENT" });
  const blocked = await outcomes.importHistorical({ mode: "apply", observations: [
    observations[0], { ...observations[1], id: signedRunFixture(3).run.id },
  ] }, context, readRun);
  assert.equal(blocked.canApply, false);
  assert.equal(blocked.imported, 0);
  assert.deepEqual(blocked.results, [
    { row: 1, status: "ready" },
    { row: 2, status: "rejected", code: "ENERGY_PORTFOLIO_REVIEW_NOT_FOUND", message: "未找到方案比选记录。" },
  ]);
  await assert.rejects(readFile(file), { code: "ENOENT" });
  const attempts = await Promise.all([outcomes, new OfficeCustomerOutcomes(file)].map(store =>
    store.importHistorical({ mode: "apply", observations }, context, readRun)));
  assert.deepEqual(attempts.map(attempt => attempt.imported).sort(), [0, 2]);
  assert.deepEqual(attempts.map(attempt => attempt.alreadyRecorded).sort(), [0, 2]);
  assert.equal((await outcomes.get(first.input.id, first.input.fingerprint))?.acceptanceProbability, 0.63);
  assert.equal((await outcomes.get(second.input.id, second.input.fingerprint))?.accepted, true);
  assert.equal((await outcomes.calibration()).groups[0]?.projects, 2);
  assert.doesNotMatch(await readFile(file, "utf8"), /PRIVATE TEST/u);
});

test("rejects altered evidence, duplicate rows and supplied probabilities and reauthorizes before import commit", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ccagent-history-rejections-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "samples.json");
  const outcomes = new OfficeCustomerOutcomes(file);
  const first = signedRunFixture(), second = signedRunFixture(2), third = signedRunFixture(3);
  const archived = new Map([first, second, third].map(item => [item.run.id, item.run]));
  const readRun = async (id: string) => archived.get(id)!;
  const context = { actor: "Reviewer" };
  await outcomes.record(first.input, context, readRun);
  const before = await readFile(file, "utf8");
  const result = await outcomes.importHistorical({ mode: "apply", observations: [
    { ...first.input, sourceRef: "变更已存证据" }, second.input, second.input,
    { ...third.input, choiceProbability: 0.99 },
  ] }, context, readRun);
  assert.deepEqual(result.results.map(row => row.status), ["rejected", "ready", "rejected", "rejected"]);
  assert.equal(result.canApply, false);
  assert.equal(await readFile(file, "utf8"), before);
  let checked = false;
  await assert.rejects(outcomes.importHistorical({ mode: "apply", observations: [second.input] }, {
    ...context, assertCurrent: async () => { if (checked) throw Error("revoked"); checked = true; },
  }, readRun), /revoked/);
  assert.equal(await readFile(file, "utf8"), before);
  assert.equal(await outcomes.get(second.input.id, second.input.fingerprint), null);
});

test("feedback signals use signed actual values once per project and publish measured diagnosis links", () => {
  const approval = { approvedAt: "2026-01-03T04:00:00Z", candidateId: "candidate" };
  const engineering = [5, 6, 7, 8, 9].map((amount, index) => ({ project: "p" + index, id: "run" + index, approval,
    fingerprint: "scheme" + index, baseline: { approvalFingerprint: "baseline" + index, projectDataFingerprint: "data" + index, version: 1, fields: [
      { id: "facilityUse", value: "学校", evidenceSource: "用途证明", sourceDate: "2026-01-01", kind: "actual" },
      { id: "solarTargetDaytimeCoveragePct", value: String(amount * 10), unit: "%", evidenceSource: "meter", sourceDate: "2026-01-01", kind: "actual" },
    ], findings: [{ id: "water", observation: "阀门磨损", evidence: { source: "设备台账", kind: "actual", sourceDate: "2026-01-01" } }] } }));
  const duplicate = { ...engineering[0], approval: { ...approval, approvedAt: "2026-01-02T04:00:00Z" },
    baseline: { ...engineering[0]!.baseline, fields: [{ ...engineering[0]!.baseline.fields[1], value: "10" }] } };
  const measured = [{ completion: { kind: "settlement_approved", id: "sample", revision: 1, resultFingerprint: "result",
    approvedAt: "2027-01-03T04:00:00Z", periodStart: "2026-01-01", periodEnd: "2026-12-31" },
    comparison: { schemeId: "run0", fingerprint: "scheme0", engineeringApproval: { candidateId: "candidate" } },
    baseline: { approvalFingerprint: "baseline0", projectDataFingerprint: "data0", version: 1 },
    measuredOutcome: { savings: [{ commodity: "water", savings: 100, unit: "m³", sourceIds: ["meter"] }] } }];
  const inputs = [{ engineering: [...engineering, duplicate], measured }] as unknown as Parameters<typeof officeFeedbackSignals>[0];
  const report = officeFeedbackSignals(inputs);
  assert.equal(report.projectCount, 5);
  assert.equal(report.defaultDistributions[0]?.median, 70);
  assert.equal(report.defaultDistributions[0]?.buildingType, "education");
  assert.equal(report.diagnosisCases.find(item => item.approvedScheme === "run0")?.measured[0]?.savings, 100);
  const target = { id: "solarTargetDaytimeCoveragePct", unit: "%" };
  const defaults = officeProjectInputDefaults({});
  const first = report.defaultDistributions[0]?.fallbackError;
  assert.deepEqual(first, { status: "quantified", projectCount: 5, unit: "百分点", medianSignedError: 8,
    p10SignedError: -8, p90SignedError: 24, medianAbsoluteError: 12, p90AbsoluteError: 24 });
  const errors = matchingOfficeFallbackErrors(report.fallbackErrorProfiles, "education", [target], defaults);
  assert.equal(errors[target.id]?.medianAbsoluteError, 12);
  assert.deepEqual(matchingOfficeFallbackErrors(report.fallbackErrorProfiles, "healthcare", [target], defaults), {});
  assert.deepEqual(matchingOfficeFallbackErrors(report.fallbackErrorProfiles, "education", [target], {
    [target.id]: { ...defaults[target.id]!, value: "79" },
  }), {});
});

test("searches verified past diagnoses, retaining older versions and only their own signed measured results", () => {
  const finding = { id: "observation:waterIssue", label: "用水问题", observation: "阀门磨损 夜间漏水", direction: "water-saving",
    evidence: { fieldId: "waterIssue", source: "巡检台账第 4 页", kind: "actual", sourceDate: "2026-01-05" } };
  const old = { project: "same-project", id: "run", fingerprint: "old-scheme", approval: { candidateId: "selected", approvedAt: "2026-01-08T00:00:00Z" },
    baseline: { approvalFingerprint: "old-baseline", projectDataFingerprint: "old-data", version: 1,
      fields: [{ id: "facilityUse", value: "医院", evidenceSource: "楼栋台账", sourceDate: "2026-01-01", kind: "actual" }],
      findings: [finding, { ...finding, id: "estimate", evidence: { ...finding.evidence, kind: "estimate" } },
        { ...finding, id: "bad-date", evidence: { ...finding.evidence, sourceDate: "2026-02-30" } }] } };
  const latest = { ...old, fingerprint: "new-scheme", approval: { ...old.approval, approvedAt: "2026-02-08T00:00:00Z" },
    baseline: { ...old.baseline, approvalFingerprint: "new-baseline", projectDataFingerprint: "new-data", version: 2,
      findings: [{ ...finding, observation: "阀门磨损，待更新设备台账" }] } };
  const measured = { completion: { kind: "settlement_approved", id: "mv-signed", revision: 3, resultFingerprint: "result-a",
    approvedAt: "2027-01-08T00:00:00Z", periodStart: "2026-01-01", periodEnd: "2026-12-31" },
    baseline: { approvalFingerprint: "old-baseline", projectDataFingerprint: "old-data", version: 1 },
    comparison: { schemeId: "run", fingerprint: "old-scheme", engineeringApproval: { candidateId: "selected" } },
    measuredOutcome: { savings: [{ commodity: "water", savings: 120, unit: "m³", sourceIds: ["WATER-A"] }] } };
  const invalid = [
    { ...measured, comparison: { ...measured.comparison, fingerprint: "new-scheme" } },
    { ...measured, comparison: { ...measured.comparison, engineeringApproval: { candidateId: "different-candidate" } } },
    { ...measured, baseline: { ...measured.baseline, projectDataFingerprint: "different-data" } },
    { ...measured, baseline: { ...measured.baseline, version: 2 } },
    { ...measured, completion: { ...measured.completion, kind: "draft" } },
  ].map((sample, idx) => ({ ...sample, completion: { ...sample.completion, id: "unlinked-" + idx } }));
  const input = [{ engineering: [old, latest], measured: [...invalid, measured] },
    { engineering: [old], measured: [measured] }] as unknown as Parameters<typeof searchOfficeDiagnosisCases>[0];
  const all = searchOfficeDiagnosisCases(input);
  assert.equal(all.basis, "historical_project_examples");
  assert.equal(all.total, 2);
  assert.deepEqual(all.items.map(row => row.schemeFingerprint), ["new-scheme", "old-scheme"]);
  assert.deepEqual(all.items[0]?.measured, []);
  const match = searchOfficeDiagnosisCases(input, { query: "阀门，巡检台账", buildingType: "医院", direction: "water-saving", measuredOnly: true, limit: 1 });
  const row = match.items[0]!;
  assert.equal(match.total, 1);
  assert.equal(row.buildingType, "healthcare");
  assert.notEqual(row.buildingTypeLabel, "未分类");
  assert.equal(row.directionLabel, "节水改造");
  assert.equal(row.measurementBasis, "approved_scheme");
  assert.equal(row.baseline, "old-baseline");
  assert.equal(row.baselineVersion, 1);
  assert.equal(row.projectDataFingerprint, "old-data");
  assert.equal(row.finding.evidence.source, "巡检台账第 4 页");
  assert.deepEqual(row.measured.map(({ settlementId, settlementRevision, resultFingerprint, sourceIds }) =>
    [settlementId, settlementRevision, resultFingerprint, sourceIds]), [["mv-signed", 3, "result-a", ["WATER-A"]]]);
  assert.equal(searchOfficeDiagnosisCases(input, { query: "阀门", limit: 1 }).total, 2);
  assert.equal(searchOfficeDiagnosisCases(input, { buildingType: "office" }).total, 0);
  assert.equal(searchOfficeDiagnosisCases([], { measuredOnly: true }).total, 0);
  assert.throws(() => searchOfficeDiagnosisCases(input, { direction: "made-up" }), { code: "ENERGY_DIAGNOSIS_QUERY" });
  assert.throws(() => searchOfficeDiagnosisCases(input, { buildingType: "made-up" }), { code: "ENERGY_DIAGNOSIS_QUERY" });
  assert.throws(() => searchOfficeDiagnosisCases(input, { limit: 51 }), { code: "ENERGY_DIAGNOSIS_QUERY" });
});

test("fallback errors remove target aliases and future, estimated, same-evidence or memorized predictors", () => {
  const actual = (id: string, value: string, unit?: string) => ({ id, value, unit, evidenceSource: id,
    sourceDate: "2026-01-02", kind: "actual" });
  const roof = actual("rainConnectedRoofM2", "1000", "㎡");
  const facility = actual("facilityUse", "学校");
  const firstFlush = actual("rainFirstFlushM3", "3.5", "m³");
  const valid = Array.from({ length: 4 }, () => [facility, firstFlush, roof]);
  const rows = [...valid, [facility, firstFlush, { ...roof, sourceDate: "2026-01-03" }],
    [facility, firstFlush, { ...roof, kind: "estimate" }],
    [facility, firstFlush, { ...roof, evidenceSource: firstFlush.evidenceSource }],
    [actual("facilityUse", "办公"), actual("projectName", "辉县市委市政府大院"), actual("transformerLoadPct", "60", "%"),
      actual("transformerActualKva", "60", "kVA"), actual("transformerCapacity", "100", "kVA")]];
  const engineering = rows.map((fields, index) => ({ project: "project" + index, id: "run" + index,
    approval: { approvedAt: "2026-02-01T00:00:00Z" }, baseline: { approvalFingerprint: "proof" + index, fields, findings: [] } }));
  const input = [{ engineering, measured: [] }] as unknown as Parameters<typeof officeFeedbackSignals>[0];
  const first = officeFeedbackSignals(input);
  assert.deepEqual(first.defaultDistributions.find(row => row.field === "rainFirstFlushM3")?.fallbackError, {
    status: "insufficient_data", projectCount: 4, unit: "m³",
  });
  assert.equal(first.defaultDistributions.find(row => row.field === "transformerLoadPct")?.projectCount, 1);
  assert.equal(first.fallbackErrorProfiles.some(profile => profile.field === "transformerLoadPct"), false);
  const additional = { ...engineering[0]!, project: "another", id: "another" };
  const nextInput = [{ engineering: [...engineering, additional], measured: [] }] as unknown as Parameters<typeof officeFeedbackSignals>[0];
  const second = officeFeedbackSignals(nextInput);
  const error = second.defaultDistributions.find(row => row.field === "rainFirstFlushM3")?.fallbackError;
  assert.equal(error?.status, "quantified");
  assert.equal(error?.status === "quantified" && error.medianSignedError, -1);
  assert.equal(error?.projectCount, 5);
});
