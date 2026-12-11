import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LIGHTING_OPTIMIZATION_TOOL_REQUEST } from "./office-chat-intent.js";
import { EnergyWorkbench, publicEnergySnapshot } from "./workbench.js";
import type { EnergyLightingOptimizationOperation } from "./types.js";

const context = { signal: new AbortController().signal, assertCurrent: async () => {} };

function action(op: string, card: EnergyLightingOptimizationOperation) {
  return { op, id: card.id, lightingOptimizationRevision: card.revision };
}

test("lighting optimization uses the matching project lighting baseline and confirms one task-scoped result", async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-lighting-")));
  try {
    const workspace = path.join(home, "workspace");
    const taskId = "628fb12a-905b-4c12-b204-0d02d6406a40";
    const workbench = new EnergyWorkbench(home, workspace, "", taskId);
    const saved = await workbench.mutate("save", { revision: 0, values: {
      lightingRetrofitBaselineKwh: "400", lightingKwh: "600", electricityPrice: "0.8",
      lamp1Count: "10", lamp1BeforeW: "40", lamp1AfterW: "20", lamp1UnitCost: "80",
    } }, context);
    const started = await workbench.mutate("chat", { revision: saved.state.revision, message: LIGHTING_OPTIMIZATION_TOOL_REQUEST }, context);
    const initial = publicEnergySnapshot(started).lightingOptimization!;
    assert.equal(initial.status, "choose");
    assert.equal(initial.inputs.baselineKwh, 400);
    assert.equal(initial.inputs.electricityPrice, 0.8);
    assert.equal(initial.inputs.installationUnitCost, 34.93);
    assert.equal(initial.inputs.groups[0]?.candidates[0]?.quantity, 10);
    await assert.rejects(workbench.mutate("lighting-optimization", action("confirm", initial), context), {
      code: "ENERGY_LIGHTING_OPTIMIZATION_CONFIRM",
    });

    const review = await workbench.mutate("lighting-optimization", {
      ...action("review", initial), inputs: { ...initial.inputs, targetKwh: 120 },
    }, context);
    const reviewed = review.lightingOptimization!;
    assert.equal(reviewed.status, "review");
    assert.equal(reviewed.preview?.equivalentHours, 1000);
    assert.equal(reviewed.result, undefined);
    await assert.rejects(workbench.mutate("lighting-optimization", action("confirm", initial), context), {
      code: "ENERGY_LIGHTING_OPTIMIZATION_REVISION",
    });
    await assert.rejects(workbench.mutate("lighting-optimization", {
      ...action("confirm", reviewed), inputs: { ...reviewed.inputs, targetKwh: 1000 },
    }, context), { code: "ENERGY_LIGHTING_OPTIMIZATION_CONFIRM" });

    const confirm = action("confirm", reviewed);
    const reopened = new EnergyWorkbench(home, workspace, "", taskId);
    const [solved, replay] = await Promise.all([
      workbench.mutate("lighting-optimization", confirm, context),
      reopened.mutate("lighting-optimization", confirm, context),
    ]);
    const done = solved.lightingOptimization!;
    assert.equal(done.status, "done");
    assert.equal(done.result?.status, "optimal");
    assert.equal(done.result?.replacedCount, 6);
    assert.equal(done.result?.annualSavingKwh, 120);
    assert.equal(done.result?.annualSavingCost, 96);
    assert.equal(done.result?.investment, 689.58);
    assert.deepEqual(solved.state.values, saved.state.values);
    assert.equal(solved.state.revision, replay.state.revision);
    assert.deepEqual((await reopened.view()).lightingOptimization, done);
    const other = new EnergyWorkbench(home, workspace, "", "b9eea7bb-a04b-462f-8386-a71f12646611");
    assert.equal((await other.view()).lightingOptimization, undefined);
    await assert.rejects(other.mutate("lighting-optimization", confirm, context), { code: "ENERGY_LIGHTING_OPTIMIZATION_REVISION" });

    const restarted = await reopened.mutate("lighting-optimization", action("restart", done), context);
    assert.equal(restarted.lightingOptimization?.status, "choose");
    assert.deepEqual(restarted.lightingOptimization?.previousResult, { operationId: done.id, result: done.result });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("lighting optimization carries survey lamp schedules and matches the proposal calculation", async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-lighting-hours-")));
  try {
    const workbench = new EnergyWorkbench(home, path.join(home, "workspace"), "", "0b7d2c26-62ba-4048-bfa3-33e382c4e104");
    const values = {
      lightingRetrofitBaselineKwh: "1500", electricityPrice: "0.8",
      lamp1Count: "10", lamp1BeforeW: "50", lamp1AfterW: "30", lamp1UnitCost: "80", lamp1Hours: "200 h",
      lamp2Count: "10", lamp2BeforeW: "50", lamp2AfterW: "52", lamp2UnitCost: "80",
      lamp3Count: "10", lamp3BeforeW: "50", lamp3AfterW: "20", lamp3UnitCost: "80", lamp3Hours: "0",
      lamp4Count: "0",
    };
    const saved = await workbench.mutate("save", { revision: 0, values }, context);
    const started = await workbench.mutate("lighting-optimization", { op: "start", revision: saved.state.revision }, context);
    const card = started.lightingOptimization!;
    assert.deepEqual(card.inputs.groups.map(group => group.annualHours), [200, undefined, 0]);
    assert.match(card.sources["groups.lamp1.annualHours"]!, /当前项目/u);
    const reviewed = await workbench.mutate("lighting-optimization", { ...action("review", card), inputs: card.inputs }, context);
    assert.equal(reviewed.lightingOptimization?.preview?.equivalentHours, 1000);
    assert.deepEqual(reviewed.lightingOptimization?.preview?.rows.map(row => row.equivalentHours), [200, 1000, 0]);
    const solved = await workbench.mutate("lighting-optimization", action("confirm", reviewed.lightingOptimization!), context);
    assert.equal(solved.lightingOptimization?.result?.annualSavingKwh, 20);
    assert.equal(solved.lightingOptimization?.result?.annualSavingKwh, solved.calculations.lightingSavingKwh?.value);

    const override = await workbench.mutate("save", { revision: solved.state.revision, values: { ...values, lightingHours: "450" } }, context);
    const restarted = await workbench.mutate("lighting-optimization", { op: "start", revision: override.state.revision }, context);
    const edited = restarted.lightingOptimization!;
    assert.equal(edited.inputs.fallbackHours, 450);
    const overrideReview = await workbench.mutate("lighting-optimization", { ...action("review", edited), inputs: edited.inputs }, context);
    assert.deepEqual(overrideReview.lightingOptimization?.preview?.rows.map(row => row.equivalentHours), [200, 450, 0]);
  } finally { await rm(home, { recursive: true, force: true }); }
});
