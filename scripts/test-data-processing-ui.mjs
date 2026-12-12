import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import { createEnergyDatabasePanels } from "../web/energy-database.js";

const window = new Window({ url: "http://ccagent.test/", settings: { disableJavaScriptFileLoading: true, enableJavaScriptEvaluation: false, enableCSSFileLoading: false } });
window.document.write(await readFile(new URL("../web/index.html", import.meta.url), "utf8"));
globalThis.document = window.document;
assert(document.querySelector("#visualization-view #visualization-root"));
assert.equal(document.querySelector("#visualization-view").children.length, 1);
const host = document.createElement("div");
host.id = "energy-database-processing";
document.body.append(host);

const firstWorkspace = "C:\\工作区\\节能", secondWorkspace = "C:\\工作区\\其他";
let workspace = firstWorkspace;
const history = [];
const report = "# 配电系统\n| 项目 | 容量 |\n| 变压器 | 630 kVA |";
const evidence = { chunkId: "chunk-7", section: "配电系统", quote: "<img src=x> 630 kVA", startLine: 7, endLine: 9, page: 2 };
const now = new Date().toISOString();
const fields = [
  { id: "row-count", fieldId: "transformerCount", label: "变压器数量", value: 2, unit: "台", confidence: 0.95, status: "accepted", evidence, reasons: [] },
  { id: "row-capacity", fieldId: "transformerCapacity", label: "单台容量", value: null, confidence: 0.6, status: "review", evidence: null, reasons: ["容量记录有冲突"],
    candidates: [
      { id: "cand-missing", value: 800, unit: "kVA", confidence: 0.6, evidence: null, reviewable: false, reasons: ["缺少来源"] },
      { id: "cand-source", value: 630, unit: "kVA", confidence: 0.9, evidence, reviewable: true, reasons: [] },
    ] },
  { id: "row-load", fieldId: "transformerLoad", label: "变压器负载", value: null, confidence: 0, status: "review", evidence: null, reviewable: false, reasons: ["缺少来源"] },
];
let run, oldWorkspaceRequest;

async function api(path, options = {}) {
  const url = new URL(path, window.location.href), method = options.method ?? "GET";
  const input = options.body ? JSON.parse(options.body) : undefined;
  history.push({ workspace: url.searchParams.get("workspace"), id: url.searchParams.get("id"), method, input });
  assert.equal(url.pathname, "/api/data/processing");
  assert.equal(url.searchParams.get("workspace"), workspace);
  if (method === "POST") {
    assert.equal(input.name, "办公楼报告.md");
    assert.equal(Buffer.from(input.data, "base64").toString("utf8"), report);
    run = { id: "run-001", name: input.name, status: "queued", createdAt: now, updatedAt: now, revision: 0, fields: [], notices: [] };
    return { run };
  }
  if (method === "PUT") {
    assert.equal(url.searchParams.get("id"), run.id);
    if (input.decision === "approve") {
      assert.deepEqual(input, { fieldId: "transformerCapacity", candidateId: "cand-source", decision: "approve", revision: 1 });
      fields[1] = { ...fields[1], ...fields[1].candidates[1], status: "accepted" };
    } else {
      assert.deepEqual(input, { fieldId: "transformerLoad", decision: "reject", revision: 2 });
      fields[2] = { ...fields[2], status: "rejected" };
    }
    return { run: run = { ...run, revision: run.revision + 1, fields: [...fields] } };
  }
  if (url.searchParams.get("id")) {
    assert.equal(url.searchParams.get("id"), run.id);
    if (workspace !== firstWorkspace) assert.fail("Cannot display the other workspace's run");
    return { run: run = { ...run, status: "completed", revision: run.revision || 1, parser: "markdown", sectionCount: 1, fields: [...fields] } };
  }
  if (oldWorkspaceRequest && workspace === firstWorkspace) return oldWorkspaceRequest;
  return { runs: run && workspace === firstWorkspace ? [{ ...run, fields: undefined }] : [] };
}

const record = { workspace: firstWorkspace, taskId: "default", title: "任务 A" };
const sent = [], transfers = [];
let sendError, sendPending;
const db = createEnergyDatabasePanels({ api, getWorkspace: () => workspace,
  canInteract: current => current.workspace === workspace,
  getTaskTitle: current => current.title,
  async request(current, route, query, body) {
    transfers.push({ current, route, query, body });
    if (sendError) throw sendError;
    return sendPending ?? { revision: 11, applied: 2, alreadyPresent: 0, skippedExisting: 0, skippedUnverified: 0, skippedConflict: 0 };
  },
  afterProcessingSend: (current, result) => sent.push({ current, result }),
});
db.show("processing", host, record);
const root = host.firstElementChild;
assert.equal(root?.getAttribute("aria-label"), "数据处理");
const open = () => db.refresh("processing", record);
const byText = (label, host = root) => {
  const match = [...host.querySelectorAll("button")].find((button) => button.textContent === label);
  assert(match, label);
  return match;
};
const waitFor = async (condition) => {
  const deadline = Date.now() + 4000;
  while (!condition() && Date.now() < deadline) await delay(25);
  assert(condition(), "Processing screen did not reach the expected state");
};
const fileInput = root.querySelector('input[type="file"]');
function selectFile(contents, name) {
  const file = new window.File([contents], name);
  Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
  fileInput.dispatchEvent(new window.Event("change"));
}

try {
  await open();
  assert.match(root.textContent, /暂无处理记录/);
  assert.match(root.textContent, /按调研报告所需字段.*能源审计报告/);
  const footer = root.querySelector("footer");
  const send = byText("发送至调研报告", footer);
  assert(send.disabled);
  assert(byText("开始提取").disabled);
  selectFile("a,b", "work.csv");
  assert.match(root.querySelector('[role="alert"]').textContent, /PDF 或 Markdown/);
  assert(byText("开始提取").disabled);
  Object.defineProperty(fileInput, "files", { value: [{ name: "超限.pdf", size: 24 * 1024 * 1024 + 1 }], configurable: true });
  fileInput.dispatchEvent(new window.Event("change"));
  assert.match(root.querySelector('[role="alert"]').textContent, /24 MB/);
  assert(byText("开始提取").disabled);

  selectFile(report, "办公楼报告.md");
  assert(!byText("开始提取").disabled);
  byText("开始提取").click();
  await waitFor(() => root.textContent.includes("等待处理"));
  await waitFor(() => root.querySelector('.dp-detail [data-status="completed"]'));
  assert.match(root.textContent, /已定位 1 个片段/);
  assert.match(root.textContent, /已入库（1）/);
  assert.match(root.textContent, /第 2 页 · 解析文本第 7–9 行/);
  assert.equal(root.querySelectorAll("img").length, 0);
  assert.equal(new URL(root.querySelector("a[download]").href).searchParams.get("source"), "1");

  const [capacity, load] = [...root.querySelectorAll(".dp-review")];
  assert(byText("确认入库", capacity).disabled);
  const radios = capacity.querySelectorAll('input[type="radio"]');
  radios[0].click();
  assert(byText("确认入库", capacity).disabled);
  radios[1].click();
  assert(!byText("确认入库", capacity).disabled);
  assert(byText("确认入库", load).disabled);
  byText("确认入库", capacity).click();
  await waitFor(() => root.textContent.includes("复核通过"));
  assert.match(root.textContent, /已入库（2）/);
  byText("不采纳").click();
  await waitFor(() => root.textContent.includes("未采纳（1）"));

  assert.match(footer.textContent, /已确认 2 项.*「任务 A」.*只补填空白字段/);
  sendError = Object.assign(new Error("处理结果已更新，请重新核对。"), { status: 409 });
  send.click();
  await waitFor(() => footer.textContent.includes(sendError.message));
  await waitFor(() => !send.disabled);
  assert.equal(sent.length, 0);
  sendError = undefined;
  send.click();
  await waitFor(() => sent.length === 1);
  assert.deepEqual(transfers.at(-1), { current: record, route: "database/processing/send",
    query: { workspace: firstWorkspace, task: "default" }, body: { runId: run.id, revision: run.revision } });
  assert.equal(sent[0].result.applied, 2);
  await waitFor(() => !send.disabled);

  let releaseSend;
  sendPending = new Promise(resolve => { releaseSend = resolve; });
  send.click();
  assert(byText("正在发送…", footer).disabled);
  const otherTask = { ...record, taskId: "other", title: "任务 B" };
  db.close("processing");
  db.show("processing", host, otherTask);
  await db.refresh("processing", otherTask);
  releaseSend({ revision: 12, applied: 1 });
  await waitFor(() => !send.disabled);
  assert.equal(sent.length, 1, "A response for the previous task must not open the current task's survey");
  assert.match(footer.textContent, /「任务 B」/);

  let releaseOld;
  oldWorkspaceRequest = new Promise((resolve) => { releaseOld = resolve; });
  const oldOpen = open();
  workspace = secondWorkspace;
  db.workspaceChanged(workspace);
  await open();
  releaseOld({ runs: [run] });
  await oldOpen;
  assert.match(root.textContent, /暂无处理记录/);
  assert(!root.textContent.includes("办公楼报告.md"));
  assert(send.disabled);
  assert.equal(history.filter(({ method }) => method === "POST").length, 1);
  assert.equal(history.filter(({ method }) => method === "PUT").length, 2);
  console.log("Data processing UI passed: upload, polling, review, source evidence, survey transfer and task/workspace isolation.");
} finally {
  db.close("processing");
  window.happyDOM.abort();
}
