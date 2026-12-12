const methodLabels = { sample: "辉县示例", known: "按独立设备的已核定回用量", simulated: "按日降雨模拟" };
const commonFields = [
  { id: "city", label: "项目市县", type: "text" },
  { id: "equipmentName", label: "设备名称或型号", type: "text" },
  { id: "baselineM3", label: "基准年自来水用量（m³）", required: true, min: 0.000001 },
  { id: "targetRatePct", label: "目标节水率（%）", required: true, max: 100 },
  { id: "unitCost", label: "设备供装单价（元）", required: true },
  { id: "maxUnits", label: "可安装套数上限", required: true, step: 1 },
];
const independentUse = "每套设备适用独立的汇水和用水需求。共用屋面或用水端时，请按逐日降雨模拟。";
const knownFields = [{ id: "unitAnnualM3", label: "单套年有效回用量（m³）", required: true, hint: independentUse }];
const simulationFields = [
  { id: "roofProjectedM2", label: "屋面投影面积（m²）" },
  { id: "connectedRoofM2", label: "接入水箱的落水管所服务的屋面面积（m²）", required: true },
  { id: "runoffCoefficient", label: "径流系数", required: true, max: 1 },
  { id: "firstFlushM3", label: "每个降雨日初期弃流量（m³）" },
  { id: "tankM3", label: "单套水箱有效容积（m³）", required: true, min: 0.000001 },
  { id: "dailyDemandM3", label: "本组日可替代自来水需求（m³）", required: true },
  { id: "pumpM3PerDay", label: "本组日供水上限（m³）" },
  { id: "dailyRainCsv", label: "逐日降雨 CSV", type: "textarea", placeholder: "date,mm\n2025-01-01,0",
    hint: "可粘贴日期和毫米雨量。留空时按项目市县查找降水数据库。" },
];
const tierAssumptionFields = [
  { id: "waterPrice", label: "节水单价（元/m³）" },
  { id: "annualFixedOperatingCost", label: "每年固定运维费（元/年）" },
  { id: "annualOperatingCostPerUnit", label: "单套年运维费（元/(套·年)）" },
  { id: "analysisYears", label: "测算年限（年）", min: 1, max: 40, step: 1 },
  { id: "discountRatePct", label: "折现率（%）", min: -99.99 },
  { id: "netEnergySavingKwhPerM3", label: "每立方米净节能（kWh/m³）", signed: true },
  { id: "netCarbonReductionKgCo2ePerM3", label: "每立方米净减碳（kgCO₂e/m³）", signed: true },
  { id: "sourceIds", label: "其他来源编号（每行一项）", type: "textarea", rows: 2 },
];

const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const money = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const price = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 20 });
const emissions = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });

function fieldsForMode(mode) {
  return [...commonFields, ...(mode === "simulated" ? simulationFields : mode === "known" ? knownFields : [])];
}

function node(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}

function inputValue(control) {
  return control.value.trim();
}

function fieldGrid(fields, inputs, sources, controls) {
  const grid = node("div", "energy-rainwater-grid");
  for (const spec of fields) {
    const fullWidth = spec.type === "textarea" || spec.id === "connectedRoofM2";
    const wrapper = node("label", fullWidth ? "energy-rainwater-wide" : "", spec.label);
    const control = node(spec.type === "textarea" ? "textarea" : "input");
    control.name = spec.id;
    const value = inputs[spec.id];
    control.value = Array.isArray(value) ? value.join("\n") : value ?? "";
    control.required = Boolean(spec.required);
    if (spec.type === "textarea") {
      control.rows = spec.rows ?? 4;
      control.spellcheck = false;
      if (spec.placeholder) control.placeholder = spec.placeholder;
    } else if (spec.type === "text") {
      control.type = "text";
    } else {
      control.type = "number";
      if (!spec.signed) control.min = spec.min ?? 0;
      control.step = spec.step ?? "any";
      if (spec.max !== undefined) control.max = spec.max;
      if (spec.required) control.placeholder = "待填写";
    }
    controls.set(spec.id, control);
    wrapper.append(control);
    if (spec.hint) wrapper.append(node("small", "energy-rainwater-note", spec.hint));
    if (sources[spec.id]) {
      const original = inputValue(control);
      const note = node("small", "energy-rainwater-note", sources[spec.id]);
      note.dataset.inputProvenance = "";
      control.addEventListener("input", () => {
        const value = inputValue(control);
        note.textContent = value === original ? sources[spec.id] : value ? "本次录入" : "待填写";
      });
      wrapper.append(note);
    }
    grid.append(wrapper);
  }
  return grid;
}

function summary(rows) {
  const list = node("dl", "energy-rainwater-summary");
  for (const [label, value, source] of rows) {
    const item = node("div");
    const detail = node("dd", "", value);
    if (source) detail.append(node("small", "energy-rainwater-note", source));
    item.append(node("dt", "", label), detail);
    list.append(item);
  }
  return list;
}

function rowsTable(headers, rows) {
  const scroll = node("div", "energy-rainwater-table-wrap");
  const table = node("table", "energy-rainwater-table");
  const head = node("thead"), heading = node("tr"), body = node("tbody");
  for (const header of headers) {
    const cell = node("th", "", header);
    cell.scope = "col";
    heading.append(cell);
  }
  head.append(heading);
  for (const values of rows) {
    const row = node("tr");
    for (const value of values) row.append(node("td", "", value));
    body.append(row);
  }
  table.append(head, body);
  scroll.append(table);
  return scroll;
}

function reviewCard(card, inputs, sources) {
  const rows = [["测算方式", methodLabels[inputs.mode], sources.mode]];
  for (const field of fieldsForMode(inputs.mode)) {
    const value = inputs[field.id];
    if (value === undefined || value === "") continue;
    const display = field.id === "dailyRainCsv" ? "已提供逐日降雨 CSV" : field.id === "unitCost" ? price.format(value)
      : typeof value === "number" ? decimal.format(value) : value;
    rows.push([field.label, display, sources[field.id]]);
  }
  if (inputs.mode === "simulated" && inputs.roofProjectedM2 !== undefined && inputs.connectedRoofM2 === undefined
    && !sources.connectedRoofM2?.includes("资料冲突")) {
    rows.push([simulationFields[1].label, decimal.format(inputs.roofProjectedM2 / 3), "暂按屋面投影面积的三分之一"]);
  }
  for (const { id, label } of tierAssumptionFields) {
    const value = inputs.tierAssumptions?.[id];
    if (Number.isFinite(value) || Array.isArray(value) && value.length) {
      rows.push([label, Array.isArray(value) ? value.join("、") : decimal.format(value), sources[`tierAssumptions.${id}`]]);
    }
  }
  card.append(summary(rows));
  if (inputs.mode === "known") card.append(node("p", "energy-rainwater-note", independentUse));
}

function metric(value, format) {
  return Number.isFinite(value) ? format.format(value) : "待核";
}

function tierTable(card, tiers, unit) {
  if (!tiers?.length) return;
  const rows = tiers.map(tier => [
    `${tier.units} ${unit}（${!tier.eligible ? "超过安装上限" : tier.selected ? "选中" : tier.units === 0 ? "不建设" : tier.meetsTarget ? "达标" : "未达标"}）`,
    metric(tier.investment, money), metric(tier.annualOperatingCost, money), metric(tier.annualNetBenefit, money),
    metric(tier.annualWaterSavingM3, decimal), metric(tier.annualEnergySavingKwh, decimal), metric(tier.annualCarbonReductionTons, emissions),
    metric(tier.npv, money), tier.paybackStatus === "no_recovery" ? "无法回收"
      : tier.paybackStatus === "not_applicable" ? "不适用" : metric(tier.paybackYears, decimal),
    tier.sourceIds?.join("、") || "待核",
  ]);
  card.append(node("h4", "", "分档测算结果"), rowsTable([
    "设备档位", "投资（元）", "年运维费（元）", "年净收益（元）", "年节水（m³）", "年节能（kWh）",
    "年减碳（tCO₂e）", "NPV（元）", "静态回收期（年）", "来源编号",
  ], rows));
  const missing = [...new Set(tiers.flatMap(tier => tier.missing ?? []))];
  if (missing.length) card.append(node("p", "energy-rainwater-note", `待补参数 ${missing.join("、")}`));
}

function resultCard(card, result, inputs, sources) {
  const { city, mode, baselineM3, targetRatePct, targetM3, status } = result;
  const { equipmentName, connectedRoofM2 } = inputs;
  const feasible = status === "feasible";
  const baseline = `${decimal.format(baselineM3)} m³`;
  const targetRate = `${decimal.format(targetRatePct)}%`;
  const unit = mode === "sample" ? "桶" : "套";
  const rows = [
    ["测算方式", `${city ? `${city} · ` : ""}${methodLabels[mode]}`],
    ["基准年自来水用量", baseline],
    ["目标年节水量", `${baseline} × ${targetRate} = ${decimal.format(targetM3)} m³`],
  ];
  if (equipmentName) rows.push(["设备名称或型号", equipmentName]);
  if (mode === "simulated" && connectedRoofM2 !== undefined) {
    rows.push(["接入水箱的落水管所服务的屋面面积", `${decimal.format(connectedRoofM2)} m²`, sources.connectedRoofM2]);
  }
  if (feasible) {
    const units = `${decimal.format(result.units)} ${unit}`;
    const investment = `${money.format(result.investment)} 元`;
    const currentPrice = Number.isFinite(result.unitCost);
    const unitCost = currentPrice ? result.unitCost : inputs.unitCost;
    const hasFormula = currentPrice || Number.isFinite(unitCost) && money.format(result.units * unitCost) === money.format(result.investment);
    if (mode === "simulated" && inputs.tankM3 !== undefined) {
      rows.push(["单套水箱有效容积", `${decimal.format(inputs.tankM3)} m³`]);
    }
    rows.push(["满足目标的设备数量", units],
      ["预计年回用量", `${decimal.format(result.annualReuseM3)} m³`],
      ["预计节水率", `${decimal.format(result.savingRatePct)}%`],
      [currentPrice ? "设备投资" : "历史测算投资", hasFormula ? `${units} × ${price.format(unitCost)} 元/${unit} = ${investment}` : investment]);
  } else {
    rows.push(["最高年回用量", `${decimal.format(result.maxAnnualReuseM3)} m³`],
      ["年节水量缺口", `${decimal.format(result.shortfallM3)} m³`]);
  }
  card.append(node("p", "energy-rainwater-outcome", feasible ? "达到目标" : "现有安装条件无法达到目标"), summary(rows));
  if (result.rainfall) {
    const { label, location, years, sourceUrl } = result.rainfall;
    const citation = node("p", "energy-rainwater-note", [label, location, years?.join("、")].filter(Boolean).join(" · "));
    if (typeof sourceUrl === "string" && /^https:\/\//iu.test(sourceUrl)) {
      const link = node("a", "", "数据来源");
      link.href = sourceUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      citation.append(" · ", link);
    }
    card.append(citation);
  }
  tierTable(card, result.tiers, unit);
  if (result.annualBreakdown?.length) {
    const breakdown = node("details", "energy-rainwater-breakdown");
    breakdown.append(node("summary", "", "查看逐年水量"), rowsTable(["年份", "回用量（m³）", "溢流量（m³）", "未满足需求（m³）"],
      result.annualBreakdown.map(({ year, reuseM3, overflowM3, unmetDemandM3 }) =>
        [year, decimal.format(reuseM3), decimal.format(overflowM3), decimal.format(unmetDemandM3)])));
    card.append(breakdown);
  }
}

export function createEnergyRainwaterCard(state, onAction) {
  const card = node("article", "energy-rainwater-card");
  card.setAttribute("aria-label", "雨水回用测算");
  card.dataset.rainwaterStatus = state.status;
  card.append(node("h3", "", "雨水回用测算"));
  const interactive = [];
  let busy = false;
  let submitting = false;
  const inputs = state.inputs || {};
  const sources = state.sources || {};

  function setBusy(value) {
    busy = value;
    for (const control of interactive) control.disabled = busy || submitting;
  }

  async function send(op, extra) {
    if (busy || submitting) return;
    submitting = true;
    setBusy(busy);
    try { await onAction(op, extra); }
    finally { submitting = false; setBusy(busy); }
  }

  function button(label, handler, primary = false) {
    const control = node("button", primary ? "energy-button energy-primary" : "energy-button", label);
    control.type = "button";
    if (handler) control.addEventListener("click", handler);
    interactive.push(control);
    return control;
  }

  if (state.status === "choose") {
    const choices = node("div", "energy-rainwater-actions");
    const form = node("form", "energy-rainwater-form");
    const formFields = node("fieldset", "energy-rainwater-fieldset");
    const controls = new Map();
    const select = node("select");
    const modeLabel = node("label", "", "节水量来源");
    // Keep the legacy example opt-in while showing real project parameters on the first card.
    form.hidden = state.revision === 0 && inputs.mode === "sample" && !state.projectInputsRequired;
    const editingSample = !form.hidden && inputs.mode === "sample";
    for (const key of inputs.mode === "sample" ? ["sample", "known", "simulated"] : ["known", "simulated"]) {
      const option = node("option", "", methodLabels[key]);
      option.value = key;
      select.append(option);
    }
    select.value = editingSample || inputs.mode === "simulated" ? inputs.mode : "known";
    modeLabel.append(select);
    const common = fieldGrid(commonFields, inputs, sources, controls);
    const known = node("fieldset", "energy-rainwater-fieldset");
    const simulated = node("fieldset", "energy-rainwater-fieldset");
    const tierAssumptions = node("fieldset", "energy-rainwater-fieldset");
    known.append(fieldGrid(knownFields, inputs, sources, controls));
    simulated.append(fieldGrid(simulationFields, inputs, sources, controls));
    const tierControls = new Map();
    const tierSources = Object.fromEntries(tierAssumptionFields.map(({ id }) => [id, sources[`tierAssumptions.${id}`]]));
    tierAssumptions.append(
      node("legend", "", "分档费用及节能减碳参数"),
      fieldGrid(tierAssumptionFields, inputs.tierAssumptions || {}, tierSources, tierControls),
    );
    const projection = controls.get("roofProjectedM2");
    const connected = controls.get("connectedRoofM2");
    const connectedSource = connected.parentElement.querySelector("[data-input-provenance]");
    const roofNote = node("small", "energy-rainwater-note");
    connected.parentElement.append(roofNote);
    const roofSource = sources.connectedRoofM2 || "";
    const roofNeedsVerification = roofSource.includes("资料冲突");
    let roofOverridden = inputs.connectedRoofM2 !== undefined && !roofSource.includes("三分之一");

    function updateRoof() {
      const projected = inputValue(projection);
      if (!roofOverridden && !roofNeedsVerification) connected.value = projected ? String(Number(projected) / 3) : "";
      if (projected) connected.max = projected;
      else connected.removeAttribute("max");
      if (connectedSource) connectedSource.hidden = !roofOverridden && !roofNeedsVerification;
      roofNote.hidden = roofOverridden || roofNeedsVerification;
      roofNote.textContent = "暂按屋面投影面积的三分之一自动填写，可改为现场值。";
    }
    projection.addEventListener("input", updateRoof);
    connected.addEventListener("input", () => { roofOverridden = Boolean(inputValue(connected)); updateRoof(); });
    updateRoof();

    function updateMode() {
      const daily = select.value === "simulated";
      const verified = select.value === "known";
      known.hidden = known.disabled = !verified;
      simulated.hidden = simulated.disabled = !daily;
      for (const field of knownFields) controls.get(field.id).disabled = !verified;
      for (const field of simulationFields) controls.get(field.id).disabled = !daily;
    }
    select.addEventListener("change", updateMode);
    updateMode();

    const next = button("复核参数", undefined, true);
    next.type = "submit";
    const formActions = node("div", "energy-rainwater-actions");
    formActions.append(next);
    formFields.append(modeLabel, common, known, simulated, tierAssumptions, formActions);
    form.append(formFields);
    interactive.push(formFields);
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (form.hidden || !form.reportValidity()) return;
      const selected = { mode: select.value };
      for (const field of fieldsForMode(selected.mode)) {
        if (field.id === "connectedRoofM2" && !roofOverridden) continue;
        const value = inputValue(controls.get(field.id));
        if (value !== "") selected[field.id] = field.type ? value : Number(value);
      }
      const assumptions = {};
      for (const [id, control] of tierControls) {
        const value = inputValue(control);
        if (value) assumptions[id] = id === "sourceIds" ? value.split(/\r?\n/u).map(item => item.trim()).filter(Boolean) : Number(value);
      }
      if (Object.keys(assumptions).length) selected.tierAssumptions = assumptions;
      void send("review", { inputs: selected });
    });
    const edit = button("输入项目参数", () => {
      form.hidden = false;
      select.focus();
    }, true);
    const cancel = button("取消", () => void send("cancel"));
    if (form.hidden) {
      choices.append(edit, button("采用已有参数和默认值", () => void send("review", { useDefaults: true })), cancel);
    } else formActions.append(cancel);
    card.append(choices, form);
  } else if (state.status === "review") {
    card.append(node("p", "", "确认后按目标节水量反推设备数量，再按确认的设备单价计算投资。"));
    reviewCard(card, inputs, sources);
    const actions = node("div", "energy-rainwater-actions");
    actions.append(button("确认参数并测算", () => void send("confirm"), true),
      button("修改参数", () => void send("edit")), button("取消", () => void send("cancel")));
    card.append(actions);
  } else if (state.status === "done" && state.result) {
    resultCard(card, state.result, inputs, sources);
  } else if (state.status === "cancelled") {
    card.append(node("p", "energy-rainwater-note", "已取消本次测算。"));
  }
  return { element: card, setBusy };
}
