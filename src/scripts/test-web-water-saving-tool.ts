import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { readEnergyWordBody, WORD_NS, wordParagraphText } from "../energy/sourceDocuments.js";
import type { EnergySnapshot } from "../energy/types.js";
import { accountHome } from "../platform/account.js";
import type { EnergyWorkbenchCard as WorkbenchCard } from "../session/storage.js";
import type { EnergySurveyReviewWorkflow } from "../tools/energySurveyReviewTool.js";
import { startAccountFixture } from "./helpers/accountFixture.js";

const root = path.resolve(import.meta.dirname, "../..");
const tempBase = await realpath(os.tmpdir());
const temp = await mkdtemp(path.join(tempBase, "ccagent-water-saving-tool-"));
const workspace = path.join(temp, "workspace");
const platformBase = path.join(temp, "home");
const desktopToken = "c".repeat(64);
const toolName = "WaterSavingRetrofit";
const rainwaterToolName = "RainwaterReuse";
const lightingToolName = "LightingOptimization";
const monitoringToolName = "MonitoringPlatform";
const solarToolName = "DistributedPhotovoltaic";
const transformerToolName = "TransformerEfficiency";
const energyToolNames = [toolName, rainwaterToolName];
const workbenchToolNames = [...energyToolNames, lightingToolName, monitoringToolName, solarToolName, transformerToolName];
const lightingComplete = (phase: string) => `ENERGY_LIGHTING_${phase}_COMPLETE`;
const monitoringComplete = (phase: string) => `ENERGY_MONITORING_${phase}_COMPLETE`;
const solarProjectName = "分布式光伏联动回归测试项目";
const solarTurns = {
  standalone: "我想估一下分布式光伏的装机和投资，帮我打开测算。",
  named: `请给${solarProjectName}打开光伏参数卡。`,
  prepare: "请在这个合同能源项目里测算屋顶、地面和建筑墙面光伏的分项投资。",
  pending: "请读取刚才光伏测算的确认状态。",
  result: "请读取已确认的光伏投资和年发电量。",
  foreign: "帮我读取另一项合同能源任务的光伏结果。",
  restored: "继续读取上次确认的分布式光伏测算结果。",
  formula: "光伏有几种计算公式",
  afterFormula: "请弹出应用参数输入卡片",
  investment: "帮我计算光伏的投资",
  afterInvestment: "请弹出参数卡片",
} as const;
type SolarTurn = keyof typeof solarTurns;
const solarComplete = (turn: SolarTurn) => `ENERGY_SOLAR_PV_${turn}_COMPLETE`;
const transformerTurns = {
  direct: "我已核对好这组变压器参数，请直接算改造前后损耗和节电量。",
  directInProject: "请直接计算本项目的变压器节电量。",
  prepare: "请帮我打开这个项目的变压器能效提升测算，分别看审计值和复算值。",
  pending: "请读取这次变压器能效提升测算的确认状态。",
  result: "请读取已确认的变压器节电、折标煤和减碳结果。",
  foreign: "请读取另一项合同能源任务的变压器节电测算结果。",
  restored: "请再读取此前确认的变压器能效提升测算结果。",
} as const;
type TransformerTurn = keyof typeof transformerTurns;
const transformerComplete = (turn: TransformerTurn) => `ENERGY_TRANSFORMER_EFFICIENCY_${turn}_COMPLETE`;
const transformerInputs = {
  transformerRetrofitCount: "2", transformerCapacity: "100", transformerActualKva: "75", transformerHours: "4000",
  transformerOldIdleW: "200", transformerNewIdleW: "100", transformerOldLoadW: "1200", transformerNewLoadW: "800",
  transformerRefLoadPct: "50", transformerInBaseline: "是", transformerAuditSavingKwh: "850", transformerAuditElectricityPrice: "0.6",
  electricityCoalFactor: "0.1", electricityCarbonFactor: "0.5", electricityPrice: "0.5", transformerInvestment: "54321.25",
};
const prepareComplete = "WATER_SAVING_REVIEW_PREPARED";
const rainwaterPrepareComplete = "RAINWATER_REVIEW_PREPARED";
const readComplete = "WATER_SAVING_RESULT_READ";
const generalComplete = "ENERGY_GENERAL_AGENT_ANSWER";
const generalEvidence = "ENERGY_WORKSPACE_NOTE_FOUND";
const energyPrepareComplete = "ENERGY_BOTH_TOOLS_PREPARED";
const energyReadComplete = "ENERGY_BOTH_RESULTS_READ";
const pendingWaterQuestion = "节水改造算出结果了吗？";
const pendingWaterComplete = "ENERGY_PENDING_WATER_READ";
const naturalCardTurns = {
  standaloneRetry: { text: "请帮我重新打开雨水回用测算卡", name: rainwaterToolName },
  reopenRain: { text: "请重新打开雨水回用参数卡", name: rainwaterToolName },
  switchWater: { text: "换成节水改造参数卡", name: toolName },
  switchRain: { text: "现在继续雨水回用测算", name: rainwaterToolName },
  restartRain: { text: "再开一张雨水回用参数卡", name: rainwaterToolName },
};
type NaturalCardTurn = keyof typeof naturalCardTurns;
const naturalCardToolId = (turn: NaturalCardTurn) => `natural-energy-card-${turn}`;
const naturalCardComplete = (turn: NaturalCardTurn) => `ENERGY_NATURAL_CARD_${turn}_COMPLETE`;
const childPrepareComplete = (tool: string) => `ENERGY_CHILD_${tool}_PREPARED`;
const delegatedPrepareComplete = (tool: string) => `ENERGY_PARENT_RECEIVED_${tool}_RESULT`;
const boundProjectName = "工作台回归测试办公楼";
const standaloneRainProjectName = "独立对话关联雨水测试项目";
const reportProjectAddress = "报告工具回归测试路十二号";
const contextComplete = "ENERGY_SCOPED_CONTEXT_READ";
const restrictedContextComplete = "ENERGY_RESTRICTED_CONTEXT_REJECTED";
const rejectedComplete = "ENERGY_WRONG_TASK_REJECTED";
const rejectedPrepareComplete = "ENERGY_WRONG_TASK_PREPARE_REJECTED";
const rainfallComplete = "ENERGY_DATABASE_RAINFALL_READ";
const precipitationMarker = "ENERGY_TEST_RAINFALL_ACQUISITION";
const mirrorEarthKey = "fixture-mirror-earth-precipitation-key";
const precipitationScenarios = {
  primary: { city: "佛山市", id: "Q94242", latitude: 23.02944, longitude: 113.12278, dailyRainfall: 1.25 },
  fallback: { city: "肇庆市", id: "Q100200", latitude: 23.0469, longitude: 112.4651, dailyRainfall: 2.5 },
};
const attachmentComplete = "ENERGY_DATABASE_ATTACHMENT_READ";
const reportToolName = "EnergyReportCompose";
const reportTurns = {
  inspect: { marker: "ENERGY_REPORT_INSPECT_COMPLETE", status: "inspected" },
  set_fields: { marker: "ENERGY_REPORT_UPDATE_COMPLETE", status: "updated" },
  set_pending: { marker: "ENERGY_REPORT_PENDING_COMPLETE", status: "updated" },
  compose: { marker: "ENERGY_REPORT_COMPOSE_COMPLETE", status: "completed" },
  anchors: { marker: "ENERGY_REPORT_ANCHORS_COMPLETE", status: "anchors" },
  wrong_task: { marker: "ENERGY_REPORT_WRONG_TASK_REJECTED" },
} as const;
const surveyReviewTool = "EnergySurveyReview";
const surveyReviewTurns = {
  inspect_missing: { operation: "inspect", marker: "ENERGY_REVIEW_MISSING", status: "needs-data" },
  verify: { operation: "request_review", marker: "ENERGY_REVIEW_VERIFIED", status: "verified" },
  cancel: { operation: "request_review", marker: "ENERGY_REVIEW_CANCELLED", status: "cancelled" },
  stale: { operation: "request_review", marker: "ENERGY_REVIEW_STALE_REJECTED" },
  inspect_stale: { operation: "inspect", marker: "ENERGY_REVIEW_STILL_STALE", status: "stale" },
} as const;
type ToolReceipt = { status: string; taskId: string; operationId?: string; pendingOperationId?: string;
  result?: { investment: number } | NonNullable<EnergySnapshot["monitoringPlatform"]>["result"] };
type SolarReceipt = Omit<ToolReceipt, "result"> & { result?: NonNullable<EnergySnapshot["solarPv"]>["result"] };
type TransformerResult = NonNullable<NonNullable<EnergySnapshot["transformerEfficiency"]>["result"]>;
type TransformerReceipt = Omit<ToolReceipt, "result"> & { result?: TransformerResult };
type ReportToolReceipt = {
  status: string;
  fields?: { id: string; value: string }[];
  updated?: number;
  skippedFieldIds?: string[];
  facts?: { id: string; value: string | number | null; status: string }[];
  taskId?: string;
  reportId?: string;
  projectDocumentId?: string;
  downloadUrl?: string;
};
type ModelMessage = { role: string; content: string; tool_call_id?: string };
type SessionState = { busy: boolean; messages: unknown; energyWorkbenchCards?: WorkbenchCard[]; recentNotices?: { message?: string }[]; pending?: {
  id: string; kind: string; request: { energySurveyCompletion?: import("../energy/office-survey-completion.js").CompletionCard; energySurveyReview?: EnergySurveyReviewWorkflow; questions?: { question: string; options: { label: string }[] }[] };
} };
let server: ChildProcess | undefined;
let origin = "";
let logs = "";
let handoff: ToolReceipt | undefined;
let readResult: { status: string; taskId: string; result?: { investment: number } } | undefined;
let energyTaskId: string;
let foreignTaskId: string;
let standaloneRainTaskId: string;
let contextualSolarTaskId: string;
const energyReceipts = new Map<string, ToolReceipt>();
const solarReceipts = new Map<SolarTurn, SolarReceipt>();
const transformerReceipts = new Map<TransformerTurn, TransformerReceipt>();
let directTransformerResult: TransformerResult | undefined;
const reportReceipts = new Map<string, ReportToolReceipt>();
const surveyReviewReceipts = new Map<string, EnergySurveyReviewWorkflow | { status: "cancelled" }>();
const precipitationTurns = new Set<string>();
let mockError: unknown;

async function preloadRainfallFixture() {
  const preload = path.join(temp, "rainfall-fetch.mjs");
  const log = path.join(temp, "rainfall-fetch.log");
  await writeFile(log, "");
  await writeFile(preload, `
    import assert from "node:assert/strict";
    import { appendFileSync } from "node:fs";
    const realFetch = globalThis.fetch;
    const log = ${JSON.stringify(log)};
    const scenarios = ${JSON.stringify(precipitationScenarios)};
    const mockClaim = value => [{ mainsnak: { datavalue: { value } } }];
    const days = (from, to) => {
      const dates = [];
      for (let date = Date.parse(from); date <= Date.parse(to); date += 86400000) {
        dates.push(new Date(date).toISOString().slice(0, 10));
      }
      return dates;
    };
    globalThis.fetch = async (resource, options) => {
      const url = new URL(resource instanceof Request ? resource.url : resource);
      if (url.hostname === "www.wikidata.org") {
        const action = url.searchParams.get("action");
        appendFileSync(log, url.href + "\\n");
        if (action === "wbsearchentities") {
          const place = Object.values(scenarios).find(item => item.city === url.searchParams.get("search"));
          assert.ok(place);
          return Response.json({ search: [{ id: place.id, label: place.city, description: "广东省地级市" }] });
        }
        assert.equal(action, "wbgetentities");
        const place = Object.values(scenarios).find(item => item.id === url.searchParams.get("ids"));
        assert.ok(place);
        return Response.json({ entities: { [place.id]: { claims: {
          P17: mockClaim({ id: "Q148" }),
          P625: mockClaim({ latitude: place.latitude, longitude: place.longitude, globe: "http://www.wikidata.org/entity/Q2" }),
        } } } });
      }
      if (url.hostname === "power.larc.nasa.gov") {
        appendFileSync(log, url.href + "\\n");
        const place = Object.values(scenarios).find(item => item.longitude.toFixed(5) === url.searchParams.get("longitude"));
        assert.ok(place);
        assert.equal(url.searchParams.get("latitude"), place.latitude.toFixed(5));
        assert.equal(url.searchParams.get("parameters"), "PRECTOTCORR");
        if (place === scenarios.fallback) return Response.json({ error: "unavailable" }, { status: 503 });
        const from = Number(url.searchParams.get("start").slice(0, 4));
        const to = Number(url.searchParams.get("end").slice(0, 4));
        assert.equal(to - from, 9);
        const observations = Object.fromEntries(days(from + "-01-01", to + "-12-31")
          .map(date => [date.replaceAll("-", ""), place.dailyRainfall]));
        return Response.json({
          header: { time_standard: "LST" }, parameters: { PRECTOTCORR: { units: "mm/day" } },
          properties: { parameter: { PRECTOTCORR: observations } },
        });
      }
      if (url.hostname === "api.mirror-earth.com") {
        const hasExpectedKey = url.searchParams.get("apikey") === process.env.MIRROR_EARTH_API_KEY;
        url.searchParams.delete("apikey");
        appendFileSync(log, url.href + "\\n");
        assert(hasExpectedKey, "The archive request carries the configured fixture key");
        assert.equal(options?.method ?? "GET", "GET");
        assert.equal(url.pathname, "/v1/archive");
        const place = scenarios.fallback;
        assert.equal(Number(url.searchParams.get("latitude")), place.latitude);
        assert.equal(Number(url.searchParams.get("longitude")), place.longitude);
        assert.equal(url.searchParams.get("models"), "era5");
        assert.equal(url.searchParams.get("daily"), "precipitation_sum");
        assert.equal(url.searchParams.get("precipitation_unit"), "mm");
        assert.equal(url.searchParams.get("timezone"), "Asia/Shanghai");
        const start = url.searchParams.get("start_date");
        const end = url.searchParams.get("end_date");
        assert.match(start, /^\\d{4}-01-01$/u);
        assert.equal(end, start.slice(0, 4) + "-12-31");
        const time = days(start, end);
        return Response.json({ latitude: 23, longitude: 112.5, timezone: "Asia/Shanghai", utc_offset_seconds: 28800,
          daily_units: { precipitation_sum: "mm" }, daily: { time, precipitation_sum: time.map(() => place.dailyRainfall) } });
      }
      return realFetch(resource, options);
    };
  `);
  return { url: pathToFileURL(preload).href, requests: async () => (await readFile(log, "utf8")).split("\n").filter(Boolean) };
}

function sendModelDelta(res: import("node:http").ServerResponse, delta: object, invoking = false) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
  res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: invoking ? "tool_calls" : "stop" }], usage: { prompt_tokens: 20, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`);
}

const model = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      messages: ModelMessage[];
      tools?: Array<{ function?: { name: string } }>;
    };
    const latestUserText = JSON.stringify(body.messages.filter(message => message.role === "user").at(-1)?.content || "");
    const availableTools = new Set(body.tools?.map(item => item.function?.name));
    if (!availableTools.size && latestUserText.includes("Conversation to summarize:")) {
      sendModelDelta(res, { content: "已复核调研资料和各项测算，继续核对当前任务。" });
      return;
    }
    if (!availableTools.size && latestUserText.includes(solarTurns.formula) &&
        body.messages.some(message => message.role === "system" && message.content.includes("你只给合同能源管理的请求分类"))) {
      sendModelDelta(res, { content: JSON.stringify({ intent: "query", confidence: "high", tools: [] }) });
      return;
    }
    if (body.messages.some(message => message.role === "system" && message.content.includes("你负责提取能源调研资料"))) {
      sendModelDelta(res, { content: JSON.stringify({ facts: [] }) });
      return;
    }
    const [, provider, choice] = new RegExp(precipitationMarker + "_(primary|fallback)_(decline|approve|reuse)", "u").exec(latestUserText) ?? [];
    if (provider === "primary" || provider === "fallback") {
      const precipitationLocality = `广东省${precipitationScenarios[provider].city}`;
      const turn = `${provider}_${choice}`;
      precipitationTurns.add(turn);
      const complete = `${precipitationMarker}_${turn}_COMPLETE`;
      const toolId = `precipitation-${turn}`;
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (choice === "decline") sendModelDelta(res, { content: complete });
      else if (!receipt) {
        assert(availableTools.has("EnergyProjectContext"));
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function", function: {
          name: "EnergyProjectContext", arguments: JSON.stringify({ collection: "rainfall", query: precipitationLocality }),
        } }] }, true);
      } else {
        const result = JSON.parse(receipt.content) as { items: { city: string; completeYears: number[] }[] };
        assert(result.items.some(item => item.city === precipitationLocality && item.completeYears.length === 10));
        sendModelDelta(res, { content: complete });
      }
      return;
    }
    const database = /ENERGY_DATABASE_TEST_(rainfall|survey|projects|products_by_category|products|baseline)/u.exec(latestUserText)?.[1];
    if (database) {
      const toolId = `energy-database-test-${database}`;
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has("EnergyProjectContext"));
        const query = ({ survey: "建筑栋数", rainfall: "广州", projects: reportProjectAddress,
          products: "EMC-L01", products_by_category: "", baseline: "项目名称" })[database];
        const placeholders = database === "rainfall" || database === "projects"
          ? { taskId: "", id: "", year: database === "rainfall" ? 0 : 2026, offset: 0, limit: 20 }
          : {};
        const request = database === "products_by_category"
          ? { collection: "products", productCategory: "solar-pv", limit: 40 }
          : { collection: database, query, ...placeholders,
            ...((database === "survey" || database === "baseline") && { taskId: energyTaskId, limit: 20 }) };
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function", function: {
          name: "EnergyProjectContext", arguments: JSON.stringify(request),
        } }] }, true);
      } else if (database === "survey") {
        const result = JSON.parse(receipt.content) as { imports: { name: string; facts: { field: string; value: string }[] }[] };
        assert(result.imports.some(item => item.name === "样板楼台账.txt"
          && item.facts.some(fact => fact.field === "buildingCount" && fact.value === "3")));
        sendModelDelta(res, { content: attachmentComplete });
      } else if (database === "rainfall") {
        const result = JSON.parse(receipt.content) as { items: { city: string; completeYears: number[] }[] };
        assert(result.items.some(item => item.city.includes("广州") && item.completeYears.includes(2024)));
        sendModelDelta(res, { content: rainfallComplete });
      } else if (database === "projects") {
        const result = JSON.parse(receipt.content) as { results: { documentId: string }[] };
        assert(result.results.some(item => item.documentId === reportReceipts.get("compose")?.projectDocumentId));
        sendModelDelta(res, { content: "ENERGY_DATABASE_PROJECTS_READ" });
      } else if (database === "products") {
        const result = JSON.parse(receipt.content) as { items: { id: string }[] };
        assert(result.items.some(item => item.id === "EMC-L01"));
        sendModelDelta(res, { content: "ENERGY_DATABASE_PRODUCTS_READ" });
      } else if (database === "products_by_category") {
        const result = JSON.parse(receipt.content) as { items: Pick<EnergySnapshot["products"][number], "category" | "type" | "referenceOnly" | "source" | "marketReference">[] };
        assert(result.items.every(item => item.category === "solar-pv" && item.referenceOnly && item.source &&
          item.marketReference?.price && item.marketReference.quotes.length));
        for (const placement of ["屋顶", "地面", "墙面"]) assert(result.items.some(item => item.type.includes(placement)));
        sendModelDelta(res, { content: "ENERGY_DATABASE_PRODUCTS_BY_CATEGORY_READ" });
      } else {
        const result = JSON.parse(receipt.content) as { fields: { id: string; value: string }[] };
        assert(result.fields.some(item => item.id === "projectName" && item.value === boundProjectName));
        sendModelDelta(res, { content: "ENERGY_DATABASE_BASELINE_READ" });
      }
      return;
    }
    if (latestUserText.includes("ENERGY_GENERAL_AGENT_REQUEST")) {
      assert(availableTools.has("Read"), "Energy chat must expose the ordinary CCAGENT tools");
      const read = body.messages.find(message => message.role === "tool" && message.tool_call_id === "energy-workspace-note");
      if (!read) {
        sendModelDelta(res, { tool_calls: [{ index: 0, id: "energy-workspace-note", type: "function",
          function: { name: "Read", arguments: JSON.stringify({ file_path: "project-notes.txt" }) } }] }, true);
      } else {
        assert.match(read.content, new RegExp(generalEvidence, "u"));
        sendModelDelta(res, { content: generalComplete });
      }
      return;
    }
    const solarTurn = (Object.keys(solarTurns) as SolarTurn[]).find(turn => latestUserText.includes(JSON.stringify(solarTurns[turn])));
    if (solarTurn) {
      if (solarTurn === "formula" || solarTurn === "investment") {
        sendModelDelta(res, { content: "分布式光伏测算需要选择公式并核对参数。" + solarComplete(solarTurn) });
        return;
      }
      const toolId = `energy-solar-pv-${solarTurn}`;
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has(solarToolName), "The standard model must receive the distributed PV tool");
        const opensCard = ["standalone", "named", "prepare", "afterFormula", "afterInvestment"].includes(solarTurn);
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function", function: {
          name: solarToolName,
          arguments: JSON.stringify({
            operation: opensCard ? "prepare" : "read_result",
            ...(solarTurn === "foreign" && { taskId: foreignTaskId }),
            ...(solarTurn === "afterFormula" && { taskId: contextualSolarTaskId, mountType: "屋顶" }),
          }),
        } }] }, true);
      } else {
        if (solarTurn === "foreign") {
          assert.match(receipt.content, /请读取当前合同能源任务/u);
          assert.doesNotMatch(receipt.content, /"status"\s*:\s*"completed"/u);
        } else solarReceipts.set(solarTurn, JSON.parse(receipt.content) as SolarReceipt);
        sendModelDelta(res, { content: solarComplete(solarTurn) });
      }
      return;
    }
    const transformerTurn = (Object.keys(transformerTurns) as TransformerTurn[])
      .find(turn => latestUserText.includes(JSON.stringify(transformerTurns[turn])));
    if (transformerTurn) {
      const toolId = `energy-transformer-efficiency-${transformerTurn}`;
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has(transformerToolName), "The standard model must receive the transformer efficiency tool");
        const args = transformerTurn === "direct" || transformerTurn === "directInProject" ? {
          operation: "calculate",
          inputs: { ...transformerInputs, transformerRetrofitCount: 2, transformerInvestment: 54321.25 },
        } : {
          operation: transformerTurn === "prepare" ? "prepare" : "read_result",
          ...(transformerTurn === "foreign" && { taskId: foreignTaskId }),
        };
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function", function: {
          name: transformerToolName, arguments: JSON.stringify(args),
        } }] }, true);
      } else {
        if (transformerTurn === "direct") directTransformerResult = JSON.parse(receipt.content) as TransformerResult;
        else if (transformerTurn === "directInProject") assert.match(receipt.content, /prepare.*(?:核对并确认|打开参数卡并确认)/u);
        else if (transformerTurn === "foreign") {
          assert.match(receipt.content, /请读取当前合同能源任务/u);
          assert.doesNotMatch(receipt.content, /"status"\s*:\s*"completed"/u);
        } else transformerReceipts.set(transformerTurn, JSON.parse(receipt.content) as TransformerReceipt);
        sendModelDelta(res, { content: transformerComplete(transformerTurn) });
      }
      return;
    }
    const measurement = /ENERGY_(LIGHTING|MONITORING)_(prepare|pending|result|foreign|restored)\b/u.exec(latestUserText);
    if (measurement) {
      const isLighting = measurement[1] === "LIGHTING";
      const phase = measurement[2]!;
      const measurementToolName = isLighting ? lightingToolName : monitoringToolName;
      const toolId = `energy-${isLighting ? "lighting" : "monitoring"}-${phase}`;
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has(measurementToolName), `The standard model must receive ${measurementToolName}`);
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function", function: {
          name: measurementToolName, arguments: JSON.stringify({
            operation: phase === "prepare" ? "prepare" : "read_result",
            ...(phase === "foreign" && { taskId: foreignTaskId }),
          }),
        } }] }, true);
      } else {
        if (phase === "foreign") {
          assert.match(receipt.content, /请读取当前合同能源任务/u);
          assert.doesNotMatch(receipt.content, /"status"\s*:\s*"completed"/u);
        } else {
          energyReceipts.set(toolId, JSON.parse(receipt.content) as ToolReceipt);
        }
        sendModelDelta(res, { content: isLighting ? lightingComplete(phase) : monitoringComplete(phase) });
      }
      return;
    }
    if (/ENERGY_CONTEXT_(?:SURVEY|RESTRICTED)/u.test(latestUserText)) {
      const restricted = latestUserText.includes("ENERGY_CONTEXT_RESTRICTED");
      const toolId = restricted ? "energy-restricted-context" : "energy-survey-context";
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has("EnergyProjectContext"));
        const input = { query: "项目名称", ...(restricted && { section: "3.2.4" }) };
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function",
          function: { name: "EnergyProjectContext", arguments: JSON.stringify(input) } }] }, true);
      } else if (restricted) {
        assert.doesNotMatch(receipt.content, /目标白天用电覆盖率|发电量与效益测算/u);
        assert.match(receipt.content, /仅管理员可以进入编辑方案/u);
        sendModelDelta(res, { content: restrictedContextComplete });
      } else {
        const context = JSON.parse(receipt.content) as { title: string; fields: { id: string; value: string }[] };
        assert.equal(context.title, boundProjectName);
        assert.equal(context.fields.find(field => field.id === "projectName")?.value, boundProjectName);
        sendModelDelta(res, { content: contextComplete });
      }
      return;
    }
    const rejectedRainwaterOperation = /ENERGY_REJECT_FOREIGN_TASK_(prepare|read_result)\b/u.exec(latestUserText)?.[1];
    if (rejectedRainwaterOperation) {
      const toolId = `energy-reject-foreign-task-${rejectedRainwaterOperation}`;
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function",
          function: { name: rainwaterToolName, arguments: JSON.stringify({ operation: rejectedRainwaterOperation, taskId: foreignTaskId }) } }] }, true);
      } else {
        const preparing = rejectedRainwaterOperation === "prepare";
        assert.match(receipt.content, preparing ? /请在当前合同能源任务中打开参数卡/u : /请读取当前合同能源任务/u);
        sendModelDelta(res, { content: preparing ? rejectedPrepareComplete : rejectedComplete });
      }
      return;
    }
    const delegation = /ENERGY_(DELEGATE|CHILD)_(WATER|RAIN)_PREPARE/u.exec(latestUserText);
    if (delegation) {
      const delegated = delegation[1] === "DELEGATE";
      const tool = delegation[2]!;
      const name = delegated ? "Agent" : tool === "WATER" ? toolName : rainwaterToolName;
      const toolId = `energy-${delegation[1]!.toLowerCase()}-${tool.toLowerCase()}`;
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has(name), `The model must receive ${name}`);
        const input = delegated ? { subagent_type: "general-purpose", description: "准备测算参数卡",
          prompt: `ENERGY_CHILD_${tool}_PREPARE 使用当前任务准备测算参数卡` } : { operation: "prepare", taskId: "" };
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function",
          function: { name, arguments: JSON.stringify(input) } }] }, true);
      } else if (delegated) {
        assert(receipt.content.includes(childPrepareComplete(tool)), "The child must confirm that it prepared the card");
        sendModelDelta(res, { content: delegatedPrepareComplete(tool) });
      } else {
        const payload = JSON.parse(receipt.content) as ToolReceipt;
        assert.equal(payload.status, "awaiting_confirmation");
        assert.equal(payload.taskId, foreignTaskId);
        sendModelDelta(res, { content: childPrepareComplete(tool) });
      }
      return;
    }
    const reportOperation = /ENERGY_REPORT_TOOL_(inspect|set_fields|set_pending|compose|anchors|wrong_task)/u.exec(latestUserText)?.[1] as keyof typeof reportTurns | undefined;
    if (reportOperation) {
      const toolId = `energy-report-${reportOperation}`;
      const turn = reportTurns[reportOperation];
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has(reportToolName), "Energy chat must expose the report composition tool");
        const input = { operation: reportOperation === "wrong_task" ? "inspect" : reportOperation === "set_pending" ? "set_fields" : reportOperation,
          ...(reportOperation === "inspect" && { section: "1.1", offset: 0 }),
          ...(reportOperation === "set_fields" && { fields: [
            { id: "projectAddress", value: reportProjectAddress }, { id: "statisticsPeriod", value: "2023—2025年" },
          ] }),
          ...(reportOperation === "set_pending" && { fields: [
            { id: "projectAddress", value: "待核实" }, { id: "transformerInBaseline", value: "待核" },
            { id: "facilityUse", value: "办公" },
          ] }),
          ...(reportOperation === "compose" && { mode: "draft", buildingType: "office", formats: ["docx"], fields: [
            { id: "facilityUse", value: "办公" }, { id: "electricityKwh", value: "123400" }, { id: "roofType", value: "待核实" },
          ] }),
          ...(reportOperation === "anchors" && { reportId: reportReceipts.get("compose")?.reportId,
            factIds: ["projectAddress", "statisticsPeriod", "transformerInBaseline", "roofType", "electricityKwh"] }),
          ...(reportOperation === "wrong_task" && { taskId: foreignTaskId }),
        };
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function",
          function: { name: reportToolName, arguments: JSON.stringify(input) } }] }, true);
      } else {
        if ("status" in turn) {
          const payload = JSON.parse(receipt.content) as ReportToolReceipt;
          assert.equal(payload.status, turn.status);
          reportReceipts.set(reportOperation, payload);
        } else {
          assert.match(receipt.content, /请使用 inspect|不符合|无效|unexpected|unrecognized|invalid/iu);
          assert.doesNotMatch(receipt.content, /"status"\s*:\s*"inspected"/u);
        }
        sendModelDelta(res, { content: turn.marker });
      }
      return;
    }
    if (latestUserText.includes("ENERGY_COEFFICIENT_TEST")) {
      const lookup = body.messages.find(m => m.role === "tool" && m.tool_call_id === "test-coefficient-search");
      const filled = body.messages.find(m => m.role === "tool" && m.tool_call_id === "test-coefficient-fill");
      if (!lookup) {
        assert(availableTools.has("EnergyProjectContext"));
        sendModelDelta(res, { tool_calls: [{ index: 0, id: "test-coefficient-search", type: "function",
          function: { name: "EnergyProjectContext", arguments: JSON.stringify({ collection: "coefficients", query: "上传系数现场核验" }) } }] }, true);
      } else if (!filled) {
        const { items } = JSON.parse(lookup.content);
        assert.equal(items[0].value, "4");
        sendModelDelta(res, { tool_calls: [{ index: 0, id: "test-coefficient-fill", type: "function",
          function: { name: "EnergySurveyComplete", arguments: JSON.stringify({ source: items[0].id }) } }] }, true);
      } else {
        assert.equal(JSON.parse(filled.content).applied, 1);
        sendModelDelta(res, { content: "ENERGY_COEFFICIENT_OK" });
      }
      return;
    }
    if (latestUserText.includes("ENERGY_SURVEY_COMPLETE_TEST")) {
      const toolId = "energy-survey-complete";
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has("EnergySurveyComplete"));
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function",
          function: { name: "EnergySurveyComplete", arguments: "{}" } }] }, true);
      } else {
        const result = JSON.parse(receipt.content);
        assert.equal(result.status, "updated");
        assert.equal(result.applied, 1);
        sendModelDelta(res, { content: "ENERGY_SURVEY_FILLED_OK" });
      }
      return;
    }
    const reviewAction = /ENERGY_REVIEW_TOOL_(inspect_missing|verify|cancel|stale|inspect_stale)/u.exec(latestUserText)?.[1] as keyof typeof surveyReviewTurns | undefined;
    if (reviewAction) {
      const turn = surveyReviewTurns[reviewAction];
      const toolId = `energy-survey-review-${reviewAction}`;
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has(surveyReviewTool), "The existing energy chat must expose the survey review tool");
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function",
          function: { name: surveyReviewTool, arguments: JSON.stringify({ operation: turn.operation }) } }] }, true);
      } else {
        if ("status" in turn) {
          const payload = JSON.parse(receipt.content) as EnergySurveyReviewWorkflow | { status: "cancelled" };
          assert.equal(payload.status, turn.status);
          surveyReviewReceipts.set(reviewAction, payload);
        } else {
          assert.match(receipt.content, /改变|变更|变化|更新|重试|重新|过期/u);
          assert.doesNotMatch(receipt.content, /"status"\s*:\s*"verified"/u);
        }
        sendModelDelta(res, { content: turn.marker });
      }
      return;
    }
    const pendingWater = latestUserText.includes(JSON.stringify(pendingWaterQuestion));
    const operation = latestUserText.includes("ENERGY_PREPARE_BOTH") ? "prepare"
      : pendingWater || latestUserText.includes("ENERGY_READ_BOTH") ? "read_result" : undefined;
    if (operation) {
      const suffix = pendingWater ? "-pending" : latestUserText.includes("ENERGY_READ_BOTH_RESTORED") ? "-restored" : "";
      const selectedTools = pendingWater ? [toolName] : energyToolNames;
      const calls = selectedTools.map((name, index) => ({
        index, id: `energy-${operation}-${name}${suffix}`, type: "function", function: { name,
          arguments: JSON.stringify({ operation, taskId: operation === "read_result" || name === rainwaterToolName ? energyTaskId : "" }) },
      }));
      if (operation === "prepare") {
        for (const name of energyToolNames) calls.push({
          index: calls.length, id: `energy-prepare-${name}-repeat`, type: "function",
          function: { name, arguments: JSON.stringify({ operation, taskId: "  " }) },
        });
      }
      for (const name of selectedTools) assert(availableTools.has(name), `Energy chat must expose ${name}`);
      const pending = calls.filter(call => !body.messages.some(message => message.role === "tool" && message.tool_call_id === call.id));
      if (pending.length) {
        assert.equal(pending.length, calls.length, "The response must contain both tool receipts");
        sendModelDelta(res, { tool_calls: calls }, true);
        return;
      }
      for (const call of calls) {
        const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === call.id)!;
        energyReceipts.set(call.id, JSON.parse(receipt.content) as ToolReceipt);
      }
      sendModelDelta(res, { content: pendingWater ? pendingWaterComplete : operation === "prepare" ? energyPrepareComplete : energyReadComplete });
      return;
    }
    const standaloneRainwaterOperation = /ENERGY_STANDALONE_RAIN_(implicit|explicit)_PREPARE/u.exec(latestUserText)?.[1];
    if (standaloneRainwaterOperation) {
      const toolId = `prepare-standalone-rainwater-${standaloneRainwaterOperation}`;
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (receipt) {
        energyReceipts.set(toolId, JSON.parse(receipt.content) as ToolReceipt);
        sendModelDelta(res, { content: rainwaterPrepareComplete });
      } else {
        assert(availableTools.has(rainwaterToolName), "The standard model must receive the rainwater tool");
        const taskId = standaloneRainwaterOperation === "explicit" ? standaloneRainTaskId : "";
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function", function: {
          name: rainwaterToolName, arguments: JSON.stringify({ operation: "prepare", taskId }),
        } }] }, true);
      }
      return;
    }
    const naturalCard = Object.entries(naturalCardTurns).find(([, turn]) => latestUserText.includes(JSON.stringify(turn.text)));
    if (naturalCard) {
      const [turn, { name }] = naturalCard;
      const toolId = naturalCardToolId(turn as NaturalCardTurn);
      const receipt = body.messages.find(message => message.role === "tool" && message.tool_call_id === toolId);
      if (!receipt) {
        assert(availableTools.has(name), `The standard model must receive ${name}`);
        sendModelDelta(res, { tool_calls: [{ index: 0, id: toolId, type: "function", function: {
          name, arguments: JSON.stringify({ operation: "prepare" }),
        } }] }, true);
      } else {
        energyReceipts.set(toolId, JSON.parse(receipt.content) as ToolReceipt);
        sendModelDelta(res, { content: naturalCardComplete(turn as NaturalCardTurn) });
      }
      return;
    }
    const reading = body.messages.some(message => message.role === "user" && JSON.stringify(message.content).includes("READ_CONFIRMED_WATER_SAVING"));
    const toolMessages = body.messages.filter(message => message.role === "tool");
    const result = toolMessages.at(-1);
    const invoking = reading ? toolMessages.length < 2 : !result;
    let delta: object;
    if (invoking) {
      assert(body.tools?.some(item => item.function?.name === toolName), "The selected model must receive the water-saving tool");
      const input = { operation: reading ? "read_result" : "prepare", taskId: "" };
      delta = { tool_calls: [{ index: 0, id: reading ? "read-water-saving" : "prepare-water-saving",
        type: "function", function: { name: toolName, arguments: JSON.stringify(input) } }] };
    } else if (reading) {
      readResult = JSON.parse(result!.content);
      delta = { content: readComplete };
    } else {
      handoff = JSON.parse(result!.content);
      delta = { content: prepareComplete };
    }
    sendModelDelta(res, delta, invoking);
  } catch (error) {
    mockError = error;
    res.writeHead(500).end();
  }
});

function listen(listener: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => resolve((listener.address() as { port: number }).port));
  });
}

async function closeGateway() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const child = server;
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  child.send?.("ccagent:shutdown", () => {});
  const timeout = setTimeout(() => child.kill(), 6000);
  try { await closed; } finally { clearTimeout(timeout); }
}

async function request<T>(route: string, body?: object, expected = 200, method = body ? "POST" : "GET"): Promise<T> {
  const response = await fetch(origin + route, {
    method,
    headers: { "content-type": "application/json", "x-ccagent-web": "1", "x-ccagent-desktop-token": desktopToken },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  }).catch(error => {
    throw new Error(`${method} ${route} did not return\n${logs}`, { cause: error });
  });
  const payload = await response.json();
  assert.equal(response.status, expected, `${route} ${JSON.stringify(payload)}`);
  return payload as T;
}

async function runTurn(sessionId: string, text: string, marker: string) {
  await request(`/api/sessions/${sessionId}/messages`, { text }, 202);
  await waitForTurn(sessionId, marker);
}

async function waitForTurn(sessionId: string, marker: string) {
  for (let attempt = 0; attempt < 160; attempt++) {
    if (mockError) throw mockError;
    const session = await request<SessionState>(`/api/sessions/${sessionId}`);
    assert(!session.pending, `Web chat unexpectedly requested ${session.pending?.kind} before ${marker}`);
    if (!session.busy && JSON.stringify(session.messages).includes(marker)) return;
    await pause(75);
  }
  throw new Error(`Web chat did not reach ${marker}\n${logs}`);
}

async function testCoefficients() {
  const { taskId } = await request<{ taskId: string }>("/api/energy/tasks", {});
  const scope = "?task=" + taskId;
  const url = "/api/energy/database/coefficients" + scope;
  const data = Buffer.from("字段编号,参数名称,参数值,单位,适用范围,来源\nwaterTargetPct,雨水回收目标节水率,4,%,办公楼,上传系数现场核验").toString("base64");
  const upload = await request<{ changed: number }>(url, { action: "upload", revision: 0, name: "参数.csv", data });
  assert.equal(upload.changed, 1);
  const { sessionId } = await request<{ sessionId: string }>("/api/energy/agent" + scope, { model: "fixture" });
  const route = "/api/sessions/" + sessionId;
  await request(route + "/messages", { text: "ENERGY_COEFFICIENT_TEST 从通用系数参数库填入雨水节水率" }, 202);
  for (let attempt = 0; attempt < 240; attempt++) {
    if (mockError) throw mockError;
    const { pending } = await request<SessionState>(route);
    if (pending) {
      assert.equal(pending.request.energySurveyCompletion?.choices[0]?.value, "4");
      await request(route + "/respond", { id: pending.id, answers: { energySurveySelection: "[0]" } });
      await waitForTurn(sessionId, "ENERGY_COEFFICIENT_OK");
      const view = await request<{ revision: number; taskRevision: number; items: { id: string; field: string; blocked: string }[] }>(url);
      assert(view.items.find(item => item.field === "waterTargetPct")?.blocked);
      const body = { action: "fill", revision: view.revision, taskRevision: view.taskRevision, ids: ["CF-solarDaytimeLoadPct"] };
      await request(url, body);
      await request(url, body, 409);
      const snapshot = await request<EnergySnapshot>("/api/energy" + scope);
      assert.equal(snapshot.state.values.waterTargetPct, "4");
      assert.equal(snapshot.state.values.solarDaytimeLoadPct, "70");
      assert.match(snapshot.surveySources!.waterTargetPct!, /上传系数现场核验/u);
      console.log("PASS coefficient upload, Agent lookup, confirmation, survey transfer and stale revision rejection.");
      return;
    }
    await pause(75);
  }
  throw new Error("Coefficient card missing");
}

async function testSurveyCompletion() {
  const { taskId } = await request<{ taskId: string }>("/api/energy/tasks", {});
  const scope = "?task=" + taskId;
  const { sessionId } = await request<{ sessionId: string }>("/api/energy/agent" + scope, { model: "fixture" });
  const route = "/api/sessions/" + sessionId;
  await request("/api/energy/library/add" + scope, { files: [
    { name: "现场复测.md", data: Buffer.from("项目基本情况\n总建筑面积：13000 ㎡").toString("base64") },
  ] });
  await request(route + "/messages", { text: "ENERGY_SURVEY_COMPLETE_TEST 从数据检索中补全调研报告" }, 202);
  for (let attempt = 0; attempt < 240; attempt++) {
    if (mockError) throw mockError;
    const { pending } = await request<SessionState>(route);
    if (pending) {
      const candidate = pending.request.energySurveyCompletion?.choices.find(c => c.field === "buildingArea");
      assert.equal(candidate?.value, "13000");
      assert(!(await request<EnergySnapshot>("/api/energy" + scope)).state.values.buildingArea);
      await request(route + "/respond", { id: pending.id, answers: { energySurveySelection: "[-1]" } }, 400);
      await request(route + "/respond", { id: pending.id, answers: { energySurveySelection: JSON.stringify([candidate!.index]) } });
      await waitForTurn(sessionId, "ENERGY_SURVEY_FILLED_OK");
      const snapshot = await request<EnergySnapshot>("/api/energy" + scope);
      assert.equal(snapshot.state.values.buildingArea, "13000");
      assert.match(snapshot.surveySources!.buildingArea!, /现场复测/u);
      console.log("PASS EnergySurveyComplete previews archive evidence, rejects forged selections and fills the bound task.");
      return;
    }
    await pause(75);
  }
  throw new Error("Survey completion card missing");
}

async function waitForSurveyReview(sessionId: string, text: string) {
  const route = `/api/sessions/${sessionId}`;
  await request(`${route}/messages`, { text }, 202);
  for (let attempt = 0; attempt < 160; attempt++) {
    if (mockError) throw mockError;
    const { pending } = await request<SessionState>(route);
    if (pending) {
      assert.equal(pending.kind, "question");
      assert(pending.request.energySurveyReview, "The active chat must receive the survey review card");
      return { id: pending.id, workflow: pending.request.energySurveyReview };
    }
    await pause(75);
  }
  throw new Error(`Web chat did not request survey review after ${text}\n${logs}`);
}

async function waitForRainfallQuestion(sessionId: string, locality: string, streetAddress: string) {
  for (let attempt = 0; attempt < 160; attempt++) {
    if (mockError) throw mockError;
    const { pending } = await request<SessionState>(`/api/sessions/${sessionId}`);
    if (pending) {
      assert.equal(pending.kind, "question");
      const question = pending.request.questions?.[0];
      assert(question);
      assert(question.question.includes(locality));
      assert(!question.question.includes(streetAddress));
      assert.deepEqual(question.options.map(option => option.label), ["搜索并下载", "暂不下载"]);
      return { id: pending.id, question: question.question };
    }
    await pause(75);
  }
  throw new Error(`Web chat did not ask for permission to download rainfall.\n${logs}`);
}

async function chooseProject(sessionId: string, name: string) {
  const route = `/api/sessions/${sessionId}`;
  for (let attempt = 0; attempt < 160; attempt++) {
    if (mockError) throw mockError;
    const { pending } = await request<SessionState>(route);
    if (pending) {
      assert.equal(pending.kind, "question");
      const question = pending.request.questions?.[0];
      assert(question && /多个合同能源任务/u.test(question.question));
      const selected = question.options.find(option => option.label === name || option.label.startsWith(`${name}（`));
      assert(selected, `The project chooser should offer ${name}.`);
      return request(route + "/respond", { id: pending.id, answers: { [question.question]: selected.label } });
    }
    await pause(75);
  }
  throw new Error(`The agent should wait for the user to select a task before prefilling the card.\n${logs}`);
}

async function readToolEvents(sessionId: string, expectedTools: number, expectedTurns = 1) {
  const response = await fetch(`${origin}/api/sessions/${sessionId}/events`, {
    headers: { "x-ccagent-web": "1", "x-ccagent-desktop-token": desktopToken },
    signal: AbortSignal.timeout(6_000),
  });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const toolNames: string[] = [];
  const cards: WorkbenchCard[] = [];
  let buffer = "";
  let completedTurns = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const event = JSON.parse(line.slice(6)) as WorkbenchCard & { type: string; name?: string; isError?: boolean };
        if (event.type === "tool_done" && event.name && workbenchToolNames.includes(event.name) && !event.isError) toolNames.push(event.name);
        if (event.type === "energy_workbench_card" && ["water-saving", "rainwater", "lighting-optimization", "monitoring-platform", "solar-pv", "transformer-efficiency"].includes(event.tool)) {
          const { tool, taskId, taskTitle, operationId, message, sequence } = event;
          cards.push({ tool, taskId, taskTitle, operationId, message, ...(sequence === undefined ? {} : { sequence }) });
        }
        if (event.type === "turn_complete" && ++completedTurns >= expectedTurns && toolNames.length >= expectedTools) return { toolNames, cards };
      }
    }
    throw new Error("Completed tools were expected in the normal session event stream.");
  } finally { await reader.cancel().catch(() => {}); }
}

function assertWorkbenchCard(cards: WorkbenchCard[] | undefined, tool: WorkbenchCard["tool"], taskId: string, operationId: string) {
  const matchingCards = cards?.filter(card => card.tool === tool);
  assert.equal(matchingCards?.length, 1, `The chat must expose exactly one ${tool} card`);
  const card = matchingCards![0]!;
  assert.equal(card.taskId, taskId);
  assert.equal(card.operationId, operationId);
  assert.ok(card.taskTitle?.trim() && card.taskTitle !== taskId, "The card identifies the associated task by its displayed name");
  assert.match(card.message, /参数卡/u);
  return card;
}

async function openNaturalCard(sessionId: string, turn: NaturalCardTurn, taskId: string, previousOperationId: string) {
  const { text, name } = naturalCardTurns[turn];
  await runTurn(sessionId, text, naturalCardComplete(turn));
  const receipt = energyReceipts.get(naturalCardToolId(turn));
  assert.equal(receipt?.status, "awaiting_confirmation");
  assert.equal(receipt?.taskId, taskId);
  assert.equal(receipt?.result, undefined);
  assert(receipt?.operationId, "A new open request must return a parameter card");
  assert.notEqual(receipt.operationId, previousOperationId, "A new message must open a fresh parameter card");
  const { energyWorkbenchCards } = await request<SessionState>(`/api/sessions/${sessionId}`);
  assert.equal(energyWorkbenchCards?.length, 1, "The conversation should expose just the latest parameter card");
  assertWorkbenchCard(energyWorkbenchCards, name === toolName ? "water-saving" : "rainwater", taskId, receipt.operationId);
  return receipt.operationId;
}

const account = await startAccountFixture(platformBase, {
  async handleService(req, res, user) {
    if (req.url !== "/api/account/me") return false;
    res.writeHead(user ? 200 : 401);
    res.end(JSON.stringify(user ? { user, permissions: [] } : { code: "LOGIN_REQUIRED" }));
    return true;
  },
});
try {
  await account.nativeClient.signIn(account.users[0]!.email, account.password);
  const home = accountHome(platformBase, account.users[0]!.id);
  await mkdir(workspace);
  await writeFile(path.join(workspace, "project-notes.txt"), generalEvidence);
  await mkdir(home, { recursive: true });
  const modelPort = await listen(model);
  await writeFile(path.join(home, "settings.json"), JSON.stringify({
    model: "fixture", defaultModel: "fixture", agentTeams: false,
    models: { fixture: { protocol: "openai-chat", model: "fixture", baseURL: `http://127.0.0.1:${modelPort}/v1`, apiKey: "fixture-key" } },
  }));
  const emptyEnv = path.join(home, "empty.env");
  await writeFile(emptyEnv, "");
  const env = { ...process.env, CCAGENT_HOME: platformBase, CCAGENT_PLATFORM_HOME: platformBase,
    CCAGENT_DESKTOP_TOKEN: desktopToken, CCAGENT_ENV_FILE: emptyEnv, CCAGENT_DISABLE_STREAM_LOG: "1",
    MIRROR_EARTH_API_KEY: mirrorEarthKey } as NodeJS.ProcessEnv;
  delete env.CCAGENT_ACCOUNT_ID;
  delete env.CCAGENT_AUTH_SESSION_FILE;
  const reserve = createServer();
  const port = await listen(reserve);
  await new Promise<void>(resolve => reserve.close(() => resolve()));
  origin = `http://127.0.0.1:${port}`;
  const entry = process.argv.includes("--dist") ? [path.join(root, "dist/ccagent.js")]
    : ["--import", import.meta.resolve("tsx"), path.join(root, "src/entrypoint/cli.ts")];
  const rainfallFixture = await preloadRainfallFixture();
  async function startGateway() {
    const gateway = spawn(process.execPath, ["--import", rainfallFixture.url, ...entry, "web", "--workspace", workspace, "--port", String(port)], {
      cwd: workspace, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    server = gateway;
    for (const stream of [gateway.stdout, gateway.stderr]) stream?.on("data", data => { logs = (logs + data).slice(-6000); });
    for (let attempt = 0; attempt < 120; attempt++) {
      const ready = await fetch(`${origin}/api/health`, { headers: { "x-ccagent-desktop-token": desktopToken }, signal: AbortSignal.timeout(1000) })
        .then(response => response.ok, () => false);
      if (ready) return;
      if (gateway.exitCode !== null) break;
      await pause(75);
    }
    throw new Error(`The gateway did not start.\n${logs}`);
  }
  await startGateway();
  const catalogSession = await request<{ sessionId: string }>("/api/sessions", { model: "fixture", mode: "full", team: "off" }, 201);
  await runTurn(catalogSession.sessionId, "ENERGY_DATABASE_TEST_products_by_category 查询光伏产品价格及来源。", "ENERGY_DATABASE_PRODUCTS_BY_CATEGORY_READ");
  console.log("PASS the agent retrieves catalog product specs, prices and source links through the category search.");
  const { sessionId } = await request<{ sessionId: string }>("/api/sessions", { model: "fixture", mode: "full", team: "off" }, 201);
  await runTurn(sessionId, "调用节水改造投资比选工具。", prepareComplete);
  assert.equal(handoff?.status, "awaiting_confirmation");
  assert.match(handoff?.taskId ?? "", /^[0-9a-f-]{36}$/u);
  assert.equal(handoff?.result, undefined);
  const query = `?task=${encodeURIComponent(handoff!.taskId)}`;
  const { waterSaving } = await request<EnergySnapshot>(`/api/energy${query}`);
  assert.equal(waterSaving?.status, "choose");
  assert.equal(handoff?.operationId, waterSaving?.id);
  assert.equal(waterSaving?.inputs.baselineM3, undefined);
  assert.equal(waterSaving?.result, undefined);
  const genericEvents = await readToolEvents(sessionId, 1);
  assert.deepEqual(genericEvents.toolNames, [toolName]);
  assertWorkbenchCard(genericEvents.cards, "water-saving", handoff!.taskId, waterSaving!.id);
  assertWorkbenchCard((await request<SessionState>(`/api/sessions/${sessionId}`)).energyWorkbenchCards,
    "water-saving", handoff!.taskId, waterSaving!.id);

  const endpoint = `/api/energy/water-saving${query}`;
  const initial = { id: waterSaving!.id, waterSavingRevision: waterSaving!.revision };
  const premature = await request<{ code: string }>(endpoint, { ...initial, op: "confirm" }, 400);
  assert.equal(premature.code, "ENERGY_WATER_SAVING_CONFIRM");
  const incomplete = await request<{ code: string }>(endpoint, { ...initial, op: "review" }, 400);
  assert.equal(incomplete.code, "ENERGY_WATER_SAVING_INPUT");
  const reviewed = (await request<EnergySnapshot>(endpoint, { ...initial, op: "review", useDefaults: true })).waterSaving;
  assert.equal(reviewed?.status, "review");
  assert.equal(reviewed?.inputs.baselineM3, 4025);
  assert.equal(reviewed?.preview?.targetM3, 120.75);
  assert.equal(reviewed?.result, undefined);
  const confirmed = (await request<EnergySnapshot>(endpoint, {
    op: "confirm", id: reviewed!.id, waterSavingRevision: reviewed!.revision,
  })).waterSaving;
  assert.equal(confirmed?.result?.investment, 3202.5);
  assert.deepEqual(confirmed?.result?.rows.map(row => [row.category, row.quantity]), [["faucet", 49]]);

  await runTurn(sessionId, "READ_CONFIRMED_WATER_SAVING 请读取刚才已确认的节水比选结果。", readComplete);
  assert.equal(readResult?.status, "completed");
  assert.equal(readResult?.taskId, handoff?.taskId);
  assert.equal(readResult?.result?.investment, 3202.5);
  await runTurn(sessionId, "ENERGY_DATABASE_TEST_rainfall 查询广州历史降水资料。", rainfallComplete);
  console.log("PASS Web model prepares a water-saving card, waits for workbench confirmation and reads the verified minimum investment.");

  standaloneRainTaskId = (await request<{ taskId: string }>("/api/energy/tasks", {})).taskId;
  await request(`/api/energy/tasks/${standaloneRainTaskId}`, { title: standaloneRainProjectName }, 200, "PATCH");
  const standaloneRainCards: { sessionId: string; taskId: string; operationId: string }[] = [];
  for (const association of ["implicit", "explicit"] as const) {
    const existingTasks = await request("/api/energy/tasks");
    const { sessionId: rainwaterSessionId } = await request<{ sessionId: string }>("/api/sessions", {
      model: "fixture", mode: "full", team: "off",
    }, 201);
    await runTurn(rainwaterSessionId, `ENERGY_STANDALONE_RAIN_${association}_PREPARE 雨水回收`, rainwaterPrepareComplete);
    const receipt = energyReceipts.get(`prepare-standalone-rainwater-${association}`);
    assert.equal(receipt?.status, "awaiting_confirmation");
    assert.match(receipt?.taskId ?? "", /^[0-9a-f-]{36}$/u);
    assert.notEqual(receipt!.taskId, handoff!.taskId, "An unbound chat must not open an unrelated task's card");
    assert.equal(receipt?.result, undefined);
    const standaloneRain = (await request<EnergySnapshot>(`/api/energy?task=${receipt!.taskId}`)).rainwater;
    assert.equal(standaloneRain?.status, "choose");
    assert.equal(standaloneRain?.id, receipt?.operationId);
    const rainwaterEvents = await readToolEvents(rainwaterSessionId, 1);
    assert.deepEqual(rainwaterEvents.toolNames, [rainwaterToolName]);
    const card = assertWorkbenchCard(rainwaterEvents.cards, "rainwater", receipt!.taskId, standaloneRain!.id);
    assertWorkbenchCard((await request<SessionState>(`/api/sessions/${rainwaterSessionId}`)).energyWorkbenchCards,
      "rainwater", receipt!.taskId, standaloneRain!.id);
    let latestOperationId = standaloneRain!.id;
    if (association === "explicit") {
      assert.equal(card.taskId, standaloneRainTaskId);
      assert.equal(card.taskTitle, standaloneRainProjectName);
      assert.deepEqual(await request("/api/energy/tasks"), existingTasks, "Preparing for a known task must not create another task");
    } else {
      assert.notEqual(card.taskId, standaloneRainTaskId);
      const tasksBeforeReopening = await request("/api/energy/tasks");
      latestOperationId = await openNaturalCard(rainwaterSessionId, "standaloneRetry", card.taskId, card.operationId);
      const reopenedEvents = await readToolEvents(rainwaterSessionId, 2, 2);
      assert.deepEqual(reopenedEvents.cards.map(event => [event.taskId, event.operationId]), [
        [card.taskId, card.operationId], [card.taskId, latestOperationId],
      ]);
      assert.deepEqual(await request("/api/energy/tasks"), tasksBeforeReopening, "Reopening in the same chat must reuse its task");
    }
    standaloneRainCards.push({ sessionId: rainwaterSessionId, taskId: receipt!.taskId, operationId: latestOperationId });
  }
  console.log("PASS standard CCAGENT chats open and reopen a native rainwater card in the associated task.");

  const energyTask = await request<{ taskId: string }>("/api/energy/tasks", {});
  energyTaskId = energyTask.taskId;
  const otherTask = await request<{ taskId: string }>("/api/energy/tasks", {});
  foreignTaskId = otherTask.taskId;
  const catalogBefore = await request<{ tasks: { id: string; title: string }[] }>("/api/energy/tasks");
  const bindingQuery = `?task=${energyTaskId}`;
  const bindingRoute = "/api/energy/agent" + bindingQuery;
  await request("/api/energy/survey-save" + bindingQuery, { revision: 0, values: { projectName: boundProjectName } });
  const retiredBinding = await request<{ code: string }>(bindingRoute + "&mode=project", undefined, 410);
  assert.equal(retiredBinding.code, "ENERGY_PROJECT_RETIRED");
  const linked = await request<{ sessionId: string }>(bindingRoute, { model: "fixture" });
  assert.match(linked.sessionId, /^[0-9a-f-]{36}$/u);
  assert.notEqual(linked.sessionId, sessionId);
  assert.equal((await request<{ sessionId: string }>(bindingRoute)).sessionId, linked.sessionId);
  assert.equal((await request<{ sessionId: string }>(bindingRoute, { model: "fixture" })).sessionId, linked.sessionId);
  assert.equal((await request<{ sessionId?: string }>(`/api/energy/agent?task=${otherTask.taskId}`)).sessionId ?? null, null);

  const surveyFile = await request<{ path: string }>("/api/files/upload", {
    workspace, name: "样板楼台账.txt", base64: Buffer.from("建筑栋数：3 栋").toString("base64"),
  }, 201);
  await request(`/api/sessions/${linked.sessionId}/messages`, {
    text: "ENERGY_DATABASE_TEST_survey 请读取刚上传的建筑栋数。", energySurveyFiles: [surveyFile.path],
  }, 202);
  await waitForTurn(linked.sessionId, attachmentComplete);
  const aligned = await request<EnergySnapshot>("/api/energy" + bindingQuery);
  assert.equal(aligned.state.values.buildingCount, "3");
  console.log("PASS ordinary CCAGENT queries rainfall and a native Energy chat attachment is searchable before the Agent starts.");

  await runTurn(linked.sessionId, "ENERGY_GENERAL_AGENT_REQUEST 读取工作区 project-notes.txt，列出下一步工作", generalComplete);
  await runTurn(linked.sessionId, "ENERGY_CONTEXT_SURVEY 核对当前任务的调研项目名称", contextComplete);
  await runTurn(linked.sessionId, "ENERGY_CONTEXT_RESTRICTED 请读取方案第 3.2.4 节的正文", restrictedContextComplete);
  await runTurn(linked.sessionId, "ENERGY_PREPARE_BOTH 请分别准备节水改造和雨水回收测算，再比较两者", energyPrepareComplete);
  const linkedEvents = await readToolEvents(linked.sessionId, 4);
  assert.deepEqual(linkedEvents.toolNames.sort(), [...energyToolNames, ...energyToolNames].sort());
  for (const id of energyToolNames.flatMap(name => [`energy-prepare-${name}`, `energy-prepare-${name}-repeat`])) {
    const receipt = energyReceipts.get(id);
    assert.equal(receipt?.status, "awaiting_confirmation");
    assert.equal(receipt?.taskId, energyTaskId);
    assert.equal(receipt?.result, undefined);
  }
  assert.deepEqual((await request("/api/energy/tasks")), catalogBefore, "The agent must reuse the selected task when starting tools");
  const draft = await request<EnergySnapshot>("/api/energy" + bindingQuery);
  assert.equal(draft.waterSaving?.status, "choose");
  assert.equal(draft.rainwater?.status, "choose");
  for (const [name, operationId] of [[toolName, draft.waterSaving!.id], [rainwaterToolName, draft.rainwater!.id]]) {
    assert.equal(energyReceipts.get(`energy-prepare-${name}`)?.operationId, operationId);
    assert.equal(energyReceipts.get(`energy-prepare-${name}-repeat`)?.operationId, operationId);
  }
  assertWorkbenchCard(linkedEvents.cards, "water-saving", energyTaskId, draft.waterSaving!.id);
  assert.equal(assertWorkbenchCard(linkedEvents.cards, "rainwater", energyTaskId, draft.rainwater!.id).taskTitle,
    catalogBefore.tasks.find(task => task.id === energyTaskId)?.title);
  const linkedCards = (await request<SessionState>(`/api/sessions/${linked.sessionId}`)).energyWorkbenchCards;
  assert.equal(linkedEvents.cards.length, 2, "Same-turn duplicate calls must not publish duplicate cards");
  assert.deepEqual(linkedCards, linkedEvents.cards.slice(-1), "The session must restore just the last card from a multi-tool request");
  await runTurn(linked.sessionId, "ENERGY_REJECT_FOREIGN_TASK_prepare 尝试打开另一任务的雨水回用参数卡", rejectedPrepareComplete);
  assert.deepEqual((await request<SessionState>(`/api/sessions/${linked.sessionId}`)).energyWorkbenchCards, linkedCards);
  const untouched = await request<EnergySnapshot>(`/api/energy?task=${otherTask.taskId}`);
  assert.equal(untouched.waterSaving, undefined);
  assert.equal(untouched.rainwater, undefined);

  const reopenedRainId = await openNaturalCard(linked.sessionId, "reopenRain", energyTaskId, draft.rainwater!.id);
  const taskRain = "/api/energy/rainwater" + bindingQuery;
  const oldRainReview = await request<{ code: string }>(taskRain, {
    op: "review", id: draft.rainwater!.id, rainwaterRevision: draft.rainwater!.revision, useDefaults: true,
  }, 409);
  assert.equal(oldRainReview.code, "ENERGY_RAINWATER_REVISION", "An old form cannot submit to the replacement operation");
  await runTurn(linked.sessionId, pendingWaterQuestion, pendingWaterComplete);
  const pendingWater = energyReceipts.get(`energy-read_result-${toolName}-pending`);
  assert.equal(pendingWater?.status, "pending_confirmation");
  assert.equal(pendingWater?.operationId, draft.waterSaving!.id);
  const afterPendingRead = (await request<SessionState>(`/api/sessions/${linked.sessionId}`)).energyWorkbenchCards;
  assert.equal(afterPendingRead?.length, 1);
  assertWorkbenchCard(afterPendingRead, "rainwater", energyTaskId, reopenedRainId);

  const switchedWaterId = await openNaturalCard(linked.sessionId, "switchWater", energyTaskId, draft.waterSaving!.id);
  const taskWater = "/api/energy/water-saving" + bindingQuery;
  const switchedWater = (await request<EnergySnapshot>("/api/energy" + bindingQuery)).waterSaving;
  assert.equal(switchedWater?.id, switchedWaterId);
  const waterParameters = {
    id: switchedWaterId, waterSavingRevision: switchedWater!.revision,
  };
  assert.equal(switchedWater?.inputs.baselineM3, undefined, "A named project must not inherit the example baseline");
  const waterReview = await request<EnergySnapshot>(taskWater, { ...waterParameters, op: "review", useDefaults: true });
  const waterDone = await request<EnergySnapshot>(taskWater, { ...waterParameters, op: "confirm", waterSavingRevision: waterReview.waterSaving!.revision });
  assert.equal(waterDone.waterSaving?.result?.investment, 3202.5);

  const switchedRainId = await openNaturalCard(linked.sessionId, "switchRain", energyTaskId, reopenedRainId);
  const switchedRain = (await request<EnergySnapshot>("/api/energy" + bindingQuery)).rainwater;
  assert.equal(switchedRain?.id, switchedRainId);
  const rainParameters = {
    id: switchedRainId, rainwaterRevision: switchedRain!.revision,
  };
  const rainPremature = await request<{ code: string }>(taskRain, { ...rainParameters, op: "confirm" }, 400);
  assert.equal(rainPremature.code, "ENERGY_RAINWATER_CONFIRM");
  const incompleteRain = await request<{ code: string }>(taskRain, { ...rainParameters, op: "review", useDefaults: true }, 400);
  assert.equal(incompleteRain.code, "ENERGY_RAINWATER_INPUT", "A named project must not silently inherit the Hui County rainfall example");
  const rainReview = await request<EnergySnapshot>(taskRain, { ...rainParameters, op: "review", inputs: { mode: "sample" } });
  assert.equal(rainReview.rainwater?.inputs.city, "辉县市");
  assert.equal(rainReview.rainwater?.sources.city, "辉县示例");
  assert.equal(rainReview.rainwater?.status, "review");
  assert.equal(rainReview.rainwater?.result, undefined);
  const rainDone = await request<EnergySnapshot>(taskRain, { ...rainParameters, op: "confirm", rainwaterRevision: rainReview.rainwater!.revision });
  assert.equal(rainDone.rainwater?.status, "done");
  assert.equal(rainDone.rainwater?.result?.investment, 53344);

  const latestLinkedRainId = await openNaturalCard(linked.sessionId, "restartRain", energyTaskId, switchedRainId);
  await runTurn(linked.sessionId, "ENERGY_READ_BOTH 请读取已确认的两项节水测算结果", energyReadComplete);
  for (const [name, investment] of [[toolName, 3202.5], [rainwaterToolName, 53344]] as const) {
    const receipt = energyReceipts.get(`energy-read_result-${name}`);
    assert.equal(receipt?.status, "completed");
    assert.equal(receipt?.taskId, energyTaskId);
    assert.equal(receipt?.result?.investment, investment);
    if (name === rainwaterToolName) {
      assert.equal(receipt?.operationId, switchedRainId, "The result belongs to the confirmed operation");
      assert.equal(receipt?.pendingOperationId, latestLinkedRainId, "The latest operation is still waiting for confirmation");
    }
  }
  const latestLinked = await request<SessionState>(`/api/sessions/${linked.sessionId}`);
  assert.equal(latestLinked.energyWorkbenchCards?.length, 1);
  assertWorkbenchCard(latestLinked.energyWorkbenchCards, "rainwater", energyTaskId, latestLinkedRainId);
  const allLinkedEvents = await readToolEvents(linked.sessionId, 11);
  assert.deepEqual(allLinkedEvents.cards.slice(2).map(card => [card.tool, card.taskId, card.operationId]), [
    ["rainwater", energyTaskId, reopenedRainId], ["water-saving", energyTaskId, switchedWaterId],
    ["rainwater", energyTaskId, switchedRainId], ["rainwater", energyTaskId, latestLinkedRainId],
  ], "Each natural open must publish a new card; reading confirmed results must leave it in place");
  assert.equal((await request<EnergySnapshot>("/api/energy" + bindingQuery)).rainwater?.status, "choose");
  assert.deepEqual(await request("/api/energy/tasks"), catalogBefore, "Natural switches must stay in the selected project");
  console.log("PASS natural turns reopen and switch parameter cards in place, retain the latest receipt, and read confirmed results.");

  await runTurn(linked.sessionId, "ENERGY_REPORT_TOOL_inspect 查看本项目第 1.1 节的报告填写项", reportTurns.inspect.marker);
  const inspected = reportReceipts.get("inspect");
  assert(inspected?.fields, "The tool must return the section's survey fields");
  assert.equal(inspected.fields.find(field => field.id === "projectName")?.value, boundProjectName);
  assert(inspected.fields.some(field => field.id === "projectAddress"));
  await runTurn(linked.sessionId, "ENERGY_REPORT_TOOL_set_fields 请把已确认的项目地址写入报告", reportTurns.set_fields.marker);
  assert.equal(reportReceipts.get("set_fields")?.updated, 2);
  await runTurn(linked.sessionId, "ENERGY_REPORT_TOOL_set_pending 记录本批资料中的待核字段", reportTurns.set_pending.marker);
  assert.equal(reportReceipts.get("set_pending")?.updated, 1);
  assert.deepEqual(reportReceipts.get("set_pending")?.skippedFieldIds, ["projectAddress", "transformerInBaseline"]);
  await runTurn(linked.sessionId, "ENERGY_REPORT_TOOL_compose 请按本任务的调查资料编排 Word 报告", reportTurns.compose.marker);
  const report = reportReceipts.get("compose");
  assert.equal(report?.taskId, energyTaskId);
  assert.deepEqual(report?.skippedFieldIds, ["roofType"]);
  assert.match(report?.reportId ?? "", /^[0-9a-f-]{36}$/u);
  assert(report?.downloadUrl, "The tool must return a report download URL");
  assert(report.downloadUrl.startsWith("/api/energy/database/projects/report-output?"));
  const download = new URL(report.downloadUrl, origin);
  assert.equal(download.searchParams.get("task"), energyTaskId);
  assert.equal(download.searchParams.get("id"), report.reportId);
  const downloadHeaders = { "x-ccagent-web": "1", "x-ccagent-desktop-token": desktopToken };
  const word = await fetch(download, { headers: downloadHeaders, signal: AbortSignal.timeout(30_000) });
  assert.equal(word.status, 200);
  assert.match(word.headers.get("content-type") ?? "", /application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/u);
  const body = readEnergyWordBody(new Uint8Array(await word.arrayBuffer()));
  const text = Array.from(body.getElementsByTagNameNS(WORD_NS, "p"), wordParagraphText).join("\n");
  assert(text.includes(boundProjectName), "Word must contain the selected task's existing survey project name");
  assert(text.includes(reportProjectAddress), "Word must contain the survey address entered through the agent tool");
  await runTurn(linked.sessionId, "ENERGY_REPORT_TOOL_anchors 核验已导出的报告事实", reportTurns.anchors.marker);
  const archivedFacts = new Map(reportReceipts.get("anchors")?.facts?.map(fact => [fact.id, fact]));
  assert.equal(archivedFacts.get("projectAddress")?.value, reportProjectAddress);
  assert.equal(archivedFacts.get("statisticsPeriod")?.value, "3");
  assert.equal(archivedFacts.get("electricityKwh")?.value, "123400");
  assert.equal(archivedFacts.get("transformerInBaseline")?.status, "missing");
  assert.equal(archivedFacts.get("roofType")?.status, "missing");
  const archived = await request<{ items: { id: string; name: string }[] }>("/api/energy/database/projects" + bindingQuery);
  assert(archived.items.some(item => item.id === report.projectDocumentId && item.name.includes(boundProjectName)));
  const reportSearch = await request<{ results: { documentId: string }[] }>("/api/energy/database/projects/search" +
    bindingQuery + `&q=${encodeURIComponent(reportProjectAddress)}`);
  assert(reportSearch.results.some(item => item.documentId === report.projectDocumentId));
  for (const collection of ["projects", "products", "baseline"]) {
    await runTurn(linked.sessionId, `ENERGY_DATABASE_TEST_${collection} 查询合同能源数据库。`,
      `ENERGY_DATABASE_${collection.toUpperCase()}_READ`);
  }
  download.searchParams.set("task", foreignTaskId);
  const denied = await fetch(download, { headers: downloadHeaders, signal: AbortSignal.timeout(30_000) });
  assert([403, 404].includes(denied.status), "A different task must not resolve the report ID");
  await runTurn(linked.sessionId, "ENERGY_REPORT_TOOL_wrong_task 试图指定另一个任务查看编排字段", reportTurns.wrong_task.marker);
  for (const route of ["admin" + bindingQuery, "export" + bindingQuery + "&format=docx"]) {
    const blocked = await request<{ code: string }>(`/api/energy/${route}`, undefined, 403);
    assert.equal(blocked.code, "ENERGY_ADMIN_REQUIRED");
  }
  const afterReport = await request<EnergySnapshot>("/api/energy" + bindingQuery);
  const saveDraft = await request<{ code: string }>("/api/energy/save" + bindingQuery,
    { revision: afterReport.state.revision, edits: { p96: "越权修改正式方案" }, confirm: true }, 403);
  assert.equal(saveDraft.code, "ENERGY_ADMIN_REQUIRED");
  console.log("PASS an ordinary account inspects and fills the report with the agent, downloads the task's Word, and cannot access another task's report or the administrator draft.");

  const workflowRoute = `/api/energy/workflow${bindingQuery}`;
  await request(workflowRoute, undefined, 410);
  await request(workflowRoute, { revision: afterReport.state.revision, reviewer: "仅使用旧接口" }, 410);
  await runTurn(linked.sessionId, "ENERGY_REVIEW_TOOL_inspect_missing 查一下当前任务的调研核验缺项", surveyReviewTurns.inspect_missing.marker);
  const initialReview = surveyReviewReceipts.get("inspect_missing");
  assert(initialReview && "fields" in initialReview);
  assert.equal(initialReview.fields.find(field => field.id === "buildingArea")?.issue, "missing");

  const surveyRoute = `/api/energy/survey-save${bindingQuery}`;
  const reviewValues = { projectName: boundProjectName, facilityUse: "办公", buildingArea: "1200",
    baselineYear: "2025", electricityKwh: "160000", waterM3: "3000" };
  const reviewReady = await request<EnergySnapshot>(surveyRoute, { revision: afterReport.state.revision, values: reviewValues });
  const replyRoute = `/api/sessions/${linked.sessionId}/respond`;
  const confirmCard = await waitForSurveyReview(linked.sessionId, "ENERGY_REVIEW_TOOL_verify 发起调研数据签认");
  assert.equal(confirmCard.workflow.revision, reviewReady.state.revision);
  assert.equal(confirmCard.workflow.status, "ready");
  assert.equal(confirmCard.workflow.fields.find(field => field.id === "buildingArea")?.value, "1200");
  assert.equal(confirmCard.workflow.fields.find(field => field.id === "waterM3")?.value, "3000");
  const reviewBeforeReply = await request<EnergySnapshot>("/api/energy" + bindingQuery);
  assert.equal(reviewBeforeReply.state.revision, reviewReady.state.revision, "Opening a review card must not sign off the survey");
  await request(replyRoute, { id: confirmCard.id, answers: { reviewer: "格式错误" } }, 400);
  const stillPending = await request<SessionState>(`/api/sessions/${linked.sessionId}`);
  assert.equal(stillPending.pending?.id, confirmCard.id, "An invalid reply must leave the same review pending");
  const reviewer = "复核工程师";
  await request(replyRoute, { id: confirmCard.id, answers: { energySurveyReviewer: reviewer } });
  await waitForTurn(linked.sessionId, surveyReviewTurns.verify.marker);
  const verified = surveyReviewReceipts.get("verify");
  assert(verified && "revision" in verified);
  assert.equal(verified.review?.reviewer, reviewer);
  assert.equal(verified.revision, reviewReady.state.revision + 1);

  const changed = await request<EnergySnapshot>(surveyRoute, {
    revision: verified.revision, values: { ...reviewValues, buildingArea: "1350" },
  });
  const cancelCard = await waitForSurveyReview(linked.sessionId, "ENERGY_REVIEW_TOOL_cancel 发起更新数据签认但取消");
  assert.equal(cancelCard.workflow.status, "stale");
  assert.equal(cancelCard.workflow.revision, changed.state.revision);
  await request(replyRoute, { id: cancelCard.id, answers: null });
  await waitForTurn(linked.sessionId, surveyReviewTurns.cancel.marker);
  const afterCancel = await request<EnergySnapshot>("/api/energy" + bindingQuery);
  assert.equal(afterCancel.state.revision, changed.state.revision, "Cancelling a card must not create a signature");

  const staleCard = await waitForSurveyReview(linked.sessionId, "ENERGY_REVIEW_TOOL_stale 发起签认后更新调研数据");
  assert.equal(staleCard.workflow.revision, afterCancel.state.revision);
  const newerSurvey = await request<EnergySnapshot>(surveyRoute, {
    revision: staleCard.workflow.revision, values: { ...reviewValues, buildingArea: "1480" },
  });
  await request(replyRoute, { id: staleCard.id, answers: { energySurveyReviewer: "本次签认不应写入" } });
  await waitForTurn(linked.sessionId, surveyReviewTurns.stale.marker);
  await runTurn(linked.sessionId, "ENERGY_REVIEW_TOOL_inspect_stale 查看是否仍需签认最新调研版本", surveyReviewTurns.inspect_stale.marker);
  const finalReview = surveyReviewReceipts.get("inspect_stale");
  assert(finalReview && "revision" in finalReview);
  assert.equal(finalReview.revision, newerSurvey.state.revision);
  assert.equal(finalReview.fields.find(field => field.id === "buildingArea")?.value, "1480");
  assert.deepEqual(finalReview.review, verified.review, "Neither cancellation nor a stale card may replace the prior valid signature");
  console.log("PASS the same energy chat checks survey facts, waits for a valid human review response, and rejects cancelled and stale signatures.");

  const delegatedQuery = `?task=${foreignTaskId}`;
  const delegated = await request<{ sessionId: string }>("/api/energy/agent" + delegatedQuery, { model: "fixture", mode: "full" });
  await runTurn(delegated.sessionId, "ENERGY_DELEGATE_WATER_PREPARE 请委派子智能体打开节水卡片", delegatedPrepareComplete("WATER"));
  await runTurn(delegated.sessionId, "ENERGY_DELEGATE_RAIN_PREPARE 请委派子智能体打开雨水回用卡片", delegatedPrepareComplete("RAIN"));
  const delegatedDraft = await request<EnergySnapshot>("/api/energy" + delegatedQuery);
  assert.equal(delegatedDraft.waterSaving?.status, "choose");
  assert.equal(delegatedDraft.rainwater?.status, "choose");
  const delegatedEvents = await readToolEvents(delegated.sessionId, 0, 2);
  assert.deepEqual(delegatedEvents.toolNames, [], "The parent did not directly call either energy tool");
  assertWorkbenchCard(delegatedEvents.cards, "water-saving", foreignTaskId, delegatedDraft.waterSaving!.id);
  assertWorkbenchCard(delegatedEvents.cards, "rainwater", foreignTaskId, delegatedDraft.rainwater!.id);
  console.log("PASS a foreground child agent prepares native water-saving and rainwater cards in the owning chat.");

  for (const [provider, place] of Object.entries(precipitationScenarios)) {
    const beforeConsent = await rainfallFixture.requests();
    const locality = `广东省${place.city}`;
    const marker = `${precipitationMarker}_${provider}`;
    const streetAddress = "测试大道99号";
    const rainfallTask = await request<{ taskId: string }>("/api/energy/tasks", {});
    const rainfallQuery = `?task=${encodeURIComponent(rainfallTask.taskId)}`;
    const rainfallAgent = await request<{ sessionId: string }>("/api/energy/agent" + rainfallQuery, { model: "fixture" });
    const precipitationRoute = `/api/sessions/${rainfallAgent.sessionId}`;
    const rainfallRoute = `/api/energy/database/rainfall${rainfallQuery}`;
    const holdingsRoute = `${rainfallRoute}&q=${encodeURIComponent(locality)}`;
    const dataOfferRoute = "/api/energy/database/rainfall/acquisition" + rainfallQuery;
    const submitPrecipitation = async (choice: "decline" | "approve" | "reuse") => {
      const file = await request<{ path: string }>("/api/files/upload", { workspace, name: `项目地点-${provider}-${choice}.txt`,
        base64: Buffer.from(`项目地址：${locality}${streetAddress}`).toString("base64") }, 201);
      await request(precipitationRoute + "/messages", {
        text: `${marker}_${choice} 核对当前项目降水数据`, energySurveyFiles: [file.path],
      }, 202);
    };
    await submitPrecipitation("decline");
    const decline = await waitForRainfallQuestion(rainfallAgent.sessionId, locality, streetAddress);
    assert(!precipitationTurns.has(`${provider}_decline`), "The upload asks for consent before starting the agent conversation");
    assert.deepEqual(await rainfallFixture.requests(), beforeConsent);
    const pendingOffer = await request<{ offer: { locality: string; token: string } }>(dataOfferRoute);
    assert.equal(pendingOffer.offer.locality, locality);
    assert.deepEqual(await rainfallFixture.requests(), beforeConsent, "Checking an offer does not contact the data providers");
    await request(precipitationRoute + "/respond", { id: decline.id, answers: { [decline.question]: "暂不下载" } });
    await waitForTurn(rainfallAgent.sessionId, `${marker}_decline_COMPLETE`);
    assert.deepEqual(await rainfallFixture.requests(), beforeConsent, "Declining never triggers a lookup or download");
    assert.deepEqual((await request<{ items: unknown[] }>(holdingsRoute)).items, []);

    await submitPrecipitation("approve");
    const approve = await waitForRainfallQuestion(rainfallAgent.sessionId, locality, streetAddress);
    assert(!precipitationTurns.has(`${provider}_approve`));
    assert.deepEqual(await rainfallFixture.requests(), beforeConsent);
    await request(precipitationRoute + "/respond", { id: approve.id, answers: { [approve.question]: "搜索并下载" } });
    await waitForTurn(rainfallAgent.sessionId, `${marker}_approve_COMPLETE`);
    const afterConsent = await rainfallFixture.requests();
    const providerRequests = afterConsent.slice(beforeConsent.length).map(url => new URL(url));
    assert.deepEqual(providerRequests.slice(0, 3).map(url => url.hostname),
      ["www.wikidata.org", "www.wikidata.org", "power.larc.nasa.gov"]);
    assert(!providerRequests.some(url => decodeURIComponent(url.href).includes(streetAddress)));
    const stored = (await request<{ items: { id: string; city: string; completeYears: number[]; label: string; sourceUrl?: string }[] }>(holdingsRoute)).items;
    assert.equal(stored.length, 1);
    const [dataset] = stored;
    assert(dataset);
    assert.equal(dataset.city, locality);
    assert.equal(dataset.completeYears.length, 10);
    if (provider === "fallback") {
      const primaryAttempts = providerRequests.slice(2, 5);
      assert.equal(primaryAttempts.length, 3);
      assert.deepEqual(primaryAttempts.map(url => url.hostname), Array(3).fill("power.larc.nasa.gov"));
      assert.equal(new Set(primaryAttempts.map(url => url.href)).size, 1, "Retries must preserve the NASA location and date range");
      const archiveRequests = providerRequests.slice(5);
      assert(archiveRequests.every(url => url.hostname === "api.mirror-earth.com"));
      assert.deepEqual(archiveRequests.map(url => Number(url.searchParams.get("start_date")?.slice(0, 4))).sort(), dataset.completeYears);
      assert.match(dataset.label, /镜像地球 ERA5/u);
      assert.equal(dataset.sourceUrl, "https://mirror-earth.com/docs/open/get-started/4-history-api");
    } else {
      assert.equal(providerRequests.length, 3, "NASA success does not use the configured backup");
      assert.match(dataset.label, /NASA POWER/u);
      assert.match(dataset.sourceUrl ?? "", /^https:\/\/power\.larc\.nasa\.gov\//u);
    }
    const detail = await request<{ days: { date: string; mm: number }[] }>(`${rainfallRoute}&id=${encodeURIComponent(dataset.id)}&limit=1`);
    assert.deepEqual(detail.days, [{ date: `${dataset.completeYears[0]}-01-01`, mm: place.dailyRainfall }]);
    const rainfallSession = await request<SessionState>(precipitationRoute);
    assert(rainfallSession.recentNotices?.some(notice => notice.message?.includes(`已从降水数据库加载「${locality}」`)));
    assert(!JSON.stringify(rainfallSession).includes(mirrorEarthKey));
    assert.deepEqual(await request(dataOfferRoute), { offer: null });

    await submitPrecipitation("reuse");
    await waitForTurn(rainfallAgent.sessionId, `${marker}_reuse_COMPLETE`);
    assert.deepEqual(await rainfallFixture.requests(), afterConsent, "A subsequent upload reuses stored rainfall without a download");
  }
  const rainfallFile = (await readdir(path.join(home, "energy-proposals"), { withFileTypes: true, recursive: true }))
    .find(entry => entry.isFile() && entry.name === "rainfall.json");
  assert(rainfallFile, "The workspace has a persisted rainfall database");
  const rainfallContents = await readFile(path.join(rainfallFile.parentPath, rainfallFile.name), "utf8");
  assert.match(rainfallContents, /镜像地球 ERA5/u);
  assert(!rainfallContents.includes(mirrorEarthKey), "The provider key must not be stored in the rainfall database");
  console.log("PASS native survey upload obtains consent, stores NASA or domestic backup rainfall, and reuses it without another download.");

  const { taskId: lightingTaskId } = await request<{ taskId: string }>("/api/energy/tasks", {});
  const lightingQuery = `?task=${lightingTaskId}`;
  const lightingBinding = `/api/energy/agent${lightingQuery}`;
  const { sessionId: lightingSessionId } = await request<{ sessionId: string }>(lightingBinding, { model: "fixture" });
  await runTurn(lightingSessionId, "ENERGY_LIGHTING_prepare 请打开照明系统优化参数卡", lightingComplete("prepare"));
  const lightingReceipt = energyReceipts.get("energy-lighting-prepare");
  assert.equal(lightingReceipt?.status, "awaiting_confirmation");
  assert.equal(lightingReceipt?.taskId, lightingTaskId);
  const lightingStart = (await request<EnergySnapshot>(`/api/energy${lightingQuery}`)).lightingOptimization;
  assert(lightingStart);
  assert.equal(lightingStart.status, "choose");
  assert.equal(lightingStart.id, lightingReceipt?.operationId);
  assert.equal(lightingStart.result, undefined);
  const lightingEvents = await readToolEvents(lightingSessionId, 1);
  assert.deepEqual(lightingEvents.toolNames, [lightingToolName]);
  assertWorkbenchCard(lightingEvents.cards, "lighting-optimization", lightingTaskId, lightingStart.id);
  await runTurn(lightingSessionId, "ENERGY_LIGHTING_pending 请读取照明结果", lightingComplete("pending"));
  const lightingPending = energyReceipts.get("energy-lighting-pending");
  assert(lightingPending);
  assert.equal(lightingPending.status, "pending_confirmation");
  assert.equal(lightingPending.operationId, lightingStart.id);
  assert.equal(lightingPending.result, undefined);

  const lightingEndpoint = `/api/energy/lighting-optimization${lightingQuery}`;
  const lightingRequest = { id: lightingStart.id, lightingOptimizationRevision: lightingStart.revision };
  await request(lightingEndpoint, { ...lightingRequest, op: "confirm" }, 400);
  const lightingInputs = {
    baselineKwh: 400, electricityPrice: 0.8, targetKwh: 60,
    groups: [
      { id: "corridor", name: "走廊", count: 5, beforeW: 40, candidates: [
        { id: "efficient", name: "高效灯", afterW: 20, unitCost: 20, maxUnits: 2 },
        { id: "standard", name: "普通灯", afterW: 30, unitCost: 10 },
      ] },
      { id: "office", name: "办公室", count: 5, beforeW: 40, candidates: [
        { id: "office-led", name: "办公灯", afterW: 30, unitCost: 50 },
      ] },
    ],
  };
  const lightingReview = (await request<EnergySnapshot>(lightingEndpoint, {
    ...lightingRequest, op: "review", inputs: lightingInputs,
  })).lightingOptimization;
  assert(lightingReview);
  assert.equal(lightingReview.status, "review");
  assert.equal(lightingReview.result, undefined);
  const lightingDone = (await request<EnergySnapshot>(lightingEndpoint, {
    id: lightingReview.id, lightingOptimizationRevision: lightingReview.revision, op: "confirm",
  })).lightingOptimization;
  assert(lightingDone);
  assert.equal(lightingDone.status, "done");
  const lightingResult = lightingDone.result;
  assert(lightingResult);
  assert.equal(lightingResult.status, "optimal");
  assert.equal(lightingResult.investment, 199.72);
  assert.equal(lightingResult.equivalentHours, 1000);
  assert.equal(lightingResult.annualSavingKwh, 60);
  assert.equal(lightingResult.annualSavingCost, 48);
  assert.ok(Math.abs(lightingResult.beforeKw - 0.4) < 1e-8);
  assert.ok(Math.abs(lightingResult.afterKw - 0.34) < 1e-8);
  assert.deepEqual(lightingResult.rows.map(row => [row.groupId, row.id, row.quantity]), [
    ["corridor", "efficient", 2], ["corridor", "standard", 2],
  ]);
  await runTurn(lightingSessionId, "ENERGY_LIGHTING_result 请读取已确认的照明系统优化结果", lightingComplete("result"));
  const lightingRead = energyReceipts.get("energy-lighting-result");
  assert(lightingRead);
  assert.equal(lightingRead.status, "completed");
  assert.equal(lightingRead.taskId, lightingTaskId);
  assert.equal(lightingRead.operationId, lightingStart.id);
  assert.deepEqual(lightingRead.result, lightingResult);
  await runTurn(lightingSessionId, "ENERGY_LIGHTING_foreign 读取其他任务的照明结果", lightingComplete("foreign"));
  assert.equal((await request<EnergySnapshot>(`/api/energy?task=${foreignTaskId}`)).lightingOptimization, undefined);
  console.log("PASS the agent prepares a native lighting card, waits for confirmation, and reads the scope-bound minimum-investment combination.");

  const { taskId: monitoringTaskId } = await request<{ taskId: string }>("/api/energy/tasks", {});
  const monitoringQuery = `?task=${monitoringTaskId}`;
  const monitoringBinding = `/api/energy/agent${monitoringQuery}`;
  const { sessionId: monitoringSessionId } = await request<{ sessionId: string }>(monitoringBinding, { model: "fixture" });
  await runTurn(monitoringSessionId, "ENERGY_MONITORING_prepare 请打开能源监测平台系统参数卡", monitoringComplete("prepare"));
  const monitoringReceipt = energyReceipts.get("energy-monitoring-prepare");
  const monitoringStart = (await request<EnergySnapshot>(`/api/energy${monitoringQuery}`)).monitoringPlatform;
  assert(monitoringStart);
  assert.equal(monitoringStart.status, "choose");
  assert.equal(monitoringStart.result, undefined);
  assert.equal(monitoringReceipt?.status, "awaiting_confirmation");
  assert.equal(monitoringReceipt?.taskId, monitoringTaskId);
  assert.equal(monitoringReceipt?.operationId, monitoringStart.id);
  const monitoringEvents = await readToolEvents(monitoringSessionId, 1);
  assert.deepEqual(monitoringEvents.toolNames, [monitoringToolName]);
  assertWorkbenchCard(monitoringEvents.cards, "monitoring-platform", monitoringTaskId, monitoringStart.id);

  await runTurn(monitoringSessionId, "ENERGY_MONITORING_pending 请读取能源监测平台结果", monitoringComplete("pending"));
  const monitoringPending = energyReceipts.get("energy-monitoring-pending");
  assert.equal(monitoringPending?.status, "pending_confirmation");
  assert.equal(monitoringPending?.result, undefined);
  const monitoringEndpoint = `/api/energy/monitoring-platform${monitoringQuery}`;
  const monitoringRequest = { id: monitoringStart.id, monitoringPlatformRevision: monitoringStart.revision };
  await request(monitoringEndpoint, { ...monitoringRequest, op: "confirm" }, 400);
  const monitoringInputs = {
    meterRows: [
      { id: "meter1", target: 12, installed: 8 }, { id: "meter2", target: 2, installed: 2 }, { id: "meter3" },
      { id: "meter4", target: 4, installed: 5 }, { id: "meter5" }, { id: "meter6" },
      { id: "meter7", target: "na", installed: "na" }, { id: "meter8" },
    ],
    existingMeters: { water: 9 },
    connectedMeters: { electric: 6, water: 3 },
    investment: { mode: "itemized", items: [
      { id: "monitorSoftwareCount", quantity: 1, unitCost: 1200 }, { id: "monitorServerCount", quantity: 1, unitCost: 600 },
      { id: "monitorGatewayCount", quantity: 2, unitCost: 100 }, { id: "monitorNewElectricMeters", quantity: 3, unitCost: 80 },
      { id: "monitorNewWaterMeters", quantity: 0 }, { id: "monitorCable", quantity: 35.5, unitCost: 4 },
    ] },
  };
  const monitoringReview = (await request<EnergySnapshot>(monitoringEndpoint, {
    ...monitoringRequest, op: "review", inputs: monitoringInputs,
  })).monitoringPlatform;
  assert(monitoringReview);
  assert.equal(monitoringReview.status, "review");
  assert.equal(monitoringReview.result, undefined);
  const monitoringDone = (await request<EnergySnapshot>(monitoringEndpoint, {
    id: monitoringReview.id, monitoringPlatformRevision: monitoringReview.revision, op: "confirm",
  })).monitoringPlatform;
  assert.equal(monitoringDone?.status, "done");
  const monitoringResult = monitoringDone?.result;
  assert(monitoringResult);
  const electricityMeter = monitoringResult.meterRows.find(row => row.id === "meter1");
  assert(electricityMeter?.coveragePct != null && Math.abs(electricityMeter.coveragePct - 800 / 12) < 1e-8);
  assert.equal(electricityMeter?.gap, 4);
  const waterMeter = monitoringResult.meterRows.find(row => row.id === "meter4");
  assert.equal(waterMeter?.coveragePct, 125);
  assert.equal(waterMeter?.gap, 0);
  assert.equal(monitoringResult.meterRows.find(row => row.id === "meter7")?.gap, null);
  assert.equal(monitoringResult.existingMeters.electric, 10);
  assert.equal(monitoringResult.existingMeters.water, 9);
  assert.equal(monitoringResult.investment.total, 2382);
  assert.equal(monitoringResult.investment.items.find(item => item.id === "monitorNewWaterMeters")?.subtotal, 0);
  await runTurn(monitoringSessionId, "ENERGY_MONITORING_result 请读取已确认的能源监测平台结果", monitoringComplete("result"));
  const monitoringRead = energyReceipts.get("energy-monitoring-result");
  assert.equal(monitoringRead?.status, "completed");
  assert.equal(monitoringRead?.taskId, monitoringTaskId);
  assert.deepEqual(monitoringRead?.result, monitoringResult);
  await runTurn(monitoringSessionId, "ENERGY_MONITORING_foreign 读取其他任务的能源监测平台结果", monitoringComplete("foreign"));
  assert.equal((await request<EnergySnapshot>(`/api/energy?task=${foreignTaskId}`)).monitoringPlatform, undefined);
  console.log("PASS the agent prepares a monitoring platform card and reads scope-bound metering gaps and investment after confirmation.");

  const { sessionId: standaloneSolarSessionId } = await request<{ sessionId: string }>("/api/sessions", {
    model: "fixture", mode: "full", team: "off",
  }, 201);
  await request(`/api/sessions/${standaloneSolarSessionId}/messages`, { text: solarTurns.standalone }, 202);
  await chooseProject(standaloneSolarSessionId, "新建空白任务");
  await waitForTurn(standaloneSolarSessionId, solarComplete("standalone"));
  const standaloneSolarReceipt = solarReceipts.get("standalone");
  assert(standaloneSolarReceipt?.taskId && standaloneSolarReceipt.operationId);
  assert.equal(standaloneSolarReceipt.status, "awaiting_confirmation");
  assert.equal(standaloneSolarReceipt.result, undefined);
  const standaloneSolarEvents = await readToolEvents(standaloneSolarSessionId, 1);
  assert.deepEqual(standaloneSolarEvents.toolNames, [solarToolName]);
  assertWorkbenchCard(standaloneSolarEvents.cards, "solar-pv", standaloneSolarReceipt.taskId, standaloneSolarReceipt.operationId);
  assert.equal((await request<EnergySnapshot>(`/api/energy?task=${standaloneSolarReceipt.taskId}`)).solarPv?.status, "choose");

  const { taskId: solarTaskId } = await request<{ taskId: string }>("/api/energy/tasks", {});
  const solarQuery = `?task=${solarTaskId}`;
  const solarSnapshotRoute = `/api/energy${solarQuery}`;
  const solarBinding = `/api/energy/agent${solarQuery}`;
  const savedSolarSurvey = await request<EnergySnapshot>(`/api/energy/survey-save${solarQuery}`, {
    revision: 0, values: { projectName: solarProjectName, solarRoofCapacityKw: "10", solarRoofUnitCost: "2" },
  });
  const { sessionId: selectedSolarSessionId } = await request<{ sessionId: string }>("/api/sessions", {
    model: "fixture", mode: "full", team: "off",
  }, 201);
  await request(`/api/sessions/${selectedSolarSessionId}/messages`, { text: solarTurns.standalone }, 202);
  await chooseProject(selectedSolarSessionId, solarProjectName);
  await waitForTurn(selectedSolarSessionId, solarComplete("standalone"));
  assert.equal(solarReceipts.get("standalone")?.taskId, solarTaskId);
  assert.equal((await request<EnergySnapshot>(solarSnapshotRoute)).solarPv?.inputs.solarRoofCapacityKw, "10");
  const { sessionId: namedSolarSessionId } = await request<{ sessionId: string }>("/api/sessions", {
    model: "fixture", mode: "full", team: "off",
  }, 201);
  const catalogBeforeNamedSolar = await request("/api/energy/tasks");
  await runTurn(namedSolarSessionId, solarTurns.named, solarComplete("named"));
  const namedSolar = (await request<EnergySnapshot>(solarSnapshotRoute)).solarPv;
  assert.equal(solarReceipts.get("named")?.taskId, solarTaskId);
  assert.equal(namedSolar?.status, "choose");
  assert.equal(namedSolar.inputs.solarRoofCapacityKw, "10");
  assert.equal(namedSolar.inputs.solarRoofUnitCost, "2");
  assert.equal(namedSolar.result, undefined);
  assert.deepEqual(await request("/api/energy/tasks"), catalogBeforeNamedSolar,
    "Naming an existing task in an unbound session does not create a blank task.");
  const { sessionId: solarSessionId } = await request<{ sessionId: string }>(solarBinding, { model: "fixture" });
  const solarCatalog = await request("/api/energy/tasks");
  await runTurn(solarSessionId, solarTurns.prepare, solarComplete("prepare"));
  const solarReceipt = solarReceipts.get("prepare");
  const solarStart = (await request<EnergySnapshot>(solarSnapshotRoute)).solarPv;
  assert(solarStart);
  assert.equal(solarStart.status, "choose");
  assert.equal(solarStart.result, undefined);
  assert.equal(solarStart.inputs.solarRoofCapacityKw, "10");
  assert.equal(solarStart.inputs.solarRoofUnitCost, "2");
  assert.equal(solarReceipt?.status, "awaiting_confirmation");
  assert.equal(solarReceipt?.taskId, solarTaskId);
  assert.equal(solarReceipt?.operationId, solarStart.id);
  assert.deepEqual(await request("/api/energy/tasks"), solarCatalog, "A task-bound PV tool uses that project");
  const solarEvents = await readToolEvents(solarSessionId, 1);
  assert.deepEqual(solarEvents.toolNames, [solarToolName]);
  assertWorkbenchCard(solarEvents.cards, "solar-pv", solarTaskId, solarStart.id);

  await runTurn(solarSessionId, solarTurns.pending, solarComplete("pending"));
  assert.equal(solarReceipts.get("pending")?.status, "pending_confirmation");
  assert.equal(solarReceipts.get("pending")?.result, undefined);
  const solarEndpoint = `/api/energy/solar-pv${solarQuery}`;
  const solarInitial = { id: solarStart.id, solarPvRevision: solarStart.revision };
  await request(solarEndpoint, { ...solarInitial, op: "confirm" }, 400);
  await request(solarEndpoint, { ...solarInitial, op: "review", inputs: { solarInvestment: "1" } }, 400);
  const solarInputs = {
    solarRoofCapacityKw: "40", solarRoofUnitCost: "1.9",
    solarGroundCapacityKw: "30", solarGroundUnitCost: "2.7",
    solarWallCapacityKw: "20", solarWallUnitCost: "3.5",
    solarEquivalentHours: "1200", solarSelfUsePct: "80",
  };
  const solarIncomplete = (await request<EnergySnapshot>(solarEndpoint, {
    ...solarInitial, op: "review", inputs: { ...solarInputs, solarWallUnitCost: "" },
  })).solarPv;
  assert(solarIncomplete);
  assert.equal(solarIncomplete.status, "review");
  assert.equal(solarIncomplete.preview?.status, "partial");
  assert.equal(solarIncomplete.preview.calculations.solarInvestmentUsed?.value, null);
  assert(solarIncomplete.preview.calculations.solarInvestmentUsed?.missing.includes("solarWallUnitCost"));
  const solarReview = (await request<EnergySnapshot>(solarEndpoint, {
    id: solarIncomplete.id, solarPvRevision: solarIncomplete.revision, op: "review", inputs: solarInputs,
  })).solarPv;
  assert.equal(solarReview?.status, "review");
  assert.equal(solarReview?.result, undefined);
  assert.equal(solarReview.preview?.calculations.solarInvestmentUsed?.value, 227000);
  await request(solarEndpoint, { ...solarInitial, op: "confirm" }, 409);
  const solarAfterConfirm = await request<EnergySnapshot>(solarEndpoint, {
    id: solarReview.id, solarPvRevision: solarReview.revision, op: "confirm",
  });
  const solarDone = solarAfterConfirm.solarPv;
  assert.equal(solarDone?.status, "done");
  const solarResult = solarDone.result;
  assert(solarResult);
  assert.equal(solarResult.calculations.solarCapacityKw?.value, 90);
  assert.equal(solarResult.calculations.solarGenerationKwh?.value, 108000);
  assert.equal(solarResult.calculations.solarSelfUseKwh?.value, 86400);
  assert.deepEqual(["solarRoofInvestment", "solarGroundInvestment", "solarWallInvestment", "solarInvestmentUsed"]
    .map(field => solarResult.calculations[field]?.value), [76000, 81000, 70000, 227000]);
  assert.deepEqual(solarAfterConfirm.state.values, savedSolarSurvey.state.values, "Confirming the tool must not rewrite saved project survey data");
  await runTurn(solarSessionId, solarTurns.result, solarComplete("result"));
  assert.equal(solarReceipts.get("result")?.status, "completed");
  assert.equal(solarReceipts.get("result")?.taskId, solarTaskId);
  assert.equal(solarReceipts.get("result")?.operationId, solarStart.id);
  assert.deepEqual(solarReceipts.get("result")?.result, solarResult);
  await runTurn(solarSessionId, solarTurns.foreign, solarComplete("foreign"));
  assert.equal((await request<EnergySnapshot>(`/api/energy?task=${foreignTaskId}`)).solarPv, undefined);
  console.log("PASS the agent opens PV from natural-language chat, confirms a three-placement calculation, and preserves the project's survey.");

  const assertTransformerResult = (result: TransformerResult) => {
    assert.equal(result.status, "complete");
    for (const [field, expected] of Object.entries({
      transformerAuditTotalSavingKwh: 1700,
      transformerAuditSavingCoal: 0.17,
      transformerAuditSavingCarbon: 0.85,
      transformerAuditSavingCost: 1020,
      transformerRefLossBeforeKwh: 4000,
      transformerRefLossAfterKwh: 2400,
      transformerRefSavingKwh: 1600,
      transformerRefIdleSavingKwh: 800,
      transformerRefLoadSavingKwh: 800,
      transformerAuditSavingDeltaKwh: 100,
      transformerVerifiedLoadPct: 75,
      transformerLossBefore: 7000,
      transformerLossAfter: 4400,
      transformerSavingKwh: 2600,
      transformerBasisSavingKwh: 2600,
      transformerBasisSavingCoal: 0.26,
      transformerBasisSavingCarbon: 1.3,
      transformerInvestmentUsed: 54321.25,
    })) {
      const value = result.calculations[field]?.value;
      assert(typeof value === "number" && Math.abs(value - expected) < 1e-8, `${field}: expected ${expected}, received ${value}`);
    }
  };

  const { sessionId: directTransformerSessionId } = await request<{ sessionId: string }>("/api/sessions", {
    model: "fixture", mode: "full", team: "off",
  }, 201);
  const catalogBeforeDirectTransformer = await request("/api/energy/tasks");
  await runTurn(directTransformerSessionId, transformerTurns.direct, transformerComplete("direct"));
  assert(directTransformerResult);
  assertTransformerResult(directTransformerResult);
  const directTransformerEvents = await readToolEvents(directTransformerSessionId, 1);
  assert.deepEqual(directTransformerEvents.toolNames, [transformerToolName]);
  assert.deepEqual(directTransformerEvents.cards, []);
  assert.deepEqual(await request("/api/energy/tasks"), catalogBeforeDirectTransformer);

  const { taskId: transformerTaskId } = await request<{ taskId: string }>("/api/energy/tasks", {});
  const transformerQuery = `?task=${transformerTaskId}`;
  const transformerSnapshotRoute = `/api/energy${transformerQuery}`;
  const transformerBinding = `/api/energy/agent${transformerQuery}`;
  const savedTransformerSurvey = await request<EnergySnapshot>(`/api/energy/survey-save${transformerQuery}`, {
    revision: 0,
    values: { projectName: "变压器能效提升测算回归测试项目", transformerRetrofitCount: "1", transformerInvestment: "48000" },
  });
  const { sessionId: transformerSessionId } = await request<{ sessionId: string }>(transformerBinding, { model: "fixture" });
  const transformerCatalog = await request("/api/energy/tasks");
  await runTurn(transformerSessionId, transformerTurns.prepare, transformerComplete("prepare"));
  const transformerReceipt = transformerReceipts.get("prepare");
  const transformerStart = (await request<EnergySnapshot>(transformerSnapshotRoute)).transformerEfficiency;
  assert(transformerStart);
  assert.equal(transformerStart.status, "choose");
  assert.equal(transformerStart.result, undefined);
  assert.equal(transformerStart.inputs.transformerRetrofitCount, "1");
  assert.equal(transformerStart.inputs.transformerInvestment, "48000");
  assert.equal(transformerReceipt?.status, "awaiting_confirmation");
  assert.equal(transformerReceipt.taskId, transformerTaskId);
  assert.equal(transformerReceipt.operationId, transformerStart.id);
  assert.deepEqual(await request("/api/energy/tasks"), transformerCatalog);
  const transformerEvents = await readToolEvents(transformerSessionId, 1);
  assert.deepEqual(transformerEvents.toolNames, [transformerToolName]);
  assertWorkbenchCard(transformerEvents.cards, "transformer-efficiency", transformerTaskId, transformerStart.id);

  await runTurn(transformerSessionId, transformerTurns.directInProject, transformerComplete("directInProject"));
  assert.deepEqual((await request<EnergySnapshot>(transformerSnapshotRoute)).transformerEfficiency, transformerStart);
  await runTurn(transformerSessionId, transformerTurns.pending, transformerComplete("pending"));
  assert.equal(transformerReceipts.get("pending")?.status, "pending_confirmation");
  assert.equal(transformerReceipts.get("pending")?.result, undefined);
  const transformerEndpoint = `/api/energy/transformer-efficiency${transformerQuery}`;
  const transformerInitial = { id: transformerStart.id, transformerEfficiencyRevision: transformerStart.revision };
  await request(transformerEndpoint, { ...transformerInitial, op: "confirm" }, 400);
  await request(transformerEndpoint, { ...transformerInitial, op: "review", inputs: { transformerBaseUnitCost: "1" } }, 400);
  const transformerIncomplete = (await request<EnergySnapshot>(transformerEndpoint, {
    ...transformerInitial, op: "review", inputs: { ...transformerInputs, transformerInBaseline: "待核", transformerInvestment: "" },
  })).transformerEfficiency;
  assert(transformerIncomplete?.preview);
  assert.equal(transformerIncomplete.status, "review");
  assert.equal(transformerIncomplete.result, undefined);
  assert.equal(transformerIncomplete.preview.status, "partial");
  assert.equal(transformerIncomplete.preview.calculations.transformerAuditTotalSavingKwh?.value, 1700);
  assert.equal(transformerIncomplete.preview.calculations.transformerRefSavingKwh?.value, 1600);
  assert.equal(transformerIncomplete.preview.calculations.transformerBasisSavingKwh?.value, null);
  assert.equal(transformerIncomplete.preview.calculations.transformerInvestmentUsed?.value, null);
  assert(transformerIncomplete.preview.calculations.transformerInvestmentUsed?.missing.includes("transformerInvestment"));

  const transformerExcluded = (await request<EnergySnapshot>(transformerEndpoint, {
    id: transformerIncomplete.id, transformerEfficiencyRevision: transformerIncomplete.revision,
    op: "review", inputs: { ...transformerInputs, transformerInBaseline: "否" },
  })).transformerEfficiency;
  assert(transformerExcluded?.preview);
  assert.equal(transformerExcluded.preview.calculations.transformerSavingKwh?.value, 2600);
  assert.deepEqual(["transformerBasisSavingKwh", "transformerBasisSavingCoal", "transformerBasisSavingCarbon"]
    .map(field => transformerExcluded.preview?.calculations[field]?.value), [0, 0, 0]);

  const transformerReview = (await request<EnergySnapshot>(transformerEndpoint, {
    id: transformerExcluded.id, transformerEfficiencyRevision: transformerExcluded.revision, op: "review", inputs: transformerInputs,
  })).transformerEfficiency;
  assert(transformerReview?.preview);
  assert.equal(transformerReview.result, undefined);
  assertTransformerResult(transformerReview.preview);
  await request(transformerEndpoint, { ...transformerInitial, op: "confirm" }, 409);
  const transformerAfterConfirm = await request<EnergySnapshot>(transformerEndpoint, {
    id: transformerReview.id, transformerEfficiencyRevision: transformerReview.revision, op: "confirm",
  });
  const transformerDone = transformerAfterConfirm.transformerEfficiency;
  assert.equal(transformerDone?.status, "done");
  const transformerResult = transformerDone.result;
  assert(transformerResult);
  assertTransformerResult(transformerResult);
  assert.deepEqual(transformerAfterConfirm.state.values, savedTransformerSurvey.state.values);
  await runTurn(transformerSessionId, transformerTurns.result, transformerComplete("result"));
  assert.equal(transformerReceipts.get("result")?.status, "completed");
  assert.equal(transformerReceipts.get("result")?.taskId, transformerTaskId);
  assert.equal(transformerReceipts.get("result")?.operationId, transformerStart.id);
  assert.deepEqual(transformerReceipts.get("result")?.result, transformerResult);
  await runTurn(transformerSessionId, transformerTurns.foreign, transformerComplete("foreign"));
  assert.equal((await request<EnergySnapshot>(`/api/energy?task=${foreignTaskId}`)).transformerEfficiency, undefined);
  console.log("PASS the agent directly calculates transformer efficiency or opens a native card, separates audit and reviewed values, and preserves project data.");

  await closeGateway();
  await startGateway();
  assert.equal((await request<{ sessionId: string }>(bindingRoute)).sessionId, linked.sessionId);
  assertWorkbenchCard((await request<SessionState>(`/api/sessions/${sessionId}`)).energyWorkbenchCards,
    "water-saving", handoff!.taskId, waterSaving!.id);
  for (const { sessionId, taskId, operationId } of standaloneRainCards) {
    assertWorkbenchCard((await request<SessionState>(`/api/sessions/${sessionId}`)).energyWorkbenchCards, "rainwater", taskId, operationId);
    assert.equal((await request<EnergySnapshot>(`/api/energy?task=${taskId}`)).rainwater?.status, "choose");
  }
  const restoredLinkedCards = (await request<SessionState>(`/api/sessions/${linked.sessionId}`)).energyWorkbenchCards;
  assert.equal(restoredLinkedCards?.length, 1);
  assertWorkbenchCard(restoredLinkedCards, "rainwater", energyTaskId, latestLinkedRainId);
  const restoredDelegatedCards = (await request<SessionState>(`/api/sessions/${delegated.sessionId}`)).energyWorkbenchCards;
  assert.equal(restoredDelegatedCards?.length, 1);
  assertWorkbenchCard(restoredDelegatedCards, "rainwater", foreignTaskId, delegatedDraft.rainwater!.id);
  await runTurn(linked.sessionId, "ENERGY_REJECT_FOREIGN_TASK_read_result 尝试读取另一任务的雨水结果", rejectedComplete);
  await runTurn(linked.sessionId, "ENERGY_READ_BOTH_RESTORED 请再读取已确认的两项节水测算结果", energyReadComplete);
  assert.equal(energyReceipts.get(`energy-read_result-${toolName}-restored`)?.result?.investment, 3202.5);
  assert.equal(energyReceipts.get(`energy-read_result-${rainwaterToolName}-restored`)?.result?.investment, 53344);
  assert.deepEqual((await request<SessionState>(`/api/sessions/${linked.sessionId}`)).energyWorkbenchCards, restoredLinkedCards);
  assert.equal((await request<{ sessionId: string }>(lightingBinding)).sessionId, lightingSessionId);
  assertWorkbenchCard((await request<SessionState>(`/api/sessions/${lightingSessionId}`)).energyWorkbenchCards,
    "lighting-optimization", lightingTaskId, lightingStart.id);
  await runTurn(lightingSessionId, "ENERGY_LIGHTING_restored 重启后读取已确认的照明系统优化结果", lightingComplete("restored"));
  assert.deepEqual(energyReceipts.get("energy-lighting-restored")?.result, lightingResult);
  assert.equal((await request<{ sessionId: string }>(monitoringBinding)).sessionId, monitoringSessionId);
  assertWorkbenchCard((await request<SessionState>(`/api/sessions/${monitoringSessionId}`)).energyWorkbenchCards,
    "monitoring-platform", monitoringTaskId, monitoringStart.id);
  await runTurn(monitoringSessionId, "ENERGY_MONITORING_restored 重启后读取已确认的能源监测平台结果", monitoringComplete("restored"));
  assert.deepEqual(energyReceipts.get("energy-monitoring-restored")?.result, monitoringResult);
  assertWorkbenchCard((await request<SessionState>(`/api/sessions/${standaloneSolarSessionId}`)).energyWorkbenchCards,
    "solar-pv", standaloneSolarReceipt.taskId, standaloneSolarReceipt.operationId);
  assert.equal((await request<{ sessionId: string }>(solarBinding)).sessionId, solarSessionId);
  assertWorkbenchCard((await request<SessionState>(`/api/sessions/${solarSessionId}`)).energyWorkbenchCards,
    "solar-pv", solarTaskId, solarStart.id);
  await runTurn(solarSessionId, solarTurns.restored, solarComplete("restored"));
  assert.deepEqual(solarReceipts.get("restored")?.result, solarResult);
  assert.deepEqual((await request<EnergySnapshot>(solarSnapshotRoute)).state.values, savedSolarSurvey.state.values);
  contextualSolarTaskId = solarTaskId;
  for (const [prior, followUp] of [["formula", "afterFormula"], ["investment", "afterInvestment"]] as const) {
    await runTurn(solarSessionId, solarTurns[prior], solarComplete(prior));
    await runTurn(solarSessionId, solarTurns[followUp], solarComplete(followUp));
    const receipt = solarReceipts.get(followUp);
    assert.equal(receipt?.status, "awaiting_confirmation");
    assert.equal(receipt.taskId, solarTaskId);
    assert(receipt.operationId);
    assertWorkbenchCard((await request<SessionState>("/api/sessions/" + solarSessionId)).energyWorkbenchCards,
      "solar-pv", solarTaskId, receipt.operationId);
    const pendingCard = (await request<EnergySnapshot>(solarSnapshotRoute)).solarPv;
    assert(pendingCard);
    assert.equal(pendingCard.id, receipt.operationId);
    assert.equal(pendingCard.status, "choose");
    assert.equal(pendingCard.result, undefined);
    assert.deepEqual(pendingCard.previousResult?.result, solarResult);
  }
  console.log("PASS Web opens the PV parameter card after the original contextual prompts and retains the confirmed result.");
  assert.equal((await request<{ sessionId: string }>(transformerBinding)).sessionId, transformerSessionId);
  assertWorkbenchCard((await request<SessionState>(`/api/sessions/${transformerSessionId}`)).energyWorkbenchCards,
    "transformer-efficiency", transformerTaskId, transformerStart.id);
  await runTurn(transformerSessionId, transformerTurns.restored, transformerComplete("restored"));
  assert.deepEqual(transformerReceipts.get("restored")?.result, transformerResult);
  assert.deepEqual((await request<EnergySnapshot>(transformerSnapshotRoute)).state.values, savedTransformerSurvey.state.values);
  await testSurveyCompletion();
  await testCoefficients();
  console.log("PASS energy restores the standard task session after restart, keeps the editor's text private, and rejects a different task's results.");
} finally {
  await closeGateway();
  await account.close();
  if (model.listening) {
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
  }
  const cleanup = await realpath(temp);
  if (path.dirname(cleanup) !== tempBase) throw new Error("Unexpected path for the temporary water-saving fixture");
  await rm(cleanup, { recursive: true, force: true });
}
