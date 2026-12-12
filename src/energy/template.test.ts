import { strict as assert } from "node:assert";
import { test } from "node:test";
import { calculateEnergyFinance } from "./finance.js";
import { officeSource } from "./office-source.js";
import { paragraphFields } from "./office-mapping.js";
import { isOfficeCalculatedField } from "./office-formulas.js";
import { calculateOfficeFields, officeDraftNoteIds, officeTemplate } from "./template.js";
import type { EnergyCalculation, EnergyParagraph } from "./types.js";

function near(actual: EnergyCalculation, expected: number) {
  assert.ok(actual.value !== null && Math.abs(actual.value - expected) < 1e-8, `${actual.label}: ${actual.value} ≠ ${expected}`);
}

test("office template retains all report chapters and data tables with stable Word addresses", () => {
  const before = new Map<string, string>();
  for (const [id, , raw] of officeSource) {
    if (typeof raw === "string") before.set(id, raw);
    else raw.forEach((row, rowIndex) => row.forEach((cell, columnIndex) => cell.forEach((paragraph, index) => before.set(`${id}-r${rowIndex}-c${columnIndex}-p${index}`, paragraph))));
  }
  for (const [id, fields] of Object.entries(paragraphFields)) {
    const raw = before.get(id);
    assert.ok(raw, `Unknown Word paragraph: ${id}`);
    assert.equal([...raw.matchAll(/【[^】]*】/gu)].length, fields.length, id);
  }
  const tableIds = officeTemplate.blocks.filter(block => block.kind === "table").map(block => block.id);
  assert.deepEqual(tableIds, officeSource.filter(([id]) => id.startsWith("t") && !officeDraftNoteIds.has(id)).map(([id]) => id));
  const chapters = officeTemplate.blocks.filter((block): block is EnergyParagraph => block.kind === "paragraph" && block.style === "h1");
  assert.deepEqual(chapters.map(heading => heading.id), ["p92", "p166", "p182", "p272", "p302"]);
  const fields = new Set(officeTemplate.fields.map(field => field.id));
  const calculations = calculateOfficeFields({});
  for (const [id, keys] of Object.entries(paragraphFields)) {
    const tokens = [...before.get(id)!.matchAll(/【([^】]*)】/gu)];
    keys.forEach((key, index) => {
      assert.equal(tokens[index]![1]!.startsWith("（自动计算）"), Object.hasOwn(calculations, key), `${id} ${key}`);
    });
  }
  for (const block of officeTemplate.blocks) {
    const paragraphs = block.kind === "table" ? block.rows.flat(2) : [block];
    for (const paragraph of paragraphs) {
      assert.ok(before.has(paragraph.id));
      for (const part of paragraph.parts) if (typeof part !== "string") assert.ok(fields.has(part.field), part.field);
      for (const formula of paragraph.formulas ?? []) assert.ok(calculations[formula], formula);
    }
  }
});

test("office draft omits the retired water calculation, baseline section and problem references", () => {
  const paragraphs = new Map(officeTemplate.blocks.flatMap(block => block.kind === "paragraph" ? [[block.id, block] as const] : []));
  const text = (id: string) => paragraphs.get(id)!.parts.map(part => typeof part === "string" ? part : `【${part.field}】`).join("");

  assert.match(text("p125"), /基准年用水.+占全年.+月度用水见表1-6/u);
  for (const id of ["p125", "p127"]) assert.doesNotMatch(text(id), /人均(?:年)?生活用水量/u);
  assert.ok(!paragraphs.get("p125")!.formulas?.includes("perPersonWater"));
  assert.equal(isOfficeCalculatedField("perPersonWater"), false);
  assert.equal(isOfficeCalculatedField("baselineWaterPerPerson"), true);
  assert.ok(!paragraphs.has("p136") && !paragraphs.has("p137"));

  assert.match(text("p140"), /基准年供热量为【baselineHeat】GJ。$/u);
  assert.match(text("p141"), /占全年【lightingKwhShare】%。$/u);
  assert.match(text("p142"), /占全年【summerElectricityPct】%。$/u);
  assert.match(text("p143"), /第1\.2\.4节基准年总用水【baselineWater】m³。$/u);
  assert.match(text("p144"), /按适用情况对应第3\.2节。$/u);
  assert.match(text("p145"), /配备率【meter6Pct】%。$/u);
});

test("historic energy, heat and carbon use matched years and explicit units", () => {
  const result = calculateOfficeFields({
    buildingArea: "１３，０００㎡", occupants: "200", baselineYear: "2024", historyYear1: "2023", historyYear2: "2024", historyYear3: "2025",
    historyElectricity1: "8", historyElectricity2: "10", historyElectricity3: "12", historyElectricityCost1: "50000", historyElectricityCost2: "75000", historyElectricityCost3: "85000",
    historyWater2: "1.2", heatingArea: "13000", heatingDailyPrice: "0.28", heatingDays: "120", heatPrice: "72.8",
    heatCoalFactor: "34", electricityCarbonFactor: "0.5", heatCarbonFactor: "70", gasM3: "0", gasolineL: "0", heatingSupplementCoal: "0",
  });
  near(result.baselineElectricity, 100000);
  near(result.baselineWater, 12000);
  near(result.baselineElectricityPrice, .75);
  near(result.weightedElectricityPrice, .7);
  near(result.basisHeatCost, 436800);
  near(result.baselineHeat, 6000);
  near(result.baselineCoal, 216.29);
  near(result.perPersonEnergy, 1081.45);
  near(result.noHeatEnergyIntensity, 12290 / 13000);
  near(result.baselineCarbon, 470);
  near(result.carbonIntensity, 470000 / 13000);
});

test("lighting, rain, solar and transformer use confirmed engineering inputs", () => {
  const result = calculateOfficeFields({
    lamp1Count: "10", lamp1BeforeW: "40", lamp1AfterW: "20", lamp1UnitCost: "80", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", lightingHours: "2000",
    solarCapacityKw: "88", solarEquivalentHours: "1100", solarSelfUsePct: "80%", solarActualKwh: "96800", solarTheoryKwh: "110000",
    electricityPrice: "0.75", electricityCarbonFactor: "0.5", waterM3: "10000", waterPrice: "4", waterTargetPct: "3",
    rainEffectiveReuseM3: "380", rainReplaceableDemandM3: "500", heatGj: "5000", heatingTargetPct: "10", heatPrice: "70", heatBillingMode: "热量计费",
    transformerOldIdleW: "290", transformerOldLoadW: "1500", transformerNewIdleW: "135", transformerNewLoadW: "1265", transformerLoadPct: "70", transformerHours: "8760", transformerRetrofitCount: "1",
    transformerInBaseline: "是", transformerActiveKw: "80", transformerApparentKva: "100", transformerInputKw: "90", transformerOutputKw: "86.4",
  });
  near(result.lightingEquipmentCost, 800);
  near(result.lightingSavingKwh, 400);
  near(result.lightingSavingCarbon, .2);
  near(result.solarGenerationKwh, 96800);
  near(result.solarSelfUseWan, 7.744);
  near(result.solarEfficiency, 88);
  near(result.rainSavedWater, 300);
  near(result.rainWaterValue, 1200);
  near(result.heatingSavingCost, 35000);
  near(result.transformerSavingKwh, 2366.514);
  near(result.annualElectricitySaving, 80206.514);
  near(result.powerFactor, .8);
  near(result.transformerEfficiency, 96);
});

test("contract and finance calculations share the same investment and cash-flow signs", () => {
  const result = calculateOfficeFields({
    lightingInvestment: "1000000", solarInvestment: "0", waterInvestment: "0", monitorInvestment: "0", heatingInvestment: "0", transformerInvestment: "0",
    contingencyPct: "0", annualNetSaving: "500000", annualCashFlows: "600000，600000", discountPct: "10", companyInvestment: "300000", companySharePct: "30", sharedBenefit: "50000",
    serviceBaseEnergyCost: "100000", serviceAdjustmentPct: "-5",
  });
  near(result.totalInvestment, 1000000);
  near(result.staticPayback, 1 + (100 - 60) / 60);
  near(result.netPresentValue, (60 / 1.1 + 60 / 1.1 ** 2 - 100) * 10000);
  near(result.discountedPayback, 1 + (100 - 60 / 1.1) / (60 / 1.1 ** 2));
  near(result.internalRateOfReturn, ((60 + Math.sqrt(27600)) / 200 - 1) * 100);
  near(result.companyShareCalculatedPct, 30);
  near(result.ownerBenefit, 35000);
  near(result.serviceCompanyBenefit, 15000);
  near(result.contractAdjustedFee, 95000);
});

test("missing inputs, unsupported values and zero denominators do not become made-up values", () => {
  const result = calculateOfficeFields({ electricityKwh: "10 万kWh", buildingArea: "0", solarCapacityKw: "100", solarEquivalentHours: "1000", solarSelfUsePct: "101" });
  assert.equal(result.baselineElectricity.value, null);
  assert.ok(result.baselineElectricity.missing.includes("electricityKwh"));
  assert.equal(result.electricityIntensity.value, null);
  assert.equal(result.solarSelfUseKwh.value, null);
  assert.ok(result.solarSelfUseKwh.missing.includes("solarSelfUsePct"));
  assert.equal(result.baselineCarbon.value, null);
  assert.equal(result.internalRateOfReturn.value, null);
});

test("stored result text cannot replace missing inputs or propagate through dependent formulas", () => {
  assert.equal(isOfficeCalculatedField("annualElectricitySaving"), true);
  assert.equal(isOfficeCalculatedField("lamp1Count"), false);
  assert.equal(isOfficeCalculatedField("annualNetSaving"), false);
  assert.equal(isOfficeCalculatedField("lightingInvestment"), false);

  const result = calculateOfficeFields({
    baselineElectricityWan: "5", lightingSavingKwh: "700", annualElectricitySaving: "720",
    lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", solarCapacityKw: "0", transformerRetrofitCount: "0",
    basisElectricityPrice: "1.5",
  });
  near(result.baselineElectricity, 50000);
  assert.equal(result.annualElectricitySaving.value, null);
  assert.ok(result.annualElectricitySaving.missing.includes("lamp1Count"));
  assert.ok(!result.annualElectricitySaving.missing.includes("lightingSavingKwh"));
  assert.equal(result.annualElectricitySavingCost.value, null);
  assert.equal(result.basisElectricityPrice.value, null);
});

test("scope, physical limits and explicit inputs control engineering calculations", () => {
  const result = calculateOfficeFields({
    electricityKwh: "100", electricityMonth6: "110", electricityMonth7: "10", electricityMonth8: "10",
    waterM3: "10", highWaterM3: "11", meter1Target: "2", meter1Installed: "1.5", electricMeterCount: "1.5",
    lamp1Count: "10", lamp1BeforeW: "40", lamp1AfterW: "20", lamp1Hours: "9000",
    lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", lightingHours: "2000",
    transformerLoadPct: "120", transformerActualKva: "80", transformerCapacity: "100",
    solarPanelCount: "2.5", solarPanelWp: "400", solarCapacityKw: "1", solarEquivalentHours: "1000",
  });
  for (const id of ["electricityShare6", "summerElectricityPct", "highWaterPct", "meter1Gap", "electricMeterCountUsed", "lightingSavingKwh", "transformerLoadUsedPct", "solarGenerationKwh"]) {
    assert.equal(result[id]?.value, null, id);
  }
  assert.ok(result.lightingSavingKwh.missing.includes("lamp1Hours"));
  assert.ok(result.transformerLoadUsedPct.missing.includes("transformerLoadPct"));
  near(result.transformerLoadCalculatedPct, 80);
  near(calculateOfficeFields({ solarPanelCount: "0", solarPanelWp: "0" }).solarGenerationKwh, 0);

  const inferred = calculateOfficeFields({
    lamp1Count: "10", lamp1BeforeW: "40", lamp1AfterW: "20", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0",
    lightingRetrofitBaselineKwh: "4000",
  });
  assert.equal(inferred.lightingEquivalentHours.value, null);
});

test("aggregate savings respect known baselines and preserve signed increases", () => {
  const base = {
    electricityKwh: "100", waterM3: "20", heatGj: "30", electricityCarbonFactor: "0.5", heatCarbonFactor: "70",
    electricityPrice: "1", waterPrice: "3", heatPrice: "70", heatingTargetPct: "0", waterTargetPct: "0",
    lamp1Count: "0", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", solarCapacityKw: "0", transformerRetrofitCount: "0",
  };
  const inconsistent = calculateOfficeFields({ ...base, otherSavingsElectricityKwh: "101", otherSavingsWaterM3: "21", otherSavingsHeatGj: "31" });
  for (const id of ["annualElectricitySaving", "annualWaterSaving", "annualHeatSaving", "annualCarbonSaving", "projectedCoalSaving", "annualElectricitySavingCost", "annualWaterSavingCost", "annualHeatSavingCost"]) {
    assert.equal(inconsistent[id]?.value, null, id);
  }
  const increased = calculateOfficeFields({ ...base, otherSavingsElectricityKwh: "-10", otherSavingsWaterM3: "-2", otherSavingsHeatGj: "-3" });
  near(increased.annualElectricitySavingsPct, -10);
  near(increased.retrofitWater, 22);
  near(increased.annualHeatSaving, -3);
  const invalid = calculateOfficeFields({ ...base, otherSavingsElectricityKwh: "待核" });
  assert.ok(invalid.annualElectricitySaving.missing.includes("otherSavingsElectricityKwh"));
  const confirmedHeatRevenue = calculateOfficeFields({ ...base, otherHeatRealizableSavingWan: "120" });
  near(confirmedHeatRevenue.annualHeatSavingCost, 120);
});

test("explains an invalid single-transformer load in the three proposal totals", () => {
  const inputs = {
    electricityKwh: "100000", electricityCarbonFactor: "0.5", heatGj: "0", gasM3: "0", gasolineL: "0", heatingTargetPct: "0",
    lamp1Count: "0", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", solarCapacityKw: "0",
    transformerTotalCapacity: "1045", transformerCapacity: "100", transformerActualKva: "1045", transformerRetrofitCount: "1",
    transformerInBaseline: "是", transformerHours: "4000",
    transformerOldIdleW: "300", transformerNewIdleW: "100", transformerOldLoadW: "1500", transformerNewLoadW: "1000",
  };
  const expected = {
    message: "填写的实际负载 1,045 kVA 超过拟改造单台的额定容量 100 kVA。请核对同一台设备的容量和实际负载，或填写经核定的实际负载率。",
    fields: ["transformerActualKva", "transformerCapacity", "transformerLoadPct"],
  };
  const invalid = calculateOfficeFields(inputs);
  for (const id of ["annualElectricitySavingWan", "energySavingsPct", "carbonSavingsPct"]) {
    assert.equal(invalid[id]!.value, null);
    assert.deepEqual(invalid[id]!.missing, []);
    assert.deepEqual(invalid[id]!.issues, [expected]);
  }
  const missing = calculateOfficeFields({ ...inputs, transformerActualKva: "" });
  assert.deepEqual(missing.annualElectricitySavingWan.missing, ["transformerActualKva"]);
  assert.equal(missing.annualElectricitySavingWan.issues, undefined);
  const zeroCapacity = calculateOfficeFields({ ...inputs, transformerCapacity: "0" });
  assert.match(zeroCapacity.annualElectricitySavingWan.issues?.[0]?.message ?? "", /额定容量须大于 0/u);
  for (const field of ["transformerActualKva", "transformerLoadPct"]) {
    const result = calculateOfficeFields({ ...inputs, [field]: "60" });
    near(result.annualElectricitySavingWan, 0.152);
    near(result.energySavingsPct, 1.52);
    near(result.carbonSavingsPct, 1.52);
    assert.equal(result.annualElectricitySavingWan.issues, undefined);
    assert.equal(result.energySavingsPct.issues, undefined);
    assert.equal(result.carbonSavingsPct.issues, undefined);
  }
  const applied = calculateOfficeFields({ ...inputs, transformerLoadPct: "98" });
  near(applied.transformerLoadUsedPct, 98);
  near(applied.annualElectricitySavingWan, (200 + 500 * 0.98 ** 2) * 4000 / 1000 / 10000);
  assert.deepEqual(applied.transformerLoadCalculatedPct.issues, [expected]);
  assert.equal(applied.annualElectricitySavingWan.issues, undefined);
});

test("proposal estimates share engineering inputs while transformer and heating verification remain independent", () => {
  const inputs = {
    electricityKwh: "100000", heatGj: "1000", heatQuantityBasis: "暂按费用折算", gasM3: "0", gasolineL: "0",
    electricityCarbonFactor: "0.5", heatCarbonFactor: "110", heatCoalFactor: "34.12", heatingTargetPct: "10",
    lamp1Count: "10", lamp1BeforeW: "40", lamp1AfterW: "20", lightingHours: "2000",
    lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", solarCapacityKw: "10", solarEquivalentHours: "1000",
    solarSelfUsePct: "80", solarCountsForEnergy: "否", buildingArea: "10000",
    transformerRetrofitCount: "1", transformerInBaseline: "待核",
    transformerOldIdleW: "290", transformerOldLoadW: "1500", transformerNewIdleW: "135", transformerNewLoadW: "1265",
    transformerLoadPct: "70", transformerHours: "8760", electricityPrice: "0.7",
  };
  const projected = calculateOfficeFields(inputs);
  const verified = calculateOfficeFields({ ...inputs, measuredBaselineHeatGj: "1000", transformerInBaseline: "否" });
  for (const field of ["annualElectricitySavingWan", "annualElectricitySavingsPct", "retrofitElectricityWan",
    "proposalAnnualHeatSaving", "proposalAnnualCoalSaving", "proposalAnnualCarbonSaving", "proposalEnergySavingsPct",
    "proposalCarbonSavingsPct", "proposalRetrofitEnergyIntensitySavingsPct", "proposalCarbonIntensitySavingsPct"]) {
    assert.equal(projected[field].value, null, field);
    assert.equal(projected[field].estimate, verified[field].value, field);
    assert.match(projected[field].displayValue!, /【待核】初算/u, field);
    assert.equal(verified[field].estimate, undefined, field);
  }
  assert.equal(projected.annualElectricitySavingWan.displayValue, "【待核】初算 0.84");
  assert.equal(projected.annualElectricitySavingCost.value, null);
  assert.equal(projected.annualElectricitySavingCost.estimate, undefined);
  assert.deepEqual(projected.proposalEnergySavingsPct.missing, ["measuredBaselineHeatGj"]);
  assert.deepEqual(projected.proposalEnergySavingsPct.issues?.flatMap(issue => issue.fields), ["transformerInBaseline"]);
  const updated = calculateOfficeFields({ ...inputs, solarSelfUsePct: "60", heatingTargetPct: "5" });
  assert.equal(updated.annualElectricitySavingWan.displayValue, "【待核】初算 0.64");
  assert.ok(updated.proposalEnergySavingsPct.estimate! < projected.proposalEnergySavingsPct.estimate!);
  assert.ok(updated.proposalCarbonSavingsPct.estimate! < projected.proposalCarbonSavingsPct.estimate!);
  const withTransformer = calculateOfficeFields({ ...inputs, transformerInBaseline: "是" });
  near(withTransformer.annualElectricitySavingWan, (8400 + 2366.514) / 10000);
  assert.equal(withTransformer.proposalEnergySavingsPct.issues, undefined);
  assert.match(withTransformer.proposalEnergySavingsPct.estimateBasis!, /供热/u);
  const defaultLoad = new Set(["transformerActualKva", "transformerLoadPct"]);
  const withDefaultLoad = { ...inputs, transformerInBaseline: "是", transformerActualKva: "70", transformerCapacity: "100" };
  const provisionalLoad = calculateOfficeFields(withDefaultLoad, undefined, defaultLoad);
  assert.equal(provisionalLoad.annualElectricitySavingWan.value, null);
  assert.equal(provisionalLoad.annualElectricitySavingWan.estimate, withTransformer.annualElectricitySavingWan.value);
  assert.match(provisionalLoad.annualElectricitySavingWan.estimateBasis!, /默认负载/u);
  assert.equal(provisionalLoad.annualElectricitySavingCost.value, null);
  const invalidDefaultLoad = calculateOfficeFields({ ...withDefaultLoad, transformerActualKva: "110" }, undefined, defaultLoad);
  assert.equal(invalidDefaultLoad.annualElectricitySavingWan.estimate, undefined);
  const invalid = calculateOfficeFields({ ...inputs, solarSelfUsePct: "150" });
  for (const field of ["annualElectricitySavingWan", "proposalEnergySavingsPct", "proposalCarbonSavingsPct"]) {
    assert.equal(invalid[field].estimate, undefined, field);
    assert.ok(invalid[field].missing.includes("solarSelfUsePct"), field);
  }
  assert.equal(calculateOfficeFields({ ...inputs, measuredBaselineHeatGj: "x" }).proposalCarbonSavingsPct.estimate, undefined);
  const zero = calculateOfficeFields({ ...inputs, lamp1Count: "0", solarCapacityKw: "0", heatingTargetPct: "0" });
  assert.equal(zero.proposalCarbonSavingsPct.estimate, 0);
});

test("the proposal water target and forecast read the same design rate", () => {
  const dependencies = new Map<string, Set<string>>();
  const result = calculateOfficeFields({
    waterTargetPct: "3", waterM3: "1000", rainEffectiveReuseM3: "10", rainReplaceableDemandM3: "25",
  }, dependencies);
  near(result.proposalWaterTargetPct, 3);
  near(result.waterSavingsPct, 3);
  assert.deepEqual([...dependencies.get("proposalWaterTargetPct")!], ["waterTargetPct"]);
  assert.deepEqual(result.proposalWaterTargetPct.directInput, { field: "waterTargetPct", label: "目标节水率" });
  assert.deepEqual(calculateOfficeFields({}).proposalWaterTargetPct.missing, ["waterTargetPct"]);
  near(calculateOfficeFields({ waterTargetPct: "0" }).proposalWaterTargetPct, 0);
});

test("section 3.8 and table 3-4 use the same design water savings and payback basis", () => {
  const summary = officeTemplate.blocks.find(block => block.id === "p267");
  assert.ok(summary?.kind === "paragraph");
  assert.deepEqual(summary.parts.slice(-5), ["m³。按上述设计节水率测算，预计年节水量为", { field: "proposalTargetWaterSaving" },
    "m³，预计节水率为", { field: "proposalWaterTargetPct" }, "%。"]);
  const table = officeTemplate.blocks.find(block => block.id === "t15");
  assert.ok(table?.kind === "table");
  assert.deepEqual(table.rows[3][3][0].parts, [{ field: "proposalTargetWaterSaving" }]);
  assert.deepEqual(table.rows[3][7][0].parts, [{ field: "rainDesignPayback" }]);
  const values = { baselineYear: "2025", waterM3: "4025", waterTargetPct: "3", waterPrice: "5.5", waterInvestment: "11539" };
  const calculated = calculateOfficeFields(values);
  near(calculated.proposalTargetWaterSaving, 120.75);
  near(calculated.rainDesignPayback, 11539 / (120.75 * 5.5));
  assert.equal(calculated.baselineYearUsed.displayValue, "2025");
  near(calculated.rainSavedWater, 120.75);
  const revised = calculateOfficeFields({ ...values, waterTargetPct: "4", rainEffectiveReuseM3: "10", rainReplaceableDemandM3: "15" });
  near(revised.proposalWaterTargetPct, 4);
  near(revised.proposalTargetWaterSaving, 161);
  near(revised.rainSavedWater, 161);
  near(revised.rainDesignPayback, 11539 / (161 * 5.5));
  assert.equal(calculateOfficeFields({ ...values, waterPrice: "" }).rainDesignPayback.value, null);
});

test("table 1-9 links predicted water use and per-person decline to the water target", () => {
  const table = officeTemplate.blocks.find(block => block.id === "t8");
  assert.ok(table?.kind === "table");
  assert.deepEqual(table.rows[2][3][0].parts, [{ field: "proposalRetrofitWater" }]);
  assert.deepEqual(table.rows[2][4][0].parts, ["目标节水率", { field: "proposalWaterTargetPct" }, "%"]);
  assert.deepEqual(table.rows[8][3][0].parts, [{ field: "proposalRetrofitWaterPerPerson" }]);
  assert.deepEqual(table.rows[8][4][0].parts, ["降幅", { field: "proposalWaterPerPersonSavingsPct" }, "%"]);

  const values = { waterM3: "4025", occupants: "1500", waterTargetPct: "3" };
  const results = calculateOfficeFields(values);
  near(results.proposalRetrofitWater, 3904.25);
  near(results.proposalRetrofitWaterPerPerson, 3904.25 / 1500);
  near(results.proposalWaterPerPersonSavingsPct, 3);
  assert.equal(results.proposalWaterPerPersonSavingsPct.displayValue, "3");
  near(results.waterPerPersonSavingsPct, 3);
  const changed = calculateOfficeFields({ ...values, waterTargetPct: "10", retrofitOccupants: "1250", rainEffectiveReuseM3: "20",
    rainReplaceableDemandM3: "30" });
  near(changed.proposalRetrofitWater, 3622.5);
  near(changed.proposalRetrofitWaterPerPerson, 3622.5 / 1250);
  near(changed.proposalWaterPerPersonSavingsPct, -8);
  assert.equal(changed.proposalWaterPerPersonSavingsPct.displayValue, "-8");
  near(changed.rainSavedWater, 402.5);
  assert.deepEqual(calculateOfficeFields({ ...values, waterTargetPct: "" }).proposalRetrofitWaterPerPerson.missing, ["waterTargetPct"]);
  assert.deepEqual(calculateOfficeFields({ ...values, waterTargetPct: "" }).proposalWaterPerPersonSavingsPct.missing, ["waterTargetPct"]);
  assert.equal(calculateOfficeFields({ ...values, waterM3: "0" }).proposalWaterPerPersonSavingsPct.displayValue, "—");
  assert.equal(calculateOfficeFields({ ...values, retrofitOccupants: "0" }).proposalRetrofitWaterPerPerson.value, null);
});

test("projected coal savings can be calculated when an unchanged baseline fuel is still under review", () => {
  const values = {
    electricityKwh: "1000", heatGj: "100", heatCoalFactor: "34.12", gasolineL: "100", gasM3: "0",
    heatingTargetPct: "10", solarCapacityKw: "0", transformerRetrofitCount: "0", otherSavingsElectricityKwh: "100",
    lamp1Count: "0", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0",
  };
  const forecast = calculateOfficeFields(values);
  near(forecast.annualCoalSaving, .01229 + .3412);
  assert.deepEqual(forecast.baselineCoal.missing, ["gasolineCoalFactor"]);
  assert.equal(forecast.energySavingsPct.value, null);
  assert.equal(forecast.actualOrProjectedRetrofitCoal.value, null);
  assert.equal(calculateOfficeFields({ ...values, retrofitEnergyTce: "2" }).annualCoalSaving.value, null);
  near(calculateOfficeFields({ ...values, gasolineCoalFactor: "1", retrofitEnergyTce: "2" }).annualCoalSaving, 1.6349);
});

test("unused other measures use an inapplicable result while unconfirmed measures still need data", () => {
  const values = { lightingInvestment: "1", solarInvestment: "1", waterInvestment: "1", monitorInvestment: "1", heatingInvestment: "1", transformerInvestment: "1" };
  const unused = calculateOfficeFields({ ...values, otherMeasures: "未列其他独立改造措施" });
  near(unused.proposalInvestmentSubtotal, 6);
  for (const id of ["otherSavingsElectricityWan", "otherSavingCoal", "otherSavingCarbon"]) {
    assert.equal(unused[id].value, null);
    assert.equal(unused[id].displayValue, "—");
    assert.deepEqual(unused[id].missing, []);
  }
  const unconfirmed = calculateOfficeFields({ ...values, otherMeasures: "调整办公设备待机" });
  assert.equal(unconfirmed.proposalInvestmentSubtotal.value, null);
  assert.equal(unconfirmed.otherSavingCoal.displayValue, undefined);
  assert.deepEqual(unconfirmed.otherSavingCoal.missing, ["otherSavingsElectricityKwh", "otherSavingsHeatGj"]);
  const reported = calculateOfficeFields({ ...values, otherMeasures: "调整办公设备待机", otherSavingsElectricityKwh: "2000", electricityCarbonFactor: "0.5" });
  near(reported.otherSavingsElectricityWan, .2);
  near(reported.otherSavingCarbon, 1);
});

test("revised table units are direct inputs while legacy physical units remain usable", () => {
  const result = calculateOfficeFields({
    historyYear1: "2023", historyYear2: "2024", historyYear3: "2025",
    historyElectricity1: "8", historyElectricityKwh2: "90000", historyElectricityKwh3: "100000",
    historyElectricityCost1: "80000", historyElectricityCost2: "90000", historyElectricityCost3: "100000",
    historyWaterM31: "9000", historyWaterM32: "10000", historyWaterM33: "11000",
    historyWaterCost1: "36000", historyWaterCost2: "40000", historyWaterCost3: "44000",
    historySalary1: "110000", historySalary2: "100000", historySalary3: "90000",
    historyRepair2: "15000", historyRepair3: "35000",
    baselineElectricityWan: "12", baselineElectricityCostWan: "110000",
    highElectricityMonths: "9–10月", electricityMonth6: "10000", electricityMonth7: "15000", electricityMonth8: "0",
  });
  near(result.baselineYearUsed, 2025);
  assert.equal(result.historyElectricityKwh1, undefined);
  near(result.historyElectricityKwhAverage, 90000);
  near(result.historyWaterAverageM3, 10000);
  near(result.salaryAverage, 100000);
  near(result.repairAverage, 25000);
  near(result.baselineElectricity, 120000);
  near(result.baselineElectricityCost, 110000);
  near(result.weightedElectricityPrice, 1);
  near(result.weightedWaterPrice, 4);
  near(result.baselineWaterChange, 1000);
  assert.equal(result.baselineWaterChangeDirection.displayValue, "增加");
  near(result.summerElectricityWan, 2.5);
});

test("water bill derivations require the matching year and the complete peak period", () => {
  const values = { baselineYear: "2025", waterM3: "100", historyYear2: "2024", historyWaterM32: "0",
    highWaterMonths: "11月—2月", waterMonth11: "10", waterMonth12: "20", waterMonth1: "0", waterMonth2: "15" };
  const exact = calculateOfficeFields(values);
  near(exact.previousYearWaterFromBills, 0);
  near(exact.baselineWaterChange, 100);
  near(exact.highWaterFromMonthlyBills, 45);
  near(exact.highWaterTotal, 45);

  const incomplete = calculateOfficeFields({ ...values, historyYear1: "2024", waterMonth1: "" });
  assert.equal(incomplete.previousYearWaterFromBills.value, null);
  assert.equal(incomplete.highWaterFromMonthlyBills.value, null);
  assert.deepEqual(incomplete.highWaterFromMonthlyBills.missing, ["waterMonth1"]);

  const reported = calculateOfficeFields({ ...values, previousYearWaterM3: "40", highWaterM3: "60" });
  near(reported.baselineWaterChange, 60);
  near(reported.highWaterTotal, 60);
});

test("meter, annual energy, monthly usage and maintenance rows update the dependent results", () => {
  const values = {
    historyYear1: "2023", historyYear2: "2024", historyYear3: "2025",
    historyElectricityKwh1: "80000", historyElectricityKwh2: "90000", historyElectricityKwh3: "100000",
    meter1Target: "10", meter1Installed: "7", meter2Target: "3", meter2Installed: "4",
    meter3Target: "0", meter3Installed: "0", electricityMonth6: "12000", electricityMonth7: "14000", electricityMonth8: "16000",
    hvacKwh: "40000", lightingKwh: "30000", officeKwh: "10000", pumpKwh: "5000", miscElectricityKwh: "5000", distributionKwh: "2000",
    historySalary1: "60000", historySalary2: "90000", historySalary3: "120000",
    historyRepair1: "1000", historyRepair2: "3000", historyRepair3: "7000",
  };
  const result = calculateOfficeFields(values);
  near(result.meter1Pct, 70);
  near(result.meter1Gap, 3);
  near(result.meter2Pct, 400 / 3);
  near(result.meter2Gap, 0);
  assert.equal(result.meter3Pct.displayValue, "—");
  near(result.electricMeterCountUsed, 11);
  near(result.electricMeterCountFromInventory, 11);
  near(result.historyCoal1, 9.832);
  near(result.historyCoal3, 12.29);
  near(result.historyCoalAverage, 11.061);
  near(result.summerElectricity, 42000);
  near(result.summerElectricityPct, 42);
  near(result.lightingKwhShare, 30);
  near(result.meteredElectricityTotalShare, 92);
  near(result.salaryAverage, 90000);
  near(result.repairAverage, 5000);
  near(result.operationsTotalAverage, 95000);
  const tableOnly = calculateOfficeFields({ ...values, historyElectricityKwh3: "", meter1Installed: "", electricityMonth8: "" });
  near(tableOnly.meter1Pct, 0);
  near(tableOnly.meter1Gap, 10);
  near(tableOnly.electricMeterCountUsed, 4);
  assert.equal(tableOnly.electricMeterCountFromInventory.value, null);
  near(tableOnly.meter7Gap, 0);
  assert.equal(tableOnly.meter7Pct.displayValue, "—");
  assert.equal(tableOnly.summerElectricity.value, null);
  near(tableOnly.lightingKwhShare, 100 * 30000 / 92000);
  near(tableOnly.meteredElectricityTotalShare, 100);
  assert.equal(calculateOfficeFields({ ...values, electricityCoalFactor: "不明" }).historyCoal1.value, null);
  const noMeter = calculateOfficeFields({ meter7Target: "不适用" });
  assert.equal(noMeter.meter7Pct.displayValue, "—");
  assert.equal(noMeter.meter7Gap.displayValue, "—");
  near(calculateOfficeFields({ meter7Installed: "不适用" }).heatMeterCountFromInventory, 0);
  const catalog = calculateOfficeFields({ ...values, meter3Installed: "不适用", electricMeterCount: "15" });
  near(catalog.electricMeterCountFromInventory, 11);
  near(catalog.electricMeterCountUsed, 15);
  assert.equal(calculateOfficeFields({ meter7Target: "待核" }).meter7Gap.value, null);
});

test("approved building classifications match the source quotas and compare both indices", () => {
  const values = {
    applicableBenchmark: "DB41/T 1960.1—2020",
    climate: "寒冷地区", heatClass: "A、B1", facilitySize: "中型党政机关",
    electricityKwh: "45600", heatGj: "0", gasM3: "0", gasolineL: "0", heatingSupplementCoal: "0",
    buildingArea: "1000", occupants: "10", areaCorrectionFactor: "1.1",
  };
  const result = calculateOfficeFields(values);
  near(result.benchmark9Limit, 7.4);
  near(result.benchmark9Reference, 5.25);
  near(result.benchmark9Target, 3.4);
  near(result.benchmarkAreaCurrent, 45600 * .1229 / 1000 * 1.1);
  assert.equal(result.benchmark9Outcome.displayValue, "达到约束值");
  near(result.benchmark10Reference, 743);
  near(result.perPersonEnergy, 45600 * .1229 / 10);
  assert.equal(result.benchmark10Outcome.displayValue, "达到基准值");
  const b2 = calculateOfficeFields({ ...values, heatClass: "B2" });
  assert.equal(b2.benchmark9Limit.value, null);
  near(b2.benchmark10Reference, 603);
  const other = calculateOfficeFields({ ...values, applicableBenchmark: "其他地区适用标准" });
  assert.equal(other.benchmark9Outcome.value, null);
  assert.equal(other.benchmark10Outcome.value, null);
});

test("benchmark prose links project inputs and results, with the quota notes removed", () => {
  const paragraphs = new Map(officeTemplate.blocks.flatMap(block =>
    block.kind === "paragraph" ? [[block.id, block] as const] : []));
  assert.ok(!paragraphs.has("p162") && !paragraphs.has("p165"));
  const benchmark = paragraphs.get("p163")!;
  const linked = new Set(benchmark.parts.flatMap(part => typeof part === "string" ? [] : [part.field]));
  for (const field of ["baselineYearUsed", "buildingArea", "occupants", "baselineElectricity", "baselineGasoline", "baselineHeat",
    "heatingElectricityKwh", "heatingGasM3", "heatingDeductionCoal", "perPersonEnergy", "noHeatEnergyIntensity",
    "benchmarkAnnualUseHours", "benchmarkDensityCorrectionFactor", "correctedEnergyIntensity"]) {
    assert.ok(linked.has(field), field);
  }
});

test("DB41 area benchmark applies the documented hours and personnel correction only with adequate inputs", () => {
  const values = {
    applicableBenchmark: "DB41/T 1960.1—2020",
    correctionClause: "DB41/T 1960.1—2020第5.6条",
    climate: "寒冷", heatClass: "A", facilitySize: "中型党政机关",
    baselineYear: "2025", electricityKwh: "136451", heatGj: "6115.2", gasolineL: "23568.14", gasM3: "0",
    heatCoalFactor: "34.12", gasolineCoalFactor: "1.074122", buildingArea: "13000", occupants: "1500",
  };
  const pending = calculateOfficeFields(values);
  near(pending.perPersonEnergy, 167.15700638205334);
  near(pending.benchmarkDensityCorrectionFactor, .7866666666666666);
  assert.equal(pending.noHeatEnergyIntensity.value, null);
  assert.ok(pending.noHeatEnergyIntensity.missing.includes("heatingElectricityKwh"));
  assert.equal(pending.benchmarkTimeCorrectionFactor.value, null);
  assert.ok(pending.benchmarkTimeCorrectionFactor.missing.includes("benchmarkAnnualUseHours"));
  assert.equal(pending.benchmarkAreaCurrent.value, null);

  const pendingHours = calculateOfficeFields({ ...values, heatingSupplementCoal: "0" });
  near(pendingHours.noHeatEnergyIntensity, 1.2899867615384615);
  assert.equal(pendingHours.benchmarkAreaCurrent.value, null);
  assert.ok(pendingHours.benchmarkAreaCurrent.missing.includes("benchmarkAnnualUseHours"));
  const measured = { ...values, heatingSupplementCoal: "0", benchmarkAnnualUseHours: "2500" };
  const result = calculateOfficeFields(measured);
  near(result.benchmarkTimeCorrectionFactor, 1);
  near(result.noHeatEnergyIntensity, 1.2899867615384615);
  near(result.correctedEnergyIntensity, 1.0147895857435896);
  near(result.benchmarkAreaCurrent, 1.0147895857435896);
  assert.equal(result.benchmark9Outcome.displayValue, "达到引导值");
  const longer = calculateOfficeFields({ ...measured, benchmarkAnnualUseHours: "3500" });
  near(longer.benchmarkTimeCorrectionFactor, .8);
  near(longer.correctedEnergyIntensity, result.correctedEnergyIntensity.value! * .8);
  const approved = calculateOfficeFields({ ...measured, areaCorrectionFactor: "0.9" });
  near(approved.benchmarkAreaCurrent, result.noHeatEnergyIntensity.value! * .9);
});

test("nonheating intensity deducts only the verified heating portion of baseline electricity and gas", () => {
  const values = {
    applicableBenchmark: "DB41/T 1960.1—2020", benchmarkAnnualUseHours: "2500", buildingArea: "13000", occupants: "1500",
    electricityKwh: "136451", gasM3: "0", heatGj: "6115.2", gasolineL: "23568.14",
    electricityCoalFactor: ".1229", gasCoalFactor: "1.2143",
  };
  const result = calculateOfficeFields({ ...values, heatingElectricityKwh: "3000" });
  const current = (136451 - 3000) * .1229 / 13000;
  const densityFactor = .7 + .3 * (13000 / 1500) / 30;
  near(result.heatingDeductionCoal, .3687);
  near(result.noHeatEnergyIntensity, current);
  near(result.correctedEnergyIntensity, current * densityFactor);
  near(result.benchmarkAreaCurrent, current * densityFactor);

  const changesToOtherCarriers = calculateOfficeFields({ ...values, heatingElectricityKwh: "3000", heatGj: "0", gasolineL: "0" });
  near(changesToOtherCarriers.noHeatEnergyIntensity, current);
  near(changesToOtherCarriers.correctedEnergyIntensity, current * densityFactor);

  const mixed = calculateOfficeFields({ ...values, gasM3: "2000", heatingGasM3: "1000", heatingElectricityKwh: "3000" });
  const mixedDeduction = (3000 * .1229 + 1000 * 1.2143) / 1000;
  near(mixed.heatingDeductionCoal, mixedDeduction);
  near(mixed.noHeatEnergyIntensity, ((136451 - 3000) * .1229 + (2000 - 1000) * 1.2143) / 13000);
  const referenceGas = calculateOfficeFields({
    ...values, gasCoalFactor: "", gasM3: "2000", heatingGasM3: "1000", heatingElectricityKwh: "3000",
  });
  near(referenceGas.heatingDeductionCoal, mixedDeduction);
  near(referenceGas.noHeatEnergyIntensity, mixed.noHeatEnergyIntensity.value!);

  const verifiedFactors = calculateOfficeFields({
    ...values, gasM3: "2000", heatingGasM3: "1000", heatingElectricityKwh: "3000", electricityCoalFactor: ".2", gasCoalFactor: "1.4",
  });
  near(verifiedFactors.heatingDeductionCoal, (3000 * .2 + 1000 * 1.4) / 1000);
  near(verifiedFactors.noHeatEnergyIntensity, ((136451 - 3000) * .2 + (2000 - 1000) * 1.4) / 13000);
});

test("partial or invalid heating breakdowns stay pending and a saved aggregate remains a fallback", () => {
  const values = {
    applicableBenchmark: "DB41/T 1960.1—2020", buildingArea: "13000", occupants: "1500", benchmarkAnnualUseHours: "2500",
    electricityKwh: "136451", gasM3: "2000", gasCoalFactor: "1.2143", heatingSupplementCoal: "0.4",
  };
  const legacy = calculateOfficeFields(values);
  near(legacy.heatingDeductionCoal, .4);
  const partial = calculateOfficeFields({ ...values, heatingElectricityKwh: "3000" });
  assert.equal(partial.heatingDeductionCoal.value, null);
  assert.ok(partial.heatingDeductionCoal.missing.includes("heatingGasM3"));
  assert.equal(partial.noHeatEnergyIntensity.value, null);
  assert.equal(partial.correctedEnergyIntensity.value, null);
  near(calculateOfficeFields({ ...values, heatingElectricityKwh: "0", heatingGasM3: "0" }).heatingDeductionCoal, 0);

  for (const inputs of [
    { heatingElectricityKwh: "137000", heatingGasM3: "0" },
    { heatingElectricityKwh: "0", heatingGasM3: "2001" },
  ]) {
    const invalid = calculateOfficeFields({ ...values, ...inputs });
    assert.equal(invalid.heatingDeductionCoal.value, null);
    assert.equal(invalid.noHeatEnergyIntensity.value, null);
  }
});

test("lighting uses measured operating hours by lamp type and a per-lamp installation rate", () => {
  const values = {
    lamp1Count: "10", lamp1BeforeW: "40", lamp1AfterW: "20", lamp1Hours: "1500", lamp1UnitCost: "80",
    lamp2Count: "30", lamp2BeforeW: "30", lamp2AfterW: "10", lamp2Hours: "2400", lamp2UnitCost: "60",
    lamp3Count: "0", lamp4Count: "0", lamp5Count: "0", lightingInstallationUnitCost: "15", lightingHours: "9000",
    electricityCarbonFactor: ".5", electricityPrice: ".8",
    solarInvestment: "0", waterInvestment: "0", monitorInvestment: "0", heatingInvestment: "0", transformerInvestment: "0", contingencyPct: "5",
  };
  const result = calculateOfficeFields(values);
  near(result.lightingBeforeKw, 1.3);
  near(result.lightingAfterKw, .5);
  near(result.lightingSavingKwh, 1740);
  near(result.lightingSavingCoal, .213846);
  near(result.lightingSavingCarbon, .87);
  near(result.lightingSavingCost, 1392);
  near(result.lightingEquipmentCost, 2600);
  near(result.lightingInstallationUnitCostUsed, 15);
  near(result.lightingInstallationCostUsed, 600);
  near(result.lightingInvestmentUsed, 3200);
  near(result.proposalTotalInvestment, 3360);
  near(calculateOfficeFields({ ...values, lightingInstallationUnitCost: "0" }).lightingInvestmentUsed, 2600);
  const defaults = calculateOfficeFields({ ...values, lightingInstallationUnitCost: "", lightingInstallationCost: "600", lightingInvestment: "3000" });
  near(defaults.lightingInstallationUnitCostUsed, 34.93);
  near(defaults.lightingInstallationCostUsed, 1397.20);
  near(defaults.lightingInvestmentUsed, 3997.20);
  const noRetrofit = calculateOfficeFields({ ...values, lamp1Count: "0", lamp2Count: "0", lightingInvestment: "3000" });
  near(noRetrofit.lightingInvestmentUsed, 0);
  const incomplete = calculateOfficeFields({ ...values, lamp1UnitCost: "", lightingInvestment: "3000" });
  assert.equal(incomplete.lightingInvestmentUsed.value, null);
  assert.ok(incomplete.lightingInvestmentUsed.missing.includes("lamp1UnitCost"));
});

test("table 3-1 uses editable lamp quantities and prices with calculated costs and totals", () => {
  const table = officeTemplate.blocks.find(block => block.id === "t12");
  assert.ok(table?.kind === "table");
  const fields = new Map(officeTemplate.fields.map(field => [field.id, field]));
  for (const [index, lamp] of [1, 2, 3, 5, 4].entries()) {
    const row: EnergyParagraph[][] = table.rows[index + 1]!;
    for (const [column, id, classification] of [
      [1, `lamp${lamp}Count`, "input"],
      [4, `lamp${lamp}UnitCost`, "input"],
      [5, `lamp${lamp}Cost`, "calculated"],
    ] as const) {
      assert.deepEqual(row[column]![0]!.parts, [{ field: id }]);
      assert.equal(row[column]![0]!.fixedText, true);
      assert.equal(fields.get(id)?.classification, classification);
    }
    assert.equal(fields.get(`lamp${lamp}Count`)?.inputMode, "numeric");
    assert.equal(fields.get(`lamp${lamp}UnitCost`)?.inputMode, "decimal");
  }
  assert.deepEqual(table.rows[6]![1]![0]!.parts, [{ field: "lightingRetrofitCount" }]);
  assert.deepEqual(table.rows[6]![5]![0]!.parts, [{ field: "lightingEquipmentCost" }]);
  near(calculateOfficeFields({}).lamp5Cost, 0);
  assert.equal(calculateOfficeFields({ lamp5UnitCost: "180" }).lamp5Cost.value, null);
});

test("edited lighting scope uses ledger hours until scoped evidence supplies a better basis", () => {
  const values = {
    lamp1Count: "5", lamp1BeforeW: "40", lamp1AfterW: "20", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0",
    lightingCount: "10", lightingOldRatedKw: "0.4", lightingKwh: "600",
  };
  const estimated = calculateOfficeFields(values);
  near(estimated.lightingRetrofitElectricityKwh, 300);
  assert.equal(estimated.lightingEquivalentHoursFromBaseline.value, null);
  near(estimated.lightingEquivalentHours, 1500);
  near(estimated.lightingSavingKwh, 150);

  const measured = calculateOfficeFields({ ...values, lightingRetrofitBaselineKwh: "400" });
  near(measured.lightingRetrofitElectricityKwh, 400);
  near(measured.lightingEquivalentHoursFromBaseline, 2000);
  near(measured.lightingEquivalentHours, 2000);
  near(measured.lightingSavingKwh, 200);
  const recorded = calculateOfficeFields({ ...values, lightingHours: "1600" });
  assert.equal(recorded.lightingEquivalentHoursFromBaseline.value, null);
  near(recorded.lightingEquivalentHours, 1600);

  const pending = calculateOfficeFields({ ...values, lightingOldRatedKw: "" });
  assert.equal(pending.lightingRetrofitElectricityKwh.value, null);
  assert.equal(pending.lightingSavingKwh.value, null);
  assert.ok(pending.lightingSavingKwh.missing.includes("lightingRetrofitBaselineKwh"));

  const wholeLedger = calculateOfficeFields({ ...values, lamp1Count: "10", lightingOldRatedKw: "0.5" });
  near(wholeLedger.lightingRetrofitElectricityKwh, 600);
  near(wholeLedger.lightingEquivalentHoursFromBaseline, 1500);
  near(wholeLedger.lightingEquivalentHours, 1500);
  near(wholeLedger.lightingSavingKwh, 300);
});

test("PV sizing uses quoted equipment and limits preliminary recommendations to the applicable storage case", () => {
  const input = {
    solarCapacityKw: "55", solarPanelCount: "100", solarPanelWp: "500", solarInverterCount: "2", solarInverterKw: "20",
    solarHorizontalIrradiation: "1750", solarStorageMode: "无储能", solarEquivalentHours: "1500",
  };
  const result = calculateOfficeFields(input);
  near(result.solarDcCapacity, 50);
  near(result.solarAcCapacity, 40);
  near(result.solarDcAcRatio, 1.25);
  near(result.solarMaxDcAcRatio, 1.3);
  near(result.solarMinAcCapacity, 50 / 1.3);
  near(result.solarMinInverterCount, 2);
  assert.equal(result.solarDcAcRatioCheck.displayValue, "不超过标准推荐上限");
  near(result.solarGenerationKwh, 75000);
  const stored = calculateOfficeFields({ ...input, solarStorageMode: "有储能" });
  assert.equal(stored.solarMaxDcAcRatio.value, null);
  assert.equal(stored.solarMinInverterCount.value, null);
  assert.match(stored.solarDcAcRatioCheck.displayValue ?? "", /另行比较/u);
  const preliminary = calculateOfficeFields({ ...input, solarPanelCount: "" });
  assert.equal(preliminary.solarDcCapacity.value, null);
  assert.equal(preliminary.solarDcAcRatio.value, null);
  near(preliminary.solarGenerationKwh, 82500);
});

test("PV yield shows the same recalculated results in the narrative and the formula cards below it", () => {
  const paragraph = officeTemplate.blocks.find(block => block.id === "p206");
  assert.ok(paragraph?.kind === "paragraph");
  const inlineResults = paragraph.parts.flatMap(part => typeof part === "string" || !isOfficeCalculatedField(part.field) ? [] : [part.field]);
  assert.deepEqual(paragraph.formulas?.filter(id => inlineResults.includes(id)), inlineResults);

  const values = { solarCapacityKw: "88", solarEquivalentHours: "1100", solarSelfUsePct: "80",
    historyElectricityKwh1: "148200", historyElectricityKwh2: "143726", historyElectricityKwh3: "136451" };
  const updated = calculateOfficeFields({ ...values, solarEquivalentHours: "1200" });
  const average = (148200 + 143726 + 136451) / 3;
  near(updated.solarCapacityKw, average * 0.7 * 0.78 / (1200 * 0.8));
  near(updated.solarGenerationWan, average * 0.7 * 0.78 / 0.8 / 10_000);
  near(updated.solarSelfUseWan, average * 0.7 * 0.78 / 10_000);
  near(updated.solarCurtailedWan, average * 0.7 * 0.78 / 0.8 * 0.2 / 10_000);
  assert.equal(updated.solarGenerationAnnualUsePct.displayValue, "68");
});

test("PV annual electricity yields size, whole panels and site-specific investment with built-in defaults", () => {
  const input = { solarAnnualElectricityKwh: "88,000 kWh" };
  const roof = calculateOfficeFields(input);
  near(roof.solarAnnualElectricityUsedKwh, 88000);
  near(roof.solarCapacityKw, 54.6);
  near(roof.solarPanelCount, 100);
  near(roof.solarComprehensiveUnitCost, 1.9);
  near(roof.solarInvestmentEstimateWan, 10.374);
  near(roof.solarInvestmentEstimate, 103740);
  near(roof.solarInvestmentUsed, 103740);

  const ground = calculateOfficeFields({ ...input, solarMountType: "地面", solarBaseUnitCost: "3", solarBudgetTotal: "200000",
    solarOtherMeasuresBaseCost: "126000", solarInvestment: "367200", solarCapacityKw: "88", solarPanelCount: "160" });
  near(ground.solarCapacityKw, 54.6);
  near(ground.solarPanelCount, 100);
  near(ground.solarComprehensiveUnitCost, 2.7);
  near(ground.solarInvestmentEstimateWan, 14.742);
  near(ground.solarInvestmentUsed, 147420);
  assert.equal(ground.solarInvestmentAllocationFactor, undefined);
  assert.equal(ground.solarBaseInvestment, undefined);
  near(calculateOfficeFields({ ...input, solarRoofSetup: "在院区南侧地面铺设" }).solarInvestmentEstimateWan, 14.742);
  const unresolvedSite = calculateOfficeFields({ ...input, solarRoofSetup: "屋顶和地面均待比较" });
  assert.equal(unresolvedSite.solarInvestmentEstimateWan.value, null);
  assert.ok(unresolvedSite.solarInvestmentEstimateWan.issues?.some(issue => issue.fields.includes("solarMountType")));

  const historical = calculateOfficeFields({ historyElectricityKwh1: "84000", historyElectricityKwh2: "88000", historyElectricityKwh3: "92000" });
  near(historical.solarCapacityKw, roof.solarCapacityKw.value!);
  near(historical.solarPanelCount, roof.solarPanelCount.value!);
  near(calculateOfficeFields({ solarAnnualElectricityKwh: "242000" }).solarPanelCount, 273);
  near(calculateOfficeFields({ ...input, solarPanelWp: "600" }).solarPanelCount, 91);

  const zero = calculateOfficeFields({ solarAnnualElectricityKwh: "0" });
  near(zero.solarCapacityKw, 0);
  near(zero.solarPanelCount, 0);
  near(zero.solarInvestmentEstimateWan, 0);
  const missing = calculateOfficeFields({ electricityKwh: "88000" });
  for (const id of ["solarCapacityKw", "solarPanelCount", "solarInvestmentEstimateWan"]) {
    assert.equal(missing[id].value, null, id);
    assert.ok(missing[id].missing.includes("solarAnnualElectricityKwh"), id);
    const field = officeTemplate.fields.find(field => field.id === id);
    assert.equal(field?.classification, "calculated", id);
    assert.equal(field?.pendingDisplay, "【待核】", id);
  }
});

test("PV daytime coverage and daytime share update capacity, generation, self-use and investment", () => {
  const input = { solarAnnualElectricityKwh: "88000" };
  const dependencies = new Map<string, Set<string>>();
  const planned = calculateOfficeFields(input, dependencies);
  near(planned.solarCapacityKw, 54.6);
  near(planned.solarGenerationKwh, 60060);
  near(planned.solarSelfUseKwh, 48048);
  near(planned.solarInvestmentUsed, 103740);
  assert.match(planned.solarCapacityKw.expression, /白天用电占比.+目标白天用电覆盖率/u);
  for (const id of ["solarDaytimeLoadPct", "solarTargetDaytimeCoveragePct"]) {
    assert.ok(dependencies.get("solarCapacityKw")?.has(id), id);
    assert.equal(officeTemplate.fields.find(field => field.id === id)?.classification, "input");
  }

  const lowerTarget = calculateOfficeFields({ ...input, solarTargetDaytimeCoveragePct: "60%" });
  near(lowerTarget.solarCapacityKw, 42);
  near(lowerTarget.solarGenerationKwh, 46200);
  near(lowerTarget.solarSelfUseKwh, 36960);
  near(lowerTarget.solarInvestmentUsed, 79800);

  const revisedUse = calculateOfficeFields({
    ...input, solarAnnualElectricityKwh: "110000", solarDaytimeLoadPct: "80", solarTargetDaytimeCoveragePct: "100",
  });
  near(revisedUse.solarCapacityKw, 100);
  near(revisedUse.solarGenerationKwh, 110000);
  near(revisedUse.solarSelfUseKwh, 88000);
  near(revisedUse.solarInvestmentUsed, 190000);

  const noDaytimeCoverage = calculateOfficeFields({ ...input, solarTargetDaytimeCoveragePct: "0" });
  near(noDaytimeCoverage.solarCapacityKw, 0);
  near(noDaytimeCoverage.solarGenerationKwh, 0);
  near(noDaytimeCoverage.solarSelfUseKwh, 0);
  near(noDaytimeCoverage.solarInvestmentUsed, 0);

  for (const [id, value] of [["solarDaytimeLoadPct", "101"], ["solarTargetDaytimeCoveragePct", "-1"],
    ["solarEquivalentHours", "0"], ["solarSelfUsePct", "0"]] as const) {
    const invalid = calculateOfficeFields({ ...input, [id]: value, solarCapacityKw: "88" });
    for (const result of [invalid.solarCapacityKw, invalid.solarGenerationKwh, invalid.solarSelfUseKwh, invalid.solarInvestmentUsed]) {
      assert.equal(result.value, null, `${id}: ${result.label}`);
      assert.ok(result.missing.includes(id) || result.issues?.some(issue => issue.fields.includes(id)), `${id}: ${result.label}`);
    }
  }
});

test("PV prices three independently selectable placements and sums only the selected installation costs", () => {
  const cases = [
    { capacity: "solarRoofCapacityKw", price: "solarRoofUnitCost", investment: "solarRoofInvestment", mount: "屋顶", size: "40", quote: "1.9", amount: 76000 },
    { capacity: "solarGroundCapacityKw", price: "solarGroundUnitCost", investment: "solarGroundInvestment", mount: "地面", size: "30", quote: "2.7", amount: 81000 },
    { capacity: "solarWallCapacityKw", price: "solarWallUnitCost", investment: "solarWallInvestment", mount: "建筑墙面", size: "20", quote: "3.5", amount: 70000 },
  ];
  for (const site of cases) {
    const values = { [site.capacity]: site.size, [site.price]: site.quote };
    const result = calculateOfficeFields(values);
    near(result[site.investment]!, site.amount);
    near(result.solarInvestmentUsed, site.amount);
    near(result.solarInvestmentUsedWan, site.amount / 10000);
    assert.equal(result.solarMountTypeUsed.displayValue, site.mount);
    for (const other of cases.filter(other => other !== site)) near(result[other.investment]!, 0);
    const pending = calculateOfficeFields({ [site.capacity]: site.size, solarInvestment: "99999" });
    assert.equal(pending.solarInvestmentUsed.value, null);
    assert.ok(pending.solarInvestmentUsed.missing.includes(site.price));
  }

  const values = {
    solarAnnualElectricityKwh: "88000", solarInvestment: "198000", solarMountType: "地面",
    ...Object.fromEntries(cases.flatMap(({ capacity, price, size, quote }) => [[capacity, size], [price, quote]])),
  };
  const result = calculateOfficeFields(values);
  assert.equal(result.solarMountTypeUsed.displayValue, "屋顶、地面、建筑墙面");
  near(result.solarCapacityKw, 90);
  near(result.solarInvestmentUsed, 227000);
  near(result.solarInvestmentUsedWan, 22.7);
  near(result.solarComprehensiveUnitCost, 227000 / 90000);
  const finance = calculateEnergyFinance(values, result, { solarInvestment: "123456" });
  const investmentTable = finance.sections.find(table => table.id === "investment");
  assert.deepEqual(investmentTable?.rows.find(row => row.label === "光伏投资")?.values, [227000]);

  const excluded = calculateOfficeFields({ ...values, solarWallCapacityKw: "0", solarWallUnitCost: "" });
  near(excluded.solarWallInvestment, 0);
  near(excluded.solarInvestmentUsed, 157000);
  near(calculateOfficeFields({ solarRoofCapacityKw: "0", solarInvestment: "198000" }).solarInvestmentUsed, 0);
});

test("legacy PV auto-sizing retains existing prices and supports a quoted wall-only installation", () => {
  const values = { solarAnnualElectricityKwh: "88000", solarMountType: "建筑墙面" };
  const pending = calculateOfficeFields(values);
  assert.equal(pending.solarMountTypeUsed.displayValue, "建筑墙面");
  assert.equal(pending.solarInvestmentUsed.value, null);
  assert.ok(pending.solarInvestmentUsed.missing.includes("solarWallUnitCost"));
  const quoted = calculateOfficeFields({ ...values, solarWallUnitCost: "1.9" });
  assert.equal(quoted.solarMountTypeUsed.displayValue, "建筑墙面");
  near(quoted.solarWallCapacityUsedKw, 54.6);
  near(quoted.solarInvestmentUsed, 103740);
});

test("PV annual-use investment flows into proposal totals, contingency and investment payback", () => {
  const input = {
    solarPanelCount: "160", solarPanelWp: "550", solarInvestment: "367200",
    solarBudgetTotal: "800000", solarOtherMeasuresBaseCost: "126000", contingencyPct: "5",
    lightingInvestment: "25000", waterInvestment: "10000", monitorInvestment: "200000",
    heatingInvestment: "5000", transformerInvestment: "12000", solarNetSavingWan: "40000", annualNetSaving: "50000",
  };
  const pending = calculateOfficeFields(input);
  for (const result of [
    pending.solarInvestmentUsed, pending.proposalInvestmentSubtotal, pending.proposalContingencyCost,
    pending.proposalTotalInvestment, pending.solarPayback, pending.staticPayback,
  ]) {
    assert.equal(result.value, null, result.label);
    assert.ok(result.missing.includes("solarAnnualElectricityKwh"), result.label);
  }

  const verified = calculateOfficeFields({ ...input, solarAnnualElectricityKwh: "88000" });
  near(verified.solarInvestmentUsed, 103740);
  near(verified.proposalInvestmentSubtotal, 355740);
  near(verified.proposalContingencyCost, 17787);
  near(verified.proposalTotalInvestment, 373527);
  near(verified.solarPayback, 103740 / 40000);
  near(verified.staticPayback, 373527 / 50000);

  const revised = calculateOfficeFields({ ...input, solarAnnualElectricityKwh: "88000", solarMountType: "地面" });
  near(revised.solarInvestmentUsed, 147420);
  near(revised.proposalTotalInvestment, 419391);
  near(revised.solarPayback, 147420 / 40000);
  near(revised.staticPayback, 419391 / 50000);

  const withoutPV = calculateOfficeFields({ ...input, solarAnnualElectricityKwh: "0" });
  near(withoutPV.solarInvestmentEstimate, 0);
  near(withoutPV.solarInvestmentUsed, 0);
  near(withoutPV.proposalInvestmentSubtotal, 252000);
});

test("rainwater proposal quantities and investment use the entered totals", () => {
  const input = {
    rainTotalUnits: "11", rainTankVolume: "1", rainBuildings: "20", rainUnitsPerBuilding: "2",
    rainBaseUnitCost: "1000", rainOtherMeasuresBaseCost: "353600",
  };
  const pending = calculateOfficeFields(input);
  near(pending.rainTotalVolume, 11);
  assert.equal(pending.waterInvestmentUsed.value, null);
  assert.ok(pending.waterInvestmentUsed.missing.includes("waterInvestment"));

  const confirmed = { ...input, waterInvestment: "15500" };
  near(calculateOfficeFields(confirmed).waterInvestmentUsed, 15500);
  near(calculateOfficeFields({ ...confirmed, rainTotalUnits: "12", rainBaseUnitCost: "2000" }).waterInvestmentUsed, 15500);
  near(calculateOfficeFields({ ...confirmed, waterInvestment: "0" }).waterInvestmentUsed, 0);
});

test("rainwater investment verification controls proposal totals and investment payback", () => {
  const input = {
    rainTotalUnits: "11", rainTankVolume: "1", waterNetSavingWan: "1000",
    solarInvestment: "367200", contingencyPct: "5",
    lightingInvestment: "25000", monitorInvestment: "200000", heatingInvestment: "5000", transformerInvestment: "12000",
    annualNetSaving: "50000",
  };
  const pending = calculateOfficeFields(input);
  near(pending.solarInvestmentUsed, 367200);
  for (const result of [
    pending.waterInvestmentUsed, pending.proposalInvestmentSubtotal, pending.proposalContingencyCost,
    pending.proposalTotalInvestment, pending.waterPayback, pending.staticPayback,
  ]) {
    assert.equal(result.value, null, result.label);
    assert.ok(result.missing.includes("waterInvestment"), result.label);
  }

  const verified = calculateOfficeFields({ ...input, waterInvestment: "11539" });
  near(verified.waterInvestmentUsed, 11539);
  near(verified.proposalInvestmentSubtotal, 620739);
  near(verified.proposalContingencyCost, 31036.95);
  near(verified.proposalTotalInvestment, 651775.95);
  near(verified.waterPayback, 11.539);
  near(verified.staticPayback, 651775.95 / 50000);

  const revised = calculateOfficeFields({ ...input, waterInvestment: "11000" });
  near(revised.waterInvestmentUsed, 11000);
  near(revised.proposalTotalInvestment, 651210);
  near(revised.waterPayback, 11);
  near(revised.staticPayback, 651210 / 50000);
});

test("monitoring investment uses verified equipment quantities and costs", () => {
  const input = {
    monitorInvestmentBasis: "按工程量与核定单价估算",
    monitorInvestment: "200000",
    monitorSoftwareCount: "1", monitorServerCount: "1", monitorGatewayCount: "4",
    monitorElectricMeters: "32", monitorWaterMeters: "24",
    monitorNewElectricMeters: "6", monitorNewWaterMeters: "6", monitorCable: "1500",
    monitorSoftwareUnitCost: "110000", monitorServerUnitCost: "25000", monitorGatewayUnitCost: "5000",
    monitorElectricMeterUnitCost: "1000", monitorWaterPointUnitCost: "1500", monitorIntegrationCost: "15000",
  };
  const pending = calculateOfficeFields(input);
  assert.equal(pending.monitorInvestmentUsed.value, null);
  assert.deepEqual(pending.monitorInvestmentUsed.missing, ["monitorCableUnitCost"]);
  const verifiedInput = { ...input, monitorCableUnitCost: "10" };
  near(calculateOfficeFields(verifiedInput).monitorInvestmentUsed, 185000);
  near(calculateOfficeFields({ ...verifiedInput, monitorGatewayUnitCost: "7500" }).monitorInvestmentUsed, 195000);

  const legacyTotal = calculateOfficeFields({ monitorInvestment: "200000", monitorIntegrationCost: "34620" });
  near(legacyTotal.monitorInvestmentUsed, 200000);
});

test("transformer investment uses only the confirmed total in the proposal, tables and payback", () => {
  const oldEstimate = {
    transformerRetrofitCount: "2", transformerOtherMeasuresBaseCost: "333600", transformerBaseUnitCost: "30000",
    solarBudgetTotal: "800000", contingencyPct: "5", monitorInvestment: "200000", transformerNetSavingWan: "2000",
    lightingInvestment: "0", solarInvestment: "0", waterInvestment: "0", heatingInvestment: "0",
  };
  const inputs = new Map<string, Set<string>>();
  const pending = calculateOfficeFields(oldEstimate, inputs);
  for (const result of [pending.transformerInvestmentUsed, pending.proposalInvestmentSubtotal, pending.transformerPayback]) {
    assert.equal(result.value, null, result.label);
    assert.deepEqual(result.missing, ["transformerInvestment"], result.label);
  }
  assert.deepEqual([...inputs.get("transformerInvestmentUsed")!], ["transformerInvestment"]);
  assert.equal(pending.transformerInvestmentUsed.directInput?.field, "transformerInvestment");
  for (const id of ["transformerBaseUnitCost", "transformerOtherMeasuresBaseCost"]) {
    assert.ok(!officeTemplate.fields.some(field => field.id === id), id);
  }

  const verified = calculateOfficeFields({ ...oldEstimate, transformerInvestment: "46400" });
  near(verified.transformerInvestmentUsed, 46400);
  near(verified.proposalInvestmentSubtotal, 246400);
  near(verified.transformerPayback, 23.2);
  const changedBasis = calculateOfficeFields({ ...oldEstimate, transformerInvestment: "46400", transformerRetrofitCount: "5", transformerBaseUnitCost: "80000", solarBudgetTotal: "1000000" });
  near(changedBasis.transformerInvestmentUsed, 46400);
  near(calculateOfficeFields({ ...oldEstimate, transformerInvestment: "0" }).transformerInvestmentUsed, 0);

  for (const id of ["p250", "p270", "t14-r6-c2-p0", "t15-r6-c6-p0"]) {
    assert.ok(paragraphFields[id]?.includes("transformerInvestmentUsed"), id);
    assert.ok(!paragraphFields[id]?.includes("transformerBaseUnitCost"), id);
  }
});

test("heating compensation investment and returns wait for verified engineering prices", () => {
  const input = {
    projectName: "辉县市市委政府大院", heatingInvestmentBasis: "按辉县原表复核",
    heatControlCount: "1", heatValveCount: "2", heatUltrasonicCount: "2", heatOutdoorSensors: "1",
    heatIndoorSensors: "12", heatIoTemperature: "4", heatPressurePoints: "4", heatControlCable: "600", heatAdjustedBuildings: "11",
    heatingControlUnitCost: "1800", heatingValveUnitCost: "800", heatingUltrasonicUnitCost: "1200",
    heatingOutdoorSensorUnitCost: "200", heatingIndoorPointUnitCost: "100", heatingTemperaturePointUnitCost: "100",
    heatingPressurePointUnitCost: "100", heatingBalanceUnitCost: "100", heatingIntegrationCost: "1700",
    heatingOtherMeasuresBaseCost: "351600", heatingNetSavingWan: "1000", annualNetSaving: "100000",
    heatingInvestment: "18500", lightingInvestment: "114400", solarInvestment: "367200", waterInvestment: "15500",
    monitorInvestment: "200000", transformerInvestment: "46400", solarBudgetTotal: "800000", contingencyPct: "5",
  };
  const pending = calculateOfficeFields({
    ...input, _financeEngineeringInvestment: "700000", _financeInitialProject: "700000",
    _financeProjectCashFlows: "400000,400000", discountPct: "5",
  });
  for (const result of [
    pending.heatingInvestmentUsed, pending.proposalInvestmentSubtotal, pending.proposalContingencyCost,
    pending.proposalTotalInvestment, pending.investmentSubtotal, pending.totalInvestment,
    pending.heatingPayback, pending.staticPayback, pending.discountedPayback,
  ]) {
    assert.equal(result.value, null, result.label);
    assert.ok(result.missing.includes("heatingCableUnitCost"), result.label);
  }

  const verifiedInput = { ...input, heatingCableUnitCost: "2" };
  const verified = calculateOfficeFields(verifiedInput);
  assert.match(verified.heatingInvestmentUsed.expression, /M13/u);
  near(verified.heatingInvestmentUsed, 18500);
  near(verified.proposalInvestmentSubtotal, 762000);
  near(verified.proposalContingencyCost, 38100);
  near(verified.proposalTotalInvestment, 800100);
  near(verified.heatingPayback, 18.5);
  near(verified.staticPayback, 8.001);

  const revised = calculateOfficeFields({ ...verifiedInput, heatingValveUnitCost: "900" });
  near(revised.heatingInvestmentUsed, 18800);
  near(revised.proposalTotalInvestment, 800415);
  near(revised.heatingPayback, 18.8);
  near(calculateOfficeFields({ ...verifiedInput, heatAdjustedBuildings: "13" }).heatingInvestmentUsed, 18800);
  const otherProject = { ...verifiedInput, projectName: "市机关办公楼" };
  const rejected = calculateOfficeFields(otherProject);
  assert.equal(rejected.heatingInvestmentUsed.value, null);
  assert.deepEqual(rejected.heatingInvestmentUsed.issues?.[0]?.fields, ["projectName", "heatingInvestmentBasis"]);
  const directPlan = { ...otherProject, heatingInvestmentBasis: "按明细估算" };
  for (const solarBudgetTotal of ["", "800000", "880000"]) {
    const dependencies = new Map<string, Set<string>>();
    const direct = calculateOfficeFields({ ...directPlan, solarBudgetTotal }, dependencies);
    near(direct.heatingInvestmentUsed, 12000);
    near(direct.proposalTotalInvestment, 793275);
    near(direct.heatingPayback, 12);
    assert.doesNotMatch(direct.heatingInvestmentUsed.expression, /预算|分摊/u);
    assert(!dependencies.get("heatingInvestmentUsed")?.has("solarBudgetTotal"));
    assert(!dependencies.get("heatingInvestmentUsed")?.has("heatingOtherMeasuresBaseCost"));
    assert(dependencies.get("heatingBaseInvestment")?.has("heatingCableUnitCost"));
  }
  near(calculateOfficeFields({ ...directPlan, heatingValveUnitCost: "901" }).heatingInvestmentUsed, 12202);
  near(calculateOfficeFields({ ...directPlan, heatingInvestmentBasis: "按总额计列", heatingInvestment: "10123" }).heatingInvestmentUsed, 10123);
  near(calculateOfficeFields({ ...verifiedInput, heatingInvestmentBasis: "" }).heatingInvestmentUsed, 12000);
  const noQuote = calculateOfficeFields({ ...directPlan, heatingCableUnitCost: "" });
  assert.equal(noQuote.heatingInvestmentUsed.value, null);
  assert.deepEqual(noQuote.heatingInvestmentUsed.missing, ["heatingCableUnitCost"]);
});

test("the investment and effects summary distinguishes estimated heat from the metered baseline", () => {
  const values = { heatGj: "6115.2", heatQuantityBasis: "暂按费用折算", heatingTargetPct: "10", heatCoalFactor: "34.12", heatCarbonFactor: "110" };
  const provisional = calculateOfficeFields(values);
  near(provisional.heatingSavedGj, 611.52);
  for (const id of ["proposalHeatingSavedGj", "proposalAnnualHeatSaving", "proposalHeatingSavingCoal", "proposalRetrofitHeat"]) {
    assert.equal(provisional[id].value, null, id);
    assert.deepEqual(provisional[id].missing, ["measuredBaselineHeatGj"], id);
  }
  const measured = calculateOfficeFields({ ...values, measuredBaselineHeatGj: "6000" });
  near(measured.proposalHeatingSavedGj, 600);
  near(measured.proposalAnnualHeatSaving, 600);
  near(measured.proposalHeatingSavingCoal, 20.472);
  near(measured.proposalRetrofitHeat, 5400);
});

test("heat inferred from bills stays provisional and a tariff calculation requires a confirmed billing mode", () => {
  const values = { heatCost: "420000", heatPrice: "70", heatingTargetPct: "10", heatingInvestment: "84000",
    heatingIncrementalOpexWan: "0", heatCoalFactor: "34.12", heatCarbonFactor: "110" };
  const provisional = calculateOfficeFields({ ...values, heatBillingMode: "热量计费" });
  near(provisional.baselineHeat, 6000);
  near(provisional.heatingSavedGj, 600);
  assert.equal(provisional.proposalAnnualHeatSaving.value, null);
  assert.equal(provisional.proposalAnnualHeatSaving.estimate, 600);
  for (const id of ["heatingSavingCost", "annualHeatSavingCost", "heatingPayback"]) {
    assert.equal(provisional[id].value, null, id);
    assert.ok(provisional[id].missing.includes("measuredBaselineHeatGj"), id);
  }
  near(calculateOfficeFields({ ...values, heatingTargetPct: "0" }).annualHeatSavingCost, 0);

  const history = { ...values, historyYear3: "2025", historyHeat3: "6000" };
  const missingMode = calculateOfficeFields(history);
  near(missingMode.proposalAnnualHeatSaving, 600);
  assert.equal(missingMode.heatingSavingCost.value, null);
  assert.deepEqual(missingMode.heatingSavingCost.issues?.[0]?.fields, ["heatBillingMode"]);
  const meteredBilling = { ...history, heatBillingMode: "热量计费" };
  const defaultMode = calculateOfficeFields(meteredBilling, undefined, new Set(["heatBillingMode"]));
  assert.equal(defaultMode.heatingSavingCost.value, null);
  const mixedMode = calculateOfficeFields({ ...meteredBilling, heatBillingMode: "热量计费与面积计费" });
  assert.equal(mixedMode.heatingSavingCost.value, null);
  const confirmed = calculateOfficeFields(meteredBilling);
  near(confirmed.annualHeatSavingCost, 42000);
  near(confirmed.heatingPayback, 2);
});

test("heating proposal keeps equivalent tariffs, temperature compensation and verified heat savings separate", () => {
  const values = { heatCost: "420000", heatingEquivalentHeatPrice: "70", heatingTargetPct: "10",
    heatBillingMode: "热量计费", heatingColdOutdoorTempC: "-10℃", heatingColdSupplyTempC: "60℃",
    heatingWarmOutdoorTempC: "10℃", heatingWarmSupplyTempC: "40℃", heatingOutdoorTempC: "0℃" };
  const proposal = calculateOfficeFields(values);
  near(proposal.heatingTargetSupplyTempC, 50);
  near(proposal.heatingSavedGj, 600);
  assert.equal(proposal.heatingSavingCost.value, null);
  assert.equal(proposal.heatingVerifiedSavingGj.value, null);
  assert.deepEqual(proposal.heatingVerifiedSavingGj.issues?.[0]?.fields, ["heatingVerificationConditionsConfirmed"]);
  near(calculateOfficeFields({ ...values, heatingOutdoorTempC: "-20" }).heatingTargetSupplyTempC, 60);
  assert.match(calculateOfficeFields({ ...values, heatingWarmOutdoorTempC: "-20" }).heatingTargetSupplyTempC.issues?.[0]?.message ?? "", /暖端室外温度/u);

  const measured = { ...values, measuredBaselineHeatGj: "5500", heatingReportingMeasuredHeatGj: "5850" };
  const unconfirmed = calculateOfficeFields({ ...measured, heatingVerificationConditionsConfirmed: "否", heatingAdjustedBaselineHeatGj: "5550" });
  assert.equal(unconfirmed.heatingVerifiedSavingGj.value, null);
  const missingAdjusted = calculateOfficeFields({ ...measured, heatingVerificationConditionsConfirmed: "是" });
  assert.deepEqual(missingAdjusted.heatingVerifiedSavingGj.missing, ["heatingAdjustedBaselineHeatGj"]);
  const invalidAdjusted = calculateOfficeFields({ ...measured, heatingVerificationConditionsConfirmed: "是",
    heatingAdjustedBaselineHeatGj: "-10", heatingReportingMeasuredHeatGj: "-5" });
  assert.equal(invalidAdjusted.heatingVerifiedSavingGj.value, null);
  assert.deepEqual(invalidAdjusted.heatingVerifiedSavingGj.missing, ["heatingAdjustedBaselineHeatGj", "heatingReportingMeasuredHeatGj"]);
  const confirmed = calculateOfficeFields({ ...measured, heatingVerificationConditionsConfirmed: "是", heatingAdjustedBaselineHeatGj: "5550" });
  near(confirmed.heatingSavedGj, 550);
  near(confirmed.heatingVerifiedSavingGj, -300);
  assert.deepEqual(confirmed.heatingSavingCost.missing, ["heatPrice"]);
  const verification = { heatingVerificationConditionsConfirmed: "是", heatingAdjustedBaselineHeatGj: "5550", heatingReportingMeasuredHeatGj: "5850" };
  const verifiedSettlement = calculateOfficeFields({ ...values, ...verification, heatPrice: "75" });
  near(verifiedSettlement.heatingSavedGj, 600);
  near(verifiedSettlement.heatingSavingCost, -22500);
  near(verifiedSettlement.annualHeatSavingCost, -22500);
  const pendingBilling = calculateOfficeFields({ ...values, ...verification, heatingReportingMeasuredHeatGj: "5550", heatPrice: "75", heatBillingMode: "待核" });
  near(pendingBilling.heatingVerifiedSavingGj, 0);
  assert.deepEqual(pendingBilling.heatingSavingCost.issues?.[0]?.fields, ["heatBillingMode"]);
});

test("separate purchasing, billing and policy intensity boundaries drive Word-facing results", () => {
  const values = {
    baselineYear: "2025", electricityKwh: "100000", waterM3: "10000", buildingArea: "1000", occupants: "100",
    retrofitBuildingArea: "1100", retrofitOccupants: "105", heatGj: "0", gasM3: "0", gasolineL: "0",
    electricityCarbonFactor: "0.5", heatingTargetPct: "0", transformerRetrofitCount: "0",
    lamp1Count: "100", lamp1BeforeW: "18", lamp1AfterW: "18", lamp1UnitCost: "10000", lightingInstallationUnitCost: "0",
    lamp2Count: "0", lamp3Count: "0", lamp4Count: "0",
    solarAnnualElectricityKwh: String(8000 / (0.7 * 0.78)), solarEquivalentHours: "1000", solarSelfUsePct: "80", solarCountsForEnergy: "否",
    waterTargetPct: "3", rainEffectiveReuseM3: "250", rainReplaceableDemandM3: "200", waterPrice: "4",
    waterInvestment: "10000", monitorInvestment: "0", heatingInvestment: "0",
    transformerInvestment: "0", otherInvestment: "100000", contingencyPct: "5", waterIncrementalOpexWan: "300",
    _financeOtherConstruction: "200000",
  };
  const result = calculateOfficeFields(values);
  near(result.solarSelfUseWan, .8);
  near(result.solarCurtailedWan, .2);
  near(result.annualElectricitySaving, 8000);
  near(result.projectedCoalSaving, 0);
  near(result.annualCarbonSaving, 4);
  near(result.retrofitCarbonIntensity, 46000 / 1100);
  near(result.retrofitEnergyIntensity, 12290 / 1100);
  near(result.policy2030EnergyIntensityLimit, 11.6755);
  near(result.policy2030CarbonIntensityLimit, 45.75);
  near(result.policy2030WaterPerPersonLimit, 97);
  near(result.baselineWaterPerPerson, 100);
  near(result.retrofitWaterPerPerson, 9700 / 105);
  near(result.waterPerPersonSavingsPct, 100 - 9700 / 105);
  near(result.rainSavedWater, 300);
  near(result.waterPayback, 10000 / 900);
  const unknownWaterOperatingCost = calculateOfficeFields({ ...values, waterIncrementalOpexWan: "" });
  assert.equal(unknownWaterOperatingCost.waterPayback.value, null);
  assert.deepEqual(unknownWaterOperatingCost.waterPayback.missing, ["waterIncrementalOpexWan"]);
  near(result.proposalInvestmentSubtotal, 1129000);
  near(result.proposalTotalInvestment, 1185450);
  near(result.totalInvestment, 1395450);
  near(calculateOfficeFields({ ...values, baselineYear: "", historyYear3: "2025" }).policy2030WaterPerPersonLimit, 97);
  const noRecovery = calculateOfficeFields({ ...values, waterIncrementalOpexWan: "1200" });
  assert.equal(noRecovery.waterPayback.value, null);
  assert.equal(noRecovery.waterPayback.displayValue, "—");
  assert.equal(calculateOfficeFields({ ...values, waterM3: "0" }).waterSavingsPct.displayValue, "—");
  near(calculateOfficeFields({ ...values, baselineYear: "2024", rainEffectiveReuseM3: "" }).rainSavedWater, 300);
  const differentYear = calculateOfficeFields({ ...values, baselineYear: "2024", policy2025EnergyIntensity: "10" });
  near(differentYear.policy2030EnergyIntensityLimit, 9.5);
  assert.equal(differentYear.policy2030CarbonIntensityLimit.value, null);
});

test("2030 target comparisons use the 2025 policy reference and each same-scope post-retrofit intensity", () => {
  const values = {
    baselineYear: "2024", electricityKwh: "100000", waterM3: "10000", buildingArea: "1000", occupants: "100",
    domesticWaterM3: "5000", heatGj: "0", gasM3: "0", gasolineL: "0", electricityCarbonFactor: "0.5",
    heatingTargetPct: "0", waterTargetPct: "0", transformerRetrofitCount: "0",
    lamp1Count: "0", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0",
    solarCapacityKw: "5", solarEquivalentHours: "1000", solarSelfUsePct: "100", solarCountsForEnergy: "是",
    policy2025CarbonIntensity: "52", policy2025EnergyIntensity: "12.29", policy2025WaterPerPerson: "100",
  };
  const result = calculateOfficeFields(values);
  near(result.carbonIntensitySavingsPct, 5);
  near(result.policy2030CarbonIntensityLimit, 47.58);
  near(result.retrofitEnergyIntensity, 11.6755);
  near(result.policy2030EnergyIntensityLimit, 11.6755);
  near(result.baselineWaterPerPerson, 100);
  near(result.retrofitWaterPerPerson, 100);
  assert.equal(result.policy2030CarbonIntensityComparison.displayValue, "预计达到参考目标");
  assert.equal(result.policy2030EnergyIntensityComparison.displayValue, "预计达到参考目标");
  assert.equal(result.policy2030WaterPerPersonComparison.displayValue, "预计未达到参考目标");

  const changedOccupants = calculateOfficeFields({ ...values, retrofitOccupants: "105" });
  assert.equal(changedOccupants.policy2030WaterPerPersonComparison.displayValue, "预计达到参考目标");
  const missing = calculateOfficeFields({ ...values, policy2025WaterPerPerson: "", policy2025EnergyIntensity: "0" });
  assert.equal(missing.policy2030WaterPerPersonComparison.displayValue, undefined);
  assert.ok(missing.policy2030WaterPerPersonComparison.missing.includes("policy2025WaterPerPerson"));
  assert.equal(missing.policy2030EnergyIntensityLimit.value, null);
  assert.equal(missing.policy2030EnergyIntensityComparison.displayValue, undefined);
  const sameYear = calculateOfficeFields({ ...values, baselineYear: "2025", policy2025CarbonIntensity: "" });
  assert.equal(sameYear.policy2030CarbonIntensityComparison.displayValue, "预计未达到参考目标");
  const unknownProjection = calculateOfficeFields({ ...values, retrofitBuildingArea: "待核" });
  assert.ok(unknownProjection.policy2030CarbonIntensityComparison.missing.includes("retrofitBuildingArea"));
});

test("area heat bills do not create heat-cost savings without confirmed contractual proceeds", () => {
  const values = { heatBillingMode: "面积计费", heatingBillingArea: "1000", heatingArea: "1400", heatingSeasonPrice: "30",
    heatPrice: "75", heatingTargetPct: "10", heatingInvestment: "18500" };
  const pending = calculateOfficeFields(values);
  near(pending.basisHeatCost, 30000);
  near(pending.baselineHeat, 400);
  near(pending.heatingSavedGj, 40);
  assert.equal(pending.heatingSavingCost.value, null);
  assert.equal(pending.serviceHeatCostUsed.value, null);
  const confirmed = calculateOfficeFields({ ...values, heatRealizableSavingWan: "1000", serviceHeatIncluded: "否" });
  near(confirmed.heatingSavingCost, 1000);
  assert.equal(confirmed.heatingPayback.value, null);
  assert.deepEqual(confirmed.heatingPayback.missing, ["heatingIncrementalOpexWan"]);
  near(calculateOfficeFields({ ...values, heatRealizableSavingWan: "1000", heatingIncrementalOpexWan: "100" }).heatingPayback, 18500 / 900);
  near(confirmed.serviceHeatCostUsed, 0);
  assert.equal(confirmed.serviceHeatCostUsed.displayValue, "—");
});

test("cash flow edge cases keep NPV, no payback and ambiguous IRR distinct", () => {
  const input = {
    lightingInvestment: "100", solarInvestment: "0", waterInvestment: "0", monitorInvestment: "0", heatingInvestment: "0", transformerInvestment: "0", contingencyPct: "0", discountPct: "0",
  };
  const loss = calculateOfficeFields({ ...input, annualCashFlows: "0.001,0" });
  near(loss.netPresentValue, -99.999);
  near(loss.internalRateOfReturn, -99.999);
  assert.equal(loss.discountedPayback.value, null);
  const ambiguous = calculateOfficeFields({ ...input, annualCashFlows: "230,-132" });
  near(ambiguous.netPresentValue, -2);
  assert.equal(ambiguous.internalRateOfReturn.value, null);
  const invalid = calculateOfficeFields({ ...input, solarInvestment: "-25", annualCashFlows: "230,-132" });
  assert.ok(invalid.totalInvestment.missing.includes("solarInvestment"));
});
