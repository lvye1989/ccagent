import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { energyHeadingText, energyOutlineEntries } from "../../web/energy-outline.js";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { normalizeEnergyValue } from "./agent.js";
import { exportEnergyProposal } from "./documents.js";
import { EnergyError } from "./energy-error.js";
import { currentTransformerInvestmentEdit, officeEditHash, OFFICE_DRAFT_TEMPLATE_VERSION, type StoredEnergy } from "./office-draft-migration.js";
import { paragraphFormulas } from "./office-mapping.js";
import { officeSurveyFields } from "./office-survey-form.js";
import { auditReportFields } from "./office-audit-report-fields.js";
import { buildAuditReport } from "./office-audit-report.js";
import type { StudyRun } from "./office-study.js";
import { officeTemplate } from "./template.js";
import type { EnergyCalculations, EnergyOutline, EnergyParagraphEdit, EnergyProjectInputDefault } from "./types.js";

type CompositionField = { id: string; value: string };
export type OfficeReportCompositionRequest =
  | { operation: "inspect"; section?: string; offset?: number }
  | { operation: "set_fields" | "compose"; fields?: CompositionField[] };
type CompositionContext = { signal: AbortSignal; assertCurrent: () => Promise<void> };
type EvaluateReport = (values: Record<string, string>, dependencies: Map<string, Set<string>>) => {
  calculations: EnergyCalculations;
  linkedValues: Record<string, string>;
  projectDefaults: Record<string, EnergyProjectInputDefault>;
};

type SharedTemplate = {
  version: string;
  publishedAt?: string;
  outline?: EnergyOutline;
  edits: Record<string, EnergyParagraphEdit>;
};
type CompositionDraft = { values: Record<string, string>; reportId?: string };

const fieldsById = new Map(officeTemplate.fields.map(field => [field.id, field]));
const surveyIds = new Set(officeSurveyFields.map(field => field.id));
const pageSize = 20;
const reportName = "办公楼合同能源管理报告.docx";
const outputId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const publicTemplate = { version: `bundled-${OFFICE_DRAFT_TEMPLATE_VERSION}`, edits: {} };

async function readStored<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(file, "utf8")) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw new EnergyError("报告编排资料无法读取。", 500, "ENERGY_REPORT_STORAGE");
  }
}

async function readSharedTemplate(file: string): Promise<SharedTemplate> {
  const template = await readStored<SharedTemplate>(file, publicTemplate);
  const edits = Object.fromEntries(Object.entries(template.edits).flatMap(([id, edit]) => {
    const revised = currentTransformerInvestmentEdit(id, edit);
    return revised === undefined ? [] : [[id, revised]];
  }));
  return { ...template, edits };
}

function checkFields(fields: CompositionField[] = []): Record<string, string> {
  if (!Array.isArray(fields) || fields.length > 60) throw new EnergyError("每次最多录入 60 个调研字段。");
  const values: Record<string, string> = {};
  for (const entry of fields) {
    const definition = entry && fieldsById.get(entry.id);
    if (!definition || !surveyIds.has(entry.id) || Object.hasOwn(values, entry.id) ||
      typeof entry.value !== "string" || entry.value.length > 3000 || entry.value.includes("\0")) {
      throw new EnergyError("请使用报告编排工具返回的调研字段编号。", 400, "ENERGY_REPORT_FIELD");
    }
    const value = entry.value.trim() ? normalizeEnergyValue(entry.value, definition) : "";
    if (value === undefined) throw new EnergyError(`请核对「${definition.label}」的数值或单位。`, 400, "ENERGY_REPORT_FIELD");
    values[entry.id] = value;
  }
  return values;
}

function mergeSurvey(survey: Record<string, string>, overrides: Record<string, string>) {
  return { ...Object.fromEntries(Object.entries(survey).filter(([id]) => surveyIds.has(id))), ...overrides };
}

function reportEntries(template: SharedTemplate) {
  return energyOutlineEntries(officeTemplate.blocks, template.outline, template.edits).filter(entry => !entry.removed);
}

function reportFields(entries: ReturnType<typeof reportEntries>, template: SharedTemplate, dependencies: Map<string, Set<string>>) {
  const fields = new Set<string>();
  const seen = new Set<string>();
  function collect(id: string) {
    if (seen.has(id)) return;
    seen.add(id);
    if (surveyIds.has(id)) fields.add(id);
    for (const dependency of dependencies.get(id) ?? []) collect(dependency);
  }
  for (const { block } of entries) {
    for (const paragraph of block.kind === "paragraph" ? [block] : block.rows.flat(2)) {
      const edit = paragraph.fixedText ? undefined : template.edits[paragraph.id];
      const parts = typeof edit === "string" ? [] : edit ?? paragraph.parts;
      for (const part of parts) if (typeof part !== "string") collect(part.field);
      for (const id of paragraph.formulas ?? []) if (!paragraphFormulas[paragraph.id]?.includes(id)) collect(id);
    }
  }
  return fields;
}

function selectedEntries(entries: ReturnType<typeof reportEntries>, section?: string) {
  if (!section) return entries;
  const start = entries.findIndex(({ heading, block }) => heading &&
    [block.id, heading.number, heading.title, energyHeadingText(heading)].includes(section));
  if (start < 0) throw new EnergyError("未找到该章节，请使用报告编排工具列出的编号或标题。", 404, "ENERGY_REPORT_SECTION");
  const end = entries.findIndex(({ heading }, index) => index > start && heading && heading.level <= entries[start]!.heading!.level);
  return entries.slice(start, end < 0 ? undefined : end);
}

function reusableTemplate(source: StoredEnergy): Pick<SharedTemplate, "outline" | "edits"> {
  const { state, reportParagraphHashes } = source;
  const identity = ["projectName", "owner", "projectAddress", "author"].flatMap(id => {
    const value = state.values[id]?.trim();
    return value && value.length >= 3 ? [value] : [];
  });
  const containsIdentity = (text: string) => identity.some(value => text.includes(value));
  const edits = Object.fromEntries(Object.entries(state.edits).filter(([id, edit]) => {
    const text = typeof edit === "string" ? edit : edit.filter(part => typeof part === "string").join("");
    return reportParagraphHashes?.[id] !== officeEditHash(edit) && !containsIdentity(text) && !/〔资料\d+〕/u.test(text);
  }));
  const outline = state.outline && {
    added: state.outline.added.map(item => ({
      ...item, title: identity.reduce((title, value) => title.replaceAll(value, "本项目"), item.title),
    })),
    removed: [...state.outline.removed],
  };
  return { edits, outline };
}

export class OfficeReportComposition {
  private readonly draftFile: string;
  private readonly outputDirectory: string;

  constructor(directory: string, private readonly templateFile: string, private readonly wordTemplate: string,
    private readonly evaluate: EvaluateReport) {
    this.draftFile = path.join(directory, "draft.json");
    this.outputDirectory = path.join(directory, "outputs");
  }

  async publish(source: StoredEnergy, ctx: CompositionContext) {
    const template = { ...reusableTemplate(source), version: randomUUID(), publishedAt: new Date().toISOString() };
    await withFileTransaction(this.templateFile, async () => {
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      await writeJsonAtomically(this.templateFile, template);
    });
    return { version: template.version, publishedAt: template.publishedAt,
      chapterCount: reportEntries(template).filter(entry => entry.heading).length };
  }

  private async inspect(request: Extract<OfficeReportCompositionRequest, { operation: "inspect" }>, survey: Record<string, string>, study?: StudyRun) {
    const template = await readSharedTemplate(this.templateFile);
    const draft = study ? { values: auditReportFields(study) } : await readStored<CompositionDraft>(this.draftFile, { values: {} });
    const entries = reportEntries(template);
    const offset = request.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new EnergyError("调研字段页码无效。");
    const values = study ? draft.values : mergeSurvey(survey, draft.values);
    const dependencies = new Map<string, Set<string>>();
    const defaults: Record<string, EnergyProjectInputDefault> = study ? {} : this.evaluate(values, dependencies).projectDefaults;
    const used = reportFields(selectedEntries(entries, request.section), template, dependencies);
    const fields = officeSurveyFields.filter(field => used.has(field.id));
    return { status: "inspected" as const, templateVersion: template.version, publishedAt: template.publishedAt,
      chapters: entries.flatMap(({ block, heading }) => heading ? [{ id: block.id, title: energyHeadingText(heading) }] : []),
      fields: fields.slice(offset, offset + pageSize).map(({ id, label, unit }) => ({
        id, label, unit, value: values[id]?.slice(0, 400) ?? "", defaultValue: defaults[id]?.value,
        requiresVerification: !values[id]?.trim() && defaults[id]?.requiresVerification ? true : undefined,
      })),
      nextOffset: offset + pageSize < fields.length ? offset + pageSize : undefined, reportId: draft.reportId };
  }

  async run(request: OfficeReportCompositionRequest, survey: Record<string, string>, ctx: CompositionContext, study?: StudyRun) {
    if (request.operation === "inspect") {
      const result = await this.inspect(request, survey, study);
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      return result;
    }
    if (request.operation !== "set_fields" && request.operation !== "compose") throw new EnergyError("未知的报告编排操作。");
    const updates = checkFields(request.fields);
    // A single-source audit must never inherit an earlier survey, manual composition draft or workbook defaults.
    if (study && (request.operation !== "compose" || request.fields?.length)) throw new EnergyError("审计比选只支持独立编排。", 400);
    const draftFile = study ? path.join(path.dirname(this.draftFile), "audit.json") : this.draftFile;
    return withFileTransaction(draftFile, async () => {
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      const draft = await readStored<CompositionDraft>(draftFile, { values: {} });
      draft.values = { ...draft.values, ...updates };
      if (request.operation === "set_fields") {
        await writeJsonAtomically(this.draftFile, draft);
        return { status: "updated" as const, updated: Object.keys(updates).length };
      }
      const template = await readSharedTemplate(this.templateFile);
      let missingFields: number;
      let result: Awaited<ReturnType<typeof exportEnergyProposal>>;
      let record: object;
      if (study) {
        if (template.outline?.added.length || template.outline?.removed.length || Object.keys(template.edits).length) {
          throw new EnergyError("当前工作区使用自定义编排模板，请在编辑方案中核对章节后生成。", 409);
        }
        const prepared = buildAuditReport(study);
        missingFields = prepared.pending.length;
        record = { values: prepared.fields, fingerprint: study.fingerprint, candidateId: prepared.candidateId,
          digest: study.digest, templateVersion: template.version, pending: prepared.pending };
        result = await exportEnergyProposal({ templatePath: this.wordTemplate, template: officeTemplate,
          calculations: {}, state: prepared.state, signal: ctx.signal,
          loadImage: async () => { throw new EnergyError("审计报告中未附工程图片。"); } }, "docx");
      } else {
        const values = study ? draft.values : mergeSurvey(survey, draft.values);
        const dependencies = new Map<string, Set<string>>();
        const { calculations, projectDefaults: defaults, linkedValues } = this.evaluate(values, dependencies);
        const resolved = { ...values, ...linkedValues };
        const used = reportFields(reportEntries(template), template, dependencies);
        missingFields = [...used].filter(id => !resolved[id]?.trim() || !values[id]?.trim() && defaults[id]?.requiresVerification).length;
        if (![...used].some(id => values[id]?.trim())) {
          throw new EnergyError("请上传调研资料或填写报告编排参数后再生成报告。", 400, "ENERGY_REPORT_SOURCES");
        }
        record = draft;
        result = await exportEnergyProposal({ templatePath: this.wordTemplate, template: officeTemplate, calculations,
          state: { revision: 0, values: resolved, edits: template.edits, outline: template.outline, exhibits: [],
            messages: [], conflicts: [], sources: [], savedAt: new Date().toISOString() },
          loadImage: async () => { throw new EnergyError("编排模板的图片不可用。"); }, signal: ctx.signal }, "docx");
      }
      const id = randomUUID();
      const destination = path.join(this.outputDirectory, `${id}.docx`);
      const temporary = `${destination}.tmp`;
      await mkdir(this.outputDirectory, { recursive: true, mode: 0o700 });
      try {
        await writeFile(temporary, result.bytes, { flag: "wx", mode: 0o600 });
        await ctx.assertCurrent();
        ctx.signal.throwIfAborted();
        await rename(temporary, destination);
        await writeJsonAtomically(draftFile, { ...record, reportId: id }).catch(async error => {
          await rm(destination, { force: true });
          throw error;
        });
      } finally { await rm(temporary, { force: true }); }
      return { status: "completed" as const, id, name: reportName, missingFields, generatedAt: new Date().toISOString(),
        templateVersion: template.version };
    });
  }

  async export(id: string, signal: AbortSignal) {
    if (!outputId.test(id)) throw new EnergyError("报告编号无效。");
    const bytes = await readFile(path.join(this.outputDirectory, `${id}.docx`), { signal }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new EnergyError("未找到报告文件。", 404, "ENERGY_REPORT_NOT_FOUND");
      throw error;
    });
    return { bytes, name: reportName, mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
  }

  async outputIds() {
    const entries = await readdir(this.outputDirectory, { withFileTypes: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
    return entries.flatMap(entry => {
      const id = path.basename(entry.name, ".docx");
      return entry.isFile() && entry.name.endsWith(".docx") && outputId.test(id) ? [id] : [];
    });
  }
}
