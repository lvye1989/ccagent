import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { getArchivedToolExecutionMetrics } from "../tools/tool-execution-observability.js";
import { EnergyError, RetryableEnergyError } from "./energy-error.js";
import { calculateLightingOptimization, reviewLightingOptimizationInputs } from "./lighting-optimization.js";
import { calculateMonitoringPlatform, reviewMonitoringPlatformInputs } from "./monitoring-platform.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import { monitoringPlatformTool } from "./office-measurement-inputs.js";
import { OfficeMeasurementService } from "./office-measurement-service.js";
import { evaluateEnergy } from "./office-proposal-evaluation.js";
import { officeConfirmedToolArchive, officeToolMetrics, recordToolOutcome, runOfficeToolCalculation,
  validateOfficeToolResult } from "./office-tool-runtime.js";
import type { Context } from "./office-workbench-input.js";
import { RainfallDatabase } from "./rainfall-database.js";
import { calculateRainwater, reviewRainwaterInputs } from "./rainwater.js";
import { calculateSolarPv, reviewSolarPvInputs } from "./solar-pv.js";
import { officeTemplate } from "./template.js";
import { calculateTransformerEfficiency, reviewTransformerEfficiencyInputs } from "./transformer-efficiency.js";
import { calculateWaterSaving, defaultWaterSavingInputs } from "./water-saving.js";

async function workspace(t: TestContext) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ccagent-office-runtime-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

const rainInputs = reviewRainwaterInputs({
  mode: "known", city: "试点市", baselineM3: 100, targetRatePct: 10,
  unitAnnualM3: 5, unitCost: 1500, maxUnits: 8,
});

function draft(): StoredEnergy {
  return {
    state: { revision: 7, values: { projectName: "测试项目" }, edits: {}, exhibits: [], messages: [],
      conflicts: [], sources: [], savedAt: null,
      rainwater: { id: "rain-test", revision: 2, status: "review", inputs: rainInputs, sources: {} } },
    evidence: {}, provenance: {},
  };
}

const confirm = { op: "confirm", id: "rain-test", rainwaterRevision: 2 };
const active: Context = { signal: new AbortController().signal, assertCurrent: async () => {} };

async function measurement(t: TestContext) {
  const folder = await workspace(t);
  const file = path.join(folder, "draft.json");
  const completedFiles = new Set<bigint>();
  const read = async (): Promise<StoredEnergy> => {
    const stored: StoredEnergy = JSON.parse(await readFile(file, "utf8"));
    // Each atomic write replaces the file, even if the payload and revision are identical.
    if (stored.state.rainwater?.status === "done") completedFiles.add((await stat(file, { bigint: true })).ino);
    return stored;
  };
  const write = (value: StoredEnergy) => withFileTransaction(file, () => writeJsonAtomically(file, value));
  await write(draft());
  const rainfall = new RainfallDatabase(path.join(folder, "rainfall.json"), folder);
  const archive = officeConfirmedToolArchive(path.join(folder, "account"));
  const service = new OfficeMeasurementService(file, rainfall, read, async ({ state }) => ({
    state, rainwater: state.rainwater, template: officeTemplate, products: [], surveyFields: [],
    surveySources: {}, ...evaluateEnergy(state.values),
  }), archive);
  return { service, read, write, completedFiles, archive };
}

test("two concurrent confirms commit one revision and a subsequent replay returns the same result", { timeout: 10_000 }, async t => {
  const { service, read, completedFiles, archive } = await measurement(t);
  const outcomes: unknown[] = [];
  const events = channel("ccagent.energy.tool");
  const observe = (event: unknown) => { outcomes.push(event); };
  events.subscribe(observe);
  t.after(() => { events.unsubscribe(observe); });

  // Both callers must finish calculating the same revision before either can take the file lock.
  let arrivals = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const ctx: Context = { ...active, commitMeasurement: async commit => {
    if (++arrivals === 2) release();
    await ready;
    return commit();
  } };
  const run = () => service.dispatch("rainwater", confirm, ctx);
  const [first, second] = await Promise.all([run(), run()]);
  const replay = await run();
  assert.equal(arrivals, 2);
  const { state } = await read();
  assert.equal(completedFiles.size, 1);
  assert.equal(state.revision, 8);
  assert.equal(state.rainwater?.revision, 3);
  assert.equal(state.rainwater?.status, "done");
  assert.equal(state.rainwater?.result?.investment, 3000);
  for (const result of [first, second, replay]) {
    assert.equal(result?.state.revision, 8);
    assert.deepEqual(result?.rainwater?.result, state.rainwater?.result);
  }
  assert.deepEqual(outcomes.map(event => (event as { outcome: string }).outcome).sort(), ["completed", "duplicate", "duplicate"]);
  assert.doesNotMatch(JSON.stringify(outcomes), /测试项目|试点市|rain-test/u);
  const { items } = await getArchivedToolExecutionMetrics(archive);
  const timing = items.find(item => item.tool === "rainwater");
  assert.deepEqual([timing?.calls, timing?.executed, timing?.succeeded, timing?.idempotencyHits], [3, 1, 1, 2]);
  assert.equal(timing?.successRate, 1);
  assert.equal(timing?.outputValidationSamples, 1);
  assert.equal(timing?.outputValidationPassRate, 1);
  assert.equal(timing?.replayRate, 2 / 3);
  assert.ok(timing?.p95Ms !== null && timing?.p95Ms !== undefined);
  const raw = await readFile(path.join(archive, "tool-timing-window.json"), "utf8");
  assert.doesNotMatch(raw, /测试项目|试点市|rain-test|"taskId"|"caller"|"inputs"|"result"/u);
  const other = officeConfirmedToolArchive(path.resolve(archive, "..", "..", "..", "other-account"));
  assert.deepEqual((await getArchivedToolExecutionMetrics(other)).items, []);
});

test("aborting after calculation and before commit leaves the reviewed card untouched", async t => {
  const { service, read, archive } = await measurement(t);
  const controller = new AbortController();
  const before = await read();
  await assert.rejects(service.dispatch("rainwater", confirm, {
    ...active, signal: controller.signal,
    commitMeasurement: async commit => { controller.abort(); return commit(); },
  }), { name: "AbortError" });
  assert.deepEqual(await read(), before);
  const timing = (await getArchivedToolExecutionMetrics(archive)).items.find(item => item.tool === "rainwater");
  assert.equal(timing?.callerCancellations, 1);
  assert.equal(timing?.failed, 0);
  assert.equal(timing?.p95Ms, null);
});

test("a card cancellation wins over its in-flight confirmation", async t => {
  const { service, read } = await measurement(t);
  await assert.rejects(service.dispatch("rainwater", confirm, {
    ...active, commitMeasurement: async commit => {
      await service.dispatch("rainwater", { ...confirm, op: "cancel" }, active);
      return commit();
    },
  }), { code: "ENERGY_REVISION", status: 409 });
  const { state } = await read();
  assert.equal(state.revision, 8);
  assert.equal(state.rainwater?.status, "cancelled");
  assert.equal(state.rainwater?.result, undefined);
});

test("a concurrent draft edit rejects the stale calculation without overwriting any newer fields", async t => {
  const { service, read, write, archive } = await measurement(t);
  const edited = await read();
  edited.state.values.projectName = "其他页面已修改";
  edited.state.revision++;
  await assert.rejects(service.dispatch("rainwater", confirm, {
    ...active, commitMeasurement: async commit => { await write(edited); return commit(); },
  }), { code: "ENERGY_REVISION", status: 409 });
  assert.deepEqual(await read(), edited);
  const timing = (await getArchivedToolExecutionMetrics(archive)).items.find(item => item.tool === "rainwater");
  assert.equal(timing?.rejectedRequests, 1);
  assert.equal(timing?.failed, 0);
  assert.equal(timing?.p95Ms, null);
  assert.match(await readFile(path.join(archive, "tool-timing-window.json"), "utf8"), /"code": "ENERGY_REVISION"/u);
});

test("a failed output check prevents commit, preserves the review and counts as a failed execution", async t => {
  const { service, read, write, archive } = await measurement(t);
  const reviewed = await read();
  const inputs = reviewMonitoringPlatformInputs({ meterRows: [{ id: "meter1", target: 10, installed: 7 }] });
  reviewed.state.monitoringPlatform = { id: "meters", revision: 1, status: "review", inputs, sources: {} };
  await write(reviewed);
  const before = await read();
  const invalid = calculateMonitoringPlatform(inputs);
  invalid.investment.total = -1;
  t.mock.method(monitoringPlatformTool, "calculate", () => invalid);
  await assert.rejects(service.dispatch("monitoring-platform", {
    op: "confirm", id: "meters", monitoringPlatformRevision: 1,
  }, { ...active, commitMeasurement: async () => assert.fail("Invalid output reached the commit step") }),
  { code: "ENERGY_TOOL_OUTPUT", status: 500 });
  assert.deepEqual(await read(), before);
  const metrics = officeToolMetrics().find(row => row.tool === "monitoring-platform");
  assert.equal(metrics?.executed, 1);
  assert.equal(metrics.successRate, 0);
  const timing = (await getArchivedToolExecutionMetrics(archive)).items.find(item => item.tool === "monitoring-platform");
  assert.equal(timing?.outputRejections, 1);
  assert.equal(timing?.outputValidationSamples, 1);
  assert.equal(timing?.outputValidationPassRate, 0);
  assert.equal(timing?.failed, 1);
  const issues = JSON.parse(await readFile(path.join(archive, "tool-output-issues.json"), "utf8"));
  assert.deepEqual(issues.map(({ tool, code, fields }: { tool: string; code: string; fields: string[] }) => ({ tool, code, fields })),
    [{ tool: "monitoring-platform", code: "ENERGY_TOOL_OUTPUT", fields: [] }]);
});

test("a confirmation retries a transient calculation before its only commit", async t => {
  const { service, read, write, archive } = await measurement(t);
  const stored = await read();
  const inputs = reviewMonitoringPlatformInputs({ meterRows: [{ id: "meter1", target: 10, installed: 7 }] });
  stored.state.monitoringPlatform = { id: "retry-card", revision: 1, status: "review", inputs, sources: {} };
  await write(stored);

  let attempts = 0;
  let commits = 0;
  t.mock.method(monitoringPlatformTool, "calculate", () => {
    if (++attempts === 1) throw new RetryableEnergyError("队列繁忙", 503, "ENERGY_SOLVER_BUSY");
    return calculateMonitoringPlatform(inputs);
  });
  const request = { op: "confirm", id: "retry-card", monitoringPlatformRevision: 1 };
  const ctx: Context = { ...active, commitMeasurement: async commit => {
    assert.deepEqual(await read(), stored);
    commits++;
    return commit();
  } };
  const confirmed = await service.dispatch("monitoring-platform", request, ctx);
  assert.equal(confirmed?.state.monitoringPlatform?.status, "done");
  assert.deepEqual(await service.dispatch("monitoring-platform", request, ctx), confirmed);
  assert.equal(attempts, 2);
  assert.equal(commits, 1);
  const timing = (await getArchivedToolExecutionMetrics(archive)).items.find(item => item.tool === "monitoring-platform");
  assert.deepEqual([timing?.succeeded, timing?.retries, timing?.idempotencyHits], [1, 1, 1]);
});

test("a cancelled confirmation cannot commit even if the calculation returns later", async t => {
  const { service, read, write } = await measurement(t);
  const stored = await read();
  const inputs = reviewMonitoringPlatformInputs({ meterRows: [{ id: "meter1", target: 10, installed: 7 }] });
  stored.state.monitoringPlatform = { id: "late-card", revision: 1, status: "review", inputs, sources: {} };
  await write(stored);

  const controller = new AbortController();
  let begin!: (signal: AbortSignal) => void;
  let finish!: (value: ReturnType<typeof calculateMonitoringPlatform>) => void;
  const started = new Promise<AbortSignal>(resolve => { begin = resolve; });
  const calculation = new Promise<ReturnType<typeof calculateMonitoringPlatform>>(resolve => { finish = resolve; });
  t.mock.method(monitoringPlatformTool, "calculate", (_inputs: typeof inputs, signal: AbortSignal) => {
    begin(signal);
    return calculation;
  });
  const pending = service.dispatch("monitoring-platform", {
    op: "confirm", id: "late-card", monitoringPlatformRevision: 1,
  }, { ...active, signal: controller.signal, commitMeasurement: async () => assert.fail("Cancelled calculation reached commit") });
  const childSignal = await started;
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(childSignal.aborted, true);
  finish(calculateMonitoringPlatform(inputs));
  assert.deepEqual(await read(), stored);
});

test("the execution deadline bounds the wait and aborts unfinished calculations", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let childSignal: AbortSignal | undefined;
  let finish!: () => void;
  const calculation = new Promise<void>(resolve => { finish = resolve; });
  const pending = runOfficeToolCalculation(signal => {
    childSignal = signal;
    return calculation;
  }, { timeoutMs: 1000 });
  t.mock.timers.tick(1001);
  await assert.rejects(pending, { code: "ENERGY_TOOL_TIMEOUT", status: 504 });
  assert.equal(childSignal?.aborted, true);
  finish();
});

test("bounded retries honor the execution deadline and ordinary failures never retry", async t => {
  let attempts = 0;
  const busy = new RetryableEnergyError("队列繁忙", 503, "ENERGY_SOLVER_BUSY");
  await assert.rejects(runOfficeToolCalculation(() => {
    attempts++;
    throw busy;
  }), { code: "ENERGY_SOLVER_BUSY" });
  assert.equal(attempts, 3);

  attempts = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = runOfficeToolCalculation(() => {
    attempts++;
    throw busy;
  }, { timeoutMs: 20 });
  t.mock.timers.tick(21);
  await assert.rejects(pending, { code: "ENERGY_TOOL_TIMEOUT" });
  t.mock.timers.reset();
  assert.equal(attempts, 1);

  attempts = 0;
  const failed = new EnergyError("模型无效", 503, "ENERGY_SOLVER_FAILED");
  await assert.rejects(runOfficeToolCalculation(() => {
    attempts++;
    throw failed;
  }), { code: "ENERGY_SOLVER_FAILED" });
  assert.equal(attempts, 1);
});

test("all six tools validate physical bounds, non-negative costs and finite nested outputs", async () => {
  const { state } = draft();
  const done = { id: "test", revision: 3, status: "done", sources: {} } as const;
  const bad = { code: "ENERGY_TOOL_OUTPUT" };
  assert.throws(() => validateOfficeToolResult("rainwater", state), bad);
  const reuse = calculateRainwater(rainInputs);
  state.rainwater = { ...done, inputs: rainInputs, result: reuse };
  validateOfficeToolResult("rainwater", state);
  reuse.items[0]!.subtotal = Number.NaN;
  assert.throws(() => validateOfficeToolResult("rainwater", state), bad);
  reuse.items[0]!.subtotal = reuse.investment;
  reuse.annualReuseM3 = rainInputs.baselineM3 + 1;
  assert.throws(() => validateOfficeToolResult("rainwater", state), bad);

  const lamps = reviewLightingOptimizationInputs({
    baselineKwh: 40, electricityPrice: 1,
    groups: [{ id: "zone", name: "走廊", count: 1, beforeW: 40, candidates: [
      { id: "led", name: "灯", afterW: 20, unitCost: 50, quantity: 1 },
    ] }],
  });
  const lighting = await calculateLightingOptimization(lamps);
  state.lightingOptimization = { ...done, inputs: lamps, result: lighting };
  validateOfficeToolResult("lighting-optimization", state);
  lighting.annualSavingKwh = lighting.baselineKwh + 1;
  assert.throws(() => validateOfficeToolResult("lighting-optimization", state), bad);

  const waterInputs = { ...defaultWaterSavingInputs, targetRatePct: 0 };
  const water = await calculateWaterSaving(waterInputs);
  state.waterSaving = { ...done, inputs: waterInputs, defaults: waterInputs, result: water };
  validateOfficeToolResult("water-saving", state);
  water.annualSavingM3 = waterInputs.baselineM3 + 1;
  assert.throws(() => validateOfficeToolResult("water-saving", state), bad);

  const pv = reviewSolarPvInputs({ solarRoofCapacityKw: "40", solarRoofUnitCost: "1.9" });
  const solar = calculateSolarPv(pv);
  state.solarPv = { ...done, inputs: pv, result: solar };
  validateOfficeToolResult("solar-pv", state);
  solar.calculations.solarSelfUseKwh!.value = solar.calculations.solarGenerationKwh!.value! + 1;
  assert.throws(() => validateOfficeToolResult("solar-pv", state), bad);

  const meters = reviewMonitoringPlatformInputs({ meterRows: [{ id: "meter1", target: 10, installed: 7 }] });
  const platform = calculateMonitoringPlatform(meters);
  state.monitoringPlatform = { ...done, inputs: meters, result: platform };
  validateOfficeToolResult("monitoring-platform", state);
  platform.investment.total = -1;
  assert.throws(() => validateOfficeToolResult("monitoring-platform", state), bad);

  const units = reviewTransformerEfficiencyInputs({ transformerInvestment: "4.64 万元" });
  const transformer = calculateTransformerEfficiency(units);
  state.transformerEfficiency = { ...done, inputs: units, result: transformer };
  validateOfficeToolResult("transformer-efficiency", state);
  transformer.calculations.transformerInvestmentUsed!.value = -1;
  assert.throws(() => validateOfficeToolResult("transformer-efficiency", state), bad);
});

test("metrics count only executed attempts in success rate and P95 and retain 256 recent requests", () => {
  const tool = "solar-pv";
  const metrics = () => officeToolMetrics().find(row => row.tool === tool)!;
  for (const outcome of ["cancelled", "duplicate", "rejected"] as const) recordToolOutcome(tool, performance.now(), outcome);
  assert.deepEqual(metrics(), { tool, requests: 3, executed: 0, completed: 0, successRate: null, p95Ms: null });
  for (let count = 0; count < 19; count++) recordToolOutcome(tool, performance.now(), "completed");
  const expectedP95 = metrics().p95Ms;
  assert.ok(expectedP95 !== null && expectedP95 >= 0);
  recordToolOutcome(tool, performance.now() - 60_000, "failed", "ENERGY_TOOL_OUTPUT");
  assert.deepEqual(metrics(), { tool, requests: 23, executed: 20, completed: 19, successRate: 0.95, p95Ms: expectedP95 });
  for (let count = 0; count < 256; count++) recordToolOutcome(tool, performance.now(), "duplicate");
  assert.deepEqual(metrics(), { tool, requests: 256, executed: 0, completed: 0, successRate: null, p95Ms: null });
});

function observations(mm: number) {
  const rows = Array.from({ length: 365 }, (_, day) => new Date(Date.UTC(2025, 0, day + 1)).toISOString().slice(0, 10) + "," + mm);
  return { city: "试点市", aliases: ["甲省试点市"], label: "测试数据", location: "代表站", csv: ["date,mm", ...rows].join("\n") };
}

test("rainfall queries, aliases and profiles never expose mutable cached records", async t => {
  const folder = await workspace(t);
  const db = new RainfallDatabase(path.join(folder, "rainfall.json"), folder);
  const { item } = await db.upload(observations(1), active);
  for (const city of [item.city, "北京市"]) {
    const id = (await db.read({ city })).datasetId!;
    const [detail, profile] = await Promise.all([db.query({ id }), db.read({ city })]);
    const expected = structuredClone({ detail, profile });
    detail.item!.aliases.push("污染别名");
    detail.days![0]!.mm = -10;
    detail.annual![0]!.mm = -20;
    profile.days[0]!.mm = -30;
    profile.years.length = 0;
    assert.deepEqual(await db.query({ id }), expected.detail);
    assert.deepEqual(await db.read({ city }), expected.profile);
  }
});

test("rainfall cache sees same-size atomic replacement by another process and a later upload", async t => {
  const folder = await workspace(t);
  const file = path.join(folder, "rainfall.json");
  const other = path.join(folder, "replacement.json");
  const db = new RainfallDatabase(file, folder);
  const { item: replacement } = await new RainfallDatabase(other, folder).upload(observations(2), active);
  const { item } = await db.upload(observations(1), active);
  const input = { city: item.city };
  assert.equal((await db.read(input)).days[0]!.mm, 1);
  assert.equal((await stat(file)).size, (await stat(other)).size);
  await rename(other, file);
  assert.equal((await db.read(input)).days[0]!.mm, 2);
  assert.equal((await db.query({ id: replacement.id })).annual![0]!.mm, 730);
  await assert.rejects(db.query({ id: item.id }), { code: "ENERGY_RAINFALL_NOT_FOUND" });
  await db.upload(observations(3), active);
  assert.equal((await db.read(input)).days[0]!.mm, 3);
});
