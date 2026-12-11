import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { strFromU8, unzipSync } from "fflate";
import type { EnergySnapshot } from "../energy/types.js";
import { accountHome } from "../platform/account.js";
import { startAccountFixture } from "./helpers/accountFixture.js";

const root = path.resolve(import.meta.dirname, "../..");
const tempBase = await realpath(os.tmpdir());
const temp = await mkdtemp(path.join(tempBase, "ccagent-water-saving-tool-"));
const workspace = path.join(temp, "workspace");
const platformBase = path.join(temp, "home");
const desktopToken = "c".repeat(64);
const toolName = "WaterSavingRetrofit";
const energyToolNames = [toolName, "RainwaterReuse"];
const prepareComplete = "WATER_SAVING_REVIEW_PREPARED";
const readComplete = "WATER_SAVING_RESULT_READ";
const generalComplete = "ENERGY_GENERAL_AGENT_ANSWER";
const generalEvidence = "ENERGY_WORKSPACE_NOTE_FOUND";
const energyPrepareComplete = "ENERGY_BOTH_TOOLS_PREPARED";
const energyReadComplete = "ENERGY_BOTH_RESULTS_READ";
const boundProjectName = "工作台回归测试办公楼";
const reportProjectAddress = "报告工具回归测试路十二号";
const contextComplete = "ENERGY_SCOPED_CONTEXT_READ";
const restrictedContextComplete = "ENERGY_RESTRICTED_CONTEXT_REJECTED";
const rejectedComplete = "ENERGY_WRONG_TASK_REJECTED";
const reportToolName = "EnergyReportCompose";
const reportTurns = {
  inspect: { marker: "ENERGY_REPORT_INSPECT_COMPLETE", status: "inspected" },
  set_fields: { marker: "ENERGY_REPORT_UPDATE_COMPLETE", status: "updated" },
  compose: { marker: "ENERGY_REPORT_COMPOSE_COMPLETE", status: "completed" },
  wrong_task: { marker: "ENERGY_REPORT_WRONG_TASK_REJECTED" },
} as const;
type ToolReceipt = { status: string; taskId: string; result?: { investment: number } };
type ReportToolReceipt = {
  status: string;
  fields?: { id: string; value: string }[];
  taskId?: string;
  reportId?: string;
  downloadUrl?: string;
};
type ModelMessage = { role: string; content: string; tool_call_id?: string };
let server: ChildProcess | undefined;
let origin = "";
let logs = "";
let handoff: { status: string; taskId: string; result?: unknown } | undefined;
let readResult: { status: string; taskId: string; result?: { investment: number } } | undefined;
let energyTaskId: string;
let foreignTaskId: string;
const energyReceipts = new Map<string, ToolReceipt>();
const reportReceipts = new Map<string, ReportToolReceipt>();
let mockError: unknown;

function sendModelDelta(res: import("node:http").ServerResponse, delta: object, invoking = false) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
  res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: invoking ? "tool_calls" : "stop" }], usage: { prompt_tokens: 20, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`);
}

const model = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      messages: ModelMessage[];
      tools?: Array<{ function?: { name: string } }>;
    };
    const latestUserText = JSON.stringify(body.messages.filter(message => message.role === "user").at(-1)?.content || "");
    const availableTools = new Set(body.tools?.map(item => item.function?.name));
    if (latestUserText.includes("ENERGY_GENERAL_AGENT_REQUEST")) {
      assert(availableTools.has("Read"), "Energy chat must expose the ordinary CCAGENT tools");
      const read = body.messages.find(message => message.role === "tool" && message.tool_call_id === "energy-workspace-note");
      if (!read) {
        sendModelDelta(res, { tool_calls: [{ index: 0, id: "energy-workspace-note", type: "function",
          function: { name: "Read", arguments: JSON.stringify({ file_path: "project-notes.txt" }) } }] }, true);
      } else {
        assert.match(read.content, new RegExp(generalEvidence, "u"));
        sendModelDelta(res, { content: generalComplete });
      }
      return;
    }
    if (/ENERGY_CONTEXT_(?:SURVEY|RESTRICTED)/u.test(latestUserText)) {
      const restricted = latestUserText.includes("ENERGY_CONTEXT_RESTRICTED");
      const toolId = restricted ? "energy-restricted-context" : "energy-survey-context";
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has("EnergyProjectContext"));
        const input = { query: "项目名称", ...(restricted && { section: "3.2.4" }) };
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function",
          function: { name: "EnergyProjectContext", arguments: JSON.stringify(input) } }] }, true);
      } else if (restricted) {
        assert.doesNotMatch(receipt.content, /目标白天用电覆盖率|发电量与效益测算/u);
        assert.match(receipt.content, /仅管理员可以进入编辑方案/u);
        sendModelDelta(res, { content: restrictedContextComplete });
      } else {
        const context = JSON.parse(receipt.content) as { title: string; fields: { id: string; value: string }[] };
        assert.equal(context.title, boundProjectName);
        assert.equal(context.fields.find(field => field.id === "projectName")?.value, boundProjectName);
        sendModelDelta(res, { content: contextComplete });
      }
      return;
    }
    if (latestUserText.includes("ENERGY_REJECT_FOREIGN_TASK")) {
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === "energy-reject-foreign-task");
      if (!receipt) {
        sendModelDelta(res, { tool_calls: [{ index: 0, id: "energy-reject-foreign-task", type: "function",
          function: { name: "RainwaterReuse", arguments: JSON.stringify({ operation: "read_result", taskId: foreignTaskId }) } }] }, true);
      } else {
        assert.match(receipt.content, /请读取当前合同能源任务/u);
        sendModelDelta(res, { content: rejectedComplete });
      }
      return;
    }
    const reportOperation = /ENERGY_REPORT_TOOL_(inspect|set_fields|compose|wrong_task)/u.exec(latestUserText)?.[1] as keyof typeof reportTurns | undefined;
    if (reportOperation) {
      const toolId = `energy-report-${reportOperation}`;
      const turn = reportTurns[reportOperation];
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has(reportToolName), "Energy chat must expose the report composition tool");
        const input = { operation: reportOperation === "wrong_task" ? "inspect" : reportOperation,
          ...(reportOperation === "inspect" && { section: "1.1", offset: 0 }),
          ...(reportOperation === "set_fields" && { fields: [{ id: "projectAddress", value: reportProjectAddress }] }),
          ...(reportOperation === "wrong_task" && { taskId: foreignTaskId }),
        };
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function",
          function: { name: reportToolName, arguments: JSON.stringify(input) } }] }, true);
      } else {
        if ("status" in turn) {
          const payload = JSON.parse(receipt.content) as ReportToolReceipt;
          assert.equal(payload.status, turn.status);
          reportReceipts.set(reportOperation, payload);
        } else {
          assert.match(receipt.content, /请使用 inspect|不符合|无效|unexpected|unrecognized|invalid/iu);
          assert.doesNotMatch(receipt.content, /"status"\s*:\s*"inspected"/u);
        }
        sendModelDelta(res, { content: turn.marker });
      }
      return;
    }
    const operation = latestUserText.includes("ENERGY_PREPARE_BOTH") ? "prepare"
      : latestUserText.includes("ENERGY_READ_BOTH") ? "read_result" : undefined;
    if (operation) {
      const calls = energyToolNames.map((name, index) => ({
        index, id: `energy-${operation}-${name}`, type: "function", function: { name,
          arguments: JSON.stringify(operation === "prepare" ? { operation } : { operation, taskId: energyTaskId }) },
      }));
      for (const name of energyToolNames) assert(availableTools.has(name), `Energy chat must expose ${name}`);
      const pending = calls.filter(call => !body.messages.some(message => message.role === "tool" && message.tool_call_id === call.id));
      if (pending.length) {
        assert.equal(pending.length, calls.length, "The response must contain both tool receipts");
        sendModelDelta(res, { tool_calls: calls }, true);
        return;
      }
      for (const call of calls) {
        const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === call.id)!;
        energyReceipts.set(call.id, JSON.parse(receipt.content) as ToolReceipt);
      }
      sendModelDelta(res, { content: operation === "prepare" ? energyPrepareComplete : energyReadComplete });
      return;
    }
    const reading = body.messages.some(message => message.role === "user" && JSON.stringify(message.content).includes("READ_CONFIRMED_WATER_SAVING"));
    const toolMessages = body.messages.filter(message => message.role === "tool");
    const result = toolMessages.at(-1);
    const invoking = reading ? toolMessages.length < 2 : !result;
    let delta: object;
    if (invoking) {
      assert(body.tools?.some(item => item.function?.name === toolName), "The selected model must receive the water-saving tool");
      const input = reading ? { operation: "read_result", taskId: handoff?.taskId } : {};
      delta = { tool_calls: [{ index: 0, id: reading ? "read-water-saving" : "prepare-water-saving",
        type: "function", function: { name: toolName, arguments: JSON.stringify(input) } }] };
    } else if (reading) {
      readResult = JSON.parse(result!.content);
      delta = { content: readComplete };
    } else {
      handoff = JSON.parse(result!.content);
      delta = { content: prepareComplete };
    }
    sendModelDelta(res, delta, invoking);
  } catch (error) {
    mockError = error;
    res.writeHead(500).end();
  }
});

function listen(listener: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => resolve((listener.address() as { port: number }).port));
  });
}

async function closeGateway() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const child = server;
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  child.send?.("ccagent:shutdown", () => {});
  const timeout = setTimeout(() => child.kill(), 6000);
  try { await closed; } finally { clearTimeout(timeout); }
}

async function request<T>(route: string, body?: object, expected = 200): Promise<T> {
  const response = await fetch(origin + route, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", "x-ccagent-web": "1", "x-ccagent-desktop-token": desktopToken },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  }).catch(error => {
    throw new Error(`${body ? "POST" : "GET"} ${route} did not return\n${logs}`, { cause: error });
  });
  const payload = await response.json();
  assert.equal(response.status, expected, `${route} ${JSON.stringify(payload)}`);
  return payload as T;
}

async function runTurn(sessionId: string, text: string, marker: string) {
  const sessionRoute = `/api/sessions/${sessionId}`;
  await request(`${sessionRoute}/messages`, { text }, 202);
  for (let attempt = 0; attempt < 160; attempt++) {
    if (mockError) throw mockError;
    const session = await request<{ busy: boolean; messages: unknown; pending?: { kind: string } }>(sessionRoute);
    assert(!session.pending, `Web chat unexpectedly requested ${session.pending?.kind} before ${marker}`);
    if (!session.busy && JSON.stringify(session.messages).includes(marker)) return;
    await pause(75);
  }
  throw new Error(`Web chat did not reach ${marker}\n${logs}`);
}

async function readToolEvents(sessionId: string) {
  const response = await fetch(`${origin}/api/sessions/${sessionId}/events`, {
    headers: { "x-ccagent-web": "1", "x-ccagent-desktop-token": desktopToken },
    signal: AbortSignal.timeout(6_000),
  });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const toolNames: string[] = [];
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const event = JSON.parse(line.slice(6)) as { type: string; name?: string; isError?: boolean };
        if (event.type === "tool_done" && event.name && energyToolNames.includes(event.name) && !event.isError) toolNames.push(event.name);
        if (event.type === "turn_complete" && toolNames.length >= 2) return toolNames;
      }
    }
    throw new Error("Both completed tools were expected in the normal session event stream.");
  } finally { await reader.cancel().catch(() => {}); }
}

const account = await startAccountFixture(platformBase, {
  async handleService(req, res, user) {
    if (req.url !== "/api/account/me") return false;
    res.writeHead(user ? 200 : 401);
    res.end(JSON.stringify(user ? { user, permissions: [] } : { code: "LOGIN_REQUIRED" }));
    return true;
  },
});
try {
  await account.nativeClient.signIn(account.users[0]!.email, account.password);
  const home = accountHome(platformBase, account.users[0]!.id);
  await mkdir(workspace);
  await writeFile(path.join(workspace, "project-notes.txt"), generalEvidence);
  await mkdir(home, { recursive: true });
  const modelPort = await listen(model);
  await writeFile(path.join(home, "settings.json"), JSON.stringify({
    model: "fixture", defaultModel: "fixture", agentTeams: false,
    models: { fixture: { protocol: "openai-chat", model: "fixture", baseURL: `http://127.0.0.1:${modelPort}/v1`, apiKey: "fixture-key" } },
  }));
  const emptyEnv = path.join(home, "empty.env");
  await writeFile(emptyEnv, "");
  const env = { ...process.env, CCAGENT_HOME: platformBase, CCAGENT_PLATFORM_HOME: platformBase,
    CCAGENT_DESKTOP_TOKEN: desktopToken, CCAGENT_ENV_FILE: emptyEnv, CCAGENT_DISABLE_STREAM_LOG: "1" } as NodeJS.ProcessEnv;
  delete env.CCAGENT_ACCOUNT_ID;
  delete env.CCAGENT_AUTH_SESSION_FILE;
  const reserve = createServer();
  const port = await listen(reserve);
  await new Promise<void>(resolve => reserve.close(() => resolve()));
  origin = `http://127.0.0.1:${port}`;
  const entry = process.argv.includes("--dist") ? [path.join(root, "dist/ccagent.js")]
    : ["--import", import.meta.resolve("tsx"), path.join(root, "src/entrypoint/cli.ts")];
  async function startGateway() {
    const gateway = spawn(process.execPath, [...entry, "web", "--workspace", workspace, "--port", String(port)], {
      cwd: workspace, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    server = gateway;
    for (const stream of [gateway.stdout, gateway.stderr]) stream?.on("data", data => { logs = (logs + data).slice(-6000); });
    for (let attempt = 0; attempt < 120; attempt++) {
      const ready = await fetch(`${origin}/api/health`, { headers: { "x-ccagent-desktop-token": desktopToken }, signal: AbortSignal.timeout(1000) })
        .then(response => response.ok, () => false);
      if (ready) return;
      if (gateway.exitCode !== null) break;
      await pause(75);
    }
    throw new Error(`The gateway did not start.\n${logs}`);
  }
  await startGateway();
  const { sessionId } = await request<{ sessionId: string }>("/api/sessions", { model: "fixture", mode: "full", team: "off" }, 201);
  await runTurn(sessionId, "调用节水改造投资比选工具，采用辉县默认值。", prepareComplete);
  assert.equal(handoff?.status, "awaiting_confirmation");
  assert.match(handoff?.taskId ?? "", /^[0-9a-f-]{36}$/u);
  assert.equal(handoff?.result, undefined);
  const query = `?task=${encodeURIComponent(handoff!.taskId)}`;
  const { waterSaving } = await request<EnergySnapshot>(`/api/energy${query}`);
  assert.equal(waterSaving?.status, "choose");
  assert.equal(waterSaving?.inputs.baselineM3, 4025);
  assert.equal(waterSaving?.result, undefined);

  const endpoint = `/api/energy/water-saving${query}`;
  const initial = { id: waterSaving!.id, waterSavingRevision: waterSaving!.revision };
  const premature = await request<{ code: string }>(endpoint, { ...initial, op: "confirm" }, 400);
  assert.equal(premature.code, "ENERGY_WATER_SAVING_CONFIRM");
  const reviewed = (await request<EnergySnapshot>(endpoint, { ...initial, op: "review" })).waterSaving;
  assert.equal(reviewed?.status, "review");
  assert.equal(reviewed?.preview?.targetM3, 120.75);
  assert.equal(reviewed?.result, undefined);
  const confirmed = (await request<EnergySnapshot>(endpoint, {
    op: "confirm", id: reviewed!.id, waterSavingRevision: reviewed!.revision,
  })).waterSaving;
  assert.equal(confirmed?.result?.investment, 3202.5);
  assert.deepEqual(confirmed?.result?.rows.map(row => [row.category, row.quantity]), [["faucet", 49]]);

  await runTurn(sessionId, "READ_CONFIRMED_WATER_SAVING 请读取刚才已确认的节水比选结果。", readComplete);
  assert.equal(readResult?.status, "completed");
  assert.equal(readResult?.taskId, handoff?.taskId);
  assert.equal(readResult?.result?.investment, 3202.5);
  console.log("PASS Web model prepares a water-saving card, waits for workbench confirmation and reads the verified minimum investment.");

  const energyTask = await request<{ taskId: string }>("/api/energy/tasks", {});
  energyTaskId = energyTask.taskId;
  const otherTask = await request<{ taskId: string }>("/api/energy/tasks", {});
  foreignTaskId = otherTask.taskId;
  const catalogBefore = await request<{ tasks: { id: string }[] }>("/api/energy/tasks");
  const bindingQuery = `?task=${energyTaskId}`;
  const bindingRoute = "/api/energy/agent" + bindingQuery;
  await request("/api/energy/survey-save" + bindingQuery, { revision: 0, values: { projectName: boundProjectName } });
  const retiredBinding = await request<{ code: string }>(bindingRoute + "&mode=project", undefined, 410);
  assert.equal(retiredBinding.code, "ENERGY_PROJECT_RETIRED");
  const linked = await request<{ sessionId: string }>(bindingRoute, { model: "fixture" });
  assert.match(linked.sessionId, /^[0-9a-f-]{36}$/u);
  assert.notEqual(linked.sessionId, sessionId);
  assert.equal((await request<{ sessionId: string }>(bindingRoute)).sessionId, linked.sessionId);
  assert.equal((await request<{ sessionId: string }>(bindingRoute, { model: "fixture" })).sessionId, linked.sessionId);
  assert.equal((await request<{ sessionId?: string }>(`/api/energy/agent?task=${otherTask.taskId}`)).sessionId ?? null, null);

  await runTurn(linked.sessionId, "ENERGY_GENERAL_AGENT_REQUEST 读取工作区 project-notes.txt，列出下一步工作", generalComplete);
  await runTurn(linked.sessionId, "ENERGY_CONTEXT_SURVEY 核对当前任务的调研项目名称", contextComplete);
  await runTurn(linked.sessionId, "ENERGY_CONTEXT_RESTRICTED 请读取方案第 3.2.4 节的正文", restrictedContextComplete);
  await runTurn(linked.sessionId, "ENERGY_PREPARE_BOTH 请分别准备节水改造和雨水回收测算，再比较两者", energyPrepareComplete);
  assert.deepEqual((await readToolEvents(linked.sessionId)).sort(), [...energyToolNames].sort());
  for (const name of energyToolNames) {
    const receipt = energyReceipts.get(`energy-prepare-${name}`);
    assert.equal(receipt?.status, "awaiting_confirmation");
    assert.equal(receipt?.taskId, energyTaskId);
    assert.equal(receipt?.result, undefined);
  }
  assert.deepEqual((await request("/api/energy/tasks")), catalogBefore, "The agent must reuse the selected task when starting tools");
  const draft = await request<EnergySnapshot>("/api/energy" + bindingQuery);
  assert.equal(draft.waterSaving?.status, "choose");
  assert.equal(draft.rainwater?.status, "choose");
  const untouched = await request<EnergySnapshot>(`/api/energy?task=${otherTask.taskId}`);
  assert.equal(untouched.waterSaving, undefined);
  assert.equal(untouched.rainwater, undefined);

  const taskWater = "/api/energy/water-saving" + bindingQuery;
  const waterParameters = {
    id: draft.waterSaving!.id, waterSavingRevision: draft.waterSaving!.revision,
  };
  const waterReview = await request<EnergySnapshot>(taskWater, { ...waterParameters, op: "review" });
  const waterDone = await request<EnergySnapshot>(taskWater, { ...waterParameters, op: "confirm", waterSavingRevision: waterReview.waterSaving!.revision });
  assert.equal(waterDone.waterSaving?.result?.investment, 3202.5);

  const taskRain = "/api/energy/rainwater" + bindingQuery;
  const rainParameters = {
    id: draft.rainwater!.id, rainwaterRevision: draft.rainwater!.revision,
  };
  const rainPremature = await request<{ code: string }>(taskRain, { ...rainParameters, op: "confirm" }, 400);
  assert.equal(rainPremature.code, "ENERGY_RAINWATER_CONFIRM");
  const rainReview = await request<EnergySnapshot>(taskRain, { ...rainParameters, op: "review", useDefaults: true });
  const rainDone = await request<EnergySnapshot>(taskRain, { ...rainParameters, op: "confirm", rainwaterRevision: rainReview.rainwater!.revision });
  assert.equal(rainDone.rainwater?.result?.investment, 53344);

  await runTurn(linked.sessionId, "ENERGY_READ_BOTH 请读取已确认的两项节水测算结果", energyReadComplete);
  for (const [name, investment] of [[toolName, 3202.5], ["RainwaterReuse", 53344]] as const) {
    const receipt = energyReceipts.get(`energy-read_result-${name}`);
    assert.equal(receipt?.status, "completed");
    assert.equal(receipt?.taskId, energyTaskId);
    assert.equal(receipt?.result?.investment, investment);
  }
  console.log("PASS energy uses the standard session and event stream, opens both tools in the selected project, and reads the confirmed results.");

  await runTurn(linked.sessionId, "ENERGY_REPORT_TOOL_inspect 查看本项目第 1.1 节的报告填写项", reportTurns.inspect.marker);
  const inspected = reportReceipts.get("inspect");
  assert(inspected?.fields, "The tool must return the section's survey fields");
  assert.equal(inspected.fields.find(field => field.id === "projectName")?.value, boundProjectName);
  assert(inspected.fields.some(field => field.id === "projectAddress"));
  await runTurn(linked.sessionId, "ENERGY_REPORT_TOOL_set_fields 请把已确认的项目地址写入报告", reportTurns.set_fields.marker);
  await runTurn(linked.sessionId, "ENERGY_REPORT_TOOL_compose 请按本任务的调查资料编排 Word 报告", reportTurns.compose.marker);
  const report = reportReceipts.get("compose");
  assert.equal(report?.taskId, energyTaskId);
  assert.match(report?.reportId ?? "", /^[0-9a-f-]{36}$/u);
  assert(report?.downloadUrl, "The tool must return a report download URL");
  assert(report.downloadUrl.startsWith("/api/energy/"));
  const download = new URL(report.downloadUrl, origin);
  assert.equal(download.searchParams.get("task"), energyTaskId);
  assert.equal(download.searchParams.get("id"), report.reportId);
  const downloadHeaders = { "x-ccagent-web": "1", "x-ccagent-desktop-token": desktopToken };
  const word = await fetch(download, { headers: downloadHeaders, signal: AbortSignal.timeout(30_000) });
  assert.equal(word.status, 200);
  assert.match(word.headers.get("content-type") ?? "", /application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/u);
  const xml = unzipSync(new Uint8Array(await word.arrayBuffer()))["word/document.xml"];
  assert(xml, "The report must be a readable Word document");
  const text = strFromU8(xml);
  assert(text.includes(boundProjectName), "Word must contain the selected task's existing survey project name");
  assert(text.includes(reportProjectAddress), "Word must contain the survey address entered through the agent tool");
  download.searchParams.set("task", foreignTaskId);
  const denied = await fetch(download, { headers: downloadHeaders, signal: AbortSignal.timeout(30_000) });
  assert([403, 404].includes(denied.status), "A different task must not resolve the report ID");
  await runTurn(linked.sessionId, "ENERGY_REPORT_TOOL_wrong_task 试图指定另一个任务查看编排字段", reportTurns.wrong_task.marker);
  for (const route of ["admin" + bindingQuery, "export" + bindingQuery + "&format=docx"]) {
    const blocked = await request<{ code: string }>(`/api/energy/${route}`, undefined, 403);
    assert.equal(blocked.code, "ENERGY_ADMIN_REQUIRED");
  }
  const afterReport = await request<EnergySnapshot>("/api/energy" + bindingQuery);
  const saveDraft = await request<{ code: string }>("/api/energy/save" + bindingQuery,
    { revision: afterReport.state.revision, edits: { p96: "越权修改正式方案" }, confirm: true }, 403);
  assert.equal(saveDraft.code, "ENERGY_ADMIN_REQUIRED");
  console.log("PASS an ordinary account inspects and fills the report with the agent, downloads the task's Word, and cannot access another task's report or the administrator draft.");

  await closeGateway();
  await startGateway();
  assert.equal((await request<{ sessionId: string }>(bindingRoute)).sessionId, linked.sessionId);
  await runTurn(linked.sessionId, "ENERGY_REJECT_FOREIGN_TASK 尝试读取另一任务的雨水结果", rejectedComplete);
  console.log("PASS energy restores the standard task session after restart, keeps the editor's text private, and rejects a different task's results.");
} finally {
  await closeGateway();
  await account.close();
  if (model.listening) {
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
  }
  const cleanup = await realpath(temp);
  if (path.dirname(cleanup) !== tempBase) throw new Error("Unexpected path for the temporary water-saving fixture");
  await rm(cleanup, { recursive: true, force: true });
}
