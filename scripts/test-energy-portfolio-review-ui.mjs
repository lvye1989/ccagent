import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import { createPortfolioPanel } from "../web/energy-portfolio-review.js";

const window = new Window({ url: "http://ccagent.test/" });
const previous = { document: globalThis.document, HTMLElement: globalThis.HTMLElement };
globalThis.document = window.document;
globalThis.HTMLElement = window.HTMLElement;
const plottedReliabilityPoints = [];
window.HTMLCanvasElement.prototype.getContext = () => ({
  scale() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, setLineDash() {}, stroke() {}, fillText() {}, fill() {},
  arc(x, y) { plottedReliabilityPoints.push([x, y]); },
});

const id = "c6a8ce60-4389-438a-a10e-6ea37d270f88";
const candidate = { id: "C1", rank: 1, score: 10, risk: [{ id: "R1", tierId: "PV1", level: "blocking", reason: "承载力待确认", sourceId: "SITE-1" }], metrics: {
  orientations: ["economy"], measures: [{ id: "PV1", name: "光伏 30 kW" }], sourceIds: ["PV-QUOTE"], investment: 50000, annualOperatingCost: 500,
  annualNetBenefit: 9500, annualElectricitySavingKwh: 30_000, annualWaterSavingM3: 0, annualGasSavingM3: 0, annualHeatSavingGj: 0, annualCarbonReductionTons: 3,
  npv: 38000, paybackYears: 5.3, checks: [{ id: "budget", label: "预算", value: 50000, relation: "<=", limit: 65000, passed: true }], overlaps: [],
} };
const saved = { id, revision: 1, projectName: "验收项目", baseline: { version: 7, projectData: { fields: [{ label: "基准用电", value: "180000", unit: "kWh",
  evidenceSource: "计量账单-2", sourceDate: "2026-01-01", kind: "actual" }] } }, portfolio: { constraints: { minElectricitySavingKwh: 40_000 } },
  coefficientTable: { sourceCatalog: { "PV-QUOTE": "含税报价单" } }, review: { ranking: [candidate] }, result: { scenarios: [{ orientation: "npv", status: "infeasible",
    conflicts: { conflicts: [{ id: "budget", label: "预算", limit: 45000, relaxation: { status: "feasible", suggestedLimit: 50000 } }], notes: [] } }],
  sensitivity: null, excludedTiers: [] } };
const record = { workspace: "test-workspace" };
let run = saved, launched = false, downloaded, posted, modal, customerOutcome, modalTitle;
let feedbackAdmin = true, calibrationGroups = [], calibrationRequests = 0, diagnosisCases = [];
const policy = { revision: 1, mode: "auto", gate: { baseline: "a".repeat(64), failures: [] }, history: [{
  revision: 1, at: "2026-01-01T00:00:00.000Z", group: "b".repeat(64), reason: "outcomes", failures: [],
  from: { retrieval: "recent-v2", calibration: null }, to: { retrieval: "history-v1", calibration: null },
}] };
const historicalCalls = [];
const diagnosisQueries = [];
const options = { canInteract: value => value === record, launchPortfolio: value => { assert.equal(value, record); launched = true; },
  canRecordCustomerOutcome: value => value === record && feedbackAdmin,
  downloadPortfolio: (value, key) => { assert.equal(value, record); downloaded = key; },
  openModal: (title, form) => { modalTitle = title; modal = form; document.body.append(form); },
  closeModal: () => modal.remove(), async request(value, route, params, body) {
    assert.equal(value, record);
    if (route.endsWith("approve")) {
      posted = body;
      run = { ...run, revision: 2, contractType: body.contractType,
        approval: { candidateId: body.candidateId, reviewer: "工程师", reason: body.reason, contract: body.contract } };
      return run;
    }
    if (route.endsWith("customer-outcome")) {
      if (!body) { assert.equal(params.id, id); return { outcome: customerOutcome }; }
      customerOutcome = body;
      return body;
    }
    if (route.endsWith("customer-outcome-import")) {
      historicalCalls.push(body);
      const apply = body.mode === "apply";
      return { mode: body.mode, canApply: true, imported: Number(apply), ready: Number(!apply), alreadyRecorded: 0, rejected: 0,
        results: [{ row: 1, status: apply ? "imported" : "ready" }] };
    }
    if (route.endsWith("calibration")) {
      assert(feedbackAdmin);
      assert.equal(body, undefined);
      calibrationRequests++;
      return { groups: calibrationGroups, policy };
    }
    if (route.endsWith("policy-control")) {
      assert(feedbackAdmin);
      assert.equal(params.workspace, record.workspace);
      assert.deepEqual(body, { revision: policy.revision, action: policy.mode === "auto" ? "pause" : "resume" });
      policy.mode = body.action === "pause" ? "paused" : "auto";
      policy.revision++;
      return { groups: calibrationGroups, policy };
    }
    if (route.endsWith("diagnosis-cases")) {
      assert(feedbackAdmin);
      assert.equal(body, undefined);
      diagnosisQueries.push(params);
      return { basis: "historical_project_examples", items: diagnosisCases, total: diagnosisCases.length };
    }
    if (params?.id) { assert.equal(params.id, id); return { run }; }
    return { items: [{ id, projectName: run.projectName, status: run.approval ? "approved" : "candidate_review", baselineVersion: 7 }] };
  } };

try {
  const view = createPortfolioPanel(options, record);
  document.body.append(view.panel);
  await view.refresh();
  const click = (root, title) => [...root.querySelectorAll("button")].find(button => button.textContent === title).click();
  assert.match(view.panel.textContent, /规则排序供工程师审定/u);
  assert.match(view.panel.textContent, /计量账单-2/u);
  assert.match(view.panel.textContent, /保持其他约束时/u);
  click(view.panel, "让 Agent 准备组合比选");
  assert.equal(launched, true);
  click(view.panel, "选择并审定");
  assert.equal(modalTitle, "工程师审定");
  function input(label) { return [...modal.querySelectorAll("label")].find(item => item.textContent === label).querySelector("input,textarea"); }
  const contractType = modal.querySelector("select[name=contractType]");
  assert.equal(contractType.value, "");
  assert.doesNotMatch(modal.textContent, /服务方分享比例/u);
  contractType.value = "shared";
  contractType.dispatchEvent(new window.Event("change"));
  input("审定理由").value = "同意省钱约束及审定方案";
  input("处置说明").value = "工程师核验承载力";
  input("处置来源编号").value = "SITE-RESOLVED";
  input("确认采用降低后的节电目标").checked = true;
  input("确认的服务方分享比例（%）").value = "40";
  input("合同来源编号").value = "CONTRACT-1";
  input("合同年数").value = "12";
  modal.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
  await delay(0);
  assert.deepEqual(posted, { id, candidateId: "C1", revision: 1, reason: "同意省钱约束及审定方案", contractType: "shared", acceptEconomyConstraints: true,
    riskResolutions: [{ riskId: "R1", reason: "工程师核验承载力", sourceId: "SITE-RESOLVED" }], contract: { companySharePct: 40, sourceId: "CONTRACT-1", years: 12 } });
  assert.match(view.panel.textContent, /已审定 C1/u);
  click(view.panel, "下载报告与 Excel 五表");
  assert.equal(downloaded, id);
  assert.match(view.panel.textContent, /筛选草案 · 财务待核/u);
  assert.match(view.panel.textContent, /合同类型 · 节能效益分享/u);
  run = { ...saved, contractType: "entrusted" };
  await view.refresh();
  click(view.panel, "选择并审定");
  assert.match(modal.textContent, /合同类型 · 能源费用托管/u);
  assert.doesNotMatch(modal.textContent, /服务方分享比例/u);
  input("审定理由").value = "先完成托管技术审定";
  input("处置说明").value = "载荷复核通过";
  input("处置来源编号").value = "SITE-1";
  input("确认采用降低后的节电目标").checked = true;
  modal.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
  await delay(0);
  assert.equal(posted.contractType, "entrusted");
  assert.equal(Object.hasOwn(posted, "contract"), false);
  run = { ...saved, financialReview: { contract: { type: "entrusted", sourceId: "CONTRACT-2" } },
    review: { ranking: [{ ...candidate, financialReview: { status: "pending", issues: ["分档造价未签认"] } }] } };
  await view.refresh();
  const find = title => [...view.panel.querySelectorAll("button")].find(button => button.textContent === title);
  assert.equal(find("选择并审定").disabled, true);
  assert.match(view.panel.textContent, /分档造价未签认/u);
  run.review.ranking[0].financialReview = { status: "verified", totalInvestment: 52500, projectNpv: 28160,
    equityNpv: 18500, equityIrr: 12.75 };
  await view.refresh();
  assert.match(view.panel.textContent, /项目 NPV 28,160.00 元/u);
  assert.match(view.panel.textContent, /资本金 IRR 12.75%/u);
  click(view.panel, "选择并审定");
  assert.doesNotMatch(modal.textContent, /服务方分享比例/u);
  modal.remove();
  run.approval = { scope: "financial", reviewer: "审核人", reason: "已复核", candidateId: candidate.id };
  await view.refresh();
  assert.equal(find("下载审定报告与测算表").disabled, false);
  run = { ...run, review: { ...run.review, preference: { orientation: "project_irr" },
    objectives: [{ code: "project_irr", label: "全投资 IRR 最高", candidateId: null, value: null, comparable: 0, ties: [], reason: "无唯一可核定的 IRR" }],
    ranking: run.review.ranking.map(item => ({ ...item, rank: null, score: 0 })) } };
  await view.refresh();
  assert.match(view.panel.textContent, /本次排序目标 · 全投资 IRR 最高/u);
  assert.match(view.panel.textContent, /无唯一可核定的 IRR/u);
  assert.match(view.panel.textContent, /未纳入目标排序/u);
  run.fingerprint = "a".repeat(64);
  run.review.decision = { status: "evaluated", scope: "financial", eligibleCount: 1, evaluatedCount: 1,
    history: { projects: 8, accepted: 6, agreed: 7, retrieval: "history-v1", revision: 2, available: 8 },
    result: { choice: "C1", backend: "rule", model: "fixture", policyVersion: "fixture", calibrated: false,
      confidence: 0.7, acceptanceProbability: 0.45, gate: { autoRecommend: false, reasons: [] }, rows: [] } };
  await view.refresh();
  assert.match(view.panel.textContent, /其他 8 个项目中，客户接受推荐 6 次，工程师同意 7 次/u);
  assert.match(view.panel.textContent, /历史召回 · history-v1 · r2/u);
  click(view.panel, "客户选择记录");
  await delay(0);
  assert.equal(modalTitle, "登记客户选择");
  modal.querySelector("select").value = "accepted";
  input("实际答复时间").value = "2026-12-12T13:30";
  input("核实的客户答复证据编号").value = "CLIENT-SIGN-1";
  modal.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
  await delay(0);
  assert.deepEqual(customerOutcome, { origin: "actual", id, fingerprint: run.fingerprint, candidateId: "C1", accepted: true,
    observedAt: new Date("2026-12-12T13:30").toISOString(), sourceRef: "CLIENT-SIGN-1" });
  assert.match(view.panel.textContent, /客户选择已登记/u);
  click(view.panel, "客户选择记录");
  await delay(0);
  assert.equal(modalTitle, "客户选择记录");
  assert.match(modal.textContent, /接受 C1.*CLIENT-SIGN-1/u);
  options.closeModal();
  click(view.panel, "导入历史客户答复");
  assert.equal(modalTitle, "导入历史客户答复");
  assert(modal.querySelector("button.energy-primary").disabled);
  const file = modal.querySelector('input[type="file"]');
  const observations = [{ ...customerOutcome }];
  Object.defineProperty(file, "files", { configurable: true, value: [new window.File([JSON.stringify(observations)], "verified.json")] });
  modal.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
  await delay(0);
  assert.deepEqual(historicalCalls, [{ mode: "preview", observations }]);
  assert.match(modal.textContent, /可导入 1 项/u);
  click(modal, "导入已校验记录");
  await delay(0);
  assert.deepEqual(historicalCalls, [{ mode: "preview", observations }, { mode: "apply", observations }]);
  assert.match(modal.textContent, /已导入 1 项/u);
  options.closeModal();
  click(view.panel, "校准验收");
  await delay(0);
  assert.equal(modalTitle, "决策校准验收");
  assert.match(modal.textContent, /暂无符合校准条件的项目答复，决策建议仍需人工复核/u);
  assert.equal(modal.querySelectorAll("svg").length, 0);
  options.closeModal();

  const groupKey = (scope, backend) => JSON.stringify([scope, backend, "fixture-model", "fixture-policy"]);
  const diagnostics = (brier, ece, bins) => ({ brier, ece, samples: 20, bins });
  const cohort = { raw: diagnostics(0.194, 0.184, [
    { range: "[0.0, 0.2)", count: 0, meanPredicted: null, observedRate: null },
    { range: "[0.2, 0.4)", count: 8, meanPredicted: 0.34, observedRate: 0 },
    { range: "[0.4, 0.6)", count: 12, meanPredicted: 0.5, observedRate: 0.8 },
  ]), calibrated: diagnostics(0.089, 0.046, [
    { range: "[0.0, 0.2)", count: 8, meanPredicted: 0, observedRate: 0 },
    { range: "[0.8, 1.0]", count: 12, meanPredicted: 0.95, observedRate: 0.8 },
  ]) };
  calibrationGroups = [{ key: groupKey("financial", "jev"), status: "validated", projects: 60, trainingProjects: 40, holdoutProjects: 20,
    retrieval: { effective: "recent-v2", revision: 1, changes: [
      { revision: 1, from: "history-v1", to: "recent-v2", reason: "validated", samples: 10 }] },
    experience: { successRate: 0.75, qualityRate: 0.9, comparison: {
      baseline: "earlier-policy", baselineSamples: 18, successDelta: 0.1, qualityDelta: -0.05 } },
    choice: cohort, acceptance: cohort, highConfidence: { count: 12, successful: 11 } }, {
    key: groupKey("technical", "rule"), status: "insufficient_projects", projects: 4, trainingProjects: 0, holdoutProjects: 0,
  }];
  click(view.panel, "校准验收");
  await delay(0);
  assert.match(modal.textContent, /财务复算 · Jev · fixture-model · fixture-policy · 留出验证通过/u);
  assert.match(modal.textContent, /独立项目 60 · 训练 40 · 留出 20/u);
  assert.match(modal.textContent, /客户接受率 75%.*工程师同意率 90%/u);
  assert.match(modal.textContent, /近期项目 V2 · r1.*history-v1 → recent-v2 · 连续两批验证通过/u);
  assert.match(modal.textContent, /earlier-policy.*\+10\.0 个百分点.*-5\.0 个百分点/u);
  assert.match(modal.textContent, /客户接受 11 项/u);
  assert.match(modal.textContent, /工程师同意推荐方案/u);
  assert.match(modal.textContent, /客户接受推荐方案/u);
  assert.match(modal.textContent, /Brier 分数.*校准前0\.19418\.4%.*校准后0\.0894\.6%/u);
  assert.match(modal.textContent, /校准前\[0\.0, 0\.2\)0——/u);
  assert.match(modal.textContent, /校准后\[0\.0, 0\.2\)80%0%/u);
  assert.match(modal.textContent, /技术筛选 · 本地规则 · fixture-model · fixture-policy · 独立项目样本不足/u);
  assert.equal(modal.querySelectorAll('canvas[aria-hidden="true"]').length, 2);
  assert.equal(plottedReliabilityPoints.length, 8);
  assert.equal(calibrationRequests, 2);
  assert.match(modal.textContent, /四组基线与召回回归通过/u);
  assert.match(modal.textContent, /策略变更记录.*recent-v2 \/ 未校准.*history-v1 \/ 未校准.*实绩下降/u);
  click(modal, "暂停并回退");
  await delay(0);
  assert.match(modal.textContent, /r2 · 管理员已暂停/u);
  click(modal, "重新验收并恢复");
  await delay(0);
  assert.match(modal.textContent, /r3 · 按组自动验收/u);
  options.closeModal();

  click(view.panel, "历史诊断案例");
  await delay(0);
  assert.equal(modalTitle, "历史诊断案例");
  assert.match(modal.textContent, /没有匹配的已签认历史诊断案例/u);
  diagnosisCases = [{ id: "fixture-case", buildingType: "hospital", buildingTypeLabel: "医院", directionLabel: "节水改造", baselineVersion: 2,
    finding: { label: "用水问题", observation: "末端夜间压差持续异常，现场台账已签认", direction: "water-saving",
      evidence: { source: "TEST-READINGS", sourceDate: "2026-02-21" } }, approvedCandidate: "C1", approvedAt: "2026-03-01T00:00:00Z",
    measurementBasis: "approved_scheme", measured: [{ commodity: "water", savings: 125.5, unit: "m³", sourceIds: ["METER-1", "METER-2"],
      periodStart: "2026-04-01", periodEnd: "2026-06-30" }] }];
  input("问题、证据或措施方向").value = " 夜间压差 ";
  input("建筑类型").value = "医院";
  modal.querySelector('input[type="checkbox"]').checked = true;
  modal.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
  await delay(0);
  assert.deepEqual(diagnosisQueries, [{}, { q: "夜间压差", buildingType: "医院", measuredOnly: "1" }]);
  assert.match(modal.textContent, /找到 1 个案例，当前显示 1 个/u);
  assert.match(modal.textContent, /医院 · 用水问题.*末端夜间压差持续异常/u);
  assert.match(modal.textContent, /原始证据 TEST-READINGS · 2026-02-21/u);
  assert.match(modal.textContent, /措施方向 节水改造.*整套已审定方案的实测节约量/u);
  assert.match(modal.textContent, /水125\.5 m³2026-04-01 至 2026-06-30METER-1、METER-2/u);
  options.closeModal();
  feedbackAdmin = false;
  await view.refresh();
  assert.equal(find("校准验收").hidden, true);
  assert.equal(find("历史诊断案例").hidden, true);
  click(view.panel, "校准验收");
  click(view.panel, "历史诊断案例");
  assert.equal(calibrationRequests, 2);
  assert.equal(diagnosisQueries.length, 2);
  console.log("Portfolio review UI passed: sources, technical draft, financial review, approval gates, verified customer choices, calibration diagnostics, historical diagnosis cases, and export.");
} finally {
  globalThis.document = previous.document;
  globalThis.HTMLElement = previous.HTMLElement;
  await window.happyDOM.abort();
}
