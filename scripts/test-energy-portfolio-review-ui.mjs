import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import { createPortfolioPanel } from "../web/energy-portfolio-review.js";

const window = new Window({ url: "http://ccagent.test/" });
const previous = { document: globalThis.document, HTMLElement: globalThis.HTMLElement };
globalThis.document = window.document;
globalThis.HTMLElement = window.HTMLElement;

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
const record = {};
let run = saved, launched = false, downloaded, posted, modal, customerOutcome, modalTitle;
const historicalCalls = [];
const options = { canInteract: value => value === record, launchPortfolio: value => { assert.equal(value, record); launched = true; },
  canRecordCustomerOutcome: value => value === record,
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
    result: { choice: "C1", backend: "rule", model: "fixture", policyVersion: "fixture", calibrated: false,
      confidence: 0.7, acceptanceProbability: 0.45, gate: { autoRecommend: false, reasons: [] }, rows: [] } };
  await view.refresh();
  click(view.panel, "客户选择记录");
  await delay(0);
  assert.equal(modalTitle, "登记客户选择");
  modal.querySelector("select").value = "accepted";
  input("实际答复时间").value = "2026-12-12T13:30";
  input("核实的客户答复证据编号").value = "CLIENT-SIGN-1";
  modal.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
  await delay(0);
  assert.deepEqual(customerOutcome, { id, fingerprint: run.fingerprint, candidateId: "C1", accepted: true,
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
  console.log("Portfolio review UI passed: sources, technical draft, financial review, approval gates, verified customer choices, and export.");
} finally {
  globalThis.document = previous.document;
  globalThis.HTMLElement = previous.HTMLElement;
  await window.happyDOM.abort();
}
