import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import type { EnergyAsk } from "./agent.js";
import { buildOfficeReportAnchorPack, selectOfficeReportAnchors } from "./office-report-anchors.js";
import { buildOfficeInputCompleteness } from "./office-input-completeness.js";
import { EnergyWorkbench } from "./workbench.js";
import { WORD_NS } from "./sourceDocuments.js";

const context = { signal: new AbortController().signal, assertCurrent: async () => {} };
const markdown = (name: string, sourceType: string, recorded: string, water: number, boundary = "示例校区总水表") => ({
  name, mimeType: "text/markdown",
  data: Buffer.from(`## 项目归属\n项目名称：虚构星桥校区\n项目功能：学校\n在校学生人数：1250 人\n\n## 照明台账\n灯具总数：120 盏\n\n## 计量记录\n资料类型：${sourceType}\n计量边界：${boundary}\n统计期开始日期：2025-01-01\n统计期结束日期：2025-12-31\n记录日期：${recorded}\n基准年用水量：${water} m³`).toString("base64"),
});

test("verified source priority and document revisions update only reviewed fields and reuse untouched extraction", async hooks => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-survey-revision-"));
  hooks.after(() => rm(root, { recursive: true, force: true }));
  const bench = new EnergyWorkbench(path.join(root, "account"), path.join(root, "workspace"), path.resolve("web"));
  const observed: string[] = [];
  const ask: EnergyAsk = async (_prompt, input) => {
    const { evidence } = input as { evidence: string };
    observed.push(evidence);
    return { facts: [], notes: [] };
  };
  const importFile = (revision: number, file: ReturnType<typeof markdown>) => bench.mutate("import", { revision, files: [file] }, { ...context, ask });
  const first = await importFile(0, markdown("调研报告.md", "现场调研表", "2026-01-05", 1000));
  assert.equal(first.state.values.schoolStudentCount, "1250");
  assert.equal(first.state.values.waterM3, "1000");
  const second = await importFile(first.state.revision, markdown("计量记录.md", "能源账单", "2026-01-07", 1200));
  assert.equal(second.state.values.waterM3, "1200");
  assert.equal(second.state.conflicts.find(conflict => conflict.field === "waterM3")?.adjudication?.rule, "higher_source_priority");
  assert(second.state.conflicts.find(conflict => conflict.field === "waterM3")?.options.every(option => option.evidence?.sourceClassification?.scope));

  observed.length = 0;
  const third = await importFile(second.state.revision, markdown("计量记录.md", "能源账单", "2026-01-08", 1275));
  assert.equal(observed.length, 1);
  assert.match(observed[0]!, /1275/u);
  assert.equal(third.state.values.waterM3, "1275");
  assert.equal(third.state.values.schoolStudentCount, "1250");
  assert.equal(third.state.conflicts.filter(conflict => conflict.field === "waterM3").at(-1)?.adjudication?.rule, "newer_record");
  assert(third.state.sources.some(source => source.supersededBy));
  assert.match(third.state.messages.at(-1)?.text ?? "", /复用 2 个未变化.*重抽 1 个/u);
  const outlier = await importFile(third.state.revision, markdown("异常账单.md", "能源账单", "2026-01-09", 12750));
  assert.equal(outlier.state.values.waterM3, "1275");
  assert.equal(outlier.state.conflicts.at(-1)?.reviewReason, "outlier");
  assert.equal(outlier.state.conflicts.at(-1)?.resolved, undefined);
  const completeness = (await bench.agentWorkflow()).inputCompleteness;
  assert.equal(completeness.report.status, "blocked");
  assert(completeness.report.fields.some(field => field.id === "waterM3" && field.status === "conflicted"));
});

test("evidence grades follow canonical facts and isolate unchanged extracts from revision identity", () => {
  const values = { waterM3: "50", waterTargetPct: "10" };
  const quote = "基准年用水量：50 m³";
  const make = (docId: string, grade: "table_location" | "model_inference") => buildOfficeReportAnchorPack({
    values, sources: [{ id: docId, revisionFamily: "baseline", name: "修订账单.md", kind: "document", status: "processed" }],
    survey: { [docId]: { facts: [{ field: "waterM3", value: "50", evidence: { grade, quote } }], notes: [] } },
    calculations: { expectedWaterSaving: { label: "年预计节水量", value: 5, missing: [], unit: "m³", expression: "基准用水 × 目标率" } },
    dependencies: new Map([["expectedWaterSaving", new Set(["waterM3", "waterTargetPct"])]]),
  });
  const first = make("v1", "table_location");
  const next = make("v2", "table_location");
  const fields = ["expectedWaterSaving"];
  assert.equal(selectOfficeReportAnchors(first, { fields }).fingerprint, selectOfficeReportAnchors(next, { fields }).fingerprint);
  assert.notEqual(first.fingerprint, next.fingerprint);
  assert.equal(first.facts.waterM3?.evidenceGrade, "table_location");
  const weak = make("v3", "model_inference");
  assert.equal(weak.facts.waterM3?.status, "estimated");
  assert.equal(weak.facts.expectedWaterSaving?.status, "estimated");
  assert.equal(weak.facts.expectedWaterSaving?.evidenceGrade, "calculated");
});

test("Word heading sections reuse prior extraction after an unrelated section changes", async hooks => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-word-section-"));
  hooks.after(() => rm(root, { recursive: true, force: true }));
  const bench = new EnergyWorkbench(path.join(root, "account"), path.join(root, "workspace"), path.resolve("web"));
  const calls: string[] = [];
  const ask: EnergyAsk = async (_instruction, input) => {
    calls.push((input as { evidence: string }).evidence);
    return { facts: [], notes: [] };
  };
  function upload(revision: number, value: number) {
    const paragraph = (text: string, heading = false) =>
      `<w:p>${heading ? '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`;
    const doc = `<w:document xmlns:w="${WORD_NS}"><w:body>${paragraph("项目概况", true)}${paragraph("项目名称：虚构星桥校区")}+${paragraph("照明盘点", true)}${paragraph(`灯具总数：${value} 盏`)}</w:body></w:document>`;
    const file = { name: "现场记录.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      data: Buffer.from(zipSync({ "word/document.xml": strToU8(doc) })).toString("base64") };
    return bench.mutate("import", { revision, files: [file] }, { ...context, ask });
  }
  const original = await upload(0, 12);
  assert.equal(calls.length, 2);
  calls.length = 0;
  const revised = await upload(original.state.revision, 15);
  assert.equal(calls.length, 1);
  assert.match(calls[0]!, /^# 照明盘点[\s\S]*15 盏/u);
  assert.equal(revised.state.values.projectName, "虚构星桥校区");
  assert.equal(revised.state.conflicts.find(conflict => conflict.field === "lightingCount")?.reviewReason, "missing_verified_evidence");
});

test("industrial inputs use the same field pack in extraction, calculation and briefing anchors", async hooks => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-building-fields-"));
  hooks.after(() => rm(root, { recursive: true, force: true }));
  const bench = new EnergyWorkbench(path.join(root, "account"), path.join(root, "workspace"), path.resolve("web"));
  const file = { name: "工厂调研.txt", mimeType: "text/plain", data: Buffer.from("项目名称：虚构星桥工厂\n项目功能：工厂\n工业总产值：20000000 元\n生产综合能耗：400 tce").toString("base64") };
  const imported = await bench.mutate("import", { revision: 0, files: [file] }, context);
  assert.equal(imported.state.values.industrialAnnualOutputYuan, "20000000");
  assert.equal(imported.calculations.industrialEnergyIntensityPerOutput?.value, 0.2);
  const report = await bench.composeReport({ operation: "compose", buildingType: "industrial", formats: ["pptx"] }, context);
  assert.equal(report.status, "completed");
  const anchors = await bench.composeReport({ operation: "anchors", reportId: report.id, factIds: ["industrialEnergyIntensityPerOutput"] }, context);
  assert.equal(anchors.status, "anchors");
  assert.equal(anchors.facts[0]?.value, 0.2);
  assert.equal(anchors.facts[0]?.evidenceGrade, "calculated");
});

test("fallback uncertainty uses an eligible signed cohort only for the matching unit", () => {
  const input = {
    values: {}, linkedValues: { hours: "1000" },
    defaults: { hours: { value: "1000", description: "同口径运行时间参考值", requiresVerification: true as const } },
    fields: [{ id: "hours", label: "年运行时长", unit: "h" }],
    calculations: { use: { label: "用电量", value: 1000, unit: "kWh", expression: "运行时长 × 功率", missing: [] } },
    dependencies: new Map([["use", new Set(["hours"])]]),
  };
  const observed = { projectCount: 5, unit: "h", medianSignedError: 20, p10SignedError: -10, p90SignedError: 40,
    medianAbsoluteError: 24, p90AbsoluteError: 44 };
  const result = buildOfficeInputCompleteness({ ...input, fallbackErrors: { hours: observed } });
  assert.equal(result.status, "provisional");
  assert.deepEqual(result.calculations[0]?.risks, [{ field: "hours", kind: "default", error: "observed", observed }]);
  assert.equal(result.fields[0]?.fallback?.error, "observed");
  for (const cohort of [{ ...observed, projectCount: 4 }, { ...observed, unit: "min" }]) {
    const rejected = buildOfficeInputCompleteness({ ...input, fallbackErrors: { hours: cohort } });
    assert.equal(rejected.fields[0]?.fallback?.error, "unquantified");
  }
  const percent = buildOfficeInputCompleteness({ ...input, fields: [{ id: "hours", label: "负载率", unit: "%" }],
    fallbackErrors: { hours: { ...observed, unit: "百分点" } } });
  assert.equal(percent.fields[0]?.fallback?.error, "observed");
});
