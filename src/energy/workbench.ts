<<<<<<< HEAD
=======
import path from "node:path";
import { measureRequest } from "./measure-diagnosis.js";
import { getPlatformHome } from "../platform/account.js";
>>>>>>> 0f0d86f3fa3aa8a88a840056ea3a2f7c96c18f06
import type { AuditArchiveSource, AuditProcessingRun } from "../services/data/audit-report-processing.js";
import { EnergyError } from "./energy-error.js";
import type { OfficeProjectRainfall } from "./office-project-rainfall.js";
import { calculateOfficeProposal, calculateOfficeSurvey } from "./office-proposal-read-model.js";
import type { OfficeReportCompositionRequest } from "./office-report-composition.js";
import type { OfficeReportDelivery } from "./office-report-delivery.js";
import type { OfficeSurveyEvidence } from "./office-survey-evidence.js";
import { retiredProjectMode, sourceLimit, type Context, type Body } from "./office-workbench-input.js";
import { mutateOfficeWorkbench } from "./office-workbench-mutation.js";
import { createOfficeWorkbenchServices } from "./office-workbench-services.js";
import { queryFeedback } from "./office-feedback-log.js";
import { measureRequest } from "./measure-diagnosis.js";
import { readLearning, reviewLearning } from "./office-parameter-learning.js";
import type { LearningPeers } from "./office-learning-peers.js";
import type { EnergyChatProgress, EnergyImportProgress, EnergySnapshot } from "./types.js";

export { OfficeEnergyTasks } from "./office-task-catalog.js";
export { publicEnergySnapshot } from "./office-proposal-evaluation.js";
export { EnergyError } from "./energy-error.js";
export { ENERGY_DRAFT_LIMIT, ENERGY_REQUEST_LIMIT, ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS, ENERGY_IMPORT_REQUEST_TIMEOUT_MS, type ProjectRainfallOffer } from "./office-workbench-input.js";

export class EnergyWorkbench {
  private readonly services;
  readonly coefficients;
  readonly products;
  readonly rainfall;
  readonly projectWeather;
  readonly retrievalCatalog;
  readonly study;
  readonly heatSourceComparison;
  readonly execution;

  constructor(accountHome: string, workspace: string, webRoot: string, taskId?: string,
    profilesFor?: ConstructorParameters<typeof OfficeSurveyEvidence>[2], readonly declaredBuildingType?: string, peers?: LearningPeers) {
    const services = createOfficeWorkbenchServices({ accountHome, workspace, webRoot, taskId, profilesFor, declaredBuildingType, peers });
    this.services = services;
    this.coefficients = services.coefficients;
    this.products = services.products;
    this.rainfall = services.rainfall;
    this.projectWeather = services.projectWeather;
    this.retrievalCatalog = services.retrievalCatalog;
    this.study = services.study;
    this.heatSourceComparison = services.heatSourceComparison;
    this.execution = services.execution;
  }

  importProgress(id: string | null): EnergyImportProgress | null {
    return this.services.progress.importProgress(id);
  }

  chatProgress(id: string | null): EnergyChatProgress | null {
    return this.services.progress.chatProgress(id);
  }

  measures(input: unknown, ctx: Pick<Context, "signal" | "assertCurrent" | "actor">) {
    return measureRequest(this.draft, this.declaredBuildingType, input, ctx);
  }

  async view(projectMode = false): Promise<EnergySnapshot> {
    if (projectMode) retiredProjectMode();
    return this.services.snapshot(await this.services.draft.read());
  }

  rsiDraft() {
    return { file: this.services.draft.file, read: () => this.services.draft.read() };
  }

  async surveyConflicts() {
    return (await this.services.draft.read()).state.conflicts;
  }

  measures(input: unknown, ctx: Pick<Context, "signal" | "assertCurrent" | "actor">) {
    return measureRequest(this.services.draft, this.declaredBuildingType, input, ctx);
  }

  async feedback(params: URLSearchParams, signal: AbortSignal) {
    const draft = this.services.draft;
    return queryFeedback(draft.file, (await draft.read()).feedbackLog, params, signal);
  }

  learning(params: URLSearchParams, signal: AbortSignal) {
    return readLearning(this.services.draft, params, signal, this.services.learningContext);
  }

  reviewLearning(body: Body, ctx: Context) {
    return reviewLearning(this.services.draft, body, ctx, this.services.learningContext);
  }

  agentWorkflow(signal?: AbortSignal) {
    return this.services.surveyEvidence.agentWorkflow(signal);
  }

  surveyReadiness(signal?: AbortSignal) {
    return this.services.surveyEvidence.surveyReadiness(signal);
  }

  databaseBaseline() {
    return this.services.surveyEvidence.databaseBaseline();
  }

  projectRainfallOffer(signal: AbortSignal) {
    return this.services.projectRainfall.projectRainfallOffer(signal);
  }

  acquireProjectRainfall(...args: Parameters<OfficeProjectRainfall["acquireProjectRainfall"]>) {
    return this.services.projectRainfall.acquireProjectRainfall(...args);
  }

  confirmDatabaseBaseline(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.services.surveyEvidence.confirmDatabaseBaseline(body, ctx);
  }

  confirmAgentWorkflow(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.services.surveyEvidence.confirmAgentWorkflow(body, ctx);
  }

  composeReport(request: OfficeReportCompositionRequest, ctx: Pick<Context, "signal" | "assertCurrent" | "ask">) {
    return this.services.reportDelivery.composeReport(request, ctx);
  }

  savedAuditWord(fingerprint:string) {
    return this.services.reportComposition.savedAuditWord(fingerprint);
  }

  composeStudyReport(fingerprint: string, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.services.reportDelivery.composeStudyReport(fingerprint, ctx);
  }

  exportComposedReport(id: string, signal: AbortSignal, format?: string) {
    return this.services.reportDelivery.exportComposedReport(id, signal, format);
  }

  publishReportTemplate(revision: unknown, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.services.reportDelivery.publishReportTemplate(revision, ctx);
  }

  hasProtectedContent() {
    return this.services.draft.hasProtectedContent();
  }

  async agentSessionId(projectMode: boolean, connect?: (existing: string | null) => Promise<string>): Promise<string | null> {
    if (projectMode) retiredProjectMode();
    return this.services.draft.agentSessionId(connect);
  }

  async agentContext(projectMode: boolean, request: { section?: string; query?: string }, allowProposal = true) {
    if (request.section && !allowProposal) throw new EnergyError("仅管理员可以查看编辑方案中的章节。", 403, "ENERGY_ADMIN_REQUIRED");
    if (projectMode) retiredProjectMode();
    const stored = await this.services.draft.read();
    return this.services.projectLibrary.agentContext(await this.services.snapshot(stored), this.services.surveyEvidence.workflowState(stored).workflow, request, allowProposal);
  }

  syncToken() {
    return this.services.draft.syncToken();
  }

  libraryList() {
    return this.services.projectLibrary.libraryList();
  }
  databaseProjects(ctx: Pick<Context, "signal" | "assertCurrent">, administrator = false) {
    return this.services.projectLibrary.databaseProjects(ctx, administrator);
  }
  databaseSurveySources(query = "", limit = sourceLimit) {
    return this.services.projectLibrary.databaseSurveySources(query, limit);
  }
  librarySearch(query: string, administrator = false, enabledOnly = false, signal?: AbortSignal) {
    return this.services.projectLibrary.librarySearch(query, administrator, enabledOnly, signal);
  }
  libraryAsset(id: string, kind: string, administrator = false) {
    return this.services.projectLibrary.libraryAsset(id, kind, administrator);
  }
  libraryRemove(id: unknown, ctx: Context, administrator = false) {
    return this.services.projectLibrary.libraryRemove(id, ctx, administrator);
  }
  libraryToggle(body: Body, ctx: Context, administrator = false) {
    return this.services.projectLibrary.libraryToggle(body, ctx, administrator);
  }
  libraryAdd(body: Body, ctx: Context) {
    return this.services.projectLibrary.libraryAdd(body, ctx);
  }
  archiveAuditReport(source: AuditArchiveSource, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.services.projectLibrary.archiveAuditReport(source, ctx);
  }
  libraryGraph(body: Body, projectMode = false, allowProposal = true) {
    return this.services.projectLibrary.libraryGraph(body, projectMode, allowProposal);
  }

  async calculate(body: Body, projectMode = false) {
    if (projectMode) retiredProjectMode();
    return calculateOfficeProposal(body, () => this.services.draft.read());
  }

  calculateSurvey(body: Body) {
    return calculateOfficeSurvey(body);
  }

  async coefficientView() {
    const { coefficientView } = await import("./office-survey-completion.js");
    return coefficientView(this.coefficients, await this.services.draft.read());
  }

  async fillSurveyCoefficients(body: Body, ctx: Pick<Context, "signal" | "assertCurrent" | "actor">) {
    const { coefficientPlan } = await import("./office-survey-completion.js");
    const plan = await coefficientPlan(this.coefficients, await this.services.draft.read(), {},
      { ids: body.ids, revision: body.revision, taskRevision: body.taskRevision });
    return this.applySurveyCompletion(plan, JSON.stringify(plan.card.choices.map(row => row.index)), ctx);
  }

  async previewSurveyCompletion(request: import("./office-survey-completion.js").CompletionRequest,
    processing: import("./office-survey-completion.js").ProcessingSource, signal: AbortSignal) {
    const { previewSurveyCompletion } = await import("./office-survey-completion.js");
    return previewSurveyCompletion(this, this.services.library, await this.services.draft.read(), request, processing, signal);
  }

  async applySurveyCompletion(plan: import("./office-survey-completion.js").CompletionPlan, selection: string,
    ctx: Pick<Context, "signal" | "assertCurrent" | "actor">) {
    const { applySurveyCompletion } = await import("./office-survey-completion.js");
    return applySurveyCompletion(this.services.draft.file, () => this.services.draft.read(), this.services.library, plan, selection, ctx);
  }

  fillSurveyFromAudit(run: AuditProcessingRun, ctx: Pick<Context, "signal" | "assertCurrent" | "actor">) {
    return this.services.surveyEvidence.fillSurveyFromAudit(run, ctx);
  }

  mutate(action: string, body: Body, ctx: Context, projectMode = false): Promise<EnergySnapshot> {
    return mutateOfficeWorkbench(this.services, action, body, ctx, projectMode);
  }

  imageAsset(id: string) {
    return this.services.draft.imageAsset(id);
  }

  export(...args: Parameters<OfficeReportDelivery["export"]>) {
    return this.services.reportDelivery.export(...args);
  }
}
