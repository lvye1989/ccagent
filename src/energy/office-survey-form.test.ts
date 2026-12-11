import { strict as assert } from "node:assert";
import { test } from "node:test";
import { officeSurveyFields, officeSurveyGroups } from "./office-survey-form.js";
import { annualBillUsageAliases } from "./office-fields.js";
import { officeTemplate } from "./template.js";

const surveyById = new Map(officeSurveyFields.map(field => [field.id, field]));

test("survey form uses every writable template field once and preserves its unit", () => {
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
