import assert from "node:assert/strict";
import test from "node:test";
import {
  createRuleDecisionBackend,
  createJevDecisionBackend,
  decideScheme,
  reviewSchemeCandidates,
  type DecisionBackend,
  type SchemeCandidate,
} from "./decision-layer.js";
import type { JevDecisionResponse } from "../services/jev/openRouterJev.js";

function candidates(): SchemeCandidate[] {
  return reviewSchemeCandidates([
    { id: "lighting-pv130", name: "照明+光伏130kW", investment: 590_000, npvYuan: 1_219_303, paybackYears: 3.67, annualKwhSaved: 200_654, co2ReductionT: 116.6, riskLevel: 0.3 },
    { id: "pv60", name: "光伏60kW", investment: 228_000, npvYuan: 454_607, paybackYears: 4.27, annualKwhSaved: 68_200, co2ReductionT: 39.6, riskLevel: 0.3 },
    { id: "lighting-only", name: "照明单项", investment: 96_000, npvYuan: 234_321, paybackYears: 2.14, annualKwhSaved: 52_800, co2ReductionT: 30.7, riskLevel: 0.2 },
  ]);
}

test("rule backend chooses the high-NPV scheme and never auto-recommends uncalibrated", async () => {
  const result = await decideScheme(candidates(), { carbonWeight: 0.9, riskAversion: 0.6 });
  assert.equal(result.choice, "lighting-pv130");
  assert.equal(result.backend, "rule");
  assert.equal(result.calibrated, false);
  assert.equal(result.gate.autoRecommend, false);
  assert.ok(result.gate.reasons.some(reason => reason.includes("未")));
  assert.equal(result.rows[0]?.candidateId, "lighting-pv130");
  const probabilitySum = result.rows.reduce((total, row) => total + row.probability, 0);
  assert.ok(Math.abs(probabilitySum - 1) < 1e-6);
});

test("choosing a provider alone cannot mark energy decisions as calibrated", () => {
  assert.equal(createJevDecisionBackend({ apiKey: "" }).calibrated, false);
});

test("calibrated backend passing all gates auto-recommends", async () => {
  const backend: DecisionBackend = {
    kind: "jev",
    calibrated: true,
    async decide(): Promise<JevDecisionResponse> {
      return {
        model: "test-jev",
        answers: {
          best_scheme: { type: "choice", choice: "lighting-pv130", probabilities: { "lighting-pv130": 0.9, pv60: 0.07, "lighting-only": 0.03 }, confidence: 0.9 },
          "accepts_lighting-pv130": { type: "noul", noul: 0.82, confidence: 0.9 },
          accepts_pv60: { type: "noul", noul: 0.12, confidence: 0.9 },
          "score_lighting-pv130": { type: "score", score: 8.7 },
          score_pv60: { type: "score", score: 5.1 },
          "score_lighting-only": { type: "score", score: 6.4 },
        },
      };
    },
  };
  const result = await decideScheme(candidates(), undefined, backend);
  assert.equal(result.choice, "lighting-pv130");
  assert.equal(result.model, "test-jev");
  assert.equal(result.gate.autoRecommend, true);
  assert.equal(result.acceptanceProbability, 0.82);
});

test("close candidates escalate to human review", async () => {
  const backend: DecisionBackend = {
    kind: "jev",
    calibrated: true,
    async decide(): Promise<JevDecisionResponse> {
      return {
        model: "test-jev",
        answers: {
          best_scheme: { type: "choice", choice: "pv60", probabilities: { "lighting-pv130": 0.49, pv60: 0.51, "lighting-only": 0.0 }, confidence: 0.51 },
          accepts_pv60: { type: "noul", noul: 0.55, confidence: 0.51 },
        },
      };
    },
  };
  const result = await decideScheme(candidates(), undefined, backend);
  assert.equal(result.gate.autoRecommend, false);
  assert.ok(result.gate.reasons.length >= 2);
});

test("missing risk and payback are surfaced as reasons, not silently assumed", async () => {
  const sparse = reviewSchemeCandidates([
    { id: "a", name: "方案甲", investment: 100, npvYuan: 50, paybackYears: null },
    { id: "b", name: "方案乙", investment: 200, npvYuan: 80, paybackYears: 3, riskLevel: 0.4 },
  ]);
  const result = await decideScheme(sparse, undefined, createRuleDecisionBackend());
  const rowA = result.rows.find(row => row.candidateId === "a");
  assert.ok(rowA?.reasons.some(reason => reason.includes("缺省")));
  assert.ok(rowA?.reasons.some(reason => reason.includes("回收期未知")));
});

test("invalid backend output is rejected", async () => {
  const backend: DecisionBackend = {
    kind: "jev",
    calibrated: true,
    async decide(): Promise<JevDecisionResponse> {
      return { model: "broken", answers: {} };
    },
  };
  await assert.rejects(decideScheme(candidates(), undefined, backend), /有效的方案选择/);
});

test("incomplete or contradictory Choice probabilities cannot pass the decision gate", async () => {
  const invalidDistributions: Record<string, number>[] = [
    { "lighting-pv130": 1 },
    { "lighting-pv130": 0.1, pv60: 0.9, "lighting-only": 0 },
  ];
  for (const probabilities of invalidDistributions) {
    const backend: DecisionBackend = {
      kind: "jev", calibrated: true,
      async decide() {
        return { model: "test-jev", answers: {
          best_scheme: { type: "choice", choice: "lighting-pv130", probabilities },
          "accepts_lighting-pv130": { type: "noul", noul: 1 },
        } };
      },
    };
    await assert.rejects(decideScheme(candidates(), undefined, backend), /候选选择/);
  }
});
