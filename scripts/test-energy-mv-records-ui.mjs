import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import { createMvPanel } from "../web/energy-mv-records.js";

const window = new Window({ url: "http://ccagent.test/", settings: { disableJavaScriptFileLoading: true, enableJavaScriptEvaluation: false } });
globalThis.window = window;
globalThis.document = window.document;
const modal = document.createElement("div");
document.body.append(modal);
const project = { workspace: "核验测试" };
let current = true, approved = false, settlement, uploads = 0;
const downloads = [], financial = [];
const schemeId = "00000000-0000-4000-8000-000000000001";
const fingerprint = "1".repeat(64), resultId = "00000000-0000-4000-8000-000000000002";
const reads = "介质,表计编号,开始日期,结束日期,单位,来源编号,区间用量\n电,E1,2026-01-01,2026-12-31,kWh,表计-1,200\n";

function item() {
  if (!settlement) return [];
  return [{ id: resultId, revision: settlement.revision, schemeId, periodStart: settlement.result.periodStart, periodEnd: settlement.result.periodEnd,
    status: settlement.result.status, approval: settlement.approval }];
}

const { panel, refresh, close } = createMvPanel({
  canInteract(record) { return current && record === project; },
  canRecordCustomerOutcome() { return current; },
  downloadOutcomes(record, id, detailed) { assert.equal(record, project); downloads.push([id, detailed]); },
  openModal(title, form) { modal.dataset.title = title; modal.replaceChildren(form); },
  closeModal(form) { if (modal.contains(form)) modal.replaceChildren(); },
  async request(record, resource, params, body) {
    assert.equal(record, project);
    if (resource === "database/portfolio") return { items: approved ? [{ id: schemeId, status: "approved", baselineVersion: 2, fingerprint, projectName: "办公楼" }] : [] };
    if (resource === "database/mv" && !body) return params?.id ? settlement : { items: item() };
    if (resource === "database/mv/feedback") return { versions: settlement?.approval ? [{ periodStart: settlement.result.periodStart, periodEnd: settlement.result.periodEnd,
      plannedInvestment: settlement.plannedInvestment, actualInvestment: settlement.result.actualInvestment, investmentVariance: -10, settledNetBenefit: 100,
      measuredPeriodSavings: [{ commodity: "electricity", quantity: 200, unit: "kWh" }] }] : [] };
    if (resource === "database/mv" && body) {
      uploads++;
      assert.equal(body.schemeFingerprint, fingerprint);
      assert.equal(body.schemeId, schemeId);
      assert.equal(body.meterFile.name, "抄表.csv");
      assert.equal(Buffer.from(body.meterFile.data, "base64").toString(), reads);
      assert.equal(body.meterFile.headerRow, 1);
      assert.deepEqual(body.settlement.commodities, [{ commodity: "electricity", meters: ["E1"], meterScopeSourceId: "文本<unsafe>",
        adjustment: { direct: { amount: 0, sourceId: "无修正", sourceDate: "2026-01-01" } },
        billing: { mode: "metered", unitRate: 0.5, sourceId: "电价-1", sourceDate: "2026-01-01" } }]);
      assert.deepEqual(body.settlement.operatingCost, { amount: 0, sourceId: "成本-0", sourceDate: "2026-12-31" });
      assert.deepEqual(body.settlement.sharing, { mode: "proportional", serviceProviderPct: 35, sourceId: "合同-1", sourceDate: "2026-01-01" });
      return settlement = { id: resultId, revision: 1, recordFingerprint: fingerprint, schemeId, plannedInvestment: 500,
        result: { status: "ready", periodStart: body.settlement.periodStart, periodEnd: body.settlement.periodEnd,
          boundary: "办公楼", baseline: { version: 2 }, readingSource: { name: body.meterFile.name, sheet: "数据", rows: [2] },
          lines: [{ commodity: "electricity", unit: "kWh", adjustedBaseline: 400, measuredConsumption: 200, savings: 200, grossBenefit: 100 }],
          issues: [], sourceIds: ["文本<unsafe>", "合同-1"], actualInvestment: { amount: 490, sourceId: "验收发票" },
          settlement: { grossBenefit: 100, operatingCost: { amount: 0 }, netBenefit: 100, customerBenefit: 65, serviceProviderBenefit: 35, retainedDeficit: 0 } } };
    }
    if (resource === "database/mv/approve") {
      assert.deepEqual(body, { id: resultId, revision: 1, fingerprint, origin: "actual", reason: "表计边界与合同已复核" });
      return settlement = { ...settlement, revision: 2, approval: { reviewer: "工程师甲", reason: body.reason } };
    }
    if (resource === "database/mv/actuals") {
      if (!body) return { settlements: [{ meter: settlement, financial }], decisions: [] };
      assert.equal(params.workspace, project.workspace);
      financial.push(body);
      return body;
    }
    assert.fail(resource);
  },
}, project);
document.body.append(panel);

const lookup = (wrapper, label) => {
  const button = [...wrapper.querySelectorAll("button")].find(button => button.textContent === label);
  assert.ok(button, label);
  return button;
};
function set(label, value) {
  const input = [...modal.querySelectorAll("label")].find(el => el.firstChild.textContent === label)?.querySelector("input,textarea,select");
  assert.ok(input, label);
  input.value = value;
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
  return input;
}

const waitFor = async (condition) => {
  for (let attempts = 100; !condition() && attempts > 0; attempts--) await delay(10);
  assert(condition(), "运行核验界面未到达预期状态");
};

try {
  await refresh();
  assert.equal(lookup(panel, "新建核验").disabled, true);
  approved = true;
  await refresh();
  lookup(panel, "新建核验").click();
  assert.match(modal.textContent, /办公楼 · 基线 2/);
  set("结算开始日期", "2026-01-01");
  set("结算结束日期", "2026-12-31");
  Object.defineProperty(modal.querySelector('input[type="file"]'), "files", { value: [new window.File([reads], "抄表.csv")], configurable: true });
  set("计量表编号", "E1");
  set("计量边界来源编号", "文本<unsafe>");
  set("核定修正量", "0");
  set("核定修正来源编号", "无修正");
  set("核定修正来源日期", "2026-01-01");
  set("计费口径", "metered");
  set("单价或核定金额（元）", "0.5");
  set("计价凭证编号", "电价-1");
  set("计价凭证日期", "2026-01-01");
  set("实际运维金额（元）", "0");
  set("实际运维来源编号", "成本-0");
  set("实际运维来源日期", "2026-12-31");
  set("服务方固定分成（%）", "35");
  set("分成合同来源编号", "合同-1");
  set("分成合同来源日期", "2026-01-01");
  lookup(modal, "测算并保存核验草稿").click();
  await waitFor(() => panel.textContent.includes("待签认结算"));
  assert.equal(uploads, 1);
  assert.match(panel.textContent, /65\.00/);
  assert.match(panel.textContent, /-10\.00/);
  assert.match(panel.textContent, /文本<unsafe>/);
  assert.equal(panel.querySelector("unsafe"), null);
  await waitFor(() => !lookup(panel, "刷新").disabled);
  lookup(panel, "工程师签认结算").click();
  set("签认依据和意见", "表计边界与合同已复核");
  lookup(modal, "确认签认").click();
  await waitFor(() => panel.textContent.includes("已签认结算"));
  assert.match(panel.textContent, /工程师甲/);
  await waitFor(() => panel.textContent.includes("已签认结果回流"));
  assert.match(panel.textContent, /电力 200 kWh/);
  lookup(panel, "下载项目回流数据").click();
  lookup(panel, "下载核验明细").click();
  lookup(panel, "下载本期回流数据").click();
  assert.deepEqual(downloads, [[undefined, true], [resultId, false], [resultId, true]]);
  lookup(panel, "客户选择与财务实绩").click();
  await waitFor(() => modal.textContent.includes("尚未登记客户答复"));
  set("本期最终金额（元）", "-17.23");
  set("财务凭证日期", "2027-01-01");
  set("财务凭证编号", "FIN-1");
  lookup(modal, "确认登记真实金额").click();
  await waitFor(() => modal.textContent.includes("FIN-1"));
  assert.deepEqual(financial, [{ origin: "actual", id: resultId, fingerprint, metric: "netBenefit",
    amount: -17.23, sourceDate: "2027-01-01", sourceRef: "FIN-1" }]);
  assert.equal(modal.querySelector("select").value, "cashReceived");
  current = false;
  close();
  console.log("运行核验界面检查通过：基线方案选择、表计上传、结果和证据展示、工程师签认。");
} finally {
  close();
  await window.happyDOM.close();
}
