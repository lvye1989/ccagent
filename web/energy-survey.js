import { renderAuditUtilityReferences } from "./audit-utility-references.js";
const panels = new WeakMap();
const readinessUses = { report: "正式报告", lighting: "照明", solar: "光伏", rainwater: "雨水回用",
  heating: "供暖", transformer: "变压器" };
const readinessStatus = { ready: "资料齐备", provisional: "可初算，待核", blocked: "待补资料" };
const fieldReadiness = { defaulted: "会采用参考默认值", missing: "缺少输入", needs_review: "待核实", conflicted: "资料冲突" };
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, action, className = "energy-button") {
  const node = element("button", className, label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function sectionOf(field) {
  return field.section || field.group || "调研参数";
}

function descriptionOf(field) {
  return field.description || field.guidance || (field.unit
    ? `按项目调研资料填写${field.label}，单位为 ${field.unit}。`
    : `按项目调研资料填写${field.label}，并核对适用范围与依据。`);
}

function updateSource(source, reference) {
  if (source.textContent === reference) return;
  source.textContent = reference;
  source.hidden = !reference;
  if (!reference.startsWith("联网核对 · ")) return;
  const urlStart = reference.lastIndexOf(" · ") + 3;
  const urlText = reference.slice(urlStart);
  const url = URL.parse(urlText);
  if (!url || !["https:", "http:"].includes(url.protocol)) return;
  const link = element("a", "", urlText);
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  source.replaceChildren(reference.slice(0, urlStart), link);
}

function createPanel(callbacks) {
  let { record, fields } = callbacks;
  const panel = element("section", "energy-survey");
  panel.id = "energy-survey";
  panel.setAttribute("aria-label", "调研报告");
  const header = element("header", "energy-survey-header");
  const actions = element("div", "energy-survey-actions");
  const files = element("input");
  files.type = "file";
  files.accept = ".doc,.docx,.pdf,.xlsx,.csv,.txt,.md,.json";
  files.multiple = true;
  files.hidden = true;
  files.setAttribute("aria-label", "选择调研报告");
  files.addEventListener("change", () => {
    const selected = Array.from(files.files ?? []);
    files.value = "";
    if (selected.length) callbacks.onUpload(selected, archiveChoice.checked);
  });
  const upload = button("上传调研报告", () => files.click());
  const searchWeb = button("联网补齐", () => callbacks.onSearch?.());
  const resolve = button("处理资料冲突", () => callbacks.onResolveConflicts?.());
  const close = button("×", () => callbacks.onClose?.(), "energy-icon-button");
  close.setAttribute("aria-label", "关闭调研报告");
  actions.append(upload, searchWeb, resolve, close, files);
  header.append(element("h2", "", "调研报告"), actions);

  const toolbar = element("div", "energy-survey-toolbar");
  const filter = element("input", "energy-survey-filter");
  filter.type = "search";
  filter.placeholder = "查找参数";
  filter.setAttribute("aria-label", "查找调研参数");
  const count = element("span", "energy-survey-count");
  const archiveLabel = element("label", "energy-archive-choice");
  const archiveChoice = element("input");
  archiveChoice.type = "checkbox";
  archiveChoice.addEventListener("change", () => callbacks.onArchiveChange?.(archiveChoice.checked));
  archiveLabel.append(archiveChoice, document.createTextNode("同时导入数据检索"));
  toolbar.append(filter, count, archiveLabel);
  const content = element("div", "energy-survey-content");
  const readiness = element("details", "energy-survey-materials");
  readiness.hidden = true;
  const readinessTitle = element("summary", "", "数据完整性");
  const readinessDetails = element("div", "energy-survey-materials-list");
  readiness.append(readinessTitle, readinessDetails);
  const sourceList = element("details", "energy-survey-materials");
  const sourceTitle = element("summary", "", "已上传资料");
  const sourceRows = element("div", "energy-survey-materials-list");
  sourceList.append(sourceTitle, sourceRows);
  const groups = element("div", "energy-survey-groups");
  const empty = element("p", "energy-survey-empty", "没有找到匹配的参数。");
  empty.hidden = true;
  content.append(sourceList, readiness, groups, empty);

  const footer = element("footer", "energy-survey-footer");
  const status = element("span", "energy-survey-status");
  status.setAttribute("role", "status");
  const footerActions = element("div", "energy-survey-actions");
  const clear = button("清除数据", () => clearDialog.showModal(), "energy-button energy-survey-clear");
  clear.setAttribute("aria-haspopup", "dialog");
  const save = button("保存", () => callbacks.onSave());
  const edit = button("编辑", () => callbacks.onEdit());
  const generate = button("生成报告", () => callbacks.onGenerate?.(), "energy-button energy-primary");
  footerActions.append(clear, save, edit, generate);
  footer.append(status, footerActions);

  const dialog = element("dialog", "energy-survey-help");
  const dialogHeader = element("header", "energy-survey-header");
  const helpTitle = element("h2");
  helpTitle.id = "energy-survey-help-title";
  const helpClose = button("×", () => dialog.close(), "energy-icon-button");
  helpClose.setAttribute("aria-label", "关闭参数说明");
  dialogHeader.append(helpTitle, helpClose);
  const helpDescription = element("p", "energy-survey-help-text");
  const helpSources = element("ul", "energy-survey-help-text");
  function showHelp(field, description, sources = []) {
    helpTitle.textContent = field.label;
    helpDescription.textContent = description;
    helpSources.replaceChildren();
    for (const source of sources) {
      const url = URL.parse(source.url);
      if (!url || !["https:", "http:"].includes(url.protocol)) continue;
      const link = element("a", "", source.label);
      link.href = url.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const item = element("li");
      item.append(link);
      helpSources.append(item);
    }
    helpSources.hidden = !helpSources.childElementCount;
    dialog.showModal();
  }
  dialog.setAttribute("aria-labelledby", helpTitle.id);
  dialog.append(dialogHeader, helpDescription, helpSources);

  const clearDialog = element("dialog", "energy-survey-help");
  const clearHeader = element("header", "energy-survey-header");
  const clearTitle = element("h2", "", "清除数据");
  clearTitle.id = "energy-survey-clear-title";
  clearHeader.append(clearTitle);
  const clearMessage = element("p", "energy-survey-help-text", "清除当前任务已填写和导入的调研参数。方案和测算中的关联结果将重新计算，已上传的资料仍可使用。");
  clearMessage.id = "energy-survey-clear-message";
  clearDialog.setAttribute("aria-labelledby", clearTitle.id);
  clearDialog.setAttribute("aria-describedby", clearMessage.id);
  const clearActions = element("div", "energy-survey-actions energy-survey-confirm-actions");
  const cancelClear = button("取消", () => clearDialog.close());
  cancelClear.setAttribute("autofocus", "");
  const confirmClear = button("确认清除", () => {
    clearDialog.close();
    if (!clear.disabled) void callbacks.onClear();
  }, "energy-button energy-survey-clear");
  clearActions.append(cancelClear, confirmClear);
  clearDialog.append(clearHeader, clearMessage, clearActions);

  panel.append(header, toolbar, content, footer, dialog, clearDialog);
  let sections, rows, matches = "", restoreSections;
  let hiddenDerivedIds = new Set();

  function derivedValue(id) {
    return record.values?.[id]?.trim() ? "" : record.snapshot?.surveyDerivedValues?.[id] ?? "";
  }

  function fieldSource(id) {
    if (derivedValue(id)) return "自动计算 · 依据已录入的调研数据";
    const savedValues = record.snapshot?.state?.values;
    return savedValues && savedValues[id] !== record.values?.[id] ? "" : record.surveySources?.[id] ?? "";
  }

  function updateDefault(id, input, defaultButton, defaultHint) {
    const reference = record.snapshot?.projectDefaults?.[id];
    const overridden = Boolean(record.values?.[id]?.trim());
    const calculated = derivedValue(id);
    defaultButton.hidden = !reference;
    defaultButton.textContent = overridden ? "查看默认值" : "默认值";
    input.placeholder = calculated ? `自动计算 ${calculated}` : reference?.value ?? "待填写";
    defaultHint.hidden = !reference || overridden || !/(?:Coal|Carbon)Factor$/u.test(id);
    defaultHint.textContent = reference?.requiresVerification ? "参考默认值，正式核算前请复核。" : "一般无需修改。";
    if (defaultHint.hidden) input.removeAttribute("aria-describedby");
    else input.setAttribute("aria-describedby", defaultHint.id);
  }

  function refreshCount() {
    const state = record.snapshot?.state;
    const canClear = Boolean(state && (state.surveySavedAt || state.conflicts?.length));
    clear.disabled = !callbacks.onClear || record.busy || !state;
    if (!rows?.size) {
      count.textContent = "";
      clear.disabled ||= !canClear;
      return;
    }
    const ids = [...rows].filter(([id, { input }]) => !hideDerived(id, input)).map(([id]) => id);
    const filled = ids.filter(id => String(record.values?.[id] ?? "").trim()).length;
    const calculated = ids.filter(id => derivedValue(id)).length;
    count.textContent = `已填 ${filled} / ${ids.length} 项${calculated ? ` · 自动计算 ${calculated} 项` : ""}`;
    clear.disabled ||= !filled && !canClear && !ids.some(id => state?.values?.[id]?.trim());
  }

  function hideDerived(id, input) {
    return hiddenDerivedIds.has(id) && !record.values?.[id]?.trim() && document.activeElement !== input;
  }

  function applyFilter() {
    const query = filter.value.normalize("NFKC").trim().toLocaleLowerCase("zh-CN");
    if (query && !matches) restoreSections = new Set([...sections].filter(([, { box }]) => box.open).map(([name]) => name));
    let found = 0;
    for (const [name, section] of sections) {
      const sectionMatches = name.toLocaleLowerCase("zh-CN").includes(query);
      for (const row of section.rows) {
        row.element.hidden = hideDerived(row.id, row.input) || !(sectionMatches || row.searchText.includes(query));
      }
      for (const subgroup of section.subgroups.values()) subgroup.title.hidden = subgroup.rows.every(row => row.element.hidden);
      section.box.hidden = section.rows.every(row => row.element.hidden);
      if (!section.box.hidden) found++;
      if (query) section.box.open = !section.box.hidden;
      else if (restoreSections) section.box.open = restoreSections.has(name);
    }
    if (!query) restoreSections = undefined;
    matches = query;
    empty.hidden = !!found || !rows.size;
  }

  filter.addEventListener("input", applyFilter);

  function build() {
    rows = new Map();
    sections = new Map();
    groups.replaceChildren();
    for (const field of fields) {
      if (field.archiveOnly) continue;
      const name = sectionOf(field);
      let section = sections.get(name);
      if (!section) {
        const box = element("details", "energy-survey-group");
        const list = element("div", "energy-survey-list");
        box.open = sections.size === 0;
        box.append(element("summary", "", name), list);
        groups.append(box);
        section = { box, list, rows: [], subgroups: new Map() };
        sections.set(name, section);
      }
      let subgroup;
      if (field.subgroup) {
        subgroup = section.subgroups.get(field.subgroup);
        if (!subgroup) {
          const title = element("h3", "energy-survey-subgroup", field.subgroup);
          const list = element("div", "energy-survey-list");
          section.list.append(title, list);
          subgroup = { title, list, rows: [] };
          section.subgroups.set(field.subgroup, subgroup);
        }
      }
      const rowElement = element("div", "energy-survey-field");
      const caption = element("div", "energy-survey-field-caption");
      const label = element("label", "", field.label);
      label.htmlFor = `energy-survey-field-${field.id}`;
      const help = button("?", () => showHelp(field, descriptionOf(field)), "energy-survey-info");
      help.setAttribute("aria-label", `查看${field.label}的说明`);
      help.setAttribute("aria-haspopup", "dialog");
      caption.append(label, help);
      const controls = element("div", "energy-survey-field-controls");
      const entry = element("div", "energy-survey-entry");
      const units = field.unit;
      const input = element(units ? "input" : "textarea", "energy-survey-value");
      input.id = label.htmlFor;
      input.name = field.id;
      input.maxLength = 3000;
      input.placeholder = "待填写";
      if (units) {
        input.type = "text";
        input.inputMode = "decimal";
      } else {
        input.rows = 1;
      }
      entry.append(input);
      if (units) entry.append(element("span", "energy-survey-unit", units));
      const defaultButton = button("默认值", () => {
        const reference = record.snapshot?.projectDefaults?.[field.id];
        if (!reference) return;
        showHelp(field, `默认值为 ${reference.value}${units ? " " + units : ""}。${reference.description}`, reference.sources);
      }, "energy-default-label");
      defaultButton.setAttribute("aria-haspopup", "dialog");
      defaultButton.setAttribute("aria-label", `查看${field.label}的默认值依据`);
      entry.append(defaultButton);
      const defaultHint = element("p", "energy-survey-default-hint");
      defaultHint.id = `energy-survey-default-hint-${field.id}`;
      const source = element("p", "energy-survey-source");
      source.hidden = true;
      input.addEventListener("input", () => {
        callbacks.onValue(field.id, input.value);
        updateDefault(field.id, input, defaultButton, defaultHint);
        updateSource(source, fieldSource(field.id));
        refreshCount();
      });
      input.addEventListener("blur", () => {
        if (!hiddenDerivedIds.has(field.id)) return;
        applyFilter();
        refreshCount();
      });
      controls.append(entry, defaultHint, source);
      rowElement.append(caption, controls);
      (subgroup?.list ?? section.list).append(rowElement);
      const row = { id: field.id, element: rowElement, input, defaultButton, defaultHint, source,
        searchText: `${field.label} ${field.id} ${field.unit ?? ""} ${field.subgroup ?? ""}`.normalize("NFKC").toLocaleLowerCase("zh-CN") };
      rows.set(field.id, row);
      section.rows.push(row);
      subgroup?.rows.push(row);
    }
    matches = "";
    applyFilter();
  }

  let displayedSources, displayedSourceError;
  let displayedReadiness;

  function updateReadiness(current) {
    if (current === displayedReadiness) return;
    displayedReadiness = current;
    readiness.hidden = !current;
    readinessDetails.replaceChildren();
    if (!current) return;
    const report = current.outcomes.find(item => item.id === "report");
    readinessTitle.textContent = `数据完整性 · ${readinessStatus[report?.status] ?? "待核"}`;
    const outcomes = current.outcomes.flatMap(({ id, status }) =>
      readinessUses[id] && readinessStatus[status] ? [`${readinessUses[id]} ${readinessStatus[status]}`] : []);
    readinessDetails.append(element("p", "", outcomes.join(" · ")));
    if (!current.fields.length) return;
    const fields = element("dl", "energy-workflow-fields");
    for (const field of current.fields) {
      const label = fieldReadiness[field.status];
      if (!label) continue;
      const uses = field.uses.map(id => readinessUses[id]).filter(Boolean).join("、");
      const detail = element("dd", "", `${label}${uses ? ` · ${uses}` : ""}`);
      if (field.fallback) {
        const { value, observed } = field.fallback;
        const reference = `参考值 ${[value, field.unit].filter(Boolean).join(" ")}`;
        const uncertainty = observed
          ? `历史绝对偏差 P90 为 ${number.format(observed.p90AbsoluteError)} ${observed.unit}（${observed.projectCount} 个同口径项目）`
          : "缺少同口径实测样本，偏差暂无法量化";
        detail.append(element("small", "energy-workflow-source", `${reference} · ${uncertainty}`));
      }
      fields.append(element("dt", "", field.label), detail);
    }
    readinessDetails.append(fields);
  }

  function updateSources(items, error) {
    if (items === displayedSources && error === displayedSourceError) return;
    displayedSources = items;
    displayedSourceError = error;
    sourceTitle.textContent = items?.length ? `已上传资料（${items.length}）` : "已上传资料";
    sourceRows.replaceChildren();
    if (error) sourceRows.append(element("p", "energy-database-error", error));
    else if (!items?.length) sourceRows.append(element("p", "", "当前任务暂无上传资料。"));
    for (const item of items ?? []) {
      const details = element("details");
      const count = item.facts?.length || 0;
      const status = item.status === "failed" ? "处理失败" : item.reportedUtilityReferences?.length
        ? `已保留 ${item.reportedUtilityReferences.length} 项原件用量参考` : `已对齐 ${count} 个字段`;
      details.append(element("summary", "", `${item.name}，${status}`));
      if (item.detail) details.append(element("p", "", item.detail));
      if (count) {
        const facts = element("dl", "energy-workflow-fields");
        for (const fact of item.facts) {
          const value = element("dd", "", [fact.value, fact.unit].filter(Boolean).join(" "));
          if (fact.reference) value.append(element("small", "energy-workflow-source", fact.reference));
          facts.append(element("dt", "", fact.label || fact.field), value);
        }
        details.append(facts);
      }
      for (const note of item.notes ?? []) details.append(element("p", "", note));
      if (item.reportedUtilityReferences?.length) details.append(renderAuditUtilityReferences(item.reportedUtilityReferences));
      sourceRows.append(details);
    }
  }

  function update(options) {
    callbacks = options;
    record = options.record;
    const computed = record.snapshot?.surveyDerivedValues ?? {};
    const nextHiddenDerivedIds = new Set(record.snapshot?.surveyDerivedFieldIds?.filter(id => !computed[id]));
    const visibilityChanged = nextHiddenDerivedIds.size !== hiddenDerivedIds.size ||
      [...nextHiddenDerivedIds].some(id => !hiddenDerivedIds.has(id));
    hiddenDerivedIds = nextHiddenDerivedIds;
    if (!rows || fields !== options.fields) {
      fields = options.fields;
      build();
    } else if (visibilityChanged) applyFilter();
    const busy = !!record.busy;
    const editing = !!record.surveyEditing;
    panel.classList.toggle("is-editing", editing);
    upload.disabled = busy || !record.snapshot;
    archiveChoice.disabled = upload.disabled;
    archiveChoice.checked = !!record.archiveUploads;
    searchWeb.hidden = !callbacks.onSearch;
    resolve.hidden = !callbacks.onResolveConflicts || !record.snapshot?.state?.conflicts?.some(conflict => conflict.resolved === undefined);
    resolve.disabled = busy;
    generate.hidden = !callbacks.onGenerate;
    searchWeb.disabled = busy || !record.snapshot;
    close.hidden = !callbacks.onClose;
    save.disabled = busy || !editing || !record.snapshot;
    edit.disabled = busy || editing || !record.snapshot;
    generate.textContent = callbacks.generateLabel || "生成报告";
    generate.disabled = busy || !record.snapshot;
    status.textContent = record.error || callbacks.progress || record.pending || record.surveyTransferMessage || (editing ? "正在编辑" : record.snapshot?.state?.surveySavedAt ? "已保存" :
      record.snapshot && record.surveyClearedRevision === record.snapshot.state.revision ? "调研数据已清除" : "");
    updateReadiness(callbacks.readiness);
    updateSources(callbacks.sourceItems, callbacks.sourceError);
    for (const [id, { input, defaultButton, defaultHint, source }] of rows) {
      let value = record.values?.[id] ?? "";
      const calculated = derivedValue(id);
      if (calculated) value = editing ? "" : calculated;
      if (input.value !== value) input.value = value;
      updateDefault(id, input, defaultButton, defaultHint);
      input.readOnly = busy || !editing;
      input.tabIndex = input.readOnly ? -1 : 0;
      updateSource(source, fieldSource(id));
    }
    refreshCount();
  }

  return { panel, update };
}

export function renderEnergySurvey(options) {
  let cached = panels.get(options.record);
  if (!cached) {
    cached = createPanel(options);
    panels.set(options.record, cached);
  }
  cached.update(options);
  return cached.panel;
}
