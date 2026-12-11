import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { accountHome } from "../platform/account.js";
import type { AuditProcessingRun } from "../services/data/audit-report-processing.js";
import { startAccountFixture } from "./helpers/accountFixture.js";

const temporaryParent = await realpath(os.tmpdir());
const base = await mkdtemp(path.join(temporaryParent, "ccagent-audit-http-"));
const home = path.join(base, "home"), workspace = path.join(base, "办公楼"), envFile = path.join(base, "empty.env");
const report = ["# 审计附录", "UNRELATED_APPENDIX_MARKER", "", "# 一、项目概况", "总建筑面积 1200 m²", "用能人数 110 人"].join("\n");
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
const request = (route: string, method = "GET", body?: unknown) => fetch(origin + route, {
  method, redirect: "manual", headers: { ...(cookie && { cookie }), "x-ccagent-web": "1", ...(method !== "GET" && { origin }),
    ...(body !== undefined && { "content-type": "application/json" }) },
  ...(body !== undefined && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000),
});
async function runFrom(response: Response, status = 200): Promise<AuditProcessingRun> {
  const body = await response.text();
  assert.equal(response.status, status, body);
  return JSON.parse(body).run;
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
  const login = await request("/api/account/login", "POST", { email: account.users[0]!.email, password: account.password });
  assert.equal(login.status, 200);
  cookie = login.headers.getSetCookie()[0]!.split(";", 1)[0]!;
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
  assert.deepEqual(run.fields.map(row => [row.fieldId, row.status, row.evidence?.startLine]), [["buildingArea", "accepted", 5], ["occupants", "review", 6]]);
  assert.equal(await (await request(`${route}&source=1`)).text(), report);
  run = await runFrom(await request(route, "PUT", { revision: run.revision, fieldId: "occupants", decision: "approve" }));
  assert.equal(run.fields.find(row => row.fieldId === "occupants")?.status, "accepted");
  const { runs } = await (await request(api)).json() as { runs: { acceptedCount: number; reviewCount: number }[] };
  assert.deepEqual([runs[0]?.acceptedCount, runs[0]?.reviewCount], [2, 0]);
  console.log("PASS Data processing HTTP: authenticated upload, scoped model, source evidence, automatic storage and manual review.");
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
  await account.close();
  await rm(base, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
