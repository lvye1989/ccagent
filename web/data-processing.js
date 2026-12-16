import { renderAuditUtilityReferences } from "./audit-utility-references.js";
import { auditFileBytes, auditSizeHint } from "./audit-upload.js";

const endpoint = "/api/data/processing";
const pollInterval = 1500;
const runLabels = { queued: "等待处理", parsing: "解析文档", extracting: "定位与提取", completed: "处理完成", failed: "处理失败" };
const parserLabels = { mineru: "MinerU", "pdf-text": "PDF 文本提取", markdown: "Markdown" };
const isRunning = (status) => ["queued", "parsing", "extracting"].includes(status);
const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const rateFormat = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, onClick, className = "dp-button") {
  const node = element("button", className, label);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function formatDate(value) {
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? dateFormat.format(time) : "";
}

function describeFileSize(size) {
  return size < 1024 * 1024 ? `${Math.max(1, Math.round(size / 1024))} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

async function encodeFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  }
  return btoa(chunks.join(""));
}

function fieldCounts(fields) {
  const totals = { acceptedCount: 0, reviewCount: 0, rejectedCount: 0 };
  for (const row of fields ?? []) {
    const key = `${row.status}Count`;
    if (Object.hasOwn(totals, key)) totals[key]++;
  }
  return totals;
}

function runStatus(status) {
  const badge = element("span", "dp-status", runLabels[status] ?? "等待处理");
  badge.dataset.status = status;
  return badge;
}

function valueLabel({ value, unit }) {
  if (value === null || value === undefined || value === "") return "—";
  return unit ? `${value} ${unit}` : String(value);
}

function confidenceLabel(confidence) {
  return Number.isFinite(confidence) ? `${Math.round(confidence * 100)}%` : "—";
}

function evidenceLabel(evidence) {
  if (!evidence) return "待补来源证据";
  const location = [];
  if (evidence.section) location.push(evidence.section);
  if (evidence.page) location.push(`第 ${evidence.page} 页`);
  if (evidence.startLine) {
    const lines = evidence.endLine > evidence.startLine ? `${evidence.startLine}–${evidence.endLine}` : evidence.startLine;
    location.push(`解析文本第 ${lines} 行`);
  }
  return location.join(" · ") || "来源摘录";
}

function evidenceView(evidence) {
  if (!evidence?.quote) return element("span", "dp-muted", evidenceLabel(evidence));
  const details = element("details", "dp-evidence");
  details.append(element("summary", "", evidenceLabel(evidence)), element("blockquote", "", evidence.quote));
  return details;
}

function reasonsView(reasons) {
  const items = element("ul", "dp-reasons");
  for (const reason of reasons ?? []) items.append(element("li", "", reason));
  return items;
}

function resultTable(fields) {
  const wrapper = element("div", "dp-table-wrap");
  const table = element("table", "dp-table"), head = element("thead"), header = element("tr");
  for (const title of ["字段", "提取值", "置信度", "来源证据"]) {
    const cell = element("th", "", title);
    cell.scope = "col";
    header.append(cell);
  }
  head.append(header);
  const body = element("tbody");
  for (const field of fields) {
    const row = element("tr");
    const title = element("th", "", field.label);
    title.scope = "row";
    const proof = element("td");
    proof.append(evidenceView(field.evidence));
    row.append(title, element("td", "dp-value", valueLabel(field)), element("td", "dp-confidence", confidenceLabel(field.confidence)), proof);
    body.append(row);
  }
  table.append(head, body);
  wrapper.append(table);
  return wrapper;
}

export function createDataProcessingUI({ root, api, getWorkspace, getRecord, getTaskTitle, canSend, sendToSurvey, onSurveySent,
  importToLibrary, onLibraryImported, launchAudit }) {
  const state = { workspace: "", epoch: 0, visible: false, runs: [], run: null, runId: "", file: null,
    mutation: "", importingRunId: "", listRequest: 0, runRequest: 0, listPending: false, poll: null };

  const title = element("header", "dp-heading");
  title.append(element("h1", "", "数据处理"), element("p", "dp-muted", "按调研报告所需字段，从能源审计报告等资料中提取数据并核对来源。"));
  const upload = element("section", "dp-panel dp-upload");
  const uploadTitle = element("h2", "", "导入办公楼资料");
  upload.append(uploadTitle);
  const fileInput = element("input");
  fileInput.type = "file";
  fileInput.accept = ".pdf,.md,.markdown,application/pdf,text/markdown";
  fileInput.hidden = true;
  fileInput.addEventListener("change", () => {
    if (fileInput.files?.[0]) selectFile(fileInput.files[0]);
    fileInput.value = "";
  });
  const picker = element("div", "dp-file-picker"), fileInfo = element("div", "dp-file-info");
  const filename = element("strong", "", "拖放 PDF 或 Markdown 文件");
  const fileSupport = element("small", "dp-muted", auditSizeHint);
  const chooseFile = button("选择文件", () => fileInput.click());
  fileInfo.append(filename, fileSupport);
  picker.append(fileInfo, chooseFile);
  picker.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (!state.mutation) picker.classList.add("dragging");
  });
  picker.addEventListener("dragleave", () => picker.classList.remove("dragging"));
  picker.addEventListener("drop", (event) => {
    event.preventDefault();
    picker.classList.remove("dragging");
    if (event.dataTransfer?.files?.[0]) selectFile(event.dataTransfer.files[0]);
  });
  const uploadControls = element("div", "dp-upload-controls");
  const start = button("开始提取", () => void startRun(), "dp-button dp-primary");
  const consent = element("p", "dp-muted", "当前配置的主模型会读取与调研字段相关的报告片段。提取记录保存在当前工作区。");
  consent.id = "data-processing-consent";
  start.setAttribute("aria-describedby", consent.id);
  const study = button("审计报告比选", () => launchAudit?.(getRecord(), state.file));
  uploadControls.append(consent, start);
  if (launchAudit) uploadControls.append(study);
  upload.append(fileInput, picker, uploadControls);

  const notice = element("p", "dp-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  const layout = element("div", "dp-layout");
  const history = element("section", "dp-panel dp-history");
  const historyHeader = element("div", "dp-section-head");
  const refresh = button("刷新", () => void refreshRuns(true), "dp-button dp-small");
  historyHeader.append(element("h2", "", "处理记录"), refresh);
  const historyList = element("ul", "dp-runs");
  history.append(historyHeader, historyList);
  const detail = element("section", "dp-panel dp-detail");
  detail.setAttribute("aria-label", "处理结果");
  layout.append(history, detail);
  const transfer = element("footer", "dp-panel dp-transfer");
  const transferInfo = element("div");
  const transferHint = element("p", "dp-muted");
  transferHint.id = "data-processing-survey-hint";
  const transferNotice = element("p", "dp-notice error");
  transferNotice.setAttribute("role", "alert");
  transferNotice.hidden = true;
  transferInfo.append(transferHint, transferNotice);
  const send = button("发送至调研报告", () => void sendRun(), "dp-button dp-primary");
  send.setAttribute("aria-describedby", transferHint.id);
  transfer.append(transferInfo, send);
  const deleteDialog = element("dialog", "dp-delete-dialog");
  const deleteTitle = element("h2", "", "删除处理记录");
  deleteTitle.id = "dp-delete-title";
  const deleteMessage = element("p", "");
  deleteMessage.id = "dp-delete-message";
  deleteDialog.setAttribute("aria-labelledby", deleteTitle.id);
  deleteDialog.setAttribute("aria-describedby", deleteMessage.id);
  const deleteActions = element("div", "dp-delete-actions");
  const cancelDelete = button("取消", () => deleteDialog.close(), "dp-button dp-small");
  cancelDelete.autofocus = true;
  let pendingDeleteId;
  const confirmDelete = button("确认删除", () => {
    const id = pendingDeleteId;
    deleteDialog.close();
    if (id) void deleteRun(id);
  }, "dp-button dp-small dp-danger");
  deleteActions.append(cancelDelete, confirmDelete);
  deleteDialog.append(deleteTitle, deleteMessage, deleteActions);
  root.replaceChildren(title, upload, notice, layout, transfer, deleteDialog);

  function url(id, source = false) {
    const query = new URLSearchParams({ workspace: state.workspace });
    if (id) query.set("id", id);
    if (source) query.set("source", "1");
    return `${endpoint}?${query}`;
  }

  function originalLink(run, className, label) {
    const link = element("a", className, label);
    link.href = url(run.id, true);
    link.download = run.name;
    return link;
  }

  function sameWorkspace(epoch) { return state.epoch === epoch && state.workspace === getWorkspace(); }

  function showNotice(text, error = false, scope = "") {
    notice.textContent = text;
    notice.hidden = !text;
    notice.dataset.scope = scope;
    notice.classList.toggle("error", error);
    notice.setAttribute("role", error ? "alert" : "status");
  }

  function updateControls() {
    const record = getRecord();
    uploadTitle.textContent = record?.buildingType && record.buildingType !== "office" ? "导入项目资料" : "导入办公楼资料";
    chooseFile.disabled = !state.workspace || !!state.mutation;
    study.disabled = chooseFile.disabled || !record || (state.file && !/\.pdf$/iu.test(state.file.name));
    study.title = state.file ? "从当前 PDF 提取、诊断并生成比选草案" : "选择工作区 PDF 进行本地分析";
    start.disabled = !state.workspace || !state.file || !!state.mutation;
    start.textContent = state.mutation === "start" ? "正在提交…" : "开始提取";
    refresh.disabled = !state.workspace || state.listPending || !!state.mutation;
    for (const control of historyList.querySelectorAll("button")) {
      control.disabled = !!state.mutation || control.dataset.dpDelete === "busy";
      if (control.dataset.dpImport) {
        control.disabled ||= control.dataset.dpImport === "blocked" || !importToLibrary || !canSend(record);
        control.textContent = control.closest(".dp-run-row").dataset.runId === state.importingRunId ? "导入中…" : "导入";
      }
    }
    confirmDelete.disabled = !!state.mutation;
    const retry = detail.querySelector("[data-dp-retry]");
    if (retry) retry.disabled = !!state.mutation;
    for (const control of detail.querySelectorAll("[data-dp-review]")) {
      control.disabled = !!state.mutation || control.dataset.dpReview === "blocked";
    }
    const confirmed = state.run?.status === "completed" ? fieldCounts(state.run.fields).acceptedCount : 0;
    const task = record && getTaskTitle?.(record);
    send.disabled = !confirmed || !!state.mutation || !canSend(record);
    send.textContent = state.mutation === "send" ? "正在发送…" : "发送至调研报告";
    transferHint.textContent = confirmed
      ? `已确认 ${confirmed} 项。发送至${task ? `「${task}」` : "当前任务"}的调研报告，只补填空白字段。`
      : "处理完成并确认字段后，即可补填当前任务的调研报告。";
  }

  function showTransferError(message = "") {
    transferNotice.textContent = message;
    transferNotice.hidden = !message;
  }

  function selectFile(file) {
    if (!state.workspace || state.mutation) return;
    if (!/\.(pdf|md|markdown)$/iu.test(file.name) || !file.size || file.size > auditFileBytes(file.name)) {
      resetFile();
      showNotice("请选择非空的 PDF 或 Markdown 文件。" + auditSizeHint + "。", true);
      updateControls();
      return;
    }
    state.file = file;
    filename.textContent = file.name;
    fileSupport.textContent = describeFileSize(file.size);
    showNotice("");
    updateControls();
  }

  function resetFile() {
    state.file = null;
    fileInput.value = "";
    filename.textContent = "拖放 PDF 或 Markdown 文件";
    fileSupport.textContent = auditSizeHint;
  }

  function renderHistory() {
    const active = document.activeElement;
    const focusedRow = historyList.contains(active) ? active.closest(".dp-run-row") : null;
    const focusedId = focusedRow?.dataset.runId;
    const focusedImport = active?.hasAttribute("data-dp-import");
    const focusedDelete = active?.hasAttribute("data-dp-delete");
    const focusedSave = active?.hasAttribute("data-dp-save");
    historyList.replaceChildren();
    if (!state.runs.length) {
      historyList.append(element("li", "dp-muted dp-history-empty", state.listPending ? "正在读取…" : "暂无处理记录"));
      return;
    }
    for (const run of state.runs) {
      const entry = element("li", "dp-run-row");
      entry.dataset.runId = run.id;
      const pick = button("", () => void selectRun(run.id), "dp-run");
      pick.disabled = !!state.mutation;
      if (run.id === state.runId) {
        entry.classList.add("dp-run-selected");
        pick.setAttribute("aria-current", "true");
      }
      const busy = isRunning(run.status);
      const remove = button("删除", () => confirmRunDeletion(run), "dp-run-delete");
      remove.dataset.dpDelete = busy ? "busy" : "ready";
      remove.disabled = busy || !!state.mutation;
      remove.title = busy ? "处理结束后可删除" : "删除处理记录";
      remove.setAttribute("aria-label", `删除 ${run.name}（${formatDate(run.createdAt)}）`);
      const add = button("导入", () => void importRun(run), "dp-run-import");
      add.dataset.dpImport = busy ? "blocked" : "ready";
      add.title = busy ? "处理结束后可导入数据检索" : "导入当前任务的数据检索";
      add.setAttribute("aria-label", `导入 ${run.name}（${formatDate(run.createdAt)}）到数据检索`);
      const save = originalLink(run, "dp-run-save", "保存");
      save.dataset.dpSave = "";
      save.setAttribute("aria-label", `保存原件 ${run.name}（${formatDate(run.createdAt)}）`);
      const line = element("span", "dp-run-meta");
      line.append(runStatus(run.status), element("span", "dp-muted", formatDate(run.createdAt)));
      pick.append(element("strong", "", run.name), line);
      const actions = element("div", "dp-run-actions");
      actions.append(add, save, remove);
      entry.append(pick, actions);
      historyList.append(entry);
      if (run.id === focusedId) (focusedImport ? add : focusedDelete ? remove : focusedSave ? save : pick).focus({ preventScroll: true });
    }
    updateControls();
  }

  function rememberRun(run) {
    const { fields, ...summary } = run;
    const item = { ...summary, ...fieldCounts(fields) };
    const index = state.runs.findIndex(({ id }) => id === run.id);
    if (index < 0) state.runs.unshift(item);
    else state.runs[index] = item;
  }

  function showDetailMessage(title, message) {
    detail.replaceChildren(element("h2", "", title), element("p", "dp-muted dp-empty-detail", message));
  }

  function renderDetail() {
    const run = state.run;
    if (!run) {
      showDetailMessage("处理结果", state.runId ? "正在读取处理结果…" : "上传文件后，可在此查看提取结果和复核项。");
      updateControls();
      return;
    }
    const reopenStats = detail.querySelector(".dp-review-stats[open]")?.dataset.runId === run.id;
    const head = element("header", "dp-section-head dp-detail-head"), heading = element("div");
    const runTitle = element("h2", "", run.name);
    runTitle.tabIndex = -1;
    const tags = element("div", "dp-run-meta");
    tags.append(runStatus(run.status));
    if (run.parser) tags.append(element("span", "dp-muted", parserLabels[run.parser] ?? run.parser));
    if (run.sectionCount !== undefined) tags.append(element("span", "dp-muted", `已定位 ${run.sectionCount} 个片段`));
    heading.append(runTitle, tags);
    const actions = element("div", "dp-detail-actions");
    actions.append(originalLink(run, "dp-button dp-small", "保存原件"));
    const legacyLimit = note => note.includes("摘录限额");
    if (run.status === "failed" || run.status === "completed") {
      const retry = button("重新提取", () => void startRun(run.id), "dp-button dp-small");
      retry.dataset.dpRetry = "1";
      actions.append(retry);
    }
    head.append(heading, actions);
    detail.replaceChildren(head);

    if (run.error) {
      const error = element("p", "dp-notice error", run.error);
      error.setAttribute("role", "alert");
      detail.append(error);
    }
    if (run.billingEvidence?.references?.length) {
      detail.append(renderAuditUtilityReferences(run.billingEvidence.references));
    }
    if (run.notices?.length) {
      const notes = element("div", "dp-run-notes");
      for (const note of run.notices) notes.append(element("p", "", legacyLimit(note) ? "此记录仅处理了部分相关片段。可用原件重新提取全部相关片段。" : note));
      detail.append(notes);
    }
    if (isRunning(run.status)) {
      const label = run.progress
        ? `已处理 ${run.progress.processed} / ${run.progress.total} 批`
        : "正在后台处理，可随时返回查看。";
      const progress = element("p", "dp-muted dp-empty-detail", label);
      progress.setAttribute("role", "status");
      detail.append(progress);
    } else if (run.progress?.failed) {
      detail.append(element("p", "dp-notice", `${run.progress.failed} / ${run.progress.total} 批未完整提取，可重新处理原件。`));
    }
    if (run.status !== "completed") {
      updateControls();
      return;
    }
    const fields = run.fields ?? [];
    const queue = fields.filter(({ status }) => status === "review");
    const accepted = fields.filter(({ status }) => status === "accepted");
    const rejected = fields.filter(({ status }) => status === "rejected");
    if (!fields.length) detail.append(element("p", "dp-muted dp-empty-detail", "本次处理未找到可核验的调研字段。"));
    if (queue.length) {
      const section = detailSection("待复核", queue.length);
      for (const row of queue) section.append(reviewCard(run, row));
      detail.append(section);
    }
    if (accepted.length) {
      const section = detailSection("已入库", accepted.length);
      section.append(resultTable(accepted));
      const eligible = accepted.filter(row => !row.reviewedAt && row.reviewable && row.evidence?.quote);
      if (eligible.length) {
        const sample = element("details", "dp-result-group");
        sample.append(element("summary", "", "抽检自动入库字段"));
        sample.addEventListener("toggle", () => {
          if (!sample.open || sample.childElementCount > 1) return;
          for (const row of eligible) sample.append(reviewCard(run, row, true));
          updateControls();
        });
        section.append(sample);
      }
      detail.append(section);
    }
    if (rejected.length) {
      const section = detailSection("未采纳", rejected.length);
      section.append(resultTable(rejected));
      detail.append(section);
    }
    showReviewStats(run, reopenStats);
    updateControls();
  }

  function showReviewStats(run, reopen) {
    const group = element("details", "dp-result-group dp-review-stats");
    group.dataset.runId = run.id;
    const content = element("div");
    const status = element("p", "dp-muted");
    status.setAttribute("role", "status");
    group.append(element("summary", "", "查看抽检与复核统计"), status, content);
    detail.append(group);
    const epoch = state.epoch;
    let loading = false, loaded = false;
    const current = () => state.visible && sameWorkspace(epoch) && state.runId === run.id
      && state.run?.revision === run.revision && detail.contains(group);

    async function load() {
      if (loading || loaded || !group.open || !current()) return;
      loading = true;
      status.textContent = "正在读取人工复核记录…";
      try {
        const result = await api(url(run.id) + "&samples=1");
        if (!current()) return;
        if (result.reportId !== run.id || result.revision !== run.revision) {
          status.textContent = "复核结果已有更新，请刷新处理记录。";
          return;
        }
        const counts = [["自动入库抽检", result.diagnostics.accepted], ["待复核字段", result.diagnostics.review]];
        const list = element("ul", "dp-run-notes");
        for (const [label, row] of counts) {
          const rate = Number.isFinite(row.firstPassRate) ? `原结果通过率 ${rateFormat.format(row.firstPassRate)}` : "暂无人工复核样本";
          list.append(element("li", "", `${label}：${rate}。已复核 ${row.examined} 项，原值通过 ${row.matched} 项，改正 ${row.corrected} 项，未采纳 ${row.rejected} 项。`));
        }
        status.textContent = "通过率以已人工复核的样本为分母。";
        content.replaceChildren(list);
        loaded = true;
      } catch (error) {
        if (current()) status.textContent = error.message || "暂时无法读取复核统计。";
      } finally { loading = false; }
    }

    group.addEventListener("toggle", () => void load());
    if (reopen) {
      group.open = true;
      void load();
    }
  }

  function detailSection(label, count) {
    const section = element("section", "dp-result-group");
    section.append(element("h3", "", `${label}（${count}）`));
    return section;
  }

  function reviewCard(run, row, verifyAccepted = false) {
    const card = element("article", "dp-review");
    const header = element("div", "dp-section-head");
    header.append(element("h4", "", row.label));
    if (row.reasons?.length) card.append(header, reasonsView(row.reasons));
    else card.append(header);

    const candidates = row.candidates ?? [];
    const choices = candidates.length ? candidates : [row];
    let selected = choices.length === 1 ? choices[0] : null;
    const list = element("fieldset", "dp-candidates");
    list.append(element("legend", "sr-only", `${row.label}候选值`));
    for (const candidate of choices) {
      const option = element("div", "dp-candidate");
      const label = element("label", "dp-candidate-value");
      if (choices.length > 1) {
        const input = element("input");
        input.type = "radio";
        input.name = `data-candidate-${row.id}`;
        input.dataset.dpReview = "enabled";
        input.addEventListener("change", () => {
          selected = candidate;
          configureApproval();
          updateControls();
        });
        label.append(input);
      }
      label.append(element("strong", "", valueLabel(candidate)), element("span", "dp-muted", `置信度 ${confidenceLabel(candidate.confidence)}`));
      option.append(label, evidenceView(candidate.evidence));
      if (candidate !== row && candidate.reasons?.length) option.append(reasonsView(candidate.reasons));
      list.append(option);
    }
    const actions = element("div", "dp-review-actions");
    const approval = button(verifyAccepted ? "抽检通过" : "确认入库",
      () => void review(run, row, "approve", candidates.length ? selected?.id : undefined, verifyAccepted), "dp-button dp-small dp-primary");
    const reject = button(verifyAccepted ? "抽检不采纳" : "不采纳",
      () => void review(run, row, "reject", undefined, verifyAccepted), "dp-button dp-small");
    reject.dataset.dpReview = "enabled";
    function configureApproval() {
      approval.dataset.dpReview = selected?.reviewable && selected.evidence?.quote
        && selected.value !== null && selected.value !== undefined && selected.value !== "" ? "enabled" : "blocked";
    }
    configureApproval();
    actions.append(reject, approval);
    card.append(list, actions);
    return card;
  }

  function schedulePoll() {
    clearTimeout(state.poll);
    if (!state.visible || !state.runId || state.mutation || !isRunning(state.run?.status)) return;
    state.poll = setTimeout(() => void fetchRun(state.runId, true), pollInterval);
  }

  function applyRun(run) {
    const previous = state.run;
    state.run = run;
    rememberRun(run);
    if (previous?.id !== run.id || previous.updatedAt !== run.updatedAt || previous.status !== run.status || previous.revision !== run.revision) {
      renderHistory();
      renderDetail();
    }
    schedulePoll();
  }

  async function fetchRun(id, polling = false) {
    const epoch = state.epoch, request = ++state.runRequest;
    clearTimeout(state.poll);
    try {
      const { run } = await api(url(id));
      if (sameWorkspace(epoch) && request === state.runRequest && state.runId === id) {
        if (notice.dataset.scope === "result") showNotice("");
        applyRun(run);
      }
    } catch (error) {
      if (!sameWorkspace(epoch) || request !== state.runRequest || state.runId !== id) return;
      showNotice(error.message || "暂时无法读取处理结果。", true, "result");
      if (!state.run) showDetailMessage("处理结果", "暂时无法读取。请重新选择处理记录，或刷新后重试。");
      if (polling) schedulePoll();
    }
  }

  async function selectRun(id) {
    if (state.mutation) return;
    if (state.runId !== id) {
      state.runId = id;
      state.run = null;
      renderHistory();
      renderDetail();
    }
    showNotice("");
    showTransferError();
    await fetchRun(id);
  }

  async function refreshRuns(manual = false, sourceId) {
    if (!state.workspace) return;
    const epoch = state.epoch, request = ++state.listRequest;
    state.listPending = true;
    historyList.setAttribute("aria-busy", "true");
    if (manual) showNotice("");
    if (!state.runs.length) renderHistory();
    updateControls();
    try {
      const { runs } = await api(url());
      if (!sameWorkspace(epoch) || request !== state.listRequest) return;
      state.listPending = false;
      state.runs = runs;
      if (state.runId && !runs.some(({ id }) => id === state.runId)) {
        if (state.mutation && state.run) rememberRun(state.run);
        else {
          state.runId = "";
          state.run = null;
          showTransferError();
          renderDetail();
        }
      }
      renderHistory();
      if (state.mutation || !state.runs.length) return;
      if (sourceId && runs.some(({ id }) => id === sourceId)) await selectRun(sourceId);
      else if (state.runId) await fetchRun(state.runId);
      else await selectRun(state.runs[0].id);
    } catch (error) {
      if (sameWorkspace(epoch) && request === state.listRequest) showNotice(error.message || "暂时无法读取处理记录。", true);
    } finally {
      if (sameWorkspace(epoch) && request === state.listRequest) {
        state.listPending = false;
        historyList.removeAttribute("aria-busy");
        if (!state.runs.length) renderHistory();
        updateControls();
      }
    }
  }

  function confirmRunDeletion(run) {
    if (!state.visible || state.mutation || isRunning(run.status)) return;
    pendingDeleteId = run.id;
    const date = formatDate(run.createdAt);
    deleteMessage.textContent = `将永久删除「${run.name}」${date ? `（${date}）` : ""}的上传原件和处理结果。已发送到调研报告的字段会保留。已导入数据检索的资料也会保留。`;
    deleteDialog.showModal();
    cancelDelete.focus();
  }

  function stopHistoryRequests() {
    ++state.runRequest;
    ++state.listRequest;
    state.listPending = false;
    historyList.removeAttribute("aria-busy");
    clearTimeout(state.poll);
  }

  async function deleteRun(id) {
    const index = state.runs.findIndex(run => run.id === id);
    if (!state.visible || state.mutation || index < 0 || isRunning(state.runs[index].status)) return;
    const epoch = state.epoch;
    let deleted = false;
    let nextId = "";
    state.mutation = "delete";
    stopHistoryRequests();
    showNotice("");
    updateControls();
    try {
      await api(url(id), { method: "DELETE" });
      if (!sameWorkspace(epoch)) return;
      state.runs = state.runs.filter(run => run.id !== id);
      if (state.runId === id) {
        nextId = (state.runs[index] ?? state.runs.at(-1))?.id ?? "";
        state.runId = nextId;
        state.run = null;
        showTransferError();
        renderDetail();
      }
      renderHistory();
      showNotice("处理记录已删除。");
      deleted = true;
    } catch (error) {
      if (sameWorkspace(epoch)) showNotice(error.message || "删除失败，请重试。", true);
    } finally {
      if (sameWorkspace(epoch)) {
        state.mutation = "";
        updateControls();
        schedulePoll();
      }
    }
    if (!deleted || !sameWorkspace(epoch) || !state.visible) return;
    const selected = historyList.querySelector('.dp-run[aria-current="true"]');
    (selected ?? refresh).focus({ preventScroll: true });
    if (nextId) await fetchRun(nextId);
  }

  async function startRun(retryId) {
    if ((!retryId && !state.file) || state.mutation || !state.workspace) return;
    const epoch = state.epoch, file = state.file;
    state.mutation = retryId ? "retry" : "start";
    stopHistoryRequests();
    showNotice("");
    showTransferError();
    updateControls();
    try {
      const route = retryId ? url(retryId) + "&retry=1" : url();
      const data = retryId ? undefined : await encodeFile(file);
      if (!sameWorkspace(epoch)) return;
      const body = retryId ? undefined : JSON.stringify({ name: file.name, data });
      const { run } = await api(route, { method: "POST", body });
      if (!sameWorkspace(epoch)) return;
      state.runId = run.id;
      applyRun(run);
      if (!retryId) resetFile();
    } catch (error) {
      if (sameWorkspace(epoch)) showNotice(error.message || "提交失败，请重试。", true);
    } finally {
      if (sameWorkspace(epoch)) {
        state.mutation = "";
        updateControls();
        schedulePoll();
      }
    }
  }

  async function review(run, row, decision, candidateId, verifyAccepted) {
    if (state.mutation || state.run?.revision !== run.revision || state.runId !== run.id) return;
    const epoch = state.epoch;
    state.mutation = "review";
    updateControls();
    showNotice("");
    showTransferError();
    try {
      const result = await api(url(run.id), { method: "PUT", body: JSON.stringify({ revision: run.revision, fieldId: row.fieldId,
        decision, candidateId, ...(verifyAccepted && { verifyAccepted }) }) });
      if (!sameWorkspace(epoch)) return;
      applyRun(result.run);
      showNotice(decision === "approve" ? "复核通过，字段已入库。" : "已记录未采纳结果。");
      detail.querySelector("h2")?.focus({ preventScroll: true });
    } catch (error) {
      if (!sameWorkspace(epoch)) return;
      if (error.status === 409) await fetchRun(run.id);
      if (sameWorkspace(epoch)) showNotice(error.message || "保存复核结论失败，请重试。", true);
    } finally {
      if (sameWorkspace(epoch)) {
        state.mutation = "";
        updateControls();
      }
    }
  }

  async function sendRun() {
    const record = getRecord(), run = state.run, epoch = state.epoch;
    if (send.disabled || !canSend(record) || run?.status !== "completed") return;
    const current = () => sameWorkspace(epoch) && state.visible && state.runId === run.id && getRecord() === record;
    state.mutation = "send";
    showTransferError();
    updateControls();
    try {
      const result = await sendToSurvey(record, run);
      if (current()) await onSurveySent(record, result);
    } catch (error) {
      if (!current()) return;
      if (error.status === 409) await fetchRun(run.id);
      if (current()) showTransferError(error.message || "暂时无法发送至调研报告，请重试。");
    } finally {
      if (sameWorkspace(epoch)) {
        state.mutation = "";
        updateControls();
      }
    }
  }

  async function importRun(run) {
    const record = getRecord(), epoch = state.epoch;
    if (!state.visible || state.mutation || !importToLibrary || !canSend(record) || isRunning(run.status)) return;
    const current = () => sameWorkspace(epoch) && state.visible && getRecord() === record;
    state.mutation = "import";
    state.importingRunId = run.id;
    stopHistoryRequests();
    showNotice("");
    updateControls();
    try {
      const result = await importToLibrary(record, run);
      if (!current()) return;
      const name = result.item?.name || run.name;
      const receipt = result.alreadyImported ? `「${name}」已在当前任务的数据检索中。` : `已将「${name}」导入当前任务的数据检索。`;
      const message = result.item?.enabled === false ? `${receipt}启用资料后可供 Agent 检索。` : receipt;
      showNotice(message);
      await onLibraryImported?.(record, result, message);
    } catch (error) {
      if (!current()) return;
      if (error.status === 409) {
        await refreshRuns();
        if (current() && state.runId === run.id) await fetchRun(run.id);
      }
      if (current()) showNotice(error.message || "暂时无法导入数据检索，请重试。", true);
    } finally {
      if (sameWorkspace(epoch)) {
        state.mutation = "";
        state.importingRunId = "";
        updateControls();
        schedulePoll();
      }
    }
  }

  function workspaceChanged(workspace) {
    if (state.workspace === workspace) return false;
    if (deleteDialog.open) deleteDialog.close();
    clearTimeout(state.poll);
    Object.assign(state, { workspace, epoch: state.epoch + 1, runs: [], run: null, runId: "", mutation: "", importingRunId: "", listPending: false });
    resetFile();
    showNotice("");
    showTransferError();
    historyList.removeAttribute("aria-busy");
    renderHistory();
    renderDetail();
    updateControls();
    return true;
  }

  async function open(sourceId) {
    state.visible = true;
    workspaceChanged(getWorkspace());
    if (!state.workspace) showNotice("请先打开工作文件夹。", true);
    else await refreshRuns(false, sourceId);
  }

  function close() {
    state.visible = false;
    if (deleteDialog.open) deleteDialog.close();
    clearTimeout(state.poll);
    showTransferError();
  }

  renderHistory();
  renderDetail();
  updateControls();
  return { open, close, workspaceChanged, updateControls };
}
