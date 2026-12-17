import { channel } from "node:diagnostics_channel";
import { capturedRequestId, isOfflineEvaluation, recordPreflight } from "./office-rsi-journal.js";
import { readFile } from "node:fs/promises";
import { energyExhibitOrder, energyOutlineEntries, type EnergyOutlineEntry } from "../../web/energy-outline.js";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { requiredReportFacts } from "./energy-required-fields.js";
import { parseFinanceNumber } from "./finance-math.js";
import type { ProposalAudit } from "./office-proposal-audit.js";
import type { EnergyCalculations, EnergyParagraph, EnergyProjectInputDefault, EnergyState, EnergyTable, EnergyTemplate } from "./types.js";

export type ReportChecklistQuality = "draft" | "formal";
type ReportChecklistProfile = "proposal" | "audit";
type Section = { id: string; number: string; title: string; level: number; parentId?: string; required: boolean };
type Table = {
  id: string; number?: string; title: string; captionId?: string; sectionId?: string; sectionNumber?: string;
  required: boolean; columns: { label: string; fixed: boolean }[]; rowWidths: number[];
};
type Field = { id: string; label: string; type: "number" | "text"; unit?: string; required: boolean; nonEmpty: boolean; locations: string[] };

export type ReportChecklist = { profile: ReportChecklistProfile; sections: Section[]; tables: Table[]; fields: Field[] };
export type ReportChecklistIssue = { code: string; itemId: string; location: string; message: string; expected?: string | number; actual?: string | number };
export type ReportValidation = { passed: boolean; missing: ReportChecklistIssue[]; warnings: ReportChecklistIssue[] };
export type ReportReviewRelation = { problemId: string; measureIds: readonly string[]; evidenceIds?: readonly string[] };
export type ReportReviewCheck = ReportChecklistIssue & { required?: boolean };
export type ReportPreflightOptions = {
  checklist?: ReportChecklist;
  projectDefaults?: Record<string, EnergyProjectInputDefault>;
  inputValues?: Record<string, string>;
  relations?: readonly ReportReviewRelation[];
  problemEvidence?: Readonly<Record<string, readonly string[]>>;
  contractClauses?: readonly string[];
  checks?: readonly ReportReviewCheck[];
};
type ReportInput = ReportPreflightOptions & { template: EnergyTemplate; state: EnergyState; calculations?: EnergyCalculations; audit?: ProposalAudit };

const optionalTables = new Set(["t20"]);
const auditOptionalTables = new Set(["t9", "t10", "t11", "t12", "t13", "t14", "t15", "t20", "tBenchmarkNonHeating", "tBenchmarkPerPerson"]);
const auditOptionalSections = new Set(["p136", "p168", "p171", "p174", "p178", "p180"]);
const problemMeasures = {
  proposal: { p140: ["p233"], p141: ["p184"], p142: ["p220", "p255"], p143: ["p209"], p144: ["p198"], p145: ["p244", "p220"] },
  audit: { p140: ["p255"], p141: ["p184"], p142: ["p220", "p255"], p143: ["p209", "p220"], p145: ["p244"] },
} as const;
const residue = /【[^】]*】|【|】|〔编写要点〕/u;
const unavailable = /^(?:[-—–]+|待核(?:实)?|待输入|未列明|暂无|未提供)$/u;
const captionPattern = /^(表|图)\s*([A-Z]|\d+)\s*[-－—]\s*(\d+)(?![.\d])/iu;
const referencePattern = /(?:表|图)\s*(?:[A-Z]|\d+)\s*[-－—]\s*\d+|第\s*\d+(?:[.．]\d+)*\s*[章节]/giu;
const contractClausePattern = /(?:《[^》]+合同》|合同)\s*(第\s*[\d零〇一二两三四五六七八九十百]+\s*条)/gu;

function sourceText(paragraph: EnergyParagraph) {
  return paragraph.parts.map(part => typeof part === "string" ? part : `【${part.field}】`).join("");
}

function captionNumber(text: string) {
  const match = captionPattern.exec(text.trim());
  return match && { key: `${match[1]}${match[2].toUpperCase()}-${match[3]}`, group: match[1] + match[2].toUpperCase(), ordinal: Number(match[3]) };
}

function paragraphs(entry: EnergyOutlineEntry) {
  return entry.block.kind === "paragraph" ? [entry.block] : entry.block.rows.flat(2);
}

export function buildReportChecklist(template: EnergyTemplate, { profile = "proposal" }: { profile?: ReportChecklistProfile } = {}): ReportChecklist {
  const entries = energyOutlineEntries(template.blocks);
  const sections: Section[] = [];
  const tables: Table[] = [];
  const active: Section[] = [];
  const locations = new Map<string, string[]>();
  let caption: EnergyParagraph | undefined;
  for (const entry of entries) {
    const { block, heading } = entry;
    if (heading) {
      active.length = heading.level - 1;
      const parentId = active.at(-1)?.id;
      const section: Section = { id: block.id, ...heading, parentId,
        required: Boolean(heading.number) && (profile === "proposal" || !auditOptionalSections.has(block.id) &&
          (heading.level < 3 || heading.number.startsWith("1.") || heading.number.startsWith("3.1."))) };
      sections.push(section);
      active.push(section);
    }
    if (block.kind === "table") {
      const label = caption && sourceText(caption);
      const section = active.at(-1);
      tables.push({ id: block.id, number: label ? captionNumber(label)?.key : undefined,
        title: label ?? `${section?.title ?? template.title}补充表`, captionId: caption?.id,
        sectionId: section?.id, sectionNumber: section?.number,
        required: !(profile === "audit" ? auditOptionalTables : optionalTables).has(block.id),
        columns: (block.rows[0] ?? []).map(cell => ({ label: cell.map(sourceText).join(" ").trim(),
          fixed: cell.every(p => p.parts.every(part => typeof part === "string")) })),
        rowWidths: block.rows.map(row => row.length) });
      caption = undefined;
    } else {
      caption = block.style === "caption" && captionNumber(sourceText(block))?.key.startsWith("表") ? block : undefined;
    }
    for (const paragraph of paragraphs(entry)) for (const part of paragraph.parts) {
      if (typeof part === "string") continue;
      const references = locations.get(part.field) ?? [];
      if (!references.includes(paragraph.id)) references.push(paragraph.id);
      locations.set(part.field, references);
    }
  }
  const requiredIds = new Set<string>(requiredReportFacts[profile]);
  const fields = template.fields.map((field): Field => ({ id: field.id, label: field.label,
    type: field.inputMode || field.automatic || field.unit ? "number" : "text", unit: field.unit,
    required: requiredIds.has(field.id), nonEmpty: requiredIds.has(field.id), locations: locations.get(field.id) ?? [] }));
  return { profile, sections, tables, fields };
}

function reportContent({ state, calculations }: ReportInput) {
  function fieldValue(id: string): string {
    const calculation = calculations?.[id];
    const value = calculation ? calculation.displayValue ?? calculation.value?.toString() : state.values[id];
    return value?.trim() ?? "";
  }
  function text(paragraph: EnergyParagraph) {
    const parts = (paragraph.fixedText ? undefined : state.edits[paragraph.id]) ?? paragraph.parts;
    return typeof parts === "string" ? parts : parts.map(part => typeof part === "string" ? part :
      fieldValue(part.field) || paragraph.inputFallbacks?.[part.field] || "").join("");
  }
  return { text, fieldValue };
}

function checkNumber(target: number, actual: number, tolerance: number) {
  return Number.isFinite(target) && Number.isFinite(actual) && Math.abs(target - actual) > tolerance;
}

function checkTableNumbers(tables: Map<string, EnergyTable>, text: ReturnType<typeof reportContent>["text"],
  fieldValue: ReturnType<typeof reportContent>["fieldValue"], issues: ReportChecklistIssue[]) {
  const cell = (id: string, row: number, col: number) => tables.get(id)?.rows[row]?.[col]?.map(text).join(" ").trim() ?? "";
  const number = (id: string, row: number, col: number, unit?: string) => parseFinanceNumber(cell(id, row, col), unit);
  function reconcile(id: string, row: number, column: number, expected: number, unit: string, tolerance = .005, basis = "分项合计") {
    const actual = number(id, row, column, unit);
    if (!checkNumber(expected, actual, tolerance)) return;
    issues.push({ code: "TOTAL_MISMATCH", itemId: id, location: `第${row + 1}行第${column + 1}列`,
      message: `表内数值与${basis}不一致。`, expected, actual });
  }
  for (const [id, totalRow, values, unit, baseline] of [
    ["t3", 7, [1, 4], "kWh", "baselineElectricity"], ["t4", 7, [1], "kWh", "baselineElectricity"],
    ["t5", 7, [1, 4], "m³", "baselineWater"],
  ] as const) {
    if (!tables.has(id)) continue;
    const items = Array.from({ length: totalRow - 1 }, (_, i) => i + 1).flatMap(row => values.map(col => number(id, row, col, unit)));
    reconcile(id, totalRow, 1, items.reduce((sum, value) => sum + value, 0), unit, .005 * (items.length + 1));
    reconcile(id, totalRow, 1, parseFinanceNumber(fieldValue(baseline), unit), unit, .005, "报告基准值");
  }
  for (const [id, column] of [["t11", 2], ["t14", 2]] as const) {
    const last = (tables.get(id)?.rows.length ?? 0) - 1;
    if (last <= 1) continue;
    const components = Array.from({ length: last - 1 }, (_, i) => number(id, i + 1, column, "元"));
    reconcile(id, last, column, components.reduce((sum, value) => sum + value, 0), "元", .005 * last);
    if (id === "t14") {
      reconcile(id, last, column, parseFinanceNumber(fieldValue("proposalTotalInvestment"), "元"), "元", .005, "报告总投资");
      const subtotal = parseFinanceNumber(cell("t15", 8, 6), "元");
      reconcile(id, last, column, subtotal + (components.at(-1) ?? NaN), "元", .01, "分项节能减碳汇总表与预备费之和");
    }
  }
}

function checkNarrativeNumbers(entries: Map<string, { entry: EnergyOutlineEntry }>, text: ReturnType<typeof reportContent>["text"],
  fieldValue: ReturnType<typeof reportContent>["fieldValue"], profile: ReportChecklistProfile, issues: ReportChecklistIssue[]) {
  const amount = "([+-]?[\\d,]+(?:\\.\\d+)?)\\s*";
  const targets = [
    ["p117", "baselineElectricity", "historyElectricityKwh3", "kWh", `(?:年购电|年用电量)\\s*${amount}kWh`],
    ["p117", "baselineElectricityCost", "historyElectricityCost3", "元", `(?:电费|支出)\\s*${amount}元`],
    ["p125", "baselineWater", "historyWaterM33", "m³", `(?:基准年用水)\\s*${amount}m[³3]`],
    ["p125", "baselineWaterCost", "historyWaterCost3", "元", `(?:水费)\\s*${amount}元`],
    ["p259", "proposalTotalInvestment", "", "元", `(?:投资估算为|项目总投资)\\s*${amount}元`],
    ["p271", "proposalTotalInvestment", "", "元", `项目总投资\\s*${amount}元`],
  ] as const;
  for (const [id, proposalField, auditField, unit, pattern] of targets) {
    const block = entries.get(id)?.entry.block;
    const field = profile === "audit" ? auditField : proposalField;
    if (block?.kind !== "paragraph" || !field) continue;
    const actual = parseFinanceNumber(new RegExp(pattern, "u").exec(text(block))?.[1], unit);
    const expected = parseFinanceNumber(fieldValue(field), unit);
    if (checkNumber(expected, actual, .005)) issues.push({ code: "NARRATIVE_MISMATCH", itemId: id,
      location: `${id} / ${field}`, message: "正文数字与核定字段或表格不一致。", expected, actual });
  }
}

export function validateReport(input: ReportInput): ReportValidation {
  const { template, state, audit, checks, projectDefaults, inputValues } = input;
  const checklist = input.checklist ?? buildReportChecklist(template);
  const missing: ReportChecklistIssue[] = [], warnings: ReportChecklistIssue[] = [];
  const add = (required: boolean, code: string, itemId: string, location: string, message: string) =>
    (required ? missing : warnings).push({ code, itemId, location, message });
  const { text, fieldValue } = reportContent(input);
  const entries = energyOutlineEntries(template.blocks, state.outline, state.edits).filter(entry => !entry.removed);
  const byId = new Map(entries.map((entry, index) => [entry.block.id, { entry, index }]));
  const tableById = new Map(entries.flatMap(({ block }) => block.kind === "table" ? [[block.id, block] as const] : []));
  const paragraphIds = new Set(entries.flatMap(paragraphs).map(p => p.id));
  const sectionById = new Map(checklist.sections.map(section => [section.id, section]));
  const sectionAt = new Map<string, string>();
  const bodyBySection = new Map<string, boolean>();
  let currentSection: string | undefined;
  let previousLevel = 0;
  for (const { block, heading } of entries) {
    if (heading && block.kind === "paragraph") {
      const level = Number(block.style.at(-1));
      if (level > previousLevel + 1) add(true, "SECTION_LEVEL", block.id, heading.number, "标题跳过父级层级。");
      previousLevel = level;
      currentSection = block.id;
      bodyBySection.set(block.id, false);
    } else if (currentSection) {
      sectionAt.set(block.id, currentSection);
      if (block.kind === "table" || text(block).trim()) bodyBySection.set(currentSection, true);
    }
  }
  let previousSection = -1;
  for (const section of checklist.sections) {
    const found = byId.get(section.id);
    const heading = found?.entry.heading;
    const location = `${section.number} ${section.title}`.trim();
    if (!heading) { add(section.required, "SECTION_MISSING", section.id, location, "缺少模板章节。"); continue; }
    if (found.index < previousSection || heading.level !== section.level) add(section.required, "SECTION_ORDER", section.id, location, "模板章节顺序或层级有误。");
    previousSection = Math.max(previousSection, found.index);
    if (!bodyBySection.get(section.id) && !entries.slice(found.index + 1, found.index + 2).some(entry => (entry.heading?.level ?? 0) > heading.level)) {
      add(section.required, "SECTION_EMPTY", section.id, location, "章节正文为空。");
    }
  }
  for (const required of checklist.tables) {
    const table = tableById.get(required.id);
    const location = `${required.sectionNumber ?? ""} ${required.title}`.trim();
    if (!table) { add(required.required, "TABLE_MISSING", required.id, location, "缺少模板表格。"); continue; }
    if (required.sectionId && sectionAt.get(table.id) !== required.sectionId) {
      add(required.required, "TABLE_SECTION", table.id, location, "表格位置与模板章节不一致。");
    }
    if (table.rows.length !== required.rowWidths.length || table.rows.some((row, index) => row.length !== required.rowWidths[index])) {
      add(required.required, "TABLE_SHAPE", table.id, location, "表格缺少必备行或列，或行列结构与模板不一致。");
    }
    if (required.captionId) {
      const caption = byId.get(required.captionId);
      const position = byId.get(table.id)!.index;
      if (!caption || caption.entry.block.kind !== "paragraph" || !captionNumber(text(caption.entry.block))) {
        add(required.required, "TABLE_CAPTION_MISSING", table.id, location, "表格缺少编号和标题。");
      } else if (position !== caption.index + 1) {
        add(required.required, "TABLE_ORDER", table.id, location, "表格与对应表题的先后顺序不一致。");
      }
    }
    const header = table.rows[0] ?? [];
    required.columns.forEach(({ fixed, label }, index) => {
      if (!fixed) return;
      const value = header[index]?.map(text).join(" ").trim();
      if (!value || checklist.profile === "proposal" && value.normalize("NFKC") !== label.normalize("NFKC")) {
        add(required.required, "TABLE_COLUMN", table.id, `${location} 第${index + 1}列`, `表头缺少「${label}」或内容已改变。`);
      }
    });
  }
  for (const field of checklist.fields) {
    const value = fieldValue(field.id);
    const location = field.locations[0] ?? field.label;
    if (!field.required) continue;
    if (!value || unavailable.test(value) || residue.test(value) || projectDefaults?.[field.id]?.requiresVerification && !inputValues?.[field.id]?.trim()) {
      add(true, "FIELD_REQUIRED", field.id, location, `必填字段「${field.label}」未填写或待核实。`);
    } else if (field.type === "number" && !Number.isFinite(parseFinanceNumber(value, field.unit))) {
      add(true, "FIELD_TYPE", field.id, location, `必填字段「${field.label}」需要有效数值。`);
    }
  }
  checkReferences(entries, state, checklist, byId, sectionById, text, input.contractClauses, add);
  checkTableNumbers(tableById, text, fieldValue, missing);
  checkNarrativeNumbers(byId, text, fieldValue, checklist.profile, missing);
  for (const check of audit?.checks ?? []) if (check.status === "failed") {
    add(true, "TOTAL_MISMATCH", check.field, checklist.fields.find(field => field.id === check.field)?.locations[0] ?? check.field, "投资或预备费汇总复算不一致。");
  }
  checkProblemMeasures(input, byId, paragraphIds, checklist, text, add);
  for (const { required, ...check } of checks ?? []) (required === false ? warnings : missing).push(check);
  return { passed: missing.length === 0, missing, warnings };
}

type NamedTable = { name: string; columns: readonly string[]; rows: readonly (readonly unknown[])[] };
type RequiredTable = { name: string; columns?: readonly string[]; minimumRows?: number; optional?: boolean };

export function validateNamedReportTables(tables: readonly NamedTable[], requirements: readonly RequiredTable[],
  checks: readonly ReportReviewCheck[] = []): ReportValidation {
  const missing: ReportChecklistIssue[] = [], warnings: ReportChecklistIssue[] = [];
  const byName = new Map(tables.map(table => [table.name, table]));
  for (const item of requirements) {
    const issues = item.optional ? warnings : missing;
    const table = byName.get(item.name);
    const fail = (code: string, location: string, message: string) => issues.push({ code, itemId: item.name, location, message });
    if (!table) { fail("TABLE_MISSING", item.name, "缺少必备表格。"); continue; }
    if (tables.filter(entry => entry.name === item.name).length !== 1) fail("TABLE_ORDER", item.name, "表格名称重复。");
    if (!table.columns.length || table.columns.some(column => !column.trim())) fail("TABLE_COLUMN", item.name, "表格含空白列标题。");
    for (const required of item.columns ?? []) if (!table.columns.includes(required)) {
      fail("TABLE_COLUMN", `${item.name} · ${required}`, "表格缺少必备列。");
    }
    if (table.rows.length < (item.minimumRows ?? 1)) fail("TABLE_ROW", item.name, "表格缺少必备数据行。");
    for (const [index, row] of table.rows.entries()) {
      if (row.length > table.columns.length) fail("TABLE_SHAPE", `${item.name} 第${index + 1}条`, "数据列数超过表头列数。");
      if (row.some(value => typeof value === "string" && residue.test(value))) {
        fail("PLACEHOLDER", `${item.name} 第${index + 1}条`, "表格存在未替换的占位符。");
      }
      if (row.some(value => typeof value === "number" && !Number.isFinite(value))) {
        fail("FIELD_TYPE", `${item.name} 第${index + 1}条`, "表格存在无效数值。");
      }
    }
  }
  for (const { required, ...check } of checks) (required === false ? warnings : missing).push(check);
  return { passed: missing.length === 0, missing, warnings };
}

type AddIssue = (required: boolean, code: string, itemId: string, location: string, message: string) => void;

function checkProblemMeasures(input: ReportInput, byId: Map<string, { entry: EnergyOutlineEntry }>, paragraphIds: Set<string>,
  checklist: ReportChecklist, text: ReturnType<typeof reportContent>["text"], add: AddIssue) {
  const supplied = new Set(input.relations?.map(relation => relation.problemId));
  for (const relation of input.relations ?? []) {
    if (!paragraphIds.has(relation.problemId) || !relation.measureIds.length || relation.measureIds.some(id => !paragraphIds.has(id))) {
      add(true, "PROBLEM_MEASURE", relation.problemId, relation.problemId, "项目问题没有对应的有效措施段落。");
    }
    if (!relation.evidenceIds?.length) add(false, "PROBLEM_EVIDENCE", relation.problemId, relation.problemId, "问题与措施缺少可追溯证据。");
  }
  const templateIds = new Set(input.template.blocks.map(block => block.id));
  for (const [problemId, measures] of Object.entries(problemMeasures[checklist.profile])) {
    if (!templateIds.has(problemId) || supplied.has(problemId)) continue;
    const block = byId.get(problemId)?.entry.block;
    const actualNumbers = measures.flatMap((id: string) => byId.get(id)?.entry.heading?.number ?? []);
    if (block?.kind !== "paragraph" || !text(block).trim() || !actualNumbers.length) {
      add(true, "PROBLEM_MEASURE", problemId, problemId, "问题段落缺失，或它对应的措施章节已被移除。");
      continue;
    }
    const cited = [...text(block).matchAll(/第\s*(3\.\d+)(?:\.\d+)?\s*节/gu)].map(match => match[1]);
    if (!cited.some(number => actualNumbers.includes(number))) {
      add(cited.length > 0, "PROBLEM_MEASURE", problemId, problemId, "问题段落应明确引用对应的措施章节。");
    }
    if (input.problemEvidence?.[problemId]?.length === 0) {
      add(false, "PROBLEM_EVIDENCE", problemId, problemId, "问题与措施缺少可追溯证据。");
    }
  }
}

function checkReferences(entries: EnergyOutlineEntry[], state: EnergyState, checklist: ReportChecklist,
  byId: Map<string, { entry: EnergyOutlineEntry; index: number }>, sectionById: Map<string, Section>,
  text: ReturnType<typeof reportContent>["text"], contractClauses: ReportPreflightOptions["contractClauses"], add: AddIssue) {
  const captions = new Set<string>();
  const ordinals = new Map<string, number>();
  function addCaption(content: string, id: string) {
    const label = captionNumber(content);
    if (!label) return;
    if (captions.has(label.key) || label.ordinal !== (ordinals.get(label.group) ?? 0) + 1) {
      add(true, "NUMBER_ORDER", id, label.key, "表图编号重复、乱序或不连续。");
    }
    captions.add(label.key);
    ordinals.set(label.group, label.ordinal);
  }
  const exhibits = new Map<string, typeof state.exhibits>();
  for (const exhibit of energyExhibitOrder(entries, state.exhibits)) {
    const group = exhibits.get(exhibit.after) ?? [];
    group.push(exhibit);
    exhibits.set(exhibit.after, group);
    if (exhibit.kind !== "image" && (!exhibit.columns.length || !exhibit.rows.length || exhibit.rows.some(row => row.length !== exhibit.columns.length))) {
      add(true, "EXHIBIT_SHAPE", exhibit.id, exhibit.title, "附表或图表缺少完整的行列。 ");
    }
    if (residue.test(exhibit.title) || exhibit.kind !== "image" && exhibit.rows.some(row => row.some(cell => residue.test(cell)))) {
      add(true, "PLACEHOLDER", exhibit.id, exhibit.title, "附表或图表存在未替换的占位符。");
    }
  }
  function attached(after: string) {
    for (const exhibit of exhibits.get(after) ?? []) if (exhibit.kind !== "image") addCaption(exhibit.title, exhibit.id);
    exhibits.delete(after);
  }
  const headings = new Set(entries.flatMap(entry => entry.heading?.number ? [entry.heading.number] : []));
  const imageCount = state.exhibits.filter(exhibit => exhibit.kind === "image").length;
  for (let i = 1; i <= imageCount; i++) captions.add(`图${i}`);
  for (const entry of entries) {
    for (const paragraph of paragraphs(entry)) {
      if (entry.block.kind === "paragraph" && paragraph.style === "caption") addCaption(text(paragraph), paragraph.id);
      if (paragraph.id !== entry.block.id) attached(paragraph.id);
    }
    attached(entry.block.id);
  }
  for (const group of exhibits.values()) for (const exhibit of group) {
    add(false, "EXHIBIT_ANCHOR", exhibit.id, exhibit.title, "附表或图表原锚点不在正文中。");
    if (exhibit.kind !== "image") addCaption(exhibit.title, exhibit.id);
  }
  const originalHeadingNumbers = new Map([...sectionById.values()].map(section => [section.number, section]));
  const captionIds = new Set(checklist.tables.flatMap(table => table.captionId ? [table.captionId] : []));
  const citationsByChapter = new Map((state.reportEvidence ?? []).map(chapter => [chapter.chapterId,
    new Set(chapter.sources.flatMap(source => source.marker && source.name.trim() && source.locator.trim() ? [source.marker.replace(/\s/gu, "")] : []))]));
  const approvedClauses = new Set(contractClauses?.map(clause => clause.replace(/\s/gu, "")));
  let chapterId = "";
  for (const entry of entries) for (const paragraph of paragraphs(entry)) {
    if (entry.heading?.level === 1) chapterId = entry.block.id;
    const content = text(paragraph);
    const edit = paragraph.fixedText ? undefined : state.edits[paragraph.id];
    if (residue.test(content)) {
      // A calculated review marker is allowed for an optional value. Literal template slots in edits are not.
      const authored = typeof edit === "string" ? edit : (edit ?? paragraph.parts).filter(part => typeof part === "string").join("");
      if (residue.test(authored) || residue.test(content.replaceAll("【待核】", ""))) {
        add(true, "PLACEHOLDER", paragraph.id, paragraph.id, "正文或表格存在未替换的占位符。");
      }
    }
    if (entry.heading || entry.block.kind === "paragraph" && paragraph.style === "caption" || captionIds.has(paragraph.id)) continue;
    for (const match of content.matchAll(/〔资料\s*\d+〕/gu)) if (!citationsByChapter.get(chapterId)?.has(match[0].replace(/\s/gu, ""))) {
      add(true, "EVIDENCE_REFERENCE", paragraph.id, paragraph.id, `资料引用 ${match[0]} 找不到本章对应依据。`);
    }
    for (const [, clause] of content.matchAll(contractClausePattern)) if (!approvedClauses.has(clause.replace(/\s/gu, ""))) {
      add(contractClauses !== undefined, "CONTRACT_CLAUSE_REFERENCE", paragraph.id, paragraph.id, `合同引用「${clause}」待与核定合同条文核对。`);
    }
    // Only line references under the report's own chapter range are internal. Audit prose often names tables in cited external documents.
    const local = checklist.profile === "audit" ? content.replace(/[^。]*(?:审计报告|原表|PDF)[^。]*(?:。|$)/gu, "") : content;
    for (const match of local.matchAll(referencePattern)) {
      const value = match[0].replace(/\s+/gu, "").replaceAll("．", ".");
      if (value.startsWith("第")) {
        const number = value.slice(1, -1);
        const expected = originalHeadingNumbers.get(number);
        const linked = expected && byId.get(expected.id)?.entry.heading?.number;
        if (!headings.has(number) || edit === undefined && linked && linked !== number) {
          add(checklist.profile === "proposal" && Boolean(expected), "SECTION_REFERENCE", paragraph.id, paragraph.id, `章节引用「${value}」需与当前目录核对。`);
        }
      } else if (!captions.has(captionNumber(value)?.key ?? value)) {
        const internal = checklist.tables.some(table => table.number === captionNumber(value)?.key);
        add(checklist.profile === "proposal" && internal, "TABLE_REFERENCE", paragraph.id, paragraph.id, `表图引用「${value}」找不到对应编号。`);
      }
    }
  }
}

const preflightEvents = channel("ccagent.energy.report.preflight");
type Phase = "assembly" | "export";
type Format = "word" | "xlsx" | "pptx";
type ReportPreflightLogRecord = { phase: Phase; quality: ReportChecklistQuality; validation: ReportValidation; variantId?: string; format?: Format };
type ReportPreflightLogEntry = Omit<ReportPreflightLogRecord, "validation"> & { at: string; validation: ReportValidation; requestId?: string };
const recent: { quality: ReportChecklistQuality; phase: Phase; format: Format; blocked: boolean; issues: string[] }[] = [];

export async function readReportPreflightLog(file: string): Promise<ReportPreflightLogEntry[]> {
  try { return JSON.parse(await readFile(file, "utf8")) as ReportPreflightLogEntry[]; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function appendReportPreflightLog(file: string, { validation, ...record }: ReportPreflightLogRecord) {
  return withFileTransaction(file, async () => {
    const entries = await readReportPreflightLog(file);
    const publicIssue = ({ code, itemId, location, message }: ReportChecklistIssue) => ({ code, itemId, location, message });
    entries.push({ ...record, requestId: capturedRequestId(), at: new Date().toISOString(), validation: { passed: validation.passed,
      missing: validation.missing.map(publicIssue), warnings: validation.warnings.map(publicIssue) } });
    await writeJsonAtomically(file, entries.slice(-40));
  });
}

export function reportPreflightMetrics() {
  const byIssue = new Map<string, number>();
  for (const record of recent) for (const key of new Set(record.issues)) byIssue.set(key, (byIssue.get(key) ?? 0) + 1);
  return { checks: recent.length, blocked: recent.filter(record => record.blocked).length,
    commonIssues: [...byIssue].map(([issue, count]) => ({ issue, count })).sort((a, b) => b.count - a.count || a.issue.localeCompare(b.issue)).slice(0, 20) };
}

export class ReportPreflightError extends EnergyError {
  constructor(readonly validation: ReportValidation) {
    super("报告预检未通过，请按缺失清单补齐并重新出件。", 409, "ENERGY_REPORT_PREFLIGHT");
  }
}

export function enforceReportValidation(validation: ReportValidation, quality: ReportChecklistQuality, phase: Phase, format: Format = "word") {
  const blocked = quality === "formal" && !validation.passed;
  const issues = [...validation.missing, ...validation.warnings].map(issue => `${issue.code}:${issue.itemId}`);
  const event = { quality, phase, format, blocked, issues };
  if (!isOfflineEvaluation()) {
    recordPreflight(event);
    recent.push(event);
    if (recent.length > 256) recent.shift();
    if (preflightEvents.hasSubscribers) preflightEvents.publish(event);
  }
  if (blocked) throw new ReportPreflightError(validation);
  return validation;
}

export function assertReportPreflight(input: ReportInput, quality: ReportChecklistQuality, phase: Phase) {
  return enforceReportValidation(validateReport(input), quality, phase);
}
