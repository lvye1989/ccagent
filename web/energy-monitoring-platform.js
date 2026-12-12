const title = "能源监测平台系统";
const meters = [
  "分户电表", "分区电表", "用能设备电表", "分户水表", "分区水表", "用水设备水表", "楼栋与支路热量表", "燃气表",
];
const existing = [["electric", "电表"], ["water", "水表"], ["heat", "热量表"]];
const costItems = [
  ["monitorSoftwareCount", "能源监测软件", "套"], ["monitorServerCount", "边缘主机及 UPS", "套"],
  ["monitorGatewayCount", "采集网关", "台"], ["monitorNewElectricMeters", "新增照明回路电表", "块"],
  ["monitorNewWaterMeters", "新增用水计量补点", "处"], ["monitorCable", "通信线缆", "m"],
];
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const money = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amount = value => value == null ? "—" : number.format(value);
const price = value => value == null ? "待核" : `${money.format(value)} 元`;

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

function field(name, label, value, decimal = false) {
  const control = node("input");
  control.type = "number";
  control.name = name;
  control.min = 0;
  control.step = decimal ? "any" : 1;
  control.value = value === "na" ? "" : value ?? "";
  control.setAttribute("aria-label", label);
  return control;
}

function inputProvenance(container, control, source, read = () => control.value.trim()) {
  if (!source) return;
  const original = read();
  const note = node("small", "energy-water-saving-note", source);
  const update = () => {
    const value = read();
    note.textContent = value === original ? source : value == null || value === "" ? "待填写" : "本次录入";
  };
  container.addEventListener("input", update);
  container.addEventListener("change", update);
  container.append(note);
}

function meteringField(name, label, value, source) {
  const element = node("div", "energy-monitoring-control");
  const count = field(name, label, value);
  const choice = node("input");
  choice.type = "checkbox";
  choice.name = `${name}Na`;
  choice.checked = value === "na";
  choice.setAttribute("aria-label", `${label}不适用`);
  const choiceLabel = node("label", "energy-monitoring-choice");
  choiceLabel.append(choice, "不适用");
  function sync() { count.disabled = choice.checked; }
  sync();
  choice.addEventListener("change", sync);
  element.append(count, choiceLabel);
  const read = () => choice.checked ? "na" : readNumber(count);
  inputProvenance(element, count, source, read);
  return { element, value: read };
}

function readNumber(control) {
  const value = control.valueAsNumber;
  return Number.isFinite(value) && value >= 0 && (control.step !== "1" || Number.isInteger(value)) ? value : undefined;
}

function labelled(label, control, source) {
  const wrapper = node("label");
  wrapper.append(node("span", "", label), control);
  inputProvenance(wrapper, control, source);
  return wrapper;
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
  for (const [label, ...cells] of rows) {
    const row = node("tr");
    const heading = node("th", "", label);
    heading.scope = "row";
    row.append(heading);
    for (const cell of cells) {
      const data = node("td");
      data.append(cell);
      row.append(data);
    }
    body.append(row);
  }
  element.append(head, body);
  container.append(element);
  return container;
}

function section(label, source) {
  const element = node("section", "energy-water-saving-section");
  element.append(node("h4", "", label));
  if (source) element.append(node("p", "energy-water-saving-note", source));
  return element;
}

function editor(inputs, sources, send) {
  const form = node("form", "energy-water-saving-form");
  const body = node("fieldset", "energy-water-saving-form-body");
  const metering = section("计量点位", sources.meterRows);
  const meterInputs = new Map((inputs.meterRows ?? []).map(row => [row.id, row]));
  const rows = meters.map((label, index) => {
    const id = `meter${index + 1}`;
    const current = meterInputs.get(id);
    return { id, label, target: meteringField(`${id}Target`, `${label}应装数量`, current?.target, sources[`meterRows.${id}.target`]),
      installed: meteringField(`${id}Installed`, `${label}已装数量`, current?.installed, sources[`meterRows.${id}.installed`]) };
  });
  metering.append(table(["点位类型", "应装数量", "已装数量"], rows.map(row => [row.label, row.target.element, row.installed.element])),
    node("p", "energy-water-saving-note", "未填写的计量数量按 0 计算。选择不适用时，该项配备率与缺口显示为「—」。"));
  const present = section("核定的现有表计总量", sources.existingMeters);
  const presentFields = existing.map(([key, label]) => ({
    key, label, ...meteringField(`existing${key}`, `现有${label}总量`, inputs.existingMeters?.[key], sources[`existingMeters.${key}`]),
  }));
  const presentGrid = node("div", "energy-water-saving-grid");
  for (const item of presentFields) {
    const entry = node("div");
    entry.append(node("span", "", item.label), item.element);
    presentGrid.append(entry);
  }
  present.append(presentGrid, node("p", "energy-water-saving-note", "未填写核定总量时，按对应点位的已装数量汇总。"));
  const connection = section("拟接入的既有表计", sources.connectedMeters);
  const connectionGrid = node("div", "energy-water-saving-grid");
  const electric = field("connectedElectric", "拟接入电表（块）", inputs.connectedMeters?.electric);
  const water = field("connectedWater", "拟接入水表（块）", inputs.connectedMeters?.water);
  connectionGrid.append(labelled("电表（块）", electric, sources["connectedMeters.electric"]),
    labelled("水表（块）", water, sources["connectedMeters.water"]));
  connection.append(connectionGrid);

  const investment = section("监测平台投资", sources.investment);
  const mode = node("select");
  mode.name = "investmentMode";
  for (const [value, label] of [["itemized", "按六项配置测算"], ["direct", "采用核定投资总额"]]) {
    const option = node("option", "", label);
    option.value = value;
    mode.append(option);
  }
  mode.value = inputs.investment?.mode ?? "itemized";
  const amountField = field("investmentTotal", "核定投资总额（元）", inputs.investment?.total, true);
  const direct = labelled("核定投资总额（元）", amountField, sources["investment.total"]);
  const savedItems = new Map((inputs.investment?.items ?? []).map(item => [item.id, item]));
  const quoteFields = costItems.map(([id, label, unit]) => {
    const current = savedItems.get(id);
    return { id, label, unit, quantity: field(`${id}Quantity`, `${label}数量（${unit}）`, current?.quantity, unit === "m"),
      unitCost: field(`${id}UnitCost`, `${label}含税单价（元/${unit}）`, current?.unitCost, true) };
  });
  const itemized = table(["配置项", "数量", "含税单价"], quoteFields.map(item =>
    [item.label, labelled(item.unit, item.quantity, sources[`investment.items.${item.id}.quantity`]),
      labelled(`元/${item.unit}`, item.unitCost, sources[`investment.items.${item.id}.unitCost`])]));
  const quoteNote = node("p", "energy-water-saving-note", "按现场清单填写配置数量。无需配置的项目填 0，数量或所需报价缺失时投资显示待核。");
  function syncMode() {
    const isDirect = mode.value === "direct";
    direct.hidden = amountField.disabled = !isDirect;
    itemized.hidden = quoteNote.hidden = isDirect;
    for (const item of quoteFields) item.quantity.disabled = item.unitCost.disabled = isDirect;
  }
  syncMode();
  mode.addEventListener("change", syncMode);
  investment.append(labelled("投资计取方式", mode, sources["investment.mode"]), itemized, quoteNote, direct);
  const submit = button("复核参数", undefined, true);
  submit.type = "submit";
  const actions = node("div", "energy-water-saving-actions");
  actions.append(submit, button("取消", () => void send("cancel")));
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    void send("review", { inputs: {
      meterRows: rows.map(row => ({ id: row.id, target: row.target.value(), installed: row.installed.value() })),
      existingMeters: Object.fromEntries(presentFields.map(item => [item.key, item.value()])),
      connectedMeters: { electric: readNumber(electric), water: readNumber(water) },
      investment: { mode: mode.value, total: readNumber(amountField), items: quoteFields.map(item => ({
        id: item.id, quantity: readNumber(item.quantity), unitCost: readNumber(item.unitCost),
      })) },
    } });
  });
  body.append(metering, present, connection, investment, actions);
  form.append(body);
  return { form, body };
}

function assessment(card, data) {
  const metrics = node("div", "energy-water-saving-metrics");
  const counts = [
    ...existing.map(([key, label]) => [`现有${label}`, amount(data.existingMeters[key])]),
    ...existing.slice(0, 2).filter(([key]) => data.connectedMeters[key] != null)
      .map(([key, label]) => [`拟接入既有${label}`, amount(data.connectedMeters[key])]),
    [data.investment.mode === "direct" ? "核定投资总额" : "平台投资", price(data.investment.total)],
  ];
  for (const [label, value] of counts) {
    const entry = node("div");
    entry.append(node("span", "", label), node("strong", "", value));
    metrics.append(entry);
  }
  card.append(metrics, table(["点位类型", "应装数量", "已装数量", "配备率", "缺口"], data.meterRows.map(row => [
    row.label, amount(row.target), amount(row.installed), row.coveragePct == null ? "—" : `${amount(row.coveragePct)}%`, amount(row.gap),
  ])));
  if (data.investment.mode === "itemized") {
    card.append(table(["配置项", "数量", "含税单价", "小计"], data.investment.items.map(item => [
      item.label, item.quantity == null ? "待核" : `${amount(item.quantity)} ${item.unit}`,
      item.unitCost == null && item.quantity === 0 ? "—" : price(item.unitCost), price(item.subtotal),
    ])));
  }
  if (data.missing.length) card.append(node("p", "energy-water-saving-note", `待补参数 ${data.missing.join("、")}`));
}

export function createEnergyMonitoringPlatformCard(state, onAction) {
  const card = node("article", "energy-monitoring-platform-card");
  card.setAttribute("aria-label", title);
  card.dataset.monitoringPlatformStatus = state.status;
  card.append(node("h3", "", title));
  const controls = [];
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
  const actions = node("div", "energy-water-saving-actions");
  if (state.status === "choose") {
    const { form, body } = editor(state.inputs ?? {}, state.sources ?? {}, send);
    controls.push(body);
    card.append(form);
  } else if (state.status === "review" && state.preview) {
    assessment(card, state.preview);
    actions.append(button("确认并测算", () => void send("confirm"), true),
      button("返回修改", () => void send("edit")), button("取消", () => void send("cancel")));
  } else if (state.status === "done" && state.result) {
    assessment(card, state.result);
    actions.append(button("修改参数并重新测算", () => void send("restart"), true));
  } else if (state.status === "cancelled") {
    card.append(node("p", "energy-water-saving-note", "已取消本次测算。"));
    actions.append(button("重新测算", () => void send("restart"), true));
  }
  if (actions.childElementCount) {
    controls.push(...actions.children);
    card.append(actions);
  }
  if (state.status !== "done" && state.previousResult?.result) {
    const detail = node("details", "energy-monitoring-details");
    detail.append(node("summary", "", "上次测算结果"));
    assessment(detail, state.previousResult.result);
    card.append(detail);
  }
  return { element: card, setBusy };
}
