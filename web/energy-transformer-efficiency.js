const title = "变压器能效提升测算";
const boundaryField = "transformerInBaseline";
const fieldGroups = [
  ["设备损耗及运行时间", [
    ["transformerOldModel", "原变压器型号", "text"],
    ["transformerNewModel", "新变压器型号", "text"],
    ["transformerRetrofitCount", "同型号同工况更换台数（台）"],
    ["transformerHours", "年带电时间（h）"],
    ["transformerOldIdleW", "原变压器单台空载损耗（W）"],
    ["transformerNewIdleW", "新变压器单台空载损耗（W）"],
    ["transformerOldLoadW", "原变压器单台额定负载损耗（W）"],
    ["transformerNewLoadW", "新变压器单台额定负载损耗（W）"],
  ]],
  ["审计参数与参考工况", [
    ["transformerAuditSavingKwh", "审计报告单台年节电量（kWh）"],
    ["transformerAuditElectricityPrice", "审计报告到户电价（元/kWh）"],
    ["transformerRefLoadPct", "参考负载率（%）"],
  ]],
  ["实测工况与购电边界", [
    ["transformerCapacity", "拟更换变压器单台额定容量（kVA）"],
    ["transformerActualKva", "同一台变压器实测负载（kVA）"],
    ["transformerLoadPct", "核定单台负载率（%）"],
    [boundaryField, "原损耗是否计入基准年购电量"],
  ], "填写核定单台负载率，或填写同一台设备的实测负载和额定容量。两种依据都填写时需相互一致。"],
  ["费用与折算参数", [
    ["electricityPrice", "项目测算电价（元/kWh）"],
    ["electricityCoalFactor", "电力折标煤系数（kgce/kWh）"],
    ["electricityCarbonFactor", "电网排放因子（kgCO₂/kWh）"],
    ["transformerInvestment", "变压器改造核定投资总额（元）"],
  ], "投资直接填写核定总额，留空时显示待核。"],
];
const fieldLabels = new Map(fieldGroups.flatMap(([, fields]) => fields));
const resultGroups = [
  ["审计报告口径", [
    ["transformerAuditTotalSavingKwh", "年节电量"],
    ["transformerAuditSavingCoal", "年节约标准煤"],
    ["transformerAuditSavingCarbon", "年减碳量"],
    ["transformerAuditSavingCost", "年节约电费"],
  ]],
  ["参考工况复算", [
    ["transformerRefLossBeforeKwh", "改造前年损耗电量"],
    ["transformerRefLossAfterKwh", "改造后年损耗电量"],
    ["transformerRefSavingKwh", "年节电量"],
    ["transformerRefIdleSavingKwh", "空载损耗下降贡献"],
    ["transformerRefLoadSavingKwh", "负载损耗下降贡献"],
    ["transformerRefSavingCoal", "年节约标准煤"],
    ["transformerRefSavingCarbon", "年减碳量"],
    ["transformerAuditSavingDeltaKwh", "年节电量差额（审计减复算）"],
  ]],
  ["实测工况复算", [
    ["transformerVerifiedLoadPct", "核定单台负载率"],
    ["transformerLossBefore", "改造前年损耗电量"],
    ["transformerLossAfter", "改造后年损耗电量"],
    ["transformerSavingKwh", "设备年节电量"],
    ["transformerSavingCoal", "年节约标准煤"],
    ["transformerSavingCarbon", "年减碳量"],
  ]],
  ["购电计量边界核定", [
    ["transformerBaselineBoundaryReview", "购电计量边界"],
    ["transformerBasisSavingKwh", "纳入购电基线的年节电量"],
    ["transformerBasisSavingCoal", "纳入汇总的年节约标准煤"],
    ["transformerBasisSavingCarbon", "纳入汇总的年减碳量"],
    ["transformerSavingCost", "纳入汇总的年节约电费"],
  ]],
  ["改造投资", [["transformerInvestmentUsed", "核定投资总额"]]],
];
const amountFormat = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const quantityFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });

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

function parameter(name, label, value, source, inputMode = "decimal") {
  const input = node(name === boundaryField ? "select" : "input");
  input.name = name;
  if (name === boundaryField) {
    for (const choice of ["待核", "是", "否"]) {
      const option = node("option", "", choice);
      option.value = choice;
      input.append(option);
    }
    input.value = value === "是" || value === "否" ? value : "待核";
  } else {
    input.inputMode = inputMode;
    input.maxLength = 100;
    input.value = value ?? "";
  }
  const wrapper = node("label");
  wrapper.append(node("span", "", label), input);
  if (source) {
    const original = input.value;
    const note = node("small", "energy-water-saving-note", source);
    input.addEventListener("input", () => { note.textContent = input.value.trim() === original ? source : "本次录入"; });
    wrapper.append(note);
  }
  return wrapper;
}

function formFor(inputs, sources, send) {
  const form = node("form", "energy-water-saving-form");
  const body = node("fieldset", "energy-water-saving-form-body");
  for (const [heading, fields, help] of fieldGroups) {
    const section = node("section", "energy-water-saving-section");
    const grid = node("div", "energy-water-saving-grid");
    for (const [name, label, inputMode] of fields) grid.append(parameter(name, label, inputs[name], sources[name], inputMode));
    section.append(node("h4", "", heading), grid);
    if (help) section.append(node("p", "energy-water-saving-note", help));
    body.append(section);
  }
  const submit = button("复核参数", undefined, true);
  submit.type = "submit";
  const actions = node("div", "energy-water-saving-actions");
  actions.append(submit, button("取消", () => void send("cancel")));
  form.addEventListener("submit", event => {
    event.preventDefault();
    const draft = Object.fromEntries([...form.querySelectorAll("input, select")].map(input => [input.name, input.value.trim()]));
    void send("review", { inputs: draft });
  });
  body.append(actions);
  form.append(body);
  return { form, body };
}

function display(calculation) {
  if (!calculation || calculation.estimate != null) return "待核";
  if (calculation.value == null) return calculation.displayValue || "待核";
  const formatter = calculation.unit === "元" ? amountFormat : quantityFormat;
  const value = formatter.format(calculation.value);
  return calculation.unit ? `${value} ${calculation.unit}` : value;
}

function assessment(container, result) {
  const missing = new Set();
  const issues = new Set();
  for (const [heading, rows] of resultGroups) {
    const section = node("section", "energy-water-saving-section");
    const metrics = node("dl", "energy-water-saving-summary");
    for (const [id, label] of rows) {
      const formula = result.calculations[id];
      const row = node("div");
      row.append(node("dt", "", label), node("dd", "", display(formula)));
      metrics.append(row);
      for (const field of formula?.missing ?? []) if (fieldLabels.has(field)) missing.add(fieldLabels.get(field));
      for (const issue of formula?.issues ?? []) issues.add(issue.message);
    }
    section.append(node("h4", "", heading), metrics);
    container.append(section);
  }
  if (missing.size) container.append(node("p", "energy-water-saving-note", `待补参数 ${[...missing].join("、")}`));
  for (const issue of issues) container.append(node("p", "energy-water-saving-note", issue));
}

export function createEnergyTransformerEfficiencyCard(state, onAction) {
  const card = node("article", "energy-transformer-efficiency-card");
  card.setAttribute("aria-label", title);
  card.dataset.transformerEfficiencyStatus = state.status;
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
