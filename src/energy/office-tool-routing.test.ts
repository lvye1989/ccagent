import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { officeToolExamples } from "./office-tool-eval.js";
import { officeChatMode } from "./office-chat-intent.js";
import { EnergyWorkbench } from "./workbench.js";
import {
  applyOfficeToolParameters, chooseOfficeToolFromClarification, classifyOfficeToolRequest, needsOfficeToolClassification,
  officeToolPreparationQuestion, routeOfficeToolFollowup, routeOfficeToolRequest, withOfficeRoutingFallback,
} from "./office-tool-routing.js";

test("office tool evaluation separates route selection, exact draft values and false starts", t => {
  // Captured on the same corpus with the original six guards in 5fe97a3.
  // The old handler routed both questions and unrelated chat to normal chat.
  const baseline = { correct: 68, singleTool: 36, falseStarts: 6, exactParameters: 0 };
  const samples = new Set<string>();
  const misses = [];
  const parameterErrors = [];
  let singleTool = 0;
  let singleToolTotal = 0;
  let falseStarts = 0;
  let expectedClarifications = 0;
  let clarifications = 0;
  let parameterCases = 0;
  for (const [expected, message, parameters] of officeToolExamples) {
    assert(!samples.has(message), message);
    samples.add(message);
    const route = routeOfficeToolRequest(message);
    const result = route.kind === "open" ? route.tool : route.kind;
    if (expected !== result) misses.push({ message, expected, result });
    if (expected === "query" || expected === "none" || expected === "clarify") {
      if (route.kind === "open" || route.kind === "multiple") falseStarts++;
    } else if (expected !== "multiple") {
      singleToolTotal++;
      if (result === expected) singleTool++;
    }
    if (expected === "clarify") {
      expectedClarifications++;
      if (route.kind === "clarify" && route.question.trim()) clarifications++;
    }
    if (parameters) {
      parameterCases++;
      if (route.kind !== "open" || result !== expected || !isDeepStrictEqual(route.parameters, parameters)) {
        parameterErrors.push({ message, parameters, route });
      }
    }
  }
  const total = samples.size;
  const correct = total - misses.length;
  t.diagnostic(JSON.stringify({ dataset: "authored-office-v1", baseline,
    measured: { total, correct, singleTool, singleToolTotal, falseStarts, clarifications, expectedClarifications,
      parameterCases, exactParameters: parameterCases - parameterErrors.length }, misses }));
  assert(total >= 100 && parameterCases >= 10);
  assert(correct / total >= 0.95);
  assert(singleTool / singleToolTotal >= 0.95);
  assert.equal(falseStarts, 0);
  assert.equal(clarifications, expectedClarifications);
  assert.deepEqual(parameterErrors, []);
});

test("a model tool call cannot override an explicit read-only request or choose a different card", () => {
  for (const message of [
    "打开光伏测算工具，先不要执行", "别计算雨水回收，帮我查看结果", "算算水嘴投资用的公式是什么？",
    "为什么要修改照明改造的参数？", "使用能源监测平台工具，能否先给我讲讲原理？",
  ]) {
    const route = routeOfficeToolRequest(message);
    assert.equal(route.kind, "query", message);
    assert.equal(officeChatMode(message), "query");
    assert.match(officeToolPreparationQuestion(route, "solar-pv")!, /只读/u);
  }
  const solo = routeOfficeToolRequest("打开屋顶光伏测算工具");
  assert.equal(officeToolPreparationQuestion(solo, "solar-pv"), undefined);
  assert.ok(officeToolPreparationQuestion(solo, "rainwater"));
  const both = routeOfficeToolRequest("请分别准备节水改造和雨水回收测算，再比较两者");
  assert.equal(both.kind, "multiple");
  assert.equal(officeToolPreparationQuestion(both, "water-saving"), undefined);
  assert.equal(officeToolPreparationQuestion(both, "rainwater"), undefined);
  assert.ok(officeToolPreparationQuestion(both, "solar-pv"));
  for (const message of ["打开光伏投资报告", "把光伏测算写进方案", "查询会议记录", "照明历史数据"]) {
    const route = routeOfficeToolRequest(message);
    assert.equal(route.kind, "none");
    assert.ok(officeToolPreparationQuestion(route, "solar-pv"));
    assert.ok(officeToolPreparationQuestion(route, "lighting-optimization"));
  }
  assert.ok(officeToolPreparationQuestion(undefined, "rainwater"));
  assert.ok(officeToolPreparationQuestion(routeOfficeToolRequest("雨水回收"), "water-saving"));
});

test("web fixture requests including delegated preparation and reopening are still authorized", () => {
  const requests = [
    ["water-saving", "调用节水改造投资比选工具，采用辉县默认值。"],
    ["water-saving", "换成节水改造参数卡"],
    ["water-saving", "ENERGY_DELEGATE_WATER_PREPARE 请委派子智能体打开节水卡片"],
    ["water-saving", "我想比较一下冲厕、检漏和水嘴改造"],
    ["rainwater", "请调用节水改造工具，先做雨水回用测算。"],
    ["rainwater", "ENERGY_STANDALONE_RAIN_implicit_PREPARE 雨水回收"],
    ["rainwater", "ENERGY_STANDALONE_RAIN_explicit_PREPARE 雨水回收"],
    ["rainwater", "ENERGY_DELEGATE_RAIN_PREPARE 请委派子智能体打开雨水回用卡片"],
    ["rainwater", "请帮我重新打开雨水回用测算卡"],
    ["rainwater", "请重新打开雨水回用参数卡"],
    ["rainwater", "现在继续雨水回用测算"],
    ["rainwater", "再开一张雨水回用参数卡"],
    ["lighting-optimization", "ENERGY_LIGHTING_prepare 请打开照明系统优化参数卡"],
    ["monitoring-platform", "ENERGY_MONITORING_prepare 请打开能源监测平台系统参数卡"],
    ["solar-pv", "我想估一下分布式光伏的装机和投资，帮我打开测算。"],
    ["solar-pv", "请在这个合同能源项目里测算屋顶、地面和建筑墙面光伏的分项投资。"],
    ["transformer-efficiency", "请帮我打开这个项目的变压器能效提升测算，分别看审计值和复算值。"],
  ] as const;
  for (const [tool, message] of requests) {
    assert.equal(officeToolPreparationQuestion(routeOfficeToolRequest(message), tool), undefined, message);
  }
});

test("direct requests to populate a named card authorize draft preparation while parameter questions stay read-only", async () => {
  const request = "请根据现有数据填充照明系统优化工具中的参数";
  const route = await classifyOfficeToolRequest(request, async () => assert.fail("Explicit tool preparation needs no model classification"));
  assert.deepEqual(route, { kind: "open", tool: "lighting-optimization", parameters: {} });
  assert.equal(officeToolPreparationQuestion(route, "lighting-optimization"), undefined);
  assert.ok(officeToolPreparationQuestion(route, "rainwater"));
  assert.equal(routeOfficeToolRequest("我要进行照明测算需要什么参数").kind, "query");
  assert.equal(routeOfficeToolRequest("把现有照明参数填入项目报告").kind, "none");
});

test("explicit follow-ups inherit only the last matching direction and only current rainfall location", () => {
  assert.equal(routeOfficeToolRequest("光伏有几种计算公式").kind, "query");
  assert.deepEqual(routeOfficeToolFollowup("请弹出应用参数输入卡片", "光伏有几种计算公式"),
    { kind: "open", tool: "solar-pv", parameters: {} });
  assert.deepEqual(routeOfficeToolFollowup("请弹出参数卡片", "帮我计算光伏的投资"),
    { kind: "open", tool: "solar-pv", parameters: {} });
  assert.deepEqual(routeOfficeToolFollowup("请根据西安的相关降水进行估算", "雨水复用怎么计算"),
    { kind: "open", tool: "rainwater", parameters: { city: "西安" } });
  for (const [message, previous] of [
    ["请根据西安的相关降水进行估算", "我要测算光伏"],
    ["西安的相关降水是怎么算的？", "雨水复用怎么计算"],
    ["请弹出参数卡片", "比较光伏和照明的公式"],
    ["请弹出参数卡片", "把光伏数据写入报告"],
    ["请弹出参数卡片", "不要测算光伏"],
    ["请弹出参数卡片", undefined],
  ]) assert.equal(routeOfficeToolFollowup(message!, previous), undefined, message);
});

test("only explicit values populate a fresh matching card and conflicts require clarification", () => {
  const route = routeOfficeToolRequest("测算屋顶光伏，年用电量 120000 kWh，自用率 75%");
  const card = { status: "choose", inputs: { solarPanelWp: "550" }, sources: { solarPanelWp: "项目" } };
  const unchanged = structuredClone(card);
  assert.deepEqual(applyOfficeToolParameters(card, route, "rainwater"), unchanged);
  const reviewed = { ...card, status: "review" };
  assert.deepEqual(applyOfficeToolParameters(reviewed, route, "solar-pv"), { ...unchanged, status: "review" });
  const prepared = applyOfficeToolParameters(card, route, "solar-pv");
  assert.deepEqual(prepared.inputs, { solarPanelWp: "550", solarMountType: "屋顶", solarAnnualElectricityKwh: "120000", solarSelfUsePct: "75" });
  assert.deepEqual(prepared.sources, { solarPanelWp: "项目", solarMountType: "本次对话 · 请核对",
    solarAnnualElectricityKwh: "本次对话 · 请核对", solarSelfUsePct: "本次对话 · 请核对" });
  const rain = applyOfficeToolParameters({ status: "choose", inputs: { mode: "sample", city: "辉县市" }, sources: { city: "示例" } },
    routeOfficeToolRequest("测算雨水回用，屋面投影面积 3600 ㎡"), "rainwater");
  assert.deepEqual(rain.inputs, { mode: "simulated", roofProjectedM2: 3600 });
  assert.deepEqual(rain.sources, { roofProjectedM2: "本次对话 · 请核对" });
  for (const message of ["测算光伏，自用率80%，自用率60%", "打开变压器测算卡，改造数量1.5台", "计算照明改造，年运行时间9000小时"]) {
    assert.equal(routeOfficeToolRequest(message).kind, "clarify", message);
  }
});

test("semantic classification is isolated from the agent, bounded by the catalogue and checked before opening a card", async () => {
  const paraphrase = "给管井的低损耗配变替换估一笔电账，额定容量800 kVA。";
  const open = { intent: "open", confidence: "high", tools: ["transformer-efficiency"] };
  assert.equal(needsOfficeToolClassification(paraphrase), true);
  assert.deepEqual(await classifyOfficeToolRequest(paraphrase, async (_, payload) => {
    assert.deepEqual(Object.keys(payload).sort(), ["request", "tools"]);
    return open;
  }), { kind: "open", tool: "transformer-efficiency", parameters: { transformerCapacity: "800" } });
  const failed = [
    { ...open, confidence: "low" }, { ...open, tools: ["solar-pv"] },
    { ...open, tools: ["unknown"] }, { ...open, parameters: { transformerCapacity: "999" } },
  ];
  for (const decision of failed) {
    const route = await classifyOfficeToolRequest(paraphrase, async () => decision);
    assert.equal(route.kind, "clarify");
    assert.ok(officeToolPreparationQuestion(route, "transformer-efficiency"));
  }
  const confirmed = chooseOfficeToolFromClarification("transformer-efficiency", paraphrase);
  assert.equal(officeToolPreparationQuestion(confirmed, "transformer-efficiency"), undefined);
  assert.ok(officeToolPreparationQuestion(confirmed, "monitoring-platform"));
  const invalid = await classifyOfficeToolRequest("按130%自用率试算屋面铺发电板。",
    async () => ({ ...open, tools: ["solar-pv"] }));
  assert.equal(invalid.kind, "clarify");
  if (invalid.kind === "clarify") assert.equal(invalid.reason, "parameters");
  const unavailable = await classifyOfficeToolRequest(paraphrase, async () => { throw new TypeError("service unavailable"); });
  assert.equal(unavailable.kind, "clarify");
  const abort = AbortSignal.abort(new Error("取消测算"));
  await assert.rejects(classifyOfficeToolRequest(paraphrase, async () => open, abort), /取消测算/u);
  for (const readOnly of ["只查阅上次配变更新的收益结果。", "请解释电表远传平台如何计费。"]) {
    const query = await classifyOfficeToolRequest(readOnly, async () => { assert.fail("只读请求无需模型分类"); });
    assert.equal(query.kind, "query");
  }
  const card = await classifyOfficeToolRequest("打开照明优化工具", async () => { assert.fail("显式入口无需模型分类"); });
  assert.deepEqual(card, { kind: "open", tool: "lighting-optimization", parameters: {} });
});

test("an enabled routing backup retries transient failure without overriding denial or cancellation", async () => {
  const signal = new AbortController().signal;
  const failure = (status: number) => async () => { throw Object.assign(new Error("provider response"), { status }); };
  const expected = { intent: "open", confidence: "high", tools: ["rainwater"] };
  let fallbacks = 0;
  const backup = async () => { fallbacks++; return expected; };
  assert.deepEqual(await withOfficeRoutingFallback(failure(429), backup, signal)!("", {}), expected);
  await assert.rejects(withOfficeRoutingFallback(failure(403), backup, signal)!("", {}), { status: 403 });
  const cancelled = AbortSignal.abort(new Error("cancelled"));
  await assert.rejects(withOfficeRoutingFallback(failure(503), backup, cancelled)!("", {}), /cancelled/u);
  assert.equal(fallbacks, 1);
});

test("chat and agent starts prepare persisted drafts without confirming or overwriting a task on ambiguity", async t => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-office-routing-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const workbench = new EnergyWorkbench(home, home, home);
  const context = { signal: new AbortController().signal, assertCurrent: async () => {} };
  const started = await workbench.mutate("chat", {
    revision: 0, message: "测算屋顶光伏，年用电量 120000 kWh，自用率 75%",
  }, context);
  assert.equal(started.solarPv?.status, "choose");
  assert.equal(started.solarPv.inputs.solarAnnualElectricityKwh, "120000");
  assert.equal(started.solarPv.inputs.solarSelfUsePct, "75");
  assert.equal(started.solarPv.sources.solarSelfUsePct, "本次对话 · 请核对");
  assert.equal(started.solarPv.result, undefined);
  assert.equal(started.state.values.solarSelfUsePct, undefined);
  const revision = started.state.revision;
  for (const message of ["打开光伏和照明测算卡", "请分别测算光伏和照明", "测算光伏，自用率120%"]) {
    await assert.rejects(workbench.mutate("chat", { revision, message }, context), { code: "ENERGY_TOOL_CLARIFICATION" });
  }
  const persisted = await workbench.view();
  assert.equal(persisted.state.revision, revision);
  assert.equal(persisted.solarPv?.id, started.solarPv.id);
  assert.equal(persisted.solarPv?.inputs.solarSelfUsePct, "75");
  const officeToolRoute = routeOfficeToolRequest("打开监测平台测算，已有电表30块，接入水表5只");
  const agent = await workbench.mutate("monitoring-platform", { revision, op: "start" }, { ...context, officeToolRoute });
  assert.equal(agent.monitoringPlatform?.status, "choose");
  assert.equal(agent.monitoringPlatform.inputs.existingMeters.electric, 30);
  assert.equal(agent.monitoringPlatform.inputs.connectedMeters.water, 5);
  assert.equal(agent.monitoringPlatform.sources.existingMeters, "本次对话 · 请核对");
  assert.equal(agent.monitoringPlatform.sources["existingMeters.electric"], "本次对话 · 请核对");
  assert.equal(agent.monitoringPlatform.sources["connectedMeters.water"], "本次对话 · 请核对");
  assert.equal(agent.monitoringPlatform.result, undefined);
  assert.equal(agent.solarPv?.id, started.solarPv.id);
  const paraphrase = "园区的配变要换，先做损耗电量试算。";
  const classified = await classifyOfficeToolRequest(paraphrase,
    async () => ({ intent: "open", confidence: "high", tools: ["transformer-efficiency"] }));
  const fromChat = await workbench.mutate("chat", { revision: agent.state.revision, message: paraphrase }, { ...context, officeToolRoute: classified });
  assert.equal(fromChat.transformerEfficiency?.status, "choose");
  assert.equal(fromChat.transformerEfficiency?.result, undefined);
});
