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
const sampleRequests = [];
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
let run, previousRun, oldWorkspaceRequest, deleteError;

async function api(path, options = {}) {
  const url = new URL(path, window.location.href), method = options.method ?? "GET";
  const input = options.body ? JSON.parse(options.body) : undefined;
  const retry = url.searchParams.get("retry") === "1";
  history.push({ workspace: url.searchParams.get("workspace"), id: url.searchParams.get("id"), method, input, retry });
  assert.equal(url.pathname, "/api/data/processing");
  assert.equal(url.searchParams.get("workspace"), workspace);
  if (method === "POST") {
    if (retry) {
      assert.equal(url.searchParams.get("id"), run.id);
      assert.equal(options.body, undefined);
      previousRun = run;
      run = { id: "run-002", name: previousRun.name, status: "queued", createdAt: now, updatedAt: now, revision: 0, fields: [], notices: [] };
      return { run };
    }
    assert.equal(input.name, "办公楼报告.md");
    assert.equal(Buffer.from(input.data, "base64").toString("utf8"), report);
    run = { id: "run-001", name: input.name, status: "queued", createdAt: now, updatedAt: now, revision: 0, fields: [], notices: [] };
    return { run };
  }
  if (method === "DELETE") {
    assert.equal(url.searchParams.get("id"), run.id);
    assert.equal(options.body, undefined);
    if (deleteError) throw deleteError;
    const id = run.id;
    run = undefined;
    return { deleted: true, id };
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
    if (workspace !== firstWorkspace) assert.fail("Cannot display the other workspace's run");
    if (previousRun && url.searchParams.get("id") === previousRun.id) return { run: previousRun };
    assert.equal(url.searchParams.get("id"), run.id);
    if (url.searchParams.get("samples") === "1") {
      assert.equal(method, "GET");
      assert.equal(options.body, undefined);
      sampleRequests.push({ workspace, id: run.id, revision: run.revision });
      const empty = { examined: 0, matched: 0, corrected: 0, rejected: 0, firstPassRate: null };
      const accepted = run.revision >= 3 ? { examined: 2, matched: 1, corrected: 0, rejected: 1, firstPassRate: 0.5 } : empty;
      const review = run.revision >= 2 ? { examined: run.revision - 1, matched: 0, corrected: 1,
        rejected: run.revision - 2, firstPassRate: 0 } : empty;
      return { reportId: run.id, revision: run.revision, diagnostics: { accepted, review } };
    }
    if (run.status === "failed") return { run };
    return { run: run = { ...run, status: "completed", revision: run.revision || 1, parser: "markdown", sectionCount: 1, fields: [...fields] } };
  }
  if (oldWorkspaceRequest && workspace === firstWorkspace) return oldWorkspaceRequest;
  return { runs: workspace === firstWorkspace ? [run, previousRun].filter(Boolean).map(row => ({ ...row, fields: undefined })) : [] };
}

const record = { workspace: firstWorkspace, taskId: "default", title: "任务 A" };
const sent = [], transfers = [], imports = [], imported = [];
const libraryItem = { id: "archive-001", name: "办公楼报告.md", enabled: true };
let sendError, sendPending, importError, importPending, importResult;
const db = createEnergyDatabasePanels({ api, getWorkspace: () => workspace,
  canInteract: current => current.workspace === workspace,
  getTaskTitle: current => current.title,
  async request(current, route, query, body) {
    if (route === "database/processing/import") {
      imports.push({ current, route, query, body });
      if (importError) throw importError;
      return importPending ?? importResult ?? { item: libraryItem, alreadyImported: false };
    }
    transfers.push({ current, route, query, body });
    if (sendError) throw sendError;
    return sendPending ?? { revision: 11, applied: 2, alreadyPresent: 0, skippedExisting: 0, skippedUnverified: 0, skippedConflict: 0 };
  },
  afterProcessingSend: (current, result) => sent.push({ current, result }),
  afterProcessingImport: (current, result, message) => imported.push({ current, result, message }),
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
  for (const [name, mb] of [["审计.PDF", 50], ["审计.markdown", 24]]) {
    const size = mb * 1024 * 1024;
    Object.defineProperty(fileInput, "files", { value: [{ name, size }], configurable: true });
    fileInput.dispatchEvent(new window.Event("change"));
    assert(!byText("开始提取").disabled);
    Object.defineProperty(fileInput, "files", { value: [{ name, size: size + 1 }], configurable: true });
    fileInput.dispatchEvent(new window.Event("change"));
    assert.match(root.querySelector('[role="alert"]').textContent, new RegExp(mb + " MB"));
    assert(byText("开始提取").disabled);
  }

  selectFile(report, "办公楼报告.md");
  assert(!byText("开始提取").disabled);
  byText("开始提取").click();
  await waitFor(() => root.textContent.includes("等待处理"));
  assert(byText("删除").disabled);
  assert(byText("导入").disabled);
  await waitFor(() => root.querySelector('.dp-detail [data-status="completed"]'));
  assert.match(root.textContent, /已定位 1 个片段/);
  assert.match(root.textContent, /已入库（1）/);
  assert.match(root.textContent, /第 2 页 · 解析文本第 7–9 行/);
  assert.equal(root.querySelectorAll("img").length, 0);
  assert.equal(new URL(root.querySelector("a[download]").href).searchParams.get("source"), "1");
  const saveOriginal = root.querySelector(".dp-run-save");
  assert.equal(saveOriginal.download, "办公楼报告.md");
  assert.equal(new URL(saveOriginal.href).searchParams.get("workspace"), firstWorkspace);
  const reviewStats = () => root.querySelector(".dp-review-stats");
  assert.equal(sampleRequests.length, 0);
  reviewStats().open = true;
  reviewStats().dispatchEvent(new window.Event("toggle"));
  await waitFor(() => reviewStats().textContent.includes("暂无人工复核样本"));
  assert(!reviewStats().textContent.includes("原结果通过率 0%"));
  assert.deepEqual(sampleRequests[0], { workspace: firstWorkspace, id: run.id, revision: 1 });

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
  await waitFor(() => reviewStats().textContent.includes("自动入库抽检：原结果通过率 50%"));
  assert.match(reviewStats().textContent, /已复核 2 项，原值通过 1 项，改正 0 项，未采纳 1 项/);
  assert.match(reviewStats().textContent, /待复核字段：原结果通过率 0%。已复核 2 项，原值通过 0 项，改正 1 项，未采纳 1 项/);
  assert.deepEqual(sampleRequests.map(({ revision }) => revision), [1, 2, 3]);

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

  const importButton = () => root.querySelector(".dp-run-import");
  assert.match(importButton().getAttribute("aria-label"), /导入 办公楼报告\.md.*数据检索/);
  importError = Object.assign(new Error("处理结果已更新，请刷新重试。"), { status: 409 });
  importButton().click();
  await waitFor(() => root.querySelector('[role="alert"]').textContent.includes(importError.message));
  assert.equal(imported.length, 0);
  importError = undefined;
  importButton().click();
  await waitFor(() => imported.length === 1);
  assert.deepEqual(imports.at(-1), { current: record, route: "database/processing/import",
    query: { workspace: firstWorkspace, task: "default" }, body: { runId: run.id, revision: run.revision } });
  assert.match(imported[0].message, /已将「办公楼报告\.md」导入当前任务的数据检索/);
  importResult = { item: { ...libraryItem, enabled: false }, alreadyImported: true };
  importButton().click();
  await waitFor(() => imported.length === 2);
  assert.match(imported[1].message, /已在当前任务的数据检索中。启用资料后可供 Agent 检索/);
  importResult = undefined;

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

  let releaseImport;
  importPending = new Promise(resolve => { releaseImport = resolve; });
  importButton().click();
  assert(byText("导入中…").disabled);
  db.close("processing");
  db.show("processing", host, record);
  await open();
  releaseImport({ item: libraryItem, alreadyImported: false });
  await waitFor(() => !importButton().disabled);
  assert.equal(imported.length, 2, "A response for the previous task must not open the current task's data retrieval panel");
  assert.equal(imports.at(-1).query.task, "other");
  importPending = undefined;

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
  workspace = firstWorkspace;
  oldWorkspaceRequest = undefined;
  await open();
  const deletion = root.querySelector(".dp-delete-dialog");
  byText("删除").click();
  assert(deletion.open);
  assert.match(deletion.textContent, /办公楼报告\.md.*上传原件和处理结果.*已发送到调研报告的字段会保留.*已导入数据检索的资料也会保留/);
  byText("取消", deletion).click();
  assert(!deletion.open);
  assert.equal(history.filter(({ method }) => method === "DELETE").length, 0);
  deleteError = Object.assign(new Error("报告正在处理，请等待处理结束后再删除。"), { status: 409 });
  byText("删除").click();
  byText("确认删除", deletion).click();
  await waitFor(() => root.querySelector('[role="alert"]').textContent.includes(deleteError.message));
  assert(!byText("删除").disabled);
  deleteError = undefined;
  const completed = run;
  byText("删除").click();
  byText("确认删除", deletion).click();
  await waitFor(() => root.textContent.includes("处理记录已删除。"));
  assert.match(root.textContent, /暂无处理记录/);
  assert(!root.querySelector('a[download]'));
  assert(send.disabled);

  // A successful legacy extraction can miss fields. Reuse its original file and keep the reviewed run.
  run = completed;
  await open();
  assert(!byText("重新提取").disabled);
  byText("重新提取").click();
  await waitFor(() => root.querySelector('.dp-detail [data-status="completed"]') &&
    new URL(root.querySelector(".dp-detail a[download]").href).searchParams.get("id") === "run-002");
  assert.equal(root.querySelectorAll(".dp-history .dp-run").length, 2);
  assert.equal(previousRun.revision, completed.revision);
  assert.deepEqual(history.findLast(({ method }) => method === "POST"), {
    workspace: firstWorkspace, id: completed.id, method: "POST", input: undefined, retry: true,
  });
  const olderRow = root.querySelector(`[data-run-id="${completed.id}"]`);
  assert.equal(olderRow.querySelector(".dp-run").getAttribute("aria-current"), null);
  byText("导入", olderRow).click();
  await waitFor(() => imported.length === 3);
  assert.deepEqual(imports.at(-1).body, { runId: completed.id, revision: completed.revision });
  assert.equal(new URL(root.querySelector(".dp-detail a[download]").href).searchParams.get("id"), "run-002");
  run = { ...run, status: "failed", error: "测试抽取失败" };
  await open();
  const failedRow = root.querySelector(`[data-run-id="${run.id}"]`);
  assert.match(failedRow.textContent, /处理失败/);
  assert(!byText("导入", failedRow).disabled);
  console.log("Data processing UI passed: upload, retry, polling, review and first-pass statistics, source evidence, survey transfer, history import and task/workspace isolation.");
} finally {
  db.close("processing");
  window.happyDOM.abort();
}
