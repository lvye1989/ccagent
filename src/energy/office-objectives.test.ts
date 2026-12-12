import assert from "node:assert/strict";
import { test } from "node:test";
import { enumeratePortfolioCandidates } from "./portfolio.js";
import { evaluateObjectives, type ObjectiveEntry } from "./office-objectives.js";

test("all nine goals use exact unrounded values, excluding blocked, missing IRR and unrecovered options", async () => {
  const { candidates } = await enumeratePortfolioCandidates({ finance: { analysisYears: 10, discountRatePct: 4 },
    constraints: { budget: 1000 }, tiers: [1,2,3].map(n => ({ id: "L" + n, measureId: "lighting", investment: n * 100,
      annualOperatingCost: 0, sourceIds: ["audit"], benefits: [{ driver: "electricity", annualRevenue: 50, annualCarbonReductionTons: n }] })) });
  const entries: ObjectiveEntry[] = candidates.map((metrics, i) => ({ id: "C" + i, metrics, risk: [],
    financialReview: { status: "verified", totalInvestment: metrics.investment, projectNpv: [320,320.0001,300][i], equityNpv: 40 - i,
      projectIrr: [null,7,8][i], equityIrr: [4,6,3][i], staticPayback: [2,3,4][i], discountedPayback: [null,5,4.5][i],
      sourceIds: [], modelInputs: {}, assumptions: [], projectFlows: [], equityFlows: [] } }));
  assert.deepEqual(evaluateObjectives(entries, { carbon: 100 }).map(e => e.candidateId),
    ["C1","C0","C2","C1","C0","C2","C0","C2","C2"]);
  entries[2].risk.push({ level: "blocking", tierId: "L3" });
  assert.equal(evaluateObjectives(entries)[7].candidateId, "C1");
  assert.equal(evaluateObjectives(entries.slice(0,1))[2].candidateId, null);
  assert.equal(evaluateObjectives(entries.slice(0,1))[5].comparable, 0);
  assert.equal(evaluateObjectives(entries, { risk: 100 })[8].candidateId, null);
});
