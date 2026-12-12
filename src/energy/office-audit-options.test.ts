import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuditEvidence } from "./office-audit-extraction.js";
import { auditStudyInput } from "./office-audit-options.js";
import { evaluateStudy } from "./office-study-evaluation.js";

function example(): AuditEvidence {
  return {
    projectName: "河南办公区", year: 2025, electricityKwh: 136451, waterM3: 4025, electricityPrice: 0.6818,
    electricityCost: 93028.11, waterPrice: 5.5, waterCost: 22137, gridKgPerKwh: 0.5897,
    bills: [], annual: [], operatingHistory: [], issues: [], diagnostics: [], missing: [],
    sources: ["baseline","bills","balance","carbon","ac","lighting","transformer","office","platform"]
      .map((id, i) => ({ id, title: "来源 " + id, pages: [1 + i] })),
    acKwh: 95271, acCount: 144, acSavingPct: [18,30],
    acUnits: [
      { name: "挂机", model: "A", count: 110, coolingKw: 0.82, voltageV: 380, page: 1 },
      { name: "柜机", model: "B", count: 34, coolingKw: 1.64, voltageV: 380, page: 1 },
    ],
    lightingKwh: 13704, lighting: { count: 630, beforeW: 60, afterW: 36, totalW: 86400, savingPct: 40 },
    lamps: [
      { name: "0.6m*0.6m 平板灯", count: 62, watts: 60, page: 1 },
      { name: "1.2mLED灯管", count: 1136, watts: 30, page: 1 },
      { name: "0.6m*0.3m 平板灯", count: 33, watts: 30, page: 1 },
      { name: "吸顶灯", count: 60, watts: 75, page: 1 },
      { name: "吸顶灯", count: 122, watts: 24, page: 1 },
    ],
    transformer: { oldModel: "S9-100", newModel: "S20-100", beforeIdleW: 290, afterIdleW: 135,
      beforeLoadW: 1500, afterLoadW: 1265, loadPct: 70, savingKwh: 2397 }, lossKwh: 721,
    officeKwh: 21501, officeDevices: [], officeSavingPct: [12,15], platformPowerPct: 10, platformWaterPct: 8,
  };
}

test("audit scenarios use independent lighting groups, conservative AC savings and sourced item prices", () => {
  const input = auditStudyInput(example());
  const { tiers, constraints } = input.portfolio;
  assert.deepEqual(tiers.map(t => [t.id, t.investment]), [
    ["ac-control", 77780], ["lighting-panel", 11160], ["lighting-tube", 27264],
  ]);
  assert.equal(constraints.budget, 116204);
  assert.equal(input.reference, undefined);
  const expected = [95271 * .18, 13704 * (62 * 24 / 46218), 13704 * (1136 * 12 / 46218)];
  for (const [i,t] of tiers.entries()) {
    const claim = t.benefits![0];
    assert.ok(Math.abs(claim.annualElectricitySavingKwh! - expected[i]) < 1e-7);
    assert.ok(Math.abs(claim.annualRevenue - expected[i] * .6818) < 1e-7);
    assert.ok(Math.abs(claim.annualCarbonReductionTons - expected[i] * .5897 / 1000) < 1e-7);
    const price = input.financialReview.costs.find(c => c.tierId === t.id)!.sourceId;
    assert.ok(t.sourceIds?.includes(price));
    const ref = input.sources.find(s => s.id === price)!;
    assert.equal(ref.kind, "estimate");
    assert.match(ref.title, /https:\/\//);
  }
  const notes = input.notes.join("\n");
  for (const check of [/380 V.*220 V/, /86400 W.*37800 W/, /2366.514.*2397.*721/, /2580.12.*3225.15/, /13645.1.*322 m³/, /拆装费/]) {
    assert.match(notes, check);
  }
});

test("all audit combinations use the same ten annual gross savings and no unverified added benefits", async () => {
  const result = await evaluateStudy(auditStudyInput(example()));
  assert.equal(result.combinations, 7);
  assert.equal(result.candidates.length, 7, JSON.stringify(result.exclusions));
  for (const { metrics: m, financialReview: f } of result.candidates) {
    assert.equal(m.annualWaterSavingM3, 0);
    assert.deepEqual(f.projectFlows, f.equityFlows);
    assert.equal(f.projectFlows.length, 11);
    assert.equal(f.projectFlows[0], -m.investment);
    assert.ok(f.projectFlows.slice(1).every(n => Math.abs(n - m.annualGrossBenefit) < .00001));
    const npv = m.annualGrossBenefit * (1 - 1.035 ** -10) / .035 - m.investment;
    assert.ok(Math.abs(f.projectNpv - npv) < .005);
    assert.ok(Math.abs(f.equityNpv - npv) < .005);
  }
  const winner = (code: string) => result.candidates.find(c => c.id === result.objectives.find(g => g.code === code)?.candidateId)!;
  for (const goal of ["npv","equity_npv","project_irr","equity_irr","fast_payback","discounted_payback","balanced"]) {
    assert.deepEqual(winner(goal).metrics.tierIds, ["ac-control"]);
  }
  assert.deepEqual(winner("economy").metrics.tierIds, ["lighting-panel"]);
  assert.ok(winner("economy").financialReview.projectNpv < 0);
  assert.equal(winner("economy").financialReview.staticPayback, null);
  assert.equal(winner("carbon").metrics.tierIds.length, 3);
});

test("missing measures, conflicting scope or absent emissions evidence cannot borrow assumptions from another audit", async () => {
  const data = example();
  data.acCount = 133;
  data.projectName = "异地测试项目";
  data.gridKgPerKwh = 0.45;
  const lamps = auditStudyInput(data);
  assert.ok(!lamps.sources.some(s => ["grid-reference","rain-reference","pv-cost","pv-yield"].includes(s.id)));
  assert.deepEqual(lamps.portfolio.tiers.map(t => t.id), ["lighting-panel","lighting-tube"]);
  data.lamps[1].count--;
  const incomplete = await evaluateStudy(auditStudyInput(data));
  assert.equal(incomplete.candidates.length, 0);
  assert.ok(incomplete.objectives.every(o => !o.candidateId));
  const missing = await evaluateStudy(auditStudyInput({ ...example(), gridKgPerKwh: undefined }));
  assert.equal(missing.combinations, 0);
  const unlinked = auditStudyInput({ ...example(), sources: example().sources.filter(s => s.id !== "lighting") });
  assert.deepEqual(unlinked.portfolio.tiers.map(t => t.id), ["ac-control"]);
});
