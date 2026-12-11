import assert from "node:assert/strict";
import { test } from "node:test";
import { isOfficeSurveySearchRequest, searchOfficeSurvey } from "./office-survey-search.js";

const signal = new AbortController().signal;
const address = "河南省辉县市太行大道36号";
const identity = "辉县市政务服务中心办公楼";
const title = "辉县市政务服务中心办公楼采购公告";
const locationLine = `${identity}的项目地址为${address}。总建筑面积为1.25万平方米。`;
const climateLine = "建筑热工设计气候分区中，辉县市属于寒冷地区。";

test("recognizes explicit requests to look up survey values and respects negation", () => {
  assert.equal(isOfficeSurveySearchRequest("请联网查询项目地点和区域并补齐"), true);
  assert.equal(isOfficeSurveySearchRequest("联网查项目地址"), true);
  assert.equal(isOfficeSurveySearchRequest("请从官网找这个办公楼的项目地址"), true);
  assert.equal(isOfficeSurveySearchRequest("项目位于辉县市，直接生成报告"), false);
  assert.equal(isOfficeSurveySearchRequest("不要联网查询，按现有调研资料生成报告"), false);
});

test("fills only source-quoted public project values and never submits the request or measured data to search", async () => {
  const links = [
    { title, url: "https://www.huixian.gov.cn/purchase", snippet: locationLine },
    { title: "建筑热工设计适用分区", url: "https://www.henan.gov.cn/climate", snippet: climateLine },
    { title: "伪造的政务公告", url: "https://gov.cn.example.test/copy", snippet: locationLine + "建筑栋数是6栋。" },
  ];
  const queries: string[] = [];
  const result = await searchOfficeSurvey({
    values: { projectName: identity, buildingCount: "2", waterM3: "71656" },
    question: "请联网查项目地址、建筑面积、栋数和气候区域。无需复制私人备注 QX-65078。",
    location: "河南省辉县市",
    signal,
    search: async (query, options) => {
      queries.push(query);
      assert.deepEqual(options.allowedDomains, ["gov.cn", "edu.cn"]);
      assert(options.signal);
      return links;
    },
    ask: async (_, payload) => {
      const body = payload as { evidence: { source: number; url: string }[]; fields: [string][] };
      assert.equal(body.evidence.length, 2);
      assert(!body.fields.some(([field]) => ["buildingCount", "waterM3"].includes(field)));
      return { facts: [
        { field: "projectAddress", value: address, source: 1, quote: `${identity}的项目地址为${address}。` },
        { field: "buildingArea", value: "1.25", unit: "万平方米", source: 1, quote: "总建筑面积为1.25万平方米。" },
        { field: "climate", value: "寒冷地区", source: 2, quote: climateLine },
        { field: "buildingCount", value: "6", source: 3, quote: "建筑栋数是6栋。" },
        { field: "waterM3", value: "71656", source: 1, quote: "虚构的实测数据。" },
      ] };
    },
  });
  assert(queries.length > 0);
  assert(queries.every(query => !/QX-65078|71656|私人备注/u.test(query)));
  assert.deepEqual(result.values, { projectAddress: address, buildingArea: "12500", climate: "寒冷地区" });
  assert.equal(result.sources[0]?.url, links[0]?.url);
  assert.equal(result.sources[0]?.value, address);
});

test("rejects fabricated quotes, mismatched geography, planning figures and conflicting official values", async () => {
  const different = "河南省辉县市文化路39号";
  const addressQuote = `${identity}的项目地址为${address}。`;
  const otherQuote = `${identity}的项目地址为${different}。`;
  const planningQuote = `${identity}拟新建办公楼，规划总建筑面积为12000平方米。`;
  const knownQuote = "建筑热工设计气候分区中，驻马店市属于夏热冬冷地区。";
  const result = await searchOfficeSurvey({
    values: { projectName: identity },
    location: "河南省辉县市",
    question: "联网搜索补齐项目地点、建筑面积和气候区域",
    signal,
    search: async () => [
      { title, url: "https://www.huixian.gov.cn/first", snippet: addressQuote },
      { title, url: "https://www.huixian.gov.cn/second", snippet: otherQuote + planningQuote },
      { title: "建筑热工设计分区", url: "https://www.henan.gov.cn/region", snippet: knownQuote },
    ],
    ask: async () => ({ facts: [
      { field: "projectAddress", value: address, source: 1, quote: addressQuote },
      { field: "projectAddress", value: different, source: 2, quote: otherQuote },
      { field: "buildingArea", value: "12000平方米", source: 2, quote: planningQuote },
      { field: "climate", value: "夏热冬冷地区", source: 3, quote: knownQuote },
      { field: "climate", value: "寒冷地区", source: 3, quote: "辉县市属于寒冷地区。" },
    ] }),
  });
  assert.deepEqual(result.values, {});
  assert.deepEqual(result.sources, []);
});

test("binds the provincial power factor to the data year and the same province as the value", async () => {
  const sample = "河南为0.55kgCO₂/kWh，山东为0.62kgCO₂/kWh。";
  const inputs = {
    values: { baselineYear: "2025" },
    location: "河南省辉县市",
    question: "联网查电力碳排放因子",
    signal,
  };
  async function run(title: string, value: string) {
    return searchOfficeSurvey({
      ...inputs,
      search: async () => [{ title, url: "https://www.mee.gov.cn/factors", snippet: sample }],
      ask: async () => ({ facts: [{ field: "electricityCarbonFactor", value, source: 1, quote: sample }] }),
    });
  }
  assert.deepEqual((await run("2025年发布的2023年省级电力平均二氧化碳排放因子", "0.55")).values, {});
  assert.deepEqual((await run("2025年省级电力平均二氧化碳排放因子", "0.62")).values, {});
  assert.deepEqual((await run("2025年省级电力平均二氧化碳排放因子", "0.55")).values, { electricityCarbonFactor: "0.55" });
});

test("handles unavailable search and keeps an unidentifiable site out of provider requests", async () => {
  const base = {
    question: "联网查询项目地址",
    signal,
    ask: async () => assert.fail("Should not invoke the text model"),
  };
  const missing = await searchOfficeSurvey({
    ...base,
    values: {},
    search: async () => assert.fail("Missing project identity should not reach a search provider"),
  });
  assert.match(missing.reply, /请先填写/u);
  const unavailable = await searchOfficeSurvey({
    ...base,
    values: { projectName: identity },
    search: async () => { throw new Error("mock network unavailable"); },
  });
  assert.match(unavailable.reply, /联网查询暂时无法完成/u);
  assert.deepEqual(unavailable.values, {});
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(searchOfficeSurvey({ ...base, values: {}, signal: stop.signal }), { name: "AbortError" });
});
