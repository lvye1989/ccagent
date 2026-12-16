function create(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

export function createEnergySurveyCompletionCard(review, { onSubmit, onCancel }) {
  const card = create("article", "", "energy-survey-review-card");
  const reopen = create("button", "查看候选值", "energy-button");
  card.append(create("strong", "调研报告智能补全"), reopen);
  const dialog = create("dialog", "", "energy-modal energy-survey-review-dialog energy-fill-dialog");
  dialog.setAttribute("aria-label", "调研报告智能补全");
  const header = create("header", "", "energy-modal-head");
  const close = create("button", "×", "energy-icon-button");
  close.setAttribute("aria-label", "关闭调研补全预览");
  header.append(create("h2", "调研报告智能补全"), close);
  const form = create("form", "", "energy-modal-body energy-modal-form energy-survey-review-form");
  const { choices, retrieval, notes } = review;
  const mode = retrieval.mode === "hybrid" ? "向量与关键词检索" : "关键词检索";
  const coefficients = choices.some(item => item.name === "通用系数参数库");
  form.append(create("p", coefficients ? "通用系数参数库 · 请选择适用的系数。选中后将固定参考值，保留手填值与自动计算值。" : mode + " · 找到 " + new Set(choices.map(c => c.field)).size + " 个可补字段。仅写入选中的空白项，保留已有值和默认值。"));
  if (notes.length) {
    const details = create("details");
    details.append(create("summary", "原文核对提示（" + notes.length + "）"));
    for (const note of notes) details.append(create("p", note));
    form.append(details);
  }
  const filter = create("input", "", "energy-modal-input energy-single-line-input");
  filter.type = "search";
  filter.placeholder = "搜索字段、来源或表号";
  filter.setAttribute("aria-label", filter.placeholder);
  const toggle = create("button", "选取已核对项", "energy-button");
  toggle.type = "button";
  const bar = create("div", "", "energy-fill-filter");
  bar.append(filter, toggle);
  const list = create("div", "", "energy-fill-list");
  const status = create("p", "", "energy-survey-review-issue");
  status.setAttribute("role", "alert");
  const actions = create("div", "", "energy-modal-actions");
  const cancel = create("button", "取消", "energy-button");
  cancel.type = "button";
  const apply = create("button", "", "energy-button energy-primary");
  apply.type = "submit";
  const entries = choices.map(item => {
    const row = create("div", "", "energy-fill-row");
    const label = create("label");
    const input = create("input");
    input.type = "checkbox";
    input.value = String(item.index);
    const body = create("span");
    const period = item.year && !/^(?:baselineYear|historyYear\d)$/u.test(item.field) ? " · " + item.year + " 年" : "";
    body.append(create("small", item.group + period), create("strong", item.label + "　" + item.value + (item.unit ? " " + item.unit : "")),
      create("small", item.name + " · " + item.locator));
    if (item.conflict || item.warning) body.append(create("small",
      [item.conflict && "有多个候选值，仅选一项", item.warning].filter(Boolean).join(" · "), "energy-survey-review-issue"));
    label.append(input, body);
    const evidence = create("details");
    evidence.append(create("summary", "查看依据"), create("p", item.quote));
    row.append(label, evidence);
    list.append(row);
    input.addEventListener("change", () => {
      if (input.checked) for (const other of entries) {
        if (other.item.field === item.field && other.input !== input) other.input.checked = false;
      }
      sync();
    });
    return { input, row, item };
  });
  function eligible(entry) {
    return !entry.item.warning && !entry.item.conflict && !entry.row.hidden;
  }
  function sync() {
    const selected = entries.filter(e => e.input.checked);
    const invalid = selected.find(({ item }) => item.dependsOn &&
      !selected.some(e => e.item.field === item.dependsOn && Number(e.item.value) === item.year));
    const dependency = invalid && choices.find(item => item.field === invalid.item.dependsOn && Number(item.value) === invalid.item.year);
    setError(invalid ? "请同时勾选「" + (dependency?.label || "对应年度") + " " + invalid.item.year + " 年」，再补填" + invalid.item.label + "。" : "");
    apply.disabled = !selected.length || !!invalid;
    apply.textContent = "确认补填 " + selected.length + " 项";
    toggle.hidden = !entries.some(eligible);
    toggle.textContent = entries.some(e => eligible(e) && !e.input.checked) ? "选取已核对项" : "取消已核对项";
  }
  function setError(text) { status.hidden = !text; status.textContent = text; }
  toggle.addEventListener("click", () => {
    const select = entries.some(e => eligible(e) && !e.input.checked);
    for (const entry of entries) if (eligible(entry)) entry.input.checked = select;
    sync();
  });
  filter.addEventListener("input", () => {
    for (const { row } of entries) row.hidden = !row.textContent.toLowerCase().includes(filter.value.trim().toLowerCase());
    sync();
  });
  actions.append(cancel, apply);
  form.append(bar, list, status, actions);
  dialog.append(header, form);
  document.body.append(dialog);
  function open() { if (!dialog.open) dialog.showModal(); filter.focus(); }
  reopen.addEventListener("click", open);
  close.addEventListener("click", () => dialog.close());
  cancel.addEventListener("click", () => void onCancel());
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (apply.disabled) return;
    apply.disabled = true;
    try { await onSubmit(entries.filter(e => e.input.checked).map(e => e.item.index)); }
    finally { apply.disabled = false; }
  });
  sync();
  return { element: card, open, setError, dispose() { if (dialog.open) dialog.close(); dialog.remove(); card.remove(); } };
}

export function createEnergySurveyReviewCard(review, { onSubmit, onCancel }) {
  const stale = review.status === "stale";
  const fields = review.fields ?? [];
  const conflicts = review.conflicts ?? [];
  const signable = (stale || review.status === "ready") && fields.length > 0 && fields.every(field => !field.issue) && !conflicts.length;
  const card = create("article", "", "energy-survey-review-card");
  const summary = create("strong", "调研数据复核");
  const reopen = create("button", signable ? "查看并签认" : "查看复核数据", "energy-button");
  reopen.type = "button";
  card.append(summary, reopen);

  const dialog = create("dialog", "", "energy-modal energy-survey-review-dialog");
  dialog.setAttribute("aria-label", summary.textContent);
  const header = create("header", "", "energy-modal-head");
  const close = create("button", "×", "energy-icon-button");
  close.type = "button";
  close.setAttribute("aria-label", "关闭调研数据复核");
  header.append(create("h2", summary.textContent), close);
  const form = create("form", "", "energy-modal-body energy-modal-form energy-survey-review-form");
  const note = stale ? "调研数据已更新，请核对当前值并重新签认。"
    : "请核对本任务已保存的调研数据、单位和来源。签认后，智能体继续当前任务。";
  form.append(create("p", note));
  const list = create("dl", "", "energy-survey-review-fields");
  for (const field of fields) {
    const item = create("dd");
    const value = field.value == null || field.value === "" ? "待补齐" : [field.value, field.unit].filter(Boolean).join(" ");
    item.append(create("span", value), create("small", field.source || "来源未记录"));
    if (field.issue === "invalid") item.append(create("span", "需核对", "energy-survey-review-issue"));
    list.append(create("dt", field.label), item);
  }
  form.append(list);
  if (conflicts.length) {
    form.append(create("p", `待处理的资料冲突涉及 ${conflicts.map(item => item.label).join("、")}`, "energy-survey-review-issue"));
  }
  if (review.review) {
    const date = new Date(review.review.reviewedAt);
    const stamp = Number.isNaN(date.getTime()) ? review.review.reviewedAt : date.toLocaleString("zh-CN");
    form.append(create("p", `上次签认 · ${review.review.reviewer} · ${stamp}`));
  }
  const input = create("input", "", "energy-modal-input energy-single-line-input");
  input.type = "text";
  input.name = "energySurveyReviewer";
  input.maxLength = 80;
  input.required = true;
  const label = create("label", "签认人", "energy-parameter");
  label.append(input);
  const status = create("p", "", "energy-survey-review-issue");
  status.setAttribute("role", "alert");
  status.hidden = true;
  const actions = create("div", "", "energy-modal-actions");
  const defer = create("button", "暂不确认", "energy-button");
  defer.type = "button";
  const confirm = create("button", "确认调研数据", "energy-button energy-primary");
  confirm.type = "submit";
  actions.append(defer);
  if (signable) actions.append(confirm);
  if (signable) form.append(label);
  form.append(status, actions);
  dialog.append(header, form);
  document.body.append(dialog);

  let busy = false;
  function sync() {
    input.disabled = defer.disabled = busy;
    confirm.disabled = busy || !input.value.trim();
  }
  function setError(message) {
    status.textContent = message;
    status.hidden = !message;
  }
  async function answer(send) {
    if (busy) return;
    busy = true;
    setError("");
    sync();
    try { await send(); }
    finally { busy = false; sync(); }
  }
  function open() {
    if (!dialog.isConnected) return;
    if (!dialog.open) dialog.showModal();
    (signable ? input : defer).focus();
  }
  reopen.addEventListener("click", open);
  close.addEventListener("click", () => dialog.close());
  input.addEventListener("input", sync);
  defer.addEventListener("click", () => void answer(onCancel));
  form.addEventListener("submit", event => {
    event.preventDefault();
    const signer = input.value.trim();
    if (signable && signer) void answer(() => onSubmit(signer));
  });
  sync();

  return {
    element: card, open, setError,
    dispose() {
      if (dialog.open) dialog.close();
      dialog.remove();
      card.remove();
    },
  };
}
