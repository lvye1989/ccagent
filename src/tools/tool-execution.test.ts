import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { energyFinancialIssueFields } from "../energy/office-tool-runtime.js";
import { createToolIdempotencyKey, executeTool, ToolExecutionError, type ToolExecutionDefinition } from "./tool-execution.js";
import { flushToolExecutionArchive, getArchivedToolExecutionMetrics, getToolExecutionMetrics } from "./tool-execution-observability.js";

const base: ToolExecutionDefinition<{ price: number }, { result: number }> = {
  name: "TestEnergyCalculation",
  inputSchema: z.strictObject({ price: z.number().min(0).max(3) }),
  outputSchema: z.strictObject({ result: z.number().nonnegative() }),
  timeoutMs: 2_000,
  retryPolicy: { maxRetries: 3 },
  sideEffectLevel: "read",
  idempotent: true,
  run: input => ({ result: input.price * 10 }),
};
const context = { caller: "test", taskId: "test-measured-task" };

test("rejects malformed and out-of-range input before dispatch", async () => {
  const result = await executeTool({ ...base, run: () => assert.fail("must not dispatch") }, { price: 4 }, context);
  assert(!result.ok);
  assert.equal(result.error.code, "INVALID_INPUT");
  assert.equal(result.error.field, "price");
  assert.match(result.error.message, /3.+4/u);
  assert.equal(result.error.retryable, false);
});

test("deadline aborts the work and does not retry a cancelled operation", async () => {
  let attempts = 0;
  let aborted = false;
  const result = await executeTool({ ...base, name: "TestDeadline", timeoutMs: 25,
    async run(_input, { signal }) {
      attempts++;
      signal.addEventListener("abort", () => { aborted = true; }, { once: true });
      await sleep(2_000, undefined, { signal });
      assert.fail("must not finish after the deadline");
    },
  }, { price: 2 }, context);
  assert(!result.ok);
  assert.equal(result.error.code, "TIMEOUT");
  assert.equal(attempts, 1);
  assert.equal(aborted, true);
});

test("synchronous results past the budget are rejected", async () => {
  const result = await executeTool({ ...base, name: "TestSynchronousDeadline",
    run(_input, { signal }) {
      const until = performance.now() + 18;
      while (performance.now() < until) { /* simulate a CPU-bound dependency */ }
      assert.equal(signal.aborted, false);
      return { result: 20 };
    },
  }, { price: 2 }, { ...context, timeoutMs: 8 });
  assert(!result.ok);
  assert.equal(result.error.code, "TIMEOUT");
});

test("caller aborts and malformed requests do not dilute the actual timeout or validation rates", async t => {
  t.mock.method(console, "error", () => {});
  const archiveDirectory = await mkdtemp(path.join(os.tmpdir(), "energy-agent-timeout-"));
  t.after(() => rm(archiveDirectory, { recursive: true, force: true }));
  const scoped = { ...context, archiveDirectory };
  await executeTool(base, { price: 1 }, { ...scoped, signal: AbortSignal.abort() });
  await executeTool(base, { price: -1 }, scoped);
  await executeTool({ ...base, timeoutMs: 20, async run(_, { signal }) {
    await sleep(2000, undefined, { signal });
    assert.fail("should time out");
  } }, { price: 1 }, scoped);
  await executeTool(base, { price: 1 }, scoped);
  const { summary } = await getArchivedToolExecutionMetrics(archiveDirectory);
  assert.equal(summary?.calls, 4);
  assert.equal(summary?.rejectedInputs, 1);
  assert.equal(summary?.callerCancellations, 1);
  assert.equal(summary?.latencySamples, 2);
  assert.equal(summary?.successRate, 0.5);
  assert.equal(summary?.outputValidationSamples, 1);
  assert.equal(summary?.outputValidationPassRate, 1);
});

test("retryable network failures back off for idempotent calls only", async () => {
  let attempts = 0;
  const ticks: number[] = [];
  const tool = { ...base, name: "TestNetworkRetry", sideEffectLevel: "external" as const,
    run() {
      ticks.push(performance.now());
      if (++attempts === 1) throw Object.assign(new Error("private remote details"), { code: "ECONNRESET" });
      return { result: 20 };
    } };
  assert.deepEqual(await executeTool(tool, { price: 2 }, context), { ok: true, value: { result: 20 }, idempotencyHit: false });
  assert.equal(attempts, 2);
  assert(ticks[1]! - ticks[0]! >= 480);
  attempts = 0;
  const failure = await executeTool({ ...tool, idempotent: false }, { price: 2 }, context);
  assert(!failure.ok);
  assert.equal(failure.error.code, "EXTERNAL_UNAVAILABLE");
  assert.doesNotMatch(failure.error.message, /private remote details/u);
  assert.equal(attempts, 1);
});

test("parallel and persisted write replays return the original receipt", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "energy-tool-receipt-"));
  try {
    let writes = 0;
    const tool = { ...base, name: "TestVersionedExport", sideEffectLevel: "write" as const,
      async run() { writes++; await sleep(30); return { result: 92 }; } };
    const input = { price: 2 };
    const scope = { ...context, idempotencyDirectory: folder, archiveDirectory: path.join(folder, "metrics"),
      idempotencyKey: createToolIdempotencyKey(context.taskId, tool.name, input) };
    const [first, duplicate] = await Promise.all([executeTool(tool, input, scope), executeTool(tool, input, scope)]);
    assert.deepEqual(first, { ok: true, value: { result: 92 }, idempotencyHit: false });
    assert.deepEqual(duplicate, { ok: true, value: { result: 92 }, idempotencyHit: true });
    assert.deepEqual(await executeTool(tool, input, scope), duplicate);
    const history = await getArchivedToolExecutionMetrics(scope.archiveDirectory);
    assert.equal(history.summary?.replayRate, 2 / 3);
    assert.equal(history.summary?.successRate, 1);
    assert.equal(history.summary?.outputValidationSamples, 1);
    assert.equal(history.summary?.outputValidationPassRate, 1);
    const denied = await executeTool(tool, input, { ...scope,
      authorizeReplay: async () => { throw new Error("current platform access was revoked"); } });
    assert.equal(denied.ok, false);
    assert.deepEqual(await executeTool(tool, input, scope), duplicate);
    assert.equal(writes, 1);
    assert.equal((await readdir(folder)).filter(file => file.endsWith(".json")).length, 1);
    const missingKey = await executeTool(tool, input, context);
    assert(!missingKey.ok);
    assert.equal(missingKey.error.field, "idempotencyKey");
    assert.equal(writes, 1);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("unknown write outcomes are fenced across retries", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "energy-tool-unknown-"));
  try {
    let writes = 0;
    const tool = { ...base, name: "TestUnsettledWrite", sideEffectLevel: "write" as const, idempotent: false,
      run() { writes++; throw new Error("private storage error"); } };
    const scope = { ...context, idempotencyKey: "versioned-write", idempotencyDirectory: folder };
    for (const result of [await executeTool(tool, { price: 2 }, scope), await executeTool(tool, { price: 2 }, scope)]) {
      assert(!result.ok);
      assert.equal(result.error.code, "INTERNAL");
      assert.equal(result.executionOutcome, "unknown");
      assert.doesNotMatch(JSON.stringify(result), /private storage error/u);
    }
    assert.equal(writes, 1);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("validates the output before delivery and records a redacted issue", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "energy-tool-output-"));
  try {
    const tool = { ...base, name: "TestInvalidEnergyOutput", run: () => ({ result: -9999 }) };
    const result = await executeTool(tool, { price: 2 }, { ...context, archiveDirectory: folder });
    assert(!result.ok);
    assert.equal(result.error.code, "OUTPUT_INVALID");
    assert.equal(result.error.field, "result");
    assert.doesNotMatch(JSON.stringify(result), /9999/u);
    await flushToolExecutionArchive();
    assert((await readdir(folder)).includes("tool-output-issues.json"));
    const { summary } = await getArchivedToolExecutionMetrics(folder);
    assert.equal(summary?.outputValidationPassRate, 0);
    assert.equal(summary?.outputRejections, 1);
    assert.equal(summary?.successRate, 0);
    assert(getToolExecutionMetrics().some(item => item.tool === tool.name));
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("checks payback within one percent and respects carbon and electricity units", () => {
  const row = { investment: 100, annualNetBenefit: 25, paybackYears: 4.02,
    annualElectricitySavingKwh: 2_000, electricityCarbonFactor: 0.5, annualCarbonReductionTons: 1 };
  assert.deepEqual(energyFinancialIssueFields(row), []);
  assert.deepEqual(energyFinancialIssueFields({ ...row, paybackYears: 4.05, annualCarbonReductionTons: 1000 }),
    [["paybackYears"], ["annualCarbonReductionTons"]]);
});

test("keeps an infeasible result distinct from internal exceptions", async () => {
  const result = await executeTool({ ...base, run: () => { throw new ToolExecutionError("SOLVER_INFEASIBLE"); } }, { price: 2 }, context);
  assert(!result.ok);
  assert.equal(result.error.code, "SOLVER_INFEASIBLE");
  assert.equal(result.error.retryable, false);
});
