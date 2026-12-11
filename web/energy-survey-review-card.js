function create(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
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
