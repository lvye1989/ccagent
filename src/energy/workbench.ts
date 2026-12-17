import path from "node:path";
import { measureRequest } from "./measure-diagnosis.js";
import { getPlatformHome } from "../platform/account.js";
import type { AuditArchiveSource, AuditProcessingRun } from "../services/data/audit-report-processing.js";
import { OfficeProductDatabase } from "./office-product-database.js";
import { routeOfficeToolRequest } from "./office-chat-intent.js";
import { OfficeStudy } from "./office-study.js";
import { OfficeHeatSourceComparison } from "./office-heat-source-comparison.js";
import { OfficeReportComposition, type OfficeReportCompositionRequest } from "./office-report-composition.js";
import { OfficeReportDelivery } from "./office-report-delivery.js";
import { EnergyError } from "./energy-error.js";
import { OfficeProjectExecution } from "./office-project-execution.js";
import { OfficeLibrary } from "./office-library.js";
import { OfficeCoefficientLibrary } from "./office-coefficient-library.js";
import { OfficeRetrievalCatalog } from "./office-data-retrieval.js";
import { OfficeSurveyStaging } from "./office-survey-staging.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import { OfficeDraftStore } from "./office-draft-store.js";
import { OfficeDraftCommands, prepareOfficeDraftCommand } from "./office-draft-commands.js";
import { RainfallDatabase } from "./rainfall-database.js";
import { WeatherDatabase } from "./weather-database.js";
import { OfficeProjectWeather } from "./office-project-weather.js";
import { OfficeProjectRainfall } from "./office-project-rainfall.js";
import type { EnergyChatProgress, EnergyImportProgress, EnergySnapshot, OfficeChatMode } from "./types.js";
import {
  progressId, energyWorkspaceFolder, type SourceUpload, type ImportProgressUpdate, type ChatProgressUpdate,
  retiredProjectMode, type Context, type Body, checkRevision, sourceLimit,
} from "./office-workbench-input.js";
import { evaluateEnergy } from "./office-proposal-evaluation.js";
import { OfficeMeasurementService } from "./office-measurement-service.js";
import { OfficeSurveyEvidence } from "./office-survey-evidence.js";
import { OfficeSurveyImport } from "./office-survey-import.js";
import { OfficeProposalEditor } from "./office-proposal-editor.js";
import { calculateOfficeProposal, calculateOfficeSurvey, officeProposalSnapshot } from "./office-proposal-read-model.js";
import { OfficeProjectLibrary } from "./office-project-library.js";

export { OfficeEnergyTasks } from "./office-task-catalog.js";
export { publicEnergySnapshot } from "./office-proposal-evaluation.js";
export { EnergyError } from "./energy-error.js";
export { ENERGY_DRAFT_LIMIT, ENERGY_REQUEST_LIMIT, ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS, ENERGY_IMPORT_REQUEST_TIMEOUT_MS, type ProjectRainfallOffer } from "./office-workbench-input.js";

export class EnergyWorkbench {
  private readonly draft: OfficeDraftStore;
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
  private readonly draftCommands: OfficeDraftCommands;
  private readonly measurements: OfficeMeasurementService;
  private latestImport?: { id: string; progress: EnergyImportProgress };
  private latestChat?: { id: string; progress: EnergyChatProgress };

  constructor(accountHome: string, workspace: string, webRoot: string, taskId?: string,
    profilesFor?: ConstructorParameters<typeof OfficeSurveyEvidence>[2], readonly declaredBuildingType?: string) {
    if (taskId !== undefined && !progressId.test(taskId)) throw new EnergyError("合同能源任务编号无效。");
    const folder = energyWorkspaceFolder(accountHome, workspace, taskId);
    const workspaceFolder = energyWorkspaceFolder(accountHome, workspace);
    this.draft = new OfficeDraftStore(folder);
    const { file } = this.draft;
    const read = () => this.draft.read();
    this.surveyEvidence = new OfficeSurveyEvidence(file, read, profilesFor);
    this.surveyStaging = new OfficeSurveyStaging(path.join(folder, "survey-staging"));
    const library = new OfficeLibrary(path.join(folder, "project-library"));
    this.library = library;
    const database = path.join(workspaceFolder, "database");
    this.retrievalCatalog = new OfficeRetrievalCatalog(path.join(database, "retrieval-catalog"));
    this.coefficients = new OfficeCoefficientLibrary(path.join(database, "coefficients.json"));
    this.products = new OfficeProductDatabase(path.join(database, "products.json"));
    this.rainfall = new RainfallDatabase(path.join(database, "rainfall.json"), workspace);
    this.projectWeather = new OfficeProjectWeather(folder, new WeatherDatabase(path.join(database, "weather.json")), read);
    this.study = new OfficeStudy(folder, workspace);
    this.heatSourceComparison = new OfficeHeatSourceComparison(folder);
    this.execution = new OfficeProjectExecution(folder, workspace, () => this.databaseBaseline(), this.rainfall,
      path.join(workspaceFolder, "customer-outcomes.json"));
    this.projectRainfall = new OfficeProjectRainfall(folder, this.rainfall, read);
    const survey = new OfficeSurveyImport(workspace, this.surveyStaging, library);
    this.draftCommands = new OfficeDraftCommands(new OfficeProposalEditor(webRoot, library, this.products, survey, declaredBuildingType), survey);
    this.measurements = new OfficeMeasurementService(file, this.rainfall, read, stored => this.snapshot(stored));
    const templateKey = path.basename(workspaceFolder);
    const reportComposition = new OfficeReportComposition(path.join(folder, "report-composition"),
      path.join(getPlatformHome(), "energy-report-templates", `${templateKey}.json`),
      path.join(webRoot, "energy", "office-template.docx"),
      (values, dependencies, financeValues) => evaluateEnergy(values, financeValues, dependencies, false), declaredBuildingType);
    this.projectLibrary = new OfficeProjectLibrary(folder, library, reportComposition, survey, read);
    this.reportDelivery = new OfficeReportDelivery({
      file, webRoot, read, imagePath: id => this.draft.imagePath(id), study: this.study,
      library, survey, projectLibrary: this.projectLibrary, reportComposition, declaredBuildingType,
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

  private async snapshot(stored: StoredEnergy): Promise<EnergySnapshot> {
    return officeProposalSnapshot(stored, (await this.products.list()).items);
  }

  measures(input: unknown, ctx: Pick<Context, "signal" | "assertCurrent" | "actor">) {
    return measureRequest(this.draft, this.declaredBuildingType, input, ctx);
  }

  async view(projectMode = false): Promise<EnergySnapshot> {
    if (projectMode) retiredProjectMode();
    return this.snapshot(await this.draft.read());
  }

  async surveyConflicts() {
    return (await this.draft.read()).state.conflicts;
  }

  agentWorkflow(signal?: AbortSignal) {
    return this.surveyEvidence.agentWorkflow(signal);
  }

  surveyReadiness(signal?: AbortSignal) {
    return this.surveyEvidence.surveyReadiness(signal);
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

  hasProtectedContent() {
    return this.draft.hasProtectedContent();
  }

  async agentSessionId(projectMode: boolean, connect?: (existing: string | null) => Promise<string>): Promise<string | null> {
    if (projectMode) retiredProjectMode();
    return this.draft.agentSessionId(connect);
  }

  async agentContext(projectMode: boolean, request: { section?: string; query?: string }, allowProposal = true) {
    if (request.section && !allowProposal) throw new EnergyError("仅管理员可以查看编辑方案中的章节。", 403, "ENERGY_ADMIN_REQUIRED");
    if (projectMode) retiredProjectMode();
    const stored = await this.draft.read();
    return this.projectLibrary.agentContext(await this.snapshot(stored), this.surveyEvidence.workflowState(stored).workflow, request, allowProposal);
  }

  syncToken() {
    return this.draft.syncToken();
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
    return calculateOfficeProposal(body, () => this.draft.read());
  }

  calculateSurvey(body: Body) {
    return calculateOfficeSurvey(body);
  }

  async coefficientView() {
    const { coefficientView } = await import("./office-survey-completion.js");
    return coefficientView(this.coefficients, await this.draft.read());
  }

  async fillSurveyCoefficients(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    const { coefficientPlan } = await import("./office-survey-completion.js");
    const plan = await coefficientPlan(this.coefficients, await this.draft.read(), {},
      { ids: body.ids, revision: body.revision, taskRevision: body.taskRevision });
    return this.applySurveyCompletion(plan, JSON.stringify(plan.card.choices.map(row => row.index)), ctx);
  }

  async previewSurveyCompletion(request: import("./office-survey-completion.js").CompletionRequest,
    processing: import("./office-survey-completion.js").ProcessingSource, signal: AbortSignal) {
    const { previewSurveyCompletion } = await import("./office-survey-completion.js");
    return previewSurveyCompletion(this, this.library, await this.draft.read(), request, processing, signal);
  }

  async applySurveyCompletion(plan: import("./office-survey-completion.js").CompletionPlan, selection: string,
    ctx: Pick<Context, "signal" | "assertCurrent">) {
    const { applySurveyCompletion } = await import("./office-survey-completion.js");
    return applySurveyCompletion(this.draft.file, () => this.draft.read(), this.library, plan, selection, ctx);
  }

  fillSurveyFromAudit(run: AuditProcessingRun, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.surveyEvidence.fillSurveyFromAudit(run, ctx);
  }

  async mutate(action: string, body: Body, ctx: Context, projectMode = false): Promise<EnergySnapshot> {
    if (projectMode || action === "project-plan" || action === "project-generate" || action === "chat" && body.quick !== undefined) retiredProjectMode();
    if (action === "chat" && !ctx.officeToolRoute) ctx = { ...ctx, officeToolRoute: routeOfficeToolRequest(body.message) };
    const measurement = await this.measurements.dispatch(action, body, ctx);
    if (measurement) return measurement;
    const stored = await this.draft.read();
    checkRevision(body.revision, stored.state.revision);
    const command = prepareOfficeDraftCommand(stored, action, body, ctx);
    const { chat, files } = command;
    const staged = new Map<string, Buffer>();
    const progress = files ? this.startImport(body.importId, files) : undefined;
    const chatProgress = chat ? this.startChat(body.chatId, chat.mode) : undefined;
    const previousBatches = new Set(Object.values(stored.surveyBatches ?? {}));
    let batch: string | undefined;
    let committed = false;
    try {
      if (files) batch = await this.surveyStaging.begin();
      await this.draftCommands.apply(command, ctx, { staged, batch, importProgress: progress, chatProgress });
      progress?.({ phase: "applying" });
      chatProgress?.({ phase: "applying" });
      await this.draft.commit(stored, body.revision, ctx, staged,
        chat?.mode === "report" ? () => this.reportDelivery.archiveProposal(stored, ctx) : undefined);
      committed = true;
      progress?.({ phase: "completed" });
      const snapshot = await this.snapshot(stored);
      return chat ? { ...snapshot, chatMode: chat.readOnly ? "query" : chat.mode } : snapshot;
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

  imageAsset(id: string) {
    return this.draft.imageAsset(id);
  }

  export(...args: Parameters<OfficeReportDelivery["export"]>) {
    return this.reportDelivery.export(...args);
  }

}
