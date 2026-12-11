import { createDataProcessingUI } from "./data-processing.js";

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, action, className = "energy-button") {
  const node = element("button", className, text);
  node.type = "button";
  if (action) node.addEventListener("click", action);
  return node;
}

function textField(label, { value = "", type = "text", required = false, maxLength = 200, placeholder = "" } = {}) {
  const container = element("label", "energy-database-field", label);
  const input = element(type === "textarea" ? "textarea" : "input", "energy-modal-input");
  if (type !== "textarea") input.type = type;
  else input.rows = 3;
  input.value = value;
  input.maxLength = maxLength;
  input.required = required;
  input.placeholder = placeholder;
  container.append(input);
  return { container, input };
}

function submitButton(text) {
  const submit = button(text, null, "energy-button energy-primary");
  submit.type = "submit";
  return submit;
}

function pane(title) {
  const panel = element("section", "energy-database-panel");
  panel.setAttribute("aria-label", title);
  const header = element("header", "energy-database-panel-header");
  const tools = element("div", "energy-database-actions");
  header.append(element("h2", "", title), tools);
  const status = element("p", "energy-database-status");
  status.setAttribute("role", "status");
  status.hidden = true;
  const content = element("div", "energy-database-scroll");
  panel.append(header, status, content);
  const notify = (message = "", isError = false) => {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle("energy-database-error", isError);
  };
  return { panel, tools, content, notify };
}

function table(columns, values) {
  const container = element("div", "energy-table-scroll");
  const table = element("table", "energy-table");
  const headings = table.createTHead().insertRow();
  for (const column of columns) {
    const cell = element("th", "", column);
    cell.scope = "col";
    headings.append(cell);
  }
  const body = table.createTBody();
  for (const valuesRow of values) {
    const row = body.insertRow();
    for (const value of valuesRow) row.insertCell().textContent = value ?? "—";
  }
  container.append(table);
  return container;
}

function loadText(file) {
  if (typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const reader = new window.FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

function createProductPanel(options, record) {
  const { panel, tools, content, notify } = pane("产品库");
  const resource = "database/products";
  const search = element("input", "energy-product-search");
  search.type = "search";
  search.setAttribute("aria-label", "搜索产品");
  search.placeholder = "搜索产品编号、类型、用途或参数";
  const list = element("div", "energy-products");
  const add = button("新增产品", () => editProduct(), "energy-button energy-primary");
  const reload = button("刷新", () => void refresh());
  tools.append(reload, add);
  content.append(search, list);
  let catalog, loading = false, after;

  function render() {
    add.disabled = !catalog || loading;
    reload.disabled = loading;
    const term = search.value.normalize("NFKC").trim().toLowerCase();
    const matches = (catalog?.items ?? []).filter(product => [product.id, product.type, product.usage, product.source,
      ...product.parameters.flatMap(({ label, value }) => [label, value])]
      .some(value => String(value ?? "").normalize("NFKC").toLowerCase().includes(term)));
    list.replaceChildren();
    if (catalog && !matches.length) list.append(element("p", "energy-products-empty", term ? "没有匹配的产品。" : "产品库暂无记录。"));
    for (const product of matches) {
      const card = element("article", "energy-product");
      if (/^\/energy\/[a-z0-9._-]+\.(png|jpe?g|webp)$/i.test(product.image)) {
        const photo = element("img");
        photo.src = product.image;
        photo.alt = product.type;
        photo.loading = "lazy";
        card.append(photo);
      }
      const detail = element("div", "energy-product-detail");
      detail.append(element("h3", "", product.type), element("span", "energy-product-id", product.id));
      if (product.parameters.length) {
        const specs = element("dl", "energy-product-specs");
        for (const item of product.parameters) specs.append(element("dt", "", item.label), element("dd", "", item.value));
        detail.append(specs);
      }
      if (product.usage) detail.append(element("p", "energy-product-usage", product.usage));
      if (product.source) detail.append(element("p", "energy-product-source", product.source));
      const actions = element("div", "energy-database-actions");
      const edit = button("编辑", () => editProduct(product));
      const remove = button("删除", () => removeProduct(product));
      edit.disabled = remove.disabled = loading;
      actions.append(edit, remove);
      if (after) actions.append(button("插入方案", () => void options.onInsert(record, after, product.id), "energy-button energy-primary"));
      detail.append(actions);
      card.append(detail);
      list.append(card);
    }
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    notify("正在读取产品库…");
    render();
    try {
      catalog = await options.request(record, resource);
      notify();
    } catch (error) { notify(error.message, true); }
    finally { loading = false; render(); }
  }

  function mutation(form, submit, issue, getBody) {
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (loading || !options.canInteract(record)) return;
      let body;
      try { body = getBody(); }
      catch (error) { issue.textContent = error.message; return; }
      submit.disabled = loading = true;
      issue.textContent = "";
      try {
        catalog = await options.request(record, resource, {}, body);
        options.closeModal(form);
        notify(body.operation === "delete" ? "产品已删除。" : "产品已保存。");
      } catch (error) {
        issue.textContent = error.code === "ENERGY_PRODUCT_REVISION" ? "产品库已更新。请关闭对话框、刷新后再操作。" : error.message;
      } finally {
        submit.disabled = loading = false;
        render();
      }
    });
  }

  function editProduct(product) {
    const revision = catalog.revision;
    const form = element("form", "energy-database-form");
    const id = textField("产品编号", { value: product?.id, placeholder: "留空由系统分配", maxLength: 64 });
    id.input.pattern = String.raw`[A-Za-z0-9][A-Za-z0-9._\-]{0,63}`;
    id.input.readOnly = Boolean(product);
    const type = textField("产品名称或类型", { value: product?.type, required: true, maxLength: 120 });
    const usage = textField("用途", { value: product?.usage, type: "textarea", maxLength: 1000 });
    const source = textField("来源", { value: product?.source, maxLength: 500 });
    const specs = textField("参数（每行填写 参数名称=参数值）", { type: "textarea",
      value: product?.parameters.map(item => `${item.label}=${item.value}`).join("\n"), maxLength: 5000 });
    const issue = element("p", "energy-database-error");
    issue.setAttribute("role", "status");
    const submit = submitButton("保存产品");
    const actions = element("div", "energy-modal-actions");
    actions.append(button("取消", () => options.closeModal(form)), submit);
    form.append(id.container, type.container, usage.container, source.container, specs.container, issue, actions);
    mutation(form, submit, issue, () => {
      const parameters = specs.input.value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map(line => {
        const equals = line.indexOf("=");
        const label = line.slice(0, equals).trim();
        const value = line.slice(equals + 1).trim();
        if (equals < 1 || !label || !value) throw new Error("请按「参数名称=参数值」逐行填写。");
        return { label, value };
      });
      const name = type.input.value.trim();
      if (!name) throw new Error("请填写产品名称或类型。");
      return { operation: product ? "update" : "create", revision, ...(product && { id: product.id }),
        product: { ...(id.input.value.trim() && { id: id.input.value.trim() }), type: name,
          parameters, usage: usage.input.value.trim(), source: source.input.value.trim(), image: product?.image ?? "" } };
    });
    options.openModal(product ? "编辑产品" : "新增产品", form);
    type.input.focus();
  }

  function removeProduct(product) {
    const revision = catalog.revision;
    const form = element("form", "energy-database-form");
    const issue = element("p", "energy-database-error");
    issue.setAttribute("role", "status");
    const remove = submitButton("确认删除");
    remove.classList.add("energy-task-destructive");
    const actions = element("div", "energy-modal-actions");
    actions.append(button("取消", () => options.closeModal(form)), remove);
    form.append(element("p", "", `删除「${product.type}（${product.id}）」？`), issue, actions);
    mutation(form, remove, issue, () => ({ operation: "delete", id: product.id, revision }));
    options.openModal("删除产品", form);
    actions.firstElementChild.focus();
  }

  search.addEventListener("input", render);
  return { panel, refresh, update(placement) { if (after !== placement) { after = placement; render(); } } };
}

const baselineLabels = {
  incomplete: "管理基线所需数据待补齐",
  ready: "待工程师核定",
  approved: "基线已核定",
  stale: "数据已变更，需重新核定",
};
const kindLabels = { unverified: "待核", actual: "真实", estimate: "估算", demo: "演示" };
const stamp = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });

function downloadProjectData(data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const download = element("a");
  download.href = url;
  download.download = "合同能源项目数据包.json";
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function createBaselinePanel(options, record) {
  const { panel, tools, content, notify } = pane("项目数据包与基线核定");
  const resource = "database/baseline";
  const saveFile = button("下载项目数据包", () => downloadProjectData(result.projectData));
  saveFile.disabled = true;
  const reload = button("刷新", () => void refresh());
  tools.append(saveFile, reload);
  let result, loading = false, signing = false;

  async function refresh() {
    if (loading || signing) return;
    loading = reload.disabled = true;
    notify("正在读取项目数据和核定版本…");
    try {
      result = await options.request(record, resource);
      notify();
      render();
    } catch (error) { notify(error.message, true); }
    finally { loading = reload.disabled = false; }
  }

  function render() {
    saveFile.disabled = !result.projectData;
    const intro = element("div", "energy-database-block");
    intro.append(element("h3", "", baselineLabels[result.status] ?? result.status));
    if (result.issues?.length) {
      const issues = element("ul", "energy-database-errors");
      for (const issue of result.issues) issues.append(element("li", "", typeof issue === "string" ? issue : issue.message));
      intro.append(issues);
    }
    const metrics = result.metrics ?? [];
    if (metrics.length) intro.append(table(["基线指标", "核定数据", "口径与来源"],
      metrics.map(metric => [metric.label, metric.value === undefined || metric.value === null ? metric.required ? "待补齐" : "未提供" : [metric.value, metric.unit].filter(value => value !== undefined).join(" "),
        [metric.method, metric.source].filter(Boolean).join(" / ")])));
    content.replaceChildren(intro);
    if (result.status !== "approved") renderReview(metrics);
    if (result.history?.length) {
      const history = element("details", "energy-database-block");
      history.open = result.status === "approved";
      history.append(element("summary", "", "核定版本记录"),
        table(["版本", "核定人", "统计期间", "计量边界", "核定时间"], result.history.map(item => {
          const date = new Date(item.reviewedAt);
          return [item.version, item.reviewer, `${item.periodStart} 至 ${item.periodEnd}`, item.boundary,
            Number.isNaN(date.valueOf()) ? item.reviewedAt : stamp.format(date)];
        })));
      content.append(history);
    }
    const data = element("details", "energy-database-block");
    const fields = result.projectData?.fields ?? [];
    data.append(element("summary", "", `项目数据包（${fields.length} 个字段）`));
    const filter = element("input", "energy-product-search");
    filter.type = "search";
    filter.placeholder = "筛选字段、来源或填报值";
    filter.setAttribute("aria-label", "筛选项目数据包");
    const rows = element("div");
    function displayFields() {
      const term = filter.value.trim().normalize("NFKC").toLowerCase();
      const matches = fields.filter(field => [field.id, field.label, field.group, field.value, field.source]
        .some(value => String(value ?? "").normalize("NFKC").toLowerCase().includes(term)));
      rows.replaceChildren(matches.length ? table(["调研字段", "值", "单位", "来源", "来源日期", "数据性质"],
        matches.map(field => [field.label, field.value, field.unit, field.source, field.sourceDate, kindLabels[field.kind] ?? field.kind]))
        : element("p", "energy-database-muted", "没有匹配的调研数据。"));
    }
    filter.addEventListener("input", displayFields);
    if (result.projectData?.conflicts?.some(conflict => conflict.resolved === undefined)) {
      data.append(element("p", "energy-database-error", "数据包有待处理的字段冲突。请在调研报告中核对。"));
    }
    data.append(filter, rows);
    displayFields();
    content.append(data);
  }

  function renderReview(metrics) {
    if (result.status === "incomplete") return;
    const available = metrics.filter(metric => metric.value !== undefined && metric.value !== null);
    const form = element("form", "energy-database-form energy-database-block");
    const reviewer = textField("核定人", { required: true, maxLength: 80 });
    const boundary = textField("计量边界", { required: true, value: result.boundary, maxLength: 1500, type: "textarea",
      placeholder: "填写纳入基线的建筑、用能范围及表计" });
    const dates = element("div", "energy-database-form-row");
    const start = textField("统计期起日", { type: "date", value: result.periodStart, required: true });
    const end = textField("统计期止日", { type: "date", value: result.periodEnd, required: true });
    dates.append(start.container, end.container);
    form.append(element("h3", "", "核定基线"), reviewer.container, boundary.container, dates);
    const evidenceFields = available.map(metric => {
      const row = element("fieldset", "energy-database-evidence");
      const source = textField("依据", { value: metric.source, required: true, maxLength: 1000 });
      const date = textField("来源日期", { type: "date", required: true });
      const kind = element("select", "energy-modal-input");
      kind.required = true;
      const label = element("label", "energy-database-field", "数据性质");
      for (const [value, text] of [["", "请选择"], ["actual", "真实"], ["estimate", "估算"], ["demo", "演示"]]) {
        const option = element("option", "", text);
        option.value = value;
        kind.append(option);
      }
      label.append(kind);
      row.append(element("legend", "", metric.label), source.container, date.container, label);
      form.append(row);
      return [metric.id, { source: source.input, date: date.input, kind }];
    });
    const submit = submitButton("确认并锁定基线");
    const actions = element("div", "energy-modal-actions");
    actions.append(submit);
    form.append(element("p", "energy-database-muted", "正式核定需要真实数据及对应来源日期。"), actions);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (loading || signing || !options.canInteract(record)) return;
      const evidence = Object.fromEntries(evidenceFields.map(([id, fields]) => [id, {
        source: fields.source.value.trim(), date: fields.date.value, kind: fields.kind.value,
      }]));
      submit.disabled = reload.disabled = signing = true;
      notify("正在保存核定版本…");
      try {
        result = await options.request(record, resource, {}, {
          revision: result.revision, reviewer: reviewer.input.value.trim(), boundary: boundary.input.value.trim(),
          periodStart: start.input.value, periodEnd: end.input.value, evidence,
        });
        notify("基线已核定。");
        render();
        await options.afterBaseline(record);
      } catch (error) { notify(error.message, true); }
      finally { submit.disabled = reload.disabled = signing = false; }
    });
    content.append(form);
  }

  return { panel, refresh };
}

const rainfallKinds = { bundled: "随平台提供", installed: "已安装", uploaded: "用户上传" };

function createRainfallPanel(options, record) {
  const { panel, tools, content, notify } = pane("降水数据");
  const resource = "database/rainfall";
  const add = button("上传降水数据", upload, "energy-button energy-primary");
  const searchForm = element("form", "energy-database-actions");
  const query = element("input", "energy-product-search");
  query.type = "search";
  query.placeholder = "按城市、地点或别名查找";
  query.setAttribute("aria-label", "查找降水数据");
  const submit = submitButton("查询");
  searchForm.append(query, submit);
  const list = element("div", "energy-database-rain-list");
  const detail = element("div", "energy-database-block");
  detail.hidden = true;
  tools.append(add);
  content.append(searchForm, list, detail);
  const pageSize = 31;
  let requestId = 0, detailId = 0;

  async function refresh() {
    const id = ++requestId;
    submit.disabled = true;
    notify("正在读取降水数据…");
    try {
      const { items } = await options.request(record, resource, query.value.trim() ? { query: query.value.trim() } : {});
      if (id !== requestId) return;
      notify();
      list.replaceChildren();
      if (!items.length) list.append(element("p", "energy-database-muted", "没有匹配的降水资料。"));
      for (const item of items) {
        const row = element("article", "energy-database-rain-item");
        const meta = element("div");
        const metaText = [rainfallKinds[item.kind], item.startDate && `${item.startDate} 至 ${item.endDate}`,
          item.days !== undefined && `${item.days} 条日记录`].filter(Boolean).join(" · ");
        meta.append(element("h3", "", [item.city, item.location].filter(Boolean).join(" / ")),
          element("p", "energy-database-muted", metaText), element("p", "", item.label));
        row.append(meta, button("查看", () => void read(item.id)));
        list.append(row);
      }
    } catch (error) { if (id === requestId) notify(error.message, true); }
    finally { if (id === requestId) submit.disabled = false; }
  }

  async function read(id, year = "", offset = 0) {
    const request = ++detailId;
    detail.hidden = false;
    detail.replaceChildren(element("p", "", "正在读取日降水量…"));
    try {
      const result = await options.request(record, resource, { id, offset, limit: pageSize, ...(year && { year }) });
      if (request !== detailId) return;
      const { item, annual, days, totalDays } = result;
      const header = element("div", "energy-database-actions");
      const filter = element("select", "energy-modal-input");
      filter.setAttribute("aria-label", "筛选降水年份");
      for (const value of ["", ...item.years]) {
        const option = element("option", "", value === "" ? "全部年份" : String(value));
        option.value = String(value);
        filter.append(option);
      }
      filter.value = String(year);
      filter.addEventListener("change", () => void read(id, filter.value));
      header.append(element("h3", "", `${item.location}日降水量`), filter, button("关闭详情", () => { detailId++; detail.hidden = true; }));
      detail.replaceChildren(header);
      const source = element("p", "energy-database-muted", item.label);
      const url = item.sourceUrl && URL.parse(item.sourceUrl);
      if (url && ["http:", "https:"].includes(url.protocol)) {
        const link = element("a", "energy-library-link", "查看来源");
        link.href = url.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        source.append(" ", link);
      }
      detail.append(source);
      if (annual.length) {
        const summaries = element("details");
        summaries.append(element("summary", "", "年度汇总"),
          table(["年份", "日记录", "合计（mm）", "覆盖"], annual.map(row => [row.year, row.days, row.mm, row.complete ? "全年" : "缺日"])));
        detail.append(summaries);
      }
      detail.append(table(["日期", "降水（mm）"], days.map(day => [day.date, day.mm])));
      const controls = element("div", "energy-database-actions");
      const prev = button("上一页", () => void read(id, year, Math.max(0, offset - pageSize)));
      const next = button("下一页", () => void read(id, year, offset + pageSize));
      prev.disabled = offset === 0;
      next.disabled = offset + days.length >= totalDays;
      controls.append(prev, element("span", "energy-database-muted", totalDays ? `${offset + 1}–${offset + days.length} / ${totalDays}` : "无记录"), next);
      detail.append(controls);
    } catch (error) {
      if (request === detailId) detail.replaceChildren(element("p", "energy-database-error", error.message));
    }
  }

  function upload() {
    const form = element("form", "energy-database-form");
    const city = textField("城市", { required: true, maxLength: 100 });
    const location = textField("站点或覆盖地点", { required: true, maxLength: 150 });
    const source = textField("数据来源名称", { required: true, maxLength: 200 });
    const sourceUrl = textField("来源链接", { type: "url", maxLength: 2000 });
    const fileLabel = element("label", "energy-database-field", "日降水 CSV（列名 date,mm，日期 YYYY-MM-DD）");
    const file = element("input", "energy-modal-input");
    file.type = "file";
    file.accept = ".csv,text/csv";
    file.required = true;
    fileLabel.append(file);
    const issue = element("p", "energy-database-error");
    issue.setAttribute("role", "status");
    const save = submitButton("上传");
    const actions = element("div", "energy-modal-actions");
    actions.append(button("取消", () => options.closeModal(form)), save);
    form.append(city.container, location.container, source.container, sourceUrl.container, fileLabel, issue, actions);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const selected = file.files?.[0];
      if (!selected || save.disabled || !options.canInteract(record)) return;
      save.disabled = true;
      issue.textContent = "";
      try {
        const csv = await loadText(selected);
        if (!options.canInteract(record)) return;
        const { item } = await options.request(record, resource, {}, {
          city: city.input.value.trim(), location: location.input.value.trim(), label: source.input.value.trim(),
          ...(sourceUrl.input.value.trim() && { sourceUrl: sourceUrl.input.value.trim() }), csv,
        });
        options.closeModal(form);
        query.value = item.city;
        await refresh();
        void read(item.id);
      } catch (error) { issue.textContent = error.message; }
      finally { save.disabled = false; }
    });
    options.openModal("上传降水数据", form);
    city.input.focus();
  }

  searchForm.addEventListener("submit", event => { event.preventDefault(); void refresh(); });
  return {
    panel, refresh,
    inspect({ locality, datasetId }) {
      query.value = locality ?? "";
      void refresh();
      if (datasetId) void read(datasetId);
    },
  };
}

function createProcessingPanel({ api, getWorkspace }) {
  const panel = element("section", "data-processing-page");
  panel.setAttribute("aria-label", "数据处理");
  const { open, close, workspaceChanged } = createDataProcessingUI({ root: panel, api, getWorkspace });
  return { panel, refresh: open, close, workspaceChanged };
}

export function createEnergyDatabasePanels(options) {
  const builders = { products: createProductPanel, baseline: createBaselinePanel, rainfall: createRainfallPanel };
  const pages = new WeakMap();
  let processing;
  function pageFor(page, record) {
    if (page === "processing") return processing ??= createProcessingPanel(options);
    let panels = pages.get(record);
    if (!panels) { panels = new Map(); pages.set(record, panels); }
    if (!panels.has(page)) panels.set(page, builders[page](options, record));
    return panels.get(page);
  }
  return {
    show(page, host, record, placement) {
      const view = pageFor(page, record);
      view.update?.(placement);
      if (host.firstChild !== view.panel) host.replaceChildren(view.panel);
    },
    refresh: (page, record) => pageFor(page, record).refresh(),
    close(page) { if (page === "processing") processing?.close(); },
    workspaceChanged: (workspace) => processing?.workspaceChanged(workspace),
    inspectRainfall: (record, result) => pageFor("rainfall", record).inspect(result),
  };
}
