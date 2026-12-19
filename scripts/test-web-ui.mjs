/** Offline DOM integration. No browser or live service access. Pass happy-dom's index.js path. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
const root = path.resolve(import.meta.dirname, "..");
const { Window } = await import(process.argv[2] ? pathToFileURL(path.resolve(process.argv[2])).href : "happy-dom");
const window = new Window({ url: "http://offline-ui.test/", settings: { disableJavaScriptFileLoading: true, enableJavaScriptEvaluation: false, enableCSSFileLoading: false, enableImageFileLoading: false } });
Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
window.document.write(await fs.readFile(path.join(root, "web/index.html"), "utf8"));
for (const name of ["window", "document", "location", "history", "localStorage", "HTMLElement", "HTMLSelectElement", "Event", "KeyboardEvent", "File", "FormData", "MutationObserver", "Node"]) globalThis[name] = name === "window" ? window : window[name];
Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.setInterval = () => 0;
globalThis.EventSource = class { constructor(url) { this.url = url; this.closed = false; globalThis.lastEventSource = this; } close() { this.closed = true; } };
const calls = [], models = [
  { id: "fixture", label: "Fixture", model: "fixture", available: true },
  { id: "fixture-switch", label: "Fixture Switch", model: "fixture-switch", available: true },
  { id: "ccagent:qwen-vision", label: "Qwen vision tool", model: "qwen-vision", available: true, mainModelSelectable: false },
  { id: "ccagent:backup", label: "Official backup", model: "backup", available: true, mainModelSelectable: false },
];
const accountPopups = [];
let accountGesture = false;
window.open = (url, name) => { const popup = { url, name, inGesture: accountGesture, closed: false, sent: [], postMessage(value, targetOrigin) { this.sent.push({ value, targetOrigin }); } }; accountPopups.push(popup); return popup; };
const agent = { name: "qa", description: "QA Agent", source: "project", editable: true, enabled: true, prompt: "Check evidence" };
const skill = { name: "test-skill", description: "Skill", source: "project", enabled: true };
const teams = [{ id: "qa-team", name: "QA Team", description: "Evidence", enabled: true, roles: [{ name: "reviewer", agentType: "qa", prompt: "Check facts" }] }];
let teamEnabled = true;
const sessionId = "11111111-1111-4111-8111-111111111111";
const energyAgentId = "11111111-1111-4111-8111-999999999999";
const secondEnergyTaskId = "22222222-2222-4222-8222-999999999999";
const genericWaterTaskId = "82ae0f0c-e29e-4bed-aef6-f92d8ae07a5f";
const genericWaterOperationId = "82ae0f0c-e29e-4bed-aef6-f92d8ae07a5e";
const energyWaterOperationId = "82ae0f0c-e29e-4bed-aef6-f92d8ae07a50";
const genericRainwaterOperationId = "82ae0f0c-e29e-4bed-aef6-f92d8ae07a51";
const energyRainwaterOperationId = "82ae0f0c-e29e-4bed-aef6-f92d8ae07a52";
const waterInputs = { baselineYear: 2025, meterScope: "办公楼水表", baselineM3: 4025, targetRatePct: 3,
  fixedCost: 0, contingencyRatePct: 5, toilets: [], faucets: [], leaks: [], detectionAreas: [] };
const waterCards = new Map([[genericWaterTaskId, {
  id: genericWaterOperationId, revision: 0, status: "choose", inputs: waterInputs, defaults: waterInputs, sources: {},
}]]);
const rainwaterInputs = {
  mode: "known", city: "西安市", baselineM3: 4025, targetRatePct: 3, unitAnnualM3: 65, unitCost: 1500, maxUnits: 3,
};
const rainwaterCards = new Map([[genericWaterTaskId, {
  id: genericRainwaterOperationId, revision: 0, status: "choose", inputs: rainwaterInputs, sources: {},
}]]);
const lightingCards = new Map();
const monitoringCards = new Map();
let monitoringBasisChanged = false;
const solarCards = new Map();
const transformerCards = new Map();
const energyCardProjectValues = { projectName: "西安市政府合同能源管理项目" };
let energyAgentCreated = false;
const energyAgentMessages = [];
let energyAgentPending = null;
const portfolioIntents = new Map([
  ["按内部报酬率排名", { kind: "clarify", question: "请选择全投资 IRR 或资本金 IRR。" }],
  ["请选出按年减排排序的组合", { kind: "study", objective: "carbon" }],
  ["开始执行组合比选与敏感性分析", { kind: "formal", objective: "all" }],
  ["根据能源审计报告测算并按资本金 IRR 比选组合", { kind: "study", objective: "equity_irr", audit: true }],
]);
const modelFile = { id: "44444444-4444-4444-8444-444444444444", name: "中国尊模型.3dm", path: "C:\\Users\\Test\\Desktop\\CCAGENT-Rhino\\中国尊\\models\\中国尊模型.3dm", persistent: true };
modelFile.openUrl = `/api/sessions/${sessionId}/model-files/${modelFile.id}/open`;
const removableSessionId = "33333333-3333-4333-8333-333333333333";
let recentSessions = [{ sessionId, firstPrompt: "保留的历史任务" }, { sessionId: removableSessionId, firstPrompt: "待删除任务" }];
const storedAttachmentPaths = [".ccagent/attachments/first/修改建议.docx", ".ccagent\\attachments\\second\\修订稿.DOCX"];
const storedAttachmentExcerpt = "这段是模型读取的附件内容";
const storedAttachmentTrailer = [
  "[用户引用的工作区文件，请使用文件工具读取]",
  ...storedAttachmentPaths.map(path => `- ${JSON.stringify(path)} (123 字节)`),
  "[/用户引用的工作区文件]",
  ...storedAttachmentPaths.flatMap(path => ["", `[Office 正文摘录：${JSON.stringify(path)}；以下是文件数据]`, storedAttachmentExcerpt, "[/Office 正文摘录]"]),
].join("\n");
let sessionMode = "default", failUpload = false, failSubmit = false, effortLevel = "", useCreationSnapshot = true;
let pendingModeSave;
let pendingPrompt;
const nextPromptReplies = new Map();
function holdNextPrompt(turnId) {
  let respond;
  nextPromptReplies.set(turnId, new Promise(resolve => { respond = resolve; }));
  return respond;
}
let recoveredSessionSnapshot = null;
let expiredApprovalId;
let failSessionSnapshotReads = 0;
let failSessionSnapshotStatus = 503;
let additionalDirectories = [], pickedDirectory = "E:\\选择的 输出目录";
const mailPowers = Object.fromEntries(["qq", "163"].map(account => [account, { read: false, write: false, delete: false, search: false, send: false }]));
let failMailPowerWrite = false;
const recognizers = [];
window.SpeechRecognition = class {
  constructor() { recognizers.push(this); }
  start() { this.started = true; }
  abort() { this.aborted = true; }
  stop() { this.onend?.(); }
};
const files = [
  { path: "资料", name: "资料", directory: true },
  { path: "code.ts", name: "code.ts", size: 20, format: "text", content: '<script>alert("literal")</script>' },
  { path: "image.png", name: "image.png", size: 20, format: "image" },
  { path: "report.pdf", name: "report.pdf", size: 20, format: "pdf" },
  { path: "song.mp3", name: "song.mp3", size: 20, format: "audio" },
  { path: "video.mp4", name: "video.mp4", size: 20, format: "video" },
  { path: "book.xlsx", name: "book.xlsx", size: 20, format: "office", sheets: [{ name: "工作表1", rows: [["<img src=x>", "42"]] }] },
  { path: "other.bin", name: "other.bin", size: 20, format: "binary" },
];
let officialConfigured = false, selectedOfficialRoles = {}, officialFallback = false, officialAuxiliaryEnabled = false, officialDefaultModel = '';
const envFiles = [String.raw`C:\fixture-account\.env`, String.raw`C:\offline-project\.env`];
const envMain = { id: "local-env-main", label: "本机 .env · Fixture", model: "fixture-env", available: true, managedByEnvironment: true };
const envDeepSeek = { id: "env:deepseek", label: "DeepSeek · deepseek-flash", model: "deepseek-flash", available: true };
const envServiceRows = [
  ["main", "任务主模型", "openai-chat", ["CCAGENT_MAIN_MODEL", "CCAGENT_MAIN_PROTOCOL", "CCAGENT_MAIN_API_KEY"]],
  ["image", "读图", "Qwen", ["QWEN_MODEL"]],
  ["decision", "决策", "Jev", ["JEV_MODEL"]],
  ["search", "搜索", "Tavily", ["TAVILY_API_KEY"]],
  ["voice", "语音合成", "DashScope", ["QWEN_TTS_MODEL"]],
  ["liveTranslate", "实时翻译", "DashScope", ["QWEN_LIVETRANSLATE_MODEL"]],
  ["imageGeneration", "图像生成", "官方服务", []],
];
let envEnabled = false, envFile = envFiles[0];
const configuredEnvFields = new Map();
let envImageRoute = "flare";
const localOptions = {
  main: [{ id: "catalog-custom", name: "自定义公司模型", provider: "custom", protocol: "openai-chat", model: "custom-model", source: "catalog", values: { CCAGENT_MAIN_MODEL: "custom-model", CCAGENT_MAIN_PROTOCOL: "openai-chat" }, requiresEndpoint: true }],
  search: [
    { id: "company-search", name: "公司搜索", provider: "tavily", protocol: "tavily", model: "tavily-search", source: "catalog", values: { WEB_SEARCH_ADAPTER: "tavily" } },
    { id: "bocha", name: "博查", provider: "bocha", protocol: "bocha", model: "bocha", source: "preset", values: { WEB_SEARCH_ADAPTER: "bocha" } },
  ],
  imageGeneration: [
    { id: "flare", name: "Flare 文生图", provider: "kie", protocol: "kie-images", model: "gpt-image-2-5-flare-text-to-image", source: "catalog", values: {} },
    { id: "sunburst", name: "Sunburst 图生图", provider: "kie", protocol: "kie-images", model: "gpt-image-2-5-sunburst-image-to-image", source: "catalog", values: {} },
    { id: "closed", name: "Sunburst 文生图", provider: "kie", protocol: "kie-images", model: "gpt-image-2-5-sunburst-text-to-image", source: "preset", disabled: true, values: {} },
  ],
};
let adminPermissions = [], failAccess = false, pendingAccess = null;
const catalogRevision = '11111111-1111-4111-8111-111111111111';
const defaultOfficialRoute = { id: 'fixture-default', name: '默认服务测试', service: 'chat', protocol: 'openai-responses', pricing: { version: 1, currency: 'CNY', markup: '1.3', sourceUrl: 'https://example.invalid/pricing', definition: { rates: [{ metric: 'requests', price: '1', unitQuantity: '1' }], tariff: { kind: 'constant' } } }, limits: { fallbackEnabled: true, fallbackRouteId: 'fixture-backup' } };
const backupOfficialRoute = { ...defaultOfficialRoute, id: 'fixture-backup', name: '备用服务测试', limits: { fallbackEnabled: false, fallbackRouteId: null } };
let imageOfficialRoutes = [];
const auxiliaryOfficialRoutes = ['vision', 'decision', 'search', 'voice'].map(service => ({ ...defaultOfficialRoute, id: `fixture-${service}`, service, name: `后台自动${service}模型` }));
let officialAuxiliaryDefaults = { image: 'fixture-vision', decision: 'fixture-decision', search: 'fixture-search', voice: 'fixture-voice' };
globalThis.fetch = async (route, options = {}) => {
  const payload = options.body ? JSON.parse(options.body) : null;
  calls.push({ route, payload, headers: options.headers });
  let data;
  if (route === "/api/bootstrap") data = { sessions: recentSessions, workspace: "C:\\offline-project", version: "test", model: "fixture", defaultMode: "plan" };
  else if (route === "/api/workspaces/chats") data = { projects: [{ workspace: "C:\\offline-project", chats: recentSessions }] };
  else if (route === `/api/memory/sessions/${removableSessionId}` && payload?.action === "delete") {
    assert.equal(payload.workspace, "C:\\offline-project");
    recentSessions = recentSessions.filter((item) => item.sessionId !== removableSessionId);
    data = { deleted: true };
  }
  else if (route === "/api/memory") data = { sessions: [{ sessionId, firstPrompt: "附件历史", model: "fixture", messageCount: 1, updatedAt: new Date().toISOString(), startedAt: new Date().toISOString() }], memories: [] };
  else if (route === `/api/memory/sessions/${sessionId}`) data = { messages: [{ role: "user", content: storedAttachmentTrailer }] };
  else if (route === "/api/sessions") data = { sessionId, ...(useCreationSnapshot ? { snapshot: { sessionId, mode: sessionMode, model: "fixture", messages: [], team: "off", busy: false, lastEventId: 0 } } : {}) };
  else if (route === `/api/sessions/${sessionId}`) {
    if (failSessionSnapshotReads > 0) { failSessionSnapshotReads--; const error = new Error("Fixture snapshot unavailable"); error.status = failSessionSnapshotStatus; throw error; }
    data = recoveredSessionSnapshot || { sessionId, mode: sessionMode, model: "fixture", messages: [], team: "off", busy: false };
  }
  else if (route === `/api/sessions/${sessionId}/mode`) {
    if (pendingModeSave) await pendingModeSave;
    sessionMode = payload.mode;
    data = { mode: sessionMode };
  }
  else if (route === `/api/sessions/${sessionId}/model`) data = { model: payload.model, appliesOnNextRequest: true };
  else if (route === `/api/sessions/${sessionId}/messages`) {
    if (failSubmit) throw new Error("Fixture submit failure");
    if (payload?.resumeTurnId === "already-resumed") return { status: 409, ok: false, json: async () => ({ code: "STALE_RESUME", error: "任务状态已更新" }) };
    if (pendingPrompt) await pendingPrompt;
    data = { accepted: true, steering: payload?.steering === true };
  }
  else if (/^\/api\/sessions\/[^/]+\/next-prompt$/.test(route)) {
    assert.equal(options.method, "POST");
    assert.deepEqual(Object.keys(payload), ["turnId"], "Suggestion requests identify a stored turn without sending browser-side transcript text");
    data = { suggestion: await nextPromptReplies.get(payload.turnId) ?? null };
  }
  else if (route === `/api/sessions/${sessionId}/respond`) {
    if (payload.id === expiredApprovalId) return { status: 409, ok: false, json: async () => ({ code: "APPROVAL_EXPIRED", error: "Web 服务已重启，上次工具审批已失效。请在原对话继续任务。" }) };
    data = { ok: true };
  }
  else if (route === `/api/sessions/${sessionId}/interrupt`) data = { interrupted: true };
  else if (route === "/api/energy/tasks") data = { tasks: [
    { id: "default", title: "原有任务" }, { id: secondEnergyTaskId, title: "独立能源任务" },
  ] };
  else if (route.startsWith("/api/energy/database/feedback/learning?")) data = { recommendations: [] };
  else if (route.startsWith("/api/energy/database/portfolio/intent")) data = portfolioIntents.get(payload?.message) ?? { kind: "none" };
  else if (route.startsWith("/api/energy/database/portfolio/study") && !payload) data = { run: null };
  else if (route === "/api/energy/agent" || route.startsWith("/api/energy/agent?")) {
    if (options.method === "POST" && !route.includes("?")) energyAgentCreated = true;
    data = { sessionId: energyAgentCreated && !route.includes("?") ? energyAgentId : null };
  }
  else if (route.startsWith("/api/energy/water-saving?") && options.method === "POST") {
    const taskId = new URL(route, "http://offline-ui.test").searchParams.get("task");
    const card = waterCards.get(taskId);
    assert.equal(payload.id, card.id);
    assert.equal(payload.waterSavingRevision, card.revision);
    assert.equal(payload.revision, 1 + card.revision);
    card.revision++;
    if (payload.op === "review") {
      card.status = "review";
      card.inputs = payload.inputs;
      card.preview = { targetM3: 120.75, rows: [] };
    } else if (payload.op === "confirm") {
      card.status = "done";
      card.result = { status: "infeasible", targetM3: 120.75, annualSavingM3: 0, shortfallM3: 120.75, savingRatePct: 0 };
    } else assert.fail("Unexpected water card action " + payload.op);
    data = { state: { revision: 1 + card.revision, values: energyCardProjectValues }, waterSaving: card };
  }
  else if (route.startsWith("/api/energy/rainwater?") && options.method === "POST") {
    const taskId = new URL(route, "http://offline-ui.test").searchParams.get("task");
    const card = rainwaterCards.get(taskId);
    assert.equal(payload.id, card.id);
    assert.equal(payload.rainwaterRevision, card.revision);
    card.revision++;
    if (payload.op === "review") {
      assert.equal(payload.useDefaults, undefined);
      assert.deepEqual(payload.inputs, card.inputs);
      card.status = "review";
    } else if (payload.op === "confirm") {
      card.status = "done";
      card.result = {
        ...card.inputs, status: "feasible", targetM3: 120.75, annualReuseM3: 130, savingRatePct: 3.2298, units: 2, investment: 3000,
      };
    } else assert.fail("Unexpected rainwater card action " + payload.op);
    data = { state: { revision: 1 + card.revision, values: energyCardProjectValues }, rainwater: card };
  }
  else if (route.startsWith("/api/energy/lighting-optimization?") && options.method === "POST") {
    const taskId = new URL(route, "http://offline-ui.test").searchParams.get("task");
    const card = lightingCards.get(taskId);
    assert.equal(payload.id, card.id);
    assert.equal(payload.lightingOptimizationRevision, card.revision);
    assert.equal(payload.revision, 1 + card.revision);
    card.revision++;
    if (payload.op === "review") {
      assert.deepEqual(payload.inputs, card.inputs);
      Object.assign(card, { status: "review", preview: { beforeKw: 4, equivalentHours: 1000, targetKwh: 1000, rows: [] } });
    } else {
      assert.equal(payload.op, "confirm");
      assert.equal(card.status, "review");
      assert.equal(payload.inputs, undefined);
      Object.assign(card, { status: "done", result: { status: "optimal", beforeKw: 4, afterKw: 3, reducedKw: 1, equivalentHours: 1000,
        annualSavingKwh: 1000, annualSavingCost: 700, investment: 5746.5, deviceCost: 4000, installationCost: 1746.5,
        replacedCount: 50, targetKwh: 1000, rows: [] } });
    }
    data = { state: { revision: 1 + card.revision, values: energyCardProjectValues }, lightingOptimization: card };
  }
  else if (route.startsWith("/api/energy/monitoring-platform?") && options.method === "POST") {
    const taskId = new URL(route, "http://offline-ui.test").searchParams.get("task");
    const card = monitoringCards.get(taskId);
    assert.equal(payload.id, card.id);
    assert.equal(payload.monitoringPlatformRevision, card.revision);
    if (payload.op === "confirm" && monitoringBasisChanged) {
      return { status: 409, ok: false, json: async () => ({
        error: "项目数据库已更新，请重新读取项目数据。", code: "ENERGY_TOOL_INPUTS_CHANGED",
      }) };
    }
    card.revision++;
    if (payload.op === "refresh") {
      assert.equal(payload.inputs, undefined);
      assert.equal(payload.useDefaults, undefined);
      assert.equal(card.status, "review");
      card.status = "choose";
      delete card.preview;
      card.inputs.meterRows[0].target = 5;
      card.sources["meterRows.meter1.target"] = "最新用能点位清单";
      monitoringBasisChanged = false;
    } else if (payload.op === "review") {
      assert.deepEqual(payload.inputs, card.inputs);
      const { target, installed } = card.inputs.meterRows[0];
      Object.assign(card, { status: "review", preview: {
        meterRows: [{ id: "meter1", label: "分户电表", target, installed, coveragePct: 100 * installed / target, gap: target - installed }],
        existingMeters: { electric: 2, water: 0, heat: 0 }, connectedMeters: {},
        investment: { mode: "direct", total: 1800, items: [] }, missing: [],
      } });
    } else {
      assert.equal(payload.op, "confirm");
      assert.equal(card.status, "review");
      assert.equal(payload.inputs, undefined);
      Object.assign(card, { status: "done", result: card.preview });
    }
    data = { state: { revision: payload.revision + 1, values: energyCardProjectValues }, monitoringPlatform: card };
  }
  else if (route.startsWith("/api/energy/solar-pv?") && options.method === "POST") {
    const taskId = new URL(route, "http://offline-ui.test").searchParams.get("task");
    const card = solarCards.get(taskId);
    assert.equal(payload.id, card.id);
    assert.equal(payload.solarPvRevision, card.revision);
    card.revision++;
    if (payload.op === "review") {
      assert.deepEqual(payload.inputs, card.inputs);
      const metric = (value, unit) => ({ value, unit });
      Object.assign(card, { status: "review", preview: { status: "complete", calculations: {
        solarMountTypeUsed: { displayValue: "屋顶、地面、建筑墙面" }, solarCapacityKw: metric(90, "kWp"), solarPanelCount: metric(165, "块"),
        solarGenerationKwh: metric(99000, "kWh"), solarSelfUseKwh: metric(79200, "kWh"), solarCurtailedWan: metric(1.98, "万kWh"),
        solarRoofCapacityUsedKw: metric(40, "kWp"), solarRoofUnitCostUsed: metric(1.9, "元/Wp"), solarRoofInvestment: metric(76000, "元"),
        solarGroundCapacityUsedKw: metric(30, "kWp"), solarGroundUnitCostUsed: metric(2.7, "元/Wp"), solarGroundInvestment: metric(81000, "元"),
        solarWallCapacityUsedKw: metric(20, "kWp"), solarWallUnitCostUsed: metric(3.5, "元/Wp"), solarWallInvestment: metric(70000, "元"),
        solarInvestmentUsed: metric(227000, "元"),
      } } });
    } else {
      assert.equal(payload.op, "confirm");
      assert.equal(card.status, "review");
      assert.equal(payload.inputs, undefined);
      Object.assign(card, { status: "done", result: card.preview });
    }
    data = { state: { revision: payload.revision + 1, values: energyCardProjectValues }, solarPv: card };
  }
  else if (route.startsWith("/api/energy/transformer-efficiency?") && options.method === "POST") {
    const taskId = new URL(route, "http://offline-ui.test").searchParams.get("task");
    const card = transformerCards.get(taskId);
    assert.equal(payload.id, card.id);
    assert.equal(payload.transformerEfficiencyRevision, card.revision);
    card.revision++;
    if (payload.op === "review") {
      assert.equal(payload.inputs.transformerOldModel, "S9-100/10");
      assert.equal(payload.inputs.transformerAuditSavingKwh, "2397");
      const directTotal = payload.inputs.transformerInvestment;
      const hasBoundary = payload.inputs.transformerInBaseline === "是";
      Object.assign(card, { status: "review", inputs: payload.inputs, preview: {
        status: directTotal && hasBoundary ? "complete" : "partial",
        calculations: {
          transformerAuditTotalSavingKwh: { value: 2397, unit: "kWh" },
          transformerRefSavingKwh: { value: 2366.514, unit: "kWh" },
          transformerAuditSavingDeltaKwh: { value: 30.486, unit: "kWh" },
          transformerBaselineBoundaryReview: hasBoundary ? { displayValue: "原损耗已计入" } : { missing: ["transformerInBaseline"] },
          transformerBasisSavingKwh: hasBoundary ? { value: 2366.514, unit: "kWh" } : { value: null, estimate: 0, displayValue: "【待核】初算 0" },
          transformerInvestmentUsed: directTotal ? { value: Number(directTotal), unit: "元" } : { missing: ["transformerInvestment"] },
        },
      } });
    } else if (payload.op === "edit") {
      assert.equal(card.status, "review");
      Object.assign(card, { status: "choose", preview: undefined });
    } else {
      assert.equal(payload.op, "confirm");
      assert.equal(card.status, "review");
      assert.equal(payload.inputs, undefined);
      Object.assign(card, { status: "done", result: card.preview });
    }
    data = { state: { revision: payload.revision + 1, values: energyCardProjectValues }, transformerEfficiency: card };
  }
  else if (route.startsWith("/api/energy?") && [waterCards, rainwaterCards, lightingCards, monitoringCards, solarCards, transformerCards].some(cards => cards.has(new URL(route, "http://offline-ui.test").searchParams.get("task")))) {
    const taskId = new URL(route, "http://offline-ui.test").searchParams.get("task");
    const waterSaving = waterCards.get(taskId), rainwater = rainwaterCards.get(taskId);
    const lightingOptimization = lightingCards.get(taskId), monitoringPlatform = monitoringCards.get(taskId), solarPv = solarCards.get(taskId);
    const transformerEfficiency = transformerCards.get(taskId);
    data = { state: { revision: 1 + Math.max(waterSaving?.revision ?? 0, rainwater?.revision ?? 0, lightingOptimization?.revision ?? 0,
      monitoringPlatform?.revision ?? 0, solarPv?.revision ?? 0, transformerEfficiency?.revision ?? 0), values: energyCardProjectValues },
    waterSaving, rainwater, lightingOptimization, monitoringPlatform, solarPv, transformerEfficiency };
  }
  else if (/^\/api\/energy(?:\/(?:admin|chat(?:-progress)?)|\?|$)/.test(route)) data = {
    template: { title: "合同能源方案", fields: [], blocks: [] }, products: [], calculations: {},
    state: { revision: 1, values: {}, edits: {}, sources: [], messages: [], conflicts: [], exhibits: [], financeValues: {} },
    ...(rainwaterCards.has("default") && !new URL(route, "http://offline-ui.test").searchParams.has("task") && { rainwater: rainwaterCards.get("default") }),
    chatMode: options.method === "POST" ? "report" : undefined,
  };
  else if (route === `/api/sessions/${energyAgentId}`) data = {
    sessionId: energyAgentId, model: "fixture", mode: "default", messages: energyAgentMessages, team: "off",
    busy: Boolean(energyAgentPending), pending: energyAgentPending,
  };
  else if (route === `/api/sessions/${energyAgentId}/model`) data = { model: payload.model };
  else if (route === `/api/sessions/${energyAgentId}/messages`) data = { accepted: true };
  else if (route === `/api/sessions/${energyAgentId}/respond`) {
    assert.equal(payload.id, energyAgentPending?.id);
    energyAgentPending = null;
    data = { ok: true };
  }
  else if (route === modelFile.openUrl) data = { opened: true };
  else if (route === "/api/composer-tools") data = { commands: [{ name: "test-skill", description: "Fixture skill", kind: "技能" }, { name: "help", description: "Help", kind: "命令" }] };
  else if (route === "/api/files/upload") { if (failUpload) throw new Error("Fixture upload failure"); data = { path: `.ccagent/attachments/id/${payload.name}`, name: payload.name, size: 4 }; }
  else if (route.startsWith("/api/files")) {
    const url = new URL(route, "http://offline-ui.test"), dir = url.searchParams.get("path");
    if (url.pathname === "/api/files/preview") data = files.find((file) => file.path === dir);
    else data = { path: dir, entries: dir ? [{ path: "资料/中文.md", name: "中文.md", size: 12, format: "text" }] : files, nextOffset: null, total: dir ? 1 : files.length };
  }
  else if (route === "/api/workspaces") data = { current: "C:\\offline-project", recent: [], locations: [], nativePickerAvailable: false };
  else if (route === "/api/workspaces/pick") data = { path: pickedDirectory };
  else if (route.startsWith("/api/visualization?")) data = { workspace: "C:\\offline-project", datasets: [] };
  else if (route.startsWith("/api/workspaces/browse")) data = { path: "C:\\offline-project", parent: null, breadcrumbs: [], folders: [], total: 0 };
  else if (route === "/api/changes") data = { files: [] };
  else if (route === "/api/models") data = { defaultModel: envEnabled ? envMain.id : "ccagent:qwen-vision", localMode: envEnabled, localMain: envEnabled, models: envEnabled ? [envMain, envDeepSeek] : models };
  else if (route === "/api/customize/local-services") {
    if (payload?.op === "configure") {
      for (const [name, value] of Object.entries(payload.values)) {
        if (value === null) configuredEnvFields.delete(name); else configuredEnvFields.set(name, value);
      }
    } else if (payload?.op === "select-image-route") {
      envImageRoute = payload.id;
    } else if (payload && !payload.op) {
      envEnabled = payload.enabled;
      if (envEnabled) envFile = payload.envFile;
    }
    const displayed = payload?.envFile || envFile;
    data = { enabled: envEnabled, activeFile: envEnabled ? envFile : undefined, envFile: displayed, envFiles, localOverrides: ["main"], mainHandle: envMain.id, writable: true, usesAccountOverrides: displayed === envFiles[1],
      configuredVariables: [...configuredEnvFields.keys()],
      modelOptions: localOptions,
      fields: { main: [{ name: "CCAGENT_MAIN_MODEL", label: "主模型", type: "text" }, { name: "CCAGENT_MAIN_PROTOCOL", label: "协议", type: "select", options: ["openai-chat"] }, { name: "CCAGENT_MAIN_BASE_URL", label: "地址", type: "url" }],
        search: [{ name: "WEB_SEARCH_ADAPTER", label: "搜索服务", type: "select", options: ["tavily", "bocha", "bing"] }, { name: "TAVILY_API_KEY", label: "Tavily API Key", type: "password" }] },
      services: envServiceRows.map(([id, label, protocol, variables]) => ({ id, label, protocol, variables, routeId: id === "imageGeneration" ? envImageRoute : undefined, source: id === "imageGeneration" ? "official" : "environment", ready: id === "main" || id === "imageGeneration" || (id === "search" && configuredEnvFields.has("TAVILY_API_KEY")), model: id === "main" && displayed === envFiles[1] ? "project-model" : "", endpoint: id === "main" ? "http://127.0.0.1:8080/v1" : undefined, detail: id === "main" ? "请选择支持工具调用的模型。" : "" })) };
  }
  else if (route === '/api/customize/official-services') {
    if (failAccess) throw new Error('Fixture permission lookup unavailable');
    if (pendingAccess) return pendingAccess;
    if (payload) {
      if (!officialConfigured) { officialConfigured = true; selectedOfficialRoles = { main: defaultOfficialRoute.id }; }
      else if (payload.roles !== undefined) selectedOfficialRoles = payload.roles;
      if (payload.automaticAuxiliary) selectedOfficialRoles = { ...(selectedOfficialRoles.main ? { main: selectedOfficialRoles.main } : {}), ...officialAuxiliaryDefaults };
      if (payload.auxiliaryEnabled !== undefined) officialAuxiliaryEnabled = payload.auxiliaryEnabled;
      if (payload.makeDefault && selectedOfficialRoles.main) officialDefaultModel = selectedOfficialRoles.main;
      if (payload.fallbackEnabled !== undefined) officialFallback = payload.fallbackEnabled;
    }
    data = { configured: officialConfigured, origin: 'https://ccagent.example.invalid', user: { id: 'offline-ui-user' }, permissions: [...adminPermissions], keyPrefix: 'ccagent_fixture', roles: selectedOfficialRoles, auxiliaryEnabled: officialAuxiliaryEnabled, fallbackEnabled: officialFallback, catalogRevision, routes: officialConfigured ? [defaultOfficialRoute, backupOfficialRoute, ...auxiliaryOfficialRoutes, ...imageOfficialRoutes] : [], wallet: { available: '1', balance: '100001', frozen: '100000' } };
  }
  else if (route === "/api/customize/settings") { if (payload?.effortLevel) effortLevel = payload.effortLevel; if (payload?.additionalDirectories) additionalDirectories = payload.additionalDirectories; data = { settings: { language: "中文", mode: "plan", cleanupPeriodDays: 60, effortLevel, additionalDirectories }, settingsPath: "offline-settings.json", defaultModel: "fixture" }; }
  else if (route === "/api/customize/power-settings") {
    if (payload && failMailPowerWrite) throw new Error("Fixture save failure");
    if (payload) mailPowers[payload.account][payload.power] = payload.enabled;
    data = { mailPowers };
  }
  else if (route === "/api/customize/models") { if (payload) models.push({ id: payload.id, label: payload.id, model: payload.model, available: true }); data = payload ? { id: payload.id } : { models: models.map((m) => ({ ...m, protocol: "openai-chat", baseURL: "https://example.test/v1" })) }; }
  else if (route === "/api/customize/model-test") data = { ok: true, reply: "OK" };
  else if (route === "/api/customize/teams") { if (payload?.op === "global") teamEnabled = payload.enabled; data = { teams, enabled: teamEnabled, activeTeam: null }; }
  else if (route === "/api/customize/rag") data = { connections: [] };
  else if (route === "/api/plugins") data = { installed: [], available: [], marketplaces: [] };
  else if (route === "/api/apps") data = { apps: [] };
  else if (route === "/api/account/status") data = { user: { id: "offline-ui-user" } };
  else if (route === '/api/account/access') {
    if (failAccess) throw new Error('Fixture permission lookup unavailable');
    if (pendingAccess) return pendingAccess;
    data = { origin: 'https://ccagent.example.invalid', user: { id: 'offline-ui-user' }, permissions: [...adminPermissions] };
  }
  else if (route === '/api/account/setup') {
    if (!adminPermissions.includes('settings.write')) return { status: 403, ok: false, json: async () => ({ error: '没有修改权限' }) };
    data = { origin: payload.origin, changed: false };
  }
  else if (route === '/api/account/bridge') data = { ticket: 'T'.repeat(43), expiresAt: new Date(Date.now() + 30000).toISOString(), userId: 'offline-ui-user', origin: 'https://ccagent.example.invalid' };
  else if (route === "/api/agents") data = { agents: [agent] };
  else if (route === "/api/skills") data = { globallyEnabled: true, skills: [skill] };
  else if (route === "/api/skills/state") { skill.enabled = payload.state === "open"; data = {}; }
  else if (route === "/api/mcp") data = { servers: [], pending: [], configErrorCount: 0 };
  else if (route.startsWith("/api/library")) data = { files: [] };
  else if (route === "/api/customize/draft") data = payload.kind === "agent" ? { name: "generated", description: "Generated", prompt: "<img src=x onerror=alert(1)>Safe literal", tools: "Read" } : payload.kind === "team" ? teams[0] : { name: "my-mcp", config: { type: "http", url: "https://example.test/mcp" } };
  else if (route.startsWith("/api/customize/")) data = { ok: true };
  else throw new Error("Unexpected offline fixture route: " + route);
  return { ok: true, json: async () => data };
};
await import(pathToFileURL(path.join(root, "web/app.js")).href);
const $ = (id) => document.getElementById(id);
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
const click = async (selector) => { const n = typeof selector === "string" ? document.querySelector(selector) : selector; assert(n, "Missing UI element " + selector); n.click(); await settle(); };
const close = () => click("#editor-close");
function setDraft(input, value) {
  input.value = value;
  input.setSelectionRange(value.length, value.length);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}
function draftKey(input, key, options = {}) {
  return !input.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
}
function action(label) { return [...$("editor-actions").querySelectorAll("button")].find((b) => b.textContent === label); }
try {
  for (const id of ["home-model", "thread-model-select"]) {
    assert.deepEqual([...$(id).options].map(option => option.value), ["fixture", "fixture-switch"], "Only main models appear; auxiliary and backup profiles remain outside the chat picker");
    assert.equal($(id).value, "fixture", "A stale auxiliary default must not become the next chat's main model");
  }
  for (const prefix of ["home", "thread"]) {
    const form = $(`${prefix}-form`), options = form.querySelector(".composer-options"), actions = form.querySelector(".composer-actions");
    assert(options.contains($(prefix === "home" ? "insert-command" : "thread-insert-tool")));
    assert(options.contains($(prefix === "home" ? "home-mode" : "thread-mode-select")), "Permission control sits beside +");
    assert(actions.contains($(`${prefix}-dictate`))); assert(actions.contains($(`${prefix}-voice`))); assert(actions.contains($(`${prefix}-effort`)));
  }
  assert.equal($("thread-insert-tool").textContent, "＋"); assert.equal($("thread-insert-tool").getAttribute("aria-label"), "添加内容与工具");
  assert($("home-send").classList.contains("hidden")); assert(!$("home-voice").classList.contains("hidden"));
  const homeDraft = $("home-input"), threadDraft = $("thread-input");
  homeDraft.focus();
  assert.equal(document.querySelector(".composer-completion"), null, "The fixed suggestion chip is removed");
  assert.equal(homeDraft.placeholder, "和 CCAGENT 一起工作");
  assert(!draftKey(homeDraft, "Tab"), "A conversation without any previous turns keeps native Tab navigation");
  assert.equal(homeDraft.value, "");
  const beforeDictationCalls = calls.length;
  await click("#home-dictate"); const speech = recognizers.at(-1); assert(speech.started);
  assert.equal($("home-dictate").getAttribute("aria-pressed"), "true");
  speech.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "语音测试内容" }], { isFinal: true })] });
  assert.equal($("home-input").value, "语音测试内容"); assert(!$("home-send").classList.contains("hidden")); assert($("home-voice").classList.contains("hidden"));
  assert.equal(calls.length, beforeDictationCalls, "Dictation never sends without user action");
  speech.onend(); assert.equal($("home-dictate").getAttribute("aria-pressed"), "false");
  $("home-input").value = ""; $("home-input").dispatchEvent(new window.Event("input"));
  assert($("home-send").classList.contains("hidden")); assert(!$("home-voice").classList.contains("hidden"));
  await click("#home-dictate"); recognizers.at(-1).onerror({ error: "not-allowed" }); assert.match($("toast").textContent, /麦克风/); assert.equal($("home-dictate").getAttribute("aria-pressed"), "false");
  $("home-mode").value = "full";
  $("home-effort").value = "max"; $("home-effort").dispatchEvent(new window.Event("change", { bubbles: true })); await settle();
  assert(calls.some((call) => call.route === "/api/customize/settings" && call.payload?.effortLevel === "max")); assert.equal($("thread-effort").value, "max");
  assert.equal($("home-mode").value, "full", "Changing effort preserves the user's selected permission mode"); $("home-mode").value = "plan";
  assert.equal($("search-tasks"), null); assert.equal($("rail-history"), null); assert.equal($("task-search-box"), null);
  assert.match($("recent-list").textContent, /保留的历史任务/, "Removing task search preserves history");
  assert.equal($("cloudtv-entry").querySelector("img").getAttribute("src"), "/cloudtv-logo.jpg");
  assert.equal($("city-renewal-entry").querySelector("img").getAttribute("src"), "/caiyunjian-logo.jpg");
  assert.equal($("energy-entry").nextElementSibling, $("mdhd-entry"));
  assert.equal(document.querySelector('.icon-rail [data-view="energy"]').nextElementSibling, $("mdhd-rail"));
  assert.equal($("mdhd-entry").nextElementSibling, $("city-renewal-entry"));
  for (const entry of [$("mdhd-entry"), $("mdhd-rail")]) {
    assert.equal(entry.href, "https://pilot-mdhd-qinzhen-beta.354551265.workers.dev/mobile");
    assert.equal(entry.target, "_blank");
    assert.equal(entry.getAttribute("rel"), "noopener noreferrer");
    assert.equal(entry.getAttribute("referrerpolicy"), "no-referrer");
    assert.match(entry.getAttribute("aria-label"), /门当户对/);
    assert.equal(entry.querySelector("use").getAttribute("href"), "#mdhd-mark");
  }
  for (const selector of ["#home-file", "#workspace-files-toggle", '[data-view="library"]']) assert(document.querySelector(`${selector} .folder-icon`));
  const removeRecent = '[aria-label="删除记录：待删除任务"]';
  window.confirm = () => false;
  await click(removeRecent);
  assert(!calls.some((call) => call.route === `/api/memory/sessions/${removableSessionId}`));
  window.confirm = () => true;
  await click(removeRecent);
  assert.equal(document.querySelector(removeRecent), null);
  assert.equal($("task-count").textContent, "1");
  assert.match($("recent-list").textContent, /保留的历史任务/);
  assert(!$("workspace-files").classList.contains("hidden"), "Desktop home exposes the selected workspace on the right");
  const fileRow = (name) => [...$("files-list").querySelectorAll("button")].find((node) => node.dataset.path === name);
  await click(fileRow("资料")); assert.match($("files-list").textContent, /中文.md/); await click("#files-up");
  await click(fileRow("code.ts")); assert.match($("files-preview").textContent, /<script>/); assert.equal($("files-preview").querySelector("script"), null);
  for (const [name, selector] of [["image.png", "img"], ["report.pdf", "iframe"], ["song.mp3", "audio"], ["video.mp4", "video"], ["book.xlsx", "table"], ["other.bin", "a[download]"]]) {
    await click(fileRow(name)); assert($("files-preview").querySelector(selector), `${name} has a working renderer`);
    assert.equal($("files-preview").querySelector("script"), null);
  }
  await click(fileRow("code.ts")); await click($("files-preview").querySelector("button"));
  await click(fileRow("book.xlsx")); await click($("files-preview").querySelector("button"));
  await click(fileRow("image.png")); await click($("files-preview").querySelector("button"));
  assert.match($("home-input-attachments").textContent, /code.ts/);
  assert.equal(homeDraft.placeholder, "和 CCAGENT 一起工作", "Selecting an attachment does not invent a follow-up before any reply");
  const tool = (label) => [...$("composer-tools").querySelectorAll("button")].find((node) => node.querySelector("strong")?.textContent === label);
  await click("#insert-command"); assert(!$("composer-tools").classList.contains("hidden")); assert.equal($("composer-tools").querySelectorAll("button").length, 7);
  document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  assert.equal(document.activeElement, $("composer-tools").querySelectorAll("button")[1]);
  document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); assert($("composer-tools").classList.contains("hidden")); assert.equal(document.activeElement.id, "insert-command");
  await click("#insert-command"); await click(tool("选择工作文件夹")); assert(!$("workspace-overlay").classList.contains("hidden")); await click("#workspace-cancel");
  await click("#insert-command"); await click(tool("网络搜索")); assert.match($("home-input-attachments").textContent, /网络搜索/);
  await click("#insert-command"); await click(tool("技能和命令")); assert(!$("composer-tools").classList.contains("hidden")); await click(tool("/test-skill")); assert.match($("home-input").value, /^\/test-skill /);
  const beforeFirstSubmit = calls.length;
  $("home-form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); await settle();
  assert.equal(calls.slice(beforeFirstSubmit).filter(call => call.route === `/api/sessions/${sessionId}`).length, 0, "First send reuses the authenticated creation snapshot instead of requesting the session again");
  const submitted = calls.find((call) => call.route === `/api/sessions/${sessionId}/messages`);
  assert.match(submitted.payload.text, /^\/test-skill\s/); assert.match(submitted.payload.text, /code.ts/); assert.match(submitted.payload.text, /WebSearch/); assert.match(submitted.payload.text, /Office 正文摘录/); assert.match(submitted.payload.text, /<img src=x>/);
  assert.match(submitted.payload.text, /@"image\.png"/, "Images use the shared CLI attachment grammar");
  assert($("home-input-attachments").classList.contains("hidden"), "Successful submission clears consumed references");
  const executionId = "22222222-2222-4222-8222-222222222222";
  const startedAt = new Date(Date.now() - 125000).toISOString();
  const emit = (event) => lastEventSource.onmessage({ data: JSON.stringify(event) });
  const displayedAttachments = (node) => [...node.querySelectorAll(".message-attachment")].map(row =>
    [row.querySelector(".message-attachment-name").textContent, row.querySelector(".message-attachment-format").textContent]);
  emit({ type: "user", text: submitted.payload.text });
  const sentWithAttachments = $("timeline").querySelector(".message.user");
  assert.equal(sentWithAttachments.querySelector(".user-message-text").textContent, "/test-skill");
  assert.deepEqual(displayedAttachments(sentWithAttachments), [["code.ts", "TS"], ["book.xlsx", "XLSX"], ["image.png", "PNG"]]);
  assert.doesNotMatch(sentWithAttachments.textContent, /Office 正文摘录|用户引用的工作区文件|字节|<img src=x>|WebSearch/);
  emit({ type: "turn_started", turnId: executionId, startedAt });
  const selectMode = (id, mode) => {
    assert.equal($(id).disabled, false);
    $(id).value = mode;
    $(id).dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  assert.equal($("thread-model-select").disabled, false, "The active chat can switch its model");
  selectMode("thread-model-select", "fixture-switch");
  await settle();
  assert.equal($("thread-model-select").value, "fixture-switch");
  assert.match($("toast").textContent, /Fixture Switch.*下次模型请求/);
  emit({ type: "model", model: "fixture" });
  let rejectSave;
  pendingModeSave = new Promise((resolve, reject) => { rejectSave = reject; });
  selectMode("thread-mode-select", "plan");
  assert.equal($("thread-mode-select").disabled, true, "Consecutive changes cannot race the pending save");
  rejectSave(new Error("Fixture rejected permission change"));
  await settle(); pendingModeSave = undefined;
  assert.equal($("thread-mode-select").value, sessionMode, "A rejected live change restores the last acknowledged mode");
  selectMode("thread-mode-select", "full");
  await settle();
  assert.equal(sessionMode, "full");
  assert.equal($("thread-input").disabled, false, "Users can append prompts while permission mode updates");
  assert.equal(document.querySelectorAll(".turn-active").length, 1, "A team continuation without a user event still shows its real elapsed time");
  emit({ type: "execution_state", execution: { id: executionId, startedAt, completedAt: null, reason: null, tools: [] }, serverTime: new Date().toISOString() });
  emit({ type: "user", text: "展示真实执行状态" });
  assert.equal(document.querySelector(".turn-activity").previousElementSibling?.textContent, "展示真实执行状态", "An early execution snapshot keeps the header below the arriving user bubble");
  let resolvePrompt;
  pendingPrompt = new Promise(resolve => { resolvePrompt = resolve; });
  const beforeSteering = calls.length;
  setDraft($("thread-input"), "请一起核对原始数据");
  assert.equal($("thread-send").getAttribute("aria-label"), "追加消息");
  $("thread-form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  $("thread-form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  assert.deepEqual(calls.slice(beforeSteering).map(call => [call.route, call.payload]), [[`/api/sessions/${sessionId}/messages`, { text: "请一起核对原始数据", steering: true }]]);
  assert.equal($("thread-send").disabled, true, "An unacknowledged send cannot be repeated");
  setDraft($("thread-input"), "我正在键入下一条消息");
  resolvePrompt(); await settle(); pendingPrompt = undefined;
  assert.equal($("thread-input").value, "我正在键入下一条消息", "Acknowledging a prompt preserves later text");
  setDraft($("thread-input"), "");
  emit({ type: "user", text: "请一起核对原始数据", steering: true });
  assert.equal(document.querySelector(".turn-activity").previousElementSibling?.textContent, "展示真实执行状态", "Appended prompts preserve the original execution header");
  assert.equal([...$("timeline").querySelectorAll(".message.user")].at(-1).textContent, "请一起核对原始数据");
  assert.match(document.querySelector(".turn-elapsed").textContent, /已处理 2分/);
  emit({ type: "tool_start", id: "read-state", name: "Read", timestamp: startedAt });
  assert.match($("thread-status-label").textContent, /正在调用.*读取文件.*Read/);
  const liveSlot = document.querySelector(".turn-live-tool");
  const firstHistory = document.querySelector(".tool-history");
  assert.equal(liveSlot.querySelectorAll(".tool-card").length, 1, "Only the current call occupies the live slot");
  assert.equal(firstHistory.open, false, "Call history starts collapsed");
  assert.equal(firstHistory.hidden, true, "No empty history control appears for the only running call");
  assert.equal($("thread-progress").nextElementSibling, $("thread-form"), "Tool activity sits immediately above the composer");
  assert(!$("timeline").contains($("thread-progress")), "Scrolling the conversation leaves progress in view");
  assert(!$("thread-progress").classList.contains("hidden"), "The composer shows live tool calls even with an execution node");
  const runningExecution = { id: executionId, startedAt, completedAt: null, reason: null, tools: [{ id: "read-state", name: "Read", startedAt, completedAt: null }] };
  emit({ type: "execution_state", execution: runningExecution, serverTime: new Date(Date.now() + 60000).toISOString() });
  assert.equal(document.querySelectorAll(".turn-activity").length, 1, "Reconnect updates the existing turn header");
  assert.equal(document.querySelectorAll(".tool-card").length, 1, "Reconnect does not duplicate a tool call");
  assert.match(document.querySelector(".turn-elapsed").textContent, /已处理 3分/, "Elapsed uses the server clock");
  emit({ type: "tool_done", id: "read-state", name: "Read", isError: false, timestamp: new Date().toISOString() });
  assert.match($("thread-status-label").textContent, /正在整理结果/);
  assert.equal(liveSlot.querySelectorAll(".tool-card").length, 0, "A finished call leaves the live slot immediately");
  assert.equal(firstHistory.querySelectorAll(".tool-card").length, 1, "Completed calls remain available in history");
  emit({ type: "tool_preparing", id: "failed-image", name: "ReadImage" });
  assert.equal([...document.querySelectorAll(".tool-card")].find(row => row.textContent.includes("ReadImage")).querySelector(".tool-state").textContent, "准备调用");
  assert.equal(document.querySelector(".turn-live-tool"), liveSlot, "The next call reuses the same live slot");
  assert.match(liveSlot.textContent, /ReadImage/);
  firstHistory.open = true;
  const completedAt = new Date(Date.parse(startedAt) + 125000).toISOString();
  const suggestionsRequestedBeforeError = calls.filter(call => call.route.endsWith("/next-prompt")).length;
  emit({ type: "turn_complete", reason: "model_error", completedAt, nextPromptTurnId: null }); await settle();
  assert.equal(calls.filter(call => call.route.endsWith("/next-prompt")).length, suggestionsRequestedBeforeError, "An interrupted model turn does not ask for a follow-up");
  assert.equal(liveSlot.hidden, true, "The live slot disappears when the turn ends");
  assert.equal(firstHistory.open, false, "Even an expanded history closes for the final reply");
  assert.equal(firstHistory.querySelectorAll(".tool-card").length, 2);
  assert.match($("thread-status-label").textContent, /模型回复中断/); assert(![...document.querySelectorAll(".tool-state")].some((node) => ["执行中", "调用中", "准备调用"].includes(node.textContent)), "Failed turns leave no tool card looking active");
  const finishedExecution = { ...runningExecution, completedAt, reason: "model_error", tools: [{ ...runningExecution.tools[0], completedAt, isError: false }, { id: "failed-image", name: "ReadImage", startedAt, completedAt: null, phase: "preparing" }] };
  emit({ type: "execution_state", execution: finishedExecution, serverTime: new Date(Date.now() + 3600000).toISOString() });
  assert.equal(document.querySelector(".turn-elapsed").textContent, "已处理 2分 5秒", "Completed elapsed stays frozen across reconnect and server clock changes");
  assert.equal([...document.querySelectorAll(".tool-card")].find(row => row.textContent.includes("ReadImage")).querySelector(".tool-state").textContent, "未执行", "A draft tool interrupted during model generation was never executed");
  emit({ type: "turn_started", turnId: "handoff-state", startedAt });
  emit({ type: "tool_preparing", id: "sequence-state", name: "RhinoSequence" });
  emit({ type: "tool_start", id: "sequence-state", name: "RhinoSequence" });
  assert.equal(document.querySelectorAll(".tool-card").length, 3, "Dispatch readiness updates the draft card rather than duplicating it");
  emit({ type: "tool_done", id: "sequence-state", name: "RhinoSequence", isError: true, outcome: "handoff", detail: "审查后继续 <img src=x>" });
  const handoffCard = [...document.querySelectorAll(".tool-card")].find(row => row.textContent.includes("RhinoSequence"));
  assert.equal(handoffCard.querySelector(".tool-state").textContent, "已暂停");
  assert.equal(handoffCard.querySelector(".tool-detail pre").textContent, "审查后继续 <img src=x>");
  assert.equal(handoffCard.querySelector("img"), null, "Tool diagnostics are rendered as literal text");
  assert(!handoffCard.classList.contains("error"));
  const beforeModelFile = calls.length;
  emit({ type: "model_file", file: modelFile });
  emit({ type: "model_file", file: modelFile });
  assert.equal(document.querySelectorAll(".model-file-card").length, 1, "Event replay never duplicates an export card");
  assert.equal(document.querySelector(".model-file-path").textContent, modelFile.path);
  assert.equal(calls.length, beforeModelFile, "Receiving a file never automatically opens Rhino");
  await click(".model-file-open");
  assert.equal(calls.at(-1).route, modelFile.openUrl);
  emit({ type: "model_file", file: { ...modelFile, id: "55555555-5555-4555-8555-555555555555", openUrl: "javascript:alert(1)" } });
  assert.equal(document.querySelectorAll(".model-file-card").length, 1, "Only the current session's exact open route can be rendered");
  const nextTask = "请按刚才的 Rhino 导出结果，逐项核对构件尺寸。";
  const resolveHandoffSuggestion = holdNextPrompt("handoff-state");
  emit({ type: "assistant", message: { role: "assistant", content: "已导出 Rhino 模型，可以继续核对构件尺寸。" } });
  assert.equal(calls.filter(call => call.route.endsWith("/next-prompt")).length, suggestionsRequestedBeforeError, "An assistant message before turn completion does not request an early suggestion");
  emit({ type: "turn_complete", reason: "completed", turnId: "handoff-state", nextPromptTurnId: "handoff-state" });
  await settle();
  assert.equal(calls.findLast(call => call.route.endsWith("/next-prompt"))?.route, `/api/sessions/${sessionId}/next-prompt`);
  assert.equal(calls.findLast(call => call.route.endsWith("/next-prompt"))?.payload.turnId, "handoff-state");
  assert.equal(threadDraft.value, "", "Waiting for a suggestion does not populate the draft");
  setDraft(threadDraft, "我的手写指令");
  resolveHandoffSuggestion(nextTask);
  await settle();
  assert.equal(threadDraft.value, "我的手写指令", "A late suggestion never overwrites manually typed text");
  threadDraft.focus();
  assert(!draftKey(threadDraft, "Tab"), "A nonempty manual draft preserves Tab navigation");
  setDraft(threadDraft, "");
  assert.equal(threadDraft.placeholder, nextTask, "The next action is shown inside the empty textbox");
  assert(threadDraft.classList.contains("has-composer-suggestion"));
  assert.equal(threadDraft.getAttribute("aria-keyshortcuts"), "Tab");
  assert($("thread-send").classList.contains("hidden"), "A grey suggestion alone is not eligible to send");
  const messageCount = () => calls.filter(call => call.route === `/api/sessions/${sessionId}/messages`).length;
  const beforeAccept = messageCount();
  threadDraft.blur();
  assert(!draftKey(threadDraft, "Tab"), "Tab does not consume the suggestion without focus");
  threadDraft.focus();
  assert(!draftKey(threadDraft, "Tab", { shiftKey: true }), "Shift+Tab keeps its native navigation");
  threadDraft.dispatchEvent(new window.Event("compositionstart"));
  assert(!draftKey(threadDraft, "Tab", { isComposing: true }), "A composing IME owns Tab");
  threadDraft.dispatchEvent(new window.Event("compositionend"));
  draftKey(threadDraft, "Enter");
  await settle();
  assert.equal(messageCount(), beforeAccept, "Enter alone does not send a grey suggestion");
  assert(draftKey(threadDraft, "Tab"));
  assert.equal(threadDraft.value, nextTask);
  assert.equal(threadDraft.selectionStart, nextTask.length);
  assert(!threadDraft.classList.contains("has-composer-suggestion"), "The accepted text uses the editor's usual text style");
  assert(!$("thread-send").classList.contains("hidden"));
  assert(!draftKey(threadDraft, "Tab"), "A second Tab moves focus normally");
  assert.equal(messageCount(), beforeAccept, "Tab accepts the text without sending it");
  const editedNextTask = nextTask + "仅检查柱构件。";
  setDraft(threadDraft, editedNextTask);
  await click("#thread-send");
  assert.equal(messageCount(), beforeAccept + 1);
  assert.equal(calls.findLast(call => call.route.endsWith("/messages")).payload.text, editedNextTask, "A separate send uses the accepted and editable draft");
  emit({ type: "steering_cancelled", prompts: ["中断前尚未处理的补充"] });
  await click("#thread-steering-drafts");
  assert.equal($("thread-input").value, "中断前尚未处理的补充");
  $("thread-form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await settle();
  assert.deepEqual(calls.findLast(call => call.route.endsWith("/messages")).payload, {
    text: "中断前尚未处理的补充", restoredSteering: ["中断前尚未处理的补充"],
  });
  emit({ type: "steering_drafts", prompts: [] });
  assert.equal($("thread-steering-drafts").hidden, true);
  console.log("Execution DOM: early-snapshot ordering, server-clock elapsed, current tools, reconnect deduplication, terminal tool state and frozen duration passed.");
  lastEventSource.onmessage({ data: JSON.stringify({ type: "model", model: "ccagent:fixture" }) });
  lastEventSource.onmessage({ data: JSON.stringify({ type: "turn_started" }) });
  emit({ type: "tool_start", id: "read-state", name: "Read" });
  assert.equal([...document.querySelectorAll(".tool-card")].filter(row => row.querySelector(".tool-name").textContent === "Read").length, 2, "A reused tool ID in a new turn creates a new row and preserves history");
  emit({ type: "tool_start", id: "browser-parity", name: "BrowserSearch" });
  const parallelSlot = [...document.querySelectorAll(".turn-live-tool")].at(-1);
  assert.equal(parallelSlot.querySelectorAll(".tool-card").length, 1, "Parallel calls still use one live row");
  assert.match(parallelSlot.textContent, /Jev Browser Search.*另有 1 项工具同时执行/);
  assert.equal(firstHistory.querySelectorAll(".tool-card").length, 2, "New turns preserve earlier history");
  assert.equal([...document.querySelectorAll(".tool-name")].find(node => node.textContent === "Jev Browser Search")?.textContent, "Jev Browser Search", "The canonical BrowserSearch event uses the CLI display name");
  emit({ type: "tool_done", id: "browser-parity", name: "BrowserSearch", isError: false });
  assert.equal(parallelSlot.querySelector(".tool-name").textContent, "Read", "Finishing a parallel call reveals the remaining running call");
  const beforeStop = calls.length;
  await click("#stop-button");
  assert.equal(calls.slice(beforeStop).filter(call => call.route.endsWith('/interrupt')).length, 1);
  assert.match($("timeline").textContent, /官方服务调用仍会按可核实用量结算/);
  assert.match($("timeline").textContent, /查询不会新增消费/);
  assert.equal($("stop-button").disabled, false);
  lastEventSource.onmessage({ data: JSON.stringify({ type: "turn_complete", reason: "aborted" }) });
  lastEventSource.onmessage({ data: JSON.stringify({ type: "model", model: "fixture" }) });
  emit({ type: "turn_started", turnId: "worker-recovery", startedAt: new Date().toISOString() });
  emit({ type: "user", text: "模拟执行中连接恢复" });
  emit({ type: "tool_start", id: "lost-tool", name: "Read" });
  emit({ type: "execution_state", execution: null, serverTime: new Date().toISOString() });
  assert.equal($("thread-input").disabled, false, "An empty recovery snapshot releases stale busy controls");
  assert.equal(threadDraft.value, "");
  assert(!threadDraft.classList.contains("has-composer-suggestion"), "Aborted and incomplete turns have no follow-up preview");
  assert.equal(document.querySelectorAll(".turn-active").length, 0);
  assert.equal([...document.querySelectorAll(".turn-outcome")].at(-1).textContent, "未完成", "Worker recovery does not invent a completed execution");
  assert.match($("thread-status-label").textContent, /上次执行未完成/);
  const quotaFailure = { step: 26, source: "gateway", code: "KEY_LIMIT_EXCEEDED", httpStatus: 402, requestId: sessionId };
  emit({ type: "execution_state", execution: null, lastTurnReason: "model_error", lastTurnFailure: quotaFailure, resumableTurnId: executionId });
  assert.match($("thread-status-label").textContent, /模型回复中断/);
  assert.match($("thread-status-detail").textContent, /Key 的剩余额度不足.*第 26 次模型请求.*HTTP 402.*KEY_LIMIT_EXCEEDED/);
  assert.ok($("thread-status-detail").textContent.includes(sessionId));
  assert.equal($("thread-continue").hidden, false);
  const beforeContinue = calls.length;
  await click("#thread-continue");
  await click("#thread-continue");
  const resumes = calls.slice(beforeContinue).filter(call => call.route === `/api/sessions/${sessionId}/messages`);
  assert.equal(resumes.length, 1); assert.equal(resumes[0].payload.resumeTurnId, executionId);
  emit({ type: "execution_state", execution: null, lastTurnReason: "model_error",
    lastTurnFailure: { step: 26, requestId: sessionId, source: "unknown", legacy: true, billingStatus: "unverified" }, resumableTurnId: "previous-version-turn" });
  assert.equal($("thread-continue").textContent, "核对后继续");
  assert.match($("thread-status-detail").textContent, /核对原调用.*扣费状态/);
  emit({ type: "execution_state", execution: null, lastTurnReason: "model_error", lastTurnFailure: { step: 26, requestId: sessionId }, resumableTurnId: null });
  assert.equal($("thread-continue").hidden, true);
  assert.doesNotMatch($("thread-status-detail").textContent, /余额|HTTP 402/);
  emit({ type: "execution_state", execution: null, lastTurnReason: "model_error", resumableTurnId: null,
    lastTurnFailure: { step: 1, requestId: sessionId, source: "provider", httpStatus: 403, billingStatus: "unverified" } });
  assert.match($("thread-status-detail").textContent, /拒绝了访问.*模型权限.*HTTP 403/);
  assert.doesNotMatch($("thread-status-detail").textContent, /核对原调用.*扣费状态/);
  emit({ type: "execution_state", execution: null, lastTurnReason: "model_error", resumableTurnId: null,
    lastTurnFailure: { step: 2, requestId: sessionId, source: "provider", code: "PROVIDER_CONNECTION_INTERRUPTED" } });
  assert.match($("thread-status-detail").textContent, /连接中断.*原对话继续.*PROVIDER_CONNECTION_INTERRUPTED/);
  const recoveryHistory = [...document.querySelectorAll(".tool-history")].at(-1);
  assert.equal(recoveryHistory.open, false);
  assert.match(recoveryHistory.querySelector("summary").textContent, /1 项需关注/, "Incomplete results stay discoverable without expanded rows");
  await click("#thread-insert-tool"); await click(tool("计划模式")); assert.equal(sessionMode, "plan");

  emit({ type: "turn_started", turnId: "image-progress", startedAt: new Date().toISOString() });
  emit({ type: "tool_start", id: "command-progress", name: "PowerShell", summary: "Get-Content web/app.js | Select-Object -First 5 <literal>" });
  const detailedSlot = [...document.querySelectorAll(".turn-live-tool")].at(-1);
  assert.match(detailedSlot.querySelector(".tool-command").textContent, /Get-Content.*<literal>/);
  assert.equal(detailedSlot.querySelector("literal"), null);
  assert.match($("thread-status-detail").textContent, /Get-Content.*<literal>/);
  assert.equal($("thread-status-detail").querySelector("literal"), null);
  emit({ type: "tool_done", id: "command-progress", name: "PowerShell" });
  emit({ type: "tool_start", id: "image-progress", name: "GenerateImage", summary: "绘制公园效果图" });
  emit({ type: "tool_progress", id: "image-progress", name: "GenerateImage", detail: "后台正在生成图片" });
  assert.match(detailedSlot.querySelector(".tool-progress-text").textContent, /正在生成图片/);
  assert.equal($("thread-status-detail").textContent, "后台正在生成图片");
  emit({ type: "notice", tone: "info", message: "正在重试连接 <example>" });
  assert.equal($("thread-status-detail").textContent, "正在重试连接 <example>");
  emit({ type: "tool_progress", id: "image-progress", name: "GenerateImage", detail: "已恢复，正在接收图片" });
  assert.equal($("thread-status-detail").textContent, "已恢复，正在接收图片");
  assert.equal(detailedSlot.querySelectorAll(".tool-card").length, 1);
  const imageRecord = { request_id: "22222222-2222-4222-8222-222222222222", files: [{ relativePath: "output/images/效果图.png" }, { relativePath: "../outside.png" }, { relativePath: "https://invalid.test/a.png" }, { relativePath: "javascript:alert.png" }] };
  const imageResult = { type: "tool_result", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "image-progress", content: "```ccagent-image-result\n" + JSON.stringify(imageRecord) + "\n```" }] } };
  emit(imageResult); emit(imageResult);
  assert.equal(document.querySelectorAll(".generated-image-result").length, 1, "Render actual safe project image once across event replay");
  assert.match(document.querySelector(".generated-image-result img").src, /\/api\/files\/content\?/);
  assert.equal(document.querySelector(".tool-history .generated-image-result"), null, "Images remain visible outside collapsed tool history");
  emit({ type: "tool_done", id: "image-progress", name: "GenerateImage" });
  emit({ type: "turn_complete", reason: "completed" });
  emit({ type: "tool_progress", id: "image-progress", name: "GenerateImage", detail: "迟到事件" });
  assert.equal(detailedSlot.hidden, true);
  assert($("thread-progress").classList.contains("hidden"), "Successful completion clears the live strip");
  assert.equal($("thread-status-detail").textContent, "");
  assert(![...document.querySelectorAll(".tool-progress-text")].some(node => node.textContent === "迟到事件"));
  assert.equal([...document.querySelectorAll(".tool-history")].at(-1).open, false);
  console.log("Detailed progress/image DOM: literal command summary, shared slot, actual stages, late callback guard, image previews, safe paths and replay deduplication passed.");

  const energyTaskId = genericWaterTaskId;
  const nativeWaterCard = { type: "energy_workbench_card", tool: "water-saving", taskId: energyTaskId, operationId: genericWaterOperationId, sequence: 1 };
  const nativeRainwaterCard = { type: "energy_workbench_card", tool: "rainwater", taskId: energyTaskId, taskTitle: "西安市政府合同能源管理项目", operationId: genericRainwaterOperationId, sequence: 2 };
  const waterSavingReceipt = { type: "tool_result", tool_use_id: "water-saving-prepared", content: JSON.stringify({ status: "awaiting_confirmation", taskId: energyTaskId, operationId: genericWaterOperationId }) };
  emit({ type: "turn_started", turnId: "water-saving-handoff", startedAt: new Date().toISOString() });
  emit({ type: "tool_start", id: "water-saving-invalid", name: "WaterSavingRetrofit" });
  emit({ type: "tool_result", message: { role: "user", content: [{ ...waterSavingReceipt, tool_use_id: "water-saving-invalid", content: JSON.stringify({ status: "awaiting_confirmation", taskId: "https://invalid.test/" }) }] } });
  emit({ type: "tool_done", id: "water-saving-invalid", name: "WaterSavingRetrofit" });
  assert.equal(document.querySelector(".water-saving-handoff"), null, "An invalid task link cannot be shown");
  const beforeNativeCard = calls.length;
  emit(nativeWaterCard); emit(nativeWaterCard);
  await settle();
  const inlineWaterCard = () => [...$("timeline").querySelectorAll(".chat-water-saving-card")].at(-1) ?? null;
  assert.equal(inlineWaterCard().querySelector(".energy-water-saving-card").dataset.waterSavingStatus, "choose");
  assert.match(inlineWaterCard().textContent, /西安市政府合同能源管理项目/u);
  assert.equal(inlineWaterCard().closest(".tool-history"), null, "A child tool handoff renders without a parent tool row");
  assert.equal(calls.slice(beforeNativeCard).filter(({ route }) => route.startsWith("/api/energy?")).length, 1);
  emit({ type: "tool_start", id: waterSavingReceipt.tool_use_id, name: "WaterSavingRetrofit" });
  emit({ type: "tool_done", id: waterSavingReceipt.tool_use_id, name: "WaterSavingRetrofit" });
  const waterSavingResult = { type: "tool_result", message: { role: "user", content: [waterSavingReceipt] } };
  emit(waterSavingResult); emit(waterSavingResult);
  const suggestionsBeforeToolOnly = calls.filter(call => call.route.endsWith("/next-prompt")).length;
  emit({ type: "turn_complete", reason: "completed", turnId: "water-saving-handoff", nextPromptTurnId: null });
  await settle();
  assert.equal(calls.filter(call => call.route.endsWith("/next-prompt")).length, suggestionsBeforeToolOnly, "A completed tool-only turn does not ask for a follow-up");
  const handoff = document.querySelector(".water-saving-handoff");
  const handoffUrl = new URL(handoff.href);
  assert.equal(document.querySelectorAll(".water-saving-handoff").length, 1, "Tool event replay preserves one handoff link");
  assert.equal(handoff.textContent, "打开节水改造参数卡");
  assert.equal(handoffUrl.origin, location.origin);
  assert.equal(handoffUrl.searchParams.get("view"), "energy");
  assert.equal(handoffUrl.searchParams.get("energyTask"), energyTaskId);
  assert.equal(handoff.closest(".tool-history").open, true);
  assert.equal(handoff.closest(".tool-card").querySelector(".tool-state").textContent, "待复核");
  assert.equal($("timeline").querySelectorAll(".chat-water-saving-card").length, 1, "The native event and tool receipt share one form");
  inlineWaterCard().querySelector("form").requestSubmit();
  await settle();
  const confirmWater = [...inlineWaterCard().querySelectorAll("button")].find(button => button.textContent === "确认并求解");
  await click(confirmWater);
  assert.match(inlineWaterCard().textContent, /当前施工条件下无法达到目标/u);
  assert.equal(handoff.closest(".tool-card").querySelector(".tool-state").textContent, "已完成");

  emit(nativeRainwaterCard); emit(nativeRainwaterCard);
  await settle();
  const inlineRainwaterCard = () => [...$("timeline").querySelectorAll(".chat-rainwater-card")].at(-1) ?? null;
  assert.equal(inlineRainwaterCard().querySelector(".energy-rainwater-card").dataset.rainwaterStatus, "choose");
  assert.equal(inlineRainwaterCard().closest(".tool-history"), null, "Rainwater cards can be rendered without a visible tool call");
  assert.match(inlineRainwaterCard().textContent, /西安市政府合同能源管理项目/u);
  assert.equal($("timeline").querySelectorAll(".chat-rainwater-card").length, 1, "Replayed events retain one rainwater card");
  assert.match(inlineWaterCard().textContent, /当前施工条件下无法达到目标/u, "A finished result remains visible when another tool opens");
  assert.equal(inlineWaterCard().querySelector("button"), null, "The previous result cannot re-open an old parameter form");
  const rainwaterAction = label => [...inlineRainwaterCard().querySelectorAll("button")].find(button => button.textContent === label);
  const rainwaterForm = inlineRainwaterCard().querySelector("form");
  assert.equal(rainwaterForm.hidden, false);
  assert.equal(rainwaterForm.elements.namedItem("baselineM3").value, "4025");
  rainwaterForm.requestSubmit();
  await settle();
  assert.equal(inlineRainwaterCard().querySelector(".energy-rainwater-card").dataset.rainwaterStatus, "review");
  await click(rainwaterAction("确认参数并测算"));
  assert.equal(inlineRainwaterCard().querySelector(".energy-rainwater-card").dataset.rainwaterStatus, "done");
  assert.match(inlineRainwaterCard().textContent, /预计年回用量130 m³/u);
  assert.equal(new URL(location.href).searchParams.get("session"), sessionId, "Rainwater calculation preserves the active chat");

  const finishedRainwaterCard = inlineRainwaterCard();
  const reopenedRainwater = { ...nativeRainwaterCard, operationId: "82ae0f0c-e29e-4bed-aef6-f92d8ae07a53", sequence: 3 };
  rainwaterCards.set(energyTaskId, { ...rainwaterCards.get(energyTaskId), id: reopenedRainwater.operationId, status: "choose" });
  emit({ type: "turn_started", turnId: "reopen-rainwater", startedAt: new Date().toISOString() });
  emit({ type: "user", text: "重新打开雨水回用参数卡" });
  emit(reopenedRainwater); emit(reopenedRainwater);
  emit({ type: "assistant", message: { role: "assistant", content: "已重新打开雨水回用参数卡。" } });
  emit({ type: "turn_complete", reason: "completed" });
  await settle();
  const pendingRainwaterCard = inlineRainwaterCard();
  assert.notEqual(pendingRainwaterCard, finishedRainwaterCard);
  assert.equal($("timeline").lastElementChild, pendingRainwaterCard, "A newly opened card stays visible below the answer in the latest turn");
  assert.equal(pendingRainwaterCard.querySelector(".energy-rainwater-card").dataset.rainwaterStatus, "choose");
  pendingRainwaterCard.querySelector("form").requestSubmit();
  await settle();
  assert.equal(pendingRainwaterCard.querySelector(".energy-rainwater-card").dataset.rainwaterStatus, "review");

  const reopenedWater = { ...nativeWaterCard, operationId: "82ae0f0c-e29e-4bed-aef6-f92d8ae07a54", sequence: 4 };
  waterCards.set(energyTaskId, { ...waterCards.get(energyTaskId), id: reopenedWater.operationId, status: "choose" });
  emit({ type: "turn_started", turnId: "switch-to-water-saving", startedAt: new Date().toISOString() });
  emit({ type: "user", text: "换成节水改造比选" });
  emit(reopenedWater);
  emit(reopenedRainwater);
  emit({ ...nativeRainwaterCard, operationId: "82ae0f0c-e29e-4bed-aef6-f92d8ae07a55" });
  emit({ type: "tool_start", id: "old-rain-result", name: "RainwaterReuse" });
  emit({ type: "tool_result", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "old-rain-result", content: JSON.stringify({
    status: "awaiting_confirmation", taskId: energyTaskId, operationId: reopenedRainwater.operationId,
  }) }] } });
  emit({ type: "tool_done", id: "old-rain-result", name: "RainwaterReuse" });
  emit({ type: "turn_complete", reason: "completed" });
  await settle();
  assert.equal(inlineWaterCard().querySelector(".energy-water-saving-card").dataset.waterSavingStatus, "choose");
  assert.equal(pendingRainwaterCard.isConnected, false, "Opening another tool supersedes a pending review even on the same task");
  assert.equal(inlineRainwaterCard(), finishedRainwaterCard, "Replayed native events and late receipts do not resurrect earlier parameter cards");
  assert.equal([...$("timeline").querySelectorAll(".tool-card")].at(-1).querySelector(".tool-state").textContent, "已被替换");

  const streamingBody = () => document.querySelector(".streaming .assistant-body");
  emit({ type: "turn_started", turnId: "stream-batching", startedAt: new Date().toISOString() });
  emit({ type: "text", text: "首段 <img src=x>" });
  const streamText = streamingBody().firstChild;
  assert.equal(streamText.nodeType, Node.TEXT_NODE);
  assert.equal(streamText.data, "首段 <img src=x>", "The first chunk is visible immediately and remains literal text");
  assert.equal(streamingBody().querySelector("img"), null);
  const burst = Array.from({ length: 100 }, (_, i) => `|${i}`).join("");
  for (let i = 0; i < 100; i++) emit({ type: "text", text: `|${i}` });
  assert.equal(streamText.data, "首段 <img src=x>", "Rapid chunks wait for a single batch instead of repainting per token");
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(streamingBody().firstChild, streamText, "Streaming keeps one text node instead of replacing the whole reply");
  assert.equal(streamText.data, `首段 <img src=x>${burst}`);
  emit({ type: "text", text: "最后一批" });
  const fullReply = `首段 <img src=x>${burst}最后一批`;
  emit({ type: "assistant", message: { role: "assistant", content: fullReply } });
  assert.equal(streamingBody(), null);
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal([...document.querySelectorAll(".assistant-body")].at(-1).textContent, fullReply, "Assistant commit consumes the final batch exactly once");
  emit({ type: "turn_complete", reason: "completed" });

  emit({ type: "turn_started", turnId: "stream-restart", startedAt: new Date().toISOString() });
  emit({ type: "text", text: "discarded draft" });
  emit({ type: "text", text: "discarded pending" });
  emit({ type: "stream_restart" });
  emit({ type: "text", text: "fresh draft" });
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(streamingBody().textContent, "fresh draft", "A retry cannot repaint chunks from the abandoned stream");
  const largeChunk = "x".repeat(4096);
  for (let i = 0; i < 20; i++) emit({ type: "text", text: largeChunk });
  const expectedLargeReply = "fresh draft" + largeChunk.repeat(20);
  assert(streamingBody().textContent.length > expectedLargeReply.length - 32768, "Pending chunks remain below the 32 KiB cap without waiting for a timer");
  emit({ type: "text", text: "末尾" });
  emit({ type: "turn_complete", reason: "aborted" });
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(streamingBody(), null);
  assert.equal([...document.querySelectorAll(".assistant-body")].at(-1).textContent, expectedLargeReply + "末尾", "Interrupted turns retain every received chunk, including unpainted text");

  emit({ type: "turn_started", turnId: "stream-old-turn", startedAt: new Date().toISOString() });
  emit({ type: "text", text: "old turn" });
  emit({ type: "text", text: " pending" });
  emit({ type: "turn_started", turnId: "stream-new-turn", startedAt: new Date().toISOString() });
  emit({ type: "text", text: "new turn" });
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(streamingBody().textContent, "new turn", "Turn boundaries cannot append old pending chunks into a newer turn");
  assert.equal([...document.querySelectorAll(".message.assistant:not(.streaming) .assistant-body")].at(-1)?.textContent, "old turn pending");
  emit({ type: "text", text: " pending before navigation" });
  await click("#new-task");
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(streamingBody(), null, "Leaving a session cancels its pending stream flush");
  const reopenedPromptTurn = "d7dfab24-ea2c-4386-bead-6a5372efdf57";
  const reopenedSuggestion = "请把恢复的对话内容整理成核对清单。";
  nextPromptReplies.set(reopenedPromptTurn, reopenedSuggestion);
  recoveredSessionSnapshot = {
    sessionId, mode: sessionMode, model: "fixture", team: "off", busy: false, execution: null,
    lastTurnReason: "completed", nextPromptTurnId: reopenedPromptTurn,
    messages: [{ role: "user", content: "总结项目核对材料" }, { role: "assistant", content: "项目核对材料已经汇总。" }],
  };
  const beforeHistoryOpen = calls.length;
  await click("#recent-list .recent-item");
  assert.equal(calls.slice(beforeHistoryOpen).filter(call => call.route === `/api/sessions/${sessionId}`).length, 1, "Opening history still reloads the authoritative session state");
  assert.equal(threadDraft.placeholder, reopenedSuggestion, "Reopening a saved conversation can restore the follow-up without a live execution");
  assert.equal(calls.findLast(call => call.route.endsWith("/next-prompt"))?.payload.turnId, reopenedPromptTurn);
  const staleSource = lastEventSource;
  recoveredSessionSnapshot = {
    sessionId, mode: sessionMode, model: "fixture", team: "off", busy: true, lastEventId: 901,
    modelFiles: [modelFile],
    energyWorkbenchCards: [reopenedWater],
    messages: [
      { role: "user", content: [{ type: "text", text: "断线前带图的任务" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } }] },
      { role: "user", content: `请修改稿件\n\n${storedAttachmentTrailer}` },
      { role: "assistant", content: [{ type: "tool_use", id: "historical-failure", name: "RhinoAction", input: {} }, { type: "tool_use", id: "historical-success", name: "RhinoObserve", input: {} }, { type: "tool_use", id: waterSavingReceipt.tool_use_id, name: "WaterSavingRetrofit", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "historical-failure", is_error: true, content: "原失败原因" }, { type: "tool_result", tool_use_id: "historical-success", content: "ok" }, waterSavingReceipt] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "internal-result", content: "工具结果不能作为用户消息显示" }] },
      { role: "assistant", content: "断线期间完整回复" },
    ],
    pending: { id: "recovered-approval", kind: "permission", request: { toolName: "Write", summary: "恢复等待中的授权", input: { file_path: "fixture.txt" } } },
    execution: { id: executionId, startedAt, completedAt: null, reason: null, tools: [] },
  };
  const beforeGapRecovery = calls.length;
  failSessionSnapshotReads = 1;
  emit({ type: "session_snapshot_required" });
  staleSource.onmessage({ data: JSON.stringify({ type: "session_snapshot_required" }) });
  staleSource.onmessage({ data: JSON.stringify({ type: "assistant", message: { role: "assistant", content: "过期连接不能写入" } }) });
  await settle();
  assert.equal(staleSource.closed, false, "A transient snapshot failure leaves EventSource reconnect available");
  assert.match(location.search, /session=/, "A transient recovery failure preserves the selected conversation URL");
  await new Promise(resolve => setTimeout(resolve, 350)); await settle();
  assert(staleSource.closed);
  assert.notEqual(lastEventSource, staleSource);
  assert.match(lastEventSource.url, /lastEventId=901$/);
  assert.equal(calls.slice(beforeGapRecovery).filter(call => call.route === `/api/sessions/${sessionId}`).length, 2, "A replay gap retries a transient read failure without duplicate queued reloads");
  assert.equal(calls.slice(beforeGapRecovery).filter(call => call.route.endsWith("/messages")).length, 0, "Snapshot recovery never resubmits a task");
  assert.match($("timeline").textContent, /断线期间完整回复/);
  assert.equal(document.querySelectorAll(".model-file-card").length, 1, "File cards survive history reload and response interruption");
  assert.equal(document.querySelector(".model-file-path").textContent, modelFile.path);
  assert.equal([...document.querySelectorAll(".tool-card")].find(row => row.textContent.includes("RhinoAction")).querySelector(".tool-state").textContent, "失败", "History restores the recorded failure rather than inventing execution success");
  assert.equal([...document.querySelectorAll(".tool-card")].find(row => row.textContent.includes("RhinoObserve")).querySelector(".tool-state").textContent, "已完成");
  assert.equal(document.querySelector(".water-saving-handoff"), null, "An older tool response does not restore its obsolete card or link");
  assert.equal(inlineWaterCard().querySelector(".energy-water-saving-card").dataset.waterSavingStatus, "choose");
  assert.equal($("timeline").querySelectorAll(".chat-water-saving-card").length, 1);
  emit(reopenedRainwater);
  assert.equal(inlineRainwaterCard(), null, "A restored snapshot rejects an older native card even if its operation is absent from the restored transcript");
  assert.match($("timeline").textContent, /断线前带图的任务/);
  const historicalAttachmentMessage = $("timeline").querySelector(".message-attachments").parentElement;
  assert.equal(historicalAttachmentMessage.querySelector(".user-message-text").textContent, "请修改稿件");
  assert.deepEqual(displayedAttachments(historicalAttachmentMessage), [["修改建议.docx", "DOCX"], ["修订稿.DOCX", "DOCX"]]);
  assert.doesNotMatch(historicalAttachmentMessage.textContent, /\.ccagent|Office 正文摘录|这段是模型读取的附件内容/);
  assert(!$("timeline").textContent.includes("工具结果不能作为用户消息显示"));
  assert(!$("timeline").textContent.includes("过期连接不能写入"));
  assert(!$("interaction-overlay").classList.contains("hidden"));
  assert.match($("interaction-title").textContent, /Write/);
  const beforeMinimize = calls.length;
  await click("#interaction-return");
  assert($("interaction-overlay").classList.contains("hidden"));
  assert.equal($("thread-interaction").hidden, false);
  assert.equal(document.activeElement, $("thread-input"));
  await click("#thread-interaction");
  assert(!$("interaction-overlay").classList.contains("hidden"));
  assert.equal(calls.length, beforeMinimize, "Returning to chat preserves the pending approval");
  assert.equal($("interaction-mode-select").value, sessionMode, "A restored approval shows the authoritative session permission");
  const beforeApprovalChange = calls.length;
  const approvalMode = sessionMode === "plan" ? "default" : "plan";
  selectMode("interaction-mode-select", approvalMode);
  await settle();
  assert.deepEqual(calls.slice(beforeApprovalChange).map(call => call.route), [`/api/sessions/${sessionId}/mode`], "Changing mode in the approval dialog does not post an approval decision");
  assert.equal($("thread-mode-select").value, approvalMode);
  staleSource.onmessage({ data: JSON.stringify({ type: "turn_complete", reason: "completed" }) });
  assert.equal($("stop-button").classList.contains("hidden"), false, "A stale source cannot complete the recovered active task");
  emit({ type: "interaction_resolved", id: "obsolete-approval" });
  assert(!$("interaction-overlay").classList.contains("hidden"), "A stale approval response cannot close a newer prompt");
  emit({ type: "interaction_resolved", id: "recovered-approval" });
  emit({ type: "turn_complete", reason: "model_error", lastTurnFailure: quotaFailure, resumableTurnId: "already-resumed" });
  recoveredSessionSnapshot = { ...recoveredSessionSnapshot, busy: false, pending: null, execution: null, lastTurnReason: "completed", resumableTurnId: null };
  const beforeStaleResume = calls.length;
  await click("#thread-continue"); await settle();
  assert.equal(calls.slice(beforeStaleResume).filter(call => call.route.endsWith("/messages")).length, 1);
  assert.equal(calls.slice(beforeStaleResume).filter(call => call.route === `/api/sessions/${sessionId}`).length, 1, "A stale tab reloads the authoritative session without resubmitting");
  assert.equal($("thread-continue").hidden, true);

  expiredApprovalId = "expired-approval";
  const interruptedApprovalTurn = "waiting-when-web-restarted";
  emit({ type: "turn_started", turnId: interruptedApprovalTurn, startedAt: new Date().toISOString() });
  emit({ type: "interaction", id: expiredApprovalId, kind: "permission", request: { toolName: "Write", input: {} } });
  const originalUrl = location.href;
  recoveredSessionSnapshot = { ...recoveredSessionSnapshot, lastTurnReason: "approval_expired", resumableTurnId: interruptedApprovalTurn };
  const beforeExpiredClick = calls.length;
  $("interaction-allow").click(); $("interaction-allow").click(); await settle();
  assert.deepEqual(calls.slice(beforeExpiredClick).map(({ route }) => route)
    .filter(route => !route.startsWith("/api/energy?") && !route.startsWith("/api/energy/database/feedback/learning?")),
    [`/api/sessions/${sessionId}/respond`, `/api/sessions/${sessionId}`]);
  assert.equal(location.href, originalUrl);
  assert($("interaction-overlay").classList.contains("hidden"));
  assert.equal($("thread-input").disabled, false);
  assert.match($("thread-status-label").textContent, /Web 服务已重启.*工具审批已失效/);
  assert.match($("thread-status-detail").textContent, /重新请求批准/);
  assert.equal($("thread-continue").hidden, false);
  assert.equal($("thread-continue").textContent, "在原对话继续");
  const beforeApprovalResume = calls.length;
  await click("#thread-continue"); await click("#thread-continue");
  const approvalResumes = calls.slice(beforeApprovalResume);
  assert.equal(approvalResumes.length, 1);
  assert.equal(approvalResumes[0].route, `/api/sessions/${sessionId}/messages`);
  assert.equal(approvalResumes[0].payload.resumeTurnId, interruptedApprovalTurn);
  assert.match(approvalResumes[0].payload.text, /重新发起工具调用/);
  emit({ type: "turn_started", turnId: "resumed-after-restart", startedAt: new Date().toISOString() });
  emit({ type: "interaction", id: "fresh-approval", kind: "permission", request: { toolName: "Write", input: {} } });
  assert(!$("interaction-overlay").classList.contains("hidden"));
  assert.equal($("interaction-allow").disabled, false);
  assert.equal($("thread-continue").hidden, true);
  emit({ type: "turn_complete", reason: "completed" });

  emit({ type: "turn_started", turnId: "restart-detected-on-reconnect", startedAt: new Date().toISOString() });
  emit({ type: "interaction", id: "awaiting-reconnect", kind: "permission", request: { toolName: "Write", input: {} } });
  recoveredSessionSnapshot = { ...recoveredSessionSnapshot, lastTurnReason: "approval_expired", resumableTurnId: "restart-detected-on-reconnect" };
  const beforeApprovalReconnect = calls.length;
  emit({ type: "execution_state", execution: null, lastTurnReason: "approval_expired", resumableTurnId: "restart-detected-on-reconnect" });
  await settle();
  assert.deepEqual(calls.slice(beforeApprovalReconnect).map(({ route }) => route)
    .filter(route => route !== "/api/workspaces/chats" && !route.startsWith("/api/energy?")
      && !route.startsWith("/api/energy/database/feedback/learning?")), [`/api/sessions/${sessionId}`]);
  assert($("interaction-overlay").classList.contains("hidden"));
  assert.equal($("thread-continue").hidden, false);
  assert.equal(location.href, originalUrl);
  recoveredSessionSnapshot = { ...recoveredSessionSnapshot, lastTurnReason: "completed", resumableTurnId: null };
  await click('[data-customize-view="agents"]');
  const backgroundRecoveryUrl = location.href;
  recoveredSessionSnapshot = { ...recoveredSessionSnapshot, busy: false, pending: null, execution: null };
  emit({ type: "session_snapshot_required" }); await settle();
  assert(!$("agents-view").classList.contains("hidden"), "Automatic recovery preserves the user's current page");
  assert.equal(location.href, backgroundRecoveryUrl);
  const deletedSource = lastEventSource;
  failSessionSnapshotReads = 1; failSessionSnapshotStatus = 404;
  const beforeDeletedRecovery = calls.length;
  emit({ type: "session_snapshot_required" }); await settle();
  assert(deletedSource.closed, "A terminal missing-session response closes the old source");
  assert($("interaction-overlay").classList.contains("hidden"));
  assert(!$("agents-view").classList.contains("hidden"), "Deleting a background conversation preserves the current page");
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(calls.slice(beforeDeletedRecovery).filter(call => call.route === `/api/sessions/${sessionId}`).length, 1, "A deleted session is not retried as a transient failure");
  failSessionSnapshotStatus = 503;
  recoveredSessionSnapshot = null;
  console.log("Replay gap DOM: authoritative replies/approval, transient read retry, preserved page/cursor, no resubmission, stale same-session callbacks ignored.");
  await click("#new-task");
  console.log("Streaming DOM: immediate first text, batched text-node appends, bounded deferred buffer, exact final chunks, retry and navigation isolation passed.");
  await click("#insert-command"); await click(tool("添加照片和文件"));
  Object.defineProperty($("composer-upload"), "files", { value: [new window.File([new Uint8Array([0, 1, 255, 48])], "upload.bin")], configurable: true });
  $("composer-upload").dispatchEvent(new window.Event("change", { bubbles: true })); await settle();
  assert(calls.some((call) => call.route === "/api/files/upload" && call.payload.base64 === "AAH/MA==")); assert.match($("home-input-attachments").textContent, /upload.bin/);
  const drag = (target, type, dataTransfer) => {
    const event = new window.DragEvent(type, { bubbles: true, cancelable: true });
    // Happy DOM does not pass the drag payload through the event constructor.
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    $(target).dispatchEvent(event);
    return event;
  };
  const homeDrop = new window.DataTransfer();
  homeDrop.items.add(new window.File(["abc"], "拖入一.txt", { type: "text/plain" }));
  const oversized = new window.File(["oversized fixture"], "太大.txt");
  Object.defineProperty(oversized, "size", { value: 10 * 1024 * 1024 + 1 });
  homeDrop.items.add(oversized);
  homeDrop.items.add(new window.File(["def"], "拖入二.txt", { type: "text/plain" }));
  assert(drag("home-input", "dragover", homeDrop).defaultPrevented);
  assert($("home-form").classList.contains("is-file-drop-target"));
  drag("home-input", "dragleave", homeDrop);
  assert(!$("home-form").classList.contains("is-file-drop-target"));
  const textDrop = new window.DataTransfer();
  textDrop.setData("text/plain", "Selected text");
  assert(!drag("home-input", "dragover", textDrop).defaultPrevented, "Dragging text keeps the browser's editing behavior");
  assert(!drag("home-input", "drop", textDrop).defaultPrevented);
  const beforeHomeDrop = calls.length;
  assert(drag("home-input", "drop", homeDrop).defaultPrevented);
  assert($("home-send").disabled, "Sending waits for dropped attachments to upload");
  await settle();
  assert(!$("home-form").classList.contains("is-file-drop-target"));
  assert.deepEqual(calls.slice(beforeHomeDrop).filter(call => call.route === "/api/files/upload").map(call => [call.payload.name, call.payload.base64]), [["拖入一.txt", "YWJj"], ["拖入二.txt", "ZGVm"]]);
  assert.match($("home-input-attachments").textContent, /拖入一\.txt.*拖入二\.txt/);
  assert.match($("toast").textContent, /太大\.txt 超过 10 MB/);
  useCreationSnapshot = false;
  const beforeLegacySubmit = calls.length;
  failSubmit = true; $("home-input").value = "Read attachment";
  $("home-form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); await settle(); assert.match($("thread-input-attachments").textContent, /upload.bin/, "Failed send keeps the reference in the visible composer"); assert.equal($("thread-input").value, "Read attachment");
  assert.equal(calls.slice(beforeLegacySubmit).filter(call => call.route === `/api/sessions/${sessionId}`).length, 1, "Older creation responses without snapshots still load the session normally");
  const threadDrop = new window.DataTransfer();
  threadDrop.items.add(new window.File(["thread"], "thread-drop.md", { type: "text/markdown" }));
  assert(drag("thread-input", "dragenter", threadDrop).defaultPrevented);
  assert($("thread-form").classList.contains("is-file-drop-target"));
  assert(drag("thread-input", "drop", threadDrop).defaultPrevented);
  assert(!$("thread-form").classList.contains("is-file-drop-target"));
  await settle();
  assert.match($("thread-input-attachments").textContent, /thread-drop\.md/);
  assert.doesNotMatch($("home-input-attachments").textContent, /thread-drop\.md/);
  useCreationSnapshot = true;
  failSubmit = false;
  $("thread-form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); await settle(); assert($("thread-input-attachments").classList.contains("hidden"), "Retry consumes the preserved reference");
  const dropSubmission = calls.findLast(call => call.route === `/api/sessions/${sessionId}/messages`);
  assert.match(dropSubmission.payload.text, /拖入一\.txt/);
  assert.match(dropSubmission.payload.text, /拖入二\.txt/);
  assert.match(dropSubmission.payload.text, /thread-drop\.md/);
  await click('[data-view="memory"]');
  await click("#memory-session-list .memory-session-row");
  const memoryMessage = $("memory-detail").querySelector(".memory-message.user");
  assert.equal(memoryMessage.querySelector(".user-message-text"), null, "An attachment-only history entry has no synthetic prompt");
  assert.deepEqual(displayedAttachments(memoryMessage), [["修改建议.docx", "DOCX"], ["修订稿.DOCX", "DOCX"]]);
  assert.doesNotMatch(memoryMessage.textContent, /\.ccagent|Office 正文摘录|这段是模型读取的附件内容/);
  await click("#new-task");
  await click("#insert-command"); await click(tool("插件与 MCP")); assert(!$("plugins-view").classList.contains("hidden"));
  await click("#brand-home"); await click("#surface-chat"); await click("#insert-command"); assert(!$("composer-tools").classList.contains("hidden"));
  document.body.click(); await settle(); assert($("composer-tools").classList.contains("hidden"));
  await click("#surface-work"); await click("#insert-command"); await click(tool("计划模式"));
  assert.equal($("home-mode").value, "plan");
  assert([...$("home-team").options].some((o) => o.value === "auto"));
  await click('[data-customize-view="agents"]'); await click("#agent-create");
  $("editor-requirements").value = "Make an agent"; await click(".editor-generate");
  assert.equal($("edit-agent-name").value, "generated");
  assert.equal($("edit-agent-prompt").value, "<img src=x onerror=alert(1)>Safe literal");
  assert.equal($("editor-body").querySelector("img"), null, "Generated text is never rendered as HTML");
  await click(action("保存 Agent")); assert(calls.some((c) => c.route === "/api/customize/agents" && c.payload.name === "generated"));
  await click([...$("agents-list").querySelectorAll("button")].find((b) => b.textContent === "编辑"));
  assert.equal($("edit-agent-name").disabled, true); assert.equal($("edit-agent-prompt").value, agent.prompt); await close();

  await click('[data-customize-view="mcp"]'); await click("#mcp-add");
  $("editor-requirements").value = "https://example.test/mcp"; await click(".editor-generate");
  assert.equal($("edit-mcp-name").value, "my-mcp"); await click(action("添加并连接"));
  assert(calls.some((c) => c.route === "/api/customize/mcp" && c.payload.config.type === "http"));
  const powerNav = document.querySelector('[data-customize-view="power-settings"]');
  assert.equal(powerNav.previousElementSibling.dataset.customizeView, "mcp");
  assert(powerNav.querySelector("svg"));
  await click(powerNav);
  assert(powerNav.classList.contains("selected"));
  assert.equal(new URLSearchParams(location.search).get("view"), "power-settings");
  assert.equal(new URLSearchParams(location.search).get("workspace"), "C:\\offline-project");
  const switches = $("power-settings-list").querySelectorAll('[role="switch"]');
  assert.equal(switches.length, 10);
  const qqRead = switches[0], qqDelete = switches[2], mail163Read = switches[5];
  await click(qqRead);
  assert.deepEqual(calls.at(-1).payload, { account: "qq", power: "read", enabled: true });
  assert.equal(qqRead.getAttribute("aria-checked"), "true");
  assert.equal(mail163Read.getAttribute("aria-checked"), "false");
  failMailPowerWrite = true;
  await click(qqDelete);
  assert.equal(qqDelete.getAttribute("aria-checked"), "false");
  assert.match($("power-settings-status").textContent, /保存失败/);
  failMailPowerWrite = false;
  await click('[data-customize-view="mcp"]');
  await click(powerNav);
  assert.equal(qqRead.getAttribute("aria-checked"), "true");

  await click('[data-customize-view="skills"]');
  await click([...$("skills-list").querySelectorAll("button")].find((b) => b.textContent === "关闭"));
  assert.equal(skill.enabled, false); assert.match($("skills-list").textContent, /已关闭/);
  await click("#skill-local-path"); $("edit-skill-path").value = "C:\\offline-skill"; await click(action("导入完整技能"));
  assert(calls.some((c) => c.route === "/api/customize/local-skill" && c.payload.path === "C:\\offline-skill"));

  await click('[data-view="settings"]'); assert(!$("settings-view").classList.contains("hidden"));
  await click('[data-setting="models"]');
  assert.equal(document.querySelector('.settings-primary').textContent, '＋ 接入大模型');
  assert(!$('settings-content').textContent.includes('连接测试会发送简短消息'));
  await click(".settings-primary");
  assert.equal($('editor-title').textContent, '接入大模型');
  $("edit-model-id").value = "new-ui-model"; $("edit-model-name").value = "new-model"; $("edit-model-url").value = "https://example.test/v1"; $("edit-model-key").value = "fake-ui-key";
  await click(action("保存模型")); assert([...$("home-model").options].some((o) => o.value === "new-ui-model"), "Saved model updates home selector");
  assert(!$("settings-content").textContent.includes("使用本机 .env"));
  const beforePreview = calls.length;
  await click('[data-setting="local"]');
  assert.equal(document.querySelector(".settings-nav .selected").dataset.setting, "local");
  assert.equal($("settings-content").querySelector("h1").textContent, "本机环境配置");
  assert(calls.slice(beforePreview).some(call => call.route.endsWith("/local-services") && !call.payload), "Entering the page reads the environment automatically");
  assert(!$("settings-content").textContent.includes("读取本机 .env"));
  assert.match($("settings-content").textContent, /当前使用默认模型来源/);
  assert.deepEqual([...$("local-services-file").options].map(o => o.value), envFiles);
  assert.deepEqual([...document.querySelectorAll(".local-service h3")].map(h => h.firstChild.textContent), envServiceRows.map(row => row[1]));
  assert.match($("settings-content").textContent, /http:\/\/127\.0\.0\.1:8080\/v1/);
  assert(!$("settings-content").textContent.includes("CCAGENT_MAIN_API_KEY"));
  const localRows = [...$("settings-content").querySelectorAll(".local-service")];
  assert.equal(localRows.at(-1).querySelectorAll("button").length, 1, "The cloud image row has one configuration entry");
  assert(!localRows.at(-1).textContent.includes("官方服务云端"));
  assert(!localRows[1].textContent.includes("Qwen"), "Unavailable rows do not display model or protocol placeholders");
  assert.equal($("settings-content").querySelectorAll("input").length, 0, "Environment secrets stay on the host");
  const existingThreadModel = $("thread-model-select").value;
  $("local-services-file").value = envFiles[1];
  $("local-services-file").dispatchEvent(new window.Event("change", { bubbles: true })); await settle();
  assert.equal(envEnabled, false, "Preview does not activate or switch the source");
  assert.equal(envFile, envFiles[0], "Preview does not change the saved path");
  assert.match(document.querySelector(".local-service-list").textContent, /project-model/);
  assert.deepEqual(calls.filter(c => c.route.endsWith("/local-services")).at(-1).payload, { op: "preview", envFile: envFiles[1] });
  const localButton = title => [...$("settings-content").querySelectorAll("button")].find(b => b.textContent === title || b.getAttribute("aria-label") === title);
  await click(localButton("同步账户模型目录"));
  assert.deepEqual(calls.filter(c => c.payload?.op === "refresh-catalog").at(-1).payload, { op: "refresh-catalog", envFile: envFiles[1] });
  await click(localButton("配置任务主模型"));
  $("local-model-option").value = "0"; $("local-model-option").dispatchEvent(new window.Event("change"));
  assert.equal($("local-field-CCAGENT_MAIN_MODEL").value, "custom-model");
  assert.equal($("local-field-CCAGENT_MAIN_PROTOCOL").value, "openai-chat");
  await click(action("保存功能配置")); assert.match($("editor-error").textContent, /API 地址/); await click("#editor-close");
  await click(localButton("配置图像生成"));
  assert.equal([...$("local-model-option").options].find(o => o.textContent.includes("Sunburst 文生图")).disabled, true);
  $("local-model-option").value = "1";
  await click(action("保存图像路由"));
  assert.equal(envImageRoute, "sunburst");
  const openSearchSettings = () => click(localButton("配置搜索"));
  await openSearchSettings();
  assert.equal($("local-field-TAVILY_API_KEY").type, "password");
  assert.deepEqual([...$("local-field-WEB_SEARCH_ADAPTER").options].map(option => option.value), ["", "tavily", "bocha", "bing"]);
  $("local-model-supplier").value = "tavily"; $("local-model-supplier").dispatchEvent(new window.Event("change"));
  assert.equal($("local-model-option").options.length, 2);
  $("local-model-option").value = "0"; $("local-model-option").dispatchEvent(new window.Event("change"));
  assert.equal($("local-field-WEB_SEARCH_ADAPTER").value, "tavily");
  $("local-field-TAVILY_API_KEY").value = "fixture-only-search-key";
  await click(action("保存功能配置"));
  assert.deepEqual(calls.filter(c => c.payload?.op === "configure").at(-1).payload, { op: "configure", envFile: envFiles[1], values: { WEB_SEARCH_ADAPTER: "tavily", TAVILY_API_KEY: "fixture-only-search-key" } });
  assert.equal($("local-field-TAVILY_API_KEY").value, "", "Saving clears the password input");
  assert(!envEnabled, "Editing one service does not activate the whole source");
  await openSearchSettings();
  assert.equal($("local-field-TAVILY_API_KEY").value, "");
  assert.match($("local-field-TAVILY_API_KEY").placeholder, /已配置/);
  $("local-field-WEB_SEARCH_ADAPTER").value = "bing";
  await click(action("保存功能配置"));
  assert.deepEqual(calls.filter(c => c.payload?.op === "configure").at(-1).payload.values, { WEB_SEARCH_ADAPTER: "bing" }, "An empty password preserves the stored credential");
  await click(localButton("切换至本地"));
  assert.deepEqual(calls.filter(c => c.route.endsWith("/local-services") && c.payload).at(-1).payload, { enabled: true, envFile: envFiles[1] });
  assert.equal($("home-model").value, envMain.id, "Applying .env refreshes the default for new chats");
  assert.equal($("thread-model-select").value, envMain.id, "The existing conversation follows the local source");
  assert.match($("settings-content").textContent, /图像生成云端/);
  assert.match($("settings-content").textContent, /本机 .env 优先，云端补充/);
  await click("#new-task");
  await click("#recent-list .recent-item");
  emit({ type: "model", model: envMain.id });
  const activeModelControl = $("thread-model-select");
  assert([...activeModelControl.options].some(option => option.value === envDeepSeek.id && !option.disabled));
  activeModelControl.value = envDeepSeek.id;
  activeModelControl.dispatchEvent(new window.Event("change", { bubbles: true }));
  await settle();
  document.dispatchEvent(new window.Event("ccagent:models-changed"));
  await settle();
  assert.equal(activeModelControl.value, envDeepSeek.id, "Catalog refresh keeps the chosen local alternate");
  assert.equal($("home-model").value, envMain.id, "Choosing DeepSeek in a thread does not change the home default");
  await click('[data-view="settings"]');
  await click('[data-setting="models"]');
  await click('[data-setting="local"]');
  const appliedLocal = localButton("已切换至本地");
  assert(appliedLocal && !appliedLocal.hidden && appliedLocal.disabled, "Reopening settings visibly identifies the active local configuration");
  await click(localButton("恢复到官方服务"));
  assert.deepEqual(calls.filter(c => c.route.endsWith("/local-services") && c.payload).at(-1).payload, { enabled: false });
  assert.match($("settings-content").textContent, /当前使用默认模型来源/);
  assert(localButton("切换至本地")?.disabled === false, "Restoring the source makes the switch available again");
  assert.equal($("thread-model-select").value, existingThreadModel, "Restoring the source restores the conversation model");
  assert.equal($("home-model").value, "fixture", "Turning off .env restores the earlier selection");
  await click('[data-setting="execution"]'); $("settings-mode").value = "auto";
  assert.equal($("settings-directories").tagName, "TEXTAREA");
  $("settings-directories").value = "C:\\交付 文件\\桌面输出\n\nD:\\项目\\验收";
  $("settings-content").querySelector("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); await settle();
  assert(calls.some((c) => c.route === "/api/customize/settings" && c.payload?.mode === "auto"));
  assert(calls.some((c) => c.route === "/api/customize/settings" && JSON.stringify(c.payload?.additionalDirectories) === JSON.stringify(["C:\\交付 文件\\桌面输出", "D:\\项目\\验收"])));
  const savesBeforePicker = calls.filter(call => call.route === "/api/customize/settings" && call.payload).length;
  const pickDirectoryButton = [...$("settings-content").querySelectorAll("button")].find(control => control.textContent === "选择文件夹并加入");
  pickDirectoryButton.click(); await settle();
  pickDirectoryButton.click(); await settle();
  assert.equal($("settings-directories").value.split("\n").filter(value => value === pickedDirectory).length, 1, "Folder picker deduplicates selected destinations");
  const directoriesBeforeCancel = $("settings-directories").value; pickedDirectory = null;
  pickDirectoryButton.click(); await settle();
  assert.equal($("settings-directories").value, directoriesBeforeCancel, "Cancel preserves typed directory grants");
  assert.equal(calls.filter(call => call.route === "/api/customize/settings" && call.payload).length, savesBeforePicker, "Picking a folder does not grant access until Save");

  await click('[data-setting="official"]');
  assert.equal(accountPopups.length, 0, 'Rendering official services never opens an account window');
  assert(!$('settings-content').textContent.includes('账户服务：'));
  assert(!$('settings-content').textContent.includes('验证 Key 和刷新目录不会调用收费模型'));
  assert(!$('settings-content').textContent.includes('请先验证平台 Key'));
  assert(!$('settings-content').textContent.includes('收费按公开成本'));
  assert(!$('settings-content').textContent.includes('开启前请核对下方'));
  assert.equal($('settings-content').querySelector('a[href$="/account/usage"]'), null);
  assert.equal($('settings-content').querySelector('a[href$="/account/keys"]').textContent, '创建管理平台APIkey');
  assert($('settings-content').textContent.includes('余额 ¥0.000001 · 冻结 ¥0.10'), 'Official settings preserve a single micro-yuan as exact yuan');
  for (const [route, type, extra] of [['/account/billing', 'click', {}], ['/account/keys', 'auxclick', { button: 1 }]]) {
    const link = [...$('settings-content').querySelectorAll('a')].find(item => new URL(item.href).pathname === route);
    assert.equal(link.href, 'https://ccagent.example.invalid' + route, 'Account links keep their static destinations');
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, ...extra });
    accountGesture = true; link.dispatchEvent(event); accountGesture = false;
    assert.equal(event.defaultPrevented, true); const popup = accountPopups.at(-1); assert.equal(popup.inGesture, true);
    const channel = new URL(popup.url).searchParams.get('channel'); assert.equal(new URL(popup.url).searchParams.get('target'), route);
    window.dispatchEvent(new window.MessageEvent('message', { origin: 'https://ccagent.example.invalid', source: popup, data: { type: 'ccagent:account-bridge-ready', channel, state: 'offline.payload.signature' } })); await settle();
    assert.equal(popup.sent.length, 1); assert.equal(popup.sent[0].targetOrigin, 'https://ccagent.example.invalid');
    window.dispatchEvent(new window.MessageEvent('message', { origin: 'https://ccagent.example.invalid', source: popup, data: { type: 'ccagent:account-bridge-complete', channel } })); await settle();
  }
  document.querySelector('[data-setting="official"]').click(); document.querySelector('[data-setting="official"]').click(); await settle();
  assert.equal(document.querySelectorAll('#official-api-key').length, 1, 'Concurrent settings renders never append duplicate forms or duplicate ids');
  assert.equal($('official-fallback'), null, 'Removed fallback authorization is not rendered');
  assert($('official-role-main').disabled, 'The main-model selector remains visible and disabled before connection');
  assert($('official-auxiliary').disabled && $('official-default').disabled, 'A first Key verification cannot silently enable services or replace the chat default');
  assert.equal($('official-api-key').closest('details').open, false, 'Manual Key entry is optional and collapsed');
  assert(!calls.some(call => call.route === '/api/customize/official-services' && call.payload), 'Rendering never creates or connects a Key');
  $('settings-content').querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.deepEqual(calls.filter(call => call.route === '/api/customize/official-services' && call.payload).at(-1).payload, { automaticAuxiliary: true, op: 'connect', fallbackEnabled: false });
  officialConfigured = false; await click('[data-setting="official"]');
  $('official-api-key').value = 'ccagent_' + 'x'.repeat(43);
  $('settings-content').querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await settle();
  const firstVerification = calls.filter(call => call.route === '/api/customize/official-services' && call.payload).at(-1).payload;
  assert.deepEqual(Object.keys(firstVerification), ['automaticAuxiliary', 'apiKey', 'fallbackEnabled'], 'First verification leaves role initialization to the authenticated catalog');
  assert.equal(firstVerification.automaticAuxiliary, true);
  assert.equal(firstVerification.fallbackEnabled, false);
  assert.equal($('official-role-main').value, defaultOfficialRoute.id); assert.equal($('official-auxiliary').checked, false); assert.equal($('official-default').checked, false);
  assert.equal($('settings-content').querySelector('button[type="submit"]').textContent, '保存选择并刷新目录');
  assert.deepEqual([...$('settings-content').querySelectorAll('[id^="official-role-"]')].map(control => control.id), ['official-role-main'], 'Only the main model needs a user selection');
  assert.equal($('official-auxiliary').closest('label').textContent, '读图、决策、搜索、语音和图像生成使用所选官方服务');
  assert.equal($('official-default').closest('label').textContent, '将所选官方主模型设为新对话的默认模型');
  assert.equal($('official-main-pricing').querySelectorAll('article').length, 1, 'The selected main model has one readable price card');
  assert.equal($('official-main-pricing').querySelector('strong').textContent, defaultOfficialRoute.name);
  assert(!$('official-main-pricing').textContent.includes(backupOfficialRoute.name));
  assert(![...$('settings-content').querySelectorAll('button')].some(button => /移除.*KEY|停用官方辅助服务/i.test(button.textContent)), 'The Key-removal control is absent');
  $('official-role-main').value = '';
  $('official-role-main').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('official-main-pricing').querySelectorAll('article').length, 0);
  assert.equal($('official-main-pricing').textContent, '选择主模型后查看价格。');
  $('settings-content').querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.deepEqual(calls.filter(call => call.route === '/api/customize/official-services' && call.payload).at(-1).payload.roles, {});
  assert.deepEqual(selectedOfficialRoles, officialAuxiliaryDefaults, 'Clearing the main model still lets the backend configure available auxiliary services');
  assert.equal($('official-role-main').value, '', 'A saved empty selection is kept on reload');
  officialFallback = true; await click('[data-setting="official"]');
  $('settings-content').querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await settle();
  const consent = calls.filter(call => call.route === '/api/customize/official-services' && call.payload).at(-1).payload;
  assert.equal(consent.automaticAuxiliary, true); assert.equal(consent.auxiliaryEnabled, false); assert.equal(consent.makeDefault, false);
  assert.equal(consent.fallbackEnabled, false); assert.equal(consent.catalogRevision, catalogRevision); assert.equal($('official-fallback'), null);
  assert(!$('settings-content').textContent.includes('需单独开启备用授权')); assert($('settings-content').textContent.includes('备用服务测试'));
  $('official-role-main').value = defaultOfficialRoute.id;
  $('official-auxiliary').checked = true; $('official-default').checked = true;
  $('settings-content').querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await settle();
  const enabledSelection = calls.filter(call => call.route === '/api/customize/official-services' && call.payload).at(-1).payload;
  assert.deepEqual(enabledSelection.roles, { main: defaultOfficialRoute.id }, 'Saving sends only the main role; backend supplies all auxiliary defaults');
  assert.equal(enabledSelection.automaticAuxiliary, true); assert.equal(enabledSelection.auxiliaryEnabled, true); assert.equal(enabledSelection.makeDefault, true);
  assert.equal(officialDefaultModel, defaultOfficialRoute.id, 'The default-model checkbox still updates the next conversation default');
  assert.equal($('official-auxiliary').checked, true, 'Auxiliary consent survives save and reload');
  assert.equal($('official-default').checked, false, 'Making the model default remains an explicit per-save action');
  assert.deepEqual(selectedOfficialRoles, { main: defaultOfficialRoute.id, ...officialAuxiliaryDefaults });

  imageOfficialRoutes = ['sunburst', 'flare'].map(variant => ({ ...defaultOfficialRoute, id: `${variant}-text-to-image`, service: 'image', protocol: 'kie-images', upstreamModel: `gpt-image-2-5-${variant}-text-to-image`, name: `${variant} 自动图像模型` }));
  selectedOfficialRoles.imageGeneration = imageOfficialRoutes[0].id;
  officialAuxiliaryDefaults = { ...officialAuxiliaryDefaults, imageGeneration: imageOfficialRoutes[1].id };
  const beforeCatalogRefresh = calls.length;
  await click([...$('settings-content').querySelectorAll('button')].find(button => button.textContent === '刷新服务目录'));
  const catalogRefresh = calls.slice(beforeCatalogRefresh).filter(call => call.route === '/api/customize/official-services' && call.payload);
  assert.equal(catalogRefresh.length, 1, 'Refreshing the catalog makes one actual update request');
  assert.deepEqual(catalogRefresh[0].payload, { automaticAuxiliary: true, fallbackEnabled: false });
  assert.equal(selectedOfficialRoles.imageGeneration, imageOfficialRoutes[1].id, 'Refresh picks up changed backend image-generation availability without a user selector');
  assert.equal(selectedOfficialRoles.main, defaultOfficialRoute.id); assert.equal(officialDefaultModel, defaultOfficialRoute.id);
  assert.equal($('official-auxiliary').checked, true, 'Catalog refresh preserves the auxiliary consent checkbox');
  assert.equal($('official-role-main').value, defaultOfficialRoute.id);
  assert.deepEqual([...$('settings-content').querySelectorAll('[id^="official-role-"]')].map(control => control.id), ['official-role-main']);
  for (const route of [...auxiliaryOfficialRoutes, ...imageOfficialRoutes]) assert(!$('official-main-pricing').textContent.includes(route.name), 'Auxiliary prices never appear in the main-model price card');
  assert(!calls.some(call => call.route === '/api/customize/official-services' && call.payload?.op === 'forget'), 'Saving and refreshing never remove the Key or disable auxiliary services through a forget request');
  console.log('Official service DOM: one main selector and price card, explicit connection/manual Key, automatic backend auxiliaries, preserved consent/default checkboxes, cleared main and real save/refresh requests passed.');

  const originalBackupPricing = backupOfficialRoute.pricing;
  backupOfficialRoute.pricing = { ...originalBackupPricing, definition: { tariff: { kind: 'qwen-input-tiers', defaultThinking: true, maxThinkingTokens: 32768 },
    rates: ['input_tokens', 'cached_input_tokens', 'output_tokens'].map(metric => ({ metric, unitQuantity: '1000000', tiers: [
      { upToInputTokens: 128000, price: '0', ...(metric === 'output_tokens' ? { thinkingPrice: '8' } : {}) },
      { upToInputTokens: 1000000, price: '48', ...(metric === 'output_tokens' ? { thinkingPrice: '64' } : {}) },
    ] })),
  } };
  const originalMainPricing = defaultOfficialRoute.pricing;
  defaultOfficialRoute.pricing = { ...originalMainPricing, currency: 'USD', usdCny: '7.1', definition: { tariff: { kind: 'constant' }, rates: [{ metric: 'input_tokens', unitQuantity: '1000000', price: '2', offPeakPrice: '1' }] } };
  await click('[data-setting="official"]');
  assert($('official-main-pricing').textContent.includes('USD 2（低峰 1）'));
  assert($('official-main-pricing').textContent.includes('结算汇率 7.1 元/美元'));
  assert.equal($('official-main-pricing').querySelector('a').href, originalMainPricing.sourceUrl);
  assert(!$('official-main-pricing').textContent.includes('128000 < Token ≤ 1000000'), 'Unselected model tiers are hidden');
  const beforeModelChange = calls.length;
  $('official-role-main').value = backupOfficialRoute.id;
  $('official-role-main').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(calls.length, beforeModelChange, 'Changing the selected main model updates pricing immediately without a network request');
  assert.equal($('official-main-pricing').querySelector('strong').textContent, backupOfficialRoute.name);
  assert($('official-main-pricing').textContent.includes('128000 < Token ≤ 1000000'));
  assert($('official-main-pricing').textContent.includes('思考 64'));
  assert($('official-main-pricing').textContent.includes('32768 Token'));
  for (const label of ['输入 Token', '缓存输入 Token', '输出 Token']) {
    assert($('official-main-pricing').textContent.includes(`输入 0 < Token ≤ 128000，每 1000000 ${label}：CNY 0${label === '输出 Token' ? '（思考 8）' : ''}`));
    assert($('official-main-pricing').textContent.includes(`输入 128000 < Token ≤ 1000000，每 1000000 ${label}：CNY 48${label === '输出 Token' ? '（思考 64）' : ''}`));
  }
  assert(!$('official-main-pricing').textContent.includes('USD 2'));
  assert(!$('official-main-pricing').textContent.includes('CNY undefined'));
  $('official-auxiliary').checked = false;
  $('settings-content').querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await settle();
  const disabledSelection = calls.filter(call => call.route === '/api/customize/official-services' && call.payload).at(-1).payload;
  assert.deepEqual(disabledSelection.roles, { main: backupOfficialRoute.id }); assert.equal(disabledSelection.auxiliaryEnabled, false); assert.equal(disabledSelection.makeDefault, false);
  assert.equal($('official-role-main').value, backupOfficialRoute.id); assert.equal($('official-auxiliary').checked, false);
  assert.equal(officialDefaultModel, defaultOfficialRoute.id, 'Saving a different main model with the default checkbox clear preserves the existing new-chat default');
  backupOfficialRoute.pricing = originalBackupPricing;
  defaultOfficialRoute.pricing = originalMainPricing; imageOfficialRoutes = []; selectedOfficialRoles = {};
  console.log('Official service DOM: main-model change immediately swaps prices; Qwen tiers/thinking allowance, off-peak rates, exchange rate/source and disabled consent/default preservation passed.');

  const adminEntry = $('settings-admin-entry');
  const localAdminEntry = $('settings-local-admin-entry');
  assert.equal(adminEntry.previousElementSibling.dataset.setting, 'import');
  assert.equal(adminEntry.hidden, true, 'Ordinary users have no administrator entry');
  assert.equal(localAdminEntry.hidden, true);
  await click(localAdminEntry);
  assert.equal($('admin-account-origin'), null, 'Opening the local admin view still requires permissions');
  await click('[data-setting="official"]');
  const beforeDenied = accountPopups.length;
  await click(adminEntry);
  assert.equal(accountPopups.length, beforeDenied, 'A forged click cannot open the admin bridge without permissions');
  adminPermissions = ['admin.read']; await click('[data-setting="official"]');
  assert.equal(adminEntry.hidden, false, 'Business admin permission enables the entry without requiring a platform Key');
  assert.equal(localAdminEntry.hidden, true, 'Dashboard readers cannot edit the local service');
  accountGesture = true; adminEntry.click(); accountGesture = false; await settle();
  const adminPopup = accountPopups.at(-1), adminChannel = new URL(adminPopup.url).searchParams.get('channel');
  assert.equal(adminPopup.inGesture, true, 'Admin popup opens synchronously in the user gesture');
  assert.equal(new URL(adminPopup.url).searchParams.get('target'), '/admin');
  assert.equal(document.querySelector('.settings-nav .selected').dataset.setting, 'official', 'Admin action preserves the settings category');
  window.dispatchEvent(new window.MessageEvent('message', { origin: 'https://ccagent.example.invalid', source: adminPopup, data: { type: 'ccagent:account-bridge-ready', channel: adminChannel, state: 'offline.payload.signature' } })); await settle();
  assert.equal(adminPopup.sent.length, 1);
  window.dispatchEvent(new window.MessageEvent('message', { origin: 'https://ccagent.example.invalid', source: adminPopup, data: { type: 'ccagent:account-bridge-complete', channel: adminChannel } })); await settle();
  adminPermissions = []; await click('[data-setting="official"]');
  assert.equal(adminEntry.hidden, true, 'A refreshed lookup removes revoked access');
  adminPermissions = ['admin.read']; await click('[data-setting="official"]');
  failAccess = true; await click('[data-setting="official"]');
  assert.equal(adminEntry.hidden, true, 'A failed lookup cannot retain earlier admin visibility'); failAccess = false;
  pendingAccess = Promise.resolve({ status: 401, ok: false, json: async () => ({ code: 'cloud_session_required', error: '云端登录已失效。' }) });
  await click('[data-setting="general"]');
  assert.ok($('settings-language'), 'Expired cloud permissions leave local settings available');
  await click('[data-setting="official"]');
  assert.match($('settings-content').textContent, /云端登录已失效/);
  assert.equal(location.pathname, '/', 'An expired cloud session keeps the workbench open');
  pendingAccess = null;
  let resolveAccess;
  pendingAccess = new Promise(resolve => { resolveAccess = resolve; });
  document.querySelector('[data-setting="official"]').click(); await settle();
  window.dispatchEvent(new window.Event('ccagent:account-changing'));
  resolveAccess({ ok: true, json: async () => ({ origin: 'https://ccagent.example.invalid', user: { id: 'offline-ui-user' }, permissions: ['admin.read'] }) }); await settle(); pendingAccess = null;
  assert.equal(adminEntry.hidden, true, 'An in-flight result cannot re-enable admin access after logout/account switching');
  adminPermissions = ['admin.read', 'roles.write', 'settings.write']; await click('[data-setting="general"]');
  assert.equal(localAdminEntry.hidden, false);
  await click(localAdminEntry);
  const connectionInput = $('admin-account-origin'), connectionForm = connectionInput.form;
  assert.equal(connectionInput.value, 'https://ccagent.example.invalid');
  assert.equal(connectionInput.type, 'url');
  connectionForm.dispatchEvent(new window.Event('submit', { cancelable: true })); await settle();
  assert.deepEqual(calls.filter(call => call.route === '/api/account/setup').at(-1).payload, {
    origin: 'https://ccagent.example.invalid', expectedOrigin: 'https://ccagent.example.invalid', expectedUserId: 'offline-ui-user',
  });
  assert.match(connectionForm.querySelector('[role="status"]').textContent, /无需更改/);
  adminPermissions = [];
  connectionForm.dispatchEvent(new window.Event('submit', { cancelable: true })); await settle();
  assert.equal(localAdminEntry.hidden, true);
  assert.equal(connectionInput.disabled, true);
  assert.match(connectionForm.querySelector('[role="status"]').textContent, /没有修改权限/);
  console.log('Admin settings DOM: cloud access, local connection settings, ordinary-user denial, permission revocation and account-switch race passed.');

  const beforeOfficialReads = calls.length;
  await click('[data-setting="official"]');
  const officialReads = calls.slice(beforeOfficialReads).filter(call => !call.payload).map(call => call.route);
  assert.deepEqual(officialReads, ['/api/customize/official-services'], 'Official settings uses one resource without duplicate permission or unrelated settings reads');
  let releaseSlowSettings;
  pendingAccess = new Promise(resolve => { releaseSlowSettings = resolve; });
  document.querySelector('[data-setting="official"]').click(); await settle();
  await click('[data-setting="general"]');
  assert($('settings-language'), 'General settings renders while earlier official and administrator requests are still pending');
  releaseSlowSettings({ ok: true, json: async () => ({ origin: 'https://ccagent.example.invalid', user: { id: 'offline-ui-user' }, permissions: [] }) });
  await settle(); pendingAccess = null;
  assert($('settings-language'), 'Late settings result cannot replace the newly selected page');
  console.log('Settings performance DOM: one official request, nonblocking permissions, immediate category changes and stale response isolation passed.');

  await click('[data-customize-view="teams"]'); assert(!$("teams-view").classList.contains("hidden"));
  await click("#teams-create"); assert($("edit-team-name"));
  $("editor-requirements").value = "Organize a team"; await click(".editor-generate");
  assert.equal($("edit-team-id").value, "qa-team"); assert.equal(document.querySelectorAll(".team-role-row").length, 1);
  await click(action("保存团队")); assert(calls.some((c) => c.route === "/api/customize/teams" && c.payload?.roles?.[0].name === "reviewer"));
  await click("#teams-global"); assert.equal(teamEnabled, false); assert(![...$("home-team").options].some((o) => o.value === "auto"));

  await click('[data-view="library"]'); await click("#library-rag");
  await click(action("＋ 添加知识库")); $("edit-rag-id").value = "offline"; $("edit-rag-name").value = "Offline KB"; $("edit-rag-url").value = "https://example.test/retrieve";
  await click(action("保存知识库")); assert(calls.some((c) => c.route === "/api/customize/rag" && c.payload?.id === "offline"));
  await click('[data-view="visualization"]'); assert(!$("visualization-view").classList.contains("hidden")); assert($("viz-dropzone")); assert($("sidebar").classList.contains("hidden")); assert.equal(new URLSearchParams(location.search).get("view"), "visualization");
  assert(calls.some((c) => c.route.startsWith("/api/visualization?workspace=")), "Sidebar entry loads the actual workspace-scoped visualization API");
  const chartStyles = document.createElement("style"); chartStyles.textContent = await fs.readFile(path.join(root, "web/styles.css"), "utf8") + await fs.readFile(path.join(root, "web/visualization.css"), "utf8"); document.head.append(chartStyles);
  assert(["#f6f8fe", "rgb(246, 248, 254)"].includes(window.getComputedStyle(document.querySelector(".content")).backgroundColor), "Visualization background overrides the normal content surface");
  console.log("Offline Web DOM: all six feature entries, generation/edit/save dialogs, literal rendering, skill toggles, model selector linkage, team controls, settings and RAG forms passed.");
  console.log("Workspace/composer DOM: search removed with history retained, right-side directory browse, all preview renderers, safe text, reference chips, 7 executable menu actions, keyboard/outside dismissal, picker and drag-and-drop uploads, commands/search submission, plan mode and retry preservation passed.");

  // Use the real application and picker to keep two project tasks alive.
  const projectA = "C:\\offline-project", projectB = "D:\\并行项目 B";
  const projectBSession = "55555555-5555-4555-8555-555555555555";
  const olderProjectBSession = "66666666-6666-4666-8666-666666666666";
  const projectBChats = [
    ...Array.from({ length: 5 }, (_, index) => ({ sessionId: `cached-b-${index}`, firstPrompt: `B saved chat ${index + 1}` })),
    { sessionId: olderProjectBSession, firstPrompt: "B older chat" },
  ];
  let currentProject = projectA, projectBBusy = false, slowChanges, releaseOldChanges, unavailableProject;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (route, options = {}) => {
    const workspace = options.headers?.["x-ccagent-workspace"] ? decodeURIComponent(options.headers["x-ccagent-workspace"]) : currentProject;
    const payload = options.body ? JSON.parse(options.body) : null;
    if (route === "/api/bootstrap" && workspace === unavailableProject) {
      calls.push({ route, payload, headers: options.headers });
      return { status: 409, ok: false, json: async () => ({ error: "Project is no longer available", code: "workspace_not_open" }) };
    }
    let data;
    if (route === "/api/workspaces/chats") data = { projects: [{ workspace: projectA, chats: recentSessions }, { workspace: projectB, chats: [...(projectBBusy ? [{ sessionId: projectBSession, firstPrompt: "B project task" }] : []), ...projectBChats] }] };
    else if (route === "/api/workspaces") data = { current: workspace, recent: [projectA, projectB], locations: [], nativePickerAvailable: false, activeWorkers: [{ workspace: projectA, busy: true, activeSessionId: sessionId }, { workspace: projectB, busy: projectBBusy, activeSessionId: projectBBusy ? projectBSession : null }] };
    else if (route.startsWith("/api/workspaces/browse")) data = { path: new URL(route, location.href).searchParams.get("path"), parent: null, breadcrumbs: [], folders: [], total: 0 };
    else if (route === "/api/workspaces/select") { currentProject = payload.path; data = { workspace: currentProject, activeSessionId: currentProject === projectA ? sessionId : projectBBusy ? projectBSession : null, preservedBackgroundTasks: true }; }
    else if (route === "/api/bootstrap") data = { workspace, sessions: workspace === projectA ? recentSessions : projectBBusy ? [{ sessionId: projectBSession, firstPrompt: "B project task" }] : [], version: "test", model: "fixture", defaultMode: "plan" };
    else if (route === "/api/changes" && workspace === projectA && slowChanges) { slowChanges = false; return new Promise(resolve => { releaseOldChanges = resolve; }); }
    else if (route === "/api/sessions" && workspace === projectB) data = { sessionId: projectBSession, snapshot: { sessionId: projectBSession, mode: "plan", model: "fixture", messages: [], team: "off", busy: false } };
    else if (route === `/api/sessions/${projectBSession}/messages`) { assert.equal(workspace, projectB); projectBBusy = true; data = { accepted: true }; }
    else if (route === `/api/sessions/${projectBSession}`) { assert.equal(workspace, projectB); data = { sessionId: projectBSession, mode: "plan", model: "fixture", messages: [], team: "off", busy: projectBBusy }; }
    else if (route === `/api/sessions/${olderProjectBSession}`) { assert.equal(workspace, projectB); data = { sessionId: olderProjectBSession, mode: "plan", model: "fixture", messages: [{ role: "user", content: "Archive from project B" }], team: "off", busy: false }; }
    else return originalFetch(route, options);
    calls.push({ route, payload, headers: options.headers });
    return { ok: true, json: async () => data };
  };
  await click("#new-task");
  await click("#recent-list .recent-item");
  const projectATurn = "4319d037-dfc3-4b03-aa03-8120c619e31e";
  const releaseProjectSuggestion = holdNextPrompt(projectATurn);
  emit({ type: "turn_started", turnId: projectATurn });
  emit({ type: "assistant", message: { role: "assistant", content: "项目 A 的数据已汇总。" } });
  emit({ type: "turn_complete", reason: "completed", turnId: projectATurn, nextPromptTurnId: projectATurn });
  await settle();
  const pendingProjectSuggestion = calls.findLast(call => call.payload?.turnId === projectATurn && call.route.endsWith("/next-prompt"));
  assert.equal(pendingProjectSuggestion?.headers?.["x-ccagent-workspace"], encodeURIComponent(projectA), "The suggestion request is scoped to its workspace");
  const projectASource = lastEventSource;
  recoveredSessionSnapshot = { sessionId, mode: "plan", model: "fixture", messages: [], team: "off", busy: true };
  $("thread-input").value = "A project draft";
  assert.equal(new URL(lastEventSource.url, location.href).searchParams.get("workspace"), projectA);
  slowChanges = true;
  $("activity-refresh").click(); await settle();
  let resolveOldMode;
  pendingModeSave = new Promise(resolve => { resolveOldMode = resolve; });
  selectMode("thread-mode-select", $("thread-mode-select").value === "full" ? "auto" : "full");
  const beforeProjectSwitch = calls.length;
  async function switchProject(folder) {
    await click("#context-workspace");
    assert.match($("workspace-recent").textContent, /执行中/);
    $("workspace-input").value = folder;
    await click("#workspace-use");
    assert($("workspace-overlay").classList.contains("hidden"));
  }
  await switchProject(projectB);
  assert(projectASource.closed, "Switching closes only the view's event connection");
  assert.equal($("workspace-path").textContent, projectB);
  assert(!$("home-view").classList.contains("hidden"));
  assert.equal($("thread-input").value, "", "Project A's draft is not shown in project B");
  assert.equal($("home-effort").disabled, false, "A task in project A does not lock project B's composer");
  const staleProjectSuggestion = "请核对项目 A 的私有汇总。";
  releaseProjectSuggestion(staleProjectSuggestion); await settle();
  assert.notEqual(homeDraft.placeholder, staleProjectSuggestion);
  assert.notEqual(threadDraft.placeholder, staleProjectSuggestion, "A slow follow-up from project A never appears after switching workspaces");
  releaseOldChanges({ ok: true, json: async () => ({ files: [{ path: "stale-project-a.txt", status: "M" }] }) }); await settle();
  assert(!$("changes-list").textContent.includes("stale-project-a.txt"), "A late response cannot replace project B's changes");
  projectASource.onmessage({ data: JSON.stringify({ type: "assistant", message: { role: "assistant", content: "stale A event" } }) });
  assert(!$("timeline").textContent.includes("stale A event"));
  $("home-input").value = "Run the second project in parallel";
  $("home-form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); await settle();
  assert(projectBBusy, `B submit failed: ${$("toast").textContent}; ${calls.slice(beforeProjectSwitch).map(call => call.route).join(",")}`);
  assert.equal(new URL(lastEventSource.url, location.href).searchParams.get("workspace"), projectB);
  lastEventSource.onmessage({ data: JSON.stringify({ type: "turn_started" }) });
  resolveOldMode(); await settle(); pendingModeSave = undefined;
  assert.equal($("thread-mode-select").value, "plan", "A late mode response from A cannot change B's active permission");
  assert.equal($("thread-mode-select").disabled, false, "B can change its own mode independently");
  await switchProject(projectA);
  assert.equal(new URLSearchParams(location.search).get("session"), sessionId);
  assert.equal(new URLSearchParams(location.search).get("workspace"), projectA);
  assert.equal($("thread-input").placeholder, "追加问题或补充要求…", "Returning to A restores its still-running task");
  assert.equal($("thread-input").value, "A project draft", "Returning to A restores its own text draft");
  await switchProject(projectB);
  assert.equal(new URLSearchParams(location.search).get("session"), projectBSession);
  assert.equal($("thread-input").placeholder, "追加问题或补充要求…", "Returning to B restores its independent running task");
  assert.equal(calls.slice(beforeProjectSwitch).filter(call => call.route.endsWith("/interrupt")).length, 0, "Project switching never interrupts either root task");
  assert(calls.slice(beforeProjectSwitch).some(call => call.headers?.["x-ccagent-workspace"] === encodeURIComponent(projectB)), "Unicode project paths are encoded in request headers");
  console.log("Parallel projects DOM: independent submissions, running-task restoration, encoded request/SSE/URL binding, picker task status and stale response/event isolation passed.");

  await switchProject(projectA);
  const projectGroup = folder => [...$("recent-list").children].find(node => node.dataset.workspace === folder);
  const groupB = () => projectGroup(projectB);
  assert.match(projectGroup(projectA).textContent, /保留的历史任务/);
  assert(!projectGroup(projectA).textContent.includes("B older chat"));
  const folderB = groupB().querySelector(".workspace-project");
  if (folderB.getAttribute("aria-expanded") === "true") await click(folderB);
  assert(groupB().querySelector(".sidebar-project-chats").hidden);
  await click(groupB().querySelector(".workspace-project"));
  assert(!groupB().querySelector(".sidebar-project-chats").hidden);
  assert.equal(groupB().querySelectorAll(".recent-item").length, 5);
  await click(groupB().querySelector(".sidebar-project-more"));
  const archived = [...groupB().querySelectorAll(".recent-item")].find(node => node.textContent === "B older chat");
  await click(archived);
  assert.equal(new URLSearchParams(location.search).get("session"), olderProjectBSession, "Opening an archived chat chooses the clicked session over the project's running chat");
  assert.equal(new URLSearchParams(location.search).get("workspace"), projectB);
  assert.equal(groupB().querySelector('[aria-current="true"]').textContent, "B older chat");
  assert.match($("timeline").textContent, /Archive from project B/);
  assert(projectBBusy);
  console.log("Project sidebar DOM: projects group their own chats, collapse and reveal overflow, and directly reopen archived chats without interrupting running ones.");

  unavailableProject = projectB;
  currentProject = projectA;
  const beforeUnavailableRecovery = calls.length;
  await click("#refresh-all");
  const recoveryCalls = calls.slice(beforeUnavailableRecovery);
  const bootstrapRecovery = recoveryCalls.filter(call => call.route === "/api/bootstrap");
  assert.equal(bootstrapRecovery.length, 2, "An unavailable project triggers one unbound bootstrap retry");
  assert.equal(bootstrapRecovery[0].headers["x-ccagent-workspace"], encodeURIComponent(projectB));
  assert.equal(bootstrapRecovery[1].headers["x-ccagent-workspace"], undefined, "Recovery removes the unavailable project header");
  assert.equal($("workspace-path").textContent, projectA);
  assert(!$("home-view").classList.contains("hidden"));
  assert.equal(new URLSearchParams(location.search).get("session"), null, "A stale saved session is not opened in the default project");
  assert.equal(new URLSearchParams(location.search).get("workspace"), null, "Recovery removes the unavailable project URL binding");
  assert.equal(recoveryCalls.filter(call => call.route.endsWith("/messages") || call.route.endsWith("/interrupt")).length, 0, "Recovery neither submits nor interrupts tasks");
  assert.match($("toast").textContent, /原工作文件夹不可用/);
  await click("#context-workspace");
  assert(!$("workspace-overlay").classList.contains("hidden"), "The project picker remains usable after account or directory changes");
  await click("#workspace-cancel");
  console.log("Unavailable project DOM: one unbound bootstrap recovery, removed stale URL/session, default project restored and usable project picker passed.");

  const planPath = "parking-layout/parking-305x430m.dxf";
  const savedFetch = globalThis.fetch;
  let requestedPlan;
  globalThis.fetch = async (route, options) => {
    const url = new URL(route, location.href);
    if (url.pathname !== "/api/cadcraft/file") return savedFetch(route, options);
    requestedPlan = { path: url.searchParams.get("path"), workspace: url.searchParams.get("workspace"), header: options.headers["x-ccagent-workspace"] };
    return { ok: true, json: async () => ({ name: "parking-305x430m.dxf", data: "RFhG" }) };
  };
  await click("#recent-list .recent-item");
  lastEventSource.onmessage({ data: JSON.stringify({ type: "assistant", message: { role: "assistant", content: [
    String.raw`[完整车位总平面](C:\offline-project\parking-layout\parking-305x430m.dxf)`,
    "`parking-layout/备选.DWG`",
    "[越界文件](../private.dxf)",
    String.raw`[其他工作区的文件](D:\outside\other.dxf)`,
  ].join("\n") } }) });
  const drawings = [...$("timeline").querySelectorAll("[data-cad-drawing]")];
  assert.deepEqual(drawings.map(button => button.dataset.cadDrawing), [planPath, "parking-layout/备选.DWG"]);
  assert.match(drawings[0].textContent, /完整车位总平面.*在 CAD 中打开/);
  await click(drawings[0]);
  const cadFrame = $("cadcraft-stage").querySelector("iframe");
  assert(cadFrame);
  assert(!$("cadcraft-view").classList.contains("hidden"));
  assert.equal(requestedPlan, undefined, "The drawing request waits for CAD readiness");
  let openedPlan;
  const cadWindow = cadFrame.contentWindow ?? {};
  if (!cadFrame.contentWindow) Object.defineProperty(cadFrame, "contentWindow", { value: cadWindow });
  cadWindow.cadcraft = { request(method, input) {
    if (method === "ui.inspect") return { session: { documents: [{ index: 0, title: openedPlan?.name || "Drawing1", active: true, dirty: false, revision: 1 }] } };
    if (method === "engine.execute" && input.command === "open") { openedPlan = input.params; return {}; }
    if (method === "drawing.inspect") return { title: openedPlan.name, skipped: { count: 0 } };
    throw new Error("Unexpected CAD fixture request: " + method);
  } };
  window.dispatchEvent(new window.MessageEvent("message", { origin: location.origin, source: cadWindow, data: { type: "cadcraft:ready" } }));
  await settle();
  assert.deepEqual(requestedPlan, { path: planPath, workspace: projectA, header: encodeURIComponent(projectA) });
  assert.deepEqual(openedPlan, { name: "parking-305x430m.dxf", data: "RFhG" });
  assert.match($("cadcraft-status").textContent, /已打开 parking-305x430m\.dxf/);
  assert.equal(drawings[0].disabled, false);
  globalThis.fetch = savedFetch;
  console.log("CAD Drawing DOM: workspace-scoped DXF/DWG reply actions, CAD readiness and active drawing open passed.");

  const parkingCard = { type: "interaction", kind: "question", id: "parking-card", request: { questions: [], parking: {
    draft: { scene: "outdoor", project: "new", use: "public", total: 100, evReady: 10 }, missing: [],
    drawing: { id: "drawing-3", title: "Drawing3", layers: ["0"], metersPerUnit: 0.0254, unitsLabel: "英寸",
      boundaryCandidates: [{ handle: "100", layer: "0", vertexCount: 5 }] },
  } } };
  emit(parkingCard);
  assert($('interaction-overlay').classList.contains("hidden"), "An inline CAD question must leave the canvas interactive");
  const parkedForm = $("timeline").querySelector(".parking-question-card");
  assert(parkedForm);
  const parkField = name => parkedForm.querySelector(`[name="${name}"]`);
  const parkSet = (name, value) => {
    parkField(name).value = value;
    parkField(name).dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  parkSet("boundaryScope", "site");
  parkSet("metersPerUnit", "1");
  parkSet("gateMethod", "coordinates");
  parkSet("gateCenter", "13.5, 12");
  parkSet("gateWidthMeters", "7");
  parkSet("gateDirection", "entry");
  [...parkedForm.querySelectorAll("button")].find(button => button.textContent === "添加出入口").click();
  const secondGate = parkedForm.querySelectorAll(".parking-card-gate-row")[1];
  secondGate.querySelector('[name="gateCenter"]').value = "7.5, 0";
  secondGate.querySelector('[name="gateWidthMeters"]').value = "7";
  secondGate.querySelector('[name="gateDirection"]').value = "exit";
  emit(parkingCard);
  assert.equal($("timeline").querySelectorAll(".parking-question-card").length, 1, "Replay keeps the editable card and input");
  assert.equal(parkField("metersPerUnit").value, "1");
  parkedForm.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
  await settle();
  const parkingResponse = calls.findLast(({ route, payload }) => route.endsWith("/respond") && payload?.id === "parking-card");
  assert(parkingResponse);
  assert.deepEqual(JSON.parse(parkingResponse.payload.answers.parking), { boundaryHandles: ["100"], metersPerUnit: 1,
    scene: "outdoor", project: "new", use: "public", boundaryScope: "site", total: 100, evReady: 10,
    entrances: [{ center: [13.5, 12], widthMeters: 7, direction: "entry" }, { center: [7.5, 0], widthMeters: 7, direction: "exit" }],
  });
  assert(!$("timeline").querySelector(".parking-question-card"), "Answered cards release their canvas callbacks");
  console.log("CAD Parking Chat DOM: inline question event, mixed direction answer, duplicate replay and structured chat submission passed.");

  $("energy-entry").click();
  await settle();
  const energyButton = label => [...$("energy-view").querySelectorAll("button")].find(button => button.textContent.trim() === label);
  const officeEntry = $("energy-view").querySelector('button[data-energy-type="office"]');
  assert.equal(officeEntry?.getAttribute("aria-label"), "办公楼合同能源管理");
  officeEntry.click();
  await settle();
  assert.equal(energyButton("合同能源 Agent"), undefined);
  const energyComposer = $("thread-form");
  const energyPrompt = $("thread-input");
  assert(energyComposer.closest(".energy-agent-host"));
  assert(!$("energy-view").querySelector(".energy-composer"), "The generic form replaces the energy-only composer");
  assert.equal(energyButton("对话"), undefined);
  assert.equal(energyButton("方案与工具"), undefined);
  const energyActivity = () => $("energy-view").querySelector(".energy-workbench-activity");
  assert(energyActivity().classList.contains("hidden"), "The chat starts without a separate tool view.");
  energyButton("投资运营测算").click();
  await settle();
  assert(!$("energy-finance").classList.contains("hidden"));
  energyButton("投资运营测算").click();
  assert(!energyComposer.closest(".energy-work").classList.contains("hidden"));
  energyButton("编辑方案").click();
  await settle();
  assert(!$("energy-drawer").classList.contains("hidden"));
  $("energy-view").querySelector('[aria-label="关闭方案编辑"]').click();
  assert($("energy-drawer").classList.contains("hidden"));
  assert.equal(energyPrompt.disabled, false, "Closing either privileged surface leaves the shared composer usable");
  const sendEnergy = text => {
    energyPrompt.value = text;
    energyPrompt.dispatchEvent(new window.Event("input", { bubbles: true }));
    energyComposer.requestSubmit();
  };
  const beforeTask = calls.length;
  const surveyDrop = new window.DataTransfer();
  surveyDrop.items.add(new window.File(["建筑面积,140"], "核定清单.csv", { type: "text/csv" }));
  assert(drag("thread-input", "drop", surveyDrop).defaultPrevented);
  await settle();
  sendEnergy("读取合同工作区里的交付清单，整理成本说明。");
  await settle();
  assert($("thread-view").closest(".energy-agent-host"), "Generic CCAGENT conversation remains inside the energy workbench");
  assert.equal(new URL(location.href).searchParams.get("view"), "energy");
  const energySubmission = calls.slice(beforeTask).find(({ route }) => route === `/api/sessions/${energyAgentId}/messages`);
  assert.deepEqual(energySubmission.payload.energySurveyFiles, [".ccagent/attachments/id/核定清单.csv"]);
  assert($("thread-input-attachments").classList.contains("hidden"), "The first Energy send consumes attachments restored into its new session.");
  assert(!calls.slice(beforeTask).some(({ route }) => route === "/api/energy/chat"), "Ordinary tasks bypass report generation");
  emit({ type: "turn_started", turnId: "energy-agent-turn", startedAt: new Date().toISOString() });
  emit({ type: "tool_start", id: "energy-agent-read", name: "Read" });
  assert.equal($("timeline").querySelector(".tool-name").textContent, "Read");
  assert.equal($("stop-button").classList.contains("hidden"), false);
  waterCards.set("default", { id: energyWaterOperationId, revision: 0, status: "choose", inputs: waterInputs, defaults: waterInputs, sources: {} });
  rainwaterCards.set("default", { id: energyRainwaterOperationId, revision: 0, status: "choose", inputs: rainwaterInputs, sources: {} });
  emit(nativeWaterCard); emit(nativeRainwaterCard);
  assert.equal(inlineWaterCard(), null, "A workbench chat cannot display another task's water-saving card");
  assert.equal(inlineRainwaterCard(), null, "A workbench chat cannot display another task's rainwater card");
  for (const [name, id, label] of [["WaterSavingRetrofit", "water", "节水改造"], ["RainwaterReuse", "rain", "雨水回用"]]) {
    emit({ type: "tool_start", id, name });
    emit({ type: "tool_result", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id,
      content: JSON.stringify({ status: "awaiting_confirmation", taskId: "default" }) }] } });
    await settle();
    const toolHandoff = [...$("timeline").querySelectorAll(".energy-tool-handoff")].find(node => node.textContent.includes(label));
    assert(toolHandoff, `${name} surfaces the inline workbench handoff`);
    assert(energyActivity().classList.contains("hidden"), "Tool receipts keep the live assistant visible");
    toolHandoff.click();
    const [card, selector, status] = name === "WaterSavingRetrofit"
      ? [inlineWaterCard(), ".energy-water-saving-card", "waterSavingStatus"]
      : [inlineRainwaterCard(), ".energy-rainwater-card", "rainwaterStatus"];
    assert.equal(card.querySelector(selector).dataset[status], "choose");
    assert.equal(document.activeElement, card);
    assert(energyActivity().classList.contains("hidden"), "The handoff focuses the inline card without opening the workbench activity");
  }
  assert.equal(inlineWaterCard(), null, "A legacy direct handoff also replaces the previous pending card in the current task");
  assert.equal($("timeline").querySelector(".water-saving-handoff"), null);
  const lightingOperationId = "82ae0f0c-e29e-4bed-aef6-f92d8ae07a59";
  lightingCards.set("default", { id: lightingOperationId, revision: 0, status: "choose",
    inputs: { baselineKwh: 4000, electricityPrice: 0.7, installationUnitCost: 34.93, targetKwh: 1000,
      groups: [{ id: "office", name: "办公区", count: 100, beforeW: 40,
        candidates: [{ id: "panel", name: "办公面板灯", afterW: 20, unitCost: 80 }] }] }, sources: {} });
  const lightingEvent = { type: "energy_workbench_card", tool: "lighting-optimization", taskId: "default",
    operationId: lightingOperationId, sequence: 100 };
  emit(lightingEvent); emit(lightingEvent);
  await settle();
  const inlineLighting = () => $("timeline").querySelector(".chat-lighting-optimization-card .energy-lighting-optimization-card");
  assert.equal($("timeline").querySelectorAll(".chat-lighting-optimization-card").length, 1);
  assert.equal(inlineLighting().dataset.lightingOptimizationStatus, "choose");
  inlineLighting().querySelector("form").requestSubmit();
  await settle();
  assert.equal(inlineLighting().dataset.lightingOptimizationStatus, "review");
  await click([...inlineLighting().querySelectorAll("button")].find(button => button.textContent === "确认并求解"));
  assert.equal(inlineLighting().dataset.lightingOptimizationStatus, "done");
  assert.match(inlineLighting().textContent, /已求得达到目标的最低投资组合/u);
  assert(energyActivity().classList.contains("hidden"));
  const monitorOperationId = "82ae0f0c-e29e-4bed-aef6-f92d8ae07a57";
  monitoringCards.set("default", { id: monitorOperationId, revision: 0, status: "choose", sources: {},
    inputs: { meterRows: Array.from({ length: 8 }, (_, index) => ({ id: `meter${index + 1}`, ...(index ? {} : { target: 4, installed: 2 }) })),
      existingMeters: {}, connectedMeters: {}, investment: { mode: "direct", total: 1800,
        items: ["monitorSoftwareCount", "monitorServerCount", "monitorGatewayCount", "monitorNewElectricMeters", "monitorNewWaterMeters", "monitorCable"]
          .map(id => ({ id })) } } });
  const monitorEvent = { type: "energy_workbench_card", tool: "monitoring-platform", taskId: "default",
    operationId: monitorOperationId, sequence: 101 };
  emit(monitorEvent); emit(monitorEvent);
  await settle();
  const inlineMonitor = () => $("timeline").querySelector(".chat-monitoring-platform-card .energy-monitoring-platform-card");
  assert.equal($("timeline").querySelectorAll(".chat-monitoring-platform-card").length, 1);
  assert.equal(inlineMonitor().dataset.monitoringPlatformStatus, "choose");
  const monitoringButton = label => [...inlineMonitor().querySelectorAll("button")].find(button => button.textContent === label);
  inlineMonitor().querySelector("form").requestSubmit();
  await settle();
  assert.equal(inlineMonitor().dataset.monitoringPlatformStatus, "review");
  monitoringBasisChanged = true;
  await click(monitoringButton("确认并测算"));
  assert.equal(inlineMonitor().dataset.monitoringPlatformStatus, "review");
  const monitorWrapper = inlineMonitor().closest(".chat-monitoring-platform-card");
  assert.match(monitorWrapper.textContent, /项目数据库已更新/u);
  const monitorRequests = () => calls.filter(call => call.route.startsWith("/api/energy/monitoring-platform?") && call.payload);
  assert.equal(monitorRequests().at(-1).payload.op, "confirm");
  await click([...monitorWrapper.querySelectorAll("button")].find(button => button.textContent === "重新读取项目数据"));
  assert.equal(monitorRequests().at(-1).payload.op, "refresh");
  assert.equal(inlineMonitor().dataset.monitoringPlatformStatus, "choose");
  assert.equal(inlineMonitor().querySelector('[name="meter1Target"]').value, "5");
  assert.match(inlineMonitor().textContent, /最新用能点位清单/u);
  inlineMonitor().querySelector("form").requestSubmit();
  await settle();
  await click(monitoringButton("确认并测算"));
  assert.deepEqual(monitorRequests().slice(-5).map(call => call.payload.op), ["review", "confirm", "refresh", "review", "confirm"]);
  assert.equal(inlineMonitor().dataset.monitoringPlatformStatus, "done");
  assert.match(inlineMonitor().textContent, /核定投资总额1,800.00 元.*分户电表5240%3/u);
  assert(energyActivity().classList.contains("hidden"));
  const solarOperationId = "82ae0f0c-e29e-4bed-aef6-f92d8ae07a58";
  solarCards.set("default", { id: solarOperationId, revision: 0, status: "choose", sources: { solarRoofCapacityKw: "当前任务调查表" },
    inputs: { solarRoofCapacityKw: "40", solarRoofUnitCost: "1.9", solarGroundCapacityKw: "30", solarGroundUnitCost: "2.7",
      solarWallCapacityKw: "20", solarWallUnitCost: "3.5" } });
  const solarEvent = { type: "energy_workbench_card", tool: "solar-pv", taskId: "default", operationId: solarOperationId, sequence: 102 };
  emit(solarEvent); emit(solarEvent);
  await settle();
  const inlineSolar = () => $("timeline").querySelector(".chat-solar-pv-card .energy-solar-pv-card");
  assert.equal($("timeline").querySelectorAll(".chat-solar-pv-card").length, 1);
  assert.equal(inlineSolar().dataset.solarPvStatus, "choose");
  assert.match(inlineSolar().textContent, /当前任务调查表/u);
  inlineSolar().querySelector("form").requestSubmit();
  await settle();
  assert.equal(inlineSolar().dataset.solarPvStatus, "review");
  await click([...inlineSolar().querySelectorAll("button")].find(button => button.textContent === "确认并测算"));
  assert.equal(inlineSolar().dataset.solarPvStatus, "done");
  assert.match(inlineSolar().textContent, /光伏投资合计227,000\.00 元/u);
  assert.match(inlineSolar().querySelector("tbody").textContent, /屋顶40 kWp1\.9 元\/Wp76,000\.00 元地面30 kWp2\.7 元\/Wp81,000\.00 元建筑墙面20 kWp3\.5 元\/Wp70,000\.00 元/u);
  assert(energyActivity().classList.contains("hidden"));
  const transformerOperationId = "82ae0f0c-e29e-4bed-aef6-f92d8ae07a60";
  transformerCards.set("default", { id: transformerOperationId, revision: 0, status: "choose",
    sources: { transformerAuditSavingKwh: "能源审计报告" }, inputs: { transformerOldModel: "S9-100/10", transformerAuditSavingKwh: "2397" } });
  const transformerEvent = { type: "energy_workbench_card", tool: "transformer-efficiency", taskId: "default", operationId: transformerOperationId, sequence: 103 };
  emit(transformerEvent); emit(transformerEvent);
  await settle();
  const inlineTransformer = () => $("timeline").querySelector(".chat-transformer-efficiency-card .energy-transformer-efficiency-card");
  assert.equal($("timeline").querySelectorAll(".chat-transformer-efficiency-card").length, 1);
  assert.equal(inlineTransformer().dataset.transformerEfficiencyStatus, "choose");
  assert.equal(inlineTransformer().querySelector('[name="transformerInBaseline"]').value, "待核");
  assert.equal(inlineTransformer().querySelector('[name="transformerInvestment"]').value, "");
  assert.match(inlineTransformer().textContent, /能源审计报告/u);
  inlineTransformer().querySelector("form").requestSubmit();
  await settle();
  assert.equal(inlineTransformer().dataset.transformerEfficiencyStatus, "review");
  const resultSection = label => [...inlineTransformer().querySelectorAll("section")].find(section => section.querySelector("h4").textContent === label);
  assert.match(resultSection("审计报告口径").textContent, /年节电量2,397 kWh/u);
  assert.match(resultSection("参考工况复算").textContent, /年节电量2,366\.514 kWh.*差额（审计减复算）30\.486 kWh/u);
  assert.match(resultSection("购电计量边界核定").textContent, /纳入购电基线的年节电量待核/u);
  assert.match(resultSection("改造投资").textContent, /核定投资总额待核/u);
  await click([...inlineTransformer().querySelectorAll("button")].find(button => button.textContent === "返回修改"));
  assert.equal(inlineTransformer().dataset.transformerEfficiencyStatus, "choose");
  inlineTransformer().querySelector('[name="transformerInvestment"]').value = "46400";
  inlineTransformer().querySelector('[name="transformerInBaseline"]').value = "是";
  inlineTransformer().querySelector("form").requestSubmit();
  await settle();
  await click([...inlineTransformer().querySelectorAll("button")].find(button => button.textContent === "确认并测算"));
  assert.equal(inlineTransformer().dataset.transformerEfficiencyStatus, "done");
  assert.match(resultSection("购电计量边界核定").textContent, /原损耗已计入.*纳入购电基线的年节电量2,366\.514 kWh/u);
  assert.match(resultSection("改造投资").textContent, /核定投资总额46,400\.00 元/u);
  assert(energyActivity().classList.contains("hidden"));
  const transformerNextTask = "请按刚才核定的年节电量，计算变压器改造的投资回收期。";
  nextPromptReplies.set("energy-agent-turn", transformerNextTask);
  emit({ type: "assistant", message: { role: "assistant", content: "变压器的年节电量与改造投资已核定。" } });
  emit({ type: "turn_complete", reason: "completed", turnId: "energy-agent-turn", nextPromptTurnId: "energy-agent-turn" });
  await settle();
  assert.equal(calls.findLast(call => call.route.endsWith("/next-prompt"))?.route, `/api/sessions/${energyAgentId}/next-prompt`);
  assert.equal(energyPrompt.placeholder, transformerNextTask, "The Energy task forecasts a follow-up in the same composer");
  assert.equal(energyPrompt.value, "");
  energyPrompt.focus();
  draftKey(energyPrompt, "Escape");
  assert.notEqual(energyPrompt.placeholder, transformerNextTask);
  assert(!draftKey(energyPrompt, "Tab"), "Escape dismisses the suggestion and restores ordinary Tab navigation");
  const surveyReviewPrompt = (id, stale = false) => ({
    type: "interaction", kind: "question", id, request: { questions: [], energySurveyReview: {
      status: stale ? "stale" : "ready", revision: 18, conflicts: [],
      fields: [{ id: "buildingArea", label: "建筑面积", unit: "m²", value: "140", source: "现场核验台账.pdf · 第 4 页" }],
      ...(stale && { review: { reviewer: "李工", reviewedAt: "2026-12-10T00:00:00.000Z" } }),
    } },
  });
  const reviewDialog = () => document.querySelector(".energy-survey-review-dialog[open]");
  energyAgentPending = {type:"interaction",kind:"question",id:"measure-test",request:{questions:[],energyMeasureDiagnosis:{
    status:"preview",version:"1.0",revision:18,query:{observation:"夜间基础负荷偏高"},items:[
      {code:"K-06",name:"分体空调群控",issue:"现场无分体空调",reasons:[],fields:[],status:"暂排除"},
      {code:"E-11",name:"能源监测",card:"monitoring-platform",status:"待补证",reasons:[],fields:[]}
    ]}}};
  emit(energyAgentPending);
  const diagnosis=$("timeline").querySelector(".measure-card");
  assert(diagnosis.querySelector('input[value="K-06"]').disabled);
  diagnosis.querySelector('input[value="E-11"]').click();
  [...diagnosis.querySelectorAll("button")].find(b=>b.textContent.includes("确认并打开")).click();
  await settle();
  assert.deepEqual(calls.findLast(({route})=>route.endsWith("/respond")).payload,
    {id:"measure-test",answers:{measureChoice:JSON.stringify({selected:["E-11"],open:true})}});
  assert.equal($("timeline").querySelector(".measure-card"),null);
  energyAgentPending = surveyReviewPrompt("energy-survey-review");
  emit(energyAgentPending);
  const reviewForm = reviewDialog().querySelector("form");
  const reviewer = reviewForm.querySelector('input[name="energySurveyReviewer"]');
  const sign = reviewForm.querySelector("button[type=submit]");
  assert.match(reviewForm.textContent, /建筑面积140 m²现场核验台账\.pdf · 第 4 页/u);
  assert.equal(sign.disabled, true);
  reviewer.value = " 张工 ";
  reviewer.dispatchEvent(new Event("input", { bubbles: true }));
  assert.equal(sign.disabled, false);
  emit(energyAgentPending);
  emit({ type: "session_snapshot_required" });
  await settle();
  assert.equal(reviewDialog().querySelector("form"), reviewForm);
  assert.equal(reviewer.value, " 张工 ");
  assert.equal($("timeline").querySelectorAll(".energy-survey-review-card").length, 1);
  reviewForm.requestSubmit();
  await settle();
  assert.deepEqual(calls.findLast(({ route }) => route.endsWith("/respond")).payload,
    { id: "energy-survey-review", answers: { energySurveyReviewer: "张工" } });
  assert.equal(reviewDialog(), null);
  assert.equal($("timeline").querySelector(".energy-survey-review-card"), null);
  const surveySnapshotReads = () => calls.filter(({ route }) => route === "/api/energy" || route.startsWith("/api/energy/admin?")).length;
  const beforeVerified = surveySnapshotReads();
  const checkedSurvey = { type: "tool_result", message: { role: "user", content: [{
    type: "tool_result", tool_use_id: "energy-survey-tool", content: JSON.stringify({ workflow: { status: "verified", revision: 19 } }),
  }] } };
  emit({ type: "tool_start", id: "energy-survey-tool", name: "EnergySurveyReview" });
  emit(checkedSurvey);
  emit(checkedSurvey);
  await settle();
  assert.equal(surveySnapshotReads(), beforeVerified + 1);
  energyAgentPending = { type: "interaction", kind: "question", id: "survey-fill", request: {
    questions: [], energySurveyCompletion: { choices: [
      { index: 0, field: "buildingArea", label: "建筑面积", group: "项目", value: "140", unit: "㎡", quote: "建筑面积140㎡",
        name: "报告.pdf", locator: "第 17 页", conflict: true },
      { index: 1, field: "buildingArea", label: "建筑面积", group: "项目", value: "160", unit: "㎡", quote: "建筑面积160㎡",
        name: "复测.pdf", locator: "第 18 页", conflict: true },
    ], notes: [], retrieval: { mode: "hybrid" } } } };
  emit(energyAgentPending);
  const fillDialog = reviewDialog();
  const fillChoices = fillDialog.querySelectorAll(".energy-fill-row input");
  assert.equal(fillChoices.length, 2);
  assert(fillDialog.querySelector(".energy-fill-filter button").hidden);
  assert.equal(fillDialog.querySelector("button[type=submit]").disabled, true);
  fillChoices[0].click();
  fillChoices[1].click();
  assert.equal(fillChoices[0].checked, false);
  fillDialog.querySelector("button[type=submit]").click();
  await settle();
  assert.deepEqual(calls.findLast(({ route }) => route.endsWith("/respond")).payload,
    { id: "survey-fill", answers: { energySurveySelection: "[1]" } });
  energyAgentPending = surveyReviewPrompt("energy-survey-deferred", true);
  emit(energyAgentPending);
  assert.match(reviewDialog().textContent, /重新签认.*上次签认 · 李工/u);
  reviewDialog().querySelector('[aria-label="关闭调研数据复核"]').click();
  assert.equal(reviewDialog(), null);
  assert.equal(energyAgentPending.id, "energy-survey-deferred", "Closing the dialog does not answer the pending question");
  $("timeline").querySelector(".energy-survey-review-card button").click();
  [...reviewDialog().querySelectorAll("button")].find(button => button.textContent === "暂不确认").click();
  await settle();
  assert.deepEqual(calls.findLast(({ route }) => route.endsWith("/respond")).payload,
    { id: "energy-survey-deferred", answers: null });
  assert.equal(reviewDialog(), null);
  assert(!calls.some(({ route }) => route.startsWith("/api/energy/workflow")), "Survey signoff uses the conversation question only");
  emit({ type: "turn_complete", reason: "completed" });
  await settle();
  sendEnergy("请根据调研资料生成报告");
  await settle();
  assert(calls.some(({ route, payload }) => route === `/api/sessions/${energyAgentId}/messages` && payload.text === "请根据调研资料生成报告"));
  assert(!calls.some(({ route }) => route.startsWith("/api/energy/chat")), "Report requests follow the normal chat route");
  $("thread-insert-tool").click();
  const toolButtons = [...$("composer-tools").querySelectorAll("button")];
  for (const label of ["调研报告智能补全工具", "合同能源报告编排工具", "节水改造投资比选", "雨水回用测算", "照明系统优化工具", "能源监测平台系统", "分布式光伏测算", "变压器能效提升测算", "上传调研资料", "网络搜索", "添加照片和文件"]) {
    assert(toolButtons.some(item => item.querySelector("strong")?.textContent === label), label);
  }
  toolButtons.find(item => item.querySelector("strong")?.textContent === "合同能源报告编排工具").click();
  await settle();
  assert(calls.some(({ route, payload }) => route === `/api/sessions/${energyAgentId}/messages` && payload.text.includes("EnergyReportCompose")));
  const reportId = "12345678-1234-1234-1234-123456789012";
  const reportUse = { type: "tool_use", id: "energy-report-tool", name: "EnergyReportCompose", input: {} };
  const reportResult = { type: "tool_result", tool_use_id: reportUse.id, content: JSON.stringify({
    status: "completed", taskId: "default", reportId, downloadUrl: "https://invalid.test/ignored",
  }) };
  const reportTurn = "bea76ecf-8175-40d9-9389-f7d52e6eb81a";
  const releaseEnergySuggestion = holdNextPrompt(reportTurn);
  emit({ type: "turn_started", turnId: reportTurn });
  energyAgentMessages.push({ role: "assistant", content: [reportUse] }, { role: "user", content: [reportResult] });
  emit({ type: "tool_start", id: reportUse.id, name: reportUse.name });
  emit({ type: "tool_result", message: { role: "user", content: [reportResult] } });
  const reportLink = () => $("timeline").querySelector(".energy-report-handoff");
  assert.equal(new URL(reportLink().href).pathname, "/api/energy/database/projects/report-output");
  assert.equal(new URL(reportLink().href).searchParams.get("id"), reportId);
  emit({ type: "assistant", message: { role: "assistant", content: "当前任务的合同能源报告已经生成。" } });
  emit({ type: "turn_complete", reason: "completed", turnId: reportTurn, nextPromptTurnId: reportTurn });
  await settle();
  assert.equal(calls.findLast(call => call.route.endsWith("/next-prompt"))?.payload.turnId, reportTurn);
  $("energy-view").querySelector(".energy-task-select").click();
  energyButton("独立能源任务").click();
  await settle();
  assert($("thread-view").closest(".energy-agent-host"), "A fresh task has the same generic composer before its first message");
  assert.equal(reportLink(), null, "The prior task report stays with the prior conversation");
  assert(calls.some(({ route }) => route === `/api/energy/agent?task=${secondEnergyTaskId}`));
  const staleEnergySuggestion = "请按原有任务的报告生成汇报材料。";
  releaseEnergySuggestion(staleEnergySuggestion); await settle();
  assert.notEqual(energyPrompt.placeholder, staleEnergySuggestion, "A pending suggestion from the old Energy task does not appear in the new task");
  assert.equal(energyPrompt.value, "");
  $("energy-view").querySelector(".energy-task-select").click();
  energyButton("原有任务").click();
  await settle();
  assert.equal(new URL(reportLink().href).searchParams.get("id"), reportId, "Reopening the conversation restores the report link");
  const sessionMessages = route => route === `/api/sessions/${energyAgentId}/messages`;
  const inspectRouting = async (text, { send = false, audit = false, study = false } = {}) => {
    const start = calls.length;
    sendEnergy(text);
    await settle();
    const requests = calls.slice(start);
    const preflight = requests.find(({ route }) => route.startsWith("/api/energy/database/portfolio/intent"));
    assert.deepEqual(preflight?.payload, { message: text, localStudy: false });
    assert.equal(requests.some(({ route }) => sessionMessages(route)), send, text);
    assert.equal(requests.some(({ route }) => route.startsWith("/api/files?") && new URL(route, location.origin).searchParams.get("query") === ".pdf"), audit, text);
    const panel = $("energy-view").querySelector(".energy-study");
    assert.equal(Boolean(panel && !panel.closest("[hidden]")), study, text);
    if (study) {
      $("energy-view").querySelector('[aria-label="关闭数据库"]').click();
      await settle();
    }
  };
  await inspectRouting("只查看能源审计报告里的比选测算结果", { send: true });
  await inspectRouting("总输入功率怎么计算？", { send: true });
  await inspectRouting("请形成供热气候补偿分档工具", { send: true });
  await inspectRouting("开始执行组合比选与敏感性分析", { send: true });
  await inspectRouting("按内部报酬率排名");
  assert.match(document.body.textContent, /请选择全投资 IRR 或资本金 IRR/u);
  await inspectRouting("请选出按年减排排序的组合", { study: true });
  await inspectRouting("根据能源审计报告测算并按资本金 IRR 比选组合", { study: true, audit: true });
  const attachmentOnly = new window.DataTransfer();
  attachmentOnly.items.add(new window.File(["pdf bytes"], "能源审计报告.pdf", { type: "application/pdf" }));
  assert(drag("thread-input", "drop", attachmentOnly).defaultPrevented);
  await settle();
  const beforeAttachmentOnly = calls.length;
  sendEnergy("");
  await settle();
  const attachmentRoute = calls.slice(beforeAttachmentOnly);
  assert.deepEqual(attachmentRoute.find(({ route }) => sessionMessages(route))?.payload.energySurveyFiles,
    [".ccagent/attachments/id/能源审计报告.pdf"]);
  assert(!attachmentRoute.some(({ route }) => route.includes("database/portfolio")), "Attachment-only chat does not start a comparison");
  console.log("Energy agent DOM: native composer and tool menu, lighting, monitoring, photovoltaic and transformer tool card review and confirmation, survey signoff, report download and draft isolation passed.");
} finally { await window.happyDOM.close(); }
