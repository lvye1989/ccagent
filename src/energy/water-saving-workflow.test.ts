import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isRainwaterToolRequest, isWaterSavingToolRequest } from "./office-chat-intent.js";
import { EnergyWorkbench } from "./workbench.js";
import { waterSavingSurveyFaucetFlowDefault, waterSavingSurveyFaucetFlowSourceId } from "./water-saving-survey-defaults.js";

const request = "请使用节水改造投资比选工具";
const context = { signal: new AbortController().signal, assertCurrent: async () => {} };

async function fixture(run: (home: string, workspace: string) => Promise<void>) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-water-saving-")));
  try { await run(home, path.join(home, "workspace")); }
  finally { await rm(home, { recursive: true, force: true }); }
}

function action(op: string, card: { id: string; revision: number }) {
  return { op, id: card.id, waterSavingRevision: card.revision };
}

test("water-saving chat commands open the three-measure tool", () => {
  assert.equal(isWaterSavingToolRequest(request), true);
  assert.equal(isWaterSavingToolRequest("调用节水改造工具，水嘴和冲厕一起测算。"), true);
  assert.equal(isRainwaterToolRequest(request), false);
  assert.equal(isWaterSavingToolRequest("怎么使用节水改造投资比选工具？"), false);
  assert.equal(isWaterSavingToolRequest("请调用节水改造工具，先做雨水回用测算。"), false);
});

test("water-saving chat and menu entry require a current confirmation and persist the verified minimum", async () => {
  await fixture(async (home, baseWorkspace) => {
    for (const entry of ["chat", "menu"]) {
      const workspace = path.join(baseWorkspace, entry);
      const workbench = new EnergyWorkbench(home, workspace, "");
      const before = await workbench.view();
      assert.equal(before.waterSaving, undefined);
      const started = entry === "menu"
        ? await workbench.mutate("water-saving", { op: "start", revision: before.state.revision }, context)
        : await workbench.mutate("chat", { message: request, revision: before.state.revision }, context);
      const choose = started.waterSaving!;
      assert.equal(started.state.messages.at(-1)?.text, request);
      assert.equal(choose.status, "choose");
      // A new chat must not inherit the Huixian example until it is explicitly selected.
      if (entry === "chat") {
        assert.equal(choose.inputs.baselineM3, undefined);
        await assert.rejects(workbench.mutate("water-saving", action("review", choose), context), { code: "ENERGY_WATER_SAVING_INPUT" });
      } else {
        assert.equal(choose.inputs.baselineM3, 4025);
        assert.equal(choose.inputs.targetRatePct, 3);
      }
      assert.equal(choose.inputs.leakEnabled, false);
      assert.deepEqual(choose.inputs.leaks, []);
      assert.equal(choose.result, undefined);
      await assert.rejects(workbench.mutate("water-saving", action("confirm", choose), context), {
        code: "ENERGY_WATER_SAVING_CONFIRM",
      });

      const reviewed = (await workbench.mutate("water-saving", { ...action("review", choose), useDefaults: entry === "chat" }, context)).waterSaving!;
      assert.equal(reviewed.inputs.baselineM3, 4025);
      assert.equal(reviewed.inputs.targetRatePct, 3);
      assert.match(reviewed.sources.baselineM3!, /辉县/u);
      assert.equal(reviewed.status, "review");
      assert.equal(reviewed.preview?.targetM3, 120.75);
      assert.deepEqual(reviewed.preview?.rows.map(row => [row.category, row.maxUnits, row.unitAnnualM3]).sort(), [
        ["faucet", 60, 2.5], ["toilet", 20, 7.5],
      ]);
      assert.equal(reviewed.result, undefined);
      await assert.rejects(workbench.mutate("water-saving", action("confirm", choose), context), {
        code: "ENERGY_WATER_SAVING_REVISION",
      });
      const confirmation = action("confirm", reviewed);
      await assert.rejects(workbench.mutate("water-saving", {
        ...confirmation, inputs: { ...reviewed.inputs, targetRatePct: 8 },
      }, context), { code: "ENERGY_WATER_SAVING_CONFIRM" });

      const reopened = new EnergyWorkbench(home, workspace, "");
      const [solved, simultaneous] = await Promise.all([
        workbench.mutate("water-saving", confirmation, context),
        reopened.mutate("water-saving", confirmation, context),
      ]);
      const result = solved.waterSaving?.result;
      assert.equal(solved.waterSaving?.status, "done");
      assert.equal(result?.status, "optimal");
      assert.equal(result?.targetM3, 120.75);
      assert.equal(result?.annualSavingM3, 122.5);
      assert.equal(result?.investment, 3202.5);
      assert.equal(result?.projectFixedCost, 600);
      assert.equal(result?.contingency, 152.5);
      assert.deepEqual(result?.rows.map(row => [row.category, row.quantity, row.unitCost, row.subtotal]), [["faucet", 49, 50, 2450]]);

      assert.equal(simultaneous.state.revision, solved.state.revision);
      assert.deepEqual(simultaneous.waterSaving, solved.waterSaving);
      const replay = await reopened.mutate("water-saving", confirmation, context);
      assert.equal(replay.state.revision, solved.state.revision);
      assert.deepEqual(replay.waterSaving, solved.waterSaving);
      assert.deepEqual((await reopened.view()).waterSaving, solved.waterSaving);
    }
  });
});

test("water-saving labels unchanged preset fields when a restored default is edited", async () => {
  await fixture(async (home, workspace) => {
    const workbench = new EnergyWorkbench(home, workspace, "");
    const saved = await workbench.mutate("save", {
      revision: 0, values: { baselineYear: "2024", waterM3: "4000", waterSavingTargetRatePct: "3.2" },
    }, context);
    const started = await workbench.mutate("chat", { message: request, revision: saved.state.revision }, context);
    const choose = started.waterSaving!;
    const reviewed = (await workbench.mutate("water-saving", {
      ...action("review", choose), useDefaults: true, inputs: { ...choose.defaults, targetRatePct: 4 },
    }, context)).waterSaving!;
    assert.equal(reviewed.preview?.targetM3, 161);
    assert.match(reviewed.sources.baselineM3 ?? "", /辉县/u);
    assert.match(reviewed.sources.targetRatePct ?? "", /填写|输入/u);
  });
});

test("water-saving review validates input, preserves edits and task scope, and reports an unattainable target", async () => {
  await fixture(async (home, workspace) => {
    const workbench = new EnergyWorkbench(home, workspace, "", "e46dfa47-b328-442b-8c54-99258f776151");
    const other = new EnergyWorkbench(home, workspace, "", "3d458d79-0977-48ab-8ef6-b5957012cc0e");
    const started = await workbench.mutate("water-saving", { op: "start", revision: 0 }, context);
    const choose = started.waterSaving!;
    const review = action("review", choose);
    await assert.rejects(other.mutate("water-saving", review, context), { code: "ENERGY_WATER_SAVING_REVISION" });
    await assert.rejects(workbench.mutate("water-saving", {
      ...review, inputs: { ...choose.inputs, targetRatePct: -1 },
    }, context), { code: "ENERGY_WATER_SAVING_INPUT" });
    assert.deepEqual((await workbench.view()).waterSaving, choose);

    const firstReview = (await workbench.mutate("water-saving", {
      ...review, inputs: { ...choose.inputs, targetRatePct: 7 },
    }, context)).waterSaving!;
    const editable = (await workbench.mutate("water-saving", action("edit", firstReview), context)).waterSaving!;
    assert.equal(editable.status, "choose");
    assert.equal(editable.inputs.targetRatePct, 7);
    assert.equal(editable.result, undefined);
    const reviewed = (await workbench.mutate("water-saving", {
      ...action("review", editable), inputs: { ...editable.inputs, targetRatePct: 8 },
    }, context)).waterSaving!;
    assert.equal(reviewed.preview?.targetM3, 322);
    assert.match(reviewed.sources.targetRatePct ?? "", /输入|填写/u);
    const solved = (await workbench.mutate("water-saving", action("confirm", reviewed), context)).waterSaving!;
    assert.equal(solved.result?.status, "infeasible");
    assert.equal(solved.result?.annualSavingM3, 300);
    assert.equal(solved.result?.shortfallM3, 22);

    const restarted = (await workbench.mutate("water-saving", action("restart", solved), context)).waterSaving!;
    assert.equal(restarted.status, "choose");
    assert.equal(restarted.inputs.targetRatePct, 8);
    assert.equal(restarted.result, undefined);
    const retryReview = (await workbench.mutate("water-saving", action("review", restarted), context)).waterSaving!;
    const cancelled = (await workbench.mutate("water-saving", action("cancel", retryReview), context)).waterSaving!;
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.result, undefined);
    await assert.rejects(workbench.mutate("water-saving", action("confirm", cancelled), context), {
      code: "ENERGY_WATER_SAVING_CLOSED",
    });
  });
});

test("water-saving reads project values and selects a confirmed leak at the minimum cost", async () => {
  await fixture(async (home, workspace) => {
    const workbench = new EnergyWorkbench(home, workspace, "");
    const saved = await workbench.mutate("save", {
      revision: 0, values: { baselineYear: "2024", waterM3: "4000", waterSavingTargetRatePct: "3.2", waterSavingMeterScope: "办公楼自来水总表",
        waterSavingFixedCost: "600", waterSavingContingencyRatePct: "5" },
    }, context);
    const started = await workbench.mutate("chat", { message: request, revision: saved.state.revision }, context);
    const choose = started.waterSaving!;
    assert.equal(choose.inputs.baselineYear, 2024);
    assert.equal(choose.inputs.baselineM3, 4000);
    assert.equal(choose.inputs.targetRatePct, 3.2);
    assert.match(choose.sources.baselineM3 ?? "", /项目/u);
    assert.match(choose.sources.targetRatePct ?? "", /项目/u);
    assert.equal(choose.defaults.baselineM3, 4025);

    const reviewed = (await workbench.mutate("water-saving", {
      ...action("review", choose), inputs: {
        ...choose.inputs, leakEnabled: true,
        detectionAreas: [{ id: "east", name: "东管网", fixedCost: 1500 }],
        leaks: [{
          id: "east-leak", name: "东管网漏点", reductionLpm: 0.25, hoursPerDay: 24, daysPerYear: 365,
          repairCost: 700, pipeLengthM: 2, pipeUnitCost: 50, detectionAreaId: "east",
        }],
      },
    }, context)).waterSaving!;
    assert.equal(reviewed.preview?.targetM3, 128);
    const solved = (await workbench.mutate("water-saving", action("confirm", reviewed), context)).waterSaving!;
    assert.equal(solved.result?.status, "optimal");
    assert.equal(solved.result?.annualSavingM3, 131.4);
    assert.equal(solved.result?.investment, 3045);
    assert.deepEqual(solved.result?.detectionCosts, [{ id: "east", name: "东管网", cost: 1500 }]);
    assert.deepEqual(solved.result?.rows.map(row => [row.category, row.quantity, row.subtotal, row.pipeLengthM]), [["leak", 1, 800, 2]]);
  });
});

test("only an explicitly specified second-grade basin faucet receives the sourced flow limit", () => {
  const spec = "洗面器水嘴，二级水效，无压力补偿";
  const suggestion = waterSavingSurveyFaucetFlowDefault(spec);
  assert.equal(suggestion?.value, "6");
  assert.equal(suggestion?.requiresVerification, true);
  assert.ok(suggestion?.sources?.[0]?.label.includes(waterSavingSurveyFaucetFlowSourceId));
  assert.match(suggestion?.description ?? "", /6\.0 L\/min.*等级上限初算.*实测/u);
  assert.equal(waterSavingSurveyFaucetFlowDefault("水效２级 洗手盆龙头（不带水压补偿）")?.value, "6");
  for (const unspecified of [undefined, "二级洗面器水嘴", "二级普通洗涤水嘴，无压力补偿", "洗面器水嘴，三级水效，无压力补偿",
    "洗面器水嘴，二级水效，压力补偿待确认", "洗面器水嘴，二级或三级水效，无压力补偿", "洗面器水嘴，二级水效，有压力补偿"]) {
    assert.equal(waterSavingSurveyFaucetFlowDefault(unspecified), undefined, unspecified);
  }
  for (const explicit of [0, "0", "4.5", 6]) {
    assert.equal(waterSavingSurveyFaucetFlowDefault(spec, explicit), undefined);
  }
});

test("survey faucet inputs replace demonstration rows and retain field provenance through review", async () => {
  await fixture(async (home, workspace) => {
    const workbench = new EnergyWorkbench(home, workspace, "");
    const saved = await workbench.mutate("save", { revision: 0, values: {
      projectName: "机关北楼节水改造", baselineYear: "2025", waterM3: "2000", waterTargetPct: "10",
      waterSavingMeterScope: "北楼自来水总表 WS-001", waterSavingTargetRatePct: "5", waterSavingFixedCost: "0", waterSavingContingencyRatePct: "0",
      waterSavingFaucetSpecification: "洗面器水嘴，二级水效，无压力补偿", waterSavingFaucetCount: "20",
      waterSavingFaucetBeforeLpm: "8", waterSavingFaucetMinutesPerDay: "10", waterSavingFaucetDaysPerYear: "250", waterSavingFaucetUnitCost: "30",
    } }, context);
    const started = await workbench.mutate("water-saving", { op: "start", revision: saved.state.revision }, context);
    const choose = started.waterSaving!;
    assert.equal(choose.inputs.meterScope, "北楼自来水总表 WS-001");
    assert.equal(choose.inputs.targetRatePct, 5);
    assert.equal(choose.inputs.faucetEnabled, true);
    assert.equal(choose.inputs.toiletEnabled, false);
    assert.deepEqual(choose.inputs.toilets, []);
    assert.deepEqual(choose.inputs.detectionAreas, []);
    assert.deepEqual(choose.inputs.faucets, [{ id: "survey-faucet", name: "洗面器水嘴，二级水效，无压力补偿", maxUnits: 20,
      beforeLpm: 8, afterLpm: 6, minutesPerDay: 10, daysPerYear: 250, unitCost: 30 }]);
    assert.match(choose.sources["faucets.survey-faucet.afterLpm"] ?? "", /GB-25501-2019-TABLE-1.*待核/u);
    assert.equal(started.state.values.waterSavingFaucetAfterLpm, undefined);

    const reviewed = (await workbench.mutate("water-saving", action("review", choose), context)).waterSaving!;
    assert.equal(reviewed.preview?.targetM3, 100);
    assert.equal(reviewed.preview?.rows[0]?.unitAnnualM3, 5);
    assert.match(reviewed.sources["faucets.survey-faucet.afterLpm"] ?? "", /待核/u);

    const result = (await workbench.mutate("water-saving", action("confirm", reviewed), context)).waterSaving?.result;
    assert.equal(result?.status, "optimal");
    assert.equal(result?.annualSavingM3, 100);
    assert.equal(result?.investment, 600);
  });
});

test("incomplete survey remains editable and cannot borrow demonstration data", async () => {
  await fixture(async (home, workspace) => {
    const workbench = new EnergyWorkbench(home, workspace, "");
    const saved = await workbench.mutate("save", { revision: 0, values: {
      historyYear3: "2025", historyWaterM33: "2000", waterTargetPct: "10", waterSavingFaucetCount: "20",
      waterSavingFaucetSpecification: "洗面器水嘴，二级水效，无压力补偿", waterSavingFaucetBeforeLpm: "5.5",
    } }, context);
    const started = await workbench.mutate("water-saving", { op: "start", revision: saved.state.revision }, context);
    const choose = started.waterSaving!;
    assert.equal(choose.inputs.baselineYear, 2025);
    assert.equal(choose.inputs.baselineM3, 2000);
    assert.equal(choose.inputs.targetRatePct, undefined);
    assert.equal(choose.inputs.fixedCost, undefined);
    assert.equal(choose.inputs.meterScope, undefined);
    assert.equal(choose.inputs.faucets[0]?.maxUnits, 20);
    assert.equal(choose.inputs.faucets[0]?.unitCost, undefined);
    assert.equal(choose.inputs.faucets[0]?.afterLpm, undefined);
    assert.match(choose.sources["faucets.survey-faucet.afterLpm"] ?? "", /高于已填改造前流量/u);
    await assert.rejects(workbench.mutate("water-saving", action("review", choose), context), { code: "ENERGY_WATER_SAVING_INPUT" });
    const example = (await workbench.mutate("water-saving", { ...action("review", choose), useDefaults: true }, context)).waterSaving!;
    assert.equal(example.preview?.targetM3, 120.75);
    assert.match(example.sources.baselineM3 ?? "", /辉县/u);
  });
});
