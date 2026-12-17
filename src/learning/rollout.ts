import { z } from "zod";
import type { Observation } from "./strategies.js";

// Versions are executable, closed retrieval policies. Never load prompts or code from the archive.
export const historyVersions = ["history-v1", "recent-v2"] as const;
export const historyVersion = z.enum(historyVersions);
export type HistoryVersion = z.infer<typeof historyVersion>;
export const windowSize = 10;
export const warmup = 20;
const count = z.number().int().nonnegative();
const rate = z.number().min(0).max(1);
const metrics = z.strictObject({
  success: rate, quality: rate, tokens: z.number().nonnegative().nullable(), duration: z.number().nonnegative().nullable(),
});
const error = z.strictObject({ success: rate, quality: rate });
const assessment = z.strictObject({
  samples: count, at: count.max(8_640_000_000_000_000), baseline: error, candidate: error, observed: metrics,
});
const change = assessment.extend({
  revision: count, from: historyVersion, to: historyVersion,
  reason: z.enum(["validated", "prediction", "outcomes", "resources"]),
});
export const releaseSchema = z.strictObject({
  active: historyVersion, revision: count, wins: z.number().int().min(0).max(1),
  cooldown: z.number().int().min(0).max(2), reference: metrics.optional(),
  latest: assessment.optional(), changes: z.array(change).max(8),
}).refine(s => (s.active === "recent-v2") === !!s.reference &&
  (s.changes.at(-1)?.revision ?? 0) === s.revision && (s.changes.at(-1)?.to ?? "history-v1") === s.active);
export type Release = z.infer<typeof releaseSchema>;
type Metrics = z.infer<typeof metrics>;
type Outcome = Omit<Observation, "strategy"> & { time: number };

export function initialRelease(): Release {
  return { active: "history-v1", revision: 0, wins: 0, cooldown: 0, changes: [] };
}

export function effectiveVersion(state: Release): HistoryVersion {
  return process.env.CCAGENT_LEARNING_AUTO === "0" ? "history-v1" : state.active;
}

export function selectHistory<T>(rows: readonly T[], strategy: HistoryVersion) {
  return strategy === "recent-v2" ? rows.slice(-windowSize) : rows;
}

function outcomes(rows: readonly Outcome[]): Metrics {
  function average(key: "durationMs" | "tokens") {
    return rows.every(row => row[key] !== undefined) ? rows.reduce((s, row) => s + row[key]!, 0) / rows.length : null;
  }
  return { success: rows.filter(row => row.success).length / rows.length,
    quality: rows.filter(row => row.quality).length / rows.length,
    tokens: average("tokens"), duration: average("durationMs") };
}

/** Binary Brier loss for a frozen prediction against the same unseen batch in both arms. */
function loss(predicted: Pick<Metrics, "success" | "quality">, observed: Metrics) {
  const brier = (p: number, frequency: number) => frequency * (1 - p) ** 2 + (1 - frequency) * p ** 2;
  return { success: brier(predicted.success, observed.success), quality: brier(predicted.quality, observed.quality) };
}

function transition(state: Release, evaluation: z.infer<typeof assessment>): Release {
  const { baseline, candidate, observed } = evaluation;
  const successGain = baseline.success - candidate.success;
  const qualityGain = baseline.quality - candidate.quality;
  const next: Release = { ...state, latest: evaluation };
  function switchTo(to: HistoryVersion, reason: Release["changes"][number]["reason"]): Release {
    const revision = state.revision + 1;
    const event = { ...evaluation, revision, from: state.active, to, reason };
    return { ...next, active: to, revision, wins: 0, cooldown: to === "history-v1" ? 2 : 0,
      reference: to === "recent-v2" ? observed : undefined, changes: [...state.changes, event].slice(-8) };
  }
  if (state.active === "history-v1") {
    if (state.cooldown) return { ...next, cooldown: state.cooldown - 1, wins: 0 };
    const win = successGain >= 0 && qualityGain >= 0 && (successGain + qualityGain) / 2 >= 0.02;
    if (win && state.wins === 1) return switchTo("recent-v2", "validated");
    return { ...next, wins: win ? 1 : 0 };
  }
  const reference = state.reference!;
  if (reference.success - observed.success >= 0.2 - 1e-10 || reference.quality - observed.quality >= 0.2 - 1e-10) {
    return switchTo("history-v1", "outcomes");
  }
  if (successGain <= -0.05 || qualityGain <= -0.05) return switchTo("history-v1", "prediction");
  const overBudget = (current: number | null, prior: number | null) =>
    current !== null && prior !== null && prior > 0 && current > prior * 1.5;
  if (overBudget(observed.tokens, reference.tokens) || overBudget(observed.duration, reference.duration)) {
    return switchTo("history-v1", "resources");
  }
  return next;
}

export function assessBatch(state: Release, prior: readonly Outcome[], batch: readonly Outcome[]) {
  if (prior.length < warmup || batch.length < windowSize) return state;
  const observed = outcomes(batch);
  return transition(state, { at: batch.at(-1)!.time, samples: batch.length, observed,
    baseline: loss(outcomes(prior), observed), candidate: loss(outcomes(selectHistory(prior, "recent-v2")), observed) });
}

/** Rebuild a timeline from a verified ledger in linear time. Equal timestamps never straddle a split. */
export function replayReleases(rows: readonly Outcome[]) {
  let state = initialRelease();
  let offset = 0, successes = 0, clean = 0;
  while (offset < rows.length) {
    let end = offset + (offset ? windowSize : warmup);
    if (end > rows.length) break;
    while (end < rows.length && rows[end].time === rows[end - 1].time) end++;
    const batch = rows.slice(offset, end);
    if (offset) {
      const observed = outcomes(batch);
      state = transition(state, { at: batch.at(-1)!.time, samples: batch.length, observed,
        baseline: loss({ success: successes / offset, quality: clean / offset }, observed),
        candidate: loss(outcomes(rows.slice(offset - windowSize, offset)), observed) });
    }
    for (const row of batch) {
      successes += Number(row.success);
      clean += Number(row.quality);
    }
    offset = end;
  }
  return { state, pending: rows.length - offset };
}
