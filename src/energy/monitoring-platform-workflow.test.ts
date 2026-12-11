import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MONITORING_PLATFORM_TOOL_REQUEST } from "./office-chat-intent.js";
import { EnergyWorkbench, publicEnergySnapshot } from "./workbench.js";
import type { EnergyMonitoringPlatformOperation } from "./types.js";

const context = { signal: new AbortController().signal, assertCurrent: async () => {} };

function action(op: string, card: EnergyMonitoringPlatformOperation) {
  return { op, id: card.id, monitoringPlatformRevision: card.revision };
}

test("monitoring platform prefills project facts and confirms the report-equivalent result without writing survey values", async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-monitoring-")));
  try {
    const workspace = path.join(home, "workspace");
    const taskId = "e4b0e9b1-eed9-4c5f-a786-8edfc585e455";
    const workbench = new EnergyWorkbench(home, workspace, "", taskId);
    const saved = await workbench.mutate("save", { revision: 0, values: {
      meter1Target: "10", meter1Installed: "7", meter2Target: "6", meter2Installed: "10", meter8Target: "不适用",
      monitorElectricMeters: "8", monitorWaterMeters: "0",
      monitorSoftwareCount: "1", monitorSoftwareUnitCost: "1500",
      monitorServerCount: "0", monitorGatewayCount: "1", monitorGatewayUnitCost: "400",
      monitorNewElectricMeters: "3", monitorElectricMeterUnitCost: "200", monitorNewWaterMeters: "0",
      monitorCable: "25.5", monitorCableUnitCost: "3",
    } }, context);
    const started = await workbench.mutate("chat", { revision: saved.state.revision, message: MONITORING_PLATFORM_TOOL_REQUEST }, context);
    const initial = publicEnergySnapshot(started).monitoringPlatform!;
    assert.equal(initial.status, "choose");
    assert.equal(initial.inputs.investment.mode, "itemized");
    assert.equal(initial.inputs.meterRows.find(row => row.id === "meter8")?.target, "na");
    assert.deepEqual(initial.inputs.connectedMeters, { electric: 8, water: 0 });
    assert.deepEqual(initial.inputs.investment.items.find(item => item.id === "monitorCable"),
      { id: "monitorCable", quantity: 25.5, unitCost: 3 });
    await assert.rejects(workbench.mutate("monitoring-platform", action("confirm", initial), context), {
      code: "ENERGY_MONITORING_PLATFORM_CONFIRM",
    });

    const reviewed = (await workbench.mutate("monitoring-platform", { ...action("review", initial), inputs: initial.inputs }, context)).monitoringPlatform!;
    assert.equal(reviewed.status, "review");
    assert.equal(reviewed.preview?.meterRows[0]?.gap, 3);
    assert.equal(reviewed.preview?.investment.total, 2576.5);
    assert.equal(reviewed.preview?.investment.total, saved.calculations.monitorInvestmentUsed.value);
    assert.equal(reviewed.result, undefined);
    await assert.rejects(workbench.mutate("monitoring-platform", action("confirm", initial), context), {
      code: "ENERGY_MONITORING_PLATFORM_REVISION",
    });
    const reopened = new EnergyWorkbench(home, workspace, "", taskId);
    const confirm = action("confirm", reviewed);
    const [solved, replay] = await Promise.all([
      workbench.mutate("monitoring-platform", confirm, context), reopened.mutate("monitoring-platform", confirm, context),
    ]);
    const done = solved.monitoringPlatform!;
    assert.equal(done.status, "done");
    assert.equal(done.result?.existingMeters.electric, 17);
    assert.deepEqual(done.result, reviewed.preview);
    assert.deepEqual(solved.state.values, saved.state.values);
    assert.equal(solved.state.revision, replay.state.revision);
    assert.deepEqual((await reopened.view()).monitoringPlatform, done);
    const restarted = await reopened.mutate("monitoring-platform", action("restart", done), context);
    assert.deepEqual(restarted.monitoringPlatform?.previousResult, { operationId: done.id, result: done.result });
  } finally { await rm(home, { recursive: true, force: true }); }
});
