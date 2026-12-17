import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDecisionCalibration, type DecisionCalibrationSample } from "./office-decision-calibration.js";

test("energy recall replays version changes in observation order, without the current project or duplicate votes", () => {
  const key = { scope: "financial", backend: "jev", model: "model", policyVersion: "v1" } as const;
  const rows: DecisionCalibrationSample[] = Array.from({ length: 50 }, (_, i) => ({
    ...key, id: String(i), project: "case-" + i, observedAt: new Date(1000 * i).toISOString(),
    choiceProbability: 0.8, acceptanceProbability: 0.6,
    customerAccepted: i >= 10 && i < 40, engineerAgreed: i >= 10 && i < 40,
  }));
  const accepted = rows.slice(0, 40);
  const promoted = buildDecisionCalibration([...accepted.reverse(), ...accepted]);
  assert.equal(promoted.groups[0].retrieval.active, "recent-v2");
  assert.deepEqual(promoted.recall(key, "new"), {
    projects: 10, accepted: 10, agreed: 10, retrieval: "recent-v2", revision: 1, available: 40,
  });
  assert.equal(promoted.recall(key, "case-39")?.retrieval, "history-v1");
  assert.equal(promoted.score(key, 0.8, 0.6), undefined);
  const restored = buildDecisionCalibration(rows);
  assert.deepEqual(restored.groups[0].retrieval.changes.map(row => row.reason), ["validated", "outcomes"]);
  assert.equal(restored.recall(key, "new")?.projects, 50);
  assert.equal(restored.recall(key, "new")?.revision, 2);
  assert.equal(restored.recall(key, "case-49")?.retrieval, "recent-v2");
  assert.doesNotMatch(JSON.stringify(restored.groups), /case-/);
});

test("policy history excludes the current project and compares only verified peer cohorts without opening the gate", () => {
  const key = { scope: "technical", backend: "rule", model: "fixture", policyVersion: "v2" } as const;
  const rows: DecisionCalibrationSample[] = Array.from({ length: 12 }, (_, i) => ({
    ...key, id: String(i), project: "project-" + i, observedAt: new Date(1000 * i).toISOString(),
    policyVersion: i < 6 ? "v1" : "v2", choiceProbability: 0.9, acceptanceProbability: 0.8,
    customerAccepted: i >= 7, engineerAgreed: i % 2 === 0,
  }));
  const calibration = buildDecisionCalibration([...rows, ...rows, { ...rows[6], model: "other" }]);
  assert.deepEqual(calibration.recall(key, "project-6"), { projects: 5, accepted: 5, agreed: 2,
    retrieval: "history-v1", revision: 0, available: 5 });
  assert.equal(calibration.recall({ ...key, scope: "financial" }, "project-6"), undefined);
  assert.equal(calibration.recall({ ...key, model: "other" }, "project-6"), undefined);
  assert.equal(calibration.score(key, 0.9, 0.8), undefined);
  const summary = calibration.groups.find(group => group.experience?.strategy === "v2" && group.projects === 6)!;
  assert.equal(summary.experience!.comparison?.successDelta, 5 / 6);
  assert.equal(summary.experience!.comparison?.qualityDelta, 0);
  assert.equal(summary.experience!.meanTokens, null);
  assert.equal(summary.status, "insufficient_projects");
  assert.doesNotMatch(JSON.stringify(calibration.groups), /project-/);
});
