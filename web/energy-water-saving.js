const commonFields = [
  { id: "baselineYear", label: "基准年", min: 1900, max: 2200, step: 1 },
  { id: "meterScope", label: "计量范围（楼栋或水表）", type: "text" },
  { id: "baselineM3", label: "基准年自来水量（m³/年）", min: 0.000001 },
  { id: "targetRatePct", label: "目标节水率（%）", max: 100 },
  { id: "fixedCost", label: "项目共用费（元）" },
  { id: "contingencyRatePct", label: "预备费率（%）", max: 100 },
];

const pointGroup = { id: "exclusiveGroup", label: "同点位互斥编号", type: "text", optional: true, advanced: true };
const fields = {
  toilets: [
    { id: "name", label: "楼栋或器具分组", type: "text" },
    { id: "method", label: "改造方式", options: [["valve", "更换冲洗阀"], ["fixture", "更换整套便器"]] },
    { id: "maxUnits", label: "可改上限（套）", step: 1 },
    { id: "beforeL", label: "改造前（L/次）" },
    { id: "afterL", label: "改造后（L/次）" },
    { id: "usesPerDay", label: "单套日均冲洗次数（次/日）" },
    { id: "daysPerYear", label: "年使用天数（天）", max: 366 },
    { id: "unitCost", label: "综合供装单价（元/套）" },
    { id: "stockGroup", label: "共用库存分组", type: "text", optional: true, advanced: true },
    { id: "stockLimit", label: "共用库存上限（套）", step: 1, optional: true, advanced: true },
    pointGroup,
  ],
  faucets: [
    { id: "name", label: "楼栋或水嘴分组", type: "text" },
    { id: "maxUnits", label: "可改上限（点）", step: 1 },
    { id: "beforeLpm", label: "改造前（L/min）" },
    { id: "afterLpm", label: "改造后（L/min）" },
    { id: "minutesPerDay", label: "单点实际出水时间（分钟/日）", max: 1440 },
    { id: "daysPerYear", label: "年使用天数（天）", max: 366 },
    { id: "unitCost", label: "综合供装单价（元/点）" },
    pointGroup,
  ],
  leaks: [
    { id: "name", label: "已核实漏点或管段位置", type: "text" },
    { id: "flowMode", label: "漏失流量资料", options: [["pair", "填写修复前后流量"], ["reduction", "填写已核实净减流量"]] },
    { id: "beforeLpm", label: "修复前漏失流量（L/min）" },
    { id: "afterLpm", label: "修复后预计漏失流量（L/min）" },
    { id: "reductionLpm", label: "修复后净减漏失流量（L/min）" },
    { id: "hoursPerDay", label: "实际漏损小时（小时/日）", max: 24 },
    { id: "daysPerYear", label: "年漏损天数（天）", max: 366 },
    { id: "repairCost", label: "修复费（元/处）", placeholder: "辉县参考 800" },
    { id: "pipeLengthM", label: "换管长度（m）" },
    { id: "pipeUnitCost", label: "换管及恢复单价（元/m）" },
    { id: "detectionAreaId", label: "所属检测范围", options: [], optional: true },
    pointGroup,
  ],
  detectionAreas: [
    { id: "name", label: "检测范围或分区", type: "text" },
    { id: "fixedCost", label: "检测及进场费（元/区）", placeholder: "辉县参考 1,500" },
  ],
};

const categories = [
  { key: "toilets", enabled: "toiletEnabled", label: "冲厕改造", item: "器具组", newValues: { method: "valve" } },
  { key: "leaks", enabled: "leakEnabled", label: "检漏修复", item: "漏点", newValues: { pipeLengthM: 0, pipeUnitCost: 0 } },
  { key: "faucets", enabled: "faucetEnabled", label: "水嘴改造", item: "水嘴组" },
];
const categoryLabels = { toilet: "冲厕改造", leak: "检漏修复", faucet: "水嘴改造" };
const categoryKeys = { toilet: "toilets", leak: "leaks", faucet: "faucets" };
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const amount = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const water = value => `${amount.format(value)} m³/年`;
const money = value => `${amount.format(value)} 元`;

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

function sourceFor(sources, key, id, field) {
  return sources[`${key}.${id}.${field}`] || sources[`${key}.${id}`] || sources[key];
}

function options(control, entries, value) {
  const choices = entries.map(([id, label]) => {
    const option = node("option", "", label);
    option.value = id;
    return option;
  });
  control.replaceChildren(...choices);
  control.value = value ?? entries[0]?.[0] ?? "";
}

function formField(spec, value, source) {
  const label = node("label");
  label.append(node("span", "", spec.label));
  const control = node(spec.options ? "select" : "input");
  control.name = spec.id;
  control.required = !spec.optional;
  if (spec.options) {
    options(control, spec.options, value);
  } else {
    control.type = spec.type || "number";
    control.value = value ?? "";
    if (spec.type !== "text") {
      control.min = spec.min ?? 0;
      control.step = spec.step ?? "any";
      if (spec.max !== undefined) control.max = spec.max;
    }
    if (spec.placeholder) control.placeholder = spec.placeholder;
  }
  label.append(control);
  if (source) {
    const provenance = node("small", "energy-water-saving-note", source);
    const syncSource = () => { provenance.textContent = control.value === String(value ?? "") ? source : "本次输入"; };
    control.addEventListener("input", syncSource);
    control.addEventListener("change", syncSource);
    label.append(provenance);
  }
  return { label, control, spec };
}

function fieldValues(controls) {
  const pairs = [];
  for (const { control, spec } of controls) {
    if (control.disabled || spec.id === "flowMode") continue;
    const value = control.value.trim();
    if (!value && (spec.optional || control.type === "number")) continue;
    pairs.push([spec.id, control.type === "number" ? Number(value) : value]);
  }
  return Object.fromEntries(pairs);
}

function grid(controls) {
  const container = node("div", "energy-water-saving-grid");
  container.append(...controls.map(control => control.label));
  return container;
}

function summary(rows) {
  const list = node("dl", "energy-water-saving-summary");
  for (const [label, value, source] of rows) {
    const item = node("div");
    const detail = node("dd", "", value);
    if (source) detail.append(node("small", "energy-water-saving-note", source));
    item.append(node("dt", "", label), detail);
    list.append(item);
  }
  return list;
}

function table(headers, rows) {
  const wrapper = node("div", "energy-water-saving-table-wrap");
  const element = node("table", "energy-water-saving-table");
  const head = node("thead"), header = node("tr"), body = node("tbody");
  for (const label of headers) {
    const column = node("th", "", label);
    column.scope = "col";
    header.append(column);
  }
  head.append(header);
  for (const values of rows) {
    const row = node("tr");
    for (const value of values) row.append(node("td", "", value));
    body.append(row);
  }
  element.append(head, body);
  wrapper.append(element);
  return wrapper;
}

function detail(label, content) {
  const details = node("details", "energy-water-saving-details");
  details.append(node("summary", "", label), content);
  return details;
}

function metrics(values) {
  const row = node("div", "energy-water-saving-metrics");
  for (const [label, value] of values) {
    const cell = node("div");
    cell.append(node("span", "", label), node("strong", "", value));
    row.append(cell);
  }
  return row;
}

function commonSummary(inputs, sources) {
  const display = {
    baselineM3: value => `${number.format(value)} m³/年`, targetRatePct: value => `${percent.format(value)}%`,
    fixedCost: money, contingencyRatePct: value => `${percent.format(value)}%`,
  };
  return summary(commonFields.map(({ id, label }) => [label, display[id]?.(inputs[id]) ?? inputs[id], sources[id]]));
}

function detailedInputs(inputs, sources) {
  const collection = node("div", "energy-water-saving-input-details");
  for (const { key, enabled, label } of [...categories, { key: "detectionAreas", enabled: "leakEnabled", label: "检测分区与进场费" }]) {
    if (!inputs[enabled] || !inputs[key]?.length) continue;
    collection.append(node("h4", "", label));
    for (const row of inputs[key]) {
      const visible = fields[key].filter(spec => row[spec.id] !== undefined && row[spec.id] !== "");
      const formatted = visible.map(spec => {
        const value = row[spec.id];
        const display = spec.id === "detectionAreaId" ? inputs.detectionAreas?.find(area => area.id === value)?.name ?? value
          : spec.options?.find(([id]) => id === value)?.[1] ?? (typeof value === "number" ? number.format(value) : value);
        return [spec.label, display, sourceFor(sources, key, row.id, spec.id)];
      });
      collection.append(summary(formatted));
    }
  }
  return detail("查看各施工包参数与来源", collection);
}

function packageLabel(row, inputs) {
  const toilet = row.category === "toilet" && inputs.toilets?.find(candidate => candidate.id === row.id);
  const method = toilet && (toilet.method === "fixture" ? "更换整套便器" : "更换冲洗阀");
  return [categoryLabels[row.category], row.name, method].filter(Boolean).join(" · ");
}

function reviewCard(card, { inputs, sources = {}, preview }) {
  card.append(node("p", "", "请核对本次使用的项目基准、工程量和报价，确认后开始求解。"),
    metrics([["目标年节水量", water(preview.targetM3)]]), commonSummary(inputs, sources));
  const noCandidates = categories.filter(({ key, enabled }) => !inputs[enabled] || !inputs[key]?.length);
  if (noCandidates.length) {
    card.append(node("p", "energy-water-saving-note", noCandidates.map(({ label }) => `${label}按 0 施工量试算`).join(" · ")));
  }
  if (inputs.leakEnabled && inputs.leaks?.length) {
    card.append(node("p", "energy-water-saving-note", `本次纳入比选的已核实漏点 ${number.format(inputs.leaks.length)} 处。`));
  }
  if (preview.rows?.length) {
    card.append(table(["措施与施工包", "施工上限", "单项年节水量", "单项价格", "来源"], preview.rows.map(row => [
      packageLabel(row, inputs), `${number.format(row.maxUnits)} ${row.unit}`,
      water(row.unitAnnualM3), money(row.unitCost), sourceFor(sources, categoryKeys[row.category], row.id, "name") || "本次确认",
    ])));
    const usedAreas = new Set(inputs.leakEnabled ? inputs.leaks.map(leak => leak.detectionAreaId) : []);
    const detectionFees = inputs.detectionAreas?.filter(area => usedAreas.has(area.id)) || [];
    if (detectionFees.length) card.append(summary(detectionFees.map(area => [`检测进场费 · ${area.name}`,
      money(area.fixedCost), sourceFor(sources, "detectionAreas", area.id, "fixedCost")])));
    card.append(detailedInputs(inputs, sources));
  }
}

function resultCard(card, { inputs, result }) {
  const optimal = result.status === "optimal";
  card.append(node("p", "energy-water-saving-outcome", optimal ? "已求得达标的最低投资方案" : "当前施工条件下无法达到目标"),
    metrics(optimal ? [["最低一次性投资", money(result.investment)], ["预计年节水量", water(result.annualSavingM3)],
      ["预计节水率", `${percent.format(result.savingRatePct)}%`]]
      : [["目标年节水量", water(result.targetM3)], ["最高可达年节水量", water(result.annualSavingM3)],
        ["年节水量缺口", water(result.shortfallM3)]]));
  card.append(summary(optimal ? [["目标年节水量", water(result.targetM3)], ["目标节水率", `${percent.format(inputs.targetRatePct)}%`],
    ["项目共用费", money(result.projectFixedCost)], ["预备费", money(result.contingency)],
    ...(result.detectionCosts || []).map(area => [`检测进场费 · ${area.name}`, money(area.cost)])]
    : [["最高可达节水率", `${percent.format(result.savingRatePct)}%`], ["目标节水率", `${percent.format(inputs.targetRatePct)}%`]]));
  if (result.rows?.length) {
    card.append(table(["工程清单", "施工数量", "换管长度", "单价", "分项投资", "预计年节水量"], result.rows.map(row => [
      packageLabel(row, inputs), `${number.format(row.quantity)} ${row.unit}`,
      row.pipeLengthM ? `${number.format(row.pipeLengthM)} m` : "—", money(row.unitCost), money(row.subtotal), water(row.annualSavingM3),
    ])));
  }
  card.append(node("p", "energy-water-saving-note", "工程量、节水量和费用按本次确认的参数估算。"));
}

function inputCard(card, state, send, interactive) {
  card.append(node("p", "", "请填写本项目的用水基准、可施工数量、节水参数和报价。"));
  const form = node("form", "energy-water-saving-form");
  const body = node("fieldset", "energy-water-saving-form-body");
  const tools = node("div", "energy-water-saving-actions");
  const footer = node("div", "energy-water-saving-actions");
  let readForm;
  let usedDefaults = false;
  let sequence = 0;
  const next = button("复核参数", undefined, true);
  next.type = "submit";
  footer.append(next, button("取消", () => void send("cancel")));

  function renderForm(inputs, sources) {
    const common = commonFields.map(spec => formField(spec, inputs[spec.id], sources[spec.id]));
    const groups = new Map();
    const knownIds = new Set(Object.keys(fields).flatMap(key => (inputs[key] || []).map(row => row.id)));
    let refreshAreas = () => {};

    function rows(key, item, initial, newValues = {}) {
      const list = node("div", "energy-water-saving-rows");
      const editors = new Map();
      const empty = node("p", "energy-water-saving-note", `已录入 0 个${item}。`);
      const addButton = button(`添加${item}`, () => {
        let id;
        do { id = `${key}-${++sequence}`; } while (knownIds.has(id));
        insert({ id, ...newValues }, true);
        refreshAreas();
      });
      function values() {
        return [...editors].map(([id, controls]) => ({ id, ...fieldValues(controls) }));
      }
      function insert(row, focus = false) {
        knownIds.add(row.id);
        const entry = node("div", "energy-water-saving-entry");
        const controls = fields[key].map(spec => formField(spec, spec.id === "flowMode"
          ? row.beforeLpm === undefined && row.reductionLpm !== undefined ? "reduction" : "pair"
          : row[spec.id], sourceFor(sources, key, row.id, spec.id)));
        const advanced = controls.filter(control => control.spec.advanced);
        if (key === "detectionAreas") controls[0].control.addEventListener("input", () => refreshAreas());
        if (key === "leaks") {
          const selector = controls.find(control => control.spec.id === "detectionAreaId").control;
          selector.dataset.area = row.detectionAreaId || "";
          selector.addEventListener("change", () => { selector.dataset.area = selector.value; refreshAreas(); });
          const flowMode = controls.find(control => control.spec.id === "flowMode").control;
          const paired = controls.filter(control => ["beforeLpm", "afterLpm"].includes(control.spec.id));
          const reduction = controls.find(control => control.spec.id === "reductionLpm");
          const validateFlow = () => {
            const [before, after] = paired.map(({ control }) => control);
            const valid = !before.value || !after.value || Number(before.value) >= Number(after.value);
            after.setCustomValidity(valid ? "" : "修复后漏失流量须小于或等于修复前。");
          };
          const updateFlow = () => {
            const usePair = flowMode.value === "pair";
            for (const { control, label } of paired) control.disabled = label.hidden = !usePair;
            reduction.control.disabled = reduction.label.hidden = usePair;
            validateFlow();
          };
          for (const { control } of paired) control.addEventListener("input", validateFlow);
          flowMode.addEventListener("change", updateFlow);
          updateFlow();
        }
        editors.set(row.id, controls);
        const action = button(`移除${item}`, () => {
          editors.delete(row.id);
          entry.remove();
          empty.hidden = editors.size > 0;
          refreshAreas();
          addButton.focus();
        });
        entry.append(grid(controls.filter(control => !control.spec.advanced)));
        if (advanced.length) {
          const extra = detail("库存与点位约束", grid(advanced));
          extra.open = advanced.some(({ spec }) => row[spec.id] !== undefined && row[spec.id] !== "");
          entry.append(extra);
        }
        entry.append(action);
        list.insertBefore(entry, addButton);
        empty.hidden = true;
        if (focus) controls[0].control.focus();
      }
      list.append(empty, addButton);
      for (const row of initial) insert(row);
      return { list, editors, values };
    }

    const base = node("section", "energy-water-saving-section");
    base.append(node("h4", "", "项目目标与费用"), grid(common));
    const contents = [base];
    for (const { key, enabled, label, item, newValues } of categories) {
      const section = node("section", "energy-water-saving-section");
      const selection = formField({ id: enabled, label: `${label}本次是否纳入比选`, options: [
        ["true", "纳入比选"], ["false", key === "leaks" ? "本次按 0 处试算" : "本次按 0 施工量试算"],
      ] }, String(Boolean(inputs[enabled])), sources[enabled]);
      const enabledFields = node("fieldset", "energy-water-saving-form-body");
      const candidates = rows(key, item, inputs[key] || [], newValues);
      groups.set(key, { ...candidates, selection });
      if (key === "leaks") {
        section.append(node("h4", "", label), selection.label,
          node("p", "energy-water-saving-note", "请填写已核实的漏点。辉县报价参考为 800 元/处、检测及进场 1,500 元/区。"));
        const areas = rows("detectionAreas", "检测范围", inputs.detectionAreas || []);
        groups.set("detectionAreas", areas);
        refreshAreas = () => {
          const choices = [["", "无新增检测进场费"], ...areas.values().map(area => [area.id, area.name || "待填写的检测范围"])];
          for (const controls of candidates.editors.values()) {
            const selector = controls.find(control => control.spec.id === "detectionAreaId").control;
            const value = selector.dataset.area;
            const missingArea = value && !choices.some(([id]) => id === value);
            const available = missingArea
              ? [...choices, [value, "待重新选择检测范围"]] : choices;
            options(selector, available, value);
            selector.setCustomValidity(missingArea ? "请为该漏点重新选择检测范围。" : "");
          }
        };
        enabledFields.append(candidates.list, detail("检测范围与共用进场费", areas.list));
        refreshAreas();
      } else {
        section.append(node("h4", "", label), selection.label);
        if (key === "toilets") enabledFields.append(node("p", "energy-water-saving-note", "同一批便器提供两种做法时，可填写相同的库存分组和共同上限。"));
        enabledFields.append(candidates.list);
      }
      const setEnabled = () => { enabledFields.hidden = enabledFields.disabled = selection.control.value !== "true"; };
      selection.control.addEventListener("change", setEnabled);
      setEnabled();
      section.append(enabledFields);
      contents.push(section);
    }
    contents.push(node("p", "energy-water-saving-note", "若换阀或换水嘴同时消除同一漏点，为两项填写相同的点位互斥编号。共用编号的工程量合计最多为 1。"));
    body.replaceChildren(...contents, footer);
    readForm = () => {
      const result = fieldValues(common);
      for (const { key, enabled } of categories) {
        const group = groups.get(key);
        result[enabled] = group.selection.control.value === "true";
        result[key] = result[enabled] ? group.values() : inputs[key] || [];
      }
      result.detectionAreas = result.leakEnabled ? groups.get("detectionAreas").values() : inputs.detectionAreas || [];
      return result;
    };
  }

  tools.append(button("采用辉县默认值", () => {
    if (!state.defaults) return;
    usedDefaults = true;
    const sources = Object.fromEntries([...commonFields.map(spec => spec.id), ...Object.keys(fields)].map(key => [key, "辉县默认值"]));
    renderForm(state.defaults, sources);
    form.querySelector("input")?.focus();
  }), button("编辑参数", () => form.querySelector("input")?.focus()));
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    void send("review", { inputs: readForm(), ...(usedDefaults ? { useDefaults: true } : {}) });
  });
  renderForm(state.inputs || state.defaults, state.sources || {});
  form.append(body);
  interactive.push(body, ...tools.querySelectorAll("button"));
  card.append(tools, form);
}

export function createEnergyWaterSavingCard(state, onAction) {
  const card = node("article", "energy-water-saving-card");
  card.setAttribute("aria-label", "节水改造投资比选");
  card.dataset.waterSavingStatus = state.status;
  card.append(node("h3", "", "节水改造投资比选"));
  const interactive = [];
  let busy = false;
  let submitting = false;

  function setBusy(value) {
    busy = value;
    for (const control of interactive) control.disabled = busy || submitting;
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
    inputCard(card, state, send, interactive);
  } else if (state.status === "review" && state.preview) {
    reviewCard(card, state);
    actions.append(button("确认并求解", () => void send("confirm"), true), button("返回修改", () => void send("edit")),
      button("取消", () => void send("cancel")));
  } else if (state.status === "done" && state.result) {
    resultCard(card, state);
    actions.append(button("修改参数并重新比选", () => void send("restart"), true));
  } else if (state.status === "cancelled") {
    card.append(node("p", "energy-water-saving-note", "已取消本次比选。"));
    actions.append(button("重新比选", () => void send("restart"), true));
  }
  if (actions.childElementCount) {
    interactive.push(...actions.querySelectorAll("button"));
    card.append(actions);
  }
  return { element: card, setBusy };
}
