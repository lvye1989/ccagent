const numberFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const moneyFormat = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function node(tag, className, label) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (label !== undefined) element.textContent = label;
  return element;
}

function text(value, unit = "") {
  const format = /^元(?:\/|$)/u.test(unit) ? moneyFormat : numberFormat;
  return typeof value === "number" && Number.isFinite(value) ? format.format(value) : value == null || value === "" ? "—" : String(value);
}

function button(label, action) {
  const element = node("button", "energy-button", label);
  element.type = "button";
  element.addEventListener("click", action);
  return element;
}

export function createEnergyFinanceUI({ onInput, onBlur, onResolve, onSave }) {
  const panel = node("section", "energy-finance hidden");
  panel.id = "energy-finance";
  panel.setAttribute("aria-label", "投资运营测算");
  const scroll = node("div", "energy-finance-scroll");
  const summary = node("div", "energy-finance-metrics");
  summary.setAttribute("aria-label", "核心指标");
  const conflicts = node("div", "energy-finance-conflicts");
  conflicts.setAttribute("aria-live", "polite");
  const body = node("div", "energy-finance-body");
  const form = node("section", "energy-finance-parameters");
  const formTitle = node("h2", "", "测算参数");
  const groups = node("div", "energy-finance-groups");
  form.append(formTitle, groups);
  const results = node("section", "energy-finance-results");
  const resultHeader = node("div", "energy-finance-result-header");
  const schedules = node("select", "energy-finance-schedule");
  schedules.setAttribute("aria-label", "测算表");
  resultHeader.append(node("h2", "", "测算结果"), schedules);
  const sheet = node("div", "energy-finance-sheet");
  const saveStatus = node("span", "energy-finance-status");
  saveStatus.setAttribute("role", "status");
  const footer = node("footer", "energy-finance-footer");
  const doc = node("a", "energy-button", "下载 Word");
  const pdf = node("a", "energy-button", "下载 PDF");
  const save = button("确认保存", onSave);
  save.classList.add("energy-primary");
  footer.append(saveStatus, doc, pdf, save);
  results.append(resultHeader, sheet);
  body.append(form, results);
  scroll.append(summary, conflicts, body);
  panel.append(scroll, footer);

  const fields = new Map();
  const openGroups = new Set();
  let shape = "", sectionShape = "", current, record, workspace, initializedGroups = false;

  function buildFields(finance) {
    fields.clear();
    groups.replaceChildren();
    for (const [index, group] of finance.groups.entries()) {
      const box = node("details", "energy-finance-group");
      box.open = openGroups.has(group.id) || (!initializedGroups && index < 2);
      if (box.open) openGroups.add(group.id);
      box.addEventListener("toggle", () => { if (box.open) openGroups.add(group.id); else openGroups.delete(group.id); });
      box.append(node("summary", "", group.label));
      const list = node("div", "energy-finance-fields");
      for (const field of group.fields) {
        const label = node("label", "energy-finance-field");
        const description = node("span", "energy-finance-label", field.label);
        const row = node("span", "energy-finance-control");
        const choices = field.choices ?? field.options;
        const input = node(Array.isArray(choices) ? "select" : "input", "energy-finance-input");
        input.name = field.id;
        if (Array.isArray(choices)) {
          const empty = node("option", "", "请选择");
          empty.value = "";
          input.append(empty);
          for (const item of choices) {
            const option = node("option", "", typeof item === "string" ? item : item.label);
            option.value = typeof item === "string" ? item : item.value;
            input.append(option);
          }
        } else {
          input.type = "text";
          input.inputMode = field.inputMode ?? (field.type === "text" ? "text" : "decimal");
          input.maxLength = 1000;
          input.autocomplete = "off";
        }
        input.addEventListener("input", () => onInput(field.id, input.value, input));
        input.addEventListener("blur", () => {
          onBlur(input);
          if (current && record && !input.value && !Object.hasOwn(record.financeValues, field.id)) {
            const latest = current.groups.flatMap(group => group.fields).find(item => item.id === field.id);
            input.value = latest?.proposalValue ?? latest?.value ?? "";
          }
        });
        row.append(input);
        if (field.unit) row.append(node("span", "energy-finance-unit", field.unit));
        label.append(description, row);
        list.append(label);
        fields.set(field.id, { input, label });
      }
      box.append(list);
      groups.append(box);
    }
    initializedGroups = true;
  }

  function renderSchedule() {
    const offset = sheet.scrollLeft;
    sheet.replaceChildren();
    const section = current?.sections.find(item => item.id === schedules.value);
    if (!section) return;
    const table = node("table", "energy-finance-table");
    table.setAttribute("aria-label", section.label);
    const headings = table.createTHead().insertRow();
    for (const label of ["项目", ...section.columns]) {
      const th = node("th", "", label);
      th.scope = "col";
      headings.append(th);
    }
    const tableBody = table.createTBody();
    for (const row of section.rows) {
      const item = tableBody.insertRow();
      const label = node("th", "", row.label);
      label.scope = "row";
      if (row.unit) label.append(node("span", "energy-finance-table-unit", row.unit));
      item.append(label);
      section.columns.forEach((_, index) => {
        const value = row.values[index];
        const cell = item.insertCell();
        const unit = row.unit || (/（元）$/u.test(section.columns[index]) ? "元" : "");
        cell.textContent = text(value, unit);
        if (typeof value === "number" && value < 0) cell.classList.add("energy-finance-negative");
      });
    }
    sheet.append(table);
    sheet.scrollLeft = offset;
  }

  schedules.addEventListener("change", renderSchedule);

  function update(draft) {
    record = draft;
    current = record?.snapshot?.finance;
    if (record?.workspace !== workspace) {
      workspace = record?.workspace;
      shape = sectionShape = "";
      scroll.scrollTop = 0;
    }
    if (!current) {
      fields.clear();
      summary.replaceChildren();
      conflicts.replaceChildren();
      groups.replaceChildren();
      schedules.replaceChildren();
      sheet.replaceChildren();
      shape = sectionShape = "";
      return;
    }
    const nextShape = JSON.stringify(current.groups.map(group => [group.id, group.label, group.fields.map(field => [field.id, field.label, field.unit, field.choices ?? field.options])]));
    if (shape !== nextShape) { shape = nextShape; buildFields(current); }
    for (const group of current.groups) for (const field of group.fields) {
      const { input, label } = fields.get(field.id);
      const override = record.financeValues[field.id];
      const fallback = field.proposalValue ?? field.value ?? "";
      if (document.activeElement !== input) input.value = override ?? field.value ?? "";
      input.placeholder = field.required && !fallback ? "待填" : "";
      input.setAttribute("aria-invalid", String(Boolean(field.conflict || field.error)));
      label.classList.toggle("energy-finance-conflict", Boolean(field.conflict));
      label.classList.toggle("energy-finance-required", Boolean(field.required && !input.value));
      input.title = field.error || (field.conflict ? `方案 ${text(field.proposalValue)}` : "");
    }
    summary.replaceChildren(...current.metrics.map(metric => {
      const card = node("div", "energy-finance-metric");
      const result = node("strong", "", text(metric.value, metric.unit));
      if (metric.value != null && metric.unit) result.append(node("span", "", metric.unit));
      card.append(node("span", "", metric.label), result);
      return card;
    }));
    conflicts.replaceChildren(...current.conflicts.map(conflict => {
      const card = node("div", "energy-finance-conflict-row");
      const content = node("div", "energy-finance-conflict-content");
      content.append(node("strong", "", conflict.label), node("span", "", `方案 ${text(conflict.proposal)}　测算 ${text(conflict.finance)}`));
      const actions = node("div", "energy-finance-conflict-actions");
      if (Object.hasOwn(record.financeValues, conflict.id)) actions.append(button("采用方案值", () => onResolve(conflict, "proposal")));
      const linked = current.groups.flatMap(group => group.fields).find(field => field.id === conflict.id)?.proposalField;
      if (linked) actions.append(button("采用测算值", () => onResolve({ ...conflict, proposalField: linked }, "finance")));
      card.append(content, actions);
      return card;
    }));
    const nextSections = JSON.stringify(current.sections.map(section => [section.id, section.label]));
    if (sectionShape !== nextSections) {
      const selected = schedules.value;
      schedules.replaceChildren(...current.sections.map(section => {
        const option = node("option", "", section.label);
        option.value = section.id;
        return option;
      }));
      schedules.value = current.sections.some(section => section.id === selected) ? selected : (current.sections[0]?.id ?? "");
      sectionShape = nextSections;
    }
    renderSchedule();
  }

  function setStatus(record) {
    const active = Boolean(record?.snapshot?.finance && !record.loading && !record.pending);
    save.disabled = !active;
    for (const { input } of fields.values()) input.disabled = !active;
    for (const option of conflicts.querySelectorAll("button")) option.disabled = !active;
    saveStatus.textContent = record?.error || record?.pending || (record?.dirty ? "待保存" : record?.snapshot?.state.savedAt ? "已保存" : "");
    saveStatus.classList.toggle("energy-error", Boolean(record?.error));
    for (const [format, link] of [["docx", doc], ["pdf", pdf]]) {
      if (active && record.snapshot.state.savedAt && !record.dirty) {
        const query = new URLSearchParams({ format });
        if (record.workspace) query.set("workspace", record.workspace);
        link.href = `/api/energy/finance/export?${query}`;
        link.download = "";
        link.removeAttribute("aria-disabled");
      } else {
        link.removeAttribute("href");
        link.setAttribute("aria-disabled", "true");
      }
    }
  }

  return { panel, update, setStatus };
}
