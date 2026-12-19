import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { read as readWorkbook } from "xlsx";
import type { queryFeedback } from "../energy/office-feedback-log.js";
import { parseEnergyXml, WORD_NS, wordChildren, wordParagraphText } from "../energy/sourceDocuments.js";
import { OFFICE_DRAFT_TEMPLATE_VERSION, type StoredEnergy } from "../energy/office-draft-migration.js";
import { fixture as studyWorkbook } from "../energy/office-study-workbook-fixture.js";
import type { StudyRun } from "../energy/office-study.js";
import type { calculateHeatSourceComparison } from "../energy/heat-source-comparison.js";
import { EnergyWorkbench } from "../energy/workbench.js";
import type { officeSurveyConflictMetrics } from "../energy/office-survey-conflict-metrics.js";
import type { searchOfficeDiagnosisCases } from "../energy/office-diagnosis-cases.js";
import { energyWorkspaceFolder } from "../energy/office-workbench-input.js";
import { WeatherDatabase, weatherTimezone } from "../energy/weather-database.js";
import { energyProductCategories } from "../energy/types.js";
import type { EnergyChatProgress, EnergyImportProgress, EnergySnapshot } from "../energy/types.js";
import { accountHome } from "../platform/account.js";
import { startAccountFixture } from "./helpers/accountFixture.js";

const root = path.resolve(import.meta.dirname, "../..");
const temporaryParent = await realpath(os.tmpdir());
const directory = await mkdtemp(path.join(temporaryParent, "ccagent-energy-http-"));
const home = path.join(directory, "home"), workspace = path.join(directory, "办公楼 A"), other = path.join(directory, "办公楼 B");
const reportWorkspace = path.join(directory, "一键整稿验证");
const importWorkspace = path.join(directory, "调研提取进度验证");
const retiredProjectWorkspace = path.join(directory, "旧项目模式退役验证");
const buildingWorkspace = path.join(directory, "多建筑任务验证");
const reportCommand = "请根据调研资料生成报告";
const readOnlyQuestion = "为什么表 3-4 的年节水量显示待核？";
const scopedRequest = "只修改第 3.3 节的技术说明";
const semanticMeasurement = "给管井的低损耗配变替换估一笔电账，额定容量800 kVA。";
const semanticChoices = "屋面发电和配变升级，开一张先做，尚未选哪个。";
const chapters = new Map([["p92", "p117"], ["p166", "p170"], ["p182", "p262"], ["p272", "p275"]]);
const generatedChapters: string[] = [];
const reportRawMarker = "RAW_SURVEY_NOT_FOR_REPORT";
const reportEvidenceNote = "现场复核记录表明，办公楼照明按楼层分回路计量。";
const administratorPermissions = ["admin.read"];
let firstAccountPermissions = administratorPermissions;
let accountAccessFailure: 401 | 503 | undefined;
type DraftParagraph = { id: string; text: string };
function modelGate() {
  let open!: () => void;
  const pending = new Promise<void>(resolve => { open = resolve; });
  return { pending, open };
}

const firstModel = modelGate();
const secondModel = modelGate();
const firstReportBatch = modelGate();
const reportRetry = modelGate();
const lastReportBatch = modelGate();
const privilegedEditStarted = modelGate();
const releasePrivilegedEdit = modelGate();
const privilegedEditRequest = "把这段改为权限复核回归测试说明。";
const importCalls: string[] = [];
const firstImportEvidence = "PROGRESS_IMPORT_FIRST\n现场评估记载工程称谓为星河办公楼。";
const secondImportEvidence = "PROGRESS_IMPORT_SECOND\n总建筑面积：1200 m²";
const unsupportedReportAmount = "987654.32";
const unlinkedContractAmounts = "按托管范围核定，水电班组２人，年度工资及福利４９，４００元，水电维修费用５４，０７８元。";
let rejectReportProvider = false;
let trackReportProgress = false;
let retriedContractChapter = false;
let invalidScopedEdit: "outside-section" | "removed-formula" | undefined;
const projectToolCases = new Map<string, { id: string; name: string; input: object; receipt?: string }>();
const account = await startAccountFixture(home, { handleService: async (req, res, user) => {
  if (req.url === "/api/account/me") {
    res.writeHead(accountAccessFailure ?? (user ? 200 : 401), { "content-type": "application/json" });
    res.end(JSON.stringify(!accountAccessFailure && user ? { user, permissions: user.id.endsWith("-a") ? firstAccountPermissions : [] } : {}));
    return true;
  }
  if (req.url !== "/v1/chat/completions" && req.url !== "/v1/audio/transcriptions") return false;
  const buffers: Buffer[] = [];
  for await (const chunk of req) buffers.push(Buffer.from(chunk));
  const payload = Buffer.concat(buffers).toString();
  if (req.url === "/v1/audio/transcriptions") {
    assert.match(payload, /name="model"[\s\S]+fixture-asr/);
    res.end(JSON.stringify({ text: "灯具总数量：7盏" }));
    return true;
  }
  const { messages } = JSON.parse(payload) as { messages: { role: string; content: string | { type: string }[]; tool_call_id?: string }[] };
  const system = messages.filter(message => message.role === "system").map(message => message.content).join("\n");
  const prompt = messages.filter(message => message.role === "user").at(-1)?.content;
  const toolCase = [...projectToolCases].find(([sample]) => JSON.stringify(prompt ?? "").includes(JSON.stringify(sample).slice(1, -1)))?.[1];
  if (toolCase) {
    const { id, input, name } = toolCase;
    const receipt = messages.find(message => message.role === "tool" && message.tool_call_id === id);
    if (receipt) toolCase.receipt = String(receipt.content);
    const delta = receipt ? { content: "ROUTING_PROBE_COMPLETE" } : { tool_calls: [{ index: 0, id, type: "function",
      function: { name, arguments: JSON.stringify(input) } }] };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ id: "routing", model: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "routing", choices: [{ index: 0, delta: {}, finish_reason: receipt ? "stop" : "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
    return true;
  }
  let text = JSON.stringify({ facts: [] });
  if (Array.isArray(prompt) && prompt.some(block => block.type === "image_url")) text = "变压器型号：S-FIX-1";
  else if (system.includes("你只给合同能源管理的请求分类")) {
    const { request } = JSON.parse(String(prompt)) as { request: string };
    const route = request === semanticMeasurement ? { intent: "open", confidence: "high", tools: ["transformer-efficiency"] }
      : request === semanticChoices ? { intent: "clarify", confidence: "low", tools: ["solar-pv", "transformer-efficiency"] }
      : { intent: "none", confidence: "high", tools: [] };
    text = JSON.stringify(route);
  } else if (system.includes("你负责提取能源调研资料")) {
    const { evidence } = JSON.parse(String(prompt)) as { evidence: string };
    if (evidence === firstImportEvidence) {
      importCalls.push("first");
      await firstModel.pending;
      text = JSON.stringify({ facts: [{ field: "projectName", value: "星河办公楼", quote: "工程称谓为星河办公楼" }] });
    } else if (evidence === secondImportEvidence) {
      importCalls.push("second");
      await secondModel.pending;
      text = "模型返回了无效结果。";
    } else if (evidence.includes("调研回传样例")) {
      importCalls.push("structured");
    }
  } else if (system.includes("合同能源管理整稿")) {
    const { chapter, paragraphs, documents, fields } = JSON.parse(String(prompt)) as {
      chapter: { id: string }; paragraphs: DraftParagraph[]; documents: { name: string; text: string }[];
      fields: { id: string; value: string | number }[];
    };
    assert.equal(paragraphs.length, 1);
    const [paragraph] = paragraphs;
    assert(paragraph);
    assert(!JSON.stringify(documents).includes(reportRawMarker));
    if (paragraph.id === "p117") {
      assert.match(paragraph.text, /\{\{field:baselineElectricity\}\}/u);
      assert(documents.some(document => document.name === "基准年账单.txt" && document.text.includes(reportEvidenceNote)));
    }
    const primary = chapters.get(chapter.id) === paragraph.id;
    if (primary) generatedChapters.push(chapter.id);
    if (rejectReportProvider && paragraph.id === "p170") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Synthetic fixture provider authentication failure." } }));
      return true;
    }
    const id = paragraph.id;
    const edits = primary ? [{ id, text: `根据已上传资料复核。${paragraph.text}` }] : [];
    if (trackReportProgress && paragraph.id === "p175") {
      const fieldValue = (id: string) => Number(String(fields.find(field => field.id === id)?.value).replaceAll(",", ""));
      assert.equal(fieldValue("serviceStaff"), 2);
      assert.equal(fieldValue("serviceAnnualStaffCost"), 49400);
      assert.equal(fieldValue("serviceFeeWan"), 21.4878);
      assert.match(paragraph.text, /\{\{field:serviceWaterElectricityAverage\}\}/u);
      assert.match(paragraph.text, /\{\{field:serviceAnnualStaffCost\}\}.*\{\{field:serviceStaff\}\}.*\{\{field:repairAverage\}\}/u);
      edits.push({ id, text: `托管费按双方确认的数据核算。${paragraph.text}` });
    }
    if (trackReportProgress && paragraph.id === "p169") {
      await firstReportBatch.pending;
      assert.match(paragraph.text, /\{\{field:serviceFeeWan\}\}/u);
      edits.push({ id, text: `${paragraph.text}另收未经确认的费用${unsupportedReportAmount}元。` });
    }
    if (trackReportProgress && paragraph.id === "p170") {
      if (system.includes("49400")) {
        assert.match(system, /p170/u);
        retriedContractChapter = true;
        await reportRetry.pending;
      } else {
        edits[0]!.text += unlinkedContractAmounts;
        await firstReportBatch.pending;
      }
    }
    if (trackReportProgress && paragraph.id === "p262") await lastReportBatch.pending;
    text = JSON.stringify({ paragraphs: edits, missing: [] });
  } else if (system.includes("办公楼合同能源管理只读查询")) {
    const { calculations } = JSON.parse(String(prompt)) as { calculations: [string, { value: number | null }][] };
    assert.equal(calculations.find(([id]) => id === "baselineElectricity")?.[1].value, 158000);
    text = JSON.stringify({ reply: "缺少实测雨水回用量和可替代自来水需求。",
      fields: [{ id: "projectName", value: "试图改名" }], paragraphs: [{ id: "p262", text: "试图修改正文" }] });
  } else if (system.includes("方案助手")) {
    const { selected, request, scope, paragraphs } = JSON.parse(String(prompt)) as {
      selected?: string; request: string; scope?: { title?: string; selected?: string }; paragraphs: DraftParagraph[];
    };
    if (request === privilegedEditRequest) {
      privilegedEditStarted.open();
      await releasePrivilegedEdit.pending;
      text = JSON.stringify({ reply: "准备写入正文。", paragraphs: [{ id: scope?.selected ?? selected, text: "待授权写入的正文。" }] });
    } else if (request === scopedRequest) {
      assert.match(scope?.title ?? "", /3\.3|雨水/u);
      assert(!paragraphs.some(({ id }) => id === "p262"), "Out-of-scope paragraph was sent to the model");
      const paragraph = paragraphs.find(({ id }) => id === "p217");
      assert(paragraph);
      assert.match(paragraph.text, /\{\{field:rainSavedWater\}\}/u);
      const narrative = invalidScopedEdit === "removed-formula" ? paragraph.text.replace("{{field:rainSavedWater}}", "待核") : paragraph.text;
      const requestedEdits = [{ id: paragraph.id, text: `先复核集水条件。${narrative}` }];
      if (invalidScopedEdit === "outside-section") requestedEdits.push({ id: "p262", text: "试图改写分项汇总。" });
      text = JSON.stringify({ reply: "已更新雨水回收说明。", paragraphs: requestedEdits });
    } else {
      text = JSON.stringify({ reply: "已按要求更新实施段落。", paragraphs: [{ id: scope?.selected ?? selected, text: "先按楼层复核台账并完成样板照度测量。" }] });
    }
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(`data: ${JSON.stringify({ id: "energy-test", model: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "energy-test", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  return true;
} });

const measuresOnly = process.argv.includes("--measures-only");
const metricsOnly = measuresOnly || process.argv.includes("--tool-metrics-only") || process.argv.includes("--feedback-only") || process.argv.includes("--learning-only");
const requestedPort = metricsOnly ? Number(process.argv.find(arg => arg.startsWith("--port="))?.slice(7) ?? 0) : 0;
const reservation = createServer();
await new Promise<void>((resolve, reject) => { reservation.once("error", reject); reservation.listen(requestedPort, "127.0.0.1", resolve); });
const port = (reservation.address() as AddressInfo).port;
await new Promise<void>(resolve => reservation.close(() => resolve()));
const origin = `http://127.0.0.1:${port}`;
let app: ChildProcess | undefined;
let cookie = "", logs = "";

async function request(route: string, body?: unknown, session = cookie, method = body === undefined ? "GET" : "POST") {
  return fetch(origin + route, { redirect: "manual", method, headers: {
    ...(session && { cookie: session }), ...(method !== "GET" && { origin, "x-ccagent-web": "1" }),
    ...(body !== undefined && { "content-type": "application/json" }),
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(150_000) });
}

async function signIn(index: number) {
  const response = await request("/api/account/login", { email: account.users[index]!.email, password: account.password }, "");
  assert.equal(response.status, 200, await response.text());
  const session = response.headers.getSetCookie()[0]?.split(";", 1)[0];
  assert(session);
  return session;
}

async function snapshot(response: Response): Promise<EnergySnapshot> {
  const value = await response.text();
  assert.equal(response.status, 200, value.slice(0, 1000));
  return JSON.parse(value) as EnergySnapshot;
}

const adminRoute = (surface: "proposal" | "finance" = "proposal", task?: string) =>
  `/api/energy/admin?${new URLSearchParams({ surface, ...(task && { task }) })}`;

const adminSnapshot = async (task?: string) => snapshot(await request(adminRoute("proposal", task)));

async function assertError(response: Response, status: number, code: string, message?: RegExp) {
  const data = await response.json() as { code?: string; error?: string };
  assert.equal(response.status, status, JSON.stringify(data));
  assert.equal(data.code, code, JSON.stringify(data));
  if (message) assert.match(data.error ?? "", message);
}

function importProgressRoute(id: string) {
  return `/api/energy/import-progress?${new URLSearchParams({ id })}`;
}

async function readImportProgress(id: string, session?: string): Promise<EnergyImportProgress | null> {
  const response = await request(importProgressRoute(id), undefined, session);
  const value = await response.text();
  assert.equal(response.status, 200, value.slice(0, 1000));
  return (JSON.parse(value) as { progress: EnergyImportProgress | null }).progress;
}

async function waitForImportModel(id: string, fileIndex: number, call: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const progress = await readImportProgress(id);
    if (progress?.phase === "model" && progress.fileIndex === fileIndex && importCalls.includes(call)) return progress;
    await delay(60);
  }
  throw new Error(`Expected active model progress for file ${fileIndex}`);
}

function chatProgressRoute(id: string) {
  return `/api/energy/chat-progress?${new URLSearchParams({ id })}`;
}

async function readChatProgress(id: string, session?: string): Promise<EnergyChatProgress | null> {
  const response = await request(chatProgressRoute(id), undefined, session);
  const value = await response.text();
  assert.equal(response.status, 200, value.slice(0, 1000));
  return (JSON.parse(value) as { progress: EnergyChatProgress | null }).progress;
}

async function waitForChatProgress(id: string, predicate: (progress: EnergyChatProgress) => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const progress = await readChatProgress(id);
    if (progress && predicate(progress)) return progress;
    await delay(60);
  }
  assert.fail(`Report progress did not reach the expected stage for ${id}.`);
}

function attachment(name: string, bytes: Uint8Array) {
  return { name, data: Buffer.from(bytes).toString("base64"), mimeType: "" };
}

async function proposalDirectory(project: string, task?: string) {
  const location = await realpath(project);
  const normalized = process.platform === "win32" ? location.toLowerCase() : location;
  const key = createHash("sha256").update(task ? normalized + "\0" + task : normalized).digest("hex");
  return path.join(accountHome(home, account.users[0]!.id), "energy-proposals", key);
}

function surveyDoc() {
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>项目名称</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>办公楼验证方案</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>总建筑面积</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1200 m²</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
  return zipSync({ "word/document.xml": strToU8(xml) });
}

function completedSurveyDoc() {
  const table = (rows: string[][]) => `<w:tbl>${rows.map(cells => `<w:tr>${cells.map(cell =>
    `<w:tc>${cell.split("\n").map(part => `<w:p><w:r><w:t>${part}</w:t></w:r></w:p>`).join("")}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
  const header = ["数据项", "填写值", "单位", "数据来源", "字段编号"];
  const form = table([
    header,
    ["项目名称", "调研回传样例", "", "", "projectName"],
    ["总建筑面积", "1250", "㎡", "建筑图纸第 2 页", "buildingArea"],
    ["项目地址", "北门\n东侧入口", "", "", "projectAddress"],
    ["水量", "10000", "m³", "水费账单", "waterM3"],
    ["雨水目标", "3", "%", "设计文件", "waterTargetPct"],
    ["水量", "250", "m³", "现场计量", "rainEffectiveReuseM3"],
    ["水量", "270", "m³", "", "rainReplaceableDemandM3"],
    ["供水公司", "", "", "供水合同", "waterCompany"],
    ["基准年购电量", "200", "kWh", "", "baselineElectricity"],
    ["用能人数", "20", "m³", "", "occupants"],
    ["无效字段", "忽略", "", "", "unknownSurveyField"],
  ]);
  const formulaIndex = table([
    ["公式", "公式示例", "单位", "来源", "关联字段"],
    ["基准年用电量", "100", "kWh", "", "electricityKwh"],
  ]);
  const body = `<w:p><w:r><w:t>合同能源管理项目调研模板</w:t></w:r></w:p>
    <w:p><w:r><w:t>办公楼合同能源管理调研填报表</w:t></w:r></w:p>${form}${formulaIndex}`;
  return zipSync({ "word/document.xml": strToU8(`<w:document xmlns:w="${WORD_NS}"><w:body>${body}</w:body></w:document>`) });
}

async function startApp() {
  cookie = "";
  logs = "";
  const empty = path.join(directory, "empty.env"); await writeFile(empty, "");
  const env: NodeJS.ProcessEnv = { ...process.env, CCAGENT_HOME: home, CCAGENT_PLATFORM_HOME: home, CCAGENT_ENV_FILE: empty,
    CCAGENT_ENERGY_ASR_URL: account.origin + "/v1/audio/transcriptions", CCAGENT_ENERGY_ASR_MODEL: "fixture-asr" };
  for (const key of ["CCAGENT_ACCOUNT_ID", "CCAGENT_AUTH_SESSION_FILE", "CCAGENT_DESKTOP_TOKEN", "CCAGENT_WEB_WORKER_TOKEN", "CCAGENT_DESKTOP_APP", "CCAGENT_MAIN_MODEL", "CCAGENT_ENERGY_ASR_KEY", "QWEN_MODEL"]) delete env[key];
  const entryPoint = process.argv.includes("--source") ? ["--import", import.meta.resolve("tsx"), path.join(root, "src/entrypoint/cli.ts")]
    : [path.join(root, "dist", "ccagent.js")];
  app = spawn(process.execPath, [...entryPoint, "web", "--port", String(port), "--workspace", workspace], { cwd: directory, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  for (const stream of [app.stdout, app.stderr]) stream?.on("data", chunk => { logs = (logs + chunk.toString()).slice(-5000); });
  let ready = false;
  for (let attempt = 0; attempt < 140; attempt++) {
    if (app.exitCode !== null) break;
    try { if (logs.includes(origin) && (await request("/api/health")).ok) { ready = true; break; } } catch { /* Wait for owned server. */ }
    await delay(100);
  }
  assert(ready, logs);
}

async function testWorkbench() {
  await Promise.all([mkdir(workspace), mkdir(other), mkdir(reportWorkspace), mkdir(importWorkspace), mkdir(retiredProjectWorkspace), mkdir(buildingWorkspace)]);
  for (const user of account.users) {
    const folder = accountHome(home, user.id);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "settings.json"), JSON.stringify({ model: "fixture", modelRoles: { image: "fixture" }, models: { fixture: { protocol: "openai-chat", baseURL: account.origin + "/v1", apiKey: "fixture-key", model: "fixture" } } }));
  }
  await startApp();
  assert.equal((await request("/api/energy")).status, 401);
  assert.equal((await request("/api/energy/sync")).status, 401);
  assert.equal((await request("/api/energy/tasks")).status, 401);
  assert.equal((await request("/api/energy/database/baseline")).status, 401);
  assert.equal((await request("/api/energy/database/feedback")).status, 401);
  assert.equal((await request("/api/energy/rsi/samples")).status, 401);
  assert.equal((await request("/api/energy/rsi/analysis")).status, 401);
  assert.equal((await request("/api/energy/database/feedback/learning")).status, 401);
  assert.equal((await request("/api/energy/database/measures")).status, 401);
  const entry = await request(`/?${new URLSearchParams({ view: "energy", workspace })}`);
  assert.equal(entry.status, 303);
  assert.equal(entry.headers.get("location"), `/login?${new URLSearchParams({ view: "energy", workspace })}`);
  cookie = await signIn(0);
  if (measuresOnly) return verifyMeasures();
  await verifyToolMetrics();
  if (metricsOnly) return;
  assert.equal((await request("/energy.js")).status, 200);
  for (const asset of ["energy-finance.js", "energy-finance.css", "energy-outline.js", "split-pane.js"]) assert.equal((await request(`/${asset}`)).status, 200);
  assert.equal((await request("/energy/office-template.docx")).status, 404);
  assert.equal((await request("/api/workspaces/select", { path: retiredProjectWorkspace })).status, 200);
  const historicalDraft = await adminSnapshot();
  const historicalFile = path.join(await proposalDirectory(retiredProjectWorkspace), "office.json");
  await mkdir(path.dirname(historicalFile), { recursive: true });
  await writeFile(historicalFile, JSON.stringify({
    templateVersion: OFFICE_DRAFT_TEMPLATE_VERSION,
    state: { ...historicalDraft.state, revision: 1, savedAt: new Date().toISOString(), values: { projectName: "标准照明方案" } },
    evidence: {}, provenance: {},
    project: { state: { values: { projectName: "退役模式独有正文" }, exhibits: [] }, confirmed: true,
      outline: { chapters: [{ id: "legacy", title: "退役模式独有正文" }], measures: [], gaps: [] }, blocks: {} },
  }));
  for (const [route, body] of [
    ["/api/energy?mode=project", undefined],
    ["/api/energy/project-plan", { revision: 1 }],
    ["/api/energy/project-generate", { revision: 1, resume: true }],
    ["/api/energy/export?format=docx&mode=project", undefined],
    ["/api/energy/agent?mode=project", undefined],
  ] as const) await assertError(await request(route, body), 410, "ENERGY_PROJECT_RETIRED");
  const surviving = await adminSnapshot();
  assert.equal(surviving.state.values.projectName, "标准照明方案");
  assert.deepEqual(surviving.template.blocks.filter(block => block.kind === "paragraph" && block.style === "h1").slice(0, 4)
    .map(block => block.id), ["p92", "p166", "p182", "p272"]);
  assert.doesNotMatch(JSON.stringify(surviving), /退役模式独有正文/u);
  const standardResponse = await request("/api/energy/export?format=docx");
  assert.equal(standardResponse.status, 200);
  const standardXml = Buffer.from(unzipSync(new Uint8Array(await standardResponse.arrayBuffer()))["word/document.xml"]!).toString("utf8");
  assert.match(standardXml, /标准照明方案/u);
  assert.doesNotMatch(standardXml, /退役模式独有正文/u);
  console.log("PASS retired energy routes reject old clients and keep the standard report and Word export isolated.");

  const databaseTask = await request("/api/energy/tasks", {});
  assert.equal(databaseTask.status, 200);
  const { taskId: databaseTaskId } = await databaseTask.json() as { taskId: string };
  const databaseRoute = (action: string, params: Record<string, string> = {}) =>
    `/api/energy/${action}?${new URLSearchParams({ task: databaseTaskId, ...params })}`;
  async function databaseJson<T>(action: string, body?: unknown, params?: Record<string, string>): Promise<T> {
    const response = await request(databaseRoute(action, params), body);
    const data = await response.text();
    assert.equal(response.status, 200, data);
    return JSON.parse(data) as T;
  }
  const intent = (message: string, localStudy?: boolean) => databaseJson<{ kind: string; objective?: string; audit?: boolean; question?: string }>(
    "database/portfolio/intent", { message, localStudy });
  const reduceCarbon = "请选出按年减排排序的组合";
  const auditGoal = "根据能源审计报告测算并按资本金 IRR 比选组合";
  assert.deepEqual(await intent("开始执行组合比选与敏感性分析"), { kind: "study", objective: "all" });
  assert.deepEqual(await intent(reduceCarbon), { kind: "study", objective: "carbon" });
  assert.deepEqual(await intent(auditGoal), { kind: "study", objective: "equity_irr", audit: true });
  for (const message of ["只查看能源审计报告里的比选测算结果", "总输入功率怎么计算？", "请形成供热气候补偿分档工具", "打开照明优化参数卡", ""]) {
    assert.deepEqual(await intent(message), { kind: "none" }, message);
  }
  assert.match((await intent("按内部报酬率排名")).question ?? "", /全投资 IRR.*资本金 IRR/u);
  const baselineAction = "database/baseline";
  const baseline = (body?: unknown) => databaseJson<Awaited<ReturnType<EnergyWorkbench["databaseBaseline"]>>>(baselineAction, body);
  const emptyBaseline = await baseline();
  assert.equal(emptyBaseline.status, "incomplete");
  await assertError(await request(databaseRoute(baselineAction), { revision: emptyBaseline.revision, reviewer: "核定员" }),
    409, "ENERGY_BASELINE_BLOCKED");
  const projectData = { projectName: "数据库联调项目", facilityUse: "办公", buildingArea: "1200",
    baselineYear: "2025", electricityKwh: "160000", lightingIssue: "办公室仍使用高耗能灯具，现场登记了功率。" };
  const surveySaved = await snapshot(await request(databaseRoute("database/surveys/save"), {
    revision: emptyBaseline.revision, values: projectData,
  }));
  const importedName = "数据库联调用水台账.txt";
  const imported = await snapshot(await request(databaseRoute("database/surveys/import"), {
    revision: surveySaved.state.revision, files: [attachment(importedName, Buffer.from("基准年用水量：3000 m³"))],
  }));
  assert.equal(imported.state.values.waterM3, "3000");
  const surveySources = () => databaseJson<Awaited<ReturnType<EnergyWorkbench["databaseSurveySources"]>>>(
    "database/surveys/sources", undefined, { q: "基准年用水量" });
  const source = (await surveySources()).items.find(item => item.name === importedName);
  assert.equal(source?.facts.find(fact => fact.field === "waterM3")?.value, "3000");

  const readyBaseline = await baseline();
  assert.equal(readyBaseline.status, "ready");
  assert.equal(readyBaseline.projectData.fields.find(field => field.id === "waterM3")?.source, importedName);
  const approval = { revision: readyBaseline.revision, reviewer: "核定员", boundary: "主楼电水总表，排除出租附楼",
    periodStart: "2025-01-01", periodEnd: "2025-12-31", enabledDirections: ["lighting"], evidence: {
      ...Object.fromEntries(readyBaseline.metrics.map(metric => [metric.id, { source: metric.source ?? "总表与建筑台账", date: "2026-01-05", kind: "actual" }])),
      lightingIssue: { source: "灯具功率现场记录", date: "2026-01-05", kind: "actual" },
      facilityUse: { source: "建筑用途台账", date: "2026-01-05", kind: "actual" },
    } };
  const approved = await baseline(approval);
  assert.equal(approved.status, "approved");
  assert.equal(approved.approved?.version, 1);
  assert.equal(approved.approved?.reviewer, "核定员");
  assert.equal(approved.approved?.evidence.waterM3?.source, importedName);
  assert.equal((await request("/api/workspaces/select", { path: workspace })).status, 200);
  assert.equal((await request("/api/workspaces/select", { path: retiredProjectWorkspace })).status, 200);
  assert.deepEqual(await baseline(), approved);
  assert.deepEqual((await surveySources()).items.find(item => item.id === source?.id), source);
  await snapshot(await request(databaseRoute("database/surveys/save"), {
    revision: approved.revision, values: { ...projectData, waterM3: "3100" },
  }));
  const stale = await baseline();
  assert.equal(stale.status, "stale");
  assert.equal(stale.metrics.find(metric => metric.id === "waterM3")?.value, 3100);
  assert.equal(stale.approved?.metrics.find(metric => metric.id === "waterM3")?.value, 3000);
  const signedV2 = (await baseline({ ...approval, revision: stale.revision,
    evidence: { ...approval.evidence, waterM3: { source: "修订账单", date: "2026-01-07", kind: "actual" } } })).approved!;
  assert.equal(signedV2.version, 2);
  assert.deepEqual(signedV2.enabledDirections, ["lighting"]);
  const portfolioRequest = {
    baselineVersion: signedV2.version, baselineFingerprint: signedV2.fingerprint,
    finance: { analysisYears: 10, discountRatePct: 6 }, constraints: { budget: 2600, requiredMeasures: ["lighting"] },
    assumptions: { electricityPrice: 0.8, electricityCarbonFactor: 0.6, sourceIds: ["POWER-PRICE", "GRID-FACTOR"] },
    tiers: [{ id: "LED-20", measureId: "lighting", basis: "approved_design", annualOperatingCost: 12, sourceIds: ["LED-QUOTE"],
      inputs: { baselineKwh: 800, installationUnitCost: 20, groups: [{ id: "room", name: "办公室", count: 20, beforeW: 40,
        candidates: [{ id: "led", name: "20W LED", afterW: 20, unitCost: 40, quantity: 20 }] }] } }],
  };
  const runResponse = await request(databaseRoute("database/portfolio/prepare"), portfolioRequest);
  const runBody = await runResponse.text();
  assert.equal(runResponse.status, 201, runBody);
  const run = JSON.parse(runBody) as Awaited<ReturnType<EnergyWorkbench["execution"]["prepare"]>>;
  const portfolioAgent = await databaseJson<{ sessionId: string }>("agent", { model: "fixture" });
  const portfolioList = (task?: string) => databaseJson<{ items: { id: string }[] }>("database/portfolio", undefined, task ? { task } : undefined);
  const initialRuns = (await portfolioList()).items.map(row => row.id);
  async function modelCallsProjectTool(sessionId: string, text: string, name: string, input: object) {
    const sample = { id: `routing-${randomUUID()}`, input, name, receipt: undefined as string | undefined };
    projectToolCases.set(text, sample);
    const session = `/api/sessions/${sessionId}`;
    try {
      const submitted = await request(`${session}/messages`, { text });
      assert.equal(submitted.status, 202, await submitted.text());
      for (let attempt = 0; attempt < 240; attempt++) {
        const response = await request(session);
        const current = await response.json() as { busy: boolean; pending?: { kind?: string } };
        assert(!current.pending, `Unexpected permission prompt ${current.pending?.kind ?? ""} for ${text}`);
        if (sample.receipt && !current.busy) return sample.receipt;
        await delay(50);
      }
      assert.fail(`No formal tool response for ${text}\n${logs.slice(-4000)}`);
    } finally { projectToolCases.delete(text); }
  }
  async function verifyMeasures() {
    type Board = import("../energy/measure-diagnosis.js").Diagnosis;
    const {taskId} = await (await request("/api/energy/tasks",{buildingType:"office"})).json();
    assert(taskId);
    const route = "/api/energy/database/measures?task="+taskId;
    const read = async (body?: unknown) => {
      const res = await request(route,body);
      assert.equal(res.status,200,await res.clone().text());
      assert.equal(res.headers.get("cache-control"),"no-store");
      return res.json();
    };
    assert.equal((await request("/energy-measures.js")).status,200);
    const catalog = await read();
    assert.equal(catalog.measures.length,54);
    assert.equal(catalog.rules.length,28);
    assert.equal(catalog.history.length,0);
    const first:Board = await read({operation:"inspect",query:{observation:"水费逐月上升而人数未变"}});
    assert.deepEqual(first.items.map(x=>x.code).sort(),["W-01","W-03","W-05"]);
    const confirm = {operation:"confirm",query:first.query,selected:["W-01"],fingerprint:first.fingerprint,accept:true};
    await assertError(await request(route,{...confirm,accept:false}),400,"ENERGY_MEASURE_INPUT");
    await assertError(await request(route,{...confirm,selected:["E-01"]}),400,"ENERGY_MEASURE_SELECTION");
    const survey = {projectName:"措施诊断验证",lightingIssue:"灯具老旧、照度不足", lightingCount:"32", lamp1Count:"32", lamp1BeforeW:"40",
      electricityIssue:"夜间基础负荷偏高，现场无分体空调"};
    await snapshot(await request("/api/energy/database/surveys/save?task="+taskId,{revision:0,values:survey}));
    await assertError(await request(route,confirm),409,"ENERGY_MEASURE_STALE");
    const plan:Board = await read({operation:"inspect",query:{}});
    const items = plan.items;
    assert(items.find(m=>m.code==="K-06")?.issue);
    assert.equal(items.find(m=>m.code==="E-02")?.fields.find(f=>f.id==="lightingCount")?.state,"已填");
    const update = {...confirm,query:plan.query,fingerprint:plan.fingerprint};
    await assertError(await request(route,{...update,selected:["K-06"]}),400,"ENERGY_MEASURE_SELECTION");
    assert.equal((await read({...update,selected:["E-11"]})).status,"confirmed");
    await assertError(await request(route,{...update,selected:["E-11"]}),409,"ENERGY_MEASURE_STALE");
    const {sessionId}=await (await request("/api/energy/agent?task="+taskId,{model:"fixture"})).json();
    assert(sessionId);
    const preview = JSON.parse(await modelCallsProjectTool(sessionId,"改造机会诊断只读核对现场问题","EnergyMeasureDiagnosis",{operation:"inspect"}));
    assert.equal(preview.status,"preview");
    const session = "/api/sessions/"+sessionId;
    for (const cancel of [true,false]) {
      const text = "改造机会诊断复核现场问题"+ (cancel?"取消":"打开测算");
      const sample = { id:"diagnose-"+randomUUID(),name:"EnergyMeasureDiagnosis",input:{operation:"request_review"},receipt:undefined as string|undefined };
      projectToolCases.set(text,sample);
      try {
        assert.equal((await request(session+"/messages",{text})).status,202);
        let answered = false;
        for(let n=0;n<300;n++) {
          const state=await (await request(session)).json();
          if (state.pending && !answered) {
            const {id,request:question} = state.pending;
            assert.equal(state.pending.kind,"question");
            assert(question.energyMeasureDiagnosis.items.some((m:{code:string})=>m.code==="E-02"));
            const reply = (code:string)=>request(session+"/respond",{id,answers:{measureChoice:JSON.stringify({selected:[code],open:true})}});
            assert.equal((await reply("K-06")).status,400);
            const result=cancel ? await request(session+"/respond",{id,answers:null}) : await reply("E-02");
            assert.equal(result.status,200,await result.text());
            answered=true;
          }
          if(!state.busy && sample.receipt) break;
          await delay(50);
        }
        assert(answered, sample.receipt ?? logs.slice(-500));
        const receipt=JSON.parse(sample.receipt!);
        assert.equal(receipt.status,cancel?"cancelled":"confirmed");
        const stored=await snapshot(await request("/api/energy?task="+taskId));
        assert.equal(stored.state.values.lightingCount,"32");
        assert.equal(stored.lightingOptimization?.status,cancel?undefined:"choose");
        if (!cancel) {
          assert.equal(receipt.card.operationId,stored.lightingOptimization!.id);
          assert.equal(stored.lightingOptimization!.inputs.groups[0]?.count,32);
          assert.equal(stored.lightingOptimization!.inputs.groups[0]?.beforeW,40);
        }
        assert.equal((await read()).history.length,cancel?1:2);
      } finally {projectToolCases.delete(text);}
    }
    await stopApp();await startApp();cookie=await signIn(0);
    assert.deepEqual((await read()).history.map((row:{selected:string[]})=>row.selected),[["E-02"],["E-11"]]);
    const calc={code:"E-03",source:"MTR-3",boundary:"东楼照明",sameService:true,
      values:{baseline:3200,power:2,before:1500,after:1000,investment:900,price:0.8,carbon:0.5,maintenance:50,years:10,discount:0}};
    const agentCalc=JSON.parse(await modelCallsProjectTool(sessionId,"改造机会诊断只读试算照明控制","EnergyMeasureDiagnosis",{operation:"calculate",calculation:calc}));
    assert.equal(agentCalc.estimate?.annualNetBenefit,750);
    const motor={...calc,code:"E-07",boundary:"东楼电机",values:{baseline:3200,shaft:1.8,annualHours:1000,
      originalEff:72,newEff:90,verified:1,investment:900,price:0.8,carbon:0.5,maintenance:50,years:10,discount:0}};
    const motorPreview=JSON.parse(await modelCallsProjectTool(sessionId,"高效电机改造前初算","EnergyMeasureDiagnosis",{operation:"calculate",calculation:motor}));
    assert.equal(motorPreview.estimate?.mode,"初算");
    assert.equal(motorPreview.estimate?.annualNetBenefit,350);
    assert.equal((await read()).estimates.length,0);
    const next=await read({operation:"inspect",query:{codes:["E-03","E-07","E-02"]}});
    const chosen=await read({operation:"confirm",fingerprint:next.fingerprint,selected:["E-03","E-07","E-02"],accept:true,query:next.query});
    assert(chosen.plan.order.indexOf("E-02")<chosen.plan.order.indexOf("E-03"));
    const previewCalc={operation:"estimate",review:next.fingerprint,revision:chosen.revision,calc,accept:false};
    assert.equal((await read(previewCalc)).result.npv,6600);
    assert.equal((await read()).estimates.length,0);
    const saved=await read({...previewCalc,accept:true});
    await assertError(await request(route,{...previewCalc,accept:true}),409,"ENERGY_REVISION");
    const mark={operation:"outcome",revision:saved.revision,evidence:{review:next.fingerprint,code:"E-03",source:"年度对账-3",
      boundary:calc.boundary,start:"2024-01-01",end:"2024-12-31",predicted:750,actual:680,independent:true,reason:"节假日时长调整"}};
    const pending=await read(mark);
    await assertError(await request(route,{...mark,revision:pending.revision}),422,"MEASURE_EVIDENCE");
    await read({operation:"review",revision:pending.revision,id:pending.id,approved:true,note:"已复核年度分表及结算单"});
    await stopApp();await startApp();cookie=await signIn(0);
    const publicData=await read();
    assert.equal(publicData.admin,false);
    assert.deepEqual(publicData.outcomes,[]);
    const retained=await (await request(route+"&surface=proposal")).json();
    assert.equal(retained.estimates[0].result.annualSaving,1000);
    assert(retained.outcomes[0].decision.approved);
    assert.equal(retained.learning.priorities[0].code,"E-07");
    console.log("PASS measure planning, Agent calculation, preview, revision, duplicate prevention, review, priority and restart");
    console.log("PASS EnergyMeasureDiagnosis "+JSON.stringify({port,catalog:54,signals:28,review:"cancel, reject, confirm",card:"lighting choose",restart:true}));
  }
  async function verifyToolMetrics() {
    const route = "/api/energy/tool-metrics";
    async function metrics() {
      const response = await request(route);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get("cache-control"), "no-store");
      return response.json();
    }
    const initial = await metrics();
    assert.equal(initial.accountHistory.sampleCount, 0);
    assert.equal(initial.confirmedOperationHistory.sampleCount, 0);
    assert.equal(initial.accountHistory.summary.successRate, null);
    const testWorkspace = path.join(directory, "工具运行统计");
    await mkdir(testWorkspace);
    const select = async (target: string) => assert.equal((await request("/api/workspaces/select", { path: target })).status, 200);
    await select(testWorkspace);
    const { taskId } = await (await request("/api/energy/tasks", { buildingType: "office" })).json();
    assert(taskId);
    const card = "/api/energy/rainwater?task=" + taskId;
    const feedback = "/api/energy/database/feedback?task=" + taskId;
    const journal = async (query = "") => {
      const response = await request(feedback + query);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get("cache-control"), "no-store");
      return response.json() as Promise<Awaited<ReturnType<typeof queryFeedback>>>;
    };
    assert.equal((await request("/energy-feedback.js")).status, 200);
    assert.equal((await request("/energy-rsi.js")).status, 200);
    assert.equal((await journal()).counts.total, 0);
    const rsiUrl = "/api/energy/rsi/samples?workspace=" + encodeURIComponent(testWorkspace);
    await assertError(await request(rsiUrl + "wrong"), 409, "workspace_not_open");
    await assertError(await request(rsiUrl + "&task=" + taskId), 409, "ENERGY_RSI_SCOPE");
    const agent = "/api/energy/agent?task=" + taskId;
    const estimate = async (areaM2: number) => {
      const { sessionId } = await (await request(agent, { model: "fixture" })).json();
      const result = await modelCallsProjectTool(sessionId, `请按屋顶面积 ${areaM2} 平方米估算光伏投资`,
        "DistributedPhotovoltaic", { operation: "estimate_by_area", areaM2 });
      assert.equal(JSON.parse(result).areaM2, areaM2);
    };
    await estimate(1234);
    const samples = await request(rsiUrl + "&kind=routing");
    assert.equal(samples.status, 200, await samples.clone().text());
    assert.equal(samples.headers.get("cache-control"), "no-store");
    assert.ok((await samples.json()).total >= 1);
    const draft = (await snapshot(await request(card, { op: "start", revision: 0 }))).rainwater!;
    const reviewed = (await snapshot(await request(card, {
      op: "review", id: draft.id, rainwaterRevision: draft.revision,
      inputs: { mode: "known", city: "测算市", baselineM3: 100, targetRatePct: 10, unitAnnualM3: 5, unitCost: 1500, maxUnits: 8 },
    }))).rainwater!;
    assert.equal((await metrics()).confirmedOperationHistory.sampleCount, 0);
    assert.equal((await journal()).counts.total, 0);
    const confirm = { op: "confirm", id: reviewed.id, rainwaterRevision: reviewed.revision };
    const result = await snapshot(await request(card, confirm));
    assert.equal(result.rainwater?.status, "done");
    const confirmed = await journal("&tool=rainwater");
    assert.equal(confirmed.counts.tool, 7, JSON.stringify(confirmed.items.map(row=>row.field)));
    assert.ok(confirmed.items.every(row => row.change !== "清除"));
    assert.equal(confirmed.items.find(row => row.field === "city")?.after, "测算市");
    assert.ok(confirmed.items.every(row => row.operationId === draft.id && row.actor.startsWith("账号 ")));
    const saveArea = async (revision: number, buildingArea: string) =>
      snapshot(await request("/api/energy/database/surveys/save?task=" + taskId, { revision, values: { buildingArea } }));
    const initialArea = await saveArea(result.state.revision, "1200");
    const correctedArea = await saveArea(initialArea.state.revision, "1350");
    const repeatedArea = await saveArea(correctedArea.state.revision, "1350");
    const savedLog = await journal();
    assert.equal(savedLog.counts.survey, 2);
    assert.equal(savedLog.counts.total, 2 + confirmed.counts.tool);
    const correction = await journal("&kind=survey&change=修正&q=buildingArea");
    assert.equal(correction.counts.total, 1);
    assert.equal(correction.items[0]?.before, "1200");
    assert.equal(correction.items[0]?.after, "1350");
    assert.equal((await journal("&limit=1&offset=1")).items[0]?.id, savedLog.items[1]?.id);
    await assertError(await request(feedback + "&snapshot=" + confirmed.snapshot), 409, "ENERGY_FEEDBACK_CHANGED");
    await assertError(await request(feedback + "&from=2026-02-30"), 400, "ENERGY_FEEDBACK_QUERY");
    await assertError(await request(feedback + "&workspace=other"), 400, "invalid_workspace");
    await assertError(await request(feedback + "&task=" + taskId), 409, "ENERGY_FEEDBACK_SCOPE");
    const other = await (await request("/api/energy/tasks", { buildingType: "healthcare" })).json();
    assert.ok(other.taskId);
    assert.equal((await (await request("/api/energy/database/feedback?task=" + other.taskId)).json()).counts.total, 0);
    for (const format of ["xlsx", "csv", "json", "print"]) {
      const exported = await request(feedback + "&kind=survey&limit=1&snapshot=" + savedLog.snapshot + "&format=" + format);
      assert.equal(exported.status, 200);
      if (format !== "print") assert.ok(exported.headers.get("content-disposition")?.endsWith("." + format));
      if (format === "xlsx") {
        const sheet = readWorkbook(Buffer.from(await exported.arrayBuffer())).Sheets["数据回流日志"]!;
        assert.equal(sheet.I2?.v, "1350");
        assert.equal(sheet.I3?.v, "1200");
        assert.equal(sheet.I4, undefined);
      } else if (format === "csv") {
        const text = await exported.text();
        assert.match(text, /"1200","1350"/u);
        assert.doesNotMatch(text, /测算市/u);
      } else {
        const data = await exported.json();
        assert.equal(data.taskId, taskId);
        assert.deepEqual(data.items, savedLog.items.filter(row => row.kind === "survey"));
      }
    }
    const before = await metrics();
    for (const [history, tool] of [[before.accountHistory, "DistributedPhotovoltaic"], [before.confirmedOperationHistory, "rainwater"]]) {
      assert.equal(history.sampleCount, 1, JSON.stringify(history));
      assert.equal(history.items[0].tool, tool);
      assert.equal(history.summary.successRate, 1);
      assert.equal(history.summary.outputValidationPassRate, 1);
      assert.equal(history.summary.replayRate, 0);
      assert.ok(Number.isFinite(history.summary.p95Ms));
    }
    assert.equal(before.items.length, 1);
    assert.equal(before.confirmedOperations.length, 1);
    const firstPid = app?.pid;
    await stopApp();
    await startApp();
    cookie = await signIn(0);
    await select(testWorkspace);
    const restored = await metrics();
    assert.deepEqual(restored.items, []);
    assert.deepEqual(restored.confirmedOperations, []);
    assert.deepEqual(restored.accountHistory, before.accountHistory);
    assert.deepEqual(restored.confirmedOperationHistory, before.confirmedOperationHistory);
    assert.deepEqual(await journal(), savedLog);
    assert.equal((await snapshot(await request(card, confirm))).state.revision, repeatedArea.state.revision);
    const restoredRsi = await request(rsiUrl + "&format=json&runId=" + draft.id);
    assert.match(restoredRsi.headers.get("content-disposition") ?? "", /rsi-samples-v1\.json/u);
    const restoredSamples = await restoredRsi.json();
    assert.equal(restoredSamples.counts.measurement, 1);
    assert.equal(restoredSamples.counts.correction, 7);
    assert.deepEqual(await journal(), savedLog);
    console.log("PASS feedback restart, replay, filters, exports and isolation " + JSON.stringify({ port, counts: savedLog.counts }));
    await estimate(1567);
    const after = await metrics();
    assert.equal(after.confirmedOperationHistory.summary.replayRate, 0.5);
    assert.equal(after.confirmedOperationHistory.summary.p95Ms, before.confirmedOperationHistory.summary.p95Ms);
    assert.equal(after.confirmedOperationHistory.summary.outputValidationSamples, 1);
    assert.equal(after.accountHistory.summary.outputValidationSamples, 2);
    assert.equal(after.accountHistory.summary.latencySamples, 2);
    assert.equal(after.accountHistory.summary.successRate, 1);
    assert.equal(after.accountHistory.summary.outputValidationPassRate, 1);
    assert.doesNotMatch(JSON.stringify(after), /测算市|areaM2|taskId|caller"|"inputs"|"result"/u);
    await assertError(await request(route, undefined, await signIn(1)), 403, "ENERGY_ADMIN_REQUIRED");
    console.log("PASS energy metrics restart " + JSON.stringify({ port, firstPid, secondPid: app?.pid,
      restoredExactly: true, agent: after.accountHistory.summary, confirmed: after.confirmedOperationHistory.summary }));
    if (!process.argv.includes("--tool-metrics-only")) {
      const learning = "/api/energy/database/feedback/learning?task=" + taskId;
      const inspect = async (route = learning, body?: unknown) => {
        const response = await request(route, body);
        assert.equal(response.status, 200, await response.clone().text());
        assert.equal(response.headers.get("cache-control"), "no-store");
        return response.json();
      };
      assert.equal((await request("/energy-learning.js")).status, 200);
      const reviewBoard = await inspect();
      const price = reviewBoard.items.find((row: { field: string }) => row.field === "unitCost");
      assert.equal(price.value, "1500");
      assert.equal(price.latest, undefined);
      assert.equal(price.samples.length, 1);
      assert.doesNotMatch(JSON.stringify(reviewBoard), /测算市|buildingArea|baselineM3/);
      const approve = { action: "approve", candidateId: price.id, previousId: null, note: "已核对报价编号" };
      const secondTask = "/api/energy/database/feedback/learning?task=" + other.taskId;
      await assertError(await request(secondTask, approve), 409, "ENERGY_LEARNING_CHANGED");
      await assertError(await request(learning, { ...approve, value: "1" }), 400, "ENERGY_LEARNING_REVIEW");
      const opened = (await snapshot(await request(card, { op: "start", revision: repeatedArea.state.revision }))).rainwater!;
      const offers = learning + "&tool=rainwater&operationId=" + opened.id + "&cardRevision=" + opened.revision;
      assert.deepEqual((await inspect(offers)).recommendations, []);
      const denied = (await inspect(learning, { ...approve, action: "reject" })).history[0];
      assert.equal(denied.action, "reject");
      assert.deepEqual((await inspect(offers)).recommendations, []);
      const approved = (await inspect(learning, { ...approve, previousId: denied.id })).history[0];
      assert.equal(approved.action, "approve");
      await assertError(await request(learning, approve), 409, "ENERGY_LEARNING_CHANGED");
      const firstOffer = (await inspect(offers)).recommendations[0];
      assert.equal(firstOffer.value, "1500");
      assert.equal(firstOffer.before, String(opened.inputs.unitCost));
      const revisit = async () => snapshot(await request("/api/energy?task=" + taskId));
      assert.deepEqual((await revisit()).rainwater, opened);
      const apply = { op: "apply-recommendations", id: opened.id, rainwaterRevision: opened.revision,
        acceptRecommendations: true, recommendations: [firstOffer.token] };
      await assertError(await request(card, { ...apply, acceptRecommendations: false }), 400, "ENERGY_LEARNING_CONSENT");
      await assertError(await request(card, { ...apply, inputs: { unitCost: 10 } }), 400, "ENERGY_LEARNING_CONSENT");
      await assertError(await request(card, { ...apply, recommendations: [firstOffer.token, "invalid"] }), 409, "ENERGY_LEARNING_CHANGED");
      const revoke = (await inspect(learning, { ...approve, previousId: approved.id, action: "revoke" })).history[0];
      assert.deepEqual((await inspect(offers)).recommendations, []);
      await assertError(await request(card, apply), 409, "ENERGY_LEARNING_CHANGED");
      const reapproved = await inspect(learning, { ...approve, previousId: revoke.id });
      assert.deepEqual((await revisit()).rainwater, opened);
      await stopApp();
      await startApp();
      cookie = await signIn(0);
      await select(testWorkspace);
      assert.deepEqual(await inspect(), reapproved);
      await assertError(await request(card, apply), 409, "ENERGY_LEARNING_CHANGED");
      const accepted = { ...apply, recommendations: [(await inspect(offers)).recommendations[0].token] };
      const filled = (await snapshot(await request(card, accepted))).rainwater!;
      assert.equal(filled.status, "choose");
      assert.equal(filled.result, undefined);
      assert.deepEqual(filled.inputs, { ...opened.inputs, unitCost: 1500 });
      assert.match(filled.sources.unitCost!, /^学习推荐/u);
      await assertError(await request(card, accepted), 409, "ENERGY_RAINWATER_REVISION");
      assert.deepEqual(await journal(), savedLog);
      assert.equal((await metrics()).confirmedOperationHistory.sampleCount, after.confirmedOperationHistory.sampleCount);
      const ready = (await snapshot(await request(card, { op: "review", id: filled.id, rainwaterRevision: filled.revision,
        inputs: { ...reviewed.inputs, unitCost: filled.inputs.unitCost } }))).rainwater!;
      assert.equal(ready.status, "review");
      assert.deepEqual(await journal(), savedLog);
      const done = (await snapshot(await request(card, { op: "confirm", id: ready.id, rainwaterRevision: ready.revision }))).rainwater!;
      assert.equal(done.status, "done");
      const applied = (await journal("&q=学习推荐")).items;
      assert.equal(applied.length, 1);
      assert.equal(applied[0]?.before, String(opened.inputs.unitCost));
      assert.equal(applied[0]?.after, "1500");
      assert.equal(applied[0]?.recommendationSourceId, price.samples[0].id);
      assert.equal(applied[0]?.reviewId, reapproved.history[0].id);
      const final = await inspect();
      assert.equal(final.history[0].action, "apply");
      assert.equal(final.history[0].operationId, opened.id);
      assert.equal(final.items.find((row: { field: string }) => row.field === "unitCost").samples.length, 1);
      assert.deepEqual((await inspect(secondTask)).history, []);
      console.log("PASS learning " + JSON.stringify({ port, approvalHistory: final.history.map((row: { action: string }) => row.action),
        verified: ["consent", "restart", "isolation", "stale rejection", "draft only", "confirmed trace", "no self reinforcement"] }));
      await verifyCrossProjectLearning(inspect, async () => {
        await stopApp();
        await startApp();
        cookie = await signIn(0);
        await select(testWorkspace);
      });
    }
    await select(workspace);
  }
  async function verifyCrossProjectLearning(inspect: (route: string, body?: unknown) => Promise<any>, restart: () => Promise<void>) {
    const create = async (projectName: string, fields: Record<string, string>, buildingType = "office") => {
      const { taskId } = await (await request("/api/energy/tasks", { buildingType })).json();
      assert(taskId);
      const saved = await snapshot(await request("/api/energy/database/surveys/save?task=" + taskId, {
        revision: 0, values: { projectName, projectAddress: "河南省郑州市金水区", ...fields },
      }));
      return { taskId, url: "/api/energy/database/feedback/learning?task=" + taskId, revision: saved.state.revision };
    };
    const cost = (board: { items: import("../energy/office-parameter-learning.js").Candidate[] }) =>
      board.items.find(item => item.tool === "rainwater" && item.field === "unitCost")!;
    const approve = async (url: string) => {
      const row = cost(await inspect(url));
      return cost(await inspect(url, { action: "approve", candidateId: row.id, previousId: row.latest?.id ?? null }));
    };
    const a = await create("来源单位甲", { rainUnitCost: "1700" });
    const b = await create("来源单位乙", { rainUnitCost: "1900", projectAddress: "郑州市中原区" });
    const source = await approve(a.url);
    await approve(b.url);
    await approve((await create("来源单位丙", { rainUnitCost: "7000", projectAddress: "西安市" })).url);
    await approve((await create("来源单位丁", { rainUnitCost: "6000" }, "education")).url);
    const target = await create("接收单位", { rainUnitAnnualM3: "5" });
    const board = await inspect(target.url);
    const proposal = cost(board);
    assert.equal(proposal.peer?.projects, 2);
    assert.equal(proposal.value, "1800");
    assert.equal(proposal.latest, undefined);
    assert.doesNotMatch(JSON.stringify(board), /来源单位|中原区|金水区/u);
    assert(!JSON.stringify(board).includes(a.taskId));
    const card = "/api/energy/rainwater?task=" + target.taskId;
    const open = (await snapshot(await request(card, { op: "start", revision: target.revision }))).rainwater!;
    const offers = target.url + "&tool=rainwater&operationId=" + open.id + "&cardRevision=" + open.revision;
    assert.deepEqual((await inspect(offers)).recommendations, []);
    await approve(target.url);
    const offer = (await inspect(offers)).recommendations[0];
    assert.equal(offer.peer.basis, proposal.peer!.basis);
    const fill = { op: "apply-recommendations", id: open.id, rainwaterRevision: open.revision,
      recommendations: [offer.token], acceptRecommendations: true };
    await assertError(await request(card, { ...fill, acceptRecommendations: false }), 400, "ENERGY_LEARNING_CONSENT");
    await inspect(a.url, { action: "revoke", candidateId: source.id, previousId: source.latest!.id });
    assert.deepEqual((await inspect(offers)).recommendations, []);
    await assertError(await request(card, fill), 409, "ENERGY_LEARNING_CHANGED");
    const reduced = cost(await inspect(target.url));
    assert.equal(reduced.peer?.projects, 1);
    assert.equal(reduced.value, "1900");
    assert.equal(reduced.latest, undefined);
    await approve(a.url);
    const restored = cost(await inspect(target.url));
    assert.equal(restored.value, proposal.value);
    assert.notEqual(restored.id, proposal.id);
    assert.equal(restored.latest, undefined);
    const approval = await approve(target.url);
    await restart();
    assert.deepEqual(cost(await inspect(target.url)), approval);
    await assertError(await request(card, fill), 409, "ENERGY_LEARNING_CHANGED");
    const current = (await inspect(offers)).recommendations[0];
    const draft = await snapshot(await request(card, { ...fill, recommendations: [current.token] }));
    const filled = draft.rainwater!;
    assert.equal(filled.status, "choose");
    assert.equal(filled.result, undefined);
    assert.deepEqual(filled.inputs, { ...open.inputs, unitCost: 1800 });
    assert.match(filled.sources.unitCost!, /^学习推荐 · 跨项目 · 办公建筑 · 河南省郑州市 · 2 个项目/u);
    assert(!draft.state.values.rainUnitCost);
    const ready = (await snapshot(await request(card, { op: "review", id: filled.id, rainwaterRevision: filled.revision,
      inputs: { mode: "known", city: "郑州市", baselineM3: 100, targetRatePct: 10, unitAnnualM3: 5, unitCost: filled.inputs.unitCost, maxUnits: 8 },
    }))).rainwater!;
    const done = (await snapshot(await request(card, { op: "confirm", id: ready.id, rainwaterRevision: ready.revision }))).rainwater!;
    assert.equal(done.status, "done");
    const log = await inspect("/api/energy/database/feedback?task=" + target.taskId + "&q=" + encodeURIComponent("跨项目"));
    assert.equal(log.items.length, 1);
    assert.equal(log.items[0].recommendationSourceId, approval.peer!.basis);
    assert.equal(log.items[0].reviewId, approval.latest!.id);
    const final = await inspect(target.url);
    assert.equal(final.history[0].action, "apply");
    assert.equal(cost(final).peer?.projects, 2);
    console.log("PASS cross-project learning " + JSON.stringify({ port, projects: proposal.peer!.projects,
      median: proposal.value, afterRevoke: reduced.value, restored: filled.inputs.unitCost, status: done.status,
      verified: ["building", "city", "review", "explicit consent", "restart", "stale rejection", "draft", "feedback"] }));
  }
  const modelPreparesPortfolio = (sessionId: string, text: string) => modelCallsProjectTool(sessionId, text, "EnergyPortfolioWorkflow",
    { operation: "prepare", input: { ...portfolioRequest, preference: { orientation: "npv" } } });
  const documentWords = "[用户引用的工作区文件，请使用文件工具读取]\n- \"测算.xlsx\" (123 字节)\n[/用户引用的工作区文件]\n\n开始执行组合比选与敏感性分析";
  for (const [text, message] of [
    [`只查看能源审计报告里的比选测算结果\n\n${documentWords}`, /新建比选需要明确的执行指令/u],
    ["暂停本次组合比选", /新建比选需要明确的执行指令/u],
    ["预算 2600 元，按 IRR 比选组合", /全投资 IRR.*资本金 IRR/u],
    [documentWords, /请明确说明要执行/u],
  ] as const) {
    assert.match(await modelPreparesPortfolio(portfolioAgent.sessionId, text), message, text);
  }
  assert.deepEqual((await portfolioList()).items.map(row => row.id), initialRuns);
  const qualifiedReceipt = JSON.parse(await modelPreparesPortfolio(portfolioAgent.sessionId,
    "预算 2600 元，按年减排量优选改造组合")) as { id: string; taskId: string; preference: { orientation: string } };
  assert.equal(qualifiedReceipt.taskId, databaseTaskId);
  assert.equal(qualifiedReceipt.preference.orientation, "carbon");
  assert.deepEqual(new Set((await portfolioList()).items.map(row => row.id)), new Set([...initialRuns, qualifiedReceipt.id]));
  const { taskId: foreignRoutingTask } = await (await request("/api/energy/tasks", {})).json() as { taskId: string };
  const foreignRoutingAgent = await databaseJson<{ sessionId: string }>("agent", { model: "fixture" }, { task: foreignRoutingTask });
  assert.match(await modelPreparesPortfolio(foreignRoutingAgent.sessionId, "请按年减碳量开始执行当前任务组合比选"), /核定当前项目数据包/u);
  assert.deepEqual((await portfolioList(foreignRoutingTask)).items, []);
  assert.deepEqual(new Set((await portfolioList()).items.map(row => row.id)), new Set([...initialRuns, qualifiedReceipt.id]));
  assert.deepEqual(await intent(reduceCarbon), { kind: "formal", objective: "carbon" });
  assert.deepEqual(await intent(reduceCarbon, true), { kind: "study", objective: "carbon" });
  assert.deepEqual(await intent(auditGoal), { kind: "study", objective: "equity_irr", audit: true });
  const studyRoute = "database/portfolio/study";
  const uploadStudy = { name: "测算.xlsx", data: Buffer.from(studyWorkbook()).toString("base64") };
  const inspected = await databaseJson<{ digest: string }>(studyRoute, { ...uploadStudy, operation: "inspect" });
  assert.equal((await databaseJson<{ run: null }>(studyRoute)).run, null);
  const study = (await databaseJson<{ run: StudyRun }>(studyRoute, { ...uploadStudy, operation: "compare", digest: inspected.digest,
    budget: 419958, minElectricitySavingKwh: 6822.55 })).run;
  assert.equal(study.candidates.length, 20);
  assert.equal(study.status, "draft");
  assert.equal(study.objectives.length, 9);
  assert.equal((await databaseJson<{ run: StudyRun }>(studyRoute)).run.fingerprint, study.fingerprint);
  assert.deepEqual(await intent("按资本金 IRR 最高给我方案"), { kind: "study", objective: "equity_irr" });
  const studyFile = (objective: string, fingerprint = study.fingerprint) => request(databaseRoute(studyRoute + "/export", { objective, fingerprint }));
  await assertError(await studyFile("all", "other"), 409, "ENERGY_STUDY_STALE");
  const allGoals = await studyFile("all");
  assert.equal(allGoals.status, 200);
  const goalFiles = Object.keys(unzipSync(new Uint8Array(await allGoals.arrayBuffer())));
  assert.equal(goalFiles.filter(name => name.endsWith(".docx")).length, 9);
  assert.equal(goalFiles.filter(name => name.endsWith(".xlsx")).length, 1);
  assert.equal(run.baseline.approvalFingerprint, signedV2.approvalFingerprint);
  assert.equal(run.coefficientTable.rows[0]?.annualNetBenefit, 308);
  assert.equal(run.review.decision?.status, "evaluated");
  if (run.review.decision?.status === "evaluated") {
    assert.equal(run.review.decision.result.backend, "rule");
    assert.equal(run.review.decision.result.choice, run.review.ranking[0]!.id);
    assert.equal(run.review.decision.result.gate.autoRecommend, false);
  }
  await assertError(await request(databaseRoute("database/portfolio/export", { id: run.id })), 409, "ENERGY_PORTFOLIO_EXPORT_REVIEW");
  const approvedScheme = await databaseJson<typeof run>("database/portfolio/approve", { id: run.id, revision: run.revision,
    candidateId: run.review.ranking[0]!.id, reason: "样板区审核通过", contract: { companySharePct: 60, companyInvestment: 1200, years: 10, sourceId: "AGREEMENT" } });
  assert.equal(approvedScheme.approval?.reviewer, account.users[0]?.email);
  assert.deepEqual(approvedScheme.review.decision, run.review.decision);
  const exportResponse = await request(databaseRoute("database/portfolio/export", { id: run.id }));
  assert.equal(exportResponse.status, 200);
  const bundle = unzipSync(new Uint8Array(await exportResponse.arrayBuffer()));
  assert.ok(Object.keys(bundle).some(file => file.endsWith(".docx")) && Object.keys(bundle).some(file => file.endsWith(".xlsx")));

  const recordEvidence = (sourceId: string) => ({ sourceId, sourceDate: "2026-02-01" });
  const meterResponse = await request(databaseRoute("database/mv"), {
    schemeId: approvedScheme.id, schemeFingerprint: approvedScheme.fingerprint,
    meterFile: { name: "运行抄表.csv", data: Buffer.from("介质,表计编号,开始日期,结束日期,计量单位,区间用量,凭证编号\n电力,E1,2026-01-01,2026-01-31,kWh,9600,READ-1\n").toString("base64") },
    settlement: { periodStart: "2026-01-01", periodEnd: "2026-01-31", commodities: [{ commodity: "electricity", meters: ["E1"],
      periodBaseline: { baselinePeriodStart: "2025-01-01", baselinePeriodEnd: "2025-01-31", amount: 10000, ...recordEvidence("SUBSET") },
      meterScopeSourceId: "METER-LED", adjustment: { direct: { amount: 0, ...recordEvidence("SAME-SCOPE") } },
      billing: { mode: "metered", unitRate: 0.8, ...recordEvidence("POWER-PRICE") } }],
    operatingCost: { amount: 12, ...recordEvidence("COST") }, actualInvestment: { amount: 1300, ...recordEvidence("INVOICE") },
    sharing: { mode: "proportional", serviceProviderPct: 60, ...recordEvidence("AGREEMENT") } },
  });
  const meterBody = await meterResponse.text();
  assert.equal(meterResponse.status, 201, meterBody);
  const meter = JSON.parse(meterBody) as Awaited<ReturnType<EnergyWorkbench["execution"]["prepareSettlement"]>>;
  assert.equal(meter.result.status, "ready", JSON.stringify(meter.result.issues));
  assert.equal(meter.result.settlement.serviceProviderBenefit, 184.8);
  const approvedMeter = await databaseJson<typeof meter>("database/mv/approve", { origin: "actual",
    id: meter.id, revision: meter.revision, fingerprint: meter.recordFingerprint, reason: "同口径月度表计与结算复查" });
  const feedback = await databaseJson<Awaited<ReturnType<EnergyWorkbench["execution"]["settlementFeedback"]>>>("database/mv/feedback");
  assert.equal(feedback.versions[0]?.measuredPeriodSavings[0]?.quantity, 400);
  assert.equal(feedback.versions[0]?.investmentVariance, 100);
  const decision = approvedScheme.review.decision;
  assert(decision?.status === "evaluated");
  const observation = { origin: "actual", id: approvedScheme.id, fingerprint: approvedScheme.fingerprint, candidateId: decision.result.choice,
    accepted: true, observedAt: new Date(Date.parse(approvedScheme.approval!.approvedAt) + 1).toISOString(), sourceRef: "CLIENT-TEST-1" };
  const historicalRoute = "database/portfolio/customer-outcome-import";
  type OutcomeImport = Awaited<ReturnType<EnergyWorkbench["execution"]["outcomes"]["importHistorical"]>>;
  const outcomePreview = await databaseJson<OutcomeImport>(historicalRoute, { mode: "preview", observations: [observation] });
  assert.deepEqual(outcomePreview.results, [{ row: 1, status: "ready" }]);
  const rejected = await databaseJson<OutcomeImport>(historicalRoute, { mode: "apply", observations: [observation, { ...observation, accepted: "yes" }] });
  assert.equal(rejected.imported, 0);
  assert.equal(rejected.results[1]?.status, "rejected");
  const lookup = () => databaseJson<{ outcome: { sourceRef: string } | null }>("database/portfolio/customer-outcome", undefined, { id: approvedScheme.id });
  assert.equal((await lookup()).outcome, null);
  const wrongTask = await databaseJson<OutcomeImport>(historicalRoute, { mode: "preview", observations: [observation] }, { task: "default" });
  assert.equal(wrongTask.rejected, 1);
  assert.equal((await databaseJson<OutcomeImport>(historicalRoute, { mode: "apply", observations: [observation] })).imported, 1);
  assert.equal((await databaseJson<OutcomeImport>(historicalRoute, { mode: "apply", observations: [observation] })).alreadyRecorded, 1);
  assert.equal((await lookup()).outcome?.sourceRef, observation.sourceRef);
  const linked = await request("/api/energy/rsi/samples?" + new URLSearchParams({ workspace: retiredProjectWorkspace, runId: approvedScheme.id }));
  assert.equal(linked.status, 200, await linked.clone().text());
  const linkedSamples = (await linked.json()).items as { kind: string; evidence: string; outcome: { accepted?: boolean; savings?: { quantity: number }[] } }[];
  assert.equal(linkedSamples.length, 2);
  assert.equal(linkedSamples.find(row => row.evidence === "customer")?.outcome.accepted, true);
  assert.equal(linkedSamples.find(row => row.evidence === "measured")?.outcome.savings?.[0]?.quantity, 400);
  const analysisRoute = "/api/energy/rsi/analysis?workspace=" + encodeURIComponent(retiredProjectWorkspace);
  const initialAnalysis = await (await request(analysisRoute)).json();
  assert.equal(initialAnalysis.coverage.periods, 1);
  assert.equal(initialAnalysis.coverage.netVerified, 0);
  const financialRoute = "database/mv/actuals";
  const scopeParams = { workspace: retiredProjectWorkspace };
  const financeActual = { origin: "actual", id: meter.id, fingerprint: approvedMeter.recordFingerprint, metric: "netBenefit",
    sourceRef: "PRIVATE-FINANCE-001", sourceDate: "2026-02-12", amount: -1.25 };
  await assertError(await request(databaseRoute(financialRoute, scopeParams), { ...financeActual, origin: "synthetic" }), 400, "ENERGY_ACTUAL_INPUT");
  await assertError(await request(databaseRoute(financialRoute, scopeParams), { ...financeActual, fingerprint: meter.recordFingerprint }), 409, "ENERGY_ACTUAL_VERSION");
  await databaseJson(financialRoute, financeActual, scopeParams);
  await databaseJson(financialRoute, { ...financeActual, metric: "cashReceived", sourceRef: "BANK", amount: 0 }, scopeParams);
  const getActuals = async (id?: string) => {
    const response = await request(databaseRoute(financialRoute, { ...scopeParams, format: "json", ...(id && { id }) }));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-disposition")!, /project-outcomes-.*json/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return await response.json() as Awaited<ReturnType<EnergyWorkbench["execution"]["outcomeBundle"]>>;
  };
  for (const downloaded of [await getActuals(), await getActuals(meter.id)]) {
    assert.equal(downloaded.decisions.find(d => d.schemeId === approvedScheme.id)?.customer?.finalCandidateId, decision.result.choice);
    assert.deepEqual(downloaded.settlements[0]?.financial.map(f => f.amount), [-1.25, 0]);
    assert.equal(downloaded.settlements[0]?.meter.result.settlement.netBenefit, 308);
  }
  const publicMeter = await request(databaseRoute("database/mv/download", { ...scopeParams, id: meter.id }));
  assert.equal(publicMeter.status, 200);
  assert.match(publicMeter.headers.get("content-disposition")!, /mv-settlement/);
  assert.doesNotMatch(await publicMeter.text(), /PRIVATE-FINANCE|CLIENT-TEST/);
  const actuals = await request("/api/energy/rsi/samples?" + new URLSearchParams({ ...scopeParams, origin: "actual", format: "json", runId: approvedScheme.id }));
  assert.equal(actuals.status, 200);
  assert.match(actuals.headers.get("content-disposition")!, /rsi-actuals-v1.json/);
  const exported = await actuals.json();
  assert.equal(exported.items.length, 4);
  assert.equal(exported.counts.financial, 2);
  assert.ok(exported.items.every((row: { origin: string }) => row.origin === "actual"));
  assert.doesNotMatch(JSON.stringify(exported), /PRIVATE-FINANCE|CLIENT-TEST/);
  await assertError(await request(analysisRoute + "&format=xlsx&snapshot=" + initialAnalysis.snapshot), 409, "ENERGY_RSI_CHANGED");
  await assertError(await request(analysisRoute + "&limit=1"), 400, "ENERGY_RSI_FILTER");
  const analysis = await (await request(analysisRoute)).json();
  assert.equal(analysis.coverage.netVerified, 1);
  assert.equal(analysis.rows.find((row: { metric: string }) => row.metric === "项目投资").delta, 100);
  assert.equal(analysis.rows.find((row: { metric: string }) => row.metric === "节电量").delta, null);
  const excel = async (route: string) => {
    const response = await request(route + "&format=xlsx");
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get("content-disposition")!, /attachment.*xlsx/);
    assert.match(response.headers.get("content-type")!, /spreadsheetml/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return readWorkbook(Buffer.from(await response.arrayBuffer()));
  };
  const workbook = await excel(analysisRoute + "&snapshot=" + analysis.snapshot);
  assert.equal(workbook.Sheets["效果概览"]?.B2?.v, analysis.snapshot);
  assert.ok(workbook.Sheets["分析源记录"] && workbook.Sheets["偏差明细"] && workbook.Sheets["改进建议"]);
  assert.ok((await excel(analysisRoute.replace("analysis?", "samples?"))).Sheets["明细"]);
  const projectBook = await excel(databaseRoute(financialRoute, scopeParams));
  assert.equal(projectBook.Sheets["分项实测"]?.K2?.v, 400);
  assert.equal(projectBook.Sheets["财务凭证"]?.G2?.v, -1.25);
  assert.equal(projectBook.Sheets["财务凭证"]?.G3?.v, 0);
  assert.equal(projectBook.Sheets["财务凭证"]?.J2?.v, "PRIVATE-FINANCE-001");
  assert.notEqual(workbook.Sheets["财务凭证"]?.J2?.v, "PRIVATE-FINANCE-001");
  const suggestion = analysis.workflow.pending.find((item: { kind: string }) => item.kind === "manual");
  assert.ok(suggestion);
  const approvalRequest = { id: suggestion.id, snapshot: analysis.snapshot, action: "approve", note: "核对凭证" };
  await assertError(await request(analysisRoute, { ...approvalRequest, formula: "unsafe" }), 400, "ENERGY_RSI_REVIEW");
  const reviewResponse = await request(analysisRoute, approvalRequest);
  assert.equal(reviewResponse.status, 200);
  const reviewed = await reviewResponse.json();
  assert.equal(reviewed.workflow.history.at(-1).status, "approved");
  await assertError(await request(analysisRoute, approvalRequest), 409, "ENERGY_RSI_CHANGED");
  await assertError(await request(analysisRoute + "&format=xlsx&snapshot=" + analysis.snapshot), 409, "ENERGY_RSI_CHANGED");
  const finishRequest = { ...approvalRequest, snapshot: reviewed.snapshot, note: "已完成人工复核" };
  await assertError(await request(analysisRoute, { ...finishRequest, action: "apply" }), 409, "ENERGY_RSI_BLOCKED");
  const finished = await (await request(analysisRoute, { ...finishRequest, action: "complete" })).json();
  assert.equal(finished.workflow.history.at(-1).status, "completed");
  const auditBook = await excel(analysisRoute + "&snapshot=" + finished.snapshot);
  assert.equal(auditBook.Sheets["操作与回滚"]?.F3?.v, finishRequest.note);
  assert.ok((await excel(databaseRoute("database/mv/download", { ...scopeParams, id: meter.id }))).Sheets["核验结算"]);
  for (const action of ["feedback/learning", "portfolio/samples", "portfolio/feedback-signals",
    "portfolio/calibration", "portfolio/customer-outcome"]) {
    const response = await request(databaseRoute("database/" + action, { ...scopeParams, download: "1",
      ...(action.endsWith("customer-outcome") && { id: approvedScheme.id }) }));
    assert.equal(response.status, 200, action);
    await excel(databaseRoute("database/" + action, { ...scopeParams, ...(action.endsWith("customer-outcome") && { id: approvedScheme.id }) }));
    assert.match(response.headers.get("content-disposition")!, /attachment.*json/, action);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.ok(await response.json());
  }
  type Controls = { policy: { mode: string; revision: number; gate: { failures: string[] } } };
  const policyRoute = "database/portfolio/policy-control";
  const policyScope = { workspace: retiredProjectWorkspace };
  const initial = await databaseJson<Controls>("database/portfolio/calibration");
  assert.deepEqual(initial.policy.gate.failures, []);
  const pause = { action: "pause", revision: initial.policy.revision };
  await assertError(await request(databaseRoute(policyRoute), pause), 409, "ENERGY_RSI_SCOPE");
  await assertError(await request(databaseRoute(policyRoute, policyScope), { ...pause, minConfidence: 0 }), 400, "ENERGY_RSI_CONTROL");
  const paused = await databaseJson<Controls>(policyRoute, pause, policyScope);
  assert.equal(paused.policy.mode, "paused");
  await assertError(await request(databaseRoute(policyRoute, policyScope), pause), 409, "ENERGY_RSI_CHANGED");
  const resumed = await databaseJson<Controls>(policyRoute, { action: "resume", revision: paused.policy.revision }, policyScope);
  assert.equal(resumed.policy.mode, "auto");
  assert.equal(resumed.policy.revision, initial.policy.revision + 2);
  assert.equal((await lookup()).outcome?.sourceRef, observation.sourceRef);
  const signals = await databaseJson<{
    projectCount: number; measurementCount: number; fallbackErrorProfiles: unknown[];
    inputCompleteness: { report: { status: string; fields: { fallback?: { error: string } }[] } };
  }>("database/portfolio/feedback-signals");
  assert.equal(signals.projectCount, 1);
  assert.equal(signals.measurementCount, 1);
  assert(Array.isArray(signals.fallbackErrorProfiles));
  assert(["ready", "provisional", "blocked"].includes(signals.inputCompleteness.report.status));
  assert(signals.inputCompleteness.report.fields.every(field => !field.fallback || field.fallback.error === "unquantified"));
  const diagnosisRoute = "database/portfolio/diagnosis-cases";
  const diagnose = (params: Record<string, string>) => databaseJson<ReturnType<typeof searchOfficeDiagnosisCases>>(diagnosisRoute, undefined, params);
  const diagnoses = await request(databaseRoute(diagnosisRoute, { q: "高耗能", direction: "lighting", buildingType: "office", measuredOnly: "1" }));
  assert.equal(diagnoses.status, 200);
  assert.equal(diagnoses.headers.get("cache-control"), "no-store");
  const diagnosis = await diagnoses.json() as ReturnType<typeof searchOfficeDiagnosisCases>;
  assert.equal(diagnosis.basis, "historical_project_examples");
  assert.equal(diagnosis.total, 1);
  const example = diagnosis.items[0]!;
  assert.equal(example.finding.evidence.source, "灯具功率现场记录");
  assert.equal(example.schemeFingerprint, approvedScheme.fingerprint);
  assert.equal(example.measurementBasis, "approved_scheme");
  assert.equal(example.measured[0]?.settlementId, meter.id);
  assert.equal(example.measured[0]?.savings, feedback.versions[0]?.measuredPeriodSavings[0]?.quantity);
  assert.equal((await diagnose({ q: "蒸汽系统" })).total, 0);
  await assertError(await request(databaseRoute(diagnosisRoute, { measuredOnly: "true" })), 422, "ENERGY_DIAGNOSIS_QUERY");
  const afterSettlementExport = await request(databaseRoute("database/portfolio/export", { id: run.id }));
  assert.equal(afterSettlementExport.status, 200);
  const signedBundle = unzipSync(new Uint8Array(await afterSettlementExport.arrayBuffer()));
  const manifest = Object.entries(signedBundle).find(([name]) => name.endsWith(".json"));
  assert.ok(manifest);
  const issued = JSON.parse(strFromU8(manifest[1]));
  assert.equal(issued.reviewFingerprint, approvedScheme.fingerprint);
  assert.deepEqual(issued.decision, run.review.decision);
  assert.equal(issued.settlementVersions[0]?.fingerprint, feedback.versions[0]?.fingerprint);
  console.log("PASS project baseline → tiers → signed portfolio → Word/XLSX → measured settlement and feedback over authenticated HTTP.");

  const archiveBytes = Buffer.from("办公楼冷冻水泵维护台账\n每周检查泵组振动。");
  const projectFiles = await databaseJson<{ items: { id: string; name: string }[]; errors: unknown[] }>("database/projects/add",
    { files: [attachment("冷冻水泵维护记录.txt", archiveBytes)] });
  assert.deepEqual(projectFiles.errors, []);
  const projectFile = projectFiles.items.find(item => item.name === "冷冻水泵维护记录.txt");
  assert(projectFile);
  const { retrieval, ...projects } = await databaseJson<Awaited<ReturnType<EnergyWorkbench["databaseProjects"]>>>("database/projects");
  assert.deepEqual(projects, await databaseJson("library"));
  assert.equal(retrieval.totalChunks, 1);
  assert.equal(retrieval.indexedChunks, 0);
  const projectHits = await databaseJson<Awaited<ReturnType<EnergyWorkbench["librarySearch"]>>>(
    "database/projects/search", undefined, { q: "冷冻水泵" });
  assert(projectHits.results.some(result => result.documentId === projectFile.id));
  for (const route of ["database/projects/asset", "library/asset"]) {
    const response = await request(databaseRoute(route, { id: projectFile.id, kind: "original" }));
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), archiveBytes);
  }

  const productsAction = "database/products";
  const products = (body?: unknown) => databaseJson<{ revision: number; items: EnergySnapshot["products"] }>(productsAction, body);
  const seededProducts = await products();
  assert(seededProducts.items.length > 0);
  assert(seededProducts.items.every(item => item.marketReference?.quotes.length));
  const addedProduct = { id: "fixture-led-42", type: "联调面板灯", usage: "走廊改造", source: "测试产品台账",
    parameters: [{ label: "功率", value: "42 W" }] };
  const createdProducts = await products({ operation: "create", revision: seededProducts.revision, product: addedProduct });
  assert.equal(createdProducts.revision, seededProducts.revision + 1);
  assert.equal((await products()).items.find(item => item.id === addedProduct.id)?.parameters[0]?.value, "42 W");
  await assertError(await request(databaseRoute(productsAction), { operation: "delete", revision: seededProducts.revision,
    id: addedProduct.id }), 409, "ENERGY_PRODUCT_REVISION");
  const updatedProducts = await products({ operation: "update", revision: createdProducts.revision, id: addedProduct.id,
    product: { ...addedProduct, usage: "楼梯间改造" } });
  assert.equal((await products()).items.find(item => item.id === addedProduct.id)?.usage, "楼梯间改造");
  const proposal = await adminSnapshot(databaseTaskId);
  const insertedProduct = await snapshot(await request(databaseRoute("product"), {
    revision: proposal.state.revision, productId: addedProduct.id, after: "p96",
  }));
  assert(insertedProduct.state.exhibits.some(exhibit => exhibit.kind === "table" &&
    exhibit.title.includes(addedProduct.type) && exhibit.rows.some(row => row.includes("楼梯间改造"))));
  const wallProduct = seededProducts.items.find(product => product.id === "EMC-P03");
  assert(wallProduct?.image && wallProduct.marketReference);
  const illustratedProposal = await snapshot(await request(databaseRoute("product"), {
    revision: insertedProduct.state.revision, productId: wallProduct.id, after: "p96",
  }));
  const illustration = illustratedProposal.state.exhibits.find(exhibit => exhibit.kind === "image" && exhibit.title.includes(wallProduct.id));
  assert(illustration?.kind === "image" && illustration.title.includes("类型示意"));
  const wallQuote = wallProduct.marketReference;
  assert(illustratedProposal.state.exhibits.some(exhibit => exhibit.kind === "table" && exhibit.title.includes(wallProduct.id) &&
    exhibit.rows.some(([label, value]) => label === "推荐参考单价" && value === `${wallQuote.price} ${wallQuote.unit}`)));
  const illustrationResponse = await request(databaseRoute("image", { id: illustration.assetId }));
  assert.equal(illustrationResponse.headers.get("content-type"), "image/jpeg");
  const wallProductBytes = await readFile(path.join(root, "web", wallProduct.image.slice(1)));
  assert.deepEqual(Buffer.from(await illustrationResponse.arrayBuffer()), wallProductBytes);
  await snapshot(await request(databaseRoute("save"), { revision: illustratedProposal.state.revision, confirm: true }));
  const illustratedDocx = await request(databaseRoute("export", { format: "docx" }));
  assert.equal(illustratedDocx.status, 200);
  assert(Object.entries(unzipSync(new Uint8Array(await illustratedDocx.arrayBuffer())))
    .some(([name, bytes]) => name.startsWith("word/media/") && Buffer.from(bytes).equals(wallProductBytes)));
  const deletedProducts = await products({ operation: "delete", revision: updatedProducts.revision, id: addedProduct.id });
  assert.deepEqual(deletedProducts.items, seededProducts.items);

  const rainfallAction = "database/rainfall";
  const nationwide = await databaseJson<{ items: { city: string; completeYears: number[] }[] }>(rainfallAction, undefined, { q: "广州", year: "2024" });
  assert(nationwide.items.some(item => item.city.includes("广州") && item.completeYears.includes(2024)));
  const rainfall = await databaseJson<{ item: { id: string; completeYears: number[] } }>(rainfallAction, {
    city: "联调试点市", location: "办公楼雨量点", label: "雨量记录",
    csv: "date,mm\n2026-01-01,0\n2026-01-03,2.75",
  });
  assert.deepEqual(rainfall.item.completeYears, []);
  const rainfallList = await databaseJson<{ items: { id: string }[] }>(rainfallAction, undefined, { q: "联调试点市", year: "2026" });
  assert.deepEqual(rainfallList.items.map(item => item.id), [rainfall.item.id]);
  const rainfallDetail = await databaseJson<{ days: unknown[]; annual: unknown[] }>(rainfallAction, undefined, { id: rainfall.item.id, year: "2026" });
  assert.deepEqual(rainfallDetail.days, [{ date: "2026-01-01", mm: 0 }, { date: "2026-01-03", mm: 2.75 }]);
  assert.deepEqual(rainfallDetail.annual, [{ year: 2026, days: 2, mm: 2.75, complete: false }]);
  console.log("PASS energy database routes: survey source alignment, versioned baseline, project archive compatibility, product CRUD and rainfall lookup.");
  assert.equal((await request("/api/workspaces/select", { path: workspace })).status, 200);

  let state = await adminSnapshot();
  const syncToken = async () => {
    const response = await request("/api/energy/sync");
    assert.equal(response.status, 200);
    const { token } = await response.json() as { token: string };
    assert(token);
    return token;
  };
  const initialToken = await syncToken();
  assert.equal(await syncToken(), initialToken);
  assert(state.template.blocks.length > 100 && state.template.fields.length > 50);
  assert.equal(state.template.fields.find(field => field.id === "buildingArea")?.classification, "input");
  assert.equal(state.template.fields.find(field => field.id === "baselineElectricity")?.classification, "calculated");
  assert(energyProductCategories.every(category => state.products.some(product => product.category === category)));
  for (const product of state.products.filter(item => item.referenceOnly)) {
    assert.match(product.image, /^\/energy\/product-emc-[a-z]\d{2}\.jpg$/u);
    assert.equal((await request(product.image)).headers.get("content-type"), "image/jpeg");
  }
  const after = state.template.blocks.find(block => block.kind === "paragraph" && block.style === "p" && block.parts.every(part => typeof part === "string"))!.id;
  const mutate = async (action: string, body: object) => {
    const result = await snapshot(await request(`/api/energy/${action}`, { revision: state.state.revision, ...body }));
    state = action === "import" || action === "resolve" ? await adminSnapshot() : result;
  };
  const jpg = await readFile(path.join(root, "web", "energy", "product-emc-l01.jpg"));
  const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(36)]);
  await mutate("import", { files: [attachment("空白调研表.txt", Buffer.from("合同能源管理项目调研模板\n项目名称\t项目的全称和简称\n数据类别\t数据项\t数值\t单位\t数据来源\n建筑信息\t总建筑面积\t17235\t㎡\t建筑图纸"))] });
  assert.deepEqual(state.state.values, {});
  assert.notEqual(await syncToken(), initialToken);
  assert.match(state.state.sources[0]!.detail ?? "", /填写/);
  await mutate("import", { files: [attachment("办公楼调研.docx", surveyDoc()), attachment("复核.txt", Buffer.from("总建筑面积：1300 m²\n基准年用电量：156000 kWh\n空调类型：分体式空调")), attachment("座谈.wav", wav), attachment("铭牌.jpg", jpg)] });
  assert.equal(state.state.values.projectName, "办公楼验证方案");
  assert.equal(state.state.values.buildingArea, "1200");
  assert.equal(state.state.values.coolingType, "分体式空调");
  assert.equal(state.state.values.lightingCount, "7");
  assert.equal(state.state.values.transformerModel, "S-FIX-1");
  const conflict = state.state.conflicts.find(row => row.field === "buildingArea");
  assert.deepEqual(conflict?.options.map(item => item.value), ["1200", "1300"]);
  const conflictMetricsRoute = "/api/energy/survey-conflict-metrics";
  const surveyMetrics = async (): Promise<ReturnType<typeof officeSurveyConflictMetrics>> => {
    const response = await request(conflictMetricsRoute);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  };
  const pendingConflicts = await surveyMetrics();
  assert(pendingConflicts.current.pendingManual > 0);
  assert(pendingConflicts.observedReviewEntries.actualManualEntries > 0);
  await mutate("resolve", { conflictId: conflict!.id, value: "1300" });
  const resolvedConflicts = await surveyMetrics();
  assert.equal(resolvedConflicts.current.pendingManual, pendingConflicts.current.pendingManual - 1);
  assert.equal(resolvedConflicts.current.manualResolved, pendingConflicts.current.manualResolved + 1);
  assert.deepEqual(resolvedConflicts.observedReviewEntries, pendingConflicts.observedReviewEntries);
  assert.equal(state.state.values.buildingArea, "1300");
  assert(Object.values(state.calculations).some(result => result.value === 120 && /面积/.test(result.label)));
  await mutate("media", { after, files: [attachment("现场图.jpg", jpg)] });
  await mutate("visualize", { after, selection: "改造前：1,200 kWh，改造后：600 kWh", kind: "chart" });
  const chart = state.state.exhibits.at(-1);
  assert(chart?.kind === "chart");
  assert.deepEqual(chart.rows, [["改造前", "1200"], ["改造后", "600"]]);
  await mutate("visualize", { after, selection: "| 项目 | 数量 |\n| --- | --- |\n| 平板灯 | 15 |", kind: "table" });
  await mutate("chat", { after, message: "把这段改成可执行的现场复核说明。" });
  const modelEdit = state.state.edits[after];
  assert(typeof modelEdit === "string");
  assert.match(modelEdit, /样板照度/);
  await mutate("product", { after, productId: "EMC-L01" });
  assert.equal(state.state.exhibits.length, 5);
  const image = state.state.exhibits.find(item => item.kind === "image")!;
  assert.equal((await request(`/api/energy/image?id=${image.assetId}`)).headers.get("content-type"), "image/jpeg");
  assert.equal((await request("/api/energy/export?format=docx")).status, 409);
  assert.equal((await request("/api/energy/finance/export?format=docx")).status, 409);
  const finance = {
    contractYears: "10", discountPct: "4.2", financeConstructionMonths: "3",
    financeOtherConstruction: "36360", financeIncome: "214811.333333333", financePayroll: "49400",
    financePower: "37841.2582455926", financeUtilities: "13435.875", financeMaintenance: "40000",
  };
  const pvOnly = await request("/api/energy/calculate", { values: { solarAnnualElectricityKwh: "100000" } });
  assert.equal(pvOnly.status, 200);
  const pv = await pvOnly.json() as Pick<EnergySnapshot, "calculations" | "linkedValues">;
  assert(Math.abs(pv.calculations.solarCapacityKw!.value! - 62.04545454545455) < 1e-8);
  assert.equal(pv.calculations.solarPanelCount?.value, 113);
  assert.equal(pv.calculations.solarMountTypeUsed?.displayValue, "屋顶");
  assert.equal(pv.calculations.solarComprehensiveUnitCost?.value, 1.9);
  assert.equal(pv.calculations.solarInvestmentEstimate?.value, 117886.36);
  assert(Math.abs(pv.calculations.solarInvestmentEstimateWan!.value! - 11.788636) < 1e-8);
  assert.equal(pv.linkedValues.solarPanelWp, "550");
  for (const id of ["solarCapacityKw", "solarPanelCount", "solarInvestmentEstimateWan"]) {
    const field = state.template.fields.find(field => field.id === id);
    assert.equal(field?.classification, "calculated");
    assert.equal(field?.pendingDisplay, "【待核】");
  }
  const proposalValues = { ...state.state.values, baselineYear: "2025", waterM3: "10000", waterTargetPct: "3",
    rainEffectiveReuseM3: "180", rainReplaceableDemandM3: "125", solarAnnualElectricityKwh: "100000",
    solarMountType: "地面", solarEquivalentHours: "1000", solarSelfUsePct: "75",
    lamp1Count: "100", lamp1UnitCost: "80", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", lamp5Count: "0",
    lightingInstallationUnitCost: "20", waterInvestment: "53600", monitorInvestment: "0",
    heatingInvestment: "0", transformerInvestment: "0", contingencyPct: "5" };
  assert.equal((await request("/api/energy/calculate", { values: { ...proposalValues, baselineElectricity: "999" } })).status, 400);
  const preview = await request("/api/energy/calculate", { values: { ...proposalValues, contractYears: "9" }, financeValues: finance });
  assert.equal(preview.status, 200);
  const result = await preview.json() as Pick<EnergySnapshot, "calculations" | "finance" | "linkedValues">;
  assert.deepEqual(result.finance.conflicts.find(item => item.id === "contractYears"), { id: "contractYears", label: "运营期", proposal: "9", finance: "10", proposalField: "contractYears" });
  assert(!Object.hasOwn(result.linkedValues, "contractYears"));
  assert(Math.abs(result.calculations.solarGenerationWan!.value! - 7.28) < 1e-8);
  assert(Math.abs(result.calculations.solarSelfUseWan!.value! - 5.46) < 1e-8);
  assert(Math.abs(result.calculations.solarCurtailedWan!.value! - 1.82) < 1e-8);
  assert.equal(result.calculations.solarComprehensiveUnitCost?.value, 2.7);
  assert.equal(result.calculations.rainSavedWater?.value, 300);
  assert.equal(result.calculations.lightingInvestmentUsed?.value, 10000);
  const lightingPreview = await request("/api/energy/calculate", {
    values: { ...proposalValues, lamp1Count: "101", lamp1UnitCost: "85" }, financeValues: finance,
  });
  assert.equal(lightingPreview.status, 200);
  const lighting = await lightingPreview.json() as Pick<EnergySnapshot, "calculations" | "finance">;
  assert.equal(lighting.calculations.lamp1Cost?.value, 8585);
  assert.equal(lighting.calculations.lightingRetrofitCount?.value, 101);
  assert.equal(lighting.calculations.lightingInvestmentUsed?.value, 10605);
  assert.equal(lighting.finance.groups.flatMap(group => group.fields).find(field => field.id === "lightingInvestment")?.value, "10605");
  assert(Math.abs(result.calculations.solarInvestmentUsed!.value! - 196560) < 1e-8);
  assert(Math.abs(result.calculations.proposalInvestmentSubtotal!.value! - 260160) < 1e-8);
  assert(Math.abs(result.calculations.proposalTotalInvestment!.value! - 273168) < 1e-8);
  const financeEngineering = result.finance.groups.flatMap(group => group.fields).find(field => field.id === "financeEngineering");
  assert(Math.abs(Number(financeEngineering?.value) - 260160) < 1e-8);
  assert.equal(financeEngineering?.unit, "元");
  const chapter = state.template.blocks.find(block => block.kind === "paragraph" && block.style === "h1")!.id;
  const outline = { added: [{ id: "heading-5ac6f28e-cee1-4182-865e-ccf58a9e96cb", after: chapter, level: 1, title: "测试新增章节" }], removed: [chapter] };
  const edits = {
    ...state.state.edits,
    p117: ["现场复核用电量 ", { field: "baselineElectricity" }, " kWh。\n依据：",
      { field: "electricitySeasonalCause" }, "。"],
    "t0-r1-c1-p0": ["复核后的项目：", { field: "projectName" }],
  };
  const revision = state.state.revision;
  const staticLightingCell = await request("/api/energy/save", { revision, confirm: true, edits: { "t12-r1-c5-p0": "888" } });
  assert.equal(staticLightingCell.status, 400, await staticLightingCell.text());
  const invalidField = await request("/api/energy/save", {
    revision, confirm: true, edits: { ...edits, p117: ["误放字段：", { field: "buildingArea" }] },
  });
  assert.equal(invalidField.status, 400, await invalidField.text());
  await mutate("save", {
    confirm: true,
    values: { ...proposalValues, electricitySeasonalCause: "电表台账" },
    financeValues: finance, outline, edits, imageCaptions: { [image.id]: "已核验图片" },
  });
  assert.deepEqual((await adminSnapshot()).state.edits, edits);
  // Only change the linked input after saving the prose, then download again.
  await mutate("save", { confirm: true, values: { ...state.state.values, electricityKwh: "160000" } });
  assert.deepEqual(state.state.edits, edits);
  const metric = (id: string) => state.finance.metrics.find(item => item.id === id)?.value;
  assert.equal(state.linkedValues.contractYears, "10");
  assert(Math.abs(metric("totalInvestment")! - 311346) < 1e-8);
  assert(Math.abs(state.calculations.totalInvestment!.value! - metric("totalInvestment")!) < 1e-8);
  assert(Number.isFinite(metric("projectNpv")));
  assert(Math.abs(state.calculations.netPresentValue!.value! - metric("projectNpv")!) < 1e-8);
  assert.deepEqual(state.state.outline, outline);
  const bytes = Buffer.from(await (await request("/api/energy/export?format=docx")).arrayBuffer());
  const files = unzipSync(bytes);
  const document = parseEnergyXml(Buffer.from(files["word/document.xml"]!).toString());
  const wordText = Array.from(document.getElementsByTagNameNS(WORD_NS, "p"), paragraph =>
    Array.from(paragraph.getElementsByTagNameNS(WORD_NS, "t"), run => run.textContent).join("")).join("\n");
  assert.match(wordText, /办公楼验证方案/);
  assert.match(wordText, /复核后的项目：办公楼验证方案/);
  assert.match(wordText, /现场复核用电量 160000 kWh。依据：电表台账。/);
  assert.match(wordText, /样板照度/);
  assert.match(wordText, /1 测试新增章节/);
  assert.match(wordText, /图1-已核验图片/);
  assert.match(wordText, /全年自用电量约5\.46万kWh，限发电量约1\.82万kWh/u);
  assert.match(wordText, /预计年节水300m³/);
  const investmentTable = Array.from(document.getElementsByTagNameNS(WORD_NS, "tbl"), table =>
    Array.from(table.getElementsByTagNameNS(WORD_NS, "tr"), row =>
      Array.from(row.getElementsByTagNameNS(WORD_NS, "t"), run => run.textContent).join("")).join("\n"))
    .find(text => /技术措施主要工程量投资估算（元）占比/.test(text));
  assert(investmentTable, "Expected table 3-3 in proposal Word");
  assert.match(investmentTable, /照明系统优化.*10,?000(?:\.00)?/);
  assert.match(investmentTable, /273,?168(?:\.00)?/);
  assert.match(wordText, /投资运营测算附表/);
  const pageSizes = Array.from(document.getElementsByTagNameNS(WORD_NS, "pgSz"));
  assert.equal(pageSizes.at(-1)?.getAttributeNS(WORD_NS, "orient"), "landscape");
  assert.ok(pageSizes.slice(0, -1).some(page => page.getAttributeNS(WORD_NS, "orient") !== "landscape"));
  for (const section of state.finance.sections) assert.ok(wordText.includes(section.label), section.label);
  assert.match(wordText, /动态总投资\s+元\s+311,346\.00/u);
  assert(Object.keys(files).some(file => /^word\/charts\/energy-chart-\d+\.xml$/.test(file)));
  const financeWord = await request("/api/energy/finance/export?format=docx");
  assert.equal(financeWord.status, 200);
  assert.match(financeWord.headers.get("content-disposition") ?? "", /^attachment;/);
  const financeDoc = unzipSync(new Uint8Array(await financeWord.arrayBuffer()));
  const financeXml = Buffer.from(financeDoc["word/document.xml"]!).toString();
  assert.match(financeXml, /投资运营测算[\s\S]*311,346\.00/);
  assert.match(financeXml, /照明改造投资[\s\S]*10,000\.00/);
  assert.doesNotMatch(financeXml, /万元/);
  if (process.argv.includes("--office")) {
    const word = await request("/api/energy/export?format=doc");
    assert.equal(word.status, 200);
    assert.equal(Buffer.from(await word.arrayBuffer()).subarray(0, 8).toString("hex"), "d0cf11e0a1b11ae1");
    const pdf = await request("/api/energy/export?format=pdf");
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
    const financePdf = await request("/api/energy/finance/export?format=pdf");
    assert.equal(financePdf.status, 200);
    assert.equal(Buffer.from(await financePdf.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  }
  assert.equal((await request("/api/energy/save", { revision: state.state.revision - 1 })).status, 409);
  const persisted = await adminSnapshot();
  assert.equal(persisted.state.savedAt, state.state.savedAt);
  assert.deepEqual(persisted.state.edits, edits);
  assert.deepEqual(persisted.state.financeValues, finance);
  assert.deepEqual(persisted.state.outline, outline);
  const financePanel = await snapshot(await request(adminRoute("finance")));
  assert.equal(financePanel.finance.metrics.find(metric => metric.id === "totalInvestment")?.value, metric("totalInvestment"));
  accountAccessFailure = 401;
  try {
    await assertError(await request(adminRoute("proposal")), 401, "cloud_session_required", /云端登录已失效/u);
    await assertError(await request("/api/energy/export?format=docx"), 401, "cloud_session_required");
    assert.equal((await request("/api/energy")).status, 200, "An expired cloud session can still view the local survey");
    accountAccessFailure = 503;
    await assertError(await request(adminRoute("finance")), 503, "ENERGY_ADMIN_UNAVAILABLE", /暂时无法核验/u);
  } finally {
    accountAccessFailure = undefined;
  }

  async function denyRestrictedActions(session: string, revision: number) {
    await assertError(await request(adminRoute("proposal"), undefined, session), 403, "ENERGY_ADMIN_REQUIRED", /仅管理员可以进入编辑方案/u);
    await assertError(await request(adminRoute("finance"), undefined, session), 403, "ENERGY_ADMIN_REQUIRED", /仅管理员可以进入投资运营测算/u);
    await assertError(await request(conflictMetricsRoute, undefined, session), 403, "ENERGY_ADMIN_REQUIRED");
    await assertError(await request("/api/energy/rsi/samples", undefined, session), 403, "ENERGY_ADMIN_REQUIRED");
    await assertError(await request("/api/energy/rsi/analysis?format=xlsx", undefined, session), 403, "ENERGY_ADMIN_REQUIRED");
    await assertError(await request("/api/energy/rsi/analysis", { action: "apply" }, session), 403, "ENERGY_ADMIN_REQUIRED");
    await assertError(await request(`/api/energy/${diagnosisRoute}`, undefined, session), 403, "ENERGY_ADMIN_REQUIRED");
    for (const [route, body] of [
      ["/api/energy/save", { revision, confirm: true, edits: { p96: "UNAUTHORIZED_PROPOSAL_CHANGE" } }],
      ["/api/energy/chat", { revision, message: reportCommand }],
      ["/api/energy/chat", { revision, message: scopedRequest }],
      ["/api/energy/export?format=docx", undefined],
      ["/api/energy/finance/export?format=docx", undefined],
      ["/api/energy/report-template", { revision }],
      [`/api/energy/image?id=${image.assetId}`, undefined],
      ["/api/energy/calculate?surface=finance", { values: {}, financeValues: { financeIncome: "1" } }],
      ["/api/energy/library/graph?surface=finance", { formulaId: "totalInvestment" }],
      ["/api/energy/database/mv/actuals", undefined],
      ["/api/energy/database/mv/actuals", { origin: "actual" }],
      ["/api/energy/database/portfolio/customer-outcome-import", { mode: "preview", observations: [] }],
      ["/api/energy/database/portfolio/policy-control", { action: "resume", revision: 0 }],
      ["/api/energy/database/portfolio/calibration", undefined],
    ] as const) await assertError(await request(route, body, session), 403, "ENERGY_ADMIN_REQUIRED");
  }

  const secondCookie = await signIn(1);
  const ordinary = await snapshot(await request("/api/energy", undefined, secondCookie));
  assert.equal(ordinary.state.revision, 0);
  await denyRestrictedActions(secondCookie, ordinary.state.revision);

  function assertPublicSnapshot(view: EnergySnapshot) {
    assert.equal(view.template?.blocks?.length ?? 0, 0);
    assert.equal(view.finance, undefined);
    assert.deepEqual(view.state.edits ?? {}, {});
    assert.deepEqual(view.state.exhibits ?? [], []);
    assert.equal(view.state.financeValues, undefined);
    assert(!JSON.stringify(view).includes("UNAUTHORIZED_PROPOSAL_CHANGE"));
  }

  const ordinaryImport = await snapshot(await request("/api/energy/import", {
    revision: ordinary.state.revision,
    files: [attachment("普通用户调研.txt", Buffer.from("项目名称：普通用户调研办公楼\n总建筑面积：680 m²"))],
  }, secondCookie));
  assert.equal(ordinaryImport.state.values.projectName, "普通用户调研办公楼");
  assertPublicSnapshot(ordinaryImport);
  const ordinaryReadiness = await request("/api/energy/database/surveys/sources?readiness=1", undefined, secondCookie);
  assert.equal(ordinaryReadiness.status, 200);
  assert.equal(ordinaryReadiness.headers.get("cache-control"), "no-store");
  const { readiness } = await ordinaryReadiness.json() as { readiness: Awaited<ReturnType<EnergyWorkbench["surveyReadiness"]>> };
  assert.equal(readiness.revision, ordinaryImport.state.revision);
  assert.equal(readiness.outcomes.find(item => item.id === "report")?.status, "blocked");
  assert(readiness.fields.some(field => field.status === "missing"));
  assert(readiness.fields.every(field => ordinaryImport.surveyFields.some(visible => visible.id === field.id)));
  assert(!JSON.stringify(readiness).includes("数据库联调项目"));
  const mixed = await request("/api/energy/survey-save", {
    revision: ordinaryImport.state.revision, values: { projectName: "混合写入" },
    edits: { p96: "UNAUTHORIZED_PROPOSAL_CHANGE" }, financeValues: { financeIncome: "1" },
  }, secondCookie);
  await assertError(mixed, 403, "ENERGY_ADMIN_REQUIRED");
  const ordinarySurvey = await snapshot(await request("/api/energy/survey-save", {
    revision: ordinaryImport.state.revision, values: { ...ordinaryImport.state.values, buildingArea: "700" },
  }, secondCookie));
  assert.equal(ordinarySurvey.state.values.buildingArea, "700");
  assertPublicSnapshot(ordinarySurvey);
  const surveyCalculation = await request("/api/energy/survey-calculate", { values: { buildingArea: "700" } }, secondCookie);
  assert.equal(surveyCalculation.status, 200);
  assert.equal((await surveyCalculation.json()).finance, undefined);
  const surveyGraph = await request("/api/energy/library/graph", { formulaId: "baselineElectricity" }, secondCookie);
  assert.equal(surveyGraph.status, 200);
  assert.equal((await surveyGraph.json()).formula.id, "baselineElectricity");

  const pendingEdit = request("/api/energy/chat", {
    revision: persisted.state.revision, after, message: privilegedEditRequest, chatId: randomUUID(),
  });
  try {
    await Promise.race([privilegedEditStarted.pending, pendingEdit.then(response => {
      throw new Error(`The model should start before the request settles: ${response.status}`);
    }), delay(15_000, undefined, { ref: false }).then(() => {
      throw new Error("The permissions-check regression did not reach the model.");
    })]);
    firstAccountPermissions = ["roles.write", "settings.write"];
  } finally {
    releasePrivilegedEdit.open();
  }
  await assertError(await pendingEdit, 403, "ENERGY_ADMIN_REQUIRED");

  await denyRestrictedActions(cookie, persisted.state.revision);
  await assertError(await request("/api/energy/report-checklist"), 403, "ENERGY_ADMIN_REQUIRED");
  const afterRevocation = await snapshot(await request("/api/energy"));
  assertPublicSnapshot(afterRevocation);
  assert.equal(afterRevocation.state.values.projectName, persisted.state.values.projectName);
  firstAccountPermissions = administratorPermissions;
  assert.deepEqual((await adminSnapshot()).state, persisted.state);
  const templatePublication = await request("/api/energy/report-template", { revision: persisted.state.revision });
  assert.equal(templatePublication.status, 200, await templatePublication.clone().text());
  const publishedTemplate = await templatePublication.json();
  assert.ok(publishedTemplate.version);
  assert.ok(publishedTemplate.chapterCount >= 4);
  const checklist = await request("/api/energy/report-checklist");
  assert.equal(checklist.status, 200, await checklist.clone().text());
  assert.match(checklist.headers.get("content-disposition") ?? "", /report-checklist\.json/u);
  const criteria = await checklist.json() as ReturnType<typeof import("../energy/report-checklist.js").buildReportChecklist>;
  assert.ok(criteria.sections.some(section => section.number === "4.5"));
  assert.ok(criteria.tables.some(table => table.number === "表1-4" && table.required));
  assert.ok(criteria.fields.some(field => field.id === "projectName" && field.required));
  assert.deepEqual((await adminSnapshot()).state, persisted.state, "Publishing a template leaves the project draft unchanged");
  console.log("PASS administrator panels and writes enforce both roles, direct requests, and revocation; ordinary survey import and save remain available.");

  type EnergyTask = { id: string; title: string };
  const tasksRoute = "/api/energy/tasks";
  const firstTask = [{ id: "default", title: "原有任务" }];
  assert.deepEqual(await (await request(tasksRoute)).json(), { tasks: firstTask });
  const taskResponses = await Promise.all([request(tasksRoute, {}), request(tasksRoute, {})]);
  const [created, parallel] = await Promise.all(taskResponses.map(async response => {
    const body = await response.text();
    assert.equal(response.status, 200, body);
    return JSON.parse(body) as { taskId: string; tasks: EnergyTask[] };
  }));
  assert(created && parallel && created.taskId !== parallel.taskId);
  const catalog = await (await request(tasksRoute)).json() as { tasks: EnergyTask[] };
  assert.deepEqual(catalog.tasks.map(task => task.title), ["原有任务", "任务 1", "任务 2"]);
  assert.deepEqual(new Set(catalog.tasks.slice(1).map(task => task.id)), new Set([created.taskId, parallel.taskId]));
  const taskRoute = (action = "", params: Record<string, string> = {}) => `/api/energy${action ? `/${action}` : ""}?${new URLSearchParams({ task: created.taskId, ...params })}`;
  const clean = await adminSnapshot(created.taskId);
  assert.equal(clean.state.revision, 0);
  assert.deepEqual(clean.state.values, {});
  assert.deepEqual(clean.state.messages, []);
  assert.deepEqual(clean.state.exhibits, []);
  assert.equal((await request(taskRoute("image", { id: image.assetId }))).status, 404);
  assert.deepEqual(await (await request(taskRoute("library"))).json(), { items: [] });
  assert.deepEqual(await (await request(tasksRoute, undefined, secondCookie)).json(), { tasks: firstTask });
  assert.equal((await request(taskRoute(), undefined, secondCookie)).status, 404);
  assert.equal((await request("/api/energy?task=../default")).status, 400);
  assert.equal((await request("/api/energy/sync?task=../default")).status, 400);

  // The same heating service is priced with the original boiler and a heat pump
  // assisted boiler. The reference records do not substantiate electrical headroom or added O&M.
  const heatRoute = taskRoute("database/heat-source-comparison");
  const unconfiguredHeat = { revision: 0, enabled: false, input: null, result: null, savedAt: null };
  assert.deepEqual(await (await request(heatRoute)).json(), unconfiguredHeat);
  for (const asset of ["energy-heat-source.js", "energy-heat-source.css"]) {
    assert.equal((await request("/" + asset)).status, 200);
  }
  const heatInput = {
    basis: "阿图什学院《供热方案》温区及费用表。温区用代表温度、55%负荷率按原表反推，峰值取原表暖段和冷段设计负荷。热泵按5℃/55℃单点性能作情景复算。",
    bins: [[12.5, 326], [7.5, 652], [2.5, 761], [-2.5, 797], [-7.5, 544], [-12.5, 399], [-17.5, 127], [-22.5, 18]]
      .map(([temperatureC, hours]) => ({ temperatureC, hours, averageLoadKw: temperatureC >= 5 ? 3_300 : 7_920,
        peakLoadKw: temperatureC >= 5 ? 6_000 : 14_400 })),
    existing: { kind: "gas", boilerCapacityKw: 14_400, annualFixedCost: 0 },
    gas: { heatingValueMjPerM3: 35.6, efficiencyPct: 90, pricePerM3: 1.22 },
    electricity: { pricePerKwh: .4 },
    commonAuxKw: 420.75,
    boilerAuxKw: 27.5,
    hybrid: { switchTemperaturesC: [5, 10], heatPump: [{ temperatureC: 5, capacityKw: 6_134, cop: 3.02 }],
      investment: 5_287_302, fullBackupRequired: true },
    finance: { analysisYears: 10, discountRatePct: 3.5 },
  };
  const enabledHeat = await request(heatRoute, { revision: 0, enabled: true, input: heatInput });
  assert.equal(enabledHeat.status, 200, await enabledHeat.clone().text());
  const heatComparison = await enabledHeat.json() as {
    revision: number; enabled: boolean; result: ReturnType<typeof calculateHeatSourceComparison>;
  };
  assert.equal(heatComparison.enabled, true);
  assert.equal(heatComparison.result.draft, true);
  const existingHeat = heatComparison.result.scenarios.find(scenario => scenario.kind === "existing")!;
  const hybridHeat = heatComparison.result.scenarios.find(scenario => scenario.switchTemperatureC === 5)!;
  assert.equal(heatComparison.result.scenarios.length, 3);
  assert.ok(existingHeat.heatGj !== null && hybridHeat.heatGj !== null);
  assert.ok(Math.abs(existingHeat.heatGj - 87_061.392) < .001);
  assert.ok(Math.abs(hybridHeat.heatGj - existingHeat.heatGj) < .001);
  assert.ok(Math.abs((hybridHeat.annualEnergyCost ?? 0) - 3_939_159.49) < .02);
  assert.ok(Math.abs((hybridHeat.grossAnnualSaving ?? 0) - 25_695.44) < .02);
  assert.equal(hybridHeat.feasibility, "pending");
  assert.equal(hybridHeat.annualSaving, null);
  assert.equal(hybridHeat.npv, null);
  assert.equal(hybridHeat.carbonSavingTons, null);
  assert.equal((await request(heatRoute, { revision: 0, enabled: false })).status, 409);
  assert.equal((await request(heatRoute, { revision: heatComparison.revision, enabled: true, input: { ...heatInput, bins: [] } })).status, 422);
  assert.equal((await request(taskRoute("database/heat-source-comparison", { workspace: other }), {
    revision: heatComparison.revision, enabled: false,
  })).status, 409);
  assert.deepEqual(await (await request(heatRoute)).json(), heatComparison);
  for (const task of ["default", parallel.taskId]) {
    const otherHeatRoute = taskRoute("database/heat-source-comparison", { task });
    assert.deepEqual(await (await request(otherHeatRoute)).json(), unconfiguredHeat);
  }
  assert.equal((await request(heatRoute, undefined, secondCookie)).status, 404);
  assert.deepEqual((await adminSnapshot(created.taskId)).state, clean.state);
  const disabledHeat = await request(heatRoute, { revision: heatComparison.revision, enabled: false });
  assert.equal(disabledHeat.status, 200, await disabledHeat.clone().text());
  const disabledHeatState = await disabledHeat.json();
  assert.equal(disabledHeatState.enabled, false);
  const restoredHeat = await request(heatRoute, { revision: disabledHeatState.revision, enabled: true });
  assert.equal(restoredHeat.status, 200, await restoredHeat.clone().text());
  assert.deepEqual((await restoredHeat.json()).result, heatComparison.result);
  const heatStats = (await (await request(taskRoute("tool-metrics"))).json()).confirmedOperationHistory.items
    .find((row: { tool: string }) => row.tool === "heat-source-comparison");
  assert.deepEqual([heatStats.calls, heatStats.succeeded, heatStats.rejectedRequests, heatStats.outputValidationSamples], [2, 1, 1, 1]);
  console.log("PASS heat-source comparison HTTP: project opt-in, same-service Atushi economics, stale-write protection and task isolation.");

  const weatherRoute = taskRoute("database/weather", { task: parallel.taskId });
  assert.equal((await request("/energy-weather.js")).status, 200);
  await snapshot(await request(taskRoute("database/surveys/save", { task: parallel.taskId }), {
    revision: 0, values: { projectAddress: "河南省郑州市东风路6号", heatingPeriod: "2025-11-15 至 2025-11-15" },
  }));
  const weatherView = await (await request(weatherRoute)).json();
  assert.equal(weatherView.coverage, false);
  assert.deepEqual(weatherView.items, []);
  const { token: offerToken, locality, startDate, endDate } = weatherView.offer;
  assert.equal(locality, "河南省郑州市");
  assert.equal(startDate, "2025-11-15");
  await assertError(await request(weatherRoute, { offerToken: "0".repeat(64), decision: "download", startDate, endDate }),
    409, "ENERGY_WEATHER_REQUEST_CHANGED");
  assert.equal((await request(weatherRoute, { offerToken, decision: "decline", startDate, endDate })).status, 400);
  assert.equal((await request(weatherRoute, undefined, secondCookie)).status, 404);

  const weatherFile = path.join(energyWorkspaceFolder(accountHome(home, account.users[0]!.id), workspace), "database", "weather.json");
  const record = await new WeatherDatabase(weatherFile).save({ locality, startDate, endDate, timezone: weatherTimezone,
    latitude: 34.75, longitude: 113.65, label: "气温样本", sourceUrl: "https://example.com/weather", downloadedAt: "2026-01-01T00:00:00.000Z",
    daily: [{ date: startDate, meanTempC: 3 }],
    hourly: Array.from({ length: 24 }, (_, hour) => ({ time: `${startDate}T${String(hour).padStart(2, "0")}:00`, tempC: 3 })),
  });
  const repeatedApproval = await request(weatherRoute, { offerToken, decision: "download", startDate, endDate });
  assert.equal(repeatedApproval.status, 200, await repeatedApproval.clone().text());
  assert.equal((await repeatedApproval.json()).item.id, record.id);
  const localWeather = await (await request(weatherRoute)).json();
  assert.equal(localWeather.coverage, true);
  assert.equal(localWeather.offer, undefined);
  const temperatures = await (await request(taskRoute("database/weather", { task: parallel.taskId, id: record.id, date: startDate }))).json();
  assert.equal(temperatures.item.id, record.id);
  assert.equal(temperatures.daily[0].meanTempC, 3);
  assert.equal(temperatures.hourly.length, 24);
  console.log("PASS weather HTTP: local lookup, scoped approval and daily/hourly source preview.");

  const taskImportId = randomUUID();
  const newDraft = await snapshot(await request(taskRoute("import"), {
    revision: 0, importId: taskImportId, archiveToLibrary: true,
    files: [attachment("独立任务台账.txt", Buffer.from("项目名称：独立任务办公楼\n总建筑面积：680 m²"))],
  }));
  assert.equal(newDraft.state.values.projectName, "独立任务办公楼");
  const progressResponse = await request(taskRoute("import-progress", { id: taskImportId }));
  assert.equal(progressResponse.status, 200);
  assert.equal((await progressResponse.json() as { progress: EnergyImportProgress }).progress.phase, "completed");
  assert.equal(await readImportProgress(taskImportId), null);
  const taskArchive = await (await request(taskRoute("library"))).json() as { items: { name: string }[] };
  assert(taskArchive.items.some(item => item.name === "独立任务台账.txt"));
  assert.deepEqual(await (await request("/api/energy/library")).json(), { items: [] });
  assert.deepEqual((await adminSnapshot("default")).state, persisted.state);

  const taskResource = tasksRoute + "/" + created.taskId;
  const decoratedTask = await snapshot(await request(taskRoute("media"), {
    revision: newDraft.state.revision, after, files: [attachment("独立任务现场.jpg", jpg)],
  }));
  const taskImage = decoratedTask.state.exhibits.find(item => item.kind === "image");
  assert(taskImage);
  assert.equal((await request(taskRoute("image", { id: taskImage.assetId }))).status, 200);
  const taskFolder = await proposalDirectory(workspace, created.taskId);
  const taskFiles = await readdir(taskFolder);
  for (const item of ["office.json", "images", "project-library", "survey-staging"]) assert(taskFiles.includes(item));

  assert.equal((await request(taskResource, { title: " " }, undefined, "PATCH")).status, 400);
  assert.equal((await request(taskResource, { title: "跨账户尝试" }, secondCookie, "PATCH")).status, 404);
  assert.equal((await request(taskResource, undefined, secondCookie, "DELETE")).status, 404);
  const renamed = await request(taskResource, { title: "  第一办公楼节能改造  " }, undefined, "PATCH");
  assert.equal(renamed.status, 200);
  const renamedCatalog = await renamed.json() as { tasks: EnergyTask[] };
  assert.equal(renamedCatalog.tasks.find(task => task.id === created.taskId)?.title, "第一办公楼节能改造");
  assert.deepEqual(await (await request(tasksRoute)).json(), renamedCatalog);
  assert.deepEqual((await adminSnapshot(created.taskId)).state, decoratedTask.state);

  const clearRoute = taskRoute("survey-clear");
  assert.equal((await request(clearRoute, { revision: decoratedTask.state.revision - 1 })).status, 409);
  const clearedPublic = await snapshot(await request(clearRoute, { revision: decoratedTask.state.revision }));
  assertPublicSnapshot(clearedPublic);
  const clearedTask = await adminSnapshot(created.taskId);
  assert.deepEqual(clearedTask.state.values, {});
  assert.deepEqual(clearedTask.state.exhibits, decoratedTask.state.exhibits);
  assert.deepEqual(clearedTask.state.sources, decoratedTask.state.sources);
  assert.deepEqual((await adminSnapshot(created.taskId)).state, clearedTask.state);

  const deleted = await request(taskResource, undefined, undefined, "DELETE");
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { tasks: renamedCatalog.tasks.filter(task => task.id !== created.taskId) });
  assert.equal((await request(taskRoute())).status, 404);
  assert.equal((await request(taskRoute("save"), { revision: decoratedTask.state.revision })).status, 404);
  await assert.rejects(readdir(taskFolder), { code: "ENOENT" });
  assert.equal((await request("/api/energy/image?id=" + image.assetId)).status, 200);
  assert.deepEqual((await adminSnapshot("default")).state, persisted.state);

  const defaultResource = tasksRoute + "/default";
  const renamedDefault = await request(defaultResource, { title: "既有办公楼改造" }, undefined, "PATCH");
  assert.equal(renamedDefault.status, 200);
  assert.deepEqual(await (await request(tasksRoute)).json(), await renamedDefault.json());
  assert.deepEqual((await adminSnapshot()).state, persisted.state);
  assert.equal((await request(defaultResource, undefined, undefined, "DELETE")).status, 200);
  const defaultFolder = await proposalDirectory(workspace);
  await assert.rejects(readFile(path.join(defaultFolder, "office.json")), { code: "ENOENT" });
  await assert.rejects(readdir(path.join(defaultFolder, "images")), { code: "ENOENT" });
  assert.equal((await request("/api/energy?task=default")).status, 404);
  assert.equal((await request("/api/energy?task=" + parallel.taskId)).status, 200);
  const emptied = await request(tasksRoute + "/" + parallel.taskId, undefined, undefined, "DELETE");
  assert.equal(emptied.status, 200);
  assert.deepEqual(await emptied.json(), { tasks: [] });
  assert.deepEqual(await (await request(tasksRoute)).json(), { tasks: [] });
  assert.equal((await request("/api/energy")).status, 404);
  const recreated = await (await request(tasksRoute, {})).json() as { taskId: string; tasks: EnergyTask[] };
  assert.deepEqual(recreated.tasks.map(task => task.id), [recreated.taskId]);
  assert.equal((await snapshot(await request("/api/energy?task=" + recreated.taskId))).state.revision, 0);
  assert.deepEqual(await (await request(tasksRoute, undefined, secondCookie)).json(), { tasks: firstTask });

  const { taskId: semanticTask } = await (await request("/api/energy/tasks", {})).json() as { taskId: string };
  const semanticChatRoute = taskRoute("chat", { task: semanticTask });
  const semanticStart = await snapshot(await request(semanticChatRoute, { revision: 0, model: "fixture", message: semanticMeasurement }));
  assert.equal(semanticStart.transformerEfficiency?.status, "choose");
  assert.equal(semanticStart.transformerEfficiency.inputs.transformerCapacity, "800");
  assert.equal(semanticStart.transformerEfficiency.result, undefined);
  await assertError(await request(semanticChatRoute, { revision: semanticStart.state.revision, model: "fixture", message: semanticChoices }),
    400, "ENERGY_TOOL_CLARIFICATION");
  const beforeClarification = await adminSnapshot(semanticTask);
  assert.equal(beforeClarification.state.revision, semanticStart.state.revision);
  const { sessionId: semanticSession } = await (await request(taskRoute("agent", { task: semanticTask }), { model: "fixture" })).json() as { sessionId: string };
  const semanticSessionRoute = `/api/sessions/${semanticSession}`;
  assert.equal((await request(`${semanticSessionRoute}/messages`, { text: semanticChoices })).status, 202);
  let clarification: { id: string; kind: string; request: { questions: { question: string; options: { label: string }[] }[] } } | undefined;
  for (let attempt = 0; attempt < 80 && !clarification; attempt++) {
    clarification = (await (await request(semanticSessionRoute)).json()).pending ?? undefined;
    if (!clarification) await delay(50);
  }
  assert.equal(clarification?.kind, "question");
  const question = clarification.request.questions[0]!;
  assert.equal(question.options.length, 3);
  const answered = await request(`${semanticSessionRoute}/respond`, { id: clarification.id, answers: { [question.question]: "暂不开卡" } });
  assert.equal(answered.status, 200);
  let routingBusy = true;
  for (let attempt = 0; attempt < 80 && routingBusy; attempt++) {
    routingBusy = (await (await request(semanticSessionRoute)).json()).busy;
    if (routingBusy) await delay(50);
  }
  assert.equal(routingBusy, false);
  assert.equal((await adminSnapshot(semanticTask)).state.revision, semanticStart.state.revision);
  assert.equal((await request(`${tasksRoute}/${semanticTask}`, undefined, undefined, "DELETE")).status, 200);
  console.log("PASS semantic routing HTTP: paraphrase opens a review-only card and low-confidence choices ask before changing project state.");

  assert.equal((await request("/api/workspaces/select", { path: importWorkspace })).status, 200);
  assert.equal((await request(taskRoute())).status, 404);
  const importId = randomUUID();
  assert.equal((await request(importProgressRoute(importId), undefined, "")).status, 401);
  assert.equal(await readImportProgress(importId), null);
  const beforeImport = (await adminSnapshot()).state;
  const firstFilename = "模型抽取调研.txt";
  const secondFilename = "原始账单参数.txt";
  const importing = request("/api/energy/import", { revision: beforeImport.revision, importId, files: [
    attachment(firstFilename, Buffer.from(firstImportEvidence)), attachment(secondFilename, Buffer.from(secondImportEvidence)),
  ] });
  try {
    const first = await waitForImportModel(importId, 1, "first");
    assert.equal(first.fileName, firstFilename);
    assert.equal(first.totalFiles, 2);
    assert.equal(first.completedFiles, 0);
    assert.equal(first.filled, 0);
    assert.match(first.model ?? "", /fixture/);
    assert.equal(first.modelLocal, true);
    assert.equal(first.modelTimeoutMs, 600_000);
    assert.equal(first.chunksTotal, 1);
    assert(Number.isFinite(Date.parse(first.startedAt)) && Number.isFinite(Date.parse(first.updatedAt)));
    assert.equal(await readImportProgress(randomUUID()), null);
    const busyRemoval = await request("/api/energy/tasks/default", undefined, undefined, "DELETE");
    assert.equal(busyRemoval.status, 409);
    assert.deepEqual(await (await request(tasksRoute)).json(), { tasks: firstTask });
    const duplicate = await request("/api/energy/import", { revision: beforeImport.revision, importId,
      files: [attachment("重复提交.txt", Buffer.from("项目名称：重复提交"))],
    });
    assert.equal(duplicate.status, 409, await duplicate.text());
    assert.equal((await readImportProgress(importId))?.fileName, firstFilename);
    assert.equal((await request("/api/workspaces/select", { path: importWorkspace }, secondCookie)).status, 200);
    assert.equal(await readImportProgress(importId, secondCookie), null);
    assert.doesNotMatch(JSON.stringify(first), /PROGRESS_IMPORT_FIRST|星河办公楼|fixture-key/u);
    assert.deepEqual((await adminSnapshot()).state, beforeImport);

    firstModel.open();
    const second = await waitForImportModel(importId, 2, "second");
    assert.equal(second.fileName, secondFilename);
    assert.equal(second.totalFiles, 2);
    assert.equal(second.completedFiles, 1);
    assert.equal(second.filled, 1);
    assert.equal(second.chunksTotal, 1);
    assert.deepEqual((await adminSnapshot()).state, beforeImport);
    secondModel.open();

    const imported = await snapshot(await importing);
    assert.deepEqual(importCalls, ["first", "second"]);
    assert.equal(imported.state.values.projectName, "星河办公楼");
    assert.equal(imported.state.values.buildingArea, "1200");
    assert.equal(imported.state.sources.length, 2);
    assert(imported.state.sources.every(source => source.status === "processed"));
    assert.match(imported.state.sources[1]!.detail ?? "", /模型.*(?:提取|抽取)|(?:提取|抽取).*模型/u);
    const done = await readImportProgress(importId);
    assert.equal(done?.phase, "completed");
    assert.equal(done.completedFiles, 2);
    assert.equal(done.filled, 2);
    assert.doesNotMatch(JSON.stringify(done), /PROGRESS_IMPORT|星河办公楼|fixture-key/u);
  } finally {
    firstModel.open();
    secondModel.open();
    await importing.catch(() => undefined);
  }

  state = await adminSnapshot();
  const structuredSurveyId = randomUUID();
  await mutate("import", { importId: structuredSurveyId, files: [attachment("调研回传样例.docx", completedSurveyDoc())] });
  assert.deepEqual(importCalls, ["first", "second"]);
  assert.equal(state.state.values.projectAddress, "北门 / 东侧入口");
  assert.equal(state.state.values.rainEffectiveReuseM3, "250");
  assert.equal(state.state.values.rainReplaceableDemandM3, "270");
  assert.equal(state.calculations.rainSavedWater?.value, 300);
  assert.equal(state.state.values.waterCompany, undefined);
  assert.equal(state.state.values.occupants, undefined);
  assert.equal(state.state.values.baselineElectricity, undefined);
  assert.equal(state.state.values.electricityKwh, undefined);
  assert.match(state.state.sources.at(-1)?.detail ?? "", /跳过 3 条/);
  const importedArea = state.state.conflicts.find(conflict => conflict.field === "buildingArea");
  assert(importedArea?.options.some(option => option.value === "1250" && /建筑图纸第 2 页/.test(option.source)));
  const structuredProgress = await readImportProgress(structuredSurveyId);
  assert.equal(structuredProgress?.phase, "completed");
  assert.equal(structuredProgress.filled, 5);

  assert.equal((await request("/api/workspaces/select", { path: other })).status, 200);
  assert.equal((await adminSnapshot()).state.revision, 0);

  const draftFolder = await proposalDirectory(other);
  await mkdir(draftFolder, { recursive: true });
  const draftFile = path.join(draftFolder, "office.json");
  const legacyHeading = "heading-6cbba74c-cea7-4c5b-beb7-a8cb78aec121";
  await writeFile(draftFile, JSON.stringify({
    state: {
      revision: 12, values: { projectName: "既有方案", lamp4Name: "原普通吸顶灯", acType: "集中空调", "p279-f0": "16", "t4-r2-c3-p0-f0": "照明回路实测",
        historyElectricity1: "10.5", historyWater2: "0.86", historySalaryWan1: "3.54", solarInvestment: "36.36" },
      financeValues: { financeEngineering: "36.36", financePayroll: "4.94" },
      edits: { p98: "原建筑与设备段落", "t7-r3-c0-p0": "原运维小计说明", "t12-r4-c0-p0": "原吸顶灯备注" },
      outline: { added: [{ id: legacyHeading, after: "p98", title: "原增补标题", level: 3 }], removed: ["p112"] },
      exhibits: [{ id: "legacy-table", kind: "table", after: "t14-r8-c2-p0", title: "原投资附表", columns: ["项目", "金额"], rows: [["估算", "10"]] }],
      conflicts: [{ id: "legacy-conflict", field: "p279-f0", label: "一般故障", options: [{ value: "16", source: "调研资料" }] }],
      messages: [], sources: [], savedAt: "2025-01-02T00:00:00.000Z",
    },
    evidence: {}, provenance: { "p279-f0": "调研资料" },
  }));
  const migrated = (await adminSnapshot()).state;
  assert.equal(migrated.revision, 13);
  assert.equal((await request("/api/energy/save", { revision: 12, values: { solarInvestment: "36.36" } })).status, 409);
  assert.equal(migrated.values.lamp4Name, "原普通吸顶灯");
  assert.equal(migrated.values.coolingType, "集中空调");
  assert.equal(migrated.values.normalFaultResponseHours, "16");
  assert.equal(migrated.values.electricitySplitSource2, "照明回路实测");
  assert.equal(migrated.values.historyElectricityKwh1, "105000");
  assert.equal(migrated.values.historyWaterM32, "8600");
  assert.equal(migrated.values.historySalary1, "35400");
  assert.equal(migrated.values.solarInvestment, "363600");
  assert.deepEqual(migrated.financeValues, { financeEngineering: "363600", financePayroll: "49400" });
  assert.deepEqual(migrated.edits, { p99: "原建筑与设备段落", "t12-r5-c0-p0": "原吸顶灯备注" });
  assert.deepEqual(migrated.outline, { added: [{ id: legacyHeading, after: "p99", title: "原增补标题", level: 3 }], removed: ["p116"] });
  assert.equal(migrated.exhibits[0]!.after, "t14-r9-c2-p0");
  assert.equal(migrated.conflicts[0]!.field, "normalFaultResponseHours");
  const saved = await snapshot(await request("/api/energy/save", {
    revision: migrated.revision, values: migrated.values, edits: migrated.edits, outline: migrated.outline, confirm: true,
  }));
  assert.deepEqual(saved.state.edits, migrated.edits);
  assert.deepEqual((await adminSnapshot()).state.outline, migrated.outline);
  const stored = JSON.parse(await readFile(draftFile, "utf8"));
  assert.equal(stored.templateVersion, OFFICE_DRAFT_TEMPLATE_VERSION);
  assert.equal(stored.retiredTemplateData.edits["t7-r3-c0-p0"], "原运维小计说明");
  assert.equal(stored.provenance.normalFaultResponseHours, "调研资料");
  assert.equal((await request("/api/workspaces/select", { path: reportWorkspace })).status, 200);
  state = await adminSnapshot();
  const reportBill = Buffer.from(`基准年：2025年\n基准年用电量：156000 kWh\n年用水量：10000 m³\n雨水回收目标节水率：3%\n${reportEvidenceNote}\n${reportRawMarker}`);
  await mutate("import", { files: [attachment("办公楼整稿调研.docx", surveyDoc()), attachment("基准年账单.txt", reportBill)] });
  assert.equal(state.state.values.projectName, "办公楼验证方案");
  assert.equal(state.calculations.baselineElectricity?.value, 156000);
  const reportFolder = await proposalDirectory(reportWorkspace);
  const reportDraft = path.join(reportFolder, "office.json");
  const reportStaging = path.join(reportFolder, "survey-staging");
  const reportBillId = createHash("sha256").update(reportBill).digest("hex");
  const persistedWithSurvey = await readFile(reportDraft, "utf8");
  assert(!persistedWithSurvey.includes(reportRawMarker));
  const initialReport = JSON.parse(persistedWithSurvey) as StoredEnergy;
  assert.deepEqual(initialReport.evidence, {});
  assert.deepEqual(Object.keys(initialReport.surveyBatches ?? {}).sort(), state.state.sources.map(source => source.id).sort());
  const reportBatch = path.join(reportStaging, initialReport.surveyBatches![reportBillId]!);
  const billRaw = path.join(reportBatch, `${reportBillId}.txt`);
  const billJson = path.join(reportBatch, `${reportBillId}.json`);
  assert.equal(await readFile(billRaw, "utf8"), reportBill.toString("utf8"));
  const billExtracted = JSON.parse(await readFile(billJson, "utf8"));
  assert(billExtracted.notes.includes(reportEvidenceNote));
  assert.deepEqual(billExtracted.facts.find(({ field }: { field: string }) => field === "electricityKwh"), {
    field: "electricityKwh", value: "156000",
    evidence: { grade: "direct_quote", quote: "基准年用电量：156000 kWh", locator: "第 2 行" },
  });
  const neighborBatch = await mkdtemp(path.join(reportStaging, "survey-"));
  const neighborEvidence = path.join(neighborBatch, "unrelated.txt");
  await writeFile(neighborEvidence, "Independent survey fixture");
  const unrelatedStaging = path.join(await proposalDirectory(importWorkspace), "survey-staging");
  const unrelatedBatches = await readdir(unrelatedStaging);
  assert(unrelatedBatches.length > 0);
  await mutate("media", { after: "p96", files: [attachment("调研照片.jpg", jpg)] });
  await mutate("save", { values: {
    ...state.state.values, contractYears: "10", serviceStaff: "2", serviceStaffCost: "84520.25",
    historyYear1: "2023", historyYear2: "2024", historyYear3: "2025",
    historyElectricityCost1: "102147.82", historyElectricityCost2: "96520.22", historyElectricityCost3: "93028.11",
    historyWaterCost1: "12375", historyWaterCost2: "7920", historyWaterCost3: "22137",
    historySalary1: "49400", historySalary2: "49400", historySalary3: "49400",
    historyRepair2: "78361", historyRepair3: "29795",
  } });
  assert.equal(state.calculations.serviceAnnualStaffCost?.value, 49400);
  assert.equal(state.calculations.serviceFee?.value, 214878);
  const surveyed = state.state;

  rejectReportProvider = true;
  const invalidReportId = randomUUID();
  const invalidDraft = await request("/api/energy/chat", { revision: surveyed.revision, message: reportCommand, chatId: invalidReportId });
  assert.equal(invalidDraft.status, 400, await invalidDraft.text());
  assert.equal((await readChatProgress(invalidReportId))?.phase, "failed");
  assert(generatedChapters.includes("p92") && generatedChapters.includes("p166"));
  assert.deepEqual((await adminSnapshot()).state, surveyed);
  assert.equal(await readFile(billRaw, "utf8"), reportBill.toString("utf8"));
  assert.deepEqual(JSON.parse(await readFile(billJson, "utf8")), billExtracted);

  rejectReportProvider = false;
  generatedChapters.length = 0;
  trackReportProgress = true;
  const reportId = randomUUID();
  assert.equal((await request(chatProgressRoute(reportId), undefined, "")).status, 401);
  assert.equal(await readChatProgress(reportId), null);
  const reporting = request("/api/energy/chat", { revision: surveyed.revision, message: reportCommand, chatId: reportId });
  try {
    const opening = await waitForChatProgress(reportId, progress => progress.phase === "model"
      && generatedChapters.includes("p166") && generatedChapters.includes("p182"));
    assert.equal(opening.mode, "report");
    assert.equal(opening.totalChapters, 4);
    assert((opening.completedChapters ?? Infinity) <= 2);
    assert(opening.activeChapters?.some(chapter => /合作模式|p166/u.test(chapter)));
    assert(Number.isFinite(Date.parse(opening.startedAt)) && Number.isFinite(Date.parse(opening.updatedAt)));
    assert(!opening.retryingChapters?.length);
    assert.equal(await readChatProgress(randomUUID()), null);
    assert.equal((await request("/api/workspaces/select", { path: reportWorkspace }, secondCookie)).status, 200);
    assert.equal(await readChatProgress(reportId, secondCookie), null);
    assert.doesNotMatch(JSON.stringify(opening), /49400|21\.4878|987654|RAW_SURVEY|fixture-key/u);
    assert.deepEqual((await adminSnapshot()).state, surveyed);

    firstReportBatch.open();
    const retrying = await waitForChatProgress(reportId, progress => progress.phase === "model" && retriedContractChapter);
    assert(retrying.retryingChapters?.some(chapter => /合作模式|p166/u.test(chapter)));
    assert.doesNotMatch(JSON.stringify(retrying), /49400|21\.4878|987654|RAW_SURVEY|fixture-key/u);
    reportRetry.open();

    const later = await waitForChatProgress(reportId, progress => progress.phase === "model"
      && progress.completedChapters === 3 && !progress.retryingChapters?.length);
    assert(later.completedChapters! >= 2 && later.completedChapters! < 4);
    assert(!later.retryingChapters?.some(chapter => /合作模式|p166/u.test(chapter)));
    lastReportBatch.open();
    state = await snapshot(await reporting);
    const done = await readChatProgress(reportId);
    assert.equal(done?.phase, "completed");
    assert.equal(done.completedChapters, 4);
    assert(!done.activeChapters?.length && !done.retryingChapters?.length);
    assert.doesNotMatch(JSON.stringify(done), /49400|21\.4878|987654|RAW_SURVEY|fixture-key/u);
  } finally {
    firstReportBatch.open();
    reportRetry.open();
    lastReportBatch.open();
    await reporting.catch(() => undefined);
    trackReportProgress = false;
  }
  assert.deepEqual([...new Set(generatedChapters)].sort(), [...chapters.keys()].sort());
  for (const paragraph of chapters.values()) {
    const edit = state.state.edits[paragraph];
    assert.match(Array.isArray(edit) ? String(edit[0]) : edit ?? "", /^根据已上传资料复核。/u,
      `Expected model paragraph ${paragraph}. Last report message: ${state.state.messages.at(-1)?.text ?? "(none)"}`);
  }
  const generationEdit = state.state.edits.p117;
  assert(Array.isArray(generationEdit) && generationEdit.some(part => typeof part !== "string" && part.field === "baselineElectricity"));
  const contractEdit = state.state.edits.p170;
  assert(typeof contractEdit === "string");
  assert(!contractEdit.normalize("NFKC").includes(unlinkedContractAmounts.normalize("NFKC")));
  const contractFeeEdit = state.state.edits.p175;
  assert(Array.isArray(contractFeeEdit));
  for (const field of ["serviceWaterElectricityAverage", "serviceAnnualStaffCost", "serviceStaff", "repairAverage"]) {
    assert(contractFeeEdit.some(part => typeof part !== "string" && part.field === field));
  }
  assert.equal(state.state.edits.p169, undefined);
  assert(!JSON.stringify(state.state.edits).includes(unsupportedReportAmount));
  assert.match(state.state.messages.at(-1)?.text ?? "", /待核|复核|核验/u);
  assert.deepEqual(state.state.exhibits, surveyed.exhibits);
  assert.deepEqual(state.state.sources, surveyed.sources);
  assert.deepEqual(state.state.values, surveyed.values);
  assert.deepEqual(await readdir(reportStaging), [path.basename(neighborBatch)]);
  assert.equal(await readFile(neighborEvidence, "utf8"), "Independent survey fixture");
  assert.deepEqual(await readdir(unrelatedStaging), unrelatedBatches);
  assert.deepEqual((JSON.parse(await readFile(reportDraft, "utf8")) as StoredEnergy).surveyBatches, {});
  const sourceRecords = await (await request("/api/energy/database/surveys/sources")).json() as
    Awaited<ReturnType<EnergyWorkbench["databaseSurveySources"]>>;
  assert.equal(sourceRecords.items.find(item => item.id === reportBillId)?.facts
    .find(fact => fact.field === "electricityKwh")?.value, "156000");
  const ownArchive = await (await request("/api/energy/database/projects")).json() as
    Awaited<ReturnType<EnergyWorkbench["databaseProjects"]>>;
  const protectedReport = ownArchive.items.find(item => item.mimeType.includes("wordprocessingml") &&
    item.name.includes("办公楼验证方案"));
  assert(protectedReport, "The chapter-generation route archives its Word report in the project database");
  const protectedAsset = `/api/energy/database/projects/asset?id=${protectedReport.id}&kind=original`;
  assert.equal((await request(protectedAsset)).status, 200);
  assert.equal((await request(protectedAsset, undefined, secondCookie)).status, 404);
  await mutate("save", { confirm: true });
  const savedReport = state.state;
  assert(savedReport.savedAt);

  const queryId = randomUUID();
  await mutate("chat", { message: readOnlyQuestion, after: "p217", chatId: queryId, values: { ...state.state.values, electricityKwh: "158000" } });
  const queryProgress = await readChatProgress(queryId);
  assert(queryProgress?.mode === "query");
  assert.equal(queryProgress.phase, "completed");
  assert.equal(queryProgress.totalChapters, undefined);
  assert.match(state.state.messages.at(-1)?.text ?? "", /实测雨水回用量/u);
  assert.deepEqual(state.state.edits, savedReport.edits);
  assert.deepEqual(state.state.values, savedReport.values);
  assert.equal(state.state.savedAt, savedReport.savedAt);

  for (const invalid of ["outside-section", "removed-formula"] as const) {
    invalidScopedEdit = invalid;
    const onlyRain = await request("/api/energy/chat", { revision: state.state.revision, message: scopedRequest, after: "p262" });
    assert.equal(onlyRain.status, 400, await onlyRain.text());
    assert.deepEqual((await adminSnapshot()).state.edits, savedReport.edits);
  }
  invalidScopedEdit = undefined;
  await mutate("chat", { message: scopedRequest, after: "p262" });
  assert.deepEqual(Object.keys(state.state.edits).filter(id => id !== "p217"), Object.keys(savedReport.edits));
  assert.equal(state.state.edits.p262, savedReport.edits.p262);
  const scopedEdit = state.state.edits.p217;
  assert(Array.isArray(scopedEdit) && scopedEdit.some(part => typeof part !== "string" && part.field === "rainSavedWater"));
  assert.match(String(scopedEdit[0]), /^先复核集水条件。/u);

  await mutate("save", { confirm: true, values: { ...state.state.values, electricityKwh: "160000" } });
  assert.equal(state.calculations.baselineElectricity?.value, 160000);
  assert.deepEqual(state.state.edits.p117, generationEdit);
  const updatedReport = await request("/api/energy/export?format=docx");
  assert.equal(updatedReport.status, 200);
  const mergedDocx = unzipSync(new Uint8Array(await updatedReport.arrayBuffer()));
  const mergedDocument = parseEnergyXml(Buffer.from(mergedDocx["word/document.xml"]!).toString());
  const mergedText = Array.from(mergedDocument.getElementsByTagNameNS(WORD_NS, "p"), paragraph =>
    Array.from(paragraph.getElementsByTagNameNS(WORD_NS, "t"), run => run.textContent).join("")).join("\n");
  assert.match(mergedText, /根据已上传资料复核。2025年用电量160000kWh/u);
  assert.match(mergedText, /先复核集水条件。/u);
  assert.match(mergedText, /年度托管费按21\.4878\s*万元/u);
  const renderedContract = mergedText.split("\n").find(line => line.startsWith("托管费按双方确认的数据核算。")) ?? "";
  assert.match(renderedContract, /49,?400(?:\.00)?\s*元\/年计列，对应\s*2\s*人.*54,?078(?:\.00)?\s*元\/年计列/u);
  assert(!mergedText.normalize("NFKC").replaceAll(",", "").includes(unsupportedReportAmount));
  assert.doesNotMatch(mergedText, /\{\{field:/u);

  const libraryOriginal = Buffer.from("表3-8 雨水计量核对\n年有效雨水回用量：30 m³\n雨水回用资料由供排水台账核实。");
  const archived = await request("/api/energy/library/add", { files: [attachment("计量核对.txt", libraryOriginal)] });
  assert.equal(archived.status, 200);
  const { items: libraryItems, errors: libraryErrors } = await archived.json() as { items: { id: string; name: string }[]; errors: unknown[] };
  assert.deepEqual(libraryErrors, []);
  const libraryItem = libraryItems.find(item => item.name === "计量核对.txt");
  assert(libraryItem);
  const foundInLibrary = await request(`/api/energy/library/search?${new URLSearchParams({ q: "雨水计量" })}`);
  assert.equal(foundInLibrary.status, 200);
  assert.match(await foundInLibrary.text(), /表3-8/u);
  const original = await request(`/api/energy/library/asset?${new URLSearchParams({ id: libraryItem.id, kind: "original" })}`);
  assert.equal(original.status, 200);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), libraryOriginal);
  const graph = await request("/api/energy/library/graph?surface=proposal", { formulaId: "rainSavedWater" });
  assert.equal(graph.status, 200);
  const rainParameters = (await graph.json() as { parameters: { id: string }[] }).parameters.map(({ id }) => id);
  assert(rainParameters.includes("waterTargetPct"));
  assert(rainParameters.includes("waterM3"));
  assert(!rainParameters.includes("rainEffectiveReuseM3"));
  assert(!rainParameters.includes("rainReplaceableDemandM3"));
  const toggle = await request("/api/energy/library/toggle", { id: libraryItem.id, enabled: false });
  assert.equal(toggle.status, 200);
  assert.match(await toggle.text(), /"enabled":false/u);
  const disabledInLibrary = await request(`/api/energy/library/search?${new URLSearchParams({ q: "雨水计量" })}`);
  assert.match(await disabledInLibrary.text(), /"enabled":false/u);
  assert.equal((await request("/api/energy/library/delete", { id: libraryItem.id })).status, 200);
  assert.equal((await request(`/api/energy/library/asset?${new URLSearchParams({ id: libraryItem.id, kind: "original" })}`)).status, 404);

  const timeoutWorkbench = new EnergyWorkbench(path.join(directory, "timeout-account"), importWorkspace, path.join(root, "web"));
  const mainSignal = new AbortController().signal;
  let timedModelCalls = 0;
  let timedModelSignal: AbortSignal | undefined;
  const timedImport = await timeoutWorkbench.mutate("import", {
    revision: 0,
    importId: randomUUID(),
    files: [attachment("项目调研.txt", Buffer.from("项目名称：超时保留验证")), attachment("补充台账.txt", Buffer.from("总建筑面积：1375 m²"))],
  }, {
    signal: mainSignal,
    assertCurrent: async () => {},
    importModel: {
      label: "测试本地模型", local: true, timeoutMs: 80,
      ask: signal => async () => {
        timedModelCalls++;
        timedModelSignal = signal;
        await delay(1000, undefined, { signal });
        throw new Error("Expected the model time limit to abort this request");
      },
    },
  });
  assert(timedModelCalls > 0);
  assert.equal(timedModelSignal?.aborted, true);
  assert.equal(mainSignal.aborted, false);
  assert.equal(timedImport.state.values.projectName, "超时保留验证");
  assert.equal(timedImport.state.values.buildingArea, "1375");
  assert.equal(timedImport.state.sources.length, 2);
  assert.match(timedImport.state.sources[0]!.detail ?? "", /超时/u);
  assert.deepEqual((await timeoutWorkbench.view()).state.values, timedImport.state.values);

  assert.equal((await request("/api/workspaces/select", { path: buildingWorkspace })).status, 200);
  const typeResponse = await request("/api/energy/building-types");
  assert.equal(typeResponse.status, 200);
  const { items: types } = await typeResponse.json() as { items: { id: string; label: string; entryLabel: string }[] };
  for (const id of ["office", "education", "healthcare", "industrial"]) assert(types.some(type => type.id === id && !!type.entryLabel));
  await assertError(await request("/api/energy/tasks", { buildingType: "unregistered" }), 422, "ENERGY_TASK_BUILDING_TYPE");
  for (const sample of [
    { alias: "学校", id: "education", field: "schoolStudentCount", value: "852", rendered: /在校学生人数.*852.*人/u },
    { alias: "医院", id: "healthcare", field: "healthcareBedCount", value: "326", rendered: /实际开放床位数.*326.*张/u },
    { alias: "工业", id: "industrial", field: "industrialAnnualOutputYuan", value: "5500000", rendered: /同边界年度工业产值.*5,?500,?000.*元/u },
  ] as const) {
    const created = await request("/api/energy/tasks", { buildingType: sample.alias });
    assert.equal(created.status, 200);
    const { taskId, tasks } = await created.json() as { taskId: string; tasks: { id: string; buildingType?: string }[] };
    assert.equal(tasks.find(task => task.id === taskId)?.buildingType, sample.id);
    const blank = await snapshot(await request(`/api/energy?task=${taskId}`));
    assert.equal(blank.state.values.facilityUse, undefined, "A declared pack cannot become verified survey evidence");
    const label = types.find(type => type.id === sample.id)!.label;
    const taskSurvey = await snapshot(await request(`/api/energy/survey-save?task=${taskId}`, {
      revision: blank.state.revision, values: { projectName: `${label}回归项目`, [sample.field]: sample.value },
    }));
    assert.equal(taskSurvey.state.values[sample.field], sample.value);
    assert.equal(taskSurvey.state.values.facilityUse, undefined);
    const { sessionId } = await databaseJson<{ sessionId: string }>("agent", { model: "fixture" }, { task: taskId });
    const inspected = JSON.parse(await modelCallsProjectTool(sessionId, `查看${label}任务报告口径`, "EnergyReportCompose", { operation: "inspect" }));
    assert.equal(inspected.declaredBuildingType, sample.id);
    assert.equal(inspected.effectiveBuildingType, sample.id);
    const draft = JSON.parse(await modelCallsProjectTool(sessionId, `生成${label}任务报告草稿`, "EnergyReportCompose", {
      operation: "compose", mode: "draft", formats: ["docx"],
    })) as { status: string; taskId: string; artifacts: { downloadUrl: string }[] };
    assert.equal(draft.status, "completed");
    assert.equal(draft.taskId, taskId);
    const download = await request(draft.artifacts[0]!.downloadUrl);
    assert.equal(download.status, 200);
    const reportParts = unzipSync(new Uint8Array(await download.arrayBuffer()));
    const doc = parseEnergyXml(strFromU8(reportParts["word/document.xml"]!));
    const reportText = Array.from(doc.getElementsByTagNameNS(WORD_NS, "p"), paragraph =>
      Array.from(paragraph.getElementsByTagNameNS(WORD_NS, "t"), run => run.textContent).join("")).join("\n");
    assert.match(reportText, sample.rendered);
    if (sample.id === "education") {
      const edited = await snapshot(await request(`/api/energy/survey-save?task=${taskId}`, {
        revision: taskSurvey.state.revision, values: { ...taskSurvey.state.values, facilityUse: "医院" },
      }));
      assert.equal(edited.state.values.facilityUse, "医院");
      const preflight = JSON.parse(await modelCallsProjectTool(sessionId, "预检当前教育建筑报告的实际用途", "EnergyReportCompose", {
        operation: "preflight",
      })) as { missing: { code: string; itemId: string }[] };
      assert(preflight.missing.some(item => item.code === "BUILDING_TYPE_CONFLICT" && item.itemId === "facilityUse"));
    }
  }
  console.log("PASS task catalog and report tool use declared school, hospital and industry packs through authenticated HTTP, without inventing survey facts.");

  const verificationDirectory = process.env.CCAGENT_ENERGY_EXPORT_VERIFICATION_DIR;
  if (verificationDirectory) {
    await mkdir(verificationDirectory, { recursive: true });
    await writeFile(path.join(verificationDirectory, "proposal-inline-edits-http.docx"), bytes);
  }
  const exportFormats = process.argv.includes("--office") ? "Word/PDF exports" : "Word exports";
  console.log(`PASS energy Web workbench: login/deep link, per-file import and chapter report progress, model fallback, survey staging lifecycle, validated report numbers, scoped edits, read-only queries, formula linkage, finance, conflicts, outline and captions, ${exportFormats}, template migration, task rename and data removal, task/account/workspace isolation, administrator access, and retirement of the old project workflow.`);
}

async function stopApp() {
  if (app && app.exitCode === null) {
    const owned = app;
    const closed = once(owned, "close");
    if (owned.connected) owned.send("ccagent:shutdown", () => {});
    const timer = setTimeout(() => {
      if (process.platform === "win32" && owned.pid) {
        try { execFileSync("taskkill.exe", ["/PID", String(owned.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch { owned.kill(); }
      } else owned.kill();
    }, 8000);
    try { await closed; } finally { clearTimeout(timer); }
  }
}

try {
  await testWorkbench();
} finally {
  await stopApp();
  await account.close();
  if (path.dirname(path.resolve(directory)) === temporaryParent && path.basename(directory).startsWith("ccagent-energy-http-")) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
