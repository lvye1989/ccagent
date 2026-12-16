const resource = "database/weather";

function element(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, action, primary = false) {
  const node = element("button", `energy-button${primary ? " energy-primary" : ""}`, label);
  node.type = "button";
  if (action) node.addEventListener("click", action);
  return node;
}

function dateField(label) {
  const field = element("label", "energy-database-field", label);
  const input = element("input", "energy-modal-input");
  input.type = "date";
  field.append(input);
  return { field, input };
}

function sourceLink(item) {
  let url;
  try { url = new URL(item.sourceUrl); } catch { return null; }
  if (!["http:", "https:"].includes(url.protocol)) return null;
  const link = element("a", "energy-library-link", "查看来源");
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

export function datasetFileActions(options, record, resource, item, { title, canRemove, refresh }) {
  const actions = element("div", "energy-database-actions");
  const params = new URLSearchParams({ workspace: record.workspace, id: item.id });
  if (record.taskId && record.taskId !== "default") params.set("task", record.taskId);
  const save = element("a", "energy-library-link", item.hasOriginal ? "保存原件" : "保存记录");
  save.href = `/api/energy/${resource}/file?${params}`;
  save.download = "";
  actions.append(save);
  if (!canRemove) return actions;

  actions.append(button("删除记录", () => {
    if (!options.canInteract(record)) return;
    const body = element("div", "energy-database-form");
    const issue = element("p", "energy-database-error");
    issue.setAttribute("role", "status");
    const controls = element("div", "energy-modal-actions");
    const cancel = button("取消", () => options.closeModal(body));
    const confirm = button("确认删除", async () => {
      if (!options.canInteract(record) || confirm.disabled) return;
      confirm.disabled = cancel.disabled = true;
      issue.textContent = "";
      try {
        await options.request(record, `${resource}/remove`, { workspace: record.workspace }, { id: item.id });
      } catch (error) {
        issue.textContent = error.message || "删除失败，请重试。";
        confirm.disabled = cancel.disabled = false;
        return;
      }
      options.closeModal(body);
      if (options.canInteract(record)) await refresh();
    }, true);
    controls.append(cancel, confirm);
    body.append(element("p", "", `将永久删除当前工作区保存的「${title}」。该记录也会从检索中移除。`), issue, controls);
    options.openModal("删除数据记录", body);
  }));
  return actions;
}

export function showWeatherDownload(offer, { openModal, closeModal, canConfirm, request, onSuccess }) {
  const body = element("section", "energy-database-form");
  const description = element("p", "",
    `本地缺少「${offer.locality}」在 ${offer.startDate} 至 ${offer.endDate} 的完整气温记录。是否下载日平均及逐小时气温？`);
  const scope = element("p", "energy-database-muted",
    "查询使用项目所在行政区的代表坐标和上述日期，气温由 Open-Meteo 历史气象接口提供，结果保存在「气象数据」。");
  const feedback = element("p", "");
  feedback.setAttribute("role", "status");
  const actions = element("div", "energy-modal-actions");
  const decline = button("暂不下载", () => closeModal(body));
  const shown = () => body.isConnected && body.closest("dialog")?.open;
  const confirm = button("同意并下载", async () => {
    if (!shown() || confirm.disabled || !canConfirm()) return;
    confirm.disabled = decline.disabled = true;
    feedback.classList.remove("energy-database-error");
    feedback.textContent = "正在下载并核对气温记录…";
    try {
      const result = await request({ offerToken: offer.token, decision: "download", startDate: offer.startDate, endDate: offer.endDate });
      if (!shown() || !canConfirm()) return;
      closeModal(body);
      await onSuccess(result);
    } catch (error) {
      if (!shown()) return;
      feedback.classList.add("energy-database-error");
      feedback.textContent = error.message || "气象数据下载失败，请重试。";
      confirm.disabled = decline.disabled = false;
    }
  }, true);
  actions.append(decline, confirm);
  body.append(description, scope, feedback, actions);
  openModal("补充项目气象数据", body);
}

function temperatures(rows) {
  const scroll = element("div", "energy-table-scroll");
  const table = element("table", "energy-table");
  const header = table.createTHead().insertRow();
  for (const label of ["当地时间", "室外气温（℃）"]) {
    const cell = element("th", "", label);
    cell.scope = "col";
    header.append(cell);
  }
  const values = table.createTBody();
  for (const { time, tempC } of rows) {
    const row = values.insertRow();
    row.insertCell().textContent = time;
    row.insertCell().textContent = Number.isFinite(tempC) ? String(tempC) : "—";
  }
  scroll.append(table);
  return scroll;
}

export function createWeatherPanel(options, record) {
  const panel = element("section", "energy-database-panel");
  panel.setAttribute("aria-label", "气象数据");
  const header = element("header", "energy-database-panel-header");
  header.append(element("h2", "", "气象数据"));
  const status = element("p", "energy-database-status");
  status.setAttribute("role", "status");
  status.hidden = true;
  const content = element("div", "energy-database-scroll");
  const project = element("p", "");
  const form = element("form", "energy-database-actions");
  const start = dateField("采暖期开始");
  const end = dateField("采暖期结束");
  const check = button("检查本地数据", null, true);
  check.type = "submit";
  form.append(start.field, end.field, check);
  const availability = element("div", "energy-database-actions");
  const list = element("div", "energy-database-rain-list");
  const detail = element("div", "energy-database-block");
  detail.hidden = true;
  content.append(project, form, availability, list, detail);
  panel.append(header, status, content);

  let active = false;
  let lookupId = 0;
  let detailId = 0;
  let range;
  let pendingOffer;
  let promptedRange;

  function notify(message = "", error = false) {
    status.hidden = !message;
    status.textContent = message;
    status.classList.toggle("energy-database-error", error);
  }

  async function readDay(item, selectedDate, output) {
    const id = ++detailId;
    output.replaceChildren(element("p", "", "正在读取本地气温…"));
    try {
      const result = await options.request(record, resource, { id: item.id, date: selectedDate });
      if (!active || id !== detailId) return;
      const daily = Array.isArray(result.daily) ? result.daily[0] : result.daily;
      const mean = Number.isFinite(daily?.meanTempC) ? `${daily.meanTempC} ℃` : "待核";
      const hours = result.hourly ?? [];
      output.replaceChildren(element("p", "", `${selectedDate} 日平均气温 ${mean}`),
        hours.length ? temperatures(hours) : element("p", "energy-database-muted", "本地没有该日的逐小时气温。"));
    } catch (error) {
      if (active && id === detailId) output.replaceChildren(element("p", "energy-database-error", error.message));
    }
  }

  function closeDetail() {
    detailId++;
    detail.hidden = true;
    detail.replaceChildren();
  }

  function inspect(item, selectedDate) {
    const initial = selectedDate || start.input.value;
    const date = dateField("记录日期");
    date.input.min = item.startDate;
    date.input.max = item.endDate;
    date.input.value = initial >= item.startDate && initial <= item.endDate ? initial : item.startDate;
    date.input.required = true;
    const controls = element("form", "energy-database-actions");
    const show = button("读取记录", null);
    show.type = "submit";
    const output = element("div");
    controls.append(date.field, show, button("关闭详情", closeDetail));
    controls.addEventListener("submit", event => {
      event.preventDefault();
      if (date.input.reportValidity()) void readDay(item, date.input.value, output);
    });
    const heading = element("h3", "", `${item.locality}日平均与逐小时气温`);
    detail.hidden = false;
    detail.replaceChildren(heading, controls, output);
    date.input.focus();
    void readDay(item, date.input.value, output);
  }

  function renderItems(items) {
    if (!items.length) {
      list.replaceChildren(element("p", "energy-database-muted", "本地暂无气象数据。"));
      return;
    }
    list.replaceChildren(...items.map(item => {
      const entry = element("article", "energy-database-rain-item");
      const description = element("div");
      const source = element("p", "", item.label);
      const link = sourceLink(item);
      if (link) source.append(" ", link);
      const metadata = [`${item.startDate} 至 ${item.endDate}`, item.timezone,
        Number.isFinite(item.dailyCount) && `${item.dailyCount} 条日平均`,
        Number.isFinite(item.hourlyCount) && `${item.hourlyCount} 条逐小时`].filter(Boolean).join(" · ");
      description.append(element("h3", "", item.locality), element("p", "energy-database-muted", metadata), source);
      const actions = datasetFileActions(options, record, resource, item, {
        title: `${item.locality}${item.startDate} 至 ${item.endDate} 的气温记录`,
        canRemove: true, refresh: () => refresh(false),
      });
      actions.prepend(button("查看记录", () => inspect(item)));
      entry.append(description, actions);
      return entry;
    }));
  }

  function ask(offer) {
    showWeatherDownload(offer, {
      openModal: options.openModal, closeModal: options.closeModal,
      canConfirm: () => active && pendingOffer === offer && options.canInteract(record),
      request: body => options.request(record, resource, {}, body),
      onSuccess: async result => {
        await refresh(false);
        notify(result.message || "气温记录已保存到本地。");
      },
    });
  }

  function render(result, prompt) {
    project.textContent = result.locality ? `项目所在地　${result.locality}` : "请先在调研报告中填写并保存项目所在地。";
    start.input.value = result.startDate ?? "";
    end.input.value = result.endDate ?? "";
    pendingOffer = result.offer;
    const label = result.coverage ? "本地已有完整气温数据。" : result.offer ? "本地气温记录缺失。" :
      (result.message || "请确认完整的采暖期起止日期。");
    availability.replaceChildren(element("p", result.coverage ? "" : "energy-database-muted", label));
    const offer = pendingOffer;
    if (offer) availability.append(button("补充气象数据", () => ask(offer)));
    renderItems(result.items ?? []);
    if (!offer || !prompt || !options.canInteract(record)) return;
    const fingerprint = JSON.stringify([offer.locality, offer.startDate, offer.endDate]);
    if (fingerprint === promptedRange) return;
    promptedRange = fingerprint;
    ask(offer);
  }

  async function refresh(prompt = true) {
    active = true;
    const id = ++lookupId;
    closeDetail();
    pendingOffer = undefined;
    check.disabled = start.input.disabled = end.input.disabled = true;
    notify("正在检查本地气象数据…");
    try {
      const result = await options.request(record, resource, range ?? {});
      if (!active || id !== lookupId) return;
      notify();
      render(result, prompt);
      return result.items ?? [];
    } catch (error) {
      if (active && id === lookupId) notify(error.message, true);
    } finally {
      if (active && id === lookupId) check.disabled = start.input.disabled = end.input.disabled = false;
    }
  }

  for (const field of [start.input, end.input]) field.addEventListener("input", () => {
    pendingOffer = undefined;
    availability.replaceChildren();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    const startDate = start.input.value, endDate = end.input.value;
    if (Boolean(startDate) !== Boolean(endDate) || startDate && startDate > endDate) {
      notify("请填写有效的采暖期起止日期，结束日期须不早于开始日期。", true);
      return;
    }
    range = startDate ? { startDate, endDate } : undefined;
    promptedRange = undefined;
    void refresh();
  });
  return {
    panel,
    refresh,
    async locate(sourceId, date) {
      const items = await refresh(false);
      const item = items?.find(candidate => candidate.id === sourceId);
      if (item) inspect(item, date);
      else if (items && sourceId) notify("本地气象数据已更新，未找到该记录。", true);
    },
    close() {
      active = false;
      lookupId++;
      closeDetail();
    },
  };
}
