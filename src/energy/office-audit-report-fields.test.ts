import { strict as assert } from "node:assert";
import { test } from "node:test";
import { normalizeEnergyValue } from "./agent.js";
import { sampleAuditPages } from "./office-audit-fixture.js";
import { auditReportFields } from "./office-audit-report-fields.js";
import { readAuditStudy } from "./office-audit-study.js";
import { evaluateStudy } from "./office-study-evaluation.js";
import type { StudyRun } from "./office-study.js";
import { officeSurveyFields } from "./office-survey-form.js";
import { calculateOfficeFields, officeTemplate } from "./template.js";

async function sample(): Promise<StudyRun> {
  const file = { name: "办公楼样本.pdf", data: Buffer.from("%PDF-1.7\nSample\n%%EOF").toString("base64") };
  const { input, audit, digest } = await readAuditStudy(file, undefined, async () => sampleAuditPages());
  return { ...await evaluateStudy(input), audit, digest, fingerprint: digest, status: "draft", diagnoses: [], elapsedMs: 0,
    createdAt: "2022-01-01T00:00:00Z", timings: { parse: 0, diagnosis: 0, evaluation: 0 }, stages: [] };
}

test("PDF to editable report uses only normalized survey inputs, with invoice units and calendar years intact", async () => {
  const run = await sample();
  const fields = auditReportFields(run);
  for (const [id, value] of Object.entries(fields)) {
    const field = officeTemplate.fields.find(f => f.id === id);
    assert.ok(field && field.classification === "input" && !field.automatic, id);
    assert.ok(officeSurveyFields.some(f => f.id === id && !f.archiveOnly), id);
    assert.equal(normalizeEnergyValue(value, field), value, id);
  }
  const expected = {
    projectName: "星湾行政办公楼", buildingArea: "900", buildingCount: "2", occupants: "34", coolingArea: "600",
    baselineYear: "2021", electricityPrice: "0.7", waterPrice: "5", historyYear1: "2019", historyYear3: "2021",
    historyElectricityKwh1: "9600", historyElectricityCost2: "7560", historyWaterM33: "60", historyWaterCost1: "300",
    historySalary1: "1200", historySalary2: "1800", historySalary3: "3000", historyRepair2: "300", historyRepair3: "500",
    hvacKwh: "5000", lightingKwh: "2000", officeKwh: "3000", pumpKwh: "1000", miscElectricityKwh: "700",
    distributionKwh: "300", electricityCarbonFactor: "0.51", coolingDays: "99",
    lightingGroupCount: "2", lightingCount: "52", lightingOldRatedKw: "1.94", transformerOldModel: "S8-100",
    transformerOldIdleW: "400", transformerOldLoadW: "1800",
  };
  for (const [id, value] of Object.entries(expected)) assert.equal(fields[id], value, id);
  const calculated = calculateOfficeFields(fields);
  assert.equal(calculated.baselineElectricity.value, 12000);
  assert.equal(calculated.baselineElectricityCost.value, 8400);
  assert.equal(calculated.baselineWater.value, 60);
  assert.equal(calculated.baselineWaterCost.value, 300);
  for (let i = 1; i <= 12; i++) {
    assert.equal(fields["electricityMonth" + i], "1000");
    assert.equal(fields["waterMonth" + i], "5");
  }
  assert.match(fields.electricitySplitSource6, /第7页表5-11/u);
  assert.match(fields.equipmentLedger, /台式电脑60台/u);
  assert.match(fields.lightingSurvey, /第10页.*平板灯 50 W × 22/u);
  assert.match(fields.waterIssue, /缺少3块水表/u);
  for (const id of ["statisticsPeriod", "acCount", "acLargeCount", "acSmallCount", "electricityKwh", "electricityCost",
    "waterM3", "waterCost", "previousYearWaterM3", "historyRepair1", "historyElectricity1", "lightingRetrofitBaselineKwh",
    "transformerNewModel", "transformerAuditSavingKwh", "contractYears", "discountRate", "lightingInvestment",
    "serviceHeatIncluded", "projectAddress", "heatCarbonFactor"]) assert.equal(fields[id], undefined, id);
});

test("non-PDF, mixed projects, unavailable bill pages and mismatched invoices never seed the report", async () => {
  const run = await sample();
  const audit = run.audit!;
  assert.deepEqual(auditReportFields({ ...run, audit: undefined }), {});
  assert.deepEqual(auditReportFields({ ...run, audit: { ...audit, fileName: "scenario.json" } }), {});
  assert.deepEqual(auditReportFields({ ...run, input: { ...run.input, projectName: "另一座楼" } }), {});
  assert.deepEqual(auditReportFields({ ...run, input: { ...run.input, electricityKwh: 1 } }), {});
  assert.deepEqual(auditReportFields({ ...run, input: { ...run.input,
    reference: { equityFlows: [], projectFlows: [], projectIrr: 1, equityIrr: 1, sourceId: "other" } } }), {});
  assert.deepEqual(auditReportFields({ ...run, audit: { ...audit, pages: 2 } }), {});
  const bill = audit.evidence.bills.find(b => b.year === 2021 && b.month === 1)!;
  bill.amount += .01;
  assert.deepEqual(auditReportFields(run), {});
  bill.amount -= .01;
  bill.month = 2;
  assert.deepEqual(auditReportFields(run), {});
});

test("uncertain partial evidence stays blank without shifting populated years or applying fallback estimates", async () => {
  const run = await sample();
  const e = run.audit!.evidence;
  e.bills = e.bills.filter(b => b.year !== 2020 || b.month !== 6);
  e.annual.reverse();
  e.issues.push("空调运行 75 天与基准年 99 天不同", "办公使用或空调面积分别为 650 和 600 ㎡");
  e.heatUnpaid = true;
  e.heatCost = 900;
  e.heatGj = 400;
  e.heatPricePerM2Day = .26;
  e.sources.push({ id: "heat", title: "供热", pages: [2] });
  run.input.sources.push({ id: "heat", title: "供热", kind: "audit" });
  e.lamps[0].page = 999;
  e.officeKwh = 1;
  e.electricityPrice = 6;
  e.transformer!.oldModel = "<script>";
  const fields = auditReportFields(run);
  assert.equal(fields.historyYear1, "2019");
  assert.equal(fields.historyYear3, "2021");
  assert.equal(fields.heatBillingMode, "面积计费");
  assert.equal(fields.heatingDailyPrice, "0.26");
  assert.match(fields.heatCostBasis, /尚未结算/u);
  for (const id of ["historyYear2", "historyRepair2", "previousYearWaterM3", "electricityPrice", "coolingDays",
    "coolingArea", "lightingCount", "hvacKwh", "officeKwh", "transformerOldModel", "heatGj", "heatCost"]) {
    assert.equal(fields[id], undefined, id);
  }
});

test("supplemental site facts require page records and preserve partial expense and address qualifications", async () => {
  const run = await sample();
  const audit = run.audit!;
  audit.siteFacts = {
    pages: { projectAddress: 2, summaryAddress: 1, buildingComposition: 2, powerSupplier: 8, waterSupplier: 99,
      fuelTypes: 2, meters: 15, partialRepairYear: 6, gasolineL: 7, gasolineCost: 7, coalKgPerKwh: 7 },
    projectAddress: "样本路1号", summaryAddress: "另一处", powerSupplier: "星湾供电", waterSupplier: "无页码",
    buildingComposition: "主楼和附楼", fuelTypes: "电力、热力、汽油和水", coalKgPerKwh: .12,
    meters: [1, 2, 3, 1, 2, 20].map((target, i) => ({ target, installed: i === 5 ? 17 : target })),
    partialRepairYear: 2021, transformerModel: "无凭据",
    history: { 2020: { gasolineCost: 20, gasolineL: 2 }, 2021: { gasolineL: 3, gasolineCost: 30, heatCost: 40 } },
  };
  const f = auditReportFields(run);
  assert.equal(f.buildingComposition, "主楼和附楼");
  assert.equal(f.powerCompany, "星湾供电");
  assert.equal(f.fuelTypes, "汽油");
  assert.equal(f.electricityCoalFactor, "0.12");
  assert.equal(f.meter1Target, "1");
  assert.equal(f.meter6Installed, "17");
  assert.equal(f.gasolineL, "3");
  assert.equal(f.historyGasolineCost2, "20");
  assert.equal(f.gasolineCost, "30");
  assert.equal(f.historyRepair3, "500");
  assert.match(f.serviceRepairBasis, /第6页.*2021年.*仅含已提供单据/u);
  for (const key of ["projectAddress", "waterCompany", "transformerModel", "historyHeatCost3"]) {
    assert.equal(f[key], undefined, key);
  }
  audit.siteFacts.summaryAddress = audit.siteFacts.projectAddress;
  audit.evidence.gasolineL = 6;
  audit.siteFacts.meters![5].installed = 20;
  const changed = auditReportFields(run);
  assert.equal(changed.projectAddress, "样本路1号");
  for (const key of ["meter6Installed", "meter6Target", "gasolineL", "gasolineCost", "historyGasoline3"]) {
    assert.equal(changed[key], undefined, key);
  }
});
