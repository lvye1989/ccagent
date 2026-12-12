import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { EnergySnapshot } from "../energy/types.js";
import { accountHome } from "../platform/account.js";
import type { AuditProcessingRun } from "../services/data/audit-report-processing.js";
import { startAccountFixture } from "./helpers/accountFixture.js";

const temporaryParent = await realpath(os.tmpdir());
const base = await mkdtemp(path.join(temporaryParent, "ccagent-audit-http-"));
const home = path.join(base, "home"), workspace = path.join(base, "办公楼"), envFile = path.join(base, "empty.env");
const report = ["# 审计附录", "UNRELATED_APPENDIX_MARKER", "", "# 一、项目概况", "总建筑面积 1200 m²", "用能人数 110 人", "建筑栋数 3 栋",
  "基准年 2024 年", "基准年用电量 12000 kWh", "近三年（第1年）年份 2022 年", "近三年（第1年）账单用电量 11000 kWh"].join("\n");
let calls = 0, mockError: unknown;
const account = await startAccountFixture(home, { async handleService(req, res) {
  if (req.url !== "/v1/chat/completions") return false;
  try {
    let json = "";
    for await (const chunk of req) json += chunk;
    const { messages } = JSON.parse(json);
    const input = JSON.parse(messages.findLast((message: { role: string }) => message.role === "user").content);
    assert.ok(input.fields.some((field: { id: string }) => field.id === "buildingArea"));
    const section = input.sections.find((part: { text: string }) => part.text.includes("总建筑面积"));
    assert.ok(section);
    assert.ok(!JSON.stringify(input.sections).includes("UNRELATED_APPENDIX_MARKER"));
    calls++;
    const content = JSON.stringify({ facts: [
      { fieldId: "buildingArea", chunkId: section.id, value: 1200, unit: "m²", quote: "总建筑面积 1200 m²", confidence: 0.98 },
      { fieldId: "occupants", chunkId: section.id, value: 110, unit: "人", quote: "用能人数 110 人", confidence: 0.62 },
      { fieldId: "buildingCount", chunkId: section.id, value: 3, unit: "栋", quote: "建筑栋数 3 栋", confidence: 0.98 },
      { fieldId: "baselineYear", chunkId: section.id, value: 2024, unit: "年", quote: "基准年 2024 年", confidence: 0.98 },
      { fieldId: "electricityKwh", chunkId: section.id, value: 12000, unit: "kWh", quote: "基准年用电量 12000 kWh", confidence: 0.98 },
      { fieldId: "historyYear1", chunkId: section.id, value: 2022, unit: "年", quote: "近三年（第1年）年份 2022 年", confidence: 0.98 },
      { fieldId: "historyElectricityKwh1", chunkId: section.id, value: 11000, unit: "kWh", quote: "近三年（第1年）账单用电量 11000 kWh", confidence: 0.98 },
    ] });
    const event = (choices: unknown[]) => `data: ${JSON.stringify({ id: "audit-fixture", model: "fixture", object: "chat.completion.chunk", choices })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(event([{ index: 0, delta: { role: "assistant", content }, finish_reason: null }]) + event([{ index: 0, delta: {}, finish_reason: "stop" }]) + "data: [DONE]\n\n");
  } catch (error) { mockError = error; res.writeHead(500); res.end(); }
  return true;
} });

const reservation = createServer();
await new Promise<void>(resolve => reservation.listen(0, "127.0.0.1", resolve));
const port = (reservation.address() as AddressInfo).port;
await new Promise<void>(resolve => reservation.close(() => resolve()));
await mkdir(workspace);
await writeFile(envFile, "");
for (const user of account.users) {
  const folder = accountHome(home, user.id);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "settings.json"), JSON.stringify({ model: "fixture", models: {
    fixture: { protocol: "openai-chat", baseURL: account.origin + "/v1", apiKey: "fixture-key", model: "fixture" },
  } }));
}
const env: NodeJS.ProcessEnv = { ...process.env, CCAGENT_HOME: home, CCAGENT_PLATFORM_HOME: home, CCAGENT_ENV_FILE: envFile };
for (const key of ["CCAGENT_ACCOUNT_ID", "CCAGENT_AUTH_SESSION_FILE", "CCAGENT_DESKTOP_TOKEN", "CCAGENT_WEB_WORKER_TOKEN", "CCAGENT_DESKTOP_APP", "CCAGENT_MAIN_MODEL", "QWEN_MODEL"]) delete env[key];
const entry = path.resolve(import.meta.dirname, "../entrypoint/cli.ts");
const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), entry, "web", "--workspace", workspace, "--port", String(port)],
  { cwd: base, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let logs = "", cookie = "";
for (const stream of [child.stdout, child.stderr]) stream.on("data", data => { logs = (logs + String(data)).slice(-6000); });
const origin = `http://127.0.0.1:${port}`;
const api = `/api/data/processing?${new URLSearchParams({ workspace })}`;
const taskRoute = (task: string, action = "") => `/api/energy${action}?${new URLSearchParams({ task })}`;
const transferRoute = (task: string) => `/api/energy/database/processing/send?${new URLSearchParams({ workspace, task })}`;
const request = (route: string, method = "GET", body?: unknown) => fetch(origin + route, {
  method, redirect: "manual", headers: { ...(cookie && { cookie }), "x-ccagent-web": "1", ...(method !== "GET" && { origin }),
    ...(body !== undefined && { "content-type": "application/json" }) },
  ...(body !== undefined && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000),
});
async function readResponse<T>(response: Response, status = 200): Promise<T> {
  const body = await response.text();
  assert.equal(response.status, status, body);
  return JSON.parse(body) as T;
}
const runFrom = async (response: Response, status = 200) => (await readResponse<{ run: AuditProcessingRun }>(response, status)).run;
const readSurvey = async (task: string) => readResponse<EnergySnapshot>(await request(taskRoute(task)));
const send = async (task: string, run: AuditProcessingRun) => readResponse<{
  revision: number; applied: number; alreadyPresent: number; skippedExisting: number; skippedUnverified: number; skippedConflict: number;
}>(await request(transferRoute(task), "POST", { runId: run.id, revision: run.revision }));

async function loginAs(index: number) {
  const response = await request("/api/account/login", "POST", { email: account.users[index]!.email, password: account.password });
  assert.equal(response.status, 200, await response.text());
  cookie = response.headers.getSetCookie()[0]!.split(";", 1)[0]!;
}

try {
  let ready = false;
  for (let i = 0; i < 150; i++) {
    try { ready = (await request("/api/health")).ok; } catch { /* Wait for the new worker. */ }
    if (ready || child.exitCode !== null) break;
    await delay(100);
  }
  assert.ok(ready, logs);
  assert.equal((await request(api)).status, 401);
  await loginAs(0);
  assert.equal((await request("/data-processing.js")).status, 200);
  assert.equal((await request("/data-processing.css")).status, 200);
  const started = await runFrom(await request(api, "POST", { name: "审计报告.md", data: Buffer.from(report).toString("base64") }), 202);
  const route = `${api}&id=${started.id}`;
  let run = started;
  for (let i = 0; i < 100 && run.status !== "completed" && run.status !== "failed"; i++) {
    await delay(100);
    run = await runFrom(await request(route));
  }
  if (mockError) throw mockError;
  assert.equal(run.status, "completed", JSON.stringify(run));
  assert.equal(calls, 1);
  assert.deepEqual(Object.fromEntries(run.fields.map(row => [row.fieldId, [row.status, row.evidence?.startLine]])), {
    buildingArea: ["accepted", 5], occupants: ["review", 6], buildingCount: ["accepted", 7],
    baselineYear: ["accepted", 8], electricityKwh: ["accepted", 9], historyYear1: ["accepted", 10], historyElectricityKwh1: ["accepted", 11],
  });
  assert.equal(await (await request(`${route}&source=1`)).text(), report);

  const { taskId: targetTask } = await readResponse<{ taskId: string }>(await request("/api/energy/tasks", "POST", {}));
  const { taskId: otherTask } = await readResponse<{ taskId: string }>(await request("/api/energy/tasks", "POST", {}));
  const manual = { projectName: "目标项目", buildingArea: "1300", baselineYear: "2025", historyYear1: "2023" };
  const saved = await readResponse<EnergySnapshot>(await request(taskRoute(targetTask, "/database/surveys/save"), "POST", { revision: 0, values: manual }));
  const other = await readResponse<EnergySnapshot>(await request(taskRoute(otherTask, "/database/surveys/save"), "POST", {
    revision: 0, values: { projectName: "另一项目", buildingArea: "900" },
  }));
  const original = await readSurvey("default");
  assert.equal((await readSurvey(targetTask)).state.values.buildingCount, undefined, "Processing does not automatically write a survey");
  const payload = { runId: run.id, revision: run.revision };
  const wrongWorkspace = `/api/energy/database/processing/send?${new URLSearchParams({ workspace: path.join(base, "其他工作区"), task: targetTask })}`;
  assert.equal((await request(wrongWorkspace, "POST", payload)).status, 409);
  assert.equal((await request(transferRoute(targetTask), "POST", { ...payload, values: { buildingCount: "99" } })).status, 400);
  assert.deepEqual((await readSurvey(targetTask)).state, saved.state);
  const first = await send(targetTask, run);
  assert.deepEqual(first, { revision: saved.state.revision + 1, applied: 1, alreadyPresent: 0, skippedExisting: 1, skippedUnverified: 1, skippedConflict: 4 });
  const updated = await readSurvey(targetTask);
  assert.deepEqual(updated.state.values, { ...manual, buildingCount: "3" }, "Utility values for a mismatched baseline or bill year stay out of the survey");
  assert.match(updated.surveySources.buildingCount ?? "", /审计报告\.md.*第 7.*行.*项目概况/u);
  assert.equal(updated.surveySources.buildingArea, saved.surveySources.buildingArea, "Preserved values retain their original sources");

  const preReview = run;
  run = await runFrom(await request(route, "PUT", { revision: run.revision, fieldId: "occupants", decision: "approve" }));
  assert.equal(run.fields.find(row => row.fieldId === "occupants")?.status, "accepted");
  assert.equal((await request(transferRoute(targetTask), "POST", { runId: preReview.id, revision: preReview.revision })).status, 409, "A stale extraction cannot be sent after review");
  assert.deepEqual((await readSurvey(targetTask)).state, updated.state);
  const second = await send(targetTask, run);
  assert.deepEqual(second, { revision: first.revision + 1, applied: 1, alreadyPresent: 1, skippedExisting: 1, skippedUnverified: 0, skippedConflict: 4 });
  const completed = await readSurvey(targetTask);
  assert.deepEqual(completed.state.values, { ...updated.state.values, occupants: "110" });
  assert.match(completed.surveySources.occupants ?? "", /审计报告\.md/u);
  assert.deepEqual(await send(targetTask, run), { ...second, applied: 0, alreadyPresent: 2 }, "Sending the same results again does not create a new survey revision");
  assert.deepEqual((await readSurvey(otherTask)).state, other.state);
  assert.deepEqual((await readSurvey("default")).state, original.state);
  const { runs } = await (await request(api)).json() as { runs: { acceptedCount: number; reviewCount: number }[] };
  assert.deepEqual([runs[0]?.acceptedCount, runs[0]?.reviewCount], [7, 0]);

  await loginAs(1);
  assert.equal((await request(route)).status, 404, "Processing records stay in the uploader's account");
  assert.equal((await request(transferRoute("default"), "POST", { runId: run.id, revision: run.revision })).status, 404);
  assert.equal((await readSurvey("default")).state.values.buildingCount, undefined);
  console.log("PASS Data processing HTTP: authenticated extraction, evidence and review, and idempotent survey transfer within the selected task and account.");
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
  await account.close();
  await rm(base, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
