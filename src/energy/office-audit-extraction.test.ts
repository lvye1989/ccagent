import { strict as assert } from "node:assert";
import { test } from "node:test";
import { extractAuditEvidence } from "./office-audit-extraction.js";
import { sampleAuditPages as sample } from "./office-audit-fixture.js";

test("audit extraction reconciles every monthly bill and identifies records by page rather than file name", () => {
  const e = extractAuditEvidence(sample());
  assert.equal(e.projectName, "星湾行政办公楼");
  assert.equal(e.year, 2021);
  assert.equal(e.bills.length, 72);
  assert.deepEqual(e.bills[7], { resource: "electricity", year: 2019, month: 8, quantity: 800, amount: 560, price: .7, page: 4 });
  assert.equal(e.bills[71].page, 5);
  assert.deepEqual(e.annual.map(a => a.electricityKwh), [9600,10800,12000]);
  assert.equal(e.electricityCost, 8400);
  assert.equal(e.waterCost, 300);
  assert.equal(e.gridKgPerKwh, .51);
  assert.equal(e.payroll, 2000);
  assert.equal(e.maintenance, 400);
  assert.equal(e.operatingHistory[0].maintenance, undefined);
  assert.equal(e.operatingHistory[2].maintenance, 500);
  assert.equal(e.people, 34);
  assert.equal(e.areaM2, 900);
  assert.equal(e.acCount, 14);
  assert.equal(e.acUnits[1].voltageV, 220);
  assert.equal(e.lamps[1].watts, 28);
  assert.equal(e.officeDevices[0].count, 60);
  assert.deepEqual(e.acSavingPct, [16,22]);
  assert.deepEqual(e.officeSavingPct, [8,11]);
  assert.equal(e.acKwh, 5000);
  assert.equal(e.platformPowerPct, 6);
  assert.equal(e.platformWaterPct, 4);
  assert.equal(e.missingWaterMeters, 3);
  assert.equal(e.lighting?.count, 20);
  assert.equal(e.transformer?.savingKwh, 350);
  assert.match(e.issues.join(" "), /350 kWh.*300 kWh/u);
  assert.deepEqual(e.sources.find(s => s.id === "transformer")?.pages, [13,14]);
  assert.deepEqual(e.sources.find(s => s.id === "bills")?.pages, [3,4,5]);
});

test("different templates, duplicate months, missing rows and contradictory project totals do not become scenarios", () => {
  assert.throws(() => extractAuditEvidence([{ text: "某办公楼\n审计报告\n合计 1000 2000" }]), /未识别/u);
  for (const [page, before, after, expected] of [
    [3, "星湾行政办公楼", "另一座办公楼", /项目名称/],
    [3, "2019 年 2 月", "2019 年 1 月", /重复账单/],
    [3, "2019 年 2 月", "未识别", /不足12个月/],
    [3, "发票金额（元）", "发票金额（万元）", /单位/],
    [4, "合计\t9600\t6720", "合计\t9601\t6720", /核对|不符/],
    [7, "企业期内购入 12000", "企业期内购入 9900", /购电或购水/],
  ] as const) {
    const pages = sample();
    pages[page-1].text = pages[page-1].text.replace(before, after);
    assert.throws(() => extractAuditEvidence(pages), expected);
  }
});

test("unsupported factors, unbalanced end uses and missing measures yield explicit pending data", () => {
  const pages = sample().slice(0, 8);
  pages[6].text = pages[6].text.replace("空调通风系统 -5000", "空调通风系统 -5900");
  pages[7].text = pages[7].text.replace("0.5100","0.9000");
  const e = extractAuditEvidence(pages);
  assert.equal(e.acKwh, undefined);
  assert.equal(e.gridKgPerKwh, undefined);
  assert.equal(e.transformer, undefined);
  assert.equal(e.lighting, undefined);
  assert.equal(e.heatGj, undefined);
  assert.equal(e.acCount, undefined);
  assert.match(e.issues.join(" "), /分项用电/u);
  assert.match(e.missing.join(" "), /电力排放因子/u);
});
