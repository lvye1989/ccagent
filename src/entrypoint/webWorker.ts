import { WEB_ASSET_MIME as MIME } from "./webAssets.js";
import { decideParking, parkingDecisionPayload } from "../cad/parking_mode/decisions.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { lstat, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { QueryEngine } from "../core/queryEngine.js";
import { LiveTurnInput, type SteeringPrompt } from "../core/liveTurn.js";
import type { MessageParam } from "@anthropic-ai/sdk/resources/messages.js";
import { MAX_TOOL_TURNS } from "../core/agenticLoop.js";
import { createMemoryExecutionJournal, projectTurnEvent, type ExecutionRecorder, type TurnOutcome } from "../session/execution.js";
import type { QueryEngineEvent } from "../core/queryEngine.js";
import { classifyUserInput } from "../ui/hooks/useAgentSession/inputClassification.js";
import {
  appendTranscriptEntry,
  appendCompactionSnapshot,
  applySessionRetentionPolicy,
  ENERGY_WORKBENCH_CARD_LIMIT,
  createSessionId,
  createExecutionRecorder,
  createExecutionReplayFence,
  extractFirstPrompt,
  initSessionStorage,
  listProjectSessions,
  listPinnedSessionIds,
  setSessionPinned,
  deleteStoredSession,
  restoreSession,
  type FileHistorySnapshotRecord,
  type EnergySessionScope,
  type EnergyWorkbenchCard,
  type TranscriptEntry,
} from "../session/storage.js";
import { configureFileHistory, restoreFileHistorySnapshots } from "../session/fileHistory.js";
import { loadPermissionSettings, PermissionModeChanged, type PermissionDecision, type PermissionMode, type PermissionRequest } from "../permissions/permissions.js";
import type { UserQuestionRequest, UserQuestionResponse } from "../tools/Tool.js";
import { DEFAULT_MODEL } from "../services/api/client.js";
import { loadProfiles } from "../services/api/providers/profile.js";
import { prepareBrowserSearchInput } from "../tools/browserSearchTool.js";
import { readMergedStringSetting, readTrustedStringArraySetting } from "../utils/settings.js";
import { loadEnv } from "../utils/loadEnv.js";
import { effectiveModelHandle, envDeepSeek, envMain, envVision, localModelRuntime, refreshLocalModelRuntime } from "../services/localModelServices.js";
import { isLocalGatewayModel } from "../services/localGateway.js";
import { syncWebSecrets } from "../utils/webSecrets.js";
import { resolveApiKeyFromHelper } from "../services/api/apiKeyHelper.js";
import { cleanupOldFileHistoryBackups } from "../session/fileHistory.js";
import { refreshHookDisableFromSettings } from "../hooks/settings.js";
import { loadSettingSources, getScalarSetting } from "../config/sources.js";
import { configureThinkingDefaults, resetSessionThinkingState } from "../utils/thinking.js";
import { resolveSafePath, setAdditionalAllowedRoots } from "../tools/pathUtils.js";
import { bootstrapAgentTeams } from "../utils/agentTeamsEnabled.js";
import { bootstrapAgentSkills } from "../utils/agentSkillsEnabled.js";
import { bootstrapAgentStates } from "../agents/preferences.js";
import { bootstrapSkills } from "../services/skills/bootstrap.js";
import { bootstrapAgents } from "../agents/bootstrap.js";
import { bootstrapOutputStyles } from "../styles/bootstrap.js";
import { bootstrapUserCommands } from "../commands/userCommands/bootstrap.js";
import { refreshActivePlugins } from "../plugins/runtime.js";
import { buildPluginView } from "../core/queryEngine/commands/pluginView.js";
import {
  addMarketplace, inspectPlugin, installPlugin, listMarketplaces,
  readInstalledPlugins, removeMarketplace, setPluginEnabled,
  uninstallPlugin, updateMarketplace, updatePlugin,
  type MarketplaceSource, type PluginScope,
} from "../plugins/index.js";
import { getAllSkills } from "../services/skills/registry.js";
import { isSkillEnabled, setSkillState } from "../services/skills/preferences.js";
import { isAgentSkillsEnabled, setAgentSkillsEnabled } from "../utils/agentSkillsEnabled.js";
import { getProjectSkillsDir, getUserSkillsDir } from "../services/skills/loadSkillsDir.js";
import { normalizeFrontmatter, splitFrontmatter } from "../services/skills/parseFrontmatter.js";
import { getAllAgents } from "../agents/registry.js";
import { isAgentEnabled, setAgentState } from "../agents/preferences.js";
import { bootstrapMcp, startMcpServer, refreshGlobalToolRegistry, requestMcpReconnect, setMcpServerOpen } from "../services/mcp/bootstrap.js";
import { deleteMcpRegistryEntry, getMcpRegistry, getMcpRegistryEntry } from "../services/mcp/registry.js";
import { isMcpServerEnabled, loadMcpPreferences, saveMcpServerState } from "../services/mcp/preferences.js";
import { GoogleWorkspaceOAuthProvider } from "../services/mcp/googleOAuth.js";
import { loadMcpConfigs } from "../services/mcp/config.js";
import { clearServerCache, getActiveMcpConnections } from "../services/mcp/client.js";
import { webBuild } from "../energy/web-build.js";
import { VERSION } from "../version.js";
import { getCCAgentPath } from "../utils/paths.js";
import { WebModelFiles, type ModelFile } from "./webModelFiles.js";
import { listWorkspaceDocuments, resolveWorkspaceDocument } from "./webLibrary.js";
import { loadMemoryHeaders } from "../context/memory/memdir.js";
import { WebScheduleStore, type WebScheduledTask } from "./webSchedules.js";
import { handleCustomization, readSessionTeam, saveSessionTeam, sessionTeamInstructions } from "./webCustomization.js";
import { generateNextPrompt, nextPromptReply, nextPromptUserText, webUserInstruction, type NextPromptContext } from "./webNextPrompt.js";
import { getActiveTeam } from "../state/teamContext.js";
import { clearPendingNotifications } from "../state/notificationStore.js";
import { createWebNotificationDispatcher } from "./webNotifications.js";
import { getRunningAsyncAgents } from "../state/asyncAgentStore.js";
import { browseWorkingFolders, listFolderLocations, pickNativeWorkingFolder, resolveWorkingFolder } from "./webWorkspaces.js";
import { browseWorkspaceFiles, previewWorkspaceFile, serveWorkspaceFile, saveWorkspaceAttachment, resolveWorkspaceFile, MAX_UPLOAD } from "./webFiles.js";
import { handleVisualization } from "./webVisualization.js";
import { AuditProcessingError, AuditReportProcessing } from "../services/data/audit-report-processing.js";
import { searchOfficeRetrieval } from "../energy/office-data-retrieval.js";
import { AUDIT_BODY_BYTES, AUDIT_PDF_MB, auditSizeHint } from "../../web/audit-upload.js";
import { getAllUserCommands } from "../commands/userCommands/registry.js";
import { isBuiltinCommandName, isTimedTurn } from "../commands/builtinCommandNames.js";
import { requireCurrentPlatformAccess, requirePlatformScope, withVerifiedPlatformRequest } from "../platform/account.js";
import { AccountError } from "../platform/accountClient.js";
import { readServiceConfiguration } from "../platform/serviceState.js";
import { changeWebApp, webAppsView } from "./webApps.js";
import { runPhotoshopWebTest } from "./webPhotoshop.js";
import { runComfyuiWebTest } from "./webComfyui.js";
import { runSketchupWebTest } from "./webSketchup.js";
import { runQgisWebTest } from "./webQgis.js";
import { runSshNodeWebTest } from "./webSshNode.js";
import { handleWhiteboard, WhiteboardError } from "./webWhiteboards.js";
import { serveWhiteboardAsset, WHITEBOARD_EDITOR_CSP } from "./webWhiteboardAssets.js";
import { CADCRAFT_BODY_LIMIT, CadcraftError, createCadcraftBridge, importCadcraftDrawing, openCadcraftFile, saveCadcraftFile, serveCadcraftAsset } from "./webCadcraft.js";
import { createGisPoiService, GisPoiError, parseGisBounds, type GisPilot } from "./webGis.js";
import { AMAP_CONFIG_PATH, AMAP_FRAME_HEADERS, AMAP_FRAME_PATH, AMAP_SERVICE_PREFIX, AmapError, createAmapService, isAmapFrameRequest } from "./webAmap.js";
import { createWhiteboardAIManager, WhiteboardAIError } from "./webWhiteboardAI.js";
import { createWhiteboardDesignManager, WhiteboardDesignError } from "./webWhiteboardDesign.js";
import { getDesignImageConfig, saveDesignImageConfig, DesignImageError } from "../services/images/designImageProvider.js";
import { bootstrapWorkfriendScheduler, clearWorkfriendTimers } from "../workfriend/scheduler.js";
import { sanitizeToolProgress, toolProgressSummary } from "../tools/toolProgress.js";
import { ENERGY_DRAFT_LIMIT, ENERGY_IMPORT_REQUEST_TIMEOUT_MS, ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS, ENERGY_REQUEST_LIMIT, EnergyError, OfficeEnergyTasks, publicEnergySnapshot, type EnergyWorkbench, type ProjectRainfallOffer } from "../energy/workbench.js";
import { energyBuildingTypeEntries } from "../energy/energy-building-fields.js";
import type { CompletedEnergyMeasurement, EnergySnapshot } from "../energy/types.js";
import type { EnergyWorkbenchRequest, EnergyWorkbenchResponse } from "../tools/energyWorkbenchRequest.js";
import { routeOfficeToolRequest, officeToolPreparationQuestion, type OfficeToolRoute, officeChatMode } from "../energy/office-chat-intent.js";
import { chooseOfficeToolFromClarification, classifyOfficeToolRequest, needsOfficeToolClassification, routeOfficeToolFollowup,
  withOfficeRoutingFallback } from "../energy/office-tool-routing.js";
import { isOfficeSurveySearchRequest } from "../energy/office-survey-search.js";
import { enableWaterSavingRetrofitTool } from "../tools/waterSavingRetrofitTool.js";
import { enableRainwaterReuseTool } from "../tools/rainwaterReuseTool.js";
import { enableLightingOptimizationTool } from "../tools/lightingOptimizationTool.js";
import { enableMonitoringPlatformTool } from "../tools/monitoringPlatformTool.js";
import { enableDistributedPhotovoltaicTool } from "../tools/distributedPhotovoltaicTool.js";
import { enableEnergyProjectContextTool, type EnergyProjectContextRequest } from "../tools/energyProjectContextTool.js";
import type { EnergyPortfolioWorkflowRequest } from "../tools/energyPortfolioWorkflowTool.js";
import { objectiveSchema } from "../energy/office-objectives.js";
import { exportStudyForWeb } from "../energy/office-study-export.js";
import { portfolioPreparationIntent, studyIntent } from "../energy/office-study-intent.js";
import { exportOfficePortfolioBundle } from "../energy/office-portfolio-export.js";
import { buildReportChecklist, reportPreflightMetrics, ReportPreflightError } from "../energy/report-checklist.js";
import { officeFeedbackSignals } from "../energy/office-feedback-signals.js";
import { recordRoute } from "../energy/office-rsi-journal.js";
import { rsiArchive } from "../energy/office-rsi-archive.js";
import { OfficeCustomerOutcomes } from "../energy/office-project-feedback.js";
import { energyWorkspaceFolder } from "../energy/office-workbench-input.js";
import { analyzeRsi, type RsiAnalysis } from "../energy/office-rsi-analysis.js";
import { rsiWorkbook } from "../energy/office-rsi-excel.js";
import { buildFeedbackExport } from "../energy/office-feedback-export.js";
import { searchOfficeDiagnosisCases } from "../energy/office-diagnosis-cases.js";
import { officeSurveyConflictMetrics } from "../energy/office-survey-conflict-metrics.js";
import { getArchivedToolExecutionMetrics, getToolExecutionMetrics } from "../tools/tool-execution-observability.js";
import { officeConfirmedToolArchive } from "../energy/office-tool-runtime.js";
import { officeTemplate } from "../energy/template.js";
import { MAX_MV_UPLOAD_REQUEST } from "../energy/office-project-execution.js";
import { enableEnergyReportComposeTool, type EnergyReportComposeRequest } from "../tools/energyReportComposeTool.js";
import { enableEnergySurveyCompleteTool } from "../tools/energySurveyCompleteTool.js";
import { enableEnergyMeasureDiagnosisTool, type MeasureInput } from "../tools/energyMeasureDiagnosisTool.js";
import { checkDiagnosisSelection } from "../energy/measure-diagnosis.js";
import { calculateMeasure } from "../energy/measure-calculation.js";
import { toolCards } from "../energy/office-tool-runtime.js";
import { selectedRows, type CompletionRequest } from "../energy/office-survey-completion.js";
import { enableEnergySurveyReviewTool, type EnergySurveyReviewRequest } from "../tools/energySurveyReviewTool.js";
import { energyAsk } from "../energy/agent.js";
import { RAINFALL_DOWNLOAD_TIMEOUT_MS } from "../energy/rainfall-download.js";
import { WEATHER_DOWNLOAD_TIMEOUT_MS } from "../energy/weather-download.js";
import type { ProjectWeatherOffer } from "../energy/office-project-weather.js";
import type { ProjectWeatherLookup, ProjectWeatherRequest } from "../tools/energyWeatherDataTool.js";
import { searchOfficeDatabase } from "../energy/office-database-search.js";

const execFileAsync = promisify(execFile);
const MAX_BODY_BYTES = 64 * 1024;
const WINDOWS_WEB_TOOL_GUIDANCE = [
  "For PDF text extraction, use PdfToMarkdown. For editable Word output from a PDF, use PdfToWord. Word COM can block on a conversion dialog and its process can outlive cancellation of the shell.",
  "For Node scripts run from PowerShell, use .mjs with import or .cjs with require, and declare every module you use, including node:fs. When showing only part of native command output, collect the result and check its exit code before limiting the displayed lines.",
].join("\n");

function isWebPermissionMode(value: unknown): value is PermissionMode {
  return value === "default" || value === "plan" || value === "auto" || value === "full";
}

type EnergyAdminSurface = "proposal" | "finance";
const energyAdminError = (surface: EnergyAdminSurface) => new EnergyError(
  surface === "finance" ? "仅管理员可以进入投资运营测算" : "仅管理员可以进入编辑方案", 403, "ENERGY_ADMIN_REQUIRED");
const retiredEnergyProject = () => new EnergyError("按项目生成方案功能已停用，请使用标准方案。", 410, "ENERGY_PROJECT_RETIRED");
const protectedEnergyHistory = () => new EnergyError("仅管理员可以进入编辑方案", 403, "ENERGY_PROTECTED_HISTORY");

async function hasEnergyAdminAccess(): Promise<boolean> {
  try {
    return (await requireCurrentPlatformAccess()).permissions.includes("admin.read");
  } catch (error) {
    if (!(error instanceof AccountError)) throw error;
    if (error.code === "cloud_session_required") {
      throw new EnergyError("CCAGENT 云端登录已失效，请联网重新登录后再试。", 401, error.code);
    }
    if (error.status === 401) throw error;
    throw new EnergyError("暂时无法核验 CCAGENT 管理员权限，请稍后重试。", 503, "ENERGY_ADMIN_UNAVAILABLE");
  }
}

async function requireEnergyAdmin(surface: EnergyAdminSurface): Promise<void> {
  if (!await hasEnergyAdminAccess()) throw energyAdminError(surface);
}

const publicEnergyInputs: Readonly<Record<string, readonly string[]>> = {
  import: ["importId", "files", "archiveToLibrary", "model"],
  "survey-save": ["values"],
  "survey-clear": [],
  resolve: ["conflictId", "value"],
  chat: ["chatId", "message", "model"],
  rainwater: ["op", "id", "rainwaterRevision", "inputs", "useDefaults"],
  "water-saving": ["op", "id", "waterSavingRevision", "inputs", "useDefaults"],
  "lighting-optimization": ["op", "id", "lightingOptimizationRevision", "inputs"],
  "monitoring-platform": ["op", "id", "monitoringPlatformRevision", "inputs"],
  "solar-pv": ["op", "id", "solarPvRevision", "inputs"],
  "transformer-efficiency": ["op", "id", "transformerEfficiencyRevision", "inputs"],
};

const energyDatabaseRoutes = new Map([
  ["database/surveys/import", "import"],
  ["database/surveys/save", "survey-save"],
  ["database/surveys/clear", "survey-clear"],
  ["database/surveys/calculate", "survey-calculate"],
  ["database/surveys/resolve", "resolve"],
  ["database/projects/report-output", "report-output"],
  ...["", "/search", "/asset", "/add", "/delete", "/toggle", "/graph"].map(suffix =>
    [`database/projects${suffix}`, `library${suffix}`] as const),
]);

function validatePublicEnergyBody(action: string, body: Record<string, unknown>): void {
  const allowed = publicEnergyInputs[action]!;
  if (body.op === "apply-recommendations" && allowed.includes("op")) {
    if (Object.keys(body).some(key => !["revision", "acceptRecommendations", "recommendations"].includes(key) && !allowed.includes(key))) {
      throw new EnergyError("推荐参数只能根据当前卡片中的选项填入。");
    }
    return;
  }
  if (Object.keys(body).some(key => key !== "revision" && !allowed.includes(key))) throw energyAdminError("proposal");
}

function containsEnergyProposalHistory(messages: readonly MessageParam[]): boolean {
  const chapterCalls = new Set<string>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type === "tool_use" && block.name === "EnergyProjectContext") {
        if ((block.input as EnergyProjectContextRequest | null)?.section) chapterCalls.add(block.id);
      }
      if (block.type === "tool_result" && !block.is_error && chapterCalls.has(block.tool_use_id)) return true;
    }
  }
  return false;
}

async function checkEnergySessionHistory(scope: EnergySessionScope | undefined, messages: readonly MessageParam[]) {
  if (scope?.projectMode) throw retiredEnergyProject();
  const containsProposal = Boolean(scope && containsEnergyProposalHistory(messages));
  if (containsProposal) await requireEnergyProposalHistoryAccess();
  return containsProposal;
}

async function requireEnergyProposalHistoryAccess(): Promise<void> {
  const allowed = await hasEnergyAdminAccess().catch(error => {
    if (error instanceof EnergyError || error instanceof AccountError) return false;
    throw error;
  });
  if (!allowed) throw protectedEnergyHistory();
}
type GitChange = { status: string; path: string; displayPath: string; previousPath?: string };

async function listGitChanges(workspace: string): Promise<GitChange[]> {
  const { stdout } = await execFileAsync("git", ["-c", "core.quotePath=false", "status", "--porcelain=v1", "-z", "--untracked-files=all"], {
    cwd: workspace, maxBuffer: 1024 * 1024,
  });
  const records = stdout.split("\0");
  const changes: GitChange[] = [];
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (!record || record.length < 4) continue;
    const status = record.slice(0, 2);
    const file = record.slice(3);
    const renamed = /[RC]/.test(status);
    const previousPath = renamed ? records[++index] : undefined;
    changes.push({
      status, path: file,
      displayPath: previousPath ? `${previousPath} → ${file}` : file,
      ...(previousPath ? { previousPath } : {}),
    });
  }
  return changes;
}

type PendingInteraction =
  | { id: string; kind: "permission"; payload: PermissionRequest; resolve: (decision: PermissionDecision) => void; recheckPermission: () => void }
  | { id: string; kind: "question"; payload: UserQuestionRequest; resolve: (response: UserQuestionResponse | null) => void };

type WebExecution = {
  timings?: import("../core/turnTimings.js").TurnTimings;
  id: string;
  startedAt: string;
  completedAt: string | null;
  reason: string | null;
  tools: Array<{ id: string; name: string; startedAt: string; completedAt: string | null; phase?: "preparing" | "running"; isError?: boolean; outcome?: "handoff" | "discarded"; detail?: string; summary?: string; progress?: string }>;
};

type NextPromptTurn = {
  turnId: string;
  model: string;
  context: NextPromptContext;
  request?: { controller: AbortController; result: Promise<string | null> };
};

type WebSession = {
  id: string;
  model: string;
  temporary: boolean;
  scheduled: boolean;
  team: string;
  energyScope?: EnergySessionScope;
  energyWorkbenchCards?: EnergyWorkbenchCard[];
  energyProposalHistory?: boolean;
  engine: QueryEngine;
  busy: boolean;
  liveTurn?: LiveTurnInput;
  turnSettled?: Promise<void>;
  steeringMessages: WeakSet<MessageParam>;
  draftSteering: SteeringPrompt[];
  restoredSnapshots: FileHistorySnapshotRecord[];
  clients: Set<ServerResponse>;
  events: Array<{ id: number; data: Record<string, unknown> }>;
  nextEventId: number;
  persistenceUnavailable: boolean;
  browserUrl?: string;
  lastTurn: TurnOutcome;
  nextPrompt?: NextPromptTurn;
  execution?: WebExecution;
  interactions: PendingInteraction[];
  approvalRevision: number;
  modelFiles?: ModelFile[];
};

function isSessionStorageError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code;
  return code === "EPERM" || code === "EACCES" || code === "EISDIR" || code === "ENOTDIR" || code === "EEXIST" || code === "EROFS" || code === "ENOSPC";
}

async function retrySessionWrite(action: () => Promise<unknown>): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { await action(); return; }
    catch (error) {
      if (!isSessionStorageError(error) || attempt >= 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 75 * (attempt + 1)));
    }
  }
}

function feedbackExcel(res: ServerResponse, name: string, data: unknown, analysis?: RsiAnalysis) {
  const bytes = rsiWorkbook(name, data, analysis);
  res.writeHead(200, { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "content-disposition": "attachment; filename*=UTF-8''" + name + ".xlsx",
    "content-length": bytes.length, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(bytes);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, maxBytes = MAX_BODY_BYTES, oversized?: () => Error): Promise<Record<string, unknown>> {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new Error("Expected application/json");
  if (oversized && Number(req.headers["content-length"]) > maxBytes) {
    req.resume();
    throw oversized();
  }
  const chunks: Buffer[] = [];
  let size = 0;
  // Preserve the socket long enough to return a structured 413 even on chunked uploads.
  for await (const chunk of oversized ? req.iterator({ destroyOnReturn: false }) : req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes && oversized) {
      req.resume();
      throw oversized();
    }
    if (size > maxBytes) throw new Error("Request body is too large");
    chunks.push(bytes);
  }
  // JSON syntax errors can contain submitted credential fragments. Keep parse
  // failures independent of the request bytes returned to the browser.
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}"); }
  catch { throw new Error("Invalid JSON body"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return value as Record<string, unknown>;
}

function publish(session: WebSession, data: Record<string, unknown>): void {
  const timestamp = new Date().toISOString();
  if (data.type === "turn_started") {
    session.execution = { id: randomUUID(), startedAt: timestamp, completedAt: null, reason: null, tools: [] };
    session.lastTurn = { turnId: session.execution.id };
    data = { ...data, startedAt: timestamp };
  }
  const execution = session.execution;
  if (data.type === "stream_restart" && (data.reason === "output_limit_continuation" || data.reason === "presentation_expansion_fallback" || data.reason === "live_update") && execution) {
    for (const tool of execution.tools) {
      if (tool.phase === "preparing" && !tool.completedAt) { tool.outcome = "discarded"; tool.completedAt = timestamp; }
    }
  }
  if (execution && ["tool_preparing", "tool_start", "tool_done"].includes(String(data.type)) && typeof data.id === "string" && typeof data.name === "string") {
    let tool = execution.tools.find(item => item.id === data.id);
    if (!tool) {
      // The timestamp describes when this worker observed the tool call, not CPU execution time.
      tool = { id: data.id, name: data.name, startedAt: timestamp, completedAt: null };
      execution.tools.push(tool);
    }
    tool.phase = data.type === "tool_preparing" ? "preparing" : "running";
    if (typeof data.summary === "string") tool.summary = data.summary;
    if (data.type === "tool_done") {
      tool.completedAt = timestamp; tool.isError = data.isError === true;
      if (data.outcome === "handoff") tool.outcome = "handoff";
      if (typeof data.detail === "string") tool.detail = data.detail;
    }
  }
  if (data.type === "tool_progress") {
    const tool = execution?.tools.find(item => item.id === data.id);
    // Ignore late callbacks and detached child tools; never reopen a finished call.
    if (!tool || tool.completedAt || execution?.completedAt) return;
    tool.progress = sanitizeToolProgress(String(data.detail || ""));
    data = { ...data, detail: tool.progress };
  }
  if (data.type === "turn_complete") {
    if (execution) {
      execution.completedAt = timestamp; execution.reason = String(data.reason || "completed");
      execution.timings = data.timings as WebExecution["timings"];
    }
    data = { ...data, completedAt: timestamp, ...terminalState(session) };
  }
  data = { ...data, timestamp, ...(execution ? { turnId: execution.id } : {}) };
  const event = { id: session.nextEventId++, data };
  session.events.push(event);
  if (session.events.length > 500) session.events.shift();
  const line = `id: ${event.id}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of session.clients) {
    if (!client.destroyed) client.write(line);
    else session.clients.delete(client);
  }
}

function observeExecution(getSession: () => WebSession, record: ExecutionRecorder): ExecutionRecorder {
  return async event => {
    await record(event);
    const session = getSession();
    if (session.execution?.id === event.turnId) session.lastTurn = projectTurnEvent(session.lastTurn, event, session.id);
  };
}

function terminalState(session: WebSession) {
  const running = session.busy && !session.execution?.completedAt;
  const approvalExpired = !session.execution && session.lastTurn.reason === "incomplete" && Boolean(session.lastTurn.pendingApprovals?.length);
  const failure = !running && session.lastTurn.reason === "model_error" ? session.lastTurn.failure ?? null : null;
  const knownQuotaFailure = failure?.source === "gateway" &&
    ["INSUFFICIENT_BALANCE", "KEY_LIMIT_EXCEEDED", "UPSTREAM_INSUFFICIENT_BALANCE"].includes(failure.code ?? "");
  return { lastTurnReason: running ? null : approvalExpired ? "approval_expired" : session.lastTurn.reason ?? null, lastTurnFailure: failure,
    nextPromptTurnId: !running && session.lastTurn.reason === "completed" && !session.interactions.length && !session.draftSteering.length
      ? session.nextPrompt?.turnId ?? null : null,
    resumableTurnId: approvalExpired || knownQuotaFailure || (failure?.legacy && failure.requestId) ? session.lastTurn.turnId ?? null : null };
}

function publishNextInteraction(session: WebSession): void {
  const next = session.interactions[0];
  if (next) publish(session, { type: "interaction", id: next.id, kind: next.kind, request: next.payload });
}

function enqueueInteraction(session: WebSession, pending: PendingInteraction): void {
  if (session.interactions.push(pending) === 1) publishNextInteraction(session);
}

function waitForQuestion(session: WebSession, request: UserQuestionRequest): Promise<UserQuestionResponse | null> {
  if (session.scheduled && session.clients.size === 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = randomUUID();
    enqueueInteraction(session, { id, kind: "question", payload: request, resolve });
  });
}

export function summarizeEvent(event: QueryEngineEvent): Record<string, unknown> | null {
  switch (event.type) {
    case "text": return { type: "text", text: event.text };
    case "tool_use_start": return { type: "tool_preparing", id: event.id, name: event.name };
    case "tool_use_ready": {
      const summary = toolProgressSummary(event.name, event.input);
      return { type: "tool_start", id: event.id, name: event.name, ...(summary ? { summary } : {}) };
    }
    case "tool_use_done": {
      let detail = "", outcome: "handoff" | undefined;
      if (event.result.isError) {
        detail = typeof event.result.content === "string" ? event.result.content : "工具返回错误，请核对执行记录。";
        if (event.name === "RhinoSequence") {
          try {
            const report = JSON.parse(detail);
            if (report.status === "handoff") {
              outcome = "handoff";
              detail = `批量执行已暂停。已执行 ${Array.isArray(report.executed_steps) ? report.executed_steps.length : 0} 步，请检查原因后继续剩余步骤。\n${typeof report.reason === "string" ? report.reason : ""}`;
            }
          } catch { /* Keep the bounded original error. */ }
        }
      }
      return { type: "tool_done", id: event.id, name: event.name, input: event.input, isError: event.result.isError === true,
        ...(outcome ? { outcome } : {}), ...(detail ? { detail: detail.slice(0, 2500) } : {}) };
    }
    case "assistant_message": return { type: "assistant", message: event.message };
    case "steering_notice": return { type: "notice", tone: event.isError ? "error" : "info", message: event.message };
    case "tool_result_message": return { type: "tool_result", message: event.message };
    // The Web client consumes incremental events and restores history with
    // GET /api/sessions/:id. Re-sending the entire history here is unused and
    // repeatedly copies image attachments and large tool results into SSE.
    case "messages_updated": return null;
    case "usage_updated": return { type: "usage", usage: event.totalUsage };
    // The session listens directly to mode changes, including those initiated inside a tool.
    case "mode_changed": return null;
    case "command": return { type: "notice", tone: event.kind, message: event.message };
    case "notice": return { type: "notice", tone: event.tone, message: `${event.title}: ${event.body}` };
    case "api_retry": return { type: "notice", tone: "info", message: event.message };
    case "error": return { type: "notice", tone: "error", message: event.error.message };
    case "model_changed": return { type: "model", model: event.model, source: event.source };
    case "stream_restart": return { type: "stream_restart", reason: event.reason };
    case "compacted": return { type: "notice", tone: "info", message: "上下文已压缩，将继续执行当前任务。" };
    default: return null;
  }
}

function sessionSnapshot(session: WebSession) {
  const state = session.engine.getState();
  const pending = session.interactions[0];
  return {
    sessionId: session.id, model: state.model, mode: session.engine.getPermissionMode(), temporary: session.temporary, browserUrl: session.browserUrl ?? null,
    messages: state.messages.map(message => session.steeringMessages.has(message) ? { ...message, steering: true } : message),
    draftSteering: session.draftSteering.map(prompt => prompt.text), usage: state.totalUsage, busy: session.busy, team: session.team,
    modelFiles: session.modelFiles ?? [], energyWorkbenchCards: session.energyWorkbenchCards?.slice(-1) ?? [],
    execution: session.execution ?? null, serverTime: new Date().toISOString(),
    lastEventId: session.nextEventId - 1, ...terminalState(session),
    recentNotices: session.events.map((item) => item.data).filter((item) => item.type === "notice").slice(-5),
    pending: pending ? { id: pending.id, kind: pending.kind, request: pending.payload } : null,
  };
}

function parseArgs(args: string[]): { port: number; workspace: string } {
  let port = 4173;
  let workspace = process.cwd();
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--port") {
      if (!args[i + 1]) throw new Error("--port requires a number");
      port = Number(args[++i]);
    } else if (args[i] === "--workspace") {
      if (!args[i + 1]) throw new Error("--workspace requires a path");
      workspace = path.resolve(args[++i]!);
    } else {
      throw new Error(`Unknown web option: ${args[i]}`);
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("--port must be 1–65535");
  return { port, workspace };
}

async function bootstrap(workspace: string): Promise<string> {
  const tryBootstrap = async (name: string, action: () => Promise<unknown>) => {
    try { await action(); }
    catch (error) { console.warn(`[ccagent web] ${name}: ${String(error)}`); }
  };
  await tryBootstrap("Agent Teams", () => bootstrapAgentTeams());
  await tryBootstrap("Agent Skills", () => bootstrapAgentSkills());
  await tryBootstrap("Agent preferences", () => bootstrapAgentStates());
  await tryBootstrap("Workfriend reminders", () => bootstrapWorkfriendScheduler());
  await tryBootstrap("Skills", () => bootstrapSkills(workspace));
  await tryBootstrap("Agents", () => bootstrapAgents(workspace));
  await tryBootstrap("Output styles", () => bootstrapOutputStyles(workspace));
  await tryBootstrap("Commands", () => bootstrapUserCommands(workspace));
  await tryBootstrap("Plugins", () => refreshActivePlugins(workspace, { applyMcp: false }));
  if (!process.env.ANTHROPIC_AUTH_TOKEN) {
    const token = await resolveApiKeyFromHelper(workspace).catch(() => null);
    if (token) process.env.ANTHROPIC_AUTH_TOKEN = token;
  }
  const additional = await readTrustedStringArraySetting(workspace, "additionalDirectories").catch(() => []);
  setAdditionalAllowedRoots(additional.map(directory => resolveSafePath(directory, workspace)));
  await applySessionRetentionPolicy(workspace);
  await cleanupOldFileHistoryBackups(workspace).catch(() => {});
  await refreshHookDisableFromSettings(workspace).catch(() => {});
  resetSessionThinkingState();
  try {
    const sources = await loadSettingSources(workspace);
    const alwaysThinkingEnabled = getScalarSetting<boolean>(sources, "alwaysThinkingEnabled", {
      predicate: (value) => typeof value === "boolean",
    });
    const effortLevel = getScalarSetting<string>(sources, "effortLevel", {
      predicate: (value) => value === "low" || value === "medium" || value === "high" || value === "max",
    });
    configureThinkingDefaults({
      ...(alwaysThinkingEnabled !== undefined ? { alwaysThinkingEnabled } : {}),
      ...(effortLevel !== undefined ? { effortLevel: effortLevel as "low" | "medium" | "high" | "max" } : {}),
    });
  } catch { /* Keep built-in thinking defaults. */ }
  void bootstrapMcp(workspace).catch((error) => console.warn(`[ccagent web] MCP: ${String(error)}`));
  void refreshActivePlugins(workspace).catch((error) => console.warn(`[ccagent web] Plugins: ${String(error)}`));
  return workspaceDefaultModel(workspace);
}

async function workspaceDefaultModel(workspace: string): Promise<string> {
  const configured = (await readMergedStringSetting(workspace, "model").catch(() => undefined))
    ?? (await readMergedStringSetting(workspace, "defaultModel").catch(() => undefined));
  if (configured && (configured !== envMain || localModelRuntime()?.main)) return configured;
  const previous = localModelRuntime()?.previousMain;
  if (previous) return previous;
  const official = await readServiceConfiguration().catch(() => null);
  const main = official?.routes.find(route => route.id === official.roles.main && route.service === "chat");
  return main ? "ccagent:" + main.id : DEFAULT_MODEL;
}

export async function runWebWorker(args: string[]): Promise<void> {
  await requirePlatformScope(0);
  const { port, workspace: initialWorkspace } = parseArgs(args);
  const workspace = await resolveWorkingFolder(initialWorkspace);
  process.chdir(workspace);
  // The CLI initially loads env from its launch directory; --workspace may
  // select a different trusted project, so re-evaluate the same trust rules.
  await loadEnv();
  let model = await bootstrap(workspace);
  let permissions = await loadPermissionSettings(workspace);
  const sessions = new Map<string, WebSession>();
  const modelFiles = new WebModelFiles();
  const deletedSessions = new Set<string>();
  let activeTurn: string | null = null;
  let energyTurn: string | null = null;
  let teamOwner: string | null = null;
  let pluginMutationBusy = false;
  let folderPickerBusy = false;
  let configuredMcpNames = new Set(Object.keys((await loadMcpConfigs(workspace)).servers));
  const pluginPreviews = new Map<string, { pluginId: string; fingerprint: string; expires: number }>();
  const scheduleStore = new WebScheduleStore();
  let schedulesReady = true;
  try { await scheduleStore.load(); }
  catch (error) { schedulesReady = false; console.warn(`[ccagent web] Scheduled tasks: ${String(error)}`); }
  let scheduleDispatching = false;
  let schedulePoll: Promise<void> | null = null;
  let shuttingDown = false;
  let notificationDispatcher: ReturnType<typeof createWebNotificationDispatcher<WebSession>> | undefined;
  const workspaceListPath = getCCAgentPath("web-workspaces.json");
  async function listWebWorkspaces(): Promise<string[]> {
    let saved: unknown = [];
    try { saved = JSON.parse(await readFile(workspaceListPath, "utf8")); }
    catch { /* The default workspace is always available. */ }
    return [...new Set([workspace, ...(Array.isArray(saved) ? saved.filter((item): item is string => typeof item === "string" && path.isAbsolute(item)) : [])])].slice(0, 20);
  }
  const entryDir = path.dirname(path.resolve(process.argv[1] ?? ""));
  const webRoots = [path.resolve(entryDir, "../web"), path.resolve(entryDir, "../../web")];
  let webRoot = "";
  for (const candidate of webRoots) {
    if (await stat(path.join(candidate, "index.html")).then(() => true, () => false)) {
      webRoot = candidate;
      break;
    }
  }
  if (!webRoot) throw new Error("Web assets are missing. Run npm run build or reinstall CCAGENT.");
  const cadcraft = createCadcraftBridge(workspace);
  const gisPoi = createGisPoiService(fetch, async () => JSON.parse(await readFile(path.join(webRoot, "gis-shichahai.json"), "utf8")) as GisPilot);
  const amap = createAmapService();
  let activeCadcraftToken: string | undefined;
  const energyTasks = new OfficeEnergyTasks(getCCAgentPath(), workspace, webRoot);
  async function workspaceLearningFeedback(signal: AbortSignal) {
    const { tasks } = await energyTasks.list();
    const samples = [];
    for (const { id } of tasks) {
      signal.throwIfAborted();
      samples.push(await energyTasks.use(id, false, project => project.execution.learningFeedback()));
    }
    return samples;
  }
  const dataProcessing = new AuditReportProcessing();
  enableWaterSavingRetrofitTool();
  enableRainwaterReuseTool();
  enableLightingOptimizationTool();
  enableMonitoringPlatformTool();
  enableDistributedPhotovoltaicTool();
  enableEnergyProjectContextTool();
  enableEnergyReportComposeTool();
  enableEnergySurveyReviewTool();
  enableEnergySurveyCompleteTool();
  enableEnergyMeasureDiagnosisTool();
  // Source-mode entrypoints and the packaged binary have different parents.
  const chartsPath = path.join(webRoot, "../dist/charts.js");

  type WorkbenchTool = EnergyWorkbenchCard["tool"];
  type WorkbenchToolCard<Result> = { id: string; status: "choose" | "review" | "done" | "cancelled"; result?: Result;
    previousResult?: CompletedEnergyMeasurement<Result> };
  type WorkbenchToolOpened = EnergyWorkbenchCard & { status: "awaiting_confirmation" };
  type WorkbenchTask = { id: string; title?: string; initialCard?: { tool: WorkbenchTool; operationId: string } };
  const workbenchToolTitles: Record<WorkbenchTool, string> = {
    "water-saving": "节水改造比选", rainwater: "雨水回用测算", "lighting-optimization": "照明系统优化",
    "monitoring-platform": "能源监测平台系统", "solar-pv": "分布式光伏测算", "transformer-efficiency": "变压器能效提升测算",
  };
  const energyTurnRoutes = new WeakMap<WebSession, { route: OfficeToolRoute; text: string; routeRunId?: string }>();
  const preparedEnergyTools = new WeakMap<WebSession, {
    turnId: string; tasks: Map<string, Promise<WorkbenchToolOpened>>; task?: Promise<WorkbenchTask>;
  }>();
  const weatherDecisions = new WeakMap<WebSession, { turnId: string; offers: Map<string, Promise<ProjectWeatherLookup>> }>();

  function energyToolTurn(session: WebSession, signal: AbortSignal) {
    const turnId = session.execution?.id;
    if (session.scheduled || !turnId) throw new EnergyError("请在交互式对话中调用合同能源工具。");
    const assertCurrent = async () => {
      signal.throwIfAborted();
      if (deletedSessions.has(session.id) || !session.busy || session.execution?.id !== turnId || shuttingDown) {
        throw new EnergyError("当前对话已结束，请重新调用合同能源工具。", 409);
      }
      await requirePlatformScope(0);
    };
    return { turnId, assertCurrent, signal };
  }

  async function energyModelContext(selected: string, importing: boolean, signal: AbortSignal) {
    const allowed = (await webModels()).find(item => item.id === selected && item.available && item.mainModelSelectable);
    if (!allowed) return;
    const local = Boolean(allowed.localGateway || allowed.localEndpoint);
    return importing ? { importModel: { label: allowed.model, local,
      timeoutMs: local ? ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS : 240_000,
      ask: (modelSignal: AbortSignal) => energyAsk(selected, modelSignal, local ? ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS : undefined) } }
      : { ask: energyAsk(selected, signal), model: selected };
  }

  async function classifyEnergyIntake(request: unknown, selected: string, signal: AbortSignal) {
    if (!needsOfficeToolClassification(request)) return classifyOfficeToolRequest(request);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const primary = effectiveModelHandle(selected);
    const local = localModelRuntime();
    // Explicit local-services selection is the only source of an automatic backup profile.
    const backup = primary === envMain && local?.deepseek && !local.deepseekIsMain ? envDeepSeek : undefined;
    const [available, backupContext] = await Promise.all([
      energyModelContext(primary, false, deadline),
      backup ? energyModelContext(backup, false, deadline) : undefined,
    ]);
    const primaryDeadline = backupContext ? AbortSignal.timeout(5_000) : undefined;
    const primaryAsk = available?.ask && primaryDeadline
      ? energyAsk(primary, AbortSignal.any([deadline, primaryDeadline])) : available?.ask;
    return classifyOfficeToolRequest(request, withOfficeRoutingFallback(primaryAsk, backupContext?.ask, signal, primaryDeadline), signal);
  }

  async function importEnergyAttachments(scope: EnergySessionScope, paths: unknown, selected: string, signal: AbortSignal) {
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 10 || paths.some(file => typeof file !== "string"
      || !/^\.ccagent\/attachments\/[\da-f-]{36}\/[^/\\]+$/iu.test(file))) {
      throw new EnergyError("每次可上传 1 至 10 个合同能源调研附件。");
    }
    const files: { name: string; data: string }[] = [];
    let total = 0;
    for (const file of new Set(paths as string[])) {
      signal.throwIfAborted();
      const resolved = await resolveWorkspaceFile(workspace, file);
      total += resolved.info.size;
      if (total > 16 * 1024 * 1024) throw new EnergyError("单批调研附件最多 16 MB。");
      files.push({ name: path.posix.basename(resolved.relative), data: (await readFile(resolved.filePath, { signal })).toString("base64") });
    }
    const assertCurrent = async () => { await requirePlatformScope(0); };
    const context = await energyModelContext(selected, true, signal);
    return energyTasks.use(scope.taskId, true, async workbench => {
      const { state } = await workbench.view();
      await workbench.mutate("import", { files, revision: state.revision }, { signal, assertCurrent, ...context });
    });
  }

  async function confirmRainfallInConversation(session: WebSession, offer: ProjectRainfallOffer, signal: AbortSignal) {
    const scope = session.energyScope;
    if (!scope) return;
    const question = `降水数据库找不到「${offer.locality}」的完整逐日数据。是否搜索并下载？`;
    const download = "搜索并下载";
    const answer = await waitForQuestion(session, { questions: [{ header: "降水数据", question, options: [
      { label: download, description: "使用行政区名称和代表坐标查询降水数据并保存。主源不可用时可使用已配置的国内备用接口。" },
      { label: "暂不下载", description: "继续处理项目资料。" },
    ] }] });
    if (signal.aborted || answer?.answers[question] !== download) return;
    const context = energyToolTurn(session, AbortSignal.any([signal, AbortSignal.timeout(RAINFALL_DOWNLOAD_TIMEOUT_MS)]));
    publish(session, { type: "notice", tone: "info", message: `正在获取「${offer.locality}」的逐日降水数据…` });
    try {
      const result = await energyTasks.use(scope.taskId, false, workbench => workbench.acquireProjectRainfall(offer.token, context));
      await context.assertCurrent();
      publish(session, { type: "notice", tone: "info", message: result.message });
    } catch (error) {
      if (signal.aborted) return;
      const message = context.signal.aborted ? "降水查询超时，可在数据库中重新查询或上传。"
        : error instanceof Error ? error.message : "降水数据获取失败。";
      publish(session, { type: "notice", tone: "error", message });
    }
  }

  async function confirmWeatherInConversation(session: WebSession, offer: ProjectWeatherOffer, signal: AbortSignal): Promise<ProjectWeatherLookup> {
    const scope = session.energyScope;
    if (!scope || scope.projectMode || session.scheduled) return { status: "pending", message: "请在项目对话或「气象数据」中确认下载。" };
    const { turnId, assertCurrent } = energyToolTurn(session, signal);
    await assertCurrent();
    let decisions = weatherDecisions.get(session);
    if (decisions?.turnId !== turnId) {
      decisions = { turnId, offers: new Map() };
      weatherDecisions.set(session, decisions);
    }
    const existing = decisions.offers.get(offer.token);
    if (existing) return existing;
    const decision = (async (): Promise<ProjectWeatherLookup> => {
      const { token, ...request } = offer;
      const question = `本地缺少「${request.locality}」${request.startDate} 至 ${request.endDate} 的完整气温数据。是否查询并下载？`;
      const download = "查询并下载";
      const answer = await waitForQuestion(session, { questions: [{ header: "气象数据", question, options: [
        { label: download, description: "在线查询仅使用行政区名、代表坐标和日期。逐日日均气温和逐小时气温保存到气象数据。" },
        { label: "暂不下载", description: "继续使用已确认的项目资料。" },
      ] }] });
      signal.throwIfAborted();
      if (answer?.answers[question] !== download) return { status: "declined", request, message: "本次暂不下载。气象数据仍待补充。" };
      const deadline = AbortSignal.timeout(WEATHER_DOWNLOAD_TIMEOUT_MS);
      const context = { signal: AbortSignal.any([signal, deadline]), assertCurrent };
      publish(session, { type: "notice", tone: "info", message: `正在获取「${request.locality}」的逐日和逐小时气温…` });
      try {
        const data = await energyTasks.use(scope.taskId, false, workbench => workbench.projectWeather.acquire(token, request, context));
        await assertCurrent();
        publish(session, { type: "notice", tone: "info", message: `已加载「${request.locality}」的气温数据。来源 ${data.dataset.label}。` });
        return { status: "available", data };
      } catch (error) {
        signal.throwIfAborted();
        const message = deadline.aborted ? "气象数据下载超时，可在数据库中重新查询。"
          : error instanceof Error ? error.message : "气象数据下载失败。";
        publish(session, { type: "notice", tone: "error", message });
        return { status: "missing", request, message };
      }
    })();
    decisions.offers.set(offer.token, decision);
    return decision;
  }

  async function readProjectWeather(session: WebSession, request: ProjectWeatherRequest, signal = new AbortController().signal): Promise<ProjectWeatherLookup> {
    const scope = session.energyScope;
    if (!scope || scope.projectMode || session.scheduled) return { status: "pending", message: "请在对应的合同能源任务中查询气象数据。" };
    const context = energyToolTurn(session, signal);
    await context.assertCurrent();
    const result = await energyTasks.use(scope.taskId, false, workbench => workbench.projectWeather.lookup(request, signal));
    await context.assertCurrent();
    return result.status === "missing" ? confirmWeatherInConversation(session, result.offer, signal) : result;
  }

  async function readEnergyProject(session: WebSession, request: EnergyProjectContextRequest, signal = new AbortController().signal) {
    const scope = session.energyScope;
    if (scope?.projectMode) throw retiredEnergyProject();
    if (scope && request.taskId && request.taskId !== scope.taskId) {
      throw new EnergyError("请在目标合同能源任务中查询该任务的资料。", 403, "ENERGY_DATABASE_TASK");
    }
    const context = energyToolTurn(session, signal);
    const { assertCurrent } = context;
    await assertCurrent();
    if (request.section) {
      await requireEnergyAdmin("proposal");
      throw new EnergyError("请打开编辑方案查看正式方案章节。", 409, "ENERGY_USE_PROPOSAL_EDITOR");
    }
    const taskId = scope?.taskId ?? request.taskId ?? "default";
    return searchOfficeDatabase(energyTasks, taskId, request, { ...context, processing: async () => {
      const { user } = await requirePlatformScope();
      return dataProcessing.retrievalCatalog({ workspace, accountId: user.id });
    } }, !scope);
  }

  async function previewEnergyTiers(session: WebSession, request: unknown, signal = new AbortController().signal) {
    const scope = session.energyScope;
    if (!scope) return undefined;
    if (scope.projectMode) throw retiredEnergyProject();
    const context = energyToolTurn(session, signal);
    await context.assertCurrent();
    const result = await energyTasks.use(scope.taskId, false, workbench => workbench.execution.previewTiers(request, signal));
    await context.assertCurrent();
    return result;
  }

  async function runEnergyPortfolioWorkflow(session: WebSession, request: EnergyPortfolioWorkflowRequest, signal = new AbortController().signal) {
    const scope = session.energyScope;
    if (!scope) throw new EnergyError("请打开对应合同能源项目的任务对话。", 409);
    if (scope.projectMode) throw retiredEnergyProject();
    const context = energyToolTurn(session, signal);
    await context.assertCurrent();
    const preparation = request.operation === "prepare" ? portfolioPreparationIntent(energyTurnRoutes.get(session)?.text ?? "") : undefined;
    if (preparation?.question) throw new EnergyError(preparation.question, 400, "ENERGY_PORTFOLIO_INTENT");
    const { user } = await requirePlatformScope(0);
    return await energyTasks.use(scope.taskId, request.operation === "prepare", async workbench => {
      const execution = workbench.execution;
      if (request.operation === "study") {
        const study = await workbench.study.read();
        if (!study) throw new EnergyError("请先在多目标比选中上传能源审计 PDF，或导入工作簿、情景参数计算。", 409);
        const objectives = study.objectives.filter(o => !request.objective || o.code === request.objective);
        await context.assertCurrent();
        return { taskId: scope.taskId, status: study.status, fingerprint: study.fingerprint, projectName: study.input.projectName,
          contractType: study.audit ? null : study.input.financialReview.contract.type,
          stages: study.stages, audit: study.audit && { fileName: study.audit.fileName, analysis: study.audit.analysis,
            issues: study.audit.evidence.issues, missing: study.audit.evidence.missing, sources: study.input.sources }, notes: study.input.notes, diagnoses: study.diagnoses, constraints: study.input.portfolio.constraints, objectives,
          candidates: study.candidates.filter(c => objectives.some(o => o.candidateId === c.id)) };
      }
      if (request.operation === "list") {
        const items = await execution.review.list();
        await context.assertCurrent();
        return { taskId: scope.taskId, items };
      }
      const run = request.operation === "read" ? await execution.review.read(request.id)
        : await execution.prepare(preparation?.objective ? { ...request.input, preference: { ...request.input.preference, orientation: preparation.objective } }
          : request.input, { ...context, actor: user.email || user.id });
      await context.assertCurrent();
      const decision = run.review.decision;
      return {
        taskId: scope.taskId, id: run.id, revision: run.revision, fingerprint: run.fingerprint, baselineVersion: run.baseline.version,
        coefficientFingerprint: run.coefficientTable.fingerprint, status: run.approval ? "approved" : run.result.status,
        contractType: run.contractType ?? run.financialReview?.contract.type ?? (run.approval?.contract ? "shared" : null),
        viewpoint: run.coefficientTable.viewpoint, preference: run.review.preference,
        objectives: run.review.objectives, decision, candidateCount: run.review.ranking.length,
        candidates: run.review.ranking.filter((c, i) => i < 12 || run.review.objectives?.some(o => o.candidateId === c.id)
          || c.id === run.approval?.candidateId || decision?.status === "evaluated" && c.id === decision.result.choice)
          .map(({ id, rank, score, risk, metrics, financialReview }) => ({ id, rank, score, risk, metrics, financialReview })),
        scenarios: run.result.scenarios.map(({ orientation, label, status, conflicts }) => ({ orientation, label, status, conflicts })),
        sensitivity: run.result.sensitivity?.robustness, excludedTiers: run.result.excludedTiers,
        ...(run.approval && { approval: run.approval }),
      };
    });
  }

  async function composeEnergyReport(session: WebSession, request: EnergyReportComposeRequest, signal = new AbortController().signal) {
    const scope = session.energyScope;
    if (!scope) throw new EnergyError("请打开合同能源管理任务对话，再编排合同能源报告。");
    if (scope.projectMode) throw retiredEnergyProject();
    const context = energyToolTurn(session, signal);
    await context.assertCurrent();
    const modelContext = request.operation === "compose" && request.narrative && !request.studyFingerprint
      ? await energyModelContext(effectiveModelHandle(session.model), false, signal) : undefined;
    const result = await energyTasks.use(scope.taskId, request.operation === "compose" || request.operation === "set_fields",
      workbench => workbench.composeReport(request, { ...context, ask: modelContext?.ask }));
    await context.assertCurrent();
    const handoff = <T extends { id: string; artifacts: { id: string; name: string; format: string }[] }>(report: T) => {
      const artifacts = report.artifacts.map(artifact => {
        const query = new URLSearchParams({ task: scope.taskId, id: artifact.id, format: artifact.format });
        return { ...artifact, downloadUrl: `/api/energy/database/projects/report-output?${query}` };
      });
      return { ...report, reportId: report.id, artifacts, downloadUrl: artifacts[0]?.downloadUrl };
    };
    if (result.status === "completed") return { ...handoff(result), taskId: scope.taskId };
    if (result.status === "variants_completed") return { ...result, taskId: scope.taskId, reports: result.reports.map(handoff) };
    return result;
  }

  async function completeEnergySurvey(session: WebSession, request: CompletionRequest, signal = new AbortController().signal) {
    const scope = session.energyScope;
    if (!scope) throw new EnergyError("请在合同能源管理的任务对话中补全调研报告。");
    if (scope.projectMode) throw retiredEnergyProject();
    const ctx = energyToolTurn(session, signal);
    await ctx.assertCurrent();
    const { user } = await requirePlatformScope();
    const plan = await energyTasks.use(scope.taskId, false, bench => bench.previewSurveyCompletion(request,
      { store: dataProcessing, scope: { workspace, accountId: user.id } }, signal));
    await ctx.assertCurrent();
    const { choices, ...summary } = plan.card;
    if (!choices.length) return { ...summary, status: "empty", applied: 0, message: "未找到能安全补填的空白项。请核对资料启用状态、文件名及账期。" };
    const response = await waitForQuestion(session, { questions: [], energySurveyCompletion: plan.card });
    await ctx.assertCurrent();
    if (!response) return { status: "cancelled", revision: summary.revision, applied: 0 };
    const receipt = await energyTasks.use(scope.taskId, true, bench =>
      bench.applySurveyCompletion(plan, response.answers.energySurveySelection!, { ...ctx, actor: user.id }));
    return { ...summary, ...receipt };
  }

  async function runMeasureDiagnosis(session: WebSession, request: MeasureInput, signal = new AbortController().signal) {
    const scope = session.energyScope;
    if (!scope || scope.projectMode) throw new EnergyError("请在当前合同能源任务中诊断改造机会。");
    const { operation, calculation, ...query } = request;
    if (calculation) query.codes=[calculation.code];
    const ctx = energyToolTurn(session,signal);
    await ctx.assertCurrent();
    const {user} = await requirePlatformScope();
    const preview = await energyTasks.use(scope.taskId,false, bench => bench.measures({operation:"inspect",query},ctx));
    await ctx.assertCurrent();
    if (preview.status !== "preview") throw new EnergyError("诊断预览无效。");
    if (operation==="calculate" && calculation) {
      const item=preview.items.find(m=>m.code===calculation.code);
      if(!item || item.issue) throw new EnergyError("措施已排除或当前不可用。",422);
      return {...preview,estimate:calculateMeasure(calculation)};
    }
    if (operation !== "request_review" || !preview.items.some(row=>!row.issue)) return preview;
    const answer = await waitForQuestion(session,{questions:[],energyMeasureDiagnosis:preview});
    await ctx.assertCurrent();
    if (!answer) return {...preview, status:"cancelled",items:[]};
    const {selected,open,rows} = checkDiagnosisSelection(preview,JSON.parse(answer.answers.measureChoice!));
    const result = await energyTasks.use(scope.taskId,true,bench => bench.measures({
      operation:"confirm",query,selected,accept:true,fingerprint:preview.fingerprint
    },{...ctx,actor:user.id}));
    await ctx.assertCurrent();
    if (!open || result.status!=="confirmed") return result;
    const tool = rows[0]!.card as WorkbenchTool;
    const snapshot = await energyTasks.use(scope.taskId,false,workbench=>workbench.view());
    const current = snapshot[toolCards[tool]];
    if (snapshot.state.revision !== result.revision || current?.status==="choose" || current?.status==="review") {
      return {...result,message:"选择已保存，调研已更新或存在待处理的参数卡，请先核对。"};
    }
    const card = await runEnergyWorkbench<unknown>(session,tool,{operation:"prepare"},s=>s[toolCards[tool]],signal,result.revision);
    return {...result,card};
  }

  const pendingSurveyReviews = new WeakMap<WebSession, Promise<unknown>>();

  async function runEnergySurveyReview(session: WebSession, request: EnergySurveyReviewRequest, signal = new AbortController().signal) {
    const scope = session.energyScope;
    if (!scope) throw new EnergyError("请在合同能源管理的任务对话中核验调研数据。");
    if (scope.projectMode) throw retiredEnergyProject();
    const context = energyToolTurn(session, signal);
    await context.assertCurrent();
    if (request.operation === "inspect") {
      const workflow = await energyTasks.use(scope.taskId, false, workbench => workbench.agentWorkflow(signal));
      await context.assertCurrent();
      return workflow;
    }
    const pending = pendingSurveyReviews.get(session);
    if (pending) return pending;
    const review = confirmSurveyInConversation(session, scope.taskId, context);
    pendingSurveyReviews.set(session, review);
    try { return await review; }
    finally { if (pendingSurveyReviews.get(session) === review) pendingSurveyReviews.delete(session); }
  }

  async function confirmSurveyInConversation(session: WebSession, taskId: string, context: ReturnType<typeof energyToolTurn>) {
    const workflow = await energyTasks.use(taskId, false, workbench => workbench.agentWorkflow(context.signal));
    await context.assertCurrent();
    if (workflow.status !== "ready" && workflow.status !== "stale") return workflow;
    const response = await waitForQuestion(session, { questions: [], energySurveyReview: workflow });
    await context.assertCurrent();
    if (!response) return { ...workflow, status: "cancelled" as const, message: "用户取消了调研数据签认。" };
    return energyTasks.use(taskId, true, workbench => workbench.confirmAgentWorkflow({
      revision: workflow.revision, reviewer: response.answers.energySurveyReviewer,
    }, context));
  }

  async function selectToolProject(session: WebSession, tasks: readonly { id: string; title: string }[],
    context: ReturnType<typeof energyToolTurn>) {
    const projectKey = (value: string) => value.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
    const text = projectKey(energyTurnRoutes.get(session)?.text ?? "");
    const projects = (await Promise.all(tasks.map(task => energyTasks.use(task.id, false, async workbench => {
      const { projectData, approved } = await workbench.databaseBaseline();
      const fields = projectData.fields.length ? projectData.fields : approved?.projectData?.fields ?? [];
      return { ...task, hasData: fields.length > 0, name: fields.find(field => field.id === "projectName")?.value };
    }).catch(error => {
      if (error instanceof EnergyError && error.code === "ENERGY_TASK_NOT_FOUND") return undefined;
      throw error;
    })))).filter(project => project !== undefined);
    await context.assertCurrent();
    const named = projects.filter(project => [project.name, project.title].some(name => {
      const key = projectKey(name ?? "");
      return key.length >= 3 && text.includes(key);
    }));
    if (named.length === 1) return named[0];
    const linked = [...(session.energyWorkbenchCards ?? [])].reverse()
      .map(receipt => projects.find(project => project.id === receipt.taskId)).find(Boolean);
    if (!named.length && linked) return linked;
    const candidates = named.length ? named : projects.filter(project => project.hasData);
    if (candidates.length <= 1) return candidates[0];
    const question = "有多个合同能源任务可用。本次用哪个任务的调研数据填入参数卡？";
    const createEmpty = "新建空白任务";
    const labels = candidates.map(({ name, title }) => name && name !== title ? `${name.slice(0, 80)}（${title}）` : title);
    const choices = candidates.map((candidate, index) => ({
      candidate, label: labels[index] !== createEmpty && labels.lastIndexOf(labels[index]!) === labels.indexOf(labels[index]!)
        ? labels[index]! : `${labels[index]}（${candidate.id.slice(-8)}）`,
    }));
    const answer = await waitForQuestion(session, { questions: [{ header: "选择项目", question, options: [
      ...choices.map(({ label }) => ({ label })),
      { label: createEmpty },
    ] }] });
    await context.assertCurrent();
    const choice = answer?.answers[question];
    if (choice === createEmpty) return undefined;
    const selected = choices.find(({ label }) => label === choice)?.candidate;
    if (selected) return selected;
    throw new EnergyError("已取消选择项目，本次没有打开参数卡。", 409, "ENERGY_TOOL_TASK_REQUIRED");
  }

  async function runEnergyWorkbench<Result>(
    session: WebSession, action: WorkbenchTool, request: EnergyWorkbenchRequest,
    card: (snapshot: EnergySnapshot) => WorkbenchToolCard<Result> | undefined, signal = new AbortController().signal, diagnosisRevision?: number,
  ): Promise<EnergyWorkbenchResponse<Result>> {
    const context = energyToolTurn(session, signal);
    const { assertCurrent, turnId } = context;
    const scope = session.energyScope;
    if (scope?.projectMode) throw retiredEnergyProject();
    if (scope && request.taskId && request.taskId !== scope.taskId) {
      throw new EnergyError(request.operation === "read_result" ? "请读取当前合同能源任务的测算结果。"
        : "请在当前合同能源任务中打开参数卡。", 403);
    }
    const title = workbenchToolTitles[action];
    const explicitTask = scope?.taskId ?? request.taskId;
    await assertCurrent();
    if (request.operation === "read_result") {
      const receipts = session.energyWorkbenchCards ?? [];
      const taskId = explicitTask ?? [...receipts].reverse().find(card => card.tool === action)?.taskId;
      if (!taskId) throw new EnergyError("请指定工具卡返回的合同能源任务编号。");
      const current = card(await energyTasks.use(taskId, false, workbench => workbench.view()));
      await assertCurrent();
      if (current?.status === "done" && current.result) {
        return { status: "completed", taskId, operationId: current.id, result: current.result };
      }
      if (current?.previousResult) {
        const pending = current.status === "choose" || current.status === "review";
        return { status: "completed", taskId, ...current.previousResult, ...(pending && { pendingOperationId: current.id }),
          message: pending ? "这是上次已确认的结果。当前参数卡还在等待确认。" : "这是上次已确认的结果。" };
      }
      if (!current) return { status: "not_started", taskId, message: `该任务还没有${title}。` };
      if (current.status === "cancelled") return { status: "cancelled", taskId, message: `该次${title}已取消。` };
      return { status: "pending_confirmation", taskId, operationId: current.id, message: `该任务的${title}尚未确认测算。` };
    }

    // The authenticated card answer authorizes only the selected tool and exact reviewed revision.
    const officeToolRoute: OfficeToolRoute | undefined = diagnosisRevision === undefined
      ? energyTurnRoutes.get(session)?.route : {kind:"open", tool:action, parameters:{}};
    const question = officeToolPreparationQuestion(officeToolRoute, action);
    if (question) return { status: "needs_clarification", message: question };
    let prepared = preparedEnergyTools.get(session);
    if (prepared?.turnId !== turnId) {
      prepared = { turnId, tasks: new Map() };
      preparedEnergyTools.set(session, prepared);
    }
    const open = async (workbench: EnergyWorkbench, revision: number) =>
      card(await workbench.mutate(action, { op: "start", revision }, { ...context, officeToolRoute,
        routeRunId: energyTurnRoutes.get(session)?.routeRunId, measurementProjectOnly: true }))?.id;
    const choose = async (): Promise<WorkbenchTask> => {
      const { tasks } = await energyTasks.list();
      const selected = await selectToolProject(session, tasks, context);
      if (selected) return selected;
      let operationId: string | undefined;
      const created = await energyTasks.create(assertCurrent, signal, { title,
        async initialize(workbench) { operationId = await open(workbench, 0); },
      });
      if (!operationId) throw new EnergyError(`暂时无法打开${title}参数卡，请重试。`, 500);
      return { id: created.taskId, title: created.tasks.find(item => item.id === created.taskId)?.title,
        initialCard: { tool: action, operationId } };
    };
    const selected: WorkbenchTask = explicitTask === undefined
      ? await (prepared.task ??= choose())
      : { id: explicitTask, title: (await energyTasks.list()).tasks.find(item => item.id === explicitTask)?.title };
    const { id: taskId, title: taskTitle, initialCard } = selected;
    const preparationKey = `${action}:${taskId}`;
    const previous = prepared.tasks.get(preparationKey);
    if (previous) return previous;
    const task = (async (): Promise<WorkbenchToolOpened> => {
      const operationId = initialCard?.tool === action ? initialCard.operationId
        : await energyTasks.use(taskId, true, async workbench => open(workbench, diagnosisRevision ?? (await workbench.view()).state.revision));
      if (!operationId) throw new EnergyError(`暂时无法打开${title}参数卡，请重试。`, 500);
      await assertCurrent();
      const existing = session.energyWorkbenchCards ?? [];
      const receipt: EnergyWorkbenchCard = { tool: action, taskId, taskTitle, operationId,
        sequence: (existing.at(-1)?.sequence ?? 0) + 1,
        message: `「${title}」参数卡已在当前对话中打开。请核对参数并确认测算。` };
      session.energyWorkbenchCards = [...existing.filter(item => item.tool !== action || item.taskId !== taskId), receipt].slice(-ENERGY_WORKBENCH_CARD_LIMIT);
      await persistTranscript(session, { type: "energy_workbench_card", timestamp: new Date().toISOString(), card: receipt })
        .catch(error => console.warn("[ccagent web] Unable to persist energy workbench card:", error instanceof Error ? error.message : String(error)));
      await assertCurrent();
      publish(session, { type: "energy_workbench_card", ...receipt });
      return { status: "awaiting_confirmation", ...receipt };
    })();
    prepared.tasks.set(preparationKey, task);
    try { return await task; }
    catch (error) {
      if (prepared.tasks.get(preparationKey) === task) prepared.tasks.delete(preparationKey);
      throw error;
    }
  }

  async function deliverModelFile(session: WebSession, filePath: string, projectDirectory: string): Promise<void> {
    if (deletedSessions.has(session.id)) return;
    const file = await modelFiles.register(session.id, filePath, projectDirectory, session.temporary);
    (session.modelFiles ??= []).push(file);
    publish(session, { type: "model_file", file });
    if (!file.persistent && !session.temporary) publish(session, {
      type: "notice", tone: "error", message: "模型文件已保存，但文件入口暂时无法写入聊天记录。请复制卡片中的保存地址。",
    });
  }

  function registerSession(session: WebSession): void {
    session.engine.onModeChange(mode => {
      session.approvalRevision++;
      publish(session, { type: "mode", mode });
      const visible = session.interactions[0];
      const approvals = session.interactions.filter(item => item.kind === "permission");
      session.interactions = session.interactions.filter(item => item.kind === "question");
      if (visible?.kind === "permission") {
        publish(session, { type: "interaction_resolved", id: visible.id });
        publishNextInteraction(session);
      }
      for (const approval of approvals) approval.recheckPermission();
    });
    sessions.set(session.id, session);
    if (process.connected) process.send?.({ type: "ccagent:session-owned", sessionId: session.id }, () => {});
  }

  async function openSession(id: string): Promise<WebSession> {
    if (deletedSessions.has(id)) throw new Error("Session not found");
    const existing = sessions.get(id);
    if (existing) {
      if (existing.energyProposalHistory) await requireEnergyProposalHistoryAccess();
      return existing;
    }
    const sessionWorkspace = workspace;
    const restored = await restoreSession(sessionWorkspace, id).catch(error => {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT" || (error instanceof Error && error.message === "No saved session found for this project.")) throw new Error("Session not found");
      throw error;
    });
    const energyProposalHistory = await checkEnergySessionHistory(restored.summary.energyScope, restored.messages);
    const savedModel = restored.summary.model === envMain && !localModelRuntime()?.main ? effectiveModelHandle(model) : restored.summary.model;
    let session!: WebSession;
    const engine = new QueryEngine({
      model: savedModel,
      toolContext: {
        cwd: sessionWorkspace, sessionId: id,
        controlCadcraft: (operation, turnId, signal) => cadcraft.command(activeCadcraftToken, id, turnId, operation, signal),
        runWaterSavingWorkbench: (request, signal) => runEnergyWorkbench(session, "water-saving", request, snapshot => snapshot.waterSaving, signal),
        runRainwaterWorkbench: (request, signal) => runEnergyWorkbench(session, "rainwater", request, snapshot => snapshot.rainwater, signal),
        runLightingOptimizationWorkbench: (request, signal) => runEnergyWorkbench(session, "lighting-optimization", request, snapshot => snapshot.lightingOptimization, signal),
        runMonitoringPlatformWorkbench: (request, signal) => runEnergyWorkbench(session, "monitoring-platform", request, snapshot => snapshot.monitoringPlatform, signal),
        runDistributedPhotovoltaicWorkbench: (request, signal) => runEnergyWorkbench(session, "solar-pv", request, snapshot => snapshot.solarPv, signal),
        runTransformerEfficiencyWorkbench: (request, signal) => runEnergyWorkbench(session, "transformer-efficiency", request, snapshot => snapshot.transformerEfficiency, signal),
        hasEnergyTask: () => Boolean(session.energyScope || session.energyWorkbenchCards?.length),
        assertEnergyExecutionCurrent: signal => energyToolTurn(session, signal).assertCurrent(),
        readEnergyProject: (request, signal) => readEnergyProject(session, request, signal),
        readProjectWeather: (request, signal) => readProjectWeather(session, request, signal),
        runEnergyPortfolioWorkflow: (request, signal) => runEnergyPortfolioWorkflow(session, request, signal),
        previewEnergyTiers: (request, signal) => previewEnergyTiers(session, request, signal),
        composeEnergyReport: (request, signal) => composeEnergyReport(session, request, signal),
        completeEnergySurvey: (request, signal) => completeEnergySurvey(session, request, signal),
        runMeasureDiagnosis: (request, signal) => runMeasureDiagnosis(session, request, signal),
        runEnergySurveyReview: (request, signal) => runEnergySurveyReview(session, request, signal),
        recordExecutionEvent: observeExecution(() => session, createExecutionRecorder(sessionWorkspace, id)),
        findUnresolvedExecutions: createExecutionReplayFence(sessionWorkspace, id),
        get executionScope() { return session?.execution ? { turnId: session.execution.id, step: 0, agentSessionId: id } : undefined; },
        applicationProtection: true,
        onModelExport: (filePath, projectDirectory) => deliverModelFile(session, filePath, projectDirectory),
        onToolProgress: progress => publish(session, { type: "tool_progress", ...progress }),
        strictNotificationScope: true,
        requestUserQuestion: (request) => waitForQuestion(session, request),
      },
      initialMessages: restored.messages,
      initialUsage: restored.summary.totalUsage,
      permissionMode: permissions.mode,
      permissionSettings: permissions,
      onPermissionRequest: (request) => waitForPermission(session, request),
    });
    session = {
      id, model: savedModel, temporary: false, scheduled: false, team: await readSessionTeam(sessionWorkspace, id), engine, busy: false,
      energyScope: restored.summary.energyScope,
      energyWorkbenchCards: restored.energyWorkbenchCards,
      energyProposalHistory,
      restoredSnapshots: restored.fileHistorySnapshots, lastTurn: restored.lastTurn,
      steeringMessages: restored.steeringMessages, draftSteering: restored.draftSteering,
      modelFiles: await modelFiles.list(id),
      clients: new Set(), events: [], interactions: [], approvalRevision: 0, nextEventId: 1, persistenceUnavailable: false,
    };
    if (restored.completedDialogue && restored.lastTurn.turnId) {
      const { user, assistant, model } = restored.completedDialogue;
      const reply = nextPromptReply(assistant);
      if (reply) session.nextPrompt = { turnId: restored.lastTurn.turnId, model, context: { user: nextPromptUserText(user), reply } };
    }
    if (workspace !== sessionWorkspace || deletedSessions.has(id)) throw new Error("Session not found");
    const opened = sessions.get(id);
    if (opened) return opened;
    registerSession(session);
    if (restored.unknownToolIds.length) publish(session, { type: "notice", tone: "error",
      message: `上次执行中断，有 ${restored.unknownToolIds.length} 个工具结果未知。应用未重放这些操作；继续前请核对文件、目标应用或交易回执。` });
    return session;
  }

  async function createSession(mode?: PermissionMode, selectedModel = model, temporary = false, scheduled = false, team = "off", energyScope?: EnergySessionScope): Promise<WebSession> {
    const local = localModelRuntime();
    if (local && selectedModel === envMain) selectedModel = local.previousMain ?? (model === envMain ? DEFAULT_MODEL : model);
    await sessionTeamInstructions(team);
    const id = createSessionId();
    const now = new Date().toISOString();
    let persistenceUnavailable = false;
    if (!temporary) {
      try {
        await retrySessionWrite(() => initSessionStorage({ sessionId: id, cwd: workspace, startedAt: now, updatedAt: now, model: selectedModel, energyScope }));
      } catch (error) {
        if (!isSessionStorageError(error)) throw error;
        persistenceUnavailable = true;
      }
    }
    let session!: WebSession;
    const journal = temporary ? createMemoryExecutionJournal() : {
      recordExecutionEvent: createExecutionRecorder(workspace, id), findUnresolvedExecutions: createExecutionReplayFence(workspace, id),
    };
    const engine = new QueryEngine({
      model: selectedModel,
      maxTurns: scheduled ? MAX_TOOL_TURNS : undefined,
      toolContext: {
        cwd: workspace, sessionId: id, temporaryChat: temporary,
        controlCadcraft: (operation, turnId, signal) => cadcraft.command(activeCadcraftToken, id, turnId, operation, signal),
        runWaterSavingWorkbench: (request, signal) => runEnergyWorkbench(session, "water-saving", request, snapshot => snapshot.waterSaving, signal),
        runRainwaterWorkbench: (request, signal) => runEnergyWorkbench(session, "rainwater", request, snapshot => snapshot.rainwater, signal),
        runLightingOptimizationWorkbench: (request, signal) => runEnergyWorkbench(session, "lighting-optimization", request, snapshot => snapshot.lightingOptimization, signal),
        runMonitoringPlatformWorkbench: (request, signal) => runEnergyWorkbench(session, "monitoring-platform", request, snapshot => snapshot.monitoringPlatform, signal),
        runDistributedPhotovoltaicWorkbench: (request, signal) => runEnergyWorkbench(session, "solar-pv", request, snapshot => snapshot.solarPv, signal),
        runTransformerEfficiencyWorkbench: (request, signal) => runEnergyWorkbench(session, "transformer-efficiency", request, snapshot => snapshot.transformerEfficiency, signal),
        hasEnergyTask: () => Boolean(session.energyScope || session.energyWorkbenchCards?.length),
        assertEnergyExecutionCurrent: signal => energyToolTurn(session, signal).assertCurrent(),
        readEnergyProject: (request, signal) => readEnergyProject(session, request, signal),
        readProjectWeather: (request, signal) => readProjectWeather(session, request, signal),
        runEnergyPortfolioWorkflow: (request, signal) => runEnergyPortfolioWorkflow(session, request, signal),
        previewEnergyTiers: (request, signal) => previewEnergyTiers(session, request, signal),
        composeEnergyReport: (request, signal) => composeEnergyReport(session, request, signal),
        completeEnergySurvey: (request, signal) => completeEnergySurvey(session, request, signal),
        runMeasureDiagnosis: (request, signal) => runMeasureDiagnosis(session, request, signal),
        runEnergySurveyReview: (request, signal) => runEnergySurveyReview(session, request, signal),
        findUnresolvedExecutions: journal.findUnresolvedExecutions,
        recordExecutionEvent: observeExecution(() => session, journal.recordExecutionEvent),
        get executionScope() { return session?.execution ? { turnId: session.execution.id, step: 0, agentSessionId: id } : undefined; },
        applicationProtection: true,
        onModelExport: (filePath, projectDirectory) => deliverModelFile(session, filePath, projectDirectory),
        onToolProgress: progress => publish(session, { type: "tool_progress", ...progress }),
        strictNotificationScope: true,
        requestUserQuestion: (request) => waitForQuestion(session, request),
      },
      permissionMode: mode ?? permissions.mode,
      permissionSettings: permissions,
      onPermissionRequest: (request) => waitForPermission(session, request),
    });
    session = { id, model: selectedModel, temporary, scheduled, team, energyScope, engine, busy: false, lastTurn: {}, restoredSnapshots: [],
      steeringMessages: new WeakSet(), draftSteering: [], clients: new Set(), events: [], interactions: [], approvalRevision: 0, nextEventId: 1, persistenceUnavailable };
    if (!temporary) await saveSessionTeam(workspace, id, team);
    registerSession(session);
    if (persistenceUnavailable) publish(session, {
      type: "notice", tone: "error",
      message: "会话记录暂时无法写入。当前对话可以继续，但重启后新增内容无法恢复。请检查 .ccagent 会话目录的访问权限。",
    });
    return session;
  }

  async function persistSessionChange(session: WebSession, action: () => Promise<void>): Promise<void> {
    if (session.temporary || session.persistenceUnavailable) return;
    try {
      await retrySessionWrite(action);
    } catch (error) {
      if (!isSessionStorageError(error)) throw error;
      session.persistenceUnavailable = true;
      publish(session, {
        type: "notice", tone: "error",
        message: "会话记录暂时无法写入。当前对话可以继续，但重启后新增内容无法恢复。请检查 .ccagent 会话目录的访问权限。",
      });
    }
  }

  async function persistTranscript(session: WebSession, entry: TranscriptEntry): Promise<void> {
    await persistSessionChange(session, () => appendTranscriptEntry(workspace, session.id, entry));
  }

  async function waitForPermission(session: WebSession, request: PermissionRequest): Promise<PermissionDecision> {
    const execution = session.execution;
    if (!execution || (session.scheduled && session.clients.size === 0)) return "deny";
    const id = randomUUID(), revision = session.approvalRevision;
    const record = async (decision: "requested" | "closed") => {
      const event = { phase: "web_approval" as const, id: randomUUID(), timestamp: new Date().toISOString(),
        turnId: execution.id, agentSessionId: session.id, step: 0, interactionId: id, decision };
      await persistTranscript(session, { type: "execution", event });
      if (session.execution === execution) session.lastTurn = projectTurnEvent(session.lastTurn, event, session.id);
    };
    // Keep the fact that the prompt was waiting, even for foreground sub-agents.
    // The payload and its approval callback never survive a restart.
    await record("requested");
    try {
      if (session.execution !== execution || execution.completedAt || revision !== session.approvalRevision) throw new PermissionModeChanged();
      return await new Promise<PermissionDecision>((resolve, reject) => {
        enqueueInteraction(session, { id, kind: "permission", payload: request, resolve,
          recheckPermission: () => reject(new PermissionModeChanged()) });
      });
    } finally {
      await record("closed");
    }
  }

  async function webModels() {
    const { profiles } = await loadProfiles(workspace);
    const local = localModelRuntime();
    const official = local?.main ? null : await readServiceConfiguration().catch(() => null);
    return Object.values(profiles).filter(profile => !local?.main || profile.environmentModel || isLocalGatewayModel(profile.id)).map((profile) => ({
      id: profile.id, label: profile.id === envDeepSeek ? `DeepSeek · ${profile.model}` : profile.id === envMain ? `本机配置 · ${profile.model}` : isLocalGatewayModel(profile.id) ? `本地网关 · ${profile.displayName || profile.model}` : profile.provider ? `${profile.provider === "ollama" ? "Ollama" : "llama.cpp"} · ${profile.model}` : ({ deepseek: "DeepSeek", "qwen-plus": "Qwen Plus" } as Record<string, string>)[profile.id] || profile.id,
      model: profile.model, configured: true, localGateway: isLocalGatewayModel(profile.id),
      localEndpoint: /^(localhost|127\.0\.0\.1|\[::1\])$/u.test(URL.parse(profile.baseURL || "")?.hostname ?? ""),
      // Keep auxiliary profiles available to tools and existing sessions, but
      // expose only the configured official main route in the chat picker.
      mainModelSelectable: profile.id !== envVision && (!profile.platformService || Boolean(official?.roles.main === profile.platformService
        && official.routes.some(route => route.id === profile.platformService && route.service === "chat"))),
      available: Boolean(profile.apiKey || profile.platformService) || Boolean(profile.baseURL && (profile.provider || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(profile.baseURL).hostname))),
    }));
  }

  async function validateWebModel(id: string): Promise<boolean> {
    return (await webModels()).some((item) => item.id === effectiveModelHandle(id) && item.available);
  }

  function publishModelSource(wasLocal: boolean) {
    const local = Boolean(localModelRuntime()?.main);
    if (local === wasLocal) return;
    for (const session of sessions.values()) {
      if (!local && session.model === envMain) {
        const fallback = effectiveModelHandle(model);
        session.engine.selectSessionModel(fallback);
        session.model = fallback;
      }
      const state = session.engine.getState();
      publish(session, { type: "model", model: state.model, source: state.modelSource });
    }
  }

  const whiteboardAI = createWhiteboardAIManager({
    getWorkspace: () => workspace,
    getDefaultModel: () => model,
    validateModel: validateWebModel,
    isBusy: () => Boolean(activeTurn || scheduleDispatching || pluginMutationBusy || teamOwner || getActiveTeam() || getRunningAsyncAgents().length),
    onBusy: (runId) => {
      if (activeTurn || scheduleDispatching || pluginMutationBusy || teamOwner || getActiveTeam() || getRunningAsyncAgents().length) throw new WhiteboardAIError("请先结束当前任务，再开始 AI 绘图。", 409, "busy");
      activeTurn = runId;
    },
    onIdle: (runId) => { if (activeTurn === runId) activeTurn = null; },
  });
  const whiteboardDesign = createWhiteboardDesignManager({
    getWorkspace: () => workspace,
    isBusy: () => Boolean(activeTurn || scheduleDispatching || pluginMutationBusy || teamOwner || getActiveTeam() || getRunningAsyncAgents().length),
    onBusy: runId => {
      if (activeTurn || scheduleDispatching || pluginMutationBusy || teamOwner || getActiveTeam() || getRunningAsyncAgents().length) throw new WhiteboardDesignError("请先结束当前任务，再开始图像生成。", 409, "busy");
      activeTurn = runId;
    },
    onIdle: runId => { if (activeTurn === runId) activeTurn = null; },
  });

  async function mcpView() {
    const configs = await loadMcpConfigs(workspace);
    return {
      servers: getMcpRegistry().map(({ connection, tools }) => ({
        name: connection.name,
        state: connection.type === "connected" && connection.discoveryError ? "degraded" : connection.type,
        scope: connection.config.scope,
        transport: connection.config.type ?? "stdio",
        enabled: isMcpServerEnabled(connection.name, connection.config),
        authAvailable: connection.config.type === "http" && Boolean(connection.config.oauth),
        ...(connection.type === "failed" ? { error: connection.error } : {}),
        ...(connection.type === "connected" ? {
          serverInfo: connection.serverInfo,
          ...(connection.discoveryError ? { error: connection.discoveryError } : {}),
        } : {}),
        tools: tools.map((tool) => ({ name: tool.name, description: tool.description })),
      })).sort((a, b) => a.name.localeCompare(b.name)),
      pending: configs.pending ?? [],
      configErrorCount: configs.errors.length,
    };
  }

  async function syncIntegrations() {
    const configs = await loadMcpConfigs(workspace);
    if (configs.errors.length) throw new Error(`MCP configuration has ${configs.errors.length} error(s); fix settings before synchronizing`);
    const nextNames = new Set(Object.keys(configs.servers));
    for (const name of configuredMcpNames) {
      if (nextNames.has(name)) continue;
      const previous = getMcpRegistryEntry(name);
      if (!previous) continue;
      deleteMcpRegistryEntry(name);
      refreshGlobalToolRegistry();
      await clearServerCache(name, previous.connection.config);
    }
    configuredMcpNames = nextNames;
    await loadMcpPreferences(true);
    await bootstrapMcp(workspace);
    await refreshActivePlugins(workspace);
  }

  function taskConflict(session: WebSession) {
    // Report only the owning conversation and fixed state, never tool inputs
    // or the pending permission payload. Each worker belongs to one account.
    const owner = activeTurn ? sessions.get(activeTurn) : session.busy ? session : teamOwner ? sessions.get(teamOwner) : undefined;
    if (owner) {
      const kind = owner.interactions[0]?.kind;
      const reason = kind === "permission" ? "waiting_permission"
        : kind === "question" ? "waiting_question" : owner.busy ? "task_running" : "team_active";
      const message = reason === "waiting_permission" ? "另一个任务正在等待工具授权，请查看该任务或停止后再发送。"
        : reason === "waiting_question" ? "另一个任务正在等待你的回答，请查看该任务或停止后再发送。"
        : reason === "team_active" ? "另一个对话的 Agent 团队仍在使用工作区，请先返回该对话结束团队。"
        : "另一个任务正在执行，请查看该任务或停止后再发送。";
      return { error: message, code: "TASK_BUSY", reason, activeSessionId: owner.id, canInterrupt: owner.busy };
    }
    if (activeTurn && activeTurn === energyTurn) return { error: "合同能源方案正在处理，请稍后再发送。", code: "TASK_BUSY", reason: "configuration_busy", activeSessionId: null, canInterrupt: false };
    if (activeTurn) return { error: "白板任务正在执行，请在白板中查看或停止后再发送。", code: "TASK_BUSY", reason: "whiteboard_running", activeSessionId: null, canInterrupt: false };
    return { error: "工作区或配置操作正在进行，请稍后再发送。", code: "TASK_BUSY", reason: "configuration_busy", activeSessionId: null, canInterrupt: false };
  }

  async function runTurn(session: WebSession, input: string, queueMs = 0, canvas?: { token: string; accountId: string },
    rainfallOffer?: ProjectRainfallOffer, weatherOffer?: ProjectWeatherOffer): Promise<boolean> {
    const isPrompt = classifyUserInput(input).isLlmTriggering;
    const instruction = webUserInstruction(input);
    const directRoute = routeOfficeToolRequest(instruction);
    const followupRoute = directRoute.kind === "none" && isPrompt && !session.scheduled && !session.energyScope?.projectMode
      ? routeOfficeToolFollowup(instruction, session.nextPrompt?.context.user) : undefined;
    energyTurnRoutes.set(session, { route: followupRoute ?? directRoute, text: instruction });
    const liveTurn = isPrompt || rainfallOffer || weatherOffer ? new LiveTurnInput() : undefined;
    let settleTurn!: () => void;
    session.liveTurn = liveTurn;
    session.turnSettled = new Promise<void>(resolve => { settleTurn = resolve; });
    session.busy = true;
    activeTurn = session.id;
    session.nextPrompt?.request?.controller.abort();
    session.nextPrompt = undefined;
    publish(session, { type: "turn_started" });
    let nextUserText = nextPromptUserText(input);
    let nextReplyText = "", nextModel = "";
    let succeeded = true;
    let measured = false;
    const turnTimings = () => measured ? session.engine.getTurnTimings() : undefined;
    const finishTurn = async (reason: string) => {
      if (liveTurn) {
        liveTurn.accepting = false;
        if (liveTurn.hasPrompts) {
          session.draftSteering.push(...liveTurn.drainPrompts());
          publish(session, { type: "steering_cancelled", prompts: session.draftSteering.map(prompt => prompt.text) });
        }
      }
      // Local commands and failures outside the model loop can finish without an engine terminal event.
      if (session.lastTurn.reason !== reason) {
        const event = { phase: "web_turn_end" as const, id: randomUUID(), timestamp: new Date().toISOString(),
          turnId: session.execution!.id, agentSessionId: session.id, step: 0, status: reason };
        try {
          await persistTranscript(session, { type: "execution", event });
        } catch {
          publish(session, { type: "notice", tone: "error", message: "本轮执行状态无法写入会话记录，重新打开后请核对执行结果。" });
        }
        session.lastTurn = projectTurnEvent(session.lastTurn, event, session.id);
      }
      if (reason === "completed" && isPrompt && input.trim() && !session.scheduled && nextReplyText && nextModel) {
        session.nextPrompt = { turnId: session.execution!.id, model: nextModel, context: { user: nextUserText, reply: nextReplyText } };
      }
      publish(session, { type: "turn_complete", reason, timings: turnTimings() });
    };
    try {
      if (canvas) activeCadcraftToken = cadcraft.start(canvas.token, { accountId: canvas.accountId, sessionId: session.id, turnId: session.execution!.id });
      await syncWebSecrets();
      const teamInstructions = [await sessionTeamInstructions(session.team), session.energyScope && !session.energyScope.projectMode
        ? "用户询问现场问题、改造机会或适用措施时使用 EnergyMeasureDiagnosis。仅分析用 inspect，发起诊断或选择措施用 request_review，observation 保留否定条件。等待用户确认，已打开卡片时勿重复调用。用户请求从数据库或文档补填调研报告时，直接使用 EnergySurveyComplete 发起复核，用户指定文件时传文件名。用户请求从系数库补填时，source 传通用系数参数库或指定的 CF- 编号。只读查询系数使用 EnergyProjectContext 的 coefficients 集合。EnergyReportCompose 的 set_fields 仅写编排草稿。" : ""].filter(Boolean).join("\n");
      const followupGuidance = followupRoute?.kind === "open"
        ? `本轮专项测算方向为「${workbenchToolTitles[followupRoute.tool]}」。使用对应工具准备参数卡，并保留正常参数复核与确认流程。` : "";
      const turnInstructions = [process.platform === "win32" ? WINDOWS_WEB_TOOL_GUIDANCE : "",
        teamInstructions, followupGuidance].filter(Boolean).join("\n\n");
      session.engine.selectSessionTeam(session.team !== "off", turnInstructions);
      await configureFileHistory(workspace, session.id, session.temporary);
      if (session.restoredSnapshots.length) restoreFileHistorySnapshots(session.restoredSnapshots);
      session.restoredSnapshots = [];
      if (isPrompt) {
        const messageId = session.engine.beginUserTurn();
        await persistTranscript(session, {
          type: "message", timestamp: new Date().toISOString(), role: "user",
          message: { role: "user", content: input }, messageId,
          executionScope: { turnId: session.execution!.id, agentSessionId: session.id, step: 0 },
        });
      }
      if (input) publish(session, { type: "user", text: input });
      if (rainfallOffer && liveTurn && !liveTurn.stopSignal.aborted) {
        await confirmRainfallInConversation(session, rainfallOffer, liveTurn.stopSignal);
      }
      if (weatherOffer && liveTurn && !liveTurn.stopSignal.aborted) {
        await confirmWeatherInConversation(session, weatherOffer, liveTurn.stopSignal);
      }
      if (liveTurn?.stopSignal.aborted) {
        await finishTurn("stopped_before_request");
        return false;
      }
      if (isPrompt && liveTurn && session.energyScope && !session.energyScope.projectMode && !session.scheduled &&
        !/EnergyMeasureDiagnosis|改造机会诊断|诊断改造机会/iu.test(instruction) && studyIntent(instruction).kind === "none") {
        const signal = liveTurn.stopSignal;
        let route = followupRoute ?? await classifyEnergyIntake(instruction, session.model, signal);
        if (signal.aborted) {
          await finishTurn("stopped_before_request");
          return false;
        }
        const prediction = route;
        let routeRunId: string | undefined;
        const archive = async (selected?: string) => {
          if (!session.temporary && session.energyScope && !signal.aborted) {
            routeRunId = await energyTasks.use(session.energyScope.taskId, true,
              async () => recordRoute("agent", instruction, prediction, selected));
          }
        };
        if (route.kind === "clarify" && route.reason === "intent" && route.choices?.length) {
          const choices = route.choices.slice(0, 3);
          const question = route.question;
          const response = await waitForQuestion(session, { questions: [{ header: "选择测算", question,
            options: [...choices.map(id => ({ label: workbenchToolTitles[id] })), { label: "暂不开卡" }] }] });
          const choice = choices.find(id => workbenchToolTitles[id] === response?.answers[question]);
          await archive(choice);
          if (!choice || signal.aborted) {
            await finishTurn("stopped_before_request");
            return false;
          }
          route = chooseOfficeToolFromClarification(choice, instruction);
        } else await archive();
        if (route.kind === "clarify" && route.reason) {
          publish(session, { type: "notice", tone: "info", message: route.question });
          await finishTurn("completed");
          return true;
        }
        if (!followupGuidance && route.kind === "open" && (directRoute.kind !== "open" || directRoute.tool !== route.tool)) {
          const guidance = `本轮专项测算方向为「${workbenchToolTitles[route.tool]}」。使用对应工具准备参数卡，并保留正常参数复核与确认流程。`;
          session.engine.selectSessionTeam(session.team !== "off", [turnInstructions, guidance].filter(Boolean).join("\n\n"));
        }
        energyTurnRoutes.set(session, { route, text: instruction, routeRunId });
      }
      const run = session.engine.submitMessage(input, queueMs, liveTurn);
      measured = isTimedTurn(input);
      while (true) {
        const { value, done } = await run.next();
        if (done) {
          const reason = session.lastTurn.reason === "stopped_before_request" ? session.lastTurn.reason : value.reason ?? "completed";
          succeeded = reason === "completed";
          await finishTurn(reason);
          break;
        }
        const outgoing = summarizeEvent(value);
        if (outgoing) publish(session, outgoing);
        if (value.type === "user_steering") {
          nextUserText = nextPromptUserText(value.prompt.text) || nextUserText;
          nextReplyText = "";
          session.steeringMessages.add(value.message);
          publish(session, { type: "user", text: value.prompt.text, steering: true });
          await persistTranscript(session, {
            type: "message", timestamp: new Date().toISOString(), role: "user", message: { role: "user", content: value.prompt.text },
            steeringId: value.prompt.id,
            executionScope: { turnId: session.execution!.id, agentSessionId: session.id, step: 0 },
          });
        } else if (value.type === "steering_rejected") {
          session.draftSteering.push(value.prompt);
          publish(session, { type: "steering_cancelled", prompts: session.draftSteering.map(prompt => prompt.text) });
        } else if (value.type === "compacted") {
          if (value.trigger === "micro") {
            await persistTranscript(session, { type: "system", timestamp: new Date().toISOString(), level: "info", message: "compaction:micro" });
          } else {
            await persistSessionChange(session, () => appendCompactionSnapshot(workspace, session.id, value.trigger as "auto" | "manual", session.engine.getState().messages, session.steeringMessages));
          }
        } else if (value.type === "model_changed") {
          session.model = value.model;
          await persistTranscript(session, { type: "model_change", timestamp: new Date().toISOString(), model: value.model });
        } else if (value.type === "assistant_message" || value.type === "tool_result_message") {
          nextReplyText = value.type === "assistant_message" ? nextPromptReply(value.message) : "";
          if (nextReplyText) nextModel = session.engine.getState().model;
          await persistTranscript(session, {
            type: "message", timestamp: new Date().toISOString(),
            role: value.type === "assistant_message" ? "assistant" : "user",
            message: value.message,
            ...(value.executionScope ? { executionScope: value.executionScope } : {}),
            ...(session.engine.getCurrentMessageId() ? { messageId: session.engine.getCurrentMessageId()! } : {}),
          });
        } else if (value.type === "tool_use_start" || value.type === "tool_use_done") {
          await persistTranscript(session, {
            type: "tool_event", timestamp: new Date().toISOString(), name: value.name,
            phase: value.type === "tool_use_start" ? "start" : "done",
            ...(value.type === "tool_use_done" ? { isError: value.result.isError === true } : {}),
          });
        } else if (value.type === "usage_updated") {
          await persistTranscript(session, {
            type: "usage", timestamp: new Date().toISOString(), turn: value.turnUsage, total: value.totalUsage,
          });
        }
      }
    } catch (error) {
      succeeded = false;
      publish(session, { type: "notice", tone: "error", message: error instanceof Error ? error.message : String(error) });
      await finishTurn("error");
    } finally {
      energyTurnRoutes.delete(session);
      if (activeCadcraftToken) cadcraft.end(activeCadcraftToken);
      activeCadcraftToken = undefined;
      session.busy = false;
      session.liveTurn = undefined;
      session.turnSettled = undefined;
      activeTurn = null;
      teamOwner = getActiveTeam() ? session.id : null;
      settleTurn();
      notificationDispatcher?.request();
    }
    return succeeded;
  }

  async function dispatchScheduledTask(): Promise<void> {
    await requirePlatformScope(0);
    if (!schedulesReady || scheduleDispatching || activeTurn || pluginMutationBusy) return;
    scheduleDispatching = true;
    let finishPoll!: () => void;
    schedulePoll = new Promise(resolve => { finishPoll = resolve; });
    try {
      const due = await scheduleStore.claimDue(workspace);
      if (!due) return;
      try {
        await refreshLocalModelRuntime(workspace);
        if (!(await validateWebModel(due.model))) throw new Error("Scheduled task model is unavailable");
        const session = await createSession(due.mode, due.model, false, true);
        await scheduleStore.recordResult(due.id, due.runId, { sessionId: session.id });
        activeTurn = session.id;
        void runTurn(session, due.prompt, Math.max(0, Date.now() - Date.parse(due.nextRunAt))).then((succeeded) => scheduleStore.recordResult(due.id, due.runId, {
          finished: true, ...(succeeded ? {} : { error: "任务执行失败，请检查结果对话。" }),
        })).catch((error) => console.warn(`[ccagent web] Scheduled task completion: ${String(error)}`));
      } catch (error) {
        await scheduleStore.recordResult(due.id, due.runId, { finished: true, error: error instanceof Error ? error.message : String(error) });
      }
    } finally { scheduleDispatching = false; schedulePoll = null; finishPoll(); }
  }

  const server = createServer((req, res) => withVerifiedPlatformRequest(req.headers["x-ccagent-verified-account"], async () => {
    try {
      // Desktop owns a private service instance. Its token is added by the
      // Electron main process, never exposed through a renderer bridge.
      const desktopToken = process.env.CCAGENT_DESKTOP_TOKEN;
      if (desktopToken) {
        const supplied = req.headers["x-ccagent-desktop-token"];
        if (typeof supplied !== "string" || Buffer.byteLength(supplied) !== Buffer.byteLength(desktopToken) ||
            !timingSafeEqual(Buffer.from(supplied), Buffer.from(desktopToken))) {
          return json(res, 403, { error: "Desktop authorization required" });
        }
      }
      const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
      if (!allowedHosts.has(req.headers.host ?? "")) return json(res, 403, { error: "Invalid host" });
      if (req.headers.origin && !allowedHosts.has(new URL(req.headers.origin).host)) return json(res, 403, { error: "Invalid origin" });
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      const route = url.pathname;
      if (req.method === "POST" && req.headers["x-ccagent-web"] !== "1") return json(res, 403, { error: "Missing local request header" });

      if (req.method === "GET" && route === "/api/health") return json(res, 200, { ok: true, version: VERSION, build: webBuild(webRoot) });
      const account = await requirePlatformScope();
      if (route === AMAP_CONFIG_PATH && (req.method === "GET" || req.method === "POST")) {
        if (req.headers["x-ccagent-web"] !== "1") return json(res, 403, { error: "Missing local request header" });
        if (req.method === "GET") return json(res, 200, await amap.config());
        const body = await readJson(req, 2048);
        return json(res, 200, await amap.save(body, async () => { await requirePlatformScope(0); }));
      }
      if (req.method === "GET" && route.startsWith(AMAP_SERVICE_PREFIX)) {
        const referrer = req.headers.referer;
        if (!referrer || !isAmapFrameRequest(String(req.headers["sec-fetch-site"] ?? ""), referrer)) {
          return json(res, 403, { error: "高德地图服务仅供 GIS 底图使用。" });
        }
        const abort = new AbortController();
        const disconnected = () => abort.abort();
        res.once("close", disconnected);
        try {
          const response = await amap.proxy(url, referrer, abort.signal);
          if (res.destroyed) return;
          res.writeHead(200, {
            "content-type": response.contentType,
            "x-content-type-options": "nosniff",
            "cache-control": "no-store",
            "cross-origin-resource-policy": "same-origin",
          });
          return res.end(response.body);
        } finally { res.off("close", disconnected); }
      }
      if (req.method === "GET" && route === "/api/gis/poi") {
        if (req.headers["x-ccagent-web"] !== "1") return json(res, 403, { error: "Missing local request header" });
        const abort = new AbortController();
        const disconnected = () => abort.abort();
        res.once("close", disconnected);
        try {
          const lookup = await gisPoi(parseGisBounds(url.searchParams.get("bbox")), abort.signal);
          if (!res.destroyed) return json(res, 200, lookup);
          return;
        } finally { res.off("close", disconnected); }
      }
      if (req.method === "GET" && route.startsWith("/cadcraft-assets/")) return await serveCadcraftAsset(res, route, webRoot);
      if (route.startsWith("/api/cadcraft/")) {
        if (req.headers["x-ccagent-web"] !== "1") return json(res, 403, { error: "Missing local request header" });
        if (req.method === "POST" && route === "/api/cadcraft/parking/decision") {
          const parsed = parkingDecisionPayload.safeParse(await readJson(req, 16 * 1024));
          if (!parsed.success) return json(res, 400, { error: "停车排布决策摘要不符合数据格式。" });
          const abort = new AbortController();
          const disconnected = () => abort.abort();
          res.once("close", disconnected);
          try {
            const decision = await decideParking(parsed.data, abort.signal);
            if (!res.destroyed) return json(res, 200, decision);
            return;
          } finally { res.off("close", disconnected); }
        }
        if (req.method === "GET" && route === "/api/cadcraft/poll") {
          const command = await cadcraft.poll(url.searchParams.get("token") || "", account.user.id, res);
          if (!res.destroyed) return json(res, 200, command);
          return;
        }
        if (req.method === "GET" && route === "/api/cadcraft/file") {
          const { name, data } = await openCadcraftFile(workspace, url.searchParams.get("path"));
          return json(res, 200, await importCadcraftDrawing(webRoot, name, data));
        }
        if (req.method === "POST" && route === "/api/cadcraft/import") {
          const { name, data } = await readJson(req, CADCRAFT_BODY_LIMIT);
          return json(res, 200, await importCadcraftDrawing(webRoot, name, data));
        }
        if (req.method === "POST" && route === "/api/cadcraft/result") {
          cadcraft.receive(await readJson(req, CADCRAFT_BODY_LIMIT), account.user.id);
          return json(res, 200, { ok: true });
        }
        if (req.method === "POST" && route === "/api/cadcraft/export") {
          const { path: relative, data } = await readJson(req, CADCRAFT_BODY_LIMIT);
          return json(res, 201, await saveCadcraftFile(workspace, relative, data));
        }
        return json(res, 404, { error: "Unknown CADCraft action" });
      }
      // Other project processes may have saved account-level credentials.
      // Refresh only the generated credential namespace between turns; static
      // assets/status polling never contend on the credential transaction.
      if (!activeTurn && !scheduleDispatching && !pluginMutationBusy && !getActiveTeam() && !getRunningAsyncAgents().length &&
        (req.method === "POST" || route === "/api/models" || route.startsWith("/api/sessions/")
          || route.startsWith("/api/customize/") || route === "/api/whiteboards/design/config")) {
        const wasLocal = Boolean(localModelRuntime()?.main);
        await syncWebSecrets();
        await refreshLocalModelRuntime(workspace);
        model = await workspaceDefaultModel(workspace);
        publishModelSource(wasLocal);
      }
      // Polling the shared schedule file is a short transaction, not a running
      // user task. Wait for it before deciding whether a mutation must be blocked.
      if (schedulePoll && (req.method === "POST" || route === "/api/desktop/status")) {
        await schedulePoll;
        await requirePlatformScope(0);
      }
      if (req.method === "GET" && route === "/api/desktop/status" && desktopToken) {
        const owner = activeTurn ? sessions.get(activeTurn) : teamOwner ? sessions.get(teamOwner) : undefined;
        return json(res, 200, {
          busy: Boolean(activeTurn || scheduleDispatching || pluginMutationBusy || getActiveTeam() || getRunningAsyncAgents().length),
          activeSessionId: owner?.id ?? null, pending: owner?.interactions[0]?.kind ?? null,
        });
      }
      if (req.method === "GET" && route === "/api/workspaces/live-chats") {
        return json(res, 200, [...sessions.values()].filter(session => !session.temporary).map(session => ({
          sessionId: session.id,
          firstPrompt: extractFirstPrompt(session.engine.getState().messages).slice(0, 80),
          updatedAt: session.execution?.completedAt ?? session.execution?.startedAt ?? "",
        })));
      }
      if (route === "/api/energy" || route.startsWith("/api/energy/")) {
        const requestedAction = route.slice("/api/energy/".length);
        const action = energyDatabaseRoutes.get(requestedAction) ?? requestedAction;
        if (action === "project-plan" || action === "project-generate" || url.searchParams.get("mode") === "project") {
          throw retiredEnergyProject();
        }
        if (action === "workflow") throw new EnergyError("请在当前对话中调用调研数据核验工具。", 410, "ENERGY_WORKFLOW_MOVED");
        if (action === "building-types") {
          if (req.method !== "GET") return json(res, 405, { error: "不支持此建筑类型操作。" });
          res.setHeader("cache-control", "no-store");
          return json(res, 200, { items: energyBuildingTypeEntries() });
        }
        if (action === "tasks") {
          if (req.method === "GET") return json(res, 200, await energyTasks.list());
          if (req.method !== "POST") return json(res, 405, { error: "不支持此任务操作。" });
          const controller = new AbortController();
          res.once("close", () => controller.abort());
          const { buildingType } = await readJson(req, 2048);
          const created = await energyTasks.create(async () => {
            await requirePlatformScope(0);
            if (energyTurn) throw new EnergyError("请等待当前合同能源任务完成后再新建任务。", 409, "ENERGY_BUSY");
          }, controller.signal, { buildingType });
          return json(res, 200, created);
        }
        if (req.method === "GET" && action === "tool-metrics") {
          await requireEnergyAdmin("proposal");
          const agent = getCCAgentPath("energy", "tool-execution");
          const cards = officeConfirmedToolArchive(getCCAgentPath());
          const [accountHistory, confirmedOperationHistory] = await Promise.all([
            getArchivedToolExecutionMetrics(agent), getArchivedToolExecutionMetrics(cards),
          ]);
          await requirePlatformScope(0);
          await requireEnergyAdmin("proposal");
          res.setHeader("cache-control", "no-store");
          // Keep the original process-only fields and never mix Agent subcalculations into card confirmations.
          const confirmedOperations = getToolExecutionMetrics(cards).map(row => ({
            ...row, requests: row.calls, completed: row.succeeded, executed: row.latencySamples,
          }));
          return json(res, 200, { scope: "process-local", items: getToolExecutionMetrics(agent),
            confirmedOperations, accountHistory, confirmedOperationHistory });
        }
        if ((req.method === "GET" && (action === "rsi/samples" || action === "rsi/analysis")) ||
            (req.method === "POST" && action === "rsi/analysis")) {
          await requireEnergyAdmin("proposal");
          const analysis = action === "rsi/analysis";
          if (analysis && ([...url.searchParams.keys()].some(key => !["workspace","projectId","snapshot","format"].includes(key)) ||
              url.searchParams.has("format") && !["json","xlsx"].includes(url.searchParams.get("format")!))) {
            throw new EnergyError("请按工作区或项目查询完整实绩。", 400, "ENERGY_RSI_FILTER");
          }
          if (url.searchParams.getAll("workspace").length !== 1 || url.searchParams.get("workspace") !== workspace ||
              url.searchParams.has("task") || pluginMutationBusy) {
            throw new EnergyError("请核对样本查询工作区，按项目查询请使用 projectId。", 409, "ENERGY_RSI_SCOPE");
          }
          const controller = new AbortController();
          res.once("close", () => controller.abort());
          const scope = { workspace, accountId: account.user.id };
          const authorize = async () => {
            controller.signal.throwIfAborted();
            if ((await requirePlatformScope(0)).user.id !== scope.accountId || workspace !== scope.workspace || pluginMutationBusy) {
              throw new EnergyError("样本查询范围已切换。", 409, "ENERGY_RSI_SCOPE");
            }
            await requireEnergyAdmin("proposal");
          };
          const params = new URLSearchParams(url.searchParams);
          if (analysis && (params.getAll("snapshot").length > 1 || req.method === "POST" && (params.has("format") || params.has("snapshot")))) {
            throw new EnergyError("审核请求请使用看板当前版本。", 400, "ENERGY_RSI_FILTER");
          }
          const body = req.method === "POST" ? await readJson(req, 4096) : undefined;
          if (analysis) params.delete("snapshot");
          const data = await rsiArchive(energyTasks, () => dataProcessing.archivedExtractions(scope), params, controller.signal, analysis);
          let report: RsiAnalysis | undefined;
          if (analysis) {
            if (params.has("projectId") && !data.projects.some(p => p.projectId === params.get("projectId"))) {
              throw new EnergyError("未找到当前工作区内的分析项目。", 409, "ENERGY_RSI_SCOPE");
            }
            const metrics = analyzeRsi(data);
            const ledger = new OfficeCustomerOutcomes(path.join(energyWorkspaceFolder(getCCAgentPath(), workspace), "customer-outcomes.json"));
            const workflow = await ledger.reviewSuggestions(metrics, params.get("projectId"),
              { actor: account.user.id, signal: controller.signal, assertCurrent: authorize }, body);
            report = { ...metrics, workflow, snapshot: workflow.snapshot };
            if (url.searchParams.has("snapshot") && url.searchParams.get("snapshot") !== report.snapshot) {
              throw new EnergyError("实绩或审核状态已更新，请刷新看板。", 409, "ENERGY_RSI_CHANGED");
            }
          }
          await authorize();
          res.setHeader("cache-control", "no-store");
          res.setHeader("x-content-type-options", "nosniff");
          const label = analysis ? "rsi-analysis" : url.searchParams.has("origin") ? "rsi-actuals" : "rsi-samples";
          if (url.searchParams.get("format") === "xlsx") return feedbackExcel(res, label, data, report);
          if (url.searchParams.get("format") === "json") {
            res.setHeader("content-disposition", "attachment; filename*=UTF-8''" + label + "-v1.json");
          }
          return json(res, 200, report ?? data);
        }
        if (req.method === "GET" && action === "survey-conflict-metrics") {
          await requireEnergyAdmin("proposal");
          const { tasks } = await energyTasks.list();
          const byTask = [];
          for (const { id: taskId } of tasks) {
            if (res.destroyed) return;
            const conflicts = await energyTasks.use(taskId, false, energy => energy.surveyConflicts());
            byTask.push({ taskId, conflicts });
          }
          await requirePlatformScope(0);
          await requireEnergyAdmin("proposal");
          res.setHeader("cache-control", "no-store");
          return json(res, 200, officeSurveyConflictMetrics(byTask));
        }
        const task = /^tasks\/([^/]+)$/u.exec(action)?.[1];
        if (task) {
          if (req.method !== "PATCH" && req.method !== "DELETE") return json(res, 405, { error: "不支持此任务操作。" });
          if (req.headers["x-ccagent-web"] !== "1") return json(res, 403, { error: "Missing local request header" });
          const controller = new AbortController();
          res.once("close", () => controller.abort());
          const assertCurrent = async () => { await requirePlatformScope(0); };
          if (req.method === "DELETE" && activeTurn && sessions.get(activeTurn)?.energyScope?.taskId === task) {
            throw new EnergyError("请等待当前合同能源对话结束后再删除任务。", 409, "ENERGY_BUSY");
          }
          const result = req.method === "DELETE"
            ? await energyTasks.delete(task, assertCurrent, controller.signal, () => requireEnergyAdmin("proposal"))
            : await energyTasks.rename(task, (await readJson(req, 2048)).title, assertCurrent, controller.signal);
          return json(res, 200, result);
        }
        const write = req.method === "POST" && !["calculate", "survey-calculate", "library/graph"].includes(action);
        const requestedSurface = url.searchParams.get("surface");
        const surface = requestedSurface === "finance" ? "finance" : "proposal";
        const taskId = url.searchParams.get("task");
        const processingArchive = action === "database/processing/import";
        const processingTransfer = processingArchive || action === "database/processing/send";
        if (processingTransfer && (!taskId || url.searchParams.get("workspace") !== workspace || pluginMutationBusy)) {
          throw new EnergyError("工作文件夹或任务已切换，请重新打开当前任务的数据处理。", 409, "ENERGY_PROCESSING_SCOPE");
        }
        const measurement = write && Object.hasOwn(workbenchToolTitles, action);
        return await energyTasks.use(taskId, write && !measurement, async energy => {
          if (res.destroyed) return;
          if (req.method === "GET" && route === "/api/energy") return json(res, 200, publicEnergySnapshot(await energy.view()));
          if (req.method === "GET" && action === "admin") {
            await requireEnergyAdmin(surface);
            const snapshot = await energy.view();
            await requireEnergyAdmin(surface);
            return json(res, 200, { ...snapshot, canAdmin: true, reportPreflight: reportPreflightMetrics() });
          }
          if (req.method === "GET" && action === "report-checklist") {
            await requireEnergyAdmin("proposal");
            res.setHeader("cache-control", "no-store");
            res.setHeader("content-disposition", 'attachment; filename="report-checklist.json"');
            return json(res, 200, buildReportChecklist(officeTemplate));
          }
          if (action === "agent" && (req.method === "GET" || req.method === "POST")) {
            const taskId = url.searchParams.get("task") ?? "default";
            const find = async (id: string | null) => {
              if (!id) return null;
              const session = await openSession(id).catch(error => {
                if (error instanceof Error && error.message === "Session not found") return null;
                if (error instanceof EnergyError && error.code === "ENERGY_PROTECTED_HISTORY") return null;
                throw error;
              });
              return session?.energyScope?.taskId === taskId && !session.energyScope.projectMode ? session : null;
            };
            if (req.method === "GET") {
              const session = await find(await energy.agentSessionId(false));
              return json(res, 200, { sessionId: session?.id ?? null });
            }
            const body = await readJson(req, 2048);
            const modeOverride = body.mode;
            if (modeOverride !== undefined && !isWebPermissionMode(modeOverride)) return json(res, 400, { error: "无效的权限模式。" });
            if (body.model !== undefined && (typeof body.model !== "string" || !(await validateWebModel(body.model)))) {
              return json(res, 400, { error: "所选模型未配置或不可用。" });
            }
            const sessionId = await energy.agentSessionId(false, async id => {
              const existing = await find(id);
              if (existing) return existing.id;
              if (pluginMutationBusy) throw new EnergyError("工作区配置正在切换，请稍后再打开对话。", 409, "ENERGY_BUSY");
              await requirePlatformScope(0);
              return (await createSession(modeOverride, typeof body.model === "string" ? body.model : model,
                false, false, "off", { taskId, projectMode: false })).id;
            });
            return json(res, 200, { sessionId });
          }
          if (req.method === "GET" && action === "sync") return json(res, 200, { token: await energy.syncToken() });
          if (req.method === "GET" && action === "import-progress") {
            res.setHeader("cache-control", "no-store");
            return json(res, 200, { progress: energy.importProgress(url.searchParams.get("id")) });
          }
          if (req.method === "GET" && action === "chat-progress") {
            const progress = energy.chatProgress(url.searchParams.get("id"));
            if (progress && progress.mode !== "survey-search") await requireEnergyAdmin("proposal");
            res.setHeader("cache-control", "no-store");
            return json(res, 200, { progress });
          }
          const controller = new AbortController();
          res.once("close", () => controller.abort());
          const requestTimeout = (processingArchive || ["import", "library/add"].includes(action)) ? ENERGY_IMPORT_REQUEST_TIMEOUT_MS
            : ["chat", "survey-search"].includes(action) ? 480_000 : 240_000;
          const deadline = AbortSignal.timeout(requestTimeout);
          const signal = AbortSignal.any([controller.signal, deadline]);
          const assertCurrent = async () => { await requirePlatformScope(0); };
          if (processingTransfer && req.method === "POST") {
            const { runId, revision, ...extra } = await readJson(req, 2048);
            if (typeof runId !== "string" || !Number.isSafeInteger(revision) || Object.keys(extra).length) {
              throw new EnergyError(processingArchive ? "请选择最新处理记录后再导入数据检索。" : "请选择最新处理记录后再发送至调研报告。");
            }
            const scope = { workspace, accountId: account.user.id };
            if (processingArchive) {
              const source = await dataProcessing.archiveSource(scope, runId, revision as number);
              return json(res, 200, await energy.archiveAuditReport(source, { signal, assertCurrent }));
            }
            const result = await dataProcessing.withCompletedRun(scope, runId, revision as number,
              run => energy.fillSurveyFromAudit(run, { signal, assertCurrent, actor: account.user.id }), signal);
            return json(res, 200, result);
          }
          if (action === "database/measures" && (req.method === "GET" || req.method === "POST")) {
            res.setHeader("cache-control","no-store");
            if (url.searchParams.getAll("task").length>1 || url.searchParams.getAll("workspace").length>1 ||
                url.searchParams.has("workspace") && url.searchParams.get("workspace")!==workspace) {
              throw new EnergyError("当前任务或工作区已切换，请刷新技术措施库。",409);
            }
            const body=req.method==="GET" ? undefined : await readJson(req, 65536);
            const admin=body?.operation==="review" || body?.operation==="outcome" ||
              (req.method==="GET" && requestedSurface==="proposal");
            if(admin)await requireEnergyAdmin("proposal");
            const authorize=async()=>{await assertCurrent(); if(admin)await requireEnergyAdmin("proposal");};
            const result = await energy.measures(body,{signal,assertCurrent:authorize,actor:account.user.id,admin});
            await authorize();
            signal.throwIfAborted();
            return json(res,200,result);
          }
          if (action === "database/feedback" && req.method === "GET" ||
              action === "database/feedback/learning" && (req.method === "GET" || req.method === "POST")) {
            res.setHeader("cache-control", "no-store");
            res.setHeader("x-content-type-options", "nosniff");
            const params = url.searchParams;
            if (params.getAll("task").length > 1 || params.getAll("workspace").length > 1 ||
              params.has("workspace") && params.get("workspace") !== workspace) {
              throw new EnergyError("工作文件夹或任务已切换，请重新打开回流日志。", 409, "ENERGY_FEEDBACK_SCOPE");
            }
            if (action === "database/feedback/learning") {
              const download = req.method === "GET" && params.get("download") === "1";
              const query = new URLSearchParams(params);
              query.delete("download");
              query.delete("format");
              const learning = req.method === "POST"
                ? await energy.reviewLearning(await readJson(req, 4096), { signal, assertCurrent, actor: account.user.id })
                : await energy.learning(query, signal);
              await assertCurrent();
              signal.throwIfAborted();
              if (req.method === "GET" && params.get("format") === "xlsx") return feedbackExcel(res, "parameter-reviews", learning);
              if (download) res.setHeader("content-disposition", "attachment; filename*=UTF-8''parameter-reviews.json");
              return json(res, 200, learning);
            }
            const result = { ...await energy.feedback(params, signal), taskId: taskId ?? "default", buildingType: energy.declaredBuildingType };
            const format = params.get("format");
            const file = format === "json" || format === "csv" || format === "xlsx" ? buildFeedbackExport(result, format) : undefined;
            await assertCurrent();
            signal.throwIfAborted();
            if (!file) return json(res, 200, result);
            res.writeHead(200, { "content-type": file.mime, "content-length": file.data.length,
              "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}` });
            return res.end(file.data);
          }
          if (action === "database/surveys/sources" && req.method === "GET") {
            const query = url.searchParams.get("q") ?? "";
            if (query.length > 300) throw new EnergyError("检索词过长。");
            res.setHeader("cache-control", "no-store");
            if (url.searchParams.get("readiness") === "1") {
              const [sources, readiness] = await Promise.all([energy.databaseSurveySources(query), energy.surveyReadiness(signal)]);
              await assertCurrent();
              signal.throwIfAborted();
              return json(res, 200, { ...sources, readiness });
            }
            return json(res, 200, await energy.databaseSurveySources(query));
          }
          if (action === "database/baseline" && (req.method === "GET" || req.method === "POST")) {
            res.setHeader("cache-control", "no-store");
            return json(res, 200, req.method === "GET" ? await energy.databaseBaseline()
              : await energy.confirmDatabaseBaseline(await readJson(req, ENERGY_DRAFT_LIMIT), { signal, assertCurrent }));
          }
          if (action === "database/heat-source-comparison") {
            if (req.method !== "GET" && req.method !== "POST") return json(res, 405, { error: "不支持此热源比选操作。" });
            if (url.searchParams.getAll("task").length > 1 ||
              (url.searchParams.has("workspace") && url.searchParams.get("workspace") !== workspace)) {
              throw new EnergyError("请重新打开当前任务的热源比选。", 409, "ENERGY_HEAT_SOURCE_SCOPE");
            }
            res.setHeader("cache-control", "no-store");
            const context = { signal, assertCurrent };
            const result = req.method === "GET" ? await energy.heatSourceComparison.read(context)
              : await energy.heatSourceComparison.save(await readJson(req, ENERGY_DRAFT_LIMIT, () =>
                new EnergyError("热源比选参数过多，请减少工况后重试。", 413, "ENERGY_HEAT_SOURCE_LIMIT")), context);
            return json(res, 200, result);
          }
          if (action === "database/portfolio" || action.startsWith("database/portfolio/") || action === "database/mv" || action.startsWith("database/mv/")) {
            const execution = energy.execution;
            const id = url.searchParams.get("id");
            const context = { signal, assertCurrent, actor: account.user.email || account.user.id };
            await assertCurrent();
            if (action === "database/portfolio/study" && req.method === "GET") {
              res.setHeader("cache-control", "no-store");
              const run = await energy.study.read();
              const savedWord = run?.audit ? await energy.savedAuditWord(run.fingerprint).catch(() => undefined) : undefined;
              await assertCurrent();
              return json(res, 200, { run, savedWord });
            }
            if (action === "database/portfolio/study" && req.method === "POST") {
              const payload = await readJson(req, AUDIT_BODY_BYTES, () =>
                new EnergyError("审计 PDF 不能超过 " + AUDIT_PDF_MB + " MB。", 413, "ENERGY_STUDY_TOO_LARGE"));
              const result = await energy.study.execute(payload, context);
              await assertCurrent();
              return json(res, 200, result);
            }
            if (action === "database/portfolio/study/draft" && (req.method==="POST" || req.method==="GET")) {
              res.setHeader("cache-control","no-store");
              const answer = req.method==="POST" ? await energy.study.saveDraft(await readJson(req,65536),context)
                : {draft:await energy.study.readDraft(url.searchParams.get("fingerprint") ?? "")};
              await assertCurrent();
              return json(res,200,answer);
            }
            if (action === "database/portfolio/study/contract" && (req.method === "POST" || req.method === "GET")) {
              const run = req.method === "POST" ? await energy.study.contract(await readJson(req, 65536), energy.heatSourceComparison, context)
                : await energy.study.readContract(energy.heatSourceComparison, context);
              await assertCurrent();
              res.setHeader("cache-control", "no-store");
              return json(res, 200, { run });
            }
            if (action === "database/portfolio/study/compose" && req.method === "POST") {
              const { fingerprint } = await readJson(req, 1024);
              if (typeof fingerprint !== "string") throw new EnergyError("请刷新审计比选结果。", 400);
              return json(res, 200, await energy.composeStudyReport(fingerprint, context));
            }
            if (action === "database/portfolio/intent" && req.method === "POST") {
              const { message, localStudy } = await readJson(req, 8192);
              const intent = typeof message === "string" ? studyIntent(message) : { kind: "none" as const };
              if (localStudy !== true && intent.kind === "study" && !intent.audit && !(await energy.study.read()) && (await execution.review.list()).length) {
                recordRoute("study", message, { kind: "formal", objective: intent.objective });
                return json(res, 200, { kind: "formal", objective: intent.objective });
              }
              recordRoute("study", message, intent);
              return json(res, 200, intent);
            }
            if (req.method === "GET" && action === "database/portfolio/study/export") {
              const fingerprint = url.searchParams.get("fingerprint"), code = url.searchParams.get("objective");
              const objective = objectiveSchema.safeParse(code);
              if (!fingerprint || (!objective.success && code !== "all")) throw new EnergyError("请选择有效的比选版本和目标。");
              const readRun = () => url.searchParams.get("contract") === "1"
                ? energy.study.readContract(energy.heatSourceComparison, context, fingerprint) : energy.study.read(fingerprint);
              const run = await readRun();
              if (!run) throw new EnergyError("请先完成方案比选。", 409);
              const file = await exportStudyForWeb(run, objective.success ? objective.data : "all", signal);
              if (!await readRun()) throw new EnergyError("当前比选已失效，请重新比选。", 409, "ENERGY_STUDY_STALE");
              await assertCurrent();
              signal.throwIfAborted();
              res.writeHead(200, { "content-type": file.mimeType, "content-length": file.bytes.length,
                "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replaceAll("'", "%27")}`,
                "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "cache-control": "no-store" });
              return res.end(file.bytes);
            }
            if (req.method === "GET" && action === "database/portfolio/export" && id) {
              const currentVersion = url.searchParams.get("currentVersion");
              const run = currentVersion !== null ? await execution.currentReport(id, currentVersion) : await execution.review.read(id);
              const { versions } = await execution.settlementFeedback();
              const file = await exportOfficePortfolioBundle(run, versions.filter(item => item.schemeId === run.id && item.schemeFingerprint === run.fingerprint));
              if (currentVersion !== null) await execution.currentReport(id, currentVersion);
              await assertCurrent();
              signal.throwIfAborted();
              res.writeHead(200, { "content-type": file.mimeType, "content-length": file.bytes.length,
                "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replaceAll("'", "%27")}`,
                "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "cache-control": "no-store" });
              return res.end(file.bytes);
            }
            if (req.method === "GET" && action === "database/portfolio/current") {
              const baseline = await energy.databaseBaseline();
              const items = baseline.status === "approved" ? (await execution.review.list()).filter(r =>
                r.approvalScope === "financial" && r.baselineVersion === baseline.approved?.version) : [];
              await assertCurrent();
              return json(res, 200, { items });
            }
            const feedbackView = (name: string, data: unknown) => {
              if (url.searchParams.get("format") === "xlsx") return feedbackExcel(res, name, data);
              if (url.searchParams.get("download") === "1") {
                res.setHeader("content-disposition", "attachment; filename*=UTF-8''" + name + ".json");
                res.setHeader("x-content-type-options", "nosniff");
              }
              return json(res, 200, data);
            };
            if (req.method === "GET" && action === "database/portfolio/samples") {
              await requireEnergyAdmin("proposal");
              res.setHeader("cache-control", "no-store");
              const samples = await execution.learningFeedback();
              await assertCurrent();
              await requireEnergyAdmin("proposal");
              return feedbackView("project-samples", samples);
            }
            if (req.method === "GET" && action === "database/portfolio/feedback-signals") {
              await requireEnergyAdmin("proposal");
              res.setHeader("cache-control", "no-store");
              const feedback = officeFeedbackSignals(await workspaceLearningFeedback(signal));
              const { inputCompleteness } = await energy.agentWorkflow(signal);
              await assertCurrent();
              await requireEnergyAdmin("proposal");
              return feedbackView("feedback-signals", { ...feedback, inputCompleteness });
            }
            if (req.method === "GET" && action === "database/portfolio/diagnosis-cases") {
              await requireEnergyAdmin("proposal");
              res.setHeader("cache-control", "no-store");
              const params = url.searchParams;
              const measuredOnly = params.get("measuredOnly"), limit = params.get("limit");
              if (measuredOnly !== null && measuredOnly !== "0" && measuredOnly !== "1" || limit !== null && !/^[1-9]\d?$/u.test(limit)) {
                throw new EnergyError("请使用有效的案例检索条件。", 422, "ENERGY_DIAGNOSIS_QUERY");
              }
              const result = searchOfficeDiagnosisCases(await workspaceLearningFeedback(signal), {
                query: params.get("q") ?? undefined, buildingType: params.get("buildingType") ?? undefined,
                direction: params.get("direction") ?? undefined, measuredOnly: measuredOnly === "1",
                limit: limit === null ? undefined : Number(limit),
              });
              await assertCurrent();
              await requireEnergyAdmin("proposal");
              signal.throwIfAborted();
              return json(res, 200, result);
            }
            if (req.method === "GET" && action === "database/portfolio/calibration") {
              await requireEnergyAdmin("proposal");
              res.setHeader("cache-control", "no-store");
              const { groups, policy } = await execution.outcomes.calibration();
              await assertCurrent();
              await requireEnergyAdmin("proposal");
              return feedbackView("decision-calibration", { groups, policy });
            }
            if (req.method === "POST" && action === "database/portfolio/policy-control") {
              const authorize = async () => {
                await assertCurrent();
                await requireEnergyAdmin("proposal");
                if (url.searchParams.getAll("workspace").length !== 1 || url.searchParams.get("workspace") !== workspace) {
                  throw new EnergyError("策略所属工作区已切换，请重新打开校准验收。", 409, "ENERGY_RSI_SCOPE");
                }
              };
              await authorize();
              res.setHeader("cache-control", "no-store");
              const result = await execution.outcomes.controlPolicy(await readJson(req, 1024),
                { ...context, actor: account.user.id, assertCurrent: authorize });
              return json(res, 200, result);
            }
            if (req.method === "GET" && action === "database/portfolio/customer-outcome" && id) {
              await requireEnergyAdmin("proposal");
              res.setHeader("cache-control", "no-store");
              const run = await execution.review.read(id);
              const outcome = await execution.outcomes.get(run.id, run.fingerprint);
              await assertCurrent();
              await requireEnergyAdmin("proposal");
              return feedbackView("customer-choice", { outcome });
            }
            if (req.method === "POST" && action === "database/portfolio/customer-outcome") {
              const authorize = async () => { await assertCurrent(); await requireEnergyAdmin("proposal"); };
              await authorize();
              const record = await execution.outcomes.record(await readJson(req, 4096), { ...context, assertCurrent: authorize },
                runId => execution.review.read(runId));
              return json(res, 200, record);
            }
            if (req.method === "POST" && action === "database/portfolio/customer-outcome-import") {
              const authorize = async () => { await assertCurrent(); await requireEnergyAdmin("proposal"); };
              await authorize();
              res.setHeader("cache-control", "no-store");
              const payload = await readJson(req, 256 * 1024);
              const result = await execution.outcomes.importHistorical(payload, { ...context, assertCurrent: authorize },
                runId => execution.review.read(runId));
              return json(res, 200, result);
            }
            if (req.method === "GET" && action === "database/portfolio") return json(res, 200, id ? await execution.review.read(id) : { items: await execution.review.list() });
            if (req.method === "POST" && action === "database/portfolio/prepare") {
              return json(res, 201, await execution.prepare(await readJson(req, ENERGY_DRAFT_LIMIT), context));
            }
            if (req.method === "POST" && action === "database/portfolio/approve") {
              return json(res, 200, await execution.approve(await readJson(req, ENERGY_DRAFT_LIMIT), context));
            }
            if (action === "database/mv/actuals" || action === "database/mv/download") {
              const detailed = action === "database/mv/actuals";
              const authorize = async () => {
                await assertCurrent();
                if (detailed) await requireEnergyAdmin("proposal");
                if (url.searchParams.getAll("workspace").length !== 1 || url.searchParams.get("workspace") !== workspace ||
                    url.searchParams.getAll("task").length > 1 || url.searchParams.getAll("id").length > 1 || id === "") {
                  throw new EnergyError("工作区或任务已切换，请重新打开核验记录。", 409, "ENERGY_RSI_SCOPE");
                }
              };
              res.setHeader("cache-control", "no-store");
              res.setHeader("x-content-type-options", "nosniff");
              await authorize();
              if (req.method === "POST" && detailed) {
                const row = await execution.actuals.record(await readJson(req, 4096),
                  { ...context, actor: account.user.id, assertCurrent: authorize });
                return json(res, 200, row);
              }
              if (req.method === "GET") {
                const data = detailed ? await execution.outcomeBundle(id ?? undefined)
                  : id ? await execution.readSettlement(id) : await execution.settlementFeedback();
                await authorize();
                const label = detailed ? "project-outcomes" : "mv-settlement";
                if (url.searchParams.get("format") === "xlsx") return feedbackExcel(res, label, data);
                if (!detailed || url.searchParams.get("format") === "json") {
                  res.setHeader("content-disposition", "attachment; filename*=UTF-8''" + label + "-" + (id ?? "all") + ".json");
                }
                return json(res, 200, data);
              }
            }
            if (req.method === "GET" && action === "database/mv") return json(res, 200, id ? await execution.readSettlement(id) : { items: await execution.listSettlements() });
            if (req.method === "GET" && action === "database/mv/feedback") return json(res, 200, await execution.settlementFeedback());
            if (req.method === "POST" && action === "database/mv") return json(res, 201, await execution.prepareSettlement(await readJson(req, MAX_MV_UPLOAD_REQUEST), context));
            if (req.method === "POST" && action === "database/mv/approve") return json(res, 200, await execution.approveSettlement(await readJson(req, ENERGY_DRAFT_LIMIT), context));
            return json(res, 405, { error: "不支持此项目运行操作。" });
          }
          if (action === "database/coefficients") {
            res.setHeader("cache-control", "no-store");
            if (req.method === "GET") return json(res, 200, await energy.coefficientView());
            if (req.method === "POST") {
              const body = await readJson(req, 3 * 1024 * 1024);
              return json(res, 200, body.action === "fill"
                ? await energy.fillSurveyCoefficients(body, { signal, assertCurrent, actor: account.user.id })
                : await energy.coefficients.change(body, { signal, assertCurrent }));
            }
          }
          if (action === "database/products" && (req.method === "GET" || req.method === "POST")) {
            res.setHeader("cache-control", "no-store");
            return json(res, 200, req.method === "GET" ? await energy.products.list()
              : await energy.products.change(await readJson(req, ENERGY_DRAFT_LIMIT), { signal, assertCurrent }));
          }
          if (/^database\/(?:rainfall|weather)\/(?:file|remove)$/u.test(action)) {
            const params = url.searchParams;
            if (params.get("workspace") !== workspace || params.getAll("task").length > 1) {
              throw new EnergyError("工作区或任务已切换，请重新打开数据记录。", 409, "ENERGY_DATASET_SCOPE");
            }
            const weather = action.startsWith("database/weather/");
            const dataset = weather ? energy.projectWeather : energy.rainfall;
            if (req.method === "GET" && action.endsWith("/file")) {
              const file = await dataset.downloadable(params.get("id") ?? "", signal);
              await assertCurrent();
              signal.throwIfAborted();
              res.writeHead(200, { "content-type": weather ? "application/json" : "text/csv",
                "content-length": file.bytes.length,
                "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replaceAll("'", "%27")}`,
                "x-content-type-options": "nosniff", "cache-control": "no-store" });
              return res.end(file.bytes);
            }
            if (req.method === "POST" && action.endsWith("/remove")) {
              if (activeTurn || energyTurn) throw new EnergyError("请等待当前任务完成后再删除数据。", 409, "ENERGY_BUSY");
              const { id, ...extra } = await readJson(req, 2048);
              if (typeof id !== "string" || Object.keys(extra).length) throw new EnergyError("请选择要删除的数据记录。");
              return json(res, 200, await dataset.remove(id, { signal, assertCurrent }));
            }
            return json(res, 405, { error: "不支持此数据记录操作。" });
          }
          if (action === "database/rainfall" && (req.method === "GET" || req.method === "POST")) {
            res.setHeader("cache-control", "no-store");
            if (req.method === "GET") {
              const params = url.searchParams;
              return json(res, 200, await energy.rainfall.query({ query: params.get("q") ?? params.get("query") ?? undefined,
                id: params.get("id") ?? undefined, year: params.get("year") ?? undefined, offset: params.get("offset") ?? undefined,
                limit: params.get("limit") ?? undefined }, signal));
            }
            return json(res, 200, await energy.rainfall.upload(await readJson(req, 2 * 1024 * 1024), { signal, assertCurrent }));
          }
          if (action === "database/rainfall/acquisition" && (req.method === "GET" || req.method === "POST")) {
            res.setHeader("cache-control", "no-store");
            if (req.method === "GET") return json(res, 200, { offer: await energy.projectRainfallOffer(signal) });
            const { offerToken, decision } = await readJson(req, 1024);
            if (decision !== "download" || typeof offerToken !== "string" || !/^[a-f0-9]{64}$/u.test(offerToken)) {
              throw new EnergyError("请先核对项目地点，并确认是否搜索并下载降水数据。");
            }
            const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(RAINFALL_DOWNLOAD_TIMEOUT_MS)]);
            return json(res, 200, await energy.acquireProjectRainfall(offerToken, { signal: downloadSignal, assertCurrent }));
          }
          if (action === "database/weather") {
            if (req.method !== "GET" && req.method !== "POST") return json(res, 405, { error: "不支持此气象数据操作。" });
            const params = url.searchParams;
            if (params.getAll("task").length > 1 || (params.has("workspace") && params.get("workspace") !== workspace)) {
              throw new EnergyError("请在当前任务中重新打开气象数据。", 409, "ENERGY_WEATHER_SCOPE");
            }
            res.setHeader("cache-control", "no-store");
            await assertCurrent();
            if (req.method === "GET") {
              const id = params.get("id"), date = params.get("date");
              if (id !== null || date !== null) {
                if (!id || !date) throw new EnergyError("请选择气象数据集及要查看的日期。");
                const detail = await energy.projectWeather.detail(id, date, signal);
                await assertCurrent();
                return json(res, 200, detail);
              }
              const result = await energy.projectWeather.overview({
                startDate: params.get("startDate") ?? undefined, endDate: params.get("endDate") ?? undefined,
              }, signal);
              await assertCurrent();
              return json(res, 200, result);
            }
            const { offerToken, decision, startDate, endDate, ...extra } = await readJson(req, 1024);
            if (decision !== "download" || typeof offerToken !== "string" || !/^[a-f0-9]{64}$/u.test(offerToken)
              || typeof startDate !== "string" || typeof endDate !== "string" || Object.keys(extra).length) {
              throw new EnergyError("请核对项目所在地和日期范围，并确认下载气象数据。");
            }
            const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(WEATHER_DOWNLOAD_TIMEOUT_MS)]);
            const { dataset } = await energy.projectWeather.acquire(offerToken, { startDate, endDate }, { signal: downloadSignal, assertCurrent });
            await assertCurrent();
            return json(res, 200, { item: dataset, message: `已加载「${dataset.locality}」的气温数据。来源 ${dataset.label}。` });
          }
          if (req.method === "POST" && action === "report-template") {
            const authorize = () => requireEnergyAdmin("proposal");
            await authorize();
            const body = await readJson(req, 2048);
            if (!Number.isSafeInteger(body.revision) || Object.keys(body).some(key => key !== "revision")) {
              throw new EnergyError("请先保存方案编辑器中的模板。");
            }
            return json(res, 200, await energy.publishReportTemplate(body.revision as number, { signal, assertCurrent: authorize }));
          }
          if (req.method === "GET" && action === "report-output") {
            const file = await energy.exportComposedReport(url.searchParams.get("id") ?? "", signal, url.searchParams.get("format") ?? undefined);
            await assertCurrent();
            signal.throwIfAborted();
            res.writeHead(200, { "content-type": file.mimeType, "content-length": file.bytes.length,
              "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replaceAll("'", "%27")}`,
              "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "cache-control": "no-store" });
            return res.end(file.bytes);
          }
          const projectDatabase = requestedAction === "database/projects" || requestedAction.startsWith("database/projects/");
          const viewAdministratorReports = () => projectDatabase && hasEnergyAdminAccess().catch(() => false);
          if (req.method === "GET" && action === "database/retrieval/search") {
            const params = url.searchParams;
            if (params.getAll("task").length > 1 || (params.has("workspace") && params.get("workspace") !== workspace)) {
              throw new EnergyError("请在当前任务中重新打开数据检索。", 409, "ENERGY_RETRIEVAL_SCOPE");
            }
            res.setHeader("cache-control", "no-store");
            const administrator = await hasEnergyAdminAccess().catch(() => false);
            if (administrator) await energy.databaseProjects({ signal, assertCurrent }, true);
            const result = await searchOfficeRetrieval(energy, params.get("q") ?? "", { administrator, signal,
              processing: () => dataProcessing.retrievalCatalog({ workspace, accountId: account.user.id }) });
            if (administrator) await requireEnergyAdmin("proposal");
            await assertCurrent();
            signal.throwIfAborted();
            return json(res, 200, result);
          }
          if (req.method === "GET" && action === "library") return json(res, 200, projectDatabase
            ? await energy.databaseProjects({ signal, assertCurrent }, await viewAdministratorReports()) : await energy.libraryList());
          if (req.method === "GET" && action === "library/search") {
            const admin = await viewAdministratorReports();
            if (projectDatabase) await energy.databaseProjects({ signal, assertCurrent }, admin);
            const result = await energy.librarySearch(url.searchParams.get("q") ?? "", admin, false, signal);
            if (admin) await requireEnergyAdmin("proposal");
            await assertCurrent();
            return json(res, 200, result);
          }
          if (req.method === "GET" && action === "library/asset") {
            const file = await energy.libraryAsset(url.searchParams.get("id") ?? "", url.searchParams.get("kind") ?? "", await viewAdministratorReports());
            await assertCurrent();
            signal.throwIfAborted();
            const view = file.mimeType === "application/pdf" && url.searchParams.get("download") !== "1" ? "inline" : "attachment";
            res.writeHead(200, { "content-type": file.mimeType, "content-length": file.bytes.length,
              "content-disposition": `${view}; filename*=UTF-8''${encodeURIComponent(file.name).replaceAll("'", "%27")}`,
              "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "cache-control": "no-store" });
            return res.end(file.bytes);
          }
          if (req.method === "POST" && action === "library/graph") {
            const body = await readJson(req, ENERGY_DRAFT_LIMIT);
            if (requestedSurface === "proposal" || requestedSurface === "finance") {
              await requireEnergyAdmin(surface);
              const graph = await energy.libraryGraph(body);
              await requireEnergyAdmin(surface);
              return json(res, 200, graph);
            }
            if (Object.keys(body).some(key => key !== "formulaId")) throw energyAdminError("proposal");
            const snapshot = publicEnergySnapshot(await energy.view());
            if (typeof body.formulaId !== "string" || !Object.hasOwn(snapshot.calculations, body.formulaId)) throw energyAdminError("proposal");
            const graph = await energy.libraryGraph(body, false, false);
            const fields = new Set(snapshot.surveyFields.map(field => field.id));
            return json(res, 200, { formula: graph.formula, parameters: graph.parameters.filter(parameter => fields.has(parameter.id)) });
          }
          if (req.method === "POST" && ["library/add", "library/delete", "library/toggle"].includes(action) && energyTurn) {
            throw new EnergyError("请等待当前合同能源任务完成后再修改数据检索资料。", 409, "ENERGY_BUSY");
          }
          if (req.method === "POST" && action === "library/add") {
            const context = { signal, assertCurrent };
            const result = await energy.libraryAdd(await readJson(req, ENERGY_REQUEST_LIMIT), context);
            return json(res, 200, projectDatabase ? { ...await energy.databaseProjects(context, await viewAdministratorReports()), errors: result.errors } : result);
          }
          if (req.method === "POST" && action === "library/delete") return json(res, 200, await energy.libraryRemove((await readJson(req, ENERGY_DRAFT_LIMIT)).id, { signal, assertCurrent }, await viewAdministratorReports()));
          if (req.method === "POST" && action === "library/toggle") return json(res, 200, await energy.libraryToggle(await readJson(req, ENERGY_DRAFT_LIMIT), { signal, assertCurrent }, await viewAdministratorReports()));
          if (req.method === "GET" && (action === "export" || action === "finance/export" || action === "image")) {
            const target = action === "finance/export" ? "finance" : "proposal";
            await requireEnergyAdmin(target);
            const quality = url.searchParams.get("quality");
            if (quality !== null && quality !== "draft" && quality !== "formal") throw new EnergyError("请选择报告草稿或正式出件。");
            const file = action === "image" ? await energy.imageAsset(url.searchParams.get("id") ?? "")
              : await energy.export(url.searchParams.get("format") ?? "", signal, target, false, quality ?? undefined);
            await requireEnergyAdmin(target);
            signal.throwIfAborted();
            const disposition = "filename" in file && typeof file.filename === "string" ? `attachment; filename*=UTF-8''${encodeURIComponent(file.filename).replaceAll("'", "%27")}` : "inline";
            res.writeHead(200, { "content-type": file.mimeType, "content-length": file.bytes.length, "content-disposition": disposition,
              "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "cache-control": "no-store" });
            return res.end(file.bytes);
          }
          const supported = ["calculate", "survey-calculate", "save", "survey-save", "survey-clear", "chat", "survey-search",
            "rainwater", "water-saving", "lighting-optimization", "monitoring-platform", "solar-pv", "transformer-efficiency",
            "import", "media", "visualize", "resolve", "product", "remove-exhibit"];
          if (req.method !== "POST" || !supported.includes(action)) return json(res, 404, { error: "未知的方案操作。" });
          const body = await readJson(req, ["import", "media"].includes(action) ? ENERGY_REQUEST_LIMIT : ENERGY_DRAFT_LIMIT);
          if (action === "calculate") {
            await requireEnergyAdmin(surface);
            return json(res, 200, await energy.calculate(body));
          }
          if (action === "survey-calculate") {
            if (Object.keys(body).some(key => key !== "values")) throw energyAdminError("proposal");
            return json(res, 200, energy.calculateSurvey(body));
          }
          if (action === "chat" && body.quick !== undefined) throw retiredEnergyProject();
          const chat = action === "chat" || action === "survey-search";
          const selectedModel = typeof body.model === "string" && body.model ? body.model : model;
          const officeToolRoute = action === "chat" ? await classifyEnergyIntake(body.message, selectedModel, signal)
            : chat ? routeOfficeToolRequest(body.message) : undefined;
          const routeRunId = officeToolRoute && recordRoute("chat", body.message, officeToolRoute);
          if (officeToolRoute?.kind === "clarify" || officeToolRoute?.kind === "multiple") {
            throw new EnergyError(officeToolRoute.question, 400, "ENERGY_TOOL_CLARIFICATION");
          }
          const toolRequest = officeToolRoute?.kind === "open";
          const surveySearch = chat && typeof body.message === "string" && officeChatMode(body.message) !== "report"
            && isOfficeSurveySearchRequest(body.message) && !toolRequest;
          if (action === "survey-search" && !surveySearch) throw new EnergyError("请输入调研资料联网查询指令。");
          const isPublic = chat ? toolRequest || surveySearch : Object.hasOwn(publicEnergyInputs, action);
          const operation = chat ? "chat" : action;
          const authorize = isPublic ? assertCurrent : () => requireEnergyAdmin(surface);
          if (isPublic) validatePublicEnergyBody(operation, body);
          else await authorize();
          const sendSnapshot = (snapshot: EnergySnapshot) => json(res, 200,
            isPublic ? publicEnergySnapshot(snapshot) : { ...snapshot, canAdmin: true });
          const modelOperation = !toolRequest && ["chat", "import", "visualize"].includes(operation);
          if (!modelOperation) return sendSnapshot(await energy.mutate(operation, body, {
            signal, assertCurrent: authorize, officeToolRoute, routeRunId, actor: account.user.id,
            measurementProjectOnly: measurement && url.searchParams.get("from")==="measures",
            ...(measurement && { commitMeasurement: <T>(commit: () => Promise<T>) => energyTasks.use(taskId, true, commit) }),
          }));
          if (activeTurn || scheduleDispatching || pluginMutationBusy || teamOwner || getActiveTeam() || getRunningAsyncAgents().length) throw new EnergyError("请等待当前任务完成后再操作合同能源方案。", 409, "ENERGY_BUSY");
          const owner = randomUUID();
          energyTurn = activeTurn = owner;
          try {
            const selected = effectiveModelHandle(typeof body.model === "string" && body.model ? body.model : model);
            const modelContext = await energyModelContext(selected, action === "import", signal);
            return sendSnapshot(await energy.mutate(operation, body, { signal, assertCurrent: authorize, officeToolRoute, ...modelContext }));
          } catch (error) {
            if (action === "import" && deadline.aborted && !controller.signal.aborted) throw new EnergyError("读取调研资料超时，请分批上传后重试。", 504, "ENERGY_IMPORT_TIMEOUT");
            throw error;
          } finally {
            if (activeTurn === owner) activeTurn = null;
            energyTurn = null;
          }
        });
      }
      if (route.startsWith("/api/customize/")) {
        const resource = route.slice("/api/customize/".length);
        if (req.method === "GET") return json(res, 200, await handleCustomization(resource, "GET", {}, { workspace, defaultModel: effectiveModelHandle(model) }));
        if (req.method === "POST") {
          if (activeTurn || scheduleDispatching || pluginMutationBusy) return json(res, 409, { error: "Wait for the active task or configuration operation" });
          pluginMutationBusy = true;
          try {
            const body = await readJson(req);
            if (resource === "local-services" && typeof body.enabled === "boolean" && (getActiveTeam() || getRunningAsyncAgents().length)) {
              return json(res, 409, { error: "请等待后台 Agent 或团队结束后切换模型来源。" });
            }
            const wasLocal = Boolean(localModelRuntime()?.main);
            const result = await handleCustomization(resource, "POST", body, { workspace, defaultModel: effectiveModelHandle(model) });
            if (resource === "local-services" && body.op === "preview") return json(res, 200, result);
            if (["agents", "local-skill"].includes(resource)) await refreshActivePlugins(workspace, { applyMcp: false });
            if (resource === "mcp") {
              const name = (result as { name: string }).name;
              const config = (await loadMcpConfigs(workspace)).servers[name];
              if (!config) throw new Error("MCP saved but could not be loaded; check the configuration.");
              configuredMcpNames.add(name);
              void startMcpServer(name, config).catch(() => {});
            }
            if (resource === "teams") await bootstrapAgentTeams();
            if (resource === "models" || resource === "settings" || resource === "official-services" || resource === "local-services") {
              permissions = await loadPermissionSettings(workspace);
              const additional = await readTrustedStringArraySetting(workspace, "additionalDirectories");
              setAdditionalAllowedRoots(additional.map(directory => resolveSafePath(directory, workspace)));
              model = await workspaceDefaultModel(workspace);
              publishModelSource(wasLocal);
              const sources = await loadSettingSources(workspace);
              configureThinkingDefaults({
                alwaysThinkingEnabled: getScalarSetting<boolean>(sources, "alwaysThinkingEnabled", { predicate: (v) => typeof v === "boolean" }),
                effortLevel: getScalarSetting<string>(sources, "effortLevel", { predicate: (v) => ["low", "medium", "high", "max"].includes(String(v)) }) as "low" | "medium" | "high" | "max" | undefined,
              });
              await bootstrapOutputStyles(workspace);
            }
            return json(res, 200, result);
          } finally { pluginMutationBusy = false; }
        }
      }
      if (route === "/api/data/processing") {
        if (url.searchParams.get("workspace") !== workspace || pluginMutationBusy) {
          return json(res, 409, { error: "工作文件夹已切换或正在配置，请重新打开数据处理。" });
        }
        if (req.method !== "GET" && req.headers["x-ccagent-web"] !== "1") return json(res, 403, { error: "Missing local request header" });
        const scope = { workspace, accountId: account.user.id };
        const id = url.searchParams.get("id");
        if (req.method === "GET") {
          if (!id) return json(res, 200, { runs: await dataProcessing.list(scope) });
          if (url.searchParams.get("samples") === "1") {
            const samples = await dataProcessing.extractionSamples(scope, id);
            if ((await requirePlatformScope(0)).user.id !== scope.accountId) throw new AuditProcessingError("处理报告的账号已切换。", 403);
            res.setHeader("cache-control", "no-store");
            return json(res, 200, samples);
          }
          if (url.searchParams.get("source") !== "1") return json(res, 200, { run: await dataProcessing.get(scope, id) });
          const { name, bytes } = await dataProcessing.source(scope, id);
          res.writeHead(200, { "content-type": "application/octet-stream", "content-length": bytes.length, "cache-control": "no-store",
            "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name).replaceAll("'", "%27")}`,
            "x-content-type-options": "nosniff" });
          return res.end(bytes);
        }
        if (req.method === "DELETE") {
          if (!id || url.searchParams.getAll("id").length !== 1) throw new AuditProcessingError("请指定一条要删除的报告记录。");
          return json(res, 200, await dataProcessing.remove(scope, id));
        }
        if (req.method === "PUT" && id) return json(res, 200, { run: await dataProcessing.review(scope, id, await readJson(req, 4096), async () => {
          if ((await requirePlatformScope(0)).user.id !== scope.accountId) throw new AuditProcessingError("处理报告的账号已切换。", 403);
        }) });
        if (req.method === "POST" && (!id || url.searchParams.get("retry") === "1")) {
          const context = await energyModelContext(effectiveModelHandle(model), true, new AbortController().signal);
          if (!context?.importModel) return json(res, 409, { error: "当前没有可用的主模型，请在设置中选择主模型后重试。" });
          const authorize = async () => {
            if ((await requirePlatformScope(0)).user.id !== scope.accountId) throw new AuditProcessingError("处理报告的账号已切换。", 403);
          };
          const ask = context.importModel.ask;
          if (id) return json(res, 202, { run: await dataProcessing.retry(scope, id, ask, authorize) });
          const upload = await readJson(req, AUDIT_BODY_BYTES, () => new AuditProcessingError(auditSizeHint + "。", 413, "audit_report_too_large"));
          return json(res, 202, { run: await dataProcessing.start(scope, upload, ask, authorize) });
        }
        return json(res, 405, { error: "不支持的数据处理操作。" });
      }
      if (route === "/api/visualization" || route.startsWith("/api/visualization/")) {
        const body = req.method === "GET" ? Object.fromEntries(url.searchParams) : await readJson(req, Math.ceil(MAX_UPLOAD / 3) * 4 + 4096);
        if (body.workspace !== workspace || pluginMutationBusy) return json(res, 409, { error: "工作文件夹已切换或正在配置，请重新打开数据可视化。" });
        const selected = workspace;
        if (req.method === "GET" && route === "/api/visualization") return json(res, 200, await handleVisualization("list", body, selected));
        const action = route.slice("/api/visualization/".length);
        if (req.method !== "POST" || !["import", "open", "query", "save", "export"].includes(action)) return json(res, 404, { error: "Unknown visualization action" });
        const mutating = action === "import" || action === "save";
        if (mutating) pluginMutationBusy = true;
        try { return json(res, action === "import" ? 201 : 200, await handleVisualization(action, body, selected)); }
        finally { if (mutating) pluginMutationBusy = false; }
      }
      if (req.method === "GET" && route.startsWith("/whiteboard-assets/")) return await serveWhiteboardAsset(res, route, webRoot);
      if (route.startsWith("/api/whiteboards/design/")) {
        const body = req.method === "GET" ? Object.fromEntries(url.searchParams) : await readJson(req, route.endsWith("/assets") ? 44 * 1024 * 1024 : route.endsWith("/start") ? 12 * 1024 * 1024 : MAX_BODY_BYTES);
        if (body.workspace !== workspace) return json(res, 409, { error: "工作文件夹已切换，请重新打开画布。", code: "workspace_changed" });
        if (route === "/api/whiteboards/design/assets") {
          if (req.method === "POST") return json(res, 201, await whiteboardDesign.uploadAsset(workspace, body.image));
          if (req.method === "DELETE" && typeof body.assetId === "string") return json(res, 200, await whiteboardDesign.removeAsset(workspace, body.assetId));
        }
        if (route === "/api/whiteboards/design/config") {
          if (req.method === "GET") return json(res, 200, { workspace, config: await getDesignImageConfig(workspace) });
          if (req.method === "POST") {
            if (activeTurn || pluginMutationBusy) return json(res, 409, { error: "请等待当前任务完成后再修改图像模型。", code: "busy" });
            pluginMutationBusy = true;
            try { const { workspace: ignored, ...config } = body; return json(res, 200, { workspace, config: await saveDesignImageConfig(config, workspace) }); }
            finally { pluginMutationBusy = false; }
          }
        }
        if (req.method === "POST" && route === "/api/whiteboards/design/start") return json(res, 202, await whiteboardDesign.start(body));
        if (req.method === "GET" && route === "/api/whiteboards/design/request" && typeof body.requestId === "string") return json(res, 200, await whiteboardDesign.lookup(body.requestId, workspace));
        if (typeof body.runId === "string") {
          if (req.method === "GET" && route === "/api/whiteboards/design/run") return json(res, 200, await whiteboardDesign.status(body.runId, workspace));
          if (req.method === "POST" && route === "/api/whiteboards/design/stop") return json(res, 200, await whiteboardDesign.stop(body.runId, workspace));
          if (req.method === "POST" && route === "/api/whiteboards/design/resume") return json(res, 202, await whiteboardDesign.resume(body.runId, workspace));
        }
        return json(res, 404, { error: "Unknown design action" });
      }
      if (route.startsWith("/api/whiteboards/ai/")) {
        const body = req.method === "GET" ? Object.fromEntries(url.searchParams) : await readJson(req);
        if (body.workspace !== workspace) return json(res, 409, { error: "工作文件夹已切换，请重新打开画布。", code: "workspace_changed" });
        if (req.method === "POST" && route === "/api/whiteboards/ai/start") return json(res, 202, await whiteboardAI.start(body));
        if ((req.method === "GET" && route === "/api/whiteboards/ai/run") || (req.method === "POST" && route === "/api/whiteboards/ai/stop")) {
          if (typeof body.runId !== "string") return json(res, 400, { error: "Invalid drawing run id" });
          return json(res, 200, route.endsWith("/stop") ? await whiteboardAI.stop(body.runId, workspace) : await whiteboardAI.status(body.runId, workspace));
        }
        return json(res, 404, { error: "Unknown whiteboard AI action" });
      }
      if (route === "/api/whiteboards" || route.startsWith("/api/whiteboards/")) {
        const body = req.method === "GET" ? Object.fromEntries(url.searchParams) : await readJson(req, 12 * 1024 * 1024);
        if (body.workspace !== workspace) return json(res, 409, { error: "工作文件夹已切换，请重新打开画布。", code: "workspace_changed" });
        if (req.method === "GET" && route === "/api/whiteboards") return json(res, 200, await handleWhiteboard("list", body, workspace));
        const action = route.slice("/api/whiteboards/".length);
        if (req.method !== "POST" || !["create", "open", "save"].includes(action)) return json(res, 404, { error: "Unknown whiteboard action" });
        const mutating = action !== "open";
        if (mutating && pluginMutationBusy) return json(res, 409, { error: "当前配置或画布正在保存，请稍后重试。", code: "busy" });
        if (mutating) pluginMutationBusy = true;
        try { return json(res, action === "create" ? 201 : 200, await handleWhiteboard(action, body, workspace)); }
        finally { if (mutating) pluginMutationBusy = false; }
      }
      if (req.method === "GET" && route === "/api/models") {
        const local = localModelRuntime();
        return json(res, 200, { defaultModel: effectiveModelHandle(model), localMode: Boolean(local), localMain: Boolean(local?.main), models: await webModels() });
      }
      if (req.method === "GET" && route === "/api/composer-tools") {
        const commands = [
          { name: "init", description: "分析项目并生成项目说明", kind: "命令" },
          { name: "help", description: "查看可用命令", kind: "命令" },
          { name: "billing", description: "查询本会话官方调用的账单回执", kind: "命令" },
          { name: "timings", description: "查看最近一轮各阶段耗时", kind: "命令" },
          { name: "cost", description: "查看本次对话用量", kind: "命令" },
          ...getAllUserCommands().filter((item) => !isBuiltinCommandName(item.name)).map((item) => ({ name: item.name, description: item.description, kind: "自定义命令" })),
          ...(isAgentSkillsEnabled() ? getAllSkills().filter((item) => isSkillEnabled(item.name) && !isBuiltinCommandName(item.name)).map((item) => ({ name: item.name, description: item.description, kind: "技能" })) : []),
        ];
        return json(res, 200, { workspace, commands: [...new Map(commands.map((item) => [item.name, item])).values()] });
      }
      if (route.startsWith("/api/files")) {
        const expected = url.searchParams.get("workspace");
        if (pluginMutationBusy || (expected !== null && expected !== workspace)) return json(res, 409, { error: "工作文件夹已切换，请刷新文件面板。" });
        const relative = url.searchParams.get("path") ?? "";
        if (req.method === "GET" && route === "/api/files") return json(res, 200, await browseWorkspaceFiles(workspace, relative, url.searchParams.get("query") ?? "", url.searchParams.get("hidden") === "1", Number(url.searchParams.get("offset") ?? 0)));
        if (req.method === "GET" && route === "/api/files/preview") return json(res, 200, { workspace, ...await previewWorkspaceFile(workspace, relative) });
        if (req.method === "GET" && (route === "/api/files/content" || route === "/api/files/download")) return await serveWorkspaceFile(req, res, workspace, relative, route.endsWith("download"));
        if (req.method === "POST" && route === "/api/files/upload") {
          const body = await readJson(req, Math.ceil(MAX_UPLOAD / 3) * 4 + 4096);
          if (body.workspace !== workspace || pluginMutationBusy) return json(res, 409, { error: "工作文件夹已切换，请重新添加附件。" });
          const attachment = await saveWorkspaceAttachment(workspace, body.name, body.base64);
          if (attachment.format === "office") {
            try { return json(res, 201, { ...attachment, ...await previewWorkspaceFile(attachment.workspace, attachment.path) }); }
            catch { /* The original attachment remains usable even without a preview. */ }
          }
          return json(res, 201, attachment);
        }
      }
      if (req.method === "GET" && route === "/api/workspaces") return json(res, 200, { current: workspace, recent: await listWebWorkspaces(), locations: await listFolderLocations(), nativePickerAvailable: process.platform === "win32" });
      if (req.method === "GET" && route === "/api/workspaces/browse") return json(res, 200, await browseWorkingFolders(url.searchParams.get("path") || workspace, url.searchParams.get("query") ?? "", url.searchParams.get("hidden") === "1"));
      if (req.method === "POST" && route === "/api/workspaces/pick") {
        if (folderPickerBusy) return json(res, 409, { error: "系统文件夹选择器已经打开，请先完成或取消选择。" });
        folderPickerBusy = true;
        try {
          const body = await readJson(req);
          const initial = typeof body.initialPath === "string" ? await resolveWorkingFolder(body.initialPath) : workspace;
          return json(res, 200, { path: await pickNativeWorkingFolder(webRoot, initial) });
        } finally { folderPickerBusy = false; }
      }
      if (req.method === "GET" && route === "/api/library") {
        const query = url.searchParams.get("query") ?? "";
        const kind = url.searchParams.get("kind") ?? "all";
        if (query.length > 100 || !["all", "文档", "PDF", "Word", "演示", "表格", "网页", "思维导图", "图片"].includes(kind)) return json(res, 400, { error: "Invalid library filter" });
        return json(res, 200, { workspace, files: await listWorkspaceDocuments(workspace, query, kind) });
      }
      if (req.method === "GET" && route === "/api/memory") {
        const [saved, pinned, documents] = await Promise.all([
          listProjectSessions(workspace, 200), listPinnedSessionIds(workspace), loadMemoryHeaders(workspace),
        ]);
        return json(res, 200, {
          sessions: saved.map((item) => ({ ...item, pinned: pinned.includes(item.sessionId) })),
          memories: documents.map((item) => ({ name: item.title, description: item.hook, type: item.frontmatter.type, fileName: item.fileName })),
        });
      }
      if (route === "/api/schedules") {
        if (!schedulesReady) return json(res, 503, { error: "Scheduled task store could not be read; check web-schedules.json" });
        if (req.method === "GET") return json(res, 200, { tasks: await scheduleStore.list(workspace), running: activeTurn });
        if (req.method === "POST") {
          const body = await readJson(req);
          const title = typeof body.title === "string" ? body.title.trim() : "";
          const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
          const nextRunAt = typeof body.nextRunAt === "string" ? body.nextRunAt : "";
          const repeat = body.repeat;
          const mode = body.mode === undefined ? "default" : body.mode;
          const selectedModel = body.model === undefined ? model : body.model;
          if (!title || title.length > 100 || !prompt || prompt.length > 50000) return json(res, 400, { error: "Title and prompt are required" });
          if (!["none", "daily", "weekly"].includes(String(repeat))) return json(res, 400, { error: "Invalid repeat interval" });
          if (mode !== "default" && mode !== "plan" && mode !== "auto") return json(res, 400, { error: "Scheduled tasks support default, plan, or auto mode" });
          if (typeof selectedModel !== "string" || !(await validateWebModel(selectedModel))) return json(res, 400, { error: "Model profile is not configured or available" });
          const runTime = new Date(nextRunAt).getTime();
          if (!Number.isFinite(runTime) || runTime < Date.now() - 5000) return json(res, 400, { error: "Choose a future run time" });
          const task = await scheduleStore.add({ workspace, title, prompt, nextRunAt: new Date(runTime).toISOString(), repeat: repeat as WebScheduledTask["repeat"], model: selectedModel, mode });
          return json(res, 201, { task });
        }
      }
      const scheduleMatch = /^\/api\/schedules\/([0-9a-f-]{36})$/.exec(route);
      if (scheduleMatch && req.method === "POST") {
        if (!schedulesReady) return json(res, 503, { error: "Scheduled task store could not be read" });
        const body = await readJson(req);
        const action = body.action;
        if (action !== "pause" && action !== "resume" && action !== "delete" && action !== "run-now") return json(res, 400, { error: "Unknown scheduled task action" });
        const task = await scheduleStore.change(scheduleMatch[1]!, workspace, action);
        if (action === "run-now") void dispatchScheduledTask();
        return json(res, 200, { task });
      }
      const memorySessionMatch = /^\/api\/memory\/sessions\/([0-9a-f-]{36})$/.exec(route);
      if (memorySessionMatch) {
        const id = memorySessionMatch[1]!;
        if (req.method === "GET") {
          const restored = await restoreSession(workspace, id);
          await checkEnergySessionHistory(restored.summary.energyScope, restored.messages);
          return json(res, 200, { summary: restored.summary, messages: restored.messages });
        }
        if (req.method === "POST") {
          const body = await readJson(req);
          if (body.workspace !== undefined && body.workspace !== workspace) return json(res, 409, { error: "工作文件夹已切换，请刷新任务列表。" });
          if (activeTurn || scheduleDispatching || pluginMutationBusy || sessions.get(id)?.busy) return json(res, 409, { error: "请等待当前任务或工作区操作完成。" });
          if (body.action === "pin" || body.action === "unpin") {
            await setSessionPinned(workspace, id, body.action === "pin");
            return json(res, 200, { pinned: body.action === "pin" });
          }
          if (body.action === "delete") {
            if (deletedSessions.has(id)) return json(res, 200, { deleted: true });
            if (teamOwner === id || getRunningAsyncAgents().length) return json(res, 409, { error: "请先等待后台 Agent 或团队结束，再删除聊天记录。" });
            pluginMutationBusy = true;
            try {
              const active = sessions.get(id);
              await deleteStoredSession(workspace, id, Boolean(active && !active.temporary));
              deletedSessions.add(id);
              clearPendingNotifications({ sessionId: id });
              sessions.delete(id);
              if (active) {
                active.nextPrompt?.request?.controller.abort();
                publish(active, { type: "session_deleted" });
                for (const client of active.clients) client.end();
              }
              return json(res, 200, { deleted: true });
            } finally { pluginMutationBusy = false; }
          }
          return json(res, 400, { error: "Unknown memory action" });
        }
      }
      if (req.method === "GET" && (route === "/api/library/file" || route === "/api/library/download")) {
        const relativePath = url.searchParams.get("path") ?? "";
        const document = await resolveWorkspaceDocument(workspace, relativePath);
        if (route === "/api/library/file") {
          if (!document.previewable) return json(res, 415, { error: "This document cannot be previewed as text" });
          return json(res, 200, { path: relativePath, content: await readFile(document.filePath, "utf8") });
        }
        if (document.size > 50 * 1024 * 1024) return json(res, 413, { error: "Document exceeds the 50 MB download limit" });
        const filename = path.basename(document.filePath);
        res.writeHead(200, {
          "content-type": document.mime,
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
          "content-security-policy": "default-src 'none'",
          "x-content-type-options": "nosniff", "cache-control": "no-store",
        });
        return res.end(await readFile(document.filePath));
      }
      if (req.method === "POST" && route === "/api/workspaces/select") {
        const body = await readJson(req);
        const target = await resolveWorkingFolder(typeof body.path === "string" ? body.path : "");
        if (target !== workspace) return json(res, 409, { error: "请通过项目列表打开工作文件夹。", code: "workspace_bound" });
        return json(res, 200, { workspace });
      }
      if (req.method === "GET" && route === "/api/bootstrap") {
        let stored: Awaited<ReturnType<typeof listProjectSessions>>;
        let storageUnavailable = false;
        try { stored = (await listProjectSessions(workspace)).filter((item) => !deletedSessions.has(item.sessionId)); }
        catch (error) {
          if (!isSessionStorageError(error)) throw error;
          stored = [];
          storageUnavailable = true;
        }
        const activeOnly = [...sessions.values()].filter((item) => !item.temporary && !stored.some((row) => row.sessionId === item.id));
        return json(res, 200, {
          version: VERSION, build: webBuild(webRoot), workspace, model, defaultMode: permissions.mode, activeTurn, storageUnavailable,
          sessions: [...activeOnly.map((item) => ({ sessionId: item.id, firstPrompt: "", updatedAt: new Date().toISOString(), model: item.model })), ...stored],
        });
      }
      if (req.method === "GET" && route === "/api/plugins") {
        const view = await buildPluginView(workspace);
        const records = (await readInstalledPlugins()).plugins;
        return json(res, 200, {
          ...view,
          installed: view.installed.map((item) => ({
            ...item,
            installationScopes: (records[item.pluginId]?.installations ?? [{ scope: "user" }])
              .filter((entry) => entry.scope === "user" || entry.projectPath === workspace)
              .map((entry) => entry.scope),
          })),
        });
      }
      if (req.method === "GET" && route === "/api/apps") return json(res, 200, await webAppsView(workspace));
      if (req.method === "POST" && route === "/api/apps/qgis/test") {
        if (Object.keys(await readJson(req)).length) throw new Error("QGIS 连接测试无需参数。");
        const app = (await webAppsView(workspace)).apps.find(item => item.id === "qgis");
        const entry = app?.state === "connected" && app.serverName ? getMcpRegistryEntry(app.serverName) : undefined;
        if (entry?.connection.type !== "connected" || !entry.tools.some(tool => tool.name === "mcp__app-qgis__get_qgis_info" && tool.isEnabled())) {
          return json(res, 409, { error: "请先添加并连接 QGIS MCP。" });
        }
        return json(res, 200, await runQgisWebTest(entry.connection));
      }
      if (req.method === "POST" && route === "/api/apps/ssh-node/test") {
        if (activeTurn || scheduleDispatching || pluginMutationBusy || getActiveTeam() || getRunningAsyncAgents().length) return json(res, 409, { error: "请先等待当前任务、后台 Agent 或团队结束，再测试 SSH Node。" });
        pluginMutationBusy = true;
        try {
          if (Object.keys(await readJson(req)).length) throw new Error("SSH Node 状态查询无需参数。");
          const app = (await webAppsView(workspace)).apps.find(item => item.id === "ssh-node");
          const entry = app?.state === "connected" && app.serverName ? getMcpRegistryEntry(app.serverName) : undefined;
          if (entry?.connection.type !== "connected") throw new Error("请先安装并连接 SSH Node MCP。");
          return json(res, 200, await runSshNodeWebTest(workspace, entry.tools));
        } finally { pluginMutationBusy = false; }
      }
      if (req.method === "POST" && route === "/api/apps/sketchup/test") {
        if (activeTurn || scheduleDispatching || pluginMutationBusy || getActiveTeam() || getRunningAsyncAgents().length) return json(res, 409, { error: "请先等待当前任务、后台 Agent 或团队结束，再测试 SketchUp。" });
        pluginMutationBusy = true;
        try {
          const body = await readJson(req);
          if (Object.keys(body).length) throw new Error("SketchUp 连接测试不接受 Ruby、脚本或模型修改参数。");
          const app = (await webAppsView(workspace)).apps.find((item) => item.id === "sketchup");
          if (!app?.installed || app.state !== "connected") throw new Error("请先安装并连接 SketchUp MCP；配置变更或断开后需要重新连接。");
          const entry = getMcpRegistryEntry(app.serverName!);
          if (!entry || entry.connection.type !== "connected") throw new Error("SketchUp MCP 尚未连接。");
          return json(res, 200, await runSketchupWebTest(workspace, entry.tools));
        } finally { pluginMutationBusy = false; }
      }
      if (req.method === "POST" && route === "/api/apps/comfyui/test") {
        if (activeTurn || scheduleDispatching || pluginMutationBusy || getActiveTeam() || getRunningAsyncAgents().length) return json(res, 409, { error: "请先等待当前任务、后台 Agent 或团队结束，再测试 ComfyUI。" });
        pluginMutationBusy = true;
        try {
          const body = await readJson(req);
          if (Object.keys(body).length) throw new Error("ComfyUI 连接测试不接受脚本、工作流或其他参数。");
          const app = (await webAppsView(workspace)).apps.find((item) => item.id === "comfyui");
          if (!app?.installed || app.state !== "connected") throw new Error("请先安装并连接 ComfyUI MCP；配置变更或断开后需要重新连接。");
          const entry = getMcpRegistryEntry(app.serverName!);
          if (!entry || entry.connection.type !== "connected") throw new Error("ComfyUI MCP 尚未连接。");
          return json(res, 200, await runComfyuiWebTest(workspace, entry.tools));
        } finally { pluginMutationBusy = false; }
      }
      if (req.method === "POST" && route === "/api/apps/photoshop/test") {
        if (activeTurn || scheduleDispatching || pluginMutationBusy || getActiveTeam() || getRunningAsyncAgents().length) return json(res, 409, { error: "请先等待当前任务、后台 Agent 或团队结束，再测试 Photoshop。" });
        pluginMutationBusy = true;
        try {
          const body = await readJson(req);
          if (body.mode !== "connection" && body.mode !== "sample") throw new Error("请选择连接测试或样例导出测试。");
          const app = (await webAppsView(workspace)).apps.find((item) => item.id === "photoshop");
          if (!app?.installed || app.state !== "connected") throw new Error("请先安装并连接 Photoshop MCP；配置变更或断开后需要重新连接。");
          const entry = getMcpRegistryEntry(app.serverName!);
          if (!entry || entry.connection.type !== "connected") throw new Error("Photoshop MCP 尚未连接。");
          return json(res, 200, await runPhotoshopWebTest(workspace, body.mode, entry.tools));
        } finally { pluginMutationBusy = false; }
      }
      if (req.method === "POST" && route === "/api/apps/action") {
        if (activeTurn || scheduleDispatching || pluginMutationBusy || getActiveTeam() || getRunningAsyncAgents().length) return json(res, 409, { error: "请先等待当前任务、后台 Agent 或团队结束，再修改应用连接。" });
        pluginMutationBusy = true;
        try {
          const result = await changeWebApp(workspace, await readJson(req), async (name, oldConfig) => {
            const entry = getMcpRegistryEntry(name);
            deleteMcpRegistryEntry(name);
            refreshGlobalToolRegistry();
            await clearServerCache(name, entry?.connection.config ?? { ...oldConfig, scope: "user" });
            configuredMcpNames.delete(name);
            if (oldConfig.type === "http" && oldConfig.oauth?.provider === "google") {
              const host = new URL(oldConfig.url).hostname;
              const others = Object.values((await loadMcpConfigs(workspace)).servers);
              if (!others.some((item) => item.type === "http" && item.oauth?.provider === "google" && new URL(item.url).hostname === host)) {
                await new GoogleWorkspaceOAuthProvider(host, oldConfig.oauth).invalidateCredentials("tokens");
              }
            }
          });
          if (!result.removed) {
            const config = (await loadMcpConfigs(workspace)).servers[result.serverName];
            if (config) {
              await saveMcpServerState(result.serverName, "open");
              configuredMcpNames.add(result.serverName);
              void startMcpServer(result.serverName, config).catch(() => {});
            }
          }
          return json(res, 200, await webAppsView(workspace));
        } finally { pluginMutationBusy = false; }
      }
      if (req.method === "GET" && route === "/api/skills") {
        return json(res, 200, {
          globallyEnabled: isAgentSkillsEnabled(),
          skills: getAllSkills().map((skill) => ({
            name: skill.name, description: skill.description, source: skill.source,
            enabled: isSkillEnabled(skill.name),
            ...(skill.pluginId ? { pluginId: skill.pluginId } : {}),
          })).sort((a, b) => a.name.localeCompare(b.name)),
        });
      }
      if (req.method === "POST" && route === "/api/skills/global") {
        if (activeTurn || pluginMutationBusy) return json(res, 409, { error: "Wait for the active task or configuration operation" });
        pluginMutationBusy = true;
        try {
          const body = await readJson(req);
          if (typeof body.enabled !== "boolean") throw new Error("Invalid skills state.");
          await setAgentSkillsEnabled(body.enabled);
          return json(res, 200, { enabled: isAgentSkillsEnabled() });
        } finally { pluginMutationBusy = false; }
      }
      if (req.method === "POST" && route === "/api/skills/state") {
        if (activeTurn || pluginMutationBusy) return json(res, 409, { error: "Wait for the active task or configuration operation" });
        pluginMutationBusy = true;
        try {
          const body = await readJson(req);
          if (typeof body.name !== "string" || !getAllSkills().some((s) => s.name === body.name)) throw new Error("Skill not found.");
          if (body.state !== "open" && body.state !== "close") throw new Error("Invalid skill state.");
          await setSkillState(body.name, body.state);
          return json(res, 200, { name: body.name, enabled: isSkillEnabled(body.name) });
        } finally { pluginMutationBusy = false; }
      }
      if (req.method === "POST" && route === "/api/skills/import") {
        if (activeTurn || pluginMutationBusy) return json(res, 409, { error: "Wait for the active task or integration operation" });
        const body = await readJson(req);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        const content = typeof body.content === "string" ? body.content : "";
        const scope = body.scope;
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name) || name.endsWith(".") || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) return json(res, 400, { error: "Skill name must be a safe folder name of 1–64 characters" });
        if (scope !== "user" && scope !== "project") return json(res, 400, { error: "Choose user or project scope" });
        if (!content.trim() || Buffer.byteLength(content, "utf8") > 60 * 1024 || content.includes("\0")) return json(res, 400, { error: "SKILL.md must be nonempty UTF-8 text up to 60 KB" });
        const parsed = splitFrontmatter(content);
        if (parsed.parseError) return json(res, 400, { error: `Invalid SKILL.md frontmatter: ${parsed.parseError}` });
        const frontmatter = normalizeFrontmatter(parsed.raw, parsed.body);
        if (!parsed.body.trim()) return json(res, 400, { error: "SKILL.md needs instructions after its frontmatter" });
        if (frontmatter.name && frontmatter.name !== name) return json(res, 400, { error: "Skill name must match the SKILL.md frontmatter name" });
        pluginMutationBusy = true;
        try {
          const parent = scope === "user" ? getUserSkillsDir() : getProjectSkillsDir(workspace);
          await mkdir(parent, { recursive: true });
          const directory = path.join(parent, name);
          await mkdir(directory);
          try { await writeFile(path.join(directory, "SKILL.md"), content, { encoding: "utf8", flag: "wx" }); }
          catch (error) { await import("node:fs/promises").then((fs) => fs.rmdir(directory)).catch(() => {}); throw error; }
          await refreshActivePlugins(workspace, { applyMcp: false });
          return json(res, 201, { name, scope });
        } finally { pluginMutationBusy = false; }
      }
      if (req.method === "GET" && route === "/api/agents") {
        return json(res, 200, { agents: getAllAgents().map((agent) => ({
          name: agent.agentType, description: agent.whenToUse, source: agent.source,
          enabled: isAgentEnabled(agent.agentType),
          editable: agent.source === "user" || agent.source === "project",
          ...((agent.source === "user" || agent.source === "project") ? { prompt: agent.getSystemPrompt() } : {}),
          ...(agent.pluginId ? { pluginId: agent.pluginId } : {}),
          ...(agent.tools ? { tools: agent.tools } : {}),
          ...(agent.model ? { model: agent.model } : {}),
        })).sort((a, b) => a.name.localeCompare(b.name)) });
      }
      if (req.method === "POST" && route === "/api/agents/state") {
        if (activeTurn || pluginMutationBusy) return json(res, 409, { error: "Wait for the active task or integration operation" });
        const body = await readJson(req);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!getAllAgents().some((agent) => agent.agentType === name)) return json(res, 404, { error: "Agent not found" });
        if (body.state !== "open" && body.state !== "close") return json(res, 400, { error: "State must be open or close" });
        await setAgentState(name, body.state);
        return json(res, 200, { name, enabled: isAgentEnabled(name) });
      }
      if (req.method === "GET" && route === "/api/mcp") return json(res, 200, await mcpView());
      if (req.method === "POST" && route === "/api/integrations/sync") {
        if (activeTurn || pluginMutationBusy) return json(res, 409, { error: "Wait for the active task or integration operation" });
        pluginMutationBusy = true;
        try {
          await syncIntegrations();
          return json(res, 200, { ok: true });
        } finally { pluginMutationBusy = false; }
      }
      if (req.method === "POST" && route === "/api/mcp/action") {
        if (activeTurn || pluginMutationBusy) return json(res, 409, { error: "Wait for the active task or integration operation" });
        const body = await readJson(req);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        const op = body.op;
        const entry = getMcpRegistryEntry(name);
        if (!name || !entry) return json(res, 404, { error: "MCP server is not configured or approved" });
        if (op !== "open" && op !== "close" && op !== "reconnect" && op !== "auth") {
          return json(res, 400, { error: "Unknown MCP action" });
        }
        if (op === "auth" && !(entry.connection.config.type === "http" && entry.connection.config.oauth)) {
          return json(res, 400, { error: "Browser authorization is not configured for this server" });
        }
        if ((op === "auth" || op === "reconnect") && !isMcpServerEnabled(name, entry.connection.config)) {
          return json(res, 409, { error: "Open this MCP server first" });
        }
        pluginMutationBusy = true;
        try {
          if (op === "open" || op === "close") await setMcpServerOpen(name, op === "open");
          else requestMcpReconnect(name, op === "auth");
          return json(res, 200, await mcpView());
        } finally { pluginMutationBusy = false; }
      }
      if (req.method === "POST" && route === "/api/plugins/preview") {
        if (activeTurn || pluginMutationBusy) return json(res, 409, { error: "Wait for the active task or plugin operation" });
        const body = await readJson(req);
        const pluginId = typeof body.pluginId === "string" ? body.pluginId.trim() : "";
        if (!pluginId || pluginId.length > 200 || !pluginId.includes("@")) return json(res, 400, { error: "Invalid plugin id" });
        const preview = await inspectPlugin(pluginId);
        if (preview.errors.length) return json(res, 400, { error: preview.errors.join("; ") });
        for (const [key, value] of pluginPreviews) if (value.expires < Date.now()) pluginPreviews.delete(key);
        const token = randomUUID();
        pluginPreviews.set(token, { pluginId: preview.pluginId, fingerprint: preview.fingerprint, expires: Date.now() + 5 * 60_000 });
        return json(res, 200, { preview, token });
      }
      if (req.method === "POST" && route === "/api/plugins/action") {
        if (activeTurn || pluginMutationBusy) return json(res, 409, { error: "Wait for the active task or plugin operation" });
        const body = await readJson(req);
        const op = body.op;
        const pluginId = typeof body.pluginId === "string" ? body.pluginId.trim() : "";
        const scope = body.scope === undefined ? "user" : body.scope;
        if (scope !== "user" && scope !== "project" && scope !== "local") return json(res, 400, { error: "Invalid plugin scope" });
        const pluginScope = scope as PluginScope;
        const requiresPlugin = ["install", "update", "enable", "disable", "uninstall"].includes(String(op));
        if (requiresPlugin && (!pluginId || pluginId.length > 200 || !pluginId.includes("@"))) return json(res, 400, { error: "Invalid plugin id" });
        if (activeTurn || pluginMutationBusy) return json(res, 409, { error: "Wait for the active task or plugin operation" });
        pluginMutationBusy = true;
        try {
          if (op === "install" || op === "update") {
            const token = typeof body.token === "string" ? body.token : "";
            const preview = pluginPreviews.get(token);
            pluginPreviews.delete(token);
            if (!preview || preview.pluginId !== pluginId || preview.expires < Date.now()) {
              return json(res, 409, { error: "Review this plugin again before installing" });
            }
            const options = { allowExecutableComponents: true, expectedFingerprint: preview.fingerprint };
            if (op === "install") await installPlugin(pluginId, pluginScope, workspace, options);
            else await updatePlugin(pluginId, pluginScope, workspace, options);
          } else if (op === "enable" || op === "disable" || op === "uninstall") {
            const installed = (await readInstalledPlugins()).plugins[pluginId];
            if (!installed) return json(res, 404, { error: "Plugin is not installed" });
            if (op === "uninstall") {
              const owned = installed.installations ? installed.installations.some((entry) =>
                entry.scope === pluginScope && (pluginScope === "user" ||
                  (entry.projectPath !== undefined && path.resolve(entry.projectPath) === workspace))) : pluginScope === "user";
              if (!owned) return json(res, 404, { error: "Plugin is not installed in this scope" });
              await uninstallPlugin(pluginId, { scope: pluginScope, cwd: workspace, keepData: true });
            }
            else await setPluginEnabled(workspace, pluginId, op === "enable", pluginScope);
          } else if (op === "marketplace-add") {
            const source = typeof body.source === "string" ? body.source.trim() : "";
            if (!source || source.length > 2048) return json(res, 400, { error: "Invalid marketplace source" });
            let marketplaceSource: MarketplaceSource;
            if (/^https:\/\//i.test(source) || /^git@/.test(source)) marketplaceSource = { kind: "git", url: source };
            else if (/^[a-z]+:\/\//i.test(source)) return json(res, 400, { error: "Use an HTTPS Git URL or a local path" });
            else marketplaceSource = { kind: "local", path: path.resolve(workspace, source) };
            await addMarketplace(marketplaceSource);
          } else if (op === "marketplace-update" || op === "marketplace-remove") {
            const name = typeof body.name === "string" ? body.name.trim() : "";
            if (!name || !(await listMarketplaces()).some((entry) => entry.name === name)) return json(res, 404, { error: "Marketplace not found" });
            if (op === "marketplace-update") await updateMarketplace(name);
            else await removeMarketplace(name);
          } else if (op !== "reload") {
            return json(res, 400, { error: "Unknown plugin action" });
          }
          await refreshActivePlugins(workspace);
          return json(res, 200, await buildPluginView(workspace));
        } finally { pluginMutationBusy = false; }
      }
      if (req.method === "POST" && route === "/api/sessions") {
        if (pluginMutationBusy) return json(res, 409, { error: "工作区或配置正在切换，请稍后再创建对话。" });
        const body = await readJson(req);
        const mode = body.mode;
        if (mode !== undefined && !isWebPermissionMode(mode)) return json(res, 400, { error: "Invalid mode" });
        const requestedModel = body.model;
        if (body.temporary !== undefined && typeof body.temporary !== "boolean") return json(res, 400, { error: "temporary must be a boolean" });
        if (requestedModel !== undefined && (typeof requestedModel !== "string" || !(await validateWebModel(requestedModel)))) {
          return json(res, 400, { error: "Model profile is not configured or available" });
        }
        if (body.team !== undefined && typeof body.team !== "string") throw new Error("Invalid team selection.");
        const session = await createSession(mode, requestedModel as string | undefined, body.temporary === true, false, typeof body.team === "string" ? body.team : "off");
        return json(res, 201, { sessionId: session.id, model: session.engine.getState().model, temporary: session.temporary, team: session.team, snapshot: sessionSnapshot(session) });
      }

      const modelFileMatch = /^\/api\/sessions\/([0-9a-f-]{36})\/model-files\/([0-9a-f-]{36})\/open$/.exec(route);
      if (modelFileMatch && req.method === "POST") {
        await openSession(modelFileMatch[1]!);
        if (activeTurn || getRunningAsyncAgents().length) return json(res, 409, { error: "请等待当前建模任务完成后再打开模型，以免切换正在操作的文档。" });
        await modelFiles.open(modelFileMatch[1]!, modelFileMatch[2]!);
        return json(res, 200, { opened: true });
      }
      const match = /^\/api\/sessions\/([0-9a-f-]{36})(?:\/(events|messages|interrupt|respond|model|mode|browser|team|next-prompt))?$/.exec(route);
      if (match) {
        const session = await openSession(match[1]!);
        const action = match[2];
        if (req.method === "GET" && !action) {
          return json(res, 200, sessionSnapshot(session));
        }
        if (req.method === "POST" && action === "next-prompt") {
          const { turnId } = await readJson(req, 1024);
          if (typeof turnId !== "string" || !/^[a-f0-9-]{36}$/u.test(turnId)) {
            return json(res, 400, { error: "无效的对话轮次。" });
          }
          if (session.execution?.id === turnId && session.execution.completedAt) await session.turnSettled;
          const turn = session.nextPrompt;
          const eligible = () => sessions.get(session.id) === session && session.nextPrompt === turn &&
            !activeTurn && !session.busy && !shuttingDown && terminalState(session).nextPromptTurnId === turnId;
          if (!turn || !eligible() || turn.model !== session.engine.getState().model || res.destroyed) {
            if (!res.destroyed) return json(res, 200, { suggestion: null });
            return;
          }
          if (!turn.request) {
            const controller = new AbortController();
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
            turn.request = { controller, result: generateNextPrompt(turn.model, turn.context, signal) };
          }
          const suggestion = await turn.request.result;
          if (res.destroyed) return;
          await requirePlatformScope();
          if (session.energyProposalHistory) await requireEnergyProposalHistoryAccess();
          return json(res, 200, { suggestion: eligible() && session.engine.getState().model === turn.model ? suggestion : null });
        }
        if (req.method === "GET" && action === "events") {
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform",
            connection: "keep-alive", "x-accel-buffering": "no",
          });
          res.write(": connected\n\n");
          const lastId = Number(req.headers["last-event-id"] ?? url.searchParams.get("lastEventId") ?? 0);
          const earliest = session.events[0]?.id ?? session.nextEventId;
          const replayUnavailable = !Number.isSafeInteger(lastId) || lastId < 0 || lastId < earliest - 1 || lastId >= session.nextEventId;
          if (replayUnavailable) {
            // Partial replay cannot restore lost assistant text or an approval
            // prompt. Ask the client to fetch the authoritative session once.
            res.write(`data: ${JSON.stringify({ type: "session_snapshot_required" })}\n\n`);
          } else {
            for (const item of session.events) {
              if (item.id > lastId) res.write(`id: ${item.id}\ndata: ${JSON.stringify(item.data)}\n\n`);
            }
          }
          // A reconnect may outlive the bounded event buffer. Snapshot after replay so old starts cannot reset its clock.
          const serverTime = new Date().toISOString();
          res.write(`data: ${JSON.stringify({ type: "execution_state", timestamp: serverTime, serverTime,
            ...terminalState(session), ...(session.execution ? { turnId: session.execution.id } : {}), execution: session.execution ?? null })}\n\n`);
          session.clients.add(res);
          const heartbeat = setInterval(() => { if (!res.destroyed) res.write(": heartbeat\n\n"); }, 15000);
          req.on("close", () => { clearInterval(heartbeat); session.clients.delete(res); });
          return;
        }
        if (req.method === "POST" && action === "messages") {
          const body = await readJson(req);
          if (session.energyScope) await energyTasks.use(session.energyScope.taskId, false, async () => undefined);
          if (sessions.get(session.id) !== session) return json(res, 404, { error: "聊天记录已删除或工作文件夹已切换。" });
          if ("resumeTurnId" in body && (typeof body.resumeTurnId !== "string" || body.resumeTurnId !== terminalState(session).resumableTurnId)) {
            return json(res, 409, { code: "STALE_RESUME", error: "任务状态已更新，正在重新载入执行记录。" });
          }
          const input = typeof body.text === "string" ? body.text.trim() : "";
          if (!input || input.length > 50000) return json(res, 400, { error: "Message must be 1–50000 characters" });
          if (/^\/(resume|clear)\b/i.test(input)) return json(res, 400, { error: "Use the task list or New task button to switch conversations" });
          if (body.steering !== undefined && typeof body.steering !== "boolean") return json(res, 400, { error: "Invalid steering flag" });
          const restored = body.restoredSteering;
          if (restored !== undefined && (!Array.isArray(restored) || restored.some(prompt => typeof prompt !== "string"))) {
            return json(res, 400, { error: "Invalid draft list" });
          }
          const token = body.cadcraftChannel;
          if (token !== undefined && (typeof token !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(token))) {
            return json(res, 400, { error: "无效的 CAD 画布连接。" });
          }
          const steering = body.steering === true && !token && !body.resumeTurnId;
          if (steering && activeTurn === session.id && !session.liveTurn?.accepting) await session.turnSettled;
          if (sessions.get(session.id) !== session) return json(res, 404, { error: "聊天记录已删除或工作文件夹已切换。" });
          const live = steering && activeTurn === session.id && session.liveTurn?.accepting ? session.liveTurn : null;
          if (!live && (activeTurn || scheduleDispatching || session.busy || pluginMutationBusy || (teamOwner && teamOwner !== session.id))) {
            return json(res, 409, taskConflict(session));
          }
          let rainfallOffer: ProjectRainfallOffer | undefined;
          let weatherOffer: ProjectWeatherOffer | undefined;
          if (body.energySurveyFiles !== undefined) {
            if (!session.energyScope || session.energyScope.projectMode || live || body.steering || body.resumeTurnId) {
              throw new EnergyError("请在合同能源任务的下一条新消息中发送调研附件。", 409);
            }
            if (getActiveTeam() || getRunningAsyncAgents().length) throw new EnergyError("请等待当前任务完成后再上传调研资料。", 409, "ENERGY_BUSY");
            const controller = new AbortController();
            res.once("close", () => controller.abort());
            const timeout = AbortSignal.timeout(ENERGY_IMPORT_REQUEST_TIMEOUT_MS);
            const signal = AbortSignal.any([controller.signal, timeout]);
            energyTurn = activeTurn = session.id;
            try {
              await importEnergyAttachments(session.energyScope, body.energySurveyFiles, effectiveModelHandle(session.model), signal);
              rainfallOffer = await energyTasks.use(session.energyScope.taskId, false, workbench => workbench.projectRainfallOffer(signal))
                .then(offer => offer ?? undefined, error => {
                  if (!signal.aborted) publish(session, { type: "notice", tone: "error", message: error instanceof Error
                    ? error.message : "暂时无法检查降水数据库。" });
                  return undefined;
                });
              weatherOffer = await energyTasks.use(session.energyScope.taskId, false, async workbench => {
                const lookup = await workbench.projectWeather.lookup({}, signal);
                return lookup.status === "missing" ? lookup.offer : undefined;
              }).catch(error => {
                if (!signal.aborted) publish(session, { type: "notice", tone: "error", message: error instanceof Error
                  ? error.message : "暂时无法检查气象数据库。" });
                return undefined;
              });
            } catch (error) {
              if (timeout.aborted && !controller.signal.aborted) throw new EnergyError("读取调研资料超时，请分批上传后重试。", 504, "ENERGY_IMPORT_TIMEOUT");
              throw error;
            } finally {
              energyTurn = activeTurn = null;
            }
          }
          const queued = live?.enqueue(input);
          if (live && !queued) return json(res, 429, { error: "追加消息暂时已满，请等待当前消息处理后重试。" });
          const consumedIds: string[] = [];
          for (const text of restored ?? []) {
            const index = session.draftSteering.findIndex(prompt => prompt.text === text);
            if (index >= 0) consumedIds.push(session.draftSteering.splice(index, 1)[0]!.id);
          }
          if (consumedIds.length) publish(session, { type: "steering_drafts", prompts: session.draftSteering.map(prompt => prompt.text) });
          if (queued) {
            await persistTranscript(session, { type: "steering_queue", timestamp: new Date().toISOString(), prompt: queued });
            if (consumedIds.length) await persistTranscript(session, { type: "steering_consumed", timestamp: new Date().toISOString(), ids: consumedIds });
            return json(res, 202, { accepted: true, steering: true });
          }
          // Reserve the process-wide file-history store before returning 202.
          activeTurn = session.id;
          void runTurn(session, input, 0, token ? { token, accountId: account.user.id } : undefined, rainfallOffer, weatherOffer);
          if (consumedIds.length) await persistTranscript(session, { type: "steering_consumed", timestamp: new Date().toISOString(), ids: consumedIds });
          return json(res, 202, { accepted: true });
        }
        if (req.method === "POST" && action === "browser") {
          const body = await readJson(req);
          const plan = prepareBrowserSearchInput({ action: "open_url", url: body.url });
          session.browserUrl = plan.canonicalUrl;
          publish(session, { type: "browser_open", url: plan.canonicalUrl, source: "user" });
          return json(res, 200, { url: plan.canonicalUrl });
        }
        if (req.method === "DELETE" && action === "browser") {
          session.browserUrl = undefined;
          publish(session, { type: "browser_close" });
          return json(res, 200, { closed: true });
        }
        if (req.method === "POST" && action === "team") {
          if (activeTurn || session.busy || pluginMutationBusy || getActiveTeam()) return json(res, 409, { error: "Finish the current task and team before changing the team selection" });
          const body = await readJson(req);
          if (typeof body.team !== "string") throw new Error("Invalid team selection.");
          await sessionTeamInstructions(body.team);
          if (!session.temporary) await saveSessionTeam(workspace, session.id, body.team);
          session.team = body.team;
          publish(session, { type: "team", team: session.team });
          return json(res, 200, { team: session.team });
        }
        if (req.method === "POST" && action === "model") {
          const body = await readJson(req);
          const selected = body.model;
          if (typeof selected !== "string" || !(await validateWebModel(selected))) {
            return json(res, 400, { error: "Model profile is not configured or available" });
          }
          if (sessions.get(session.id) !== session) return json(res, 404, { error: "聊天记录已删除或工作文件夹已切换。" });
          const previous = session.engine.getState();
          if (localModelRuntime()?.main && selected !== envMain && selected !== envDeepSeek && !isLocalGatewayModel(selected) && !isLocalGatewayModel(previous.model)) {
            return json(res, 200, { model: previous.model, source: previous.modelSource, appliesOnNextRequest: false });
          }
          const live = session.liveTurn?.accepting ? session.liveTurn : undefined;
          session.engine.selectSessionModel(selected, Boolean(live));
          session.model = selected;
          const next = session.engine.getState();
          const appliesOnNextRequest = Boolean(live && next.model !== previous.model);
          const result = { model: next.model, source: next.modelSource, appliesOnNextRequest };
          if (appliesOnNextRequest) live?.changed();
          publish(session, { type: "model", ...result });
          await persistTranscript(session, { type: "model_change", timestamp: new Date().toISOString(), model: selected });
          return json(res, 200, result);
        }
        if (req.method === "POST" && action === "mode") {
          const body = await readJson(req);
          if (sessions.get(session.id) !== session) return json(res, 404, { error: "聊天记录已删除或工作文件夹已切换。" });
          if (!isWebPermissionMode(body.mode)) return json(res, 400, { error: "Invalid permission mode" });
          session.engine.selectSessionPermissionMode(body.mode);
          return json(res, 200, { mode: body.mode });
        }
        if (req.method === "POST" && action === "interrupt") {
          const live = session.liveTurn?.accepting ? session.liveTurn : undefined;
          session.liveTurn?.stop();
          session.approvalRevision++;
          for (const pending of session.interactions.splice(0)) {
            if (pending.kind === "permission") pending.resolve("deny");
            else pending.resolve(null);
          }
          const interrupted = session.engine.interrupt() || Boolean(live);
          return json(res, 200, { interrupted });
        }
        if (req.method === "POST" && action === "respond") {
          const body = await readJson(req);
          const pending = session.interactions[0];
          if (!pending || body.id !== pending.id) {
            const expired = terminalState(session).lastTurnReason === "approval_expired";
            return json(res, 409, { code: expired ? "APPROVAL_EXPIRED" : "STALE_INTERACTION", error: expired
              ? "Web 服务已重启，上次工具审批已失效。请在原对话继续任务。"
              : "这条请求已失效或已处理，正在重新读取任务状态。" });
          }
          if (pending.kind === "permission") {
            if (body.decision !== "allow_once" && body.decision !== "deny") return json(res, 400, { error: "Invalid decision" });
            pending.resolve(body.decision);
          } else {
            const answers = body.answers;
            if (answers !== null && (!answers || typeof answers !== "object" || Array.isArray(answers))) return json(res, 400, { error: "Invalid answers" });
            if (answers !== null && pending.payload.energyMeasureDiagnosis) {
              const value = (answers as Record<string,unknown>).measureChoice;
              try {
                if (typeof value!=="string" || Object.keys(answers).length!==1) throw new Error();
                checkDiagnosisSelection(pending.payload.energyMeasureDiagnosis,JSON.parse(value));
              } catch { return json(res,400,{error:"诊断选择无效，请重新勾选可用措施。"}); }
            }
            if (answers !== null && pending.payload.energySurveyCompletion) {
              const selection = (answers as Record<string, unknown>).energySurveySelection;
              if (typeof selection !== "string" || Object.keys(answers).length !== 1) return json(res, 400, { error: "请选择补全项。" });
              try { selectedRows(pending.payload.energySurveyCompletion, selection); }
              catch (error) { return json(res, 400, { error: error instanceof EnergyError ? error.message : "补全选项无效。" }); }
            }
            if (answers !== null && pending.payload.energySurveyReview) {
              const entries = Object.entries(answers as Record<string, unknown>);
              const [key, value] = entries[0] ?? [];
              if (entries.length !== 1 || key !== "energySurveyReviewer" || typeof value !== "string"
                || !value.trim() || value.trim().length > 80 || /[\u0000-\u001f\u007f]/u.test(value)) {
                return json(res, 400, { error: "请输入有效的签认人姓名。" });
              }
            }
            pending.resolve(answers === null ? null : { answers: answers as UserQuestionResponse["answers"] });
          }
          session.interactions.shift();
          publish(session, { type: "interaction_resolved", id: pending.id });
          publishNextInteraction(session);
          return json(res, 200, { ok: true });
        }
      }

      if (req.method === "GET" && route === "/api/changes") {
        try {
          return json(res, 200, { files: await listGitChanges(workspace) });
        } catch { return json(res, 200, { files: [] }); }
      }
      if (req.method === "GET" && route === "/api/diff") {
        const file = url.searchParams.get("file") ?? "";
        const absolute = path.resolve(workspace, file);
        if (!file || !(absolute === workspace || absolute.startsWith(workspace + path.sep))) return json(res, 400, { error: "Invalid path" });
        const change = (await listGitChanges(workspace)).find((item) => item.path === file);
        if (!change) return json(res, 200, { file, diff: "" });
        const paths = change.previousPath ? [change.previousPath, file] : [file];
        const [staged, unstaged] = await Promise.all([
          execFileAsync("git", ["diff", "--cached", "--no-ext-diff", "--", ...paths], { cwd: workspace, maxBuffer: 1024 * 1024 }),
          execFileAsync("git", ["diff", "--no-ext-diff", "--", ...paths], { cwd: workspace, maxBuffer: 1024 * 1024 }),
        ]);
        let diff = [staged.stdout, unstaged.stdout].filter(Boolean).join("\n");
        if (!diff && change.status === "??") {
          const fileInfo = await lstat(absolute).catch(() => null);
          if (fileInfo?.isFile()) {
            if (fileInfo.size > 256 * 1024) diff = "未跟踪文件超过 256 KB，无法在此预览。";
            else {
              const bytes = await readFile(absolute);
              diff = bytes.includes(0) ? "未跟踪的二进制文件，无法在此预览。" : `未跟踪文件：${file}\n\n${bytes.toString("utf-8")}`;
            }
          }
        }
        return json(res, 200, { file, diff });
      }

      if (req.method === "GET" && Object.hasOwn(MIME, route)) {
        const file = route === "/" ? "index.html" : route.slice(1);
        const root = file.startsWith("depthmapx/") ? path.dirname(webRoot) : webRoot;
        const library = ["/gis-ol.js", "/gis-ol.css", "/parking-worker.js"].includes(route) ? path.join(webRoot, "../dist", file) : undefined;
        const bytes = await readFile(library ?? (route === "/charts.js" ? chartsPath : path.join(root, file)));
        const mainPage = route === "/" || route === "/index.html";
        const tileOrigin = mainPage ? " https://tile.openstreetmap.org" : "";
        res.writeHead(200, {
          "content-type": MIME[route], "cache-control": "no-store",
          "content-security-policy": route === "/whiteboard-editor.html" ? WHITEBOARD_EDITOR_CSP : `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:${tileOrigin}; frame-src 'self' https: http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'none'`,
          "x-content-type-options": "nosniff",
          "referrer-policy": mainPage ? "strict-origin-when-cross-origin" : "no-referrer",
          ...(route === AMAP_FRAME_PATH ? AMAP_FRAME_HEADERS : {}),
        });
        return res.end(bytes);
      }
      return json(res, 404, { error: "Not found" });
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof CadcraftError || error instanceof GisPoiError || error instanceof AmapError) return json(res, error.status, { error: error.message });
      if (error instanceof ReportPreflightError) return json(res, error.status, { error: error.message, code: error.code, ...error.validation });
      if (error instanceof EnergyError || error instanceof WhiteboardDesignError || error instanceof DesignImageError) return json(res, error.status, { error: error.message, code: error.code });
      if (error instanceof WhiteboardAIError) return json(res, error.status, { error: error.message, code: error.code });
      if (error instanceof AuditProcessingError) return json(res, error.status, { error: error.message, code: error.code });
      if (error instanceof WhiteboardError) return json(res, error.status, { error: error.message, code: error.code });
      if (error instanceof AccountError) return json(res, error.status || 503, { error: error.message, code: error.code });
      const message = error instanceof Error ? error.message : String(error);
      return json(res, message.includes("Session ") ? 404 : 400, { error: message });
    } finally {
      // Loading a reminder's owner or releasing a configuration lock is also
      // an idle transition; do not make it wait for the fallback poll.
      notificationDispatcher?.request();
    }
  }));

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  process.send?.({ type: "ccagent:worker-ready" });
  notificationDispatcher = createWebNotificationDispatcher({
    sessions: () => sessions.values(), teamOwner: () => teamOwner,
    blocked: () => shuttingDown || Boolean(activeTurn || pluginMutationBusy || scheduleDispatching),
    start: session => { activeTurn = session.id; void runTurn(session, ""); },
  });
  const notificationFallback = setInterval(() => notificationDispatcher?.request(), 1000);
  notificationFallback.unref();
  server.once("close", () => { notificationDispatcher?.dispose(); dataProcessing.dispose(); clearInterval(notificationFallback); });
  if (process.env.CCAGENT_DESKTOP_TOKEN && process.send) {
    let stopping = false;
    const shutdownDesktopService = async () => {
      if (stopping) return;
      stopping = true;
      shuttingDown = true;
      notificationDispatcher?.dispose();
      clearInterval(notificationFallback);
      server.close();
      clearWorkfriendTimers();
      whiteboardAI.dispose();
      whiteboardDesign.dispose();
      for (const session of sessions.values()) {
        session.engine.interrupt();
        for (const client of session.clients) client.end();
      }
      await Promise.allSettled(getActiveMcpConnections().map(connection => connection.cleanup()));
      // Give interrupted turns a short opportunity to finish transcript writes.
      const deadline = Date.now() + 3000;
      while ([...sessions.values()].some(session => session.busy) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      server.closeAllConnections();
      process.exit(0);
    };
    process.on("message", message => { if (message === "ccagent:shutdown") void shutdownDesktopService(); });
    process.once("disconnect", () => { void shutdownDesktopService(); });
    let checkingAccount = false;
    setInterval(() => {
      if (checkingAccount || stopping) return;
      checkingAccount = true;
      void requirePlatformScope(0).catch(() => shutdownDesktopService()).finally(() => { checkingAccount = false; });
    }, 5000).unref();
  }
  if (schedulesReady) {
    setInterval(() => { void dispatchScheduledTask().catch((error) => console.warn(`[ccagent web] Scheduled task: ${String(error)}`)); }, 10_000).unref();
    void dispatchScheduledTask().catch(error => console.warn(`[ccagent web] Scheduled task: ${String(error)}`));
  }
  console.log(`CCAGENT Web: http://127.0.0.1:${port}`);
  // Startup may have queued restored reminders before the subscription existed.
  notificationDispatcher.request();
  console.log(`Workspace: ${workspace}`);
}
