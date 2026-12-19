import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { Window } from "happy-dom";
import { createEnergyUI } from "../web/energy.js";
import { createEnergyFinanceUI } from "../web/energy-finance.js";
import { createEnergyRainwaterCard } from "../web/energy-rainwater.js";
import { isEnergyReportRequest } from "../web/energy-outline.js";

const window = new Window({ url: "http://offline-energy.test/" });
globalThis.window = window;
globalThis.document = window.document;
const { Event, File, InputEvent, MouseEvent, KeyboardEvent } = window;
let pollProposal;
window.setInterval = callback => { pollProposal = callback; return 1; };
const root = document.querySelector("body").appendChild(document.createElement("section"));
const paragraph = (id, style, parts, formulas) => ({ kind: "paragraph", id, style, parts, formulas });
const template = {
  title: "合同能源管理项目前期方案",
  fields: [
    { id: "area", label: "建筑面积", unit: "㎡", classification: "input", emptyDisplay: "0" },
    { id: "factor", label: "单位面积耗电量", unit: "kWh/㎡", classification: "input" },
    { id: "total", label: "年度用电量", unit: "kWh", automatic: true, classification: "calculated" },
    { id: "waterTargetPct", label: "雨水回收目标节水率", unit: "%", classification: "input" },
    { id: "proposalWaterTargetPct", label: "节水率目标", unit: "%", automatic: true, classification: "calculated" },
    { id: "solarMountType", label: "光伏铺设位置", classification: "input" },
  ],
  blocks: [
    paragraph("p0", "title", ["合同能源管理项目前期方案"]),
    paragraph("p1", "h1", ["一、节能潜力"]),
    paragraph("p2", "p", ["建筑面积 ", { field: "area" }, " ㎡；年度用电量 ", { field: "total" }, " kWh。"], ["total"]),
    paragraph("p3", "p", ["照明 120 kWh，空调 250 kWh。"]),
    { id: "t0", kind: "table", rows: [[
      [paragraph("t0-r0-c0-p0", "p", ["面积 ", { field: "area" }])],
      [paragraph("t0-r0-c1-p0", "p", ["目标节水率", { field: "proposalWaterTargetPct" }, "%"])],
    ]] },
    { id: "tBenchmark", kind: "table", cellSpans: [[[1, 2], [2, 1]], [[1, 0], [1, 1], [1, 1]]], rows: [
      [[paragraph("tBenchmark-r0-c0-p0", "p", ["区域"])], [paragraph("tBenchmark-r0-c1-p0", "p", ["定额"])]],
      [[paragraph("tBenchmark-r1-c0-p0", "p", [""])], [paragraph("tBenchmark-r1-c1-p0", "p", ["基准值"])], [paragraph("tBenchmark-r1-c2-p0", "p", ["引导值"])]],
    ] },
    paragraph("p4", "h2", ["1.1 设备清单"]),
    paragraph("p5", "h3", ["1.1.1 运行资料"]),
    paragraph("p6", "h1", ["2 实施安排"]),
    paragraph("p155", "p", ["节水率目标为", { field: "waterTargetPct" }, "%。"], ["proposalWaterTargetPct"]),
  ],
};
const products = [{ id: "EX-L01", type: "LED 筒灯", image: "/energy/product-ex-l01.jpg", parameters: [{ label: "功率", value: "10 W" }], usage: "办公走廊", source: "示例规格" }];
const snapshots = new Map();
let testRecommendation, testCardOffer = false;
const archivedDocuments = new Map();
const taskCatalogs = new Map();
const measurePack = JSON.parse(await readFile(new URL("../src/energy/energy-measures.json", import.meta.url), "utf8"));
let estimateCalls=[];
const measureEstimateMock={kind:"light",mode:"初算",formula:"同一范围节电",carrier:"electricity",
  fields:[{id:"power",label:"功率",max:100},{id:"price",label:"电价",max:999}]};
const buildingPacks = JSON.parse(await readFile(new URL("../src/energy/office-building-type-packs.json", import.meta.url), "utf8"));
const buildingEntries = Object.entries(buildingPacks).map(([id, pack]) => ({ id, label: pack.label,
  entryLabel: pack.entryLabel ?? `${pack.label}合同能源管理` }));
const productCatalogs = new Map();
const rainfallCatalog = [];
const rainfallOffer = { locality: "福建省宁德市", token: "fixture-rainfall-offer" };
let rainfallDownloadFailed = false;
const weatherCatalog = [];
let weatherDownloadFailed = false;
const baselineHistory = new Map();
const addedTask = "4e614d31-d03f-425b-ba4c-87428edc54ea";
const freshTask = "a018069f-48b5-4d69-98fe-1abd591d2a98";
const calls = [];
let workspace = "C:\\项目 A";
const processingWorkspace = "C:\\数据处理验收";
const auditEvidence = { section: "用电统计", page: 20, quote: "单位面积耗电量为 17.2 kWh/㎡。" };
const auditRun = { id: "test-audit-run", name: "能源审计报告.pdf", status: "completed", revision: 3,
  fields: [{ fieldId: "area", label: "建筑面积", value: 900, status: "accepted", evidence: auditEvidence },
    { fieldId: "factor", label: "单位面积耗电量", value: 17.2, status: "accepted", evidence: auditEvidence }] };
let failAuditRefresh = false;
let formulaVersion = 1;
let isAdmin = true;
let cloudLoginExpired = false;
let monitoringBasisChanged = false;
let showSurveyReadiness = false;
const importRead = Promise.withResolvers();
const importModel = Promise.withResolvers();
const finishImport = Promise.withResolvers();
let activeImportId;
let extractionPhase = "reading";
const reportStarted = Promise.withResolvers();
const reportRetried = Promise.withResolvers();
const finishReport = Promise.withResolvers();
const editStarted = Promise.withResolvers();
const failEdit = Promise.withResolvers();
const chatProgressSignals = new Map();
let activeChat;
let retryingChapter = false;
let nextCalculation;
let nextSaveError;
const waterToolInputs = { baselineYear: 2025, meterScope: "测试办公楼", baselineM3: 4025, targetRatePct: 3, fixedCost: 600,
  contingencyRatePct: 5, toiletEnabled: false, faucetEnabled: false, leakEnabled: false, toilets: [], faucets: [], leaks: [], detectionAreas: [] };

function taskScope(id) {
  return workspace + "\0" + id;
}

function archives(taskId = "default") {
  const scope = taskScope(taskId);
  if (!archivedDocuments.has(scope)) archivedDocuments.set(scope, []);
  return archivedDocuments.get(scope);
}

function archiveHit(item) {
  return { id: 1, documentId: item.id, name: item.name, locator: "第 4 页 · 表 2", text: "建筑面积经核验为 815 ㎡。", fieldIds: ["area"], page: 4, enabled: item.enabled };
}

function calculations(values) {
  const missing = ["area", "factor"].filter(key => !values[key]);
  const product = Number(values.area) * Number(values.factor);
  const issues = product > 100_000 ? [{ message: "用电量超过统计范围，请核对建筑面积和单位面积耗电量。", fields: ["area", "factor"] }] : [];
  const missingLampInputs = ["lamp1Count", "lamp1UnitCost"].filter(key => !values[key]);
  return {
    total: { label: "年度用电量", unit: "kWh", expression: "建筑面积 × 单位面积耗电量", value: missing.length || issues.length ? null : product,
      missing, ...(issues.length ? { issues } : {}) },
    proposalWaterTargetPct: { label: "节水率目标", unit: "%", expression: "节水率目标＝目标节水率", value: values.waterTargetPct ? Number(values.waterTargetPct) : null,
      missing: values.waterTargetPct ? [] : ["waterTargetPct"], directInput: { field: "waterTargetPct", label: "目标节水率" } },
    lamp1Cost: { label: "平板灯设备投资", unit: "元", expression: "数量 × 含税单价", missing: missingLampInputs,
      value: missingLampInputs.length ? null : Number(values.lamp1Count) * Number(values.lamp1UnitCost) },
  };
}

function projectCalculation(values, projectDefaults = {}) {
  projectDefaults = { ...projectDefaults };
  const runoff = { "混凝土屋面": "0.85", "铺石子的平屋面": "0.65" }[values.rainCatchmentRoofType];
  const firstFlush = Number(values.rainConnectedRoofM2) > 0 ? String(Number(values.rainConnectedRoofM2) * 0.0025) : undefined;
  const faucetFlow = values.waterSavingFaucetSpecification === "洗面器水嘴二级无压力补偿" ? "6" : undefined;
  for (const [id, value, description, source] of [
    ["rainRunoffCoefficient", runoff, `${values.rainCatchmentRoofType}的径流系数初算值`, "MOHURD-SPONGE-CITY-2014-TABLE-4-3"],
    ["rainFirstFlushM3", firstFlush, `按实际接入 ${values.rainConnectedRoofM2} ㎡初算`, "GB-50400-2016-5.3.4-5.3.5"],
    ["waterSavingFaucetAfterLpm", faucetFlow, "二级水效的标准试验条件初算值", "GB-25501-2019-TABLE-1"],
  ]) {
    if (value && !values[id]?.trim()) projectDefaults[id] = { value, description, requiresVerification: true,
      sources: [{ label: source, url: "https://example.gov.cn/" + source }] };
  }
  if (projectDefaults.transformerOldModel) {
    const capacity = Number(values.transformerCapacity || projectDefaults.transformerCapacity.value);
    projectDefaults = { ...projectDefaults,
      transformerActualKva: { ...projectDefaults.transformerActualKva, value: String(capacity * Number(values.transformerLoadPct || 70) / 100) },
      transformerLoadPct: { ...projectDefaults.transformerLoadPct, value: String(values.transformerActualKva ? Number(values.transformerActualKva) / capacity * 100 : 70) },
    };
  }
  const linkedValues = Object.fromEntries(Object.entries(projectDefaults).flatMap(([id, item]) => values[id]?.trim() ? [] : [[id, item.value]]));
  const formulas = calculations({ ...values, ...linkedValues });
  if (projectDefaults.factor) formulas.total.adjustableInputs = ["factor"];
  if (projectDefaults.transformerOldModel) formulas.total.adjustableInputs = ["transformerLoadPct", "transformerActualKva"];
  if (formulaVersion > 1 && !values.waterTargetPct && formulas.total.value != null) {
    const estimate = formulas.total.value;
    Object.assign(formulas.total, { value: null, estimate, estimateBasis: "基准用量按台账初算，须核定统计边界。",
      displayValue: `初算 ${estimate.toLocaleString("zh-CN")}【待核】`, missing: ["waterTargetPct"] });
  }
  const surveyDerivedFieldIds = !values.previousYearWaterM3 && values.baselineYear === "2025" &&
    values.historyYear2 === "2024" && values.historyWaterM32 === "979" ? ["previousYearWaterM3"] : [];
  const surveyDerivedValues = {};
  if (values.baselineYear && values.baselineYear === values.historyYear1) {
    for (const [id, source] of [["waterM3", "historyWaterM31"], ["heatCost", "historyHeatCost1"]]) {
      if (values[id]?.trim() || !values[source]?.trim()) continue;
      surveyDerivedValues[id] = values[source];
      surveyDerivedFieldIds.push(id);
    }
  }
  return { calculations: formulas, projectDefaults, linkedValues, surveyDerivedFieldIds, surveyDerivedValues };
}

function snapshot(taskId = "default") {
  const scope = taskScope(taskId);
  const buildingType = taskCatalogs.get(workspace)?.find(task => task.id === taskId)?.buildingType;
  const typeFields = (buildingPacks[buildingType]?.fields ?? []).map(field => ({ ...field, group: "项目概况" }));
  if (!snapshots.has(scope)) snapshots.set(scope, {
    template, products, surveyFields: [
      { id: "area", label: "建筑面积", unit: "㎡", group: "项目概况", description: "填报与用电统计边界一致的建筑面积。" },
      { id: "factor", label: "单位面积耗电量", unit: "kWh/㎡", group: "能耗参数", description: "按同一统计期的用电量和面积核定。" },
      ...typeFields,
    ], surveySources: {},
    state: { revision: 0, values: {}, edits: {}, exhibits: [], messages: [], conflicts: [], sources: [], savedAt: null },
  });
  return snapshots.get(scope);
}

const heatSourceSettings = new Map();
const energy = createEnergyUI({ root, getWorkspace: () => workspace, getModels: () => [{ id: "fixture", label: "测试模型", available: true }], getSelectedModel: () => "fixture",
  api: async (route, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    const method = options?.method || "GET";
    const url = new URL(route, window.location.href);
    const { pathname } = url;
    const surface = url.searchParams.get("surface");
    url.searchParams.delete("surface");
    calls.push({ route: pathname + url.search, body, workspace, method, surface });
    const taskId = url.searchParams.get("task") || "default";
    if (pathname === "/api/data/processing") {
      assert.equal(url.searchParams.get("workspace"), workspace);
      assert.equal(url.searchParams.has("task"), false);
      assert.equal(method, "GET");
      if (workspace === processingWorkspace) return url.searchParams.get("id") === auditRun.id ? { run: auditRun } : { runs: [auditRun] };
      return { runs: [] };
    }
    if (pathname === "/api/energy/building-types") {
      assert.equal(method, "GET");
      return { items: structuredClone(buildingEntries) };
    }
    if (pathname === "/api/energy/tasks") {
      if (!taskCatalogs.has(workspace)) taskCatalogs.set(workspace, [{ id: "default", title: "原有任务" }]);
      const tasks = taskCatalogs.get(workspace);
      if (method !== "POST") return { tasks: structuredClone(tasks) };
      const id = !tasks.length ? freshTask : tasks.some(task => task.id === addedTask) ? randomUUID() : addedTask;
      if (body?.buildingType) assert(Object.hasOwn(buildingPacks, body.buildingType), "A new task must use an available building type.");
      tasks.push({ id, title: "任务 1", ...(body?.buildingType && { buildingType: body.buildingType }) });
      return { tasks: structuredClone(tasks), taskId: id };
    }
    if (pathname.startsWith("/api/energy/tasks/")) {
      const id = pathname.split("/").at(-1);
      const tasks = taskCatalogs.get(workspace);
      const index = tasks.findIndex(task => task.id === id);
      assert(index >= 0);
      if (method === "PATCH") tasks[index].title = body.title;
      else {
        assert.equal(method, "DELETE");
        tasks.splice(index, 1);
        snapshots.delete(taskScope(id));
        archivedDocuments.delete(taskScope(id));
      }
      return { tasks: structuredClone(tasks) };
    }
    if (pathname === "/api/energy") {
      assert(taskCatalogs.get(workspace)?.some(task => task.id === taskId), "The workbench should only load an existing task.");
      if (workspace === processingWorkspace && failAuditRefresh) {
        failAuditRefresh = false;
        throw new Error("调研报告读取暂时失败。");
      }
    }
    const current = snapshot(taskId), state = current.state;
    const privateSnapshot = () => structuredClone({ ...current, ...projectCalculation(state.values, current.projectDefaults) });
    const publicSnapshot = () => structuredClone({ ...current, ...projectCalculation(state.values, current.projectDefaults), products: undefined, template: { ...current.template, blocks: [] },
      state: { ...state, edits: {}, exhibits: [], outline: undefined, financeValues: undefined } });
    if (pathname === "/api/energy/database/measures") {
      if (!body) return {...measurePack,history:[],revision:state.revision,calculators:{"E-03":measureEstimateMock,
        "E-07":{mode:"实测核验",formula:"按功率差核验",projectedFormula:"按电机效率初算",carrier:"electricity",
          fields:[{id:"before",basis:"measured",label:"原输入功率",max:1000},
            {id:"shaft",basis:"projected",label:"轴输出功率",max:1000},
            {id:"verified",basis:"projected",label:"已核实负载点",check:true}]}},defaults:{"E-03":{price:0.8}},
        learning:{note:"按项目去重",priorities:[],stats:[]},estimates:[]};
      if (body.operation==="estimate") {
        estimateCalls.push(body);
        return {result:{code:"E-03",mode:"初算",carrier:"electricity",unit:"kWh",annualSaving:250,investment:900,annualNetBenefit:180,npv:900,
          source:body.calc.source,boundary:body.calc.boundary,detail:"复核实测功率"}};
      }
      const m=measurePack.measures.find(row=>row.code==="E-02");
      const confirmed=body.operation==="confirm";
      if (confirmed) {
        assert.equal(body.accept,true);
        assert.deepEqual(body.selected,["E-02"]);
      }
      return {status:confirmed?"confirmed":"preview",revision:state.revision,fingerprint:"123",version:measurePack.version,query:body.query,
        receipt:confirmed?{time:new Date().toISOString(),actor:"test",selected:[...body.selected,"E-03","E-07"],fingerprint:"123",version:measurePack.version,revision:state.revision,query:body.query}:undefined,
        items:[{...m,check:m.survey,status:"待补证",fields:[{id:"area",label:"建筑面积",state:"待补"}],
          reasons:[{signal:"灯具老旧",cause:m.cause,source:"本次描述",rule:"T13-17"}]}]};
    }
    if (pathname === "/api/energy/database/feedback/learning") {
      const peer = { region: "郑州市", building: "办公建筑", projects: 2, minimum: "1400", maximum: "1600", basis: "peer-test-basis" };
      if (url.searchParams.has("tool")) {
        return { recommendations: testCardOffer && url.searchParams.get("tool") === "rainwater" && current.rainwater.inputs.unitCost !== 1500
          ? [{ token: "use-only-quote", field: "unitCost", label: "雨水设备单套含税供装价", before: "3334", value: "1500",
            unit: "元/套", sourceId: peer.basis, peer, supporting: 0, total: 2 }] : [] };
      }
      const time = "2026-12-15T16:10:00.000Z";
      if (method === "POST") {
        assert.equal(body.candidateId, "candidate-1");
        assert.equal(body.previousId, testRecommendation?.id ?? null);
        testRecommendation = { id: "approve-1", note: body.note, actor: "本机用户", time, action: body.action,
          label: "设备单价", value: "1500", unit: "元/套", sourceId: "event-32", tool: "rainwater" };
      }
      return { items: [{ id: "candidate-1", field: "unitCost", label: "设备单价", unit: "元/套", value: "1500", tool: "rainwater",
        latest: testRecommendation, supporting: 1, samples: [{ id: "event-32", kind: "tool", time, before: "3334", value: "1500", reason: "确认测算" }] },
        { id: "peer-1", tool: "lighting-optimization", field: "installationUnitCost", label: "安装费", unit: "元/盏", value: "38",
          peer: { ...peer, minimum: "35", maximum: "41" }, samples: [] }],
        peerStatus: { building: peer.building, region: peer.region, message: "仅汇总已审核参数" },
        tools: { rainwater: "雨水回用测算", "lighting-optimization": "照明优化" }, history: testRecommendation ? [testRecommendation] : [] };
    }
    if (pathname === "/api/energy/database/feedback") {
      assert.equal(url.searchParams.get("workspace"), workspace);
      assert.equal(method, "GET");
      const items = url.searchParams.get("q") === "没有这条数据" ? [] : [{
        id: "event-32", actor: "本机用户", time: "2026-12-15T16:10:00.000Z", revision: 32,
        field: "buildingArea", label: "总建筑面积", unit: "㎡", change: "修正", kind: "survey", before: "1200",
        after: "1350", source: "<em>上传材料</em>", newSource: "人工确认", reason: "保存调研",
      }];
      return { items, counts: { total: items.length, survey: items.length, tool: 0, corrections: items.length },
        snapshot: "event-32", tools: { rainwater: "雨水回用测算" }, limit: 30, offset: 0 };
    }
    if (pathname === "/api/energy/database/heat-source-comparison") {
      assert.equal(url.searchParams.get("workspace"), workspace);
      const scope = taskScope(taskId);
      const saved = heatSourceSettings.get(scope) ?? { revision: 0, enabled: false, input: null, result: null, savedAt: null };
      if (method === "GET") return saved;
      assert.deepEqual(body, { revision: saved.revision, enabled: !saved.enabled });
      const next = { ...saved, revision: saved.revision + 1, enabled: body.enabled, savedAt: "2026-12-12T11:00:00Z" };
      heatSourceSettings.set(scope, next);
      return next;
    }
    if (pathname === "/api/energy/database/processing/send") {
      assert.equal(method, "POST");
      assert.equal(url.searchParams.get("workspace"), processingWorkspace);
      assert.equal(url.searchParams.get("task"), "default");
      assert.deepEqual(body, { runId: auditRun.id, revision: auditRun.revision });
      assert.equal(state.values.area, "800");
      state.revision++;
      state.values.factor = "17.2";
      current.surveySources.factor = `${auditRun.name} · 第 ${auditEvidence.page} 页`;
      failAuditRefresh = true;
      return { revision: state.revision, applied: 1, alreadyPresent: 0, skippedExisting: 1, skippedUnverified: 0, skippedConflict: 0 };
    }
    if (pathname === "/api/energy/database/processing/import") {
      assert.equal(method, "POST");
      assert.equal(url.searchParams.get("workspace"), processingWorkspace);
      assert.equal(url.searchParams.get("task"), "default");
      assert.deepEqual(body, { runId: auditRun.id, revision: auditRun.revision });
      const item = { id: "audit-archive", name: auditRun.name, sectionCount: 2, size: 512, enabled: true };
      archives(taskId).push(item);
      return { item, alreadyImported: false };
    }
    if (pathname === "/api/energy/database/surveys/sources") {
      const readiness = showSurveyReadiness && url.searchParams.get("readiness") === "1" ? { revision: state.revision,
        outcomes: [{ id: "report", status: "blocked" }, { id: "solar", status: "provisional" }], fields: [
          { id: "solarTargetDaytimeCoveragePct", label: "白天用电覆盖率", unit: "%", status: "defaulted", uses: ["solar"],
            fallback: { value: "78", error: "observed", observed: { p90AbsoluteError: 24, unit: "百分点", projectCount: 5 } } },
          { id: "electricityCost", label: "基准年电费", status: "missing", uses: ["report"] },
        ] } : undefined;
      return { items: state.sources.map(source => ({ ...source,
        facts: source.status === "processed" ? [{ field: "area", label: "建筑面积", value: "800", unit: "㎡", reference: "第 1 页" }] : [], notes: [] })), readiness };
    }
    if (pathname === "/api/energy/database/products") {
      if (!productCatalogs.has(workspace)) productCatalogs.set(workspace, { items: structuredClone(products), revision: 0 });
      const catalog = productCatalogs.get(workspace);
      if (method === "POST") {
        assert.equal(body.revision, catalog.revision);
        if (body.operation === "create") catalog.items.push({ ...body.product, id: body.product.id ?? "added-light" });
        else if (body.operation === "update") catalog.items[catalog.items.findIndex(item => item.id === body.id)] = body.product;
        else catalog.items = catalog.items.filter(item => item.id !== body.id);
        catalog.revision++;
      }
      return structuredClone(catalog);
    }
    if (pathname === "/api/energy/database/baseline") {
      const scope = taskScope(taskId);
      if (body) {
        assert.equal(body.revision, state.revision);
        state.revision++;
        baselineHistory.set(scope, [{ version: 1, reviewer: body.reviewer,
          periodStart: body.periodStart, periodEnd: body.periodEnd, boundary: body.boundary,
          reviewedAt: "2026-12-11T00:00:00.000Z" }]);
      }
      const history = baselineHistory.get(scope) ?? [];
      return { revision: state.revision, status: history.length ? "approved" : "ready", history,
        periodStart: "2025-01-01", periodEnd: "2025-12-31", issues: [],
        projectData: { fields: [{ id: "area", label: "建筑面积", value: "735", unit: "㎡", kind: "actual" }], conflicts: [] },
        metrics: [{ id: "buildingArea", label: "建筑面积", value: 735, unit: "㎡", source: "核验台账", required: true }] };
    }
    if (pathname === "/api/energy/survey-conflict-metrics") {
      assert(isAdmin);
      return { current: { pendingManual: 1, automatedResolved: 3 }, observedReviewEntries: {
        manualOnlyBaseline: 4, actualManualEntries: 1, unknownFirstDisposition: 2, reductionRate: 0.75,
      } };
    }
    if (pathname === "/api/energy/database/rainfall/acquisition") {
      if (!body) return { offer: state.sources.some(source => source.status === "processed") ? rainfallOffer : null };
      assert.deepEqual(body, { offerToken: rainfallOffer.token, decision: "download" });
      if (!rainfallDownloadFailed) {
        rainfallDownloadFailed = true;
        throw new Error("降水数据来源暂不可用。");
      }
      rainfallCatalog.push({ id: "downloaded-rainfall", city: "福建省宁德市", location: "宁德市代表点", label: "公开降水数据",
        kind: "uploaded", startDate: "2025-08-01", endDate: "2025-08-01", years: [2025], days: 1 });
      return { status: "loaded", locality: rainfallOffer.locality, datasetId: "downloaded-rainfall", years: [2025],
        message: "福建省宁德市降水数据已入库并加载。" };
    }
    if (pathname === "/api/energy/database/rainfall") {
      const id = url.searchParams.get("id");
      if (body) {
        assert.equal(body.fileName, "雨量.csv");
        assert.equal(Buffer.from(body.fileData, "base64").toString(), "date,mm\n2025-08-01,10\n");
        const item = { id: "test-rainfall", city: body.city, location: body.location, label: body.label, kind: "uploaded",
          startDate: "2025-08-01", endDate: "2025-08-01", years: [2025], days: 1, completeYears: [], hasOriginal: true };
        rainfallCatalog.push(item);
        return { item };
      }
      if (id) return { item: rainfallCatalog.find(item => item.id === id), annual: [{ year: 2025, days: 1, mm: 10, complete: false }],
        days: [{ date: "2025-08-01", mm: 10 }], offset: 0, totalDays: 1 };
      return { items: rainfallCatalog.filter(item => !url.searchParams.get("query") || item.city.includes(url.searchParams.get("query"))) };
    }
    if (pathname === "/api/energy/database/weather") {
      const id = url.searchParams.get("id");
      const locality = "河南省辉县市";
      if (id) {
        const date = url.searchParams.get("date");
        return { item: weatherCatalog.find(item => item.id === id),
          daily: [{ date, meanTempC: -3.1 }], hourly: [{ time: date + "T00:00", tempC: -5.2 }] };
      }
      if (body) {
        assert.deepEqual(body, { offerToken: "weather-test-token", decision: "download", startDate: "2025-11-16", endDate: "2026-03-14" });
        if (!weatherDownloadFailed) {
          weatherDownloadFailed = true;
          throw new Error("气象来源暂不可用。");
        }
        weatherCatalog.push({ id: "weather-download", locality, startDate: body.startDate, endDate: body.endDate,
          timezone: "Asia/Shanghai", label: "Open-Meteo ERA5-Land", sourceUrl: "https://open-meteo.com/en/docs/historical-weather-api" });
        return { message: "气温记录已保存到本地。" };
      }
      const startDate = url.searchParams.get("startDate") ?? "2025-11-15";
      const endDate = url.searchParams.get("endDate") ?? "2026-03-15";
      const coverage = weatherCatalog.some(item => item.startDate <= startDate && item.endDate >= endDate);
      return { locality, startDate, endDate, coverage, items: weatherCatalog,
        ...(coverage ? {} : { offer: { locality, startDate, endDate, token: "weather-test-token" } }) };
    }
    if (pathname === "/api/energy/admin" || surface) {
      if (cloudLoginExpired) throw Object.assign(new Error("CCAGENT 云端登录已失效，请联网重新登录后再试。"), { status: 401, code: "cloud_session_required" });
      if (!isAdmin) throw Object.assign(new Error("没有管理员权限"), { status: 403, code: "ENERGY_ADMIN_REQUIRED" });
      if (pathname === "/api/energy/admin") return privateSnapshot();
    }
    if (pathname === "/api/energy" && !isAdmin) return publicSnapshot();
    if (pathname === "/api/energy/report-template") {
      assert.equal(isAdmin, true);
      assert.deepEqual(body, { revision: state.revision });
      return { published: true };
    }
    if (pathname === "/api/energy/water-saving") {
      assert.equal(body.revision, state.revision);
      assert.equal(body.values, undefined);
      assert.equal(body.edits, undefined);
      if (body.op === "start") {
        current.waterSaving = { id: "menu-water", revision: 0, status: "choose", inputs: waterToolInputs, defaults: waterToolInputs, sources: {} };
      } else {
        const card = current.waterSaving;
        assert.equal(body.id, card.id);
        card.revision++;
        if (body.op === "review") Object.assign(card, { status: "review", inputs: body.inputs, preview: { targetM3: 120.75, rows: [] } });
        else {
          assert.equal(body.op, "confirm");
          Object.assign(card, { status: "done", result: { status: "infeasible", targetM3: 120.75, annualSavingM3: 0, savingRatePct: 0, shortfallM3: 120.75 } });
        }
      }
      state.revision++;
      return publicSnapshot();
    }
    if (pathname === "/api/energy/lighting-optimization") {
      assert.equal(body.revision, state.revision);
      assert.equal(body.values, undefined);
      assert.equal(body.edits, undefined);
      if (body.op === "start") {
        current.lightingOptimization = { id: "menu-lighting", revision: 0, status: "choose",
          inputs: { baselineKwh: 4000, electricityPrice: 0.7, installationUnitCost: 34.93,
            groups: [{ id: "office", name: "办公区", count: 100, beforeW: 40, candidates: [] }] },
          sources: { baselineKwh: "当前项目照明台账" } };
      } else {
        const card = current.lightingOptimization;
        assert.equal(body.id, card.id);
        assert.equal(body.lightingOptimizationRevision, card.revision);
        card.revision++;
        if (body.op === "review") {
          assert.equal(card.status, "choose");
          card.inputs = structuredClone(body.inputs);
          const { targetKwh } = card.inputs;
          const [group] = card.inputs.groups;
          const [candidate] = group.candidates;
          assert.equal(candidate.unitCost, 80);
          const row = { groupName: group.name, name: candidate.name, beforeW: 40, afterW: 20, equivalentHours: group.baselineKwh / 4,
            maxUnits: 80, quantity: candidate.quantity, unitAnnualSavingKwh: 20, unitInvestment: 114.93 };
          Object.assign(card, { status: "review", preview: { beforeKw: 4, equivalentHours: 1000, targetKwh, rows: [row] } });
        } else if (body.op === "confirm") {
          assert.equal(card.status, "review");
          assert.equal(body.inputs, undefined);
          const { targetKwh, rows: [row] } = card.preview;
          const quantity = row.quantity ?? 80;
          Object.assign(card, { status: "done", result: { status: targetKwh === undefined ? "estimate" : "infeasible",
            beforeKw: 4, afterKw: 4 - quantity * 0.02, reducedKw: quantity * 0.02, equivalentHours: 1000,
            replacedCount: quantity, annualSavingKwh: quantity * 20, annualSavingCost: quantity * 14,
            deviceCost: quantity * 80, installationCost: quantity * 34.93, investment: quantity * 114.93,
            targetKwh, shortfallKwh: targetKwh === undefined ? undefined : targetKwh - quantity * 20,
            rows: [{ ...row, quantity, annualSavingKwh: quantity * 20, subtotal: quantity * 114.93 }] } });
        } else {
          assert.equal(body.op, "restart");
          assert.equal(card.status, "done");
          card.previousResult = { result: card.result, operationId: card.id };
          card.status = "choose";
          delete card.result;
        }
      }
      state.revision++;
      return publicSnapshot();
    }
    if (pathname === "/api/energy/monitoring-platform") {
      assert.equal(body.revision, state.revision);
      assert.equal(body.values, undefined);
      if (body.op === "start") {
        current.monitoringPlatform = { id: "menu-monitoring", revision: 0, status: "choose",
          inputs: { meterRows: [{ id: "meter1", target: 8, installed: 6 }], existingMeters: {}, connectedMeters: {},
            investment: { mode: "itemized", items: [{ id: "monitorGatewayCount", quantity: 2, unitCost: 450 }] } },
          sources: { meterRows: "当前项目计量台账", investment: "当前项目配置及报价",
            "meterRows.meter1.target": "计量点位清单第 2 页", "investment.items.monitorGatewayCount.unitCost": "网关报价 2025-12" } };
      } else {
        const card = current.monitoringPlatform;
        assert.equal(body.id, card.id);
        assert.equal(body.monitoringPlatformRevision, card.revision);
        if (body.op === "review" && monitoringBasisChanged) {
          throw Object.assign(new Error("项目数据库已更新，请重新读取项目数据。"), {
            status: 409, code: "ENERGY_TOOL_INPUTS_CHANGED",
          });
        }
        card.revision++;
        if (body.op === "refresh") {
          assert.equal(body.inputs, undefined);
          assert.equal(body.useDefaults, undefined);
          card.inputs.meterRows[0].target = 10;
          card.sources["meterRows.meter1.target"] = "更新后的计量点位清单";
          monitoringBasisChanged = false;
        } else if (body.op === "review") {
          assert.equal(card.status, "choose");
          const direct = body.inputs.investment.mode === "direct";
          Object.assign(card, { status: "review", inputs: body.inputs, preview: {
            meterRows: [
              { id: "meter1", label: "分户电表", target: 8, installed: 6, coveragePct: 75, gap: 2 },
              { id: "meter8", label: "燃气表", target: null, installed: 1, coveragePct: null, gap: null },
            ],
            existingMeters: { electric: 7, water: 0, heat: 0 }, connectedMeters: body.inputs.connectedMeters,
            investment: { mode: body.inputs.investment.mode, total: direct ? 1200 : null, items: [
              { id: "monitorGatewayCount", label: "采集网关", unit: "台", quantity: 2, unitCost: 450, subtotal: 900 },
              { id: "monitorCable", label: "通信线缆", unit: "m", quantity: 12.5, unitCost: null, subtotal: null },
            ] },
            missing: direct ? [] : ["通信线缆含税单价"],
          } });
        } else if (body.op === "edit") {
          assert.equal(card.status, "review");
          card.status = "choose";
        } else {
          assert.equal(body.op, "confirm");
          assert.equal(body.inputs, undefined);
          assert.equal(card.status, "review");
          Object.assign(card, { status: "done", result: card.preview });
        }
      }
      state.revision++;
      return publicSnapshot();
    }
    if (pathname === "/api/energy/solar-pv") {
      assert.equal(body.revision, state.revision);
      if (body.op === "start") {
        current.solarPv = { id: "menu-solar", revision: 0, status: "choose",
          inputs: { solarRoofCapacityKw: "40", solarRoofUnitCost: "1.9", solarAnnualElectricityKwh: "142792.33" } };
      } else {
        const card = current.solarPv;
        assert.equal(body.solarPvRevision, card.revision);
        assert.equal(body.id, card.id);
        card.revision++;
        if (body.op === "review") {
          assert.equal(card.status, "choose");
          assert.deepEqual(body.inputs, { solarMountType: "建筑墙面", solarAnnualElectricityKwh: "142792.33" });
          Object.assign(card, { status: "review", inputs: body.inputs, preview: { status: "partial", calculations: {
            solarMountTypeUsed: { displayValue: "建筑墙面" }, solarInvestmentUsed: { value: null, missing: ["solarWallUnitCost"] },
          } } });
        } else {
          assert.equal(body.op, "confirm");
          assert.equal(card.status, "review");
          assert.equal(body.inputs, undefined);
          Object.assign(card, { status: "done", result: card.preview });
        }
      }
      state.revision++;
      return publicSnapshot();
    }
    if (pathname === "/api/energy/rainwater" && body?.op === "start") {
      assert.equal(body.revision, state.revision);
      if (body.op === "start") assert.equal(body.values, undefined);
      state.revision++;
      state.messages.push({ id: `rain-${state.revision}`, role: "user", text: body.message ?? "请采用雨水回用测算工具" });
      current.rainwater = { id: `run-${state.revision}`, revision: 0, status: "choose", sources: { roofProjectedM2: "暂用屋面估算" },
        inputs: { mode: "sample", city: "辉县", baselineM3: 4025, targetRatePct: 3, unitCost: 3334, maxUnits: 22, roofProjectedM2: 550 } };
      return structuredClone(current);
    }
    if (pathname === "/api/energy/rainwater") {
      const card = current.rainwater;
      assert.equal(body.id, card.id);
      assert.equal(body.rainwaterRevision, card.revision);
      assert.equal(body.values, undefined, "A calculation action cannot save edited proposal values.");
      card.revision++;
      if (body.op === "apply-recommendations") {
        assert.deepEqual(body.recommendations, ["use-only-quote"]);
        assert.equal(body.acceptRecommendations, true);
        assert.equal(body.inputs, undefined);
        card.inputs.unitCost = 1500;
        card.sources.unitCost = "学习推荐 · event-32";
      } else if (body.op === "review") {
        assert.equal(card.status, "choose");
        if (!body.useDefaults) {
          assert.equal(Object.hasOwn(body.inputs, "fixedCost"), false);
          card.inputs = structuredClone(body.inputs);
          if (body.inputs.mode === "simulated") {
            const overridden = body.inputs.connectedRoofM2 !== undefined;
            card.inputs.connectedRoofM2 ??= body.inputs.roofProjectedM2 / 3;
            card.sources.connectedRoofM2 = overridden ? "本次输入" : "暂按屋面投影面积的三分之一";
          }
        }
        card.status = "review";
      } else if (body.op === "edit") {
        assert.equal(card.status, "review");
        card.status = "choose";
      } else if (body.op === "confirm") {
        assert.equal(card.status, "review");
        const { mode, city, baselineM3, targetRatePct, unitCost } = card.inputs;
        card.status = "done";
        card.result = { status: "feasible", mode, city, baselineM3, targetRatePct, targetM3: baselineM3 * targetRatePct / 100,
          units: 16, annualReuseM3: 121.49185, savingRatePct: 121.49185 / baselineM3 * 100, unitCost, investment: 16 * unitCost };
      } else {
        assert.equal(body.op, "cancel");
        card.status = "cancelled";
      }
      return structuredClone(current);
    }
    if (pathname === "/api/energy/database/coefficients") {
      return { revision: 0, taskRevision: current.state.revision, items: [
        { id: "CF-waterTargetPct", field: "waterTargetPct", label: "雨水回收目标节水率", group: "雨水回收", value: "3",
          unit: "%", scope: "项目初算", source: "总技术方案" },
        { id: "CF-policy", field: "", label: "人均用水量降幅目标", group: "政策", value: "3",
          unit: "%", scope: "公共机构", source: "政策文件", blocked: "仅供参考" },
      ] };
    }
    if (pathname === "/api/energy/database/projects") {
      return { items: structuredClone(archives(taskId)),
        retrieval: { mode: "hybrid", model: "text-embedding-v4", indexedChunks: 0, totalChunks: 0 } };
    }
    if (pathname === "/api/energy/database/retrieval/search") {
      const query = url.searchParams.get("q");
      const catalogHits = {
        "办公走廊的筒灯": { collection: "products", sourceId: "EX-L01", name: "LED 筒灯", locator: "EX-L01", text: "办公走廊，10 W" },
        "办公楼站点八月降雨": { collection: "rainfall", sourceId: "test-rainfall", name: "办公楼站点", locator: "逐日降水量", text: "气象站台账", date: "2025-08-01" },
        "采暖期室外气温": { collection: "weather", sourceId: "weather-download", name: "河南省辉县市", locator: "逐小时气温", text: "日平均气温", date: "2025-11-18" },
        "核对提取的耗电数据": { collection: "processing", sourceId: auditRun.id, name: auditRun.name, locator: "用电统计 · 第 20 页", text: auditEvidence.quote },
      };
      if (Object.hasOwn(catalogHits, query)) return { results: [catalogHits[query]], retrieval: { mode: "hybrid", model: "text-embedding-v4" },
        catalogRetrieval: { mode: "hybrid", model: "text-embedding-v4" } };
      const retrieval = query === "备用关键词" ? { mode: "keyword" } : { mode: "hybrid", model: "text-embedding-v4" };
      return { results: archives(taskId).map(archiveHit), retrieval };
    }
    if (pathname === "/api/energy/database/projects/add") {
      archives(taskId).push(...body.files.map(file => ({ id: "new-archive", name: file.name, size: 100, sectionCount: 2, enabled: true })));
      return { items: structuredClone(archives(taskId)), errors: [],
        retrieval: { mode: "hybrid", model: "text-embedding-v4", indexedChunks: 1, totalChunks: 2 } };
    }
    if (pathname === "/api/energy/database/projects/delete") {
      archivedDocuments.set(taskScope(taskId), archives(taskId).filter(item => item.id !== body.id));
      return { items: structuredClone(archives(taskId)) };
    }
    if (pathname === "/api/energy/database/projects/toggle") {
      archives(taskId).find(item => item.id === body.id).enabled = body.enabled;
      return { items: structuredClone(archives(taskId)) };
    }
    if (pathname === "/api/energy/database/projects/graph") {
      if (!surface) assert.deepEqual(Object.keys(body), ["formulaId"]);
      const values = surface ? body.values : state.values;
      const formula = { id: body.formulaId, ...calculations(values)[body.formulaId] };
      return { formula, parameters: [
        { id: "area", label: "建筑面积", value: values.area, unit: "㎡", sources: archives(taskId).filter(item => item.enabled).map(archiveHit) },
      ] };
    }
    if (pathname === "/api/energy/database/surveys/calculate") {
      assert.deepEqual(Object.keys(body), ["values"]);
      assert(Object.keys(body.values).every(id => current.surveyFields.some(field => field.id === id)));
      return projectCalculation(body.values, current.projectDefaults);
    }
    if (pathname.endsWith("/calculate")) {
      const pending = nextCalculation;
      nextCalculation = undefined;
      if (pending) await pending();
      return projectCalculation(body.values, current.projectDefaults);
    }
    if (route.startsWith("/api/energy/import-progress?")) {
      const query = new URLSearchParams(route.split("?")[1]);
      assert.equal(query.get("id"), activeImportId);
      assert.equal(query.get("workspace"), workspace);
      const progress = { phase: extractionPhase, totalFiles: 1, fileIndex: 1, fileName: "调研.docx", completedFiles: 0, filled: 0 };
      if (extractionPhase === "reading") importRead.resolve();
      else {
        Object.assign(progress, { model: "本机测试", modelLocal: true, chunksDone: 1, chunksTotal: 2 });
        importModel.resolve();
      }
      return { progress };
    }
    if (route.startsWith("/api/energy/chat-progress?")) {
      const query = new URLSearchParams(route.split("?")[1]);
      assert.equal(query.get("id"), activeChat.chatId);
      assert.equal(query.get("workspace"), workspace);
      assert.equal(options.signal.aborted, false);
      chatProgressSignals.set(activeChat.chatId, options.signal);
      if (activeChat.message === "请根据调研资料生成报告") {
        (retryingChapter ? reportRetried : reportStarted).resolve();
        return { progress: { mode: "report", phase: "model", totalChapters: 4, completedChapters: retryingChapter ? 2 : 1,
          activeChapters: ["第 2 章 合作模式"], retryingChapters: retryingChapter ? ["第 2 章 合作模式"] : [] } };
      }
      if (activeChat.message === "请测试修改失败") {
        editStarted.resolve();
        return { progress: { mode: "edit", phase: "model" } };
      }
      return { progress: null };
    }
    if (pathname === "/api/energy/database/surveys/clear") {
      assert.equal(method, "POST");
      assert.equal(body.revision, state.revision);
      const surveyFields = new Set(current.surveyFields.map(field => field.id));
      for (const id of surveyFields) {
        delete state.values[id];
        delete current.surveySources[id];
      }
      state.conflicts = state.conflicts.filter(conflict => !surveyFields.has(conflict.field));
      delete state.surveySavedAt;
      state.savedAt = null;
      state.revision++;
      return structuredClone({ ...current, ...projectCalculation(state.values, current.projectDefaults) });
    }
    if (body) {
      if (pathname.endsWith("/save")) {
        if (nextSaveError) {
          const error = nextSaveError;
          nextSaveError = undefined;
          throw error;
        }
        if (body.revision !== state.revision) throw Object.assign(new Error("方案已在其他页面更新，请加载最新版本后重试。"),
          { status: 409, code: "ENERGY_REVISION" });
      }
      assert.equal(body.revision, state.revision);
      if (pathname.endsWith("/chat")) {
        assert.match(body.chatId, /^[\da-f-]{36}$/);
        activeChat = body;
        if (body.message === "请测试修改失败") {
          await failEdit.promise;
          throw new Error("第 2 章 合作模式处理失败，请重试。");
        }
      }
      state.revision++;
      if (pathname.endsWith("/chat") && body.message === "为什么当前计算显示待核？") {
        assert.equal(body.values.area, "");
        state.messages.push({ id: "question", role: "user", text: body.message }, { id: "answer", role: "assistant", text: "需要复核建筑面积。" });
        return structuredClone({ ...current, chatMode: "query", calculations: calculations(state.values) });
      }
      if (body.values) state.values = body.values;
      if (body.edits) state.edits = body.edits;
      if (body.outline) state.outline = body.outline;
      for (const item of state.exhibits) if (item.kind === "image" && Object.hasOwn(body.imageCaptions || {}, item.id)) item.title = body.imageCaptions[item.id];
      state.savedAt = null;
      const action = pathname === "/api/energy/database/surveys/save" ? "survey-save" : pathname.split("/").at(-1);
      if (action === "import") {
        assert.equal(body.files[0].name, "调研.docx");
        assert.match(body.importId, /^[\da-f-]{36}$/);
        activeImportId = body.importId;
        await finishImport.promise;
        state.values.heatingPeriod = "2025-11-15 至 2026-03-15";
        if (body.archiveToLibrary) archives().push({ id: "survey-archive", name: body.files[0].name, size: 99, sectionCount: 1, enabled: true });
        state.sources.push({ id: "source", kind: "document", status: "processed", name: body.files[0].name });
        state.conflicts.push({ id: "conflict", field: "area", label: "建筑面积", options: [{ source: "调研.docx", value: "800" }, { source: "手工填写", value: "500" }] });
      } else if (action === "resolve") {
        state.conflicts[0].resolved = body.value;
        state.values.area = body.value;
      } else if (action === "media") {
        assert.equal(body.files[0].name, "现场.png");
        state.exhibits.push({ kind: "image", after: body.after, id: "image", title: "现场", assetId: "asset-id", mimeType: "image/png" });
      } else if (action === "visualize") state.exhibits.push({ kind: body.kind, after: body.after, id: body.kind, title: "分项电耗", columns: ["分项", "kWh"], rows: [["照明", "120"], ["空调", "250"]] });
      else if (action === "product") {
        assert.equal(body.productId, products[0].id);
        state.exhibits.push({ kind: "table", after: body.after, id: "product", title: products[0].type, columns: ["参数", "值"], rows: [["功率", "10 W"]] });
      } else if (action === "chat") {
        if (body.message === "请根据调研资料生成报告") {
          await finishReport.promise;
          state.edits.p3 = "整稿已根据已核对的灯具台账编制。";
          return structuredClone({ ...current, chatMode: "report", calculations: calculations(state.values) });
        }
        if (body.message === "请联网搜索补齐调研报告中的项目地点和区域") {
          const source = { title: "调研核对来源", url: "https://example.gov.cn/survey" };
          state.values.factor = "20";
          current.surveySources.factor = `联网核对 · ${source.title} · ${source.url}`;
          state.messages.push({ id: "web-survey", role: "assistant", text: "已回填一项有来源的调研资料。", links: [source] });
          return structuredClone({ ...current, chatMode: "survey-search", calculations: calculations(state.values) });
        }
        state.messages.push({ id: "user", role: "user", text: body.message }, { id: "agent", role: "assistant", text: "已补充节能说明。" });
        state.edits.p3 = "照明设备更换后应进行现场复测。";
      } else if (action === "save" && body.confirm === true) state.savedAt = new Date().toISOString();
      else if (action === "survey-save") state.surveySavedAt = new Date().toISOString();
    }
    return isAdmin ? privateSnapshot() : publicSnapshot();
  },
});

const byText = (selector, text) => [...root.querySelectorAll(selector)].find(node => node.textContent.trim() === text);
const button = text => byText("button", text) ?? [...root.querySelectorAll("button[data-energy-type]")]
  .find(node => node.getAttribute("aria-label") === text);
const databaseTab = label => byText(".energy-database-nav button, .energy-data-search-nav button", label);
function openDatabasePage(label) {
  if (root.querySelector("#energy-database").classList.contains("hidden")) button("数据库").click();
  const tab = databaseTab(label);
  if (tab.closest(".energy-data-search-nav") && root.querySelector("#energy-database-library").hidden) databaseTab("数据检索").click();
  if (tab.getAttribute("aria-current") !== "page" || label === "数据检索" && root.querySelector("#energy-database-archive").hidden) tab.click();
}
function closeDatabase() {
  if (!root.querySelector("#energy-database").classList.contains("hidden")) root.querySelector('[aria-label="关闭数据库"]').click();
}
const field = id => root.querySelector(`[data-energy-field="${id}"]`);
const fieldSlot = id => field(id).parentElement;
const anchor = id => root.querySelector(`[data-energy-anchor="${id}"]`);
const paragraphText = id => anchor(id).querySelector(".energy-paragraph-text");
const setInput = (input, value) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };
const tab = (input, options = {}) => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true, ...options }));
const setField = (input, value, inputType = "insertText") => { input.textContent = value; input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType })); };
const key = (target, key, shiftKey = false) => target.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, ctrlKey: true, bubbles: true, cancelable: true }));
const context = id => anchor(id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 30 }));
const headingTexts = () => [...root.querySelectorAll(".energy-paper .energy-paragraph:not([hidden]) > :is(h3, h4, h5):not([hidden])")].map(node => node.textContent);
function editText(editor, node, start, end, replacement, inputType = "insertText") {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  const event = { bubbles: true, cancelable: true, inputType, data: replacement || null };
  assert.equal(editor.dispatchEvent(new InputEvent("beforeinput", event)), true);
  // happy-dom dispatches beforeinput without applying the browser's editing operation.
  range.deleteContents();
  if (replacement) {
    const inserted = document.createTextNode(replacement);
    range.insertNode(inserted);
    window.getSelection().collapse(inserted, replacement.length);
  } else window.getSelection().collapse(range.startContainer, range.startOffset);
  editor.dispatchEvent(new InputEvent("input", event));
}
const addFile = (selector, file) => {
  const input = root.querySelector(selector);
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
};

await energy.open();
const categoryCards = [...root.querySelectorAll(".energy-category-grid [data-energy-type]")];
assert.deepEqual(categoryCards.map(node => [node.dataset.energyType, node.disabled, node.getAttribute("aria-label")]),
  buildingEntries.map(({ id, entryLabel }) => [id, false, entryLabel]));
assert.equal(new Set(categoryCards.map(node => node.querySelector(".energy-type-icon > svg").innerHTML)).size, 6);
assert(categoryCards.every(node => node.querySelector(".energy-type-action").textContent === "进入工作台"));
button("办公楼合同能源管理").click();
await wait(1);
const input = root.querySelector(".energy-prompt");
const suggestionHint = root.querySelector(".energy-prompt-hint");
input.focus();
assert.equal(suggestionHint.hidden, false);
assert.match(input.placeholder, /多目标方案比选/);
assert.equal(tab(input), false);
assert.match(input.value, /全投资和资本金 NPV、IRR/);
assert.equal(suggestionHint.hidden, true);
setInput(input, "");
assert.equal(button("合同能源 Agent"), undefined);
button("编辑方案").click();
await wait(1);
assert(!root.querySelector("#energy-drawer").classList.contains("hidden"));
assert.equal(fieldSlot("area").dataset.placeholder, "0");
assert.equal(fieldSlot("area").hasAttribute("data-empty"), true);
assert.equal(field("area").textContent, "");
assert.equal(snapshot().state.values.area, undefined);
assert.equal(field("area").getAttribute("contenteditable"), "plaintext-only");
assert.equal(fieldSlot("total").dataset.placeholder, "「待核」");
assert.equal(fieldSlot("total").hasAttribute("data-empty"), true);
assert.match(field("total").getAttribute("aria-label"), /（自动计算）$/);
assert.match(field("total").title, /待核 建筑面积、单位面积耗电量/);
assert.equal(field("total").getAttribute("contenteditable"), "false");
assert.equal(button("恢复").disabled, true);
field("total").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 30 }));
button("填写所需参数").click();
assert.deepEqual([...root.querySelectorAll(".energy-parameter > label")].map(label => label.textContent), ["建筑面积（㎡）", "单位面积耗电量（kWh/㎡）"]);
root.querySelector('[aria-label="关闭对话框"]').click();
assert.equal(anchor("tBenchmark").querySelector("td").rowSpan, 2);
assert.equal(anchor("tBenchmark").querySelector("td + td").colSpan, 2);
assert.equal(anchor("tBenchmark").querySelectorAll("tr:nth-child(2) td").length, 2);
assert.equal(root.querySelector(".energy-formula summary").textContent, "年度用电量 待核");
assert.deepEqual([...root.querySelector(".energy-formula-detail").children].map(node => node.textContent), ["建筑面积 × 单位面积耗电量", "需核对 建筑面积、单位面积耗电量", "填写参数"]);
field("area").click();
assert.equal(document.activeElement, field("area"));
field("area").blur();
field("area").append(document.createElement("br"));
field("area").dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
assert.equal(field("area").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })), false);
assert.equal(document.activeElement, field("area"));
assert.equal(window.getSelection().anchorNode, field("area"));
assert.equal(window.getSelection().anchorOffset, 0);
assert.equal(fieldSlot("area").hasAttribute("data-empty"), true);
assert.equal(fieldSlot("area").dataset.placeholder, "0");
assert.equal(fieldSlot("area").textContent, "");
setField(field("area"), "500");
assert.deepEqual([...root.querySelectorAll('[data-energy-field="area"]')].map(node => node.textContent), ["500", "500"]);
assert.deepEqual([...root.querySelectorAll('[data-energy-slot="area"]')].map(node => node.hasAttribute("data-empty")), [false, false]);
assert.equal(field("area").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })), true);
assert.equal(field("area").textContent, "500");
assert.equal(key(field("area"), "c"), true);
assert.equal(key(field("area"), "v"), true);
setField(field("area"), "600", "insertFromPaste");
assert.equal(key(field("area"), "z"), false);
assert.equal(field("area").textContent, "500");
key(field("area"), "z");
assert.equal(field("area").textContent, "");
assert.equal(fieldSlot("area").hasAttribute("data-empty"), true);
key(field("area"), "z", true);
assert.equal(field("area").textContent, "500");
await wait(330);
button("填写参数").click();
assert.equal(root.querySelector("dialog").open, true);
setInput(root.querySelector(".energy-parameters textarea"), "20");
button("应用参数").click();
await wait(330);
assert.equal(field("total").getAttribute("contenteditable"), "false");
assert.equal(field("total").textContent, "10,000");
assert.equal(fieldSlot("total").hasAttribute("data-empty"), false);
assert.equal(root.querySelector(".energy-formula summary").textContent, "年度用电量 10,000 kWh");
key(root.querySelector(".energy-paper"), "z");
await wait(330);
assert.equal(root.querySelector(".energy-formula summary").textContent, "年度用电量 待核");
key(root.querySelector(".energy-paper"), "y");
await wait(330);
assert.equal(field("total").textContent, "10,000");

setField(field("area"), "6000");
await wait(330);
assert.equal(root.querySelector(".energy-formula summary").textContent, "年度用电量 待核");
assert.match(root.querySelector(".energy-formula-detail").textContent, /用电量超过统计范围/);
assert.match(field("total").title, /用电量超过统计范围.*双击核对参数/u);
const reviewValues = () => [...root.querySelectorAll("dialog[open] .energy-parameters textarea")].map(input => input.value);
byText(".energy-formula-detail button", "核对参数").click();
assert.deepEqual(reviewValues(), ["6000", "20"]);
root.querySelector('[aria-label="关闭对话框"]').click();
field("total").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 30 }));
byText(".energy-context button", "核对参数").click();
assert.deepEqual(reviewValues(), ["6000", "20"]);
root.querySelector('[aria-label="关闭对话框"]').click();
field("total").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
assert.deepEqual(reviewValues(), ["6000", "20"]);
setInput(root.querySelector("dialog[open] .energy-parameters textarea"), "500");
button("应用参数").click();
await wait(330);
assert.equal(field("total").textContent, "10,000");

const mixed = paragraphText("p2");
assert.equal(mixed.getAttribute("contenteditable"), "plaintext-only");
const originalMixedText = mixed.textContent;
mixed.click();
mixed.focus();
assert.equal(paragraphText("p2"), mixed);
assert.equal(mixed.textContent, originalMixedText);
assert.equal(root.querySelector("dialog").open, false);
editText(mixed, mixed.firstChild, 0, "建筑面积".length, "核定后的建筑面积");
assert.equal(paragraphText("p2"), mixed, "Input must retain the same paragraph DOM and active caret");
assert.equal(document.activeElement, mixed);
assert.match(mixed.textContent, /核定后的建筑面积 500.*年度用电量 10,000/);
assert.equal(mixed.querySelector('[data-energy-field="total"]').getAttribute("contenteditable"), "false");
button("撤销").click();
assert.equal(paragraphText("p2").textContent, originalMixedText);
assert.equal(button("恢复").disabled, false);
button("恢复").click();
assert.match(paragraphText("p2").textContent, /核定后的建筑面积 500.*年度用电量 10,000/);
context("p2");
button("恢复模板文字").click();
assert.equal(paragraphText("p2").textContent, originalMixedText);
button("撤销").click();
assert.match(paragraphText("p2").textContent, /核定后的建筑面积 500.*年度用电量 10,000/);

let prose = paragraphText("p3");
prose.focus();
const endOfProse = prose.firstChild.textContent.length;
editText(prose, prose.firstChild, endOfProse, endOfProse, "临时复核。");
assert.match(prose.textContent, /临时复核。$/);
const extra = prose.lastChild.textContent === "临时复核。" ? prose.lastChild
  : [...prose.childNodes].find(node => node.textContent === "临时复核。");
assert.ok(extra);
editText(prose, extra, 0, extra.textContent.length, "", "deleteContentBackward");
assert.match(prose.textContent, /^照明 120 kWh，空调 250 kWh。$/);

const cell = paragraphText("t0-r0-c0-p0");
cell.focus();
editText(cell, cell.firstChild, 0, "面积".length, "台账面积");
assert.match(cell.textContent, /台账面积 500/);

context("p1");
button("新增标题").click();
setInput(root.querySelector('dialog [aria-label="标题内容"]'), "9.4 复核资料");
root.querySelector('dialog [aria-label="标题级别"]').value = "2";
button("插入标题").click();
assert.deepEqual(headingTexts(), ["1 节能潜力", "1.1 复核资料", "1.2 设备清单", "1.2.1 运行资料", "2 实施安排"]);
context("p1");
button("删除标题").click();
assert.deepEqual(headingTexts(), ["1 复核资料", "2 设备清单", "2.1 运行资料", "3 实施安排"]);
key(root.querySelector(".energy-paper"), "z");
assert.deepEqual(headingTexts(), ["1 节能潜力", "1.1 复核资料", "1.2 设备清单", "1.2.1 运行资料", "2 实施安排"]);
const title = anchor("p1").querySelector(".energy-heading-title");
title.focus();
editText(title, title.firstChild, 0, title.textContent.length, "能耗复核");
assert.equal(headingTexts()[0], "1 能耗复核");
assert.match(root.querySelector(".energy-outline").textContent, /1 能耗复核/);

const archiveChoice = root.querySelector(".energy-archive-choice input");
assert.equal(archiveChoice.checked, false);
archiveChoice.click();
const countSurveyUploads = () => calls.filter(call => call.route.startsWith("/api/energy/database/surveys/import") && call.method === "POST").length;
const previousUploadCount = countSurveyUploads();
addFile("#energy-survey-input", new File(["cancel before POST"], "取消调研.docx"));
root.querySelector(".energy-status button").click();
await wait(15);
assert.equal(countSurveyUploads(), previousUploadCount, "cancelled input must not be posted");
assert.equal(headingTexts()[0], "1 能耗复核", "cancelling does not discard unsaved work");
addFile("#energy-survey-input", new File(["synthetic"], "调研.docx"));
assert.match(root.querySelector(".energy-status").textContent, /正在准备上传.+第 1\/1 份.+调研\.docx/u);
await importRead.promise;
await wait(1);
assert.match(root.querySelector(".energy-status").textContent, /正在读取文件.+第 1\/1 份.+调研\.docx/u);
assert.equal(root.querySelector('progress[aria-label="已处理文件数"]').max, 1);
assert.equal(root.querySelector('progress[aria-label="已处理文件数"]').value, 0);
extractionPhase = "model";
await importModel.promise;
await wait(1);
assert.match(root.querySelector(".energy-status").textContent, /正在用本地模型 本机测试抽取资料.+已抽取 1\/2 段/u);
const importProgressCalls = () => calls.filter(({ route }) => route.startsWith("/api/energy/import-progress?")).length;
const progressPolls = importProgressCalls();
finishImport.resolve();
await wait(1);
assert.equal(root.querySelector(".energy-source strong").textContent, "调研.docx");
assert.equal(calls.findLast(call => call.route === "/api/energy/database/surveys/import").body.archiveToLibrary, true);
const rainfallConsent = () => root.querySelector("dialog.energy-modal[open]");
const rainfallDownloadCalls = () => calls.filter(call => call.route === "/api/energy/database/rainfall/acquisition" && call.method === "POST");
assert.match(rainfallConsent().textContent, /福建省宁德市.*是否搜索并下载/u);
assert.equal(rainfallDownloadCalls().length, 0, "Import checks the local catalog before asking for a download.");
button("同意并下载").click();
await wait(1);
assert.equal(rainfallDownloadCalls().length, 1);
assert.match(rainfallConsent().textContent, /降水数据来源暂不可用/u);
assert.equal(button("同意并下载").disabled, false, "An unavailable data source can be retried.");
button("同意并下载").click();
await wait(1);
assert.equal(rainfallDownloadCalls().length, 2);
assert.match(rainfallConsent().textContent, /降水数据已入库并加载/u);
button("查看降水数据").click();
await wait(1);
assert.match(root.querySelector("#energy-database-rainfall").textContent, /宁德市代表点日降水量/u);
assert.match(rainfallConsent().textContent, /河南省辉县市.*2025-11-15 至 2026-03-15.*是否下载日平均及逐小时气温/u);
assert.equal(calls.filter(call => call.route === "/api/energy/database/weather" && call.method === "POST").length, 0);
byText("dialog.energy-modal[open] button", "暂不下载").click();
root.querySelector('[aria-label="关闭数据库"]').click();
assert.equal(rainfallConsent(), null);
assert.equal(root.querySelector(".energy-status progress"), null);
await wait(1050);
assert.equal(importProgressCalls(), progressPolls);
assert.match(root.querySelector(".energy-conflict").textContent, /确认建筑面积/);
root.querySelector(".energy-conflict-option").click();
await wait(1);
assert.equal(field("area").textContent, "800");
assert.equal(root.querySelectorAll(".energy-conflict").length, 0);
assert.match(paragraphText("p2").textContent, /核定后的建筑面积 800.*年度用电量 16,000/);
assert.match(paragraphText("t0-r0-c0-p0").textContent, /台账面积 800/);

context("p3");
byText(".energy-context button", "插入图片").click();
addFile("#energy-image-input", new File(["synthetic"], "现场.png", { type: "image/png" }));
await wait(1);
assert.equal(root.querySelector(".energy-exhibit img").getAttribute("src"), "/api/energy/image?id=asset-id&workspace=C%3A%5C%E9%A1%B9%E7%9B%AE+A");
assert.equal(calls.at(-1).body.after, "p3");
assert.equal(root.querySelector(".energy-exhibit figcaption").textContent, "图1-现场");
button("图1-现场").click();
setInput(root.querySelector('dialog [aria-label="图片说明"]'), "改造前照明");
button("应用编辑").click();
assert.equal(root.querySelector(".energy-exhibit figcaption").textContent, "图1-改造前照明");
key(root.querySelector(".energy-paper"), "z");
assert.equal(root.querySelector(".energy-exhibit figcaption").textContent, "图1-现场");
key(root.querySelector(".energy-paper"), "y");
assert.equal(root.querySelector(".energy-exhibit figcaption").textContent, "图1-改造前照明");

for (const kind of ["table", "chart"]) {
  const range = document.createRange();
  range.selectNodeContents(anchor("p3").firstElementChild);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  const label = kind === "chart" ? "绘制图表" : "绘制表格";
  anchor("p3").dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "F10", shiftKey: true }));
  assert.equal(button(label).disabled, false);
  button(label).click();
  assert.match(root.querySelector("dialog blockquote").textContent, /照明 120 kWh/);
  root.querySelector('dialog button[type="submit"]').click();
  await wait(1);
  assert.equal(calls.at(-1).body.kind, kind);
  assert.equal(calls.at(-1).body.after, "p3");
}
assert.equal(root.querySelectorAll(".energy-chart-bar").length, 2);

assert.equal(byText(".energy-editor-actions button", "产品库"), undefined);
root.querySelector('.energy-editor-actions [aria-label="方案编辑操作"]').click();
byText(".energy-context button", "插入产品").click();
await wait(1);
assert.equal(root.querySelector(".energy-product img").getAttribute("src"), products[0].image);
assert.equal(root.querySelector(".energy-product img").alt, `${products[0].type}（类型示意）`);
assert.match(root.querySelector(".energy-product-source").textContent, /图片为类型示意/u);
assert.match(root.querySelector(".energy-product").textContent, /EX-L01.*功率.*10 W.*办公走廊/);
button("插入方案").click();
await wait(1);
assert.equal(root.querySelectorAll(".energy-exhibit").length, 4);

setInput(input, "请补充灯具更换后测量要求。");
assert.equal(tab(input), true);
assert.equal(input.value, "请补充灯具更换后测量要求。");
root.querySelector(".energy-send").click();
await wait(1);
assert.equal(input.value, "");
assert.match(anchor("p3").textContent, /现场复测/);
assert.match(root.querySelector(".energy-timeline").textContent, /已补充节能说明/);
assert(!byText("a", "下载 DOC").hasAttribute("href"));
button("确认保存").click();
await wait(1);
assert.match(byText("a", "下载 DOC").href, /format=doc&workspace=/);
assert.match(byText("a", "下载 PDF").href, /format=pdf&workspace=/);
assert.equal(snapshot().state.outline.added[0].title, "复核资料");
assert.equal(snapshot().state.edits.p1, "能耗复核");
assert.equal(snapshot().state.exhibits.find(item => item.kind === "image").title, "改造前照明");
const mixedEdit = snapshot().state.edits.p2;
const cellEdit = snapshot().state.edits["t0-r0-c0-p0"];
assert.ok(Array.isArray(mixedEdit) && Array.isArray(cellEdit));
assert.deepEqual(mixedEdit.filter(part => typeof part !== "string"), [{ field: "area" }, { field: "total" }]);
assert.deepEqual(cellEdit.filter(part => typeof part !== "string"), [{ field: "area" }]);

const savedProse = paragraphText("p3");
savedProse.focus();
editText(savedProse, savedProse.firstChild, 0, 0, "追加：");
assert(!byText("a", "下载 DOCX").hasAttribute("href"));
button("撤销").click();
assert.match(byText("a", "下载 DOCX").href, /format=docx&workspace=/);
button("恢复").click();
assert(!byText("a", "下载 DOCX").hasAttribute("href"));
assert.match(paragraphText("p3").textContent, /^追加：/);

setField(field("area"), "");
setInput(input, "为什么当前计算显示待核？");
root.querySelector(".energy-send").click();
await wait(340);
assert.equal(snapshot().state.values.area, "800");
assert.equal(field("area").textContent, "");
assert.equal(fieldSlot("total").dataset.placeholder, "「待核」");
assert.equal(fieldSlot("total").hasAttribute("data-empty"), true);
assert.equal(field("total").textContent, "");
assert.match(paragraphText("p3").textContent, /^追加：/);
assert.match(root.querySelector(".energy-timeline").textContent, /需要复核建筑面积/);

setField(field("area"), "800");
root.querySelector('[aria-label="关闭方案编辑"]').click();
assert(root.querySelector("#energy-drawer").classList.contains("hidden"));
input.focus();
assert.equal(input.placeholder, "请根据调研资料生成报告");
assert.equal(suggestionHint.hidden, false);
assert.equal(tab(input, { shiftKey: true }), true);
assert.equal(tab(input, { isComposing: true }), true);
assert.equal(input.value, "");
const chatCount = calls.filter(({ route }) => route === "/api/energy/chat").length;
assert.equal(tab(input), false);
assert.equal(input.value, "请根据调研资料生成报告");
assert.equal(document.activeElement, input);
assert.equal(input.selectionStart, input.value.length);
assert.equal(suggestionHint.hidden, true);
assert.equal(root.querySelector(".energy-send").disabled, false);
assert.equal(root.querySelector(".energy-chat-generate").disabled, false);
assert.equal(calls.filter(({ route }) => route === "/api/energy/chat").length, chatCount);
assert.equal(tab(input), true);
root.querySelector(".energy-send").click();
const schemeMeter = () => root.querySelector('progress[aria-label="方案处理进度"]');
const energyStatus = root.querySelector(".energy-status");
assert.match(energyStatus.textContent, /正在准备方案/);
assert(schemeMeter() && !schemeMeter().hasAttribute("value"));
await reportStarted.promise;
await wait(1);
assert.equal(schemeMeter().max, 4);
assert.equal(schemeMeter().value, 1);
assert.match(energyStatus.textContent, /正在处理 第 2 章 合作模式/);
assert.match(energyStatus.textContent, /已完成 1\/4 章/);
retryingChapter = true;
await reportRetried.promise;
await wait(1);
assert.equal(schemeMeter().value, 2);
assert.match(energyStatus.textContent, /正在重试 第 2 章 合作模式/);
finishReport.resolve();
await wait(1);
assert.equal(schemeMeter(), null);
assert(!root.querySelector("#energy-drawer").classList.contains("hidden"));
assert.match(anchor("p3").textContent, /已核对的灯具台账/);
assert.equal(field("total").textContent, "16,000");

setInput(input, "请测试修改失败");
root.querySelector(".energy-send").click();
await editStarted.promise;
await wait(1);
assert.match(energyStatus.textContent, /正在修改方案/);
assert(schemeMeter() && !schemeMeter().hasAttribute("value"));
failEdit.resolve();
await wait(1);
assert.equal(schemeMeter(), null);
assert.match(energyStatus.textContent, /第 2 章 合作模式处理失败/);
assert.equal(input.value, "请测试修改失败");
const chatPollCount = () => calls.filter(({ route }) => route.startsWith("/api/energy/chat-progress?")).length;
const finishedChatPolls = chatPollCount();
assert([...chatProgressSignals.values()].every(signal => signal.aborted));
await wait(1050);
assert.equal(chatPollCount(), finishedChatPolls);

workspace = "C:\\项目 B";
energy.workspaceChanged();
await wait(1);
assert.equal(field("area"), null, "The proposal stays private until its administrator entry is opened.");
assert.equal(root.querySelectorAll(".energy-exhibit").length, 0);
assert(!byText("a", "下载 PDF").hasAttribute("href"));

showSurveyReadiness = true;
openDatabasePage("调研报告");
const survey = root.querySelector("#energy-survey");
assert(survey && root.querySelector(".energy-work").classList.contains("hidden"));
await wait(1);
assert.match(survey.textContent, /数据完整性 · 待补资料/u);
assert.match(survey.textContent, /光伏 可初算，待核/u);
assert.match(survey.textContent, /历史绝对偏差 P90 为 24 百分点（5 个同口径项目）/u);
assert.match(survey.textContent, /基准年电费缺少输入/u);
showSurveyReadiness = false;
assert.deepEqual([...root.querySelectorAll(".energy-database-nav button")].map(item => item.textContent),
  ["调研报告", "技术措施库", "数据检索", "项目数据包与基线核定", "多目标比选", "热源比选", "组合与方案审定", "实施核验与结算", "数据回流与学习"]);
assert.deepEqual([...root.querySelectorAll("#energy-database-library .energy-data-search-nav button")].map(item => item.textContent),
  ["资料检索", "数据处理", "产品库", "通用系数参数库", "气象数据", "降水数据"]);
openDatabasePage("数据回流与学习");
await wait(5);
openDatabasePage("技术措施库");
await wait(10);
const measuresHost = root.querySelector("#energy-database-measures");
const measureClick = name => [...measuresHost.querySelectorAll("button")].find(b=>b.textContent===name).click();
assert.equal(measuresHost.querySelectorAll(".measure-entry").length,54);
const searchMeasure=measuresHost.querySelector("[type=search]");
searchMeasure.value="夜间基础负荷偏高";
searchMeasure.dispatchEvent(new Event("input"));
assert.equal(measuresHost.querySelectorAll(".measure-entry").length,3);
measureClick("重置");
measuresHost.querySelector("textarea").value="灯具老旧";
measureClick("诊断改造机会");
await wait(10);
assert.match(measuresHost.querySelector(".measure-card").textContent,/灯具老旧.*可能原因.*建筑面积/u);
assert(measuresHost.querySelector(".measure-card .energy-primary").disabled);
measuresHost.querySelector(".measure-card input[type=checkbox]").click();
assert(!measuresHost.querySelector(".measure-card .energy-primary").disabled);
measureClick("确认所选措施");
await wait(10);
assert.match(measuresHost.querySelector(".measure-card").textContent,/已确认排查范围.*打开照明优化参数卡/u);
assert.match(measuresHost.textContent,/最近 1 条.*test.*E-02.*重新核查/u);
measureClick("E-07 专项测算");
const motorForm=measuresHost.querySelector("form.measure-card");
const motorField=name=>motorForm.querySelector("[name="+name+"]");
assert.match(motorForm.textContent,/按电机效率初算/);
assert.equal(motorField("before").disabled,true);
for(const [name,value] of [["shaft","2"],["source","P1"],["boundary","东楼"]])motorField(name).value=value;
motorField("same").click();
measureClick("预览测算");await wait(5);
assert.equal(estimateCalls.length,0);
motorField("verified").click();
measureClick("预览测算");await wait(10);
assert.deepEqual(estimateCalls.pop().calc.values,{shaft:2,verified:1});
motorField("projected").click();
assert.match(motorForm.textContent,/按功率差核验/);
assert.doesNotMatch(motorForm.textContent,/确认保存本次测算/);
assert.equal(motorField("verified").disabled,true);
motorField("before").value="3";
measureClick("预览测算");await wait(10);
assert.deepEqual(estimateCalls.pop().calc.values,{before:3});
measureClick("E-03 专项测算");
const estimation=measuresHost.querySelector("form.measure-card");
assert.equal(estimation.querySelector("[name=price]").value,"0.8");
for(const [name,value] of [["power","2"],["source","A-1"],["boundary","东楼回路"]])estimation.querySelector("[name="+name+"]").value=value;
estimation.querySelector("[name=same]").click();
measureClick("预览测算");
await wait(10);
assert.match(estimation.textContent,/250 kWh.*180/);
assert.deepEqual(estimateCalls.map(call=>call.accept),[false]);
estimation.querySelector("[name=power]").dispatchEvent(new Event("input",{bubbles:true}));
assert(!estimation.textContent.includes("确认保存本次测算"));
measureClick("预览测算");await wait(10);measureClick("确认保存本次测算");await wait(15);
assert.deepEqual(estimateCalls.map(call=>call.accept),[false,false,true]);
openDatabasePage("数据回流与学习");
await wait(5);
const feedbackHost = root.querySelector("#energy-database-feedback");
assert.match(feedbackHost.textContent, /2026-12-16 00:10:00.*总建筑面积.*1200.*1350.*修正/u);
assert.equal(feedbackHost.querySelector("em"), null);
assert.equal(button("下载跨项目实绩").hidden, true);
assert.equal(button("实绩看板").hidden, true);
assert.equal(button("导出跨项目样本").hidden, true, "Cross-project samples require the administrator surface.");
assert.match(feedbackHost.querySelector("details").textContent, /<em>上传材料<\/em>.*event-32/u);
const feedbackSearch = feedbackHost.querySelector("input[type=search]");
const feedbackDownload = feedbackHost.querySelector(".feedback-actions .energy-primary");
assert.equal(feedbackDownload.disabled, false);
feedbackSearch.value = "没有这条数据";
feedbackSearch.dispatchEvent(new window.Event("input", { bubbles: true }));
assert.equal(feedbackDownload.disabled, true);
feedbackHost.querySelector("form").dispatchEvent(new window.Event("submit", { cancelable: true }));
await wait(5);
assert.match(feedbackHost.textContent, /没有匹配的记录/u);
assert.equal(feedbackDownload.disabled, true);
feedbackHost.querySelector("form button[type=button]").click();
await wait(5);
assert.equal(feedbackDownload.disabled, false);
assert.equal(feedbackSearch.value, "");
const learningButton = name => [...feedbackHost.querySelectorAll("button")].find(item => item.textContent === name);
learningButton("学习审核").click();
await wait(5);
assert.match(feedbackHost.querySelector(".learning-body").textContent, /设备单价.*待审核.*1500.*仅 1 条记录/u);
assert.match(feedbackHost.querySelector(".learning-board").textContent, /跨项目学习 · 办公建筑 · 郑州市/u);
const filterLearning = (name, value) => {
  const select = feedbackHost.querySelector('[aria-label="' + name + '"]');
  select.value = value;
  select.dispatchEvent(new window.Event("change", { bubbles: true }));
  return feedbackHost.querySelector(".learning-body").textContent;
};
assert.match(filterLearning("推荐来源", "peer"), /跨项目 · 照明优化.*中位数 38.*2 个独立项目.*35 – 41/u);
assert.equal(learningButton("查看原记录"), undefined);
assert.match(filterLearning("改造措施", "rainwater"), /没有符合条件/u);
assert.match(filterLearning("推荐来源", "local"), /设备单价/u);
assert.equal(feedbackDownload.hidden, true);
feedbackHost.querySelector(".learning-actions input").value = "复核报价";
learningButton("通过推荐").click();
await wait(10);
assert.equal(testRecommendation.note, "复核报价");
assert.match(feedbackHost.querySelector(".learning-body").textContent, /已通过.*撤销通过/u);
learningButton("撤销通过").click();
await wait(10);
assert.equal(testRecommendation.action, "revoke");
learningButton("查看原记录").click();
await wait(5);
assert.equal(feedbackSearch.value, "event-32");
assert.equal(feedbackDownload.hidden, false);
openDatabasePage("通用系数参数库");
await wait(5);
const coefficientHost = root.querySelector("#energy-database-coefficients");
assert.match(coefficientHost.textContent, /雨水回收目标节水率.*总技术方案/u);
assert(coefficientHost.querySelectorAll('.energy-coefficient-row input')[1].disabled);
coefficientHost.querySelector(".energy-coefficient-row input").click();
button("填入调研报告（1）").click();
const coefficientModal = root.querySelector("dialog.energy-modal[open]");
assert.match(coefficientModal.textContent, /雨水回收目标节水率.*3 %/u);
coefficientModal.querySelector(".energy-modal-actions button").click();
openDatabasePage("热源比选");
await wait(1);
const heatSourceHost = root.querySelector("#energy-database-heatSource");
const heatSourceToggle = heatSourceHost.querySelector('[role="switch"]');
assert.equal(databaseTab("热源比选").getAttribute("aria-current"), "page");
assert.equal(heatSourceToggle.checked, false);
heatSourceToggle.click();
await wait(1);
assert(heatSourceToggle.checked);
assert(!heatSourceHost.querySelector(".hs-form").hidden);
assert(heatSourceSettings.get(taskScope("default")).enabled);
openDatabasePage("数据处理");
await wait(1);
const processingHost = root.querySelector("#energy-database-processing");
assert.equal(databaseTab("数据处理").getAttribute("aria-current"), "page");
assert.equal(databaseTab("数据检索").getAttribute("aria-current"), "page");
assert.equal(processingHost.parentElement.id, "energy-database-library");
assert.equal(processingHost.hidden, false);
assert.equal(survey.closest(".energy-database-host").hidden, true);
assert.match(processingHost.textContent, /导入办公楼资料.*暂无处理记录/su);
assert(calls.some(({ route }) => route.startsWith("/api/data/processing?")));
openDatabasePage("调研报告");
assert(processingHost.hidden);
assert.equal(byText(".energy-bar-actions button", "调研报告"), undefined);
assert.equal(byText(".energy-bar-actions button", "项目知识库"), undefined);
const formButton = title => [...survey.querySelectorAll("button")].find(node => node.textContent.trim() === title);
assert(formButton("上传调研报告"));
const surveyInput = survey.querySelector('input[id$="area"], input[aria-label^="建筑面积"]');
assert(surveyInput?.readOnly);
const help = survey.querySelector('button[aria-label*="建筑面积"]');
assert(help);
help.click();
assert.match(survey.querySelector("dialog[open]").textContent, /统计边界一致/);
survey.querySelector("dialog").close();
formButton("编辑").click();
assert.equal(surveyInput.readOnly, false);
setInput(surveyInput, "735");
formButton("保存").click();
await wait(1);
assert.equal(calls.findLast(call => call.route === "/api/energy/database/surveys/save").body.values.area, "735");
assert(surveyInput.readOnly);
formButton("联网补齐").click();
assert.match(input.value, /联网搜索补齐调研报告/);
root.querySelector(".energy-send").click();
await wait(1);
openDatabasePage("调研报告");
assert.equal(survey.querySelector("#energy-survey-field-factor").value, "20");
assert.equal(survey.querySelector(".energy-survey-source a").href, "https://example.gov.cn/survey");
assert.equal(root.querySelector(".energy-message-links a").href, "https://example.gov.cn/survey");
formButton("生成报告").click();
await wait(1);
assert.equal(calls.findLast(call => call.route === "/api/energy/chat").body.quick, undefined);
assert(!root.querySelector(".energy-paper-scroll").classList.contains("hidden"));

for (const question of ["为什么不能生成完整报告？", "只修改第3章，保留其余内容。", "请解释如何根据调研资料生成报告", "不要生成完整报告", "请生成第3.1节的完整方案"]) {
  assert.equal(isEnergyReportRequest(question), false, question);
}
assert.equal(root.querySelector("[aria-label='按项目生成方案']"), null);
assert.equal(root.querySelector(".energy-quick-toggle"), null);

const libraryButton = databaseTab("数据检索");
assert.equal(libraryButton.previousElementSibling.textContent.trim(), "技术措施库");
openDatabasePage("数据检索");
await wait(1);
const library = root.querySelector("#energy-library");
const libraryAction = label => byText("#energy-library button", label);
assert.equal(libraryButton.getAttribute("aria-current"), "page");
assert.equal(library.getAttribute("aria-label"), "数据检索");
assert.match(library.querySelector(".energy-library-count").textContent, /暂无归档资料/);
const retrievalStatus = library.querySelector(".energy-library-retrieval-status");
assert.equal(retrievalStatus.textContent, "关键词 + 语义检索 · text-embedding-v4");
addFile('#energy-library input[type="file"]', new File(["内容"], "核验台账.pdf", { type: "application/pdf" }));
await wait(1);
assert.equal(calls.findLast(call => call.route === "/api/energy/database/projects/add").body.files[0].name, "核验台账.pdf");
assert.match(library.querySelector(".energy-library-card").textContent, /核验台账.pdf.*Markdown/);
assert.match(library.querySelector(".energy-library-card a").href, /kind=original/);
assert.match(library.querySelectorAll(".energy-library-card a")[1].href, /kind=markdown/);
assert.match(byText("#energy-library a", "保存原件").href, /download=1/);
assert.equal(library.querySelector('[role="switch"]').checked, true);
assert.equal(retrievalStatus.textContent, "关键词 + 语义检索 · text-embedding-v4 · 已向量化 1/2 段");

setInput(library.querySelector(".energy-library-search input"), "建筑面积");
library.querySelector(".energy-library-search").requestSubmit();
await wait(1);
assert.match(library.querySelector(".energy-library-locator").textContent, /第 4 页.*表 2/);
assert.match(library.querySelector(".energy-library-card a").href, /#page=4$/);
assert(!byText("#energy-library a", "保存原件").hash, "Saving the entire original omits the result page fragment.");
assert.equal(retrievalStatus.textContent, "关键词 + 语义检索 · text-embedding-v4");
setInput(library.querySelector(".energy-library-search input"), "备用关键词");
library.querySelector(".energy-library-search").requestSubmit();
await wait(1);
assert.equal(retrievalStatus.textContent, "本次回退到关键词检索");
library.querySelector('[role="switch"]').click();
await wait(1);
assert.equal(calls.findLast(call => call.route === "/api/energy/database/projects/toggle").body.enabled, false);
assert.equal(library.querySelector('[role="switch"]').checked, false);
assert.match(library.querySelector(".energy-library-card").textContent, /已停用/);

libraryAction("公式图谱").click();
const formulaChoice = library.querySelector(".energy-library-graph-form select");
formulaChoice.value = "total";
formulaChoice.dispatchEvent(new Event("change", { bubbles: true }));
library.querySelector(".energy-library-graph-form").requestSubmit();
await wait(1);
assert.equal(calls.findLast(call => call.route === "/api/energy/database/projects/graph").body.formulaId, "total");
assert.match(library.querySelector(".energy-library-parameter-node").textContent, /建筑面积735 ㎡/);
assert.equal(library.querySelector(".energy-library-source-node"), null);

libraryAction("归档资料").click();
library.querySelector('[role="switch"]').click();
await wait(1);
assert.equal(library.querySelector('[role="switch"]').checked, true);
libraryAction("公式图谱").click();
library.querySelector(".energy-library-graph-form").requestSubmit();
await wait(1);
assert.match(library.querySelector(".energy-library-source-node").textContent, /核验台账.pdf第 4 页.*表 2/);
libraryAction("归档资料").click();
libraryAction("清除").click();
await wait(1);
library.querySelector(".energy-library-remove").click();
assert.match(library.querySelector("dialog[open]").textContent, /删除《核验台账.pdf》/);
libraryAction("确认删除").click();
await wait(1);
assert.equal(calls.findLast(call => call.route === "/api/energy/database/projects/delete").body.id, "new-archive");
assert.match(library.querySelector(".energy-library-count").textContent, /暂无归档资料/);
setInput(library.querySelector(".energy-library-search input"), "办公走廊的筒灯");
library.querySelector(".energy-library-search").requestSubmit();
await wait(1);
assert.match(library.querySelector(".energy-library-card").textContent, /LED 筒灯.*办公走廊/u);
libraryAction("定位来源").click();
await wait(1);
assert.equal(libraryButton.getAttribute("aria-current"), "page");
assert.equal(databaseTab("产品库").getAttribute("aria-current"), "page");
assert.match(root.querySelector("#energy-database-products .energy-product").textContent, /LED 筒灯.*EX-L01/u);

const newTask = button("新任务");
const taskPicker = root.querySelector(".energy-task-select");
assert.equal(newTask.previousElementSibling.textContent, "办公楼合同能源管理");
const taskOption = id => root.querySelector(`.energy-task-option[data-task-id="${id}"]`);
const taskRemove = id => root.querySelector(`.energy-task-remove[data-task-id="${id}"]`);
const taskModal = () => root.querySelector("dialog.energy-modal[open]");
const modalAction = text => [...taskModal().querySelectorAll("button")].find(node => node.textContent.trim() === text);
const renameOption = () => root.querySelector(".energy-task-context [data-task-action=rename]");
assert.equal(taskPicker.dataset.activeTaskId, "default");
button("编辑方案").click();
await wait(1);
openDatabasePage("数据回流与学习");
await wait(5);
assert.equal(button("导出跨项目样本").hidden, false);
assert.equal(button("下载跨项目实绩").hidden, false);
assert.equal(button("实绩看板").hidden, false);
assert.equal(root.querySelector('select[aria-label="回流数据下载格式"]').value, "xlsx");
closeDatabase();
setField(field("area"), "825");
assert.equal(snapshot().state.values.area, "735");
newTask.click();
await wait(1);
assert.equal(snapshot().state.values.area, "825", "Switching tasks must retain unsaved draft data.");
assert.equal(taskPicker.dataset.activeTaskId, addedTask);
assert.equal(window.localStorage.getItem("ccagent.energy.task:" + workspace), addedTask);
assert.equal(input.value, "");
assert.match(root.querySelector(".energy-timeline").textContent, /开始编制节能改造方案/);
assert(root.querySelector("#energy-drawer").classList.contains("hidden"));
button("编辑方案").click();
await wait(1);
assert.equal(field("area").textContent, "");
setField(field("area"), "140");
button("确认保存").click();
await wait(1);
assert.equal(snapshot(addedTask).state.values.area, "140");
assert.equal(snapshot().state.values.area, "825");
assert.equal(new URL(byText("a", "下载 DOCX").href).searchParams.get("task"), addedTask);

taskPicker.click();
const contextMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 55 });
assert.equal(taskOption(addedTask).dispatchEvent(contextMenu), false);
assert.equal(renameOption().textContent, "重命名");
renameOption().click();
assert.match(taskModal().textContent, /重命名任务/);
const taskName = taskModal().querySelector('[aria-label="任务名称"]');
assert.equal(taskName.value, "任务 1");
setInput(taskName, "办公楼节能改造");
modalAction("保存名称").click();
await wait(1);
assert.equal(taskPicker.dataset.activeTaskId, addedTask);
assert.match(taskPicker.textContent, /办公楼节能改造/);
assert.equal(field("area").textContent, "140");
assert.deepEqual(calls.findLast(call => call.method === "PATCH").body, { title: "办公楼节能改造" });

taskPicker.click();
const keyboardMenu = new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true });
assert.equal(taskOption("default").dispatchEvent(keyboardMenu), false);
assert.equal(document.activeElement, renameOption());
renameOption().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
assert.equal(document.activeElement, taskOption("default"));
taskOption("default").click();
await wait(1);
assert.equal(taskPicker.dataset.activeTaskId, "default");
button("编辑方案").click();
await wait(1);
assert.equal(field("area").textContent, "825");

taskPicker.click();
taskRemove(addedTask).click();
assert.match(taskModal().textContent, /办公楼节能改造/);
modalAction("取消").click();
assert(!calls.some(call => call.method === "DELETE"));

if (taskPicker.getAttribute("aria-expanded") === "false") taskPicker.click();
taskOption(addedTask).click();
await wait(1);
assert.equal(taskPicker.dataset.activeTaskId, addedTask);
taskPicker.click();
taskRemove(addedTask).click();
modalAction("确认删除").click();
await wait(1);
assert.equal(calls.findLast(call => call.method === "DELETE").route, "/api/energy/tasks/" + addedTask);
assert.equal(taskPicker.dataset.activeTaskId, "default");
assert.equal(window.localStorage.getItem("ccagent.energy.task:" + workspace), "default");
assert.equal(snapshot().state.values.area, "825");
assert.equal(snapshots.has(taskScope(addedTask)), false);

taskPicker.click();
taskRemove("default").click();
modalAction("确认删除").click();
await wait(1);
assert.match(root.querySelector(".energy-timeline").textContent, /暂无任务/);
assert(!newTask.disabled);
assert.equal(window.localStorage.getItem("ccagent.energy.task:" + workspace), null);
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
assert.match(root.querySelector(".energy-timeline").textContent, /暂无任务/);
newTask.click();
await wait(1);
assert.equal(taskPicker.dataset.activeTaskId, freshTask);
assert.deepEqual(snapshot(freshTask).state.values, {});

button("编辑方案").click();
await wait(1);
const waterCard = () => anchor("p155").querySelector(".energy-formula");
const calculateCalls = () => calls.filter(call => new URL(call.route, window.location.href).pathname.endsWith("/calculate"));
const parameterPreview = () => taskModal().querySelector("p.energy-parameter-preview[role=status]");
const saveStatusText = () => root.querySelector(".energy-save-status").textContent;
assert.equal(waterCard().querySelector("summary").textContent, "节水率目标 待核");
assert.equal(waterCard().querySelector(".energy-formula-detail p").textContent, "节水率目标＝目标节水率");
assert.equal(field("waterTargetPct").getAttribute("contenteditable"), "plaintext-only");
waterCard().querySelector("button").click();
assert.deepEqual([...taskModal().querySelectorAll(".energy-parameter > label")].map(label => label.textContent), ["目标节水率（%）"]);
assert(parameterPreview());
const stalePreview = Promise.withResolvers();
nextCalculation = () => stalePreview.promise;
setInput(taskModal().querySelector(".energy-parameters textarea"), "91");
await wait(260);
assert.equal(calculateCalls().at(-1).body.values.waterTargetPct, "91");
setInput(taskModal().querySelector(".energy-parameters textarea"), "98");
await wait(260);
assert.match(parameterPreview().textContent, /节水率目标\s+98\s+%/u);
assert.equal(calculateCalls().at(-1).body.values.waterTargetPct, "98");
stalePreview.resolve();
await wait(1);
assert.match(parameterPreview().textContent, /节水率目标\s+98\s+%/u, "A late preview cannot overwrite a newer value.");
assert.equal(waterCard().querySelector("summary").textContent, "节水率目标 待核");
assert.equal(field("proposalWaterTargetPct").textContent, "");
assert.deepEqual(snapshot(freshTask).state.values, {});
root.querySelector('[aria-label="关闭对话框"]').click();
assert.equal(taskModal(), null);
assert.equal(field("waterTargetPct").textContent, "");

waterCard().querySelector("button").click();
setInput(taskModal().querySelector(".energy-parameters textarea"), "3");
const applying = Promise.withResolvers();
nextCalculation = () => applying.promise;
const beforeApply = calculateCalls().length;
modalAction("应用参数").click();
assert.equal(calculateCalls().length, beforeApply + 1, "Applying parameters submits the calculation before the editing debounce.");
assert.equal(calculateCalls().at(-1).body.values.waterTargetPct, "3");
assert.match(saveStatusText(), /正在重新计算/u);
applying.resolve();
await wait(1);
assert.equal(waterCard().querySelector("summary").textContent, "节水率目标 3 %");
assert.equal(paragraphText("p155").textContent, "节水率目标为3%。");
assert.equal(waterCard().querySelector("button").textContent, "填写参数");
assert.equal(field("proposalWaterTargetPct").textContent, "3");
field("proposalWaterTargetPct").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
assert.deepEqual([...taskModal().querySelectorAll(".energy-parameter > label")].map(label => label.textContent), ["目标节水率（%）"]);
assert.deepEqual(reviewValues(), ["3"], "The linked table value opens the existing target as its only parameter.");
setInput(taskModal().querySelector(".energy-parameters textarea"), "4.5");
nextCalculation = () => { throw new Error("测试计算服务不可用"); };
modalAction("应用参数").click();
await wait(1);
assert.match(root.textContent, /公式计算失败/u);
assert.equal(field("waterTargetPct").textContent, "4.5");
assert.deepEqual(snapshot(freshTask).state.values, {});
const beforeRetry = calculateCalls().length;
button("重试计算").click();
assert.equal(calculateCalls().length, beforeRetry + 1);
assert.equal(calculateCalls().at(-1).body.values.waterTargetPct, "4.5");
await wait(1);
assert.doesNotMatch(root.textContent, /公式计算失败/u);
assert.equal(waterCard().querySelector("summary").textContent, "节水率目标 4.5 %");
assert.equal(paragraphText("p155").textContent, "节水率目标为4.5%。");
assert.equal(field("proposalWaterTargetPct").textContent, "4.5");
const editorFooter = root.querySelector(".energy-editor-footer");
const reloadForSave = button("载入最新版本");
nextSaveError = Object.assign(new Error("请核对段落内容。"), { status: 400, code: "ENERGY_EDIT" });
button("确认保存").click();
await wait(1);
assert.match(editorFooter.querySelector('[role="status"]').textContent, /保存失败。请核对段落内容/u);
assert.equal(reloadForSave.hidden, true);
assert.equal(snapshot(freshTask).state.values.waterTargetPct, undefined);

// The conversation (and its reload button) is hidden when the editor fills a narrow viewport.
snapshot(freshTask).state.revision++;
snapshot(freshTask).state.edits.p3 = "最新的方案备注。";
button("确认保存").click();
await wait(1);
assert.match(saveStatusText(), /保存失败。方案已在其他页面更新/u);
assert.equal(reloadForSave.closest("footer"), editorFooter);
assert.equal(reloadForSave.hidden, false);
assert.equal(field("waterTargetPct").textContent, "4.5");
reloadForSave.click();
await wait(350);
assert.equal(reloadForSave.hidden, true);
assert.equal(saveStatusText(), "待保存");
assert.equal(paragraphText("p3").textContent, "最新的方案备注。");
assert.equal(field("waterTargetPct").textContent, "4.5");
button("确认保存").click();
await wait(1);
assert.deepEqual(snapshot(freshTask).state.values, { waterTargetPct: "4.5" });
assert.equal(snapshot(freshTask).state.edits.p3, "最新的方案备注。");
assert.equal(saveStatusText(), "已保存");

snapshot(freshTask).projectDefaults = {
  factor: { value: "20", description: "按同范围历史用电量折算。", requiresVerification: true,
    sources: [{ label: "项目用电台账", url: "https://example.gov.cn/default-source" }] },
  waterTargetPct: { value: "3", description: "采用项目设计目标。" },
};
button("确认保存").click();
await wait(1);
context("p155");
byText(".energy-context button", "项目参数").click();
const solarMountSelect = taskModal().querySelector("select#energy-parameter-solarMountType");
assert.deepEqual([...solarMountSelect.options].map(option => option.value), ["", "屋顶", "地面", "建筑墙面"]);
const factorInput = taskModal().querySelector("#energy-parameter-factor");
const factorRow = factorInput.closest(".energy-parameter");
const factorDefault = factorRow.querySelector("button[aria-expanded]");
assert.equal(factorInput.value, "20");
assert.equal(factorDefault.textContent, "默认值");
assert.equal(factorDefault.getAttribute("aria-expanded"), "false");
factorDefault.click();
assert.equal(factorDefault.getAttribute("aria-expanded"), "true");
assert.equal(factorRow.querySelector(".energy-default-detail").hidden, false);
assert.match(factorRow.querySelector(".energy-default-detail").textContent, /按同范围历史用电量折算/u);
assert.equal(factorRow.querySelector("a").href, "https://example.gov.cn/default-source");
assert.equal(taskModal().querySelector("#energy-parameter-waterTargetPct").value, "4.5");
modalAction("应用参数").click();
assert.deepEqual(calculateCalls().at(-1).body.values, { waterTargetPct: "4.5" }, "Applying untouched defaults must leave them out of stored inputs.");
await wait(1);

const openFactorParameter = () => {
  context("p155");
  byText(".energy-context button", "项目参数").click();
  return taskModal().querySelector("#energy-parameter-factor");
};
const enteredFactor = openFactorParameter();
setInput(enteredFactor, "20");
assert.equal(enteredFactor.closest(".energy-parameter").querySelector("button[aria-expanded]").textContent, "查看默认值");
modalAction("应用参数").click();
assert.equal(calculateCalls().at(-1).body.values.factor, "20", "Re-entering a provisional preset must submit it as an explicit input.");
await wait(1);
button("确认保存").click();
await wait(1);
assert.equal(snapshot(freshTask).state.values.factor, "20");

const savedFactor = openFactorParameter();
const savedFactorRow = savedFactor.closest(".energy-parameter");
savedFactorRow.querySelector("button[aria-expanded]").click();
assert.equal(savedFactorRow.querySelector(".energy-default-detail button").hidden, false);
savedFactorRow.querySelector(".energy-default-detail button").click();
modalAction("应用参数").click();
assert.deepEqual(calculateCalls().at(-1).body.values, { waterTargetPct: "4.5" });
await wait(1);
button("确认保存").click();
await wait(1);
assert.equal(snapshot(freshTask).state.values.factor, undefined);

setInput(openFactorParameter(), "20");
modalAction("应用参数").click();
await wait(1);
const clearedFactor = openFactorParameter();
setInput(clearedFactor, "");
clearedFactor.dispatchEvent(new Event("blur"));
assert.equal(clearedFactor.value, "20");
modalAction("应用参数").click();
assert.deepEqual(calculateCalls().at(-1).body.values, { waterTargetPct: "4.5" });
await wait(1);

waterCard().querySelector("button").click();
assert.equal(modalAction("查看默认值").getAttribute("aria-expanded"), "false");
modalAction("查看默认值").click();
modalAction("采用默认值").click();
assert.deepEqual(reviewValues(), ["3"]);
await wait(260);
assert.match(parameterPreview().textContent, /节水率目标\s+3\s+%/u);
modalAction("应用参数").click();
assert.deepEqual(calculateCalls().at(-1).body.values, {});
await wait(1);
assert.equal(field("waterTargetPct").textContent, "3");
fieldSlot("waterTargetPct").querySelector(".energy-inline-default").click();
assert.equal(modalAction("默认值").getAttribute("aria-expanded"), "true");
setInput(taskModal().querySelector("#energy-parameter-waterTargetPct"), "5");
modalAction("应用参数").click();
await wait(1);
assert.equal(fieldSlot("waterTargetPct").querySelector(".energy-inline-default").hidden, true);
button("确认保存").click();
await wait(1);
assert.deepEqual(snapshot(freshTask).state.values, { waterTargetPct: "5" });
waterCard().querySelector("button").click();
setInput(taskModal().querySelector("#energy-parameter-waterTargetPct"), "");
modalAction("应用参数").click();
await wait(1);
assert.equal(field("waterTargetPct").textContent, "3");
button("确认保存").click();
await wait(1);
assert.deepEqual(snapshot(freshTask).state.values, {});

const totalCard = () => anchor("p2").querySelector(".energy-formula");
assert.match(totalCard().querySelector(".energy-formula-detail").textContent, /需核对 建筑面积填写参数$/u);
totalCard().querySelector("button").click();
assert.deepEqual(reviewValues(), ["", "20"]);
setInput(taskModal().querySelector("#energy-parameter-area"), "1000");
modalAction("应用参数").click();
await wait(1);
assert.equal(totalCard().querySelector("summary").textContent, "年度用电量 20,000 kWh");
assert.doesNotMatch(totalCard().querySelector(".energy-formula-detail").textContent, /待核|需核对/u);
assert.equal(totalCard().querySelector("button").textContent, "调整参数");
assert.match(field("total").title, /双击调整参数/u);
totalCard().querySelector("button").click();
assert.deepEqual(reviewValues(), ["20"]);
assert.equal(modalAction("默认值").getAttribute("aria-expanded"), "false");
root.querySelector('[aria-label="关闭对话框"]').click();
field("total").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
assert.deepEqual(reviewValues(), ["20"]);
root.querySelector('[aria-label="关闭对话框"]').click();
field("total").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 30 }));
byText(".energy-context button", "调整参数").click();
assert.deepEqual(reviewValues(), ["20"]);
setInput(taskModal().querySelector("#energy-parameter-factor"), "21");
modalAction("应用参数").click();
await wait(1);
assert.equal(totalCard().querySelector("summary").textContent, "年度用电量 21,000 kWh");

const financeDefaultOverrides = {};
const financeDefaultInputs = [];
const financeDefaultsUI = createEnergyFinanceUI({
  onInput(id, value) {
    financeDefaultInputs.push([id, value]);
    if (!value) delete financeDefaultOverrides[id];
  },
  onBlur() {}, onResolve() {}, onSave() {},
});
document.body.append(financeDefaultsUI.panel);
const financeDefaultDraft = {
  workspace: "default-test", financeValues: financeDefaultOverrides,
  snapshot: { state: {}, finance: { metrics: [], sections: [{
    id: "base-data", label: "表01 基础数据表", columns: ["测算取值", "取值依据"], note: "取值和来源随当前项目变化。",
    rows: [{ label: "费率", unit: "%", values: [0, "采用项目填报"] },
      { label: "不适用借款", unit: "元", values: [null, "未填写"], pending: false }],
  }], conflicts: [], groups: [{ id: "default-test", label: "财务输入", fields: [
    { id: "examplePct", label: "费率", unit: "%", value: "0", defaultValue: "0", usingDefault: true, defaultSource: "示例依据" },
    { id: "linkedAmount", label: "联动金额", unit: "元", value: "30", calculated: true, usingDefault: true, defaultSource: "来自方案默认参数" },
    { id: "requiredAmount", label: "核定金额", unit: "元", value: "", required: true },
  ] }] } },
};
const financeField = id => financeDefaultsUI.panel.querySelector(`input[name=${id}]`).closest(".energy-finance-field");
financeDefaultsUI.update(financeDefaultDraft);
financeDefaultsUI.setStatus(financeDefaultDraft);
const financeDefaultBadge = financeField("examplePct").querySelector("button[aria-controls]");
const financeDefaultDetail = document.getElementById(financeDefaultBadge.getAttribute("aria-controls"));
assert.equal(financeDefaultBadge.textContent, "默认值");
assert.equal(financeField("examplePct").querySelector("label").control.name, "examplePct");
financeDefaultBadge.click();
assert.equal(financeDefaultBadge.getAttribute("aria-expanded"), "true");
assert.match(financeDefaultDetail.textContent, /0 %。 示例依据/u);
assert.equal(financeDefaultDetail.querySelector("button").hidden, true);
assert.equal(financeField("linkedAmount").querySelector("button[aria-controls]").textContent, "默认值");
assert.equal(financeField("requiredAmount").querySelector("button[aria-controls]").hidden, true);
assert.equal(financeDefaultsUI.panel.querySelector(".energy-finance-schedule").value, "base-data");
assert.match(financeDefaultsUI.panel.querySelector(".energy-finance-sheet-note").textContent, /来源随当前项目变化/u);
assert.deepEqual(Array.from(financeDefaultsUI.panel.querySelectorAll("td.energy-finance-table-basis"), cell => cell.textContent),
  ["采用项目填报", "未填写"]);
assert.match(financeDefaultsUI.panel.querySelector("tbody").textContent, /不适用借款元—未填写/u);
financeDefaultOverrides.examplePct = "8";
financeDefaultsUI.update(financeDefaultDraft);
assert.equal(financeDefaultBadge.textContent, "查看默认值");
assert.equal(financeDefaultDetail.querySelector("button").hidden, false);
financeDefaultDetail.querySelector("button").click();
assert.deepEqual(financeDefaultInputs, [["examplePct", ""]]);
financeDefaultsUI.update(financeDefaultDraft);
assert.equal(financeField("examplePct").querySelector("input").value, "0");
assert.equal(financeDefaultBadge.textContent, "默认值");
financeDefaultsUI.panel.remove();

energy.close();
workspace = "C:\\刷新验证";
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
button("编辑方案").click();
await wait(1);
setField(field("area"), "500");
snapshot().state.values.factor = "2";
snapshot().state.revision++;
energy.close();
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
button("编辑方案").click();
await wait(1);
assert.equal(field("area").textContent, "500", "Reopening preserves local unsaved inputs");
await wait(350);
assert.equal(field("total").textContent, "1,000", "Reopening recalculates using the latest saved inputs");

root.querySelector('[aria-label="关闭方案编辑"]').click();
snapshot().state.values.factor = "3";
snapshot().state.revision++;
button("编辑方案").click();
await wait(350);
assert.equal(field("total").textContent, "1,500", "Reopening the proposal editor loads the latest draft");

snapshot().state.values.factor = "4";
snapshot().state.revision++;
window.dispatchEvent(new Event("focus"));
await wait(350);
assert.equal(field("area").textContent, "500", "Returning to the tab retains unsaved inputs");
assert.equal(field("total").textContent, "2,000", "Returning to the tab loads and recalculates the draft");

const snapshotReads = () => calls.filter(call => call.route === "/api/energy" && call.method === "GET").length;
const readsBeforePoll = snapshotReads();
const roleReadsBeforePoll = calls.filter(call => call.route === "/api/energy/admin").length;
await pollProposal();
assert.equal(snapshotReads(), readsBeforePoll);
assert.equal(calls.filter(call => call.route === "/api/energy/admin").length, roleReadsBeforePoll + 1, "Visible admin surfaces revalidate the role");
field("area").focus();
window.getSelection().collapse(field("area").firstChild, 2);
const unchangedRevision = snapshot().state.revision;
formulaVersion++;
await pollProposal();
await wait(350);
assert.equal(snapshot().state.revision, unchangedRevision);
assert.equal(field("total").textContent, "初算 2,000【待核】", "Updating a formula refreshes the visible editor at the same draft revision");
assert.equal(document.activeElement, field("area"));
assert.equal(window.getSelection().focusOffset, 2);
assert.match(field("total").title, /需|待核/);
assert.match(totalCard().textContent, /须核定统计边界/);
assert.equal(totalCard().querySelector("button").textContent, "核对参数");
totalCard().querySelector("button").click();
assert.match(parameterPreview().textContent, /初算 2,000【待核】.*须核定统计边界/);
const parameter = taskModal().querySelector("#energy-parameter-waterTargetPct");
setInput(parameter, "3");
await wait(260);
assert.match(parameterPreview().textContent, /年度用电量 2,000 kWh$/);
const readsInModal = snapshotReads();
await pollProposal();
assert.equal(snapshotReads(), readsInModal);
assert.equal(parameter.value, "3");
modalAction("应用参数").click();
await wait(1);
assert.equal(field("total").textContent, "2,000");
assert.doesNotMatch(totalCard().textContent, /初算|待核/);

energy.close();
workspace = "C:\\单台变压器参数";
const transformerFixture = [
  ["transformerOldModel", "原变压器型号", "S9-100/10-0.4"],
  ["transformerNewModel", "拟选变压器型号", "S20-M-100/10"],
  ["transformerCapacity", "单台额定容量", "100", "kVA"],
  ["transformerLoadPct", "单台实际负载率", "70", "%"],
  ["transformerActualKva", "单台实际负载", "70", "kVA"],
];
snapshot().projectDefaults = Object.fromEntries(transformerFixture.map(([id, label, value]) => [id, { value, description: label, requiresVerification: true }]));
snapshot().state.values = { area: "500", factor: "2", waterTargetPct: "3", transformerCapacity: "125" };
snapshot().template = { ...template,
  fields: [...template.fields, ...transformerFixture.map(([id, label, , unit]) => ({ id, label, unit, classification: "input" }))],
  blocks: [...template.blocks, paragraph("transformer", "p", ["单台容量", { field: "transformerCapacity" }])],
};
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
button("编辑方案").click();
await wait(1);
const capacityBadge = () => fieldSlot("transformerCapacity").querySelector(".energy-inline-default");
assert.equal(capacityBadge().textContent, "查看默认值");
assert.equal(capacityBadge().hidden, false);
field("total").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
assert.match(taskModal().textContent, /单台变压器参数/u);
assert.deepEqual(reviewValues(), ["S9-100/10-0.4", "S20-M-100/10", "125", "70", "87.5"]);
const transformerInput = id => taskModal().querySelector("#energy-parameter-" + id);
setInput(transformerInput("transformerOldModel"), "实测型号");
setInput(transformerInput("transformerLoadPct"), "60");
await wait(260);
assert.match(taskModal().querySelector(".energy-transformer-load-basis").textContent, /原变压器（实测型号）的单台负载率/u);
assert.equal(transformerInput("transformerActualKva").value, "75");
assert.equal(calculateCalls().at(-1).body.values.transformerActualKva, undefined);
modalAction("应用参数").click();
await wait(1);
button("确认保存").click();
await wait(1);
assert.equal(snapshot().state.values.transformerLoadPct, "60");
assert.equal(snapshot().state.values.transformerActualKva, undefined);
capacityBadge().click();
assert.equal(transformerInput("transformerCapacity").closest(".energy-parameter").querySelector("button").getAttribute("aria-expanded"), "true");
transformerInput("transformerCapacity").closest(".energy-parameter").querySelector(".energy-default-detail button").click();
await wait(260);
assert.equal(transformerInput("transformerCapacity").value, "100");
assert.equal(transformerInput("transformerActualKva").value, "60");
modalAction("应用参数").click();
await wait(1);
assert.equal(capacityBadge().textContent, "默认值");

energy.close();
workspace = "C:\\调研与方案条件默认值";
const conditionalFields = [
  ["rainCatchmentRoofType", "实际汇水屋面材质"],
  ["rainRunoffCoefficient", "汇水屋面雨量径流系数"],
  ["rainConnectedRoofM2", "实际接入水箱的汇水屋面面积", "㎡"],
  ["rainFirstFlushM3", "每个降雨日初期弃流量", "m³"],
  ["waterSavingFaucetSpecification", "拟用水嘴类型和水效等级"],
  ["waterSavingFaucetAfterLpm", "拟用水嘴流量", "L/min"],
];
snapshot().template = { ...template, fields: [...template.fields,
  ...conditionalFields.map(([id, label, unit]) => ({ id, label, unit, classification: "input" })),
  { id: "lightingInstallationCost", label: "照明安装及配套费用", unit: "元", classification: "input" }] };
snapshot().surveyFields.push(...conditionalFields.map(([id, label, unit]) => ({ id, label, unit, group: "项目改造" })));
snapshot().surveyFields.push({ id: "lightingInstallationCost", label: "照明安装及配套费用", unit: "元", group: "项目改造", archiveOnly: true });
snapshot().state.values.lightingInstallationCost = "600";
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
button("编辑方案").click();
await wait(1);
context("p155");
byText(".energy-context button", "项目参数").click();
const conditionalInput = id => taskModal().querySelector("#energy-parameter-" + id);
const conditionalRow = id => conditionalInput(id).closest(".energy-parameter");
const conditionalBadge = id => conditionalRow(id).querySelector(".energy-default-label");
const runoffId = "rainRunoffCoefficient", flushId = "rainFirstFlushM3", faucetId = "waterSavingFaucetAfterLpm";
assert.equal(conditionalInput("lightingInstallationCost"), null);
assert([runoffId, flushId, faucetId].every(id => conditionalBadge(id).hidden));
setInput(conditionalInput("rainCatchmentRoofType"), "混凝土屋面");
setInput(conditionalInput("rainConnectedRoofM2"), "1000");
setInput(conditionalInput("waterSavingFaucetSpecification"), "洗面器水嘴二级无压力补偿");
await wait(260);
assert.deepEqual([runoffId, flushId, faucetId].map(id => conditionalInput(id).value), ["0.85", "2.5", "6"]);
for (const [id, source] of [[runoffId, "MOHURD-SPONGE-CITY-2014-TABLE-4-3"], [flushId, "GB-50400-2016-5.3.4-5.3.5"],
  [faucetId, "GB-25501-2019-TABLE-1"]]) {
  assert.equal(conditionalBadge(id).hidden, false);
  conditionalBadge(id).click();
  assert.equal(conditionalRow(id).querySelector("a").textContent, source);
}
setInput(conditionalInput("rainCatchmentRoofType"), "铺石子的平屋面");
setInput(conditionalInput("rainConnectedRoofM2"), "1600");
setInput(conditionalInput("waterSavingFaucetSpecification"), "感应水嘴");
await wait(260);
assert.equal(conditionalInput(runoffId).value, "0.65");
assert.match(conditionalRow(runoffId).querySelector(".energy-default-detail").textContent, /铺石子的平屋面/u);
assert.equal(conditionalInput(flushId).value, "4");
assert.match(conditionalRow(flushId).querySelector(".energy-default-detail").textContent, /1600 ㎡/u);
assert.equal(conditionalInput(faucetId).value, "");
assert.equal(conditionalBadge(faucetId).hidden, true);
assert.equal(conditionalRow(faucetId).querySelector("a"), null);
setInput(conditionalInput(runoffId), "0.9");
setInput(conditionalInput("rainCatchmentRoofType"), "混凝土屋面");
setInput(conditionalInput(faucetId), "4.5");
await wait(260);
assert.equal(conditionalInput(runoffId).value, "0.9");
assert.equal(conditionalInput(faucetId).value, "4.5");
assert.equal(conditionalBadge(runoffId).hidden, true);
modalAction("应用参数").click();
await wait(1);
assert.equal(calculateCalls().at(-1).body.values[flushId], undefined, "A displayed default never becomes a confirmed project value.");
button("确认保存").click();
await wait(1);
assert.equal(snapshot().state.values[runoffId], "0.9");
assert.equal(snapshot().state.values[faucetId], "4.5");
assert.equal(snapshot().state.values[flushId], undefined);

openDatabasePage("调研报告");
const conditionalSurvey = id => root.querySelector("#energy-survey-field-" + id);
const conditionalSurveyBadge = id => conditionalSurvey(id).closest(".energy-survey-field").querySelector(".energy-default-label");
assert.equal(conditionalSurvey("lightingInstallationCost"), null);
byText("#energy-survey button", "编辑").click();
setInput(conditionalSurvey("rainConnectedRoofM2"), "2000");
setInput(conditionalSurvey("waterSavingFaucetSpecification"), "洗面器水嘴二级无压力补偿");
setInput(conditionalSurvey(faucetId), "");
byText("#energy-survey button", "保存").click();
await wait(1);
assert.equal(conditionalSurvey(runoffId).value, "0.9");
assert.equal(conditionalSurvey(flushId).placeholder, "5");
assert.equal(conditionalSurvey(faucetId).placeholder, "6");
assert.equal(snapshot().state.values.lightingInstallationCost, "600");
assert.equal(conditionalSurveyBadge(runoffId).hidden, true);
assert.equal(conditionalSurveyBadge(flushId).hidden, false);
assert.equal(conditionalSurveyBadge(faucetId).hidden, false);
conditionalSurveyBadge(faucetId).click();
assert.equal(root.querySelector("#energy-survey dialog[open] a").textContent, "GB-25501-2019-TABLE-1");
root.querySelector("#energy-survey dialog[open]").close();

energy.close();
workspace = "C:\\调研可推导参数";
const derivationFixture = snapshot();
const waterFields = [
  { id: "baselineYear", label: "基准年度" },
  { id: "historyYear2", label: "账单第 2 年年度" },
  { id: "historyWaterM32", label: "账单第 2 年用水量", unit: "m³" },
  { id: "previousYearWaterM3", label: "基准上一年用水量", unit: "m³" },
];
derivationFixture.template = { ...template, fields: [...template.fields,
  ...waterFields.map(field => ({ ...field, classification: "input" }))] };
derivationFixture.surveyFields.push(...waterFields.map(field => ({ ...field, group: "用水台账" })),
  { id: "lightingInstallationCost", label: "照明安装及配套费用", unit: "元", group: "项目改造", archiveOnly: true });
derivationFixture.state.values = { baselineYear: "2025", historyYear2: "2024", lightingInstallationCost: "600" };
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
openDatabasePage("调研报告");
byText("#energy-survey button", "编辑").click();
const ledgerWater = conditionalSurvey("historyWaterM32");
const previousWater = () => conditionalSurvey("previousYearWaterM3");
const previousWaterRow = () => previousWater().closest(".energy-survey-field");
ledgerWater.closest("details").open = true;
assert.equal(previousWaterRow().hidden, false);
ledgerWater.focus();
setInput(ledgerWater, "979");
await wait(340);
assert.equal(calculateCalls().at(-1).route.split("?")[0], "/api/energy/database/surveys/calculate");
assert.equal(previousWaterRow().hidden, true);
assert.equal(document.activeElement, ledgerWater);
assert.equal(root.querySelector(".energy-survey-count").textContent, "已填 3 / 5 项");
const surveyFilter = root.querySelector(".energy-survey-filter");
setInput(surveyFilter, "previousYearWaterM3");
assert.equal(root.querySelector(".energy-survey-empty").hidden, false);
setInput(surveyFilter, "");
byText("#energy-survey button", "保存").click();
await wait(1);
assert.equal(derivationFixture.state.values.previousYearWaterM3, undefined);
assert.equal(derivationFixture.state.values.lightingInstallationCost, "600");

button("数据库").click();
button("编辑方案").click();
await wait(1);
context("p155");
byText(".energy-context button", "项目参数").click();
assert.equal(conditionalInput("previousYearWaterM3"), null);
assert(conditionalInput("historyWaterM32"));
taskModal().close();

openDatabasePage("调研报告");
byText("#energy-survey button", "编辑").click();
setInput(conditionalSurvey("historyWaterM32"), "");
await wait(340);
assert.equal(previousWaterRow().hidden, false);
setInput(previousWater(), "975");
setInput(conditionalSurvey("historyWaterM32"), "979");
byText("#energy-survey button", "保存").click();
await wait(1);
assert.equal(previousWaterRow().hidden, false);
assert.equal(previousWater().value, "975");
assert.equal(derivationFixture.state.values.previousYearWaterM3, "975");
byText("#energy-survey button", "编辑").click();
previousWater().focus();
setInput(previousWater(), "");
await wait(340);
assert.equal(document.activeElement, previousWater());
assert.equal(previousWaterRow().hidden, false);
conditionalSurvey("historyWaterM32").focus();
assert.equal(previousWaterRow().hidden, true);

energy.close();
workspace = "C:\\调研基础数据自动计算";
const basicDerivationFixture = snapshot();
const basicDerivationFields = [
  { id: "baselineYear", label: "基准年度" },
  { id: "historyYear1", label: "账单第 1 年年度" },
  { id: "historyWaterM31", label: "账单第 1 年用水量", unit: "m³" },
  { id: "historyHeatCost1", label: "账单第 1 年热费", unit: "元" },
  { id: "waterM3", label: "基准年用水量", unit: "m³" },
  { id: "heatCost", label: "基准年热费", unit: "元" },
];
basicDerivationFixture.surveyFields.push(...basicDerivationFields.map(field => ({ ...field, group: "基准年用能台账" })));
basicDerivationFixture.state.values = { baselineYear: "2024", historyYear1: "2024", historyWaterM31: "1200", historyHeatCost1: "0" };
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
openDatabasePage("调研报告");
const readDerivedWater = () => conditionalSurvey("waterM3");
const derivedWaterRow = () => readDerivedWater().closest(".energy-survey-field");
assert.equal(readDerivedWater().value, "1200");
assert.equal(readDerivedWater().readOnly, true);
assert.equal(conditionalSurvey("heatCost").value, "0");
assert.match(derivedWaterRow().querySelector(".energy-survey-source").textContent, /自动计算.*已录入的调研数据/u);
assert.match(root.querySelector(".energy-survey-count").textContent, /自动计算 2 项/u);
setInput(root.querySelector(".energy-survey-filter"), "基准年用水量");
assert.equal(derivedWaterRow().hidden, false);
assert.equal(derivedWaterRow().closest("details").open, true);
setInput(root.querySelector(".energy-survey-filter"), "");
byText("#energy-survey button", "编辑").click();
assert.equal(readDerivedWater().value, "");
assert.equal(readDerivedWater().placeholder, "自动计算 1200");
setInput(conditionalSurvey("historyWaterM31"), "1300");
await wait(340);
assert.equal(readDerivedWater().placeholder, "自动计算 1300");
byText("#energy-survey button", "保存").click();
await wait(1);
assert.equal(readDerivedWater().value, "1300");
assert.equal(basicDerivationFixture.state.values.waterM3, undefined);
assert.equal(basicDerivationFixture.state.values.heatCost, undefined);
byText("#energy-survey button", "编辑").click();
setInput(readDerivedWater(), "1250");
byText("#energy-survey button", "保存").click();
await wait(1);
assert.equal(readDerivedWater().value, "1250");
assert.equal(basicDerivationFixture.state.values.waterM3, "1250");
assert.doesNotMatch(derivedWaterRow().querySelector(".energy-survey-source").textContent, /自动计算/u);

energy.close();
workspace = "C:\\调研清除验证";
const clearFixture = snapshot();
Object.assign(clearFixture.state, {
  revision: 4,
  values: { area: "735", factor: "20", waterTargetPct: "3" },
  financeValues: { financeDiscountRate: "5" },
  surveySavedAt: "2026-01-01T00:00:00Z",
  edits: { p3: "保留的方案说明。" },
  sources: [{ id: "survey-file", kind: "document", status: "processed", name: "调研.docx" }],
});
clearFixture.surveyFields.push({ id: "waterTargetPct", label: "雨水回收目标节水率", unit: "%", group: "用水参数" });
clearFixture.surveySources = { area: "手动填写", factor: "调研.docx" };
archives().push({ id: "survey-archive", name: "调研.docx", size: 99, sectionCount: 1, enabled: true });
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
openDatabasePage("调研报告");
const clearPanel = root.querySelector("#energy-survey");
await wait(1);
assert.match(clearPanel.querySelector(".energy-survey-materials").textContent, /调研\.docx.*已对齐 1 个字段.*建筑面积800 ㎡第 1 页/u);
const surveyAction = label => byText("#energy-survey button", label);
const clearDialog = () => clearPanel.querySelector("dialog[open]");
const clearCalls = () => calls.filter(call => call.route === "/api/energy/database/surveys/clear");
const surveyField = id => clearPanel.querySelector(`#energy-survey-field-${id}`);
const clearCount = clearPanel.querySelector(".energy-survey-count");
const clearButton = surveyAction("清除数据");
assert.equal(surveyField("area").value, "735");
assert.match(clearCount.textContent, /已填 3 \/ 3 项/u);
clearButton.click();
assert.match(clearDialog().textContent, /清除数据/u);
surveyAction("取消").click();
assert.equal(clearDialog(), null);
assert.equal(clearCalls().length, 0);
assert.equal(surveyField("area").value, "735");
assert.equal(surveyField("factor").value, "20");

surveyAction("编辑").click();
setInput(surveyField("area"), "900");
clearButton.click();
surveyAction("确认清除").click();
await wait(1);
assert.equal(clearCalls().length, 1);
assert.equal(clearCalls()[0].method, "POST");
assert.deepEqual(clearCalls()[0].body, { revision: 4 });
assert.equal(surveyField("area").value, "");
assert.equal(surveyField("factor").value, "");
assert.equal(surveyField("waterTargetPct").value, "");
assert.match(clearCount.textContent, /已填 0 \/ 3 项/u);
assert(clearButton.disabled);
assert.equal(clearPanel.querySelector(".energy-survey-source").textContent, "");
assert.deepEqual(clearFixture.state.values, {});
assert.deepEqual(clearFixture.state.financeValues, { financeDiscountRate: "5" });
assert.equal(clearFixture.state.surveySavedAt, undefined);
assert.equal(clearFixture.state.sources[0].name, "调研.docx");
assert.equal(archives()[0].name, "调研.docx");
button("编辑方案").click();
await wait(1);
assert.equal(field("total").textContent, "");
assert.equal(paragraphText("p3").textContent, "保留的方案说明。");
energy.close();
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
openDatabasePage("调研报告");
assert.equal(root.querySelector("#energy-survey-field-area").value, "");
assert.match(root.querySelector(".energy-survey-count").textContent, /已填 0 \/ 3 项/u);

energy.close();
workspace = "C:\\照明工程量联动";
const lightingFixture = snapshot();
lightingFixture.template = { ...template,
  fields: [...template.fields,
    { id: "lamp1Count", label: "平板灯数量", unit: "盏/支", classification: "input", inputMode: "numeric" },
    { id: "lamp1UnitCost", label: "平板灯含税单价", unit: "元/盏或支", classification: "input", inputMode: "decimal" },
    { id: "lamp1Cost", label: "平板灯设备投资", unit: "元", classification: "calculated" }],
  blocks: [...template.blocks, { kind: "table", id: "t12", rows: [[
    ...[["t12-r1-c1-p0", "lamp1Count"], ["t12-r1-c4-p0", "lamp1UnitCost"], ["t12-r1-c5-p0", "lamp1Cost"]]
      .map(([id, field]) => [{ ...paragraph(id, "p", [{ field }]), fixedText: true }]),
  ]] }],
};
lightingFixture.state.values = { lamp1Count: "62", lamp1UnitCost: "180" };
lightingFixture.state.edits = { "t12-r1-c5-p0": "旧的固定金额" };
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
button("编辑方案").click();
await wait(1);
const lampCount = field("lamp1Count"), lampUnitCost = field("lamp1UnitCost"), lampCost = field("lamp1Cost");
assert.equal(lampCount.getAttribute("contenteditable"), "plaintext-only");
assert.equal(lampCount.getAttribute("inputmode"), "numeric");
assert.equal(lampUnitCost.getAttribute("contenteditable"), "plaintext-only");
assert.equal(lampUnitCost.getAttribute("inputmode"), "decimal");
assert.equal(lampCost.getAttribute("contenteditable"), "false");
assert.equal(paragraphText("t12-r1-c5-p0").getAttribute("contenteditable"), "false");
assert.equal(lampCost.textContent, "11,160.00", "A saved literal must not replace a fixed calculation.");
setField(lampCount, "63");
await wait(330);
assert.deepEqual(calculateCalls().at(-1).body.values, { lamp1Count: "63", lamp1UnitCost: "180" });
assert.equal(lampCost.textContent, "11,340.00");
setField(lampUnitCost, "181.50");
await wait(330);
assert.deepEqual(calculateCalls().at(-1).body.values, { lamp1Count: "63", lamp1UnitCost: "181.50" });
assert.equal(lampCost.textContent, "11,434.50");

energy.close();
workspace = "C:\\雨水测算";
snapshot().state.values = { area: "500" };
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
button("编辑方案").click();
await wait(1);
setField(field("area"), "550");
const rainwaterCalls = () => calls.filter(call => new URL(call.route, window.location.href).pathname === "/api/energy/rainwater");
const rainCard = () => root.querySelector(".energy-rainwater-card");
const rainButton = title => [...rainCard().querySelectorAll("button")].find(item => item.textContent === title);
const rainInput = name => rainCard().querySelector(`[name="${name}"]`);
const toolsToggle = () => root.querySelector(".energy-tool-toggle");
const toolOptions = () => [...root.querySelectorAll(".energy-tool-menu [role='menuitem']")];
const chooseTool = name => {
  toolsToggle().click();
  toolOptions().find(item => item.textContent.startsWith(name)).click();
};
assert.equal(toolsToggle().parentElement.previousElementSibling, null);
assert.equal(toolsToggle().getAttribute("aria-expanded"), "false");
toolsToggle().focus();
key(toolsToggle(), "ArrowDown");
assert.equal(toolsToggle().getAttribute("aria-expanded"), "true");
const [waterToolOption, rainToolOption] = toolOptions();
assert.match(waterToolOption.textContent, /节水改造投资比选.*节水量及投资/);
assert.match(rainToolOption.textContent, /雨水回用测算.*设备数量及投资/);
assert.equal(document.activeElement, waterToolOption);
key(waterToolOption, "ArrowDown");
assert.equal(document.activeElement, rainToolOption);
key(rainToolOption, "Escape");
assert.equal(toolsToggle().getAttribute("aria-expanded"), "false");
assert.equal(document.activeElement, toolsToggle());
async function startRainwater() {
  chooseTool("雨水回用测算");
  await wait(1);
  assert.equal(rainCard().dataset.rainwaterStatus, "choose");
}
await startRainwater();
assert.deepEqual(rainwaterCalls().map(call => call.body.op), ["start"]);
rainButton("采用已有参数和默认值").click();
await wait(1);
assert.equal(rainCard().dataset.rainwaterStatus, "review");
assert.deepEqual(rainwaterCalls().map(call => call.body.op), ["start", "review"]);
assert.equal(rainwaterCalls().at(-1).body.useDefaults, true);
assert.doesNotMatch(rainCard().textContent, /53,344\.00/u);
rainButton("确认参数并测算").click();
await wait(1);
assert.equal(rainCard().dataset.rainwaterStatus, "done");
assert.match(rainCard().textContent, /目标年节水量4,025 m³ × 3% = 120\.75 m³/u);
assert.match(rainCard().textContent, /满足目标的设备数量16 桶/u);
assert.match(rainCard().textContent, /设备投资16 桶 × 3,334\.00 元\/桶 = 53,344\.00 元/u);
assert.doesNotMatch(rainCard().textContent, /固定费|投资分项/u);
assert.equal(field("area").textContent, "550", "Rainwater chat preserves unsaved proposal edits.");
assert.equal(snapshot().state.values.area, "500");

await startRainwater();
rainButton("采用已有参数和默认值").click();
await wait(1);
rainButton("修改参数").click();
await wait(1);
assert.equal(rainCard().querySelector("select").value, "sample");
assert.equal(rainInput("fixedCost"), null);
setInput(rainInput("unitCost"), "3600.125");
setInput(rainInput("waterPrice"), "4.5");
setInput(rainInput("annualFixedOperatingCost"), "0");
setInput(rainInput("analysisYears"), "12");
setInput(rainInput("discountRatePct"), "-1");
setInput(rainInput("netEnergySavingKwhPerM3"), "-0.2");
setInput(rainInput("sourceIds"), "W-10\nE-20");
rainButton("复核参数").click();
await wait(1);
assert.equal(rainwaterCalls().at(-1).body.inputs.unitCost, 3600.125);
assert.deepEqual(rainwaterCalls().at(-1).body.inputs.tierAssumptions, {
  waterPrice: 4.5, annualFixedOperatingCost: 0, analysisYears: 12, discountRatePct: -1,
  netEnergySavingKwhPerM3: -0.2, sourceIds: ["W-10", "E-20"],
});
assert.match(rainCard().textContent, /节水单价（元\/m³）4\.5/u);
assert.match(rainCard().textContent, /其他来源编号（每行一项）W-10、E-20/u);
assert.match(rainCard().textContent, /设备供装单价（元）3,600\.125/u);
assert.doesNotMatch(rainCard().textContent, /57,602\.00/u);
rainButton("确认参数并测算").click();
await wait(1);
assert.match(rainCard().textContent, /设备投资16 桶 × 3,600\.125 元\/桶 = 57,602\.00 元/u);

chooseTool("雨水回用测算");
await wait(1);
assert.equal(rainCard().dataset.rainwaterStatus, "choose");
assert.equal(rainwaterCalls().at(-1).body.op, "start");
assert.equal(field("area").textContent, "550", "Starting the tool from the shortcut preserves draft edits.");
function openRainwaterSimulation() {
  rainButton("输入项目参数").click();
  const method = rainCard().querySelector("select");
  method.value = "simulated";
  method.dispatchEvent(new Event("change", { bubbles: true }));
  setInput(rainInput("equipmentName"), "调蓄罐 A2");
  setInput(rainInput("runoffCoefficient"), "0.8");
  setInput(rainInput("tankM3"), "2");
  setInput(rainInput("dailyDemandM3"), "0.5");
  setInput(rainInput("dailyRainCsv"), "date,mm\n2025-01-01,1");
}
openRainwaterSimulation();
assert.equal(Number(rainInput("connectedRoofM2").value), 550 / 3);
setInput(rainInput("roofProjectedM2"), "600");
assert.equal(rainInput("connectedRoofM2").value, "200");
setInput(rainInput("connectedRoofM2"), "190");
setInput(rainInput("roofProjectedM2"), "660");
assert.equal(rainInput("connectedRoofM2").value, "190");
setInput(rainInput("roofProjectedM2"), "570");
rainButton("复核参数").click();
await wait(1);
assert.equal(rainwaterCalls().at(-1).body.inputs.connectedRoofM2, 190);
assert.equal(rainwaterCalls().at(-1).body.inputs.equipmentName, "调蓄罐 A2");
assert.equal(rainCard().dataset.rainwaterStatus, "review");
rainButton("修改参数").click();
await wait(1);
assert.equal(rainCard().querySelector("form").hidden, false);
setInput(rainInput("roofProjectedM2"), "600");
assert.equal(rainInput("connectedRoofM2").value, "190", "Preserve explicit area even if it equaled one third at review.");
setInput(rainInput("connectedRoofM2"), "");
assert.equal(rainInput("connectedRoofM2").value, "200");
rainButton("复核参数").click();
await wait(1);
assert.equal(rainwaterCalls().at(-1).body.inputs.roofProjectedM2, 600);
assert.equal(Object.hasOwn(rainwaterCalls().at(-1).body.inputs, "connectedRoofM2"), false,
  "Automatic catchment area must remain a server-computed default until the user overrides it.");
rainButton("修改参数").click();
await wait(1);
setInput(rainInput("roofProjectedM2"), "660");
assert.equal(rainInput("connectedRoofM2").value, "220");
rainButton("取消").click();
await wait(1);
assert.equal(rainCard().dataset.rainwaterStatus, "cancelled");
assert.deepEqual(rainwaterCalls().map(call => call.body.op),
  ["start", "review", "confirm", "start", "review", "edit", "review", "confirm", "start", "review", "edit", "review", "edit", "cancel"]);
testCardOffer = true;
await startRainwater();
const adoptSelection = () => rainButton("确认填入所选参数");
assert.match(rainCard().querySelector(".learning-choice").textContent, /跨项目中位数.*郑州市.*2 个独立项目/u);
assert.equal(rainInput("unitCost").value, "3334");
assert.equal(adoptSelection().disabled, true);
rainCard().querySelector(".learning-choice input").click();
assert.equal(adoptSelection().disabled, false);
assert.equal(rainwaterCalls().at(-1).body.op, "start");
adoptSelection().click();
await wait(5);
assert.equal(rainwaterCalls().at(-1).body.op, "apply-recommendations");
assert.equal(rainInput("unitCost").value, "1500");
assert.equal(rainCard().dataset.rainwaterStatus, "choose");
assert.match(rainCard().textContent, /学习推荐 · event-32/u);
await startRainwater();
rainButton("输入项目参数").click();
setInput(rainInput("unitCost"), "2100");
assert.equal(rainCard().querySelector(".learning-choice input").disabled, true);
assert.equal(rainInput("unitCost").value, "2100");
testCardOffer = false;
rainButton("取消").click();
await wait(5);
const projectRain = createEnergyRainwaterCard({ status: "choose", revision: 0, projectInputsRequired: true,
  inputs: { mode: "simulated", city: "郑州市", baselineM3: 5000, targetRatePct: 3, unitCost: 3250, maxUnits: 12,
    roofProjectedM2: 360, runoffCoefficient: 0.8, tankM3: 2.5, dailyDemandM3: 1 },
  sources: { baselineM3: "基准年账单", connectedRoofM2: "资料冲突 · 请核对实际接入面积" },
}, () => assert.fail("A project card must not submit on opening"));
assert.equal(projectRain.element.querySelector("form").hidden, false);
assert.equal(projectRain.element.querySelector("select").value, "simulated");
assert.equal(projectRain.element.querySelector('[name="baselineM3"]').value, "5000");
assert.equal(projectRain.element.querySelector('[name="connectedRoofM2"]').value, "");
assert.match(projectRain.element.textContent, /基准年账单.*资料冲突/u);
assert.doesNotMatch(projectRain.element.textContent, /采用已有参数和默认值/u);
const areaInput = projectRain.element.querySelector('[name="connectedRoofM2"]');
setInput(areaInput, "95");
assert.match(areaInput.parentElement.textContent, /本次录入/u);
setInput(areaInput, "");
assert.equal(areaInput.value, "", "A conflicting surveyed area stays blank when a revised value is cleared.");
const simulatedResult = createEnergyRainwaterCard({ status: "done", inputs: { connectedRoofM2: 190, equipmentName: "调蓄罐 A2" },
  sources: { connectedRoofM2: "本次输入" }, result: { status: "unattainable", mode: "simulated", city: "辉县", baselineM3: 4025,
    targetRatePct: 3, targetM3: 120.75, maxAnnualReuseM3: 110, shortfallM3: 10.75 } });
assert.match(simulatedResult.element.textContent, /接入水箱的落水管所服务的屋面面积190 m²本次输入/u);
assert.match(simulatedResult.element.textContent, /基准年自来水用量4,025 m³/u);
assert.match(simulatedResult.element.textContent, /设备名称或型号调蓄罐 A2/u);
assert.match(simulatedResult.element.textContent, /年节水量缺口10\.75 m³/u);
const historicalResult = createEnergyRainwaterCard({ status: "done", inputs: { unitCost: 3334 },
  result: { status: "feasible", mode: "sample", city: "辉县", baselineM3: 4025,
    targetRatePct: 3, targetM3: 120.75, units: 16, annualReuseM3: 121.49185, savingRatePct: 3.0184, investment: 49819 } });
assert.match(historicalResult.element.textContent, /历史测算投资49,819\.00 元/u);
assert.doesNotMatch(historicalResult.element.textContent, /53,344\.00/u);
const tieredRainwaterResult = createEnergyRainwaterCard({ status: "done", inputs: { unitCost: 3334 }, result: {
  status: "feasible", mode: "sample", city: "辉县", baselineM3: 4025, targetRatePct: 3, targetM3: 120.75,
  units: 16, annualReuseM3: 121.49185, savingRatePct: 3.0184, investment: 53344, unitCost: 3334,
  tiers: [
    { id: "sample-0", units: 0, investment: 0, annualOperatingCost: 0, annualNetBenefit: 0, annualWaterSavingM3: 0,
      annualEnergySavingKwh: 0, annualCarbonReductionTons: 0, npv: 0, paybackYears: null, paybackStatus: "not_applicable",
      sourceIds: ["RAINWATER-HUIXIAN-PRESET-V1"], missing: [], eligible: true, meetsTarget: false, selected: false },
    { id: "sample-16", units: 16, investment: 53344, annualOperatingCost: 100, annualNetBenefit: 400, annualWaterSavingM3: 121.49185,
      annualEnergySavingKwh: -24.29837, annualCarbonReductionTons: null, npv: -48000, paybackYears: null, paybackStatus: "no_recovery",
      sourceIds: ["RAINWATER-HUIXIAN-PRESET-V1", "W-10"], missing: ["净减碳系数"], eligible: true, meetsTarget: true, selected: true },
    { id: "sample-22", units: 22, investment: 73348, annualOperatingCost: null, annualNetBenefit: null, annualWaterSavingM3: 137.11555,
      annualEnergySavingKwh: null, annualCarbonReductionTons: null, npv: null, paybackYears: null, paybackStatus: "pending",
      sourceIds: ["RAINWATER-HUIXIAN-PRESET-V1"], missing: ["运维费"], eligible: false, meetsTarget: true, selected: false },
  ],
} });
const tierHeaders = [...tieredRainwaterResult.element.querySelectorAll("th")].map(cell => cell.textContent);
assert.deepEqual(tierHeaders, ["设备档位", "投资（元）", "年运维费（元）", "年净收益（元）", "年节水（m³）", "年节能（kWh）",
  "年减碳（tCO₂e）", "NPV（元）", "静态回收期（年）", "来源编号"]);
const tierRows = tieredRainwaterResult.element.querySelectorAll("tbody tr");
assert.match(tierRows[0].textContent, /0 桶（不建设）.*不适用/u);
assert.deepEqual([...tierRows[1].querySelectorAll("td")].map(cell => cell.textContent),
  ["16 桶（选中）", "53,344.00", "100.00", "400.00", "121.4919", "-24.2984", "待核", "-48,000.00", "无法回收",
    "RAINWATER-HUIXIAN-PRESET-V1、W-10"]);
assert.match(tierRows[2].textContent, /22 桶（超过安装上限）73,348\.00待核/u);
assert.match(tieredRainwaterResult.element.textContent, /待补参数 净减碳系数、运维费/u);

energy.close();
workspace = "C:\\模型节水项目";
const waterTaskId = "82ae0f0c-e29e-4bed-aef6-f92d8ae07a5f";
taskCatalogs.set(workspace, [{ id: "default", title: "原有任务" }, { id: waterTaskId, title: "模型发起的节水比选" }]);
window.localStorage.setItem("ccagent.energy.task:" + workspace, "default");
window.localStorage.setItem("ccagent.energy.project:" + JSON.stringify([workspace, waterTaskId]), "on");
snapshot(waterTaskId).waterSaving = { id: "model-card", revision: 1, status: "review", inputs: waterToolInputs, defaults: waterToolInputs,
  sources: {}, preview: { targetM3: 120.75, rows: [] } };
const beforeWaterLink = calls.length;
await energy.open(waterTaskId);
const waterLinkCalls = calls.slice(beforeWaterLink);
const loadedWaterTask = new URL(waterLinkCalls.find(call => call.route.startsWith("/api/energy?")).route, window.location.href);
assert.equal(loadedWaterTask.searchParams.get("task"), waterTaskId);
assert.equal(loadedWaterTask.searchParams.get("mode"), null, "The model handoff opens the standard draft");
assert(waterLinkCalls.every(call => call.method === "GET"), "Viewing a handoff does not execute the solver");
const handoffCard = root.querySelector(".energy-water-saving-card");
assert.equal(handoffCard.dataset.waterSavingStatus, "review");
assert.match(handoffCard.textContent, /120\.75 m³\/年/u);
assert.equal(button("确认并求解").disabled, false);
await energy.open("default");
assert.equal(taskPicker.dataset.activeTaskId, "default", "A link to the original task selects it even when another task was last used");
const beforeMissingWaterLink = calls.length;
await assert.rejects(() => energy.open("0e4ee49a-cb36-4da4-9869-e848e99cb3a0"), /未找到/u);
assert(calls.slice(beforeMissingWaterLink).every(call => call.route === "/api/energy/tasks"), "A missing linked task never opens a different task");
await assert.rejects(() => energy.open("https://invalid.test/"), /链接无效/u);

workspace = "C:\\权限测试";
isAdmin = false;
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
assert.equal(field("area"), null);
button("投资运营测算").click();
await wait(1);
assert.equal(calls.at(-1).surface, "finance");
assert.equal(root.querySelector(".energy-status").textContent, "仅管理员可以进入投资运营测算");
assert(root.querySelector("#energy-finance").classList.contains("hidden"));
button("编辑方案").click();
await wait(1);
assert.equal(calls.at(-1).surface, "proposal");
assert.equal(root.querySelector(".energy-status").textContent, "仅管理员可以进入编辑方案");
assert(root.querySelector("#energy-drawer").classList.contains("hidden"));

cloudLoginExpired = true;
button("编辑方案").click();
await wait(1);
assert.match(root.querySelector(".energy-status").textContent, /云端登录已失效.*重新登录/u);
assert(root.querySelector("#energy-drawer").classList.contains("hidden"));
cloudLoginExpired = false;

openDatabasePage("调研报告");
const liveSurveyButton = label => byText("#energy-survey button", label);
liveSurveyButton("编辑").click();
setInput(root.querySelector("#energy-survey-field-area"), "42");
await wait(330);
assert.deepEqual(calls.findLast(call => call.route === "/api/energy/database/surveys/calculate").body.values, { area: "42" });
liveSurveyButton("保存").click();
await wait(1);
const savedSurvey = calls.findLast(call => call.route === "/api/energy/database/surveys/save");
assert.equal(savedSurvey.body.values.area, "42");
assert(!Object.hasOwn(savedSurvey.body, "edits"));
const reportRequests = () => calls.filter(call => call.route === "/api/energy/chat").length;
const previousReports = reportRequests();
liveSurveyButton("生成报告").click();
await wait(1);
assert.equal(reportRequests(), previousReports);
assert.match(root.querySelector(".energy-status").textContent, /仅管理员可以进入编辑方案/u);
closeDatabase();

openDatabasePage("数据检索");
await wait(1);
byText("#energy-library button", "公式图谱").click();
const publicFormula = root.querySelector(".energy-library-graph-form select");
publicFormula.value = "total";
publicFormula.dispatchEvent(new Event("change", { bubbles: true }));
root.querySelector(".energy-library-graph-form").requestSubmit();
await wait(1);
assert.deepEqual(calls.at(-1).body, { formulaId: "total" });
assert.equal(calls.at(-1).surface, null);
assert.match(root.querySelector(".energy-library-parameter-node").textContent, /建筑面积42 ㎡/u);
closeDatabase();

chooseTool("节水改造投资比选");
await wait(1);
const waterToolCard = () => root.querySelector(".energy-water-saving-card");
assert.equal(waterToolCard().dataset.waterSavingStatus, "choose");
waterToolCard().querySelector("form").requestSubmit();
await wait(1);
assert.equal(waterToolCard().dataset.waterSavingStatus, "review");
button("确认并求解").click();
await wait(1);
assert.equal(waterToolCard().dataset.waterSavingStatus, "done");
assert.match(waterToolCard().textContent, /当前施工条件下无法达到目标/u);

chooseTool("照明系统优化工具");
await wait(1);
const lightingCard = () => root.querySelector(".energy-lighting-optimization-card");
const lightingCalls = () => calls.filter(call => new URL(call.route, window.location.href).pathname === "/api/energy/lighting-optimization");
const lightingField = (field, scope = lightingCard()) => scope.querySelector(`input[name="${field}"]`);
const lightingAction = label => [...lightingCard().querySelectorAll("button")].find(control => control.textContent === label);
assert.equal(lightingCard().dataset.lightingOptimizationStatus, "choose");
assert.equal(lightingField("installationUnitCost").value, "34.93");
assert.match(lightingCard().textContent, /当前项目照明台账/u);
lightingAction("添加候选灯具").click();
const candidate = lightingCard().querySelector(".energy-water-saving-entry");
setInput(lightingField("name", candidate), "办公面板灯 A");
setInput(lightingField("afterW"), "20");
setInput(lightingField("unitCost"), "80");
setInput(lightingField("maxUnits"), "80");
setInput(lightingField("quantity"), "10");
setInput(lightingField("baselineKwh", lightingCard().querySelector(".energy-water-saving-section")), "4000");
setInput(lightingField("targetKwh"), "1800");
assert.equal(lightingField("quantity").disabled, true);
lightingCard().querySelector("form").requestSubmit();
await wait(1);
assert.equal(lightingCard().dataset.lightingOptimizationStatus, "review");
assert.deepEqual(lightingCalls().map(call => call.body.op), ["start", "review"]);
assert.equal(Object.hasOwn(lightingCalls().at(-1).body.inputs.groups[0].candidates[0], "quantity"), false);
assert.equal(lightingCalls().at(-1).body.inputs.groups[0].baselineKwh, 4000);
assert.match(lightingCard().textContent, /年等效运行时间1,000 h\/年/u);
assert.match(lightingCard().querySelector("tbody").textContent, /1,000 h\/年/u);
lightingAction("确认并求解").click();
await wait(1);
assert.equal(lightingCard().dataset.lightingOptimizationStatus, "done");
assert.match(lightingCard().textContent, /最高可达年节电量1,600 kWh\/年/u);
assert.match(lightingCard().textContent, /年节电量缺口200 kWh\/年/u);
lightingAction("修改参数并重新测算").click();
await wait(1);
assert.match(lightingCard().textContent, /上次测算结果/u);
setInput(lightingField("targetKwh"), "");
assert.equal(lightingField("quantity").disabled, false);
setInput(lightingField("quantity"), "10");
lightingCard().querySelector("form").requestSubmit();
await wait(1);
assert.equal(Object.hasOwn(lightingCalls().at(-1).body.inputs, "targetKwh"), false);
assert.equal(lightingCalls().at(-1).body.inputs.groups[0].candidates[0].quantity, 10);
lightingAction("确认并测算").click();
await wait(1);
assert.match(lightingCard().textContent, /已完成指定组合测算.*预计年节电量200 kWh\/年/u);
assert.deepEqual(lightingCalls().map(call => call.body.op), ["start", "review", "confirm", "restart", "review", "confirm"]);

chooseTool("能源监测平台系统");
await wait(1);
const monitorCard = () => root.querySelector(".energy-monitoring-platform-card");
const monitorCalls = () => calls.filter(call => new URL(call.route, window.location.href).pathname === "/api/energy/monitoring-platform");
const monitorField = name => monitorCard().querySelector(`[name="${name}"]`);
const monitorAction = label => [...monitorCard().querySelectorAll("button")].find(control => control.textContent === label);
assert.equal(monitorCard().dataset.monitoringPlatformStatus, "choose");
assert.equal(monitorField("meter1Target").value, "8");
assert.match(monitorCard().textContent, /当前项目计量台账/u);
assert.match(monitorField("meter1Target").parentElement.textContent, /计量点位清单第 2 页/u);
assert.match(monitorField("monitorGatewayCountUnitCost").parentElement.textContent, /网关报价 2025-12/u);
setInput(monitorField("meter1Target"), "9");
assert.match(monitorField("meter1Target").parentElement.textContent, /本次录入/u);
setInput(monitorField("meter1Target"), "8");
assert.match(monitorField("meter1Target").parentElement.textContent, /计量点位清单第 2 页/u);
setInput(monitorField("meter8Installed"), "1");
monitorField("meter8TargetNa").click();
assert.equal(monitorField("meter8Target").disabled, true);
setInput(monitorField("existingelectric"), "7");
setInput(monitorField("connectedElectric"), "5");
setInput(monitorField("monitorCableQuantity"), "12.5");
monitorCard().querySelector("form").requestSubmit();
await wait(1);
assert.equal(monitorCard().dataset.monitoringPlatformStatus, "review");
assert.match(monitorCard().textContent, /分户电表8675%2.*燃气表—1——.*待补参数 通信线缆含税单价/u);
assert.deepEqual(monitorCalls().at(-1).body.inputs.meterRows[7], { id: "meter8", target: "na", installed: 1 });
assert.equal(monitorCalls().at(-1).body.inputs.investment.items[5].quantity, 12.5);
monitorAction("返回修改").click();
await wait(1);
monitorField("investmentMode").value = "direct";
monitorField("investmentMode").dispatchEvent(new Event("change", { bubbles: true }));
assert.equal(monitorField("monitorCableQuantity").disabled, true);
setInput(monitorField("investmentTotal"), "1200");
monitorCard().querySelector("form").requestSubmit();
await wait(1);
assert.match(monitorCard().textContent, /核定投资总额1,200.00 元/u);
monitorAction("确认并测算").click();
await wait(1);
assert.equal(monitorCard().dataset.monitoringPlatformStatus, "done");
assert.match(monitorCard().textContent, /拟接入既有电表5.*核定投资总额1,200.00 元/u);
assert.deepEqual(monitorCalls().map(call => call.body.op), ["start", "review", "edit", "review", "confirm"]);

chooseTool("能源监测平台系统");
await wait(1);
monitoringBasisChanged = true;
setInput(monitorField("meter1Target"), "9");
monitorCard().querySelector("form").requestSubmit();
await wait(1);
assert.equal(monitorCard().dataset.monitoringPlatformStatus, "choose");
assert.equal(monitorField("meter1Target").value, "9", "An outdated database basis does not discard the form before refresh.");
assert.match(root.querySelector(".energy-status").textContent, /项目数据库已更新/u);
const readUpdatedMonitoring = [...root.querySelectorAll(".energy-status button")]
  .find(control => control.textContent === "重新读取项目数据");
assert(readUpdatedMonitoring);
assert.equal(monitorCalls().at(-1).body.op, "review");
readUpdatedMonitoring.click();
await wait(1);
assert.deepEqual(monitorCalls().slice(-3).map(call => call.body.op), ["start", "review", "refresh"]);
assert.equal(monitorCard().dataset.monitoringPlatformStatus, "choose");
assert.equal(monitorField("meter1Target").value, "10");
assert.match(monitorField("meter1Target").parentElement.textContent, /更新后的计量点位清单/u);

chooseTool("分布式光伏测算");
await wait(1);
const solarCard = () => root.querySelector(".energy-solar-pv-card");
const solarMode = solarCard().querySelector('[name="solarPvMode"]');
assert.equal(solarCard().dataset.solarPvStatus, "choose");
assert.equal(solarMode.value, "explicit");
solarMode.value = "estimate";
solarMode.dispatchEvent(new Event("change", { bubbles: true }));
const selectedMount = solarCard().querySelector('[name="solarMountType"]');
assert.equal(selectedMount.value, "", "An unavailable project placement stays blank until selected.");
selectedMount.value = "建筑墙面";
selectedMount.dispatchEvent(new Event("change", { bubbles: true }));
assert(solarCard().querySelector('[name="solarRoofCapacityKw"]').disabled);
assert(solarCard().querySelector('[name="solarRoofUnitCost"]').disabled);
solarCard().querySelector("form").requestSubmit();
await wait(1);
assert.equal(solarCard().dataset.solarPvStatus, "review");
assert.match(solarCard().textContent, /光伏投资合计待核.*待补参数 建筑墙面综合单价/u);
[...solarCard().querySelectorAll("button")].find(button => button.textContent === "确认并测算").click();
await wait(1);
assert.equal(solarCard().dataset.solarPvStatus, "done");
assert.match(solarCard().textContent, /部分测算结果待核/u);

isAdmin = true;
button("编辑方案").click();
await wait(1);
assert.equal(field("area").textContent, "42");
button("确认保存").click();
await wait(1);
assert(byText("a", "下载 DOCX").hasAttribute("href"));
root.querySelector('[aria-label="方案编辑操作"]').click();
byText(".energy-context button", "保存为报告模板").click();
assert.match(taskModal().textContent, /本工作区的合同能源报告/u);
modalAction("确认发布模板").click();
await wait(1);
assert.equal(calls.at(-1).route, "/api/energy/report-template");
assert.match(root.querySelector(".energy-status").textContent, /报告模板已保存/u);
isAdmin = false;
await pollProposal();
assert(root.querySelector("#energy-drawer").classList.contains("hidden"));
assert.equal(field("area"), null, "Losing the role removes cached proposal content from the DOM.");
assert(!byText("a", "下载 DOCX").hasAttribute("href"));
assert.equal(root.querySelector(".energy-status").textContent, "仅管理员可以进入编辑方案");
assert.equal(waterToolCard().dataset.waterSavingStatus, "done", "Role changes preserve tool history.");

energy.close();
workspace = "C:\\能源数据库验收";
energy.open();
button("办公楼合同能源管理").click();
await wait(1);
openDatabasePage("产品库");
await wait(1);
const productPanel = () => root.querySelector("#energy-database-products");
const databaseField = (scope, label) => [...scope.querySelectorAll(".energy-database-field")]
  .find(node => node.firstChild.nodeValue === label)?.querySelector("input, textarea, select");
button("新增产品").click();
setInput(databaseField(taskModal(), "产品编号"), "added-light");
setInput(databaseField(taskModal(), "产品名称或类型"), "调光面板");
databaseField(taskModal(), "改造类别").value = "lighting";
taskModal().querySelector('input[type="checkbox"]').checked = true;
setInput(databaseField(taskModal(), "参数（每行填写 参数名称=参数值）"), "光效=110 lm/W");
setInput(databaseField(taskModal(), "推荐参考单价"), "135—150");
setInput(databaseField(taskModal(), "计价单位"), "元/套");
setInput(databaseField(taskModal(), "报价口径"), "同尺寸供货价，税及安装另核");
setInput(databaseField(taskModal(), "报价来源（每行填写 名称 | 链接）"), "竞价明细 | https://example.test/offer#part");
taskModal().querySelector("form").requestSubmit();
await wait(1);
setInput(productPanel().querySelector('[aria-label="搜索产品"]'), "110 lm/w");
assert.equal(productPanel().querySelectorAll(".energy-product").length, 1);
assert.match(productPanel().textContent, /调光面板.*110 lm\/W/u);
assert.match(productPanel().textContent, /选型或估价参考/u);
assert.match(productPanel().textContent, /135—150 元\/套/u);
assert.equal(productPanel().querySelector(".energy-product-price-sources a").href, "https://example.test/offer#part");
const productCategoryFilter = productPanel().querySelector('[aria-label="按改造类别筛选"]');
productCategoryFilter.value = "solar-pv";
productCategoryFilter.dispatchEvent(new window.Event("change"));
assert.match(productPanel().textContent, /没有匹配的产品/u);
productCategoryFilter.value = "lighting";
productCategoryFilter.dispatchEvent(new window.Event("change"));
byText("#energy-database-products button", "编辑").click();
setInput(databaseField(taskModal(), "产品名称或类型"), "升级调光面板");
assert.equal(databaseField(taskModal(), "推荐参考单价").value, "135—150");
setInput(databaseField(taskModal(), "推荐参考单价"), "142");
setInput(databaseField(taskModal(), "参数（每行填写 参数名称=参数值）"), "光效=115 lm/W");
taskModal().querySelector("form").requestSubmit();
await wait(1);
setInput(productPanel().querySelector('[aria-label="搜索产品"]'), "115 lm/w");
assert.match(productPanel().textContent, /升级调光面板/u);
assert.match(productPanel().textContent, /选型或估价参考/u);
assert.match(productPanel().textContent, /142 元\/套/u);
byText("#energy-database-products button", "删除").click();
modalAction("确认删除").click();
await wait(1);
assert.match(productPanel().textContent, /没有匹配的产品/u);
assert.deepEqual(calls.filter(call => call.route === "/api/energy/database/products" && call.method === "POST")
  .map(call => call.body.operation), ["create", "update", "delete"]);

openDatabasePage("项目数据包与基线核定");
await wait(1);
const baselinePanel = root.querySelector("#energy-database-baseline");
assert.match(baselinePanel.textContent, /待工程师核定/u);
setInput(databaseField(baselinePanel, "核定人"), "张工");
setInput(databaseField(baselinePanel, "计量边界"), "办公楼总表");
setInput(databaseField(baselinePanel, "来源日期"), "2025-12-31");
databaseField(baselinePanel, "数据性质").value = "actual";
baselinePanel.querySelector("form").requestSubmit();
await wait(1);
assert.match(baselinePanel.textContent, /基线已核定.*核定版本记录.*张工/u);
assert.deepEqual(calls.findLast(call => call.route === "/api/energy/database/baseline" && call.method === "POST").body.evidence,
  { buildingArea: { source: "核验台账", date: "2025-12-31", kind: "actual" } });
assert(button("调研冲突复核统计").hidden);

openDatabasePage("降水数据");
await wait(1);
button("上传降水数据").click();
setInput(databaseField(taskModal(), "城市"), "辉县");
setInput(databaseField(taskModal(), "站点或覆盖地点"), "办公楼站点");
setInput(databaseField(taskModal(), "数据来源名称"), "气象站台账");
addFile('dialog.energy-modal[open] input[type="file"]', new File(["date,mm\n2025-08-01,10\n"], "雨量.csv", { type: "text/csv" }));
taskModal().querySelector("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
const rainfallPanel = root.querySelector("#energy-database-rainfall");
for (let i = 0; i < 50 && !rainfallPanel.textContent.includes("气象站台账"); i++) await wait(5);
assert.match(rainfallPanel.textContent, /办公楼站点.*气象站台账.*2025-08-01/u);
assert.equal(calls.findLast(call => call.route === "/api/energy/database/rainfall" && call.method === "POST").body.city, "辉县");
assert.match(byText("#energy-database-rainfall a", "保存原件").href, /\/database\/rainfall\/file\?[^#]*id=test-rainfall/u);
openDatabasePage("资料检索");
await wait(1);
setInput(root.querySelector(".energy-library-search input"), "办公楼站点八月降雨");
root.querySelector(".energy-library-search").requestSubmit();
await wait(1);
libraryAction("定位来源").click();
await wait(1);
assert.equal(databaseTab("降水数据").getAttribute("aria-current"), "page");
assert.match(rainfallPanel.querySelector(".energy-database-located-row").textContent, /2025-08-01.*10/u);
for (let i = 0; i < 50; i++) rainfallCatalog.push({ ...rainfallCatalog[0], id: "test-" + i, city: "分页城市" + i });
const rainSearch = rainfallPanel.querySelector('input[type="search"]');
rainSearch.value = "分页城市";
rainSearch.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
await wait(5);
const rainList = () => rainfallPanel.querySelectorAll(".energy-database-rain-item");
const nextRain = () => [...rainfallPanel.querySelectorAll("button")].find(item => item.textContent === "下一页");
assert.equal(rainList().length, 24);
nextRain().click();
assert.match(rainList()[0].textContent, /分页城市24/u);
nextRain().click();
assert.equal(rainList().length, 2);
assert.equal(nextRain().disabled, true);
closeDatabase();

openDatabasePage("气象数据");
await wait(1);
assert.match(taskModal().textContent, /河南省辉县市.*2025-11-15 至 2026-03-15.*是否下载日平均及逐小时气温/u);
const weatherWrites = () => calls.filter(call => call.route === "/api/energy/database/weather" && call.method === "POST");
assert.equal(weatherWrites().length, 0);
byText("dialog.energy-modal[open] button", "暂不下载").click();
const weatherPanel = root.querySelector("#energy-database-weather");
const weatherDates = weatherPanel.querySelectorAll('input[type="date"]');
assert.equal(weatherDates[0].value, "2025-11-15");
setInput(weatherDates[0], "2025-11-16");
setInput(weatherDates[1], "2026-03-14");
weatherPanel.querySelector("form").requestSubmit();
await wait(1);
assert.equal(weatherWrites().length, 0, "Checking a different range only reads the local catalog.");
assert.match(taskModal().textContent, /2025-11-16 至 2026-03-14/u);
byText("dialog.energy-modal[open] button", "同意并下载").click();
await wait(1);
assert.match(taskModal().textContent, /气象来源暂不可用/u);
assert.equal(weatherWrites().length, 1);
byText("dialog.energy-modal[open] button", "同意并下载").click();
await wait(1);
assert.equal(weatherWrites().length, 2);
assert.equal(root.querySelector("dialog.energy-modal[open]"), null);
assert.match(weatherPanel.textContent, /本地已有完整气温数据。.*Open-Meteo ERA5-Land/u);
byText("#energy-database-weather button", "查看记录").click();
await wait(1);
assert.match(weatherPanel.textContent, /2025-11-16 日平均气温 -3.1 ℃.*2025-11-16T00:00-5.2/u);
openDatabasePage("资料检索");
await wait(1);
setInput(root.querySelector(".energy-library-search input"), "采暖期室外气温");
root.querySelector(".energy-library-search").requestSubmit();
await wait(1);
libraryAction("定位来源").click();
await wait(1);
assert.equal(databaseTab("气象数据").getAttribute("aria-current"), "page");
assert.match(weatherPanel.textContent, /2025-11-18 日平均气温 -3.1 ℃/u);
closeDatabase();

workspace = processingWorkspace;
snapshot().state.values.area = "800";
await energy.open("default");
openDatabasePage("调研报告");
byText("#energy-survey button", "编辑").click();
setInput(root.querySelector("#energy-survey-field-area"), "805");
openDatabasePage("数据处理");
await wait(1);
const transfer = byText(".dp-transfer button", "发送至调研报告");
assert(transfer && !transfer.disabled);
const beforeTransfer = calls.length;
transfer.click();
await wait(1);
assert.equal(calls.slice(beforeTransfer).filter(call => call.route === "/api/energy" && call.method === "GET").length, 2);
assert.equal(databaseTab("调研报告").getAttribute("aria-current"), "page");
assert.equal(document.activeElement, databaseTab("调研报告"));
assert.equal(root.querySelector("#energy-survey-field-area").value, "805");
assert.equal(root.querySelector("#energy-survey-field-factor").value, "17.2");
assert.match(root.querySelector("#energy-survey").textContent, /能源审计报告\.pdf · 第 20 页/);
assert.match(root.querySelector(".energy-survey-status").textContent, /已补填 1 项。已保留 1 项现有值。当前未保存的编辑仍在。/);

openDatabasePage("数据处理");
await wait(1);
const importAudit = root.querySelector("#energy-database-processing .dp-run-import");
assert(importAudit && !importAudit.disabled);
importAudit.click();
await wait(1);
assert.equal(databaseTab("数据检索").getAttribute("aria-current"), "page");
assert.equal(document.activeElement, databaseTab("数据检索"));
assert.match(root.querySelector("#energy-library .energy-library-card").textContent, /能源审计报告\.pdf.*已启用/u);
assert.match(root.querySelector("#energy-library .energy-library-status").textContent, /已将「能源审计报告\.pdf」导入当前任务的数据检索/u);
setInput(root.querySelector(".energy-library-search input"), "核对提取的耗电数据");
root.querySelector(".energy-library-search").requestSubmit();
await wait(1);
libraryAction("定位来源").click();
await wait(1);
assert.equal(databaseTab("数据处理").getAttribute("aria-current"), "page");
assert.equal(root.querySelector("#energy-database-processing .dp-run-selected").dataset.runId, auditRun.id);

closeDatabase();
isAdmin = true;
button("编辑方案").click();
await wait(1);
openDatabasePage("项目数据包与基线核定");
await wait(1);
assert.equal(button("调研冲突复核统计").hidden, false);
button("调研冲突复核统计").click();
await wait(1);
assert.match(taskModal().textContent, /人工复核入队量减少\s+75%/u);
taskModal().close();

energy.close();
workspace = "C:\\多建筑类型验收";
const hospitalTask = "6ca7391d-4d4a-4f3b-985d-ee99e848e912";
const schoolTask = "d1722aed-785a-444c-acf9-60df4fe71135";
const retiredTask = "5325fdb1-6205-490a-84b9-a73d8c970312";
taskCatalogs.set(workspace, [
  { id: "default", title: "原有办公任务" },
  { id: hospitalTask, title: "医院改造任务", buildingType: "healthcare" },
  { id: schoolTask, title: "教学楼改造任务", buildingType: "education" },
  { id: retiredTask, title: "旧类型历史任务", buildingType: "retired-care" },
]);
const workbenchHeading = () => root.querySelector(".energy-workspace-heading h1").textContent;
const typeTile = id => root.querySelector(`[data-energy-type="${id}"]`);
const taskWrites = () => calls.filter(call => call.route === "/api/energy/tasks" && call.method === "POST");
const startTasks = taskWrites().length;
async function openBuildingType(id) {
  await energy.open();
  assert(!typeTile(id).disabled);
  typeTile(id).click();
  await wait(1);
}

await openBuildingType("healthcare");
assert.equal(taskPicker.dataset.activeTaskId, hospitalTask);
assert.equal(workbenchHeading(), "医院合同能源管理");
assert.equal(taskWrites().length, startTasks);
assert(taskOption(hospitalTask));
assert(!taskOption(schoolTask) && !taskOption("default") && !taskOption(retiredTask));
openDatabasePage("调研报告");
await wait(1);
assert.match(root.querySelector("#energy-survey").textContent, /实际开放床位数/);
openDatabasePage("数据处理");
await wait(1);
assert.match(root.querySelector("#energy-database-processing").textContent, /导入项目资料/);
closeDatabase();
button("编辑方案").click();
await wait(1);
setField(field("area"), "333");
assert.equal(snapshot(hospitalTask).state.values.area, undefined);

await openBuildingType("education");
assert.equal(taskPicker.dataset.activeTaskId, schoolTask);
assert.equal(workbenchHeading(), "学校合同能源管理");
assert(taskOption(schoolTask));
assert(!taskOption(hospitalTask));
openDatabasePage("调研报告");
await wait(1);
assert.match(root.querySelector("#energy-survey").textContent, /在校学生人数/);
assert.doesNotMatch(root.querySelector("#energy-survey").textContent, /实际开放床位数/);

await openBuildingType("healthcare");
button("编辑方案").click();
await wait(1);
assert.equal(field("area").textContent, "333", "Switching building types preserves the same task's unsaved draft");
assert.equal(snapshot(hospitalTask).state.values.area, undefined, "Returning to a category does not write a project");
newTask.click();
await wait(1);
assert.deepEqual(taskWrites().at(-1).body, { buildingType: "healthcare" });
assert.equal(workbenchHeading(), "医院合同能源管理");
assert.equal(snapshot(taskPicker.dataset.activeTaskId).state.values.facilityUse, undefined);

const beforeIndustrial = taskWrites().length;
await openBuildingType("industrial");
assert.equal(workbenchHeading(), "工业厂房合同能源管理");
assert.match(root.querySelector(".energy-timeline").textContent, /暂无任务/);
assert.equal(taskWrites().length, beforeIndustrial);
assert(!newTask.disabled);
newTask.click();
await wait(1);
assert.deepEqual(taskWrites().at(-1).body, { buildingType: "industrial" });
assert.equal(snapshot(taskPicker.dataset.activeTaskId).state.values.facilityUse, undefined);
openDatabasePage("调研报告");
await wait(1);
assert.match(root.querySelector("#energy-survey").textContent, /同边界年度工业产值/);

for (const [id, heading] of [["commercial", "商业建筑合同能源管理"], ["venue", "场馆建筑合同能源管理"]]) {
  const before = taskWrites().length;
  await openBuildingType(id);
  assert.equal(workbenchHeading(), heading);
  assert.equal(taskWrites().length, before);
  assert(!newTask.disabled);
}
root.querySelector("button[aria-label='返回项目类型']").click();
await wait(1);
assert.equal(document.activeElement, typeTile("venue"), "Returning restores focus to the previously selected category");

await openBuildingType("office");
assert.equal(taskPicker.dataset.activeTaskId, "default");
assert.equal(workbenchHeading(), "办公楼合同能源管理");
assert(!taskOption(schoolTask) && !taskOption(retiredTask));
await energy.open(hospitalTask);
assert.equal(taskPicker.dataset.activeTaskId, hospitalTask);
assert.equal(workbenchHeading(), "医院合同能源管理");
await openBuildingType("retired-care");
assert.equal(taskPicker.dataset.activeTaskId, retiredTask);
assert.match(workbenchHeading(), /历史类型任务.*retired-care/);
assert(taskOption(retiredTask));
assert(!taskOption("default"));
assert(newTask.disabled);

energy.close();
await window.happyDOM.close();
console.log("Energy UI passed: building-specific tasks and proposal editing, database navigation, survey field alignment and audit transfer, audit archive and data retrieval, product CRUD, baseline approval, rainfall upload and lookup, permissions, and lighting, monitoring and photovoltaic card reviews.");
