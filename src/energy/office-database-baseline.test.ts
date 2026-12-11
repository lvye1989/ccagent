import assert from "node:assert/strict";
import { test } from "node:test";
import { approveOfficeDatabaseBaseline, buildOfficeDatabaseBaseline } from "./office-database-baseline.js";

const fixture = {
  revision: 5,
  values: {
    projectName: "办公楼示例项目",
    facilityUse: "公共办公",
    buildingArea: "1,200",
    baselineYear: "2025",
    electricityKwh: "120,000",
    waterM3: "2,400",
    solarRoofArea: "300",
  },
  provenance: { electricityKwh: "总表电费对账簿.xlsx 第 2 页", waterM3: "总表水费账单.pdf 第 3 页" },
  conflicts: [],
};
const reviewedAt = "2026-06-30T03:27:00.000Z";
const evidence = (source: string, kind = "actual") => ({ source, date: "2026-01-05", kind });
const submission = {
  revision: fixture.revision,
  reviewer: "项目工程师",
  boundary: "办公楼和附楼的供电、水费总表，排除独立对外出租单元",
  periodStart: "2025-01-01",
  periodEnd: "2025-12-31",
  evidence: {
    buildingArea: evidence("竣工建筑面积确认表"),
    baselineYear: evidence("账单对账区间 2025 年"),
    electricityKwh: evidence(fixture.provenance.electricityKwh),
    waterM3: evidence(fixture.provenance.waterM3),
    solarRoofArea: evidence("现场踏勘初估", "estimate"),
  },
};

test("the project pack uses entered fields and an immutable baseline keeps their review evidence", () => {
  const current = buildOfficeDatabaseBaseline(fixture);
  assert.equal(current.status, "ready");
  assert.equal(current.projectData.schemaVersion, 1);
  assert.deepEqual(current.metrics.map(({ id, value }) => [id, value]), [
    ["buildingArea", 1200], ["baselineYear", 2025], ["electricityKwh", 120000], ["waterM3", 2400],
  ]);
  assert.equal(current.periodStart, "2025-01-01");
  assert.equal(current.projectData.fields.find(field => field.id === "electricityKwh")?.kind, "unverified");
  assert.equal(current.projectData.fields.some(field => field.id === "solarSelfUsePct"), false);

  const approved = approveOfficeDatabaseBaseline(fixture, submission, reviewedAt);
  assert.equal(approved.version, 1);
  assert.equal(approved.reviewedAt, reviewedAt);
  assert.equal(approved.projectData.fields.find(field => field.id === "electricityKwh")?.sourceDate, "2026-01-05");
  assert.equal(approved.projectData.fields.find(field => field.id === "solarRoofArea")?.kind, "estimate");
  const reopened = JSON.parse(JSON.stringify(approved)) as typeof approved;
  const saved = { ...fixture, revision: 6, versions: [reopened] };
  const persisted = buildOfficeDatabaseBaseline(saved);
  assert.equal(persisted.status, "approved");
  assert.equal(persisted.history[0]?.version, 1);
  assert.equal(approveOfficeDatabaseBaseline(saved, { ...submission, revision: 6 }), reopened);
  const revisedSource = buildOfficeDatabaseBaseline({
    ...saved, provenance: { ...fixture.provenance, electricityKwh: "重新核对的总表电费账单" },
  });
  assert.equal(revisedSource.status, "stale");
  assert.equal(revisedSource.projectData.fields.find(field => field.id === "electricityKwh")?.kind, "unverified");

  const changed = { ...saved, revision: 7, values: { ...fixture.values, waterM3: "2500" },
    provenance: { ...fixture.provenance, waterM3: "水费账单复核件.pdf" } };
  const stale = buildOfficeDatabaseBaseline(changed);
  assert.equal(stale.status, "stale");
  assert.equal(stale.metrics.find(metric => metric.id === "waterM3")?.value, 2500);
  assert.equal(stale.approved?.metrics.find(metric => metric.id === "waterM3")?.value, 2400);
  assert.equal(stale.projectData.fields.find(field => field.id === "waterM3")?.kind, "unverified");
  const second = approveOfficeDatabaseBaseline(changed, { ...submission, revision: 7,
    evidence: { ...submission.evidence, waterM3: evidence(changed.provenance.waterM3) } });
  assert.equal(second.version, 2);
  assert.equal(second.metrics.find(metric => metric.id === "waterM3")?.value, 2500);
  assert.equal(approved.projectData.fields.find(field => field.id === "waterM3")?.value, "2,400");
});

test("exact annual and complete monthly records retain their source fields", () => {
  const { electricityKwh, waterM3, baselineYear, ...other } = fixture.values;
  const values = { ...other, historyYear3: "2025", historyElectricity3: "12 万kWh",
    ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`waterMonth${index + 1}`, "200"])) };
  const result = buildOfficeDatabaseBaseline({ ...fixture, values,
    provenance: { historyElectricity3: "旧版用电台账", waterMonth1: "一月用水单" } });
  assert.equal(result.status, "ready");
  const electric = result.metrics.find(metric => metric.id === "electricityKwh");
  assert.deepEqual([electric?.value, electric?.source, electric?.method, electric?.inputIds], [
    120000, "旧版用电台账", "annual-bill", ["historyElectricityKwh3"],
  ]);
  const water = result.metrics.find(metric => metric.id === "waterM3");
  assert.deepEqual([water?.value, water?.inputIds.length, water?.method], [2400, 12, "monthly-total"]);
  const invalid = buildOfficeDatabaseBaseline({ ...fixture, values: { ...values, waterMonth12: "" } });
  assert.equal(invalid.status, "incomplete");
  assert.match(invalid.issues.join(" "), /用水量/u);

  const disagrees = buildOfficeDatabaseBaseline({ ...fixture, values: { ...values, waterM3 } });
  assert.equal(disagrees.status, "ready");
  const conflictingTotals = buildOfficeDatabaseBaseline({ ...fixture, values: { ...values, waterM3: "2420" } });
  assert.match(conflictingTotals.issues.join(" "), /不一致/u);
});

test("unresolved conflicts and invoice-based heat estimates block formal review", () => {
  const input = { ...fixture, values: { ...fixture.values, heatCost: "7400", heatPrice: "45" }, conflicts: [{
    id: "1", field: "waterM3", label: "基准年用水量", options: [{ source: "账单一", value: "2400" }, { source: "账单二", value: "2500" }],
  }] };
  const result = buildOfficeDatabaseBaseline(input);
  assert.equal(result.status, "incomplete");
  assert.equal(result.projectData.conflicts[0]?.id, "1");
  assert.ok(result.issues.some(issue => issue.includes("供热量")));
  assert.equal(result.metrics.find(metric => metric.id === "heatGj")?.value, undefined);
  assert.throws(() => approveOfficeDatabaseBaseline(input, submission), { code: "ENERGY_BASELINE_BLOCKED" });
  const verified = { ...fixture, values: { ...input.values, measuredBaselineHeatGj: "150.6 GJ", gasM3: "0 m³" } };
  assert.equal(buildOfficeDatabaseBaseline(verified).metrics.find(metric => metric.id === "heatGj")?.value, 150.6);
  assert.equal(buildOfficeDatabaseBaseline(verified).metrics.find(metric => metric.id === "gasM3")?.value, 0);
  assert.throws(() => approveOfficeDatabaseBaseline(verified, submission), { code: "ENERGY_BASELINE_EVIDENCE" });
});

test("formal review validates optimistic revision, evidence kind and calendar period", () => {
  assert.throws(() => approveOfficeDatabaseBaseline(fixture, { ...submission, revision: 3 }), { code: "ENERGY_REVISION" });
  assert.throws(() => approveOfficeDatabaseBaseline(fixture, { ...submission, periodStart: "2025-02-30" }), { code: "ENERGY_BASELINE_DATE" });
  assert.throws(() => approveOfficeDatabaseBaseline(fixture, { ...submission, periodStart: "2025-02-01" }), { code: "ENERGY_BASELINE_PERIOD" });
  const uncertain = { ...submission, evidence: { ...submission.evidence, waterM3: evidence("初算", "estimate") } };
  assert.throws(() => approveOfficeDatabaseBaseline(fixture, uncertain), { code: "ENERGY_BASELINE_ESTIMATE" });
});

test("project approval signs enabled directions, dates and rates, and reacts to any project input change", () => {
  const input = { ...fixture, values: { ...fixture.values, electricityPrice: "0.8" },
    provenance: { ...fixture.provenance, electricityPrice: "电价通知 A" } };
  const request = { ...submission, enabledDirections: ["solar-pv", "lighting"],
    evidence: { ...submission.evidence, electricityPrice: evidence("电价通知 A") } };
  const approved = approveOfficeDatabaseBaseline(input, request, reviewedAt);
  assert.deepEqual(approved.enabledDirections, ["lighting", "solar-pv"]);
  assert.match(approved.approvalFingerprint!, /^[\da-f]{64}$/);
  const saved = { ...input, revision: 6, versions: [approved] };
  assert.equal(buildOfficeDatabaseBaseline(saved).status, "approved");
  assert.equal(buildOfficeDatabaseBaseline({ ...saved, values: { ...saved.values, electricityPrice: "0.9" } }).status, "stale");
  const next = approveOfficeDatabaseBaseline(saved, { ...request, revision: 6, enabledDirections: ["lighting"] }, reviewedAt);
  assert.equal(next.version, 2);
  assert.notEqual(next.approvalFingerprint, approved.approvalFingerprint);
  assert.throws(() => approveOfficeDatabaseBaseline(input, { ...request, enabledDirections: ["unknown"] }), { code: "ENERGY_BASELINE_DIRECTIONS" });
});

test("diagnostics retain conflict alternatives and sources for the engineer", () => {
  const data = buildOfficeDatabaseBaseline({ ...fixture, conflicts: [{ id: "bill", field: "waterM3", label: "用水量",
    options: [{ source: "2025 年账单", value: "2400" }, { source: "计量台账", value: "2700" }],
  }] });
  assert.deepEqual(data.diagnostics[0]?.evidence.map(row => [row.fieldId, row.value, row.source]), [
    ["waterM3", "2400", "2025 年账单"], ["waterM3", "2700", "计量台账"],
  ]);
  assert.equal(data.diagnostics[0]?.conflictId, "bill");
});

test("keeps only evidenced observations and snapshots formally sourced findings", () => {
  const input = { ...fixture, values: { ...fixture.values, lightingIssue: "走廊照明功率复测记录", waterIssue: "尚无现场凭据" },
    provenance: { ...fixture.provenance, lightingIssue: "照明检查表第 6 行" } };
  assert.deepEqual(buildOfficeDatabaseBaseline(input).findings.map(({ id, direction }) => [id, direction]), [["observation:lightingIssue", "lighting"]]);
  const signed = approveOfficeDatabaseBaseline(input, { ...submission, enabledDirections: ["lighting"], evidence: {
    ...submission.evidence, lightingIssue: evidence("照明检查表第 6 行"),
  } });
  assert.equal(signed.findings?.[0]?.evidence.source, "照明检查表第 6 行");
  assert.equal(signed.findings?.[0]?.evidence.kind, "actual");
});
