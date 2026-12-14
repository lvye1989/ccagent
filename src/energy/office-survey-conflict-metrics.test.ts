import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { officeSurveyConflictMetrics } from "./office-survey-conflict-metrics.js";
import type { EnergyConflict } from "./types.js";
import { EnergyWorkbench } from "./workbench.js";

const stamp = "2026-02-01T00:00:00.000Z";
const unclassified = (id: string): EnergyConflict => ({
  id, field: "waterM3", label: "年度用水量", options: [{ value: "100", source: "历史调研" }, { value: "120", source: "历史审计" }],
});

test("retained historical dispositions and identical values cannot establish a queue reduction", () => {
  const legacy = { ...unclassified("old"), resolved: "100" };
  const unsupported: EnergyConflict = { ...unclassified("unsupported"), resolved: "100",
    adjudication: { at: stamp, rule: "higher_source_priority", sourceIds: ["unverified", "unknown"] },
    firstDisposition: { at: stamp, kind: "automatic" } };
  const pending: EnergyConflict = { ...unclassified("same-id"), reviewReason: "different_period" };
  const sameValue: EnergyConflict = { ...unclassified("same-value"), options: [
    { value: "100", source: "规范文本" }, { value: "１００", source: "全角文本" },
  ] };
  const report = officeSurveyConflictMetrics([{
    taskId: "first", conflicts: [legacy, unsupported, pending, pending, sameValue],
  }, { taskId: "second", conflicts: [pending] }]);
  assert.equal(report.taskCount, 2);
  assert.equal(report.conflictGroups, 4);
  assert.equal(report.excludedGroups, 2);
  assert.equal(report.current.pendingManual, 2);
  assert.equal(report.current.pendingReasons.different_period, 2);
  assert.equal(report.current.legacyResolved, 1);
  assert.equal(report.current.unverifiedResolved, 1);
  assert.equal(report.current.automatedResolved, 0);
  assert.deepEqual(report.observedReviewEntries, { manualOnlyBaseline: 0, actualManualEntries: 0, avoidedEntries: 0,
    unknownFirstDisposition: 4, reductionRate: null });
  assert.equal(officeSurveyConflictMetrics([]).observedReviewEntries.reductionRate, null);
});

test("persisted queue entry is unchanged by a later automatic decision", async hooks => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-conflict-review-metrics-"));
  hooks.after(() => rm(root, { recursive: true, force: true }));
  const locations = [path.join(root, "account"), path.join(root, "workspace"), path.resolve("web")] as const;
  const bench = new EnergyWorkbench(...locations);
  const context = { signal: new AbortController().signal, assertCurrent: async () => {} };
  const source = (name: string, type: string, recordedOn: string, water: number) => ({
    name, mimeType: "text/markdown", data: Buffer.from([
      "## 项目归属", "项目名称：虚构星桥校区", "", "## 计量记录",
      `资料类型：${type}`, "计量边界：示例校区总水表", "统计期开始日期：2025-01-01", "统计期结束日期：2025-12-31",
      `记录日期：${recordedOn}`, `基准年用水量：${water} m³`,
    ].join("\n")).toString("base64"),
  });
  const firstAudit = source("原始材料.md", "能源审计报告", "2026-01-07", 1000);
  const competingAudit = source("复核材料.md", "能源审计报告", "2026-01-07", 1100);
  const meter = source("计量材料.md", "能源账单", "2026-01-08", 1200);
  const revisedMeter = source("新计量材料.md", "能源账单", "2026-01-09", 1300);
  const first = await bench.mutate("import", { revision: 0, files: [firstAudit] }, context);
  const queued = await bench.mutate("import", { revision: first.state.revision, files: [competingAudit] }, context);
  const initial = queued.state.conflicts[0]!;
  assert.equal(initial.reviewReason, "tied_records");
  assert.equal(initial.firstDisposition?.kind, "manual_queue");
  const settled = await bench.mutate("import", { revision: queued.state.revision, files: [meter] }, context);
  assert.equal(settled.state.conflicts[0]?.adjudication?.rule, "higher_source_priority");
  assert.deepEqual(settled.state.conflicts[0]?.firstDisposition, initial.firstDisposition);
  const later = await bench.mutate("import", { revision: settled.state.revision, files: [revisedMeter] }, context);
  assert.equal(later.state.conflicts[1]?.firstDisposition?.kind, "automatic");
  const newReader = new EnergyWorkbench(...locations);
  const report = officeSurveyConflictMetrics([{ taskId: "default", conflicts: (await newReader.view()).state.conflicts }]);
  assert.equal(report.current.pendingManual, 0);
  assert.equal(report.current.automatedResolved, 2);
  assert.deepEqual(report.current.automaticRules, { higher_source_priority: 1, newer_record: 1 });
  assert.deepEqual(report.observedReviewEntries, { manualOnlyBaseline: 2, actualManualEntries: 1, avoidedEntries: 1,
    unknownFirstDisposition: 0, reductionRate: 0.5 });

  const batched = new EnergyWorkbench(...locations, "bf3767f8-2182-4deb-a868-c7575897556a");
  const combined = await batched.mutate("import", { revision: 0, files: [firstAudit, competingAudit, meter] }, context);
  const combinedReport = officeSurveyConflictMetrics([{ taskId: "batched", conflicts: combined.state.conflicts }]);
  assert.deepEqual(combinedReport.observedReviewEntries, { manualOnlyBaseline: 1, actualManualEntries: 0, avoidedEntries: 1,
    unknownFirstDisposition: 0, reductionRate: 1 });
});
