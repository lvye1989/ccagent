import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { OfficeProjectExecution } from "./office-project-execution.js";
import { OfficeFinancialActuals, reportingDay } from "./office-rsi-actuals.js";

const context = { actor: "reviewer" };
const input = { id: "00000000-0000-4000-8000-000000000003", fingerprint: "a".repeat(64),
  origin: "actual", metric: "netBenefit", amount: -17.23, sourceDate: "2025-02-05", sourceRef: "FIN-PRIVATE" };

async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rsi-realized-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const meter = { id: input.id, recordFingerprint: input.fingerprint,
    schemeId: "00000000-0000-4000-8000-000000000001", schemeFingerprint: "b".repeat(64), candidateId: "C2",
    approval: { approvedAt: "2025-02-04T00:00:00.000Z", origin: "actual" },
    result: { status: "ready", periodStart: "2025-01-01", periodEnd: "2025-01-31" },
  } as Awaited<ReturnType<OfficeProjectExecution["readSettlement"]>>;
  const ledger = new OfficeFinancialActuals(dir, async () => meter);
  return { ledger, meter, file: path.join(dir, input.id + ".actuals.json") };
}

test("only explicit observed financial results with period evidence can enter the ledger", async t => {
  const { ledger, meter } = await fixture(t);
  for (const override of [{ origin: undefined }, { origin: "simulated" }, { origin: "synthetic" }, { sample: true },
    { sourceRef: " " }, { amount: null }, { amount: 1.001 }, { amount: -1, metric: "cashReceived" },
    { amount: "20" }, { currency: "USD" }, { formula: "x" }, { periodStart: "2001-01-01" }]) {
    await assert.rejects(ledger.record({ ...input, ...override }, context), { code: "ENERGY_ACTUAL_INPUT" });
  }
  for (const sourceDate of ["2025-01-30", "2090-01-01"]) {
    await assert.rejects(ledger.record({ ...input, sourceDate }, context), { code: "ENERGY_ACTUAL_DATE" });
  }
  assert.equal(reportingDay(new Date("2025-01-31T16:00:00Z")), "2025-02-01");
  await assert.rejects(ledger.record({ ...input, fingerprint: "f".repeat(64) }, context), { code: "ENERGY_ACTUAL_VERSION" });
  let calls = 0;
  await assert.rejects(ledger.record(input, { ...context, assertCurrent: async () => {
    if (++calls === 2) throw Error("revoked");
  } }), /revoked/);
  meter.approval = undefined;
  await assert.rejects(ledger.record(input, context), { code: "ENERGY_ACTUAL_VERSION" });
  assert.deepEqual(await ledger.read(meter), []);
});

test("actuals keep explicit zero distinct from absence, reject conflicting writes and detect damaged or transplanted evidence", async t => {
  const { ledger, meter, file } = await fixture(t);
  const saved = await ledger.record(input, context);
  assert.equal(saved.amount, -17.23);
  assert.equal((await ledger.read(meter)).length, 1);
  await assert.rejects(ledger.record({ ...input, amount: 10 }, context), { code: "ENERGY_ACTUAL_CONFLICT" });
  await ledger.record({ ...input, metric: "cashReceived", sourceRef: "BANK", amount: 0 }, context);
  assert.deepEqual((await ledger.read(meter)).map(row => row.amount), [-17.23, 0]);
  for (const other of [{ candidateId: "C1" }, { schemeFingerprint: "0".repeat(64) }, { recordFingerprint: "9".repeat(64) }]) {
    await assert.rejects(ledger.read({ ...meter, ...other }), { code: "ENERGY_ACTUAL_LEDGER" });
  }
  const damaged = (await readFile(file, "utf8")).replace("-17.23", "12345");
  await writeFile(file, damaged);
  await assert.rejects(ledger.record(input, context), { code: "ENERGY_ACTUAL_LEDGER" });
  assert.equal(await readFile(file, "utf8"), damaged);
});
