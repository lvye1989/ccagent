import assert from "node:assert/strict";
import test from "node:test";
import { readOfficePublishedExcludedEquipmentCase, verifyOfficePublishedExcludedEquipmentCase } from "./office-survey-published-excluded-equipment.js";
import { reportedUtilityReferenceSchema } from "./office-survey-audit-utility-references.js";

const hospital = "明州市中心医院";
const source = [
  ["合同能源管理示范案例", "单位名称：" + hospital, "主题：绿色化改造", "方向：合同能源管理",
    "摘 要：" + hospital + "与远景节能服务有限公司采用合同能源管理模式对照明系统进行节能改造。",
    "关键词：医院，节能", "一、基本情况", hospital + "位于明州市东城区。", "改造建筑范围包括门诊楼、医疗"],
  ["楼和附楼，改造总建筑面积为 16830.25m²。",
    "医院 2016 年、2017 年、2018 年总耗电量分别为 1746000kWh、1966000kWh、",
    "2073980kWh，项目以 2018 年总耗电量 - 特殊设备用电量",
    "（CT 室、磁共振室、实验室等）作为基准能耗，即 1894850kWh。",
    "项目综合电价根据 2018 年建筑能源消耗账单确定，2018 年总能耗 2073980kWh，",
    "电费 1549001.20 元，单位电价为 0.75 元/kWh。", "二、推进措施"],
  ["三、成果效益", hospital + "节能改造项目建设期 3.5 个月，于 2020 年 12 月 31 日竣工验收，",
    "项目综合节电率达 20%，年节电量约 38 万度，折合标准煤约 126 吨，年节电费约 27 万元。"],
  ["四、经验总结", "本项目采用合同能源管理节能效益分享模式。"],
];

function pages(input = source) {
  return input.map(lines => ({ text: lines.join("\n") }));
}

test("preserves separately based historical and contract electricity and never exposes them as site facts", () => {
  const result = readOfficePublishedExcludedEquipmentCase(pages(), "original");
  assert(result?.profile.referenceOnly);
  assert.equal(result.identity.value, hospital);
  assert.deepEqual(result.siteFacts, []);
  const rows = reportedUtilityReferenceSchema.array().parse(result.references);
  assert.equal(rows.length, 13);
  const wholeSite = rows.filter(row => row.flow === "published-whole-hospital-electricity");
  assert.deepEqual(wholeSite.map(row => [row.period.kind, row.claims[0]?.value]),
    [["calendar-year", "1746000"], ["calendar-year", "1966000"], ["calendar-year", "2073980"]]);
  const contract = rows.find(row => row.flow === "published-contract-electricity-baseline");
  assert.equal(contract?.claims[0]?.value, "1894850");
  assert.match(contract?.meteredBoundary?.label ?? "", /CT室、磁共振室、实验室等/u);
  assert.equal(rows.find(row => row.flow === "published-excluded-electricity-calculation")?.claims[0]?.basis, "calculated-subtotal");
  assert.equal(rows.find(row => row.unit === "元")?.claims[0]?.value, "1549001.20");
  assert.equal(rows.find(row => row.unit === "元/kWh")?.claims[0]?.value, "0.75");
  assert.equal(rows.find(row => row.unit === "万kWh")?.claims[0]?.approximate, true);
  assert.equal(rows.find(row => row.unit === "tce")?.period.kind, "undated-annual");
  const completion = rows.find(row => row.resource === "construction-duration");
  assert.deepEqual(completion?.period, { kind: "audit-as-of", date: "2020-12-31", printed: "2020-12-31 竣工验收" });
  assert.equal(rows.find(row => row.resource === "building-area")?.claims[0]?.citations.length, 2);
  for (const row of rows) for (const claim of row.claims) for (const quote of claim.citations) {
    assert.equal(source[quote.page - 1]?.slice(quote.startLine - 1, quote.endLine).join("\n"), quote.quote);
  }
});

test("does not infer square metres from a detached page digit", async () => {
  const altered = source.map((lines, index) => index !== 1 ? lines : ["2", ...lines.map(line => line.replace("m²", "m"))]);
  const raw = Buffer.from("%PDF-1.7\nDifferent source\n");
  const parsed = readOfficePublishedExcludedEquipmentCase(pages(altered), "original");
  assert.equal(parsed?.area?.inlineUnit, false);
  assert(!parsed?.references.some(item => item.resource === "building-area"));
  assert.equal(await verifyOfficePublishedExcludedEquipmentCase(pages(altered), "original", raw), undefined);
});

test("fails closed for a foreign site, speculative implementation, and inseparable electricity roles", () => {
  for (const [index, from, to] of [
    [0, hospital + "位于", "河西中心医院位于"], [1, "1894850", "3073980"],
    [1, "磁共振室", "厨房"], [2, "竣工验收", "计划开工"], [2, "12 月 31 日", "2 月 31 日"],
  ] as const) {
    const altered = source.map((lines, page) => page !== index ? lines : lines.map(line => line.replace(from, to)));
    assert.equal(readOfficePublishedExcludedEquipmentCase(pages(altered), "original"), undefined);
  }
  const unrelatedBill = source.map((lines, index) => index !== 1 ? lines : lines.map(line => line.replace("总能耗 2073980", "总能耗 1703980")));
  const result = readOfficePublishedExcludedEquipmentCase(pages(unrelatedBill), "original");
  assert(result);
  assert(result.references.some(row => row.flow === "published-contract-electricity-baseline"));
  assert(!result.references.some(row => row.unit === "元/kWh" || row.unit === "元"));
});
