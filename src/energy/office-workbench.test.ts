import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { energyWorkspaceFolder } from "./office-workbench-input.js";
import { EnergyWorkbench } from "./workbench.js";

test("a rejected import cleans up its batch and keeps progress local to the task", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "office-workbench-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const taskId = randomUUID();
  const bench = new EnergyWorkbench(home, home, "web", taskId);
  const other = new EnergyWorkbench(home, home, "web", randomUUID());
  const staging = path.join(energyWorkspaceFolder(home, home, taskId), "survey-staging");
  const files = [{ name: "调研.md", data: Buffer.from("## 项目概况\n项目名称：示例校区\n总建筑面积：1200 ㎡").toString("base64") }];
  const importId = randomUUID();
  const signal = new AbortController().signal;
  const rejected = new Error("task changed");
  await assert.rejects(bench.mutate("import", { revision: 0, importId, files }, {
    signal,
    assertCurrent: async () => {
      assert.equal(bench.importProgress(importId)?.phase, "applying");
      assert.equal(other.importProgress(importId), null);
      assert.equal((await readdir(staging)).length, 1);
      throw rejected;
    },
  }), error => error === rejected);
  assert.equal(bench.importProgress(importId)?.phase, "failed");
  assert.equal((await bench.view()).state.revision, 0);
  assert.deepEqual(await readdir(staging), []);

  const retryId = randomUUID();
  const saved = await bench.mutate("import", { revision: 0, importId: retryId, files }, { signal, assertCurrent: async () => {} });
  assert.equal(saved.state.revision, 1);
  assert.equal(bench.importProgress(importId), null);
  assert.equal(bench.importProgress(retryId)?.phase, "completed");
  assert.equal(other.importProgress(retryId), null);
  assert.equal((await other.view()).state.revision, 0);
});
