import assert from "node:assert/strict";
import { test } from "node:test";
import { read } from "xlsx";
import { analyzeRsi, type Archive } from "./office-rsi-analysis.js";
import { rsiWorkbook } from "./office-rsi-excel.js";

type Row = Archive["items"][number];
function fixture() {
  const items: Row[] = [];
  const projectId = "p1";
  const archive: Archive = { schemaVersion: 1, snapshot: "a".repeat(64), total: 0, limit: 50000, offset: 0, items,
    projects: [{ projectId, taskId: "office", title: "=A1+1", splitGroup: "g" }], counts: {} };
  function add(source: Partial<Row>) {
    const row: Row = { schemaVersion: 1, id: "row-" + items.length, projectIds: [projectId], origin: "actual",
      kind: "decision", evidence: "customer", runId: "scheme", version: "v1", at: "2023-01-01T00:00:00Z",
      input: { fingerprint: "signed", scope: "financial", evaluatedCount: 2 },
      decision: { rawAcceptance: 0.5, acceptance: 0.8, choice: "C1", calibrationVersion: "cal", policyRelease: { revision: 2 },
        model: "rules", backend: "rule" }, confidence: null, correction: { candidateId: "C2" },
      outcome: { accepted: true, observedAt: "2023-01-02T00:00:00Z", finalCandidateId: "C1" }, ...source };
    items.push(row);
    return row;
  }
  const decision = add({});
  function period(start: string, end: string, quantity: number, net?: number, investment = 115, unit = "kWh") {
    const input = { schemeFingerprint: "signed", candidateId: "C2", plannedInvestment: 100, plannedAnnualNetBenefit: 0,
      plannedAnnualSavings: { electricityKwh: 100 } };
    const runId = "mv-" + start;
    const row = add({ runId, relatedRunId: "scheme", input, kind: "settlement", evidence: "measured",
      outcome: { periodStart: start, periodEnd: end, fingerprint: runId, netBenefit: 999, actualInvestment: investment,
        savings: [{ commodity: "electricity", unit, quantity }] } });
    const financial = (metric: string, amount: number) => add({ runId, relatedRunId: "scheme", kind: "financial", evidence: "financial",
      input: { ...input, settlementFingerprint: runId, periodStart: start, periodEnd: end }, outcome: { amount, currency: "CNY", metric } });
    if (net !== undefined) financial("netBenefit", net);
    const cash = financial("cashReceived", 10000);
    return { row, cash };
  }
  return { archive, add, period, decision };
}

test("only complete aligned years compare, with signed candidate, paired improvement and no duplicated investment", () => {
  const { archive, period } = fixture();
  period("2024-07-01", "2024-12-31", 50, 3);
  period("2024-01-01", "2024-06-30", 30, -10);
  period("2025-01-01", "2025-12-31", 90, 0);
  const report = analyzeRsi(archive);
  assert.equal(report.coverage.comparable, 5);
  const electricity = report.metrics.find(m => m.metric === "节电量")!;
  assert.equal(electricity.bias, -15);
  assert.equal(electricity.mae, 15);
  assert.equal(electricity.repeats, 1);
  assert.equal(electricity.errorReduction, 10);
  assert.equal(report.rows.filter(r => r.metric === "项目投资").length, 1);
  const net = report.rows.filter(r => r.metric === "项目净收益");
  assert.deepEqual(net.map(row => row.delta), [-7, 0]);
  assert.equal(net[0]?.relative, null);
  assert.equal(net[0]?.candidate, "C2");
  assert.ok(report.suggestions.some(s => s.topic === "节电量"));
  assert.equal(report.customer.paired.before.brier, 0.25);
  assert.equal(report.customer.paired.gain?.toFixed(2), "0.21");
});

test("incomplete years, incompatible units and missing actual net results stay excluded, even with a settlement and cash", () => {
  const { archive, period } = fixture();
  period("2022-01-01", "2022-03-31", 10, 3);
  period("2022-05-01", "2022-12-31", 60, 7);
  period("2023-01-01", "2023-12-31", 0, undefined, 130, "GJ");
  period("2024-04-01", "2025-03-31", 120);
  const report = analyzeRsi(archive);
  assert.equal(report.coverage.comparable, 0);
  assert.ok(report.rows.every(r => r.delta === null));
  const reasons = report.rows.map(r => r.reason).join();
  for (const text of ["跨年","自然年","单位","凭证","造价"]) assert.ok(reasons.includes(text));
  assert.equal(report.rows.find(r => r.year === "2023" && r.metric === "项目净收益")?.actual, null);
});

test("customer evaluation deduplicates related projects and excludes legacy, unconfirmed, single and uncalibrated replies from paired results", () => {
  const { archive, add, decision } = fixture();
  add({ runId: "single", input: { evaluatedCount: 1 } });
  add({ runId: "other", outcome: { ...decision.outcome, observedAt: "2023-01-03T00:00:00Z" } });
  add({ runId: "old", origin: "legacy_verified" });
  add({ runId: "mock", origin: undefined, evidence: "unverified" });
  const report = analyzeRsi(archive);
  assert.equal(report.customer.count, 1);
  assert.equal(report.customer.rows.length, 3);
  assert.equal(report.customer.releases.length, 1);
  decision.decision = { ...decision.decision, calibrationVersion: undefined, acceptance: 0.5 };
  assert.equal(analyzeRsi(archive).customer.paired.gain, null);
  decision.outcome = { accepted: false, observedAt: "2023-01-02T00:00:00Z", finalCandidateId: null };
  decision.decision = { ...decision.decision, calibrationVersion: "applied", acceptance: 0.9 };
  assert.ok(analyzeRsi(archive).suggestions.some(s => s.topic === "校准复核"));
});

test("transplanted outcome fingerprints never enter project metrics", () => {
  const { archive, period } = fixture();
  const { cash, row } = period("2025-01-01", "2025-12-31", 10, 0);
  cash.input = { ...cash.input, settlementFingerprint: "another" };
  assert.throws(() => analyzeRsi(archive), { code: "ENERGY_RSI_LINK" });
  row.projectIds = ["not-this-project"];
  assert.throws(() => analyzeRsi(archive), { code: "ENERGY_RSI_LINK" });
});

test("Excel roundtrip preserves zero, signed values, source rows, percentages, literal text and oversized Unicode evidence", () => {
  const { archive, period } = fixture();
  period("2025-01-01", "2025-12-31", 75, 0);
  const report = analyzeRsi(archive);
  const book = read(rsiWorkbook("rsi-analysis", archive, report), { cellNF: true });
  const detail = book.Sheets["偏差明细"]!;
  assert.equal(detail.A2.v, "=A1+1");
  assert.equal(detail.A2.f, undefined);
  assert.equal(detail.I3.v, -25);
  assert.equal(detail.J3.v, -0.25);
  assert.equal(detail.J3.z, "0.00%");
  assert.equal(detail.H4.v, 0);
  assert.equal(detail.J4, undefined);
  assert.equal(book.Sheets["分析源记录"]!.A2.v, 1);
  const long = "文".repeat(29999) + "🌳".repeat(4000);
  const generic = read(rsiWorkbook("project-outcomes", { decisions: [{ note: long, dangerous: { f: "1+1" } }], settlements: [] }));
  const parts = generic.Sheets["长字段"]!;
  assert.equal(parts.C2.v + parts.C3.v, long);
  assert.equal(generic.Sheets["方案决策"]!.B2.f, undefined);
});
