const title = "照明系统优化工具";
const primaryFields = [
  { key: "baselineKwh", label: "改造范围原照明年用电量（kWh）", optional: true },
  { key: "fallbackHours", label: "改造范围确认的年等效运行时间（h）", optional: true, max: 8784 },
  { key: "electricityPrice", label: "测算电价（元/kWh）" },
  { key: "installationUnitCost", label: "单盏安装及配套费（元）" },
  { key: "targetKwh", label: "目标年节电量（kWh）", optional: true },
];
const groupFields = [
  { key: "name", label: "区域或灯型", text: true },
  { key: "count", label: "原灯具数量（盏）", integer: true, min: 1 },
  { key: "beforeW", label: "原单灯输入功率（W）" },
  { key: "baselineKwh", label: "本组原年用电量（kWh）", optional: true },
  { key: "annualHours", label: "本组年运行时间（h）", optional: true, max: 8784 },
];
const candidateFields = [
  { key: "name", label: "候选产品名称", text: true },
  { key: "afterW", label: "新单灯输入功率（W）" },
  { key: "unitCost", label: "含税灯具单价（元）" },
  { key: "maxUnits", label: "本组可供数量上限（盏）", integer: true, optional: true },
  { key: "quantity", label: "拟更换数量（盏）", integer: true },
];
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const money = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const saving = value => `${number.format(value)} kWh/年`;
const price = value => `${money.format(value)} 元`;
const power = value => `${number.format(value)} kW`;
const hours = value => `${number.format(value)} h/年`;

function node(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}

function button(label, handler, primary = false) {
  const control = node("button", primary ? "energy-button energy-primary" : "energy-button", label);
  control.type = "button";
  if (handler) control.addEventListener("click", handler);
  return control;
}

function field(spec, value, source) {
  const label = node("label");
  const control = node("input");
  control.name = spec.key;
  control.type = spec.text ? "text" : "number";
  control.required = !spec.optional;
  if (spec.text) {
    control.maxLength = 100;
  } else {
    control.min = spec.min ?? 0;
    if (spec.max !== undefined) control.max = spec.max;
    control.step = spec.integer ? 1 : "any";
  }
  control.value = value ?? "";
  if (control.required && value == null) control.placeholder = "待填写";
  label.append(node("span", "", spec.label), control);
  if (source) {
    const note = node("small", "energy-water-saving-note", source);
    control.addEventListener("input", () => {
      note.textContent = control.value === String(value ?? "") ? source : "本次录入";
    });
    label.append(note);
  }
  return { label, control };
}

function values(fields) {
  const result = {};
  for (const { control } of fields) {
    const value = control.value.trim();
    if (control.disabled || !value) continue;
    result[control.name] = control.type === "number" ? Number(value) : value;
  }
  return result;
}

function grid(fields) {
  const container = node("div", "energy-water-saving-grid");
  container.append(...fields.map(item => item.label));
  return container;
}

function metrics(items) {
  const container = node("div", "energy-water-saving-metrics");
  for (const [label, value] of items) {
    const item = node("div");
    item.append(node("span", "", label), node("strong", "", value));
    container.append(item);
  }
  return container;
}

function table(columns, rows) {
  const container = node("div", "energy-water-saving-table-wrap");
  const element = node("table", "energy-water-saving-table");
  const head = node("thead");
  const headings = node("tr");
  for (const text of columns) {
    const heading = node("th", "", text);
    heading.scope = "col";
    headings.append(heading);
  }
  head.append(headings);
  const body = node("tbody");
  for (const cells of rows) {
    const row = node("tr");
    for (const value of cells) row.append(node("td", "", value));
    body.append(row);
  }
  element.append(head, body);
  container.append(element);
  return container;
}

function entryHeader(label, remove, onRemove) {
  const heading = node("div", "energy-lighting-heading");
  heading.append(node("h4", "", label), button(remove, onRemove));
  return heading;
}

function inputForm(inputs, sources, send) {
  const form = node("form", "energy-water-saving-form");
  const body = node("fieldset", "energy-water-saving-form-body");
  const parameters = primaryFields.map(spec => field(spec, inputs[spec.key], sources[spec.key]));
  const target = parameters.find(({ control }) => control.name === "targetKwh").control;
  const groupList = node("div", "energy-water-saving-rows");
  const groups = new Map();
  const quantityFields = new Set();
  const knownIds = new Set((inputs.groups || []).flatMap(group => [group.id, ...(group.candidates || []).map(candidate => candidate.id)]));
  const feedback = node("p", "energy-water-saving-note");
  feedback.setAttribute("role", "alert");
  feedback.hidden = true;
  let sequence = 0;

  function nextId(prefix) {
    let id;
    do { id = `${prefix}-${++sequence}`; } while (knownIds.has(id));
    knownIds.add(id);
    return id;
  }

  function syncMode() {
    const optimize = target.value.trim() !== "";
    for (const item of quantityFields) item.label.hidden = item.control.disabled = optimize;
  }

  const addGroup = button("添加灯具分组", () => insertGroup({ id: nextId("group"), candidates: [] }, true));
  function insertGroup(group, focus = false) {
    const entry = node("section", "energy-water-saving-section");
    const parameters = groupFields.map(spec => field(spec, group[spec.key], sources[`groups.${group.id}.${spec.key}`]));
    const candidates = new Map();
    const list = node("div", "energy-water-saving-rows");
    const addCandidate = button("添加候选灯具", () => insertCandidate({ id: nextId("candidate") }, true));

    function insertCandidate(candidate, focus = false) {
      const item = node("section", "energy-water-saving-entry");
      const fields = candidateFields.map(spec => field(spec, candidate[spec.key], sources[`candidates.${candidate.id}.${spec.key}`]));
      const quantity = fields.find(({ control }) => control.name === "quantity");
      candidates.set(candidate.id, { fields, quantity });
      quantityFields.add(quantity);
      item.append(entryHeader("候选灯具", "移除候选", () => {
        candidates.delete(candidate.id);
        quantityFields.delete(quantity);
        item.remove();
        addCandidate.focus();
      }), grid(fields));
      list.append(item);
      syncMode();
      if (focus) fields[0].control.focus();
    }

    groups.set(group.id, { parameters, candidates });
    entry.append(entryHeader("灯具分组", "移除分组", () => {
      for (const { quantity } of candidates.values()) quantityFields.delete(quantity);
      groups.delete(group.id);
      entry.remove();
      addGroup.focus();
    }), grid(parameters), list, addCandidate);
    groupList.append(entry);
    for (const candidate of group.candidates || []) insertCandidate(candidate);
    if (focus) parameters[0].control.focus();
  }

  target.addEventListener("input", syncMode);
  for (const group of inputs.groups || []) insertGroup(group);
  if (!groups.size) insertGroup({ id: nextId("group"), candidates: [{ id: nextId("candidate") }] });
  const submit = button("复核参数", undefined, true);
  submit.type = "submit";
  const actions = node("div", "energy-water-saving-actions");
  actions.append(submit, button("取消", () => void send("cancel")));
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    if (![...groups.values()].some(group => group.candidates.size)) {
      feedback.textContent = "请添加至少一种已核对适用性的候选灯具。";
      feedback.hidden = false;
      return;
    }
    feedback.hidden = true;
    const grouped = [...groups].map(([id, group]) => ({
      id, ...values(group.parameters),
      candidates: [...group.candidates].map(([id, { fields }]) => ({ id, ...values(fields) })),
    }));
    void send("review", { inputs: { ...values(parameters), groups: grouped } });
  });
  body.append(grid(parameters), node("p", "energy-water-saving-note",
    "基准电量与灯具清单须为同一改造范围。基准电量留空时，每组须有年用电量或运行时间，也可填写改造范围确认的年等效运行时间。录入节电目标后按最低投资比选，留空时按指定数量测算。"),
  groupList, addGroup, node("p", "energy-water-saving-note",
    "本组年运行时间优先。有分组计量且未填改造范围确认时长时，剩余年用电量按未填组的原功率分配。候选灯具应先核对照度和安装条件，跨组供货按分配给各组的数量填写。"),
  feedback, actions);
  form.append(body);
  return { form, body };
}

function review(card, { preview, inputs }) {
  const estimate = preview.targetKwh === undefined;
  card.append(metrics([
    ["原总输入功率", power(preview.beforeKw)], ["年等效运行时间", hours(preview.equivalentHours)],
    ["原照明年用电量（录入或按时长折算）", saving(inputs.baselineKwh)], ["测算电价", `${number.format(inputs.electricityPrice)} 元/kWh`],
    ["单盏安装及配套费", price(inputs.installationUnitCost)],
    ...(estimate ? [] : [["目标年节电量", saving(preview.targetKwh)]]),
  ]));
  card.append(table(["分组", "候选灯具", "原/新单灯功率", estimate ? "拟更换数量" : "可供上限", "等效运行小时", "单盏年节电量", "含安装单价"],
    preview.rows.map(row => [
      row.groupName, row.name, `${number.format(row.beforeW)} / ${number.format(row.afterW)} W`,
      number.format(estimate ? row.quantity : row.maxUnits), hours(row.equivalentHours), saving(row.unitAnnualSavingKwh), price(row.unitInvestment),
    ])));
}

function result(card, data) {
  const outcome = { estimate: "已完成指定组合测算", optimal: "已求得达到目标的最低投资组合", infeasible: "当前候选灯具和供货量无法达到目标" };
  card.append(node("p", "energy-water-saving-outcome", outcome[data.status]),
    metrics([
      ["改造前总输入功率", power(data.beforeKw)], ["改造后总输入功率", power(data.afterKw)],
      ["减少功率", power(data.reducedKw)], ["年等效运行时间", hours(data.equivalentHours)],
      [data.status === "infeasible" ? "最高可达年节电量" : "预计年节电量", saving(data.annualSavingKwh)],
      ["预计年节电费", `${price(data.annualSavingCost)}/年`], ["总投资", price(data.investment)],
      ...(data.status === "infeasible" ? [["目标年节电量", saving(data.targetKwh)], ["年节电量缺口", saving(data.shortfallKwh)]] : []),
    ]),
    node("p", "energy-water-saving-note",
      `合计更换 ${number.format(data.replacedCount)} 盏，灯具费 ${price(data.deviceCost)}，安装及配套费 ${price(data.installationCost)}。`));
  if (data.rows.length) {
    card.append(table(["分组", "选用灯具", "更换数量", "年节电量", "分项投资"], data.rows.map(row => [
      row.groupName, row.name, number.format(row.quantity), saving(row.annualSavingKwh), price(row.subtotal),
    ])));
  }
}

export function createEnergyLightingOptimizationCard(state, onAction) {
  const card = node("article", "energy-lighting-optimization-card");
  card.setAttribute("aria-label", title);
  card.dataset.lightingOptimizationStatus = state.status;
  card.append(node("h3", "", title));
  const controls = [];
  const actions = node("div", "energy-water-saving-actions");
  let busy = false;
  let submitting = false;

  function setBusy(value) {
    busy = Boolean(value);
    for (const control of controls) control.disabled = busy || submitting;
    card.setAttribute("aria-busy", String(busy || submitting));
  }

  async function send(op, extra) {
    if (busy || submitting) return;
    submitting = true;
    setBusy(busy);
    try { await onAction(op, extra); }
    finally { submitting = false; setBusy(busy); }
  }

  if (state.status === "choose") {
    const { form, body } = inputForm(state.inputs || {}, state.sources || {}, send);
    controls.push(body);
    card.append(form);
  } else if (state.status === "review" && state.preview) {
    review(card, state);
    actions.append(button(state.preview.targetKwh === undefined ? "确认并测算" : "确认并求解", () => void send("confirm"), true),
      button("返回修改", () => void send("edit")), button("取消", () => void send("cancel")));
  } else if (state.status === "done" && state.result) {
    result(card, state.result);
    actions.append(button("修改参数并重新测算", () => void send("restart"), true));
  } else if (state.status === "cancelled") {
    card.append(node("p", "energy-water-saving-note", "已取消本次测算。"));
    actions.append(button("重新测算", () => void send("restart"), true));
  }
  if (actions.childElementCount) {
    controls.push(...actions.querySelectorAll("button"));
    card.append(actions);
  }
  if (state.status !== "done" && state.previousResult?.result) {
    const detail = node("details", "energy-water-saving-details");
    detail.append(node("summary", "", "上次测算结果"));
    result(detail, state.previousResult.result);
    card.append(detail);
  }
  return { element: card, setBusy };
}
