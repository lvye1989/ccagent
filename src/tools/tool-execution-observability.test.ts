import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { flushToolExecutionArchive, getArchivedToolExecutionMetrics, getToolExecutionMetrics, recordToolExecution,
  type ToolExecutionObservation } from "./tool-execution-observability.js";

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
  const timestamps = records.map(row => row.timestamp).sort();
  assert.deepEqual(metrics(), {
    from: timestamps[0], through: timestamps.at(-1),
    tool: observation.tool, calls: 6, succeeded: 4, failed: 1, executed: 5, idempotencyHits: 1, retries: 2, retryRate: 0.2,
    replayRate: 1 / 6, reliabilitySamples: 5, latencySamples: 5, latencyBudgetSamples: 5,
    rejectedInputs: 0, rejectedRequests: 0, outputRejections: 0, callerCancellations: 0,
    outputValidationPassed: 0, outputValidationSamples: 0, outputValidationPassRate: null,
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

test("input validation and caller cancellation are visible without creating false downtime alerts", () => {
  const tool = "SyntheticCancelledTool";
  recordToolExecution({ ...observation, tool, success: false, attempts: 0, code: "INVALID_INPUT" });
  recordToolExecution({ ...observation, tool, success: false, code: "TIMEOUT", cancelledByCaller: true, durationMs: 600 });
  const now = () => getToolExecutionMetrics().find(row => row.tool === tool)!;
  assert.equal(now().rejectedInputs, 1);
  assert.equal(now().callerCancellations, 1);
  assert.equal(now().executed, 1);
  assert.equal(now().reliabilitySamples, 0);
  assert.equal(now().latencySamples, 0);
  assert.equal(now().latencyBudgetSamples, 0);
  assert.equal(now().replayRate, 0);
  assert.equal(now().successRate, null);
  assert.equal(now().p95Ms, null);
  assert.deepEqual(now().alerts, []);

  recordToolExecution({ ...observation, tool });
  assert.equal(now().successRate, 1);
  assert.equal(now().p95Ms, 10);
  assert.deepEqual(now().alerts, []);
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
  assert.equal(getToolExecutionMetrics(blocked).find(row => row.tool === failure.tool)?.failed, 1);
  assert.equal(getToolExecutionMetrics(path.join(root, "available")).find(row => row.tool === failure.tool)?.failed, 1);
  assert.equal((await getArchivedToolExecutionMetrics(blocked)).available, false);
  await rm(blocked);
  recordToolExecution({ ...observation, tool: failure.tool, outputValid: true, archiveDirectory: blocked });
  const recovered = await getArchivedToolExecutionMetrics(blocked);
  assert.equal(recovered.available, true);
  assert.equal(recovered.sampleCount, 2);
  assert.equal(recovered.summary?.successRate, 0.5);
  assert.equal(recovered.summary?.outputValidationPassRate, 0.5);
  const written = await readFile(path.join(root, "available", "tool-output-issues.json"), "utf8");
  assert.match(written, /"annualSaving"/u);
});

test("account timing history bounds samples per tool and retains only measurement fields", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-timing-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const accountA = path.join(root, "account-a");
  const accountB = path.join(root, "account-b");
  const tool = "SyntheticRecordedReport";
  for (let index = 0; index < 260; index++) {
    recordToolExecution({ ...observation, tool, durationMs: index, timeoutMs: 500, archiveDirectory: accountA });
  }
  recordToolExecution({ ...observation, tool, archiveDirectory: accountA, idempotencyHit: true, attempts: 0 });
  recordToolExecution({ ...observation, tool, archiveDirectory: accountA, success: false, code: "INVALID_INPUT", attempts: 0 });
  recordToolExecution({ ...observation, tool, archiveDirectory: accountB, durationMs: 17 });
  const history = await getArchivedToolExecutionMetrics(accountA);
  assert.equal(history.scope, "account-rolling");
  assert.equal(history.available, true);
  assert.deepEqual(history.limits, { perTool: 256, total: 4096 });
  assert.equal(history.sampleCount, 256);
  assert.ok(history.from && history.through && history.from <= history.through);
  const stats = history.items.find(row => row.tool === tool)!;
  assert.equal(stats.calls, 256);
  assert.equal(stats.executed, 254);
  assert.equal(stats.idempotencyHits, 1);
  assert.equal(stats.replayRate, 1 / 256);
  assert.equal(stats.rejectedInputs, 1);
  assert.equal(stats.successRate, 1);
  assert.equal(stats.p95Ms, 247);
  const otherAccount = await getArchivedToolExecutionMetrics(accountB);
  assert.equal(otherAccount.items[0]?.calls, 1);
  assert.equal(otherAccount.items[0]?.p95Ms, 17);
  const onDisk = await readFile(path.join(accountA, "tool-timing-window.json"), "utf8");
  assert.doesNotMatch(onDisk, /task-123|workbench|"caller"|"taskId"/u);
});

test("the read-only archive has count-based window boundaries and reports denominators from the original outcomes", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-legacy-timing-metrics-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "tool-timing-window.json");
  const tool = "SyntheticArchivedTool";
  const sample = { tool, timeoutMs: 0, attempts: 1, success: true, idempotencyHit: false };
  const reachesExecution = { ...sample, success: false };
  // Older timing rows may omit optional flags, or use UTC timestamps without milliseconds.
  const original = JSON.stringify([
    { ...sample, timestamp: "2026-06-01T00:00:03.000Z", durationMs: 1, attempts: 0, idempotencyHit: true },
    { ...reachesExecution, timestamp: "2026-06-01T00:00:02.200Z", durationMs: 900, cancelledByCaller: true },
    { ...sample, timestamp: "2026-06-01T00:00:02Z", durationMs: 10 },
    { ...reachesExecution, timestamp: "2026-06-01T00:00:02.300Z", durationMs: 700, attempts: 0, code: "TIMEOUT" },
    { ...reachesExecution, timestamp: "2026-06-01T00:00:02.400Z", durationMs: 600, rejected: true, code: "ENERGY_REVISION" },
    { ...reachesExecution, timestamp: "2026-06-01T00:00:02.500Z", durationMs: 20, timeoutMs: 100, code: "OUTPUT_INVALID" },
    { ...sample, tool: "OtherArchivedTool", timestamp: "2026-06-01T00:00:01Z", durationMs: 40 },
    { ...sample, timestamp: "invalid", durationMs: 40 },
  ]);
  await writeFile(file, original);

  const archived = await getArchivedToolExecutionMetrics(root);
  assert.equal(archived.sampleCount, 7);
  assert.equal(archived.from, "2026-06-01T00:00:01.000Z");
  assert.equal(archived.through, "2026-06-01T00:00:03.000Z");
  const stats = archived.items.find(row => row.tool === tool)!;
  assert.equal(stats.from, "2026-06-01T00:00:02.000Z");
  assert.equal(stats.through, archived.through);
  assert.equal(stats.replayRate, 1 / 6);
  assert.equal(stats.executed, 4);
  assert.equal(stats.reliabilitySamples, 3);
  assert.equal(stats.successRate, 1 / 3);
  assert.equal(stats.latencySamples, 2);
  assert.equal(stats.p95Ms, 20);
  assert.equal(stats.latencyBudgetSamples, 1);
  assert.equal(stats.p95BudgetRatio, 0.2);
  assert.equal(stats.outputRejections, 1);
  assert.equal(stats.outputValidationSamples, 1);
  assert.equal(stats.outputValidationPassRate, 0);
  assert.equal(await readFile(file, "utf8"), original);

  const absent = await getArchivedToolExecutionMetrics(path.join(root, "other-account"));
  assert.equal(absent.available, true);
  assert.equal(absent.sampleCount, 0);
  assert.equal(absent.from, null);
  assert.equal(absent.through, null);
  assert.equal(absent.summary?.outputValidationPassRate, null);
  assert.equal(absent.summary?.successRate, null);
  assert.equal(absent.summary?.p95Ms, null);
  assert.equal(absent.summary?.replayRate, null);
  assert.deepEqual(absent.items, []);

  await writeFile(file, "{}");
  const unavailable = await getArchivedToolExecutionMetrics(root);
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.sampleCount, null);
  recordToolExecution({ ...observation, archiveDirectory: root });
  await flushToolExecutionArchive();
  assert.equal(await readFile(file, "utf8"), "{}", "a broken archive must not be silently replaced");
});

test("summary uses the individual observations and only verified outputs, independent of delivery", async t => {
  t.mock.method(console, "error", () => {});
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-combined-metrics-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const base = { ...observation, archiveDirectory: root, outputValid: true };
  for (let durationMs = 1; durationMs <= 19; durationMs++) recordToolExecution({ ...base, durationMs });
  const other = { ...base, tool: "SyntheticOther", success: false };
  recordToolExecution({ ...other, code: "INTERNAL", durationMs: 20 }); // failed after successful validation
  recordToolExecution({ ...other, code: "OUTPUT_INVALID", outputValid: false, durationMs: 21 });
  recordToolExecution({ ...other, code: "TIMEOUT", outputValid: undefined, durationMs: 22 });
  recordToolExecution({ ...base, idempotencyHit: true, attempts: 0, durationMs: 400 });
  recordToolExecution({ ...other, cancelledByCaller: true, durationMs: 400 });
  recordToolExecution({ ...other, rejected: true, durationMs: 400 });
  const history = await getArchivedToolExecutionMetrics(root);
  assert.equal(history.items.length, 2);
  assert.equal(history.summary?.calls, 25);
  assert.equal(history.summary?.successRate, 19 / 22);
  assert.equal(history.summary?.p95Ms, 21);
  assert.equal(history.summary?.replayRate, 1 / 25);
  assert.equal(history.summary?.outputValidationPassed, 20);
  assert.equal(history.summary?.outputValidationSamples, 21);
  assert.equal(history.summary?.outputValidationPassRate, 20 / 21);
});
