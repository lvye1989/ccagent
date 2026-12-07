import { bindSplitPane } from "./split-pane.js";
import { emptyEnergyOutline, energyHeadingText, energyHeadingTitle, energyImageCaptions, energyOutlineEntries } from "./energy-outline.js";
import { createEnergyFinanceUI } from "./energy-finance.js";

const TYPES = [
  { id: "office", label: "办公楼合同能源管理", icon: "office" },
  { id: "hospital", label: "医院合同能源管理", icon: "hospital" },
  { id: "school", label: "学校合同能源管理", icon: "school" },
  { id: "factory", label: "工业厂房合同能源管理", icon: "factory" },
];
const ICONS = {
  office: '<path d="M3 21h18M6 21V4h12v17M9 8h1m4 0h1m-6 4h1m4 0h1m-6 4h1m4 0h1m-4 5v-2h2v2"/>',
  hospital: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M12 8v7m-3.5-3.5h7M9 21v-3h6v3"/>',
  school: '<path d="m2 9 10-5 10 5-10 5-10-5zm5 3v5c2 2 8 2 10 0v-5m5-3v6"/>',
  factory: '<path d="M3 21V9l6 4V8l6 4V4h4l2 17H3zm4-4h1m4 0h1m4 0h1"/>',
  bolt: '<path d="m13 2-8 12h6l-1 8 9-12h-6z"/>',
  back: '<path d="m14 6-6 6 6 6"/>',
  forward: '<path d="m9 6 6 6-6 6"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16m3-11h1m-1 3h1"/>',
  upload: '<path d="M8 12.5 14.5 6a3 3 0 0 1 4.2 4.2l-8 8a4.5 4.5 0 0 1-6.4-6.4l8-8"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
};
const DRAFT_TITLE = "办公楼合同能源管理";
const ATTACHMENT_LIMIT = 16 * 1024 * 1024;
const IMAGE_LIMIT = 8 * 1024 * 1024;
const ATTACHMENT_TYPES = ".doc,.docx,.pdf,.md,.txt,.csv,.xlsx,.json,.mp3,.wav,.m4a,.mp4,.ogg,.webm,.flac,.jpg,.jpeg,.png";
const FORMATTED_NUMBER = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  node.setAttribute("viewBox", "0 0 24 24");
  node.setAttribute("aria-hidden", "true");
  node.innerHTML = ICONS[name];
  return node;
}

function button(text, className, action, iconName) {
  const node = element("button", className, text);
  node.type = "button";
  if (iconName) node.prepend(icon(iconName));
  if (action) node.addEventListener("click", action);
  return node;
}

function linkURL(path, workspace, values = {}) {
  const query = new URLSearchParams(values);
  if (workspace) query.set("workspace", workspace);
  return `/api/energy/${path}?${query}`;
}

async function uploadFiles(files, images) {
  let total = 0;
  const result = [];
  if (files.length > 10) throw new Error("每次最多上传 10 个文件。");
  for (const file of files) {
    if (!file.size || (total += file.size) > ATTACHMENT_LIMIT) throw new Error("本次上传文件的总大小须在 16 MB 以内。");
    if (images && (file.size > IMAGE_LIMIT || !/\.(png|jpe?g)$/i.test(file.name))) throw new Error("请选择不超过 8 MB 的 PNG 或 JPEG 图片。");
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let start = 0; start < bytes.length; start += 8192) binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
    result.push({ name: file.name, mimeType: file.type, data: btoa(binary) });
  }
  return result;
}

function displayTable(columns, rows) {
  const wrap = element("div", "energy-table-scroll");
  const table = element("table", "energy-table");
  const head = table.createTHead().insertRow();
  columns.forEach(label => { const cell = element("th", "", label); cell.scope = "col"; head.append(cell); });
  const body = table.createTBody();
  rows.forEach(values => { const row = body.insertRow(); columns.forEach((_, index) => row.insertCell().textContent = values[index] ?? ""); });
  wrap.append(table);
  return wrap;
}

function renderChart(exhibit) {
  const { columns, rows } = exhibit;
  const plot = element("div", "energy-chart");
  const numbers = rows.map(row => row.slice(1).map(value => {
    const raw = String(value).trim().replace(/[,，]/g, "");
    return /^[+-]?(?:\d+\.?\d*|\.\d+)%?$/.test(raw) ? Number(raw.replace(/%$/, "")) : null;
  }));
  const series = columns.slice(1).map((name, index) => ({ name, index })).filter(({ index }) => numbers.some(row => row[index] != null)).slice(0, 4);
  if (!series.length) return displayTable(columns, rows);
  const points = numbers.flatMap(row => series.map(({ index }) => row[index]).filter(value => value != null));
  const min = Math.min(0, ...points), max = Math.max(0, ...points), range = max - min || 1;
  const legend = element("ul", "energy-chart-legend");
  series.forEach(({ name }, index) => legend.append(element("li", `energy-series-${index}`, name)));
  plot.append(legend);
  numbers.forEach((row, rowIndex) => {
    const group = element("div", "energy-chart-group");
    group.append(element("div", "energy-chart-label", rows[rowIndex][0]));
    series.forEach(({ name, index }, seriesIndex) => {
      if (row[index] == null) return;
      const entry = element("div", "energy-chart-entry");
      const track = element("div", "energy-chart-track");
      const bar = element("div", `energy-chart-bar energy-series-${seriesIndex}`);
      bar.style.marginInlineStart = `${(Math.min(0, row[index]) - min) * 100 / range}%`;
      bar.style.width = `${Math.abs(row[index]) * 100 / range}%`;
      track.append(bar);
      const value = element("span", "energy-chart-value", rows[rowIndex][index + 1]);
      value.setAttribute("aria-label", `${name} ${rows[rowIndex][index + 1]}`);
      entry.append(track, value);
      group.append(entry);
    });
    plot.append(group);
  });
  const data = element("details", "energy-chart-data");
  data.append(element("summary", "", "查看图表数据"), displayTable(columns, rows));
  plot.append(data);
  return plot;
}

export function createEnergyUI({ root, api, getWorkspace, getModels, getSelectedModel }) {
  const drafts = new Map();
  const category = element("div", "energy-category");
  const picks = element("div", "energy-category-grid");
  category.append(element("h1", "", "彩云间合同能源管理"), element("h2", "", "选择项目类型"), picks);
  for (const type of TYPES) {
    const entry = button("", "energy-type", () => void startOffice());
    const badge = element("span", `energy-type-icon energy-type-${type.id}`);
    badge.append(icon(type.icon));
    entry.append(badge, element("span", "energy-type-label", type.label), icon("forward"));
    entry.disabled = type.id !== "office";
    if (entry.disabled) entry.title = "暂未开放";
    entry.dataset.energyType = type.id;
    picks.append(entry);
  }

  const office = element("div", "energy-workbench hidden");
  const bar = element("header", "energy-bar");
  const heading = element("div", "energy-workspace-heading");
  const back = button("", "energy-icon-button", showCategory, "back");
  back.setAttribute("aria-label", "返回项目类型");
  heading.append(back, element("h1", "", DRAFT_TITLE));
  const openDrawer = button("编辑方案", "energy-button", () => setDrawer(true), "panel");
  openDrawer.setAttribute("aria-controls", "energy-drawer");
  const openFinance = button("投资运营测算", "energy-button", () => setFinance(!financeOpen));
  openFinance.setAttribute("aria-controls", "energy-finance");
  openFinance.setAttribute("aria-pressed", "false");
  const barActions = element("div", "energy-bar-actions");
  barActions.append(openFinance, openDrawer);
  bar.append(heading, barActions);

  const work = element("div", "energy-work");
  const editorResizer = element("div", "column-resizer energy-editor-resizer");
  editorResizer.tabIndex = 0;
  editorResizer.setAttribute("role", "separator");
  editorResizer.setAttribute("aria-label", "调整方案编辑栏宽度");
  editorResizer.setAttribute("aria-controls", "energy-drawer");
  editorResizer.setAttribute("aria-orientation", "vertical");
  const conversation = element("section", "energy-conversation");
  conversation.setAttribute("aria-label", "方案对话");
  const timeline = element("div", "energy-timeline");
  timeline.setAttribute("role", "log");
  timeline.setAttribute("aria-live", "polite");
  const dock = element("div", "energy-dock");
  const status = element("div", "energy-status");
  status.setAttribute("role", "status");
  const composer = element("form", "energy-composer");
  const prompt = element("textarea", "energy-prompt");
  prompt.rows = 2;
  prompt.maxLength = 8000;
  prompt.placeholder = "上传调研资料，或描述需要修改的内容";
  prompt.setAttribute("aria-label", "方案指令");
  const controls = element("div", "energy-compose-actions");
  const attach = button("上传调研资料", "energy-button energy-quiet", () => documents.click(), "upload");
  const models = element("select", "energy-models");
  models.setAttribute("aria-label", "选择方案模型");
  const send = button("", "energy-send", null, "send");
  send.type = "submit";
  send.setAttribute("aria-label", "发送方案指令");
  const documents = element("input");
  documents.type = "file";
  documents.accept = ATTACHMENT_TYPES;
  documents.multiple = true;
  documents.hidden = true;
  documents.id = "energy-survey-input";
  controls.append(attach, models, send);
  composer.append(prompt, controls, documents);
  dock.append(status, composer);
  conversation.append(timeline, dock);

  const drawer = element("aside", "energy-drawer hidden");
  drawer.id = "energy-drawer";
  drawer.setAttribute("aria-label", "方案编辑");
  const editorHeader = element("header", "energy-editor-head");
  const editorTitle = element("h2", "", "方案编辑");
  const editorActions = element("div", "energy-editor-actions");
  const outline = element("select", "energy-outline");
  outline.setAttribute("aria-label", "跳转章节");
  const imageButton = button("插入图片", "energy-button", () => pickImages(selectedPlacement().after), "upload");
  const productButton = button("产品库", "energy-button", () => showProducts(selectedPlacement().after));
  const editorMenu = button("⋯", "energy-icon-button", event => showContext(event.currentTarget, selectedPlacement()));
  editorMenu.setAttribute("aria-label", "方案编辑操作");
  editorMenu.setAttribute("aria-haspopup", "menu");
  const closeDrawer = button("", "energy-icon-button", () => setDrawer(false), "close");
  closeDrawer.setAttribute("aria-label", "关闭方案编辑");
  editorActions.append(outline, imageButton, productButton, editorMenu, closeDrawer);
  editorHeader.append(editorTitle, editorActions);
  const paperScroll = element("div", "energy-paper-scroll");
  const paper = element("article", "energy-paper");
  paper.setAttribute("aria-label", "合同能源管理项目前期方案");
  paper.tabIndex = 0;
  paperScroll.append(paper);
  const editorFooter = element("footer", "energy-editor-footer");
  const saveStatus = element("span", "energy-save-status");
  saveStatus.setAttribute("role", "status");
  const downloads = ["doc", "pdf"].map(format => {
    const anchor = element("a", "energy-button", `下载 ${format.toUpperCase()}`);
    anchor.addEventListener("click", event => { if (!anchor.hasAttribute("href")) event.preventDefault(); });
    return [format, anchor];
  });
  const save = button("确认保存", "energy-button energy-primary", () => void mutate("save", { confirm: true }, "正在保存方案…"));
  editorFooter.append(saveStatus, ...downloads.map(([, anchor]) => anchor), save);
  const imageFile = element("input");
  imageFile.type = "file";
  imageFile.accept = "image/png,image/jpeg";
  imageFile.multiple = true;
  imageFile.hidden = true;
  imageFile.id = "energy-image-input";
  const context = element("div", "energy-context hidden");
  context.setAttribute("role", "menu");
  context.setAttribute("aria-label", "方案编辑操作");
  drawer.append(editorHeader, paperScroll, editorFooter, imageFile, context);
  work.append(conversation, editorResizer, drawer);

  const modal = element("dialog", "energy-modal");
  modal.setAttribute("aria-labelledby", "energy-modal-title");
  const modalHead = element("header", "energy-modal-head");
  const modalTitle = element("h2");
  modalTitle.id = "energy-modal-title";
  const closeModal = button("", "energy-icon-button", () => modal.close(), "close");
  closeModal.setAttribute("aria-label", "关闭对话框");
  modalHead.append(modalTitle, closeModal);
  const modalBody = element("div", "energy-modal-body");
  modal.append(modalHead, modalBody);
  const financeUI = createEnergyFinanceUI({
    onInput(id, value, field) {
      rememberEdit(field);
      if (value.trim()) draft.financeValues[id] = value;
      else delete draft.financeValues[id];
      draft.dirty = true;
      recalculate(draft);
      syncControls();
    },
    onBlur(field) { if (draft.historyGroup === field) draft.historyGroup = null; },
    onResolve(conflict, source) {
      rememberEdit();
      if (source === "proposal") delete draft.financeValues[conflict.id];
      else draft.values[conflict.proposalField] = String(conflict.finance);
      draft.dirty = true;
      recalculate(draft);
      syncControls();
    },
    onSave() { void mutate("save", { confirm: true }, "正在保存测算…"); },
  });
  office.append(bar, work, financeUI.panel, modal);
  root.replaceChildren(category, office);
  const refreshEditorSize = bindSplitPane({
    handle: editorResizer,
    container: work,
    property: "--energy-editor-width",
    storageKey: "ccagent.energy.editor.width",
    direction: -1,
    bounds() {
      const available = work.clientWidth - editorResizer.offsetWidth;
      const min = 340;
      return { min, max: Math.max(min, available - 250), initial: available * .64 };
    },
  });

  let draft, view = "category", imagePlacement, lastAnchor, contextOrigin;
  let drawerOpen = false, financeOpen = false;
  const paragraphs = new Map();
  const headings = new Map();
  const anchors = new Map();
  const fieldNodes = new Map();
  const formulaNodes = new Map();
  let productSearch = "";

  function showCategory() {
    dismissContext();
    if (modal.open) modal.close();
    if (draft) draft.prompt = prompt.value;
    setFinance(false);
    view = "category";
    category.classList.remove("hidden");
    office.classList.add("hidden");
  }

  function selectDraft() {
    const workspace = getWorkspace() || "";
    if (!drafts.has(workspace)) drafts.set(workspace, { workspace, snapshot: null, values: {}, financeValues: {}, edits: {}, outline: emptyEnergyOutline(), imageCaptions: {}, undo: [], redo: [], historyGroup: null, prompt: "", error: "", message: "", model: "", dirty: false, pending: "", loading: null, calcSequence: 0 });
    if (draft !== drafts.get(workspace)) {
      if (draft) draft.prompt = prompt.value;
      draft = drafts.get(workspace);
      lastAnchor = undefined;
      prompt.value = draft.prompt;
    }
  }

  function absorb(record, snapshot, preserveEdits = false) {
    const oldValues = record.snapshot?.state.values || {}, oldEdits = record.snapshot?.state.edits || {};
    const oldFinance = record.snapshot?.state.financeValues || {};
    const imageTitles = state => Object.fromEntries((state?.exhibits || []).flatMap(item => item.kind === "image" ? [[item.id, item.title]] : []));
    const oldTitles = imageTitles(record.snapshot?.state), newTitles = imageTitles(snapshot.state);
    const oldOutline = record.snapshot?.state.outline || emptyEnergyOutline();
    const changesTo = (local, original) => Object.fromEntries(Object.entries(local).filter(([key, value]) => value !== original[key]));
    record.values = { ...snapshot.state.values, ...(preserveEdits ? changesTo(record.values, oldValues) : {}) };
    const finance = { ...snapshot.state.financeValues };
    if (preserveEdits) for (const id of new Set([...Object.keys(oldFinance), ...Object.keys(record.financeValues)])) {
      if (oldFinance[id] === record.financeValues[id]) continue;
      if (Object.hasOwn(record.financeValues, id)) finance[id] = record.financeValues[id];
      else delete finance[id];
    }
    record.financeValues = finance;
    record.edits = { ...snapshot.state.edits, ...(preserveEdits ? changesTo(record.edits, oldEdits) : {}) };
    if (!preserveEdits || JSON.stringify(record.outline) === JSON.stringify(oldOutline)) record.outline = structuredClone(snapshot.state.outline || emptyEnergyOutline());
    record.imageCaptions = { ...newTitles, ...(preserveEdits ? Object.fromEntries(Object.entries(changesTo(record.imageCaptions, oldTitles)).filter(([id]) => Object.hasOwn(newTitles, id))) : {}) };
    record.historyGroup = null;
    record.snapshot = snapshot;
    record.dirty = preserveEdits && record.dirty;
    record.calcSequence++;
  }

  function editorState(record) {
    return { values: { ...record.values }, financeValues: { ...record.financeValues }, edits: { ...record.edits }, outline: structuredClone(record.outline), imageCaptions: { ...record.imageCaptions } };
  }

  function rememberEdit(group = null) {
    if (group !== null && draft.historyGroup === group) return;
    draft.undo.push(editorState(draft));
    if (draft.undo.length > 80) draft.undo.shift();
    draft.redo.length = 0;
    draft.historyGroup = group;
  }

  function stepEditorHistory(direction) {
    if (!draft?.snapshot || draft.pending || draft.loading || !draft[direction].length) return false;
    const active = document.activeElement;
    const field = active?.dataset.energyField;
    const index = fieldNodes.get(field)?.indexOf(active) ?? -1;
    const scrollTop = paperScroll.scrollTop;
    draft[direction === "undo" ? "redo" : "undo"].push(editorState(draft));
    const edit = draft[direction].pop();
    // A separately removed image is not restored by a text-edit undo.
    edit.imageCaptions = { ...draft.imageCaptions, ...Object.fromEntries(Object.entries(edit.imageCaptions).filter(([id]) => Object.hasOwn(draft.imageCaptions, id))) };
    Object.assign(draft, edit, { dirty: true, historyGroup: null });
    renderDocument();
    recalculate(draft);
    paperScroll.scrollTop = scrollTop;
    const next = fieldNodes.get(field)?.[index];
    if (next?.getAttribute("contenteditable") === "plaintext-only") {
      next.focus({ preventScroll: true });
      window.getSelection()?.collapse(next, next.childNodes.length);
    } else paper.focus({ preventScroll: true });
    return true;
  }

  async function load(record, refresh = false) {
    if (record.loading || (record.snapshot && !refresh)) return record.loading;
    record.error = "";
    record.loading = api("/api/energy").then(snapshot => absorb(record, snapshot, refresh))
      .catch(error => { record.error = error.message; })
      .finally(() => { record.loading = null; if (draft === record && view === "office") render(); });
    syncControls();
    return record.loading;
  }

  async function startOffice() {
    view = "office";
    category.classList.add("hidden");
    office.classList.remove("hidden");
    selectDraft();
    render();
    await load(draft);
  }

  function setDrawer(value) {
    if (value && financeOpen) setFinance(false);
    drawerOpen = value;
    work.classList.toggle("energy-work-editor", value);
    refreshEditorSize();
    drawer.classList.toggle("hidden", !value);
    openDrawer.setAttribute("aria-expanded", String(value));
    openDrawer.classList.toggle("selected", value);
    dismissContext();
    if (value) closeDrawer.focus();
    else openDrawer.focus();
  }

  function setFinance(value) {
    financeOpen = value;
    work.classList.toggle("hidden", value);
    financeUI.panel.classList.toggle("hidden", !value);
    openFinance.setAttribute("aria-pressed", String(value));
    openFinance.classList.toggle("selected", value);
    dismissContext();
    if (value) {
      financeUI.update(draft);
      financeUI.setStatus(draft);
    } else refreshEditorSize();
  }

  function modelOptions() {
    const available = getModels().filter(model => model.available && model.mainModelSelectable !== false);
    const selected = draft.model || getSelectedModel();
    const automatic = element("option", "", "当前模型");
    automatic.value = "";
    models.replaceChildren(automatic, ...available.map(model => {
      const option = element("option", "", model.label || model.name || model.model || model.id);
      option.value = model.id;
      return option;
    }));
    models.value = available.some(model => model.id === selected) ? selected : "";
  }

  function syncControls() {
    const ready = draft?.snapshot && !draft.loading && !draft.pending;
    const active = Boolean(ready);
    send.disabled = !active || !prompt.value.trim();
    attach.disabled = models.disabled = save.disabled = !active;
    openFinance.disabled = !draft?.snapshot?.finance;
    imageButton.disabled = productButton.disabled = editorMenu.disabled = !active;
    outline.disabled = !draft?.snapshot;
    status.classList.toggle("energy-error", Boolean(draft?.error));
    status.replaceChildren();
    if (draft?.error || draft?.pending || draft?.message || draft?.loading) status.append(document.createTextNode(draft.error || draft.pending || draft.message || "正在载入方案…"));
    if (draft?.error && !draft.loading && (!draft.snapshot || draft.refreshNeeded)) status.append(button("重新载入", "energy-button energy-quiet", () => void load(draft, true)));
    const saved = draft?.snapshot?.state.savedAt;
    saveStatus.textContent = draft?.pending === "正在保存方案…" ? "正在保存" : draft?.dirty ? "待保存" : saved ? "已保存" : "";
    for (const [format, anchor] of downloads) {
      if (ready && saved && !draft.dirty) {
        anchor.href = linkURL("export", draft.workspace, { format });
        anchor.setAttribute("download", "");
        anchor.removeAttribute("aria-disabled");
      } else {
        anchor.removeAttribute("href");
        anchor.setAttribute("aria-disabled", "true");
      }
    }
    for (const [id, fields] of fieldNodes) for (const field of fields) {
      const editable = active && draft.snapshot.calculations[id]?.value == null ? "plaintext-only" : "false";
      if (field.getAttribute("contenteditable") !== editable) field.setAttribute("contenteditable", editable);
    }
    for (const choice of timeline.querySelectorAll(".energy-conflict-option")) choice.disabled = !active;
    for (const action of paper.querySelectorAll(".energy-exhibit-remove, .energy-image-caption-edit")) action.disabled = !active;
    if (financeOpen) financeUI.setStatus(draft);
  }

  async function mutate(action, input, pending, prepare) {
    const record = draft;
    if (!record?.snapshot || record.pending || record.loading) return false;
    record.pending = pending;
    record.error = record.message = "";
    syncControls();
    try {
      const extra = prepare ? await prepare() : {};
      if ((getWorkspace() || "") !== record.workspace) return false;
      const body = { revision: record.snapshot.state.revision, values: record.values, financeValues: record.financeValues, edits: record.edits, outline: record.outline, imageCaptions: record.imageCaptions, ...input, ...extra };
      const snapshot = await api(`/api/energy/${action}`, { method: "POST", body: JSON.stringify(body) });
      absorb(record, snapshot);
      if (action === "save") record.message = "方案已保存。";
      return true;
    } catch (error) {
      record.error = error.message;
      record.refreshNeeded = error.status === 409;
      return false;
    } finally {
      record.pending = "";
      if (draft === record && view === "office") render();
    }
  }

  function renderTimeline() {
    const { messages = [], conflicts = [], sources = [] } = draft.snapshot?.state || {};
    timeline.replaceChildren();
    if (!messages.length && !sources.length) {
      const empty = element("div", "energy-chat-empty");
      const mark = element("div", "energy-chat-mark");
      mark.append(icon("bolt"));
      empty.append(mark, element("h2", "", "开始编制节能改造方案"));
      timeline.append(empty);
    }
    for (const message of messages) {
      const row = element("div", `energy-message energy-message-${message.role}`);
      if (message.role === "assistant") {
        const mark = element("span", "energy-message-mark");
        mark.append(icon("bolt"));
        row.append(mark);
      }
      row.append(element("p", "energy-message-text", message.text));
      timeline.append(row);
    }
    if (sources.length) {
      const list = element("ul", "energy-source-list");
      list.setAttribute("aria-label", "调研资料");
      sources.forEach(source => {
        const item = element("li", `energy-source energy-source-${source.status}`);
        item.append(element("strong", "", source.name), element("span", "", source.detail || (source.status === "failed" ? "提取失败" : "已提取")));
        list.append(item);
      });
      timeline.append(list);
    }
    for (const conflict of conflicts.filter(item => !item.resolved)) {
      const card = element("article", "energy-conflict");
      card.append(element("h3", "", `确认${conflict.label}`));
      const options = element("div", "energy-conflict-options");
      for (const option of conflict.options) {
        const choice = button("", "energy-conflict-option", () => void mutate("resolve", { conflictId: conflict.id, value: option.value }, "正在确认资料…"));
        choice.disabled = Boolean(draft.pending);
        choice.append(element("strong", "", option.value), element("span", "", option.source));
        options.append(choice);
      }
      card.append(options);
      timeline.append(card);
    }
    timeline.scrollTop = timeline.scrollHeight;
  }

  function refreshFormulas() {
    const calculations = draft.snapshot?.calculations || {};
    const fieldIds = new Set(draft.snapshot?.template.fields.map(field => field.id));
    const financeConflicts = new Map((draft.snapshot?.finance?.conflicts || []).flatMap(conflict => {
      const field = conflict.proposalField || conflict.id;
      return fieldIds.has(field) ? [[field, conflict]] : [];
    }));
    for (const [id, displays] of formulaNodes) {
      const formula = calculations[id];
      for (const { wrapper, summary, detail } of displays) {
        wrapper.hidden = !formula;
        if (!formula) continue;
        wrapper.classList.toggle("energy-formula-conflict", financeConflicts.has(id));
        const answer = formula.value == null ? "待填参数" : `${FORMATTED_NUMBER.format(formula.value)}${formula.unit ? ` ${formula.unit}` : ""}`;
        summary.textContent = `${formula.label} ${answer}`;
        detail.replaceChildren(element("p", "", formula.expression));
        if (formula.value == null) {
          const inputs = formula.missing.filter(key => fieldIds.has(key) && calculations[key]?.value == null);
          detail.append(button("填写参数", "energy-button energy-quiet", () => showParameters(inputs.length ? inputs : undefined)));
        }
      }
    }
    for (const [id, controls] of fieldNodes) for (const control of controls) {
      const value = calculations[id]?.value;
      const wasResult = control.classList.contains("energy-field-result");
      control.classList.toggle("energy-field-result", value != null);
      const conflict = financeConflicts.get(id);
      control.classList.toggle("energy-field-conflict", !!conflict);
      if (conflict) control.setAttribute("aria-invalid", "true");
      else control.removeAttribute("aria-invalid");
      control.title = conflict ? `测算值 ${conflict.finance}` : control.getAttribute("aria-label");
      if (value != null) control.textContent = FORMATTED_NUMBER.format(value);
      else if (wasResult || control !== document.activeElement) control.textContent = fieldValue(id);
    }
    if (financeOpen) financeUI.update(draft);
    syncControls();
  }

  function recalculate(record) {
    clearTimeout(record.calcTimer);
    const sequence = ++record.calcSequence;
    record.calcTimer = setTimeout(async () => {
      if (record !== draft || (getWorkspace() || "") !== record.workspace || record.pending) return;
      try {
        const result = await api("/api/energy/calculate", { method: "POST", body: JSON.stringify({ values: record.values, financeValues: record.financeValues }) });
        if (record.calcSequence !== sequence) return;
        record.snapshot.calculations = result.calculations;
        record.snapshot.finance = result.finance;
        record.snapshot.linkedValues = result.linkedValues;
        if (record === draft && view === "office") refreshFormulas();
      } catch { /* The next change or save refreshes the calculation. */ }
    }, 300);
  }

  function fieldValue(id) {
    return draft.values[id]?.trim() ? draft.values[id] : draft.snapshot?.linkedValues?.[id] || "";
  }

  function fieldEditor(field) {
    const control = element("span", "energy-field", fieldValue(field.id));
    control.setAttribute("role", "textbox");
    control.setAttribute("aria-label", `${field.label}${field.unit ? `（${field.unit}）` : ""}`);
    control.title = control.getAttribute("aria-label");
    control.dataset.placeholder = field.placeholder || field.label;
    control.dataset.energyField = field.id;
    if (!fieldNodes.has(field.id)) fieldNodes.set(field.id, []);
    fieldNodes.get(field.id).push(control);
    control.addEventListener("click", () => {
      if (control.getAttribute("contenteditable") !== "plaintext-only" || control.textContent) return;
      control.focus({ preventScroll: true });
      window.getSelection()?.collapse(control, 0);
    });
    control.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); control.blur(); }
    });
    control.addEventListener("input", event => {
      const text = (control.innerText ?? control.textContent).trim().slice(0, 3000);
      if (text === fieldValue(field.id)) return;
      const separateEdit = ["insertFromPaste", "insertFromDrop", "deleteByCut"].includes(event.inputType);
      rememberEdit(separateEdit ? null : control);
      draft.values[field.id] = text;
      draft.dirty = true;
      for (const peer of fieldNodes.get(field.id)) if (peer !== control) peer.textContent = text;
      recalculate(draft);
      syncControls();
    });
    control.addEventListener("blur", () => {
      if (draft.historyGroup === control) draft.historyGroup = null;
      const value = draft.snapshot?.calculations[field.id]?.value;
      control.textContent = value == null ? fieldValue(field.id) : FORMATTED_NUMBER.format(value);
    });
    return control;
  }

  function paragraph(block, fields, heading, removed) {
    paragraphs.set(block.id, block);
    const style = heading ? `h${heading.level}` : block.style;
    const container = element("div", `energy-paragraph energy-${style}`);
    container.dataset.energyAnchor = block.id;
    anchors.set(block.id, container);
    const content = element(({ title: "h2", h1: "h3", h2: "h4", h3: "h5" })[style] || "p", "energy-paragraph-text");
    if (removed) content.hidden = true;
    else if (heading) content.textContent = energyHeadingText(heading);
    else if (Object.hasOwn(draft.edits, block.id)) content.textContent = draft.edits[block.id];
    else for (const part of block.parts) {
      if (typeof part === "string") content.append(document.createTextNode(part));
      else if (fields.has(part.field)) content.append(fieldEditor(fields.get(part.field)));
    }
    if (!content.childNodes.length && ["title", "h1", "h2", "h3"].includes(style)) content.hidden = true;
    container.append(content);
    const list = element("div", "energy-formula-list");
    for (const id of block.formulas || []) {
      const wrapper = element("details", "energy-formula");
      const summary = element("summary");
      const detail = element("div", "energy-formula-detail");
      wrapper.append(summary, detail);
      if (!formulaNodes.has(id)) formulaNodes.set(id, []);
      formulaNodes.get(id).push({ wrapper, summary, detail });
      list.append(wrapper);
    }
    if (list.childNodes.length) container.append(list);
    if (removed && !list.childNodes.length) container.hidden = true;
    return container;
  }

  function renderExhibit(exhibit, imageTitles) {
    const figure = element("figure", "energy-exhibit");
    const remove = button("", "energy-icon-button energy-exhibit-remove", () => void mutate("remove-exhibit", { id: exhibit.id }, "正在移除…"), "close");
    remove.setAttribute("aria-label", `移除${exhibit.title}`);
    remove.title = "移除";
    if (exhibit.kind === "image") {
      const image = element("img");
      image.src = linkURL("image", draft.workspace, { id: exhibit.assetId });
      image.alt = draft.imageCaptions[exhibit.id] ?? exhibit.title;
      image.loading = "lazy";
      figure.append(image);
    } else if (exhibit.kind === "chart") figure.append(renderChart(exhibit));
    else figure.append(displayTable(exhibit.columns, exhibit.rows));
    const caption = element("figcaption", "", exhibit.kind === "image" ? undefined : exhibit.title);
    if (exhibit.kind === "image") {
      const edit = button(imageTitles.get(exhibit.id), "energy-image-caption-edit", () => editImageCaption(exhibit));
      edit.title = "编辑图片说明";
      caption.append(edit);
    }
    caption.append(remove);
    figure.append(caption);
    return figure;
  }

  function renderDocument() {
    paragraphs.clear();
    headings.clear();
    fieldNodes.clear();
    formulaNodes.clear();
    anchors.clear();
    paper.replaceChildren();
    const jump = element("option", "", "章节");
    jump.value = "";
    outline.replaceChildren(jump);
    if (!draft.snapshot) return;
    const { template, state } = draft.snapshot;
    const fieldMap = new Map(template.fields.map(field => [field.id, field]));
    const entries = energyOutlineEntries(template.blocks, draft.outline, draft.edits);
    const imageTitles = energyImageCaptions(entries, state.exhibits, draft.imageCaptions);
    const fragment = document.createDocumentFragment();
    const byAnchor = new Map();
    const appendExhibits = (parent, anchor) => {
      (byAnchor.get(anchor) || []).forEach(exhibit => parent.append(renderExhibit(exhibit, imageTitles)));
      byAnchor.delete(anchor);
    };
    for (const exhibit of state.exhibits) {
      if (!byAnchor.has(exhibit.after)) byAnchor.set(exhibit.after, []);
      byAnchor.get(exhibit.after).push(exhibit);
    }
    for (const { block, heading, removed, custom } of entries) {
      if (block.kind === "paragraph") {
        const node = paragraph(block, fieldMap, heading, removed);
        fragment.append(node);
        if (heading) {
          headings.set(block.id, { ...heading, custom });
          const option = element("option", "", "　".repeat(heading.level - 1) + energyHeadingText(heading));
          option.value = block.id;
          outline.append(option);
        }
      } else {
        const wrapper = element("div", "energy-table-scroll energy-template-table");
        wrapper.dataset.energyAnchor = block.id;
        anchors.set(block.id, wrapper);
        const table = element("table", "energy-table");
        const body = table.createTBody();
        for (const cells of block.rows) {
          const row = body.insertRow();
          for (const blocks of cells) {
            const cell = row.insertCell();
            for (const item of blocks) { cell.append(paragraph(item, fieldMap)); appendExhibits(cell, item.id); }
          }
        }
        wrapper.append(table);
        fragment.append(wrapper);
      }
      appendExhibits(fragment, block.id);
    }
    for (const after of byAnchor.keys()) appendExhibits(fragment, after);
    paper.append(fragment);
    refreshFormulas();
  }

  function render() {
    modelOptions();
    renderTimeline();
    renderDocument();
    syncControls();
  }

  function anchorOf(node) {
    return (node?.nodeType === 1 ? node : node?.parentElement)?.closest("[data-energy-anchor]");
  }

  function selectedPlacement(node) {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const owner = anchorOf(node);
    const selectedInPaper = range && !range.collapsed && paper.contains(range.startContainer) && paper.contains(range.endContainer)
      && (!owner || range.intersectsNode(owner));
    const selectionAfter = selectedInPaper ? anchorOf(range.endContainer)?.dataset.energyAnchor : undefined;
    const last = draft?.snapshot?.template.blocks.at(-1)?.id;
    return { after: owner?.dataset.energyAnchor || selectionAfter || lastAnchor || last, selectionAfter,
      selection: selectedInPaper ? selection.toString().trim() : "" };
  }

  function dismissContext(restore = false) {
    if (context.classList.contains("hidden")) return;
    context.classList.add("hidden");
    if (restore) contextOrigin?.focus();
    contextOrigin = undefined;
  }

  function showContext(origin, placement, pointer) {
    if (!draft?.snapshot || draft.pending || !placement.after) return;
    dismissContext();
    contextOrigin = origin;
    const heading = headings.get(placement.after);
    const choices = [
      ["新增标题", () => editHeading(placement.after)],
      ...(heading ? [
        ["编辑标题", () => editHeading(placement.after, heading)],
        ["删除标题", () => removeHeading(placement.after)],
      ] : []),
      ["插入图片", () => pickImages(placement.after)],
      ["绘制表格", () => showGraphic("table", placement), !placement.selection],
      ["绘制图表", () => showGraphic("chart", placement), !placement.selection],
      ["编辑段落", () => editParagraph(placement.after), Boolean(heading) || !paragraphs.has(placement.after)],
      ["项目参数", () => showParameters()],
      ["插入产品", () => showProducts(placement.after)],
    ];
    context.replaceChildren(...choices.map(([label, action, disabled]) => {
      const choice = button(label, "energy-context-choice", () => { dismissContext(); action(); });
      choice.setAttribute("role", "menuitem");
      choice.disabled = Boolean(disabled);
      return choice;
    }));
    context.classList.remove("hidden");
    const box = origin?.getBoundingClientRect();
    const positionX = pointer?.clientX || box?.left || 0;
    const positionY = pointer?.clientY || box?.bottom || 0;
    context.style.left = `${Math.max(8, Math.min(positionX, window.innerWidth - context.offsetWidth - 8))}px`;
    context.style.top = `${Math.max(8, Math.min(positionY, window.innerHeight - context.offsetHeight - 8))}px`;
    context.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
  }

  function openModal(title, ...contents) {
    modalTitle.textContent = title;
    modalBody.replaceChildren(...contents);
    if (!modal.open) modal.showModal();
  }

  function applyEditorChange(id) {
    draft.dirty = true;
    if (modal.open) modal.close();
    renderDocument();
    syncControls();
    if (id && anchors.has(id)) {
      lastAnchor = id;
      anchors.get(id).scrollIntoView({ block: "nearest" });
    }
    paper.focus({ preventScroll: true });
  }

  function editHeading(after, heading) {
    const form = element("form", "energy-modal-form");
    const title = element("input", "energy-modal-input energy-single-line-input");
    title.maxLength = 200;
    title.required = true;
    title.placeholder = "标题内容";
    title.setAttribute("aria-label", title.placeholder);
    title.value = heading?.title || "";
    form.append(title);
    const level = element("select", "energy-modal-input energy-single-line-input");
    if (!heading || heading.custom) {
      level.setAttribute("aria-label", "标题级别");
      for (const [index, label] of ["一级标题", "二级标题", "三级标题"].entries()) {
        const option = element("option", "", label);
        option.value = index + 1;
        level.append(option);
      }
      const current = heading || headings.get(after);
      const custom = draft.outline.added.find(item => item.id === after);
      const existing = paragraphs.get(after);
      level.value = custom?.level || (/^h[1-3]$/.test(existing?.style) ? Number(existing.style.slice(1)) : current?.level) || 1;
      form.append(level);
    }
    const apply = button(heading ? "应用编辑" : "插入标题", "energy-button energy-primary");
    apply.type = "submit";
    const actions = element("div", "energy-modal-actions");
    actions.append(apply);
    form.append(actions);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const value = energyHeadingTitle(title.value);
      if (!value) { title.focus(); return; }
      const original = draft.outline.added.find(item => item.id === after);
      if (heading && value === heading.title && (!original || original.level === Number(level.value))) {
        modal.close();
        paper.focus({ preventScroll: true });
        return;
      }
      rememberEdit();
      let id = after;
      if (original && heading) Object.assign(original, { title: value, level: Number(level.value) });
      else if (heading) draft.edits[after] = value;
      else {
        const owner = anchors.get(after)?.closest(".energy-template-table");
        id = `heading-${crypto.randomUUID()}`;
        draft.outline.added.push({ id, after: owner?.dataset.energyAnchor || after, level: Number(level.value), title: value });
      }
      applyEditorChange(id);
    });
    openModal(heading ? "编辑标题" : "新增标题", form);
    title.focus();
  }

  function removeHeading(id) {
    if (!headings.has(id)) return;
    rememberEdit();
    draft.outline.removed.push(id);
    applyEditorChange();
  }

  function editImageCaption(exhibit) {
    const form = element("form", "energy-modal-form");
    const input = element("input", "energy-modal-input energy-single-line-input");
    input.maxLength = 250;
    input.placeholder = "图片说明";
    input.setAttribute("aria-label", input.placeholder);
    const initial = (draft.imageCaptions[exhibit.id] ?? exhibit.title).trim() || input.placeholder;
    input.value = initial;
    const actions = element("div", "energy-modal-actions");
    const apply = button("应用编辑", "energy-button energy-primary");
    apply.type = "submit";
    actions.append(apply);
    form.append(input, actions);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const value = input.value.trim() || input.placeholder;
      if (value === initial) { modal.close(); return; }
      rememberEdit();
      draft.imageCaptions[exhibit.id] = value;
      applyEditorChange(exhibit.after);
    });
    openModal("编辑图片说明", form);
    input.focus();
  }

  function pickImages(after) {
    if (!after || draft?.pending) return;
    imagePlacement = { after, draft };
    imageFile.click();
  }

  function showParameters(ids) {
    if (draft?.pending) return;
    const fields = draft.snapshot.template.fields.filter(field => ids ? ids.includes(field.id) : !fieldNodes.has(field.id));
    const conflicts = new Map((draft.snapshot.finance?.conflicts || []).map(conflict => [conflict.proposalField || conflict.id, conflict]));
    const form = element("form", "energy-modal-form");
    const items = element("div", "energy-parameters");
    const inputs = new Map();
    if (!fields.length) items.append(element("p", "", "方案正文已包含全部参数。"));
    for (const field of fields) {
      const label = element("label", "energy-parameter");
      const input = element("textarea", "energy-modal-input");
      input.rows = 1;
      input.maxLength = 3000;
      input.value = fieldValue(field.id);
      input.placeholder = field.placeholder || "待填写";
      const conflict = conflicts.get(field.id);
      if (conflict) {
        label.classList.add("energy-finance-conflict");
        input.setAttribute("aria-invalid", "true");
        input.title = `测算值 ${conflict.finance}`;
      }
      inputs.set(field.id, input);
      label.append(element("span", "", `${field.label}${field.unit ? `（${field.unit}）` : ""}`), input);
      items.append(label);
    }
    const apply = button("应用参数", "energy-button energy-primary");
    apply.type = "submit";
    const actions = element("div", "energy-modal-actions");
    actions.append(apply);
    form.append(items, actions);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const changes = [...inputs].map(([field, input]) => [field, input.value.trim()])
        .filter(([field, value]) => value !== fieldValue(field));
      if (!changes.length) { modal.close(); return; }
      rememberEdit();
      for (const [field, value] of changes) draft.values[field] = value;
      applyEditorChange();
      recalculate(draft);
    });
    openModal("项目参数", form);
    items.querySelector("textarea")?.focus();
  }

  function editParagraph(id) {
    const block = paragraphs.get(id);
    if (!block) return;
    const input = element("textarea", "energy-modal-input");
    input.setAttribute("aria-label", "段落内容");
    input.rows = 6;
    input.maxLength = 6000;
    const initial = draft.edits[id] ?? block.parts.map(part => typeof part === "string" ? part : fieldValue(part.field)).join("");
    input.value = initial;
    const form = element("form", "energy-modal-form");
    const actions = element("div", "energy-modal-actions");
    const original = button("恢复模板段落", "energy-button", () => {
      rememberEdit();
      delete draft.edits[id];
      applyEditorChange(id);
    });
    if (Object.hasOwn(draft.edits, id)) actions.append(original);
    const apply = button("应用编辑", "energy-button energy-primary");
    apply.type = "submit";
    actions.append(apply);
    form.append(input, actions);
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (input.value === initial) { modal.close(); return; }
      rememberEdit();
      draft.edits[id] = input.value;
      applyEditorChange(id);
    });
    openModal("编辑段落", form);
    input.focus();
  }

  function showGraphic(kind, { after, selectionAfter = after, selection }) {
    if (!after || !selection) return;
    const name = kind === "chart" ? "图表" : "表格";
    const form = element("form", "energy-modal-form");
    const excerpt = element("blockquote", "energy-selected-text", selection.slice(0, 12000));
    const input = element("textarea", "energy-modal-input");
    input.rows = 3;
    input.maxLength = 1000;
    input.placeholder = kind === "chart" ? "例如：用柱状图比较改造前后的年度电耗" : "例如：按分项列出设备数量和年节电量";
    input.setAttribute("aria-label", `${name}要求（选填）`);
    const apply = button(`绘制${name}`, "energy-button energy-primary");
    apply.type = "submit";
    const actions = element("div", "energy-modal-actions");
    actions.append(apply);
    form.append(excerpt, input, actions);
    form.addEventListener("submit", event => {
      event.preventDefault();
      modal.close();
      void mutate("visualize", { after: selectionAfter, selection: selection.slice(0, 12000), kind, instruction: input.value.trim(), model: models.value || undefined }, `正在绘制${name}…`);
    });
    openModal(`绘制${name}`, form);
    input.focus();
  }

  function showProducts(after) {
    const search = element("input", "energy-product-search");
    search.type = "search";
    search.value = productSearch;
    search.placeholder = "搜索产品编号、类型或参数";
    search.setAttribute("aria-label", "搜索产品");
    const list = element("div", "energy-products");
    const renderProducts = () => {
      const term = search.value.trim().toLowerCase();
      const products = (draft.snapshot?.products || []).filter(product => [product.id, product.type, product.usage, ...product.parameters.flatMap(({ label, value }) => [label, value])].some(value => String(value).toLowerCase().includes(term)));
      productSearch = search.value;
      list.replaceChildren();
      if (!products.length) list.append(element("p", "energy-products-empty", "没有匹配的产品"));
      for (const product of products) {
        const card = element("article", "energy-product");
        if (/^\/energy\/[a-z0-9._-]+\.(png|jpe?g|webp)$/i.test(product.image)) {
          const photo = element("img");
          photo.src = product.image;
          photo.alt = product.type;
          photo.loading = "lazy";
          card.append(photo);
        }
        const detail = element("div", "energy-product-detail");
        detail.append(element("h3", "", product.type), element("span", "energy-product-id", product.id));
        const parameters = element("dl", "energy-product-specs");
        for (const { label, value } of product.parameters) parameters.append(element("dt", "", label), element("dd", "", value));
        detail.append(parameters, element("p", "energy-product-usage", product.usage));
        if (product.source) detail.append(element("p", "energy-product-source", product.source));
        const insert = button("插入方案", "energy-button energy-primary", () => {
          modal.close();
          void mutate("product", { after, productId: product.id }, "正在插入产品…");
        });
        insert.disabled = !after;
        detail.append(insert);
        card.append(detail);
        list.append(card);
      }
    };
    search.addEventListener("input", renderProducts);
    renderProducts();
    openModal("产品库", search, list);
    search.focus();
  }

  prompt.addEventListener("input", () => { if (draft) draft.prompt = prompt.value; syncControls(); });
  prompt.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!send.disabled) composer.requestSubmit(); }
  });
  models.addEventListener("change", () => { draft.model = models.value; });
  composer.addEventListener("submit", async event => {
    event.preventDefault();
    if (send.disabled) return;
    const message = prompt.value.trim(), record = draft;
    if (!await mutate("chat", { message, after: lastAnchor, model: models.value || undefined }, "正在处理方案…")) return;
    if (record.prompt.trim() === message) record.prompt = "";
    if (draft === record) { prompt.value = record.prompt; syncControls(); }
  });
  documents.addEventListener("change", () => {
    const files = Array.from(documents.files);
    documents.value = "";
    if (files.length) void mutate("import", { model: models.value || undefined }, "正在提取调研资料…", async () => ({ files: await uploadFiles(files, false) }));
  });
  imageFile.addEventListener("change", () => {
    const files = Array.from(imageFile.files), placement = imagePlacement;
    imageFile.value = "";
    imagePlacement = undefined;
    if (files.length && placement?.draft === draft) void mutate("media", { after: placement.after }, "正在插入图片…", async () => ({ files: await uploadFiles(files, true) }));
  });
  paper.addEventListener("click", event => { lastAnchor = anchorOf(event.target)?.dataset.energyAnchor || lastAnchor; });
  paper.addEventListener("contextmenu", event => {
    if (!draft?.snapshot || draft.pending) return;
    event.preventDefault();
    showContext(editorMenu, selectedPlacement(event.target), event);
  });
  outline.addEventListener("change", () => {
    if (!anchors.has(outline.value)) return;
    lastAnchor = outline.value;
    anchors.get(lastAnchor).scrollIntoView({ block: "start" });
  });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && !context.classList.contains("hidden")) { event.stopPropagation(); dismissContext(true); }
    if (!drawerOpen || modal.open) return;
    const key = event.key.toLowerCase();
    if (paper.contains(event.target) && (event.ctrlKey || event.metaKey) && !event.altKey && !event.isComposing && ["z", "y"].includes(key)) {
      const direction = key === "y" || event.shiftKey ? "redo" : "undo";
      event.preventDefault();
      stepEditorHistory(direction);
      return;
    }
    if ((event.key === "F10" && event.shiftKey) || event.key === "ContextMenu") {
      event.preventDefault();
      showContext(editorMenu, selectedPlacement(event.target));
    }
    if (!context.contains(event.target) || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const choices = Array.from(context.querySelectorAll("button:not(:disabled)"));
    const current = choices.indexOf(event.target);
    const next = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1 : (choices.length + current + (event.key === "ArrowDown" ? 1 : -1)) % choices.length;
    choices[next]?.focus();
  });
  document.addEventListener("pointerdown", event => { if (!context.contains(event.target) && event.target !== editorMenu && !editorMenu.contains(event.target)) dismissContext(); });
  setDrawer(false);

  return {
    open: showCategory,
    close: showCategory,
    workspaceChanged() {
      if (view === "office" && draft?.workspace !== (getWorkspace() || "")) {
        if (modal.open) modal.close();
        dismissContext();
        void startOffice();
      }
    },
  };
}
