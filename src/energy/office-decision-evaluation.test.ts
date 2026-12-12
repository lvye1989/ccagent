import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { evaluateOfficeDecisions } from "./office-decision-evaluation.js";

const scope = "financial";
const runDate = "2026-01-02T00:00:00Z";
const approvalDate = "2026-01-03T00:00:00Z";
const outcomeDate = "2026-01-04T00:00:00Z";
const baseDecision = {
  status: "evaluated", scope, eligibleCount: 3, evaluatedCount: 2,
  result: {
    backend: "jev", model: "jev-fixture", policyVersion: "1", choice: "C1",
    confidence: 0.99,
    rows: [{ candidateId: "C1", probability: 0.75 }, { candidateId: "C2", probability: 0.25 }],
    acceptanceProbability: 0.8,
  },
};

function fixtureRun(index: number, {
  approved, project = "PRIVATE PROJECT", decision = baseDecision,
}: { approved?: string; project?: string; decision?: typeof baseDecision | null } = {}) {
  const record = {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    schemaVersion: 1, revision: approved ? 2 : 1, createdAt: runDate,
    baseline: { approvalFingerprint: "a".repeat(64), projectData: { fields: [{ id: "projectName", value: project }] } },
    review: { ranking: ["C1", "C2", "C3"].map(id => ({ id })), ...(decision && { decision }) },
    ...(approved && { approval: { candidateId: approved, reviewer: "PRIVATE ENGINEER", approvedAt: approvalDate, scope } }),
  };
  return { ...record, fingerprint: createHash("sha256").update(JSON.stringify(record)).digest("hex") };
}

const outcomeFor = (run: ReturnType<typeof fixtureRun>, accepted: boolean) => ({
  runId: run.id, runFingerprint: run.fingerprint, candidateId: "C1", accepted,
  observedAt: outcomeDate, sourceRef: "PRIVATE SOURCE", verifiedBy: "PRIVATE VERIFIER", heldOut: true,
});

test("separates latest signed choice, shortlist coverage and independent acceptance", () => {
  const draft = fixtureRun(1);
  const correct = fixtureRun(1, { approved: "C1" });
  const outsideShortlist = fixtureRun(2, { approved: "C3", project: "private   project" });
  const pending = fixtureRun(3, { project: "SECOND PRIVATE PROJECT" });
  const old = fixtureRun(4, { decision: null });
  const report = evaluateOfficeDecisions([draft, correct, correct, outsideShortlist, pending, old], [
    outcomeFor(correct, true), outcomeFor(pending, false),
  ]);
  assert.deepEqual(report.coverage, { inputRecords: 6, uniqueRuns: 4, withoutDecision: 1, unavailable: 0,
    projects: { distinctSignedProjectNames: 2, unidentifiedRuns: 0 }, heldOutAcceptanceOutcomes: 2 });
  assert.equal(report.groups.length, 1);
  const group = report.groups[0]!;
  assert.deepEqual(group.shortlist, { eligibleCandidates: 9, evaluatedCandidates: 6, truncatedRuns: 3 });
  const { calibration, ...engineerChoice } = group.engineerChoice;
  assert.deepEqual(engineerChoice, {
    approved: 2, projects: { distinctSignedProjectNames: 1, unidentifiedRuns: 0 }, scopeMismatch: 0, outsideShortlist: 1,
    singleCandidateApprovals: 0, shortlistCoverage: 0.5, correct: 1, top1: 0.5, top1WithinShortlist: 1,
    brierSamples: 1, brier: 0.125,
  });
  assert.equal(calibration.samples, 1);
  assert.equal(calibration.ece, 0.25);
  assert.deepEqual(calibration.bins[3], { range: "[0.6, 0.8)", count: 1, meanPredicted: 0.75, observedRate: 1 });
  assert.equal(group.acceptance.heldOut, 2);
  assert.equal(group.acceptance.accepted, 1);
  assert.equal(group.acceptance.rejected, 1);
  assert.ok(Math.abs(group.acceptance.brier! - 0.34) < 1e-9);
  assert.ok(Math.abs(group.acceptance.calibration.ece! - 0.3) < 1e-9);
  assert.deepEqual(group.acceptance.calibration.bins[4], { range: "[0.8, 1.0]", count: 2, meanPredicted: 0.8, observedRate: 0.5 });
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|00000000-0000/u);
});

test("keeps backend, model, policy and scope separate; approval alone does not label acceptance", () => {
  const inputs = [fixtureRun(1, { approved: "C1" }),
    fixtureRun(2, { approved: "C1", decision: { ...baseDecision, scope: "technical" } }),
    fixtureRun(3, { approved: "C1", decision: { ...baseDecision, result: { ...baseDecision.result, model: "different-model" } } }),
    fixtureRun(4, { approved: "C1", decision: { ...baseDecision, result: { ...baseDecision.result, policyVersion: "2" } } }),
    fixtureRun(5, { approved: "C1", decision: { ...baseDecision, result: { ...baseDecision.result, backend: "rule" } } }),
    fixtureRun(6, { decision: { ...baseDecision, status: "unavailable" } }),
  ];
  const report = evaluateOfficeDecisions(inputs);
  assert.equal(report.groups.length, 5);
  assert.equal(report.coverage.unavailable, 1);
  assert.equal(report.groups.find(group => group.scope === "technical")?.engineerChoice.scopeMismatch, 1);
  assert.ok(report.groups.every(group => group.acceptance.heldOut === 0 && group.acceptance.brier === null));
  assert.ok(report.groups.every(group => group.acceptance.calibration.ece === null));
});

test("rejects altered records and outcomes that are stale, unverified, duplicated, or on a different candidate", () => {
  const draft = fixtureRun(1);
  const approved = fixtureRun(1, { approved: "C1" });
  const outcome = outcomeFor(approved, true);
  assert.throws(() => evaluateOfficeDecisions([{ ...approved, revision: 3 }]), /版本校验失败/u);
  assert.throws(() => evaluateOfficeDecisions([approved, fixtureRun(1, { approved: "C2" })]), /同一比选记录版本/u);
  assert.throws(() => evaluateOfficeDecisions([draft, approved], [outcomeFor(draft, true)]), /最新决策版本/u);
  assert.throws(() => evaluateOfficeDecisions([approved], [{ ...outcome, heldOut: false }]), /留出样本/u);
  assert.throws(() => evaluateOfficeDecisions([approved], [{ ...outcome, verifiedBy: "" }]), /核验人/u);
  assert.throws(() => evaluateOfficeDecisions([approved], [{ ...outcome, candidateId: "C2" }]), /推荐方案/u);
  assert.throws(() => evaluateOfficeDecisions([approved], [{ ...outcome, observedAt: approvalDate }]), /其后观测/u);
  assert.throws(() => evaluateOfficeDecisions([approved], [outcome, outcome]), /只能有一个/u);
});
