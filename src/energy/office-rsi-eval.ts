import { isDeepStrictEqual } from "node:util";
import { extractAuditReportFields, type AuditEvidenceChunk } from "../services/data/audit-report-fields.js";
import { buildDecisionCalibration, type DecisionCalibrationSample } from "./office-decision-calibration.js";
import { completeReport } from "./office-report-eval.js";
import { rsiDigest, runOffline } from "./office-rsi-journal.js";
import { requests } from "./office-study-eval.js";
import { studyIntent } from "./office-study-intent.js";
import { officeToolExamples } from "./office-tool-eval.js";
import { routeOfficeToolRequest } from "./office-tool-routing.js";
import { enforceReportValidation, ReportPreflightError, validateNamedReportTables, validateReport } from "./report-checklist.js";

// Model replies are frozen alongside the evidence. No API, account or live project required.
type Value = [field: string, value: string, unit?: string, year?: number];
type ExtractionCase = { topic: Extract<AuditEvidenceChunk["topic"], "overview" | "power" | "water" | "consumption" | "unclassified">;
  text: string; expected: Value[];
  facts?: [field: string, value: string, unit: string, quote: string, confidence?: number][]; review?: string[] };
const water = "| 用水项目 | 数值（万m³） |\n| --- | --- |\n| 基准年用水量 | 1.5 |";
const annual = ["表 8-2 年度能源账单", "| 年度 | 用电量（万kWh） | 电费（元） |", "| --- | --- | --- |",
  "| 2023年 | 15.6 | 106000 |", "| 2024年 | 15.8 | 108000 |", "| 2025年 | 15.1 | 102000 |"].join("\n");
const invoice = ["表 5-7 自来水消耗数据", "月份\t发票用水量（m³）\t发票金额（元）", "号",
  "12\t2024年1月\t90\t495", "13\t2025年1月\t110\t605", "14\t2025年2月\t130\t715"].join("\n");
const extractionCases: ExtractionCase[] = [
  { topic: "consumption", text: "本项目选用2025年作为基准年。\n" + annual,
    facts: [["historyElectricityKwh1","15.6","万kWh",annual], ["historyElectricityKwh2","15.6","万kWh",annual],
      ["electricityKwh","15.1","万kWh",annual], ["electricityKwh","15.8","万kWh",annual]],
    expected: [["baselineYear","2025","年"], ["historyElectricityKwh1","156000","kWh"], ["electricityKwh","151000","kWh"]],
    review: ["historyElectricityKwh2","electricityKwh"] },
  { topic: "unclassified", text: "2025年为本项目的基准年。\n" + invoice,
    facts: ["110","90","130","605"].map(value => ["waterMonth1",value,"m³",invoice]),
    expected: [["baselineYear","2025","年"], ["waterMonth1","110","m³",2025]], review: ["waterMonth1","waterMonth1","waterMonth1"] },
  { topic: "overview", text: "被审计单位：东部事务中心\n地址：新城路 18 号\n建筑用途：公共办公\n总建筑面积（平方米）：1,234\n建筑总栋数 3 幢\n日均办公人数：102 人\n本项目选用2025年作为基准年。",
    expected: [["owner","东部事务中心"], ["projectAddress","新城路 18 号"], ["facilityUse","公共办公"], ["buildingArea","1234","㎡"],
      ["buildingCount","3","栋"], ["occupants","102","人"], ["baselineYear","2025","年"]] },
  { topic: "overview", text: "受审单位：乙方机构\n编制单位：甲方机构\n| 项目名称 | 项目地址 |\n| --- | --- |\n| 东楼改造 | 新城路 1 号 |",
    expected: [["owner","乙方机构"], ["projectName","东楼改造"], ["projectAddress","新城路 1 号"]],
    facts: [["owner","甲方机构","","受审单位：乙方机构\n编制单位：甲方机构"]], review: ["owner"] },
  { topic: "overview", text: "本项目选用2025年作为基准年。\n基准年度：2024年", expected: [], review: ["baselineYear","baselineYear"] },
  { topic: "overview", text: "报告日期：2025年12月31日\n账单统计期：2023—2025年", expected: [] },
  { topic: "water", text: water, expected: [["waterM3","15000","m³"]],
    facts: [["waterM3","1.5","万m³",water.replaceAll("\n"," ")], ["waterM3","1.5","m³",water.replaceAll("\n"," ")]], review: ["waterM3"] },
  { topic: "power", text: "单台额定容量 500 kVA\n变压器负载率 40%\n变压器实际负载 200 kVA",
    facts: [["transformerCapacity","500","kVA","单台额定容量 500 kVA"], ["transformerLoadPct","40","%","变压器负载率 40%"],
      ["transformerActualKva","200","kVA","变压器实际负载 200 kVA"]],
    expected: [["transformerCapacity","500","kVA"], ["transformerLoadPct","40","%"], ["transformerActualKva","200","kVA"]] },
  { topic: "power", text: "院区在役变压器总台数 2 台\n变压器实际负载 500 kW",
    facts: [["transformerCount","2","台","院区在役变压器总台数 2 台",0.65], ["transformerActualKva","500","kVA","变压器实际负载 500 kW"],
      ["transformerCapacity","800","kVA","单台额定容量 800 kVA"]], expected: [], review: ["transformerCount","transformerActualKva","transformerCapacity"] },
];

async function extraction() {
  let expected = 0, accepted = 0, correct = 0, reviewCases = 0;
  const misses: string[] = [];
  for (const [i, row] of extractionCases.entries()) {
    const heading = { overview: "项目概况", water: "用水现状", power: "供配电系统", consumption: "能源账单", unclassified: "发票" }[row.topic];
    const chunk = { id: "p1", topic: row.topic, heading,
      text: row.text, startLine: 1, endLine: row.text.split("\n").length, page: 1 };
    const facts = (row.facts ?? []).map(([fieldId, value, unit, quote, confidence = 0.98]) =>
      ({ fieldId, value, unit, quote, confidence, chunkId: chunk.id }));
    const result = await extractAuditReportFields([chunk], async () => ({ facts }));
    const remaining = new Map(row.expected.map(([id, value, unit, year]) => [id, [value, unit, year]]));
    expected += remaining.size;
    accepted += result.accepted.length;
    for (const field of result.accepted) {
      if (isDeepStrictEqual(remaining.get(field.fieldId), [field.value, field.unit, field.periodYear]) && field.evidence) {
        correct++;
        remaining.delete(field.fieldId);
      } else misses.push(i + "/incorrect/" + field.fieldId);
    }
    for (const id of remaining.keys()) misses.push(i + "/missing/" + id);
    if (isDeepStrictEqual(result.review.map(f => f.fieldId).sort(), [...row.review ?? []].sort())) reviewCases++;
    else misses.push(i + "/review");
  }
  return { dataset: "audit-frozen-v1", digest: rsiDigest(extractionCases), cases: extractionCases.length, expected, accepted,
    correct, precision: accepted ? correct / accepted : null, recall: correct / expected,
    falseAcceptanceRate: accepted ? (accepted - correct) / accepted : null, reviewCases, misses };
}

function routing() {
  const evaluate = (rows: { expected: string; actual: string; falseStart: boolean; clarified: boolean; exact?: boolean }[]) => {
    const misses = rows.flatMap(({ expected, actual, exact, clarified }, i) =>
      actual !== expected || exact === false || expected === "clarify" && !clarified ? [i] : []);
    const correct = rows.filter(row => row.expected === row.actual).length;
    const clarify = rows.filter(row => row.expected === "clarify");
    return { total: rows.length, correct, accuracy: correct / rows.length, falseStarts: rows.filter(row => row.falseStart).length,
      clarifications: clarify.length, clarificationRecall: clarify.filter(row => row.clarified).length / clarify.length,
      parameterCases: rows.filter(row => row.exact !== undefined).length, exactParameters: rows.filter(row => row.exact).length, misses };
  };
  const tools = officeToolExamples.map(([expected, text, parameters]) => {
    const route = routeOfficeToolRequest(text);
    const actual = route.kind === "open" ? route.tool : route.kind;
    return { expected, actual, clarified: route.kind === "clarify" && !!route.question.trim(),
      falseStart: ["none","query","clarify"].includes(expected) && ["open","multiple"].includes(route.kind),
      exact: parameters && route.kind === "open" && actual === expected && isDeepStrictEqual(route.parameters, parameters) };
  });
  const study = Object.entries(requests).flatMap(([expected, texts]) => texts.map(text => {
    const route = studyIntent(text);
    return { expected, actual: route.kind === "study" ? route.objective : route.kind,
      clarified: route.kind === "clarify" && !!route.question.trim(),
      falseStart: ["none","clarify"].includes(expected) && route.kind === "study" };
  }));
  return { tools: { dataset: "authored-office-v1", digest: rsiDigest(officeToolExamples), ...evaluate(tools) },
    study: { dataset: "authored-study-v1", digest: rsiDigest(requests), ...evaluate(study) } };
}

// Three chronological blocks, deliberately different engineer and customer labels.
// Each block has 20 high-score and 10 low-score projects. Only the last block is held out.
const calibrationCases: DecisionCalibrationSample[] = Array.from({ length: 90 }, (_, i) => {
  const k = i % 30, high = k < 20;
  return { id: "run-" + i, project: "synthetic-" + i, scope: "financial", backend: "rule", model: "offline",
    policyVersion: "synthetic-v1", observedAt: new Date(Date.UTC(2025, 0, 1 + i)).toISOString(),
    choiceProbability: high ? 0.83 : 0.57, acceptanceProbability: high ? 0.77 : 0.48,
    engineerAgreed: high ? k !== 3 : k < (i < 60 ? 22 : 21), customerAccepted: high ? k !== 7 : k >= (i < 60 ? 27 : 26) };
});

function calibration() {
  const group = buildDecisionCalibration(calibrationCases).groups[0]!;
  const reversed = calibrationCases.map((row, i) => i < 60 ? row : { ...row, customerAccepted: !row.customerAccepted });
  return { dataset: "synthetic-calibration-v1", digest: rsiDigest(calibrationCases, reversed), projects: group.projects,
    training: group.trainingProjects, holdout: group.holdoutProjects, status: group.status,
    ...("choice" in group && { choice: group.choice, acceptance: group.acceptance, highConfidence: group.highConfidence }),
    reversedStatus: buildDecisionCalibration(reversed).groups[0]!.status };
}

const reportCases = [
  ["complete", null], ["renamed", null], ["valid-sheet", null], ["deleted", "TABLE_MISSING"],
  ["blank", "FIELD_REQUIRED"], ["total", "TOTAL_MISMATCH"], ["narrative", "NARRATIVE_MISMATCH"],
  ["placeholder", "PLACEHOLDER"], ["column", "TABLE_COLUMN"],
] as const;

function reports() {
  let invalid = 0, blocked = 0, missed = 0, falseBlocks = 0;
  const misses: string[] = [], inputs = [];
  for (const [name, expected] of reportCases) {
    const report = completeReport();
    const state = report.state;
    if (name === "renamed") state.values.projectName = "东部测试中心";
    if (name === "deleted") state.outline = { added: [], removed: ["t3"] };
    if (name === "blank") state.values.projectName = "";
    if (name === "total") state.edits = { "t3-r7-c1-p0": "12001" };
    if (name === "narrative") state.edits = { p117: "2025年购电11,999 kWh，支出10,000元。" };
    const sheet = ["valid-sheet","placeholder","column"].includes(name);
    const columns = ["项目","投资额"];
    const table = { name: "投资估算表", columns: name === "column" ? ["项目"] : columns,
      rows: [["照明", name === "placeholder" ? "【金额】" : "1000"]] };
    const required = [{ name: table.name, columns }];
    inputs.push(sheet ? [table, required] : [state, report.calculations]);
    const result = sheet ? validateNamedReportTables([table], required) : validateReport(report);
    let rejected = false;
    try { enforceReportValidation(result, "formal", "export", sheet ? "xlsx" : "word"); }
    catch (error) { if (!(error instanceof ReportPreflightError)) throw error; rejected = true; }
    if (rejected) blocked++;
    if (expected) {
      invalid++;
      if (!rejected) missed++;
      if (!rejected || !result.missing.some(row => row.code === expected)) misses.push(name);
    } else if (rejected) { falseBlocks++; misses.push(name); }
  }
  const total = reportCases.length;
  return { dataset: "formal-checklist-v1", digest: rsiDigest(reportCases, inputs), total, invalid, blocked,
    blockRate: blocked / total, missed, missRate: missed / invalid, falseBlocks, falseBlockRate: falseBlocks / (total - invalid), misses };
}

export async function evaluateRsi() {
  const report = { schemaVersion: 1, scope: "offline-only", extraction: await extraction(),
    routing: routing(), calibration: calibration(), reports: runOffline(reports) };
  return JSON.parse(JSON.stringify(report,
    (_, value) => typeof value === "number" ? Number(value.toFixed(10)) : value)) as typeof report;
}

export function baselineDifferences(expected: unknown, actual: unknown, field = ""): string[] {
  if (isDeepStrictEqual(expected, actual)) return [];
  if (expected && actual && typeof expected === "object" && typeof actual === "object" &&
      Array.isArray(expected) === Array.isArray(actual)) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    return [...keys].flatMap(key => baselineDifferences(Reflect.get(expected, key), Reflect.get(actual, key), field ? field + "." + key : key));
  }
  return [field + " " + JSON.stringify(expected) + " -> " + JSON.stringify(actual)];
}
