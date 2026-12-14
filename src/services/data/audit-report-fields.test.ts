import assert from "node:assert/strict";
import test from "node:test";
import { EnergyModelOutputError, type EnergyAsk } from "../../energy/agent.js";
import { auditReportFieldSchema, checkAuditFieldConsistency, extractAuditReportFields, type AuditEvidenceChunk } from "./audit-report-fields.js";

function chunk(id: string, text: string, topic: AuditEvidenceChunk["topic"] = "power"): AuditEvidenceChunk {
  return { id, topic, heading: topic === "water" ? "用水现状" : "供配电系统", text, startLine: 20, endLine: 20 + text.split("\n").length - 1, page: 12 };
}

function fact(fieldId: string, value: string, unit: string, quote: string, options: { confidence?: number; chunkId?: string } = {}) {
  return { fieldId, value, unit, quote, chunkId: options.chunkId ?? "p1", confidence: options.confidence ?? 0.98 };
}

test("basic literal source values fill omitted fields without guessing a project name, date or billing year", async () => {
  const text = ["1. 被审计单位：**机关事务中心**", "| 字段 | 数值 |", "| --- | --- |", "| 地址 | 测试路 18 号 |",
    "<tr><td>建筑用途</td><td>公共办公</td></tr>", "总建筑面积（平方米）：1,234", "建筑总栋数 3 幢",
    "日均办公人数：102 人", "审计机构：示例评估所", "报告日期：2025年12月31日", "账单统计期：2023—2025年", "账单统计年数：3 年"].join("\n");
  const result = await extractAuditReportFields([chunk("p1", text, "overview")], async () => ({ facts: [] }));
  assert.deepEqual(Object.fromEntries(result.accepted.map(row => [row.fieldId, row.value])), {
    owner: "机关事务中心", projectAddress: "测试路 18 号", facilityUse: "公共办公", buildingCount: "3", buildingArea: "1234", occupants: "102", statisticsPeriod: "3",
  });
  assert.equal(result.accepted.find(row => row.fieldId === "projectAddress")?.evidence?.quote, "| 地址 | 测试路 18 号 |");
  assert.equal(result.accepted.find(row => row.fieldId === "buildingCount")?.reportedUnit, "幢");
  assert.deepEqual(result.review, []);
});

test("text values must be taken from their own labeled row or cell and audit authors remain separate", async () => {
  const organization = "受审单位：乙方机构\n编制单位：甲方机构";
  const table = "| 项目名称 | 项目地址 |\n| --- | --- |\n| 东楼改造 | 新城路 1 号 |";
  const result = await extractAuditReportFields([chunk("p1", `${organization}\n${table}`, "overview")], async () => ({ facts: [
    fact("owner", "甲方机构", "", organization), fact("author", "甲方机构", "", "编制单位：甲方机构"),
    fact("projectName", "新城路 1 号", "", table),
  ] }));
  assert.deepEqual(Object.fromEntries(result.accepted.map(row => [row.fieldId, row.value])), {
    owner: "乙方机构", projectName: "东楼改造", projectAddress: "新城路 1 号",
  });
  assert.deepEqual(result.review.map(row => [row.fieldId, row.reviewable]).sort(), [["author", false], ["owner", false], ["projectName", false]]);
});

test("keeps a named audited site and its explicit totals while flagging different addresses", async () => {
  const summary = { ...chunk("p1", "办公地址：南街 5 号", "overview"), heading: "项目概况" };
  const body = ["示例市机关办公大院位于团结路 2 号，建筑面积 13000平方米。", "共11幢建筑，包括附楼。",
    "其中采暖/", "制冷总面积7600平方米，全年共计用能人数1500人。"].join("\n");
  const overview = { ...chunk("p2", body, "overview"), heading: "公共机构基本情况", page: 6 };
  const result = await extractAuditReportFields([summary, overview], async () => ({ facts: [] }));
  assert.deepEqual(Object.fromEntries(result.accepted.map(row => [row.fieldId, row.value])), {
    projectName: "示例市机关办公大院", buildingArea: "13000", buildingCount: "11",
  });
  assert.deepEqual(result.review.map(row => [row.fieldId, row.evidence?.quote]).sort((a, b) => String(a[1]).localeCompare(String(b[1]), "zh")), [
    ["projectAddress", "办公地址：南街 5 号"], ["projectAddress", "示例市机关办公大院位于团结路 2 号"],
  ]);
  assert.ok(result.review.every(row => row.reviewable && row.reasons.some(reason => /多个不同/u.test(reason))));
  assert.equal(result.accepted.find(row => row.fieldId === "buildingCount")?.evidence?.quote, "共11幢建筑");
  assert.equal(result.accepted.find(row => row.fieldId === "projectName")?.evidence?.page, 6);
});

test("extracts only explicitly declared baseline years and keeps distinct declarations in review", async () => {
  const declared = "本项目选用2025年作为基准年。";
  const range = "2023—2025年为项目基准期。";
  const result = await extractAuditReportFields([chunk("p1", `${range}\n${declared}`, "overview")], async (_, payload) => {
    assert.equal((payload as { baselineYear?: string }).baselineYear, "2025");
    return { facts: [] };
  });
  assert.deepEqual(result.accepted.map(row => [row.fieldId, row.value, row.evidence?.startLine]), [["baselineYear", "2025", 21]]);
  const conflict = await extractAuditReportFields([chunk("p1", `${declared}\n基准年度：2024年`, "overview")], async (_, payload) => {
    assert.equal((payload as { baselineYear?: string }).baselineYear, undefined);
    return { facts: [] };
  });
  assert.deepEqual(conflict.accepted, []);
  assert.deepEqual(conflict.review.map(row => row.value).sort(), ["2024", "2025"]);
  assert.ok(conflict.review.every(row => row.reviewable && row.reasons.some(reason => /多个不同/u.test(reason))));
});

test("uses an explicit metering context only for a uniquely scoped audit citation", async () => {
  const quote = "2025年基准年用水量：1000 m³";
  const record = (scope: string) => [`计量边界：${scope}`, "计量开始日期：2025-01-01", "计量结束日期：2025-12-31", quote].join("\n");
  const extract = async (...chunks: AuditEvidenceChunk[]) => {
    const result = await extractAuditReportFields(chunks, async (_prompt, payload) => {
      const sections = (payload as { sections: { id: string; text: string }[] }).sections;
      return { facts: sections.filter(section => section.text.includes(quote)).map(section => fact("waterM3", "1000", "m³", quote, { chunkId: section.id })) };
    });
    return result.accepted.find(field => field.fieldId === "waterM3")?.evidence;
  };
  const overview = chunk("overview", "本项目选用2025年作为基准年。", "overview");
  const accepted = await extract(overview, chunk("p1", record("星桥校区总表"), "water"));
  assert.equal(accepted?.measurementContext?.scope, "星桥校区总表");
  assert.equal(accepted?.measurementContext?.startLine, 20);
  const html = ["<table>", "<tr><td>计量边界</td><td>星桥校区总表</td></tr>",
    "<tr><td>统计期</td><td>2025 年 1 月 1 日至2025 年 12 月 31 日</td></tr>", "</table>", quote].join("\n");
  assert.deepEqual((await extract(overview, chunk("p1", html, "water")))?.measurementContext, {
    scope: "星桥校区总表", periodStart: "2025-01-01", periodEnd: "2025-12-31", startLine: 20, endLine: 24,
  });
  const duplicate = await extract(overview, chunk("p1", `${record("星桥校区总表")}\n\n${record("星桥校区食堂表")}`, "water"));
  assert.equal(duplicate?.quote, quote);
  assert.equal(duplicate?.measurementContext, undefined);
  const separated = await extract(overview, chunk("p1", record("星桥校区总表").replace(`\n${quote}`, `\n\n${quote}`), "water"));
  assert.equal(separated?.quote, quote);
  assert.equal(separated?.measurementContext, undefined);
  const conflicting = await extract(overview, chunk("p1", record("星桥校区总表"), "water"), chunk("p2", record("星桥校区食堂表"), "water"));
  assert.equal(conflicting?.quote, quote);
  assert.equal(conflicting?.measurementContext, undefined);
});

test("uses writable office fields by topic and returns verifiable physical page and line anchors", async () => {
  assert.ok(auditReportFieldSchema.length > 400);
  const text = "设备运行记录\n单台额定容量 500 千伏安\n变压器实际负载 200 kVA\n变压器实际负载率 40.0%\n";
  const ask: EnergyAsk = async (_instructions, payload) => {
    const request = payload as { fields: typeof auditReportFieldSchema; sections: { id: string; text: string }[] };
    assert.deepEqual(request.sections.map(section => section.id), ["p1"]);
    assert.deepEqual(request.fields.find(field => field.id === "transformerLoadPct")?.range, { min: 0, max: 100 });
    assert.ok(!request.fields.some(field => ["solarSelfUseKwh", "transformerEfficiency", "transformerLoadCalculatedPct"].includes(field.id)));
    return { facts: [
      fact("transformerCapacity", "500", "千伏安", "单台额定容量 500 千伏安"),
      fact("transformerActualKva", "200", "kVA", "变压器实际负载 200 kVA", { confidence: 0.7 }),
      fact("transformerActualKva", "200", "kVA", "变压器实际负载 200 kVA"),
      fact("transformerLoadPct", "40.0", "%", "变压器实际负载率 40.0%"),
      fact("solarSelfUseKwh", "123", "kWh", "太阳能记录中的假值"),
    ] };
  };
  const result = await extractAuditReportFields([chunk("p1", text)], ask);
  assert.deepEqual(Object.fromEntries(result.accepted.map(field => [field.fieldId, field.value])), {
    transformerCapacity: "500", transformerLoadPct: "40", transformerActualKva: "200",
  });
  assert.deepEqual(result.review, []);
  assert.deepEqual(result.accepted.find(row => row.fieldId === "transformerActualKva")?.evidence, {
    chunkId: "p1", page: 12, startLine: 22, endLine: 22, section: "供配电系统", quote: "变压器实际负载 200 kVA",
  });
  assert.match(result.notices.join(""), /跳过 1 个/u);
});

test("keeps actual table evidence and correct units when normalizing scaled quantities", async () => {
  const table = "| 用水项目 | 数值（万m³） |\n| --- | --- |\n| 基准年用水量 | 1.5 |";
  const result = await extractAuditReportFields([chunk("p1", table, "water")], async () => ({ facts: [
    fact("waterM3", "1.5", "万m³", "| 用水项目 | 数值（万m³） | | --- | --- | | 基准年用水量 | 1.5 |"),
    fact("waterM3", "1.5", "m³", "| 用水项目 | 数值（万m³） | | --- | --- | | 基准年用水量 | 1.5 |"),
  ] }));
  assert.equal(result.accepted[0]?.value, "15000");
  assert.equal(result.accepted[0]?.unit, "m³");
  assert.equal(result.accepted[0]?.evidence?.quote, table);
  assert.equal(result.accepted[0]?.evidence?.endLine, 22);
  assert.equal(result.review[0]?.reviewable, false);
  assert.ok(result.review[0]?.reasons.some(reason => /原文片段未同时/u.test(reason)));
});

test("matches cited utility table columns to the declared baseline and historical years", async () => {
  const table = ["表 8-2 年度能源账单", "| 年度 | 用电量（万kWh） | 电费（元） |", "| --- | --- | --- |",
    "| 2023年 | 15.6 | 106000 |", "| 2024年 | 15.8 | 108000 |", "| 2025年 | 15.1 | 102000 |"].join("\n");
  const result = await extractAuditReportFields([chunk("p1", `本项目选用2025年作为基准年。\n${table}`, "consumption")], async (_, payload) => {
    assert.equal((payload as { baselineYear?: string }).baselineYear, "2025");
    return { facts: [
      fact("historyElectricityKwh1", "15.6", "万kWh", table),
      fact("historyElectricityKwh2", "15.6", "万kWh", table),
      fact("electricityKwh", "15.1", "万kWh", table),
      fact("electricityKwh", "15.8", "万kWh", table),
    ] };
  });
  assert.equal(result.accepted.find(row => row.fieldId === "historyElectricityKwh1")?.value, "156000");
  const accepted = result.accepted.find(row => row.fieldId === "electricityKwh");
  assert.equal(accepted?.value, "151000");
  assert.equal(accepted.evidence?.table, "表8-2");
  assert.match(result.review.find(row => row.fieldId === "historyElectricityKwh2")?.reasons.join() ?? "", /年度顺序不符/u);
  assert.match(result.review.find(row => row.fieldId === "electricityKwh")?.reasons.join() ?? "", /基准年/u);
});

test("identifies water invoice months from table headers and checks the year, month and usage column", async () => {
  const table = [
    "表 5-7 自来水消耗数据",
    "月份\t发票用水量（m³）\t发票金额（元）",
    "号",
    "12\t2024年1月\t90\t495",
    "13\t2025年1月\t110\t605",
    "14\t2025年2月\t130\t715",
  ].join("\n");
  const result = await extractAuditReportFields([chunk("p1", `2025年为本项目的基准年。\n${table}`, "unclassified")], async (_, payload) => {
    const { fields, baselineYear } = payload as { fields: typeof auditReportFieldSchema; baselineYear?: string };
    assert.equal(baselineYear, "2025");
    assert.equal(fields.filter(field => /^waterMonth\d+$/u.test(field.id)).length, 12);
    return { facts: [
      fact("waterMonth1", "110", "m³", table),
      fact("waterMonth1", "90", "m³", table),
      fact("waterMonth1", "130", "m³", table),
      fact("waterMonth1", "605", "m³", table),
    ] };
  });
  assert.deepEqual(result.accepted.map(row => [row.fieldId, row.value, row.periodYear]), [
    ["baselineYear", "2025", undefined], ["waterMonth1", "110", 2025],
  ]);
  assert.equal(result.accepted.find(row => row.fieldId === "waterMonth1")?.evidence?.table, "表5-7");
  assert.equal(result.review.find(row => row.value === "90")?.periodYear, 2024);
  assert.ok(result.review.every(row => !row.reviewable));
});

test("supports MinerU monthly tables and keeps undated or incorrectly labelled months out of automatic acceptance", async () => {
  const mineru = [
    "<table>",
    "<tr><td>年度</td><td>月</td><td>发票用电量（万kWh）</td><td>月</td><td>发票用电量（万kWh）</td></tr>",
    "<tr><td>2025年</td><td>1月</td><td>0.81</td><td>7月</td><td>2.1</td></tr>",
    "</table>",
  ].join("\n");
  const undated = "| 月份 | 水量（m³） |\n| --- | --- |\n| 1月 | 110 |";
  const mislabelled = "| 月份 | 发票用电量（m³） | 电费单价（元/kWh） |\n| --- | --- | --- |\n| 2025年1月 | 8931 | 0.68 |";
  const range = "基准期（2023年—2025年）\n" + undated + "\n" + mineru + "\n" + mislabelled;
  const result = await extractAuditReportFields([chunk("p1", range, "consumption")], async (_, payload) => {
    assert.equal((payload as { baselineYear?: string }).baselineYear, undefined);
    return { facts: [
      fact("waterMonth1", "110", "m³", undated),
      fact("electricityMonth1", "8931", "kWh", mislabelled),
    ] };
  });
  assert.equal(result.accepted.length, 0);
  assert.equal(result.review.find(row => row.fieldId === "waterMonth1")?.periodYear, undefined);
  assert.equal(result.review.find(row => row.fieldId === "electricityMonth1")?.reviewable, false);

  const confirmed = await extractAuditReportFields(
    [chunk("p1", "以2025年作为基准年。\n" + mineru, "consumption")],
    async () => ({ facts: [
      fact("electricityMonth7", "2.1", "万kWh", mineru),
      fact("electricityMonth1", "2.1", "万kWh", mineru),
      fact("electricityMonth1", "0.81", "万kWh", mineru),
    ] }),
  );
  assert.deepEqual(confirmed.accepted.map(row => [row.fieldId, row.value, row.periodYear]), [
    ["baselineYear", "2025", undefined], ["electricityMonth1", "8100", 2025], ["electricityMonth7", "21000", 2025],
  ]);
  assert.equal(confirmed.review.find(row => row.fieldId === "electricityMonth1")?.reviewable, false);
});

test("queues low confidence, distinct conflicts and unsupported candidates with reviewability", async () => {
  const text = "单台额定容量 500 kVA\n单台额定容量 630 kVA\n变压器实际负载 500 kW\n负载率 103%\n院区在役变压器总台数 2 台";
  const result = await extractAuditReportFields([chunk("p1", text)], async () => ({ facts: [
    fact("transformerCapacity", "500", "kVA", "单台额定容量 500 kVA"),
    fact("transformerCapacity", "630", "kVA", "单台额定容量 630 kVA"),
    fact("transformerActualKva", "500", "kVA", "变压器实际负载 500 kW"),
    fact("transformerLoadPct", "103", "%", "负载率 103%"),
    fact("transformerCount", "2", "台", "院区在役变压器总台数 2 台", { confidence: 0.65 }),
    fact("transformerCapacity", "800", "kVA", "单台额定容量 800 kVA"),
  ] }));

  assert.deepEqual(result.accepted, []);
  assert.equal(new Set(result.review.map(row => row.id)).size, 6);
  assert.deepEqual(result.review.filter(row => row.fieldId === "transformerCapacity" && row.reviewable).map(row => row.value).sort(), ["500", "630"]);
  assert.ok(result.review.filter(row => row.fieldId === "transformerCapacity" && row.reviewable).every(row => row.reasons.some(reason => /多个不同/u.test(reason))));
  assert.equal(result.review.find(row => row.fieldId === "transformerCount")?.reviewable, true);
  assert.equal(result.review.find(row => row.fieldId === "transformerActualKva")?.reviewable, false);
  assert.equal(result.review.find(row => row.fieldId === "transformerLoadPct")?.reviewable, false);
  assert.equal(result.review.find(row => row.value === "800")?.evidence, null);
});

test("detects inconsistent capacity, load and load rate, with tolerance based on cited precision", async () => {
  async function run(cited: string) {
    const text = `| 单台额定容量 | 630 | kVA |\n| 变压器实际负载 | 267 | kVA |\n| 变压器负载率 | ${cited} | % |`;
    const [capacity, load, pct] = text.split("\n");
    return extractAuditReportFields([chunk("p1", text)], async () => ({ facts: [
      fact("transformerCapacity", "630", "kVA", capacity!), fact("transformerActualKva", "267", "kVA", load!),
      fact("transformerLoadPct", cited, "%", pct!),
    ] }));
  }
  const matching = await run("42");
  assert.equal(matching.accepted.length, 3);
  const conflicting = await run("45.0");
  assert.equal(conflicting.accepted.length, 0);
  assert.ok(conflicting.review.every(row => row.reviewable && row.reasons.some(reason => /42\.38%/u.test(reason))));
  assert.deepEqual(checkAuditFieldConsistency(conflicting.review)[0]?.fieldIds, ["transformerCapacity", "transformerActualKva", "transformerLoadPct"]);
});

test("keeps numbers from nearby unrelated rows and negated text out of automatic acceptance", async () => {
  const source = "单台额定容量 630 kVA；变压器实际负载 267 kVA\n原变压器损耗是否计入基准购电量（是/否）：未计入";
  const result = await extractAuditReportFields([chunk("p1", source)], async () => ({ facts: [
    fact("transformerActualKva", "630", "kVA", "单台额定容量 630 kVA；变压器实际负载 267 kVA"),
    fact("transformerInBaseline", "是", "", "原变压器损耗是否计入基准购电量（是/否）：未计入"),
    fact("transformerInBaseline", "计入", "", "原变压器损耗是否计入基准购电量（是/否）：未计入"),
    fact("transformerInBaseline", "未计入", "", "原变压器损耗是否计入基准购电量（是/否）：未计入"),
  ] }));
  assert.deepEqual(result.accepted.map(row => [row.fieldId, row.value]), [["transformerInBaseline", "否"]]);
  assert.ok(result.review.find(row => row.value === "630")?.reasons.some(reason => /不同原文记录/u.test(reason)));
  assert.equal(result.review.find(row => row.value === "是")?.reviewable, false);
});

test("retries a truncated model batch in smaller sections and keeps malformed results visible", async () => {
  const sections = [chunk("p1", "本段没有目标字段"), chunk("p2", "本段也没有目标字段")];
  let modelCalls = 0;
  const partial = await extractAuditReportFields(sections, async (_instructions, payload) => {
    modelCalls++;
    const { sections } = payload as { sections: { id: string }[] };
    if (sections.length === 2) throw new EnergyModelOutputError("max_tokens");
    if (sections[0]?.id === "p1") return { invalid: true };
    return { facts: [] };
  });
  assert.equal(modelCalls, 3);
  assert.equal(partial.accepted.length, 0);
  assert.match(partial.notices.join(""), /结构化结果/u);
  await assert.rejects(extractAuditReportFields(sections, async () => ({ invalid: true })), /结构化结果/u);
});

test("retains verified and reviewable fields when a later provider request fails", async () => {
  const power = "单台额定容量 500 kVA\n院区在役变压器总台数 2 台";
  const sections = [chunk("p1", power), chunk("p2", "用水资料", "water"),
    { ...chunk("p3", "光伏项目资料", "solar"), heading: "光伏\u0000附录" }];
  const progress: Array<[number, number]> = [];
  const result = await extractAuditReportFields(sections, async (_, payload) => {
    const { topic } = payload as { topic: string };
    if (topic === "solar") throw new Error("upstream request failed: private-provider-detail");
    if (topic === "water") return { facts: [] };
    return { facts: [
      fact("transformerCapacity", "500", "kVA", "单台额定容量 500 kVA"),
      fact("transformerCount", "2", "台", "院区在役变压器总台数 2 台", { confidence: 0.6 }),
    ] };
  }, undefined, ({ processed, failed }) => { progress.push([processed, failed]); });
  assert.deepEqual(result.accepted.map(row => row.fieldId), ["transformerCapacity"]);
  assert.deepEqual(result.review.map(row => [row.fieldId, row.reviewable]), [["transformerCount", true]]);
  assert.deepEqual(progress, [[0, 0], [2, 0], [3, 1]]);
  assert.match(result.notices.join(""), /光伏 附录.*第 12 页.*模型请求失败/u);
  assert.doesNotMatch(result.notices.join(""), /private-provider-detail|\u0000/u);
});

test("returns trusted literals after a provider failure and fails if no result is verifiable", async () => {
  const reject = async () => { throw new Error("private-provider-detail"); };
  const literal = await extractAuditReportFields([chunk("p1", "项目名称：现场调研项目", "overview")], reject);
  assert.deepEqual(literal.accepted.map(row => [row.fieldId, row.value]), [["projectName", "现场调研项目"]]);
  assert.match(literal.notices.join(""), /模型请求失败/u);
  await assert.rejects(extractAuditReportFields([chunk("p1", "实测数据记录"), chunk("p2", "用水资料", "water")],
    async (_, payload) => (payload as { topic: string }).topic === "water" ? reject()
      : { facts: [fact("transformerCapacity", "500", "kVA", "非原文片段 500 kVA")] }),
  error => error instanceof Error && /模型请求失败/u.test(error.message) && !error.message.includes("private-provider-detail"));
});

test("propagates actual cancellation instead of completing with partial or literal results", async () => {
  const controller = new AbortController();
  const cancelled = new Error("test cancellation");
  await assert.rejects(extractAuditReportFields([chunk("p1", "项目名称：现场调研项目", "overview")], async () => {
    controller.abort(cancelled);
    throw new Error("upstream closed while cancelling");
  }, controller.signal), error => error === cancelled);
});
