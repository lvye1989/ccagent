import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { replayReleases, selectHistory } from "../learning/rollout.js";
import baseline from "./office-rsi-baseline.v1.json" with { type: "json" };
import { rsiDigest } from "./office-rsi-journal.js";

// P1 baseline changes require a code review. Neither the workspace nor the caller can supply a reference.
const pinned = "5c8fd84e8c13b9e52c0819af97286f5a1e912fba1f2b41ed3d8cbd64216627fb";
const suites = ["extraction", "routing", "calibration", "reports"] as const;
const failure = z.enum([...suites, "baseline", "retrieval", "evaluation"]);
export const gateSchema = z.strictObject({
  baseline: z.string().regex(/^[a-f0-9]{64}$/u),
  failures: z.array(failure).max(failure.options.length),
});
export type RegressionGate = z.infer<typeof gateSchema>;

// P1 covers calibration and invariant behavior. Also exercise both closed retrieval
// versions on the same unseen observations and a subsequent reversal.
function checkRetrieval() {
  const rows = Array.from({ length: 50 }, (_, time) => ({
    time, success: time >= 10 && time < 40, quality: time >= 10 && time < 40,
  }));
  const prior = rows.slice(0, 40);
  const promoted = replayReleases(prior).state;
  const reverted = replayReleases(rows).state;
  return replayReleases(prior.slice(0, 39)).state.active === "history-v1" &&
    promoted.active === "recent-v2" && promoted.revision === 1 &&
    isDeepStrictEqual(selectHistory(prior, promoted.active), prior.slice(30)) &&
    reverted.active === "history-v1" && reverted.revision === 2 &&
    reverted.changes.at(-1)?.reason === "outcomes" &&
    isDeepStrictEqual(selectHistory(rows, reverted.active), rows);
}

export async function runRegression(
  evaluate = async () => (await import("./office-rsi-eval.js")).evaluateRsi(),
): Promise<RegressionGate> {
  const gate: RegressionGate = { baseline: pinned, failures: [] };
  try {
    if (rsiDigest(baseline) !== pinned) gate.failures.push("baseline");
    const report = await evaluate();
    for (const suite of suites) {
      if (!isDeepStrictEqual(report[suite], baseline[suite])) gate.failures.push(suite);
    }
    if (!gate.failures.length && !isDeepStrictEqual(report, baseline)) gate.failures.push("evaluation");
    if (!checkRetrieval()) gate.failures.push("retrieval");
  } catch {
    gate.failures.push("evaluation");
  }
  return gate;
}
