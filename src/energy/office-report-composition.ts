import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { energyHeadingText, energyOutlineEntries } from "../../web/energy-outline.js";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { normalizeEnergyValue, type EnergyAsk } from "./agent.js";
import { exportEnergyProposal, type EnergyWordFragments, type EnergyWordRenderCache } from "./documents.js";
import { EnergyError } from "./energy-error.js";
import type { EnergyFinance } from "./finance.js";
import { currentTransformerInvestmentEdit, officeEditHash, OFFICE_DRAFT_TEMPLATE_VERSION, type StoredEnergy } from "./office-draft-migration.js";
import { paragraphFormulas } from "./office-mapping.js";
import { officeSurveyFields } from "./office-survey-form.js";
import { auditReportFields } from "./office-audit-report-fields.js";
import { prepareAuditReport } from "./office-audit-report.js";
import { buildOfficeReportAnchorPack, selectOfficeReportAnchors, type OfficeReportAnchorPack, type OfficeReportMetric } from "./office-report-anchors.js";
import { renderOfficeReportBriefing } from "./office-report-briefing.js";
import { generateOfficeReport, type OfficeReportNarrativeCheck } from "./office-report.js";
import { effectiveOfficeReportBuilding, officeReportBuildingChecks, officeReportBuildingTypes, officeReportCalculationInputs, officeReportEdition,
  officeReportTemplateForBuilding, resolveOfficeReportVariants, runOfficeReportVariants,
  type OfficeReportVariant, type OfficeReportVariantRequest } from "./office-report-variants.js";
import { appendReportPreflightLog, buildReportChecklist, enforceReportValidation, ReportPreflightError, validateReport,
  type ReportChecklistQuality } from "./report-checklist.js";
import type { StudyRun } from "./office-study.js";
import type { StagedOfficeSurvey } from "./office-survey-staging.js";
import { officeTemplate } from "./template.js";
import type { EnergyCalculations, EnergyOutline, EnergyParagraphEdit, EnergyProjectInputDefault, EnergyState } from "./types.js";

type CompositionField = { id: string; value: string };
export type OfficeReportOutputFormat = "docx" | "pptx";
export type OfficeReportCompositionRequest =
  | { operation: "inspect"; section?: string; offset?: number }
  | { operation: "anchors"; reportId?: string; factIds?: string[] }
  | { operation: "preflight"; fields?: CompositionField[]; buildingType?: string }
  | { operation: "set_fields"; fields?: CompositionField[] }
  | { operation: "compose"; fields?: CompositionField[]; buildingType?: string; mode?: ReportChecklistQuality;
      variants?: OfficeReportVariantRequest[]; formats?: OfficeReportOutputFormat[]; narrative?: boolean; studyFingerprint?: string };
type CompositionContext = { signal: AbortSignal; assertCurrent: () => Promise<void>; ask?: EnergyAsk };
type EvaluateReport = (values: Record<string, string>, dependencies: Map<string, Set<string>>, financeValues?: Record<string, string>) => {
  calculations: EnergyCalculations;
  linkedValues: Record<string, string>;
  projectDefaults: Record<string, EnergyProjectInputDefault>;
  finance?: EnergyFinance;
};
type CompositionProject = { stored: StoredEnergy; loadSurvey: () => Promise<Readonly<Record<string, StagedOfficeSurvey>>> };

type SharedTemplate = {
  version: string;
  publishedAt?: string;
  outline?: EnergyOutline;
  edits: Record<string, EnergyParagraphEdit>;
};
type CompositionDraft = { values: Record<string, string>; reportId?: string; anchorFingerprint?: string;
  renderCache?: EnergyWordFragments; narrative?: NarrativeDraft };
type NarrativeDraft = { templateVersion: string; anchorFingerprint: string; buildingType?: string; edits: Record<string, EnergyParagraphEdit>;
  evidence: EnergyState["reportEvidence"]; signatures: Record<string, string>; checks: OfficeReportNarrativeCheck[] };
type OutputMetadata = { name: string; anchorFingerprint: string; formats: OfficeReportOutputFormat[] };
type OutputFile = { format: OfficeReportOutputFormat; bytes: Uint8Array };
type PreparedOutput = { id: string; metadata: OutputMetadata; files: OutputFile[] };

const fieldsById = new Map(officeTemplate.fields.map(field => [field.id, field]));
const surveyIds = new Set(officeSurveyFields.map(field => field.id));
const pageSize = 20;
const reportName = "办公楼合同能源管理报告.docx";
const outputId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const fingerprintPattern = /^[a-f0-9]{64}$/u;
const outputMimes = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const;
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

function checkFields(fields: CompositionField[] = []): { values: Record<string, string>; skippedFieldIds: string[] } {
  if (!Array.isArray(fields) || fields.length > 60) throw new EnergyError("每次最多录入 60 个调研字段。");
  const values: Record<string, string> = {};
  const seen = new Set<string>();
  const skippedFieldIds: string[] = [];
  for (const entry of fields) {
    const definition = entry && fieldsById.get(entry.id);
    if (!definition || !surveyIds.has(entry.id) || seen.has(entry.id) ||
      typeof entry.value !== "string" || entry.value.length > 3000 || entry.value.includes("\0")) {
      throw new EnergyError("请使用报告编排工具返回的调研字段编号。", 400, "ENERGY_REPORT_FIELD");
    }
    seen.add(entry.id);
    const input = entry.value.trim().replace(/^【([^】]*)】$/u, "$1").trim();
    if (/^(?:待核(?:实|定)?|待确认|待填|待补|待定|未知|未确认)$/u.test(input)) {
      skippedFieldIds.push(entry.id);
      continue;
    }
    const years = entry.id === "statisticsPeriod"
      ? /^([1-9]\d{3})(?:年度?)?\s*[-–—~至到]\s*([1-9]\d{3})(?:年度?)?$/u.exec(input.normalize("NFKC"))
      : null;
    let value = entry.value.trim() ? normalizeEnergyValue(entry.value, definition) : "";
    if (years && Number(years[2]) >= Number(years[1])) value = String(Number(years[2]) - Number(years[1]) + 1);
    if (value === undefined) throw new EnergyError(`请核对「${definition.label}」的数值或单位。`, 400, "ENERGY_REPORT_FIELD");
    values[entry.id] = value;
  }
  return { values, skippedFieldIds };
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

const candidateMetrics = [
  ["investment", "估算总投资", "元"],
  ["projectNpv", "全投资净现值", "元"],
  ["annualElectricitySaving", "年节电量", "kWh"],
  ["annualCarbonReduction", "年购电减碳量", "tCO₂"],
  ["staticPayback", "静态回收期", "年"],
] as const;

function reportMetrics(study?: StudyRun, finance?: EnergyFinance): OfficeReportMetric[] {
  if (!study) return (finance?.metrics ?? []).map(({ id, label, unit, value }) => ({ id: `finance.${id}`, label, unit, value, source: "项目财务测算" }));
  return study.candidates.flatMap(({ id, financialReview, metrics }) => {
    const numbers = [financialReview.totalInvestment, financialReview.projectNpv, metrics.annualElectricitySavingKwh,
      metrics.annualCarbonReductionTons, financialReview.staticPayback];
    return candidateMetrics.map(([key, label, unit], index) =>
      ({ id: `comparison.${id}.${key}`, label, unit, value: numbers[index] ?? null, source: `同一审计比选 · ${id}` }));
  });
}

function outputFormats(formats: OfficeReportOutputFormat[] = ["docx"]) {
  if (!Array.isArray(formats) || !formats.length || formats.length > 2 || new Set(formats).size !== formats.length ||
    formats.some(format => !Object.hasOwn(outputMimes, format))) throw new EnergyError("请选择 Word 或 PPT 汇报格式。");
  return formats;
}

function changedBlocks(cache: EnergyWordRenderCache) {
  return { rebuilt: cache.compiled, reused: cache.reused.length };
}

const problemFields = { p140: "heatingIssue", p141: "lightingIssue", p142: "electricityIssue",
  p143: "waterIssue", p144: "roofUtilization", p145: "distributionIssue" } as const;

function problemEvidence(state: EnergyState, anchors: OfficeReportAnchorPack) {
  return Object.fromEntries(Object.entries(problemFields).flatMap(([problemId, field]) => {
    const fact = anchors.facts[field];
    const edit = state.edits[problemId];
    const text = typeof edit === "string" ? edit : edit?.filter(part => typeof part === "string").join("") ?? "";
    const cited = state.reportEvidence?.find(chapter => chapter.chapterId === "p92")?.sources
      .filter(source => source.marker && text.includes(source.marker)).map(source => source.documentId) ?? [];
    if (fact?.status !== "confirmed" && !cited.length) return [];
    return [[problemId, [...(fact?.evidenceIds ?? []), ...cited]]];
  }));
}

export class OfficeReportComposition {
  private readonly draftFile: string;
  private readonly outputDirectory: string;
  private readonly anchorDirectory: string;
  private readonly preflightLog: string;

  constructor(directory: string, private readonly templateFile: string, private readonly wordTemplate: string,
    private readonly evaluate: EvaluateReport, private readonly declaredBuildingType?: string) {
    this.draftFile = path.join(directory, "draft.json");
    this.outputDirectory = path.join(directory, "outputs");
    this.anchorDirectory = path.join(directory, "anchors");
    this.preflightLog = path.join(directory, "preflight.json");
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

  async savedAuditWord(fingerprint: string) {
    const file = path.join(path.dirname(this.draftFile), "audit.json");
    const draft = await readStored<{fingerprint?:string;reportId?:string;anchorFingerprint?:string}>(file,{});
    if (draft.fingerprint !== fingerprint || !draft.reportId) return;
    const meta = await this.outputMetadata(draft.reportId);
    if (meta && meta.anchorFingerprint === draft.anchorFingerprint && meta.formats.includes("docx")) return draft.reportId;
  }

  private async inspect(request: Extract<OfficeReportCompositionRequest, { operation: "inspect" }>, survey: Record<string, string>, study?: StudyRun) {
    const template = await readSharedTemplate(this.templateFile);
    const draft = study ? { values: auditReportFields(study) } : await readStored<CompositionDraft>(this.draftFile, { values: {} });
    const entries = reportEntries(template);
    const offset = request.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new EnergyError("调研字段页码无效。");
    const values = study ? draft.values : mergeSurvey(survey, draft.values);
    const building = effectiveOfficeReportBuilding(undefined, this.declaredBuildingType, values.facilityUse);
    const dependencies = new Map<string, Set<string>>();
    const defaults: Record<string, EnergyProjectInputDefault> = study ? {} : this.evaluate(officeReportCalculationInputs(values, building), dependencies).projectDefaults;
    const selected = selectedEntries(entries, request.section);
    const used = reportFields(selected, template, dependencies);
    if (selected.some(({ block }) => block.id === "p99")) for (const { id } of building?.fields ?? []) used.add(id);
    const fields = officeSurveyFields.filter(field => used.has(field.id));
    return { status: "inspected" as const, templateVersion: template.version, publishedAt: template.publishedAt,
      buildingTypes: officeReportBuildingTypes(),
      declaredBuildingType: this.declaredBuildingType, effectiveBuildingType: building?.id,
      chapters: entries.flatMap(({ block, heading }) => heading ? [{ id: block.id, title: energyHeadingText(heading) }] : []),
      fields: fields.slice(offset, offset + pageSize).map(({ id, label, unit }) => ({
        id, label, unit, value: values[id]?.slice(0, 400) ?? "", defaultValue: defaults[id]?.value,
        requiresVerification: !values[id]?.trim() && defaults[id]?.requiresVerification ? true : undefined,
      })),
      nextOffset: offset + pageSize < fields.length ? offset + pageSize : undefined, reportId: draft.reportId };
  }

  async run(request: OfficeReportCompositionRequest, survey: Record<string, string>, ctx: CompositionContext, study?: StudyRun,
    project?: CompositionProject) {
    const start = performance.now();
    if (request.operation === "inspect") {
      const result = await this.inspect(request, survey, study);
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      return result;
    }
    if (request.operation === "anchors" && request.reportId !== undefined) {
      const metadata = await this.outputMetadata(request.reportId);
      const anchors = await readStored<OfficeReportAnchorPack | null>(this.anchorPath(metadata?.anchorFingerprint ?? ""), null);
      if (!anchors) throw new EnergyError("此报告没有可复用的事实锚点。", 404, "ENERGY_REPORT_ANCHORS");
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      return this.anchorReceipt(anchors, request.factIds);
    }
    const fields = request.operation === "anchors" ? undefined : request.fields;
    const { values: updates, skippedFieldIds } = checkFields(fields);
    const skippedFields = skippedFieldIds.length ? { skippedFieldIds } : {};
    // A single-source audit must never inherit an earlier survey, manual composition draft or workbook defaults.
    if (study && (request.operation === "set_fields" || fields?.length)) throw new EnergyError("审计比选只支持独立编排。", 400);
    const draftFile = study ? path.join(path.dirname(this.draftFile), "audit.json") : this.draftFile;
    const execute = async () => {
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      const draft = await readStored<CompositionDraft>(draftFile, { values: {} });
      draft.values = { ...draft.values, ...updates };
      if (request.operation === "anchors" && draft.anchorFingerprint) {
        const cached = await readStored<OfficeReportAnchorPack | null>(this.anchorPath(draft.anchorFingerprint), null);
        if (cached) return this.anchorReceipt(cached, request.factIds);
      }
      if (request.operation === "set_fields") {
        await writeJsonAtomically(this.draftFile, draft);
        return { status: "updated" as const, updated: Object.keys(updates).length, ...skippedFields };
      }
      const template = await readSharedTemplate(this.templateFile);
      if (study && (template.outline?.added.length || template.outline?.removed.length || Object.keys(template.edits).length)) {
        throw new EnergyError("当前工作区使用自定义编排模板，请在编辑方案中核对章节后生成。", 409);
      }
      const variants = request.operation === "compose" ? resolveOfficeReportVariants(request.variants) : undefined;
      const renderAudit = study && prepareAuditReport(study);
      const audit = renderAudit && renderAudit(variants?.[0]);
      const values = audit ? audit.fields : mergeSurvey(survey, draft.values);
      const building = effectiveOfficeReportBuilding(request.operation === "anchors" ? undefined : request.buildingType,
        this.declaredBuildingType, values.facilityUse);
      const dependencies = new Map<string, Set<string>>();
      const evaluated = study ? undefined : this.evaluate(officeReportCalculationInputs(values, building), dependencies, project?.stored.state.financeValues);
      const calculations = evaluated?.calculations ?? {};
      const defaults = evaluated?.projectDefaults ?? {};
      const resolved = { ...values, ...evaluated?.linkedValues };
      const generatedAt = new Date().toISOString();
      const conflicts = (project?.stored.state.conflicts ?? []).filter(item => !Object.hasOwn(draft.values, item.field));
      const state: EnergyState = audit?.state ?? { revision: 0, values: resolved, edits: template.edits, outline: template.outline,
        exhibits: [], messages: [], conflicts, sources: project?.stored.state.sources ?? [], savedAt: generatedAt };
      const defaultedFields = new Set(Object.keys(defaults).filter(id => !values[id]?.trim()));
      const anchors = buildOfficeReportAnchorPack({ values, linkedValues: evaluated?.linkedValues, calculations, defaultedFields,
        provenance: { ...project?.stored.provenance, ...Object.fromEntries(Object.keys(draft.values).map(id => [id, "已录入的编排字段"])) },
        conflicts, sources: state.sources, selections: project?.stored.surveyFieldSelections, survey: await project?.loadSurvey(),
        dependencies, metrics: reportMetrics(study, evaluated?.finance),
        archive: study?.input.sources.map(source => ({ documentId: source.id, name: study.audit!.fileName,
          locator: source.id, quote: source.title, scope: "p92" })) });
      if (request.operation === "anchors") return this.anchorReceipt(anchors, request.factIds);
      const wordTemplate = officeReportTemplateForBuilding(building);
      const checklist = buildReportChecklist(officeReportTemplateForBuilding(building, true), { profile: study ? "audit" : "proposal" });
      const preflight = { checklist, projectDefaults: defaults, inputValues: values, checks: officeReportBuildingChecks(values, building) };
      if (request.operation === "preflight") {
        const previous = draft.narrative?.anchorFingerprint === anchors.fingerprint && draft.narrative.templateVersion === template.version &&
          draft.narrative.buildingType === building?.id
          ? draft.narrative : undefined;
        const draftState = officeReportEdition({ ...state, reportEvidence: previous?.evidence,
          edits: { ...state.edits, ...previous?.edits } }, undefined, building, { audit: Boolean(study), anchors });
        return { status: "preflight" as const, templateVersion: template.version, anchorFingerprint: anchors.fingerprint,
          effectiveBuildingType: building?.id, ...skippedFields, ...validateReport({ template: wordTemplate, state: draftState, calculations, ...preflight,
            problemEvidence: problemEvidence(draftState, anchors) }) };
      }
      const used = reportFields(reportEntries(template), template, dependencies);
      for (const { id } of building?.fields ?? []) used.add(id);
      const hasSources = [...used].some(id => values[id]?.trim());
      if (!audit && !hasSources && request.mode !== "formal") {
        throw new EnergyError("请上传调研资料或填写报告编排参数后再生成报告。", 400, "ENERGY_REPORT_SOURCES");
      }
      const missingFields = audit?.pending.length ?? [...used].filter(id =>
        !resolved[id]?.trim() || !values[id]?.trim() && defaults[id]?.requiresVerification).length;
      const quality = request.mode ?? "draft";
      if (quality !== "formal" && quality !== "draft") throw new EnergyError("请选择草稿或正式出件。");
      const formats = outputFormats(request.formats);
      let narrative = draft.narrative;
      let baseState = state;
      if (request.narrative && !study && hasSources) {
        if (!ctx.ask) throw new EnergyError("请先在 CCAGENT 设置中配置可用的主模型。", 400, "ENERGY_MODEL_REQUIRED");
        const previous = narrative?.templateVersion === template.version && narrative.buildingType === building?.id ? narrative : undefined;
        const modelState = { ...state, reportEvidence: previous?.evidence, edits: { ...state.edits, ...previous?.edits } };
        const result = await generateOfficeReport({ request: "按当前项目事实撰写报告，说明现场问题与证据。", state: modelState, building,
          anchorPack: anchors, ask: ctx.ask, signal: ctx.signal, regenerate: new Set(Object.keys(previous?.edits ?? {})),
          previousSignatures: previous?.signatures });
        const edits = { ...previous?.edits };
        for (const id of result.reset) delete edits[id];
        Object.assign(edits, result.edits);
        narrative = { templateVersion: template.version, anchorFingerprint: anchors.fingerprint, buildingType: building?.id, edits,
          evidence: result.evidence, signatures: result.signatures, checks: result.checks };
        baseState = { ...state, edits: { ...state.edits, ...edits }, reportEvidence: result.evidence };
      }
      const rendered: EnergyWordFragments = {};
      const prepare = async (variant: OfficeReportVariant | undefined, pack: OfficeReportAnchorPack) => {
        ctx.signal.throwIfAborted();
        const selection = renderAudit && variant && variant !== variants?.[0] ? renderAudit(variant) : audit;
        const variantState = selection?.state ?? baseState;
        const edition = officeReportEdition(variantState, variant, building, { audit: Boolean(study), anchors: pack });
        const editionPreflight = { ...preflight, problemEvidence: problemEvidence(edition, pack),
          checks: [...preflight.checks, ...(request.narrative ? narrative?.checks ?? [] : []).map(item => ({
            code: item.code === "grounding" ? "NARRATIVE_GROUNDING" : "NARRATIVE_STRUCTURE", itemId: item.paragraphId,
            location: item.paragraphId, message: "生成文本曾触发核验，已重试或保留模板内容。", required: false,
          }))] };
        const check = { template: wordTemplate, state: edition, calculations, ...editionPreflight };
        const validation = validateReport(check);
        await appendReportPreflightLog(this.preflightLog, { validation, quality, phase: "assembly", variantId: variant?.id });
        enforceReportValidation(validation, quality, "assembly");
        const cache: EnergyWordRenderCache = { previous: draft.renderCache ?? {}, rendered, dependencies, compiled: [], reused: [] };
        const name = variant ? `合同能源报告（${variant.title}）`
          : building && !building.retainsOfficeTerms ? `${building.label}合同能源管理报告` : reportName.slice(0, -5);
        const files = await Promise.all(formats.map(async format => {
          const validation = validateReport(check);
          const checked = { quality, phase: "export" as const, variantId: variant?.id, format: format === "docx" ? "word" as const : "pptx" as const };
          let bytes: Uint8Array;
          try {
            if (format === "pptx") {
              enforceReportValidation(validation, quality, "export", "pptx");
              bytes = await renderOfficeReportBriefing(pack, { name, quality, variant, candidateId: selection?.candidateId, building });
            } else {
              const word = await exportEnergyProposal({ templatePath: this.wordTemplate, template: wordTemplate, calculations,
                state: edition, renderCache: cache, preflight: { quality, ...editionPreflight },
                loadImage: async () => { throw new EnergyError("编排模板的图片不可用。"); }, signal: ctx.signal }, format);
              bytes = word.bytes;
            }
          } catch (error) {
            if (error instanceof ReportPreflightError) await appendReportPreflightLog(this.preflightLog, { ...checked, validation: error.validation });
            throw error;
          }
          await appendReportPreflightLog(this.preflightLog, { ...checked, validation });
          return { format, bytes };
        }));
        const id = randomUUID();
        return { id, metadata: { name, anchorFingerprint: pack.fingerprint, formats }, files, variant, validation,
          candidateId: selection?.candidateId, compilation: changedBlocks(cache) };
      };
      const prepared = variants ? await runOfficeReportVariants(variants, anchors, prepare) : [await prepare(undefined, anchors)];
      await this.saveOutputs(prepared, anchors, draftFile, { values: audit ? values : draft.values,
        ...(audit && { fingerprint: study!.fingerprint, candidateId: prepared[0]!.candidateId, digest: study!.digest, pending: audit.pending }),
        templateVersion: template.version, anchorFingerprint: anchors.fingerprint, reportId: prepared[0]!.id,
        renderCache: formats.includes("docx") ? rendered : draft.renderCache, narrative }, ctx);
      const receipt = (output: typeof prepared[number]) => ({
        id: output.id, name: `${output.metadata.name}.${formats[0]}`, artifacts: formats.map(format => ({
          id: output.id, format, name: `${output.metadata.name}.${format}`,
        })), variant: output.variant, candidateId: output.candidateId, missingFields, quality, effectiveBuildingType: building?.id,
        preflight: { passed: output.validation.passed, missingCount: output.validation.missing.length, warningCount: output.validation.warnings.length },
        compilation: output.compilation, anchorFingerprint: anchors.fingerprint, generatedAt, templateVersion: template.version,
      });
      const elapsedMs = Math.round(performance.now() - start);
      return variants ? { status: "variants_completed" as const, reports: prepared.map(receipt), anchorFingerprint: anchors.fingerprint, elapsedMs, ...skippedFields }
        : { status: "completed" as const, ...receipt(prepared[0]!), elapsedMs, ...skippedFields };
    };
    return request.operation === "anchors" || request.operation === "preflight" ? execute() : withFileTransaction(draftFile, execute);
  }

  private anchorReceipt(pack: OfficeReportAnchorPack, factIds?: string[]) {
    const overview = ["projectName", "facilityUse", "buildingArea", "baselineYear", "baselineElectricity", "baselineWater", "annualElectricitySaving",
      "proposalAnnualCarbonSaving", "finance.projectNpv", "finance.equityNpv"];
    const metrics = Object.keys(pack.facts).filter(id => id.startsWith("comparison.")).slice(0, 15);
    const selected = selectOfficeReportAnchors(pack, { fields: factIds ?? [...overview, ...metrics], evidenceLimit: 6 });
    return { status: "anchors" as const, anchorFingerprint: pack.fingerprint, facts: selected.facts, evidence: selected.evidence };
  }

  private anchorPath(fingerprint: string) {
    if (!fingerprintPattern.test(fingerprint)) throw new EnergyError("此报告没有可复用的事实锚点。", 404, "ENERGY_REPORT_ANCHORS");
    return path.join(this.anchorDirectory, `${fingerprint}.json`);
  }

  private async saveOutputs(outputs: PreparedOutput[], anchors: OfficeReportAnchorPack, draftFile: string, draft: object, ctx: CompositionContext) {
    await mkdir(this.outputDirectory, { recursive: true, mode: 0o700 });
    await mkdir(this.anchorDirectory, { recursive: true, mode: 0o700 });
    const anchorFile = this.anchorPath(anchors.fingerprint);
    const staged = path.join(this.outputDirectory, `.batch-${randomUUID()}`);
    await mkdir(staged, { mode: 0o700 });
    const committed: string[] = [];
    try {
      for (const output of outputs) {
        const directory = path.join(staged, output.id);
        await mkdir(directory, { mode: 0o700 });
        for (const file of output.files) await writeFile(path.join(directory, `report.${file.format}`), file.bytes, { flag: "wx", mode: 0o600 });
        await writeJsonAtomically(path.join(directory, "metadata.json"), output.metadata);
      }
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      if (!await readStored<OfficeReportAnchorPack | null>(anchorFile, null)) await writeJsonAtomically(anchorFile, anchors);
      for (const output of outputs) {
        ctx.signal.throwIfAborted();
        const directory = path.join(this.outputDirectory, output.id);
        await rename(path.join(staged, output.id), directory);
        committed.push(directory);
      }
      ctx.signal.throwIfAborted();
      await writeJsonAtomically(draftFile, draft);
    } catch (error) {
      await Promise.all(committed.map(directory => rm(directory, { recursive: true, force: true })));
      throw error;
    } finally { await rm(staged, { recursive: true, force: true }); }
  }

  private outputMetadata(id: string) {
    if (!outputId.test(id)) throw new EnergyError("报告编号无效。");
    return readStored<OutputMetadata | null>(path.join(this.outputDirectory, id, "metadata.json"), null);
  }

  async export(id: string, signal: AbortSignal, format: string = "docx") {
    if (format !== "docx" && format !== "pptx") throw new EnergyError("请选择 Word 或 PPT 汇报格式。");
    const metadata = await this.outputMetadata(id);
    const file = metadata ? path.join(this.outputDirectory, id, `report.${format}`) : path.join(this.outputDirectory, `${id}.${format}`);
    const bytes = await readFile(file, { signal }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new EnergyError("未找到报告文件。", 404, "ENERGY_REPORT_NOT_FOUND");
      throw error;
    });
    return { bytes, name: metadata ? `${metadata.name}.${format}` : reportName, mimeType: outputMimes[format] };
  }

  async outputIds() {
    const entries = await readdir(this.outputDirectory, { withFileTypes: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
    const records = await Promise.all(entries.map(async entry => {
      const id = path.basename(entry.name, ".docx");
      if (entry.isFile() && entry.name.endsWith(".docx") && outputId.test(id)) return [id];
      if (entry.isDirectory() && outputId.test(entry.name) && (await this.outputMetadata(entry.name))?.formats.includes("docx")) return [entry.name];
      return [];
    }));
    return records.flat();
  }
}
