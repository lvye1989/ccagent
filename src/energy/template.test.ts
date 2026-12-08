import { strict as assert } from "node:assert";
import { test } from "node:test";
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
    rainEffectiveReuseM3: "380", rainReplaceableDemandM3: "500", heatGj: "5000", heatingTargetPct: "10", heatPrice: "70",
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
    baselineElectricityWan: "12", baselineElectricityCostWan: "110000", occupants: "100", nonDomesticWaterM3: "2000",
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
  near(result.perPersonWater, 90);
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
  assert.equal(tableOnly.meter1Gap.value, null);
  assert.equal(tableOnly.summerElectricity.value, null);
  near(tableOnly.lightingKwhShare, 100 * 30000 / 92000);
  near(tableOnly.meteredElectricityTotalShare, 100);
  assert.equal(calculateOfficeFields({ ...values, electricityCoalFactor: "不明" }).historyCoal1.value, null);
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

test("lighting uses measured operating hours by lamp type and linked all-in investment in yuan", () => {
  const values = {
    lamp1Count: "10", lamp1BeforeW: "40", lamp1AfterW: "20", lamp1Hours: "1500", lamp1UnitCost: "80",
    lamp2Count: "30", lamp2BeforeW: "30", lamp2AfterW: "10", lamp2Hours: "2400", lamp2UnitCost: "60",
    lamp3Count: "0", lamp4Count: "0", lamp5Count: "0", lightingInstallationCost: "600", lightingHours: "9000",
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
  near(result.lightingInvestmentUsed, 3200);
  near(result.proposalTotalInvestment, 3360);
  assert.equal(calculateOfficeFields({ ...values, lightingInstallationCost: "" }).lightingInvestmentUsed.value, null);
  near(calculateOfficeFields({ ...values, lightingInvestment: "3000" }).lightingInvestmentUsed, 3000);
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

test("separate purchasing, billing and policy intensity boundaries drive Word-facing results", () => {
  const values = {
    baselineYear: "2025", electricityKwh: "100000", waterM3: "10000", buildingArea: "1000", occupants: "100",
    retrofitBuildingArea: "1100", retrofitOccupants: "105", heatGj: "0", gasM3: "0", gasolineL: "0",
    electricityCarbonFactor: "0.5", heatingTargetPct: "0", transformerRetrofitCount: "0",
    lamp1Count: "0", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0",
    solarCapacityKw: "10", solarEquivalentHours: "1000", solarSelfUsePct: "80", solarCountsForEnergy: "否",
    waterTargetPct: "3", rainEffectiveReuseM3: "250", rainReplaceableDemandM3: "200", waterPrice: "4",
    lightingInvestment: "1000000", solarInvestment: "0", waterInvestment: "10000", monitorInvestment: "0", heatingInvestment: "0",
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
  near(result.retrofitWaterPerPerson, 9800 / 105);
  near(result.waterPerPersonSavingsPct, 100 - 9800 / 105);
  near(result.rainSavedWater, 200);
  near(result.waterPayback, 20);
  near(result.proposalInvestmentSubtotal, 1110000);
  near(result.proposalTotalInvestment, 1165500);
  near(result.totalInvestment, 1375500);
  near(calculateOfficeFields({ ...values, baselineYear: "", historyYear3: "2025" }).policy2030WaterPerPersonLimit, 97);
  const noRecovery = calculateOfficeFields({ ...values, waterIncrementalOpexWan: "800" });
  assert.equal(noRecovery.waterPayback.value, null);
  assert.equal(noRecovery.waterPayback.displayValue, "—");
  assert.equal(calculateOfficeFields({ ...values, waterM3: "0" }).waterSavingsPct.displayValue, "—");
  assert.equal(calculateOfficeFields({ ...values, baselineYear: "2024", rainEffectiveReuseM3: "" }).rainSavedWater.value, null);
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
  near(result.perPersonWater, 50);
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
  const values = { heatBillingMode: "面积计费", heatingBillingArea: "1000", heatingArea: "1400", heatingSeasonPrice: "30", heatPrice: "75", heatingTargetPct: "10" };
  const pending = calculateOfficeFields(values);
  near(pending.basisHeatCost, 30000);
  near(pending.baselineHeat, 400);
  near(pending.heatingSavedGj, 40);
  assert.equal(pending.heatingSavingCost.value, null);
  assert.equal(pending.serviceHeatCostUsed.value, null);
  const confirmed = calculateOfficeFields({ ...values, heatRealizableSavingWan: "1000", serviceHeatIncluded: "否" });
  near(confirmed.heatingSavingCost, 1000);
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
