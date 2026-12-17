const resource = "database/mv";
const maxFileSize = 8 * 1024 * 1024;
const commodities = { electricity: "电力", water: "水", heat: "热力", gas: "燃气", gasoline: "汽油" };
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
const currency = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const quantity = value => Number.isFinite(value) ? number.format(value) : "待核";
const money = value => Number.isFinite(value) ? currency.format(value) : "待核";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, action, primary = false) {
  const node = el("button", `energy-button${primary ? " energy-primary" : ""}`, text);
  node.type = "button";
  if (action) node.addEventListener("click", action);
  return node;
}

function field(label, type = "text", attributes = {}) {
  const container = el("label", "energy-database-field", label);
  const input = el(type === "textarea" || type === "select" ? type : "input", "energy-modal-input");
  if (input.tagName === "INPUT") input.type = type;
  for (const [key, value] of Object.entries(attributes)) input[key] = value;
  container.append(input);
  return { container, input };
}

function choices(label, entries, attrs) {
  const result = field(label, "select", attrs);
  for (const [value, text] of entries) {
    const option = el("option", "", text);
    option.value = value;
    result.input.append(option);
  }
  return result;
}

function fields(...items) {
  const row = el("div", "energy-database-form-row");
  row.append(...items.map(item => item.container ?? item));
  return row;
}

function table(headers, values) {
  const scroll = el("div", "energy-table-scroll");
  const table = el("table", "energy-table");
  const header = table.createTHead().insertRow();
  for (const title of headers) {
    const heading = el("th", "", title);
    heading.scope = "col";
    header.append(heading);
  }
  const body = table.createTBody();
  for (const entries of values) {
    const row = body.insertRow();
    for (const value of entries) row.insertCell().textContent = value ?? "待核";
  }
  scroll.append(table);
  return scroll;
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new window.FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = () => reject(new Error("表计文件无法读取，请重新选择。"));
    reader.readAsDataURL(file);
  });
}

function decimal(field, label, min = 0, max = 1e12) {
  const raw = field.input.value.trim();
  const value = Number(raw);
  if (!raw || !Number.isFinite(value) || value < min || value > max) throw new Error(`请填写有效的${label}。`);
  return value;
}

function evidenceRow(label, amountDefault = "", min = 0) {
  const value = field(`${label}金额（元）`, "number", { min: String(min), step: "any", value: amountDefault });
  const sourceId = field(`${label}来源编号`), sourceDate = field(`${label}来源日期`, "date");
  return { row: fields(value, sourceId, sourceDate), read() {
    if (![value, sourceId, sourceDate].some(item => item.input.value.trim())) return undefined;
    if (!sourceId.input.value.trim() || !sourceDate.input.value) throw new Error(`请填写${label}来源编号和日期。`);
    return { amount: decimal(value, `${label}金额`, min), sourceId: sourceId.input.value.trim(), sourceDate: sourceDate.input.value };
  } };
}

function mediumForm(onRemove) {
  const core = el("fieldset", "energy-database-evidence");
  core.append(el("legend", "", "介质计量与计价"));
  const commodity = choices("能源介质", Object.entries(commodities));
  const meter = field("计量表编号", "text", { placeholder: "多个表计用逗号分隔" });
  const scope = field("计量边界来源编号");
  const correction = field("核定修正量", "number", { step: "any", placeholder: "按介质单位，待核留空" });
  const correctionSource = field("核定修正来源编号");
  const correctionDate = field("核定修正来源日期", "date");
  const mode = choices("计费口径", [["", "待核"], ["metered", "按量计费"], ["approved_amount", "核定金额"], ["excluded", "不计入收益"]]);
  const amount = field("单价或核定金额（元）", "number", { step: "any" });
  const billingSource = field("计价凭证编号"), billingDate = field("计价凭证日期", "date");
  const remove = button("移除此介质", onRemove);
  for (const child of [commodity, meter, scope, correction, correctionSource, correctionDate, mode, amount, billingSource, billingDate, remove]) {
    core.append(child.container ?? child);
  }
  const sync = () => { amount.input.disabled = !["metered", "approved_amount"].includes(mode.input.value); };
  mode.input.addEventListener("change", sync);
  sync();
  return { core, read() {
    const meters = meter.input.value.split(/[,，、\s]+/u).filter(Boolean);
    const meterScopeSourceId = scope.input.value.trim();
    if (!meters.length || !meterScopeSourceId) throw new Error("请填写介质对应的表计编号和计量边界来源编号。");
    const rule = { commodity: commodity.input.value, meters, meterScopeSourceId };
    if (correction.input.value || correctionSource.input.value.trim() || correctionDate.input.value) {
      if (!correctionSource.input.value.trim() || !correctionDate.input.value) throw new Error("基线修正需填写来源编号和日期。");
      rule.adjustment = { direct: { amount: decimal(correction, "核定修正量", -1e12), sourceId: correctionSource.input.value.trim(), sourceDate: correctionDate.input.value } };
    }
    if (mode.input.value) {
      if (!billingSource.input.value.trim() || !billingDate.input.value) throw new Error("计费方式需填写计价凭证编号和日期。");
      rule.billing = { mode: mode.input.value, sourceId: billingSource.input.value.trim(), sourceDate: billingDate.input.value };
      if (mode.input.value === "metered") rule.billing.unitRate = decimal(amount, "计量单价");
      if (mode.input.value === "approved_amount") rule.billing.amount = decimal(amount, "核定金额", -1e12);
    }
    return rule;
  } };
}

function advancedValues(text) {
  if (!text.trim()) return {};
  let result;
  try { result = JSON.parse(text); } catch { throw new Error("高级参数必须为有效的 JSON 对象。"); }
  const keys = ["commodities", "readings", "operatingCost", "actualInvestment", "sharing"];
  if (!result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).some(key => !keys.includes(key))) {
    throw new Error("高级参数只接收 commodities、readings、operatingCost、actualInvestment 和 sharing。");
  }
  return result;
}

function statusText(record) {
  if (record.approval) return "已签认结算";
  const status = record.result?.status ?? record.status;
  return status === "ready" ? "待签认结算" : "资料待核";
}

export function createMvPanel(options, record) {
  const panel = el("section", "energy-database-panel");
  panel.setAttribute("aria-label", "运行核验与结算");
  const heading = el("header", "energy-database-panel-header");
  const tools = el("div", "energy-database-actions");
  const add = button("新建核验", () => edit(), true), reload = button("刷新", () => void refresh());
  tools.append(reload, add);
  const summaryDownload = downloadButton("下载签认结算汇总", undefined, false);
  const projectDownload = downloadButton("下载项目回流数据", undefined, true);
  if (options.downloadOutcomes) tools.append(summaryDownload, projectDownload);
  heading.append(el("h2", "", "运行核验与结算"), tools);
  const notice = el("p", "energy-database-status");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  const content = el("div", "energy-database-scroll");
  const feedback = el("div"), list = el("div", "energy-database-rain-list"), detail = el("div");
  content.append(feedback, list, detail);
  panel.append(heading, notice, content);

  let schemes = [], items = [], feedbackVersions = [], active = null, loading = false, mutating = false, open = false, generation = 0;
  const current = token => open && token === generation && options.canInteract(record);
  const approved = () => schemes.filter(item => item.status === "approved");
  function notify(text = "", error = false) {
    notice.textContent = text;
    notice.hidden = !text;
    notice.classList.toggle("energy-database-error", error);
  }

  function render() {
    projectDownload.hidden = !canManage();
    add.disabled = loading || mutating || !approved().length;
    reload.disabled = loading || mutating;
    feedback.replaceChildren();
    if (feedbackVersions.length) {
      const box = el("section", "energy-database-block");
      box.append(el("h3", "", "已签认结果回流"));
      box.append(table(["核验期间", "审定投资（元）", "实际造价（元）", "差额（元）", "核定节约量", "结算净收益（元）"],
        feedbackVersions.map(version => [
          `${version.periodStart} 至 ${version.periodEnd}`, money(version.plannedInvestment), money(version.actualInvestment?.amount), money(version.investmentVariance),
          (version.measuredPeriodSavings ?? []).map(item => `${commodities[item.commodity] ?? item.commodity} ${quantity(item.quantity)} ${item.unit}`).join("；"),
          money(version.settledNetBenefit),
        ])));
      feedback.append(box);
    }
    list.replaceChildren();
    if (!approved().length && !loading) list.append(el("p", "energy-database-muted", "审定方案后可新建运行期核验。"));
    if (!items.length && !loading) list.append(el("p", "energy-database-muted", "尚无运行核验记录。"));
    for (const row of items) {
      const entry = el("article", "energy-database-rain-item");
      const descriptor = el("div");
      descriptor.append(el("h3", "", `${row.periodStart} 至 ${row.periodEnd}`), el("p", "energy-database-muted", `${statusText(row)} · ${row.id.slice(0, 8)}`));
      const inspect = button("查看核验", () => void view(row.id));
      inspect.disabled = loading || mutating;
      entry.append(descriptor, inspect);
      list.append(entry);
    }
    detail.replaceChildren();
    if (active) renderResult(active);
  }

  const canManage = () => options.canRecordCustomerOutcome?.(record);
  function downloadButton(label, id, detailed) {
    const control = button(label, async () => {
      if (!options.canInteract(record) || detailed && !options.canRecordCustomerOutcome?.(record)) return;
      const token = generation;
      control.disabled = true;
      try { await options.downloadOutcomes(record, id, detailed, new AbortController().signal); }
      catch (error) { if (current(token)) notify(error.message, true); }
      finally { control.disabled = false; }
    });
    return control;
  }

  async function openActuals(selected) {
    const token = generation;
    const permitted = () => current(token) && options.canRecordCustomerOutcome?.(record) && active?.id === selected.id;
    if (!permitted()) return;
    const route = resource + "/actuals";
    let data;
    try { data = await options.request(record, route, { id: selected.id }); }
    catch (error) { if (permitted()) notify(error.message, true); return; }
    if (!permitted()) return;
    const form = el("form", "energy-database-form");
    const { meter, financial } = data.settlements[0];
    const customer = data.decisions[0]?.customer;
    const labels = { netBenefit: "项目实际净收益", cashReceived: "服务方实际回款" };
    form.append(el("p", "", `${meter.result.periodStart} 至 ${meter.result.periodEnd} · 结算净收益 ${money(meter.result.settlement.netBenefit)} 元`),
      el("p", "", customer ? `客户${customer.accepted ? "接受" : "拒绝"}推荐方案 · 最终候选 ${customer.finalCandidateId ?? "未明确"}` : "尚未登记客户答复"),
      table(["财务实绩", "金额（元）", "凭证日期", "凭证编号"], Object.entries(labels).map(([metric, label]) => {
        const row = financial.find(item => item.metric === metric);
        return [label, row ? money(row.amount) : "未登记", row?.sourceDate ?? "—", row?.sourceRef ?? "—"];
      })));
    const missing = Object.entries(labels).filter(([key]) => !financial.some(row => row.metric === key));
    if (missing.length) {
      const metric = choices("登记项目", missing);
      const amount = field("本期最终金额（元）", "number", { step: "any", required: true });
      const date = field("财务凭证日期", "date", { min: meter.result.periodEnd, required: true });
      const source = field("财务凭证编号", "text", { maxLength: 300, required: true });
      const save = button("确认登记真实金额", null, true);
      save.type = "submit";
      const issue = el("p", "energy-database-error");
      issue.setAttribute("role", "alert");
      form.append(el("p", "energy-database-muted", "请按本期最终财务凭证登记，每项仅一次。亏损可填负值，回款须非负。未核实请留待后续登记，禁止使用预测或模拟值。"),
        fields(metric, amount), fields(date, source), issue, save);
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!permitted() || !form.isConnected || save.disabled) return;
        const value = amount.input.valueAsNumber;
        if (!Number.isFinite(value) || !/^-?\d+(?:\.\d{1,2})?$/u.test(amount.input.value) ||
            metric.input.value === "cashReceived" && value < 0 || !date.input.value || !source.input.value.trim()) {
          issue.textContent = "请核对金额、日期和凭证编号。金额最多保留两位小数，回款不能为负。";
          return;
        }
        save.disabled = true;
        try {
          await options.request(record, route, { workspace: record.workspace }, { origin: "actual",
            id: meter.id, fingerprint: meter.recordFingerprint, metric: metric.input.value, amount: value,
            sourceDate: date.input.value, sourceRef: source.input.value.trim() });
          if (permitted() && form.isConnected) {
            options.closeModal(form);
            notify("本期财务实绩已登记。");
            await openActuals(selected);
          }
        } catch (error) { issue.textContent = error.message; save.disabled = false; }
      });
    }
    options.openModal("客户选择与财务实绩", form);
  }

  function renderResult(record) {
    if (options.downloadOutcomes) detail.append(downloadButton("下载核验明细", record.id, false));
    const { result, approval } = record;
    const box = el("section", "energy-database-block");
    box.append(el("h3", "", `${statusText(record)} · ${result.periodStart} 至 ${result.periodEnd}`));
    box.append(el("p", "energy-database-muted", `方案 ${record.schemeId.slice(0, 8)} · 基线第 ${result.baseline.version} 版 · ${result.boundary}`));
    if (result.readingSource) box.append(el("p", "energy-database-muted", `表计文件 ${result.readingSource.name} · ${result.readingSource.sheet} · ${result.readingSource.rows.length} 行`));
    box.append(table(["介质", "单位", "修正基线", "实测用量", "核验节约量", "计价用量", "节费（元）"], result.lines.map(line =>
      [commodities[line.commodity] ?? line.commodity, line.unit, quantity(line.adjustedBaseline), quantity(line.measuredConsumption), quantity(line.savings),
        line.settlementQuantityBasis === "not_applicable" ? "—" : quantity(line.settlementQuantity), money(line.grossBenefit)])));
    const intervals = result.lines.filter(line => line.uncertainty);
    if (intervals.length) {
      box.append(el("h3", "", "节约量不确定度"));
      box.append(table(["介质", "区间", "核验方法", "置信度", "合同结算依据"], intervals.map(({ commodity, unit, uncertainty }) =>
        [commodities[commodity] ?? commodity, `${quantity(uncertainty.lowerBound)} 至 ${quantity(uncertainty.upperBound)} ${unit}`, uncertainty.method,
          uncertainty.confidencePct === undefined ? "—" : `${quantity(uncertainty.confidencePct)}%`, uncertainty.crossingZeroPolicy?.sourceId ?? uncertainty.sourceId])));
    }
    if (result.issues?.length) {
      const issues = el("ul", "energy-database-errors");
      for (const item of result.issues) issues.append(el("li", "", [commodities[item.commodity], item.meterId, item.message, (item.sourceIds ?? []).join("、")].filter(Boolean).join(" · ")));
      box.append(issues);
    }
    const settled = result.settlement;
    box.append(table(["节费（元）", "实际运维（元）", "净收益（元）", "用能方收益（元）", "服务方收益（元）", "未分摊亏损（元）"],
      [[money(settled.grossBenefit), money(settled.operatingCost?.amount), money(settled.netBenefit), money(settled.customerBenefit), money(settled.serviceProviderBenefit), money(settled.retainedDeficit)]]));
    const investment = result.actualInvestment;
    box.append(table(["审定投资（元）", "实际造价（元）", "差额（元）", "造价凭证"], [[money(record.plannedInvestment), money(investment?.amount),
      money(investment && Number.isFinite(record.plannedInvestment) ? investment.amount - record.plannedInvestment : null), investment?.sourceId]]));
    const sources = el("details");
    sources.append(el("summary", "", "核验来源编号"), el("p", "", (result.sourceIds ?? []).join("、") || "暂无来源记录。"));
    box.append(sources);
    if (approval) {
      box.append(el("p", "", `签认人 ${approval.reviewer} · ${approval.reason}`));
      if (canManage()) {
        box.append(button("客户选择与财务实绩", () => void openActuals(record)));
        if (options.downloadOutcomes) box.append(downloadButton("下载本期回流数据", record.id, true));
      }
    }
    else if (result.status === "ready") {
      const sign = button("工程师签认结算", () => confirmApproval(record), true);
      sign.disabled = mutating;
      box.append(sign);
    }
    detail.append(box);
  }

  async function refresh() {
    open = true;
    if (loading || mutating || !options.canInteract(record)) return;
    const token = ++generation;
    loading = true;
    notify("正在读取审定方案和运行核验记录…");
    render();
    try {
      const [portfolio, results, feedback] = await Promise.all([options.request(record, "database/portfolio"), options.request(record, resource),
        options.request(record, `${resource}/feedback`)]);
      if (!current(token)) return;
      schemes = portfolio.items ?? [];
      items = results.items ?? [];
      feedbackVersions = feedback.versions ?? [];
      if (active && !items.some(row => row.id === active.id && row.revision === active.revision)) active = null;
      notify();
    } catch (error) { if (current(token)) notify(error.message, true); }
    finally { if (open && token === generation) { loading = false; render(); } }
  }

  async function view(id) {
    if (loading || mutating || !options.canInteract(record)) return;
    const token = ++generation;
    loading = true;
    render();
    try {
      const result = await options.request(record, resource, { id });
      if (current(token)) { active = result.record ?? result; notify(); }
    } catch (error) { if (current(token)) notify(error.message, true); }
    finally { if (open && token === generation) { loading = false; render(); } }
  }

  function edit() {
    if (!approved().length || !options.canInteract(record)) return;
    const form = el("form", "energy-database-form");
    const scheme = choices("已审定方案", approved().map(item => [item.id, `${item.projectName ?? "合同能源项目"} · 基线 ${item.baselineVersion} · ${item.id.slice(0, 8)}`]));
    const start = field("结算开始日期", "date", { required: true }), end = field("结算结束日期", "date", { required: true });
    const file = field("运行期表计文件（CSV 或 Excel）", "file", { accept: ".csv,.xls,.xlsx" });
    const sheet = field("Excel 抄表工作表"), header = field("表头行", "number", { value: "1", min: "1", max: "500", step: "1" });
    const meterHelp = el("p", "energy-database-muted", "表头填写介质、表计编号、开始日期、结束日期、单位、来源编号、区间用量，或以期初读数和期末读数代替区间用量。文件上限 8 MB。");
    const meters = el("div", "energy-database-form"), media = [];
    const addMedia = () => {
      if (media.length >= 5) return;
      const item = mediumForm(() => { media.splice(media.indexOf(item), 1); item.core.remove(); });
      media.push(item);
      meters.append(item.core);
    };
    addMedia();
    const operating = evidenceRow("实际运维"), investment = evidenceRow("实际造价");
    const share = field("服务方固定分成（%）", "number", { min: "0", max: "100", step: "any" });
    const shareSource = field("分成合同来源编号"), shareDate = field("分成合同来源日期", "date");
    const advanced = el("details", "energy-database-block");
    const json = field("高级核验参数 JSON", "textarea", { rows: 8, placeholder: '{"commodities": [], "sharing": {}, "readings": []}' });
    advanced.append(el("summary", "", "登记分期基线、变量修正、不确定度、阶梯分成或结构化表计行"),
      el("p", "energy-database-muted", "可用 commodities、readings、operatingCost、actualInvestment、sharing 覆盖对应表单项。使用 readings 时请移除上传文件。"), json.container);
    const issue = el("p", "energy-database-error");
    issue.setAttribute("role", "alert");
    const submit = button("测算并保存核验草稿", null, true);
    submit.type = "submit";
    const actions = el("div", "energy-modal-actions");
    actions.append(button("取消", () => options.closeModal(form)), submit);
    form.append(scheme.container, fields(start, end), file.container, meterHelp, fields(sheet, header), meters,
      button("添加能源介质", addMedia), operating.row, investment.row, fields(share, shareSource, shareDate), advanced, issue, actions);

    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (mutating || !options.canInteract(record)) return;
      const token = generation;
      let saved = false;
      issue.textContent = "";
      try {
        const selected = approved().find(item => item.id === scheme.input.value);
        if (!selected || !start.input.value || !end.input.value || start.input.value > end.input.value) throw new Error("请选择审定方案和有效结算期间。");
        const override = advancedValues(json.input.value);
        const upload = file.input.files[0];
        if (!upload && !Array.isArray(override.readings)) throw new Error("请上传表计文件或填写结构化表计行。");
        if (upload && Object.hasOwn(override, "readings")) throw new Error("表计文件和结构化读数只能提交一种。");
        if (upload && (!/\.(?:csv|xls|xlsx)$/iu.test(upload.name) || !upload.size || upload.size > maxFileSize)) {
          throw new Error("请选择 8 MB 以内的有效 CSV、XLS 或 XLSX 表计文件。");
        }
        const settlement = { periodStart: start.input.value, periodEnd: end.input.value,
          commodities: Object.hasOwn(override, "commodities") ? override.commodities : media.map(item => item.read()), ...override };
        if (!Object.hasOwn(override, "operatingCost")) settlement.operatingCost = operating.read();
        if (!Object.hasOwn(override, "actualInvestment")) settlement.actualInvestment = investment.read();
        if (!Object.hasOwn(override, "sharing") && [share, shareSource, shareDate].some(item => item.input.value.trim())) {
          if (!shareSource.input.value.trim() || !shareDate.input.value) throw new Error("请填写固定分成的合同编号和日期。");
          settlement.sharing = { mode: "proportional", serviceProviderPct: decimal(share, "分成比例", 0, 100),
            sourceId: shareSource.input.value.trim(), sourceDate: shareDate.input.value };
        }
        const headerRow = upload ? decimal(header, "表头行", 1, 500) : undefined;
        if (upload && !Number.isInteger(headerRow)) throw new Error("表头行须为正整数。");
        submit.disabled = mutating = true;
        const meterFile = upload ? { name: upload.name, data: await readFile(upload), ...(sheet.input.value.trim() && { sheet: sheet.input.value.trim() }), headerRow } : undefined;
        if (!current(token)) return;
        const result = await options.request(record, resource, {}, { schemeId: selected.id, schemeFingerprint: selected.fingerprint,
          settlement, ...(meterFile && { meterFile }) });
        if (current(token)) { active = result.record ?? result; options.closeModal(form); saved = true; }
      } catch (error) { if (current(token)) issue.textContent = error.message; }
      finally { if (open && token === generation) { mutating = submit.disabled = false; render(); } }
      if (current(token) && saved) await refresh();
    });
    options.openModal("新建运行核验", form);
    scheme.input.focus();
  }

  function confirmApproval(selected) {
    if (!options.canInteract(record)) return;
    const form = el("form", "energy-database-form");
    const reason = field("签认依据和意见", "textarea", { rows: 3, required: true, maxLength: 800 });
    const issue = el("p", "energy-database-error");
    issue.setAttribute("role", "alert");
    const sign = button("确认签认", null, true);
    sign.type = "submit";
    const actions = el("div", "energy-modal-actions");
    actions.append(button("取消", () => options.closeModal(form)), sign);
    form.append(el("p", "", "签认前请核实原始表计与凭证。仅限已结束期间的真实数据，禁止签认模拟结果。"),
      el("p", "", `${selected.result.periodStart} 至 ${selected.result.periodEnd} · 运行核验第 ${selected.revision} 版`), reason.container, issue, actions);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (mutating || !options.canInteract(record) || !reason.input.value.trim()) return;
      const token = generation;
      let signed = false;
      sign.disabled = mutating = true;
      issue.textContent = "";
      try {
        const result = await options.request(record, `${resource}/approve`, {}, { id: selected.id, revision: selected.revision,
          fingerprint: selected.recordFingerprint, origin: "actual", reason: reason.input.value.trim() });
        if (current(token)) { active = result.record ?? result; options.closeModal(form); signed = true; }
      } catch (error) { if (current(token)) issue.textContent = error.message; }
      finally { if (open && token === generation) { mutating = sign.disabled = false; render(); } }
      if (current(token) && signed) await refresh();
    });
    options.openModal("确认运行结算", form);
    reason.input.focus();
  }

  render();
  return { panel, refresh, close() { open = loading = mutating = false; generation++; } };
}
