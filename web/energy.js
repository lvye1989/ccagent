import { bindSplitPane } from "./split-pane.js";
import { emptyEnergyOutline, energyHeadingText, energyHeadingTitle, energyImageCaptions, energyOutlineEntries } from "./energy-outline.js";
import { createEnergyFinanceUI } from "./energy-finance.js";
import { renderEnergySurvey } from "./energy-survey.js";
import { renderEnergyLibrary } from "./energy-library.js";
import { createEnergyDatabasePanels, measureEnergyResponse } from "./energy-database.js";
import { attachCardRecommendations } from "./energy-learning.js";
import { createEnergyRainwaterCard } from "./energy-rainwater.js";
import { createEnergyWaterSavingCard } from "./energy-water-saving.js";
import { createEnergyLightingOptimizationCard } from "./energy-lighting-optimization.js";
import { createEnergyMonitoringPlatformCard } from "./energy-monitoring-platform.js";
import { createEnergySolarPvCard } from "./energy-solar-pv.js";
import { createEnergyTransformerEfficiencyCard } from "./energy-transformer-efficiency.js";
import { showWeatherDownload } from "./energy-weather.js";

const OFFICE_BUILDING = { id: "office", entryLabel: "办公楼合同能源管理" };
const BUILDING_ICONS = new Map([
  ["office", "office"], ["education", "school"], ["healthcare", "hospital"],
  ["commercial", "store"], ["venue", "venue"], ["industrial", "factory"],
]);
const BUILDING_TYPE_ID = /^[a-z][a-z0-9-]{0,39}$/u;
const ICONS = {
  office: '<path d="M3 21h18M6 21V4h12v17M9 8h1m4 0h1m-6 4h1m4 0h1m-6 4h1m4 0h1m-4 5v-2h2v2"/>',
  hospital: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M12 8v7m-3.5-3.5h7M9 21v-3h6v3"/>',
  school: '<path d="m2 9 10-5 10 5-10 5-10-5zm5 3v5c2 2 8 2 10 0v-5m5-3v6"/>',
  factory: '<path d="M3 21V9l6 4V8l6 4V4h4l2 17H3zm4-4h1m4 0h1m4 0h1"/>',
  store: '<path d="M3 10l2-6h14l2 6v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0zm2 5v6h14v-6m-9 6v-4h4v4m-5-9 1-8m5 8-1-8"/>',
  venue: '<path d="M3 11a9 4 0 0 1 18 0v4a9 4 0 0 1-18 0zm0 0a9 4 0 0 0 18 0M8 15v3m4-2v3m4-4v3M8 4v3m8-3v3"/>',
  history: '<path d="M4 7v5h5m-5-1a8 8 0 1 1 2 6m6-9v4l3 2"/>',
  bolt: '<path d="m13 2-8 12h6l-1 8 9-12h-6z"/>',
  back: '<path d="m14 6-6 6 6 6"/>',
  forward: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16m3-11h1m-1 3h1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  upload: '<path d="M8 12.5 14.5 6a3 3 0 0 1 4.2 4.2l-8 8a4.5 4.5 0 0 1-6.4-6.4l8-8"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
};
const REPORT_SUGGESTION = "请根据调研资料生成报告";
const STUDY_PROMPT = "请根据项目资料分析用能现状和问题，提出改造措施。在相同约束下开展多目标方案比选，分别比较全投资和资本金 NPV、IRR、静态和动态回收期、总投资、年减碳量及综合评分。说明取舍和待核数据，生成改造报告。";
const SURVEY_SEARCH_SUGGESTION = "请联网搜索补齐调研报告中的项目地点和区域";
const PROMPT_PLACEHOLDER = `上传调研资料后，输入「${REPORT_SUGGESTION}」，或直接修改、查询指定内容`;
const ADMIN_MESSAGES = { proposal: "仅管理员可以进入编辑方案", finance: "仅管理员可以进入投资运营测算" };
const ENERGY_TOOLS = [
  { action: "water-saving", field: "waterSaving", name: "节水改造投资比选", description: "比较冲厕、检漏和节水水嘴改造的工程量、节水量及投资。", pending: "正在打开节水改造参数卡…" },
  { action: "rainwater", field: "rainwater", name: "雨水回用测算", description: "根据降雨、汇水面积和用水需求测算年回用量、设备数量及投资。", pending: "正在打开雨水回用参数卡…" },
  { action: "lighting-optimization", field: "lightingOptimization", name: "照明系统优化工具", description: "测算照明改造节电与投资，或求解达到节电目标的最低投资组合。", pending: "正在打开照明优化参数卡…" },
  { action: "monitoring-platform", field: "monitoringPlatform", name: "能源监测平台系统", description: "复核计量配备率、点位缺口和监测平台投资。", pending: "正在打开监测平台参数卡…" },
  { action: "solar-pv", field: "solarPv", name: "分布式光伏测算", description: "测算屋顶、地面和建筑墙面光伏的分项投资、预计发电量及自用电量。", pending: "正在打开光伏测算参数卡…" },
  { action: "transformer-efficiency", field: "transformerEfficiency", name: "变压器能效提升测算", description: "复算变压器损耗、节电量、折标煤及减碳量，核对审计值和购电计量边界。", pending: "正在打开变压器能效参数卡…" },
];
const ENERGY_REPORT_TOOL = {
  name: "合同能源报告编排工具",
  description: "根据调研资料生成报告草稿，核对预检清单后可正式出件。",
  command: "请调用合同能源报告编排工具（EnergyReportCompose），根据当前任务的调研资料生成 Word 草稿。请启用项目叙事（narrative=true），并说明预检中仍需补齐的项目。",
};
const ATTACHMENT_LIMIT = 16 * 1024 * 1024;
const IMAGE_LIMIT = 8 * 1024 * 1024;
const PROGRESS_POLL_MS = 1000;
const PROPOSAL_SYNC_MS = 10000;
const DEFAULT_ENERGY_TASK = { id: "default", title: "原有任务" };

export function isEnergyTaskLinkId(value) {
  return value === DEFAULT_ENERGY_TASK.id || typeof value === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u.test(value);
}
const ATTACHMENT_TYPES = ".doc,.docx,.pdf,.md,.txt,.csv,.xlsx,.json,.mp3,.wav,.m4a,.mp4,.ogg,.webm,.flac,.jpg,.jpeg,.png";
const FORMATTED_NUMBER = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const FORMATTED_MONEY = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const FORMATTED_RATE = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const transformerDeviceFields = ["transformerOldModel", "transformerNewModel", "transformerCapacity"];
const transformerLoadFields = ["transformerLoadPct", "transformerActualKva"];
const transformerProjectFields = new Set(["transformerModel", "transformerCount", "transformerTotalCapacity", "transformerInvestment"]);
const conditionalDefaultInputs = new Map([
  ["rainRunoffCoefficient", "rainCatchmentRoofType"],
  ["rainFirstFlushM3", "rainConnectedRoofM2"],
  ["waterSavingFaucetAfterLpm", "waterSavingFaucetSpecification"],
]);
const conditionalDefaultFields = new Set([...conditionalDefaultInputs.keys(), ...conditionalDefaultInputs.values()]);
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

function taskURL(record, path = "", values = {}, includeWorkspace = false) {
  const query = new URLSearchParams(values);
  if (includeWorkspace && record.workspace) query.set("workspace", record.workspace);
  if (record.taskId !== "default") query.set("task", record.taskId);
  const resource = path ? `/api/energy/${path}` : "/api/energy";
  return query.size ? `${resource}?${query}` : resource;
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
  if (phase === "searching") return "正在联网核对项目地点和区域资料…";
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

export function createEnergyUI({ root, api, getWorkspace, getModels, getSelectedModel, agent }) {
  const drafts = new Map();
  const taskCatalogs = new Map();
  let buildingTypes = new Map([[OFFICE_BUILDING.id, OFFICE_BUILDING]]);
  let buildingTypesLoading, buildingTypesLoaded = false, activeBuildingType = OFFICE_BUILDING.id;
  const category = element("section", "energy-category");
  const categoryHeading = element("h1", "", "彩云间合同能源管理");
  categoryHeading.id = "energy-category-title";
  category.setAttribute("aria-labelledby", categoryHeading.id);
  const categoryContent = element("div", "energy-category-content");
  const categoryHeader = element("header", "energy-category-header");
  categoryHeader.append(categoryHeading, element("p", "", "选择项目类型"));
  const picks = element("div", "energy-category-grid");
  const categoryError = element("p", "energy-category-status");
  categoryError.setAttribute("role", "status");
  categoryError.hidden = true;
  categoryContent.append(categoryHeader, picks, categoryError);
  category.append(categoryContent);
  renderBuildingTypes();

  const office = element("div", "energy-workbench hidden");
  const bar = element("header", "energy-bar");
  const heading = element("div", "energy-workspace-heading");
  const back = button("", "energy-icon-button", () => void openCategory(activeBuildingType), "back");
  back.setAttribute("aria-label", "返回项目类型");
  const newTask = button("新任务", "energy-button energy-new-task", () => void changeTask(), "plus");
  newTask.title = `新建${OFFICE_BUILDING.entryLabel}任务`;
  const taskPicker = element("div", "energy-task-picker");
  const taskToggle = button("", "energy-button energy-task-select", () => {
    if (taskList.hidden) openTaskList();
    else closeTaskList(true);
  });
  const taskLabel = element("span");
  taskToggle.append(taskLabel, icon("down"));
  taskToggle.setAttribute("aria-label", `切换${OFFICE_BUILDING.entryLabel}任务`);
  taskToggle.setAttribute("aria-expanded", "false");
  const taskList = element("div", "energy-task-list");
  taskList.id = "energy-task-list";
  taskList.hidden = true;
  taskList.setAttribute("role", "group");
  taskList.setAttribute("aria-label", `${OFFICE_BUILDING.entryLabel}任务列表`);
  taskToggle.setAttribute("aria-controls", taskList.id);
  const taskContext = element("div", "energy-context energy-task-context hidden");
  taskContext.setAttribute("role", "menu");
  taskContext.setAttribute("aria-label", "任务操作");
  taskPicker.append(taskToggle, taskList);
  const draftTitle = element("h1", "", OFFICE_BUILDING.entryLabel);
  heading.append(back, draftTitle, newTask, taskPicker);
  const openDrawer = button("编辑方案", "energy-button", () => void openAdminPanel("proposal"), "panel");
  openDrawer.setAttribute("aria-controls", "energy-drawer");
  const openDatabase = button("数据库", "energy-button", () => setDatabase(databasePage ? null : "survey"));
  openDatabase.setAttribute("aria-controls", "energy-database");
  const openFinance = button("投资运营测算", "energy-button", () => {
    if (financeOpen) setFinance(false);
    else void openAdminPanel("finance");
  });
  openFinance.setAttribute("aria-controls", "energy-finance");
  openFinance.setAttribute("aria-pressed", "false");
  const barActions = element("div", "energy-bar-actions");
  barActions.append(openFinance, openDrawer, openDatabase);
  bar.append(heading, barActions);

  const work = element("div", "energy-work");
  const editorResizer = element("div", "column-resizer energy-editor-resizer");
  editorResizer.tabIndex = 0;
  editorResizer.setAttribute("role", "separator");
  editorResizer.setAttribute("aria-label", "调整方案编辑栏宽度");
  editorResizer.setAttribute("aria-controls", "energy-drawer");
  editorResizer.setAttribute("aria-orientation", "vertical");
  const conversation = element("section", "energy-conversation");
  if (agent) conversation.classList.add("energy-native-conversation");
  conversation.setAttribute("aria-label", "合同能源对话");
  const agentHost = element("div", "energy-agent-host hidden");
  const activity = element("section", "energy-workbench-activity");
  activity.setAttribute("aria-label", "任务资料与参数卡");
  activity.tabIndex = -1;
  const activityHeader = element("header", "energy-workbench-activity-head");
  const closeActivity = button("", "energy-icon-button", () => {
    if (!draft) return;
    draft.activityOpen = false;
    syncActivity();
    agent?.focus();
  }, "close");
  closeActivity.setAttribute("aria-label", "关闭任务资料与参数卡");
  activityHeader.append(element("h2", "", "任务资料与参数卡"), closeActivity);
  const timeline = element("div", "energy-timeline");
  timeline.setAttribute("role", "log");
  timeline.setAttribute("aria-live", "polite");
  const dock = element("div", "energy-dock");
  const status = element("div", "energy-status");
  status.setAttribute("role", "status");
  const composer = element("form", "energy-composer");
  const prompt = element("textarea", "energy-prompt");
  prompt.rows = 2;
  prompt.maxLength = agent ? 50000 : 8000;
  prompt.placeholder = PROMPT_PLACEHOLDER;
  prompt.setAttribute("aria-label", "方案指令");
  const promptHint = element("small", "energy-prompt-hint", "按 Tab 确认建议");
  promptHint.id = "energy-prompt-hint";
  promptHint.hidden = true;
  const controls = element("div", "energy-compose-actions");
  const toolPicker = element("div", "energy-tool-picker");
  const toolMenu = element("div", "energy-tool-menu");
  toolMenu.id = "energy-tool-menu";
  toolMenu.hidden = true;
  toolMenu.setAttribute("role", "menu");
  toolMenu.setAttribute("aria-label", "合同能源工具");
  const toolToggle = button("", "energy-icon-button energy-tool-toggle", () => {
    if (toolMenu.hidden) openToolMenu();
    else closeToolMenu(true);
  }, "plus");
  toolToggle.setAttribute("aria-label", "合同能源工具");
  toolToggle.setAttribute("aria-haspopup", "menu");
  toolToggle.setAttribute("aria-expanded", "false");
  toolToggle.setAttribute("aria-controls", toolMenu.id);
  const toolItems = ENERGY_TOOLS.map(({ action, name, description, pending }) => {
    const option = button("", "energy-tool-item", () => {
      closeToolMenu(true);
      if (draft?.snapshot) void mutate(action, { op: "start" }, pending);
    });
    option.setAttribute("role", "menuitem");
    option.setAttribute("aria-label", name);
    option.tabIndex = -1;
    const info = element("span", "energy-tool-description", description);
    info.id = `energy-tool-${action}-description`;
    option.setAttribute("aria-describedby", info.id);
    option.append(element("strong", "", name), info);
    return option;
  });
  toolMenu.append(...toolItems);
  toolPicker.append(toolToggle, toolMenu);
  const attach = button("上传调研资料", "energy-button energy-quiet", () => documents.click(), "upload");
  const archiveLabel = element("label", "energy-archive-choice");
  const archiveChoice = element("input");
  archiveChoice.type = "checkbox";
  archiveChoice.addEventListener("change", () => { if (draft) draft.archiveUploads = archiveChoice.checked; });
  archiveLabel.append(archiveChoice, document.createTextNode("同时加入数据检索"));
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
  controls.append(toolPicker, attach, models, send);
  composer.append(prompt, promptHint, archiveLabel, controls, documents);
  const surveyActions = element("div", "energy-chat-survey-actions");
  if (agent) {
    surveyActions.append(archiveLabel, attach);
    activity.append(activityHeader, timeline, surveyActions);
  }
  dock.append(status, ...(agent ? [documents] : [composer]));
  conversation.append(agentHost, agent ? activity : timeline, dock);

  const drawer = element("aside", "energy-drawer hidden");
  drawer.id = "energy-drawer";
  drawer.setAttribute("aria-label", "方案编辑");
  const editorHeader = element("header", "energy-editor-head");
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
  const editorMenu = button("⋯", "energy-icon-button", event => showContext(event.currentTarget, selectedPlacement()));
  editorMenu.setAttribute("aria-label", "方案编辑操作");
  editorMenu.setAttribute("aria-haspopup", "menu");
  const closeDrawer = button("", "energy-icon-button", () => setDrawer(false), "close");
  closeDrawer.setAttribute("aria-label", "关闭方案编辑");
  editorActions.append(outline, undo, redo, imageButton, editorMenu, closeDrawer);
  editorHeader.append(element("h2", "", "方案编辑"), editorActions);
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
  const reloadForSave = button("载入最新版本", "energy-button energy-quiet", () => void load(draft, true));
  reloadForSave.hidden = true;
  editorFooter.append(saveStatus, reloadForSave, ...downloads.map(([, anchor]) => anchor), save);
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

  const database = element("section", "energy-database hidden");
  database.id = "energy-database";
  database.setAttribute("aria-label", "合同能源数据库");
  const databaseNav = element("nav", "energy-database-nav");
  databaseNav.setAttribute("aria-label", "数据库栏目");
  const databasePages = [
    ["survey", "调研报告", "energy-survey-host"],
    ["measures", "技术措施库", ""],
    ["library", "数据检索", "energy-data-search"],
    ["baseline", "项目数据包与基线核定", ""],
    ["study", "多目标比选", ""],
    ["heatSource", "热源比选", ""],
    ["portfolio", "组合与方案审定", ""],
    ["mv", "实施核验与结算", ""],
    ["feedback", "数据回流与学习", ""],
  ];
  const searchPages = [
    ["library", "资料检索", "energy-library-host"],
    ["processing", "数据处理", ""],
    ["products", "产品库", ""],
    ["coefficients", "通用系数参数库", ""],
    ["weather", "气象数据", ""],
    ["rainfall", "降水数据", ""],
  ];
  function routeTabs(pages, navigation, nested = false) {
    return new Map(pages.map(([key, label, className]) => {
      const host = element("div", `energy-database-host ${className}`.trim());
      host.id = `energy-database-${nested && key === "library" ? "archive" : key}`;
      host.hidden = true;
      const tab = button(label, nested ? "energy-button" : "energy-button energy-database-nav-item", () => setDatabase(key));
      tab.setAttribute("aria-controls", host.id);
      navigation.append(tab);
      return [key, { host, tab }];
    }));
  }
  const databaseItems = routeTabs(databasePages, databaseNav);
  const searchNav = element("nav", "energy-data-search-nav");
  searchNav.setAttribute("aria-label", "数据检索栏目");
  const searchItems = routeTabs(searchPages, searchNav, true);
  databaseItems.get("library").host.append(searchNav, ...[...searchItems.values()].map(({ host }) => host));
  const closeDatabase = button("", "energy-icon-button", () => setDatabase(null), "close");
  closeDatabase.setAttribute("aria-label", "关闭数据库");
  const databaseHeader = element("header", "energy-database-header");
  const feedbackFormat = element("select", "energy-modal-input");
  feedbackFormat.setAttribute("aria-label", "回流数据下载格式");
  for (const [value, title] of [["xlsx", "Excel"], ["json", "JSON"]]) {
    feedbackFormat.append(Object.assign(element("option", "", title), { value }));
  }
  const formatLabel = element("label", "energy-feedback-format", "回流数据下载 ");
  formatLabel.append(feedbackFormat);
  databaseHeader.append(element("h2", "", "数据库"), formatLabel, closeDatabase);
  const databaseContent = element("div", "energy-database-content");
  databaseContent.append(...[...databaseItems.values()].map(({ host }) => host));
  const databaseBody = element("div", "energy-database-body");
  databaseBody.append(databaseNav, databaseContent);
  database.append(databaseHeader, databaseBody);
  const surveyHost = databaseItems.get("survey").host;
  const libraryHost = searchItems.get("library").host;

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
      if (id === "annualIncrementalOpexWan") {
        draft.values[id] = value;
        delete draft.financeValues[id];
      } else if (value.trim()) draft.financeValues[id] = value;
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
  const databasePanels = createEnergyDatabasePanels({
    persistStudyDraft:true,
    api,
    getWorkspace,
    request: (record, resource, params = {}, body, signal) => api(taskURL(record, resource, params, body === undefined),
      body === undefined ? { signal } : { method: "POST", body: JSON.stringify(body), signal }),
    openModal,
    closeModal: form => { if (modalBody.contains(form)) modal.close(); },
    canInteract: record => currentOffice(record) && !record.pending && !record.loading,
    canViewSurveyConflictMetrics: record => Boolean(record.adminSurface),
    canRecordCustomerOutcome: record => Boolean(record.adminSurface),
    getTaskTitle: record => tasksFor(record.workspace).entries.find(task => task.id === record.taskId)?.title,
    afterLearning: async record => { if (currentOffice(record)) await load(record, true); },
    measureSurvey(record, field) {
      if (!currentOffice(record)) return;
      record.surveyEditing = true;
      record.surveyTransferMessage = "诊断待核 · " + field.label + "。请核对后保存，再返回技术措施库重新诊断。";
      setDatabase("survey", true);
      const filter = surveyHost.querySelector('input[type=search]');
      if (filter) { filter.value = ""; filter.dispatchEvent(new Event("input")); }
      const input = document.getElementById("energy-survey-field-" + field.id);
      const box = input?.closest("details");
      if (box) box.open = true;
      input?.scrollIntoView?.({block:"center"});
      input?.focus();
    },
    measureComplete(record, item) {
      if (!currentOffice(record) || !agent || record.dirty) return;
      const ids = item.fields.filter(f=>f.state==="待补").map(f=>f.id);
      setDatabase(null);
      void agent.send("请调用 EnergySurveyComplete 从本任务已启用资料补齐 " + item.code + " 的空白调研字段。仅查 fieldIds " + JSON.stringify(ids) + "，由我复核后再写入。");
    },
    measureRoute(record, item, revision) {
      if (!currentOffice(record) || record.pending || record.loading || record.dirty) return;
      const tool = ENERGY_TOOLS.find(entry=>entry.action===item.card);
      if (record.snapshot?.state.revision!==revision) {
        record.error="项目已更新，请重新诊断。";
        setDatabase(null); syncControls(); return;
      }
      if (!tool) {
        if (item.code==="H-01" && agent) {
          setDatabase(null);
          void agent.send("请用 EnergyProjectContext 读取当前任务基线并核对 H-01 气候补偿的实测与计费条件，列出 HeatingClimateCompensation 的待补参数，暂不测算。");
        } else setDatabase(item.directions.includes("heat-source") ? "heatSource" : "study",true);
        return;
      }
      setDatabase(null);
      const current=record.snapshot?.[tool.field];
      if (current && ["choose","review"].includes(current.status)) revealActivity();
      else void mutate(tool.action, {op:"start"}, tool.pending, undefined, undefined, false, true);
    },
    async afterCoefficientFill(record, result) {
      if (!currentOffice(record)) return;
      await load(record, true);
      if (!currentOffice(record) || databasePage !== "coefficients") return;
      record.surveyTransferMessage = record.snapshot?.state.revision >= result.revision
        ? "已从通用系数参数库填入 " + result.applied + " 项并更新公式。请核对后保存调研报告。"
        : "系数已写入，请刷新工作台查看调研报告。";
      setDatabase("survey", true);
    },
    async afterProcessingSend(record, result) {
      const stillProcessing = () => currentOffice(record) && databasePage === "processing";
      const refreshed = () => !record.error && record.snapshot?.state.revision >= result.revision;
      if (!stillProcessing()) return;
      await load(record, true);
      if (stillProcessing() && !refreshed()) await load(record, true);
      if (!stillProcessing()) return;
      if (!refreshed()) throw new Error("数据已保存，但调研报告暂未刷新。请再次点击「发送至调研报告」重试。");
      const kept = result.alreadyPresent + result.skippedExisting;
      const pendingReview = result.skippedUnverified + result.skippedConflict;
      const summarize = (...reasons) => {
        const labels = [...new Set((result.skippedFields ?? []).filter(field => reasons.includes(field.reason)).map(field => field.label))];
        return labels.length > 4 ? `${labels.slice(0, 4).join("、")}等 ${labels.length} 项` : labels.join("、");
      };
      const years = summarize("year_conflict", "year_missing");
      const unverified = summarize("unverified", "field_conflict");
      record.surveyTransferMessage = [`已补填 ${result.applied} 项。`, kept ? `已保留 ${kept} 项现有值。` : "",
        pendingReview ? `${pendingReview} 项待核对。` : "", years ? `请核对 ${years} 的账期。` : "",
        unverified ? `请在数据处理中核对 ${unverified}。` : "", record.dirty ? "当前未保存的编辑仍在。" : ""].join("");
      setDatabase("survey", true);
    },
    async afterProcessingImport(record, { item }, message) {
      const stillProcessing = () => currentOffice(record) && databasePage === "processing";
      if (!stillProcessing()) return;
      const state = libraryState(record);
      if (state.request) await state.request.catch(() => {});
      if (!stillProcessing()) return;
      if (item) state.items = [item, ...state.items.filter(entry => entry.id !== item.id)];
      Object.assign(state, { query: "", results: null, graph: null, notice: message,
        searchRetrieval: undefined, catalogRetrieval: undefined, searchUnavailable: undefined });
      setDatabase("library", true);
    },
    afterBaseline: async record => { if (currentOffice(record)) await load(record, true); },
    launchPortfolio(record) {
      if (!agent || !currentOffice(record)) return;
      setDatabase(null);
      void agent.send("请核对本任务的已签认基线、启用方向和工程参数。使用正式组合候选工作流生成可审定的候选版本。预算、回收期、分析年限、项目报价或工程依据缺失时，请逐项列明待确认信息。");
    },
    launchAudit(record, file) {
      if (currentOffice(record)) setDatabase("study", { audit: true, file });
    },
    downloadComposedStudy(record, id, signal) {
      return this.downloadStudy(record, undefined, undefined, signal, false, id);
    },
    async downloadStudy(record, fingerprint, objective, signal, contract = false, reportId) {
      if (!currentOffice(record)) throw new Error("任务已切换，请重新选择方案。");
      const address = reportId ? taskURL(record, "database/projects/report-output", { id: reportId, format: "docx" }, true)
        : taskURL(record, "database/portfolio/study/export", { fingerprint, objective, ...(contract && { contract: "1" }) }, true);
      return this.downloadFile(record, address, signal, "报告生成失败，请刷新比选结果后重试。");
    },
    rsiAnalysis(record, projectId, snapshot, signal, command) {
      if (!currentOffice(record) || !record.adminSurface) throw new Error("请先进入编辑方案。");
      const query = new URLSearchParams({ workspace: record.workspace });
      if (projectId) query.set("projectId", projectId);
      if (snapshot) { query.set("snapshot", snapshot); query.set("format", "xlsx"); }
      const url = "/api/energy/rsi/analysis?" + query;
      if (command) return api(url, { signal, method: "POST", body: JSON.stringify(command) });
      return snapshot ? this.downloadFile(record, url, signal, "分析下载失败，请刷新看板。") : api(url, { signal });
    },
    downloadFeedbackView(record, resource, params = {}) {
      if (!currentOffice(record)) throw new Error("任务已切换，请重新下载。");
      const url = taskURL(record, resource, { ...params, download: "1", format: feedbackFormat.value }, true);
      return this.downloadFile(record, url, new AbortController().signal, "回流记录下载失败。");
    },
    downloadOutcomes(record, id, detailed, signal) {
      if (!currentOffice(record) || detailed && !record.adminSurface) throw new Error("请重新打开当前项目。");
      const route = detailed ? "database/mv/actuals" : "database/mv/download";
      return this.downloadFile(record, taskURL(record, route, { ...(id && { id }), format: feedbackFormat.value }, true), signal, "回流数据下载失败。");
    },
    downloadRsi(record, signal, actualOnly = false) {
      if (!currentOffice(record) || !record.adminSurface) throw new Error("请先进入编辑方案。");
      const params = new URLSearchParams({ workspace: record.workspace, format: feedbackFormat.value });
      if (actualOnly) params.set("origin", "actual");
      return this.downloadFile(record, "/api/energy/rsi/samples?" + params, signal, "样本导出失败。");
    },
    downloadFeedback(record, params, signal) {
      if (!currentOffice(record)) throw new Error("任务已切换，请重新打开回流日志。");
      return this.downloadFile(record, taskURL(record, "database/feedback", params, true), signal, "日志导出失败，请刷新后重试。");
    },
    async downloadFile(record, address, signal, errorMessage) {
      const response = await fetch(address, { signal, cache: "no-store" });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const message = body?.error?.message ?? body?.message ?? body?.error;
        throw new Error(typeof message === "string" ? message : errorMessage);
      }
      const blob = await response.blob();
      signal.throwIfAborted();
      if (!currentOffice(record)) throw new Error("任务已切换，请重新下载。");
      const filename = response.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)/iu)?.[1];
      if (!blob.size || !filename) throw new Error("未收到有效的文件，请重新下载。");
      const link = element("a");
      link.download = decodeURIComponent(filename);
      const url = URL.createObjectURL(blob);
      link.href = url;
      try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 60000); }
    },
    downloadPortfolio(record, id) {
      if (!currentOffice(record)) return;
      const link = element("a");
      link.href = taskURL(record, "database/portfolio/export", { id }, true);
      link.download = "";
      link.click();
    },
    onInsert: async (record, after, productId) => {
      if (!currentOffice(record)) return;
      setDatabase(null);
      await mutate("product", { after, productId }, "正在插入产品…");
    },
  });
  office.append(bar, work, database, financeUI.panel, taskContext, modal);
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

  let draft, view = "closed", imagePlacement, lastAnchor, contextOrigin, taskContextOrigin, agentRecord;
  let taskEntry = 0;
  let drawerOpen = false, financeOpen = false, databasePage = null, productPlacement;
  let lastAdminRequest;
  let composing = false;
  const paragraphs = new Map();
  const paragraphEditors = new Map();
  const headings = new Map();
  const anchors = new Map();
  const fieldNodes = new Map();
  const formulaNodes = new Map();
  let editorsEnabled;

  function renderBuildingTypes() {
    const focused = picks.contains(document.activeElement) ? document.activeElement.dataset.energyType : null;
    const retired = buildingTypesLoaded ? [...new Set(tasksFor(getWorkspace() || "").entries.map(buildingTypeFor)
      .filter(id => BUILDING_TYPE_ID.test(id) && !buildingTypes.has(id)))].map(id => ({ id, entryLabel: buildingEntryLabel(id) })) : [];
    const entries = [...buildingTypes.values(), ...retired].map(type => {
      const historical = !buildingTypes.has(type.id);
      const entry = button("", "energy-type", () => {
        const fromCard = document.activeElement === entry;
        void startOffice(null, type.id);
        if (fromCard && view === "office") back.focus({ preventScroll: true });
      });
      const badge = element("span", `energy-type-icon energy-type-${historical ? "history" : type.id}`);
      badge.append(icon(historical ? "history" : BUILDING_ICONS.get(type.id) ?? "office"));
      const title = type.entryLabel.replace(/合同能源管理$/u, "") || type.entryLabel;
      const copy = element("span", "energy-type-copy");
      const action = element("span", "energy-type-action", historical ? "查看任务" : "进入工作台");
      action.setAttribute("aria-hidden", "true");
      action.append(icon("forward"));
      copy.append(element("span", "energy-type-label", title), action);
      entry.setAttribute("aria-label", type.entryLabel);
      entry.append(badge, copy);
      entry.dataset.energyType = type.id;
      return entry;
    });
    picks.replaceChildren(...entries);
    if (focused) entries.find(entry => entry.dataset.energyType === focused)?.focus({ preventScroll: true });
  }

  function loadBuildingTypes() {
    if (buildingTypesLoaded || buildingTypesLoading) return buildingTypesLoading;
    categoryError.hidden = true;
    buildingTypesLoading = api("/api/energy/building-types").then(({ items }) => {
      const packs = items.filter(item => item && typeof item.id === "string" && BUILDING_TYPE_ID.test(item.id)
        && typeof item.entryLabel === "string" && item.entryLabel.trim());
      if (!packs.length) throw new Error("项目类型目录为空。");
      buildingTypes = new Map([[OFFICE_BUILDING.id, OFFICE_BUILDING], ...packs.map(item => [item.id, item])]);
      buildingTypesLoaded = true;
      renderBuildingTypes();
      if (view === "office" && draft) syncTaskControls(Boolean(draft.snapshot && !draft.loading && !draft.pending));
    }).catch(() => {
      categoryError.replaceChildren("暂时无法读取其他项目类型。", button("重试", "energy-button", () => void loadBuildingTypes()));
      categoryError.hidden = false;
    }).finally(() => { buildingTypesLoading = undefined; });
    return buildingTypesLoading;
  }

  function openCategory(focusBuildingType) {
    showCategory();
    renderBuildingTypes();
    if (focusBuildingType) {
      const previous = [...picks.children].find(entry => entry.dataset.energyType === focusBuildingType);
      (previous ?? picks.firstElementChild)?.focus({ preventScroll: true });
    }
    return Promise.all([loadBuildingTypes(), loadCategoryTasks()]);
  }

  async function loadCategoryTasks() {
    const workspace = getWorkspace() || "";
    if (!workspace) return;
    const catalog = tasksFor(workspace);
    if (catalog.changing) return;
    try {
      await refreshTaskCatalog(catalog);
      if (view === "category" && (getWorkspace() || "") === workspace) renderBuildingTypes();
    } catch { /* The selected category can retry loading its task list. */ }
  }

  function showCategory() {
    taskEntry++;
    disconnectAgent();
    dismissContext();
    closeTaskList();
    closeToolMenu();
    lastAdminRequest = undefined;
    if (modal.open) modal.close();
    if (draft) draft.prompt = prompt.value;
    setFinance(false);
    setDatabase(null);
    if (drawerOpen) setDrawer(false);
    view = "category";
    category.classList.remove("hidden");
    office.classList.add("hidden");
  }

  function tasksFor(workspace) {
    if (!taskCatalogs.has(workspace)) taskCatalogs.set(workspace, { entries: [DEFAULT_ENERGY_TASK], active: "default", activeByType: new Map(), loading: false, changing: false });
    return taskCatalogs.get(workspace);
  }

  function buildingTypeFor(task) {
    return task?.buildingType ?? OFFICE_BUILDING.id;
  }

  function buildingEntryLabel(buildingType) {
    return buildingTypes.get(buildingType)?.entryLabel ?? (buildingTypesLoaded ? `历史类型任务（${buildingType}）` : "合同能源管理");
  }

  function refreshTaskCatalog(catalog) {
    if (!catalog.listRequest) catalog.listRequest = api("/api/energy/tasks").then(({ tasks }) => {
      catalog.entries = tasks;
    }).finally(() => { catalog.listRequest = undefined; });
    return catalog.listRequest;
  }

  function tasksOfType(catalog, buildingType) {
    return catalog.entries.filter(task => buildingTypeFor(task) === buildingType);
  }

  function preferredTask(workspace, catalog, buildingType) {
    const entries = buildingType ? tasksOfType(catalog, buildingType) : catalog.entries;
    let lastTask = catalog.active;
    try { lastTask = window.localStorage.getItem(taskStorageKey(workspace)) ?? lastTask; } catch { /* Use the live selection. */ }
    return entries.find(task => task.id === catalog.activeByType.get(buildingType))
      ?? entries.find(task => task.id === lastTask) ?? entries[0];
  }

  function taskStorageKey(workspace) {
    return "ccagent.energy.task:" + workspace;
  }

  function taskDraft(workspace, taskId) {
    const key = JSON.stringify([workspace, taskId]);
    if (!drafts.has(key)) drafts.set(key, { workspace, taskId, snapshot: null, values: {}, financeValues: {}, edits: {}, outline: emptyEnergyOutline(), imageCaptions: {}, undo: [], redo: [], historyGroup: null, prompt: "", error: "", message: "", model: "", dirty: false, pending: "", loading: null, calcSequence: 0 });
    return drafts.get(key);
  }

  function selectDraft(taskId) {
    const next = taskDraft(getWorkspace() || "", taskId);
    if (draft !== next) {
      lastAdminRequest = undefined;
      closeToolMenu();
      disconnectAgent();
      if (draft) draft.prompt = prompt.value;
      draft = next;
      lastAnchor = undefined;
      prompt.value = draft.prompt;
      archiveChoice.checked = !!draft.archiveUploads;
    }
    draft.buildingType = activeBuildingType;
  }

  function openToolMenu(last = false) {
    if (toolToggle.disabled) return;
    toolMenu.hidden = false;
    toolToggle.setAttribute("aria-expanded", "true");
    toolItems[last ? toolItems.length - 1 : 0]?.focus();
  }

  function closeToolMenu(restore = false) {
    toolMenu.hidden = true;
    toolToggle.setAttribute("aria-expanded", "false");
    if (restore) toolToggle.focus({ preventScroll: true });
  }

  function closeTaskContext(restore = false) {
    const origin = taskContextOrigin;
    taskContextOrigin = undefined;
    if (restore) origin?.focus({ preventScroll: true });
    taskContext.classList.add("hidden");
  }

  function closeTaskList(restore = false) {
    taskList.hidden = true;
    taskToggle.setAttribute("aria-expanded", "false");
    closeTaskContext();
    if (restore) taskToggle.focus({ preventScroll: true });
  }

  function openTaskList(edge) {
    if (taskToggle.disabled) return;
    taskList.hidden = false;
    taskToggle.setAttribute("aria-expanded", "true");
    const options = [...taskList.querySelectorAll(".energy-task-option")];
    const active = options.find(option => option.dataset.taskId === draft.taskId);
    (edge === "first" ? options[0] : edge === "last" ? options.at(-1) : active || options[0])?.focus();
  }

  function openTaskContext(task, origin, pointer) {
    if (taskToggle.disabled || taskList.hidden) return;
    taskContextOrigin = origin;
    const rename = button("重命名", "energy-context-choice", () => showTaskDialog(task, false));
    rename.dataset.taskAction = "rename";
    rename.setAttribute("role", "menuitem");
    taskContext.replaceChildren(rename);
    taskContext.classList.remove("hidden");
    positionContext(taskContext, origin, pointer);
    rename.focus({ preventScroll: true });
  }

  function syncTaskControls(ready) {
    if (!draft) return;
    const catalog = tasksFor(draft.workspace);
    const entries = tasksOfType(catalog, activeBuildingType);
    const entryLabel = buildingEntryLabel(activeBuildingType);
    const active = entries.find(task => task.id === draft.taskId);
    const signature = JSON.stringify([active?.id, entries]);
    if (taskList.dataset.entries !== signature) {
      taskList.replaceChildren(...entries.map(task => {
        const { id, title } = task;
        const row = element("div", "energy-task-row");
        const option = button(title, "energy-task-option", () => void changeTask(id));
        option.dataset.taskId = id;
        option.title = title;
        if (active?.id === id) option.setAttribute("aria-current", "true");
        const remove = button("", "energy-task-remove", () => showTaskDialog(task, true), "trash");
        remove.dataset.taskId = id;
        remove.title = `删除 ${title}`;
        remove.setAttribute("aria-label", remove.title);
        row.append(option, remove);
        row.addEventListener("contextmenu", event => {
          event.preventDefault();
          openTaskContext(task, option, event);
        });
        row.addEventListener("keydown", event => {
          if (!(event.key === "ContextMenu" || event.key === "F10" && event.shiftKey)) return;
          event.preventDefault();
          event.stopPropagation();
          openTaskContext(task, option);
        });
        return row;
      }));
      taskList.dataset.entries = signature;
    }
    taskPicker.hidden = entries.length === 0;
    taskToggle.dataset.activeTaskId = active?.id ?? "";
    taskToggle.title = taskLabel.textContent = active?.title ?? "切换任务";
    draftTitle.textContent = entryLabel;
    const canCreate = buildingTypes.has(activeBuildingType);
    newTask.title = canCreate ? `新建${entryLabel}任务` : "此项目类型已停用，仍可打开已有任务";
    taskList.setAttribute("aria-label", `${entryLabel}任务列表`);
    taskToggle.setAttribute("aria-label", active ? `切换${entryLabel}任务，当前 ${active.title}` : `切换${entryLabel}任务`);
    const busy = catalog.loading || catalog.changing || Boolean(draft.pending || draft.loading || draft.library?.loading);
    newTask.disabled = !canCreate || busy || (entries.length > 0 && !ready);
    taskToggle.disabled = busy || taskPicker.hidden;
    if (taskToggle.disabled) closeTaskList();
  }

  function rememberTask(workspace, taskId, buildingType) {
    const catalog = tasksFor(workspace);
    catalog.active = taskId;
    catalog.activeByType.set(buildingType, taskId);
    try {
      const key = taskStorageKey(workspace);
      if (taskId !== null) window.localStorage.setItem(key, taskId);
      else {
        const remembered = window.localStorage.getItem(key);
        if (!catalog.entries.some(task => task.id === remembered)) window.localStorage.removeItem(key);
      }
    } catch { /* The live task selection still works. */ }
  }

  function currentOffice(record) {
    return draft === record && view === "office" && (getWorkspace() || "") === record.workspace;
  }

  function syncActivity() {
    const available = Boolean(draft?.agentConnected);
    agentHost.classList.toggle("hidden", !available);
    if (!agent) return;
    const chatLog = available ? agentHost.querySelector(".timeline") : null;
    if (chatLog && chatLog.nextElementSibling !== activity) chatLog.after(activity);
    else if (!chatLog && activity.parentNode !== conversation) conversation.insertBefore(activity, dock);
    activity.classList.toggle("energy-workbench-activity-docked", Boolean(chatLog));
    activity.classList.toggle("hidden", available && !draft?.activityOpen);
    activityHeader.hidden = !available;
  }

  function revealActivity() {
    if (!agent || !draft) return;
    draft.activityOpen = true;
    syncActivity();
  }

  function disconnectAgent() {
    if (!agentRecord) return;
    agentRecord.agentConnected = false;
    agentRecord = undefined;
    if (activity.parentNode !== conversation) conversation.insertBefore(activity, dock);
    agent?.disconnect();
  }

  function connectAgent(record) {
    if (!agent || agentRecord === record || !record?.snapshot || !currentOffice(record)) return;
    agentRecord = record;
    void agent.connect({
      route: taskURL(record, "agent"), taskId: record.taskId, host: agentHost, suggestedPrompt: STUDY_PROMPT,
      onSession: () => {
        if (!currentOffice(record)) return;
        record.agentConnected = true;
        syncActivity();
      },
      async onStudy(message, attachment) {
        const pdfPath = attachment && /\.pdf$/iu.test(attachment) ? attachment : undefined;
        const result = await api(taskURL(record, "database/portfolio/intent"), { method: "POST",
          body: JSON.stringify({ message, localStudy: Boolean(attachment || message === STUDY_PROMPT) }) });
        if (!currentOffice(record)) return { kind: "cancelled" };
        // Only chain a fresh report on an explicit request. Never infer permission from an attached document.
        const compose = result.kind === "study" && result.audit && ["all","balanced"].includes(result.objective) &&
          /(?:生成|编制|输出|出具).{0,16}(?:报告|word)/iu.test(message) && !/不要|无需|暂不|先别|不必|仅分析|只分析|不生成|不出具/u.test(message);
        if (result.kind === "study") setDatabase("study", attachment
          ? { audit: Boolean(pdfPath), workbook: !pdfPath, path: attachment, objective: result.objective, ...(compose && { compose: true }) }
          : result.audit ? { audit: true, objective: result.objective, ...(compose && { compose: true }) } : result.objective);
        return result;
      },
      onSubmit: () => { if (currentOffice(record)) syncActivity(); },
      onTool: async (reveal = false) => {
        if (!currentOffice(record)) return;
        if (reveal) revealActivity();
        if (!record.pending) await load(record, true);
        if (reveal && currentOffice(record) && record.activityOpen) activity.focus({ preventScroll: true });
        if (databasePage === "library") void refreshLibrary();
      },
      onComplete: () => {
        if (!currentOffice(record) || record.pending) return;
        void load(record, true);
        refreshDatabase();
      },
    });
  }

  async function activateTask(taskId) {
    if (modal.open) modal.close();
    setFinance(false);
    setDatabase(null);
    selectDraft(taskId);
    setDrawer(false);
    render();
    if (taskId !== null) await load(draft, true);
  }

  async function changeTask(taskId) {
    const record = draft;
    if (!record || (taskId ? taskToggle.disabled : newTask.disabled)) return;
    const { buildingType } = record;
    closeTaskList();
    if (taskId === record.taskId) { taskToggle.focus({ preventScroll: true }); return; }
    const catalog = tasksFor(record.workspace);
    catalog.changing = true;
    syncControls();
    try {
      if (record.dirty && !await mutate(record.adminSurface ? "save" : "survey-save", {}, "正在保存当前资料…")) return;
      if (!currentOffice(record)) return;
      if (!taskId) {
        const created = await api("/api/energy/tasks", { method: "POST", body: JSON.stringify({ buildingType }) });
        catalog.entries = created.tasks;
        taskId = created.taskId;
      }
      if (!currentOffice(record)) return;
      if (!tasksOfType(catalog, buildingType).some(task => task.id === taskId)) throw new Error("未找到该项目类型的合同能源任务。");
      rememberTask(record.workspace, taskId, buildingType);
      await activateTask(taskId);
      if (draft.taskId === taskId && draft.workspace === record.workspace && view === "office") {
        if (agent) agent.focus();
        else prompt.focus();
      }
    } catch (error) {
      record.error = error.message;
    } finally {
      catalog.changing = false;
      if (draft?.workspace === record.workspace && view === "office") syncControls();
    }
  }

  function showTaskDialog(task, deleting) {
    const record = draft;
    if (!record || taskToggle.disabled) return;
    closeTaskList(true);
    const form = element("form", "energy-modal-form");
    const input = element("input", "energy-modal-input energy-single-line-input");
    input.maxLength = 80;
    input.required = true;
    input.value = task.title;
    input.setAttribute("aria-label", "任务名称");
    form.append(deleting
      ? element("p", "energy-task-delete-note", `删除「${task.title}」及其对话、方案和项目资料后，无法恢复。`)
      : input);
    const actions = element("div", "energy-modal-actions");
    const cancel = button("取消", "energy-button", () => modal.close());
    const submit = button(deleting ? "确认删除" : "保存名称", `energy-button ${deleting ? "energy-task-destructive" : "energy-primary"}`);
    submit.type = "submit";
    actions.append(cancel, submit);
    form.append(actions);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const title = input.value.trim();
      if (!deleting && !title) { input.focus(); return; }
      modal.close();
      if (currentOffice(record) && !taskToggle.disabled && (deleting || title !== task.title)) {
        void editTask(record, task.id, deleting, title);
      }
    });
    openModal(deleting ? "删除任务" : "重命名任务", form);
    if (deleting) cancel.focus();
    else { input.focus(); input.select(); }
  }

  async function editTask(record, taskId, deleting, title) {
    const catalog = tasksFor(record.workspace);
    catalog.changing = true;
    record.error = "";
    syncControls();
    try {
      const response = await api(`/api/energy/tasks/${encodeURIComponent(taskId)}`, deleting
        ? { method: "DELETE" } : { method: "PATCH", body: JSON.stringify({ title }) });
      catalog.entries = response.tasks;
      if (deleting) drafts.delete(JSON.stringify([record.workspace, taskId]));
      if (!catalog.entries.some(task => task.id === catalog.active)) {
        const { buildingType } = record;
        rememberTask(record.workspace, tasksOfType(catalog, buildingType)[0]?.id ?? null, buildingType);
        if (currentOffice(record)) await activateTask(catalog.active);
      }
    } catch (error) {
      record.error = error.message;
    } finally {
      catalog.changing = false;
      if (draft?.workspace === record.workspace && view === "office") {
        syncControls();
        (taskPicker.hidden ? newTask : taskToggle).focus({ preventScroll: true });
      }
    }
  }

  function absorb(record, snapshot, preserveEdits = false) {
    if (record.saveFailed && record.refreshNeeded && record.snapshot?.state.revision !== snapshot.state.revision) {
      record.error = "";
      record.saveFailed = record.refreshNeeded = false;
    }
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
    record.calculating = false;
    record.calcError = "";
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

  function rememberEdit(group = null, record = draft) {
    if (group !== null && record.historyGroup === group) return;
    record.undo.push(editorState(record));
    if (record.undo.length > 80) record.undo.shift();
    record.redo.length = 0;
    record.historyGroup = group;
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

  function adminDenied(error) {
    return error.status === 403 || ["ENERGY_ADMIN_REQUIRED", "cloud_session_required", "ENERGY_ADMIN_UNAVAILABLE"].includes(error.code);
  }

  function adminErrorMessage(error, surface) {
    return error.code === "ENERGY_ADMIN_REQUIRED" ? ADMIN_MESSAGES[surface] : error.message;
  }

  async function discardAdminData(record) {
    if (!record.adminSurface) return;
    Object.assign(record, { adminSurface: undefined, snapshot: null, financeValues: {}, edits: {}, outline: emptyEnergyOutline(),
      imageCaptions: {}, undo: [], redo: [], historyGroup: null, values: {}, dirty: false, calculating: false });
    if (record.library) record.library.graph = null;
    record.calcSequence++;
    if (currentOffice(record)) {
      if (modal.open) modal.close();
      if (financeOpen) setFinance(false);
      if (drawerOpen) {
        const request = lastAdminRequest;
        setDrawer(false);
        lastAdminRequest = request;
      }
      renderDocument();
      financeUI.update(record);
      syncControls();
    }
    try { absorb(record, await api(taskURL(record))); }
    catch { /* A failed public reload leaves only the locked view. */ }
  }

  async function readAdminSnapshot(record, surface) {
    try { return await api(taskURL(record, "admin", { surface })); }
    catch (error) {
      if (adminDenied(error)) {
        await discardAdminData(record);
        error.message = adminErrorMessage(error, surface);
      }
      throw error;
    }
  }

  async function openAdminPanel(surface) {
    const record = draft;
    if (!record || record.taskId === null || record.pending || record.loading) return;
    const control = surface === "finance" ? openFinance : openDrawer;
    if (lastAdminRequest?.control === control && control.getAttribute("aria-busy") === "true") return;
    const ready = measureEnergyResponse(control);
    control.setAttribute("aria-busy", "true");
    const request = { control };
    lastAdminRequest = request;
    record.error = "";
    try {
      const snapshot = await readAdminSnapshot(record, surface);
      if (!currentOffice(record) || lastAdminRequest !== request) return;
      record.adminSurface = surface;
      absorb(record, snapshot, true);
      if (record.dirty) recalculate(record);
      if (surface === "finance") setFinance(true);
      else {
        renderDocument();
        setDrawer(true);
      }
      ready();
    } catch (error) {
      if (!currentOffice(record) || lastAdminRequest !== request) return;
      record.error = error.message;
    } finally {
      if (lastAdminRequest === request || lastAdminRequest?.control !== control) control.removeAttribute("aria-busy");
      if (currentOffice(record) && lastAdminRequest === request) syncControls();
    }
  }

  async function load(record, refresh = false) {
    if (record.taskId === null) return;
    if (record.loading || (record.snapshot && !refresh)) return record.loading;
    record.error = "";
    const snapshotRequest = record.adminSurface ? readAdminSnapshot(record, record.adminSurface) : api(taskURL(record));
    record.loading = snapshotRequest.then(snapshot => {
      absorb(record, snapshot, refresh);
      record.saveFailed = record.refreshNeeded = false;
      if (record.dirty) recalculate(record);
    })
      .catch(error => { record.error = error.message; })
      .finally(() => { record.loading = null; if (draft === record && view === "office") render(); });
    syncControls();
    return record.loading;
  }

  function canRefreshOpenProposal(record) {
    return !document.hidden && Boolean(record?.snapshot && record.adminSurface) && currentOffice(record) && (financeOpen || drawerOpen && !databasePage)
      && !record.pending && !record.loading;
  }

  async function refreshOpenProposal() {
    const record = draft;
    if (!canRefreshOpenProposal(record) || record.refreshingProposal) return;
    const previous = record.snapshot;
    record.refreshingProposal = true;
    try {
      const snapshot = await readAdminSnapshot(record, financeOpen ? "finance" : "proposal");
      if (!canRefreshOpenProposal(record) || record.snapshot !== previous || modal.open || composing) return;
      if (JSON.stringify(snapshot) === JSON.stringify(previous)) return;
      const scrollTop = paperScroll.scrollTop;
      absorb(record, snapshot, true);
      if (record.dirty) recalculate(record);
      render();
      paperScroll.scrollTop = scrollTop;
    } catch (error) {
      if (currentOffice(record) && adminDenied(error)) {
        record.error = error.message;
        render();
      }
    } finally {
      record.refreshingProposal = false;
    }
  }

  async function startOffice(requestedTask = null, requestedBuildingType) {
    if (requestedTask !== null && !isEnergyTaskLinkId(requestedTask)) {
      showCategory();
      throw new Error("合同能源任务链接无效。");
    }
    const workspace = getWorkspace() || "";
    const catalog = tasksFor(workspace);
    if (catalog.loading || catalog.changing) {
      if (requestedTask !== null) throw new Error("合同能源任务正在更新，请稍后重新打开链接。");
      return;
    }
    closeTaskList();
    const entry = ++taskEntry;
    const currentEntry = () => taskEntry === entry && view === "office" && (getWorkspace() || "") === workspace;
    let selected = requestedTask === null ? preferredTask(workspace, catalog, requestedBuildingType) : undefined;
    activeBuildingType = requestedBuildingType ?? buildingTypeFor(selected);
    view = "office";
    category.classList.add("hidden");
    office.classList.remove("hidden");
    selectDraft(selected?.id ?? null);
    catalog.loading = true;
    render();
    let catalogError;
    try {
      await refreshTaskCatalog(catalog);
      if (!currentEntry()) return;
      selected = requestedTask === null ? preferredTask(workspace, catalog, requestedBuildingType)
        : catalog.entries.find(task => task.id === requestedTask);
      if (requestedTask !== null && !selected) throw new Error("未找到链接对应的合同能源任务。");
      const buildingType = requestedBuildingType ?? buildingTypeFor(selected);
      rememberTask(workspace, selected?.id ?? null, buildingType);
    } catch (error) {
      catalogError = error;
      // The workspace draft remains accessible if the task list is unavailable.
    } finally {
      catalog.loading = false;
    }
    if (!currentEntry()) return;
    if (requestedTask !== null && catalogError) {
      showCategory();
      throw catalogError;
    }
    activeBuildingType = requestedBuildingType ?? buildingTypeFor(selected);
    if (!buildingTypes.has(activeBuildingType)) void loadBuildingTypes();
    if (draft.taskId !== (selected?.id ?? null) || draft.buildingType !== activeBuildingType) {
      selectDraft(selected?.id ?? null);
      render();
    }
    if (draft.taskId === null && catalogError) draft.error = catalogError.message;
    if (!draft.pending) await load(draft, true);
    if (!currentEntry()) return;
    syncControls();
    refreshDatabase();
  }

  function setDrawer(value) {
    if (value && !draft?.adminSurface) return;
    if (!value) lastAdminRequest = undefined;
    if (value && financeOpen) setFinance(false);
    if (value && databasePage) setDatabase(null);
    drawerOpen = value;
    work.classList.toggle("energy-work-editor", value);
    drawer.classList.toggle("hidden", !value);
    syncWorkspaceSurface();
    dismissContext();
    if (value) closeDrawer.focus();
    else openDrawer.focus();
  }

  function syncWorkspaceSurface() {
    work.classList.toggle("hidden", financeOpen || Boolean(databasePage));
    database.classList.toggle("hidden", !databasePage);
    const editing = drawerOpen && !financeOpen && !databasePage;
    openDrawer.setAttribute("aria-expanded", String(editing));
    openDrawer.classList.toggle("selected", editing);
    openDatabase.setAttribute("aria-expanded", String(Boolean(databasePage)));
    openDatabase.classList.toggle("selected", Boolean(databasePage));
    if (!financeOpen && !databasePage) refreshEditorSize();
  }

  function setDatabase(page, after, location) {
    if (page && (!(databaseItems.has(page) || searchItems.has(page)) || !draft?.snapshot || !currentOffice(draft))) return;
    if (page) lastAdminRequest = undefined;
    if (page && financeOpen) setFinance(false);
    const wasOpen = Boolean(databasePage);
    if (databasePage !== page) databasePanels.close(databasePage, draft);
    databasePage = page;
    productPlacement = page === "products" || page === "study" ? after : undefined;
    const section = searchItems.has(page) ? "library" : page;
    for (const [items, active] of [[databaseItems, section], [searchItems, page]]) {
      for (const [key, { host, tab }] of items) {
        host.hidden = key !== active;
        tab.classList.toggle("selected", key === active);
        if (key === active) tab.setAttribute("aria-current", "page");
        else tab.removeAttribute("aria-current");
      }
    }
    syncWorkspaceSurface();
    dismissContext();
    if (page) {
      syncDatabase();
      refreshDatabase(location);
      if (!wasOpen || after || location) (page === section ? databaseItems : searchItems).get(page).tab.focus();
    } else if (wasOpen) openDatabase.focus();
  }

  function syncDatabase() {
    if (!draft || !databasePage) return;
    if (databasePage === "survey") syncSurvey();
    else if (databasePage === "library") syncLibrary();
    else databasePanels.show(databasePage, (searchItems.get(databasePage) ?? databaseItems.get(databasePage)).host, draft, productPlacement);
  }

  function refreshDatabase(location) {
    if (!draft?.snapshot || !currentOffice(draft) || !databasePage) return;
    if (databasePage === "survey") void refreshSurveySources(draft);
    else if (databasePage === "library") void refreshLibrary();
    else void databasePanels.refresh(databasePage, draft, location);
  }

  function syncSurvey() {
    if (!draft || databasePage !== "survey") return;
    const record = draft;
    record.busy = Boolean(record.pending || record.loading);
    record.surveySources = record.snapshot?.surveySources || {};
    const panel = renderEnergySurvey({
      record, fields: record.snapshot?.surveyFields || [],
      progress: record.progressJob?.type === "import" ? importProgressLabel(record.progressJob.progress) : "",
      onUpload: (files, archive) => void importSurveyFiles(files, archive),
      onArchiveChange(value) { record.archiveUploads = archiveChoice.checked = value; },
      onEdit() { record.surveyEditing = true; record.surveyTransferMessage = ""; syncSurvey(); },
      onValue(id, value) {
        rememberEdit(`survey:${id}`, record);
        if (value.trim()) record.values[id] = value;
        else delete record.values[id];
        record.dirty = hasDraftChanges(record);
        recalculate(record);
      },
      async onSave() {
        if (await mutate("survey-save", {}, "正在保存调研报告…")) {
          record.surveyEditing = false;
          if (currentOffice(record)) syncSurvey();
        }
      },
      onClear: () => mutate("survey-clear", {}, "正在清除调研数据…"),
      onGenerate: () => {
        setDatabase(null);
        if (agent) void agent.send(ENERGY_REPORT_TOOL.command);
        else void submitEnergyChat(REPORT_SUGGESTION);
      },
      onSearch: agent ? undefined : () => {
        setDatabase(null);
        if (!prompt.value.trim()) {
          prompt.value = SURVEY_SEARCH_SUGGESTION;
          record.prompt = prompt.value;
        }
        syncControls();
        prompt.focus();
      },
      onResolveConflicts: () => {
        setDatabase(null);
        revealActivity();
        timeline.querySelector(".energy-conflict-option:not(:disabled)")?.focus();
      },
      sourceItems: record.surveySourceItems,
      sourceError: record.surveySourceError,
      readiness: record.surveyReadiness?.revision === record.snapshot?.state.revision && !record.dirty ? record.surveyReadiness : undefined,
    });
    if (surveyHost.firstChild !== panel) surveyHost.replaceChildren(panel);
  }

  async function refreshSurveySources(record) {
    const check = (record.surveySourceCheck || 0) + 1;
    record.surveySourceCheck = check;
    try {
      const { items, readiness } = await api(taskURL(record, "database/surveys/sources", { readiness: "1" }, true));
      if (record.surveySourceCheck !== check) return;
      record.surveySourceItems = items;
      record.surveySourceError = "";
      record.surveyReadiness = readiness;
    } catch (error) {
      if (record.surveySourceCheck === check) record.surveySourceError = error.message;
    } finally {
      if (record.surveySourceCheck === check && currentOffice(record)) syncSurvey();
    }
  }

  function libraryState(record) {
    return record.library ??= { items: [], results: null, query: "", graph: null, loading: false, pending: "", error: "" };
  }

  function archiveUrl(record, id, kind, page, download = false) {
    const url = taskURL(record, "database/projects/asset", { id, kind, ...(download && { download: "1" }) }, true);
    return !download && kind === "original" && Number.isInteger(page) && page > 0 ? `${url}#page=${page}` : url;
  }

  function syncLibrary() {
    if (!draft || databasePage !== "library") return;
    const record = draft;
    libraryState(record);
    const panel = renderEnergyLibrary({
      record,
      onUpload: files => void addArchive(files),
      onSearch: query => void refreshLibrary(query),
      onDelete: id => void deleteArchive(id),
      onToggle: (id, enabled) => void toggleArchive(id, enabled),
      onGraph: id => void showLibraryGraph(id),
      onOpenSource(hit) {
        if (currentOffice(record) && hit.collection !== "library" && searchItems.has(hit.collection)) {
          setDatabase(hit.collection, undefined, hit);
        }
      },
      sourceUrl: (id, kind, _locator, page, download) => archiveUrl(record, id, kind, page, download),
    });
    if (libraryHost.firstChild !== panel) libraryHost.replaceChildren(panel);
  }

  async function libraryRequest(message, callback) {
    const record = draft;
    if (!record || record.pending || (getWorkspace() || "") !== record.workspace) return;
    const state = libraryState(record);
    if (state.loading) return;
    Object.assign(state, { loading: true, pending: message, error: "" });
    syncLibrary();
    syncTaskControls(Boolean(record.snapshot) && !record.loading && !record.pending);
    const request = Promise.resolve().then(() => callback(record, state));
    state.request = request;
    try { await request; }
    catch (error) { state.error = error.message; }
    finally {
      Object.assign(state, { loading: false, pending: "", request: undefined });
      if (draft === record) {
        syncLibrary();
        syncTaskControls(Boolean(record.snapshot) && !record.loading && !record.pending);
      }
    }
  }

  async function refreshLibrary(query) {
    return libraryRequest(query ? "正在检索资料…" : "正在读取数据检索资料…", async (record, state) => {
      if (query !== undefined) state.notice = "";
      const term = query ?? state.query;
      if (term) {
        const { results, reportedUtilityReferences, retrieval, catalogRetrieval, unavailable } = await api(taskURL(record, "database/retrieval/search", { q: term }, true));
        Object.assign(state, { results, reportedUtilityReferences, searchRetrieval: retrieval, catalogRetrieval, searchUnavailable: unavailable });
      } else {
        const { items, retrieval } = await api(taskURL(record, "database/projects", {}, true));
        Object.assign(state, { items, retrieval, results: null, reportedUtilityReferences: null, searchRetrieval: undefined, catalogRetrieval: undefined, searchUnavailable: undefined });
      }
      state.query = term;
    });
  }

  async function addArchive(files) {
    return libraryRequest("正在转换 Markdown 并建立索引…", async (record, state) => {
      state.notice = "";
      const packed = await uploadFiles(files, false);
      if ((getWorkspace() || "") !== record.workspace) return;
      const result = await api(taskURL(record, "database/projects/add"), { method: "POST", body: JSON.stringify({ files: packed }) });
      Object.assign(state, { items: result.items, query: "", results: null, reportedUtilityReferences: null, graph: null,
        searchRetrieval: undefined, catalogRetrieval: undefined, searchUnavailable: undefined,
        error: (result.errors || []).map(item => `${item.name} · ${item.detail}`).join("\n") });
      if (result.retrieval) state.retrieval = result.retrieval;
    });
  }

  async function deleteArchive(id) {
    return libraryRequest("正在删除归档资料…", async (record, state) => {
      state.notice = "";
      const result = await api(taskURL(record, "database/projects/delete"), { method: "POST", body: JSON.stringify({ id }) });
      Object.assign(state, { items: result.items, query: "", results: null, reportedUtilityReferences: null, graph: null,
        searchRetrieval: undefined, catalogRetrieval: undefined, searchUnavailable: undefined });
      if (result.retrieval) state.retrieval = result.retrieval;
    });
  }

  async function toggleArchive(id, enabled) {
    return libraryRequest("正在更新资料状态…", async (record, state) => {
      state.notice = "";
      const result = await api(taskURL(record, "database/projects/toggle"), { method: "POST", body: JSON.stringify({ id, enabled }) });
      state.items = result.items;
      if (result.retrieval) state.retrieval = result.retrieval;
      if (state.results) state.results = state.results.map(hit => hit.documentId === id ? { ...hit, enabled } : hit);
    if (state.reportedUtilityReferences) state.reportedUtilityReferences = state.reportedUtilityReferences.map(archive =>
      archive.id === id ? { ...archive, enabled } : archive);
      state.graph = null;
    });
  }

  async function showLibraryGraph(formulaId) {
    return libraryRequest("正在追踪公式、参数和来源…", async (record, state) => {
      const surface = record.adminSurface;
      try {
        state.graph = await api(taskURL(record, "database/projects/graph", surface ? { surface } : {}), { method: "POST",
          body: JSON.stringify({ formulaId, ...(surface && { values: record.values, financeValues: record.financeValues }) }) });
        state.formulaId = formulaId;
      } catch (error) {
        if (surface && adminDenied(error)) await discardAdminData(record);
        throw error;
      }
    });
  }

  function setFinance(value) {
    if (value && !draft?.adminSurface) return;
    if (value && databasePage) setDatabase(null);
    financeOpen = value;
    syncWorkspaceSurface();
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
    const taskReady = draft?.snapshot && !draft.loading && !draft.pending;
    const ready = taskReady && !tasksFor(draft.workspace).changing;
    syncTaskControls(Boolean(taskReady));
    const active = Boolean(ready);
    const editable = active && Boolean(draft.adminSurface);
    const suggest = !agent && active && !prompt.value;
    const hasSurvey = suggest && (draft.snapshot.state.sources?.some(source => source.status === "processed") ||
      Object.values(draft.values).some(value => value.trim()));
    prompt.placeholder = agent ? "向 CCAGENT 提问、安排任务或调用工具" : suggest ? (hasSurvey ? REPORT_SUGGESTION : STUDY_PROMPT) : PROMPT_PLACEHOLDER;
    promptHint.hidden = !suggest;
    if (suggest) prompt.setAttribute("aria-describedby", promptHint.id);
    else prompt.removeAttribute("aria-describedby");
    send.disabled = !active || !prompt.value.trim();
    attach.disabled = models.disabled = !active;
    toolToggle.disabled = !active;
    for (const item of toolItems) item.disabled = !active;
    if (!active) closeToolMenu();
    save.disabled = !editable;
    archiveChoice.disabled = !active;
    archiveChoice.checked = !!draft?.archiveUploads;
    openFinance.disabled = openDrawer.disabled = draft?.taskId === null;
    openDatabase.disabled = !draft?.snapshot || draft.taskId === null;
    imageButton.disabled = editorMenu.disabled = !editable;
    undo.disabled = !editable || draft.undo.length === 0;
    redo.disabled = !editable || draft.redo.length === 0;
    outline.disabled = !editable;
    renderStatus();
    const saved = draft?.snapshot?.state.savedAt;
    const saveFailure = draft?.saveFailed && draft.error;
    reloadForSave.hidden = !(saveFailure && draft.refreshNeeded);
    reloadForSave.disabled = !editable;
    saveStatus.classList.toggle("energy-error", Boolean(saveFailure));
    saveStatus.textContent = draft?.pending === "正在保存方案…" ? "正在保存"
      : saveFailure ? `保存失败。${saveFailure}`
      : draft?.calculating ? "正在重新计算…" : draft?.calcError ? "公式计算失败" : draft?.dirty ? "待保存" : saved ? "已保存" : "";
    for (const [format, anchor] of downloads) {
      if (editable && saved && !draft.dirty) {
        anchor.href = taskURL(draft, "export", { format }, true);
        anchor.setAttribute("download", "");
        anchor.removeAttribute("aria-disabled");
      } else {
        anchor.removeAttribute("href");
        anchor.setAttribute("aria-disabled", "true");
      }
    }
    // Typing changes the save state but not the editability of every paragraph.
    if (editable !== editorsEnabled) {
      editorsEnabled = editable;
      const mode = editable ? "plaintext-only" : "false";
      for (const editor of paragraphEditors.values()) editor.setAttribute("contenteditable", mode);
      for (const fields of fieldNodes.values()) for (const field of fields) {
        const enabled = editable && field.dataset.calculated !== "true";
        field.setAttribute("contenteditable", enabled ? "plaintext-only" : "false");
        field.tabIndex = enabled ? 0 : -1;
        field.setAttribute("aria-readonly", String(!enabled));
      }
    }
    for (const choice of timeline.querySelectorAll(".energy-conflict-option")) choice.disabled = !active;
    const generateFromUpload = timeline.querySelector(".energy-chat-generate");
    if (generateFromUpload) {
      generateFromUpload.disabled = !active;
    }
    for (const action of paper.querySelectorAll(".energy-exhibit-remove, .energy-image-caption-edit")) action.disabled = !editable;
    syncDatabase();
    if (financeOpen) financeUI.setStatus(draft);
  }

  function renderStatus() {
    status.classList.toggle("energy-error", Boolean(draft?.error || draft?.calcError));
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
        if (determinate) status.append(element("small", "energy-progress-count", importing
          ? `已处理 ${completed}/${total} 份文件` : `已完成 ${completed}/${total} 章`));
      }
    } else if (draft?.error || draft?.pending || draft?.calcError || draft?.calculating || draft?.message || draft?.loading) {
      status.append(document.createTextNode(draft.error || draft.pending || draft.calcError ||
        (draft.calculating ? "正在重新计算公式…" : draft.message || "正在载入方案…")));
    }
    if (job && !job.finished && !job.controller.signal.aborted) {
      const cancel = button("取消任务", "energy-button energy-quiet", () => {
        if (draft?.progressJob !== job || job.finished) return;
        job.controller.abort();
        cancel.disabled = true;
        cancel.textContent = "正在取消…";
      });
      status.append(cancel);
    }
    if (draft?.calcError && !draft.pending && !draft.loading) status.append(button("重试计算", "energy-button energy-quiet", () => recalculate(draft, true)));
    if (draft?.parameterRefresh && !draft.loading) {
      const { action, input } = draft.parameterRefresh;
      status.append(button("重新读取项目数据", "energy-button energy-quiet", () => void mutate(action, input, "正在重新读取项目数据…")));
    } else if (draft?.error && !draft.loading && (!draft.snapshot || draft.refreshNeeded)) {
      status.append(button("重新载入", "energy-button energy-quiet", () => void load(draft, true)));
    }
  }

  function setProgress(record, job, progress) {
    if (record.progressJob !== job || JSON.stringify(job.progress) === JSON.stringify(progress)) return;
    job.progress = progress;
    if (draft === record && view === "office") {
      renderStatus();
      syncSurvey();
    }
  }

  async function pollProgress(record, job) {
    if (job.controller.signal.aborted) return;
    if ((getWorkspace() || "") === record.workspace) {
      try {
        const { progress } = await api(taskURL(record, `${job.type}-progress`, { id: job.id }, true), { signal: job.controller.signal });
        if (progress) setProgress(record, job, progress);
      } catch {
        // Keep the last known progress. The corresponding POST reports the outcome.
      }
    }
    if (!job.controller.signal.aborted) job.timer = setTimeout(() => void pollProgress(record, job), PROGRESS_POLL_MS);
  }

  async function mutate(action, input, pending, prepare, job, publicChat = false, fromMeasures = false) {
    const record = draft;
    if (!record?.snapshot || record.pending || record.loading) return false;
    const clearingSurvey = action === "survey-clear";
    const parameterTool = ENERGY_TOOLS.some(tool => tool.action === action);
    if (parameterTool && input.op === "confirm") job = { type: "measurement", controller: new AbortController() };
    const startedAt = performance.now();
    const adminAction = !publicChat && ["save", "chat", "media", "visualize", "product", "remove-exhibit"].includes(action);
    const surface = financeOpen ? "finance" : "proposal";
    if (parameterTool || ["import", "chat"].includes(action)) revealActivity();
    record.pending = pending;
    record.progressJob = job;
    record.error = record.message = "";
    record.parameterRefresh = undefined;
    if (["survey-save", "survey-clear", "import"].includes(action)) record.surveyTransferMessage = "";
    record.saveFailed = record.refreshNeeded = false;
    syncControls();
    if (typeof requestAnimationFrame === "function" && typeof performance.measure === "function") {
      requestAnimationFrame(() => {
        const name = "energy.feedback." + action;
        performance.clearMeasures(name);
        performance.measure(name, { start: startedAt });
      });
    }
    try {
      const extra = prepare ? await prepare(record) : {};
      job?.controller.signal.throwIfAborted();
      if ((getWorkspace() || "") !== record.workspace) return false;
      if (adminAction && !record.adminSurface) {
        const privileged = await readAdminSnapshot(record, surface);
        if (!currentOffice(record)) return false;
        record.adminSurface = surface;
        absorb(record, privileged, true);
      }
      const body = {
        ...input, ...extra, revision: record.snapshot.state.revision,
        ...(adminAction && { values: record.values, financeValues: record.financeValues, edits: record.edits,
          imageCaptions: record.imageCaptions, outline: record.outline }),
        ...(action === "survey-save" && { values: Object.fromEntries((record.snapshot.surveyFields || [])
          .flatMap(({ id }) => Object.hasOwn(record.values, id) ? [[id, record.values[id]]] : [])) }),
      };
      const operation = { import: "database/surveys/import", "survey-save": "database/surveys/save",
        "survey-clear": "database/surveys/clear", resolve: "database/surveys/resolve" }[action] || action;
      const request = api(taskURL(record, operation, adminAction ? { surface } : fromMeasures ? { from: "measures" } : {}), {
        method: "POST", body: JSON.stringify(body), ...(job && { signal: job.controller.signal }),
      });
      if (job?.id) void pollProgress(record, job);
      let snapshot = await request;
      if (job) job.finished = true;
      const chatMode = snapshot.chatMode;
      if (clearingSurvey) {
        const cleared = snapshot.surveyFields?.map(field => field.id) || [];
        for (const entry of [record, ...record.undo, ...record.redo]) {
          for (const id of cleared) delete entry.values[id];
        }
        record.surveyEditing = false;
        record.surveyClearedRevision = snapshot.state.revision;
      }
      if (!adminAction && record.adminSurface) {
        try { snapshot = await readAdminSnapshot(record, record.adminSurface); }
        catch (error) {
          if (!adminDenied(error)) throw error;
          record.error = error.message;
        }
      }
      if (action === "resolve" && record.snapshot) {
        const field = record.snapshot.state.conflicts?.find(conflict => conflict.id === body.conflictId)?.field;
        if (field && Object.hasOwn(snapshot.state.values, field)) record.values[field] = snapshot.state.values[field];
      }
      if (action === "survey-save" && record.snapshot) {
        const surveyIds = new Set((record.snapshot.surveyFields || []).map(field => field.id));
        const preserved = Object.entries(record.snapshot.state.values).filter(([id]) => !surveyIds.has(id));
        const values = { ...Object.fromEntries(preserved), ...body.values };
        record.snapshot = { ...record.snapshot, state: { ...record.snapshot.state, values } };
      }
      absorb(record, snapshot, !adminAction || chatMode === "query");
      if (record.dirty) recalculate(record, true);
      if (chatMode === "report" && currentOffice(record)) {
        setDrawer(true);
        paperScroll.scrollTop = 0;
      }
      if (action === "save") record.message = "方案已保存。";
      if (action === "survey-save") record.message = "调研报告已保存。";
      if (clearingSurvey) record.message = "调研数据已清除。";
      return true;
    } catch (error) {
      if (job?.controller.signal.aborted) {
        // The final write may already have committed before the browser disconnected.
        // Read back that revision without discarding unsaved local input.
        if (currentOffice(record)) await load(record, true);
        if (!record.error) record.message = "已停止等待，已同步当前任务。";
        return false;
      }
      if (adminAction && adminDenied(error)) await discardAdminData(record);
      record.error = adminAction ? adminErrorMessage(error, surface) : error.message;
      record.saveFailed = action === "save";
      record.refreshNeeded = error.status === 409;
      if (parameterTool && (error.code === "ENERGY_TOOL_INPUTS_CHANGED" || (input.op === "refresh" && error.status !== 409))) {
        const { inputs: _inputs, useDefaults: _useDefaults, ...cardRequest } = input;
        record.parameterRefresh = { action, input: { ...cardRequest, op: "refresh" } };
      }
      return false;
    } finally {
      if (job) {
        clearTimeout(job.timer);
        job.controller.abort();
        record.progressJob = undefined;
      }
      record.pending = "";
      if (draft === record && view === "office") {
        render();
        if (action === "import" || action === "survey-save" || clearingSurvey || action === "resolve") refreshDatabase();
      }
    }
  }

  function renderTimeline() {
    const { messages = [], conflicts = [], sources = [] } = draft.snapshot?.state || {};
    const rainwater = draft.snapshot?.rainwater;
    const waterSaving = draft.snapshot?.waterSaving;
    const lightingOptimization = draft.snapshot?.lightingOptimization;
    const monitoringPlatform = draft.snapshot?.monitoringPlatform;
    const solarPv = draft.snapshot?.solarPv;
    const transformerEfficiency = draft.snapshot?.transformerEfficiency;
    const previousScroll = timeline.scrollTop;
    let newParameterCard;
    timeline.replaceChildren();
    if (!messages.length && !sources.length && !rainwater && !waterSaving && !lightingOptimization && !monitoringPlatform && !solarPv && !transformerEfficiency) {
      const empty = element("div", "energy-chat-empty");
      const mark = element("div", "energy-chat-mark");
      mark.append(icon("bolt"));
      empty.append(mark, element("h2", "", draft.taskId === null ? "暂无任务" : agent ? "向 CCAGENT 提问或安排任务" : "开始编制节能改造方案"));
      timeline.append(empty);
    }
    for (const message of messages) {
      const row = element("div", `energy-message energy-message-${message.role}`);
      if (message.role === "assistant") {
        const mark = element("span", "energy-message-mark");
        mark.append(icon("bolt"));
        row.append(mark);
      }
      const content = element("div", "energy-message-content");
      content.append(element("p", "energy-message-text", message.text));
      if (message.links?.length) {
        const links = element("ul", "energy-message-links");
        for (const source of message.links) {
          const url = URL.parse(source.url);
          if (!url || !["https:", "http:"].includes(url.protocol)) continue;
          const item = element("li");
          const anchor = element("a", "", source.title);
          anchor.href = url.href;
          anchor.target = "_blank";
          anchor.rel = "noopener noreferrer";
          item.append(anchor);
          links.append(item);
        }
        if (links.childElementCount) content.append(links);
      }
      row.append(content);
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
      if (!agent && sources.some(source => source.status === "processed")) {
        timeline.append(button("生成报告", "energy-button energy-chat-generate", () => void submitEnergyChat(REPORT_SUGGESTION)));
      }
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
    if (rainwater) {
      const key = JSON.stringify([rainwater.id, rainwater.revision, rainwater.status]);
      const record = draft;
      if (record.rainwaterCard?.key !== key) {
        const card = createEnergyRainwaterCard(rainwater, (op, extra) => {
          if (!currentOffice(record) || record.snapshot.rainwater?.id !== rainwater.id) return;
          const pending = { review: "正在复核雨水测算参数…", edit: "正在打开雨水测算参数…",
            confirm: "正在测算雨水回用…", cancel: "正在取消雨水测算…" };
          return mutate("rainwater", { op, id: rainwater.id, rainwaterRevision: rainwater.revision, ...extra }, pending[op]);
        });
        record.rainwaterCard = { key, ...card };
      }
      record.rainwaterCard.setBusy(Boolean(record.pending));
      timeline.append(record.rainwaterCard.element);
    }
    if (waterSaving) {
      const key = JSON.stringify([waterSaving.id, waterSaving.revision, waterSaving.status]);
      const record = draft;
      if (record.waterSavingCard?.key !== key) {
        const card = createEnergyWaterSavingCard(waterSaving, (op, extra) => {
          if (!currentOffice(record) || record.snapshot.waterSaving?.id !== waterSaving.id) return;
          const pending = { review: "正在复核节水改造参数…", edit: "正在打开节水改造参数卡…",
            confirm: "正在求解节水投资组合…", cancel: "正在取消节水改造比选…", restart: "正在重新打开节水改造参数卡…" };
          return mutate("water-saving", { op, id: waterSaving.id, waterSavingRevision: waterSaving.revision, ...extra }, pending[op]);
        });
        record.waterSavingCard = { key, ...card };
        newParameterCard = card.element;
      }
      record.waterSavingCard.setBusy(Boolean(record.pending));
      timeline.append(record.waterSavingCard.element);
    }
    if (lightingOptimization) {
      const key = JSON.stringify([lightingOptimization.id, lightingOptimization.revision, lightingOptimization.status]);
      const record = draft;
      if (record.lightingOptimizationCard?.key !== key) {
        const card = createEnergyLightingOptimizationCard(lightingOptimization, (op, extra) => {
          if (!currentOffice(record) || record.snapshot.lightingOptimization?.id !== lightingOptimization.id) return;
          const pending = { review: "正在复核照明优化参数…", edit: "正在打开照明优化参数卡…",
            confirm: "正在计算照明改造组合…", cancel: "正在取消照明优化…", restart: "正在重新打开照明优化参数卡…" };
          return mutate("lighting-optimization", {
            op, id: lightingOptimization.id, lightingOptimizationRevision: lightingOptimization.revision, ...extra,
          }, pending[op]);
        });
        record.lightingOptimizationCard = { key, ...card };
        newParameterCard = card.element;
      }
      record.lightingOptimizationCard.setBusy(Boolean(record.pending));
      timeline.append(record.lightingOptimizationCard.element);
    }
    if (monitoringPlatform) {
      const key = JSON.stringify([monitoringPlatform.id, monitoringPlatform.revision, monitoringPlatform.status]);
      const record = draft;
      if (record.monitoringPlatformCard?.key !== key) {
        const card = createEnergyMonitoringPlatformCard(monitoringPlatform, (op, extra) => {
          if (!currentOffice(record) || record.snapshot.monitoringPlatform?.id !== monitoringPlatform.id) return;
          const pending = { review: "正在复核监测平台参数…", edit: "正在打开监测平台参数卡…",
            confirm: "正在测算监测点位和投资…", cancel: "正在取消监测平台测算…" };
          return mutate("monitoring-platform", {
            op, id: monitoringPlatform.id, monitoringPlatformRevision: monitoringPlatform.revision, ...extra,
          }, pending[op]);
        });
        record.monitoringPlatformCard = { key, ...card };
        newParameterCard = card.element;
      }
      record.monitoringPlatformCard.setBusy(Boolean(record.pending));
      timeline.append(record.monitoringPlatformCard.element);
    }
    if (solarPv) {
      const key = JSON.stringify([solarPv.id, solarPv.revision, solarPv.status]);
      const record = draft;
      if (record.solarPvCard?.key !== key) {
        const card = createEnergySolarPvCard(solarPv, (op, extra) => {
          if (!currentOffice(record) || record.snapshot.solarPv?.id !== solarPv.id) return;
          const pending = { review: "正在复核光伏测算参数…", edit: "正在打开光伏测算参数卡…",
            confirm: "正在测算光伏装机、发电量和投资…", cancel: "正在取消光伏测算…", restart: "正在重新打开光伏测算参数卡…" };
          return mutate("solar-pv", { op, id: solarPv.id, solarPvRevision: solarPv.revision, ...extra }, pending[op]);
        });
        record.solarPvCard = { key, ...card };
        newParameterCard = card.element;
      }
      record.solarPvCard.setBusy(Boolean(record.pending));
      timeline.append(record.solarPvCard.element);
    }
    if (transformerEfficiency) {
      const key = JSON.stringify([transformerEfficiency.id, transformerEfficiency.revision, transformerEfficiency.status]);
      const record = draft;
      if (record.transformerEfficiencyCard?.key !== key) {
        const card = createEnergyTransformerEfficiencyCard(transformerEfficiency, (op, extra) => {
          if (!currentOffice(record) || record.snapshot.transformerEfficiency?.id !== transformerEfficiency.id) return;
          const pending = { review: "正在复核变压器能效参数…", edit: "正在打开变压器能效参数卡…",
            confirm: "正在测算变压器损耗、节电量和减碳量…", cancel: "正在取消变压器能效测算…", restart: "正在重新打开变压器能效参数卡…" };
          return mutate("transformer-efficiency", {
            op, id: transformerEfficiency.id, transformerEfficiencyRevision: transformerEfficiency.revision, ...extra,
          }, pending[op]);
        });
        record.transformerEfficiencyCard = { key, ...card };
        newParameterCard = card.element;
      }
      record.transformerEfficiencyCard.setBusy(Boolean(record.pending));
      timeline.append(record.transformerEfficiencyCard.element);
    }
    for (const { action, field } of ENERGY_TOOLS) {
      const record = draft, state = record.snapshot?.[field], ui = record[field + "Card"];
      if (!ui || state?.status !== "choose") continue;
      attachCardRecommendations(ui.element, state, action,
        params => api(taskURL(record, "database/feedback/learning", params, true)),
        extra => {
          if (!currentOffice(record) || record.snapshot?.[field]?.id !== state.id) return;
          return mutate(action, { ...extra, op: "apply-recommendations", id: state.id,
            [field + "Revision"]: state.revision }, "正在填入所选推荐参数…");
        });
    }
    if (newParameterCard) {
      timeline.scrollTop += newParameterCard.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
    } else {
      const editingParameters = [waterSaving, lightingOptimization, monitoringPlatform, solarPv, transformerEfficiency]
        .some(operation => ["choose", "review"].includes(operation?.status));
      timeline.scrollTop = editingParameters ? previousScroll : timeline.scrollHeight;
    }
  }

  function refreshFormulas() {
    const calculations = draft.snapshot?.calculations || {};
    const fields = new Map(draft.snapshot?.template.fields.map(field => [field.id, field]));
    const financeConflicts = new Map((draft.snapshot?.finance?.conflicts || []).flatMap(conflict => {
      const field = conflict.proposalField || conflict.id;
      return fields.has(field) ? [[field, conflict]] : [];
    }));
    const audit = draft.snapshot?.audit;
    const sourceNotes = id => {
      if (!audit) return [];
      const visited = new Set(), notes = new Map();
      const visit = key => {
        if (visited.has(key)) return;
        visited.add(key);
        const origin = audit.origins[key];
        if (origin) {
          const group = notes.get(origin.label) ?? [];
          group.push(fields.get(key)?.label || key);
          notes.set(origin.label, group);
        }
        for (const input of audit.inputs[key] || []) visit(input);
      };
      visit(id);
      return Array.from(notes, ([source, labels]) => labels.join("、") + " · " + source);
    };
    for (const [id, displays] of formulaNodes) {
      const formula = calculations[id];
      for (const { wrapper, summary, detail } of displays) {
        wrapper.hidden = !formula;
        if (!formula) continue;
        wrapper.classList.toggle("energy-formula-conflict", financeConflicts.has(id));
        const value = formulaValue(formula);
        const answer = value == null ? fields.get(id)?.pendingDisplay ?? "待核" : `${value}${formula.unit && value !== "—" ? ` ${formula.unit}` : ""}`;
        summary.textContent = `${formula.label} ${answer}`;
        detail.replaceChildren(element("p", "", formula.expression));
        if (formula.estimateBasis) detail.append(element("p", "", formula.estimateBasis));
        const notes = sourceNotes(id);
        if (notes.length) {
          const details = element("details");
          const pending = notes.some(note => /默认值|来源待核/u.test(note));
          details.append(element("summary", "", pending ? "参数依据 · 含待核值" : "参数依据"));
          details.addEventListener("toggle", () => {
            if (details.open && details.childElementCount === 1) {
              for (const note of notes) details.append(element("p", "", note));
            }
          });
          detail.append(details);
        }
        if (audit?.checks.some(check => check.field === id && check.status === "failed")) {
          detail.append(element("p", "energy-error", "与分项合计不一致，请核对。"));
        }
        const directInput = formula.directInput;
        const inputField = fields.get(directInput?.field);
        if (inputField && !isCalculated(inputField)) {
          detail.append(button("填写参数", "energy-button energy-quiet", () => showParameters([directInput.field], directInput, id)));
          continue;
        }
        const pending = value == null || formula.estimate != null;
        const issues = pending ? formula.issues ?? [] : [];
        for (const issue of issues) detail.append(element("p", "", issue.message));
        const { inputs, required } = reviewInputsFor(id, fields);
        if (pending && required.length) {
          detail.append(element("p", "", `需核对 ${required.map(key => fields.get(key).label).join("、")}`));
        } else if (value == null && !issues.length) {
          detail.append(element("p", "", "请核对输入值和统计口径。"));
        }
        if (inputs.length) {
          const label = issues.length || formula.estimate != null && required.length ? "核对参数" : pending && required.length ? "填写参数" : "调整参数";
          detail.append(button(label, "energy-button energy-quiet", () => showParameters(inputs, undefined, id)));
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
      const formula = calculated ? calculations[id] : undefined;
      const pending = value == null || formula?.estimate != null;
      const issues = calculated && pending ? formula?.issues ?? [] : [];
      const { inputs, required } = reviewInputsFor(id, fields);
      const directInput = calculated && calculations[id]?.directInput;
      if (!calculated) refreshInlineDefault(control, id);
      const pendingHint = directInput ? `，双击填写${directInput.label}。`
        : issues.length ? `，${issues.map(issue => issue.message).join(" ")}${inputs.length ? "双击核对参数。" : ""}`
        : pending && required.length ? `，待核 ${required.map(key => fields.get(key).label).join("、")}。双击填写所需参数。`
        : calculated && value == null ? `，待核。请检查输入值和统计口径。${inputs.length ? "双击调整参数。" : ""}`
        : inputs.length ? "，双击调整参数。"
        : control.parentElement.hasAttribute("data-zero-display") && !value ? "，空缺在方案中按 0 显示。" : "";
      control.title = conflict ? `测算值 ${conflict.finance}` : `${control.getAttribute("aria-label")}${pendingHint}${formula?.estimateBasis || ""}`;
      if (calculated || control !== document.activeElement) showFieldValue(control, value ?? "");
    }
    if (financeOpen) financeUI.update(draft);
    syncControls();
  }

  async function requestCalculation(record, values) {
    const surface = record.adminSurface;
    const input = surface ? { values, financeValues: record.financeValues } : {
      values: Object.fromEntries((record.snapshot?.surveyFields || []).flatMap(({ id }) =>
        Object.hasOwn(values, id) ? [[id, values[id]]] : [])),
    };
    try {
      return await api(taskURL(record, surface ? "calculate" : "database/surveys/calculate", surface ? { surface } : {}),
        { method: "POST", body: JSON.stringify(input) });
    } catch (error) {
      if (surface && adminDenied(error)) {
        await discardAdminData(record);
        if (currentOffice(record)) { record.error = adminErrorMessage(error, surface); render(); }
      }
      throw error;
    }
  }

  function recalculate(record, immediate = false) {
    clearTimeout(record.calcTimer);
    const sequence = ++record.calcSequence;
    record.calculating = true;
    record.calcError = "";
    if (record === draft && view === "office") syncControls();
    const calculate = async () => {
      if (record.calcSequence !== sequence) return;
      try {
        if ((getWorkspace() || "") !== record.workspace) return;
        const result = await requestCalculation(record, record.values);
        if (record.calcSequence !== sequence) return;
        record.snapshot.calculations = result.calculations;
        record.snapshot.finance = result.finance;
        record.snapshot.linkedValues = result.linkedValues;
        if (result.projectDefaults) record.snapshot.projectDefaults = result.projectDefaults;
        record.snapshot.surveyDerivedFieldIds = result.surveyDerivedFieldIds;
        record.snapshot.surveyDerivedValues = result.surveyDerivedValues;
        record.snapshot.audit = result.audit;
      } catch (error) {
        if (record.calcSequence === sequence) record.calcError = `公式计算失败。${error.message || "请重试。"}`;
      } finally {
        if (record.calcSequence === sequence) {
          record.calculating = false;
          if (record === draft && view === "office") refreshFormulas();
        }
      }
    };
    if (immediate) void calculate();
    else record.calcTimer = setTimeout(calculate, 300);
  }

  function fieldValue(id) {
    return draft.values[id]?.trim() ? draft.values[id] : defaultParameter(id)?.value ?? draft.snapshot?.linkedValues?.[id] ?? "";
  }

  function defaultParameter(id) {
    return draft.snapshot?.projectDefaults?.[id];
  }

  function refreshInlineDefault(control, id) {
    const reference = defaultParameter(id);
    control.setAttribute("aria-label", `${control.dataset.fieldLabel}${reference ? "" : "（待输入）"}`);
    let badge = control.nextElementSibling;
    if (reference && !badge) {
      badge = button("默认值", "energy-default-label energy-inline-default", () => showParameters([id], undefined, undefined, true));
      badge.setAttribute("aria-label", `查看${control.dataset.fieldLabel}的默认值依据`);
      control.after(badge);
    }
    if (badge) {
      const overridden = Boolean(draft.values[id]?.trim());
      badge.hidden = !reference || overridden && !id.startsWith("transformer");
      badge.textContent = overridden ? "查看默认值" : "默认值";
    }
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

  function usesSurveyDerivation(id) {
    return draft.snapshot.surveyDerivedFieldIds?.includes(id) && !draft.values[id]?.trim();
  }

  function reviewInputsFor(id, fields = new Map(draft.snapshot.template.fields.map(field => [field.id, field]))) {
    const { missing = [], issues = [], adjustableInputs = [] } = draft.snapshot.calculations?.[id] ?? {};
    const isEditable = key => fields.has(key) && !isCalculated(fields.get(key)) && !usesSurveyDerivation(key);
    const required = [...new Set([...missing, ...issues.flatMap(issue => issue.fields)])].filter(isEditable);
    const inputs = [...new Set([...required, ...adjustableInputs.filter(isEditable)])];
    return { required, inputs };
  }

  function fieldEditor(field, inputFallback) {
    const calculated = isCalculated(field);
    const slot = element("span", "energy-field-slot");
    slot.dataset.energySlot = field.id;
    slot.dataset.placeholder = calculated ? field.pendingDisplay ?? "「待核」"
      : inputFallback ?? field.emptyDisplay ?? `「${field.placeholder || field.label} 待输入」`;
    slot.toggleAttribute("data-zero-display", !calculated && Boolean(field.emptyDisplay));
    slot.toggleAttribute("data-input-fallback", Boolean(inputFallback));
    slot.setAttribute("contenteditable", "false");
    const control = element("span", "energy-field");
    control.setAttribute("role", "textbox");
    if (inputFallback) control.setAttribute("aria-description", `方案原文：${inputFallback}`);
    control.dataset.fieldLabel = `${field.label}${field.unit ? `（${field.unit}）` : ""}`;
    if (calculated) control.setAttribute("aria-label", `${control.dataset.fieldLabel}${field.id === "transformerInvestmentUsed" ? "（核定总额）" : "（自动计算）"}`);
    control.dataset.energyField = field.id;
    control.dataset.calculated = String(calculated);
    if (!calculated && field.inputMode) control.setAttribute("inputmode", field.inputMode);
    slot.append(control);
    showFieldValue(control, calculated ? formulaValue(draft.snapshot.calculations?.[field.id]) ?? "" : fieldValue(field.id));
    if (!calculated) refreshInlineDefault(control, field.id);
    control.title = control.getAttribute("aria-label");
    if (!fieldNodes.has(field.id)) fieldNodes.set(field.id, []);
    fieldNodes.get(field.id).push(control);
    if (calculated) control.addEventListener("dblclick", () => {
      const directInput = draft.snapshot.calculations?.[field.id]?.directInput;
      if (directInput) {
        showParameters([directInput.field], directInput, field.id);
        return;
      }
      const { inputs } = reviewInputsFor(field.id);
      if (inputs.length) showParameters(inputs, undefined, field.id);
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
      const reference = defaultParameter(field.id);
      const entered = reference && !reference.requiresVerification && text === reference.value ? "" : text;
      const previous = reference ? draft.values[field.id]?.trim() ?? "" : fieldValue(field.id);
      if (event.isComposing || entered === previous) return;
      const separateEdit = ["insertFromPaste", "insertFromDrop", "deleteByCut"].includes(event.inputType);
      rememberEdit(separateEdit ? null : control);
      if (reference && !entered) delete draft.values[field.id];
      else draft.values[field.id] = entered;
      draft.dirty = reference ? hasDraftChanges(draft) : true;
      for (const peer of fieldNodes.get(field.id)) {
        if (peer !== control) showFieldValue(peer, fieldValue(field.id));
        if (reference) refreshInlineDefault(peer, field.id);
      }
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

  function renderParts(host, parts, fields, inputFallbacks) {
    host.replaceChildren();
    for (const part of parts) {
      if (typeof part === "string") {
        if (part) host.append(document.createTextNode(part));
      } else if (fields.has(part.field)) host.append(fieldEditor(fields.get(part.field), inputFallbacks?.[part.field]));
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
        renderParts(host, typeof old === "string" ? [old] : old, fields, block.inputFallbacks);
        editorsEnabled = undefined;
        syncControls();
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
      const parts = block.fixedText ? block.parts : draft.edits[block.id] ?? block.parts;
      renderParts(content, typeof parts === "string" ? [parts] : parts, fields, block.inputFallbacks);
      if (block.fixedText) content.setAttribute("contenteditable", "false");
      else paragraphEdit(block, content, fields);
    }
    container.append(content);
    if (!block.formulas?.length) {
      if (removed) container.hidden = true;
      return container;
    }
    const list = element("div", "energy-formula-list");
    for (const id of block.formulas) {
      const wrapper = element("details", "energy-formula");
      const summary = element("summary");
      const detail = element("div", "energy-formula-detail");
      wrapper.append(summary, detail);
      if (!formulaNodes.has(id)) formulaNodes.set(id, []);
      formulaNodes.get(id).push({ wrapper, summary, detail });
      list.append(wrapper);
    }
    container.append(list);
    return container;
  }

  function renderExhibit(exhibit, imageTitles) {
    const figure = element("figure", "energy-exhibit");
    const remove = button("", "energy-icon-button energy-exhibit-remove", () => void mutate("remove-exhibit", { id: exhibit.id }, "正在移除…"), "close");
    remove.setAttribute("aria-label", `移除${exhibit.title}`);
    remove.title = "移除";
    if (exhibit.kind === "image") {
      const image = element("img");
      image.src = taskURL(draft, "image", { id: exhibit.assetId }, true);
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

  function reportSources(sources, label) {
    if (!sources?.length) return null;
    const references = element("details", "energy-report-sources");
    references.append(element("summary", "", `${label} · ${sources.length} 条`));
    const list = element("ul");
    for (const source of sources) {
      const item = element("li");
      const title = [source.marker, source.name, source.locator].filter(Boolean).join(" · ");
      const upload = draft.snapshot?.state.sources?.find(item => item.id === source.documentId);
      if (source.documentId && (!upload || upload.archivedToLibrary)) {
        const link = element("a", "", title);
        link.href = archiveUrl(draft, source.documentId, "original", source.page);
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        item.append(link);
      } else item.append(element("strong", "", title));
      if (source.quote) item.append(element("p", "", source.quote));
      list.append(item);
    }
    references.append(list);
    return references;
  }

  function renderDocument() {
    editorsEnabled = undefined;
    const registries = [paragraphs, paragraphEditors, headings, fieldNodes, formulaNodes, anchors];
    const saved = registries.map(map => [...map]);
    const caret = editorCaret();
    for (const map of registries) map.clear();
    const jump = element("option", "", "章节");
    jump.value = "";
    if (!draft.adminSurface || !draft.snapshot) {
      paper.replaceChildren();
      outline.replaceChildren(jump);
      return;
    }
    try {
      const options = document.createDocumentFragment();
      options.append(jump);
      const fragment = buildDocument(options);
      refreshFormulas();
      paper.replaceChildren(fragment);
      outline.replaceChildren(options);
    } catch (error) {
      registries.forEach((map, index) => {
        map.clear();
        for (const [key, value] of saved[index]) map.set(key, value);
      });
      editorsEnabled = undefined;
      draft.error = "方案显示失败，请重新载入。";
      draft.refreshNeeded = true;
      renderStatus();
      return;
    }
    restoreEditorCaret(caret);
  }

  function buildDocument(options) {
    const { template, state } = draft.snapshot;
    const fieldMap = new Map(template.fields.map(field => [field.id, field]));
    const entries = energyOutlineEntries(template.blocks, draft.outline, draft.edits);
    const reportEvidence = new Map((state.reportEvidence || []).map(chapter => [chapter.chapterId, chapter.sources]));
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
        const sources = !removed && reportEvidence.get(block.id);
        const references = reportSources(sources, "本章资料依据");
        if (references) fragment.append(references);
        if (heading) {
          headings.set(block.id, { ...heading, custom });
          const option = element("option", "", "　".repeat(heading.level - 1) + energyHeadingText(heading));
          option.value = block.id;
          options.append(option);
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
    return fragment;
  }

  function render() {
    modelOptions();
    renderTimeline();
    syncActivity();
    connectAgent(draft);
    renderDocument();
    syncControls();
    openRainfallOffer(draft);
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

  function positionContext(menu, origin, pointer) {
    const box = origin?.getBoundingClientRect();
    const x = pointer?.clientX ?? box?.left ?? 0;
    const y = pointer?.clientY ?? box?.bottom ?? 0;
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
  }

  function showContext(origin, placement, pointer) {
    if (!draft?.snapshot || draft.pending || !placement.after) return;
    dismissContext();
    contextOrigin = origin;
    const heading = headings.get(placement.after);
    const { inputs, required } = reviewInputsFor(placement.result);
    const formula = draft.snapshot.calculations?.[placement.result];
    const pending = formulaValue(formula) == null || formula?.estimate != null;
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
      ...(inputs.length ? [[pending && formula?.issues?.length ? "核对参数" : pending && required.length ? "填写所需参数" : "调整参数",
        () => showParameters(inputs, undefined, placement.result)]] : []),
      ["项目参数", () => showParameters()],
      ["插入产品", () => setDatabase("products", placement.after), !placement.after],
      ...(origin === editorMenu && draft.adminSurface ? [["多目标比选", () => setDatabase("study")],
        ["下载当前基线审定版", () => void showReviewedReports(draft)], ["保存为报告模板", showPublishTemplate]] : []),
    ];
    context.replaceChildren(...choices.map(([label, action, disabled]) => {
      const choice = button(label, "energy-context-choice", () => { dismissContext(); action(); });
      choice.setAttribute("role", "menuitem");
      choice.disabled = Boolean(disabled);
      return choice;
    }));
    context.classList.remove("hidden");
    positionContext(context, origin, pointer);
    context.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
  }

  async function showReviewedReports(record) {
    try {
      const { items } = await api(taskURL(record, "database/portfolio/current", {}, true));
      if (!currentOffice(record)) return;
      const body = element("div", "energy-database-actions");
      for (const run of items) {
        const choice = element("a", "energy-button", run.projectName + " · 基线 " + run.baselineVersion + " · " + run.approvedCandidateId + " · " + run.id.slice(0, 8));
        choice.href = taskURL(record, "database/portfolio/export", { id: run.id, currentVersion: run.fingerprint }, true);
        choice.download = "";
        body.append(choice);
      }
      if (!items.length) body.append(button("进入组合与方案审定", "energy-button", () => { modal.close(); setDatabase("portfolio"); }));
      openModal("当前基线审定版", element("p", "", items.length ? "报告与测算表使用同一份签认记录，编辑中的草稿单独保留。" : "当前基线尚无财务审定版。"), body);
    } catch (error) { if (currentOffice(record)) openModal("读取审定版", element("p", "", error.message)); }
  }

  function openModal(title, ...contents) {
    modalTitle.textContent = title;
    modalBody.replaceChildren(...contents);
    if (!modal.open) modal.showModal();
  }

  function openRainfallOffer(record) {
    const offer = record?.rainfallOffer;
    if (!offer || !currentOffice(record) || record.pending || record.loading || modal.open) return;
    delete record.rainfallOffer;
    const explanation = element("p", "", `降水数据库中缺少「${offer.locality}」的可用数据。是否搜索并下载该地点的逐日降水数据？`);
    const scope = element("p", "", "查询使用项目所在地的行政区名和代表坐标。主源不可用时可切换到已配置的国内备用接口，下载结果保存在「降水数据」。");
    const feedback = element("p");
    feedback.setAttribute("role", "status");
    const actions = element("div", "energy-modal-actions");
    const cancel = button("暂不下载", "energy-button", () => modal.close());
    const confirm = button("同意并下载", "energy-button energy-primary", async () => {
      if (!currentOffice(record) || confirm.disabled || !modalBody.contains(actions)) return;
      confirm.disabled = cancel.disabled = true;
      feedback.classList.remove("energy-database-error");
      feedback.textContent = "正在查询并下载降水数据…";
      try {
        const result = await api(taskURL(record, "database/rainfall/acquisition"), {
          method: "POST",
          body: JSON.stringify({ offerToken: offer.token, decision: "download" }),
        });
        if (!currentOffice(record)) return;
        record.message = result.message || `已加载「${offer.locality}」的逐日降水数据。`;
        record.error = "";
        if (modal.open && modalBody.contains(actions)) {
          explanation.textContent = record.message;
          scope.hidden = true;
          feedback.textContent = "";
          actions.replaceChildren(button("完成", "energy-button", () => modal.close()),
            button("查看降水数据", "energy-button energy-primary", () => {
              modal.close();
              setDatabase("rainfall");
              databasePanels.inspectRainfall(record, result);
            }));
        }
        renderStatus();
        refreshDatabase();
      } catch (error) {
        if (!currentOffice(record) || !modalBody.contains(actions)) return;
        feedback.classList.add("energy-database-error");
        feedback.textContent = error.message || "降水数据下载失败，请重试。";
        confirm.disabled = cancel.disabled = false;
      }
    });
    actions.append(cancel, confirm);
    openModal("补充项目降水数据", explanation, scope, feedback, actions);
  }

  async function checkRainfallOffer(record) {
    if (!record || !currentOffice(record)) return;
    const id = (record.rainfallOfferCheck || 0) + 1;
    record.rainfallOfferCheck = id;
    try {
      const { offer } = await api(taskURL(record, "database/rainfall/acquisition", {}, true));
      if (!currentOffice(record) || record.rainfallOfferCheck !== id) return;
      record.rainfallOffer = offer;
      openRainfallOffer(record);
    } catch {
      if (!currentOffice(record) || record.rainfallOfferCheck !== id) return;
      record.message = "调研资料已处理，暂时无法检查降水数据。";
      renderStatus();
    }
  }

  function openWeatherOffer(record) {
    const offer = record?.weatherOffer;
    if (!offer || !currentOffice(record) || record.pending || record.loading || modal.open) return;
    delete record.weatherOffer;
    if (databasePage === "weather") return;
    const fingerprint = JSON.stringify([offer.locality, offer.startDate, offer.endDate]);
    if (fingerprint === record.weatherOfferShown) return;
    record.weatherOfferShown = fingerprint;
    showWeatherDownload(offer, {
      openModal,
      closeModal: body => { if (modalBody.contains(body)) modal.close(); },
      canConfirm: () => currentOffice(record) && !record.pending && !record.loading,
      request: body => api(taskURL(record, "database/weather"), { method: "POST", body: JSON.stringify(body) }),
      onSuccess(result) {
        record.message = result.message || "已保存项目采暖期气温数据。";
        record.error = "";
        renderStatus();
        setDatabase("weather");
      },
    });
  }

  async function checkWeatherOffer(record) {
    const values = record?.snapshot?.state?.values;
    if (!values?.heatingPeriod?.trim() || !currentOffice(record)) return;
    const request = (record.weatherOfferCheck ?? 0) + 1;
    record.weatherOfferCheck = request;
    try {
      const { offer } = await api(taskURL(record, "database/weather", {}, true));
      if (!currentOffice(record) || record.weatherOfferCheck !== request) return;
      record.weatherOffer = offer;
      openWeatherOffer(record);
    } catch {
      if (!currentOffice(record) || record.weatherOfferCheck !== request) return;
      record.message = "调研资料已处理，暂时无法检查本地气象数据。";
      renderStatus();
    }
  }

  modal.addEventListener("close", () => {
    openRainfallOffer(draft);
    openWeatherOffer(draft);
  });

  function showPublishTemplate() {
    const record = draft;
    if (!record?.adminSurface || !record.snapshot) return;
    if (record.dirty || !record.snapshot.state.savedAt) {
      openModal("保存为报告模板", element("p", "", "请先点击「确认保存」，再发布此工作区的报告模板。"));
      return;
    }
    const note = element("p", "", "发布后，本工作区的合同能源报告将复用当前保存的章节和正文。请核对其中是否含有仅适用于本项目的内容。");
    const actions = element("div", "energy-modal-actions");
    const publish = button("确认发布模板", "energy-button energy-primary", async () => {
      publish.disabled = true;
      try {
        await api(taskURL(record, "report-template"), { method: "POST", body: JSON.stringify({ revision: record.snapshot.state.revision }) });
        if (!currentOffice(record)) return;
        modal.close();
        record.error = "";
        record.message = "报告模板已保存。";
      } catch (error) {
        if (adminDenied(error)) await discardAdminData(record);
        record.error = adminErrorMessage(error, "proposal");
      } finally {
        publish.disabled = false;
        if (currentOffice(record)) syncControls();
      }
    });
    actions.append(button("取消", "energy-button", () => modal.close()), publish);
    openModal("保存为报告模板", note, actions);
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

  function showParameters(ids, directInput, formulaId, openDefault = false) {
    if (draft?.pending) return;
    const record = draft;
    const focusedDefault = openDefault ? ids?.[0] : undefined;
    const singleTransformer = ids?.some(id => id.startsWith("transformer") && !transformerProjectFields.has(id));
    if (singleTransformer) {
      const load = ids.some(id => transformerLoadFields.includes(id) || id === "transformerCapacity");
      ids = [...new Set([...transformerDeviceFields, ...(load ? transformerLoadFields : []), ...ids])];
    } else if (ids?.some(id => conditionalDefaultInputs.has(id))) {
      ids = [...new Set(ids.flatMap(id => conditionalDefaultInputs.has(id) ? [conditionalDefaultInputs.get(id), id] : [id]))];
    }
    const archivalFields = new Set((record.snapshot.surveyFields || []).filter(field => field.archiveOnly).map(field => field.id));
    const fields = record.snapshot.template.fields.filter(field => !isCalculated(field) && !archivalFields.has(field.id) && !usesSurveyDerivation(field.id) &&
      (ids ? ids.includes(field.id) : !fieldNodes.has(field.id) || defaultParameter(field.id) || conditionalDefaultFields.has(field.id)));
    if (singleTransformer) fields.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    const conflicts = new Map((draft.snapshot.finance?.conflicts || []).map(conflict => [conflict.proposalField || conflict.id, conflict]));
    const form = element("form", "energy-modal-form");
    const items = element("div", "energy-parameters");
    const inputs = new Map();
    let refreshPreview;
    if (!fields.length) items.append(element("p", "", "这里没有需要填写的参数。"));
    for (const field of fields) {
      const row = element("div", "energy-parameter");
      const fieldLabel = directInput?.field === field.id ? directInput.label : field.label;
      const label = element("label", "", `${fieldLabel}${field.unit ? `（${field.unit}）` : ""}`);
      const savedValue = fieldValue(field.id);
      const mountOptions = field.id === "solarMountType" ? [
        ["", "按方案判断"],
        ["屋顶", "屋顶"],
        ["地面", "地面"],
        ["建筑墙面", "建筑墙面"],
      ] : undefined;
      const input = element(mountOptions ? "select" : "textarea", "energy-modal-input");
      if (mountOptions) {
        if (!mountOptions.some(([value]) => value === savedValue)) mountOptions.push([savedValue, savedValue]);
        for (const [value, caption] of mountOptions) {
          const option = element("option", "", caption);
          option.value = value;
          input.append(option);
        }
      } else {
        input.rows = 1;
        input.maxLength = 3000;
        input.placeholder = field.placeholder || "待输入";
      }
      input.id = `energy-parameter-${field.id}`;
      label.htmlFor = input.id;
      input.value = savedValue;
      const conflict = conflicts.get(field.id);
      if (conflict) {
        row.classList.add("energy-finance-conflict");
        input.setAttribute("aria-invalid", "true");
        input.title = `测算值 ${conflict.finance}`;
      }
      let reference = defaultParameter(field.id);
      const previewsDefault = conditionalDefaultInputs.has(field.id) ||
        transformerLoadFields.includes(field.id) && Boolean(defaultParameter("transformerCapacity"));
      const hasDefaultControl = Boolean(reference) || previewsDefault;
      const original = hasDefaultControl ? record.values[field.id]?.trim() ?? "" : input.value.trim();
      let touched = false;
      let resetToDefault = false;
      const enteredValue = () => {
        const value = input.value.trim();
        if (!hasDefaultControl) return value;
        if (!touched) return original;
        return resetToDefault || (reference && !reference.requiresVerification && value === reference.value) ? "" : value;
      };
      const entry = { enteredValue, original, hasDefaultControl };
      inputs.set(field.id, entry);
      row.append(label);
      if (hasDefaultControl) {
        const details = element("div", "energy-default-detail");
        details.id = `${input.id}-default`;
        details.hidden = focusedDefault !== field.id;
        const badge = button("", "energy-default-label", () => {
          details.hidden = !details.hidden;
          badge.setAttribute("aria-expanded", String(!details.hidden));
        });
        badge.setAttribute("aria-controls", details.id);
        badge.setAttribute("aria-expanded", String(!details.hidden));
        const useDefault = button("采用默认值", "energy-default-label", () => {
          touched = true;
          resetToDefault = true;
          input.value = reference?.value ?? "";
          updateBadge();
          badge.focus();
          refreshPreview?.();
        });
        function updateBadge() {
          const active = !enteredValue();
          badge.textContent = active ? "默认值" : "查看默认值";
          badge.setAttribute("aria-label", `查看${fieldLabel}的默认值依据${active ? "，当前已采用默认值" : ""}`);
          useDefault.hidden = active;
        }
        input.addEventListener("input", () => {
          touched = true;
          resetToDefault = !input.value.trim();
          updateBadge();
        });
        input.addEventListener("blur", () => { if (!enteredValue()) input.value = reference?.value ?? ""; });
        const defaultValue = element("p");
        const description = element("p");
        const sources = element("div");
        details.append(defaultValue, description, sources, useDefault);
        function showReference(next) {
          const active = !enteredValue();
          reference = next;
          input.placeholder = next?.value ?? field.placeholder ?? "待输入";
          if (active && (document.activeElement !== input || !touched)) input.value = next?.value ?? "";
          defaultValue.textContent = next ? `${next.value}${field.unit ? ` ${field.unit}` : ""}` : "";
          description.textContent = next?.description ?? "";
          badge.hidden = !next;
          if (!next) {
            details.hidden = true;
            badge.setAttribute("aria-expanded", "false");
          }
          sources.replaceChildren();
          for (const source of next?.sources ?? []) {
            if (/^https?:\/\//iu.test(source.url)) {
              const link = element("a", "energy-default-source", source.label);
              link.href = source.url;
              link.target = "_blank";
              link.rel = "noopener noreferrer";
              sources.append(link);
            } else sources.append(element("p", "", source.label));
          }
          updateBadge();
        }
        showReference(reference);
        if (previewsDefault) entry.showReference = showReference;
        const valueRow = element("div", "energy-parameter-value");
        valueRow.append(input, badge);
        row.append(valueRow, details);
      } else row.append(input);
      items.append(row);
    }
    const apply = button("应用参数", "energy-button energy-primary");
    apply.type = "submit";
    const actions = element("div", "energy-modal-actions");
    actions.append(apply);
    const inputChanges = () => [...inputs].flatMap(([field, { enteredValue, original }]) => {
      const value = enteredValue();
      return value === original ? [] : [[field, value]];
    });
    if (singleTransformer && ids.includes("transformerActualKva")) {
      const basis = element("p", "energy-transformer-load-basis");
      const model = items.querySelector("#energy-parameter-transformerOldModel");
      const describeBasis = () => {
        const name = model?.value.trim();
        basis.textContent = `原变压器${name ? `（${name}）` : ""}的单台负载率＝该台实际负载 ÷ 该台额定容量 × 100%。`;
      };
      describeBasis();
      items.addEventListener("input", describeBasis);
      items.addEventListener("click", describeBasis);
      form.append(basis);
    }
    form.append(items);
    const previewsDefaults = [...inputs.values()].some(input => input.showReference);
    if (formulaId || previewsDefaults) {
      const initial = record.snapshot.calculations?.[formulaId];
      const preview = element("p", "energy-parameter-preview", initial?.estimateBasis
        ? `${initial.label} ${formulaValue(initial)} ${initial.unit}。${initial.estimateBasis}`
        : "修改参数后可预览结果，点击应用更新方案。");
      preview.setAttribute("role", "status");
      if (formulaId) form.append(preview);
      let previewTimer;
      let previewSequence = 0;
      refreshPreview = () => {
        clearTimeout(previewTimer);
        const sequence = ++previewSequence;
        preview.textContent = "正在计算预览…";
        const current = () => modal.open && form.isConnected && draft === record &&
          (getWorkspace() || "") === record.workspace && sequence === previewSequence;
        previewTimer = setTimeout(async () => {
          if (!current()) return;
          try {
            const { calculations, projectDefaults } = await requestCalculation(record, { ...record.values, ...Object.fromEntries(inputChanges()) });
            if (!current()) return;
            if (projectDefaults) for (const [id, entry] of inputs) entry.showReference?.(projectDefaults[id]);
            if (!formulaId) return;
            const formula = calculations[formulaId];
            const value = formulaValue(formula);
            const issue = formula?.issues?.map(item => item.message).join(" ");
            preview.textContent = value == null ? `${formula?.label ?? "计算结果"} 待核${issue ? `。${issue}` : ""}`
              : `${formula.label} ${value}${formula.unit && value !== "—" ? ` ${formula.unit}` : ""}${formula.estimateBasis ? `。${formula.estimateBasis}` : ""}`;
          } catch (error) {
            if (current()) preview.textContent = `公式预览失败。${error.message || "可修改参数后重试。"}`;
          }
        }, 200);
      };
      items.addEventListener("input", refreshPreview);
    }
    form.append(actions);
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (draft !== record || record.pending) { modal.close(); return; }
      const changes = inputChanges();
      if (changes.length) {
        rememberEdit();
        for (const [field, value] of changes) {
          if (!value && inputs.get(field).hasDefaultControl) delete record.values[field];
          else record.values[field] = value;
        }
        applyEditorChange();
      } else modal.close();
      recalculate(record, true);
    });
    openModal(singleTransformer && ids.every(id => id.startsWith("transformer")) ? "单台变压器参数" : "项目参数", form);
    (items.querySelector(".energy-default-label[aria-expanded=true]") || items.querySelector("textarea, select"))?.focus();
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

  prompt.addEventListener("input", () => { if (draft) draft.prompt = prompt.value; syncControls(); });
  prompt.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key === "Tab" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !prompt.value && !promptHint.hidden) {
      event.preventDefault();
      prompt.setRangeText(prompt.placeholder, 0, 0, "end");
      prompt.dispatchEvent(new window.Event("input", { bubbles: true }));
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!send.disabled) composer.requestSubmit();
    }
  });
  models.addEventListener("change", () => { draft.model = models.value; });
  async function submitEnergyChat(message) {
    const record = draft;
    if (!agent && /多目标|比选/u.test(message)) {
      try {
        const intent = await api(taskURL(record, "database/portfolio/intent"), { method: "POST", body: JSON.stringify({ message, localStudy: true }) });
        if (!currentOffice(record)) return;
        if (intent.kind === "clarify") { record.message = intent.question; renderStatus(); return; }
        if (intent.kind === "study") {
          if (prompt.value.trim() === message) { prompt.value = record.prompt = ""; syncControls(); }
          setDatabase("study", intent.objective);
          return;
        }
      } catch (error) { if (currentOffice(record)) { record.error = error.message; renderStatus(); } return; }
    }
    const publicChat = message === SURVEY_SEARCH_SUGGESTION;
    const job = { type: "chat", id: crypto.randomUUID(), controller: new AbortController(), progress: { phase: "preparing" } };
    const input = { chatId: job.id, message, model: models.value || undefined, ...(!publicChat && { after: lastAnchor }) };
    if (!await mutate("chat", input, "正在处理方案…", undefined, job, publicChat)) return;
    if (record.prompt.trim() === message) record.prompt = "";
    if (draft === record) { prompt.value = record.prompt; syncControls(); }
  }
  composer.addEventListener("submit", event => {
    event.preventDefault();
    if (!send.disabled) void submitEnergyChat(prompt.value.trim());
  });
  async function importSurveyFiles(files, archiveToLibrary = !!draft?.archiveUploads) {
    if (!files.length) return;
    const record = draft;
    const totalFiles = files.length;
    const job = { type: "import", id: crypto.randomUUID(), controller: new AbortController(), progress: { phase: "preparing", totalFiles, fileIndex: 1, fileName: files[0].name } };
    const model = agent ? getSelectedModel() : models.value;
    const imported = await mutate("import", { importId: job.id, model: model || undefined, archiveToLibrary }, "正在提取调研资料…", async (record) => {
      const packed = await uploadFiles(files, false, (file, fileIndex) =>
        { job.controller.signal.throwIfAborted(); setProgress(record, job, { phase: "preparing", totalFiles, fileIndex, fileName: file.name }); });
      setProgress(record, job, { phase: "uploading", totalFiles });
      return { files: packed };
    }, job);
    if (imported) {
      await checkRainfallOffer(record);
      await checkWeatherOffer(record);
    }
    return imported;
  }
  documents.addEventListener("change", () => {
    const files = Array.from(documents.files);
    documents.value = "";
    void importSurveyFiles(files);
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
  taskPicker.addEventListener("keydown", event => {
    if (event.target === taskToggle && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      openTaskList(event.key === "ArrowDown" ? "first" : "last");
      return;
    }
    if (taskList.hidden || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const options = [...taskList.querySelectorAll(".energy-task-option")];
    const index = options.findIndex(option => option.parentElement.contains(event.target));
    const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
      : (options.length + index + (event.key === "ArrowDown" ? 1 : -1)) % options.length;
    options[next]?.focus();
  });
  const closeTasksOnBlur = event => {
    if (!taskPicker.contains(event.relatedTarget) && !taskContext.contains(event.relatedTarget)) closeTaskList();
  };
  taskPicker.addEventListener("focusout", closeTasksOnBlur);
  taskContext.addEventListener("focusout", closeTasksOnBlur);
  toolPicker.addEventListener("focusout", event => {
    if (!toolPicker.contains(event.relatedTarget)) closeToolMenu();
  });
  toolPicker.addEventListener("keydown", event => {
    const { key } = event;
    if (event.target === toolToggle && ["ArrowDown", "ArrowUp"].includes(key)) {
      event.preventDefault();
      openToolMenu(key === "ArrowUp");
      return;
    }
    if (toolMenu.hidden) return;
    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeToolMenu(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
    event.preventDefault();
    const current = toolItems.indexOf(event.target);
    const index = key === "Home" ? 0 : key === "End" ? toolItems.length - 1 :
      (toolItems.length + current + (key === "ArrowDown" ? 1 : -1)) % toolItems.length;
    toolItems[index]?.focus();
  });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && !taskList.hidden) {
      event.preventDefault();
      event.stopPropagation();
      if (taskContext.classList.contains("hidden")) closeTaskList(true);
      else closeTaskContext(true);
      return;
    }
    if (taskPicker.contains(event.target) || taskContext.contains(event.target)) return;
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
  document.addEventListener("pointerdown", event => {
    if (!toolPicker.contains(event.target)) closeToolMenu();
    if (!taskPicker.contains(event.target) && !taskContext.contains(event.target)) closeTaskList();
    if (!context.contains(event.target) && !editorMenu.contains(event.target)) dismissContext();
  });
  document.addEventListener("visibilitychange", refreshOpenProposal);
  window.addEventListener("focus", refreshOpenProposal);
  paper.addEventListener("compositionstart", () => { composing = true; });
  paper.addEventListener("compositionend", () => { composing = false; });
  window.setInterval(refreshOpenProposal, PROPOSAL_SYNC_MS);
  setDrawer(false);

  return {
    open(taskId = null) { return taskId === null ? openCategory() : startOffice(taskId); },
    close() { showCategory(); view = "closed"; },
    composerTools() {
      if (!agent || !draft?.snapshot || !currentOffice(draft)) return [];
      return [
        { name: "填入比选提示词", description: "按九项目标比较方案，可编辑后发送。", run: () => agent.insertPrompt?.() },
        { name: "改造机会诊断", description: "按调研资料与现场现象筛选技术措施，核对排除条件及待补数据。",
          run: () => void agent.send("请调用 EnergyMeasureDiagnosis，使用 request_review 诊断当前任务的改造机会，让我确认排查范围。") },
        { name: "调研报告智能补全工具", description: "从数据检索中寻找空白字段的依据，复核后填入调研报告。",
          run: () => void agent.send("请调用调研报告智能补全工具（EnergySurveyComplete），从当前任务的数据检索中补齐缺失的调研字段。") },
        { ...ENERGY_REPORT_TOOL, run: () => void agent.send(ENERGY_REPORT_TOOL.command) },
        ...ENERGY_TOOLS.map(tool => ({ ...tool, run: () => {
          const current = draft?.snapshot?.[tool.field];
          if (current && ["choose", "review"].includes(current.status)) {
            revealActivity();
            activity.focus({ preventScroll: true });
          } else void mutate(tool.action, { op: "start" }, tool.pending);
        } })),
        { name: "上传调研资料", description: "提取资料中的调研字段，可同时归档到数据检索。", run: () => {
          revealActivity();
          documents.click();
        } },
      ];
    },
    workspaceChanged() {
      const workspace = getWorkspace() || "";
      databasePanels.workspaceChanged(workspace);
      if (view === "category") {
        renderBuildingTypes();
        void loadCategoryTasks();
      } else if (view === "office" && draft?.workspace !== workspace) {
        if (modal.open) modal.close();
        if (financeOpen) setFinance(false);
        if (databasePage) setDatabase(null);
        if (drawerOpen) setDrawer(false);
        dismissContext();
        void startOffice();
      }
    },
  };
}
