const resource = "database/feedback/learning";
const actionTitles = { approve: "已通过", reject: "已驳回", revoke: "已撤销", apply: "已填入草稿" };
const localTime = time => new Date(Date.parse(time) + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ");
const numberWithUnit = (value, unit) => value === "" ? "未填写" : [value, unit].filter(Boolean).join(" ");
function peerSummary({ peer, unit }) {
  const range = peer.minimum === peer.maximum ? numberWithUnit(peer.minimum, unit)
    : numberWithUnit(peer.minimum + " – " + peer.maximum, unit);
  return [peer.building, peer.region, peer.projects === 1 ? "仅 1 个项目，请核对适用性" : peer.projects + " 个独立项目",
    "取值 " + range, "依据 " + peer.basis.slice(0, 12)].join(" · ");
}
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
function button(label, onClick, primary = false) {
  const control = node("button", "energy-button" + (primary ? " energy-primary" : ""), label);
  control.type = "button";
  control.addEventListener("click", onClick);
  return control;
}

export function createLearningPanel(options, record, inspectLog) {
  const panel = node("div", "energy-database-scroll learning-board");
  const description = node("p", "learning-note", "本任务审核通过的参数可供同一账号、同一工作区的其他项目参考。缺少参数时，按建筑类型、地区和改造措施匹配，推荐中位数。接收项目须单独审核，再在工具卡中勾选并确认填入。");
  const scope = node("div", "learning-message");
  const notice = node("div", "learning-message");
  notice.setAttribute("role", "status");
  const body = node("div", "learning-body");
  const history = node("details", "learning-history");
  const filters = node("div", "learning-actions");
  function filter(label, entries) {
    const select = node("select");
    select.setAttribute("aria-label", label);
    for (const [value, text] of entries) select.append(Object.assign(node("option", "", text), { value }));
    select.addEventListener("change", render);
    return select;
  }
  const status = filter("审核状态", [["", "全部状态"], ["pending", "待审核"], ["approve", "已通过"], ["reject", "已驳回"], ["revoke", "已撤销"]]);
  const source = filter("推荐来源", [["", "全部来源"], ["local", "本任务"], ["peer", "跨项目"]]);
  const measure = filter("改造措施", [["", "全部措施"]]);
  const counts = node("span");
  filters.append(source, measure, status, counts);
  if (options.downloadFeedbackView) filters.append(button("下载参数审核记录", async () => {
    if (!options.canInteract(record) || controller) return;
    try { await options.downloadFeedbackView(record, resource); }
    catch (error) { notice.textContent = error.message; }
  }));
  panel.append(description, scope, notice, filters, body, history);
  let controller, data;
  function close() { controller?.abort(); controller = undefined; }
  function reviewRow(item) {
    const section = node("section", "learning-row");
    const head = node("div", "learning-row-head");
    const title = node("div");
    title.append(node("small", "", (item.peer ? "跨项目 · " : "本任务 · ") + data.tools[item.tool]), node("h3", "", item.label));
    const badge = node("span", "learning-status", actionTitles[item.latest?.action] || "待审核");
    badge.dataset.state = item.latest?.action ?? "pending";
    head.append(title, badge);
    const evidence = node("details", "learning-evidence");
    const total = item.samples.length;
    const basis = total === 1 ? "仅 1 条记录，请核实适用性"
      : item.supporting === total ? total + " 条记录取值一致" : total + " 条记录存在不同取值，" + item.supporting + " 条与最新值一致";
    evidence.append(node("summary", "", basis));
    for (const sample of item.samples) {
      const sampleRow = node("div", "learning-sample");
      sampleRow.append(node("span", "", localTime(sample.time) + " · " + (sample.kind === "survey" ? "调研报告" : "工具确认卡") + " · " + sample.reason),
        node("span", "", (sample.before || "未填写") + " → " + numberWithUnit(sample.value, item.unit)),
        button("查看原记录", () => inspectLog(sample.id)));
      evidence.append(sampleRow);
    }
    section.append(head, node("strong", "learning-value", (item.peer ? "中位数 " : "") + numberWithUnit(item.value, item.unit)),
      item.peer ? node("div", "learning-evidence", peerSummary(item)) : evidence);
    if (item.latest) section.append(node("p", "learning-note", [localTime(item.latest.time), item.latest.actor, item.latest.note].filter(Boolean).join(" · ")));
    const actions = node("div", "learning-actions");
    const note = node("input");
    note.placeholder = "审核意见（可选）";
    note.setAttribute("aria-label", item.label + "审核意见");
    note.maxLength = 300;
    const decide = action => run({ action, candidateId: item.id, previousId: item.latest?.id ?? null, note: note.value });
    actions.append(note);
    if (item.latest?.action === "approve") {
      actions.append(button("撤销通过", () => decide("revoke")));
    } else {
      actions.append(button("通过推荐", () => decide("approve"), true));
      if (item.latest?.action !== "reject") actions.append(button("驳回", () => decide("reject")));
    }
    section.append(actions);
    return section;
  }
  function render() {
    if (!data) return;
    const scoped = data.items.filter(item => (!source.value || (item.peer ? "peer" : "local") === source.value)
      && (!measure.value || item.tool === measure.value));
    const pending = scoped.filter(item => !item.latest).length;
    const approved = scoped.filter(item => item.latest?.action === "approve").length;
    counts.textContent = "共 " + scoped.length + " 项  ·  待审核 " + pending + "  ·  已通过 " + approved;
    const items = scoped.filter(item => !status.value || (item.latest?.action || "pending") === status.value);
    items.sort((a, b) => Number(Boolean(a.latest)) - Number(Boolean(b.latest)));
    body.replaceChildren(...items.map(reviewRow));
    if (!items.length) {
      const empty = node("div", "feedback-empty");
      empty.append(node("strong", "", data.items.length ? "没有符合条件的推荐" : "暂无可审核的参数"),
        node("p", "", data.items.length ? "请调整来源、措施或审核状态筛选条件。" : "保存调研参数或确认工具卡中的修改后，可在此核对单价、费率等参数。项目身份、账单总量和计算结果不参与推荐。"));
      body.append(empty);
    }
    history.replaceChildren(node("summary", "", "审核与采纳记录 · 最近 " + data.history.length + " 条"));
    for (const event of data.history) {
      const row = node("div", "learning-sample");
      row.append(node("span", "", [localTime(event.time), event.actor, actionTitles[event.action]].join(" · ")),
        node("span", "", data.tools[event.tool] + " · " + event.label + " · " +
          (event.action === "apply" ? (event.before || "未填写") + " → " : "") + numberWithUnit(event.value, event.unit)),
        event.peer ? node("span", "", "跨项目 · " + peerSummary(event)) : button("查看原记录", () => inspectLog(event.sourceId)));
      if (event.note) row.append(node("span", "", event.note));
      if (event.operationId) row.append(node("span", "", "卡片 " + event.operationId));
      history.append(row);
    }
  }
  async function run(decision) {
    if (decision && (controller || !options.canInteract(record))) return;
    close();
    const current = controller = new AbortController();
    notice.textContent = decision ? "正在保存审核结果…" : "正在整理回流记录…";
    body.inert = true;
    if (!decision) {
      data = undefined;
      body.replaceChildren();
      history.replaceChildren();
      counts.textContent = "";
      scope.replaceChildren();
    }
    try {
      const result = await options.request(record, resource, {}, decision, current.signal);
      current.signal.throwIfAborted();
      data = result;
      const peer = data.peerStatus;
      if (peer) scope.replaceChildren(node("strong", "", ["跨项目学习", peer.building, peer.region].filter(Boolean).join(" · ")),
        node("div", "", peer.message));
      if (measure.options.length === 1) {
        for (const [value, text] of Object.entries(data.tools)) measure.append(Object.assign(node("option", "", text), { value }));
      }
      render();
      notice.textContent = "";
      if (decision) {
        notice.textContent = decision.action === "approve" ? "已通过。请在工具参数卡内确认是否填入。"
          : decision.action === "revoke" ? "已撤销。后续不再推荐，已填入的草稿保留原值。" : "已驳回，本次推荐不会进入工具卡。";
        for (const card of document.querySelectorAll(".learning-offers")) card.dispatchEvent(new window.Event("learning-refresh"));
        await options.afterLearning(record);
      }
    } catch (error) {
      if (!current.signal.aborted) notice.textContent = error.message || "读取学习记录失败，请刷新后重试。";
    } finally {
      if (controller === current) { controller = undefined; body.inert = false; }
    }
  }
  return { panel, refresh: () => run(), close };
}

// The two card hosts (Agent timeline and workbench) use the same interaction.
// Once editing starts, never replace the user's unsaved form with server state.
export function attachCardRecommendations(card, state, tool, request, apply) {
  if (state.status !== "choose" || card.querySelector(".learning-offers")) return;
  const host = node("details", "learning-offers");
  const summary = node("summary", "", "参数推荐");
  const content = node("div", "learning-offer-body");
  const info = node("p", "learning-note");
  const rows = node("div", "learning-choices");
  const actions = node("div", "learning-actions");
  const refresh = button("刷新推荐", () => load());
  const confirm = button("确认填入所选参数", async () => {
    if (busy || edited || confirm.disabled) return;
    const recommendations = selected();
    if (!recommendations.length) return;
    busy = true;
    update();
    try { await apply({ recommendations, acceptRecommendations: true }); }
    finally { busy = false; update(); }
  }, true);
  const selected = () => [...rows.querySelectorAll("input:checked")].map(input => input.value);
  actions.append(refresh, confirm);
  content.append(info, rows, actions);
  host.append(summary, content);
  const title = card.querySelector("h3");
  if (title) title.after(host);
  else card.prepend(host);
  let busy = false, edited = false, generation = 0;
  function update() {
    refresh.disabled = busy;
    confirm.disabled = busy || edited || !selected().length;
    confirm.hidden = !rows.childElementCount;
    for (const checkbox of rows.querySelectorAll("input")) checkbox.disabled = busy || edited;
    if (edited && rows.childElementCount) info.textContent = "已保留本次手工输入。若要使用推荐，请先复核，再返回修改。";
  }
  function markEdited(event) {
    if (!host.contains(event.target)) { edited = true; update(); }
  }
  card.addEventListener("input", markEdited);
  card.addEventListener("change", markEdited);
  card.addEventListener("click", event => {
    if (event.target.closest("form button[type=button]")) markEdited(event);
  });
  async function load() {
    const version = ++generation;
    rows.replaceChildren();
    info.textContent = "正在核对已审核参数…";
    update();
    try {
      const { recommendations } = await request({ tool, operationId: state.id, cardRevision: state.revision });
      if (generation !== version) return;
      summary.textContent = recommendations.length ? "已审核参数推荐 · " + recommendations.length + " 项" : "参数推荐";
      info.textContent = recommendations.length ? "请逐项核对当前值和推荐值。仅填入勾选项，仍需复核并确认测算。"
        : "暂无与当前值不同的已审核推荐。可在数据库的「数据回流与学习」中审核。";
      for (const item of recommendations) {
        const label = node("label", "learning-choice");
        const checkbox = node("input");
        checkbox.type = "checkbox";
        checkbox.value = item.token;
        const text = node("span");
        text.append(node("strong", "", item.label),
          node("span", "", "当前 " + numberWithUnit(item.before, item.unit) + "  →  推荐 " + numberWithUnit(item.value, item.unit)),
          node("small", "", [item.source && "原来源 " + item.source, item.peer ? "跨项目中位数 · " + peerSummary(item)
            : item.supporting + "/" + item.total + " 条取值一致 · 依据 " + item.sourceId.slice(0, 12)].filter(Boolean).join(" · ")));
        label.append(checkbox, text);
        rows.append(label);
      }
      if (recommendations.length) host.open = true;
    } catch (error) {
      if (generation === version) info.textContent = error.message || "暂时无法读取推荐，可继续手工填写。";
    }
    if (generation === version) update();
  }
  rows.addEventListener("change", update);
  host.addEventListener("learning-refresh", () => void load());
  void load();
}
