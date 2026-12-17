const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });
const fmt = value => Number.isFinite(value) ? number.format(value) : "—";
const pct = value => Number.isFinite(value) ? percent.format(value) : "—";
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, click) {
  const control = el("button", text, "energy-button");
  control.type = "button";
  control.addEventListener("click", click);
  return control;
}

function section(title, note) {
  const box = el("section", null, "rsi-box");
  box.append(el("h3", title), el("p", note));
  return box;
}

function table(headers, rows) {
  const host = el("div", null, "energy-table-scroll");
  const grid = el("table", null, "energy-table");
  const head = grid.createTHead().insertRow();
  for (const title of headers) head.append(Object.assign(el("th", title), { scope: "col" }));
  const body = grid.createTBody();
  host.append(grid);
  let page = 0;
  const label = el("span");
  const prev = button("上一组", () => render(page - 1)), next = button("下一组", () => render(page + 1));
  function render(index) {
    page = index;
    body.replaceChildren();
    for (const row of rows.slice(page * 20, (page + 1) * 20)) {
      const tr = body.insertRow();
      for (const value of row) tr.insertCell().textContent = value ?? "—";
    }
    prev.disabled = page === 0;
    next.disabled = (page + 1) * 20 >= rows.length;
    label.textContent = " 第 " + (page + 1) + " / " + Math.ceil(rows.length / 20) + " 页 ";
  }
  if (rows.length > 20) host.append(prev, label, next);
  render(0);
  return host;
}

function bar(name, ratio, text, actual = false) {
  const row = el("div", null, "rsi-bar");
  const track = el("div"), fill = el("i", null, actual ? "observed" : "");
  track.setAttribute("aria-hidden", "true");
  fill.style.width = Math.max(0, Math.min(100, ratio * 100)) + "%";
  track.append(fill);
  row.append(el("span", name), track, el("strong", text));
  return row;
}

const reviewStates = { approved: "已通过", rejected: "已驳回", applied: "已应用 · 跟踪中", completed: "已完成人工复核",
  revoked: "已撤销", rolled_back: "已回滚", pending: "待审核" };
const reviewActions = { approve: "审核通过", reject: "驳回", apply: "应用策略", revoke: "撤销批准",
  complete: "登记复核结果", rollback: "回滚策略", auto_rollback: "系统自动回滚" };

function reviewSection(flow, submit, projects) {
  const mode = { auto: "自动策略开启", disabled: "自动策略已禁用", paused: "自动策略已暂停", quarantined: "回归隔离中" };
  const group = section("建议审核与策略跟踪", "工作区 r" + flow.revision + " · " + mode[flow.mode] +
    " · 审核通过后需单独应用。工程与凭证类建议仅登记人工复核结果。");
  group.append(el("p", "可执行策略仅在全部项目视图提出。每 " + flow.batch +
    " 个新增独立项目比较一次 Brier，若高于原策略则自动回滚。原策略仍须通过验收。"));
  const controls = el("div", null, "feedback-actions");
  const filter = el("select");
  filter.setAttribute("aria-label", "建议状态");
  const items = [...flow.pending, ...flow.history.slice().reverse()];
  for (const [key, title] of Object.entries({ all: "全部", ...reviewStates })) {
    const count = key === "all" ? items.length : items.filter(r => (r.status ?? "pending") === key).length;
    if (count || key === "all") filter.append(Object.assign(el("option", title + " · " + count), { value: key }));
  }
  const list = el("div");
  controls.append(filter);
  group.append(controls, list);
  function card(item) {
    const row = el("article", null, "rsi-review");
    const state = item.status ?? "pending";
    row.dataset.state = state;
    const title = el("div", null, "feedback-actions");
    title.append(el("strong", item.topic), el("span", reviewStates[state], "rsi-state"), el("span", item.label));
    row.append(title, el("div", item.evidence), el("p", item.action));
    if (item.tracking) {
      const m = item.tracking;
      row.append(el("strong", "跟踪 " + m.count + " 项 · 原策略 " + fmt(m.baseline) + " / 应用后 " + fmt(m.applied) +
        " · Brier 改善量 " + (m.count ? fmt(m.baseline - m.applied) : "待回流")));
    }
    if (item.events?.length) {
      const log = el("details");
      const last = item.events.at(-1);
      log.append(el("summary", reviewActions[last.action] + " · " + last.note));
      for (const e of item.events) log.append(el("p", "r" + e.revision + " · " + new Date(e.at).toLocaleString("zh-CN") +
        " · " + (e.actor?.slice(0, 10) ?? "系统") + " · " + reviewActions[e.action] + " · " + e.note));
      row.append(log);
    }
    const actions = [];
    if (item.readOnly) {
      const project = projects.find(p => p.projectId === item.projectId);
      row.append(el("p", "项目审核记录 · 请切换到「" + (project?.title || project?.taskId || item.projectId) + "」处理。"));
      return row;
    }
    if (state === "pending") actions.push("approve", "reject");
    if (state === "approved") {
      if (item.kind === "manual") actions.push("complete");
      else if (item.canApply) actions.push("apply");
      else row.append(el("p", "当前证据或策略验收条件已变化，不能应用。可撤销批准后重新审核。"));
      actions.push("revoke");
    }
    if (state === "applied") actions.push("rollback");
    if (actions.length) {
      const tools = el("div", null, "feedback-actions");
      const note = el("input");
      note.type = "text";
      note.maxLength = 500;
      note.placeholder = "必填 · 操作依据或复核结果";
      note.setAttribute("aria-label", item.topic + "操作依据");
      const message = el("span", "", "feedback-notice");
      message.setAttribute("role", "status");
      tools.append(note);
      for (const action of actions) {
        const control = button(reviewActions[action], async () => {
          if (!note.value.trim()) { message.textContent = "请填写操作依据。"; note.focus(); return; }
          tools.inert = true;
          message.textContent = "正在复核并保存…";
          try { await submit({ action, note: note.value.trim(), id: item.id, snapshot: flow.snapshot }); }
          catch (error) { message.textContent = error.message || "操作失败，请刷新后核对。"; }
          finally { tools.inert = false; }
        });
        if (action === "apply" || action === "approve") control.classList.add("energy-primary");
        tools.append(control);
      }
      row.append(tools, message);
    }
    return row;
  }
  function update() {
    list.replaceChildren();
    const shown = items.filter(r => filter.value === "all" || filter.value === (r.status ?? "pending"));
    if (!shown.length) list.append(el("p", "当前没有需要处理的建议。"));
    for (const item of shown) list.append(card(item));
  }
  filter.addEventListener("change", update);
  update();
  return group;
}

function render(data, body, submit) {
  const { coverage, metrics, customer, suggestions, rows } = data;
  const { paired, all } = customer;
  const tasks = new Map(data.projects.map(p => [p.projectId, p.title ?? p.taskId]));
  const stats = el("div", null, "feedback-stats");
  for (const [title, value] of [["签认实测期", coverage.periods], ["净收益凭证期", coverage.netVerified],
    ["有效客户答复", customer.count], ["可比 / 暂不可比", coverage.comparable + " / " + coverage.excluded]]) {
    const item = el("div");
    item.append(el("span", title), el("strong", value));
    stats.append(item);
  }
  body.append(stats);
  if (!rows.length && !customer.rows.length) {
    body.append(el("div", "暂无可用实绩。请登记真实客户答复，或在实施核验与结算中签认已结束期间的表计。", "feedback-empty"));
  }
  const charts = el("div", null, "rsi-charts");
  const errors = section("预测偏差", "平均绝对百分比误差 · 预测为零的记录不参与百分比计算。");
  const scale = metrics.reduce((max, m) => Math.max(max, m.mape ?? 0), 0);
  for (const m of metrics) errors.append(bar(m.metric, scale ? m.mape / scale : 0, pct(m.mape)));
  if (!metrics.length) errors.append(el("p", "暂无预测与实绩配对。"));
  const selection = section("客户接受率", "同组多候选仅取最早一次答复。未回复不计为拒绝。");
  selection.append(bar("预测", customer.predictedRate ?? 0, pct(customer.predictedRate)),
    bar("实际", customer.acceptedRate ?? 0, pct(customer.acceptedRate), true));
  const evaluation = section("校准效果", "同批已校准答复 " + paired.count + " 条 · Brier 越低越好。");
  const brierMax = Math.max(paired.before.brier ?? 0, paired.after.brier ?? 0) || 1;
  evaluation.append(bar("原始", paired.before.brier / brierMax, fmt(paired.before.brier)),
    bar("采用", paired.after.brier / brierMax, fmt(paired.after.brier), true),
    el("p", paired.gain === null ? "无可比答复" : "Brier 改善量 " + fmt(paired.gain) +
      " · ECE " + pct(paired.before.ece) + " → " + pct(paired.after.ece)));
  charts.append(errors, selection, evaluation);
  body.append(charts);

  if (metrics.length) {
    const effects = section("误差与年度变化", "偏差为实绩减预测。按同一签认方案比较相邻年度，误差减少量为正表示误差缩小。");
    effects.append(table(["指标", "单位", "可比", "未比较", "平均偏差", "平均绝对误差", "相邻年对数", "平均误差减少量"],
      metrics.map(m => [m.metric, m.unit, m.count, m.skipped, fmt(m.bias), fmt(m.mae), m.repeats, fmt(m.errorReduction)])));
    body.append(effects);
  }
  const advice = section("改进建议", "仅供人工复核。样本构成、天气与运行条件均可能影响误差，不能据此认定收益变化由策略引起。");
  for (const s of suggestions) {
    const item = el("div", null, "rsi-advice");
    item.append(el("strong", s.topic), el("span", s.evidence), el("span", s.action));
    advice.append(item);
  }
  if (!suggestions.length) advice.append(el("p", "当前未发现需要进一步核对的偏差。"));
  if (data.workflow?.mode === "unavailable") advice.prepend(el("p", "策略台账不可用，审核和自动策略已停用，请核对工作区备份。"));
  body.append(data.workflow && data.workflow.mode !== "unavailable" ? reviewSection(data.workflow, submit, data.projects) : advice);
  if (rows.length) {
    const detail = section("预测与实绩明细", "全年预测只比较连续完整的自然年。非完整期间保留核验合计，差额留空。投资按方案仅计一次。");
    const metric = el("select");
    metric.setAttribute("aria-label", "明细指标");
    for (const text of ["全部指标", ...metrics.map(m => m.metric)]) metric.append(el("option", text));
    const list = el("div");
    function update() {
      const filtered = rows.filter(row => !metric.selectedIndex || row.metric === metric.value);
      list.replaceChildren(table(["任务", "方案 / 候选", "年度", "指标", "单位", "预测", "已核验合计", "偏差", "相对偏差", "说明"],
        filtered.map(r => [tasks.get(r.projectId), r.scheme.slice(0, 8) + " / " + r.candidate, r.year,
          r.metric, r.unit, fmt(r.predicted), fmt(r.actual), fmt(r.delta), pct(r.relative), r.reason || "可比"])));
    }
    metric.addEventListener("change", update);
    update();
    detail.append(metric, list);
    body.append(detail);
  }
  if (customer.rows.length) {
    const detail = section("客户选择与策略版本", "全部有效答复的 Brier 为 " + fmt(all.after.brier) +
      "，ECE 为 " + pct(all.after.ece) + "。版本评估只包含实际使用过校准的答复。");
    if (customer.releases.length) detail.append(table(["口径", "后端 / 模型", "策略版本", "修订", "答复", "原始 Brier", "采用 Brier", "改善量"],
      customer.releases.map(r => [r.scope, r.backend + " / " + r.model, r.policy, r.revision, r.count, fmt(r.before), fmt(r.after), fmt(r.gain)])));
    detail.append(table(["任务", "方案", "推荐", "最终选择", "答复", "原始概率", "采用概率", "说明"],
      customer.rows.map(r => [tasks.get(r.projectId), r.scheme.slice(0, 8), r.recommended, r.selected,
        r.accepted ? "接受" : "拒绝", pct(r.raw), pct(r.used), r.reason || "计入"])));
    body.append(detail);
  }
  body.append(el("p", "仅统计声明真实来源的结果，排除旧版记录 " + coverage.legacy + " 条。快照 " + data.snapshot.slice(0, 12), "feedback-note"));
}

export function createRsiDashboard(options, record) {
  const panel = el("section", null, "energy-database-scroll rsi-dashboard");
  const controls = el("div", null, "feedback-actions");
  const select = el("select");
  select.setAttribute("aria-label", "分析项目");
  const notice = el("p", "", "feedback-notice");
  notice.setAttribute("role", "status");
  const body = el("div");
  let controller, snapshot;
  const download = button("下载分析与源数据 Excel", () => load(true));
  download.classList.add("energy-primary");
  select.addEventListener("change", () => load(false));
  controls.append(el("strong", "实绩与预测"), select, download);
  panel.append(controls, notice, body);
  function close() {
    controller?.abort();
    controller = undefined;
    body.replaceChildren();
    select.replaceChildren();
    snapshot = undefined;
  }
  async function change(command) {
    if (!record.adminSurface || !options.canInteract(record) || command.snapshot !== snapshot || controller) {
      throw new Error("请刷新实绩看板后重试。");
    }
    const current = controller = new AbortController();
    download.disabled = select.disabled = true;
    try {
      const data = await options.rsiAnalysis(record, select.value, undefined, current.signal, command);
      if (current.signal.aborted || !record.adminSurface) return;
      body.replaceChildren();
      render(data, body, change);
      snapshot = data.snapshot;
      notice.textContent = reviewActions[command.action] + "已记录 · 工作区 r" + data.workflow.revision;
    } finally {
      if (controller === current) { controller = undefined; download.disabled = select.disabled = false; }
    }
  }
  async function load(exporting) {
    if (!record.adminSurface || !options.canInteract(record) || exporting && !snapshot) return;
    controller?.abort();
    const current = controller = new AbortController();
    const filter = select.value;
    select.disabled = false;
    download.disabled = true;
    notice.textContent = exporting ? "正在整理 Excel 工作簿…" : "正在核对签认记录…";
    if (!exporting) { body.replaceChildren(); snapshot = undefined; }
    try {
      const data = await options.rsiAnalysis(record, filter, exporting ? snapshot : undefined, current.signal);
      if (current.signal.aborted || !record.adminSurface) return;
      notice.textContent = "";
      if (!exporting) {
        select.replaceChildren(Object.assign(el("option", "全部项目"), { value: "" }));
        for (const p of data.projects) select.append(Object.assign(el("option", p.title ?? p.taskId), { value: p.projectId }));
        select.value = filter;
        if (filter && select.value !== filter) { select.value = ""; return load(false); }
        render(data, body, change);
        snapshot = data.snapshot;
      }
    } catch (error) {
      if (!current.signal.aborted) notice.textContent = error.message || "分析失败，请刷新后重试。";
    } finally {
      if (controller === current) { controller = undefined; download.disabled = !snapshot; }
    }
  }
  return { panel, close, refresh: () => load(false) };
}
