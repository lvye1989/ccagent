import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { getPlatformHome } from "../platform/account.js";
import type { AuditArchiveSource, AuditProcessingRun } from "../services/data/audit-report-processing.js";
import { OfficeProductDatabase } from "./office-product-database.js";
import { officeTemplate } from "./template.js";
import { officeChatMode, routeOfficeToolRequest } from "./office-chat-intent.js";
import { OfficeStudy } from "./office-study.js";
import { OfficeHeatSourceComparison } from "./office-heat-source-comparison.js";
import { OfficeReportComposition, type OfficeReportCompositionRequest } from "./office-report-composition.js";
import { OfficeReportDelivery } from "./office-report-delivery.js";
import { EnergyError } from "./energy-error.js";
import { officeSurveyFields } from "./office-survey-form.js";
import { OfficeProjectExecution } from "./office-project-execution.js";
import { isOfficeSurveySearchRequest } from "./office-survey-search.js";
import { OfficeLibrary } from "./office-library.js";
import { OfficeCoefficientLibrary } from "./office-coefficient-library.js";
import { OfficeRetrievalCatalog } from "./office-data-retrieval.js";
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
  type ImportProgressUpdate, type ChatProgressUpdate, importFields, retiredProjectMode,
  surveyInputIds, type Context, type Body, checkedText, checkRevision, paragraphs, sourceLimit, fieldById,
  checkedUploads, checkedMap, financeFields, validateProposalInputs, surveyWritableFields, differentValues,
  anchor, appendMessage, exhibitLimit,
} from "./office-workbench-input.js";
import { evaluateEnergy, evaluateSurvey } from "./office-proposal-evaluation.js";
import { OfficeMeasurementService } from "./office-measurement-service.js";
import { OfficeSurveyEvidence } from "./office-survey-evidence.js";
import { OfficeSurveyImport } from "./office-survey-import.js";
import { OfficeProposalEditor } from "./office-proposal-editor.js";
import { evaluateAuditedProposal } from "./office-proposal-audit.js";
import { OfficeProjectLibrary } from "./office-project-library.js";

export { OfficeEnergyTasks } from "./office-task-catalog.js";
export { publicEnergySnapshot } from "./office-proposal-evaluation.js";
export { EnergyError } from "./energy-error.js";
export { ENERGY_DRAFT_LIMIT, ENERGY_REQUEST_LIMIT, ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS, ENERGY_IMPORT_REQUEST_TIMEOUT_MS, type ProjectRainfallOffer } from "./office-workbench-input.js";

const calculationWorkerId = randomUUID();
export class EnergyWorkbench {
  private readonly folder: string;
  private readonly file: string;
  private readonly surveyStaging: OfficeSurveyStaging;
  private readonly library: OfficeLibrary;
  private readonly projectLibrary: OfficeProjectLibrary;
  private readonly reportDelivery: OfficeReportDelivery;
  readonly coefficients: OfficeCoefficientLibrary;
  readonly products: OfficeProductDatabase;
  readonly rainfall: RainfallDatabase;
  private readonly projectRainfall: OfficeProjectRainfall;
  readonly projectWeather: OfficeProjectWeather;
  readonly retrievalCatalog: OfficeRetrievalCatalog;
  readonly study: OfficeStudy;
  readonly heatSourceComparison: OfficeHeatSourceComparison;
  readonly execution: OfficeProjectExecution;
  private readonly surveyEvidence: OfficeSurveyEvidence;
  private readonly survey: OfficeSurveyImport;
  private readonly editor: OfficeProposalEditor;
  private readonly measurements: OfficeMeasurementService;
  private latestImport?: { id: string; progress: EnergyImportProgress };
  private latestChat?: { id: string; progress: EnergyChatProgress };

  constructor(accountHome: string, private readonly workspace: string, webRoot: string, taskId?: string) {
    if (taskId !== undefined && !progressId.test(taskId)) throw new EnergyError("合同能源任务编号无效。");
    this.folder = energyWorkspaceFolder(accountHome, workspace, taskId);
    this.file = path.join(this.folder, "office.json");
    this.surveyEvidence = new OfficeSurveyEvidence(this.file, () => this.read());
    this.surveyStaging = new OfficeSurveyStaging(path.join(this.folder, "survey-staging"));
    this.library = new OfficeLibrary(path.join(this.folder, "project-library"));
    const database = path.join(energyWorkspaceFolder(accountHome, workspace), "database");
    this.retrievalCatalog = new OfficeRetrievalCatalog(path.join(database, "retrieval-catalog"));
    this.coefficients = new OfficeCoefficientLibrary(path.join(database, "coefficients.json"));
    this.products = new OfficeProductDatabase(path.join(database, "products.json"));
    this.rainfall = new RainfallDatabase(path.join(database, "rainfall.json"), workspace);
    this.projectWeather = new OfficeProjectWeather(this.folder, new WeatherDatabase(path.join(database, "weather.json")), () => this.read());
    this.study = new OfficeStudy(this.folder, workspace);
    this.heatSourceComparison = new OfficeHeatSourceComparison(this.folder);
    this.execution = new OfficeProjectExecution(this.folder, workspace, () => this.databaseBaseline(), this.rainfall,
      path.join(energyWorkspaceFolder(accountHome, workspace), "customer-outcomes.json"));
    this.projectRainfall = new OfficeProjectRainfall(this.folder, this.rainfall, () => this.read());
    this.survey = new OfficeSurveyImport(workspace, this.surveyStaging, this.library);
    this.editor = new OfficeProposalEditor(webRoot, this.library, this.products, this.survey);
    this.measurements = new OfficeMeasurementService(this.file, this.rainfall, () => this.read(), stored => this.snapshot(stored));
    const templateKey = path.basename(energyWorkspaceFolder(accountHome, workspace));
    const reportComposition = new OfficeReportComposition(path.join(this.folder, "report-composition"),
      path.join(getPlatformHome(), "energy-report-templates", `${templateKey}.json`),
      path.join(webRoot, "energy", "office-template.docx"),
      (values, dependencies, financeValues) => evaluateEnergy(values, financeValues, dependencies, false));
    this.projectLibrary = new OfficeProjectLibrary(this.folder, this.library, reportComposition, this.survey, () => this.read());
    this.reportDelivery = new OfficeReportDelivery({
      file: this.file, webRoot, read: () => this.read(), imagePath: id => this.imagePath(id), study: this.study,
      library: this.library, survey: this.survey, projectLibrary: this.projectLibrary, reportComposition,
    });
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

  agentWorkflow(profiles?: readonly import("./office-feedback-signals.js").OfficeFallbackErrorProfile[]) {
    return this.surveyEvidence.agentWorkflow(profiles);
  }

  databaseBaseline() {
    return this.surveyEvidence.databaseBaseline();
  }

  projectRainfallOffer(signal: AbortSignal) {
    return this.projectRainfall.projectRainfallOffer(signal);
  }

  acquireProjectRainfall(...args: Parameters<OfficeProjectRainfall["acquireProjectRainfall"]>) {
    return this.projectRainfall.acquireProjectRainfall(...args);
  }

  confirmDatabaseBaseline(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.surveyEvidence.confirmDatabaseBaseline(body, ctx);
  }

  confirmAgentWorkflow(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.surveyEvidence.confirmAgentWorkflow(body, ctx);
  }

  composeReport(request: OfficeReportCompositionRequest, ctx: Pick<Context, "signal" | "assertCurrent" | "ask">) {
    return this.reportDelivery.composeReport(request, ctx);
  }

  composeStudyReport(fingerprint: string, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.reportDelivery.composeStudyReport(fingerprint, ctx);
  }

  exportComposedReport(id: string, signal: AbortSignal, format?: string) {
    return this.reportDelivery.exportComposedReport(id, signal, format);
  }

  publishReportTemplate(revision: unknown, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.reportDelivery.publishReportTemplate(revision, ctx);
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

  async agentContext(projectMode: boolean, request: { section?: string; query?: string }, allowProposal = true) {
    if (request.section && !allowProposal) throw new EnergyError("仅管理员可以查看编辑方案中的章节。", 403, "ENERGY_ADMIN_REQUIRED");
    if (projectMode) retiredProjectMode();
    const stored = await this.read();
    return this.projectLibrary.agentContext(await this.snapshot(stored), this.surveyEvidence.workflowState(stored).workflow, request, allowProposal);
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
  librarySearch(query: string, administrator = false, enabledOnly = false, signal?: AbortSignal) {
    return this.projectLibrary.librarySearch(query, administrator, enabledOnly, signal);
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

  async coefficientView() {
    const { coefficientView } = await import("./office-survey-completion.js");
    return coefficientView(this.coefficients, await this.read());
  }

  async fillSurveyCoefficients(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    const { coefficientPlan } = await import("./office-survey-completion.js");
    const plan = await coefficientPlan(this.coefficients, await this.read(), {},
      { ids: body.ids, revision: body.revision, taskRevision: body.taskRevision });
    return this.applySurveyCompletion(plan, JSON.stringify(plan.card.choices.map(row => row.index)), ctx);
  }

  async previewSurveyCompletion(request: import("./office-survey-completion.js").CompletionRequest,
    processing: import("./office-survey-completion.js").ProcessingSource, signal: AbortSignal) {
    const { previewSurveyCompletion } = await import("./office-survey-completion.js");
    return previewSurveyCompletion(this, this.library, await this.read(), request, processing, signal);
  }

  async applySurveyCompletion(plan: import("./office-survey-completion.js").CompletionPlan, selection: string,
    ctx: Pick<Context, "signal" | "assertCurrent">) {
    const { applySurveyCompletion } = await import("./office-survey-completion.js");
    return applySurveyCompletion(this.file, () => this.read(), this.library, plan, selection, ctx);
  }

  fillSurveyFromAudit(run: AuditProcessingRun, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.surveyEvidence.fillSurveyFromAudit(run, ctx);
  }

  async mutate(action: string, body: Body, ctx: Context, projectMode = false): Promise<EnergySnapshot> {
    if (projectMode || action === "project-plan" || action === "project-generate" || action === "chat" && body.quick !== undefined) retiredProjectMode();
    if (action === "chat" && !ctx.officeToolRoute) ctx = { ...ctx, officeToolRoute: routeOfficeToolRequest(body.message) };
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
          const file = await this.reportDelivery.proposalDocument(stored, "docx", ctx.signal);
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

  export(...args: Parameters<OfficeReportDelivery["export"]>) {
    return this.reportDelivery.export(...args);
  }

}
