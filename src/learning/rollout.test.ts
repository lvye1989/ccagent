import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { getProjectPathInfo } from "../context/memory/memdir.js";
import { beginLearningTurn, projectLearningReport } from "./agent.js";
import { assessBatch, initialRelease, releaseSchema, replayReleases } from "./rollout.js";

const series = (n: number, accepted: (i: number) => boolean) =>
  Array.from({ length: n }, (_, i) => ({ time: i, success: accepted(i), quality: accepted(i), tokens: 100, durationMs: 100 }));
const shift = series(40, i => i >= 10);

test("fresh non-overlapping validation, equal timestamps, ties and quality regressions", () => {
  assert.equal(replayReleases(shift.slice(0, 30)).state.wins, 1);
  assert.equal(replayReleases(shift.slice(0, 39)).state.active, "history-v1");
  assert.equal(replayReleases(shift).state.active, "recent-v2");
  assert.equal(replayReleases(shift.map(row => ({ ...row, time: 0 }))).state.latest, undefined);
  assert.equal(replayReleases(series(100, () => true)).state.revision, 0);
  const split = shift.map((row, i) => ({ ...row, quality: i < 10 || i >= 20 }));
  assert.equal(replayReleases(split).state.revision, 0);
  assert.equal(assessBatch(initialRelease(), shift.slice(0, 19), shift.slice(20)).wins, 0);
  assert.equal(assessBatch(initialRelease(), shift.slice(0, 20), shift.slice(20, 29)).wins, 0);
});

test("a promoted strategy rolls back on worse outcomes, prediction error or resource spikes and cools down", () => {
  const promoted = replayReleases(shift).state;
  const worse = series(10, i => i < 8);
  const rollback = assessBatch(promoted, shift, worse);
  assert.equal(rollback.active, "history-v1");
  assert.deepEqual(rollback.changes.map(change => change.reason), ["validated", "outcomes"]);
  const costly = series(10, () => true).map(sample => ({ ...sample, tokens: 151 }));
  assert.equal(assessBatch(promoted, shift, costly).changes.at(-1)?.reason, "resources");
  const reversed = series(40, i => i < 30);
  assert.equal(assessBatch(promoted, reversed, series(10, () => true)).changes.at(-1)?.reason, "prediction");
  let state = rollback;
  for (let i = 1; i <= 4; i++) {
    state = assessBatch(state, shift, series(10, () => true));
    assert.equal(state.active, i < 4 ? "history-v1" : "recent-v2");
  }
  assert.equal(state.revision, 3);
  assert.equal(releaseSchema.safeParse({ ...state, active: "injected text" }).success, false);
  assert.equal(releaseSchema.safeParse({ ...state, reference: undefined }).success, false);
});

test("a project persists its release across turns, ignores stale exposure, and actually restores V1 guidance", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "learning-rollout-"));
  const env = { CCAGENT_HOME: process.env.CCAGENT_HOME, CCAGENT_LEARNING_AUTO: process.env.CCAGENT_LEARNING_AUTO };
  process.env.CCAGENT_HOME = root;
  delete process.env.CCAGENT_LEARNING_AUTO;
  t.after(async () => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  const cwd = path.join(root, "project");
  const start = async (model = "one") => {
    const turnId = randomUUID();
    const session = await beginLearningTurn({ cwd, mode: "default", query: "修复测试", model, tools: ["Read"], turnId });
    assert.ok(session);
    return { guidance: session.guidance, finish: async (failed: boolean) => {
      await session.recorder({ phase: "tool_result", timestamp: new Date().toISOString(), id: randomUUID(),
        turnId, step: 1, toolUseId: "read", toolName: "Read", status: "settled", result: { content: "", isError: failed } });
      await session.finish("completed", 50, 100);
    } };
  };
  const policy = async () => (await projectLearningReport(cwd))[0].strategies[0].policy;
  const file = path.join((await getProjectPathInfo(cwd)).projectDir, "learning-v1.json");
  for (let i = 0; i < 10; i++) await (await start()).finish(true);
  // An existing P0 archive has neither release metadata nor exposure tags.
  const legacy = JSON.parse(await readFile(file, "utf8"));
  delete legacy.policies;
  for (const row of legacy.rows) { delete row.revision; delete row.retrieval; }
  await writeFile(file, JSON.stringify(legacy));
  const late = await start();
  for (let i = 0; i < 30; i++) await (await start()).finish(false);
  assert.equal((await policy()).active, "recent-v2");
  assert.match((await start()).guidance!, /Recent turns only.*n=10.*100%/);
  assert.equal((await start("different")).guidance, undefined);
  process.env.CCAGENT_LEARNING_AUTO = "0";
  assert.match((await start()).guidance!, /n=40.*75%/);
  delete process.env.CCAGENT_LEARNING_AUTO;
  await late.finish(true);
  assert.equal((await policy()).pending, 0);
  for (let i = 0; i < 10; i++) await (await start()).finish(true);
  const restored = await policy();
  assert.equal(restored.revision, 2);
  assert.equal(restored.cooldown, 2);
  assert.equal(restored.active, "history-v1");
  assert.match((await start()).guidance!, /n=51/);
  assert.deepEqual(restored.changes.map(change => change.to), ["recent-v2", "history-v1"]);
});
