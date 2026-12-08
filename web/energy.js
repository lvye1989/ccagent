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
const REPORT_SUGGESTION = "请根据调研资料生成报告";
const PROMPT_PLACEHOLDER = `上传调研资料后，输入「${REPORT_SUGGESTION}」，或直接修改、查询指定内容`;
const ATTACHMENT_LIMIT = 16 * 1024 * 1024;
const IMAGE_LIMIT = 8 * 1024 * 1024;
const PROGRESS_POLL_MS = 1000;
const ATTACHMENT_TYPES = ".doc,.docx,.pdf,.md,.txt,.csv,.xlsx,.json,.mp3,.wav,.m4a,.mp4,.ogg,.webm,.flac,.jpg,.jpeg,.png";
const FORMATTED_NUMBER = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const FORMATTED_MONEY = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const FORMATTED_RATE = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const paragraphLimit = 6000;

function formulaValue(formula) {
  if (formula?.displayValue !== undefined) return formula.displayValue;
  if (formula?.value == null) return null;
  const format = /^元(?:\/(?:人·)?年)?$/u.test(formula.unit)
    ? FORMATTED_MONEY : formula.unit === "%" || formula.unit === "年" ? FORMATTED_RATE : FORMATTED_NUMBER;
  return format.format(formula.value);
}

function editableParts(root) {
  const parts = [];
  const appendText = text => {
    if (!text) return;
    if (typeof parts.at(-1) === "string") parts[parts.length - 1] += text;
    else parts.push(text);
  };
  const newline = () => {
    if (parts.length && (typeof parts.at(-1) !== "string" || !parts.at(-1).endsWith("\n"))) appendText("\n");
  };
  let blockEnd = false;
  function visit(node) {
    if (node.nodeType === 3) {
      if (!node.textContent) return;
      if (blockEnd) newline();
      blockEnd = false;
      appendText(node.textContent);
    } else if (node.nodeType === 1) {
      if (node.dataset.energySlot) {
        if (blockEnd) newline();
        blockEnd = false;
        parts.push({ field: node.dataset.energySlot });
      } else if (node.tagName === "BR") {
        // Editing hosts keep a trailing break to render the caret after Enter.
        if (node.nextSibling || node.parentNode !== root && node.parentNode.nextSibling) appendText("\n");
      } else {
        const block = node.tagName === "DIV" || node.tagName === "P";
        if (block) {
          newline();
          blockEnd = false;
        }
        for (const child of node.childNodes) visit(child);
        if (block) blockEnd = true;
      }
    }
  }
  for (const child of root.childNodes) visit(child);
  return parts;
}

function partLength(parts) {
  return parts.reduce((length, part) => length + (typeof part === "string" ? part.length : 1), 0);
}

function editorPoint(host, offset) {
  // Rendered prose consists of text nodes and atomic field spans.
  for (const [index, child] of [...host.childNodes].entries()) {
    if (child.nodeType === 3) {
      if (offset <= child.textContent.length) return [child, offset];
      offset -= child.textContent.length;
    } else if (child.dataset?.energySlot) {
      if (offset === 0) return [host, index];
      offset--;
    }
  }
  return [host, host.childNodes.length];
}

function savedImageCaptions(state) {
  return Object.fromEntries((state?.exhibits || []).flatMap(item => item.kind === "image" ? [[item.id, item.title]] : []));
}

function sameEntries(left, right = {}) {
  const entries = Object.entries(left);
  return entries.length === Object.keys(right).length && entries.every(([key, value]) =>
    Object.hasOwn(right, key) && (value === right[key] || JSON.stringify(value) === JSON.stringify(right[key])));
}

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

async function uploadFiles(files, images, onFile) {
  let total = 0;
  const result = [];
  if (files.length > 10) throw new Error("每次最多上传 10 个文件。");
  for (const [index, file] of files.entries()) {
    if (!file.size || (total += file.size) > ATTACHMENT_LIMIT) throw new Error("本次上传文件的总大小须在 16 MB 以内。");
    if (images && (file.size > IMAGE_LIMIT || !/\.(png|jpe?g)$/i.test(file.name))) throw new Error("请选择不超过 8 MB 的 PNG 或 JPEG 图片。");
    onFile?.(file, index + 1);
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let start = 0; start < bytes.length; start += 8192) binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
    result.push({ name: file.name, mimeType: file.type, data: btoa(binary) });
  }
  return result;
}

function importProgressLabel(progress) {
  const { phase, fileIndex, totalFiles, fileName, model, modelLocal, chunksDone, chunksTotal } = progress;
  const file = fileName ? `第 ${fileIndex}/${totalFiles} 份 · ${fileName}` : `共 ${totalFiles} 份文件`;
  if (phase === "preparing") return `正在准备上传 · ${file}`;
  if (phase === "uploading") return `正在上传调研资料 · ${file}`;
  if (phase === "reading") return `正在读取文件 · ${file}`;
  if (phase === "model") {
    const name = model ? ` ${model}` : "";
    const chunks = chunksTotal > 0 ? ` · 已抽取 ${chunksDone ?? 0}/${chunksTotal} 段` : "";
    return `正在用${modelLocal ? "本地模型" : "模型"}${name}抽取资料 · ${file}${chunks}`;
  }
  if (phase === "applying") return `正在核对并填入字段 · ${file}`;
  if (phase === "completed") return "抽取完成，正在载入结果…";
  if (phase === "failed") return "提取结束，正在载入处理结果…";
  return `正在提取调研资料 · ${file}`;
}

function chatProgressLabel(progress) {
  const { phase, mode, activeChapters, retryingChapters } = progress;
  if (phase === "completed") return "处理完成，正在载入结果…";
  if (phase === "failed") return "处理未完成，正在载入结果…";
  if (phase === "applying") {
    if (mode === "report") return "正在写入报告…";
    return mode === "query" ? "正在整理答复…" : "正在写入修改…";
  }
  if (phase === "preparing") return "正在准备方案…";
  if (mode === "report") {
    const active = activeChapters?.join("、");
    const retrying = retryingChapters?.join("、");
    return ["正在生成报告", active && `正在处理 ${active}`, retrying && `正在重试 ${retrying}`].filter(Boolean).join(" · ");
  }
  if (mode === "query") return "正在查阅方案…";
  return mode === "edit" ? "正在修改方案…" : "正在处理方案…";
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
  prompt.placeholder = PROMPT_PLACEHOLDER;
  prompt.setAttribute("aria-label", "方案指令");
  const promptHint = element("small", "energy-prompt-hint", "按 Tab 确认建议");
  promptHint.id = "energy-prompt-hint";
  promptHint.hidden = true;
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
  composer.append(prompt, promptHint, controls, documents);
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
  const undo = button("撤销", "energy-button", () => stepEditorHistory("undo"));
  const redo = button("恢复", "energy-button", () => stepEditorHistory("redo"));
  undo.title = "撤销上一次编辑";
  redo.title = "恢复已撤销的编辑";
  for (const historyButton of [undo, redo]) {
    historyButton.addEventListener("mousedown", event => event.preventDefault());
  }
  const imageButton = button("插入图片", "energy-button", () => pickImages(selectedPlacement().after), "upload");
  const productButton = button("产品库", "energy-button", () => showProducts(selectedPlacement().after));
  const editorMenu = button("⋯", "energy-icon-button", event => showContext(event.currentTarget, selectedPlacement()));
  editorMenu.setAttribute("aria-label", "方案编辑操作");
  editorMenu.setAttribute("aria-haspopup", "menu");
  const closeDrawer = button("", "energy-icon-button", () => setDrawer(false), "close");
  closeDrawer.setAttribute("aria-label", "关闭方案编辑");
  editorActions.append(outline, undo, redo, imageButton, productButton, editorMenu, closeDrawer);
  editorHeader.append(editorTitle, editorActions);
  const paperScroll = element("div", "energy-paper-scroll");
  const paper = element("article", "energy-paper");
  paper.setAttribute("aria-label", "合同能源管理项目前期方案");
  paper.tabIndex = 0;
  paperScroll.append(paper);
  const editorFooter = element("footer", "energy-editor-footer");
  const saveStatus = element("span", "energy-save-status");
  saveStatus.setAttribute("role", "status");
  const downloads = ["docx", "doc", "pdf"].map(format => {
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
  const paragraphEditors = new Map();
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
    const oldTitles = savedImageCaptions(record.snapshot?.state), newTitles = savedImageCaptions(snapshot.state);
    const oldOutline = record.snapshot?.state.outline || emptyEnergyOutline();
    const changesTo = (local, original) => Object.fromEntries(Object.entries(local).filter(([key, value]) => value !== original[key]));
    const values = { ...snapshot.state.values };
    if (preserveEdits) for (const id of new Set([...Object.keys(oldValues), ...Object.keys(record.values)])) {
      if (oldValues[id] === record.values[id]) continue;
      if (Object.hasOwn(record.values, id)) values[id] = record.values[id];
      else delete values[id];
    }
    record.values = values;
    const finance = { ...snapshot.state.financeValues };
    if (preserveEdits) for (const id of new Set([...Object.keys(oldFinance), ...Object.keys(record.financeValues)])) {
      if (oldFinance[id] === record.financeValues[id]) continue;
      if (Object.hasOwn(record.financeValues, id)) finance[id] = record.financeValues[id];
      else delete finance[id];
    }
    record.financeValues = finance;
    const edits = { ...snapshot.state.edits };
    if (preserveEdits) for (const id of new Set([...Object.keys(oldEdits), ...Object.keys(record.edits)])) {
      if (JSON.stringify(oldEdits[id]) === JSON.stringify(record.edits[id])) continue;
      if (Object.hasOwn(record.edits, id)) edits[id] = record.edits[id];
      else delete edits[id];
    }
    record.edits = edits;
    if (!preserveEdits || JSON.stringify(record.outline) === JSON.stringify(oldOutline)) record.outline = structuredClone(snapshot.state.outline || emptyEnergyOutline());
    record.imageCaptions = { ...newTitles, ...(preserveEdits ? Object.fromEntries(Object.entries(changesTo(record.imageCaptions, oldTitles)).filter(([id]) => Object.hasOwn(newTitles, id))) : {}) };
    record.historyGroup = null;
    record.snapshot = snapshot;
    record.dirty = preserveEdits && hasDraftChanges(record);
    record.calcSequence++;
  }

  function editorState(record) {
    return { values: { ...record.values }, financeValues: { ...record.financeValues }, edits: { ...record.edits }, outline: structuredClone(record.outline), imageCaptions: { ...record.imageCaptions } };
  }

  function hasDraftChanges(record) {
    const state = record.snapshot.state;
    return !sameEntries(record.values, state.values) || !sameEntries(record.financeValues, state.financeValues) ||
      !sameEntries(record.edits, state.edits) || JSON.stringify(record.outline) !== JSON.stringify(state.outline || emptyEnergyOutline()) ||
      !sameEntries(record.imageCaptions, savedImageCaptions(state));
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
    const scrollTop = paperScroll.scrollTop;
    draft[direction === "undo" ? "redo" : "undo"].push(editorState(draft));
    const edit = draft[direction].pop();
    // A separately removed image is not restored by a text-edit undo.
    edit.imageCaptions = { ...draft.imageCaptions, ...Object.fromEntries(Object.entries(edit.imageCaptions).filter(([id]) => Object.hasOwn(draft.imageCaptions, id))) };
    Object.assign(draft, edit, { historyGroup: null });
    draft.dirty = hasDraftChanges(draft);
    renderDocument();
    recalculate(draft);
    paperScroll.scrollTop = scrollTop;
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
    const suggest = active && !prompt.value && draft.snapshot.state.sources?.some(source => source.status === "processed");
    prompt.placeholder = suggest ? REPORT_SUGGESTION : PROMPT_PLACEHOLDER;
    promptHint.hidden = !suggest;
    if (suggest) prompt.setAttribute("aria-describedby", promptHint.id);
    else prompt.removeAttribute("aria-describedby");
    send.disabled = !active || !prompt.value.trim();
    attach.disabled = models.disabled = save.disabled = !active;
    openFinance.disabled = !draft?.snapshot?.finance;
    imageButton.disabled = productButton.disabled = editorMenu.disabled = !active;
    undo.disabled = !active || draft.undo.length === 0;
    redo.disabled = !active || draft.redo.length === 0;
    outline.disabled = !draft?.snapshot;
    renderStatus();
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
    for (const editor of paragraphEditors.values()) {
      const editable = active ? "plaintext-only" : "false";
      if (editor.getAttribute("contenteditable") !== editable) editor.setAttribute("contenteditable", editable);
    }
    for (const fields of fieldNodes.values()) for (const field of fields) {
      const editable = active && field.dataset.calculated !== "true" ? "plaintext-only" : "false";
      if (field.getAttribute("contenteditable") !== editable) field.setAttribute("contenteditable", editable);
      field.tabIndex = editable === "false" ? -1 : 0;
      field.setAttribute("aria-readonly", String(editable === "false"));
    }
    for (const choice of timeline.querySelectorAll(".energy-conflict-option")) choice.disabled = !active;
    for (const action of paper.querySelectorAll(".energy-exhibit-remove, .energy-image-caption-edit")) action.disabled = !active;
    if (financeOpen) financeUI.setStatus(draft);
  }

  function renderStatus() {
    status.classList.toggle("energy-error", Boolean(draft?.error));
    status.replaceChildren();
    const job = draft?.progressJob;
    const progress = job?.progress;
    if (progress && !draft.error) {
      const importing = job.type === "import";
      status.append(element("div", "energy-progress-label", importing ? importProgressLabel(progress) : chatProgressLabel(progress)));
      const total = importing ? progress.totalFiles : progress.totalChapters;
      const completed = importing ? progress.completedFiles : (progress.completedChapters ?? 0);
      const determinate = total > 0 && completed != null;
      if (!importing || determinate) {
        const meter = element("progress", "energy-progress-meter");
        meter.setAttribute("aria-label", importing ? "已处理文件数" : "方案处理进度");
        if (determinate) {
          meter.max = total;
          meter.value = completed;
        }
        status.append(meter);
        if (determinate) {
          const count = importing ? `已处理 ${completed}/${total} 份文件` : `已完成 ${completed}/${total} 章`;
          status.append(element("small", "energy-progress-count", count));
        }
      }
    } else if (draft?.error || draft?.pending || draft?.message || draft?.loading) {
      status.append(document.createTextNode(draft.error || draft.pending || draft.message || "正在载入方案…"));
    }
    if (draft?.error && !draft.loading && (!draft.snapshot || draft.refreshNeeded)) status.append(button("重新载入", "energy-button energy-quiet", () => void load(draft, true)));
  }

  function setProgress(record, job, progress) {
    if (record.progressJob !== job || JSON.stringify(job.progress) === JSON.stringify(progress)) return;
    job.progress = progress;
    if (draft === record && view === "office") renderStatus();
  }

  async function pollProgress(record, job) {
    if (job.controller.signal.aborted) return;
    if ((getWorkspace() || "") === record.workspace) {
      try {
        const { progress } = await api(linkURL(`${job.type}-progress`, record.workspace, { id: job.id }), { signal: job.controller.signal });
        if (progress) setProgress(record, job, progress);
      } catch {
        // Keep the last known progress. The corresponding POST reports the outcome.
      }
    }
    if (!job.controller.signal.aborted) job.timer = setTimeout(() => void pollProgress(record, job), PROGRESS_POLL_MS);
  }

  async function mutate(action, input, pending, prepare, job) {
    const record = draft;
    if (!record?.snapshot || record.pending || record.loading) return false;
    record.pending = pending;
    record.progressJob = job;
    record.error = record.message = "";
    syncControls();
    try {
      const extra = prepare ? await prepare(record) : {};
      if ((getWorkspace() || "") !== record.workspace) return false;
      const body = { revision: record.snapshot.state.revision, values: record.values, financeValues: record.financeValues, edits: record.edits, outline: record.outline, imageCaptions: record.imageCaptions, ...input, ...extra };
      const request = api(`/api/energy/${action}`, { method: "POST", body: JSON.stringify(body) });
      if (job) void pollProgress(record, job);
      const snapshot = await request;
      absorb(record, snapshot, snapshot.chatMode === "query");
      if (snapshot.chatMode === "query" && record.dirty) recalculate(record);
      if (snapshot.chatMode === "report" && draft === record && view === "office") {
        setDrawer(true);
        paperScroll.scrollTop = 0;
      }
      if (action === "save") record.message = "方案已保存。";
      return true;
    } catch (error) {
      record.error = error.message;
      record.refreshNeeded = error.status === 409;
      return false;
    } finally {
      if (job) {
        clearTimeout(job.timer);
        job.controller.abort();
        record.progressJob = undefined;
      }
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
    const fields = new Map(draft.snapshot?.template.fields.map(field => [field.id, field]));
    const financeConflicts = new Map((draft.snapshot?.finance?.conflicts || []).flatMap(conflict => {
      const field = conflict.proposalField || conflict.id;
      return fields.has(field) ? [[field, conflict]] : [];
    }));
    for (const [id, displays] of formulaNodes) {
      const formula = calculations[id];
      for (const { wrapper, summary, detail } of displays) {
        wrapper.hidden = !formula;
        if (!formula) continue;
        wrapper.classList.toggle("energy-formula-conflict", financeConflicts.has(id));
        const value = formulaValue(formula);
        const answer = value == null ? "待核" : `${value}${formula.unit && value !== "—" ? ` ${formula.unit}` : ""}`;
        summary.textContent = `${formula.label} ${answer}`;
        detail.replaceChildren(element("p", "", formula.expression));
        const inputs = value == null ? missingInputsFor(id, fields) : [];
        if (inputs.length) {
          detail.append(element("p", "", `需核对 ${inputs.map(key => fields.get(key).label).join("、")}`),
            button("填写参数", "energy-button energy-quiet", () => showParameters(inputs)));
        } else if (value == null) {
          detail.append(element("p", "", "请核对输入值和统计口径。"));
        }
      }
    }
    for (const [id, controls] of fieldNodes) for (const control of controls) {
      const calculated = control.dataset.calculated === "true";
      const value = calculated ? formulaValue(calculations[id]) : fieldValue(id);
      control.classList.toggle("energy-field-result", calculated);
      const conflict = financeConflicts.get(id);
      control.classList.toggle("energy-field-conflict", !!conflict);
      if (conflict) control.setAttribute("aria-invalid", "true");
      else control.removeAttribute("aria-invalid");
      const inputs = calculated && value == null ? missingInputsFor(id, fields) : [];
      const pendingHint = inputs.length ? `，待核 ${inputs.map(key => fields.get(key).label).join("、")}。双击填写所需参数。`
        : calculated && value == null ? "，待核。请检查输入值和统计口径。" : "";
      control.title = conflict ? `测算值 ${conflict.finance}` : `${control.getAttribute("aria-label")}${pendingHint}`;
      if (calculated || control !== document.activeElement) showFieldValue(control, value ?? "");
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

  function showFieldValue(control, value) {
    control.parentElement.toggleAttribute("data-empty", !value);
    if (control.textContent !== value || (!value && control.firstChild)) control.textContent = value;
  }

  function isCalculated(field) {
    return field.classification
      ? field.classification === "calculated"
      : Boolean(field.automatic || Object.hasOwn(draft.snapshot.calculations || {}, field.id));
  }

  function missingInputsFor(id, fields = new Map(draft.snapshot.template.fields.map(field => [field.id, field]))) {
    const missing = draft.snapshot.calculations?.[id]?.missing ?? [];
    return missing.filter(key => fields.has(key) && !isCalculated(fields.get(key)));
  }

  function fieldEditor(field) {
    const calculated = isCalculated(field);
    const slot = element("span", "energy-field-slot");
    slot.dataset.energySlot = field.id;
    slot.dataset.placeholder = calculated ? "「待核」" : `「${field.placeholder || field.label} 待输入」`;
    slot.setAttribute("contenteditable", "false");
    const control = element("span", "energy-field");
    control.setAttribute("role", "textbox");
    control.setAttribute("aria-label", `${field.label}${field.unit ? `（${field.unit}）` : ""}${calculated ? "（自动计算）" : "（待输入）"}`);
    control.title = control.getAttribute("aria-label");
    control.dataset.energyField = field.id;
    control.dataset.calculated = String(calculated);
    slot.append(control);
    showFieldValue(control, calculated ? formulaValue(draft.snapshot.calculations?.[field.id]) ?? "" : fieldValue(field.id));
    if (!fieldNodes.has(field.id)) fieldNodes.set(field.id, []);
    fieldNodes.get(field.id).push(control);
    if (calculated) control.addEventListener("dblclick", () => {
      const fields = missingInputsFor(field.id);
      if (fields.length) showParameters(fields);
    });
    const focusEmptyField = event => {
      if (control.getAttribute("contenteditable") !== "plaintext-only" || !slot.hasAttribute("data-empty")) return;
      event.preventDefault();
      control.focus({ preventScroll: true });
      window.getSelection()?.collapse(control, 0);
    };
    control.addEventListener("click", focusEmptyField);
    control.addEventListener("dblclick", focusEmptyField);
    control.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); control.blur(); }
    });
    const update = event => {
      event.stopPropagation();
      if (calculated || draft.pending) return;
      const text = (control.innerText ?? control.textContent).trim().slice(0, 3000);
      slot.toggleAttribute("data-empty", !text);
      if (event.isComposing || text === fieldValue(field.id)) return;
      const separateEdit = ["insertFromPaste", "insertFromDrop", "deleteByCut"].includes(event.inputType);
      rememberEdit(separateEdit ? null : control);
      draft.values[field.id] = text;
      draft.dirty = true;
      for (const peer of fieldNodes.get(field.id)) if (peer !== control) showFieldValue(peer, text);
      recalculate(draft);
      syncControls();
    };
    control.addEventListener("input", update);
    control.addEventListener("compositionend", update);
    control.addEventListener("blur", () => {
      if (draft.historyGroup === control) draft.historyGroup = null;
      const value = calculated ? formulaValue(draft.snapshot?.calculations?.[field.id]) ?? "" : fieldValue(field.id);
      showFieldValue(control, value);
    });
    return slot;
  }

  function renderParts(host, parts, fields) {
    host.replaceChildren();
    for (const part of parts) {
      if (typeof part === "string") {
        if (part) host.append(document.createTextNode(part));
      } else if (fields.has(part.field)) host.append(fieldEditor(fields.get(part.field)));
    }
  }

  function paragraphEdit(block, host, fields, heading) {
    paragraphEditors.set(block.id, host);
    host.dataset.energyEditText = block.id;
    const commit = (event, separateEdit = false) => {
      if ((event && event.target !== host) || event?.isComposing || draft.pending || draft.loading) return;
      const parts = editableParts(host);
      let value = parts.some(part => typeof part !== "string") ? parts : parts.join("");
      const previous = draft.edits[block.id];
      const original = heading ? energyHeadingTitle(block.parts.join("")) : block.parts;
      if (heading) value = energyHeadingTitle(typeof value === "string" ? value.replace(/\r?\n/g, " ") : "");
      const max = heading ? 200 : paragraphLimit;
      if (partLength(parts) > max) {
        const old = previous ?? original;
        renderParts(host, typeof old === "string" ? [old] : old, fields);
        window.getSelection()?.collapse(host, host.childNodes.length);
        return;
      }
      const normalized = atoms => typeof atoms === "string" ? [atoms] : atoms;
      const same = (a, b) => {
        const aParts = normalized(a), bParts = normalized(b);
        return (aParts.every(part => typeof part === "string") && bParts.every(part => typeof part === "string"))
          ? aParts.join("") === bParts.join("") : JSON.stringify(aParts) === JSON.stringify(bParts);
      };
      if (same(value, previous ?? original)) return;
      rememberEdit(separateEdit ? null : host);
      if (same(value, original)) delete draft.edits[block.id];
      else draft.edits[block.id] = value;
      if (heading) {
        if (headings.has(block.id)) headings.get(block.id).title = value;
        const option = [...outline.options].find(item => item.value === block.id);
        if (option) option.textContent = "　".repeat(heading.level - 1) + energyHeadingText({ ...heading, title: value });
      }
      draft.dirty = hasDraftChanges(draft);
      syncControls();
    };
    host.addEventListener("input", event =>
      commit(event, ["insertFromPaste", "insertFromDrop", "deleteByCut"].includes(event.inputType)));
    host.addEventListener("compositionend", commit);
    host.addEventListener("pointerdown", event => {
      if (!event.target.closest?.(".energy-field-slot") && draft.historyGroup === host) draft.historyGroup = null;
    });
    host.addEventListener("keydown", event => {
      if (heading && event.target === host && event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        host.blur();
      }
    });
    host.addEventListener("paste", event => {
      if (event.target !== host || host.getAttribute("contenteditable") !== "plaintext-only") return;
      const selection = window.getSelection();
      if (!selection?.rangeCount || !event.clipboardData) return;
      const range = selection.getRangeAt(0);
      if (!host.contains(range.startContainer) || !host.contains(range.endContainer)) return;
      const clipboard = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n").replaceAll("\0", "");
      const outsideSelection = partLength(editableParts(host)) - partLength(editableParts(range.cloneContents()));
      const plainText = (heading ? clipboard.replaceAll("\n", " ") : clipboard).slice(0, Math.max(0, (heading ? 200 : paragraphLimit) - outsideSelection));
      event.preventDefault();
      if (!plainText) return;
      const node = document.createTextNode(plainText);
      range.deleteContents();
      range.insertNode(node);
      selection.collapse(node, node.length);
      commit(null, true);
    });
    host.addEventListener("blur", () => {
      if (draft.historyGroup === host) draft.historyGroup = null;
      const value = draft.edits[block.id];
      if (heading && typeof value === "string" && host.textContent !== value) host.textContent = value;
    });
  }

  function paragraph(block, fields, heading, removed) {
    paragraphs.set(block.id, block);
    const style = heading ? `h${heading.level}` : block.style;
    const container = element("div", `energy-paragraph energy-${style}`);
    container.dataset.energyAnchor = block.id;
    anchors.set(block.id, container);
    const content = element(({ title: "h2", h1: "h3", h2: "h4", h3: "h5" })[style] || "p", "energy-paragraph-text");
    if (removed) {
      content.hidden = true;
    } else if (heading) {
      if (heading.number) content.append(document.createTextNode(`${heading.number} `));
      const title = element("span", "energy-heading-title", heading.title);
      content.append(title);
      paragraphEdit(block, title, fields, heading);
    } else {
      const parts = draft.edits[block.id] ?? block.parts;
      renderParts(content, typeof parts === "string" ? [parts] : parts, fields);
      paragraphEdit(block, content, fields);
    }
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

  function editorCaret() {
    const active = document.activeElement;
    const id = active?.dataset.energyEditText;
    const field = active?.dataset.energyField;
    if (!paper.contains(active) || !(id || field)) return null;
    const selection = window.getSelection();
    const offsetOf = (node, offset) => {
      if (!node || !active.contains(node)) return null;
      const prefix = document.createRange();
      prefix.selectNodeContents(active);
      prefix.setEnd(node, offset);
      return partLength(editableParts(prefix.cloneContents()));
    };
    return { id, field, index: fieldNodes.get(field)?.indexOf(active),
      anchor: offsetOf(selection?.anchorNode, selection?.anchorOffset),
      focus: offsetOf(selection?.focusNode, selection?.focusOffset) };
  }

  function restoreEditorCaret(caret) {
    if (!caret) return;
    const host = caret.id ? paragraphEditors.get(caret.id) : fieldNodes.get(caret.field)?.[caret.index];
    if (host?.getAttribute("contenteditable") !== "plaintext-only") return;
    host.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return;
    if (caret.anchor == null || caret.focus == null) {
      selection.collapse(host, host.childNodes.length);
      return;
    }
    const [anchorNode, anchorOffset] = editorPoint(host, caret.anchor);
    const [focusNode, focusOffset] = editorPoint(host, caret.focus);
    if (typeof selection.setBaseAndExtent === "function") {
      selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
    } else selection.collapse(focusNode, focusOffset);
  }

  function renderDocument() {
    const caret = editorCaret();
    paragraphs.clear();
    paragraphEditors.clear();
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
        for (const [rowIndex, cells] of block.rows.entries()) {
          const row = body.insertRow();
          for (const [columnIndex, blocks] of cells.entries()) {
            const [colSpan, rowSpan] = block.cellSpans?.[rowIndex]?.[columnIndex] ?? [1, 1];
            if (rowSpan === 0) continue;
            const cell = row.insertCell();
            if (colSpan > 1) cell.colSpan = colSpan;
            if (rowSpan > 1) cell.rowSpan = rowSpan;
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
    restoreEditorCaret(caret);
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
    const field = (node?.nodeType === 1 ? node : node?.parentElement)?.closest("[data-energy-field]");
    return { after: owner?.dataset.energyAnchor || selectionAfter || lastAnchor || last, selectionAfter,
      result: field?.dataset.calculated === "true" ? field.dataset.energyField : null,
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
    const inputs = placement.result ? missingInputsFor(placement.result) : [];
    const choices = [
      ["新增标题", () => editHeading(placement.after)],
      ...(heading ? [
        ["编辑标题", () => editParagraph(placement.after)],
        ...(heading.custom ? [["调整标题级别", () => editHeading(placement.after, heading)]] : []),
        ["删除标题", () => removeHeading(placement.after)],
      ] : []),
      ["插入图片", () => pickImages(placement.after)],
      ["绘制表格", () => showGraphic("table", placement), !placement.selection],
      ["绘制图表", () => showGraphic("chart", placement), !placement.selection],
      ["编辑段落", () => editParagraph(placement.after), Boolean(heading) || !paragraphs.has(placement.after)],
      ...(Object.hasOwn(draft.edits, placement.after) && paragraphs.has(placement.after)
        ? [["恢复模板文字", () => restoreParagraph(placement.after)]] : []),
      ...(inputs.length ? [["填写所需参数", () => showParameters(inputs)]] : []),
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
    draft.dirty = hasDraftChanges(draft);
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
    const fields = draft.snapshot.template.fields.filter(field => !isCalculated(field) && (ids ? ids.includes(field.id) : !fieldNodes.has(field.id)));
    const conflicts = new Map((draft.snapshot.finance?.conflicts || []).map(conflict => [conflict.proposalField || conflict.id, conflict]));
    const form = element("form", "energy-modal-form");
    const items = element("div", "energy-parameters");
    const inputs = new Map();
    if (!fields.length) items.append(element("p", "", "这里没有需要填写的参数。"));
    for (const field of fields) {
      const label = element("label", "energy-parameter");
      const input = element("textarea", "energy-modal-input");
      input.rows = 1;
      input.maxLength = 3000;
      input.value = fieldValue(field.id);
      input.placeholder = field.placeholder || "待输入";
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
    const host = paragraphEditors.get(id);
    if (!host || host.getAttribute("contenteditable") !== "plaintext-only") return;
    host.focus({ preventScroll: true });
    host.scrollIntoView({ block: "nearest" });
    window.getSelection()?.collapse(host, host.childNodes.length);
  }

  function restoreParagraph(id) {
    if (!Object.hasOwn(draft.edits, id)) return;
    rememberEdit();
    delete draft.edits[id];
    applyEditorChange(id);
    editParagraph(id);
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
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key === "Tab" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !prompt.value && !promptHint.hidden) {
      event.preventDefault();
      prompt.setRangeText(REPORT_SUGGESTION, 0, 0, "end");
      prompt.dispatchEvent(new window.Event("input", { bubbles: true }));
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!send.disabled) composer.requestSubmit();
    }
  });
  models.addEventListener("change", () => { draft.model = models.value; });
  composer.addEventListener("submit", async event => {
    event.preventDefault();
    if (send.disabled) return;
    const message = prompt.value.trim(), record = draft;
    const job = { type: "chat", id: crypto.randomUUID(), controller: new AbortController(), progress: { phase: "preparing" } };
    if (!await mutate("chat", { chatId: job.id, message, after: lastAnchor, model: models.value || undefined }, "正在处理方案…", undefined, job)) return;
    if (record.prompt.trim() === message) record.prompt = "";
    if (draft === record) { prompt.value = record.prompt; syncControls(); }
  });
  documents.addEventListener("change", () => {
    const files = Array.from(documents.files);
    documents.value = "";
    if (!files.length) return;
    const totalFiles = files.length;
    const job = { type: "import", id: crypto.randomUUID(), controller: new AbortController(), progress: { phase: "preparing", totalFiles, fileIndex: 1, fileName: files[0].name } };
    void mutate("import", { importId: job.id, model: models.value || undefined }, "正在提取调研资料…", async (record) => {
      const packed = await uploadFiles(files, false, (file, fileIndex) =>
        setProgress(record, job, { phase: "preparing", totalFiles, fileIndex, fileName: file.name }));
      setProgress(record, job, { phase: "uploading", totalFiles });
      return { files: packed };
    }, job);
  });
  imageFile.addEventListener("change", () => {
    const files = Array.from(imageFile.files), placement = imagePlacement;
    imageFile.value = "";
    imagePlacement = undefined;
    if (files.length && placement?.draft === draft) void mutate("media", { after: placement.after }, "正在插入图片…", async () => ({ files: await uploadFiles(files, true) }));
  });
  paper.addEventListener("click", event => { lastAnchor = anchorOf(event.target)?.dataset.energyAnchor || lastAnchor; });
  paper.addEventListener("beforeinput", event => {
    if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return;
    event.preventDefault();
    stepEditorHistory(event.inputType === "historyUndo" ? "undo" : "redo");
  });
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
