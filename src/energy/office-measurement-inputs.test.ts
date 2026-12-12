import assert from "node:assert/strict";
import test from "node:test";
import { calculateOfficeFields } from "./office-formulas.js";
import { lightingOptimizationTool, monitoringPlatformTool, rainwaterStart, reviewRainwaterOperation, solarPvTool, transformerEfficiencyTool,
  waterSavingStart, type OfficeMeasurementData } from "./office-measurement-inputs.js";

function project(values: Record<string, string> = {}, extra: Partial<OfficeMeasurementData> = {}): OfficeMeasurementData {
  return {
    state: { revision: 0, values, edits: {}, conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
    calculations: calculateOfficeFields(values), surveySources: {}, projectDefaults: {}, linkedValues: {},
    projectOnly: true, ...extra,
  };
}

test("project tool cards keep available source evidence and preserve partial fields for review", () => {
  const data = project({
    projectAddress: "河南省新乡市辉县市",
    baselineYear: "2025", waterM3: "2100", electricityPrice: "0.82", waterSavingFaucetCount: "8",
    waterSavingFaucetAfterLpm: "4", rainUnitAnnualM3: "3.5", rainUnitCost: "900",
    lightingRetrofitBaselineKwh: "750", lamp1Count: "35", lamp2BeforeW: "32", lamp2UnitCost: "80",
    lamp3Count: "0", electricMeterCount: "17", meter1Target: "10", meter1Installed: "8",
    monitorGatewayCount: "2", monitorGatewayUnitCost: "600",
    solarMountType: "屋顶", solarRoofCapacityKw: "80", transformerOldModel: "S11-200", transformerCapacity: "200",
  }, {
    surveySources: {
      baselineWater: "基线 V2 · 水表台账第 4 页", meter1Installed: "计量台账第 7 页", lamp1Count: "灯具清册第 5 页",
      lamp2UnitCost: "照明报价第 1 页", waterSavingFaucetAfterLpm: "样板检测第 6 页", rainUnitAnnualM3: "雨水校核第 9 页",
      solarRoofCapacityKw: "屋面初设第 8 页", transformerOldModel: "铭牌照片 3",
    },
  });

  const lighting = lightingOptimizationTool.start(data);
  assert.equal(lighting.inputs.baselineKwh, 750);
  assert.equal(lighting.inputs.electricityPrice, 0.82);
  assert.deepEqual(lighting.inputs.groups.map(({ id, beforeW, count }) => ({ id, beforeW, count })), [
    { id: "lamp1", beforeW: undefined, count: 35 },
    { id: "lamp2", beforeW: 32, count: undefined },
  ]);
  assert.deepEqual(lighting.inputs.groups[1]?.candidates, [{ id: "lamp2-proposal", name: "方案拟选灯具", unitCost: 80 }]);
  assert.match(lighting.sources["groups.lamp1.count"]!, /灯具清册第 5 页/u);
  assert.match(lighting.sources["candidates.lamp2-proposal.unitCost"]!, /照明报价第 1 页/u);

  const monitoring = monitoringPlatformTool.start(data);
  assert.deepEqual(monitoring.inputs.meterRows[0], { id: "meter1", target: 10, installed: 8 });
  assert.equal(monitoring.inputs.existingMeters.electric, 17);
  assert.equal(monitoring.inputs.investment.items.find(row => row.id === "monitorGatewayCount")?.unitCost, 600);
  assert.match(monitoring.sources["meterRows.meter1.installed"]!, /计量台账第 7 页/u);

  const water = waterSavingStart(data);
  assert.equal(water.inputs.baselineM3, 2100);
  assert.equal(water.inputs.faucets[0]?.afterLpm, 4);
  assert.match(water.sources.baselineM3!, /基线 V2/u);
  assert.match(water.sources["faucets.survey-faucet.afterLpm"]!, /样板检测第 6 页/u);

  const rain = rainwaterStart(data);
  assert.equal(rain.inputs.mode, "known");
  assert.equal(rain.inputs.unitAnnualM3, 3.5);
  assert.match(rain.sources.unitAnnualM3!, /雨水校核第 9 页/u);

  const pv = solarPvTool.start(data);
  assert.equal(pv.inputs.solarRoofCapacityKw, "80");
  assert.match(pv.sources.solarRoofCapacityKw!, /屋面初设第 8 页/u);

  const transformer = transformerEfficiencyTool.start(data);
  assert.equal(transformer.inputs.transformerOldModel, "S11-200");
  assert.match(transformer.sources.transformerOldModel!, /铭牌照片 3/u);
});

test("empty conversation cards leave site values blank and keep independent manual examples", () => {
  assert.equal(waterSavingStart(project()).inputs.baselineM3, undefined);
  const rain = rainwaterStart(project());
  assert.equal(rain.inputs.mode, "simulated");
  assert.equal(rain.inputs.unitCost, undefined);
  assert.equal(rain.projectInputsRequired, true);
  assert.equal(waterSavingStart(project({}, { projectOnly: false })).inputs.baselineM3, 4025);
  assert.equal(rainwaterStart(project({}, { projectOnly: false })).inputs.mode, "sample");
});

test("rainwater review requires a checked area and first flush when their sources conflict", () => {
  const excludedInputIds = new Set(["projectAddress", "rainConnectedRoofM2", "rainFirstFlushM3"]);
  const data = project({ projectName: "河南辉县项目", rainRoofProjectedM2: "900" }, { excludedInputIds });
  const card = rainwaterStart(data);
  assert.equal(card.inputs.city, undefined);
  assert.equal(card.inputs.connectedRoofM2, undefined);
  assert.match(card.sources.connectedRoofM2!, /冲突/u);
  const inputs = { ...card.inputs, city: "河南省新乡市辉县市", baselineM3: 1000, targetRatePct: 3,
    unitCost: 1000, maxUnits: 12, runoffCoefficient: 0.8, tankM3: 20, dailyDemandM3: 10 };
  assert.throws(() => reviewRainwaterOperation(card, inputs, data.state.values, excludedInputIds), /接入面积的资料存在冲突/u);
  const confirmedArea = { ...inputs, connectedRoofM2: 450 };
  assert.throws(() => reviewRainwaterOperation(card, confirmedArea, data.state.values, excludedInputIds), /弃流量的资料存在冲突/u);
  const checked = reviewRainwaterOperation(card, { ...confirmedArea, firstFlushM3: 0 }, data.state.values, excludedInputIds);
  assert.equal(checked.inputs.connectedRoofM2, 450);
  assert.equal(checked.inputs.firstFlushM3, 0);
  assert.equal(checked.sources.connectedRoofM2, "本次输入");
  assert.equal(checked.sources.firstFlushM3, "本次输入");
});
