import { createPluginUI } from "./plugins.js";
import { createHomePromotion } from "./promotion.js";
import { createVoiceUI } from "./voice.js";
import { createBrowserPanel } from "./browser-panel.js";
import { createLibraryUI } from "./library.js";
import { createMemoryUI } from "./memory.js";
import { createSchedulesUI } from "./schedules.js";
import { createCustomizationUI } from "./customization.js";
import { createWorkspacePicker } from "./workspace-picker.js";
import { createWorkspaceFiles } from "./workspace-files.js";
import { appendUserMessageContent, createComposerTools } from "./composer-tools.js";
import { createVisualizationUI } from "./visualization.js";
import { createCloudTVUI } from "./cloudtv.js";
import { createEnergyUI, isEnergyTaskLinkId } from "./energy.js";
import { attachCardRecommendations } from "./energy-learning.js";
import { createEnergySurveyReviewCard, createEnergySurveyCompletionCard } from "./energy-survey-review-card.js";
import { createDiagnosisCard } from "./energy-measures.js";
import { createEnergyRainwaterCard } from "./energy-rainwater.js";
import { createEnergyWaterSavingCard } from "./energy-water-saving.js";
import { createEnergyLightingOptimizationCard } from "./energy-lighting-optimization.js";
import { createEnergyMonitoringPlatformCard } from "./energy-monitoring-platform.js";
import { createEnergySolarPvCard } from "./energy-solar-pv.js";
import { createEnergyTransformerEfficiencyCard } from "./energy-transformer-efficiency.js";
import { bindSplitPane } from "./split-pane.js";
import { createWhiteboardUI } from "./whiteboard.js";
import { createCadcraftUI } from "./cadcraft.js";
import { createParkingQuestionCard } from "./parking-question-card.js";
import { folderIcon } from "./app-icons.js";

const $ = (id) => document.getElementById(id);
const initialWorkspace = new URLSearchParams(location.search).get("workspace") || "";
const state = { workspace: initialWorkspace, model: "", mode: "default", selectedModel: "", availableModels: [], localMain: false, version: "", sessions: [], changes: [], sessionId: null, temporary: false, source: null, busy: false, pending: null, view: "tasks", composeMode: "work", activity: "changes", streamNode: null, toolNodes: new Map(), toolGroupNode: null, execution: null, executionNode: null, executionTimer: null, serverClockOffset: 0, storageWarningShown: false };
let toastTimer;
let sessionListRequest = 0;
let projectChatsRequest = 0;
let projectChats = [];
const projectExpansion = new Map();
const fullProjectLists = new Set();
let openingSession = null;
let energyThread = null;
let threadHome = null;
let threadNextSibling = null;
let modeChange = null;
let modelChange = null;
let composerSubmission = null;
let eligibleNextPromptTurn = null;
let nextPromptRequest = null;
let loadedSteering = [];
let answeringInteraction = null;
let parkingInteraction = null;
let energySurveyInteraction = null;
let sessionRecoveryTimer = null;
let sessionRecoveryAttempt = 0;
const deletingSessions = new Set();
const STREAM_FLUSH_MS = 30;
const MAX_STREAM_BUFFER_CHARS = 32 * 1024;
let streamTextNode = null;
let streamPendingText = "";
let streamFlushTimer = null;
let composeContext = 0;
let submitRequest = 0;
let taskConflict = null;
let workspaceEpoch = 0;
let gatewayConnecting = false;
let activeGatewayTicket;
const workspaceSessions = new Map();
const workspaceDrafts = new Map();
const threadDrafts = new Map();
const chatEnergyToolCards = new Map();
let latestChatEnergyToolCard = null;
let latestChatEnergyToolSequence = 0;
const energyToolCardTypes = new Map([
  ["water-saving", {
    toolName: "WaterSavingRetrofit", title: "节水改造投资比选", label: "节水改造",
    field: "waterSaving", revisionField: "waterSavingRevision", revisionError: "ENERGY_WATER_SAVING_REVISION",
    render: createEnergyWaterSavingCard, running: "正在求解节水投资组合…",
  }],
  ["rainwater", {
    toolName: "RainwaterReuse", title: "雨水回用测算", label: "雨水回用",
    field: "rainwater", revisionField: "rainwaterRevision", revisionError: "ENERGY_RAINWATER_REVISION",
    render: createEnergyRainwaterCard, running: "正在测算雨水回用量…",
  }],
  ["lighting-optimization", {
    toolName: "LightingOptimization", title: "照明系统优化工具", label: "照明优化",
    field: "lightingOptimization", revisionField: "lightingOptimizationRevision", revisionError: "ENERGY_LIGHTING_OPTIMIZATION_REVISION",
    render: createEnergyLightingOptimizationCard, running: "正在计算照明改造组合…",
  }],
  ["monitoring-platform", {
    toolName: "MonitoringPlatform", title: "能源监测平台系统", label: "监测平台",
    field: "monitoringPlatform", revisionField: "monitoringPlatformRevision", revisionError: "ENERGY_MONITORING_PLATFORM_REVISION",
    render: createEnergyMonitoringPlatformCard, running: "正在测算监测点位和投资…",
  }],
  ["solar-pv", {
    toolName: "DistributedPhotovoltaic", title: "分布式光伏测算", label: "分布式光伏",
    field: "solarPv", revisionField: "solarPvRevision", revisionError: "ENERGY_SOLAR_PV_REVISION",
    render: createEnergySolarPvCard, running: "正在测算光伏装机、发电量和投资…",
  }],
  ["transformer-efficiency", {
    toolName: "TransformerEfficiency", title: "变压器能效提升测算", label: "变压器能效",
    field: "transformerEfficiency", revisionField: "transformerEfficiencyRevision", revisionError: "ENERGY_TRANSFORMER_EFFICIENCY_REVISION",
    render: createEnergyTransformerEfficiencyCard, running: "正在测算变压器损耗、节电量和减碳量…",
  }],
]);
const STALE_WORKSPACE = "工作区已切换，忽略原项目响应";

function projectUrl(values = {}) {
  const params = new URLSearchParams(values);
  if (state.workspace) params.set("workspace", state.workspace);
  return params.size ? `/?${params}` : "/";
}

function gatewayTicketFromHash() {
  return /^#localGateway=([A-Za-z0-9_-]{32})$/.exec(location.hash)?.[1];
}

function toast(message) {
  if (String(message).includes(STALE_WORKSPACE)) return;
  const node = $("toast");
  node.textContent = message;
  node.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add("hidden"), 4500);
}

async function api(route, options = {}) {
  const epoch = workspaceEpoch;
  const requestURL = new URL(route, location.href);
  const queryWorkspace = requestURL.searchParams.get("workspace");
  let bodyWorkspace;
  if (typeof options.body === "string") {
    try { bodyWorkspace = JSON.parse(options.body)?.workspace; } catch { /* Non-JSON requests carry the visible project. */ }
  }
  const workspace = queryWorkspace || (typeof bodyWorkspace === "string" ? bodyWorkspace : "") || state.workspace;
  const response = await fetch(route, {
    ...options,
    headers: { ...(options.body ? { "content-type": "application/json" } : {}), "x-ccagent-web": "1", ...(workspace ? { "x-ccagent-workspace": encodeURIComponent(workspace) } : {}), ...(options.headers || {}) },
  });
  const body = await response.json();
  // A completed request still belongs to the project that initiated it.
  // Closing its view never cancels execution in the background Worker.
  if (epoch !== workspaceEpoch) throw new Error(STALE_WORKSPACE);
  const localAuthenticationFailed = response.status === 401
    && ["unauthorized", "account_changed", "account_scope_required", "origin_changed"].includes(body?.code);
  if (localAuthenticationFailed && !["/api/account/access", "/api/account/setup"].includes(requestURL.pathname)) {
    state.source?.close();
    const ticket = gatewayTicketFromHash() || activeGatewayTicket || new URLSearchParams(location.search).get("localGateway");
    window.location.replace(/^[A-Za-z0-9_-]{32}$/.test(ticket || "") ? `/login?localGateway=${ticket}` : "/login");
  }
  if (!response.ok) {
    const error = new Error(body.error || `HTTP ${response.status}`);
    error.status = response.status;
    error.code = body.code;
    if (response.status === 409) error.conflict = taskConflictDetails(body);
    throw error;
  }
  return body;
}

function taskConflictDetails(body) {
  const reasons = ["waiting_permission", "waiting_question", "task_running", "whiteboard_running", "configuration_busy", "team_active"];
  if (!body || body.code !== "TASK_BUSY" || !reasons.includes(body.reason) || typeof body.canInterrupt !== "boolean"
      || !(body.activeSessionId === null || typeof body.activeSessionId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.activeSessionId))) return null;
  return { reason: body.reason, activeSessionId: body.activeSessionId, canInterrupt: body.canInterrupt && body.activeSessionId !== null && body.reason !== "whiteboard_running" };
}

function clearTaskConflict() {
  const conflict = taskConflict;
  taskConflict = null;
  conflict?.controller?.abort();
  conflict?.node.remove();
}

function showTaskConflict(details) {
  clearTaskConflict();
  const node = document.createElement("div");
  node.id = "task-conflict";
  node.className = "notice-line";
  node.setAttribute("role", "status");
  node.setAttribute("aria-live", "polite");
  const summary = document.createElement("p");
  summary.textContent = ({
    waiting_permission: "后台还有任务等待你的授权。请查看原任务并处理授权，或主动停止原任务后再发送。",
    waiting_question: "后台还有任务等待你的回答。请查看原任务并回答，或主动停止原任务后再发送。",
    task_running: "后台还有任务正在执行。可查看执行进度，或主动停止原任务后再发送。",
    whiteboard_running: "白板正在执行绘图任务。请到白板查看进度，完成后再发送。",
    configuration_busy: "后台正在更新配置。请等待更新完成后重新发送。",
    team_active: "后台还有团队任务正在执行。请查看原任务，完成后再发送。",
  })[details.reason];
  const status = document.createElement("p");
  status.textContent = "当前消息与附件草稿已保留。";
  const actions = document.createElement("div");
  actions.className = "modal-actions";
  const conflict = { node, context: composeContext, sessionId: state.sessionId, controller: null };
  taskConflict = conflict;
  const current = () => taskConflict === conflict && composeContext === conflict.context && state.sessionId === conflict.sessionId && node.isConnected;
  if (details.activeSessionId || details.reason === "whiteboard_running") {
    const link = document.createElement("a");
    link.className = "secondary-button";
    link.textContent = details.reason === "whiteboard_running" ? "查看白板（新窗口）" : "查看占用任务（新窗口）";
    link.href = projectUrl(details.reason === "whiteboard_running" ? { view: "whiteboard" } : { session: details.activeSessionId });
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    actions.append(link);
  }
  if (details.canInterrupt && details.activeSessionId) {
    const stop = document.createElement("button");
    stop.type = "button";
    stop.className = "secondary-button";
    stop.textContent = "停止占用任务";
    stop.addEventListener("click", async () => {
      if (!current() || conflict.controller) return;
      const controller = new AbortController();
      conflict.controller = controller;
      const deadline = setTimeout(() => controller.abort(), 10000);
      stop.disabled = true;
      status.textContent = "正在停止占用任务并确认状态…";
      try {
        await api(`/api/sessions/${details.activeSessionId}/interrupt`, { method: "POST", body: "{}", signal: controller.signal });
        for (let attempt = 0; attempt < 40 && current(); attempt++) {
          controller.signal.throwIfAborted();
          const session = await api(`/api/sessions/${details.activeSessionId}`, { signal: controller.signal });
          if (!current()) return;
          if (session.sessionId !== details.activeSessionId || typeof session.busy !== "boolean") throw new Error("Invalid task state");
          if (!session.busy) {
            status.textContent = "占用任务已停止。草稿已保留，请点击发送重新提交。";
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        if (current()) { status.textContent = "任务仍未停止，请查看原任务状态后重试。"; stop.disabled = false; }
      } catch {
        if (current()) { status.textContent = controller.signal.aborted ? "停止确认超时，请查看原任务状态后重试。" : "暂时无法停止任务，请查看原任务状态后重试。"; stop.disabled = false; }
      } finally {
        clearTimeout(deadline);
        if (conflict.controller === controller) conflict.controller = null;
      }
    });
    actions.append(stop);
  }
  node.append(summary, status, actions);
  $(usesThreadComposer() ? "thread-form" : "home-form").before(node);
}

function shortWorkspace() {
  return state.workspace.split(/[\\/]/).filter(Boolean).pop() || "工作区";
}

function relativeTime(dateString) {
  const time = new Date(dateString).getTime();
  if (!Number.isFinite(time)) return "刚刚";
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
  return new Date(time).toLocaleDateString("zh-CN", { month: "short", day: "numeric" });
}

function taskTitle(session) {
  return session.firstPrompt?.trim().replace(/\s+/g, " ").slice(0, 80) || "新任务";
}

function renderSessions() {
  const list = $("recent-list");
  list.replaceChildren();
  if (!state.workspace) {
    $("task-count").textContent = "";
    const empty = document.createElement("div");
    empty.className = "sidebar-empty";
    empty.textContent = "正在载入项目…";
    list.append(empty);
    return;
  }
  const current = new Map(projectChats.find(project => project.workspace === state.workspace)?.chats.map(chat => [chat.sessionId, chat]));
  for (const chat of state.sessions) {
    if (!chat.cwd || chat.cwd === state.workspace) {
      const previous = current.get(chat.sessionId);
      current.set(chat.sessionId, { ...chat, firstPrompt: chat.firstPrompt || previous?.firstPrompt });
    }
  }
  const recent = [...current.values()].sort((left, right) => (right.updatedAt || "").localeCompare(left.updatedAt || ""));
  const projects = [{ workspace: state.workspace, chats: recent }, ...projectChats.filter(project => project.workspace !== state.workspace)];
  const total = projects.reduce((count, project) => count + project.chats.length, 0);
  $("task-count").textContent = total ? String(total) : "";
  for (const { workspace, chats } of projects) renderProject(list, workspace, chats);
}

function renderProject(list, workspace, chats) {
  const current = workspace === state.workspace;
  const expanded = projectExpansion.get(workspace) ?? current;
  const project = document.createElement("section");
  project.className = "sidebar-project";
  project.dataset.workspace = workspace;
  const header = document.createElement("div");
  header.className = "sidebar-project-header";
  const folder = document.createElement("button");
  folder.type = "button";
  folder.className = "workspace-project";
  folder.title = workspace;
  folder.setAttribute("aria-expanded", String(expanded));
  const name = document.createElement("span");
  name.textContent = workspace.split(/[\\/]/).filter(Boolean).at(-1) || workspace;
  folder.append(folderIcon(expanded), name);
  const open = document.createElement("button");
  open.type = "button";
  open.className = "sidebar-project-open";
  open.title = `打开工作区 ${name.textContent}`;
  open.setAttribute("aria-label", open.title);
  open.hidden = current;
  open.innerHTML = '<svg class="nav-line-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>';
  open.addEventListener("click", () => void selectWorkspace(workspace).catch(error => toast(error.message)));
  header.append(folder, open);
  const body = document.createElement("div");
  body.className = "sidebar-project-chats";
  body.hidden = !expanded;
  if (!chats.length) {
    const empty = document.createElement("div");
    empty.className = "sidebar-empty";
    empty.textContent = "暂无聊天";
    body.append(empty);
  }
  const all = fullProjectLists.has(workspace);
  const recent = chats.slice(0, 5);
  const active = current && chats.slice(5).find(chat => chat.sessionId === state.sessionId);
  if (active) recent.push(active);
  for (const session of all ? chats : recent) body.append(renderProjectChat(session, workspace));
  if (chats.length > recent.length) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "sidebar-project-more";
    more.textContent = all ? "收起更多聊天" : "显示更多聊天";
    more.addEventListener("click", () => {
      if (all) fullProjectLists.delete(workspace); else fullProjectLists.add(workspace);
      renderSessions();
      [...list.children].find(item => item.dataset.workspace === workspace)?.querySelector(".sidebar-project-more")?.focus();
    });
    body.append(more);
  }
  folder.addEventListener("click", () => {
    const next = body.hidden;
    projectExpansion.set(workspace, next);
    body.hidden = !next;
    folder.setAttribute("aria-expanded", String(next));
    folder.firstElementChild.replaceWith(folderIcon(next));
  });
  project.append(header, body);
  list.append(project);
}

function renderProjectChat(session, workspace) {
  const current = workspace === state.workspace;
  const active = current && session.sessionId === state.sessionId;
  const row = document.createElement("div");
  row.className = "recent-row";
  const title = taskTitle(session);
  const button = document.createElement("button");
  button.type = "button";
  button.className = `recent-item${active ? " active" : ""}`;
  button.textContent = title;
  button.title = `${title} · ${relativeTime(session.updatedAt)}`;
  if (active) button.setAttribute("aria-current", "true");
  button.disabled = deletingSessions.has(session.sessionId);
  button.addEventListener("click", () => {
    if (state.switchingWorkspace) return;
    if (current) void openSession(session.sessionId);
    else void selectWorkspace(workspace, session.sessionId).catch(error => toast(error.message));
  });
  row.append(button);
  if (current) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "recent-delete";
    remove.title = "删除记录";
    remove.setAttribute("aria-label", `删除记录：${title}`);
    remove.disabled = button.disabled;
    remove.innerHTML = '<svg class="nav-line-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/></svg>';
    remove.addEventListener("click", () => void deleteRecentSession(session, remove, button));
    row.append(remove);
  }
  return row;
}

function recordProjectChat(text, updatedAt) {
  if (state.temporary || !state.sessionId) return;
  const sessionId = state.sessionId;
  const titled = chat => chat.sessionId === sessionId && chat.firstPrompt;
  if (state.sessions.some(titled) || projectChats.find(project => project.workspace === state.workspace)?.chats.some(titled)) return;
  state.sessions = [{ sessionId, cwd: state.workspace, firstPrompt: text, updatedAt }, ...state.sessions.filter(chat => chat.sessionId !== sessionId)];
  renderSessions();
}

async function deleteRecentSession(session, remove, button) {
  const id = session.sessionId, workspace = state.workspace;
  if (deletingSessions.has(id) || !window.confirm(`永久删除「${taskTitle(session)}」的聊天记录？此操作无法撤销。`)) return;
  deletingSessions.add(id);
  remove.disabled = button.disabled = true;
  try {
    await api(`/api/memory/sessions/${id}`, { method: "POST", body: JSON.stringify({ action: "delete", workspace }) });
    if (state.workspace === workspace) await onSessionDeleted(id);
    toast("已删除聊天记录");
  } catch (error) {
    toast(error.message);
  } finally {
    deletingSessions.delete(id);
    if (remove.isConnected) remove.disabled = button.disabled = false;
    else if (state.sessions.some((item) => item.sessionId === id)) renderSessions();
  }
}

async function onSessionDeleted(id) {
  for (const [workspace, sessionId] of workspaceSessions) if (sessionId === id) workspaceSessions.delete(workspace);
  sessionListRequest++;
  projectChatsRequest++;
  state.sessions = state.sessions.filter((item) => item.sessionId !== id);
  projectChats = projectChats.map(project => ({ ...project, chats: project.chats.filter(chat => chat.sessionId !== id) }));
  if (openingSession?.id === id) openingSession = null;
  if (state.sessionId === id) {
    if (state.view === "thread") await newTask();
    else clearOpenSession();
  }
  threadDrafts.delete(id);
  renderSessions();
  void refreshSessions();
}

function renderChanges() {
  const count = state.changes.length;
  $("activity-count").textContent = count;
  const list = $("changes-list");
  list.replaceChildren();
  if (!count) {
    const empty = document.createElement("div");
    empty.className = "no-tasks";
    empty.textContent = "工作区没有未提交的更改。";
    list.append(empty);
  }
  for (const file of state.changes) {
    const button = document.createElement("button");
    button.className = "change-row";
    const badge = document.createElement("span");
    badge.className = "change-badge";
    badge.textContent = file.status.trim() || "?";
    const name = document.createElement("span");
    name.className = "change-path";
    name.textContent = file.displayPath || file.path;
    const arrow = document.createElement("span");
    arrow.textContent = "→";
    button.append(badge, name, arrow);
    button.addEventListener("click", () => showDiff(file.path));
    list.append(button);
  }
  renderActivity();
}

function renderActivity() {
  const content = $("activity-content");
  content.replaceChildren();
  document.querySelectorAll(".activity-tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.activity === state.activity));
  if (state.activity === "details") {
    for (const [label, value] of [["工作区", state.workspace], ["模型", state.model], ["会话", state.sessionId || "—"], ["状态", state.busy ? "正在执行" : "就绪"]]) {
      const row = document.createElement("div");
      row.className = "activity-info-row";
      const name = document.createElement("span");
      name.textContent = label;
      const text = document.createElement("strong");
      text.textContent = value;
      row.append(name, text);
      content.append(row);
    }
    return;
  }
  if (!state.changes.length) {
    const empty = document.createElement("div");
    empty.className = "activity-empty";
    const icon = document.createElement("div");
    icon.className = "activity-empty-icon";
    icon.textContent = "✓";
    const text = document.createElement("div");
    text.textContent = "工作区尚无代码更改。运行任务后可在此查看结果。";
    empty.append(icon, text);
    content.append(empty);
    return;
  }
  for (const file of state.changes) {
    const row = document.createElement("button");
    row.className = "activity-file";
    const status = document.createElement("span");
    status.className = "file-status";
    status.textContent = file.status.trim() || "?";
    const name = document.createElement("span");
    name.className = "file-path";
    name.textContent = file.displayPath || file.path;
    row.append(status, name);
    row.addEventListener("click", () => showDiff(file.path));
    content.append(row);
  }
}

async function showDiff(file) {
  setView("changes");
  $("diff-title").textContent = file;
  $("diff-content").textContent = "正在载入差异…";
  $("diff-view").classList.remove("hidden");
  try {
    const result = await api(`/api/diff?file=${encodeURIComponent(file)}`);
    $("diff-content").textContent = result.diff || "这个文件尚未加入 Git，或没有可显示的文本差异。";
  } catch (error) { $("diff-content").textContent = error.message; }
}

let viewRequest = 0;
let gisUI;
let gisLoading;
let cadGisOpen = false;
function showCadGis(visible) {
  cadGisOpen = visible && cadcraftUI.visible();
  const button = $("cadcraft-gis"), workArea = $("cadcraft-work-area");
  button.setAttribute("aria-pressed", String(cadGisOpen));
  button.title = cadGisOpen ? "返回 CAD 画布" : "打开 GIS 平台";
  workArea.inert = cadGisOpen;
  if (cadGisOpen) workArea.setAttribute("aria-hidden", "true");
  else workArea.removeAttribute("aria-hidden");
  $("gis-view").classList.toggle("hidden", !cadGisOpen);
  if (!cadGisOpen) return gisUI?.show(false);
  if (gisUI) return gisUI.show(true);
  gisLoading ??= import("./gis.js").then(({ createGisUI }) => createGisUI({
    onReadCad: () => cadcraftUI.readGisDrawing(),
    onReadSyntax: () => cadcraftUI.readGisSyntax(),
    onDemo: async () => (await import("./gis-demo.js")).loadGisDemo(),
    onExportCad: async (...args) => (await import("./gis-demo.js")).sketchDxf(...args),
    queryPoi: (bounds, signal) => api(`/api/gis/poi?${new URLSearchParams({ bbox: bounds.join(",") })}`, { signal }),
    saveAmapConfig: config => api("/api/gis/amap/config", { method: "POST", body: JSON.stringify(config) }),
    onStatus: toast,
  }));
  return gisLoading.then(ui => {
    gisUI = ui;
    if (cadGisOpen) return ui.show(true);
  }).catch(error => {
    gisLoading = undefined;
    if (cadGisOpen) {
      showCadGis(false);
      toast(error.message || "GIS 平台载入失败。");
    }
  });
}

async function setView(view, energyTask = null) {
  const request = ++viewRequest;
  if (state.view === "whiteboard" && view !== "whiteboard") {
    if (!await whiteboardUI.beforeLeave() || request !== viewRequest) return false;
  }
  if (state.view === "energy" && view !== "energy") energyUI.close();
  if (!["tasks", "thread"].includes(view)) {
    if (cadGisOpen) showCadGis(false);
    cadcraftUI.show(false);
  }
  if (view !== state.view) { composeContext++; clearTaskConflict(); clearNextPrompt(); }
  if (view !== state.view) voiceUI.stopDictation();
  state.view = view;
  workspaceFiles.setView(cadcraftUI.visible() ? "cadcraft" : view);
  composerTools.close();
  const pluginView = ["plugins", "skills", "agents", "mcp"].includes(view);
  const customizing = pluginView || view === "teams" || view === "power-settings";
  const feature = ["schedules", "library", "memory"].includes(view);
  document.querySelector(".main-area").classList.toggle("home-active", view === "tasks");
  $("sidebar").classList.toggle("hidden", customizing || feature || view === "settings" || view === "visualization" || view === "whiteboard");
  refreshSidebarSize();
  document.querySelector(".main-area").classList.toggle("visualization-active", view === "visualization");
  document.querySelector(".main-area").classList.toggle("cloudtv-active", view === "cloudtv");
  document.querySelector(".main-area").classList.toggle("energy-active", view === "energy");
  document.querySelector(".main-area").classList.toggle("whiteboard-active", view === "whiteboard");
  $("cloudtv-entry").classList.toggle("selected", view === "cloudtv");
  if (view === "cloudtv") $("cloudtv-entry").setAttribute("aria-current", "page");
  else $("cloudtv-entry").removeAttribute("aria-current");
  $("energy-entry").classList.toggle("selected", view === "energy");
  if (view === "energy") $("energy-entry").setAttribute("aria-current", "page");
  else $("energy-entry").removeAttribute("aria-current");
  $("customize-sidebar").classList.toggle("hidden", !customizing);
  $("feature-sidebar").classList.toggle("hidden", !feature);
  document.querySelector(".main-area").classList.toggle("customizing", customizing);
  document.querySelector(".main-area").classList.toggle("feature-active", feature);
  if (feature) {
    $("feature-sidebar-title").textContent = ({ schedules: "定时任务", library: "资料空间", memory: "记忆管理" })[view];
    for (const name of ["schedules", "library", "memory"]) $("feature-" + name + "-nav").classList.toggle("hidden", name !== view);
  }
  $("home-view").classList.toggle("hidden", view !== "tasks");
  $("thread-view").classList.toggle("hidden", view !== "thread");
  $("changes-view").classList.toggle("hidden", view !== "changes");
  $("about-view").classList.toggle("hidden", view !== "about");
  $("library-view").classList.toggle("hidden", view !== "library");
  $("memory-view").classList.toggle("hidden", view !== "memory");
  $("schedules-view").classList.toggle("hidden", view !== "schedules");
  $("plugins-view").classList.toggle("hidden", view !== "plugins");
  $("skills-view").classList.toggle("hidden", view !== "skills");
  $("agents-view").classList.toggle("hidden", view !== "agents");
  $("mcp-view").classList.toggle("hidden", view !== "mcp");
  $("power-settings-view").classList.toggle("hidden", view !== "power-settings");
  $("settings-view").classList.toggle("hidden", view !== "settings");
  $("teams-view").classList.toggle("hidden", view !== "teams");
  $("visualization-view").classList.toggle("hidden", view !== "visualization");
  $("cloudtv-view").classList.toggle("hidden", view !== "cloudtv");
  $("energy-view").classList.toggle("hidden", view !== "energy");
  $("whiteboard-view").classList.toggle("hidden", view !== "whiteboard");
  $("header-title").textContent = view === "thread" ? $("thread-title").textContent : ({ tasks: "任务", changes: "代码更改", about: "关于工作区", library: "资料空间", memory: "记忆管理", schedules: "定时任务", plugins: "Plugins", skills: "Skills", agents: "Agents", mcp: "MCP 服务", teams: "Agent Teams", settings: "设置", "power-settings": "软件权限设置" })[view];
  document.querySelectorAll(".rail-button[data-view]").forEach((item) => item.classList.toggle("selected", item.dataset.view === (view === "thread" ? "tasks" : customizing ? "plugins" : view)));
  if (cadcraftUI.visible()) document.querySelector('.rail-button[data-view="tasks"]').classList.remove("selected");
  $("customize-search").classList.toggle("hidden", !pluginView);
  $("sidebar").classList.remove("open");
  $("customize-sidebar").classList.remove("open");
  $("feature-sidebar").classList.remove("open");
  if (view === "tasks") history.replaceState(null, "", projectUrl());
  else if (view !== "thread") history.replaceState(null, "", projectUrl(view === "energy" && isEnergyTaskLinkId(energyTask)
    ? { view, energyTask } : { view }));
  if (pluginView) void pluginUI.open(view);
  if (view === "settings" || (customizing && !pluginView)) void customizationUI.open(view);
  if (customizing && !pluginView) document.querySelectorAll(".customize-nav-item").forEach((item) => item.classList.toggle("selected", item.dataset.customizeView === view));
  if (view === "library") void libraryUI.open();
  if (view === "memory") void memoryUI.open();
  if (view === "schedules") void schedulesUI.open();
  if (view === "visualization") { $("header-title").textContent = "数据可视化"; void visualizationUI.open(); }
  if (view === "cloudtv") { $("header-title").textContent = "cloudTV"; cloudTVUI.open(); }
  if (view === "energy") {
    $("header-title").textContent = "彩云间合同能源管理";
    try { await energyUI.open(energyTask); }
    catch (error) { if (request === viewRequest) toast(error.message); }
  }
  if (view === "whiteboard") { $("header-title").textContent = "画布 · Excalidraw"; void whiteboardUI.open(); }
  if (!openingSession) requestNextPrompt();
  return true;
}

function setComposeMode(mode) {
  state.composeMode = mode;
  if (mode === "chat") $("home-mode").value = "default";
  $("home-view").dataset.composeMode = mode;
  $("home-greeting").textContent = mode === "chat" ? "今天想聊点什么？" : "我们要做什么？";
  composerTools.setPlaceholder("home-input", mode === "chat" ? "询问 CCAGENT" : "和 CCAGENT 一起工作");
  for (const value of ["chat", "work"]) {
    const button = $(value === "chat" ? "surface-chat" : "surface-work");
    button.classList.toggle("selected", value === mode);
    button.setAttribute("aria-pressed", String(value === mode));
  }
}

function messageText(message) {
  if (typeof message.content === "string") return message.content;
  return (message.content || []).filter((block) => block.type === "text").map((block) => block.text).join("\n");
}

function appendTimeline(row) {
  $("timeline").append(row);
}

function addUser(text, steering = false) {
  const node = document.createElement("div");
  node.className = "message user";
  if (steering) node.dataset.steering = "1";
  appendUserMessageContent(node, text);
  appendTimeline(node);
  if (!steering && state.execution && !state.execution.completedAt) {
    ensureExecutionNode(node);
    // An SSE connection can snapshot turn_started before the user message is persisted.
    // Keep that turn's activity header below its own user bubble when the message arrives.
    node.after(state.executionNode);
  }
  scrollTimeline();
}

// Model output is untrusted. Build nodes from text instead of inserting its HTML.
async function copyReply(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    const previous = button.textContent;
    button.textContent = "已复制";
    setTimeout(() => { button.textContent = previous; }, 1800);
  } catch { toast("复制失败，请检查浏览器剪贴板权限"); }
}

const artifactExtension = /\.(?:md|txt|pdf|docx|pptx|xlsx|csv|html|xmind|png|jpe?g|webp)$/i;
const cadDrawingExtension = /\.(?:dxf|dwg)$/i;

function normalizeArtifactPath(value) {
  const raw = value.trim().replace(/^<|>$/g, "").replaceAll("\\", "/");
  const drawing = cadDrawingExtension.test(raw);
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(raw) || (!drawing && !artifactExtension.test(raw))) return null;
  const root = state.workspace.replaceAll("\\", "/").replace(/\/$/, "");
  const relative = root && raw.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? raw.slice(root.length + 1) : raw;
  if (/^(?:[a-z]:\/|\/)/i.test(relative) || relative.split("/").includes("..")) return null;
  if (drawing && /[:\x00-\x1f\x7f]/.test(relative)) return null;
  return relative.replace(/^\.\//, "");
}

function appendCadDrawingAction(parent, label, path) {
  const workspace = state.workspace, epoch = workspaceEpoch;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "message-artifact-link";
  button.textContent = label + " · 在 CAD 中打开";
  button.title = "在 CAD 中打开 " + path;
  button.dataset.cadDrawing = path;
  button.addEventListener("click", () => void openCadDrawing(path, button, workspace, epoch));
  parent.append(button);
}

function appendLink(parent, label, destination, artifacts) {
  const target = destination.trim().replace(/^<|>$/g, "").replace(/\s+"[^"]*"$/, "");
  let webUrl = null;
  try {
    const parsed = new URL(target);
    if (["http:", "https:"].includes(parsed.protocol)) webUrl = parsed.href;
  } catch { /* A relative workspace file may be a document link. */ }
  const artifact = webUrl ? null : normalizeArtifactPath(target);
  if (!webUrl && !artifact) {
    parent.append(document.createTextNode(label));
    return;
  }
  if (artifact && cadDrawingExtension.test(artifact)) {
    appendCadDrawingAction(parent, label, artifact);
    return;
  }
  const link = document.createElement("button");
  link.type = "button";
  link.className = artifact ? "message-artifact-link" : "message-link";
  link.textContent = label;
  link.title = artifact ? `在资料空间查找 ${artifact}` : `在侧栏打开 ${webUrl}`;
  link.addEventListener("click", () => {
    if (artifact) {
      setView("library");
      void libraryUI.openPath(artifact);
    } else void browserUI.open(webUrl);
  });
  if (artifact) artifacts?.add(artifact);
  parent.append(link);
}

function appendInline(parent, source, artifacts, depth = 0) {
  if (depth > 5) { parent.append(document.createTextNode(source)); return; }
  let plain = "";
  const flush = () => { if (plain) parent.append(document.createTextNode(plain)); plain = ""; };
  for (let i = 0; i < source.length;) {
    if (source[i] === "\\" && i + 1 < source.length && /[\\`*_~!\[\]()]/.test(source[i + 1])) {
      plain += source[i + 1]; i += 2; continue;
    }
    if (source[i] === "`") {
      const marker = /^`+/.exec(source.slice(i))[0];
      const end = source.indexOf(marker, i + marker.length);
      if (end > i) {
        flush();
        const value = source.slice(i + marker.length, end).replace(/^ | $/g, "");
        const drawing = cadDrawingExtension.test(value) && normalizeArtifactPath(value);
        if (drawing) appendCadDrawingAction(parent, value, drawing);
        else {
          const code = document.createElement("code");
          code.textContent = value;
          parent.append(code);
        }
        i = end + marker.length; continue;
      }
    }
    const image = source.startsWith("![", i);
    if (source[i] === "[" || image) {
      const labelStart = i + (image ? 2 : 1);
      const endLabel = source.indexOf("](", labelStart);
      let endTarget = -1;
      if (endLabel >= 0) {
        let nested = 0;
        for (let cursor = endLabel + 2; cursor < source.length; cursor++) {
          if (source[cursor] === "(" && source[cursor - 1] !== "\\") nested++;
          if (source[cursor] === ")" && source[cursor - 1] !== "\\" && nested-- === 0) { endTarget = cursor; break; }
        }
      }
      if (endLabel >= 0 && endTarget >= 0) {
        flush();
        const label = source.slice(labelStart, endLabel);
        appendLink(parent, image ? `图片：${label}` : label, source.slice(endLabel + 2, endTarget), artifacts);
        i = endTarget + 1; continue;
      }
    }
    const url = source[i].toLowerCase() === "h" ? /^https?:\/\/[^\s<>()]+/i.exec(source.slice(i)) : null;
    if (url) {
      flush();
      const clean = url[0].replace(/[.,;!?，。；！？]+$/, "");
      appendLink(parent, clean, clean, artifacts);
      plain += url[0].slice(clean.length);
      i += url[0].length; continue;
    }
    let formatted = false;
    for (const [marker, tag] of [["**", "strong"], ["__", "strong"], ["~~", "del"], ["*", "em"], ["_", "em"]]) {
      if (!source.startsWith(marker, i) || source[i + marker.length] === " ") continue;
      const end = source.indexOf(marker, i + marker.length);
      if (end <= i + marker.length) continue;
      flush();
      const node = document.createElement(tag);
      appendInline(node, source.slice(i + marker.length, end), artifacts, depth + 1);
      parent.append(node);
      i = end + marker.length;
      formatted = true;
      break;
    }
    if (formatted) continue;
    plain += source[i++];
  }
  flush();
}

function listMatch(line) { return /^(\s{0,8})([-*+]\s+|\d+[.)]\s+)(.*)$/.exec(line); }
function tableCells(line) { return line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|")); }
function isTableDivider(line) { return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line); }
function isMarkdownBlock(line) { return /^\s{0,3}(?:#{1,6}\s|```|~~~|>\s?|(?:[-*_]\s*){3,}$)/.test(line) || !!listMatch(line); }

function appendMarkdown(parent, source, artifacts, depth = 0) {
  if (depth > 4) { parent.textContent = source; return; }
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s{0,3}(`{3,}|~{3,})\s*([\w#+.-]*)/.exec(line);
    if (fence) {
      const codeLines = [];
      i++;
      const close = new RegExp(`^\\s{0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      while (i < lines.length && !close.test(lines[i])) codeLines.push(lines[i++]);
      if (i < lines.length) i++;
      const box = document.createElement("div"); box.className = "assistant-code-block";
      const bar = document.createElement("div"); bar.className = "assistant-code-bar";
      const language = document.createElement("span"); language.textContent = fence[2] || "代码";
      const copy = document.createElement("button"); copy.type = "button"; copy.textContent = "复制代码";
      const codeText = codeLines.join("\n");
      copy.addEventListener("click", () => void copyReply(codeText, copy));
      bar.append(language, copy);
      const pre = document.createElement("pre"); const code = document.createElement("code"); code.textContent = codeText;
      pre.append(code); box.append(bar, pre); parent.append(box);
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const node = document.createElement(`h${Math.min(heading[1].length + 1, 6)}`);
      if (/^(?:已完成|交付|成果|结果|验证|下一步)/.test(heading[2])) node.className = "assistant-result-heading";
      appendInline(node, heading[2], artifacts); parent.append(node); i++; continue;
    }
    if (/^\s{0,3}(?:[-*_]\s*){3,}$/.test(line)) { parent.append(document.createElement("hr")); i++; continue; }
    if (/^\s{0,3}>/.test(line)) {
      const quoted = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) quoted.push(lines[i++].replace(/^\s{0,3}>\s?/, ""));
      const block = document.createElement("blockquote"); appendMarkdown(block, quoted.join("\n"), artifacts, depth + 1); parent.append(block); continue;
    }
    if (i + 1 < lines.length && line.includes("|") && isTableDivider(lines[i + 1])) {
      const headers = tableCells(line);
      const wrapper = document.createElement("div"); wrapper.className = "assistant-table-scroll";
      const table = document.createElement("table"); const thead = document.createElement("thead"); const tr = document.createElement("tr");
      for (const cell of headers) { const th = document.createElement("th"); appendInline(th, cell, artifacts); tr.append(th); }
      thead.append(tr); table.append(thead); i += 2;
      const tbody = document.createElement("tbody");
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        const row = document.createElement("tr");
        for (const cell of tableCells(lines[i++]).slice(0, headers.length)) { const td = document.createElement("td"); appendInline(td, cell, artifacts); row.append(td); }
        tbody.append(row);
      }
      table.append(tbody); wrapper.append(table); parent.append(wrapper); continue;
    }
    const first = listMatch(line);
    if (first) {
      const baseIndent = first[1].length;
      const ordered = /^\d/.test(first[2]);
      const list = document.createElement(ordered ? "ol" : "ul");
      if (ordered) list.start = Number.parseInt(first[2], 10);
      let item = null;
      while (i < lines.length) {
        const match = listMatch(lines[i]);
        if (!match || match[1].length < baseIndent) break;
        if (match[1].length > baseIndent) {
          const nested = [];
          while (i < lines.length && listMatch(lines[i])?.[1].length > baseIndent) nested.push(lines[i++].slice(baseIndent + 2));
          if (item) appendMarkdown(item, nested.join("\n"), artifacts, depth + 1);
          continue;
        }
        if (/^\d/.test(match[2]) !== ordered) break;
        item = document.createElement("li");
        const task = /^\[([ xX])\]\s+/.exec(match[3]);
        if (task) {
          const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.disabled = true; checkbox.checked = task[1].toLowerCase() === "x";
          checkbox.setAttribute("aria-label", checkbox.checked ? "已完成" : "未完成");
          item.className = "assistant-task-item"; item.append(checkbox);
        }
        appendInline(item, task ? match[3].slice(task[0].length) : match[3], artifacts); list.append(item); i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !listMatch(lines[i])) {
          item.append(document.createElement("br")); appendInline(item, lines[i++].trim(), artifacts);
        }
      }
      parent.append(list); continue;
    }
    const paragraph = [];
    while (i < lines.length && lines[i].trim() && (!paragraph.length || !(isMarkdownBlock(lines[i]) || (i + 1 < lines.length && lines[i].includes("|") && isTableDivider(lines[i + 1]))))) paragraph.push(lines[i++]);
    const node = document.createElement("p");
    paragraph.forEach((part, index) => { if (index) node.append(document.createElement("br")); appendInline(node, part.trim(), artifacts); });
    parent.append(node);
  }
}

async function appendArtifactSummary(body, paths) {
  const epoch = workspaceEpoch;
  const found = [];
  for (const path of [...paths].slice(0, 5)) {
    if (epoch !== workspaceEpoch || !body.isConnected) return;
    try {
      const name = path.split("/").pop();
      const result = await api(`/api/library?kind=all&query=${encodeURIComponent(name)}`);
      const file = result.files.find((item) => item.path.toLowerCase() === path.toLowerCase());
      if (file) found.push(file);
    } catch { /* The reply remains readable while the library is unavailable. */ }
  }
  if (!found.length || !body.isConnected) return;
  const section = document.createElement("div"); section.className = "assistant-artifacts";
  const heading = document.createElement("strong"); heading.textContent = "成果文件"; section.append(heading);
  for (const file of found) {
    const button = document.createElement("button"); button.type = "button"; button.className = "assistant-artifact";
    const icon = folderIcon();
    const name = document.createElement("span"); name.textContent = file.name;
    const kind = document.createElement("small"); kind.textContent = file.kind;
    button.append(icon, name, kind);
    button.addEventListener("click", () => { setView("library"); void libraryUI.openPath(file.path); });
    section.append(button);
  }
  body.append(section);
}

function addAssistant(text) {
  if (!text.trim()) return;
  const row = document.createElement("div"); row.className = "message assistant";
  const avatar = document.createElement("span"); avatar.className = "message-avatar"; avatar.textContent = "✦"; avatar.setAttribute("aria-hidden", "true");
  const content = document.createElement("div"); content.className = "assistant-content";
  const body = document.createElement("div"); body.className = "assistant-body";
  const artifacts = new Set();
  appendMarkdown(body, text, artifacts);
  for (const match of text.matchAll(/`([^`\n]{1,260})`/g)) {
    const path = normalizeArtifactPath(match[1]);
    if (path && !cadDrawingExtension.test(path)) artifacts.add(path);
  }
  const actions = document.createElement("div"); actions.className = "assistant-actions";
  const copy = document.createElement("button"); copy.type = "button"; copy.textContent = "复制回复"; copy.title = "复制完整回复";
  copy.addEventListener("click", () => void copyReply(text, copy)); actions.append(copy);
  content.append(body, actions); row.append(avatar, content); appendTimeline(row);
  if (artifacts.size) void appendArtifactSummary(body, artifacts);
  scrollTimeline();
}

function addModelFile(file) {
  const sessionId = state.sessionId;
  if (!file || !/^[0-9a-f-]{36}$/i.test(file.id) || typeof file.path !== "string" || typeof file.name !== "string"
    || file.openUrl !== `/api/sessions/${sessionId}/model-files/${file.id}/open`) return;
  if ($("timeline").querySelector(`[data-model-file="${file.id}"]`)) return;
  const row = document.createElement("div"); row.className = "message assistant model-file-message"; row.dataset.modelFile = file.id;
  const card = document.createElement("div"); card.className = "model-file-card";
  const heading = document.createElement("strong"); heading.textContent = "模型文件已保存";
  const link = document.createElement("button"); link.type = "button"; link.className = "model-file-open";
  link.title = `打开 ${file.path}`;
  const name = document.createElement("span"); name.className = "model-file-name"; name.textContent = file.name;
  const address = document.createElement("span"); address.className = "model-file-path"; address.textContent = file.path;
  const hint = document.createElement("small"); hint.textContent = "点击文件名或地址，在本机打开模型";
  link.append(folderIcon(), name, address, hint);
  link.addEventListener("click", async () => {
    if (state.sessionId !== sessionId || link.disabled) return;
    link.disabled = true;
    try { await api(file.openUrl, { method: "POST" }); toast("已发送打开请求，请查看 Rhino 窗口"); }
    catch (error) { toast(error.message); }
    finally { link.disabled = false; }
  });
  const copy = document.createElement("button"); copy.type = "button"; copy.className = "model-file-copy"; copy.textContent = "复制保存地址";
  copy.addEventListener("click", () => void copyReply(file.path, copy));
  card.append(heading, link, copy); row.append(card); appendTimeline(row);
}

const toolLabels = {
  Read: "读取文件", ReadImage: "查看图片", Glob: "查找文件", Grep: "搜索文件内容",
  Write: "写入文件", Edit: "编辑文件", MultiEdit: "编辑文件", Bash: "执行命令", PowerShell: "执行命令", GenerateImage: "生成图片",
  WebSearch: "搜索网页", WebFetch: "读取网页", SearchMcpTools: "搜索插件工具", Task: "调用 Agent", Agent: "调用 Agent",
  WhiteboardRead: "读取画布", WhiteboardDraw: "绘制画布", AskUserQuestion: "询问用户",
  CadCraftParkingQuestions: "确认停车条件", CadCraftParkingPreview: "生成停车预览", CadCraftParkingApply: "应用停车方案",
  EnergyProjectContext: "检索合同能源数据库", WaterSavingRetrofit: "节水改造投资比选", RainwaterReuse: "雨水回用测算",
  MonitoringPlatform: "能源监测平台系统", DistributedPhotovoltaic: "分布式光伏测算",
  HeatingClimateCompensation: "供热气候补偿",
  EnergyPortfolioComparison: "组合比选与敏感性分析",
  EnergyTierCoefficientTable: "分档测算与统一系数表",
  EnergyPortfolioWorkflow: "组合候选方案",
  TransformerEfficiency: "变压器能效提升测算",
  EnergyReportCompose: "合同能源报告编排", EnergySurveyComplete: "调研报告智能补全",
};

function toolLabel(name) { return toolLabels[name] || "调用工具"; }

function toolIcon(name) {
  if (["Read", "Write", "Edit", "MultiEdit"].includes(name)) return folderIcon();
  const paths = /Search|Grep|Glob|Fetch/.test(name)
    ? ["M21 21l-4.3-4.3", "M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0"]
    : /Bash|Shell|Terminal/.test(name) ? ["M4 5h16v14H4z", "m8 9 3 3-3 3", "M13 15h3"]
    : /Image/.test(name) ? ["M3 3h18v18H3z", "m3 16 5-5 4 4 3-3 6 6", "M8 7h.01"]
    : /Edit|Write|Draw/.test(name) ? ["m15 5 4 4", "m4 16-1 5 5-1L21 7a2.8 2.8 0 0 0-4-4Z"]
    : ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z", "M14 2v6h6", "M8 13h8", "M8 17h5"];
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function addTool(id, name, status = "调用中") {
  if (id && state.toolNodes.has(id)) return state.toolNodes.get(id);
  const row = document.createElement("div");
  row.className = "tool-card";
  const icon = document.createElement("span");
  icon.className = "tool-icon";
  icon.append(toolIcon(name));
  const title = document.createElement("strong");
  title.textContent = toolLabel(name);
  const toolName = document.createElement("span");
  toolName.className = "tool-name";
  toolName.textContent = name === "BrowserSearch" ? "Jev Browser Search" : name;
  const stateLabel = document.createElement("span");
  stateLabel.className = "tool-state";
  stateLabel.textContent = status;
  const duration = document.createElement("span"); duration.className = "tool-duration";
  row.append(icon, title, toolName, duration, stateLabel);
  const command = document.createElement("div"); command.className = "tool-command"; command.hidden = true;
  const progress = document.createElement("div"); progress.className = "tool-progress-text"; progress.hidden = true; progress.setAttribute("role", "status");
  row.append(command, progress);
  row.dataset.order = String(state.toolNodes.size);
  row.classList.toggle("tool-running", status === "调用中" || status === "准备调用");
  if (!state.toolGroupNode) createActivityNode();
  state.toolGroupNode.querySelector(".tool-history-list").append(row);
  if (id) state.toolNodes.set(id, row);
  syncToolGroup();
  scrollTimeline();
  return row;
}

function toolResultDetail(row, detail) {
  row.querySelector(".tool-detail")?.remove();
  if (!detail) return;
  const disclosure = document.createElement("details"); disclosure.className = "tool-detail";
  const summary = document.createElement("summary"); summary.textContent = "查看原因";
  const content = document.createElement("pre"); content.textContent = detail.slice(0, 2500);
  disclosure.append(summary, content); row.append(disclosure);
}

function chatEnergyToolCardKey(tool, receipt) {
  const { taskId, operationId } = receipt;
  if (!energyToolCardTypes.has(tool) || !state.sessionId || !isEnergyTaskLinkId(taskId) ||
      operationId !== undefined && (operationId === "default" || !isEnergyTaskLinkId(operationId))) return null;
  const embedded = energyThread?.sessionId === state.sessionId ? energyThread : null;
  if (embedded && embedded.taskId !== taskId) return null;
  return `${tool}:${taskId}:${operationId ?? ""}`;
}

function existingChatEnergyToolCard(tool, receipt, key) {
  const exact = chatEnergyToolCards.get(key);
  if (exact) return exact;
  const latest = latestChatEnergyToolCard;
  if (latest?.tool === tool && latest.taskId === receipt.taskId && (!receipt.operationId || !latest.operationId)) {
    return latest;
  }
}

function updateChatEnergyToolRows(record) {
  for (const row of record.rows) {
    const label = row.querySelector(".tool-state");
    if (label && !row.classList.contains("error")) label.textContent = chatEnergyToolStatus(record);
    if (record.status === "superseded") row.querySelector(".energy-tool-handoff")?.remove();
  }
}

function showChatEnergyToolCard(tool, receipt, native = true) {
  const key = chatEnergyToolCardKey(tool, receipt);
  if (!key) return null;
  const type = energyToolCardTypes.get(tool);
  const { taskId, operationId } = receipt;
  const sequence = Number.isSafeInteger(receipt.sequence) && receipt.sequence > 0 ? receipt.sequence : 0;
  const authoritative = native || sequence > 0;
  const previous = latestChatEnergyToolCard;
  const matching = existingChatEnergyToolCard(tool, receipt, key);
  if (matching) {
    if (matching === previous && authoritative) {
      previous.authoritative = true;
      latestChatEnergyToolSequence = Math.max(sequence, latestChatEnergyToolSequence);
      previous.operationId ||= operationId;
      chatEnergyToolCards.set(key, previous);
    }
    return matching;
  }
  const stale = latestChatEnergyToolSequence > 0 && sequence <= latestChatEnergyToolSequence;
  if (stale || (!authoritative && previous?.authoritative)) return null;
  if (previous) {
    if (previous.status === "done" || previous.status === "cancelled") {
      for (const button of previous.element.querySelectorAll("button")) button.remove();
    } else {
      previous.status = "superseded";
      previous.element.remove();
      updateChatEnergyToolRows(previous);
    }
  }
  const element = document.createElement("section");
  element.className = `chat-energy-tool-card chat-${tool}-card`;
  element.tabIndex = -1;
  element.setAttribute("aria-label", `对话中的${type.title}`);
  const project = document.createElement("p");
  const taskTitle = typeof receipt.taskTitle === "string" ? receipt.taskTitle.trim() : "";
  project.textContent = `关联任务：${taskTitle || (taskId === "default" ? "原有任务" : taskId)}`;
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const content = document.createElement("div");
  element.append(project, status, content);
  const record = { key, tool, taskId, element, operationId, authoritative,
    turnId: state.execution?.id, status: null, rows: new Set() };
  chatEnergyToolCards.set(key, record);
  latestChatEnergyToolCard = record;
  latestChatEnergyToolSequence = sequence;
  appendTimeline(element);

  const embedded = energyThread?.sessionId === state.sessionId ? energyThread : null;
  const sessionId = state.sessionId, workspace = state.workspace, epoch = workspaceEpoch;
  const current = () => element.isConnected && sessionId === state.sessionId && epoch === workspaceEpoch &&
    latestChatEnergyToolCard === record;
  const query = new URLSearchParams({ task: taskId });
  if (workspace) query.set("workspace", workspace);

  function apply(snapshot) {
    const card = snapshot[type.field];
    if (!card || record.operationId && card.id !== record.operationId) {
      content.replaceChildren();
      status.textContent = `这张${type.label}参数卡已更新。请在当前对话重新发起${type.title}。`;
      return;
    }
    record.operationId = card.id;
    chatEnergyToolCards.set(chatEnergyToolCardKey(tool, { taskId, operationId: card.id }), record);
    record.status = card.status;
    const projectName = snapshot.state?.values?.projectName || taskTitle;
    if (projectName) project.textContent = `关联项目：${projectName}`;
    status.textContent = "";
    let updating = false;
    const ui = type.render(card, update);
    attachCardRecommendations(ui.element, card, tool,
      params => api(`/api/energy/database/feedback/learning?${query}&${new URLSearchParams(params)}`),
      extra => update("apply-recommendations", extra));
    async function update(op, extra) {
      if (!current() || updating) return;
      updating = true;
      ui.setBusy(true);
      status.textContent = op === "confirm" ? type.running : op === "refresh" ? "正在重新读取项目数据…" : "正在更新参数卡…";
      try {
        const updated = await api(`/api/energy/${tool}?${query}`, { method: "POST", body: JSON.stringify({
          ...extra, op, id: card.id, revision: snapshot.state.revision, [type.revisionField]: card.revision,
        }) });
        if (!current()) return;
        apply(updated);
        if (embedded && energyThread === embedded) void embedded.onTool();
      } catch (error) {
        if (!current()) return;
        if (error.code === type.revisionError) await load();
        else {
          status.textContent = error.message;
          if (error.code === "ENERGY_TOOL_INPUTS_CHANGED" || op === "refresh") {
            const readLatest = document.createElement("button");
            readLatest.type = "button";
            readLatest.className = "energy-button";
            readLatest.textContent = "重新读取项目数据";
            readLatest.addEventListener("click", () => void update("refresh"));
            status.append(" ", readLatest);
          }
        }
      } finally {
        updating = false;
        ui.setBusy(false);
      }
    }
    content.replaceChildren(ui.element);
    updateChatEnergyToolRows(record);
  }

  async function load() {
    status.textContent = `正在加载${type.label}参数卡…`;
    try {
      const snapshot = await api(`/api/energy?${query}`);
      if (current()) apply(snapshot);
    } catch (error) {
      if (!current()) return;
      status.textContent = error.message;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "energy-button";
      retry.textContent = "重新加载参数卡";
      retry.addEventListener("click", () => { retry.remove(); void load(); });
      content.replaceChildren(retry);
    }
  }

  void load();
  scrollTimeline();
  return record;
}

function chatEnergyToolStatus(record) {
  if (!record || record.status === "superseded") return "已被替换";
  return record.status === "done" ? "已完成" : record.status === "cancelled" ? "已取消" : "待复核";
}

function energyToolHandoff(row, content) {
  const kind = row.querySelector(".tool-name")?.textContent;
  const match = [...energyToolCardTypes].find(([, type]) => type.toolName === kind);
  if (!match || row.dataset.energyToolRead || typeof content !== "string" || content.length > 8000) return;
  const [tool, type] = match;
  let receipt;
  try { receipt = JSON.parse(content); } catch { return; }
  if (receipt?.status !== "awaiting_confirmation" || row.dataset.energyToolCard) return;
  const key = chatEnergyToolCardKey(tool, receipt);
  if (key) return { row, tool, type, receipt, key };
}

function showEnergyToolHandoff(handoff, live = false) {
  if (!handoff) return;
  const { row, tool, type, receipt, key } = handoff;
  const inChat = existingChatEnergyToolCard(tool, receipt, key) ?? (live ? showChatEnergyToolCard(tool, receipt, false) : null);
  row.dataset.energyToolCard = inChat?.key ?? key;
  row.querySelector(".tool-state").textContent = chatEnergyToolStatus(inChat);
  if (!inChat || inChat.status === "superseded") return;
  const link = document.createElement("a");
  link.className = `message-link energy-tool-handoff ${tool}-handoff`;
  link.href = projectUrl({ view: "energy", energyTask: receipt.taskId });
  inChat.rows.add(row);
  link.addEventListener("click", event => {
    const card = inChat.element;
    if (!card?.isConnected) return;
    event.preventDefault();
    card.scrollIntoView({ block: "nearest" });
    card.focus({ preventScroll: true });
  });
  link.textContent = `打开${type.label}参数卡`;
  row.append(link);
  if (live && energyThread?.sessionId === state.sessionId) energyThread.onSubmit();
}

function showEnergyReportHandoff(row, content) {
  if (row.querySelector(".tool-name")?.textContent !== "EnergyReportCompose" || typeof content !== "string" ||
      content.length > 100000 || row.querySelector(".energy-report-handoff")) return;
  let receipt;
  try { receipt = JSON.parse(content); } catch { return; }
  if (!receipt || !isEnergyTaskLinkId(receipt.taskId)) return;
  if (energyThread && energyThread.sessionId === state.sessionId && energyThread.taskId !== receipt.taskId) return;
  const reports = receipt.status === "completed" ? [receipt]
    : receipt.status === "variants_completed" && Array.isArray(receipt.reports) ? receipt.reports.slice(0, 12) : [];
  for (const report of reports) {
    if (!report || report.reportId === "default" || !isEnergyTaskLinkId(report.reportId)) continue;
    const artifacts = Array.isArray(report.artifacts) ? report.artifacts.slice(0, 2) : [{ format: "docx" }];
    for (const artifact of artifacts) {
      if (artifact?.format !== "docx" && artifact?.format !== "pptx") continue;
      const query = new URLSearchParams({ task: receipt.taskId, id: report.reportId });
      if (artifact.format === "pptx") query.set("format", artifact.format);
      if (state.workspace) query.set("workspace", state.workspace);
      const link = document.createElement("a");
      link.className = "message-link energy-report-handoff";
      link.href = `/api/energy/database/projects/report-output?${query}`;
      link.download = "";
      const title = typeof report.variant?.title === "string" ? report.variant.title.slice(0, 80)
        : artifact.format === "pptx" ? "合同能源汇报" : "合同能源报告";
      link.textContent = `下载${title}（${artifact.format === "pptx" ? "PPT" : "Word"}）`;
      row.append(link);
    }
  }
}

function showEnergyReportPreflight(row, content) {
  if (row.querySelector(".tool-name")?.textContent !== "EnergyReportCompose" ||
      row.querySelector(".energy-report-preflight") || typeof content !== "string" || content.length > 100000) return false;
  let result;
  try { result = JSON.parse(content); } catch { return false; }
  if (result?.status !== "preflight" && result?.code !== "ENERGY_REPORT_PREFLIGHT") return false;
  const missing = Array.isArray(result.missing) ? result.missing : [];
  const warnings = Array.isArray(result.warnings) ? result.warnings : [];
  const details = document.createElement("details");
  details.className = "energy-report-preflight";
  details.open = result.code === "ENERGY_REPORT_PREFLIGHT";
  const heading = document.createElement("summary");
  heading.textContent = missing.length ? `报告预检 · ${missing.length} 项待补齐`
    : warnings.length ? `报告预检通过 · ${warnings.length} 项提醒` : "报告预检通过";
  details.append(heading);
  for (const [label, items] of [["待补齐", missing], ["提醒", warnings]]) {
    if (!items.length) continue;
    const list = document.createElement("ul");
    list.setAttribute("aria-label", label);
    for (const issue of items) {
      if (typeof issue?.location !== "string" || typeof issue?.message !== "string") continue;
      const item = document.createElement("li");
      item.textContent = `${issue.location} · ${issue.message}`;
      list.append(item);
    }
    details.append(list);
  }
  row.append(details);
  return true;
}

function refreshReviewedEnergySurvey(row, content) {
  if (!["EnergySurveyReview", "EnergySurveyComplete", "EnergyMeasureDiagnosis"].includes(row.querySelector(".tool-name")?.textContent) || !energyThread?.sessionId ||
      energyThread.sessionId !== state.sessionId || row.dataset.energySurveyRefreshed || typeof content !== "string") return;
  let report;
  try { report = JSON.parse(content); } catch { return; }
  if (!["verified", "updated", "confirmed"].includes(report?.workflow?.status ?? report?.status)) return;
  row.dataset.energySurveyRefreshed = "true";
  void energyThread.onTool();
}

function toolStateLabel(row, status) {
  return status === "已完成" && row.dataset.energyToolCard
    ? chatEnergyToolStatus(chatEnergyToolCards.get(row.dataset.energyToolCard)) : status;
}

function updateTool(tool) {
  const status = tool.completedAt ? tool.outcome === "discarded" ? "未执行（输出达到上限）" : tool.outcome === "handoff" ? "已暂停" : tool.isError ? "失败" : "已完成"
    : state.execution?.completedAt ? tool.phase === "preparing" ? "未执行" : state.execution.reason === "aborted" ? "已停止" : "结果待确认"
    : tool.phase === "preparing" ? "准备调用" : "调用中";
  const row = addTool(tool.id, tool.name, status);
  row.querySelector(".tool-state").textContent = toolStateLabel(row, status);
  row.classList.toggle("error", (Boolean(tool.isError) && tool.outcome !== "handoff") || status === "结果待确认");
  row.classList.toggle("tool-running", status === "调用中" || status === "准备调用");
  row.dataset.startedAt = tool.startedAt || "";
  row.dataset.completedAt = tool.completedAt || "";
  for (const [selector, value] of [[".tool-command", tool.summary], [".tool-progress-text", tool.progress]]) {
    const detail = row.querySelector(selector);
    detail.textContent = typeof value === "string" ? value.slice(0, 300) : "";
    detail.title = detail.textContent;
    detail.hidden = !detail.textContent;
  }
  toolResultDetail(row, tool.detail);
}

function executionTime(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function addGeneratedImages(content) {
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.filter(block => block.type === "text").map(block => block.text).join("\n") : "";
  const match = text.match(/```ccagent-image-result\s*\n([\s\S]*?)\n```/);
  if (!match || match[1].length > 20000) return;
  let result;
  try { result = JSON.parse(match[1]); } catch { return; }
  if (!result || !/^[a-f0-9-]{36}$/.test(result.request_id) || !Array.isArray(result.files)) return;
  for (const file of result.files.slice(0, 16)) {
    if (!file || typeof file.relativePath !== "string") continue;
    const relative = normalizeArtifactPath(file.relativePath);
    if (!relative || /[:\x00-\x1f]/.test(relative) || !/\.(png|jpe?g|webp)$/i.test(relative)) continue;
    const key = `${result.request_id}:${relative}`;
    if ([...$("timeline").querySelectorAll(".generated-image-result")].some(row => row.dataset.imageKey === key)) continue;
    const card = document.createElement("figure"); card.className = "generated-image-result"; card.dataset.imageKey = key;
    const preview = document.createElement("button"); preview.type = "button"; preview.className = "generated-image-preview"; preview.title = "打开生成图片";
    const image = document.createElement("img"); image.alt = "生成图片"; image.loading = "lazy";
    const query = new URLSearchParams({ workspace: state.workspace, path: relative });
    image.src = `/api/files/content?${query}`;
    preview.append(image); preview.addEventListener("click", () => void workspaceFiles.openPath(relative));
    const caption = document.createElement("figcaption");
    const link = document.createElement("button"); link.type = "button"; link.textContent = relative; link.title = "打开文件";
    link.addEventListener("click", () => void workspaceFiles.openPath(relative));
    const download = document.createElement("a"); download.textContent = "下载图片"; download.href = `/api/files/download?${query}`; download.download = relative.split("/").at(-1);
    caption.append(link, download); card.append(preview, caption); appendTimeline(card);
  }
}

function elapsedLabel(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}小时 ${Math.floor(seconds % 3600 / 60)}分 ${seconds % 60}秒`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}分 ${seconds % 60}秒`;
  return `${seconds}秒`;
}

function stageDuration(ms) { return ms < 1000 ? Math.max(0, Math.round(ms)) + "毫秒" : elapsedLabel(ms); }

function createActivityNode(after) {
  const row = document.createElement("div");
  row.className = "turn-activity";
  row.setAttribute("aria-live", "off");
  const header = document.createElement("div"); header.className = "turn-activity-header"; header.hidden = true;
  const elapsed = document.createElement("span");
  elapsed.className = "turn-elapsed";
  const status = document.createElement("span");
  status.className = "turn-outcome";
  header.append(elapsed, status);
  const live = document.createElement("div"); live.className = "turn-live-tool"; live.hidden = true;
  const current = document.createElement("div"); current.className = "turn-live-status"; current.setAttribute("role", "status");
  live.append(current);
  const history = document.createElement("details"); history.className = "tool-history"; history.hidden = true;
  const summary = document.createElement("summary"); summary.textContent = "调用记录";
  const list = document.createElement("div"); list.className = "tool-history-list";
  history.append(summary, list); row.append(header, live, history);
  if (after) after.after(row);
  else appendTimeline(row);
  state.toolGroupNode = history;
  return row;
}

function syncToolGroup(finish = false) {
  const history = state.toolGroupNode;
  if (!history) return;
  const group = history.parentElement, live = group.querySelector(".turn-live-tool"), list = history.querySelector(".tool-history-list");
  const rows = [...group.querySelectorAll(".tool-card")].sort((a, b) => Number(a.dataset.order) - Number(b.dataset.order));
  const isLive = !finish && Boolean(state.execution ? !state.execution.completedAt : state.busy && rows.some(row => row.classList.contains("tool-running")));
  const running = isLive ? rows.filter(row => row.classList.contains("tool-running")) : [];
  const current = running.filter(row => row.querySelector(".tool-state").textContent === "调用中").at(-1) || running.at(-1);
  // Reuse the actual row: exactly one current call is visible, all previous calls live in the disclosure.
  for (const row of rows) if (row !== current && row.parentElement !== list) {
    const next = [...list.children].find(candidate => Number(candidate.dataset.order) > Number(row.dataset.order));
    list.insertBefore(row, next || null);
  }
  if (current && current.parentElement !== live) live.prepend(current);
  live.hidden = !isLive;
  const detail = live.querySelector(".turn-live-status");
  detail.textContent = state.pending ? state.pending.kind === "question" ? "等待你的回答" : "等待你的批准"
    : current ? running.length > 1 ? `另有 ${running.length - 1} 项工具同时执行` : ""
    : state.streamNode ? "正在生成回复" : rows.length ? "正在整理结果" : "正在思考";
  detail.hidden = !detail.textContent;
  const archived = rows.filter(row => row !== current);
  const errors = archived.filter(row => row.classList.contains("error")).length;
  history.hidden = archived.length === 0;
  history.querySelector("summary").textContent = `调用记录 · ${archived.length} 项${errors ? ` · ${errors} 项需关注` : ""}`;
  if (finish) history.open = archived.some(row => row.dataset.energyToolCard);
  for (const row of rows) {
    const start = executionTime(row.dataset.startedAt), end = executionTime(row.dataset.completedAt);
    if (start !== null) row.querySelector(".tool-duration").textContent = elapsedLabel((end ?? executionTime(state.execution?.completedAt) ?? Date.now() + state.serverClockOffset) - start);
  }
}

function ensureExecutionNode(after) {
  if (!state.execution || state.executionNode) return;
  const row = state.toolGroupNode?.parentElement || createActivityNode(after);
  row.dataset.turnId = state.execution.id;
  row.querySelector(".turn-activity-header").hidden = false;
  state.executionNode = row;
  syncExecutionClock();
}

function syncExecutionClock() {
  const execution = state.execution;
  if (!execution || !state.executionNode) return;
  const start = executionTime(execution.startedAt);
  const end = executionTime(execution.completedAt);
  state.executionNode.querySelector(".turn-elapsed").textContent = start === null ? "本轮执行" : `已处理 ${elapsedLabel((end ?? Date.now() + state.serverClockOffset) - start)}`;
  const timings = execution.timings;
  if (execution.completedAt && timings) {
    state.executionNode.querySelector(".turn-elapsed").textContent +=
      ` · 排队 ${stageDuration(timings.queueMs)} · 模型 ${stageDuration(timings.modelMs)} · 工具 ${stageDuration(timings.toolsMs)} · 摘要 ${stageDuration(timings.summaryMs)}`;
  }
  const terminal = { aborted: "已停止", completed: "已完成", max_turns: "已达轮数上限", output_limit: "模型连续达到单次输出上限", model_error: "模型回复中断", delivery_review_failed: "交付前全稿核查未通过", blocking_limit: "已达上下文上限", stopped_before_request: "已在发送请求前停止" };
  state.executionNode.querySelector(".turn-outcome").textContent = execution.completedAt ? terminal[execution.reason] || "执行失败" : "执行中";
  state.executionNode.classList.toggle("turn-active", !execution.completedAt);
  syncToolGroup();
}

function restoreExecution(execution, serverTime) {
  clearInterval(state.executionTimer);
  state.executionTimer = null;
  const notice = state.execution?.id === execution?.id ? state.execution?.notice : undefined;
  state.execution = execution ? { ...execution, tools: [...(execution.tools || [])], notice } : null;
  const server = executionTime(serverTime);
  if (server !== null) state.serverClockOffset = server - Date.now();
  if (!execution) {
    if (state.executionNode?.classList.contains("turn-active")) {
      state.executionNode.classList.remove("turn-active");
      state.executionNode.querySelector(".turn-outcome").textContent = "未完成";
    }
    syncToolGroup(true);
    state.executionNode = null;
    return;
  }
  if (state.executionNode?.dataset.turnId !== execution.id) state.executionNode = null;
  if (!state.executionNode) ensureExecutionNode([...$("timeline").querySelectorAll(".message.user:not([data-steering])")].at(-1));
  for (const tool of state.execution.tools) updateTool(tool);
  syncExecutionClock();
  if (execution.completedAt) syncToolGroup(true);
  if (!execution.completedAt) state.executionTimer = setInterval(syncExecutionClock, 1000);
}

function addNotice(message, error = false) {
  const row = document.createElement("div");
  row.className = `notice-line${error ? " error" : ""}`;
  row.textContent = message;
  appendTimeline(row);
  scrollTimeline();
}

function scrollTimeline() { const timeline = $("timeline"); timeline.scrollTop = timeline.scrollHeight; }

function clearStream() {
  clearTimeout(streamFlushTimer);
  streamFlushTimer = null;
  streamPendingText = "";
  streamTextNode = null;
  state.streamNode?.remove();
  state.streamNode = null;
  syncThreadProgress();
}

function flushStream() {
  clearTimeout(streamFlushTimer);
  streamFlushTimer = null;
  if (!streamPendingText || !streamTextNode || !state.streamNode) return;
  streamTextNode.appendData(streamPendingText);
  streamPendingText = "";
  syncThreadProgress();
  scrollTimeline();
}

function finishStream() {
  // An interrupted stream may have no assistant_message event. Preserve all
  // received text, including the final unpainted batch, as a normal reply.
  const text = (streamTextNode?.data || "") + streamPendingText;
  clearStream();
  if (text) addAssistant(text);
}

function appendStream(text) {
  if (!text) return;
  if (!state.streamNode) {
    const row = document.createElement("div");
    row.className = "message assistant streaming";
    const avatar = document.createElement("span");
    avatar.className = "message-avatar";
    avatar.textContent = "✦";
    const body = document.createElement("div");
    body.className = "assistant-body";
    streamTextNode = document.createTextNode(text);
    body.append(streamTextNode);
    row.append(avatar, body);
    appendTimeline(row);
    state.streamNode = row;
    // Show the first chunk immediately; coalesce later chunks like the CLI.
    syncThreadProgress();
    scrollTimeline();
  } else {
    // Keep the deferred buffer bounded even when timers are throttled in a
    // background tab. Large individual chunks can go straight into the node.
    if (streamPendingText.length + text.length >= MAX_STREAM_BUFFER_CHARS) flushStream();
    if (text.length >= MAX_STREAM_BUFFER_CHARS) {
      streamTextNode.appendData(text);
      syncThreadProgress();
      scrollTimeline();
    } else streamPendingText += text;
  }
  if (streamFlushTimer === null) streamFlushTimer = setTimeout(flushStream, STREAM_FLUSH_MS);
}

function renderStoredMessages(messages, energyWorkbenchCards = []) {
  clearInterval(state.executionTimer);
  state.executionTimer = null;
  state.execution = null;
  state.executionNode = null;
  state.toolGroupNode = null;
  chatEnergyToolCards.clear();
  latestChatEnergyToolCard = null;
  latestChatEnergyToolSequence = 0;
  $("timeline").replaceChildren();
  clearStream();
  state.toolNodes.clear();
  const energyHandoffs = [];
  for (const message of messages) {
    if (message.role === "user") {
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          if (block.type !== "tool_result") continue;
          const row = state.toolNodes.get(block.tool_use_id);
          if (row) {
            if (!block.is_error && row.querySelector(".tool-name")?.textContent === "GenerateImage") addGeneratedImages(block.content);
            let handoff = false, detail = typeof block.content === "string" ? block.content : "";
            if (row.querySelector(".tool-name")?.textContent === "RhinoSequence") {
              try { const report = JSON.parse(detail); handoff = report.status === "handoff"; if (handoff && typeof report.reason === "string") detail = report.reason; } catch { /* Ordinary tool error. */ }
            }
            row.querySelector(".tool-state").textContent = handoff ? "已暂停" : block.is_error ? "失败" : "已完成";
            row.classList.toggle("error", Boolean(block.is_error) && !handoff);
            const reportReview = showEnergyReportPreflight(row, block.content);
            if (block.is_error) {
              if (!reportReview) toolResultDetail(row, detail);
            } else {
              const handoff = energyToolHandoff(row, block.content);
              if (handoff) energyHandoffs.push(handoff);
              showEnergyReportHandoff(row, block.content);
            }
            syncToolGroup(true);
          }
        }
      }
      const text = messageText(message);
      if (text.trim()) {
        if (!message.steering) {
          state.toolNodes.clear();
          state.toolGroupNode = null;
        }
        addUser(text, message.steering === true);
      }
      continue;
    }
    if (message.role !== "assistant") continue;
    const text = messageText(message);
    if (text) addAssistant(text);
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block.type !== "tool_use") continue;
        const row = addTool(block.id, block.name, "结果未记录");
        if (block.input?.operation === "read_result") row.dataset.energyToolRead = "1";
      }
    }
  }
  const latestNative = energyWorkbenchCards?.findLast(receipt => receipt && chatEnergyToolCardKey(receipt.tool, receipt));
  const latestLegacy = energyHandoffs.at(-1);
  if (latestNative) showChatEnergyToolCard(latestNative.tool, latestNative);
  else if (latestLegacy) showChatEnergyToolCard(latestLegacy.tool, latestLegacy.receipt, false);
  for (const handoff of energyHandoffs) showEnergyToolHandoff(handoff);
}

const quotaGuidance = {
  INSUFFICIENT_BALANCE: "钱包可用余额不足，请在用户中心补足余额后继续。",
  KEY_LIMIT_EXCEEDED: "平台 Key 的剩余额度不足，请在用户中心调整该 Key 的限额后继续。",
  UPSTREAM_INSUFFICIENT_BALANCE: "模型供应商额度不足，请联系管理员补充供应商额度后继续。",
};

const providerFailureGuidance = {
  INVALID_JSON_SCHEMA: "模型服务拒绝了工具参数定义。请在原对话切换兼容模型后继续。",
  PROVIDER_CONNECTION_INTERRUPTED: "与模型服务的连接中断。请检查网络后在原对话继续。",
  PROVIDER_TLS_CONNECTION_RESET: "连接模型服务时，TLS 握手尚未完成就断开。请检查网络后重试。",
};

function providerFailureMessage(failure) {
  if (failure?.source !== "provider") return "";
  if (Object.hasOwn(providerFailureGuidance, failure.code)) return providerFailureGuidance[failure.code];
  if (failure.httpStatus === 403) return "模型服务拒绝了访问。请在模型接入设置核对当前 API Key 的模型权限，或在原对话切换到可用模型。";
  return "";
}

function setResumableTurn(turnId) {
  if (state.resumableTurnId !== turnId) $("thread-continue").disabled = false;
  state.resumableTurnId = turnId;
}

function syncThreadProgress() {
  const terminal = { model_error: "模型回复中断，已完成的操作已保留", delivery_review_failed: "交付前全稿核查未通过，工作稿已保留，请查看核查记录", error: "本轮中断，请核对已完成的操作后继续", aborted: "已停止", max_turns: "已达执行轮数上限", output_limit: "模型连续达到单次输出上限，分段续作未完成，工作稿已保留", blocking_limit: "上下文空间不足，请查看本轮详情", stopped_before_request: "模型请求发送前已停止，请查看执行记录", incomplete: "上次执行未完成，请核对执行记录" };
  const execution = state.execution;
  const activeTools = execution?.completedAt ? [] : (execution?.tools || []).filter(tool => !tool.completedAt);
  const currentTool = activeTools.findLast(tool => tool.phase === "running") || activeTools.at(-1);
  const tools = activeTools.slice(0, 2).map(({ name }) => {
    const label = toolLabel(name);
    return label === name ? name : `${label} · ${name}`;
  }).join("、");
  const current = state.pending ? state.pending.kind === "question" ? "等待你的回答" : "等待你的批准"
    : activeTools.length ? `${activeTools.every(tool => tool.phase === "preparing") ? "准备调用" : "正在调用"}：${tools}${activeTools.length > 2 ? ` 等 ${activeTools.length} 项工具` : ""}`
    : state.streamNode ? "正在生成回复" : execution?.tools.length ? "正在整理结果" : "正在思考";
  const approvalExpired = !state.busy && state.lastTurnReason === "approval_expired";
  const text = state.busy ? current : approvalExpired ? "Web 服务已重启，上次工具审批已失效" : terminal[state.lastTurnReason] || "";
  const failure = !state.busy && state.lastTurnReason === "model_error" ? state.lastTurnFailure : null;
  const quota = failure?.source === "gateway" && Object.hasOwn(quotaGuidance, failure.code) ? quotaGuidance[failure.code] : "";
  const needsBillingReview = failure && ["pending", "held", "unverified"].includes(failure.billingStatus);
  const guidance = quota || providerFailureMessage(failure) || (needsBillingReview ? "请先在用户中心核对原调用的处理和扣费状态。"
    : failure?.legacy ? "请先核对原调用状态和已完成的操作。" : "");
  const service = failure?.source === "gateway" ? "官方服务" : failure?.source === "provider" ? "模型服务" : "";
  const detail = failure ? [guidance, failure.step > 0 && `第 ${failure.step} 次模型请求`, service, failure.httpStatus && `HTTP ${failure.httpStatus}`,
    failure.code, failure.requestId && `请求编号 ${failure.requestId}`].filter(Boolean).join(" · ")
    : approvalExpired ? "对话和已记录的工具结果已保留。继续后，需要授权的操作会重新请求批准。"
    : state.busy && !state.pending ? execution?.notice || currentTool?.progress || currentTool?.summary : "";
  $("thread-continue").hidden = !state.resumableTurnId;
  $("thread-continue").textContent = approvalExpired ? "在原对话继续" : quota ? "继续上次任务" : "核对后继续";
  if (parkingInteraction && parkingInteraction.id !== state.pending?.id) {
    parkingInteraction.card.dispose();
    parkingInteraction = null;
  }
  if (energySurveyInteraction && energySurveyInteraction.id !== state.pending?.id) {
    energySurveyInteraction.card.dispose();
    energySurveyInteraction = null;
  }
  $("thread-interaction").hidden = !state.pending || !$("interaction-overlay").classList.contains("hidden");
  $("thread-interaction").textContent = energySurveyInteraction ? (state.pending?.request?.energyMeasureDiagnosis ? "查看改造机会诊断" : "查看调研数据复核") : parkingInteraction ? "查看停车条件" : "查看待处理请求";
  const recoverSteering = $("thread-steering-drafts");
  recoverSteering.hidden = !state.steeringDrafts?.length || Boolean(loadedSteering.length);
  const label = $("thread-status-label"), detailNode = $("thread-status-detail");
  detailNode.classList.toggle("request-failure", Boolean(failure));
  const detailText = typeof detail === "string" ? detail.trim().slice(0, 300) : "";
  if (label.textContent !== text) label.textContent = text;
  if (detailNode.textContent !== detailText) {
    detailNode.textContent = detailText;
    detailNode.title = detailText;
  }
  detailNode.hidden = !detailText;
  $("thread-progress").classList.toggle("hidden", !text && recoverSteering.hidden);
  $("thread-status-dot").classList.toggle("busy", state.busy && Boolean(text));
  $("thread-status-dot").classList.toggle("hidden", !state.busy);
  if (execution && state.executionNode) syncExecutionClock();
  else syncToolGroup();
}

function clearNextPrompt() {
  nextPromptRequest?.controller.abort();
  nextPromptRequest = null;
  composerTools.setSuggestedPrompt("thread-input", "");
  if (energyThread?.promptAction) energyThread.promptAction.hidden = true;
}

function updateNextPromptTurn(turnId) {
  const eligible = typeof turnId === "string" && turnId ? turnId : null;
  if (eligibleNextPromptTurn !== eligible) {
    eligibleNextPromptTurn = eligible;
    clearNextPrompt();
  }
  requestNextPrompt();
}

function requestNextPrompt() {
  const sessionId = state.sessionId;
  const turnId = eligibleNextPromptTurn;
  if (!turnId || !sessionId || !usesThreadComposer() || state.switchingWorkspace ||
      state.busy || state.pending || state.lastTurnReason !== "completed") return;
  if (nextPromptRequest?.sessionId === sessionId && nextPromptRequest.turnId === turnId) return;
  clearNextPrompt();
  const request = { sessionId, turnId, controller: new AbortController() };
  nextPromptRequest = request;
  void api(`/api/sessions/${encodeURIComponent(sessionId)}/next-prompt`, {
    method: "POST", body: JSON.stringify({ turnId }), signal: request.controller.signal,
  }).then(({ suggestion }) => {
    if (nextPromptRequest === request && state.sessionId === sessionId && usesThreadComposer() &&
        !state.switchingWorkspace && !state.busy && !state.pending && state.lastTurnReason === "completed" &&
        eligibleNextPromptTurn === turnId) {
      composerTools.setSuggestedPrompt("thread-input", typeof suggestion === "string" ? suggestion : "");
    }
  }).catch(() => {
    if (nextPromptRequest === request) nextPromptRequest = null;
  });
}

function setBusy(busy) {
  if (busy) voiceUI.stopDictation();
  state.busy = busy;
  customizationUI.syncBusy(busy);
  if (busy) { updateNextPromptTurn(null); state.lastTurnReason = null; state.lastTurnFailure = null; setResumableTurn(null); }
  syncThreadProgress();
  if (busy) scrollTimeline();
  $("stop-button").classList.toggle("hidden", !busy);
  $("thread-send").setAttribute("aria-label", busy ? "追加消息" : "发送消息");
  composerTools.setPlaceholder("thread-input", busy ? "追加问题或补充要求…" : "继续提问或补充要求…");
  for (const id of ["home-effort", "thread-effort", "thread-dictate"]) $(id).disabled = busy;
  composerTools.sync();
  renderActivity();
}

function syncSessionMode() {
  for (const id of ["thread-mode-select", "interaction-mode-select"]) {
    const select = $(id);
    select.value = state.mode;
    select.disabled = (!state.sessionId && !(id === "thread-mode-select" && state.view === "energy" && energyThread)) || Boolean(modeChange);
    select.setAttribute("aria-busy", String(Boolean(modeChange)));
  }
  const updatingApproval = Boolean(modeChange) && state.pending?.kind === "permission";
  const submittingAnswer = Boolean(state.pending && state.pending === answeringInteraction);
  $("interaction-allow").disabled = $("interaction-deny").disabled = updatingApproval || submittingAnswer;
}

function receiveSessionMode(mode) {
  state.mode = mode;
  if (modeChange?.mode === mode) modeChange.observed = true;
  syncSessionMode();
}

async function changeSessionMode(event) {
  const mode = event.target.value;
  if (energyThread && !state.sessionId && state.view === "energy") { receiveSessionMode(mode); return; }
  if (!state.sessionId || modeChange || mode === state.mode) { syncSessionMode(); return; }
  const change = { mode, sessionId: state.sessionId, observed: false };
  modeChange = change;
  $("interaction-mode-error").hidden = true;
  syncSessionMode();
  try {
    const result = await api(`/api/sessions/${change.sessionId}/mode`, { method: "POST", body: JSON.stringify({ mode }) });
    // An SSE acknowledgement can be followed by another tab's change before the HTTP response arrives.
    if (modeChange === change && !change.observed) state.mode = result.mode;
  } catch (error) {
    if (modeChange === change) {
      if (state.pending) {
        $("interaction-mode-error").textContent = error.message;
        $("interaction-mode-error").hidden = false;
      } else toast(error.message);
    }
  } finally {
    if (modeChange === change) { modeChange = null; syncSessionMode(); }
  }
}

function modelLabel(id) {
  return state.availableModels.find((item) => item.id === id)?.label || id;
}

function syncModelSelectors() {
  for (const id of ["home-model", "thread-model-select"]) {
    const select = $(id);
    select.replaceChildren();
    for (const item of state.availableModels) {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.available ? item.label : `${item.label}（未配置）`;
      option.disabled = !item.available;
      select.append(option);
    }
    const selected = id === "home-model" ? state.selectedModel : state.model;
    if (selected && !state.availableModels.some((item) => item.id === selected)) {
      const option = document.createElement("option");
      option.value = selected;
      option.textContent = selected === "env:deepseek" ? "DeepSeek（当前不可用）" : selected.startsWith("ccagent:") ? "原官方模型不可用，请更新服务或手动选择模型" : `${selected}（此会话）`;
      option.disabled = true;
      select.append(option);
    }
    select.value = selected;
    if (!select.value && state.availableModels.some((item) => item.available)) {
      select.value = state.availableModels.find((item) => item.available).id;
    }
    select.disabled = !state.availableModels.some((item) => item.available) || (id === "thread-model-select" && Boolean(modelChange));
  }
  $("about-model").textContent = modelLabel(state.model || state.selectedModel);
  renderActivity();
}

async function changeSessionModel(event) {
  const model = event.target.value, sessionId = state.sessionId;
  if (energyThread && !sessionId && state.view === "energy") { state.model = model; syncModelSelectors(); return; }
  if (!sessionId || modelChange || model === state.model) return;
  const change = { model, sessionId, observed: false };
  modelChange = change;
  syncModelSelectors();
  composerTools.sync();
  try {
    const result = await api(`/api/sessions/${sessionId}/model`, { method: "POST", body: JSON.stringify({ model }) });
    if (modelChange !== change || state.sessionId !== sessionId) return;
    if (!change.observed) state.model = result.model;
    if (result.appliesOnNextRequest && state.model === model) toast(`已选用 ${modelLabel(model)}，下次模型请求生效。`);
  } catch (error) {
    if (modelChange === change) toast(error.message);
  } finally {
    if (modelChange === change) { modelChange = null; syncModelSelectors(); composerTools.sync(); }
  }
}

async function refreshModels() {
  try {
    const data = await api("/api/models");
    const wasLocal = state.localMain;
    state.localMain = Boolean(data.localMain);
    state.availableModels = data.models.filter((item) => item.mainModelSelectable !== false);
    if (state.localMain) {
      const hasModel = id => state.availableModels.some(item => item.id === id && item.available);
      if (!hasModel(state.selectedModel)) state.selectedModel = data.defaultModel;
      if (!hasModel(state.model) && state.model !== "env:deepseek") state.model = data.defaultModel;
    } else if (!state.selectedModel || !state.availableModels.some((item) => item.id === state.selectedModel && item.available)) {
      const requested = state.selectedModel || data.defaultModel;
      const auxiliary = data.models.some((item) => item.id === requested && item.mainModelSelectable === false);
      state.selectedModel = requested?.startsWith("ccagent:") && !auxiliary ? requested : state.availableModels.find((item) => item.id === data.defaultModel && item.available)?.id
        || state.availableModels.find((item) => item.available)?.id || "";
    }
    if (wasLocal && !state.localMain && state.sessionId) {
      const id = state.sessionId;
      const session = await api(`/api/sessions/${id}`);
      if (state.sessionId === id && !state.localMain) state.model = session.model;
    } else if (wasLocal && !state.localMain) {
      state.model = state.selectedModel;
    }
    syncModelSelectors();
  } catch (error) { toast(`无法载入模型：${error.message}`); }
}

function showInteraction(pending) {
  if (parkingInteraction?.id === pending.id) return;
  if (energySurveyInteraction?.id === pending.id) {
    if (!energySurveyInteraction.card.element.isConnected) $("timeline").append(energySurveyInteraction.card.element);
    return;
  }
  state.pending = pending;
  $("interaction-mode-error").hidden = true;
  syncSessionMode();
  syncThreadProgress();
  const request = pending.request;
  const question = pending.kind === "question";
  if (question && (request.energySurveyReview || request.energySurveyCompletion || request.energyMeasureDiagnosis)) {
    $("interaction-overlay").classList.add("hidden");
    energyThread?.onSubmit();
    const factory = request.energyMeasureDiagnosis ? createDiagnosisCard : request.energySurveyCompletion ? createEnergySurveyCompletionCard : createEnergySurveyReviewCard;
    const card = factory(request.energyMeasureDiagnosis ?? request.energySurveyCompletion ?? request.energySurveyReview, {
      onSubmit: signer => state.pending?.id === pending.id && answerInteraction(true, signer),
      onCancel: () => state.pending?.id === pending.id && answerInteraction(false),
    });
    energySurveyInteraction = { id: pending.id, card };
    $("timeline").append(card.element);
    syncThreadProgress();
    scrollTimeline();
    card.open();
    return;
  }
  if (question && request.parking) {
    $("interaction-overlay").classList.add("hidden");
    const card = createParkingQuestionCard(request.parking, {
      onPick: options => cadcraftUI.pickParkingGates(options),
      onInspect: () => cadcraftUI.inspectParkingDrawing(),
      onSubmit: options => answerInteraction(true, options),
      onCancel: () => answerInteraction(false),
    });
    parkingInteraction = { id: pending.id, card };
    $("timeline").append(card.element);
    syncThreadProgress();
    scrollTimeline();
    return;
  }
  $("interaction-eyebrow").textContent = question ? "需要你的回答" : "需要你的批准";
  $("interaction-title").textContent = question ? "回答问题" : `允许 ${request.toolName}？`;
  $("interaction-summary").textContent = question ? "请逐项选择回答。" : [request.summary, request.requiresHumanReview && request.risk].filter(Boolean).join("\n");
  $("interaction-detail").textContent = question ? "" : JSON.stringify(request.input, null, 2);
  $("interaction-detail").classList.toggle("hidden", question);
  $("interaction-allow").textContent = question ? "提交回答" : "允许一次";
  $("interaction-deny").textContent = question ? "取消" : "拒绝";
  const options = $("question-options");
  options.replaceChildren();
  options.classList.toggle("hidden", !question);
  if (question) {
    for (const [index, item] of (request.questions || []).entries()) {
      const group = document.createElement("fieldset");
      group.className = "question-group";
      const heading = document.createElement("legend");
      heading.textContent = `${index + 1}. ${item.header ? `${item.header} · ` : ""}${item.question}`;
      group.append(heading);
      for (const option of item.options || []) {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = item.multiSelect ? "checkbox" : "radio";
        input.name = `question-${index}`;
        input.value = option.label;
        const text = document.createElement("span");
        text.textContent = option.description ? `${option.label} · ${option.description}` : option.label;
        label.append(input, text);
        group.append(label);
      }
      options.append(group);
    }
  }
  $("interaction-overlay").classList.remove("hidden");
  syncThreadProgress();
}

async function answerInteraction(allow, structuredAnswer) {
  const pending = state.pending;
  const sessionId = state.sessionId;
  if (!pending || !sessionId || pending === answeringInteraction || (modeChange && pending.kind === "permission")) return;
  let body;
  if (pending.kind === "permission") body = { id: pending.id, decision: allow ? "allow_once" : "deny" };
  else if (!allow) body = { id: pending.id, answers: null };
  else if (pending.request.parking) {
    if (!structuredAnswer) return;
    body = { id: pending.id, answers: { parking: JSON.stringify(structuredAnswer) } };
  }
  else if (pending.request.energyMeasureDiagnosis) {
    if (!structuredAnswer?.selected?.length) return;
    body = { id: pending.id, answers: { measureChoice: JSON.stringify(structuredAnswer) } };
  }
  else if (pending.request.energySurveyCompletion) {
    if (!Array.isArray(structuredAnswer) || !structuredAnswer.length) return;
    body = { id: pending.id, answers: { energySurveySelection: JSON.stringify(structuredAnswer) } };
  }
  else if (pending.request.energySurveyReview) {
    if (typeof structuredAnswer !== "string" || !structuredAnswer.trim()) return;
    body = { id: pending.id, answers: { energySurveyReviewer: structuredAnswer.trim() } };
  }
  else {
    const answers = {};
    for (const [index, item] of (pending.request.questions || []).entries()) {
      const checked = [...$("question-options").querySelectorAll(`input[name="question-${index}"]:checked`)].map((input) => input.value);
      if (!checked.length) return toast("请选择回答");
      answers[item.question] = checked.join(", ");
    }
    body = { id: pending.id, answers };
  }
  answeringInteraction = pending;
  syncSessionMode();
  try {
    await api(`/api/sessions/${sessionId}/respond`, { method: "POST", body: JSON.stringify(body) });
    if (state.sessionId !== sessionId || state.pending?.id !== pending.id) return;
    state.pending = null;
    syncThreadProgress();
    $("interaction-overlay").classList.add("hidden");
  } catch (error) {
    if (state.sessionId !== sessionId || state.pending?.id !== pending.id) return;
    if (error.code === "APPROVAL_EXPIRED" || error.code === "STALE_INTERACTION") {
      state.pending = null;
      $("interaction-overlay").classList.add("hidden");
      syncThreadProgress();
    }
    if (energySurveyInteraction?.id === pending.id) energySurveyInteraction.card.setError(error.message);
    else toast(error.message);
    if ((!error.status || error.status >= 500 || error.status === 409) && !openingSession) void openSession(sessionId, undefined, true);
  } finally {
    if (answeringInteraction === pending) { answeringInteraction = null; syncSessionMode(); }
  }
}

function handleEvent(event) {
  voiceUI.handleEvent(event);
  browserUI.handleEvent(event);
  switch (event.type) {
    case "energy_workbench_card": {
      const previous = latestChatEnergyToolCard;
      const card = showChatEnergyToolCard(event.tool, event);
      if (card && card === latestChatEnergyToolCard && card !== previous) {
        if (energyThread?.sessionId === state.sessionId) energyThread.onSubmit();
      }
      break;
    }
    case "session_deleted":
      if (!deletingSessions.has(state.sessionId)) void onSessionDeleted(state.sessionId);
      break;
    case "turn_started":
      finishStream();
      clearInterval(state.executionTimer);
      state.toolNodes.clear();
      state.executionNode = null;
      state.toolGroupNode = null;
      state.execution = { id: event.turnId || `live-${state.sessionId}`, startedAt: event.startedAt || event.timestamp, completedAt: null, reason: null, tools: [] };
      state.pending = null;
      $("interaction-overlay").classList.add("hidden");
      ensureExecutionNode();
      state.executionTimer = setInterval(syncExecutionClock, 1000);
      setBusy(true);
      break;
    case "user":
      addUser(event.text, event.steering === true);
      recordProjectChat(event.text, event.timestamp || new Date().toISOString());
      break;
    case "steering_cancelled":
    case "steering_drafts":
      state.steeringDrafts = event.prompts || [];
      syncThreadProgress();
      break;
    case "text": appendStream(event.text); break;
    case "stream_restart":
      if (event.reason === "output_limit_continuation" || event.reason === "presentation_expansion_fallback" || event.reason === "live_update") {
        for (const tool of state.execution?.tools || []) {
          if (tool.phase !== "preparing" || tool.completedAt) continue;
          tool.outcome = "discarded";
          tool.completedAt = event.timestamp;
          updateTool(tool);
        }
      }
      clearStream();
      break;
    case "assistant": clearStream(); addAssistant(messageText(event.message)); break;
    case "model_file": addModelFile(event.file); scrollTimeline(); break;
    case "model":
      state.model = event.model;
      if (modelChange?.model === event.model) modelChange.observed = true;
      syncModelSelectors();
      break;
    case "mode": receiveSessionMode(event.mode); break;
    case "team": customizationUI.setSessionTeam(event.team); break;
    case "tool_preparing":
    case "tool_start": {
      if (state.execution) state.execution.notice = undefined;
      if (state.execution && !state.execution.tools.some((tool) => tool.id === event.id)) state.execution.tools.push({ id: event.id, name: event.name, startedAt: event.timestamp, completedAt: null });
      const tool = state.execution?.tools.find((tool) => tool.id === event.id);
      if (tool) tool.phase = event.type === "tool_preparing" ? "preparing" : "running";
      if (tool && typeof event.summary === "string") tool.summary = event.summary;
      if (tool) updateTool(tool);
      else addTool(event.id, event.name, event.type === "tool_preparing" ? "准备调用" : "调用中");
      syncThreadProgress();
      break;
    }
    case "tool_progress": {
      const tool = state.execution?.tools.find(tool => tool.id === event.id);
      if (tool && !tool.completedAt && !state.execution.completedAt) {
        state.execution.notice = undefined;
        tool.progress = event.detail;
        updateTool(tool);
        syncThreadProgress();
        scrollTimeline();
      }
      break;
    }
    case "tool_result": {
      if (Array.isArray(event.message?.content)) for (const block of event.message.content) {
        if (block.type !== "tool_result") continue;
        const row = state.toolNodes.get(block.tool_use_id);
        if (row) showEnergyReportPreflight(row, block.content);
        if (block.is_error) continue;
        if (row?.querySelector(".tool-name")?.textContent === "GenerateImage") addGeneratedImages(block.content);
        if (row) {
          showEnergyToolHandoff(energyToolHandoff(row, block.content), true);
          showEnergyReportHandoff(row, block.content);
          refreshReviewedEnergySurvey(row, block.content);
        }
      }
      break;
    }
    case "tool_done": {
      const tool = state.execution?.tools.find((tool) => tool.id === event.id);
      if (tool) { tool.completedAt = event.timestamp || new Date(Date.now() + state.serverClockOffset).toISOString(); tool.isError = event.isError; tool.outcome = event.outcome; tool.detail = event.detail; updateTool(tool); }
      const row = state.toolNodes.get(event.id);
      if (row) {
        row.querySelector(".tool-state").textContent = toolStateLabel(row, event.outcome === "handoff" ? "已暂停" : event.isError ? "失败" : "已完成");
        row.classList.toggle("error", Boolean(event.isError) && event.outcome !== "handoff");
        row.classList.remove("tool-running");
        if (!tool) toolResultDetail(row, event.detail);
      }
      syncThreadProgress();
      break;
    }
    case "notice":
      if (state.execution && !state.execution.completedAt) {
        state.execution.notice = event.message;
        syncThreadProgress();
      }
      addNotice(event.message, event.tone === "error");
      break;
    case "interaction": showInteraction(event); break;
    case "interaction_resolved":
      if (state.pending?.id !== event.id) break;
      state.pending = null;
      $("interaction-overlay").classList.add("hidden");
      syncThreadProgress();
      break;
    case "session_snapshot_required":
      // A bounded event log cannot reconstruct missing replies or approvals.
      // Reload state without submitting a prompt or restarting the task.
      if (state.sessionId && !openingSession) void openSession(state.sessionId, undefined, true);
      break;
    case "execution_state":
      if (!event.execution && state.execution && state.busy && event.lastTurnReason && event.lastTurnReason !== "incomplete") {
        // The worker finished while disconnected. Reload the transcript to recover the last replies and tool results.
        if (!openingSession) void openSession(state.sessionId, undefined, true);
        break;
      }
      if (event.execution && state.execution && event.execution.id !== state.execution.id) {
        // The bounded replay buffer may omit a newer turn's start and user message.
        if (!openingSession) void openSession(state.sessionId, undefined, true);
        break;
      }
      restoreExecution(event.execution, event.serverTime);
      if ("lastTurnFailure" in event) state.lastTurnFailure = event.lastTurnFailure;
      if ("resumableTurnId" in event) setResumableTurn(event.resumableTurnId);
      if (event.execution) { state.lastTurnReason = event.execution.reason; setBusy(!event.execution.completedAt); }
      else {
        if (event.lastTurnReason) state.lastTurnReason = event.lastTurnReason;
        if (state.busy) {
          state.lastTurnReason = event.lastTurnReason || "incomplete";
          state.pending = null;
          $("interaction-overlay").classList.add("hidden");
          for (const row of state.toolNodes.values()) {
            const label = row.querySelector(".tool-state");
            if (!["执行中", "调用中", "准备调用"].includes(label.textContent)) continue;
            label.textContent = label.textContent === "准备调用" ? "未执行" : "结果待确认";
            row.classList.remove("tool-running");
            row.classList.add("error");
          }
        }
        setBusy(false);
      }
      if ("nextPromptTurnId" in event) updateNextPromptTurn(event.nextPromptTurnId);
      break;
    case "turn_complete":
      state.lastTurnReason = event.reason;
      state.lastTurnFailure = event.lastTurnFailure || null;
      setResumableTurn(event.resumableTurnId || null);
      clearInterval(state.executionTimer);
      state.executionTimer = null;
      if (state.execution) {
        state.execution.completedAt = event.completedAt || event.timestamp || new Date(Date.now() + state.serverClockOffset).toISOString();
        state.execution.reason = event.reason;
        state.execution.timings = event.timings;
        for (const tool of state.execution.tools) updateTool(tool);
      }
      for (const row of state.toolNodes.values()) {
        const label = row.querySelector(".tool-state");
        if (["执行中", "调用中", "准备调用"].includes(label?.textContent)) { label.textContent = label.textContent === "准备调用" ? "未执行" : event.reason === "aborted" ? "已停止" : "结果待确认"; row.classList.toggle("error", label.textContent === "结果待确认"); row.classList.remove("tool-running"); }
      }
      state.pending = null;
      $("interaction-overlay").classList.add("hidden");
      finishStream(); setBusy(false); refreshSessions({ includeProjects: false }); refreshChanges();
      const card = latestChatEnergyToolCard;
      if (card?.element.isConnected && card.turnId === state.execution?.id && card.status !== "done" && card.status !== "cancelled") {
        appendTimeline(card.element);
        scrollTimeline();
      }
      syncToolGroup(true);
      if (energyThread?.sessionId === state.sessionId) energyThread.onComplete();
      updateNextPromptTurn(event.reason === "completed" ? event.nextPromptTurnId : null);
      if (event.reason && event.reason !== "completed") toast({ model_error: "模型回复中断，已完成的操作已保留", delivery_review_failed: "交付前全稿核查未通过，工作稿已保留", output_limit: "模型连续达到单次输出上限", aborted: "已停止", max_turns: "已达执行轮数上限" }[event.reason] || "本轮执行中断，请查看执行记录");
      break;
  }
}

function saveThreadDraft() {
  if (!state.sessionId) return;
  const text = $("thread-input").value;
  const tools = composerTools.getDraft("thread-input");
  if (text || tools.files.length || tools.search) threadDrafts.set(state.sessionId, { text, tools, restoredSteering: loadedSteering });
  else threadDrafts.delete(state.sessionId);
}

async function openSession(id, initialSnapshot, recovery = false, embeddedEnergy = null) {
  if (deletingSessions.has(id)) return false;
  if (!recovery && !embeddedEnergy && state.view === "energy") disconnectEnergyThread();
  if (!recovery) { composeContext++; clearTaskConflict(); clearNextPrompt(); }
  const request = { id, recovery, embeddedEnergy };
  const current = () => openingSession === request && !deletingSessions.has(id) &&
    (!embeddedEnergy || (energyThread === embeddedEnergy && state.view === "energy"));
  const previousSource = state.source;
  clearTimeout(sessionRecoveryTimer);
  sessionRecoveryTimer = null;
  openingSession = request;
  try {
    if (!recovery && state.view === "whiteboard" && !await whiteboardUI.beforeLeave()) return false;
    if (!current()) return false;
    if (state.sessionId !== id) { voiceUI.stop(); cadcraftUI.cancelTurn(); }
    if (!recovery) { state.source?.close(); state.source = null; }
    // Creation already returns the authoritative initial state. Reuse only a
    // matching snapshot; ordinary navigation/reconnect still reloads state.
    const data = initialSnapshot?.sessionId === id ? initialSnapshot : await api(`/api/sessions/${id}`);
    if (!current()) return false;
    previousSource?.close();
    state.source = null;
    sessionRecoveryAttempt = 0;
    if (modeChange && modeChange.sessionId !== id) modeChange = null;
    if (modelChange && modelChange.sessionId !== id) modelChange = null;
    if (state.sessionId !== id) {
      saveThreadDraft();
      const pending = embeddedEnergy && !state.sessionId ? readThreadDraft() : null;
      const draft = pending && (pending.text || pending.tools.files.length || pending.tools.search) ? pending : threadDrafts.get(id);
      $("thread-input").value = draft?.text || "";
      loadedSteering = draft?.restoredSteering || [];
      composerTools.setDraft("thread-input", draft?.tools);
    }
    state.sessionId = id;
    if (embeddedEnergy) mountEnergyThread(embeddedEnergy);
    state.steeringDrafts = data.draftSteering || [];
    state.temporary = data.temporary === true;
    $("thread-view").classList.toggle("temporary-thread", state.temporary);
    $("thread-privacy").classList.toggle("hidden", !state.temporary);
    $("thread-composer-workspace").textContent = shortWorkspace();
    state.model = data.model;
    receiveSessionMode(data.mode);
    customizationUI.setSessionTeam(data.team);
    syncModelSelectors();
    browserUI.restore(data.browserUrl);
    state.pending = recovery && energySurveyInteraction && data.pending?.id === energySurveyInteraction.id ? data.pending : null;
    $("interaction-overlay").classList.add("hidden");
    renderStoredMessages(data.messages, data.energyWorkbenchCards);
    for (const file of data.modelFiles || []) addModelFile(file);
    restoreExecution(data.execution, data.serverTime);
    for (const notice of data.recentNotices || []) addNotice(notice.message, notice.tone === "error");
    const lastContent = data.messages.at(-1)?.content;
    state.lastTurnFailure = data.lastTurnFailure || null;
    setResumableTurn(data.resumableTurnId || null);
    state.lastTurnReason = data.lastTurnReason || (!data.busy && Array.isArray(lastContent) && lastContent.some((block) => block.type === "tool_use" || block.type === "tool_result") ? "incomplete" : null);
    setBusy(data.busy);
    if (data.pending) showInteraction(data.pending);
    if (!recovery && !embeddedEnergy && !await setView("thread")) return false;
    if (!current()) return false;
    if (!recovery && !embeddedEnergy) history.replaceState(null, "", projectUrl({ session: id }));
    renderSessions();
    const source = new EventSource(`/api/sessions/${id}/events?workspace=${encodeURIComponent(state.workspace)}&lastEventId=${data.lastEventId || 0}`);
    state.source = source;
    source.onmessage = (message) => {
      if (state.sessionId !== id || state.source !== source) return;
      try {
        const event = JSON.parse(message.data);
        if (!openingSession?.recovery || event.type === "session_deleted") handleEvent(event);
      } catch (error) { console.error(error); }
    };
    source.onerror = () => { if (state.source === source && !state.switchingWorkspace) toast("连接中断，正在重新连接…"); };
    if (!recovery && !embeddedEnergy) $("thread-input").focus();
    updateNextPromptTurn(data.nextPromptTurnId);
    return true;
  } catch (error) {
    if (openingSession !== request) return false;
    if (recovery && error.status === 404) {
      await onSessionDeleted(id);
      return false;
    }
    if (recovery && state.sessionId === id && state.source === previousSource && (!error.status || error.status >= 500)) {
      // Keep EventSource's own reconnect alive while retrying the read-only
      // snapshot. Navigation/source changes cancel the delayed recovery.
      const delay = Math.min(5000, 250 * 2 ** Math.min(sessionRecoveryAttempt++, 5));
      sessionRecoveryTimer = setTimeout(() => {
        sessionRecoveryTimer = null;
        if (state.sessionId === id && state.source === previousSource && !openingSession && !deletingSessions.has(id)) void openSession(id, undefined, true);
      }, delay);
      toast("连接恢复中，正在重新读取任务状态…");
      return false;
    }
    if (new URLSearchParams(location.search).get("session") === id) history.replaceState(null, "", projectUrl());
    toast(error.message);
    return false;
  } finally {
    if (openingSession === request) openingSession = null;
  }
}

const energyInputDrafts = new Map();

function usesThreadComposer() {
  return state.view === "thread" || state.view === "energy" && Boolean(energyThread);
}

function readThreadDraft() {
  return { text: $("thread-input").value, tools: composerTools.getDraft("thread-input"), restoredSteering: loadedSteering };
}

function mountEnergyThread(thread) {
  const node = $("thread-view");
  threadHome ??= node.parentNode;
  threadNextSibling ??= node.nextSibling;
  if (node.parentNode !== thread.host) thread.host.append(node);
  node.classList.remove("hidden");
  if (thread.suggestedPrompt && !state.busy && !nextPromptRequest) {
    thread.promptAction.hidden = false;
    composerTools.setSuggestedPrompt("thread-input", thread.suggestedPrompt);
  }
  thread.onSession();
}

function insertEnergyPrompt() {
  const input = $("thread-input");
  if (state.view !== "energy" || !energyThread?.suggestedPrompt || input.disabled || input.readOnly || state.busy) return;
  input.focus();
  if (input.value) { toast("已保留当前草稿，清空后可填入比选提示词。"); return; }
  input.setRangeText(energyThread.suggestedPrompt, 0, 0, "end");
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function connectEnergyThread(options) {
  disconnectEnergyThread();
  updateNextPromptTurn(null);
  saveThreadDraft();
  state.source?.close();
  state.source = null;
  state.sessionId = null;
  state.pending = null;
  state.steeringDrafts = [];
  state.lastTurnFailure = state.lastTurnReason = null;
  state.model = state.selectedModel || "";
  setResumableTurn(null);
  const thread = { ...options, sessionId: null, draftKey: JSON.stringify([state.workspace, options.route]) };
  energyThread = thread;
  if (thread.suggestedPrompt) {
    const action = document.createElement("button");
    action.className = "energy-default-prompt";
    action.type = "button";
    action.textContent = "填入比选提示词 · Tab";
    action.addEventListener("click", insertEnergyPrompt);
    $("thread-input").after(action);
    thread.promptAction = action;
  }
  const pending = energyInputDrafts.get(thread.draftKey);
  $("thread-input").value = pending?.text || "";
  loadedSteering = [];
  composerTools.setDraft("thread-input", pending?.tools);
  $("thread-composer-workspace").textContent = shortWorkspace();
  $("interaction-overlay").classList.add("hidden");
  renderStoredMessages([]);
  receiveSessionMode("default");
  setBusy(false);
  syncModelSelectors();
  mountEnergyThread(thread);
  composerTools.sync();
  thread.connecting = api(thread.route).then(async ({ sessionId }) => {
    if (sessionId && energyThread === thread && state.view === "energy") {
      thread.sessionId = sessionId;
      if (!await openSession(sessionId, undefined, false, thread)) thread.sessionId = null;
    }
  }).catch(error => {
    if (energyThread === thread && error.status !== 404) toast(error.message);
  });
  return thread.connecting;
}

function disconnectEnergyThread() {
  const thread = energyThread;
  if (!thread) return;
  thread.promptAction?.remove();
  clearNextPrompt();
  if (thread.sessionId && thread.sessionId === state.sessionId) saveThreadDraft();
  else energyInputDrafts.set(thread.draftKey, readThreadDraft());
  composerTools.close();
  energyThread = null;
  if (openingSession?.embeddedEnergy === thread) openingSession = null;
  const node = $("thread-view");
  if (threadHome && node.parentNode === thread.host) {
    threadHome.insertBefore(node, threadNextSibling);
    node.classList.add("hidden");
  }
  if (thread.sessionId && state.sessionId === thread.sessionId) {
    state.source?.close();
    state.source = null;
    state.pending = null;
    $("interaction-overlay").classList.add("hidden");
    setBusy(false);
  }
}

async function ensureEnergySession(mode) {
  const thread = energyThread;
  if (!thread) return false;
  await thread.connecting;
  if (energyThread !== thread || state.view !== "energy") return false;
  if (!thread.sessionId) {
    const { sessionId } = await api(thread.route, { method: "POST", body: JSON.stringify({ model: $("thread-model-select").value || undefined, mode }) });
    if (energyThread !== thread || state.view !== "energy") return false;
    thread.sessionId = sessionId;
    if (!await openSession(sessionId, undefined, false, thread)) {
      thread.sessionId = null;
      return false;
    }
    energyInputDrafts.delete(thread.draftKey);
  }
  return energyThread === thread && state.sessionId === thread.sessionId;
}

async function submit(text, mode) {
  if (state.switchingWorkspace) return false;
  if (gatewayConnecting) { toast("正在连接本地模型，请稍候再发送。"); return false; }
  const embedded = state.view === "energy" ? energyThread : null;
  if (modeChange && usesThreadComposer()) { toast("正在切换权限模式，请稍后发送。"); return false; }
  const inputId = usesThreadComposer() ? "thread-input" : "home-input";
  if (composerSubmission || (inputId === "thread-input" && modelChange)) return false;
  const prepared = composerTools.prepare(text.trim(), inputId);
  if (!prepared) return false;
  const { input } = prepared;
  if (input.length > 50000) { toast("单条消息不能超过 50000 字符。"); return false; }
  const submission = {};
  composerSubmission = submission;
  if (inputId === "thread-input") clearNextPrompt();
  composerTools.sync();
  const request = ++submitRequest;
  let context = composeContext;
  const current = () => request === submitRequest && context === composeContext;
  try {
    if (embedded) {
      const attachment = prepared.filePaths.length === 1 && /\.(pdf|xlsx)$/iu.test(prepared.filePaths[0]) ? prepared.filePaths[0] : undefined;
      // Classify only the user's instruction. Workbook excerpts can contain unrelated text or instructions.
      const instruction = text.trim();
      if (instruction && !state.busy && !loadedSteering.length && instruction.length <= 1200 && embedded.onStudy &&
          (!prepared.filePaths.length || attachment || instruction === embedded.suggestedPrompt)) {
        if (prepared.filePaths.length && !attachment) { toast("本地比选请一次选择一份测算工作簿或审计 PDF。"); return false; }
        const intent = await embedded.onStudy(instruction, attachment);
        if (!current() || energyThread !== embedded || intent.kind === "cancelled") return false;
        if (intent.kind === "clarify") { toast(intent.question); return false; }
        if (intent.kind === "study") {
          if ($(inputId).value === text) $(inputId).value = "";
          prepared.consume();
          return true;
        }
      }
      if (!await ensureEnergySession($("thread-mode-select").value) || energyThread !== embedded || state.view !== "energy") return false;
      context = composeContext;
      embedded.onSubmit();
    } else if (!state.sessionId || state.view !== "thread") {
      const created = await api("/api/sessions", { method: "POST", body: JSON.stringify({ mode, model: state.selectedModel || undefined, team: $("home-team").value }) });
      if (!current()) return false;
      if (!(await openSession(created.sessionId, created.snapshot))) return false;
      context = composeContext;
    }
    const sessionId = state.sessionId;
    const steering = inputId === "thread-input" && state.busy;
    const restoredSteering = inputId === "thread-input" && loadedSteering.length ? loadedSteering : undefined;
    const energySurveyFiles = embedded && prepared.filePaths.length ? prepared.filePaths : undefined;
    if (steering && energySurveyFiles) {
      toast("请等当前合同能源对话结束后发送附件。");
      return false;
    }
    if (steering) {
      const result = await api(`/api/sessions/${sessionId}/messages`, { method: "POST", body: JSON.stringify({ text: input, steering: true, restoredSteering }) });
      if (current() && result.steering) toast("已追加到当前任务。");
    } else {
      const cadcraftChannel = await cadcraftUI.prepareTurn();
      if (!current() || sessionId !== state.sessionId) { cadcraftUI.cancelTurn(); return false; }
      try {
        await api(`/api/sessions/${sessionId}/messages`, { method: "POST",
          body: JSON.stringify({ text: input, cadcraftChannel, restoredSteering, energySurveyFiles }) });
        cadcraftUI.startTurn(cadcraftChannel);
      } catch (error) {
        cadcraftUI.cancelTurn();
        throw error;
      }
    }
    if (!current()) return false;
    clearTaskConflict();
    if ($(inputId).value === text) $(inputId).value = "";
    if (restoredSteering) { loadedSteering = []; syncThreadProgress(); }
    prepared.consume();
    return true;
  } catch (error) {
    if (!current()) return false;
    if (inputId === "home-input" && state.view === "thread") {
      composerTools.move("home-input", "thread-input");
      $("thread-input").value = text;
      $("home-input").value = "";
      composerTools.sync();
    }
    if (error.conflict) showTaskConflict(error.conflict);
    toast(error.message); return false;
  } finally {
    if (composerSubmission === submission) { composerSubmission = null; composerTools.sync(); }
  }
}

async function refreshSessions({ includeProjects = true } = {}) {
  const request = ++sessionListRequest, epoch = workspaceEpoch;
  try {
    const data = await api("/api/bootstrap");
    if (request !== sessionListRequest) return;
    state.sessions = data.sessions;
    if (state.workspace && state.workspace !== data.workspace) composerTools.workspaceChanged();
    state.workspace = data.workspace;
    const whiteboardWorkspaceChanged = await whiteboardUI.workspaceChanged(state.workspace);
    if (request !== sessionListRequest || epoch !== workspaceEpoch) return;
    if (whiteboardWorkspaceChanged && state.view === "whiteboard") void whiteboardUI.open();
    const visualizationWorkspaceChanged = visualizationUI.workspaceChanged(state.workspace);
    if (visualizationWorkspaceChanged && state.view === "visualization") void visualizationUI.open();
    if (state.view === "energy") energyUI.workspaceChanged();
    await workspaceFiles.workspaceChanged(state.workspace);
    if (request !== sessionListRequest || epoch !== workspaceEpoch) return;
    if (!state.sessionId) state.model = data.model;
    state.version = data.version;
    $("home-mode").value = data.defaultMode || "default";
    if (data.storageUnavailable && !state.storageWarningShown) {
      toast("会话目录暂时无法读取；当前进程中的对话仍可使用。");
      state.storageWarningShown = true;
    }
    if (!data.storageUnavailable) state.storageWarningShown = false;
    $("workspace-name").textContent = shortWorkspace();
    $("workspace-path").textContent = state.workspace;
    $("workspace-path").title = state.workspace;
    $("composer-workspace").textContent = shortWorkspace();
    $("hero-workspace").textContent = shortWorkspace();
    $("version-label").textContent = `v${state.version}`;
    $("about-workspace").textContent = state.workspace;
    $("about-model").textContent = modelLabel(state.model);
    $("about-version").textContent = "v" + state.version + (data.build
      ? " · " + data.build.revision + " · " + new Date(data.build.time).toLocaleString() + (data.build.matched ? "" : " · 网页已变化，请重新构建")
      : "");
    renderSessions();
    if (includeProjects) void refreshProjectChats();
  } catch (error) {
    if (error.code === "workspace_not_open" && state.workspace && request === sessionListRequest && epoch === workspaceEpoch) {
      // A saved project URL can outlive its account or directory. Recover only
      // bootstrap; ordinary operations must never fall through to another project.
      workspaceEpoch++;
      submitRequest++;
      clearOpenSession();
      state.workspace = "";
      state.sessions = [];
      projectChatsRequest++;
      projectChats = [];
      projectExpansion.clear();
      fullProjectLists.clear();
      state.changes = [];
      state.selectedModel = "";
      state.availableModels = [];
      state.model = "";
      workspaceSessions.clear();
      workspaceDrafts.clear();
      threadDrafts.clear();
      composerTools.workspaceChanged();
      $("home-input").value = "";
      $("thread-input").value = "";
      $("timeline").replaceChildren();
      $("diff-view").classList.add("hidden");
      renderSessions();
      renderChanges();
      // Preserve any unavailable whiteboard's local scene for later export.
      state.view = "tasks";
      await setView("tasks");
      await refreshSessions();
      if (!state.workspace) return;
      await Promise.all([refreshChanges(), refreshModels(), customizationUI.refreshTeams(), customizationUI.refreshPreferences()]);
      toast("原工作文件夹不可用，已返回默认项目，请重新选择工作文件夹。");
      return;
    }
    toast(`无法连接 CCAGENT Web：${error.message}`);
  }
}

async function refreshProjectChats() {
  const request = ++projectChatsRequest;
  try {
    const { projects } = await api("/api/workspaces/chats");
    if (request !== projectChatsRequest || !Array.isArray(projects)) return;
    projectChats = projects;
    renderSessions();
  } catch { /* The visible project's bootstrap list remains usable. */ }
}

async function refreshChanges() {
  try { state.changes = (await api("/api/changes")).files; renderChanges(); }
  catch (error) { toast(error.message); }
}

function clearOpenSession() {
  saveThreadDraft();
  updateNextPromptTurn(null);
  cadcraftUI.cancelTurn();
  openingSession = null;
  clearTimeout(sessionRecoveryTimer);
  sessionRecoveryTimer = null;
  sessionRecoveryAttempt = 0;
  composeContext++;
  clearTaskConflict();
  clearStream();
  $("thread-input").value = "";
  composerTools.setDraft("thread-input");
  voiceUI.stop();
  browserUI.restore(null);
  state.source?.close();
  state.source = null;
  clearInterval(state.executionTimer);
  state.executionTimer = null;
  state.execution = null;
  state.executionNode = null;
  state.toolGroupNode = null;
  state.sessionId = null;
  modeChange = null;
  modelChange = null;
  composerSubmission = null;
  loadedSteering = [];
  state.steeringDrafts = [];
  syncModelSelectors();
  syncSessionMode();
  state.temporary = false;
  state.lastTurnReason = null;
  state.lastTurnFailure = null;
  setResumableTurn(null);
  state.pending = null;
  $("interaction-overlay").classList.add("hidden");
  setBusy(false);
}

async function newTask() {
  if (state.view === "whiteboard" && !await setView("tasks")) return false;
  openingSession = null;
  clearOpenSession();
  history.replaceState(null, "", projectUrl());
  renderSessions();
  setView("tasks");
  $("home-input").focus();
  return true;
}

async function selectWorkspace(folder, sessionId) {
  if (state.switchingWorkspace) return;
  state.switchingWorkspace = true;
  clearNextPrompt();
  try {
    if (!await whiteboardUI.beforeLeave()) throw new Error("画布尚未保存，请先重试保存或导出备份。");
    if (!await cadcraftUI.beforeWorkspaceChange()) return;
    const previousWorkspace = state.workspace;
    const result = await api("/api/workspaces/select", { method: "POST", body: JSON.stringify({ path: folder.trim() }) });
    if (result.workspace !== previousWorkspace) {
      if (state.sessionId) workspaceSessions.set(previousWorkspace, state.sessionId);
      workspaceDrafts.set(previousWorkspace, $("home-input").value);
      workspaceEpoch++;
      sessionListRequest++;
      projectChatsRequest++;
      submitRequest++;
      clearOpenSession();
      state.workspace = result.workspace;
      projectExpansion.set(state.workspace, true);
      cadcraftUI.workspaceChanged();
      gisUI?.workspaceChanged();
      state.sessions = [];
      state.changes = [];
      state.selectedModel = "";
      state.availableModels = [];
      state.model = "";
      composerTools.workspaceChanged();
      $("home-input").value = workspaceDrafts.get(state.workspace) || "";
      composerTools.sync();
      $("timeline").replaceChildren();
      $("diff-view").classList.add("hidden");
      renderSessions();
      renderChanges();
      await setView("tasks");
      await Promise.all([refreshSessions(), refreshChanges(), refreshModels(), customizationUI.refreshTeams(), customizationUI.refreshPreferences()]);
      const previousSession = sessionId || result.activeSessionId || workspaceSessions.get(state.workspace);
      if (previousSession) await openSession(previousSession);
    } else if (sessionId) await openSession(sessionId);
    await workspaceFiles.workspaceChanged(result.workspace, true);
    toast(result.warning || `已在 ${shortWorkspace()} 中工作；其他项目中的任务会继续执行`);
  } finally {
    state.switchingWorkspace = false;
    requestNextPrompt();
  }
}

async function openCadWorkbench() {
  const epoch = workspaceEpoch;
  if (state.switchingWorkspace) return false;
  if (!["tasks", "thread"].includes(state.view) && !await setView(state.sessionId ? "thread" : "tasks")) return false;
  if (epoch !== workspaceEpoch || state.switchingWorkspace) return false;
  cadcraftUI.show(true);
  workspaceFiles.setView("cadcraft");
  document.querySelector('.rail-button[data-view="tasks"]').classList.remove("selected");
  return true;
}

async function openCadDrawing(path, button, workspace = state.workspace, epoch = workspaceEpoch) {
  const isCurrent = () => epoch === workspaceEpoch && workspace === state.workspace && !state.switchingWorkspace;
  if (!isCurrent() || button.disabled) return;
  button.disabled = true;
  try {
    if (!await openCadWorkbench() || !isCurrent()) return;
    showCadGis(false);
    await cadcraftUI.openWorkspaceDrawing(path);
  } catch (error) {
    if (isCurrent()) toast(error.message);
  } finally { button.disabled = false; }
}

function installHandlers() {
  $("cadcraft-entry").addEventListener("click", openCadWorkbench);
  $("cadcraft-gis").addEventListener("click", () => { if (!state.switchingWorkspace) void showCadGis(!cadGisOpen); });
  $("cadcraft-space-syntax").addEventListener("click", event => {
    if (!cadGisOpen) return;
    showCadGis(false);
    if (!$("cadcraft-syntax-panel").hidden) event.stopImmediatePropagation();
  }, true);
  document.addEventListener("ccagent:official-services", () => customizationUI.openOfficial());
  document.addEventListener("ccagent:models-changed", () => { state.selectedModel = ""; void refreshModels(); });
  $("temporary-chat").addEventListener("click", async () => {
    if (state.switchingWorkspace) return;
    try {
      const created = await api("/api/sessions", { method: "POST", body: JSON.stringify({ temporary: true, mode: "default", model: state.selectedModel || undefined }) });
      await openSession(created.sessionId, created.snapshot);
    } catch (error) { toast(error.message); }
  });
  $("new-task").addEventListener("click", newTask);
  $("rail-new-task").addEventListener("click", newTask);
  $("brand-home").addEventListener("click", newTask);
  $("surface-chat").addEventListener("click", () => setComposeMode("chat"));
  $("surface-work").addEventListener("click", () => setComposeMode("work"));
  $("home-plugins").addEventListener("click", () => setView("plugins"));
  $("home-file").addEventListener("click", () => void workspaceFiles.open());
  $("context-workspace").addEventListener("click", () => void workspacePicker.open());
  $("thread-workspace-select").addEventListener("click", () => void workspacePicker.open());
  $("workspace-project").addEventListener("click", () => void workspacePicker.open());
  $("feature-sidebar-close").addEventListener("click", () => $("feature-sidebar").classList.remove("open"));
  $("feature-new-schedule").addEventListener("click", () => { $("schedule-title").focus(); $("schedule-title").scrollIntoView({ block: "center" }); });
  $("feature-library-nav").querySelectorAll("[data-library-kind]").forEach((button) => button.addEventListener("click", () => {
    $("feature-library-nav").querySelectorAll("[data-library-kind]").forEach((item) => item.classList.toggle("selected", item === button));
    $("library-filters").querySelector(`[data-kind="${button.dataset.libraryKind}"]`)?.click();
  }));
  $("feature-memory-chats").addEventListener("click", () => $("memory-session-list").scrollIntoView({ block: "start" }));
  $("feature-memory-files").addEventListener("click", () => $("memory-file-list").scrollIntoView({ block: "start" }));
  $("workspace-entry").addEventListener("click", () => setView("about"));
  $("cloudtv-entry").addEventListener("click", () => setView("cloudtv"));
  $("energy-entry").addEventListener("click", () => setView("energy"));
  $("sidebar-open").addEventListener("click", () => {
    if (cadcraftUI.visible()) { $("sidebar").classList.toggle("open"); return; }
    const shell = document.querySelector(".app-shell");
    if (shell.classList.contains("sidebar-collapsed")) shell.classList.remove("sidebar-collapsed");
    else $(["plugins", "skills", "agents", "mcp", "teams"].includes(state.view) ? "customize-sidebar" : ["schedules", "library", "memory"].includes(state.view) ? "feature-sidebar" : "sidebar").classList.add("open");
    refreshSidebarSize();
  });
  $("sidebar-toggle").addEventListener("click", () => {
    document.querySelector(".app-shell").classList.toggle("sidebar-collapsed");
    refreshSidebarSize();
  });
  $("sidebar-close").addEventListener("click", () => $("sidebar").classList.remove("open"));
  document.querySelectorAll(".rail-button[data-view]").forEach((button) => button.addEventListener("click", () => { if (button.dataset.view === "tasks") newTask(); else setView(button.dataset.view); }));
  document.querySelectorAll(".activity-tab").forEach((button) => button.addEventListener("click", () => { state.activity = button.dataset.activity; renderActivity(); }));
  $("home-form").addEventListener("submit", (event) => { event.preventDefault(); submit($("home-input").value, $("home-mode").value); });
  $("thread-form").addEventListener("submit", (event) => { event.preventDefault(); void submit($("thread-input").value); });
  $("thread-continue").addEventListener("click", async () => {
    const button = $("thread-continue"), sessionId = state.sessionId, resumeTurnId = state.resumableTurnId;
    if (!sessionId || !resumeTurnId || state.busy || button.disabled || button.hidden) return;
    button.disabled = true;
    const text = "继续上次未完成的任务。请沿用对话中已完成的工具结果，从中断处继续；如果某项操作的结果未知，请先核对再决定下一步。" +
      (state.lastTurnReason === "approval_expired" ? "上次等待的审批已经失效。如果仍需执行该操作，请重新发起工具调用并遵守当前权限规则。" : "");
    try {
      await api(`/api/sessions/${sessionId}/messages`, { method: "POST", body: JSON.stringify({
        resumeTurnId, text,
      }) });
    } catch (error) {
      if (state.sessionId !== sessionId) return;
      if (error.code === "STALE_RESUME") {
        setResumableTurn(null);
        syncThreadProgress();
        void openSession(sessionId, undefined, true);
        toast(error.message);
        return;
      }
      button.disabled = false;
      if (error.conflict) showTaskConflict(error.conflict);
      toast(error.message);
    }
  });
  $("home-model").addEventListener("change", (event) => { state.selectedModel = event.target.value; syncModelSelectors(); });
  $("thread-model-select").addEventListener("change", changeSessionModel);
  const threadMode = $("thread-mode-select"), interactionMode = $("interaction-mode-select");
  interactionMode.replaceChildren(...Array.from(threadMode.options, option => option.cloneNode(true)));
  for (const select of [threadMode, interactionMode]) select.addEventListener("change", changeSessionMode);
  for (const input of [$("home-input"), $("thread-input")]) {
    input.addEventListener("keydown", (event) => {
      if (!event.defaultPrevented && event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        input.closest("form").requestSubmit();
      }
    });
  }
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); newTask(); }
    if (event.key === "Escape" && event.target !== interactionMode && !$("interaction-overlay").classList.contains("hidden")) answerInteraction(false);
    if (event.key === "Escape") workspacePicker.close();
  });
  $("refresh-all").addEventListener("click", () => { if (state.view === "whiteboard") void whiteboardUI.open(); else if (state.view === "cloudtv") cloudTVUI.refresh(); else if (["teams", "settings", "power-settings"].includes(state.view)) void customizationUI.open(state.view); else if (["plugins", "skills", "agents", "mcp"].includes(state.view)) void pluginUI.refresh(); else if (state.view === "library") void libraryUI.refresh(); else if (state.view === "memory") void memoryUI.refresh(); else if (state.view === "schedules") void schedulesUI.refresh(); else { refreshSessions(); refreshChanges(); void workspaceFiles.refresh(); } });
  $("activity-refresh").addEventListener("click", refreshChanges);
  $("close-diff").addEventListener("click", () => $("diff-view").classList.add("hidden"));
  $("stop-button").addEventListener("click", async () => {
    if (!state.sessionId) return;
    const sessionId = state.sessionId;
    $("stop-button").disabled = true;
    try {
      const request = api(`/api/sessions/${sessionId}/interrupt`, { method: "POST", body: "{}" });
      cadcraftUI.cancelTurn();
      const result = await request;
      if (state.sessionId === sessionId && result.interrupted && state.model?.startsWith("ccagent:")) {
        addNotice("已请求停止。已发出的官方服务调用仍会按可核实用量结算。请在“官方服务设置 → 调用与费用明细”核对原请求状态；查询不会新增消费。");
      }
    }
    catch (error) { toast(error.message); }
    finally { $("stop-button").disabled = false; }
  });
  $("interaction-deny").addEventListener("click", () => answerInteraction(false));
  $("interaction-allow").addEventListener("click", () => answerInteraction(true));
  $("interaction-return").addEventListener("click", () => {
    $("interaction-overlay").classList.add("hidden");
    syncThreadProgress();
    $("thread-input").focus();
  });
  $("thread-interaction").addEventListener("click", () => {
    if (!state.pending) return;
    if (energySurveyInteraction?.id === state.pending.id) {
      energySurveyInteraction.card.open();
      return;
    }
    if (parkingInteraction?.id === state.pending.id) {
      parkingInteraction.card.element.scrollIntoView({ block: "nearest" });
      parkingInteraction.card.element.querySelector("select, input")?.focus();
      return;
    }
    $("interaction-overlay").classList.remove("hidden");
    syncThreadProgress();
    $("interaction-return").focus();
  });
  $("thread-steering-drafts").addEventListener("click", () => {
    if (!state.steeringDrafts?.length || loadedSteering.length) return;
    const input = $("thread-input");
    if (input.value.trim()) { toast("请先发送或清空正在编辑的内容。"); input.focus(); return; }
    loadedSteering = [state.steeringDrafts[0]];
    input.value = loadedSteering[0];
    input.dispatchEvent(new Event("input", { bubbles: true }));
    syncThreadProgress();
    input.focus();
  });
}

const pluginUI = createPluginUI({ api, toast, navigate: setView, editAgent: (agent) => customizationUI.agentEditor(agent) });
$("feature-schedule-list").append($("schedule-list"));
const libraryUI = createLibraryUI({ api, toast, getWorkspace: () => state.workspace });
const memoryUI = createMemoryUI({ api, toast, onDelete: onSessionDeleted });
const schedulesUI = createSchedulesUI({ api, toast, openSession: (id) => void openSession(id) });
const browserUI = createBrowserPanel({ api, toast, getSessionId: () => state.sessionId });
const voiceUI = createVoiceUI({ submit, getBusy: () => state.busy, getMode: () => $(usesThreadComposer() ? "thread-mode-select" : "home-mode").value, toast });
const customizationUI = createCustomizationUI({ api, toast, navigate: setView, getWorkspace: () => state.workspace, getModel: () => state.selectedModel || state.model, getSessionId: () => state.sessionId, getBusy: () => state.busy, changed: async (resource) => {
  if (["agents", "skills", "mcp"].includes(resource)) await pluginUI.open(resource);
  else if (resource === "models") { state.selectedModel = ""; await refreshModels(); }
  else if (resource === "session" && state.sessionId) await openSession(state.sessionId);
  else if (resource === "settings") await customizationUI.refreshPreferences();
  else if (resource === "history") await refreshSessions();
} });
const workspacePicker = createWorkspacePicker({ api, onSelect: selectWorkspace, getWorkspace: () => state.workspace });
const workspaceFiles = createWorkspaceFiles({
  api, toast, getWorkspace: () => state.workspace, reference: (file) => composerTools.reference(file), openCadDrawing,
});
const composerTools = createComposerTools({ api, toast, getWorkspace: () => state.workspace, getInput: () => $(usesThreadComposer() ? "thread-input" : "home-input"), files: workspaceFiles, chooseWorkspace: () => workspacePicker.open(), navigate: setView,
  canSend: (id) => !composerSubmission && (id !== "thread-input" || !modelChange), canUseVoice: () => !state.busy,
  getExtraTools: id => id === "thread-input" && state.view === "energy" && energyThread ? energyUI.composerTools() : [] });
const cloudTVUI = createCloudTVUI({ onBack: () => {
  setView(state.sessionId ? "thread" : "tasks");
  if (state.sessionId) history.replaceState(null, "", projectUrl({ session: state.sessionId }));
  $(state.sessionId ? "thread-input" : "home-input").focus();
} });
const energyUI = createEnergyUI({ root: $("energy-view"), api, getWorkspace: () => state.workspace,
  getModels: () => state.availableModels, getSelectedModel: () => state.model || state.selectedModel,
  agent: { connect: connectEnergyThread, disconnect: disconnectEnergyThread, send: submit, insertPrompt: insertEnergyPrompt, focus: () => $("thread-input").focus() } });
const sidebarShell = document.querySelector(".app-shell");
const sidebarHandle = $("sidebar-resizer");
const iconRail = sidebarShell.querySelector(".icon-rail");
const refreshSidebarSize = bindSplitPane({
  handle: sidebarHandle,
  container: sidebarShell,
  property: "--workspace-sidebar-width",
  storageKey: "ccagent.sidebar.width",
  direction: 1,
  bounds() {
    const min = 196;
    const mainMin = state.view === "energy" && window.innerWidth > 950 ? 600 : 350;
    const available = sidebarShell.clientWidth - iconRail.offsetWidth - sidebarHandle.offsetWidth - mainMin;
    return { min, max: Math.max(min, Math.min(440, available)), initial: 288 };
  },
});
const whiteboardUI = createWhiteboardUI({ api, toast, getWorkspace: () => state.workspace });
const cadcraftUI = createCadcraftUI({ api, getWorkspace: () => state.workspace, onShowDrawing: () => {
  if (cadGisOpen) showCadGis(false);
}, hide: () => {
  showCadGis(false);
  cadcraftUI.show(false);
  workspaceFiles.setView(state.view);
  document.querySelector('.rail-button[data-view="tasks"]').classList.add("selected");
} });
window.ccagentBeforeAccountChange = async () => await whiteboardUI.beforeLeave() && await cadcraftUI.beforeWorkspaceChange();
const visualizationUI = createVisualizationUI({ api, toast, getWorkspace: () => state.workspace, onAnalyze: ({ dataset, analysis }) => {
  newTask(); $("home-input").value = `请使用 AnalyzeData 分析当前工作文件夹的数据集 ${dataset.id}（${dataset.name} / ${dataset.sheet}）。字段映射：${JSON.stringify(analysis.config)}。筛选条件：${JSON.stringify(analysis.filters)}。请核对数据质量、解释图表趋势与异常，并给出有数据依据的建议。保留原文件，标注数据口径和源行。`; $("home-input").dispatchEvent(new Event("input", { bubbles: true })); toast("已填写分析请求，发送即可继续");
} });
installHandlers();
setComposeMode("work");
const params = new URLSearchParams(location.search);
const savedSession = params.get("session");
const earlySettings = !savedSession && ["settings", "power-settings"].includes(params.get("view"));
if (earlySettings) await setView(params.get("view"));
const queryTicket = !savedSession && !params.has("view") ? params.get("localGateway") : null;
gatewayConnecting = Boolean(queryTicket || gatewayTicketFromHash());
const startupViewRequest = viewRequest;
const startup = await Promise.allSettled([refreshSessions(), refreshChanges(), refreshModels(), customizationUI.refreshTeams(), customizationUI.refreshPreferences()]);
for (const result of startup) if (result.status === "rejected") toast(result.reason?.message || "部分工作区信息暂时无法读取，请刷新重试。");

let pendingGatewayTicket;
async function connectGateway(ticket) {
  pendingGatewayTicket = ticket;
  if (activeGatewayTicket) return;
  gatewayConnecting = true;
  while (pendingGatewayTicket) {
    activeGatewayTicket = pendingGatewayTicket;
    pendingGatewayTicket = undefined;
    const viewAtStart = viewRequest;
    try {
      const { id, name } = await api("/api/customize/local-gateway", { method: "POST", body: JSON.stringify({ ticket: activeGatewayTicket }) });
      await refreshModels();
      const available = state.availableModels.some(item => item.id === id && item.available);
      if (available && viewAtStart === viewRequest && state.view === "tasks" && !state.busy && !state.pending && !$("home-input").value.trim()) {
        state.selectedModel = id;
        syncModelSelectors();
        setComposeMode("chat");
        $("home-input").focus();
      }
      toast(available ? `已连接本地模型：${name}` : `已添加本地模型：${name}，请在网关中确认模型状态。`);
    } catch (error) { toast(error.message); }
  }
  activeGatewayTicket = undefined;
  gatewayConnecting = false;
}

function takeGatewayHash() {
  const ticket = gatewayTicketFromHash();
  if (ticket) history.replaceState(null, "", location.pathname + location.search);
  return ticket;
}
window.addEventListener("hashchange", () => {
  const ticket = takeGatewayHash();
  if (ticket) void connectGateway(ticket);
});
const gatewayTicket = takeGatewayHash() || queryTicket;
if (queryTicket && new URLSearchParams(location.search).get("localGateway") === queryTicket) history.replaceState(null, "", projectUrl());
if (gatewayTicket) await connectGateway(gatewayTicket);
else if (!earlySettings && startupViewRequest === viewRequest) {
  if (params.get("view") === "energy") await setView("energy", params.get("energyTask"));
  else if (savedSession && /^[0-9a-f-]{36}$/.test(savedSession)) await openSession(savedSession);
  else if (params.get("view") === "gis") {
    if (await setView("tasks") && await openCadWorkbench()) void showCadGis(true);
  }
  else if (["plugins", "skills", "agents", "mcp", "teams", "settings", "power-settings", "library", "memory", "schedules", "changes", "about", "visualization", "cloudtv", "whiteboard"].includes(params.get("view"))) await setView(params.get("view"));
  else setView("tasks");
}
const homePromotion = createHomePromotion({ api, isIdle: () => state.view === "tasks" && !state.busy && !state.pending && !$("home-input").value.trim() });
void homePromotion.start();
