import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { getPlatformHome } from "../platform/account.js";
import type { AuditArchiveSource, AuditProcessingRun } from "../services/data/audit-report-processing.js";
import { energyHeadingText, energyOutlineEntries } from "../../web/energy-outline.js";
import { OfficeProductDatabase } from "./office-product-database.js";
import { officeTemplate } from "./template.js";
import { exportEnergyProposal } from "./documents.js";
import { exportEnergyFinance } from "./finance-export.js";
import { officeChatMode, routeOfficeToolRequest } from "./office-chat-intent.js";
import { officeChatParagraphText } from "./office-chat-edits.js";
import { energyReportComposeTool } from "../tools/energyReportComposeTool.js";
import { OfficeStudy } from "./office-study.js";
import { OfficeHeatSourceComparison } from "./office-heat-source-comparison.js";
import { OfficeReportComposition, type OfficeReportCompositionRequest } from "./office-report-composition.js";
import { EnergyError } from "./energy-error.js";
import { officeSurveyFields } from "./office-survey-form.js";
import { evaluateOfficeAgentWorkflow } from "./office-agent-workflow.js";
import { approveOfficeDatabaseBaseline, buildOfficeDatabaseBaseline } from "./office-database-baseline.js";
import { OfficeProjectExecution } from "./office-project-execution.js";
import { isOfficeSurveySearchRequest } from "./office-survey-search.js";
import { OfficeLibrary } from "./office-library.js";
import { OfficeSurveyStaging } from "./office-survey-staging.js";
import { migrateOfficeDraft, OFFICE_DRAFT_TEMPLATE_VERSION, type StoredEnergy } from "./office-draft-migration.js";
import { RainfallDatabase } from "./rainfall-database.js";
import { WeatherDatabase } from "./weather-database.js";
import { OfficeProjectWeather } from "./office-project-weather.js";
import { OfficeProjectRainfall } from "./office-project-rainfall.js";
import type {
  EnergyChatProgress, EnergyImage, EnergyImportProgress, EnergySnapshot, OfficeChatMode,
} from "./types.js";
import {
  draftInput, setValues, progressId, energyWorkspaceFolder, type SourceUpload,
  type ImportProgressUpdate, type ChatProgressUpdate, importFields, retiredProjectMode, surveyValues,
  surveyInputIds, type Context, type Body, checkedText, checkRevision, paragraphs, sourceLimit, fieldById,
  checkedUploads, checkedMap, financeFields, validateProposalInputs, surveyWritableFields, differentValues, equivalent,
  anchor, appendMessage, exhibitLimit,
} from "./office-workbench-input.js";
import { publicEnergySnapshot, evaluateEnergy, evaluateSurvey } from "./office-proposal-evaluation.js";
import { OfficeMeasurementService } from "./office-measurement-service.js";
import { OfficeSurveyImport } from "./office-survey-import.js";
import { OfficeProposalEditor, archiveCitation } from "./office-proposal-editor.js";
import { evaluateAuditedProposal, requireConsistentProposal } from "./office-proposal-audit.js";
import { OfficeProjectLibrary } from "./office-project-library.js";

export { OfficeEnergyTasks } from "./office-task-catalog.js";
export { publicEnergySnapshot } from "./office-proposal-evaluation.js";
export { EnergyError } from "./energy-error.js";
export { ENERGY_DRAFT_LIMIT, ENERGY_REQUEST_LIMIT, ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS, ENERGY_IMPORT_REQUEST_TIMEOUT_MS, type ProjectRainfallOffer } from "./office-workbench-input.js";

const calculationWorkerId = randomUUID();
const baselineAuditFields = /^(?:baselineYear|electricity(?:Kwh|Cost|Month\d+)|water(?:M3|Cost|Month\d+)|(?:measuredBaselineHeat|heat)Gj|heatCost|gasM3|gasoline(?:L|Cost)|(?:domestic|nonDomestic|green)WaterM3)$/u;
type SurveyTransferSkip = "unverified" | "existing" | "field_conflict" | "year_conflict" | "year_missing";

export class EnergyWorkbench {
  private readonly folder: string;
  private readonly file: string;
  private readonly surveyStaging: OfficeSurveyStaging;
  private readonly library: OfficeLibrary;
  private readonly projectLibrary: OfficeProjectLibrary;
  private readonly reportComposition: OfficeReportComposition;
  readonly products: OfficeProductDatabase;
  readonly rainfall: RainfallDatabase;
  private readonly projectRainfall: OfficeProjectRainfall;
  readonly projectWeather: OfficeProjectWeather;
  readonly study: OfficeStudy;
  readonly heatSourceComparison: OfficeHeatSourceComparison;
  readonly execution: OfficeProjectExecution;
  private readonly survey: OfficeSurveyImport;
  private readonly editor: OfficeProposalEditor;
  private readonly measurements: OfficeMeasurementService;
  private latestImport?: { id: string; progress: EnergyImportProgress };
  private latestChat?: { id: string; progress: EnergyChatProgress };

  constructor(accountHome: string, private readonly workspace: string, private readonly webRoot: string, taskId?: string) {
    if (taskId !== undefined && !progressId.test(taskId)) throw new EnergyError("合同能源任务编号无效。");
    this.folder = energyWorkspaceFolder(accountHome, workspace, taskId);
    this.file = path.join(this.folder, "office.json");
    this.surveyStaging = new OfficeSurveyStaging(path.join(this.folder, "survey-staging"));
    this.library = new OfficeLibrary(path.join(this.folder, "project-library"));
    const database = path.join(energyWorkspaceFolder(accountHome, workspace), "database");
    this.products = new OfficeProductDatabase(path.join(database, "products.json"));
    this.rainfall = new RainfallDatabase(path.join(database, "rainfall.json"), workspace);
    this.projectWeather = new OfficeProjectWeather(this.folder, new WeatherDatabase(path.join(database, "weather.json")), () => this.read());
    this.study = new OfficeStudy(this.folder, workspace);
    this.heatSourceComparison = new OfficeHeatSourceComparison(this.folder);
    this.execution = new OfficeProjectExecution(this.folder, workspace, () => this.databaseBaseline(), this.rainfall);
    this.projectRainfall = new OfficeProjectRainfall(this.folder, this.rainfall, () => this.read());
    this.survey = new OfficeSurveyImport(workspace, this.surveyStaging, this.library);
    this.editor = new OfficeProposalEditor(webRoot, this.library, this.products, this.survey);
    this.measurements = new OfficeMeasurementService(this.file, this.rainfall, () => this.read(), stored => this.snapshot(stored));
    const templateKey = path.basename(energyWorkspaceFolder(accountHome, workspace));
    this.reportComposition = new OfficeReportComposition(path.join(this.folder, "report-composition"),
      path.join(getPlatformHome(), "energy-report-templates", `${templateKey}.json`),
      path.join(webRoot, "energy", "office-template.docx"),
      (values, dependencies) => evaluateEnergy(values, {}, dependencies, false));
    this.projectLibrary = new OfficeProjectLibrary(this.folder, this.library, this.reportComposition, this.survey, () => this.read());
  }

  importProgress(id: string | null): EnergyImportProgress | null {
    return id && this.latestImport?.id === id ? this.latestImport.progress : null;
  }

  chatProgress(id: string | null): EnergyChatProgress | null {
    return id && this.latestChat?.id === id ? this.latestChat.progress : null;
  }

  private startImport(id: unknown, files: SourceUpload[]): ImportProgressUpdate {
    if (id === undefined) return () => {};
    if (typeof id !== "string" || !progressId.test(id)) throw new EnergyError("调研资料导入编号无效。");
    const now = new Date().toISOString();
    const job = { id, progress: { totalFiles: files.length, fileIndex: 1, fileName: files[0]!.name,
      completedFiles: 0, filled: 0, phase: "reading", startedAt: now, updatedAt: now } satisfies EnergyImportProgress };
    this.latestImport = job;
    return update => { Object.assign(job.progress, update, { updatedAt: new Date().toISOString() }); };
  }

  private startChat(id: unknown, mode: OfficeChatMode): ChatProgressUpdate | undefined {
    if (id === undefined) return undefined;
    if (typeof id !== "string" || !progressId.test(id)) throw new EnergyError("方案处理编号无效。");
    const now = new Date().toISOString();
    const job = { id, progress: { mode, phase: "preparing", startedAt: now, updatedAt: now } satisfies EnergyChatProgress };
    this.latestChat = job;
    return update => { Object.assign(job.progress, update, { updatedAt: new Date().toISOString() }); };
  }

  private async read(): Promise<StoredEnergy> {
    try { return migrateOfficeDraft(JSON.parse(await readFile(this.file, "utf8")) as StoredEnergy, officeTemplate); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new EnergyError("方案草稿无法读取，请检查账户目录。", 500, "ENERGY_STORAGE");
      return {
        templateVersion: OFFICE_DRAFT_TEMPLATE_VERSION,
        state: { revision: 0, values: {}, edits: {}, exhibits: [], messages: [], conflicts: [], sources: [], savedAt: null },
        evidence: {}, provenance: {},
      };
    }
  }

  private async snapshot({ state, provenance }: StoredEnergy): Promise<EnergySnapshot> {
    const { rainwater, waterSaving, lightingOptimization, monitoringPlatform, solarPv, transformerEfficiency, ...publicState } = state;
    return { template: officeTemplate, state: publicState, ...(rainwater ? { rainwater } : {}), ...(waterSaving ? { waterSaving } : {}),
      ...(lightingOptimization && { lightingOptimization }),
      ...(monitoringPlatform && { monitoringPlatform }),
      ...(solarPv && { solarPv }),
      ...(transformerEfficiency && { transformerEfficiency }),
      ...evaluateAuditedProposal(state.values, state.financeValues, provenance), products: (await this.products.list()).items, surveyFields: officeSurveyFields,
      surveySources: Object.fromEntries(importFields.flatMap(({ id }) => state.values[id] && provenance[id] ? [[id, provenance[id]]] : [])) };
  }

  async view(projectMode = false): Promise<EnergySnapshot> {
    if (projectMode) retiredProjectMode();
    return this.snapshot(await this.read());
  }

  private workflowState({ state, provenance, agentReview }: StoredEnergy) {
    return evaluateOfficeAgentWorkflow(state.revision, surveyValues(state.values), provenance,
      state.conflicts.filter(conflict => surveyInputIds.has(conflict.field)), agentReview);
  }

  async agentWorkflow() {
    return this.workflowState(await this.read()).workflow;
  }

  private baselineInput({ state, provenance, databaseBaselines }: StoredEnergy) {
    return { revision: state.revision, values: surveyValues(state.values), provenance,
      conflicts: state.conflicts.filter(conflict => surveyInputIds.has(conflict.field)), versions: databaseBaselines };
  }

  async databaseBaseline() {
    return buildOfficeDatabaseBaseline(this.baselineInput(await this.read()));
  }

  projectRainfallOffer(signal: AbortSignal) {
    return this.projectRainfall.projectRainfallOffer(signal);
  }

  acquireProjectRainfall(...args: Parameters<OfficeProjectRainfall["acquireProjectRainfall"]>) {
    return this.projectRainfall.acquireProjectRainfall(...args);
  }

  async confirmDatabaseBaseline(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      const input = this.baselineInput(stored);
      const version = approveOfficeDatabaseBaseline(input, body);
      if (version !== stored.databaseBaselines?.at(-1)) {
        (stored.databaseBaselines ??= []).push(version);
        stored.state.revision++;
        await writeJsonAtomically(this.file, stored);
      }
      return buildOfficeDatabaseBaseline(this.baselineInput(stored));
    });
  }

  async confirmAgentWorkflow(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    if (Object.keys(body).some(key => key !== "revision" && key !== "reviewer")) {
      throw new EnergyError("核验请求包含无效字段。");
    }
    const reviewer = checkedText(body.reviewer, "核验人姓名", 80);
    if (/[\u0000-\u001f\u007f]/u.test(reviewer)) throw new EnergyError("核验人姓名无效。");
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      const { fingerprint, workflow } = this.workflowState(stored);
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      if (workflow.status === "verified" && stored.agentReview?.reviewer === reviewer
        && stored.agentReview.inputRevision === body.revision) return workflow;
      checkRevision(body.revision, stored.state.revision);
      if (workflow.status === "verified") return workflow;
      if (workflow.status === "resolve-conflicts") {
        throw new EnergyError("请先处理调研资料中的冲突，再确认基础数据。", 409, "ENERGY_WORKFLOW_CONFLICT");
      }
      if (workflow.status === "needs-data") {
        const fields = workflow.fields.filter(field => field.issue).map(field => field.label);
        throw new EnergyError(`请先补齐或修正调研字段：${fields.join("、")}。`, 409, "ENERGY_WORKFLOW_DATA");
      }
      const reviewedAt = new Date().toISOString();
      stored.agentReview = { reviewer, reviewedAt, inputRevision: stored.state.revision, fingerprint, fields: workflow.fields };
      stored.state.revision++;
      await writeJsonAtomically(this.file, stored);
      return { ...workflow, revision: stored.state.revision, status: "verified" as const, review: { reviewer, reviewedAt } };
    });
  }

  async composeReport(request: OfficeReportCompositionRequest, ctx: Pick<Context, "signal" | "assertCurrent">) {
    const { state } = await this.read();
    const result = await this.reportComposition.run(request, state.values, ctx);
    if (result.status !== "completed") return result;
    const completed = await this.reportComposition.export(result.id, ctx.signal);
    const archived = await this.projectLibrary.archiveGeneratedReport(this.library, completed, state.values.projectName, ctx);
    return { ...result, projectDocumentId: archived.id };
  }

  async composeStudyReport(fingerprint: string, ctx: Pick<Context, "signal" | "assertCurrent">) {
    if (!/^[0-9a-f]{64}$/u.test(fingerprint)) throw new EnergyError("请先选择审计比选版本。", 400);
    const study = await this.study.read(fingerprint);
    if (!study?.audit || study.status !== "draft") throw new EnergyError("请先完成当前任务的审计报告比选。", 409);
    const assertCurrent = async () => {
      await ctx.assertCurrent();
      if (!await this.study.read(fingerprint)) throw new EnergyError("当前比选版本已失效。", 409);
    };
    const context = {
      cwd: this.workspace, abortSignal: ctx.signal,
      composeEnergyReport: (request: OfficeReportCompositionRequest) =>
        this.reportComposition.run(request, {}, { signal: ctx.signal, assertCurrent }, study),
    };
    const inspect = await energyReportComposeTool.call({ operation: "inspect" }, context);
    if (inspect.isError) throw new EnergyError(String(inspect.content), 422);
    const output = await energyReportComposeTool.call({ operation: "compose" }, context);
    if (output.isError) throw new EnergyError(String(output.content), 422);
    if (typeof output.content !== "string") throw new EnergyError("报告编排未返回有效结果。", 502);
    const result = JSON.parse(output.content) as { id: string; templateVersion: string; missingFields: number; name: string };
    await assertCurrent();
    const completed = await this.reportComposition.export(result.id, ctx.signal);
    const archived = await this.projectLibrary.archiveGeneratedReport(this.library, completed, study.input.projectName, { signal: ctx.signal, assertCurrent });
    return { ...result, projectDocumentId: archived.id, fingerprint, tool: energyReportComposeTool.name };
  }

  exportComposedReport(id: string, signal: AbortSignal) {
    return this.reportComposition.export(id, signal);
  }

  async publishReportTemplate(expectedRevision: unknown, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return withFileTransaction(this.file, async () => {
      const source = await this.read();
      checkRevision(expectedRevision, source.state.revision);
      if (!source.state.savedAt) throw new EnergyError("请先确认保存当前方案，再发布报告模板。", 409, "ENERGY_NOT_SAVED");
      return this.reportComposition.publish(source, ctx);
    });
  }

  async hasProtectedContent(): Promise<boolean> {
    const { state } = await this.read();
    return Boolean(state.savedAt || Object.keys(state.edits).length || state.exhibits.length ||
      Object.keys(state.financeValues ?? {}).length || state.outline?.added.length || state.outline?.removed.length ||
      state.reportEvidence?.length);
  }

  async agentSessionId(projectMode: boolean, connect?: (existing: string | null) => Promise<string>): Promise<string | null> {
    if (projectMode) retiredProjectMode();
    const sessionId = (stored: StoredEnergy) => {
      const id = stored.agentSessions?.standard;
      return typeof id === "string" && progressId.test(id) ? id : null;
    };
    if (!connect) return sessionId(await this.read());
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      const existing = sessionId(stored);
      const id = await connect(existing);
      if (id !== existing) {
        stored.agentSessions = { ...stored.agentSessions, standard: id };
        await writeJsonAtomically(this.file, stored);
      }
      return id;
    });
  }

  async agentContext(projectMode: boolean, { section, query }: { section?: string; query?: string }, allowProposal = true) {
    if (section && !allowProposal) throw new EnergyError("仅管理员可以查看编辑方案中的章节。", 403, "ENERGY_ADMIN_REQUIRED");
    if (projectMode) retiredProjectMode();
    const stored = await this.read();
    const snapshot = await this.snapshot(stored);
    const { template, state, calculations, linkedValues, surveySources, projectDefaults } = allowProposal ? snapshot : publicEnergySnapshot(snapshot);
    const entries = energyOutlineEntries(template.blocks, state.outline, state.edits).filter(entry => !entry.removed);
    const chapters = entries.flatMap(entry => entry.heading ? [energyHeadingText(entry.heading)] : []);
    const found = section ? entries.findIndex(entry => entry.heading &&
      [entry.heading.number, entry.heading.title, energyHeadingText(entry.heading)].includes(section)) : -1;
    const level = found >= 0 ? entries[found]!.heading!.level : 0;
    const end = found >= 0 ? entries.findIndex((entry, index) => index > found && entry.heading && entry.heading.level <= level) : -1;
    const paragraphs = found >= 0 ? entries.slice(found, end === -1 ? undefined : end).flatMap(({ block }) =>
      block.kind === "paragraph" ? [block] : block.rows.flat(2)) : [];
    const terms = query?.normalize("NFKC").toLowerCase().split(/[,，、\s]+/u).filter(Boolean) ?? [];
    const values = { ...state.values, ...linkedValues };
    const metric = (id: string) => calculations[id]?.displayValue ?? calculations[id]?.value ?? calculations[id]?.estimate ?? null;
    const matches = template.fields.filter(field => terms.length
      ? terms.every(term => [field.id, field.label, ...(field.aliases ?? [])].join(" ").normalize("NFKC").toLowerCase().includes(term))
      : ["projectName", "projectAddress", "buildingArea", "baselineYearUsed", "solarAnnualElectricityUsedKwh"].includes(field.id));
    const fields = matches.slice(0, 36).map(({ id, label, unit }) => {
      const calc = calculations[id];
      const reference = !state.values[id]?.trim() ? projectDefaults[id] : undefined;
      return { id, label, unit, value: calc ? metric(id) : values[id]?.slice(0, 320) ?? null,
        basis: calc?.value == null ? calc?.estimateBasis : undefined,
        source: surveySources[id] ?? (reference ? "项目默认值" : undefined),
        ...(reference && { defaultBasis: reference.description, sources: reference.sources,
          requiresVerification: reference.requiresVerification }) };
    });
    const rendered = paragraphs.map(paragraph => officeChatParagraphText(paragraph, state.edits[paragraph.id])
      .replace(/\{\{field:([\w.-]+)\}\}/gu, (_, id: string) => String(calculations[id] ? metric(id) ?? "待核" : values[id] ?? "待输入")));
    const text = rendered.join("\n");
    const sources = query ? (await this.library.search(query, { limit: 5, enabledOnly: true })).map(archiveCitation) : [];
    const workflow = this.workflowState(stored).workflow;
    return { title: values.projectName || template.title, chapters, fields, sources,
      surveyVerification: { status: workflow.status,
        fieldsToCheck: workflow.fields.filter(field => field.issue).map(({ label, issue }) => ({ label, issue })),
        conflicts: workflow.conflicts.map(conflict => conflict.label),
        confirmation: "需要人工签认时，在当前对话中调用调研数据核验工具。" },
      ...(section && { section: found >= 0 ? energyHeadingText(entries[found]!.heading!) : section,
        text: text.slice(0, 9000), truncated: text.length > 9000, found: found >= 0 }) };
  }

  async syncToken(): Promise<string> {
    try {
      const file = await lstat(this.file, { bigint: true });
      return `${calculationWorkerId}:${file.ino}:${file.mtimeNs}:${file.size}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return calculationWorkerId;
      throw error;
    }
  }

  libraryList() {
    return this.projectLibrary.libraryList();
  }
  databaseProjects(ctx: Pick<Context, "signal" | "assertCurrent">, administrator = false) {
    return this.projectLibrary.databaseProjects(ctx, administrator);
  }
  databaseSurveySources(query = "", limit = sourceLimit) {
    return this.projectLibrary.databaseSurveySources(query, limit);
  }
  librarySearch(query: string, administrator = false, enabledOnly = false) {
    return this.projectLibrary.librarySearch(query, administrator, enabledOnly);
  }
  libraryAsset(id: string, kind: string, administrator = false) {
    return this.projectLibrary.libraryAsset(id, kind, administrator);
  }
  libraryRemove(id: unknown, ctx: Context, administrator = false) {
    return this.projectLibrary.libraryRemove(id, ctx, administrator);
  }
  libraryToggle(body: Body, ctx: Context, administrator = false) {
    return this.projectLibrary.libraryToggle(body, ctx, administrator);
  }
  libraryAdd(body: Body, ctx: Context) {
    return this.projectLibrary.libraryAdd(body, ctx);
  }
  archiveAuditReport(source: AuditArchiveSource, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.projectLibrary.archiveAuditReport(source, ctx);
  }
  libraryGraph(body: Body, projectMode = false, allowProposal = true) {
    return this.projectLibrary.libraryGraph(body, projectMode, allowProposal);
  }

  async calculate(body: Body, projectMode = false) {
    if (projectMode) retiredProjectMode();
    const values = checkedMap(body.values, fieldById, "字段", 3000);
    const { state, provenance } = await this.read();
    validateProposalInputs(values, state.values);
    const sources = Object.fromEntries(Object.keys(values).map(id => [id,
      state.values[id] === values[id] ? provenance[id] ?? "" : "本次编辑 · 未保存"]));
    const financeValues = body.financeValues === undefined ? {} : checkedMap(body.financeValues, financeFields, "测算参数", 3000);
    return evaluateAuditedProposal(values, financeValues, sources);
  }

  calculateSurvey(body: Body) {
    const values = checkedMap(body.values, surveyWritableFields, "调研字段", 3000);
    return evaluateSurvey(values);
  }

  async fillSurveyFromAudit(run: AuditProcessingRun, { signal, assertCurrent }: Pick<Context, "signal" | "assertCurrent">) {
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      const { state, provenance } = stored;
      const unresolved = new Set(state.conflicts.filter(conflict => conflict.resolved === undefined).map(conflict => conflict.field));
      const accepted = run.fields.filter(field => field.status === "accepted" && field.reviewable && field.evidence);
      const auditedValues = new Map<string, string>();
      const auditedConflicts = new Set<string>();
      for (const { fieldId, value } of accepted) {
        const previous = auditedValues.get(fieldId);
        if (previous !== undefined && !equivalent(previous, value)) auditedConflicts.add(fieldId);
        auditedValues.set(fieldId, value);
      }
      const conflictingYears = new Set(["baselineYear", "historyYear1", "historyYear2", "historyYear3"].filter(id => {
        const existing = state.values[id]?.trim();
        const audited = auditedValues.get(id);
        return unresolved.has(id) || auditedConflicts.has(id) || Boolean(existing && audited && !equivalent(existing, audited));
      }));
      const skippedFields: { id: string; label: string; reason: SurveyTransferSkip }[] = [];
      const result = { revision: state.revision, applied: 0, alreadyPresent: 0, skippedExisting: 0,
        skippedUnverified: 0, skippedConflict: 0, skippedFields };
      function skip(id: string, reason: SurveyTransferSkip) {
        skippedFields.push({ id, label: surveyWritableFields.get(id)?.label ?? id, reason });
        if (reason === "unverified") result.skippedUnverified++;
        else if (reason === "existing") result.skippedExisting++;
        else result.skippedConflict++;
      }
      const acceptedRows = new Set(accepted);
      for (const field of run.fields) if (!acceptedRows.has(field)) skip(field.fieldId, "unverified");
      const baseline = state.values.baselineYear?.trim() || auditedValues.get("baselineYear")
        || state.values.historyYear3?.trim() || auditedValues.get("historyYear3");
      for (const { fieldId, value, evidence, periodYear } of accepted) {
        const field = surveyWritableFields.get(fieldId);
        if (!field || field.archiveOnly || !evidence || !value.trim() || value.length > 3000 || value.includes("\0")) {
          skip(fieldId, "unverified");
          continue;
        }
        if (unresolved.has(fieldId) || auditedConflicts.has(fieldId)) {
          skip(fieldId, "field_conflict");
          continue;
        }
        const historicalYear = /^history[A-Za-z]+([1-3])$/u.exec(fieldId)?.[1];
        const yearField = historicalYear ? `historyYear${historicalYear}` : baselineAuditFields.test(fieldId) ? "baselineYear" : undefined;
        const isDatedMonth = periodYear !== undefined && /^(?:electricity|water)Month\d+$/u.test(fieldId);
        if (yearField && conflictingYears.has(yearField) || isDatedMonth && baseline && !equivalent(baseline, String(periodYear))) {
          skip(fieldId, "year_conflict");
          continue;
        }
        const existing = state.values[fieldId]?.trim();
        if (existing && equivalent(existing, value)) {
          result.alreadyPresent++;
          continue;
        }
        const sourceYear = isDatedMonth ? baseline : yearField && auditedValues.get(yearField)?.trim();
        if (yearField && yearField !== fieldId && !sourceYear) {
          skip(fieldId, "year_missing");
          continue;
        }
        if (existing) {
          skip(fieldId, "existing");
          continue;
        }
        const section = evidence.section.replace(/\s+/gu, " ").trim().slice(0, 160);
        const location = evidence.page === undefined ? `第 ${evidence.startLine}–${evidence.endLine} 行` : `第 ${evidence.page} 页`;
        const table = evidence.table && !section.includes(evidence.table) ? evidence.table : undefined;
        state.values[fieldId] = value;
        provenance[fieldId] = `${run.name}（${[location, table, section].filter(Boolean).join(" · ")}）`;
        result.applied++;
      }
      await assertCurrent();
      signal.throwIfAborted();
      if (result.applied) {
        state.savedAt = null;
        delete state.surveySavedAt;
        result.revision = ++state.revision;
        await writeJsonAtomically(this.file, stored);
      }
      return result;
    });
  }

  async mutate(action: string, body: Body, ctx: Context, projectMode = false): Promise<EnergySnapshot> {
    if (projectMode || action === "project-plan" || action === "project-generate" || action === "chat" && body.quick !== undefined) retiredProjectMode();
    if (action === "chat") ctx = { ...ctx, officeToolRoute: routeOfficeToolRequest(body.message) };
    const measurement = await this.measurements.dispatch(action, body, ctx);
    if (measurement) return measurement;
    const stored = await this.read();
    const { state } = stored;
    checkRevision(body.revision, state.revision);
    const message = action === "chat" ? checkedText(body.message, "对话内容", 8000) : "";
    const requestedMode = ctx.officeToolRoute?.kind === "query" ? "query" : message ? officeChatMode(message) : undefined;
    const online = message && isOfficeSurveySearchRequest(message);
    const chatMode = online && requestedMode !== "report" ? "survey-search" : requestedMode;
    const fillFromSearch = /补齐|补全|补填|填入|填写|回填|写入|更新|补充到/u.test(message);
    const queryOnly = /(?:只|仅)(?:需|做)?(?:联网|上网)?(?:查|搜索|查询|看)|只读|(?:不要|无需|先别|不用)(?:修改|补齐|补全|填写|填入|回填)/u.test(message);
    const readOnly = chatMode === "query" || chatMode === "survey-search" && (!fillFromSearch || queryOnly);
    const working = readOnly ? structuredClone(stored) : stored;
    const previousValues = state.surveySavedAt ? { ...state.values } : undefined;
    if (action === "survey-save" && body.values !== undefined) {
      const values = checkedMap(body.values, surveyWritableFields, "调研字段", 3000);
      const retained = Object.fromEntries(Object.entries(state.values).filter(([id]) => !surveyInputIds.has(id)));
      setValues(working, { ...retained, ...values });
    } else if (action !== "survey-save" && action !== "survey-clear") {
      draftInput(working, body);
    }
    const staged = new Map<string, Buffer>();
    const files = action === "import" ? checkedUploads(body.files, false) : undefined;
    const progress = files ? this.startImport(body.importId, files) : undefined;
    const chatProgress = chatMode ? this.startChat(body.chatId, chatMode) : undefined;
    const previousBatches = new Set(Object.values(stored.surveyBatches ?? {}));
    let batch: string | undefined;
    let committed = false;
    try {
      switch (action) {
        case "save": if (body.confirm === true) state.savedAt = new Date().toISOString(); break;
        case "survey-save": state.surveySavedAt = new Date().toISOString(); break;
        case "survey-clear": {
          for (const id of surveyInputIds) {
            if (Object.hasOwn(state.values, id)) state.savedAt = null;
            delete state.values[id];
            delete stored.provenance[id];
          }
          state.conflicts = state.conflicts.filter(conflict => !surveyInputIds.has(conflict.field));
          delete state.surveySavedAt;
          break;
        }
        case "import": {
          batch = await this.surveyStaging.begin();
          await this.survey.import(stored, files!, batch, ctx, progress!, body.archiveToLibrary === true);
          break;
        }
        case "media": {
          const after = anchor(state, body.after);
          for (const file of checkedUploads(body.files, true)) state.exhibits.push(this.editor.image(after, path.parse(file.name).name, file.mimeType as EnergyImage["mimeType"], file.bytes, staged));
          state.savedAt = null;
          break;
        }
        case "visualize": await this.editor.visualize(state, body, ctx); break;
        case "chat": {
          const after = typeof body.after === "string" ? body.after : undefined;
          if (chatMode === "survey-search") {
            const lookup = await this.editor.lookupSurvey(working, message, ctx, chatProgress, !readOnly);
            appendMessage(state, "user", message);
            appendMessage(state, "assistant", lookup.reply, lookup.links);
            break;
          }
          const lookup = online ? await this.editor.lookupSurvey(working, message, ctx, chatProgress, fillFromSearch && !queryOnly) : undefined;
          const reply = await this.editor.chat(working, message, chatMode!, after, ctx, staged, chatProgress);
          appendMessage(state, "user", message, undefined, true);
          appendMessage(state, "assistant", lookup ? `${reply}\n\n${lookup.reply}` : reply, lookup?.links, true);
          break;
        }
        case "product": await this.editor.addProduct(state, anchor(state, body.after), body.productId, staged); break;
        case "resolve": this.survey.resolve(stored, body); break;
        case "remove-exhibit": {
          const id = checkedText(body.id, "插入内容", 80);
          state.exhibits = state.exhibits.filter(item => item.id !== id);
          state.savedAt = null;
          break;
        }
        default: throw new EnergyError("未知的方案操作。", 404);
      }
      if (action !== "survey-save" && previousValues && differentValues(previousValues, state.values)) delete state.surveySavedAt;
      if (state.exhibits.length > exhibitLimit) throw new EnergyError("方案的图片和图表数量已达上限。请移除不需要的内容后重试。");
      progress?.({ phase: "applying" });
      chatProgress?.({ phase: "applying" });
      ctx.signal.throwIfAborted();
      await withFileTransaction(this.file, async () => {
        checkRevision(body.revision, (await this.read()).state.revision);
        await ctx.assertCurrent();
        ctx.signal.throwIfAborted();
        await this.writeImages(staged);
        ctx.signal.throwIfAborted();
        if (chatMode === "report") {
          const file = await this.proposalDocument(stored, "docx", ctx.signal);
          await this.projectLibrary.archiveGeneratedReport(this.projectLibrary.proposalArchive, { ...file, name: file.filename }, state.values.projectName, ctx);
        }
        state.revision++;
        await writeJsonAtomically(this.file, stored);
      });
      committed = true;
      progress?.({ phase: "completed" });
      const snapshot = await this.snapshot(stored);
      return chatMode ? { ...snapshot, chatMode: readOnly ? "query" : chatMode } : snapshot;
    } finally {
      if (!committed) progress?.({ phase: "failed" });
      const retained = new Set(Object.values(stored.surveyBatches ?? {}));
      const obsolete = committed ? [...previousBatches, ...(batch ? [batch] : [])].filter(id => !retained.has(id)) : batch ? [batch] : [];
      await Promise.all(obsolete.map(id => this.surveyStaging.remove(id).catch(() => {
        console.warn("未能清理办公楼调研资料的临时批次目录。");
      })));
      chatProgress?.({ phase: committed ? "completed" : "failed" });
    }
  }

  private async writeImages(staged: Map<string, Buffer>): Promise<void> {
    if (!staged.size) return;
    await mkdir(path.join(this.folder, "images"), { recursive: true, mode: 0o700 });
    for (const [id, bytes] of staged) {
      await writeFile(this.imagePath(id), bytes, { mode: 0o600, flag: "wx" }).catch(async error => {
        if (error.code !== "EEXIST" || !(await readFile(this.imagePath(id))).equals(bytes)) throw error;
      });
    }
  }

  private imagePath(id: string): string {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new EnergyError("图片不存在。", 404);
    return path.join(this.folder, "images", id);
  }

  async imageAsset(id: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
    const filename = this.imagePath(id);
    const { state } = await this.read();
    const match = state.exhibits.find((figure): figure is EnergyImage => figure.kind === "image" && figure.assetId === id);
    if (!match) throw new EnergyError("图片不存在。", 404);
    return { bytes: await readFile(filename), mimeType: match.mimeType };
  }

  async export(format: string, signal: AbortSignal, subject: "proposal" | "finance" = "proposal", projectMode = false) {
    if (projectMode) retiredProjectMode();
    if (format !== "doc" && format !== "docx" && format !== "pdf") throw new EnergyError("请选择 Word 或 PDF 格式。");
    const stored = await this.read();
    const { state } = stored;
    if (!state.savedAt) throw new EnergyError("请先确认保存当前内容。", 409, "ENERGY_NOT_SAVED");
    if (subject === "finance") {
      const { finance } = evaluateEnergy(state.values, state.financeValues);
      return exportEnergyFinance(finance, { projectName: state.values.projectName, format, signal });
    }
    return this.proposalDocument(stored, format, signal);
  }

  private proposalDocument({ state, provenance }: StoredEnergy, format: "doc" | "docx" | "pdf", signal: AbortSignal) {
    // Archived evidence is published only through the reviewed chapter citations.
    // A disabled or deleted file must not reappear through draft provenance.
    const archived = state.sources.filter(source => source.archivedToLibrary);
    const printable = Object.fromEntries(Object.entries(provenance).map(([key, label]) => {
      const file = archived.find(item => label === item.name || label.startsWith(item.name + "（"));
      return [key, file ? "调研抽取 · 资料编号 " + file.id.slice(0, 12) : label];
    }));
    const { calculations, finance, linkedValues, audit } = evaluateAuditedProposal(state.values, state.financeValues, printable);
    requireConsistentProposal(audit);
    const templatePath = path.join(this.webRoot, "energy", "office-template.docx");
    const loadImage = (id: string) => readFile(this.imagePath(id));
    return exportEnergyProposal({ templatePath, template: officeTemplate, audit,
      state: { ...state, values: { ...state.values, ...linkedValues } }, calculations, finance, loadImage, signal }, format);
  }

}
