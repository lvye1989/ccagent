import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { DecisionCalibrationSample } from "./office-decision-calibration.js";
import type { OfficePortfolioRun } from "./office-portfolio-review.js";
import { OfficeCustomerOutcomes } from "./office-project-feedback.js";
import { read } from "xlsx";
import { analyzeRsi, type Archive } from "./office-rsi-analysis.js";
import { decisionEvent } from "./office-rsi-archive.js";
import { rsiWorkbook } from "./office-rsi-excel.js";
import type { Exposure } from "./office-rsi-review.js";
import { evaluateRsi } from "./office-rsi-eval.js";
import { runRegression } from "./office-rsi-gate.js";
import { captureRsi, readRsi, rsiDigest } from "./office-rsi-journal.js";
import { OfficePolicyRegistry } from "./office-rsi-policy.js";
import { reportPreflightMetrics } from "./report-checklist.js";

const key = { scope: "technical", backend: "rule", model: "synthetic", policyVersion: "energy-scheme-v1" } as const;
const context = { actor: "private-administrator" };
const authorize = async () => {};
const signal = new AbortController().signal;
const series = (n: number, model: string = key.model): DecisionCalibrationSample[] =>
  Array.from({ length: n }, (_, i) => {
    const high = i % 4 !== 0;
    return { ...key, model, id: "00000000-0000-4000-8000-" + String(i).padStart(12, "0"), project: "private-project-" + i,
      observedAt: new Date(Date.UTC(2024, 0, 1 + i)).toISOString(), choiceProbability: high ? 0.85 : 0.55,
      acceptanceProbability: high ? 0.79 : 0.21, customerAccepted: high, engineerAgreed: high };
  });

async function setup(t: TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rsi-policy-"));
  const file = path.join(dir, "customer-outcomes.json");
  const env = { CCAGENT_ENERGY_RSI_AUTO: process.env.CCAGENT_ENERGY_RSI_AUTO, CCAGENT_LEARNING_AUTO: process.env.CCAGENT_LEARNING_AUTO };
  for (const name of Object.keys(env)) delete process.env[name];
  t.after(async () => {
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  return { file, dir, registry: new OfficePolicyRegistry(file), store: new OfficeCustomerOutcomes(file) };
}

test("the pinned regression gate rejects drift in every suite and evaluation errors without polluting report metrics", async t => {
  const { dir } = await setup(t);
  const before = reportPreflightMetrics();
  const good = await captureRsi(dir, () => runRegression());
  assert.deepEqual(good.failures, []);
  assert.deepEqual(reportPreflightMetrics(), before);
  for await (const event of readRsi(dir, signal)) assert.fail("synthetic event leaked: " + event.kind);
  for (const name of ["extraction", "routing", "calibration", "reports"] as const) {
    const gate = await runRegression(async () => {
      const report = await evaluateRsi();
      if (name === "routing") report.routing.tools.falseStarts++;
      else if (name === "reports") report.reports.falseBlocks++;
      else if (name === "calibration") report.calibration.status = "holdout_failed";
      else report.extraction.digest = "changed";
      return report;
    });
    assert.deepEqual(gate.failures, [name]);
  }
  assert.deepEqual((await runRegression(async () => { throw Error("broken evaluator"); })).failures, ["evaluation"]);
});

test("only validated scoped fits score, and degrading holdout automatically restores manual review for the affected group", async t => {
  const { registry, file } = await setup(t);
  const rows = series(60), other = series(60, "other");
  const first = await registry.synchronize([...rows, ...other]);
  assert.equal(first.policy.mode, "auto");
  const score = first.score(key, 0.85, 0.79, "new");
  assert.equal(score?.confidence, 1);
  assert.equal(first.score(key, 0.85, 0.79), undefined);
  assert.equal(first.score(key, 0.85, 0.79, rows[0]!.project), undefined);
  assert.equal(first.score({ ...key, scope: "financial" }, 0.85, 0.79, "new"), undefined);
  assert.equal(first.score(key, 0.95, 0.79, "new"), undefined);
  assert.equal(first.groups.find(row => row.key.includes("synthetic"))?.release.calibration, score?.version);
  const reopened = new OfficePolicyRegistry(file);
  assert.deepEqual((await reopened.synchronize([...rows, ...other])).policy, first.policy);
  const failed = series(90).map((row, i) => i < 60 ? row : { ...row, customerAccepted: !row.customerAccepted });
  const rolled = await reopened.synchronize([...failed, ...other]);
  assert.equal(rolled.score(key, 0.85, 0.79, "new"), undefined);
  assert.ok(rolled.score({ ...key, model: "other" }, 0.85, 0.79, "new"));
  assert.equal(rolled.policy.revision, first.policy.revision + 1);
  const event = rolled.policy.history.at(-1)!;
  assert.equal(event.reason, "holdout_failed");
  assert.equal(event.from.calibration, score!.version);
  assert.equal(event.to.calibration, null);
  const sparse = await reopened.synchronize(other.slice(0, 15));
  assert.equal(sparse.policy.history.at(-1)?.reason, "insufficient_projects");
  assert.equal(sparse.score({ ...key, model: "other" }, 0.85, 0.79, "new"), undefined);
});

test("regression failure revokes both live strategies, persists quarantine and requires a clean authorized recheck", async t => {
  const { file } = await setup(t);
  const rows = [...series(60), ...series(40, "shift").map((row, i) => ({ ...row, customerAccepted: i >= 10, engineerAgreed: i >= 10 }))];
  const shifted = { ...key, model: "shift" };
  let failing = true;
  const registry = new OfficePolicyRegistry(file, async () => {
    const report = await evaluateRsi();
    if (failing) report.reports.missed++;
    return report;
  });
  const live = await new OfficePolicyRegistry(file).synchronize(rows);
  assert.ok(live.score(key, 0.85, 0.79, "new"));
  assert.equal(live.recall(shifted, "new")?.projects, 10);
  const stopped = await registry.synchronize(rows);
  assert.equal(stopped.policy.mode, "quarantined");
  assert.deepEqual(stopped.policy.gate?.failures, ["reports"]);
  assert.equal(stopped.score(key, 0.85, 0.79, "new"), undefined);
  assert.equal(stopped.recall(shifted, "new")?.projects, 40);
  assert.equal(stopped.policy.history.at(-1)?.reason, "regression");
  const resume = (revision: number) => ({ ...context, authorize, body: { action: "resume", revision } });
  await assert.rejects(registry.synchronize(rows, resume(stopped.policy.revision)), { code: "ENERGY_RSI_BLOCKED" });
  failing = false;
  const clean = await new OfficePolicyRegistry(file).synchronize(rows);
  assert.equal(clean.policy.mode, "quarantined");
  assert.equal(clean.score(key, 0.85, 0.79, "new"), undefined);
  const restored = await registry.synchronize(rows, resume(clean.policy.revision));
  assert.ok(restored.score(key, 0.85, 0.79, "new"));
  assert.equal(restored.recall(shifted, "new")?.projects, 10);
  assert.equal(restored.recall(shifted, "private-project-39")?.projects, 39);
  process.env.CCAGENT_ENERGY_RSI_AUTO = "0";
  const disabled = await registry.synchronize(rows);
  assert.equal(disabled.policy.mode, "disabled");
  assert.equal(disabled.score(key, 0.85, 0.79, "new"), undefined);
  assert.equal(disabled.recall(shifted, "new")?.projects, 40);
});

test("admin controls are closed, reauthorized and serialized against stale or concurrent updates", async t => {
  const { file, store } = await setup(t);
  const first = await store.calibration();
  const pause = { action: "pause", revision: first.policy.revision };
  for (const field of ["formula", "thresholds", "acceptance", "prompt", "route", "calibration", "active", "baseline", "code"]) {
    await assert.rejects(store.controlPolicy({ ...pause, [field]: "unsafe" }, context), { code: "ENERGY_RSI_CONTROL" });
  }
  await assert.rejects(store.controlPolicy({ ...pause, action: "publish" }, context), { code: "ENERGY_RSI_CONTROL" });
  let authorizations = 0;
  await assert.rejects(store.controlPolicy(pause, { ...context, assertCurrent: async () => {
    if (++authorizations === 2) throw Error("revoked");
  } }), /revoked/);
  assert.equal((await store.calibration()).policy.revision, first.policy.revision);
  const retry = new OfficeCustomerOutcomes(file);
  const concurrent = await Promise.allSettled([store.controlPolicy(pause, context), retry.controlPolicy(pause, context)]);
  assert.equal(concurrent.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(concurrent.find(r => r.status === "rejected")?.reason.code, "ENERGY_RSI_CHANGED");
  assert.equal((await retry.calibration()).policy.mode, "paused");
  await assert.rejects(store.commitPolicyUse(first.policy, async () => assert.fail("stale write")), { code: "ENERGY_RSI_CHANGED" });
  const isolated = new OfficeCustomerOutcomes(path.join(file + "-other", "customer-outcomes.json"));
  assert.equal((await isolated.calibration()).policy.mode, "auto");
  assert.doesNotMatch(await readFile(file + ".rsi-v1.json", "utf8"), /private-administrator|private-project/);
});

test("damaged or expanded registry cannot authorize a fit or silently overwrite the original", async t => {
  const { file, registry } = await setup(t);
  const rows = series(60);
  await registry.synchronize(rows);
  const target = file + ".rsi-v1.json";
  const { state } = JSON.parse(await readFile(target, "utf8"));
  for (const forged of [{ state, checksum: "0".repeat(64) }, { state: { ...state, formula: "untrusted" },
    checksum: rsiDigest({ ...state, formula: "untrusted" }) }]) {
    const data = JSON.stringify(forged);
    await writeFile(target, data);
    const result = await registry.synchronize(rows);
    assert.equal(result.policy.mode, "unavailable");
    assert.equal(result.score(key, 0.85, 0.79, "new"), undefined);
    assert.equal(await readFile(target, "utf8"), data);
  }
});

test("verified imports trigger automatic release and rollback before the next lookup, preview and retries are inert", async t => {
  const { store, file } = await setup(t);
  const runs = new Map<string, OfficePortfolioRun>();
  const observations = series(50).map((row, i) => {
    const accepted = i >= 10 && i < 40;
    const run = { id: row.id, fingerprint: "c".repeat(64), baseline: { approvalFingerprint: "a".repeat(64),
      projectData: { fields: [{ id: "projectName", value: row.project }] } },
      approval: { approvedAt: "2023-01-01T00:00:00Z", scope: key.scope, candidateId: accepted ? "A" : "B" },
      review: { ranking: [{ id: "A" }, { id: "B" }], decision: { scope: key.scope, status: "evaluated",
        result: { ...key, choice: "A", acceptanceProbability: 0.6, rows: [{ candidateId: "A", probability: 0.8 },
          { candidateId: "B", probability: 0.2 }] } } } } as unknown as OfficePortfolioRun;
    runs.set(row.id, run);
    return { origin: "actual", id: row.id, fingerprint: run.fingerprint, candidateId: "A", accepted, observedAt: row.observedAt, sourceRef: "private-reference" };
  });
  const submit = (start: number, end: number, mode = "apply") => store.importHistorical({
    mode, observations: observations.slice(start, end) }, context, async id => runs.get(id)!);
  const read = async () => JSON.parse(await readFile(file + ".rsi-v1.json", "utf8")).state;
  await submit(0, 40, "preview");
  await assert.rejects(read(), { code: "ENOENT" });
  await submit(0, 40);
  const promoted = await read();
  assert.equal(promoted.history.at(-1).to.retrieval, "recent-v2");
  const current = await store.calibration();
  assert.equal(current.recall(key, "new")?.projects, 10);
  await store.commitPolicyUse(current.policy, async () => {});
  await submit(0, 40);
  assert.deepEqual(await read(), promoted);
  await submit(40, 41);
  assert.equal((await read()).revision, current.policy.revision);
  await assert.rejects(store.commitPolicyUse(current.policy, async () => assert.fail("stale sample snapshot")),
    { code: "ENERGY_RSI_CHANGED" });
  await submit(41, 50);
  const rollback = await read();
  assert.equal(rollback.history.at(-1).reason, "outcomes");
  assert.equal(rollback.history.at(-1).to.retrieval, "history-v1");
  const result = await store.calibration();
  assert.equal(result.recall(key, "new")?.projects, 50);
  // Excluding a recent project must not re-enable a version the workspace already revoked.
  assert.equal(result.recall(key, "private-project-49")?.retrieval, "history-v1");
  assert.doesNotMatch(JSON.stringify(rollback), /private-reference|private-project/);
});

test("reviewed calibration pause binds the verified evidence and rolls back on the first worse batch", async t => {
  const { file, store } = await setup(t);
  const runs = new Map<string, OfficePortfolioRun>();
  const rows = series(70);
  const make = (i: number, exposure?: Exposure) => {
    const row = rows[i]!, high = row.customerAccepted;
    const createdAt = exposure ? new Date().toISOString() : "2023-01-01T00:00:00Z";
    const run = { id: row.id, createdAt, fingerprint: "c".repeat(64), baseline: { approvalFingerprint: "a".repeat(64),
      projectData: { fingerprint: "b".repeat(64), fields: [{ id: "projectName", value: row.project }] } },
      approval: { approvedAt: createdAt, scope: key.scope, candidateId: high ? "A" : "B" },
      review: { preference: { orientation: "economy" }, ranking: [{ id: "A" }, { id: "B" }],
        decision: { scope: key.scope, status: "evaluated", policyRelease: { exposure },
          result: { ...key, choice: "A", gate: { autoRecommend: false }, rawAcceptanceProbability: row.acceptanceProbability,
            acceptanceProbability: exposure ? row.acceptanceProbability : high ? 0.60 : 0.40,
            calibrationVersion: exposure ? undefined : "historical-fit", rows: [{ candidateId: "A", probability: row.choiceProbability },
              { candidateId: "B", probability: 1 - row.choiceProbability }] } } } } as unknown as OfficePortfolioRun;
    runs.set(row.id, run);
    return { origin: "actual", id: row.id, fingerprint: run.fingerprint, candidateId: "A", accepted: high,
      observedAt: exposure ? new Date(Date.parse(createdAt) + 1).toISOString() : row.observedAt, sourceRef: "private-reference" };
  };
  const submit = (observations: ReturnType<typeof make>[]) => store.importHistorical(
    { mode: "apply", observations }, context, async id => runs.get(id)!);
  await submit(rows.slice(0,60).map((_,i) => make(i)));
  const customers = await store.byScheme();
  const archive: Archive = { schemaVersion: 1, snapshot: "a".repeat(64), total: 60, limit: 50000, offset: 0, counts: {},
    items: [...runs.values()].map((run, i) => ({ ...decisionEvent(run, customers), schemaVersion: 1, id: run.id, projectIds: ["p"+i] })),
    projects: rows.slice(0,60).map((_,i) => ({ projectId: "p"+i, taskId: "office"+i, splitGroup: "g"+i })) };
  const report = analyzeRsi(archive);
  const view = () => store.reviewSuggestions(report, null, context);
  assert.equal((await store.reviewSuggestions(report, "1".repeat(64), context)).pending.some(r => r.kind !== "manual"), false);
  const initial = await view();
  const proposal = initial.pending.find(r => r.kind === "manual_calibration")!;
  assert.equal(proposal.comparison?.count, 10);
  const body = { id: proposal.id, snapshot: initial.snapshot, action: "approve", note: "=A1" };
  const post = (command: unknown) => store.reviewSuggestions(report, null, context, command);
  await assert.rejects(post({ ...body, action: "apply" }), { code: "ENERGY_RSI_CHANGED" });
  await assert.rejects(post({ ...body, version: "override" }), { code: "ENERGY_RSI_REVIEW" });
  const approved = await post(body);
  assert.equal(approved.history[0]?.canApply, true);
  assert.equal((await store.calibration()).score(key, 0.85, 0.79, "fresh")?.confidence, 1);
  await assert.rejects(post(body), { code: "ENERGY_RSI_CHANGED" });
  const stale = await store.reviewSuggestions({ ...report, snapshot: "b".repeat(64) }, null, context);
  assert.equal(stale.history[0]?.canApply, false);
  const applied = await post({ ...body, action: "apply", snapshot: approved.snapshot });
  assert.equal(applied.history[0]?.status, "applied");
  const active = await new OfficeCustomerOutcomes(file).calibration();
  assert.equal(active.score(key, 0.85, 0.79, "fresh"), undefined);
  assert.equal(active.exposure({ ...key, scope: "financial" }, "fresh", 0.85, 0.79), undefined);
  const after = rows.slice(60).map((row,i) => {
    const exposure = active.exposure(key, row.project, row.choiceProbability, row.acceptanceProbability);
    assert.ok(exposure);
    assert.equal(exposure.baseline, Number(row.customerAccepted));
    return make(60+i, exposure);
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  await submit(after.slice(0,9));
  const interim = (await view()).history[0]!;
  assert.equal(interim.tracking?.count, 9);
  assert.equal(interim.status, "applied");
  await submit(after.slice(9));
  const persisted = JSON.parse(await readFile(file + ".rsi-v1.json", "utf8")).state;
  assert.equal(persisted.history.at(-1).reason, "auto_rollback");
  assert.doesNotMatch(JSON.stringify(persisted), /private-administrator|private-reference|private-project/);
  const flow = await view();
  assert.equal(flow.history[0]?.status, "rolled_back");
  assert.match(flow.history[0]!.events.at(-1)!.note, /Brier/);
  assert.equal(flow.observations.length, 10);
  assert.equal(flow.pending.some(r => r.id === body.id), false);
  assert.ok((await store.calibration()).score(key, 0.85, 0.79, "another"));
  await submit(after);
  assert.deepEqual(await view(), flow);
  const book = read(rsiWorkbook("rsi-analysis", archive, { ...report, workflow: flow, snapshot: flow.snapshot }));
  assert.equal(book.Sheets["操作与回滚"]?.F2?.v, "=A1");
  assert.equal(book.Sheets["操作与回滚"]?.F2?.f, undefined);
  assert.equal(book.Sheets["操作与回滚"]?.D4?.v, "自动回滚");
  assert.equal(book.Sheets["策略跟踪"]?.D2?.v, 10);
  assert.equal(book.Sheets["跟踪样本"]?.A11?.v, body.id);
});

test("full history requires reapproval after revocation and never resumes a rolled-back review", async t => {
  const { registry } = await setup(t);
  const rows = series(51).map((row, i) => ({ ...row, origin: "actual" as const,
    customerAccepted: i >= 10 && i < 49, engineerAgreed: i >= 10 && i < 49 }));
  // The last eleven form one holdout. Splitting either tied boundary would change the result.
  rows[40]!.observedAt = rows[41]!.observedAt;
  rows[49]!.observedAt = rows[50]!.observedAt;
  const report = analyzeRsi({ schemaVersion: 1, snapshot: "f".repeat(64), total: 0, offset: 0, limit: 50000,
    projects: [], counts: {}, items: [] });
  report.customer.rows = rows.map(row => ({ ...key, policy: key.policyVersion, projectId: row.project,
    scheme: row.id, group: row.project, observedAt: row.observedAt, selected: null, recommended: "A",
    accepted: row.customerAccepted, raw: row.acceptanceProbability, used: row.acceptanceProbability, reason: "" }));
  let flow = await registry.review(rows, report, null);
  const suggestion = () => flow.pending.find(r => r.kind === "full_history")!;
  const first = suggestion();
  assert.equal(first.comparison?.count, 11);
  assert.equal((await registry.synchronize(rows)).recall(key, "fresh")?.projects, 10);
  const update = async (action: string, id: string) => {
    flow = await registry.review(rows, report, null, { ...context, authorize,
      body: { id, action, snapshot: flow.snapshot, note: "历史回放核对" } });
  };
  await update("approve", first.id);
  await update("revoke", first.id);
  const id = suggestion().id;
  assert.notEqual(id, first.id);
  await update("approve", id);
  await update("apply", id);
  const active = await registry.synchronize(rows);
  assert.equal(active.recall(key, "fresh")?.projects, 51);
  assert.deepEqual(active.exposure(key, "fresh", 0.85, 0.79), {
    reviewId: id, kind: "full_history", baseline: 0.8, applied: 39 / 51 });
  assert.equal(active.exposure(key, rows[0]!.project, 0.85, 0.79), undefined);
  await update("rollback", id);
  assert.equal(flow.history.at(-1)?.status, "rolled_back");
  assert.equal(suggestion(), undefined);
  await assert.rejects(update("apply", id), { code: "ENERGY_RSI_BLOCKED" });
  assert.equal((await registry.synchronize(rows)).recall(key, "fresh")?.projects, 10);
  await update("reject", flow.pending.find(r => r.kind === "manual")!.id);
  assert.equal(flow.history.at(-1)?.status, "rejected");
});

test("post-release results exclude duplicate projects, legacy, late imports and other groups, and pause closes the trial", async t => {
  const { registry } = await setup(t);
  const rows = series(60).map(row => ({ ...row, origin: "actual" as const }));
  const report = analyzeRsi({ schemaVersion: 1, snapshot: "a".repeat(64), total: 0, offset: 0, limit: 50000,
    projects: [], counts: {}, items: [] });
  report.customer.rows = rows.map(row => ({ ...key, policy: key.policyVersion, projectId: row.project,
    scheme: row.id, group: row.project, observedAt: row.observedAt, selected: null, recommended: "A",
    accepted: row.customerAccepted, raw: row.acceptanceProbability, used: 0.5, version: "fit", reason: "" }));
  let flow = await registry.review(rows, report, null);
  const id = flow.pending.find(r => r.kind === "manual_calibration")!.id;
  for (const action of ["approve", "apply"]) {
    flow = await registry.review(rows, report, null, { ...context, authorize,
      body: { id, action, snapshot: flow.snapshot, note: "核对" } });
  }
  const active = await registry.synchronize(rows);
  const exposure = active.exposure(key, "fresh", 0.85, 0.79)!;
  const issuedAt = new Date().toISOString(), observedAt = new Date(Date.parse(issuedAt) + 1).toISOString();
  const row = { ...rows[1]!, project: "fresh", id: "sample", exposure, issuedAt, observedAt };
  const more = [...rows, row, { ...row, id: "repeat" }, { ...row, project: "legacy", origin: undefined },
    { ...row, project: "early", issuedAt: "2023-01-01T00:00:00Z" },
    { ...row, project: "other", model: "unrelated" }];
  flow = await registry.review(more, report, null);
  assert.deepEqual(flow.observations.map(o => o.scheme), ["sample"]);
  const paused = await registry.synchronize(more, { ...context, authorize, body: { action: "pause", revision: flow.revision } });
  assert.equal(paused.policy.history.at(-1)?.reason, "auto_rollback");
  const resumed = await registry.synchronize(more, { ...context, authorize, body: { action: "resume", revision: paused.policy.revision } });
  assert.equal(resumed.exposure(key, "new", 0.85, 0.79), undefined);
  assert.equal((await registry.review(more, report, null)).history.at(-1)?.status, "rolled_back");
});
