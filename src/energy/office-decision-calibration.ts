import { createHash } from "node:crypto";
import { evaluateStrategies, recallStrategies, type StrategyReview } from "../learning/strategies.js";
import { effectiveVersion, replayReleases, selectHistory } from "../learning/rollout.js";

export type ProbabilitySample = { predicted: number; observed: boolean };
export type DecisionCalibrationSample = {
  id: string;
  project: string;
  observedAt: string;
  scope: "technical" | "financial";
  backend: "rule" | "jev";
  model: string;
  policyVersion: string;
  choiceProbability: number;
  engineerAgreed: boolean;
  acceptanceProbability: number;
  customerAccepted: boolean;
};

export type DecisionCalibrationKey = Pick<DecisionCalibrationSample, "scope" | "backend" | "model" | "policyVersion">;
type CalibrationBin = { through: number; count: number; accepted: number };
const ranges = ["[0.0, 0.2)", "[0.2, 0.4)", "[0.4, 0.6)", "[0.6, 0.8)", "[0.8, 1.0]"];
const minimumTraining = 40;
const minimumHoldout = 20;
export const officeDecisionThresholds = { minConfidence: 0.8, minAcceptance: 0.5, minMargin: 0.05 } as const;

export function probabilityDiagnostics(samples: readonly ProbabilitySample[]) {
  let brier = 0;
  const totals = ranges.map(range => ({ range, count: 0, predicted: 0, observed: 0 }));
  for (const { predicted, observed } of samples) {
    brier += (predicted - Number(observed)) ** 2;
    const bin = totals[Math.min(totals.length - 1, Math.floor(predicted * totals.length))]!;
    bin.count++;
    bin.predicted += predicted;
    bin.observed += Number(observed);
  }
  return {
    brier: samples.length ? brier / samples.length : null,
    samples: samples.length,
    ece: samples.length ? totals.reduce((sum, bin) => sum + Math.abs(bin.predicted - bin.observed), 0) / samples.length : null,
    bins: totals.map(bin => ({ range: bin.range, count: bin.count,
      meanPredicted: bin.count ? bin.predicted / bin.count : null, observedRate: bin.count ? bin.observed / bin.count : null })),
  };
}

export function decisionCalibrationGroup({ scope, backend, model, policyVersion }: DecisionCalibrationKey) {
  return JSON.stringify([scope, backend, model, policyVersion]);
}

function fit(samples: ProbabilitySample[]): CalibrationBin[] {
  const unique = new Map<number, CalibrationBin>();
  for (const { predicted, observed } of samples) {
    const bin = unique.get(predicted) ?? { through: predicted, count: 0, accepted: 0 };
    bin.count++;
    bin.accepted += Number(observed);
    unique.set(predicted, bin);
  }
  const bins: CalibrationBin[] = [];
  for (const bin of [...unique.values()].sort((a, b) => a.through - b.through)) {
    bins.push(bin);
    // Pool adjacent violations, preserving monotonicity of calibrated confidence.
    while (bins.length > 1) {
      const right = bins.at(-1)!, left = bins.at(-2)!;
      if (left.accepted / left.count <= right.accepted / right.count) break;
      bins.splice(-2, 2, { through: right.through, count: left.count + right.count, accepted: left.accepted + right.accepted });
    }
  }
  return bins;
}

function calibrate(bins: readonly CalibrationBin[], probability: number) {
  let lower = 0, upper = bins.length - 1;
  while (lower < upper) {
    const pivot = Math.floor((lower + upper) / 2);
    if (probability <= bins[pivot]!.through) upper = pivot;
    else lower = pivot + 1;
  }
  const bin = bins[lower]!;
  return bin.accepted / bin.count;
}

function mixed(samples: readonly ProbabilitySample[]) {
  const positives = samples.filter(sample => sample.observed).length;
  return positives >= 3 && samples.length - positives >= 3;
}

function measurable(raw: ReturnType<typeof probabilityDiagnostics>, adjusted: ReturnType<typeof probabilityDiagnostics>) {
  return adjusted.brier !== null && raw.brier !== null && adjusted.brier <= Math.min(0.2, raw.brier)
    && adjusted.ece !== null && adjusted.ece <= 0.12;
}

function reviewPolicies(rows: DecisionCalibrationSample[]) {
  return evaluateStrategies(rows.map(row => ({
    strategy: row.policyVersion, success: row.customerAccepted, quality: row.engineerAgreed,
  })));
}

// Retrieval uses past customer and engineering outcomes only. It cannot change the decision gate.
function historyRelease(rows: DecisionCalibrationSample[]) {
  const { state, pending } = replayReleases(rows.map(row => ({
    success: row.customerAccepted, quality: row.engineerAgreed, time: Date.parse(row.observedAt),
  })));
  return { ...state, pending, effective: effectiveVersion(state) };
}

export function buildDecisionCalibration(records: readonly DecisionCalibrationSample[]) {
  const ordered = [...records].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt) || a.id.localeCompare(b.id));
  const groups = new Map<string, Map<string, DecisionCalibrationSample>>();
  for (const row of ordered) {
    const key = decisionCalibrationGroup(row);
    const projects = groups.get(key) ?? new Map<string, DecisionCalibrationSample>();
    if (!projects.has(row.project)) projects.set(row.project, row);
    groups.set(key, projects);
  }
  const byKey = new Map([...groups].map(([key, rows]) => [key, calibrateGroup([...rows.values()])]));
  // Derive reviews from the same verified, deduplicated records. Never duplicate the customer ledger.
  const families = new Map<string, DecisionCalibrationSample[]>();
  for (const rows of groups.values()) {
    const first = rows.values().next().value!;
    const family = JSON.stringify([first.scope, first.backend, first.model]);
    const peers = families.get(family) ?? [];
    peers.push(...rows.values());
    families.set(family, peers);
  }
  const reviews = new Map<string, StrategyReview>();
  for (const peers of families.values()) {
    for (const review of reviewPolicies(peers)) {
      reviews.set(decisionCalibrationGroup({ ...peers[0]!, policyVersion: review.strategy }), review);
    }
  }
  return {
    groups: [...byKey].map(([key, { report }]) => ({
      key, ...report, experience: reviews.get(key), retrieval: historyRelease([...groups.get(key)!.values()]),
    })),
    recall(key: DecisionCalibrationKey, currentProject: string, allowRecent = true) {
      const projects = groups.get(decisionCalibrationGroup(key));
      if (!projects || !currentProject) return;
      const other = [...projects.values()].filter(row => row.project !== currentProject);
      const [review] = recallStrategies(reviewPolicies(other));
      if (!review) return;
      // Exclude the current project before learning the version as well as before counting outcomes.
      const policy = historyRelease(other);
      const retrieval = allowRecent ? policy.effective : "history-v1";
      const history = selectHistory(other, retrieval);
      const accepted = history.filter(row => row.customerAccepted).length;
      const agreed = history.filter(row => row.engineerAgreed).length;
      return { projects: history.length, accepted, agreed, retrieval,
        revision: policy.revision, available: review.samples };
    },
    score: (key: DecisionCalibrationKey, choiceProbability: number, acceptanceProbability: number) =>
      byKey.get(decisionCalibrationGroup(key))?.score?.(choiceProbability, acceptanceProbability),
  };
}

function calibrateGroup(projects: DecisionCalibrationSample[]) {
  const holdoutSize = Math.max(minimumHoldout, Math.ceil(projects.length / 3));
  // Move the date boundary left to keep tied observation instants in one split.
  const boundary = projects.at(-holdoutSize)?.observedAt;
  const training = boundary ? projects.filter(row => Date.parse(row.observedAt) < Date.parse(boundary)) : [];
  const holdout = boundary ? projects.filter(row => Date.parse(row.observedAt) >= Date.parse(boundary)) : [];
  const counts = { projects: projects.length, trainingProjects: training.length, holdoutProjects: holdout.length };
  if (training.length < minimumTraining || holdout.length < minimumHoldout) {
    return { report: { ...counts, status: "insufficient_projects" as const } };
  }
  const choices = (rows: DecisionCalibrationSample[]) => rows.map(row => ({ predicted: row.choiceProbability, observed: row.engineerAgreed }));
  const acceptances = (rows: DecisionCalibrationSample[]) => rows.map(row => ({ predicted: row.acceptanceProbability, observed: row.customerAccepted }));
  const trainingChoices = choices(training), trainingAcceptance = acceptances(training);
  const holdoutChoices = choices(holdout), holdoutAcceptance = acceptances(holdout);
  if (![trainingChoices, trainingAcceptance, holdoutChoices, holdoutAcceptance].every(mixed)) {
    return { report: { ...counts, status: "insufficient_outcome_balance" as const } };
  }
  const choiceBins = fit(trainingChoices), acceptanceBins = fit(trainingAcceptance);
  const adjusted = holdout.map(row => ({
    confidence: calibrate(choiceBins, row.choiceProbability), acceptance: calibrate(acceptanceBins, row.acceptanceProbability),
    engineerAgreed: row.engineerAgreed, customerAccepted: row.customerAccepted,
  }));
  const choice = { raw: probabilityDiagnostics(holdoutChoices),
    calibrated: probabilityDiagnostics(adjusted.map(row => ({ predicted: row.confidence, observed: row.engineerAgreed }))) };
  const acceptance = { raw: probabilityDiagnostics(holdoutAcceptance),
    calibrated: probabilityDiagnostics(adjusted.map(row => ({ predicted: row.acceptance, observed: row.customerAccepted }))) };
  const { minConfidence, minAcceptance } = officeDecisionThresholds;
  const highConfidence = adjusted.filter(row => row.confidence >= minConfidence && row.acceptance >= minAcceptance);
  const successful = highConfidence.filter(row => row.engineerAgreed && row.customerAccepted).length;
  const passed = measurable(choice.raw, choice.calibrated) && measurable(acceptance.raw, acceptance.calibrated)
    && highConfidence.length >= 10 && successful / highConfidence.length >= 0.9;
  const report = { ...counts, status: passed ? "validated" as const : "holdout_failed" as const, choice, acceptance,
    highConfidence: { count: highConfidence.length, successful } };
  if (!passed) return { report };
  const minChoice = trainingChoices.reduce((minimum, row) => Math.min(minimum, row.predicted), 1);
  const minAcceptanceSupport = trainingAcceptance.reduce((minimum, row) => Math.min(minimum, row.predicted), 1);
  const version = createHash("sha256").update(JSON.stringify(["decision-calibration-v1", projects, choiceBins, acceptanceBins])).digest("hex");
  return { report: { ...report, version }, score: (choiceProbability: number, acceptanceProbability: number) => {
    // Confidence outside observed support remains a request for human judgment.
    if (choiceProbability < minChoice || choiceProbability > choiceBins.at(-1)!.through ||
        acceptanceProbability < minAcceptanceSupport || acceptanceProbability > acceptanceBins.at(-1)!.through) return;
    return { version, confidence: calibrate(choiceBins, choiceProbability), acceptanceProbability: calibrate(acceptanceBins, acceptanceProbability) };
  } };
}

export type OfficeDecisionCalibration = ReturnType<typeof buildDecisionCalibration>;
