/** Callers supply comparable, deduplicated observations in chronological order.
 * Success and the independent quality check are defined by each domain. */
export type Observation = {
  strategy: string;
  success: boolean;
  quality: boolean;
  tokens?: number;
  durationMs?: number;
};

export const minimumObservations = 5;

function summarize(strategy: string, rows: readonly Observation[]) {
  const samples = rows.length;
  const mean = (key: "durationMs" | "tokens") => rows.every(row => row[key] !== undefined)
    ? rows.reduce((sum, row) => sum + row[key]!, 0) / samples : null;
  return {
    strategy, samples,
    successRate: rows.filter(row => row.success).length / samples,
    qualityRate: rows.filter(row => row.quality).length / samples,
    meanTokens: mean("tokens"), meanDurationMs: mean("durationMs"),
  };
}

type Summary = ReturnType<typeof summarize>;

function compare(baseline: Summary, candidate: Summary) {
  if (baseline.samples < minimumObservations || candidate.samples < minimumObservations) return null;
  const difference = (a: number | null, b: number | null) => a === null || b === null ? null : a - b;
  return {
    baseline: baseline.strategy, baselineSamples: baseline.samples,
    successDelta: candidate.successRate - baseline.successRate,
    qualityDelta: candidate.qualityRate - baseline.qualityRate,
    tokensDelta: difference(candidate.meanTokens, baseline.meanTokens),
    durationDeltaMs: difference(candidate.meanDurationMs, baseline.meanDurationMs),
  };
}

/** The earliest sufficiently observed strategy is a descriptive baseline, never a promotion decision. */
export function evaluateStrategies(rows: readonly Observation[]) {
  const buckets = new Map<string, Observation[]>();
  for (const row of rows) {
    const bucket = buckets.get(row.strategy) ?? [];
    bucket.push(row);
    buckets.set(row.strategy, bucket);
  }
  const summaries = [...buckets].map(([strategy, group]) => summarize(strategy, group));
  const baseline = summaries.find(item => item.samples >= minimumObservations);
  return summaries.map(item => ({
    ...item, comparison: baseline && item !== baseline ? compare(baseline, item) : null,
  }));
}

export type StrategyReview = ReturnType<typeof evaluateStrategies>[number];

/** Keep sparse histories visible to reviewers but out of task guidance. */
export function recallStrategies(reviews: readonly StrategyReview[], limit = 2) {
  return reviews.filter(row => row.samples >= minimumObservations)
    .sort((a, b) => b.samples - a.samples || b.qualityRate - a.qualityRate)
    .slice(0, limit);
}
