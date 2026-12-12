const title = "分布式光伏测算";
const placements = [["Roof", "屋顶"], ["Ground", "地面"], ["Wall", "建筑墙面"]];
const placementAliases = [/屋顶|屋面/u, /地面|落地式/u, /墙面|墙体|外墙|立面|幕墙/u];
const annualFields = [
  ["solarAnnualElectricityKwh", "年均用电量（kWh）"],
  ["solarDaytimeLoadPct", "白天用电占比（%）"],
  ["solarTargetDaytimeCoveragePct", "目标白天用电覆盖率（%）"],
];
const commonFields = [
  ["solarEquivalentHours", "年等效利用小时（h）"],
  ["solarSelfUsePct", "光伏自用率（%）"],
  ["solarPanelWp", "单块组件额定功率（Wp）"],
];
const valueFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const moneyFormat = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function button(label, handler, primary = false) {
  const control = node("button", primary ? "energy-button energy-primary" : "energy-button", label);
  control.type = "button";
  if (handler) control.addEventListener("click", handler);
  return control;
}

function select(name, items) {
  const control = node("select");
  control.name = name;
  for (const [value, label] of items) {
    const item = node("option", "", label);
    item.value = value;
    control.append(item);
  }
  return control;
}

function labelled(label, input) {
  const wrapper = node("label");
  wrapper.append(node("span", "", label), input);
  return wrapper;
}

function formFor(inputs, sources, send) {
  const form = node("form", "energy-water-saving-form");
  const body = node("fieldset", "energy-water-saving-form-body");
  const mode = select("solarPvMode", [["explicit", "按铺设方式填写装机容量"], ["estimate", "按年均用电量估算单一方式"]]);
  const mount = select("solarMountType", [["", "请选择一种铺设方式"], ...placements.map(([, name]) => [name, name])]);
  const storedMount = String(inputs.solarMountType ?? "");
  if (storedMount && [...mount.options].some(option => option.value === storedMount)) mount.value = storedMount;
  else {
    const matches = placements.filter((_, index) => placementAliases[index].test(storedMount));
    mount.value = matches.length === 1 ? matches[0][1] : "";
  }
  mount.options[0].disabled = true;
  mount.required = true;

  function parameter(name, label, placeholder) {
    const input = node("input");
    input.name = name;
    input.inputMode = "decimal";
    input.maxLength = 100;
    input.value = inputs[name] ?? "";
    if (placeholder) input.placeholder = placeholder;
    const group = labelled(label, input);
    if (sources[name]) {
      const original = input.value;
      const source = node("small", "energy-water-saving-note", sources[name]);
      input.addEventListener("input", () => { source.textContent = input.value.trim() === original ? sources[name] : "本次录入"; });
      group.append(source);
    }
    return { input, group };
  }

  const annual = annualFields.map(([name, label], index) => parameter(name, label, index ? "留空沿用方案默认值" : "按完整账单核定"));
  const common = commonFields.map(([name, label]) => parameter(name, label, "留空沿用方案默认值"));
  const estimate = node("section", "energy-water-saving-section");
  const estimateGrid = node("div", "energy-water-saving-grid");
  const location = labelled("单一铺设方式", mount);
  if (sources.solarMountType) {
    const originalMount = mount.value;
    const note = node("small", "energy-water-saving-note", sources.solarMountType);
    mount.addEventListener("change", () => { note.textContent = mount.value === originalMount ? sources.solarMountType : "本次录入"; });
    location.append(note);
  }
  estimateGrid.append(location, ...annual.map(item => item.group));
  estimate.append(estimateGrid, node("p", "energy-water-saving-note",
    "采用账单用电量估算容量。屋顶、地面单价可留空沿用方案默认值，建筑墙面请填写同口径报价。"));

  const quoteGroups = node("div", "energy-water-saving-rows");
  const quotes = placements.map(([suffix, name]) => {
    const capacity = parameter(`solar${suffix}CapacityKw`, `${name}装机容量（kWp）`);
    const price = parameter(`solar${suffix}UnitCost`, `${name}含税综合单价（元/Wp）`);
    const group = node("section", "energy-water-saving-section");
    const grid = node("div", "energy-water-saving-grid");
    grid.append(capacity.group, price.group);
    group.append(node("h4", "", name), grid);
    quoteGroups.append(group);
    return { name, group, capacity, price };
  });
  const commonGrid = node("div", "energy-water-saving-grid");
  commonGrid.append(...common.map(item => item.group));
  const explicitHelp = node("p", "energy-water-saving-note", "可填一种或多种方式。未选用的容量留空或填 0，已选方式的单价缺失时投资显示待核。");
  const feedback = node("p", "energy-water-saving-note");
  feedback.setAttribute("role", "alert");
  feedback.hidden = true;
  const submit = button("复核参数", undefined, true);
  submit.type = "submit";
  const actions = node("div", "energy-water-saving-actions");
  actions.append(submit, button("取消", () => void send("cancel")));

  mode.value = quotes.some(item => item.capacity.input.value.trim()) || !(storedMount || inputs.solarAnnualElectricityKwh)
    ? "explicit" : "estimate";
  function sync() {
    const estimating = mode.value === "estimate";
    explicitHelp.hidden = estimating;
    estimate.hidden = mount.disabled = !estimating;
    for (const { input } of annual) input.disabled = !estimating;
    for (const { name, group, capacity, price } of quotes) {
      group.hidden = estimating && name !== mount.value;
      capacity.input.disabled = capacity.group.hidden = estimating;
      price.input.disabled = group.hidden;
    }
  }
  mode.addEventListener("change", sync);
  mount.addEventListener("change", sync);
  sync();

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    if (mode.value === "explicit" && !quotes.some(item => item.capacity.input.value.trim())) {
      feedback.textContent = "请填写至少一种方式的装机容量，或选择按年均用电量估算。";
      feedback.hidden = false;
      return;
    }
    feedback.hidden = true;
    // Send only active mode inputs so reopening in estimate mode cannot use a stale split capacity.
    const draft = Object.fromEntries([...form.querySelectorAll("input:not(:disabled), select:not(:disabled)")]
      .filter(control => control !== mode && control.value.trim()).map(control => [control.name, control.value.trim()]));
    void send("review", { inputs: draft });
  });
  body.append(labelled("容量测算方式", mode), explicitHelp, estimate, quoteGroups, commonGrid, feedback, actions);
  form.append(body);
  return { form, body };
}

function display(calculation, unit = calculation?.unit) {
  if (calculation?.value == null) return calculation?.displayValue || "待核";
  const formatter = unit === "元" ? moneyFormat : valueFormat;
  const value = calculation.displayValue ?? formatter.format(calculation.value);
  return unit ? `${value} ${unit}` : value;
}

function assessment(container, result) {
  const formulas = result.calculations;
  const items = [
    ["铺设方式", formulas.solarMountTypeUsed], ["总装机容量", formulas.solarCapacityKw],
    ["初配组件数量", formulas.solarPanelCount], ["预计年发电量", formulas.solarGenerationKwh, "kWh/年"],
    ["预计年自用电量", formulas.solarSelfUseKwh, "kWh/年"], ["预计年限发量", formulas.solarCurtailedWan, "万kWh/年"],
    ["光伏投资合计", formulas.solarInvestmentUsed, "元"],
  ];
  const metrics = node("div", "energy-water-saving-metrics");
  for (const [label, calculation, unit] of items) {
    const entry = node("div");
    entry.append(node("span", "", label), node("strong", "", display(calculation, unit)));
    metrics.append(entry);
  }
  const wrap = node("div", "energy-water-saving-table-wrap");
  const table = node("table", "energy-water-saving-table");
  const headings = node("tr");
  for (const text of ["铺设方式", "计列装机容量", "综合单价", "投资"]) {
    const heading = node("th", "", text);
    heading.scope = "col";
    headings.append(heading);
  }
  const head = node("thead");
  head.append(headings);
  const body = node("tbody");
  for (const [suffix, name] of placements) {
    const capacity = formulas[`solar${suffix}CapacityUsedKw`];
    const price = formulas[`solar${suffix}UnitCostUsed`];
    const investment = formulas[`solar${suffix}Investment`];
    const row = node("tr");
    const heading = node("th", "", name);
    heading.scope = "row";
    row.append(heading, node("td", "", display(capacity, "kWp")),
      node("td", "", capacity?.value === 0 ? "—" : display(price, "元/Wp")), node("td", "", display(investment, "元")));
    body.append(row);
  }
  table.append(head, body);
  wrap.append(table);
  container.append(metrics, wrap);

  const labels = new Map([...annualFields, ...commonFields, ["solarMountType", "铺设方式"],
    ...placements.flatMap(([suffix, name]) => [[`solar${suffix}CapacityKw`, `${name}装机容量`], [`solar${suffix}UnitCost`, `${name}综合单价`]])]);
  const missing = new Set(items.flatMap(([, item]) => (item?.missing ?? []).map(id => labels.get(id)).filter(Boolean)));
  const issues = new Set(items.flatMap(([, item]) => (item?.issues ?? []).map(issue => issue.message)));
  if (missing.size) container.append(node("p", "energy-water-saving-note", `待补参数 ${[...missing].join("、")}`));
  for (const issue of issues) container.append(node("p", "energy-water-saving-note", issue));
}

export function createEnergySolarPvCard(state, onAction) {
  const card = node("article", "energy-solar-pv-card");
  card.setAttribute("aria-label", title);
  card.dataset.solarPvStatus = state.status;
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
    const { form, body } = formFor(state.inputs ?? {}, state.sources ?? {}, send);
    controls.push(body);
    card.append(form);
  } else if (state.status === "review" && state.preview) {
    assessment(card, state.preview);
    actions.append(button("确认并测算", () => void send("confirm"), true),
      button("返回修改", () => void send("edit")), button("取消", () => void send("cancel")));
  } else if (state.status === "done" && state.result) {
    if (state.result.status === "partial") card.append(node("p", "energy-water-saving-outcome", "部分测算结果待核"));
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
    const detail = node("details", "energy-water-saving-details");
    detail.append(node("summary", "", "上次测算结果"));
    assessment(detail, state.previousResult.result);
    card.append(detail);
  }
  return { element: card, setBusy };
}
