import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isRainwaterToolRequest } from "./office-chat-intent.js";
import { EnergyWorkbench } from "./workbench.js";

const request = "请采用雨水回用测算工具";
const context = { signal: new AbortController().signal, assertCurrent: async () => {} };

async function fixture(run: (home: string) => Promise<void>) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-rainwater-")));
  try { await run(home); }
  finally { await rm(home, { recursive: true, force: true }); }
}

test("only an explicit tool request enters the energy rainwater flow", () => {
  assert.equal(isRainwaterToolRequest(request), true);
  assert.equal(isRainwaterToolRequest("请使用雨水回用测算工具进行测算。"), true);
  assert.equal(isRainwaterToolRequest("计算雨水回用"), true);
  assert.equal(isRainwaterToolRequest("请用“雨水回用工具”算一下。"), true);
  assert.equal(isRainwaterToolRequest("请开始雨水回用测算"), true);
  assert.equal(isRainwaterToolRequest("请调用节水改造工具，先做雨水回用测算。"), true);
  assert.equal(isRainwaterToolRequest("调用节水改造工具，水嘴和冲厕一起测算。"), false);
  assert.equal(isRainwaterToolRequest("当前未提供可调用的节水改造工具接口，无法执行调用，请检查"), false);
  assert.equal(isRainwaterToolRequest("怎么使用雨水回用测算工具？"), false);
  assert.equal(isRainwaterToolRequest("根据合同能源资料生成报告"), false);
});

test("rainwater chat and menu entry persist confirmation, calculation, and retry without a model", async () => {
  await fixture(async home => {
    for (const entry of ["chat", "menu"]) {
      const workspace = path.join(home, entry);
      const workbench = new EnergyWorkbench(home, workspace, "");
      const before = await workbench.view();
      const requested = entry === "menu"
        ? await workbench.mutate("rainwater", { op: "start", revision: before.state.revision }, context)
        : await workbench.mutate("chat", { revision: before.state.revision, message: request }, context);
      assert.equal(requested.state.messages.at(-1)?.text, request);
      const selection = requested.rainwater!;
      assert.equal(selection.status, "choose");
      assert.equal(selection.result, undefined);
      const command = (op: string, revision = selection.revision) => ({ op, id: selection.id, rainwaterRevision: revision });
      await assert.rejects(workbench.mutate("rainwater", command("confirm"), context), { code: "ENERGY_RAINWATER_CONFIRM" });

      const reviewed = await workbench.mutate("rainwater", command("review"), context);
      assert.equal(reviewed.rainwater?.status, "review");
      assert.equal(reviewed.rainwater?.result, undefined);
      await assert.rejects(workbench.mutate("rainwater", command("confirm"), context), { code: "ENERGY_RAINWATER_REVISION" });

      const approval = command("confirm", reviewed.rainwater!.revision);
      const done = await workbench.mutate("rainwater", approval, context);
      const result = done.rainwater?.result;
      assert.equal(done.rainwater?.status, "done");
      assert.equal(result?.status, "feasible");
      assert.equal(result?.targetM3, 120.75);
      assert.equal(result?.units, 16);
      assert.equal(result?.unitCost, 3334);
      assert.equal(result?.investment, 53344);
      assert.deepEqual(done.state.values, before.state.values);
      const reopened = new EnergyWorkbench(home, workspace, "");
      const replay = await reopened.mutate("rainwater", approval, context);
      assert.equal(replay.state.revision, done.state.revision);
      assert.deepEqual((await reopened.view()).rainwater, done.rainwater);
    }
  });
});

test("review distinguishes the one-third default, actual connected area, cancellation, and task scope", async () => {
  await fixture(async home => {
    const workspace = path.join(home, "workspace");
    const workbench = new EnergyWorkbench(home, workspace, "", "e46dfa47-b328-442b-8c54-99258f776151");
    const other = new EnergyWorkbench(home, workspace, "", "3d458d79-0977-48ab-8ef6-b5957012cc0e");
    const start = (await workbench.mutate("chat", { revision: 0, message: request }, context)).rainwater!;
    const inputs = { mode: "simulated", city: "河南省新乡市辉县市", baselineM3: 100, targetRatePct: 5,
      roofProjectedM2: 900, runoffCoefficient: 1, firstFlushM3: 0, tankM3: 10, dailyDemandM3: 10,
      unitCost: 3334, maxUnits: 12 };
    const reviewBody = { op: "review", id: start.id, rainwaterRevision: start.revision, inputs };
    await assert.rejects(other.mutate("rainwater", reviewBody, context), { code: "ENERGY_RAINWATER_REVISION" });
    const estimate = (await workbench.mutate("rainwater", reviewBody, context)).rainwater!;
    assert.equal(estimate.inputs.connectedRoofM2, 300);
    assert.match(estimate.sources.connectedRoofM2 ?? "", /三分之一/u);
    const editable = (await workbench.mutate("rainwater", {
      ...reviewBody, rainwaterRevision: estimate.revision, op: "edit", inputs: undefined,
    }, context)).rainwater!;
    assert.equal(editable.status, "choose");
    assert.equal(editable.inputs.connectedRoofM2, 300);
    assert.match(editable.sources.connectedRoofM2 ?? "", /三分之一/u);
    const override = (await workbench.mutate("rainwater", {
      ...reviewBody, rainwaterRevision: editable.revision, inputs: { ...inputs, connectedRoofM2: 450 },
    }, context)).rainwater!;
    assert.equal(override.inputs.connectedRoofM2, 450);
    assert.equal(override.sources.connectedRoofM2, "本次输入");

    const approval = { id: override.id, rainwaterRevision: override.revision };
    const cancelled = await workbench.mutate("rainwater", { ...approval, op: "cancel" }, context);
    assert.equal(cancelled.rainwater?.status, "cancelled");
    assert.equal(cancelled.rainwater?.result, undefined);
    await assert.rejects(workbench.mutate("rainwater", { ...approval, op: "confirm" }, context), { code: "ENERGY_RAINWATER_REVISION" });

    const csv = ["date,mm", ...Array.from({ length: 365 }, (_, day) => {
      const date = new Date(Date.UTC(2025, 0, day + 1)).toISOString().slice(0, 10);
      return `${date},${day === 0 ? 20 : 0}`;
    })].join("\n");
    const retry = (await workbench.mutate("chat", { revision: cancelled.state.revision, message: request }, context)).rainwater!;
    const manual = (await workbench.mutate("rainwater", {
      op: "review", id: retry.id, rainwaterRevision: retry.revision,
      inputs: { ...inputs, connectedRoofM2: 450, dailyRainCsv: csv },
    }, context)).rainwater!;
    const calculated = await workbench.mutate("rainwater", {
      op: "confirm", id: manual.id, rainwaterRevision: manual.revision,
    }, context);
    assert.equal(calculated.rainwater?.inputs.connectedRoofM2, 450);
    assert.equal(calculated.rainwater?.result?.annualReuseM3, 9);
    assert.equal(calculated.rainwater?.result?.investment, 3334);
  });
});
