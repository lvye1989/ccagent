import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { exportEnergyProposal } from "./documents.js";
import { sampleAuditPages } from "./office-audit-fixture.js";
import { buildAuditReport } from "./office-audit-report.js";
import { auditDiagnoses, auditFees, readAuditStudy } from "./office-audit-study.js";
import { effectiveOfficeReportBuilding, officeReportEdition, officeReportTemplateForBuilding } from "./office-report-variants.js";
import { evaluateStudy } from "./office-study-evaluation.js";
import { appendReportPreflightLog, assertReportPreflight, buildReportChecklist, readReportPreflightLog, reportPreflightMetrics,
  ReportPreflightError, validateNamedReportTables, validateReport } from "./report-checklist.js";
import { parseEnergyXml, WORD_NS, wordChildren, wordParagraphText } from "./sourceDocuments.js";
import { officeTemplate } from "./template.js";
import type { EnergyCalculation, EnergyState } from "./types.js";

const checklist = buildReportChecklist(officeTemplate);
const wordTemplate = path.resolve("web/energy/office-template.docx");

function completeReport() {
  const keyNumbers = { baselineYearUsed: 2025, baselineElectricity: 12000, baselineElectricityCost: 10000,
    baselineWater: 20, baselineWaterCost: 100, proposalTotalInvestment: 75, electricityMonthTotal: 12000 };
  const calculations = Object.fromEntries(Object.entries(keyNumbers).map(([id, value]) => [id, {
    label: id, unit: checklist.fields.find(field => field.id === id)?.unit ?? "", expression: "", value, missing: [],
  } satisfies EnergyCalculation]));
  const values = { projectName: "核对项目", owner: "能源用能方", projectAddress: "测试地址", buildingArea: "1000", occupants: "100",
    ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => ["electricityMonth" + (i + 1), "1000"])) };
  const state: EnergyState = { revision: 0, values, edits: {}, exhibits: [], messages: [], conflicts: [], sources: [], savedAt: "2026-12-14" };
  return { template: officeTemplate, state, calculations, checklist };
}

test("the serializable checklist follows the bundled heading, table and field definitions", () => {
  const view = JSON.parse(JSON.stringify(checklist)) as typeof checklist;
  assert.deepEqual(view.sections.find(section => section.number === "4.5"), {
    id: "p286", number: "4.5", title: "风险识别与保障措施", level: 2, parentId: "p272", required: true,
  });
  const electricityTable = view.tables.find(table => table.id === "t3");
  assert.ok(electricityTable);
  assert.equal(electricityTable.number, "表1-4");
  assert.equal(electricityTable.sectionNumber, "1.2.2");
  assert.equal(electricityTable.columns[1]?.label, "用电量（kWh）");
  assert.deepEqual(view.fields.find(field => field.id === "projectName"), {
    id: "projectName", label: "项目名称", type: "text", required: true, nonEmpty: true, locations: ["p3", "p96", "t0-r1-c1-p0"],
  });
});

test("formal non-office exports retain both numbered project comparison tables without the office reference matrices", async () => {
  const fixture = completeReport();
  const building = effectiveOfficeReportBuilding(undefined, "healthcare", "医院");
  const template = officeReportTemplateForBuilding(building);
  const checklist = buildReportChecklist(officeReportTemplateForBuilding(building, true));
  const state = officeReportEdition({ ...fixture.state, values: { ...fixture.state.values, facilityUse: "医院" } }, undefined, building);
  const report = { ...fixture, template, checklist, state };
  for (const [id, number] of [["t9", "表1-10"], ["t10", "表1-11"]]) {
    const required = checklist.tables.find(table => table.id === id);
    assert.equal(required?.required, true);
    assert.equal(required?.number, number);
  }
  assert(!checklist.tables.some(table => table.id.startsWith("tBenchmark")));
  assert.deepEqual(validateReport(report).missing, []);
  const formal = await exportEnergyProposal({ ...report, templatePath: wordTemplate, preflight: { quality: "formal", checklist },
    loadImage: async () => new Uint8Array() }, "docx");
  const document = parseEnergyXml(strFromU8(unzipSync(formal.bytes)["word/document.xml"]!));
  assert.equal(formal.filename, "医疗建筑合同能源管理方案.docx");
  const text = Array.from(document.getElementsByTagNameNS(WORD_NS, "p")).map(wordParagraphText);
  const captions = text.flatMap(line => /^表1-(\d+)\s/u.exec(line)?.[1] ?? []);
  assert.deepEqual(captions, Array.from({ length: 11 }, (_, i) => String(i + 1)));
  assert.doesNotMatch(text.join("\n"), /大型党政机关|DB41\/T 1960\.1|非办公时段/u);
});

test("formal DOCX checks identify deleted tables, empty required fields, and altered totals before the writer", async () => {
  const report = completeReport();
  assert.deepEqual(validateReport(report).missing, []);
  const exportReport = (state: EnergyState, templatePath = wordTemplate, quality: "draft" | "formal" = "formal") =>
    exportEnergyProposal({ ...report, state, templatePath, preflight: { quality, checklist }, loadImage: async () => new Uint8Array() }, "docx");
  const valid = await exportReport(report.state);
  assert.equal(valid.mimeType, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  const audit = reportPreflightMetrics().blocked;
  const failures = [
    [{ ...report.state, outline: { added: [], removed: ["t3"] } }, "TABLE_MISSING", "t3", "表1-4"],
    [{ ...report.state, values: { ...report.state.values, projectName: "" } }, "FIELD_REQUIRED", "projectName", "p3"],
    [{ ...report.state, edits: { "t3-r7-c1-p0": "12001" } }, "TOTAL_MISMATCH", "t3", "第8行第2列"],
  ] as const;
  for (const [state, code, itemId, location] of failures) {
    await assert.rejects(exportReport(state as EnergyState, "不存在的模板.docx"), (error: unknown) => {
      assert.ok(error instanceof ReportPreflightError);
      assert.ok(error.validation.missing.some(issue => issue.code === code && issue.itemId === itemId && issue.location.includes(location)));
      return true;
    });
  }
  assert.equal(reportPreflightMetrics().blocked, audit + failures.length);
  const draft = await exportReport(failures[1][0], wordTemplate, "draft");
  assert.match(strFromU8(unzipSync(draft.bytes)["word/document.xml"]!), /编排草稿 · 待复核/u);
});

test("a deleted table in the physical Word template has a structured export failure", async hooks => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ccagent-report-template-"));
  hooks.after(() => rm(folder, { force: true, recursive: true }));
  const files = unzipSync(await readFile(wordTemplate));
  const document = parseEnergyXml(strFromU8(files["word/document.xml"]!));
  const body = document.getElementsByTagNameNS(WORD_NS, "body")[0]!;
  body.removeChild(wordChildren(body, "tbl")[3]!);
  files["word/document.xml"] = strToU8(document.toString());
  const templatePath = path.join(folder, "missing-table.docx");
  await writeFile(templatePath, zipSync(files));
  await assert.rejects(exportEnergyProposal({ ...completeReport(), templatePath, preflight: { quality: "formal", checklist },
    loadImage: async () => new Uint8Array() }, "docx"), (error: unknown) => {
    assert.ok(error instanceof ReportPreflightError);
    assert.ok(error.validation.missing.some(issue => issue.code === "WORD_TABLE_STRUCTURE" && issue.itemId === "t3"));
    return true;
  });
});

test("the source-specific checklist accepts an audit report with its own sections and tables", async () => {
  const pages = sampleAuditPages().map(({ text }) => ({ text: text.replace("2匹柜机 4", "2匹柜机 1").replace("1匹挂机 10", "1匹挂机 1")
    .replace("平板灯 50 22 1100", "平板灯 60 5 300").replace("LED灯管 28 30 840", "LED灯管 30 30 900")
    .replace("20 50 1000 高效LED节能灯具 30 40", "20 60 1200 高效LED节能灯具 36 40") }));
  const file = { name: "审计样本.pdf", data: Buffer.from("%PDF-1.7\n" + JSON.stringify(pages)).toString("base64") };
  const { input, audit, digest } = await readAuditStudy(file, undefined, async () => pages);
  const assessment = await evaluateStudy(input);
  const run = { ...assessment, audit, digest, status: "draft" as const, fingerprint: "fixture", elapsedMs: 1,
    createdAt: "2026-01-01T00:00:00.000Z", diagnoses: auditDiagnoses(input, audit.evidence), fees: auditFees(audit, input, assessment.candidates),
    timings: { parse: 0, diagnosis: 0, evaluation: 1 }, stages: [] };
  const { state } = buildAuditReport(run);
  const auditChecklist = buildReportChecklist(officeTemplate, { profile: "audit" });
  assert.deepEqual(validateReport({ template: officeTemplate, state, checklist: auditChecklist }).missing, []);
  const result = await exportEnergyProposal({ template: officeTemplate, templatePath: wordTemplate, state, calculations: {},
    preflight: { quality: "formal", checklist: auditChecklist }, loadImage: async () => new Uint8Array() }, "docx");
  assert.ok(result.bytes.length);
});

test("the task retains structured review findings without persisting raw amounts", async hooks => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ccagent-report-validation-"));
  hooks.after(() => rm(folder, { force: true, recursive: true }));
  const file = path.join(folder, "preflight.json");
  const report = completeReport();
  report.state.edits["t3-r7-c1-p0"] = "12001";
  const validation = assertReportPreflight(report, "draft", "assembly");
  assert.equal(validation.passed, false);
  await Promise.all([appendReportPreflightLog(file, { phase: "assembly", quality: "formal", validation }),
    appendReportPreflightLog(file, { phase: "export", quality: "draft", validation })]);
  const entries = await readReportPreflightLog(file);
  assert.equal(entries.length, 2);
  assert.deepEqual(Object.keys(entries[0]?.validation.missing[0] ?? {}).sort(), ["code", "itemId", "location", "message"]);
  assert.doesNotMatch(await readFile(file, "utf8"), /12000|12001/u);
});

test("worksheet preflight checks required tables and identifies missing columns and placeholders", () => {
  const validation = validateNamedReportTables([{ name: "投资估算表", columns: ["项目"], rows: [["【金额】"]] }], [
    { name: "投资估算表", columns: ["项目", "投资额"] }, { name: "逐年现金流" }, { name: "托管敏感性", optional: true },
  ]);
  assert.deepEqual(validation.missing.map(issue => issue.code), ["TABLE_COLUMN", "PLACEHOLDER", "TABLE_MISSING"]);
  assert.equal(validation.warnings[0]?.itemId, "托管敏感性");
});

test("preflight cross-checks narrative amounts, chapter evidence, contract clauses and problem-to-measure references", () => {
  const report = completeReport();
  report.state.edits = {
    p117: "2025年购电11,999 kWh，支出10,000元。",
    p141: "照明功率需要实测。按第3.4节执行。",
    p169: "按合同第八条执行。",
    p188: "分区核对灯具。〔资料1〕",
  };
  report.state.reportEvidence = [{ chapterId: "p92", title: "总论", sources: [
    { documentId: "doc", name: "项目账单", locator: "第2页", marker: "〔资料1〕", quote: "12,000 kWh" },
  ] }];
  const validation = validateReport({ ...report, contractClauses: ["第七条"] });
  assert.ok(validation.missing.some(issue => issue.code === "NARRATIVE_MISMATCH" && issue.itemId === "p117"));
  assert.ok(validation.missing.some(issue => issue.code === "PROBLEM_MEASURE" && issue.itemId === "p141"));
  assert.ok(validation.missing.some(issue => issue.code === "CONTRACT_CLAUSE_REFERENCE" && issue.itemId === "p169"));
  assert.ok(validation.missing.some(issue => issue.code === "EVIDENCE_REFERENCE" && issue.itemId === "p188"));
  assert.ok(validateReport(report).warnings.some(issue => issue.code === "CONTRACT_CLAUSE_REFERENCE"));
});
