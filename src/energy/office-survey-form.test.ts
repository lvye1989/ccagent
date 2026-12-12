import { strict as assert } from "node:assert";
import { test } from "node:test";
import { derivedSurveyFieldIds, derivedSurveyValues, officeSurveyFields, officeSurveyGroups } from "./office-survey-form.js";
import { annualBillUsageAliases } from "./office-fields.js";
import { officeProjectInputDefaults } from "./office-project-defaults.js";
import { evaluateEnergy, evaluateSurvey } from "./office-proposal-evaluation.js";
import { calculateOfficeFields, officeTemplate } from "./template.js";

const surveyById = new Map(officeSurveyFields.map(field => [field.id, field]));

test("the survey catalogue preserves input IDs and units for saved projects and imports", () => {
  const expected = new Map(officeTemplate.fields.filter(field => field.classification === "input" && !annualBillUsageAliases.has(field.id))
    .map(({ id, label, unit }) => [id, { label, unit }]));
  assert.equal(officeSurveyFields.length, surveyById.size);
  assert.deepEqual(new Map(officeSurveyFields.map(({ id, label, unit }) => [id, { label, unit }])), expected);
  assert.deepEqual([...new Set(officeSurveyFields.map(field => field.group))], officeSurveyGroups);
  for (const field of officeSurveyFields) {
    assert(field.description.length >= 20 && !field.description.startsWith("按实际项目情况核定"), field.id);
    if (field.unit) assert(field.description.includes(`填写单位为 ${field.unit}`), field.id);
  }
});

test("the survey catalogue keeps archival inputs for existing records and omits them from active fields", () => {
  const archival = new Set([
    "acType", "acGroup1Horsepower", "acSmallCount", "acGroup2Horsepower", "acLargeCount",
    "highElectricityMonths", "sizeStandardClause", "serviceTeamDescription",
    "salaryStartSuffix", "targetDescription", "lightingType", "lightingInstallationCost", "solarYieldSource",
    "solarInvestmentBasis", "solarBaseUnitCost", "solarOtherMeasuresBaseCost", "rainEffectiveReuseM3",
    "rainReplaceableDemandM3", "rainSavingsSource",
  ]);
  assert.deepEqual(new Set(officeSurveyFields.filter(field => field.archiveOnly).map(field => field.id)), archival);
  const paragraphs = officeTemplate.blocks.flatMap(block => block.kind === "paragraph" ? [block] : block.rows.flat(2));
  assert(paragraphs.every(paragraph => paragraph.parts.every(part => typeof part === "string" || !archival.has(part.field))));
  for (const id of [
    "coolingType", "historyYear1", "energyPolicy", "targetYear", "lightingSurvey", "lightingInstallationUnitCost",
    "waterTargetPct", "rainTotalUnits", "contractMode", "paymentMode", "assetTransferMode", "serviceExclusions",
  ]) {
    assert(surveyById.has(id), id);
    assert.equal(surveyById.get(id)?.archiveOnly, undefined, id);
  }
});

test("keeps collected project, invoice, water and metering facts in their survey groups", () => {
  for (const [group, ids] of [
    ["项目基本信息与现状", ["staffOccupants", "visitorOccupants", "acCount"]],
    ["基准年、近三年账单与单价", ["statisticsPeriod"]],
    ["用水现状与需求", ["domesticWaterM3", "nonDomesticWaterM3", "waterEquipmentState", "greenWaterSource"]],
    ["计量设备与能源监测平台", ["offlineMeterCount"]],
  ] as const) {
    for (const id of ids) {
      assert.equal(surveyById.get(id)?.group, group, id);
      assert.equal(surveyById.get(id)?.archiveOnly, undefined, id);
    }
  }
});

test("the form keeps editable tool assumptions and groups them with the matching calculation", () => {
  for (const [group, ids] of [
    ["照明改造", ["lamp1BeforeW", "lamp1Hours", "lightingInstallationUnitCost"]],
    ["分布式光伏", ["solarEquivalentHours", "solarSelfUsePct", "solarPanelWp", "solarHorizontalIrradiation"]],
    ["用水现状与需求", ["waterSavingFaucetAfterLpm", "waterSavingFaucetMinutesPerDay"]],
    ["雨水回收与实际回用", ["rainRunoffCoefficient", "rainAnnualFixedOperatingCost", "rainAnnualOperatingCostPerUnit",
      "rainNetEnergySavingKwhPerM3", "rainNetCarbonReductionKgCo2ePerM3", "waterInvestment"]],
    ["折标准煤、碳排放因子与能耗定额", ["electricityCoalFactor", "heatCarbonFactor", "waterCarbonFactor"]],
    ["计量设备与能源监测平台", ["meter1Installed", "monitorGatewayUnitCost", "monitorInvestmentBasis"]],
    ["供暖气候补偿", ["heatingColdOutdoorTempC", "heatingReportingMeasuredHeatGj", "heatingOutdoorTempC"]],
    ["变压器改造与计量", ["transformerCapacity", "transformerActualKva", "transformerHours"]],
  ] as const) {
    for (const id of ids) {
      assert.equal(surveyById.get(id)?.group, group, id);
      assert.equal(surveyById.get(id)?.archiveOnly, undefined, id);
    }
  }
  for (const id of ["lightingAfterKw", "lightingSavingKwh", "rainSavedWater", "solarGenerationKwh", "annualRealizableNetSaving", "netPresentValue"]) {
    assert.equal(surveyById.has(id), false, id);
  }
});

test("both calculation views identify alternative inputs only when raw data can replace them", () => {
  const values = {
    baselineYear: "2025", historyYear2: "2024", historyYear3: "2025",
    historyWaterM32: "0", historyWaterM33: "1100", historyWaterCost3: "3300",
    historyElectricityKwh1: "900", historyElectricityKwh2: "990", historyElectricityKwh3: "1110", historyElectricityCost3: "790",
    highWaterMonths: "6—7", waterMonth6: "220", waterMonth7: "230", historyHeatCost3: "1800", historyHeat3: "150",
    lightingRetrofitBaselineKwh: "60", lamp1Count: "10", lamp1BeforeW: "60",
    lamp2Count: "0", lamp3Count: "0", lamp4Count: "0",
    meter1Installed: "3", meter2Installed: "0", meter3Installed: "不适用",
    transformerActualKva: "40", transformerCapacity: "100", occupants: "20",
  };
  const calculatedAlternatives = [
    "electricityKwh", "electricityCost", "waterM3", "waterCost", "previousYearWaterM3", "highWaterM3", "heatGj", "heatCost",
    "lightingHours", "solarAnnualElectricityKwh", "electricMeterCount", "transformerLoadPct", "policy2025WaterPerPerson",
  ];
  for (const calculate of [evaluateSurvey, evaluateEnergy]) {
    const result = calculate(values);
    for (const id of calculatedAlternatives) assert(result.surveyDerivedFieldIds.includes(id), id);
    for (const id of ["waterMeterCount", "electricityPrice", "waterPrice", "waterInvestment", "heatingEquivalentHeatPrice"]) {
      assert(!result.surveyDerivedFieldIds.includes(id), id);
    }
    const incomplete = calculate({
      ...values, historyYear1: "2024", waterMonth7: "", meter3Installed: "", transformerActualKva: "150",
      lightingRetrofitBaselineKwh: "", lightingHours: "", lightingKwh: "900", lightingOldRatedKw: "5", lightingCount: "30",
    }).surveyDerivedFieldIds;
    for (const id of ["previousYearWaterM3", "highWaterM3", "electricMeterCount", "transformerLoadPct", "lightingHours"]) {
      assert(!incomplete.includes(id), id);
    }
    const explicit = calculate({
      ...values, electricityKwh: "1101", highWaterM3: "400", previousYearWaterM3: "800",
      lightingHours: "110", electricMeterCount: "4",
    }).surveyDerivedFieldIds;
    for (const id of ["electricityKwh", "highWaterM3", "previousYearWaterM3", "lightingHours", "electricMeterCount"]) {
      assert(!explicit.includes(id), id);
    }
    const heatEstimate = calculate({ heatCost: "1500", heatingEquivalentHeatPrice: "30" });
    assert.equal(heatEstimate.calculations.baselineHeat.value, 50);
    assert(!heatEstimate.surveyDerivedFieldIds.includes("heatGj"));
  }
});

test("surfaces only supported baseline observations as derived survey values", () => {
  const values = {
    baselineYear: "2025", historyYear3: "2025", historyElectricityKwh3: "1110", historyElectricityCost3: "790",
    historyWaterM33: "1100", historyWaterCost3: "3300", historyHeat3: "150", historyHeatCost3: "1800",
    historyGasoline3: "0", historyWaterM32: "600", historyYear2: "2024",
  };
  const derive = (input: Record<string, string>) => derivedSurveyValues(input, calculateOfficeFields(input));
  const expected = { electricityKwh: "1110", electricityCost: "790", waterM3: "1100", waterCost: "3300",
    heatGj: "150", heatCost: "1800", gasolineL: "0" };
  assert.deepEqual(derive(values), expected);
  const { electricityKwh: _, gasolineL: __, ...withoutOverrides } = expected;
  assert.deepEqual(derive({ ...values, electricityKwh: "1101", gasolineL: "4" }), withoutOverrides);
  assert.deepEqual(derive({ ...values, historyYear2: "2025" }), {});
  const missingFuel = { ...values, historyGasoline3: "" };
  const calculated = calculateOfficeFields(missingFuel);
  assert.equal(calculated.baselineGasoline.value, null);
  assert.equal(derivedSurveyValues(missingFuel, calculated).gasolineL, undefined);
  assert(!derivedSurveyFieldIds(missingFuel, calculated).includes("gasolineL"));
  assert.equal(derive({ heatCost: "1500", heatingEquivalentHeatPrice: "30" }).heatGj, undefined);
});

test("survey help explains where crucial formula inputs come from", () => {
  const help = (id: string) => surveyById.get(id)?.description ?? "";
  assert.match(help("rainEffectiveReuseM3"), /归档回用端水表.*预测值/u);
  assert.match(help("rainReplaceableDemandM3"), /归档可由雨水替代的自来水需求/u);
  assert.match(help("waterTargetPct"), /基准年用水量乘以该比例.*测算水价/u);
  assert.match(help("rainTotalUnits"), /核定的设备清单.*总套数/u);
  assert.match(help("waterInvestment"), /核定的报价或投资清单.*总投资/u);
  for (const id of ["rainBuildings", "rainUnitsPerBuilding", "rainBaseUnitCost", "rainOtherMeasuresBaseCost"]) {
    assert(!surveyById.has(id), id);
  }
  assert.match(help("transformerInBaseline"), /购电表位置.*原损耗已计入购电基准/u);
  assert.match(help("transformerNewLoadW"), /新设备铭牌.*额定负载损耗/u);
  assert.match(help("transformerActualKva"), /这一台原设备.*单台额定容量/u);
  assert.match(help("transformerLoadPct"), /单台实际负载除以该台额定容量/u);
  for (const id of ["transformerModel", "transformerOldModel", "transformerNewModel", "transformerNewLoadW"]) {
    assert.equal(surveyById.get(id)?.group, "变压器改造与计量");
  }
  assert.match(help("solarActualKwh"), /实测发电量.*仅有预测时填理论发电量栏/u);
  assert.match(help("heatRealizableSavingWan"), /实际可兑现.*面积计费.*依据/u);
  assert.match(help("policy2025EnergyIntensity"), /5%.*2030/u);
  assert.match(help("policy2025CarbonIntensity"), /8\.5%.*2030/u);
  assert.match(help("policy2025WaterPerPerson"), /3%.*2030/u);
  assert.match(help("annualCashFlows"), /运营第 1 年.*初始投资单列/u);
  assert.equal(surveyById.get("electricityMonth12")?.subgroup, "同一年度 1—12 月用电量");
  assert.equal(surveyById.get("historyYear3")?.subgroup, "第 3 个账单年度");
  assert.match(help("historyElectricityKwh1"), /万千瓦时.*换算为千瓦时/u);
  assert.match(help("historyWaterM31"), /万立方米.*换算为立方米/u);
});

test("shows reference defaults for untouched surveys and selects the confirmed energy, region and year scope", () => {
  const standard = "DB41/T 1960.1—2020";
  const blank = officeProjectInputDefaults({});
  assert.equal(blank.electricityCoalFactor!.value, "0.1229");
  assert.equal(blank.heatCoalFactor!.value, "34.12");
  assert.equal(blank.gasolineCoalFactor!.value, "1.074122");
  assert.equal(blank.gasolineCarbonFactor!.value, "2.179");
  assert.equal(blank.electricityCarbonFactor!.value, "0.5306");
  assert.equal(blank.gasCarbonFactor!.value, "2.184");
  assert.equal(blank.heatCarbonFactor!.value, "110");
  for (const key of ["electricityCarbonFactor", "heatCarbonFactor", "gasCarbonFactor"]) {
    assert.equal(blank[key]!.requiresVerification, true);
    assert.equal(blank[key]!.sources?.length, 1);
  }
  assert.match(blank.carbonFactorSource!.value, /全国.*用电地区未确认.*基准年度未确认/u);
  assert.match(blank.otherCarbonFactorSource!.value, /仅在确认为外购热力时适用.*仅在气源确认为天然气时适用/u);
  const regionOnly = officeProjectInputDefaults({ projectAddress: "河南省新乡市" });
  assert.equal(regionOnly.electricityCarbonFactor!.value, "0.5897");
  assert.equal(regionOnly.electricityCarbonFactor!.requiresVerification, true);
  const yearOnly = officeProjectInputDefaults({ baselineYear: "2022" });
  assert.equal(yearOnly.electricityCarbonFactor!.value, "0.5366");
  assert.equal(yearOnly.electricityCarbonFactor!.requiresVerification, true);
  const henan = officeProjectInputDefaults({ projectAddress: "河南省辉县市", baselineYear: "2023", applicableBenchmark: standard,
    fuelTypes: "天然气", heatSource: "市政集中供热" });
  assert.equal(henan.electricityCarbonFactor!.value, "0.5897");
  assert.match(henan.carbonFactorSource!.value, /2023 年.*河南/u);
  assert.equal(henan.electricityCarbonFactor!.requiresVerification, undefined);
  assert.equal(henan.gasCoalFactor!.value, "1.2143");
  assert.equal(henan.gasCarbonFactor!.value, "2.184");
  assert.equal(henan.heatCarbonFactor!.value, "110");
  assert.match(henan.heatCarbonFactor!.sources![0]!.url, /ggj\.gov\.cn/u);
  assert.equal(officeProjectInputDefaults({ projectAddress: "广东省广州市", historyYear3: "2022" }).electricityCarbonFactor!.value, "0.4403");
  assert.equal(officeProjectInputDefaults({ projectAddress: "中国 西藏自治区拉萨市", baselineYear: "2023" }).electricityCarbonFactor!.value, "0.2472");
  assert.equal(officeProjectInputDefaults({ projectAddress: "新疆生产建设兵团", baselineYear: "2023" }).electricityCarbonFactor!.value, "0.6021");
  const estimate = officeProjectInputDefaults({ projectAddress: "河南省辉县市", baselineYear: "2025" });
  assert.equal(estimate.electricityCarbonFactor!.requiresVerification, true);
  assert.match(estimate.electricityCarbonFactor!.description, /2025.*2023.*初算|2025.*初算.*2023/u);
  const different = officeProjectInputDefaults({ projectAddress: "陕西省西安市", baselineYear: "2023", fuelTypes: "液化石油气",
    heatSource: "院区自备锅炉", electricityCarbonFactor: "0.5", applicableBenchmark: standard });
  assert.equal(different.gasCarbonFactor, undefined);
  assert.equal(different.gasCoalFactor, undefined);
  assert.equal(different.heatCarbonFactor, undefined);
  assert.equal(different.carbonFactorSource, undefined);
  assert.equal(officeProjectInputDefaults({ projectAddress: "香港" }).electricityCarbonFactor, undefined);
  assert.equal(officeProjectInputDefaults({ fuelTypes: "不使用燃气", heatSource: "无市政供暖" }).gasCarbonFactor, undefined);
  assert.equal(officeProjectInputDefaults({ fuelTypes: "不使用燃气", heatSource: "无市政供暖" }).heatCarbonFactor, undefined);
});
