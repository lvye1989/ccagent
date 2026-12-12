const resource = "database/heat-source-comparison";
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const fmt = value => Number.isFinite(value) ? number.format(value) : "—";
const statusLabels = { feasible: "可行", pending: "待核", infeasible: "不可行" };

function node(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}

function button(label, action, cls = "") {
  const el = node("button", "energy-button " + cls, label);
  el.type = "button";
  el.addEventListener("click", action);
  return el;
}

function check(label, value, toggle = false) {
  const wrap = node("label", toggle ? "hs-check hs-toggle" : "hs-check");
  const box = node("input");
  box.type = "checkbox";
  box.checked = Boolean(value);
  if (toggle) box.setAttribute("role", "switch");
  wrap.append(box, node("span", "", label));
  return { wrap, box };
}

function invalid(field, message) {
  field.focus();
  throw new Error(message);
}

function readNumber(field, required = false) {
  const title = field.getAttribute("aria-label");
  if (field.validity.badInput) invalid(field, title + "需要数字");
  if (!field.value.trim()) {
    if (required) invalid(field, "请填写" + title);
    return undefined;
  }
  if (field.validity.rangeUnderflow) invalid(field, title + "不得低于 " + field.min);
  if (field.validity.rangeOverflow) invalid(field, title + "不得高于 " + field.max);
  if (field.validity.stepMismatch) invalid(field, title + "请填写整数");
  return field.valueAsNumber;
}

function numeric(title, value, min = 0, max, step = "any") {
  const el = node("input", "energy-modal-input energy-single-line-input");
  el.type = "number";
  el.setAttribute("aria-label", title);
  el.step = String(step);
  el.min = String(min);
  if (max != null) el.max = String(max);
  el.value = value ?? "";
  return el;
}

function choice(container, label, value, items) {
  const wrap = node("label", "energy-database-field", label);
  const field = node("select", "energy-modal-input energy-single-line-input");
  for (const [key, title] of items) {
    const item = node("option", "", title);
    item.value = key;
    field.append(item);
  }
  field.value = value ?? "";
  field.setAttribute("aria-label", label);
  wrap.append(field);
  container.append(wrap);
  return field;
}

function group(title, option) {
  const el = node("section", "energy-database-block hs-group");
  const bar = node("div", "hs-bar");
  bar.append(node("h3", "", title));
  if (option) bar.append(option.wrap);
  const content = node("div", "hs-group-content");
  el.append(bar, content);
  if (option) {
    content.hidden = !option.box.checked;
    option.box.addEventListener("change", () => { content.hidden = !option.box.checked; });
  }
  return { el, content };
}

function grid(parent) {
  const el = node("div", "hs-grid");
  parent.append(el);
  return el;
}

function numbers(container, initial, definitions) {
  const entries = definitions.map(([id, title, ...limits]) => {
    const label = node("label", "energy-database-field", title);
    const field = numeric(title, initial?.[id], ...limits);
    field.name = id;
    label.append(field);
    container.append(label);
    return [id, field];
  });
  return () => Object.fromEntries(entries.flatMap(([id, field]) => {
    const value = readNumber(field);
    return value === undefined ? [] : [[id, value]];
  }));
}

function table(parent, columns, caption) {
  const wrap = node("div", "energy-table-scroll hs-scroll");
  const table = node("table", "hs-table");
  table.setAttribute("aria-label", caption);
  const header = table.createTHead().insertRow();
  for (const title of columns) {
    const th = node("th", "", title);
    th.scope = "col";
    header.append(th);
  }
  wrap.append(table);
  parent.append(wrap);
  return table.createTBody();
}

function editableRows(parent, entries, bins, change) {
  const labels = bins ? ["代表温度 (℃)", "小时数 (h)", "平均负荷 (kW)", "峰值负荷 (kW)"]
    : ["室外温度 (℃)", "总制热量 (kW)", "供热 COP"];
  const keys = bins ? ["temperatureC", "hours", "averageLoadKw", "peakLoadKw"] : ["temperatureC", "capacityKw", "cop"];
  const title = bins ? "温区" : "性能点";
  const limit = bins ? 500 : 100;
  const body = table(parent, [...labels, ""], title);
  body.parentElement.classList.add("hs-editor");
  const bar = node("div", "hs-bar");
  const actions = node("div", "energy-database-actions");
  const rows = [];
  function add(data = {}) {
    const row = body.insertRow();
    const fields = keys.map((key, i) => {
      const field = numeric(labels[i], data[key], i ? 0 : -100, i ? undefined : 100);
      field.name = key;
      row.insertCell().append(field);
      return field;
    });
    const remove = button("×", () => {
      const index = rows.indexOf(item);
      rows.splice(index, 1);
      row.remove();
      if (!rows.length) add();
      sync();
      change();
      rows[Math.min(index, rows.length - 1)].fields[0].focus();
    }, "energy-quiet hs-remove");
    row.insertCell().append(remove);
    const item = { fields, remove };
    rows.push(item);
  }
  const more = button("＋ 添加" + title, () => {
    add();
    sync();
    rows.at(-1).fields[0].focus();
  });
  const eight = button("补至 8 档", () => {
    while (rows.length < 8) add();
    sync();
  }, "energy-quiet");
  const summary = node("span", "hs-muted");
  actions.append(more);
  if (bins) actions.append(eight);
  bar.append(actions, summary);
  parent.append(bar);
  function total() {
    if (!bins) return;
    let hours = 0, heat = 0;
    for (const { fields } of rows) {
      hours += Number(fields[1].value);
      heat += Number(fields[1].value) * Number(fields[2].value);
    }
    summary.textContent = hours ? fmt(hours) + " h · " + fmt(heat * .0036) + " GJ" : "";
  }
  function sync() {
    rows.forEach(({ fields, remove }, i) => {
      const name = title + " " + (i + 1);
      fields.forEach((field, j) => field.setAttribute("aria-label", name + " " + labels[j]));
      remove.setAttribute("aria-label", "删除" + name);
    });
    more.disabled = rows.length >= limit;
    eight.hidden = rows.length >= 8;
    total();
  }
  if (entries?.length) entries.forEach(add);
  else add();
  sync();
  body.addEventListener("input", total);

  return () => {
    const filled = rows.filter(row => row.fields.some(field => field.value || field.validity.badInput));
    if (!filled.length) invalid(rows[0].fields[0], "请至少填写一行" + title);
    const seen = new Set();
    const result = filled.map(({ fields }) => {
      const row = {};
      fields.forEach((field, i) => {
        const value = readNumber(field, keys[i] !== "peakLoadKw");
        if (value != null) row[keys[i]] = value;
      });
      if (bins && !row.hours) invalid(fields[1], "温区小时数须大于零");
      if (!bins && (!row.cop || row.cop > 100)) invalid(fields[2], "COP 须大于 0 且不超过 100");
      if (!bins && seen.has(row.temperatureC)) invalid(fields[0], title + "温度重复，请合并或调整");
      seen.add(row.temperatureC);
      if (bins && row.peakLoadKw < row.averageLoadKw) invalid(fields[3], "峰值负荷不能小于平均负荷");
      return row;
    });
    if (bins && !result.some(row => row.averageLoadKw > 0)) invalid(filled[0].fields[2], "至少一个温区应有供热负荷");
    if (bins && result.reduce((sum, row) => sum + row.hours, 0) > 8784) invalid(filled[0].fields[1], "各温区合计不得超过 8,784 小时");
    return result;
  };
}

function buildEditor(parent, initial, change) {
  const value = initial ?? {};
  const boundary = group("现状与计费");
  const primary = grid(boundary.content);
  const kind = choice(primary, "现状热源", value.existing?.kind, [["", "请选择"], ["gas", "燃气锅炉"], ["purchased", "外购热力"]]);
  const readCommon = numbers(primary, value, [["commonAuxKw", "共用辅机 (kW)"]]);
  const readBoiler = numbers(primary, value.existing, [["boilerCapacityKw", "现有锅炉容量 (kW)"]]);
  const readPurchased = numbers(primary, value.existing, [["pricePerGj", "计量热价 (元/GJ)"],
    ["annualFixedCost", "年固定热费 (元)"], ["carbonKgPerGj", "购热排放因子 (kgCO₂/GJ)"]]);
  const hint = node("p", "hs-muted", "纯面积计费时计量热价填 0，纯计量时固定热费填 0。");
  boundary.content.append(hint);
  const electric = grid(boundary.content);
  const readPower = numbers(electric, value.electricity, [["pricePerKwh", "电价 (元/kWh)"], ["availableKw", "含辅机可用电力 (kW)"],
    ["carbonKgPerKwh", "购电排放因子 (kgCO₂/kWh)"]]);
  const fuel = grid(boundary.content);
  const readGas = numbers(fuel, value.gas, [["pricePerM3", "气价 (元/m³)"], ["heatingValueMjPerM3", "燃气热值 (MJ/m³)", 0, 1e6],
    ["efficiencyPct", "锅炉效率 (%)", 0, 100], ["carbonKgPerM3", "燃气排放因子 (kgCO₂/m³)"]]);
  const readAux = numbers(fuel, value, [["boilerAuxKw", "锅炉辅机 (kW)"]]);
  const loads = group("供热温区");
  const readLoads = editableRows(loads.content, value.bins, true, change);

  const useControl = check("纳入调控", value.control, true);
  const control = group("现有系统调控", useControl);
  const expenses = [["investment", "初投资 (元)"], ["annualOperatingCost", "新增年运维费 (元)"]];
  const readControl = numbers(grid(control.content), value.control, [["savingPct", "节热率 (%)", 0, 100], ...expenses]);
  const same = check("已确认供热范围与室温标准不变", value.control?.sameServiceConfirmed);
  control.content.append(same.wrap);

  const useHybrid = check("纳入联合供热", value.hybrid, true);
  const hybrid = group("空气源热泵与燃气锅炉", useHybrid);
  const info = node("p", "hs-muted");
  const exitContract = check("已确认可退出外购合同并免除固定热费", value.hybrid?.purchasedHeatContractExitConfirmed);
  hybrid.content.append(info, exitContract.wrap);
  function syncSource() {
    const gas = kind.value === "gas", purchased = kind.value === "purchased";
    for (const field of primary.querySelectorAll("input")) {
      if (field.name !== "commonAuxKw") field.parentElement.hidden = field.name === "boilerCapacityKw" ? !gas : !purchased;
    }
    fuel.hidden = !gas && !useHybrid.box.checked;
    hint.hidden = !purchased;
    exitContract.wrap.hidden = !purchased;
    info.textContent = (purchased ? "未确认退网时保留外购固定费。" : "") + "达到切换温度后优先用热泵，锅炉补足缺口。";
  }
  kind.addEventListener("change", syncSource);
  useHybrid.box.addEventListener("change", syncSource);
  syncSource();
  const readHybrid = numbers(grid(hybrid.content), value.hybrid, [["boilerCapacityKw", "方案锅炉容量 (kW)"], ...expenses]);
  const config = grid(hybrid.content);
  const threshold = node("label", "energy-database-field", "切换温度 (℃)");
  const points = node("input", "energy-modal-input energy-single-line-input");
  points.name = "switchTemperaturesC";
  points.placeholder = "多个温度用逗号分隔";
  points.value = value.hybrid?.switchTemperaturesC?.join("，") ?? "";
  threshold.append(points);
  config.append(threshold);
  const backup = choice(config, "锅炉备用要求", value.hybrid?.fullBackupRequired?.toString(),
    [["", "未确认"], ["true", "全负荷备用"], ["false", "无需全负荷备用"]]);
  const confirmed = check("已确认可实施热源改造", value.hybrid?.sourceModificationConfirmed);
  hybrid.content.append(confirmed.wrap, node("h4", "", "热泵机组性能"));
  const readPump = editableRows(hybrid.content, value.hybrid?.heatPump, false, change);
  hybrid.content.append(node("p", "hs-muted", "一行按定值估算。多行按温度插值，超出范围不外推。"));

  const finance = group("财务与依据");
  const readFinance = numbers(grid(finance.content), value.finance, [["analysisYears", "分析期 (年)", 1, 40, 1],
    ["discountRatePct", "折现率 (%)", -100, 1000]]);
  const source = node("label", "energy-database-field", "资料来源与测算假设");
  const basis = node("textarea", "energy-modal-input");
  basis.name = "basis";
  basis.maxLength = 1000;
  basis.value = value.basis ?? "";
  source.append(basis);
  finance.content.append(source, node("p", "hs-muted", "空白项按未知处理。确认无费用时填 0。"));
  parent.replaceChildren(boundary.el, loads.el, control.el, hybrid.el, finance.el);

  return () => {
    if (!kind.value) invalid(kind, "请选择现状热源");
    const input = { existing: { kind: kind.value, ...(kind.value === "gas" ? readBoiler() : readPurchased()) }, ...readCommon() };
    const electricity = readPower();
    if (Object.keys(electricity).length) input.electricity = electricity;
    if (!fuel.hidden) {
      const gas = readGas();
      for (const key of ["heatingValueMjPerM3", "efficiencyPct"]) {
        if (gas[key] === 0) invalid(fuel.querySelector('[name="' + key + '"]'), "燃气热值与锅炉效率须大于 0");
      }
      if (Object.keys(gas).length) input.gas = gas;
      Object.assign(input, readAux());
    }
    input.bins = readLoads();
    if (useControl.box.checked) {
      input.control = { ...readControl(), sameServiceConfirmed: same.box.checked };
      if (input.control.savingPct == null || input.control.savingPct >= 100) {
        invalid(control.el.querySelector("input[name=savingPct]"), "节热率须在 0 至 100% 之间且小于 100%");
      }
    }
    if (useHybrid.box.checked) {
      const terms = points.value.trim().normalize("NFKC").split(/[\s,;、]+/u);
      const temperatures = terms.map(Number);
      if (terms.length > 40 || terms.some((v, i) => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(v) || Math.abs(temperatures[i]) > 100)) {
        invalid(points, "请输入 1 至 40 个切换温度，范围为 −100 至 100 ℃");
      }
      if (new Set(temperatures).size !== terms.length) invalid(points, "请删除重复的切换温度");
      input.hybrid = { ...readHybrid(), switchTemperaturesC: temperatures, heatPump: readPump(),
        sourceModificationConfirmed: confirmed.box.checked };
      if (backup.value) input.hybrid.fullBackupRequired = backup.value === "true";
      if (kind.value === "purchased") input.hybrid.purchasedHeatContractExitConfirmed = exitContract.box.checked;
    }
    const financeInput = readFinance();
    if (Object.keys(financeInput).length) {
      if (!financeInput.analysisYears) invalid(finance.el.querySelector("[name=analysisYears]"), "请填写分析年限");
      if (financeInput.discountRatePct == null || financeInput.discountRatePct <= -100) {
        invalid(finance.el.querySelector("[name=discountRatePct]"), "请填写高于 −100% 的折现率");
      }
      input.finance = financeInput;
    }
    if (basis.value.trim()) input.basis = basis.value.trim();
    return input;
  };
}

function results(parent, result) {
  parent.replaceChildren();
  const rows = result.scenarios;
  function compare(host, caption, columns, engineering = false) {
    const body = table(host, ["方案", ...(engineering ? ["工程条件"] : []), ...columns.map(c => c[1])], caption);
    for (const scenario of rows) {
      const row = body.insertRow();
      const heading = node("th", "", scenario.name);
      heading.scope = "row";
      row.append(heading);
      if (engineering) {
        row.insertCell().append(node("span", "hs-badge hs-" + scenario.feasibility, statusLabels[scenario.feasibility]));
      }
      for (const [key,, precision] of columns) {
        const cell = row.insertCell();
        const v = scenario[key];
        cell.textContent = precision && Number.isFinite(v) ? v.toFixed(precision) : fmt(v);
        if (v < 0) cell.className = "hs-negative";
      }
    }
  }
  function section(label, open = false) {
    const box = node("details", "hs-details");
    box.open = open;
    box.append(node("summary", "", label));
    parent.append(box);
    return box;
  }
  const bar = node("div", "hs-bar");
  bar.append(node("h3", "", "税前增量试算"), node("span", "hs-muted", "供热 " + fmt(result.hours) + " h · 金额单位 元"));
  parent.append(bar);
  if (result.bestByObjective && rows.length > 1) {
    const goals = node("div", "hs-goals");
    for (const [goal, title, field, unit] of [["annualCost", "最低年成本", "annualCost", "元"],
      ["npv", "最高净现值", "npv", "元"], ["carbon", "最低年排放", "carbonTons", "tCO₂"]]) {
      const best = rows.filter(row => result.bestByObjective[goal].includes(row.id));
      const card = node("div");
      card.append(node("span", "hs-muted", title));
      if (best.length) {
        card.append(node("strong", "", fmt(best[0][field]) + " " + unit));
        if (best.length === 1) card.append(node("span", "", best[0].name));
        else {
          const list = node("details");
          list.append(node("summary", "", best.length + " 个并列方案"), node("p", "", best.map(row => row.name).join("、")));
          card.append(list);
        }
      } else card.append(node("span", "", "可比方案不足"));
      goals.append(card);
    }
    parent.append(goals);
  }
  compare(parent, "热源比选", [["annualEnergyCost", "年能源费"], ["grossAnnualSaving", "年能源费差额"], ["investment", "初投资"], ["annualSaving", "年净节省"],
    ["npv", "净现值"], ["paybackYears", "静态回收期 (年)"], ["carbonSavingTons", "年减排 (tCO₂)"]], true);
  parent.append(node("p", "hs-muted", "各目标均含现状，只比较工程可行且指标可算的方案。年净节省为能源费差额减去新增运维费，供热收费收入另核。"));
  const review = rows.filter(s => s.issues?.length || s.missing?.length);
  if (review.length) {
    const box = section("待核项与限制", true);
    const groups = new Map();
    for (const scenario of review) {
      const reason = [...scenario.issues, ...(scenario.missing.length ? ["待补 " + scenario.missing.join("、")] : [])].join(" ");
      if (!groups.has(reason)) groups.set(reason, []);
      groups.get(reason).push(scenario.name);
    }
    for (const [reason, names] of groups) {
      const line = node("p");
      line.append(node("strong", "", names.join("、") + "　"), reason);
      box.append(line);
    }
  }
  const finance = section("成本与盈亏平衡");
  compare(finance, "费用明细", [["annualEnergyCost", "年能源费"], ["annualOperatingCost", "新增年运维费"],
    ["annualCost", "年度成本"], ["annualSaving", "年净节省"]]);
  compare(finance, "盈亏平衡点", [["breakEvenElectricityPricePerKwh", "临界电价 (元/kWh)", 4],
    ["breakEvenGasPricePerM3", "临界气价 (元/m³)", 4], ["breakEvenInvestment", "临界投资 (元)"]]);
  if (rows.some(s => s.kind === "hybrid")) {
    compare(finance, "热泵能效", [["effectiveHeatPumpCop", "热泵本体季均 COP", 3], ["breakEvenHeatPumpCop", "临界 COP", 3]]);
  }
  finance.append(node("p", "hs-muted", "供热分配不变时，临界电价、气价和 COP 按年净节省为零计算，临界投资按净现值为零计算。"));
  const heat = section("供热量、用能与容量");
  compare(heat, "年度供热量", [["heatGj", "总热量 (GJ)"], ["purchasedHeatGj", "外购 (GJ)"],
    ["boilerHeatGj", "锅炉 (GJ)"], ["heatPumpHeatGj", "热泵 (GJ)"]]);
  compare(heat, "能源消耗", [["gasM3", "燃气 (m³)"], ["electricityKwh", "用电 (kWh)"],
    ["heatPumpKwh", "热泵用电 (kWh)"], ["carbonTons", "排放 (tCO₂)"]]);
  compare(heat, "峰值需求", [["boilerHours", "锅炉运行 (h)"], ["requiredElectricalKw", "所需电力 (kW)"],
    ["requiredBoilerKw", "所需锅炉容量 (kW)"]]);
  const sources = section("测算依据");
  for (const text of [result.basis, ...result.assumptions]) if (text) sources.append(node("p", "", text));
}

export function createHeatSourcePanel(options, initialRecord) {
  const panel = node("section", "energy-database-panel energy-heat-source");
  panel.setAttribute("aria-label", "热源比选");
  const header = node("header", "energy-database-panel-header");
  const main = node("div", "energy-database-scroll");
  const title = node("div", "hs-heading");
  const toggle = check("启用热源比选", false, true);
  const identity = node("span", "hs-identity hs-muted");
  title.append(node("h2", "", "热源比选"), identity);
  const retry = button("重新加载", () => load());
  const apply = button("保存并比选", save, "energy-primary");
  const status = node("span", "hs-muted");
  status.setAttribute("role", "status");
  const controls = node("div", "energy-database-actions");
  controls.append(status, retry, apply, toggle.wrap);
  header.append(title, controls);
  const error = node("p", "energy-database-error hs-error");
  error.setAttribute("role", "alert");
  const off = node("p", "hs-off");
  const tabs = node("div", "hs-tabs");
  const edit = button("测算条件", () => select(false));
  const output = button("比选结果", () => select(true));
  tabs.append(edit, output);
  const form = node("div", "hs-form");
  const comparison = node("div", "hs-results");
  main.append(off, form, comparison);
  panel.append(header, error, tabs, main);
  let record = initialRecord, state, read, job, selected = false, dirty = false, reload = false;
  function sync() {
    const enabled = Boolean(state?.enabled);
    identity.textContent = record ? options.getTaskTitle?.(record) ?? "" : "";
    toggle.box.disabled = !state || Boolean(job);
    toggle.box.checked = enabled;
    toggle.wrap.lastChild.textContent = enabled ? "已启用" : "启用";
    toggle.box.setAttribute("aria-label", "启用热源比选");
    retry.hidden = !reload || Boolean(job);
    retry.textContent = dirty ? "放弃修改并重载" : "重新加载";
    apply.hidden = !enabled || selected;
    apply.disabled = Boolean(job) || reload;
    form.inert = Boolean(job);
    form.hidden = !enabled || selected;
    comparison.hidden = !enabled || !selected;
    tabs.hidden = !enabled;
    output.disabled = !state?.result || dirty;
    edit.setAttribute("aria-pressed", String(!selected));
    output.setAttribute("aria-pressed", String(selected));
    off.hidden = enabled || !state;
    off.textContent = state?.input ? "已关闭。重新启用后可查看上次保存的方案。" : "启用后，按同一供热需求比较现状、调控与联合供热。";
    error.hidden = !error.textContent;
    status.textContent = job ? job.label : dirty ? "未保存" : state?.savedAt && enabled ? "已保存" : "";
  }
  function select(result) {
    selected = result;
    main.scrollTop = 0;
    sync();
  }
  function change() {
    if (job) return;
    if (!reload) error.textContent = "";
    dirty = true;
    sync();
  }
  form.addEventListener("input", change);
  form.addEventListener("change", change);
  async function execute(body, label) {
    if (!record || job) return;
    const current = { label, abort: new AbortController() };
    job = current;
    error.textContent = "";
    sync();
    try {
      const params = record.workspace ? { workspace: record.workspace } : {};
      const data = await options.request(record, resource, params, body, current.abort.signal);
      if (current !== job) return;
      state = data;
      reload = false;
      if (!body || body.input) {
        dirty = false;
        read = undefined;
        form.replaceChildren();
      }
      if (state.enabled && !read) read = buildEditor(form, state.input, change);
      if (state.result && state.enabled && !dirty) results(comparison, state.result);
      select(Boolean(state.enabled && state.result && !dirty));
    } catch (err) {
      if (current !== job) return;
      reload = !body || err.status === 409;
      error.textContent = err.message || "暂时无法读取热源比选";
    } finally {
      if (current === job) {
        job = undefined;
        sync();
      }
    }
  }
  function save() {
    try {
      const input = read();
      void execute({ revision: state.revision, enabled: true, input }, "正在比选…");
    } catch (err) {
      error.textContent = err.message;
      sync();
    }
  }
  toggle.box.addEventListener("change", () => {
    void execute({ revision: state.revision, enabled: toggle.box.checked }, "正在保存…");
  });
  function load() {
    return execute(undefined, "正在读取…");
  }
  function refresh() {
    if (!dirty) return load();
    sync();
  }
  function close() {
    job?.abort.abort();
    job = undefined;
    sync();
  }
  function show(host, next) {
    if (record !== next) {
      close();
      state = read = undefined;
      record = next;
      dirty = reload = selected = false;
      form.replaceChildren();
      comparison.replaceChildren();
    }
    if (host.firstChild !== panel) host.replaceChildren(panel);
    return refresh();
  }
  sync();
  return { panel, refresh, show, close };
}
