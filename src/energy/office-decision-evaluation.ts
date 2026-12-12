import { z } from "zod";
import { assertOfficePortfolioIntegrity, type OfficePortfolioRun } from "./office-portfolio-review.js";

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/u);
const text = z.string().trim().min(1).max(200);
const count = z.number().int().nonnegative();
const scope = z.enum(["technical", "financial"]);
const timestamp = z.iso.datetime({ offset: true });
const probability = z.number().min(0).max(1);
const evaluated = z.object({
  status: z.literal("evaluated"), scope, eligibleCount: count, evaluatedCount: count,
  fallback: z.literal("jev_unavailable").optional(),
  result: z.object({
    backend: z.enum(["rule", "jev"]), model: text, policyVersion: text, choice: text,
    rows: z.array(z.object({ candidateId: text, probability })).min(1), acceptanceProbability: probability,
  }),
});
const runRecord = z.object({
  schemaVersion: z.literal(1), id: z.uuid(), revision: z.number().int().positive(), fingerprint, createdAt: timestamp,
  baseline: z.object({ approvalFingerprint: fingerprint.optional(), projectData: z.object({
    fields: z.array(z.object({ id: text, value: z.string() })),
  }) }),
  review: z.object({
    ranking: z.array(z.object({ id: text })),
    decision: z.discriminatedUnion("status", [evaluated, z.object({ status: z.literal("unavailable") })]).optional(),
  }),
  approval: z.object({ candidateId: text, reviewer: text, approvedAt: timestamp, scope: scope.optional() }).optional(),
});

const heldOutAcceptance = z.strictObject({
  runId: z.uuid(), runFingerprint: fingerprint, candidateId: text,
  accepted: z.boolean(), observedAt: timestamp, sourceRef: text, verifiedBy: text, heldOut: z.literal(true),
});

type Run = z.infer<typeof runRecord>;
type Acceptance = z.infer<typeof heldOutAcceptance>;
type EvaluatedRun = Run & { review: Run["review"] & { decision: z.infer<typeof evaluated> } };

function readRun(value: unknown, index: number) {
  const parsed = runRecord.safeParse(value);
  if (!parsed.success) throw new Error(`第 ${index + 1} 份比选记录的结构无效。`);
  assertOfficePortfolioIntegrity(value as OfficePortfolioRun);
  const run = parsed.data;
  const candidateIds = new Set(run.review.ranking.map(row => row.id));
  if (run.approval && (!candidateIds.has(run.approval.candidateId) || run.revision < 2
    || Date.parse(run.approval.approvedAt) < Date.parse(run.createdAt))) {
    throw new Error(`第 ${index + 1} 份比选记录的工程师审定与比选版本不一致。`);
  }
  const decision = run.review.decision;
  if (decision?.status === "evaluated") {
    const { rows, choice } = decision.result;
    const evaluatedIds = new Set(rows.map(row => row.candidateId));
    if (rows.length !== evaluatedIds.size || rows.length !== decision.evaluatedCount
      || decision.evaluatedCount > decision.eligibleCount || decision.eligibleCount > candidateIds.size
      || !evaluatedIds.has(choice) || rows.some(row => !candidateIds.has(row.candidateId))
      || Math.abs(rows.reduce((sum, row) => sum + row.probability, 0) - 1) > 1e-5) {
      throw new Error(`第 ${index + 1} 份比选记录的候选或决策概率不一致。`);
    }
  }
  return run;
}

function latestRuns(records: readonly unknown[]) {
  const byVersion = new Map<string, string>();
  const byId = new Map<string, Run>();
  records.forEach((record, index) => {
    const run = readRun(record, index);
    const versionKey = `${run.id}:${run.revision}`;
    const previousFingerprint = byVersion.get(versionKey);
    if (previousFingerprint && previousFingerprint !== run.fingerprint) throw new Error("同一比选记录版本存在不同的指纹。");
    byVersion.set(versionKey, run.fingerprint);
    if (run.revision > (byId.get(run.id)?.revision ?? 0)) byId.set(run.id, run);
  });
  return byId;
}

function validatedOutcomes(input: unknown, runs: Map<string, Run>) {
  const parsed = z.array(heldOutAcceptance).safeParse(input);
  if (!parsed.success) throw new Error("接受结果必须是带来源、核验人和时间的独立留出样本数组。");
  const outcomes = new Map<string, Acceptance>();
  for (const outcome of parsed.data) {
    const run = runs.get(outcome.runId);
    const decision = run?.review.decision;
    if (!run || run.fingerprint !== outcome.runFingerprint || decision?.status !== "evaluated"
      || decision.result.choice !== outcome.candidateId
      || Date.parse(outcome.observedAt) <= Date.parse(run.approval?.approvedAt ?? run.createdAt)) {
      throw new Error("接受结果须引用本次输入的最新决策版本及推荐方案，并记录其后观测到的结果。");
    }
    if (outcomes.has(outcome.runId)) throw new Error("同一比选记录只能有一个独立接受结果。");
    outcomes.set(outcome.runId, outcome);
  }
  return outcomes;
}

function projectCoverage(runs: readonly Run[]) {
  const names = new Set<string>();
  let unidentifiedRuns = 0;
  for (const run of runs) {
    const name = run.baseline.approvalFingerprint && run.baseline.projectData.fields.find(field => field.id === "projectName")?.value;
    const key = name?.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
    if (key) names.add(key);
    else unidentifiedRuns++;
  }
  return { distinctSignedProjectNames: names.size, unidentifiedRuns };
}

function rate(numerator: number, denominator: number) {
  return denominator ? numerator / denominator : null;
}

const confidenceBins = ["[0.0, 0.2)", "[0.2, 0.4)", "[0.4, 0.6)", "[0.6, 0.8)", "[0.8, 1.0]"];
type CalibrationSample = { predicted: number; observed: boolean };

function calibrationDiagnostics(samples: readonly CalibrationSample[]) {
  const totals = confidenceBins.map(range => ({ range, count: 0, predicted: 0, observed: 0 }));
  for (const { predicted, observed } of samples) {
    const bin = totals[Math.min(totals.length - 1, Math.floor(predicted * totals.length))]!;
    bin.count++;
    bin.predicted += predicted;
    bin.observed += Number(observed);
  }
  return {
    samples: samples.length,
    ece: rate(totals.reduce((sum, bin) => sum + Math.abs(bin.predicted - bin.observed), 0), samples.length),
    bins: totals.map(bin => ({ range: bin.range, count: bin.count,
      meanPredicted: rate(bin.predicted, bin.count), observedRate: rate(bin.observed, bin.count) })),
  };
}

function summarizeGroup(runs: readonly EvaluatedRun[], outcomes: Map<string, Acceptance>) {
  const { scope, result: { backend, model, policyVersion } } = runs[0]!.review.decision;
  const approvedRuns: EvaluatedRun[] = [];
  const acceptanceRuns: EvaluatedRun[] = [];
  const choiceCalibration: CalibrationSample[] = [], acceptanceCalibration: CalibrationSample[] = [];
  let scopeMismatch = 0, outsideShortlist = 0, correct = 0, singleCandidateApprovals = 0;
  let choiceBrierSum = 0, accepted = 0, acceptanceBrierSum = 0;
  let eligibleCandidates = 0, evaluatedCandidates = 0, truncatedRuns = 0, fallbackRuns = 0;
  for (const run of runs) {
    const decision = run.review.decision;
    const { choice, rows, acceptanceProbability } = decision.result;
    eligibleCandidates += decision.eligibleCount;
    evaluatedCandidates += decision.evaluatedCount;
    if (decision.eligibleCount > decision.evaluatedCount) truncatedRuns++;
    if (decision.fallback) fallbackRuns++;

    const approval = run.approval;
    if (approval && run.baseline.approvalFingerprint) {
      if ((approval.scope ?? "technical") !== scope) scopeMismatch++;
      else {
        approvedRuns.push(run);
        if (rows.length === 1) singleCandidateApprovals++;
        const agrees = choice === approval.candidateId;
        if (agrees) correct++;
        if (!rows.some(row => row.candidateId === approval.candidateId)) outsideShortlist++;
        else if (rows.length > 1) {
          choiceCalibration.push({ predicted: rows.find(row => row.candidateId === choice)!.probability, observed: agrees });
          choiceBrierSum += rows.reduce((sum, row) => sum + (row.probability - Number(row.candidateId === approval.candidateId)) ** 2, 0);
        }
      }
    }

    const outcome = outcomes.get(run.id);
    if (outcome) {
      acceptanceRuns.push(run);
      acceptanceCalibration.push({ predicted: acceptanceProbability, observed: outcome.accepted });
      accepted += Number(outcome.accepted);
      acceptanceBrierSum += (acceptanceProbability - Number(outcome.accepted)) ** 2;
    }
  }

  const covered = approvedRuns.length - outsideShortlist;
  return {
    scope, backend, model, policyVersion, runs: runs.length, projects: projectCoverage(runs), fallbackRuns,
    shortlist: { eligibleCandidates, evaluatedCandidates, truncatedRuns },
    engineerChoice: {
      approved: approvedRuns.length, projects: projectCoverage(approvedRuns), scopeMismatch, outsideShortlist,
      singleCandidateApprovals, shortlistCoverage: rate(covered, approvedRuns.length), correct,
      top1: rate(correct, approvedRuns.length), top1WithinShortlist: rate(correct, covered),
      brierSamples: choiceCalibration.length, brier: rate(choiceBrierSum, choiceCalibration.length),
      calibration: calibrationDiagnostics(choiceCalibration),
    },
    acceptance: {
      heldOut: acceptanceRuns.length, projects: projectCoverage(acceptanceRuns),
      accepted, rejected: acceptanceRuns.length - accepted,
      brier: rate(acceptanceBrierSum, acceptanceRuns.length), calibration: calibrationDiagnostics(acceptanceCalibration),
    },
  };
}

/** Evaluation only. No model fitting or change to the production recommendation gate. */
export function evaluateOfficeDecisions(records: readonly unknown[], acceptanceOutcomes: unknown = []) {
  const runs = latestRuns(records);
  const outcomes = validatedOutcomes(acceptanceOutcomes, runs);
  const groups = new Map<string, EvaluatedRun[]>();
  let unavailable = 0, withoutDecision = 0;
  for (const run of runs.values()) {
    const decision = run.review.decision;
    if (!decision) { withoutDecision++; continue; }
    if (decision.status === "unavailable") { unavailable++; continue; }
    const { backend, model, policyVersion } = decision.result;
    const key = JSON.stringify([decision.scope, backend, model, policyVersion]);
    const group = groups.get(key) ?? [];
    group.push({ ...run, review: { ...run.review, decision } });
    groups.set(key, group);
  }
  return {
    schemaVersion: 1, purpose: "evaluation_only",
    coverage: { inputRecords: records.length, uniqueRuns: runs.size, withoutDecision, unavailable,
      projects: projectCoverage([...runs.values()]), heldOutAcceptanceOutcomes: outcomes.size },
    groups: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => summarizeGroup(group, outcomes)),
  };
}
