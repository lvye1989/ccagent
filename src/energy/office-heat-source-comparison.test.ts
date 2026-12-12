import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { OfficeHeatSourceComparison } from "./office-heat-source-comparison.js";

const context = { signal: new AbortController().signal, assertCurrent: async () => {} };
const empty = { revision: 0, enabled: false, input: null, result: null, savedAt: null };
const input = {
  basis: "  测试工况  ",
  bins: [{ temperatureC: 0, hours: 1000, averageLoadKw: 200 }],
  existing: { kind: "purchased", pricePerGj: 50 },
  control: { savingPct: 10, sameServiceConfirmed: true, investment: 1000, annualOperatingCost: 0 },
  finance: { analysisYears: 10, discountRatePct: 5 },
};
async function fixture(t: TestContext) {
  const folder = await mkdtemp(path.join(tmpdir(), "ccagent-heat-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return {
    folder, file: path.join(folder, "schemes", "heat-source-comparison.json"),
    store: new OfficeHeatSourceComparison(folder),
  };
}

test("heat source remains opt-in and recomputes from normalized inputs after re-opening", async t => {
  const { folder, file, store } = await fixture(t);
  assert.deepEqual(await store.read(context), empty);
  assert.deepEqual(await readdir(folder), []);
  const first = await store.save({ enabled: true, revision: 0 }, context);
  assert.deepEqual(first, { ...empty, revision: 1, enabled: true, savedAt: first.savedAt });
  const saved = await store.save({ enabled: true, revision: 1, input }, context);
  assert.equal(saved.input?.basis, "测试工况");
  assert.equal(saved.result?.draft, true);
  assert.equal(saved.result?.scenarios[1].annualSaving, 3600);
  assert.ok(!Object.hasOwn(JSON.parse(await readFile(file, "utf8")), "result"));
  const disabled = await store.save({ enabled: false, revision: 2 }, context);
  assert.deepEqual(disabled.result, saved.result);
  assert.deepEqual(await new OfficeHeatSourceComparison(folder).read(context), disabled);
  assert.deepEqual(await new OfficeHeatSourceComparison(path.join(folder, "another-task")).read(context), empty);
});

test("heat source writes serialize by task and recheck cancellation and account before committing", async t => {
  const { folder, store } = await fixture(t);
  const attempts = await Promise.allSettled([store, new OfficeHeatSourceComparison(folder)]
    .map(client => client.save({ revision: 0, enabled: true, input }, context)));
  assert.equal(attempts.filter(item => item.status === "fulfilled").length, 1);
  const conflict = attempts.find(item => item.status === "rejected");
  assert.ok(conflict && conflict.reason.code === "ENERGY_HEAT_SOURCE_REVISION" && conflict.reason.status === 409);
  const request = { revision: 1, enabled: false };
  await assert.rejects(store.save(request, { ...context, signal: AbortSignal.abort() }), { name: "AbortError" });
  let checks = 0;
  await assert.rejects(store.save(request, { ...context, assertCurrent: async () => {
    if (++checks === 3) throw new Error("session changed");
  } }), /session changed/u);
  assert.equal((await store.read(context)).revision, 1);
});

test("heat source rejects forged output and numeric overflow, and never silently resets bad data", async t => {
  const { store, file } = await fixture(t);
  const initial = { revision: 0, enabled: true, input };
  await assert.rejects(store.save({ ...initial, result: {} }, context), { status: 422 });
  const saved = await store.save(initial, context);
  const extreme = { ...input, finance: { analysisYears: 40, discountRatePct: -99.99999999999 } };
  await assert.rejects(store.save({ ...initial, revision: 1, input: extreme }, context), { status: 422 });
  assert.deepEqual(await store.read(context), saved);
  const data = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...data, input: extreme }));
  await assert.rejects(store.read(context), { status: 409, code: "ENERGY_HEAT_SOURCE_STORAGE" });
  await writeFile(file, "{");
  await assert.rejects(store.save(initial, context), { status: 409, code: "ENERGY_HEAT_SOURCE_STORAGE" });
  assert.equal(await readFile(file, "utf8"), "{");
});
