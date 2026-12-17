import { createRsiDashboard } from "./energy-rsi.js";
import { createLearningPanel } from "./energy-learning.js";

const resource = "database/feedback";
const localTime = time => new Date(Date.parse(time) + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ");

function el(tag, style, text) {
  const item = document.createElement(tag);
  if (style) item.className = style;
  if (text !== undefined) item.textContent = text;
  return item;
}
function button(text, action, primary = false) {
  const item = el("button", "energy-button" + (primary ? " energy-primary" : ""), text);
  item.type = "button";
  item.addEventListener("click", action);
  return item;
}
function field(label, type, choices) {
  const item = el(choices ? "select" : "input");
  item.setAttribute("aria-label", label);
  if (choices) for (const [value, title] of choices) item.append(Object.assign(el("option", "", title), { value }));
  else item.type = type;
  return item;
}
function fieldTitle(row) {
  return row.label + (row.unit ? "（" + row.unit + "）" : "");
}
function sourceName(row, tools) {
  return row.tool ? tools[row.tool] : "调研报告";
}
function printReport(result, task) {
  const host = el("section", "energy-feedback-print");
  host.append(el("h1", "", "数据回流日志"), el("p", "", task + " · " + result.taskId + " · 共 " + result.counts.total + " 条 · 北京时间"));
  const table = el("table");
  const head = table.createTHead().insertRow();
  for (const title of ["记录时间", "来源与操作", "字段或参数", "原值", "确认值", "溯源"]) head.append(el("th", "", title));
  const body = table.createTBody();
  for (const item of result.items) {
    const row = body.insertRow();
    for (const text of [localTime(item.time), sourceName(item, result.tools) + " · " + item.change, fieldTitle(item),
      item.before || "—", item.after || "—", [item.reason, item.actor, "版本 " + item.revision, item.source, item.newSource, item.id].filter(Boolean).join(" · ")]) {
      row.insertCell().textContent = text;
    }
  }
  host.append(table);
  document.body.append(host);
  try { window.print(); } finally { host.remove(); }
}

export function createFeedbackPanel(options, record) {
  const panel = el("section", "energy-database-panel energy-feedback");
  panel.setAttribute("aria-label", "数据回流与学习");
  const header = el("div", "energy-database-panel-header");
  const task = el("span");
  const heading = el("div", "feedback-title");
  heading.append(el("h2", "", "数据回流与学习"), task);
  const format = field("导出格式", null, [["xlsx", "Excel 表格"], ["csv", "CSV"], ["json", "JSON"], ["print", "打印 / 存为 PDF"]]);
  const download = button("导出日志", exportLog, true);
  download.title = "导出当前查询的全部记录";
  const actions = el("div", "feedback-actions");
  const archive = button("导出跨项目样本", () => exportSamples(false));
  const actuals = button("下载跨项目实绩", () => exportSamples(true));
  actuals.title = "仅下载已声明真实来源的客户答复、实测节能量和财务凭证结果（Excel 或 JSON）";
  function exportSamples(actualOnly) {
    if (!options.canInteract(record) || !options.downloadRsi || archive.hidden) return;
    return run("正在核对当前工作区的项目台账…", async signal => {
      await options.downloadRsi(record, signal, actualOnly);
      signal.throwIfAborted();
      notice.textContent = actualOnly ? "已下载当前工作区的真实回流结果，请按项目权限保管。" : "已导出当前工作区的 RSI 样本，请按项目权限保管。";
    });
  }
  archive.title = "导出本账号在当前工作区的全部 RSI 样本（Excel 或 JSON），包含项目数据，不受本页日志筛选影响";
  actions.append(button("刷新", () => reload()), format, download, archive, actuals);
  header.append(heading, actions);
  const scroll = el("div", "energy-database-scroll");
  const stats = el("div", "feedback-stats");
  const note = el("p", "feedback-note", "仅记录本任务已保存的调研字段和已确认的工具参数变更。日志用于复核，不会自动改写默认值或公式。");
  const filters = el("form", "feedback-filters");
  const keyword = field("搜索字段、值或来源", "search");
  keyword.placeholder = "搜索字段、值或来源";
  keyword.maxLength = 150;
  const origin = field("记录来源", null, [["", "全部来源"], ["survey", "调研报告"], ["tool", "全部工具确认卡"]]);
  const change = field("变更类型", null, [["", "全部变更"], ["修正", "修正"], ["新增", "新增"], ["清除", "清除"]]);
  const from = field("起始日期", "date"), to = field("截止日期", "date");
  const range = el("div", "feedback-range");
  range.append(from, el("span", "", "至"), to);
  const submit = el("button", "energy-button energy-primary", "查询");
  submit.type = "submit";
  const reset = button("重置", () => {
    for (const input of [keyword, origin, change, from, to]) input.value = "";
    void refresh();
  });
  filters.append(keyword, origin, change, range, submit, reset);
  filters.addEventListener("submit", event => { event.preventDefault(); void refresh(); });
  const notice = el("div", "feedback-notice");
  notice.setAttribute("role", "status");
  const list = el("div", "feedback-list");
  const pager = el("div", "feedback-actions feedback-pager");
  const position = el("span");
  const prev = button("上一页", () => refresh(result.offset - result.limit));
  const next = button("下一页", () => refresh(result.offset + result.limit));
  pager.append(position, prev, next);
  scroll.append(note, stats, filters, notice, list, pager);
  const tabs = el("div", "learning-tabs");
  const logsTab = button("回流日志", () => show(false));
  const reviewTab = button("学习审核", () => show(true));
  const dashboard = createRsiDashboard(options, record);
  const analysisTab = button("实绩看板", () => show("analysis"));
  tabs.append(logsTab, reviewTab, analysisTab);
  const learning = createLearningPanel(options, record, id => {
    for (const control of [origin, change, from, to]) control.value = "";
    keyword.value = id;
    show(false);
  });
  let reviewing = false;
  function toggle() {
    analysisTab.hidden = !record.adminSurface || !options.rsiAnalysis;
    if (analysisTab.hidden && reviewing === "analysis") { reviewing = false; dashboard.close(); }
    logsTab.setAttribute("aria-pressed", String(!reviewing));
    reviewTab.setAttribute("aria-pressed", String(reviewing === true));
    analysisTab.setAttribute("aria-pressed", String(reviewing === "analysis"));
    scroll.hidden = Boolean(reviewing);
    format.hidden = download.hidden = Boolean(reviewing);
    actuals.hidden = archive.hidden = Boolean(reviewing) || !record.adminSurface || !options.downloadRsi;
    learning.panel.hidden = reviewing !== true;
    dashboard.panel.hidden = reviewing !== "analysis";
  }
  function show(next) {
    reviewing = next;
    close();
    learning.close();
    dashboard.close();
    toggle();
    void reload();
  }
  function reload() {
    toggle();
    task.textContent = reviewing === "analysis" ? "当前工作区" : options.getTaskTitle(record) || "当前任务";
    if (reviewing === "analysis") return dashboard.refresh();
    return reviewing ? learning.refresh() : refresh();
  }
  toggle();
  panel.append(header, tabs, scroll, learning.panel, dashboard.panel);

  let controller, result, applied;
  function params() {
    const source = origin.value;
    const values = { q: keyword.value.trim(), change: change.value, from: from.value, to: to.value };
    if (source === "survey" || source === "tool") values.kind = source;
    else if (source) values.tool = source;
    return Object.fromEntries(Object.entries(values).filter(([, value]) => value));
  }
  function controls() {
    const dirty = JSON.stringify(applied) !== JSON.stringify(params());
    const disabled = Boolean(controller) || dirty || !result?.counts.total;
    download.disabled = disabled;
    actuals.disabled = archive.disabled = Boolean(controller);
    prev.disabled = disabled || !result?.offset;
    next.disabled = disabled || result.offset + result.limit >= result.counts.total;
    pager.hidden = !result || result.counts.total <= result.limit;
    if (dirty && result && !controller) notice.textContent = "筛选条件已变更，请点击查询。";
  }
  filters.addEventListener("input", controls);
  filters.addEventListener("change", controls);
  function render(data) {
    if (origin.options.length === 3) {
      for (const [key, title] of Object.entries(data.tools)) origin.append(Object.assign(el("option", "", title), { value: key }));
    }
    stats.replaceChildren();
    for (const [key, label] of [["total", "筛选结果"], ["survey", "调研字段"], ["tool", "工具参数"], ["corrections", "其中修正"]]) {
      const item = el("div");
      item.append(el("span", "", label), el("strong", "", data.counts[key].toLocaleString("zh-CN")));
      stats.append(item);
    }
    list.replaceChildren();
    if (!data.items.length) {
      const empty = el("div", "feedback-empty");
      const filtered = Object.keys(applied).length > 0;
      empty.append(el("strong", "", filtered ? "没有匹配的记录" : "当前任务暂无回流记录"),
        el("p", "", filtered ? "请调整筛选条件，或重置后查看全部记录。" : "保存调研字段或修改工具参数并确认测算后，变更将显示在这里。"));
      list.append(empty);
      return;
    }
    const head = el("div", "feedback-grid feedback-head");
    for (const label of ["时间（北京时间）", "来源", "字段或参数", "原值", "确认值", "变更"]) head.append(el("span", "", label));
    list.append(head);
    for (const row of data.items) {
      const item = el("details");
      const summary = el("summary", "feedback-grid");
      for (const [name, text] of [["时间", localTime(row.time)], ["来源", sourceName(row, data.tools)], ["字段", fieldTitle(row)],
        ["原值", row.before || "—"], ["确认值", row.after || "—"], ["变更", row.change]]) {
        const cell = el("span", "", text);
        cell.dataset.caption = name;
        summary.append(cell);
      }
      const info = el("dl");
      for (const [key, value] of [["操作", row.reason + " · " + row.actor + " · 任务版本 " + row.revision],
        ["原值来源", row.source], ["新值来源", row.newSource], ["字段编号", row.field], ["卡片编号", row.operationId],
        ["推荐依据编号", row.recommendationSourceId], ["审核编号", row.reviewId], ["事件编号", row.id]]) {
        if (value) info.append(el("dt", "", key), el("dd", "", value));
      }
      item.append(summary, info);
      list.append(item);
    }
    position.textContent = (data.offset + 1) + "–" + (data.offset + data.items.length) + " / " + data.counts.total + " 条";
  }
  function close() {
    controller?.abort();
    controller = undefined;
  }
  async function run(message, action) {
    close();
    const current = controller = new AbortController();
    notice.textContent = message;
    controls();
    try {
      await action(current.signal);
    } catch (error) {
      if (!current.signal.aborted) notice.textContent = error.message || "读取日志失败，请刷新后重试。";
    } finally {
      if (controller === current) { controller = undefined; controls(); }
    }
  }
  async function refresh(offset) {
    task.textContent = options.getTaskTitle(record) || "当前任务";
    const query = params();
    const page = offset === undefined ? {} : { offset, snapshot: result.snapshot };
    result = undefined;
    list.replaceChildren();
    stats.replaceChildren();
    await run("正在读取回流日志…", async signal => {
      const data = await options.request(record, resource, { ...query, ...page }, undefined, signal);
      signal.throwIfAborted();
      applied = query;
      result = data;
      notice.textContent = "";
      render(data);
      scroll.scrollTop = 0;
    });
  }
  async function exportLog() {
    if (!result || download.disabled || !options.canInteract(record)) return;
    const query = { ...applied, format: format.value, snapshot: result.snapshot };
    await run("正在准备全部筛选记录…", async signal => {
      if (query.format === "print") {
        const data = await options.request(record, resource, query, undefined, signal);
        signal.throwIfAborted();
        if (options.canInteract(record)) printReport(data, task.textContent);
      } else {
        await options.downloadFeedback(record, query, signal);
        signal.throwIfAborted();
      }
      notice.textContent = "";
    });
  }
  controls();
  return { panel, refresh: reload, close() { close(); learning.close(); dashboard.close(); } };
}
