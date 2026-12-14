import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { flushToolExecutionArchive, getToolExecutionMetrics, recordToolExecution, type ToolExecutionObservation } from "./tool-execution-observability.js";

const observation = { tool: "SyntheticLighting.confirm", caller: "workbench", taskId: "task-123", durationMs: 10,
  timeoutMs: 100, attempts: 1, success: true, idempotencyHit: false } satisfies ToolExecutionObservation;

test("structured diagnostics include the runtime task and report rolling latency, retries and idempotency", t => {
  t.mock.method(console, "error", () => {});
  const records: (ToolExecutionObservation & { timestamp: string })[] = [];
  const alerts: unknown[] = [];
  const calls = channel("ccagent.tool.execution");
  const flags = channel("ccagent.tool.execution.alert");
  const onCall = (event: unknown) => { records.push(event as (typeof records)[number]); };
  const onAlert = (event: unknown) => { alerts.push(event); };
  calls.subscribe(onCall);
  flags.subscribe(onAlert);
  t.after(() => { calls.unsubscribe(onCall); flags.unsubscribe(onAlert); });

  for (const durationMs of [5, 10, 15, 20]) recordToolExecution({ ...observation, durationMs });
  recordToolExecution({ ...observation, durationMs: 250, attempts: 3, success: false, code: "ENERGY_SOLVER_FAILED" });
  recordToolExecution({ ...observation, durationMs: 1, attempts: 0, idempotencyHit: true });

  const metrics = () => getToolExecutionMetrics().find(row => row.tool === observation.tool)!;
  assert.deepEqual(metrics(), {
    tool: observation.tool, calls: 6, succeeded: 4, failed: 1, executed: 5, idempotencyHits: 1, retries: 2, retryRate: 0.2,
    successRate: 0.8, p50Ms: 15, p95Ms: 250, p95BudgetRatio: 2.5, alerts: ["low_success_rate", "slow_p95"],
  });
  assert.equal(alerts.length, 2);
  assert.equal(records.length, 6);
  assert.deepEqual(records[4], { ...observation, timestamp: records[4]?.timestamp, durationMs: 250,
    attempts: 3, success: false, code: "ENERGY_SOLVER_FAILED" });
  assert.equal(records[5]?.attempts, 0);
  assert.equal(records[5]?.idempotencyHit, true);

  for (let index = 0; index < 256; index++) recordToolExecution(observation);
  assert.equal(metrics().calls, 256);
  assert.equal(metrics().idempotencyHits, 0);
  assert.equal(metrics().successRate, 1);
  assert.deepEqual(metrics().alerts, []);
  assert.equal(alerts.length, 2);
});

test("output issues use the runtime archive directory and retain only bounded schema diagnostics", async t => {
  t.mock.method(console, "error", () => {});
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-tool-observability-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const accountA = path.join(root, "account-a", "logs");
  const accountB = path.join(root, "account-b", "logs");
  const archive = "tool-output-issues.json";
  const failure = { ...observation, tool: "SyntheticPV", success: false, code: "ENERGY_TOOL_OUTPUT",
    outputIssueFields: ["groups.12.kwh", "groups[0].kwh", "发票 15400 元", "C:\\private\\meter.csv"],
    input: { email: "private@example.com" }, output: { buildingName: "Private Building" } };
  for (let index = 0; index < 70; index++) recordToolExecution({ ...failure, archiveDirectory: accountA });
  recordToolExecution({ ...failure, archiveDirectory: accountB, outputIssueFields: [] });
  recordToolExecution({ ...observation, archiveDirectory: accountB, outputIssueFields: ["ignored"] });
  await flushToolExecutionArchive();

  const contents = await readFile(path.join(accountA, archive), "utf8");
  const rows = JSON.parse(contents) as { tool: string; code: string; fields: string[] }[];
  assert.equal(rows.length, 64);
  assert.ok(rows.every(row => row.tool === failure.tool && row.code === failure.code));
  assert.deepEqual(rows[0]?.fields, ["groups[].kwh"]);
  assert.doesNotMatch(contents, /email|private|meter|15400|task-123|Private Building|workbench/u);
  const separate = JSON.parse(await readFile(path.join(accountB, archive), "utf8")) as typeof rows;
  assert.equal(separate.length, 1);
  assert.deepEqual(separate[0]?.fields, []);
});

test("an archive write failure leaves call metrics intact and allows the next archive write", async t => {
  t.mock.method(console, "error", () => {});
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-tool-observability-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const blocked = path.join(root, "blocked");
  await writeFile(blocked, "not a directory");
  const failure = { ...observation, tool: "SyntheticWater", success: false, code: "ENERGY_TOOL_OUTPUT", outputIssueFields: ["annualSaving"] };
  recordToolExecution({ ...failure, archiveDirectory: blocked });
  recordToolExecution({ ...failure, archiveDirectory: path.join(root, "available") });
  await flushToolExecutionArchive();
  assert.equal(getToolExecutionMetrics().find(row => row.tool === failure.tool)?.failed, 2);
  const written = await readFile(path.join(root, "available", "tool-output-issues.json"), "utf8");
  assert.match(written, /"annualSaving"/u);
});
