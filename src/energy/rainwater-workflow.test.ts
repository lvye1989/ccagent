import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { energyTierCoefficientTableTool } from "../tools/energyTierCoefficientTableTool.js";
import { toolResultText } from "../tools/Tool.js";
import { isRainwaterToolRequest } from "./office-chat-intent.js";
import { projectRainfallLocality } from "./rainfall-locality.js";
import { EnergyWorkbench } from "./workbench.js";

const request = "请采用雨水回用测算工具";
const context = { signal: new AbortController().signal, assertCurrent: async () => {} };

async function fixture(run: (home: string) => Promise<void>) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-rainwater-")));
  try { await run(home); }
  finally { await rm(home, { recursive: true, force: true }); }
}

test("survey precipitation lookup extracts only an administrative locality", () => {
  assert.equal(projectRainfallLocality("广东省佛山市南海区桂城街道XX大道88号"), "广东省佛山市南海区");
  assert.equal(projectRainfallLocality("上海市浦东新区张江路100号"), "上海市浦东新区");
  assert.equal(projectRainfallLocality("陕西省西安市市辖区某街道"), "陕西省西安市");
  assert.equal(projectRainfallLocality("浙江省台州市路桥区"), "浙江省台州市路桥区");
  assert.equal(projectRainfallLocality("佛山"), "佛山");
  assert.equal(projectRainfallLocality("紫金小区"), undefined);
  assert.equal(projectRainfallLocality("科技大道206号", "西安市政府合同能源管理项目"), "西安市");
  assert.equal(projectRainfallLocality("运维办公大楼201室"), undefined);
});

test("survey import prepares a location-scoped offer and loads the approved daily rainfall series", async () => {
  await fixture(async home => {
    const workbench = new EnergyWorkbench(home, home, home);
    assert.equal(await workbench.projectRainfallOffer(context.signal), null);
    const address = "陕西省西安市碑林区长安北路18号";
    const files = [{ name: "项目地址.txt", data: Buffer.from(`项目地址：${address}`).toString("base64") }];
    await workbench.mutate("import", { revision: 0, files }, context);
    const offer = await workbench.projectRainfallOffer(context.signal);
    assert.equal(offer?.locality, "陕西省西安市碑林区", "municipal data does not count as an exact district series");
    await assert.rejects(workbench.rainfall.read({ city: offer!.locality, exactLocation: true }), /未覆盖/u);
    const dates = Array.from({ length: 366 }, (_, day) =>
      new Date(Date.UTC(2024, 0, day + 1)).toISOString().slice(0, 10) + ",4");
    let downloads = 0;
    const download = async (locality: string) => {
      downloads++;
      assert.equal(locality, "陕西省西安市碑林区");
      return { city: "西安市碑林区", aliases: [locality], location: "碑林区数据点", label: "测试降水",
        sourceUrl: "https://example.test/daily", csv: ["date,mm", ...dates].join("\n") };
    };
    const loaded = await workbench.acquireProjectRainfall(offer!.token, context, download);
    assert.equal(downloads, 1);
    assert.match(loaded.datasetId ?? "", /^uploaded-/u);
    assert.deepEqual(loaded.years, [2024]);
    assert.equal(await workbench.projectRainfallOffer(context.signal), null);
    assert.deepEqual((await workbench.rainfall.read({ city: offer!.locality, exactLocation: true })).years, [2024]);
    const surveyed = await workbench.mutate("survey-save", { revision: (await workbench.view()).state.revision, values: {
      projectAddress: address, waterM3: "1000", waterTargetPct: "3", rainCatchmentRoofType: "硬质屋面", rainRoofProjectedM2: "300",
      rainConnectedRoofM2: "100", rainTankEffectiveM3: "1", rainDailyDemandM3: "0.5",
      rainUnitCost: "4000", rainMaxUnits: "5",
    } }, context);
    const started = await workbench.mutate("rainwater", { op: "start", revision: surveyed.state.revision }, context);
    assert.equal(started.rainwater?.inputs.city, offer!.locality);
    assert.equal(started.rainwater?.inputs.mode, "simulated");
    assert.equal(started.rainwater?.inputs.runoffCoefficient, 0.85);
    assert.equal(started.rainwater?.inputs.firstFlushM3, 0.25);
    assert.equal(started.rainwater?.inputs.connectedRoofM2, 100);
    assert.equal(started.rainwater?.inputs.unitCost, 4000);
    assert.equal(started.projectDefaults.rainRunoffCoefficient?.requiresVerification, true);
    assert.equal(started.projectDefaults.rainFirstFlushM3?.requiresVerification, true);
    const contextFields = (await workbench.agentContext(false, { query: "雨量径流系数" })).fields;
    assert.equal(contextFields.find(({ id }) => id === "rainRunoffCoefficient")?.requiresVerification, true);
    assert.match(contextFields.find(({ id }) => id === "rainRunoffCoefficient")?.sources?.[0]?.url ?? "", /mohurd\.gov\.cn/u);
    const reviewed = await workbench.mutate("rainwater", { op: "review", id: started.rainwater!.id,
      rainwaterRevision: started.rainwater!.revision }, context);
    const calculated = await workbench.mutate("rainwater", { op: "confirm", id: reviewed.rainwater!.id,
      rainwaterRevision: reviewed.rainwater!.revision }, context);
    assert.equal(calculated.rainwater?.result?.rainfall?.datasetId, loaded.datasetId);
    assert.ok(Math.abs((calculated.rainwater?.result?.annualReuseM3 ?? NaN) - 32.94) < 1e-8);
    const tier = { id: "rain", measureId: "rainwater", inputs: { ...reviewed.rainwater!.inputs, city: address } };
    const preview = await workbench.execution.previewTiers({ tiers: [tier] });
    assert.deepEqual(preview.rows[0]?.rainfall, calculated.rainwater?.result?.rainfall);
    assert.equal(preview.rows[0]?.annualWaterSavingM3, calculated.rainwater?.result?.annualReuseM3);
    assert.match(preview.sourceCatalog[loaded.datasetId!]!, /测试降水.*碑林区数据点.*2024.*example\.test\/daily/u);
    const isolated = new EnergyWorkbench(path.join(home, "other-account"), home, "");
    const missing = await isolated.execution.previewTiers({ tiers: [tier] });
    assert.equal(missing.rows[0]?.rainfall, undefined, "do not substitute the bundled municipality for a missing district");
    assert.match(missing.rows[0]!.missing.join(" "), /未覆盖 陕西省西安市碑林区/u);
    const standalone = await energyTierCoefficientTableTool.call({ tiers: [tier] }, { cwd: home });
    assert.match(toolResultText(standalone.content), /未覆盖 陕西省西安市碑林区/u);
    assert.ok(!toolResultText(standalone.content).includes(loaded.datasetId!));
    const scoped = await energyTierCoefficientTableTool.call({ tiers: [tier] }, { cwd: home,
      previewEnergyTiers: (input, signal) => workbench.execution.previewTiers(input, signal) });
    assert.equal(toolResultText(scoped.content), JSON.stringify(preview));
    const reopened = new EnergyWorkbench(home, home, home);
    assert.equal((await reopened.acquireProjectRainfall(offer!.token, context, download)).datasetId, loaded.datasetId);
    assert.equal(downloads, 1, "An available series is not downloaded again");

    const revision = (await reopened.view()).state.revision;
    await reopened.mutate("survey-save", { revision, values: { projectAddress: "陕西省西安市" } }, context);
    assert.equal(await reopened.projectRainfallOffer(context.signal), null, "the bundled city is already available");
    await assert.rejects(reopened.acquireProjectRainfall(offer!.token, context, download), { code: "ENERGY_RAINFALL_LOCATION_CHANGED" });
    assert.equal(downloads, 1);
  });
});

test("rainwater survey starts project-specific reviews with incomplete inputs and preserves explicitly entered zeros", async () => {
  await fixture(async home => {
    const workbench = new EnergyWorkbench(home, home, home);
    const surveyed = await workbench.mutate("survey-save", { revision: 0, values: {
      projectAddress: "陕西省西安市", waterM3: "1500", waterTargetPct: "3", rainCatchmentRoofType: "硬屋面",
      rainConnectedRoofM2: "100㎡", rainRunoffCoefficient: "0", rainFirstFlushM3: "0",
      rainTankVolume: "2",
    } }, context);
    const { rainwater } = await workbench.mutate("rainwater", { op: "start", revision: surveyed.state.revision }, context);
    const start = rainwater!;
    assert.equal(start.inputs.runoffCoefficient, 0);
    assert.equal(start.inputs.firstFlushM3, 0);
    assert.equal(start.inputs.unitCost, undefined);
    assert.equal(start.inputs.tankM3, undefined, "nominal volume is not usable storage");
    assert.equal(start.inputs.maxUnits, undefined);
    await assert.rejects(workbench.mutate("rainwater", { op: "review", id: start.id,
      rainwaterRevision: start.revision }, context), { code: "ENERGY_RAINWATER_INPUT" });
  });
});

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
      assert.equal(selection.inputs.mode, entry === "chat" ? "simulated" : "sample");
      if (entry === "chat") assert.equal(selection.inputs.baselineM3, undefined);
      const command = (op: string, revision = selection.revision) => ({ op, id: selection.id, rainwaterRevision: revision });
      await assert.rejects(workbench.mutate("rainwater", command("confirm"), context), { code: "ENERGY_RAINWATER_CONFIRM" });

      const reviewed = await workbench.mutate("rainwater", {
        ...command("review"), ...(entry === "chat" ? { inputs: { mode: "sample" } } : {}),
      }, context);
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

test("rainwater simulation uses the workspace database and records the selected dataset", async () => {
  await fixture(async home => {
    const workspace = path.join(home, "weather");
    const uploader = new EnergyWorkbench(home, workspace, "");
    const workbench = new EnergyWorkbench(home, workspace, "", "e46dfa47-b328-442b-8c54-99258f776151");
    const csv = ["日期,日降水量(mm)", ...Array.from({ length: 365 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10);
      return `${date},${index === 0 ? 20 : 0}`;
    })].join("\n");
    const { item } = await uploader.rainfall.upload({
      city: "测试地点市", location: "项目附近站点", label: "站点实际记录", csv,
    }, context);

    const start = (await workbench.mutate("chat", { revision: 0, message: request }, context)).rainwater!;
    const reviewed = (await workbench.mutate("rainwater", {
      op: "review", id: start.id, rainwaterRevision: start.revision,
      inputs: { mode: "simulated", city: "测试地点市", baselineM3: 100, targetRatePct: 5,
        roofProjectedM2: 900, connectedRoofM2: 450, runoffCoefficient: 1, firstFlushM3: 0,
        tankM3: 10, dailyDemandM3: 10, unitCost: 3334, maxUnits: 12 },
    }, context)).rainwater!;
    const done = await workbench.mutate("rainwater", {
      op: "confirm", id: reviewed.id, rainwaterRevision: reviewed.revision,
    }, context);
    assert.deepEqual(done.rainwater?.result?.rainfall, {
      label: "站点实际记录", location: "项目附近站点", years: [2026], datasetId: item.id,
    });
    assert.equal(done.rainwater?.result?.annualReuseM3, 9);
    await workbench.mutate("survey-save", { revision: done.state.revision, values: {
      projectName: "水务办公楼", buildingArea: "1200", facilityUse: "公共办公", baselineYear: "2025", electricityKwh: "120000", waterM3: "100",
    } }, context);
    const current = await workbench.databaseBaseline();
    const { approved } = await workbench.confirmDatabaseBaseline({ revision: current.revision, reviewer: "核定员",
      boundary: "主楼电水总表", periodStart: "2025-01-01", periodEnd: "2025-12-31", enabledDirections: ["rainwater"],
      evidence: Object.fromEntries(current.metrics.map(metric => [metric.id, { source: "总表与建筑台账", date: "2026-01-05", kind: "actual" }])) }, context);
    assert.ok(approved);
    const tier = { id: "rain", measureId: "rainwater", inputs: reviewed.inputs, basis: "approved_design",
      annualOperatingCost: 0, sourceIds: ["雨水报价"] };
    const prepare = () => workbench.execution.prepare({ baselineVersion: approved.version, baselineFingerprint: approved.fingerprint,
      finance: { analysisYears: 10, discountRatePct: 6 }, constraints: { budget: 4000, requiredMeasures: ["rainwater"] },
      assumptions: { waterPrice: 5, waterCarbonFactor: 0.3, sourceIds: ["用水核定"] }, tiers: [tier] }, { actor: "核定员", ...context });
    const run = await prepare();
    const row = run.coefficientTable.rows[0]!;
    assert.equal(row.status, "confirmed");
    assert.deepEqual(row.rainfall, done.rainwater?.result?.rainfall);
    assert.equal(row.annualWaterSavingM3, done.rainwater?.result?.annualReuseM3);
    assert.ok(run.result.candidates[0]?.sourceIds.includes(item.id));
    assert.match(row.rainfallFingerprint!, /^[0-9a-f]{64}$/u);
    const newer = await uploader.rainfall.upload({ city: "测试地点市", location: "另一站点", label: "新记录",
      csv: csv.replace("01-01,20", "01-01,40") }, context);
    const next = await prepare();
    assert.equal(next.coefficientTable.rows[0]?.rainfall?.datasetId, newer.item.id);
    assert.notEqual(next.coefficientTable.fingerprint, run.coefficientTable.fingerprint);
    assert.notEqual(next.coefficientTable.rows[0]?.rainfallFingerprint, row.rainfallFingerprint);
    assert.equal((await workbench.execution.review.read(run.id)).coefficientTable.rows[0]?.rainfall?.datasetId, item.id);
    const manual = await workbench.execution.previewTiers({ tiers: [{ ...tier, inputs: { ...tier.inputs, dailyRainCsv: csv } }] });
    assert.match(manual.rows[0]?.rainfall?.datasetId ?? "", /^csv-/u);
    assert.equal(manual.rows[0]?.rainfallFingerprint, row.rainfallFingerprint);
    const other = new EnergyWorkbench(home, path.join(home, "other-workspace"), "");
    assert.deepEqual((await other.rainfall.query({ query: "测试地点市" })).items, []);
  });
});
