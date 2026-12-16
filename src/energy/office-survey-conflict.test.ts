import assert from "node:assert/strict";
import test from "node:test";
import { adjudicateSurveyConflict, type VerifiedSurveyEvidence } from "./office-survey-conflict.js";

const scope = "办公楼总水表 W-01";
const record = (value: number, kind: VerifiedSurveyEvidence["kind"], sourceId: string, changes: Partial<VerifiedSurveyEvidence> = {}) => ({
  fieldId: "waterM3", value, evidence: { kind, sourceId, reference: "全年计量汇总 · 表一", scope,
    periodStart: "2025-01-01", periodEnd: "2025-12-31", unit: "m³", ...changes },
});

test("verified meter, audit, survey and estimate form the stated priority order", () => {
  const options = [record(100, "estimate", "estimate"), record(110, "survey", "survey"), record(104, "audit", "audit"),
    record(103, "meter", "meter", { scope: " 办公楼总水表　Ｗ-０１ ", unit: "立方米" })];
  for (let count = 2; count <= options.length; count++) {
    const decision = adjudicateSurveyConflict(options.slice(0, count));
    assert.equal(decision.status, "resolved");
    assert.equal(decision.rule, "higher_source_priority");
    assert.equal(decision.selected.evidence.sourceId, options[count - 1]?.evidence.sourceId);
    assert.equal(decision.selected.evidence.scope, scope);
    assert.equal(decision.selected.evidence.unit, "m3");
    assert.deepEqual(decision.comparedSourceIds, options.slice(0, count).map(item => item.evidence.sourceId).sort());
  }
});

test("same-rank conflicts require an explicitly dated newer record", () => {
  const original = record(102, "audit", "first", { recordedOn: "2026-01-03" });
  const revised = record(108, "audit", "second", { recordedOn: "2026-01-20" });
  const decision = adjudicateSurveyConflict([revised, original]);
  assert.equal(decision.status, "resolved");
  assert.equal(decision.rule, "newer_record");
  assert.equal(decision.selected.value, 108);
  assert.deepEqual(adjudicateSurveyConflict([original, record(105, "audit", "no-date")]), { status: "manual", reason: "undated_records" });
  const sameDay = record(106, "audit", "other", { recordedOn: "2026-01-03" });
  assert.deepEqual(adjudicateSurveyConflict([original, sameDay]), { status: "manual", reason: "tied_records" });
  assert.deepEqual(adjudicateSurveyConflict([original, record(107, "audit", "first", { recordedOn: "2026-01-04" })]),
    { status: "manual", reason: "ambiguous_source" });
});

test("an unknown source and mismatched measurement boundaries, periods or units remain manual", () => {
  const meter = record(102, "meter", "meter");
  const unverified = { fieldId: "waterM3", value: 108, source: "表计实测·最权威·最新.xlsx" };
  assert.deepEqual(adjudicateSurveyConflict([meter, unverified]), { status: "manual", reason: "missing_verified_evidence" });
  assert.deepEqual(adjudicateSurveyConflict([meter, record(105, "audit", "no-period", { periodStart: "" })]),
    { status: "manual", reason: "missing_verified_evidence" });
  assert.deepEqual(adjudicateSurveyConflict([meter, record(105, "audit", "different-period", { periodEnd: "2025-11-30" })]),
    { status: "manual", reason: "different_period" });
  assert.deepEqual(adjudicateSurveyConflict([meter, record(105, "audit", "different-building", { scope: "另一栋楼 W-02" })]),
    { status: "manual", reason: "different_scope" });
  assert.deepEqual(adjudicateSurveyConflict([meter, record(105, "audit", "different-unit", { unit: "L" })]),
    { status: "manual", reason: "different_unit" });
  const megawattHours = { ...record(102, "meter", "power-meter", { unit: "MWh" }), fieldId: "electricityKwh" };
  const milliwattHours = { ...record(105, "audit", "power-audit", { unit: "mWh" }), fieldId: "electricityKwh" };
  assert.deepEqual(adjudicateSurveyConflict([megawattHours, milliwattHours]), { status: "manual", reason: "different_unit" });
});

test("large ratios and sign ambiguities block an otherwise higher priority record", () => {
  const example = record(100, "survey", "survey");
  for (const value of [200, 350, 0, -5, Number.NaN]) {
    assert.deepEqual(adjudicateSurveyConflict([example, record(value, "meter", "meter")]), { status: "manual", reason: "outlier" });
  }
  assert.deepEqual(adjudicateSurveyConflict([example, record(100, "meter", "meter")]), { status: "no_conflict" });
});
