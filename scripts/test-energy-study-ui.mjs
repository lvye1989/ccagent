import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import { createStudyPanel } from "../web/energy-study.js";

const window = new Window({ url: "http://ccagent.test/" });
const original = globalThis.document, originalFetch = globalThis.fetch;
globalThis.document = window.document;
const record = {};
const input = {
  projectName: "办公楼 <img src=x>", boundary: "含电、水及运维", year: 2025, electricityKwh: 136451, waterM3: 4025,
  financialReview: { contract: { type: "entrusted", sourceId: "合同测算页" } },
  portfolio: { finance: { analysisYears: 2, discountRatePct: 4.2 }, constraints: { budget: 419958, minElectricitySavingKwh: 6822.55 },
    tiers: [{ id: "led", name: "照明", investment: 74000, capacity: 1413, capacityUnit: "盏", sourceIds: ["报价"] }] },
  sources: [{ id: "报价", title: "设备估算", kind: "estimate" }], notes: ["测试假设"],
  reference: { projectFlows: [-80000, 50000, 50000], equityFlows: [-80000, 52000, 50000], projectIrr: 16, equityIrr: 18 },
};
const codes = ["npv", "equity_npv", "project_irr", "equity_irr", "fast_payback", "discounted_payback", "economy", "carbon", "balanced"];
const run = {
  input, fingerprint: "run-id", combinations: 3, constraintRejected: 2, exclusions: [], status: "draft",
  diagnoses: [{ label: "照明", problem: "功率问题", action: "复测照度" }],
  candidates: [{ id: "C1", metrics: { tierIds: ["led"], annualCarbonReductionTons: 3.97 },
    financialReview: { totalInvestment: 80000, projectIrr: 16, equityIrr: 16, projectNpv: 18000, staticPayback: 1.6,
      projectFlows: input.reference.projectFlows, equityFlows: input.reference.projectFlows } }],
  objectives: codes.map(code => ({ code, label: code, value: 16, candidateId: "C1", ties: ["C1"] })),
  reconciliation: { ...input.reference, id: "C1", projectDeltas: [0, 0, 0], equityDeltas: [0, -2000, 0] },
};
let saved = null, hold = false, release, body, active;
const downloads = [];
const options = {
  getWorkspace: () => record.workspace,
  async api(route) {
    assert.equal(new URL(route, window.location.origin).searchParams.get("query"), ".pdf");
    return { entries: [{ name: "已保存审计报告.pdf", path: "能源/已保存审计报告.pdf" }] };
  },
  async request(current, route, params, payload, signal) {
    assert.equal(current, record);
    assert.equal(route, "database/portfolio/study");
    assert.deepEqual(params, {});
    if (!payload) return { run: saved };
    if (payload.operation === "inspect") return { digest: "abc", input };
    body = payload;
    active = signal;
    if (hold) await new Promise(resolve => { release = resolve; });
    return { run };
  },
  downloadStudy(current, fingerprint, code) {
    assert.equal(current, record);
    assert.equal(fingerprint, run.fingerprint);
    downloads.push(code);
  },
};

try {
  const view = createStudyPanel(options, record);
  const root = view.panel;
  document.body.append(root);
  const find = selector => root.querySelector(selector);
  const expand = (host, title) => {
    const box = [...host.querySelectorAll("details")].find(el => el.querySelector("summary").textContent.includes(title));
    box.open = true;
    box.dispatchEvent(new window.Event("toggle"));
    return box;
  };
  const click = title => {
    const control = [...root.querySelectorAll("button")].find(item => item.textContent === title);
    assert.ok(control && !control.disabled && !control.hidden, "无法点击 " + title);
    control.click();
  };
  async function waitFor(predicate) {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return;
      await delay(5);
    }
    assert.fail(root.textContent.slice(0, 400));
  }
  async function select(name, size) {
    const picker = find("input[type=file]");
    const file = new window.File(["data"], name);
    if (size !== undefined) Object.defineProperty(file, "size", { value: size });
    Object.defineProperty(picker, "files", { value: [file], configurable: true });
    picker.dispatchEvent(new window.Event("change"));
    await waitFor(() => root.getAttribute("aria-busy") === "false");
  }
  await view.refresh();
  assert.match(root.textContent, /选择文件/);
  await select("bad.xls");
  assert.match(find("[role=status]").textContent, /请选择/);
  await select("报告.PDF", 50 * 1024 * 1024 + 1);
  assert.match(find("[role=status]").textContent, /50 MB/);
  await select("超限.xlsx", 6 * 1024 * 1024 + 1);
  assert.match(find("[role=status]").textContent, /6 MB/);
  await select("测算.xlsx");
  assert.equal(find("img"), null);
  assert.match(root.textContent, /测试假设/);
  assert.match(root.textContent, /合同试算口径 · 能源费用托管 · 依据 合同测算页/u);
  const budget = find("input[type=number]");
  assert.equal(budget.value, "419958");
  budget.value = "400000";
  budget.dispatchEvent(new window.Event("input", { bubbles: true }));
  hold = true;
  click("开始比选");
  assert.equal(body.data, Buffer.from("data").toString("base64"));
  assert.equal(body.digest, "abc");
  assert.equal(body.name, "测算.xlsx");
  assert.equal(body.budget, 400000);
  assert.equal(body.minElectricitySavingKwh, 6822.55);
  await waitFor(() => !find(".study-progress").hidden);
  assert.match(find(".study-progress").textContent, /已用 .* 秒/);
  click("取消");
  assert.equal(active.aborted, true);
  assert.equal(find(".study-progress").hidden, true);
  release();
  await delay(1);
  assert.equal(find("input[type=radio]"), null);
  view.close();
  view.update("carbon");
  await view.refresh();
  assert.equal(find("input[type=number]").value, "400000");
  hold = false;
  click("开始比选");
  await waitFor(() => find("input[type=radio]"));
  assert.equal(find("input[type=radio]:checked").value, "carbon");
  assert.equal(root.querySelectorAll("input[type=radio]").length, 9);
  assert.match(root.textContent, /存在差异/);
  assert.doesNotMatch(root.textContent, /-2,000\.00/);
  expand(root, "全部措施与原表勾稽");
  assert.match(root.textContent, /-2,000\.00/);
  expand(root, "用能诊断与改造建议");
  assert.match(root.textContent, /复测照度/);
  assert.equal(expand(root, "逐年税后现金流").querySelectorAll("tbody tr").length, 3);
  for (const code of codes) {
    find("input[value=" + code + "]").click();
    click("生成所选报告");
    await delay(1);
  }
  click("下载综合包");
  await delay(1);
  assert.deepEqual(downloads, [...codes, "all"]);
  const originalDownload = options.downloadStudy;
  let pendingSignal;
  options.downloadStudy = (_, __, ___, signal) => new Promise((_, reject) => {
    pendingSignal = signal;
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  click("下载综合包");
  assert.equal(root.getAttribute("aria-busy"), "true");
  assert.ok(find("input[value=carbon]").disabled);
  click("取消");
  assert.equal(pendingSignal.aborted, true);
  assert.equal(find("input[value=carbon]").disabled, false);
  options.downloadStudy = async () => { throw new Error("比选版本已变更"); };
  click("下载综合包");
  await waitFor(() => root.getAttribute("aria-busy") === "false");
  assert.match(find("[role=status]").textContent, /比选版本已变更/);
  options.downloadStudy = originalDownload;
  const newBudget = find("input[type=number]");
  newBudget.value = "300000";
  newBudget.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.match(find("[role=status]").textContent, /重新比选/);
  assert.ok(find(".study-goals").closest("[hidden]"));
  await select("项目.json");
  assert.equal(find("input[type=radio]"), null);
  saved = { ...run, exclusions: Array.from({ length: 4000 }, (_, index) => ({ tierIds: ["led"], issues: ["缺少依据" + index] })),
    input: { ...input, sources: Array.from({ length: 500 }, (_, index) => ({ id: "估算" + index, kind: "estimate", title: "单价" + index })) } };
  const reopened = createStudyPanel(options, record);
  await reopened.refresh();
  assert.match(reopened.panel.textContent, /重新导入资料可调整约束/);
  assert.equal(reopened.panel.querySelectorAll("input[type=radio]").length, 9);
  assert.doesNotMatch(reopened.panel.textContent, /缺少依据|单价499/);
  const pending = expand(reopened.panel, "待核组合");
  assert.equal(pending.querySelectorAll("li").length, 20);
  pending.querySelector(".study-pagination button:last-child").click();
  assert.match(pending.textContent, /缺少依据39/);
  assert.doesNotMatch(pending.textContent, /缺少依据0/);
  assert.equal(pending.querySelectorAll("li").length, 20);
  assert.equal(expand(reopened.panel, "数据来源").querySelectorAll("tbody tr").length, 20);
  hold = false;
  await select("审计报告.pdf");
  assert.deepEqual(body, { operation: "audit", name: "审计报告.pdf", data: Buffer.from("data").toString("base64") });
  assert.equal(find(".energy-database-scroll").hidden, false);
  assert.equal(find("[role=status]").textContent, "");
  saved = { ...run, objectives: run.objectives.map(goal => goal.code === "equity_irr"
    ? { ...goal, candidateId: null, value: null, reason: "IRR 多解" } : goal) };
  const unavailable = createStudyPanel(options, record);
  unavailable.update("equity_irr");
  await unavailable.refresh();
  assert.equal(unavailable.panel.querySelector("input[type=radio]:checked"), null);
  assert.match(unavailable.panel.textContent, /IRR 多解/);
  record.workspace = "测试项目";
  globalThis.fetch = async route => {
    const path = new URL(route, window.location.origin).searchParams.get("path");
    assert.match(path, /\.(?:pdf|xlsx)$/u);
    return new Response("fixture data");
  };
  view.update({ audit: true, objective: "equity_irr" });
  await waitFor(() => root.textContent.includes("已保存审计报告.pdf"));
  click("已保存审计报告.pdf");
  await waitFor(() => find("input[type=radio]:checked")?.value === "equity_irr");
  assert.equal(body.name, "已保存审计报告.pdf");
  view.update({ audit: true, path: "能源/已上传审计报告.pdf", objective: "project_irr" });
  await waitFor(() => find("input[type=radio]:checked")?.value === "project_irr");
  assert.equal(body.name, "已上传审计报告.pdf");
  view.update({ workbook: true, path: "能源/已上传测算.xlsx", objective: "carbon" });
  await waitFor(() => find("input[type=number]") && root.getAttribute("aria-busy") === "false");
  click("开始比选");
  await waitFor(() => find("input[type=radio]:checked")?.value === "carbon");
  assert.equal(body.name, "已上传测算.xlsx");
  assert.ok([...unavailable.panel.querySelectorAll("button")].find(item => item.textContent === "生成所选报告").hidden);
  unavailable.update("all");
  assert.equal(unavailable.panel.querySelector("input[type=radio]:checked").value, "balanced");
  console.log("Study UI passed import, progress, cancellation, nine objectives, reports, stale constraints, saved runs and large-list pagination.");
} finally {
  globalThis.document = original;
  globalThis.fetch = originalFetch;
  await window.happyDOM.close();
}
