import { AUDIT_PDF_BYTES, AUDIT_PDF_MB } from "./audit-upload.js";

const resource = "database/portfolio/study";
const amount = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });
const format = (n, unit = "", digits = amount) => Number.isFinite(n) ? digits.format(n) + unit : "—";
const signed = n => !Number.isFinite(n) ? "—" : Math.abs(n) < .005 ? "0.00" : (n > 0 ? "+" : "") + format(n);
const periods = i => i ? "第 " + i + " 年" : "建设期";
const kinds = { audit: "审计", actual: "记录", estimate: "估算", design: "设计", assumption: "假设" };
const contractLabels = { entrusted: "能源费用托管", shared: "节能效益分享" };
const units = { npv: " 元", equity_npv: " 元", project_irr: "%", equity_irr: "%", fast_payback: " 年",
  discounted_payback: " 年", economy: " 元", carbon: " tCO₂/年", balanced: " 分" };

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function button(label, action, primary = false) {
  const el = node("button", label, "energy-button" + (primary ? " energy-primary" : ""));
  el.type = "button";
  el.addEventListener("click", action);
  return el;
}

function table(headings, rows, className = "") {
  const wrap = node("div", null, "energy-table-scroll");
  const grid = node("table", null, "study-table " + className);
  const header = grid.createTHead().insertRow();
  for (const heading of headings) {
    const th = node("th", heading);
    th.scope = "col";
    header.append(th);
  }
  const body = grid.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().append(value ?? "—");
  }
  wrap.append(grid);
  return wrap;
}

function details(title, build) {
  const box = node("details", null, "study-details");
  box.append(node("summary", title));
  function expand() {
    if (!box.open) return;
    box.removeEventListener("toggle", expand);
    box.append(build());
  }
  box.addEventListener("toggle", expand);
  return box;
}

// A large JSON project can have thousands of rejected combinations. Render only one page when opened.
function pages(values, display) {
  const size = 20;
  if (values.length <= size) return display(values);
  const wrap = node("div"), page = node("div");
  const nav = node("div", null, "study-pagination");
  const position = node("span");
  position.setAttribute("aria-live", "polite");
  let start = 0;
  const previous = button("上一页", () => show(start - size));
  const next = button("下一页", () => show(start + size));
  nav.append(previous, position, next);
  wrap.append(nav, page);
  function show(offset) {
    start = offset;
    const end = Math.min(start + size, values.length);
    position.textContent = (start + 1) + "–" + end + " / " + values.length;
    previous.disabled = !start;
    next.disabled = end >= values.length;
    page.replaceChildren(display(values.slice(start, end)));
  }
  show(0);
  return wrap;
}

function list(lines) {
  const ul = node("ul");
  for (const line of lines) ul.append(node("li", line));
  return ul;
}

function stats(entries) {
  const grid = node("dl", null, "study-stats");
  for (const [label, value] of entries) {
    const item = node("div");
    item.append(node("dt", label), node("dd", value));
    grid.append(item);
  }
  return grid;
}

function numericField(title, value) {
  const label = node("label", title, "energy-database-field");
  const field = node("input", null, "energy-modal-input");
  field.type = "number";
  field.step = "any";
  field.min = "0";
  field.max = "1000000000000";
  field.required = true;
  field.value = String(value);
  label.append(field);
  return { label, field };
}

function readFile(file, signal) {
  if (!/\.(pdf|xlsx|json)$/iu.test(file.name)) throw new Error("请选择审计 PDF、.xlsx 工作簿或 .json 项目情景文件。");
  const limit = /\.pdf$/iu.test(file.name) ? AUDIT_PDF_MB : 6;
  if (!file.size || file.size > limit * 1024 * 1024) throw new Error("请选择非空且不超过 " + limit + " MB 的文件。");
  return new Promise((resolve, reject) => {
    const reader = new document.defaultView.FileReader();
    const abort = () => reader.abort();
    signal.addEventListener("abort", abort, { once: true });
    reader.onloadend = () => signal.removeEventListener("abort", abort);
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onabort = () => reject(signal.reason);
    reader.onerror = () => reject(new Error("文件读取失败，请重新选择。"));
    reader.readAsDataURL(file);
  });
}

function showReconciliation(run) {
  const check = run.reconciliation;
  const f = run.candidates.find(c => c.id === check?.id)?.financialReview;
  if (!check || !f) return node("p", "全部措施未同时进入可比组合，无法与原表逐年勾稽。", "study-muted");
  const matched = [check.projectDeltas, check.equityDeltas].every(values => values.every(n => Math.abs(n) < .005));
  return details("全部措施与原表勾稽 · " + check.id + (matched ? " · 逐年一致" : " · 存在差异"), () => {
    const rows = check.projectFlows.map((n, i) => [periods(i), format(n), format(f.projectFlows[i]), signed(check.projectDeltas[i]),
      format(check.equityFlows[i]), format(f.equityFlows[i]), signed(check.equityDeltas[i])]);
    const wrap = node("div");
    wrap.append(stats([["原表全投资 IRR", format(check.projectIrr, "%")], ["复算全投资 IRR", format(f.projectIrr, "%")],
      ["原表资本金 IRR", format(check.equityIrr, "%")], ["复算资本金 IRR", format(f.equityIrr, "%")]]),
      node("p", "金额单位为元，差额按复算值减原表值计算。", "study-muted"),
      table(["年度", "原表全投资", "复算全投资", "差额", "原表资本金", "复算资本金", "差额"], rows, "study-numeric"));
    return wrap;
  });
}

function showCandidate(candidate, goal, run) {
  const { metrics, financialReview: f } = candidate;
  const weights = run.weights ?? {};
  const selection = node("section", null, "study-selection");
  selection.append(node("h3", candidate.id + " · " + goal.label),
    stats([["总投资", format(f.totalInvestment, " 元")], ["全投资 NPV", format(f.projectNpv, " 元")],
      ["全投资 IRR", format(f.projectIrr, "%")], ["资本金 IRR", format(f.equityIrr, "%")],
      ["静态回收期", format(f.staticPayback, " 年")], ["年减碳", format(metrics.annualCarbonReductionTons, " tCO₂")]]));
  if (f.projectNpv < 0) selection.append(node("p", "本组合的净现值为负，实施前请复核报价及改造必要性。"));
  if (goal.comparable < goal.eligible) selection.append(node("p", "本目标可比较 " + goal.comparable + " 组，已排除缺少有效指标的组合。", "study-muted"));
  if (goal.ties?.length > 1) selection.append(node("p", goal.ties.length + " 组同值，依次按全投资 NPV、总投资和编号排序。"));
  if (goal.code === "balanced") {
    const labels = { npv: "净现值", payback: "回收期", investment: "投资", carbon: "减碳", risk: "风险" };
    selection.append(node("p", "评分权重 · " + Object.entries(weights).map(([k,v]) => labels[k] + " " + v).join(" / ")));
  }
  selection.append(details(run.audit ? "逐年税前现金流 · 元" : "逐年税后现金流 · 元", () => table(["年度", "全投资", "资本金"],
    f.projectFlows.map((n,i) => [periods(i), format(n), format(f.equityFlows[i])]), "study-numeric")));
  const fees = run.fees?.filter(item => item.id === candidate.id);
  if (fees?.length) selection.append(details("托管年费敏感性 · 税前", () => {
    const wrap = node("div");
    wrap.append(node("p", "按水电、人工及维修历史年均费用 " + format(run.audit.ledger.historicalFee, " 元") +
      " 收费，假设原运维支出不变。保本年费按净现值为零反算。"),
      table(["期限", "年支出（元）", "保本年费（元）", "NPV（元）"],
        fees.map(r => [r.years + " 年", format(r.expense), format(r.fee), format(r.npv)])));
    return wrap;
  }));
  return selection;
}

export function createStudyPanel(options, record) {
  const panel = node("section", null, "energy-database-panel energy-study");
  panel.setAttribute("aria-label", "多目标方案比选");
  const header = node("header", null, "energy-database-panel-header");
  const tools = node("div", null, "energy-database-actions");
  const status = node("p", null, "energy-database-status");
  const progress = node("div", null, "study-progress");
  const meter = node("progress"), elapsed = node("span");
  progress.hidden = true;
  meter.setAttribute("aria-label", "正在处理");
  progress.append(meter, elapsed);
  const content = node("div", null, "energy-database-scroll");
  const picker = node("input");
  picker.type = "file";
  picker.accept = ".pdf,.xlsx,.json";
  picker.hidden = true;
  status.setAttribute("role", "status");
  status.hidden = true;
  const choose = button("导入资料", () => picker.click());
  const local = button("读取工作区测算表", () => inspect(null, true));
  local.title = "合同能源资料 / 测算.xlsx";
  const reports = button("工作区审计报告", () => browseReports());
  const reportsList = node("div", null, "study-reports");
  reportsList.hidden = true;
  const cancel = button("取消", () => stop("已取消"));
  const bundle = button("下载综合包", () => download("all"));
  const compose = button("生成综合模板报告", composeCurrent, true);
  let savedWord, retryAction;
  const resume = button("下载已生成 Word", () => {
    if (savedWord?.fingerprint !== run?.fingerprint || changed || !savedWord) return;
    const {id} = savedWord;
    void execute("正在读取已生成报告…",async signal=>{
      await options.downloadComposedStudy(record,id,signal);
      return ()=>notify("已下载本版报告。");
    });
  });
  const retry = button("重试上一步",()=>retryAction?.());
  resume.hidden = retry.hidden = true;
  function composeCurrent() {
    if (!run?.audit || selected !== "balanced" || changed) return;
    const fingerprint = run.fingerprint;
    void execute("合同能源报告编排工具正在生成 Word…", async signal => {
      const result = await options.request(record, resource + "/compose", {}, { fingerprint }, signal);
      if (!result.id || result.fingerprint !== fingerprint) throw new Error("结果版本已变更，请刷新后再生成。");
      signal.throwIfAborted();
      savedWord = {fingerprint,id:result.id};
      await options.downloadComposedStudy(record, result.id, signal);
      return () => {
        notify("已按编辑方案模板生成综合推荐报告，可在数据检索中查看 Word。");
      };
    },true,composeCurrent);
  }
  compose.title = "按编辑方案模板生成综合评分最高方案的 Word";
  compose.hidden = true;
  tools.append(picker, choose, cancel, retry, bundle, resume, compose);
  header.append(node("h2", "多目标方案比选"), tools);
  panel.append(header, status, progress, reportsList, content);
  let prepared, run, job, selected = "all", selectGoal, compare, single, upload, fields = [], changed = false;

  function notify(message = "", error = false) {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle("energy-database-error", error);
  }
  function controls() {
    const busy = Boolean(job);
    panel.setAttribute("aria-busy", String(busy));
    cancel.hidden = !job?.controller;
    choose.disabled = local.disabled = reports.disabled = busy;
    for (const item of reportsList.querySelectorAll("button")) item.disabled = busy;
    if (upload) upload.disabled = busy;
    for (const field of fields) field.disabled = busy;
    if (compare) compare.disabled = busy;
    if (single) single.disabled = busy || changed;
    bundle.hidden = !run?.candidates.length || changed;
    bundle.disabled = busy;
    compose.hidden = !run?.audit || changed || selected !== "balanced" || !run.objectives.some(g => g.code === "balanced" && g.candidateId);
    compose.disabled = busy;
    resume.hidden = !savedWord || savedWord.fingerprint !== run?.fingerprint || changed;
    resume.disabled = busy;
    retry.hidden = !retryAction || busy;
    for (const radio of content.querySelectorAll('input[name="study-objective"]')) {
      radio.disabled = busy || !run?.objectives.some(g => g.code === radio.value && g.candidateId);
    }
  }
  function finishTask() {
    content.hidden = false;
    clearInterval(job?.timer);
    progress.hidden = true;
    job = undefined;
  }
  function stop(message) {
    job?.controller?.abort();
    finishTask();
    notify(message);
    controls();
  }
  async function execute(message, action, cancellable = true, retryStep) {
    if (job) return;
    const task = { controller: cancellable ? new AbortController() : undefined };
    job = task;
    const presented = options.measureResponse?.(header);
    retryAction = undefined;
    const start = performance.now();
    // Short requests finish before the first tick. Longer requests show elapsed time, not a fabricated percentage.
    task.timer = setInterval(() => {
      progress.hidden = false;
      elapsed.textContent = "已用 " + ((performance.now() - start) / 1000).toFixed(1) + " 秒";
    }, 250);
    notify(message);
    controls();
    try {
      const commit = await action(task.controller?.signal);
      if (job !== task) return;
      notify();
      commit?.();
    } catch (error) {
      if (job === task) {
        const downloaded = retryStep === composeCurrent && savedWord && savedWord.fingerprint === run?.fingerprint;
        if (!downloaded && !task.controller?.signal.aborted && ![400,403,409,413,422].includes(error?.status)) {
          retryAction = () => {
            if (options.getWorkspace && options.getWorkspace() !== record.workspace) return;
            if (retryStep) return retryStep();
            return execute(message,action,cancellable);
          };
        }
        notify(downloaded ? "Word 已生成，下载中断。可直接下载已生成 Word。" : error?.message || "操作失败，请重试。", true);
      }
    } finally {
      if (job === task) { finishTask(); controls(); presented?.(); }
    }
  }
  function request(body, signal) {
    signal.throwIfAborted();
    return options.request(record, resource, {}, body, signal);
  }
  function download(code) {
    if (!run || changed || !code) return;
    const fingerprint = run.fingerprint;
    return execute(code === "all" ? "正在生成各目标报告和测算复核表…" : "正在生成所选报告…", async signal => {
      await options.downloadStudy(record, fingerprint, code, signal, Boolean(run.contractCase));
      return () => notify("已发起下载。");
    });
  }
  async function attachmentFile(path, signal, pdf) {
    if (!path || !(pdf ? /\.pdf$/iu : /\.xlsx$/iu).test(path) || options.getWorkspace() !== record.workspace) {
      throw new Error("请重新选择当前工作区的附件。");
    }
    const query = new URLSearchParams({ workspace: record.workspace, path });
    const response = await fetch("/api/files/content?" + query, { signal, cache: "no-store" });
    if (!response.ok || Number(response.headers.get("content-length")) > (pdf ? AUDIT_PDF_BYTES : 6 * 1024 * 1024)) {
      await response.body?.cancel();
      throw new Error("无法读取附件，请确认文件可用且不超过 " + (pdf ? AUDIT_PDF_MB : 6) + " MB。");
    }
    const bytes = await response.blob();
    signal.throwIfAborted();
    if (options.getWorkspace() !== record.workspace) throw new Error("工作区已变更，请重新选择附件。");
    return new document.defaultView.File([bytes], path.split(/[\\/]/u).pop());
  }
  async function runAudit(file, path, objective = "all", deliver = false) {
    let completed;
    reportsList.hidden = true;
    await execute("正在上传审计报告，提取账单并测算改造方案…", async signal => {
      content.hidden = true;
      if (!file) file = await attachmentFile(path, signal, true);
      signal.throwIfAborted();
      const data = await readFile(file, signal);
      if (options.getWorkspace() !== record.workspace) throw new Error("工作区已变更，请重新选择报告。");
      notify("正在核对月度账单、分项用电与改造措施…");
      const result = await request({ operation: "audit", name: file.name, data }, signal);
      return () => { prepared = undefined; completed = run = result.run; selected = objective; render(); };
    },true,()=>runAudit(file,path,objective,deliver));
    if (!deliver || !completed || completed !== run || job) return;
    if (run.audit && run.objectives.some(g => g.code === "balanced" && g.candidateId)) {
      selected = "balanced";
      selectGoal?.(selected);
      composeCurrent();
    } else notify("审计结果已保存，综合目标缺少可比方案，请先核对待补项。", true);
  }
  function browseReports(objective = "all", deliver = false) {
    return execute("正在查找当前工作区的 PDF…", async signal => {
      const query = new URLSearchParams({ workspace: record.workspace, path: "", query: ".pdf", hidden: "0", offset: "0" });
      const result = await options.api("/api/files?" + query, { signal });
      const files = result.entries.filter(item => !item.directory && /\.pdf$/iu.test(item.name));
      return () => {
        reportsList.replaceChildren();
        reportsList.append(node("p", files.length ? "选择一份 PDF 上传并分析" : "当前目录没有可用的 PDF，请从本机选择。"));
        for (const item of files) {
          const pick = button(item.name, () => runAudit(undefined, item.path, objective, deliver));
          pick.title = item.path;
          reportsList.append(pick);
        }
        reportsList.append(button("收起", () => { reportsList.hidden = true; }));
        reportsList.hidden = false;
      };
    });
  }
  function inspect(file, fromWorkspace = false, attachment) {
    reportsList.hidden = true;
    if (file && /\.pdf$/iu.test(file.name)) return runAudit(file);
    if (!file && !fromWorkspace && !attachment) return;
    return execute("正在核对项目资料…", async signal => {
      if (attachment) file = await attachmentFile(attachment.path, signal, false);
      const source = fromWorkspace ? { workspaceWorkbook: true } : { name: file.name, data: await readFile(file, signal) };
      if (options.getWorkspace() !== record.workspace) throw new Error("工作区已变更，请重新选择资料。");
      const { input, digest } = await request({ operation: "inspect", ...source }, signal);
      return () => {
        if (attachment) selected = attachment.objective ?? "all";
        prepared = { source: { ...source, digest }, input };
        run = undefined;
        render();
      };
    });
  }
  picker.addEventListener("change", () => {
    const file = picker.files?.[0];
    picker.value = "";
    void inspect(file);
  });

  function renderGoals(result, names) {
    const goals = result.objectives;
    const candidates = new Map(result.candidates.map(item => [item.id, item]));
    const area = node("div");
    const choices = new Map();
    const rows = goals.map(goal => {
      const candidate = candidates.get(goal.candidateId);
      const label = node("label");
      const radio = node("input");
      radio.type = "radio";
      radio.name = "study-objective";
      radio.value = goal.code;
      radio.disabled = !candidate;
      radio.addEventListener("change", () => { if (radio.checked) selectGoal(goal.code); });
      choices.set(goal.code, radio);
      label.append(radio, goal.label);
      return [label, format(goal.value, units[goal.code]), candidate?.id ?? "—",
        candidate ? candidate.metrics.tierIds.map(id => names.get(id) ?? id).join("、") : goal.reason];
    });
    const comparison = table(["优化目标", "最优值", "编号", "措施组合"], rows, "study-goals");
    for (const radio of choices.values()) {
      radio.closest("tr").addEventListener("click", event => {
        if (!radio.disabled && !event.target.closest("label, input")) radio.click();
      });
    }
    const detail = node("div");
    const bar = node("div", null, "study-bar");
    single = button("生成所选报告", () => download(selected), true);
    bar.append(node("h3", "目标对照 · 待审草案"), single);
    area.append(bar, comparison, detail);
    selectGoal = code => {
      const goal = code === "all" ? goals.find(item => item.code === "balanced" && item.candidateId) ?? goals.find(item => item.candidateId)
        : goals.find(item => item.code === code);
      single.hidden = !goal?.candidateId;
      selected = goal?.code ?? code;
      for (const [key, radio] of choices) {
        radio.checked = Boolean(goal?.candidateId) && key === selected;
        radio.closest("tr").classList.toggle("is-selected", radio.checked);
      }
      detail.replaceChildren(goal?.candidateId ? showCandidate(candidates.get(goal.candidateId), goal, result)
        : node("p", (goal?.label ?? "当前目标") + "暂不可比。" + (goal?.reason ?? "请核实测算资料。"), "study-summary"));
      controls();
    };
    selectGoal(selected);
    return area;
  }

  function contractPanel(auditRun) {
    const form = node("form", null, "study-contract");
    const draftStatus = node("p",null,"study-muted");
    draftStatus.setAttribute("role","status");
    let recovered, revision=0, dirty=false, writing=false, timer, conflict=false;
    const specialFields = new Map();
    const mode = node("select", null, "energy-modal-input");
    mode.setAttribute("aria-label", "合同模式");
    for (const [key, label] of [["owner","业主自投"],["shared","节能效益分享"],["entrusted","能源费用托管"],["guaranteed","节能量保证"]]) {
      const option = node("option", label);
      option.value = key;
      mode.append(option);
    }
    const group = () => node("div", null, "study-contract-grid");
    const common = group(), specific = group(), loan = group(), heatFields = group();
    function add(target, key, title, value = "") {
      const {label, field} = numericField(title,value);
      if (typeof value === "string") {
        field.type = "text";
        field.maxLength = 140;
      }
      field.name = key;
      target.append(label);
      return field;
    }
    function number(target, key, title, value) {
      const field = add(target, key, title, value ?? 0);
      if (value == null) field.value = "";
      return field;
    }
    common.append(mode);
    add(common, "basis", "参数依据");
    number(common,"budget","总投资上限（元）",auditRun.input.portfolio.constraints.budget);
    number(common,"years","合同年限",auditRun.input.portfolio.finance.analysisYears);
    number(common,"discount","折现率（%）",auditRun.input.portfolio.finance.discountRatePct);
    number(common,"maintenance","年公共运维（元）",0);
    number(common,"payroll","年人工费（元）",0);
    number(common,"incomeTax","所得税（%）",0);
    number(common,"vat","销项税（%）",0);
    const equity = number(common,"equity","资本金比例（%）",100);
    equity.addEventListener("input", () => {
      if (+equity.value < 100 && !loan.childElementCount) {
        number(loan,"bankRate","贷款年利率（%）");
        number(loan,"bankTerm","等额本金还款年限");
      } else if (+equity.value >= 100) loan.replaceChildren();
    });
    mode.addEventListener("change", () => {
      specific.replaceChildren();
      if (mode.value === "shared") number(specific,"share","服务方分享比例（%）");
      if (mode.value === "entrusted") {
        number(specific,"fee","年托管费（元）");
        number(specific,"power","年基准电费（元）",auditRun.input.electricityCost ?? auditRun.audit.evidence.electricityCost);
        number(specific,"utilities","年其他能源费（元）",auditRun.audit.evidence.waterCost);
      }
      if (mode.value === "guaranteed") {
        number(specific,"guaranteedKwh","保证节电量（kWh/年）");
        number(specific,"compensationPerKwh","差额补偿（元/kWh）");
        number(specific,"cap","年度补偿上限（元）");
      }
    });
    const quotes = [], prices = node("div");
    for (const tier of auditRun.input.portfolio.tiers.filter(t => t.capacity)) {
      const line = node("div"), enabled = node("input"), name = node("label"), inputs = group();
      enabled.type = "checkbox";
      name.append(enabled, " 更新" + tier.name + " · " + tier.capacity + tier.capacityUnit);
      enabled.addEventListener("change", () => {
        inputs.replaceChildren();
        if (!enabled.checked) return;
        number(inputs,"unitPrice","设备单价（元）");
        number(inputs,"installation","安装总额（元）");
        number(inputs,"maintenance","年新增运维（元）");
        add(inputs,"source","报价来源");
      });
      line.append(name,inputs);
      prices.append(line);
      quotes.push({enabled,inputs,tier});
    }
    const specials = node("div"), chosen = new Map();
    const spec = [
      ["envelope","围护结构保温","㎡",{area:"保温面积（㎡）",beforeU:"原传热系数 W/(㎡·K)",afterU:"新传热系数 W/(㎡·K)",heatingDegreeDays:"采暖度日（K·d）",cop:"电采暖季节 COP"}],
      ["hot-water","生活热水热泵","m³/d",{dailyM3:"日供水量（m³）",days:"年运行天数",riseC:"温升（℃）",beforeCop:"原系统 COP",afterCop:"新系统 COP",auxiliaryKwh:"年新增辅机用电（kWh）"}],
      ["heat-recovery","余热回收","kW 有效热功率",{availableKw:"余热功率（kW）",demandKw:"同步热需求（kW）",efficiencyPct:"换热效率（%）",hours:"年同步小时数",cop:"被替代电热系统 COP",auxiliaryKwh:"年新增辅机用电（kWh）"}],
      ["solar-storage","既有光伏配储","kWh",{usableKwh:"可用电量（kWh）",powerKw:"充放电功率（kW）",chargePct:"充电效率（%）",dischargePct:"放电效率（%）",days:"代表天数"}],
    ];
    for (const [kind,title,unit,params] of spec) {
      const toggle = node("input"), label = node("label"), box = node("div");
      toggle.type = "checkbox";
      toggle.value = kind;
      label.append(toggle," "+title);
      specials.append(label,box);
      toggle.addEventListener("change",()=>{
        box.replaceChildren();
        chosen.delete(kind);
        specialFields.delete(kind);
        if (!toggle.checked) return;
        const fields = group();
        number(fields,"baselineKwh","分项基准购电（kWh/年）");
        for (const [key,name] of Object.entries(params)) number(fields,key,name);
        number(fields,"unitPrice","单价（元/"+unit+"）");
        number(fields,"installation","建安总额（元）");
        number(fields,"maintenance","年新增运维（元）");
        add(fields,"source","测量与报价依据");
        box.append(fields);
        let profile;
        if (kind === "solar-storage") {
          profile = node("textarea",null,"energy-modal-input");
          profile.required = true;
          profile.rows = 5;
          profile.setAttribute("aria-label","典型日逐时弃光与购电");
          profile.placeholder = "从 0 时开始，每行填净弃光、净购电（kWh），共 24 行，可粘贴两列数据";
          box.append(profile);
          profile.oninput = () => profile.setCustomValidity("");
        }
        const check = node("input"), confirmed = node("label");
        check.type="checkbox";
        check.required=true;
        confirmed.append(check,profile ? " 确认只使用未上网的弃光，供电服务不变" : " 确认改造前后服务水平一致");
        box.append(confirmed);
        specialFields.set(kind,{fields,profile});
        chosen.set(kind,()=>{
          const {maintenance,source,...inputs} = values(fields);
          if (profile) {
            const rows = profile.value.trim().split(/\r?\n/u).map(line=>line.trim().split(/[\s,，]+/u));
            if (rows.length !== 24 || rows.some(r=>r.length!==2 || r.some(v=>!v || !Number.isFinite(+v) || +v<0) || +r[0]*+r[1]>0)) {
              profile.setCustomValidity("请填满 24 行非负数，净弃光和净购电每小时至少一项为零。");
              return;
            }
            inputs.profile = rows.map(r=>r.map(Number));
            inputs.curtailmentConfirmed = true;
          }
          return {maintenance,source,inputs:{kind,...inputs,sameServiceConfirmed:check.checked}};
        });
      });
    }
    let heatRevision;
    const heat = button("载入本任务热源方案", () => {
      if (heatRevision) {
        heatRevision = undefined;
        heatFields.replaceChildren();
        heat.textContent = "载入本任务热源方案";
        schedule();
        return;
      }
      void execute("读取热源比选…", async signal => {
        const response = await options.request(record,"database/heat-source-comparison",{},undefined,signal);
        if (!response.enabled || !response.result) throw new Error("请先在本任务启用并保存热源比选。");
        return () => {
          heatRevision = response.revision;
          heat.textContent = "移除热源方案 · 第 " + heatRevision + " 版";
          number(heatFields,"construction","各热源档建安费（元）");
          number(heatFields,"gasM3","基准用气（m³）").required = false;
          number(heatFields,"heatGj","基准外购热量（GJ）",auditRun.input.heatGj).required = false;
          if (recovered?.heat?.revision===heatRevision) restore(heatFields,recovered.heat.fields);
          schedule();
        };
      });
    });
    const values = box => Object.fromEntries([...box.querySelectorAll("input")].filter(i => i.value.trim())
      .map(i => [i.name, i.type === "number" ? Number(i.value) : i.value.trim()]));
    const submit = button("复算九项目标", () => {
      if (job || changed || !form.reportValidity()) return;
      const extras = [...chosen.values()].map(read=>read());
      if (!form.reportValidity()) return;
      const data = {...(extras.length && {specials:extras}),fingerprint:auditRun.fingerprint,...values(common),...values(loan),
        terms:{mode:mode.value,...values(specific)},
        quotes:quotes.filter(q => q.enabled.checked).map(q => ({id:q.tier.id,units:q.tier.capacity,...values(q.inputs)})),
        ...(heatRevision && {heat:{revision:heatRevision,...values(heatFields)}})};
      loadContract(data);
    },true);
    function loadContract(data) {
      void execute("正在逐年复算合同现金流…", async signal => {
        const response = await options.request(record,resource + "/contract",{},data,signal);
        return () => { run = response.run; render(); };
      });
    }
    form.addEventListener("submit", event => { event.preventDefault(); submit.click(); });
    const bar = node("div",null,"study-limits");
    bar.append(heat,button("查看上次复算", () => loadContract()),submit);
    const specialty = details("专项改造 · 按需启用",()=>specials);
    form.append(common,loan,specific,prices,specialty,heatFields,bar,draftStatus);
    // Only the task server stores unfinished quotes. A recovered draft never confirms service or heat scope.
    const raw = box => Object.fromEntries([...box.querySelectorAll("input[name]")].map(f=>[f.name,f.value]));
    function snapshot() {
      return {fingerprint:auditRun.fingerprint,revision,mode:mode.value,fields:{...raw(common),...raw(loan),...raw(specific)},
        quotes:quotes.filter(q=>q.enabled.checked).map(q=>({id:q.tier.id,fields:raw(q.inputs)})),
        specials:[...specialFields].map(([kind,{fields,profile}])=>({kind,fields:{...raw(fields),...(profile && {profile:profile.value})}})),
        ...(heatRevision && {heat:{revision:heatRevision,fields:raw(heatFields)}})};
    }
    function restore(box,fields) {
      for (const field of box.querySelectorAll("input[name]")) if (Object.hasOwn(fields,field.name)) field.value=fields[field.name];
    }
    function hydrate(draft) {
      recovered=draft;
      revision=draft.revision;
      mode.value=draft.mode;
      mode.dispatchEvent(new document.defaultView.Event("change"));
      restore(common,draft.fields);
      equity.dispatchEvent(new document.defaultView.Event("input"));
      restore(loan,draft.fields);
      restore(specific,draft.fields);
      function activate(toggle) {
        toggle.checked=true;
        toggle.dispatchEvent(new document.defaultView.Event("change"));
      }
      for(const quote of draft.quotes) {
        const q=quotes.find(q=>q.tier.id===quote.id);
        if (q) { activate(q.enabled); restore(q.inputs,quote.fields); }
      }
      if (draft.specials.length) specialty.open=true;
      for(const row of draft.specials) {
        const toggle=[...specials.querySelectorAll("input[type=checkbox]")].find(t=>t.value===row.kind);
        if (!toggle || toggle.checked) continue;
        activate(toggle);
        const {fields,profile}=specialFields.get(row.kind);
        restore(fields,row.fields);
        if (profile) profile.value=row.fields.profile ?? "";
      }
      draftStatus.textContent="已恢复暂存参数"+(draft.specials.length?"，请重新确认服务条件":"")+(draft.heat?"，请重新载入热源":"")+"。";
    }
    async function flush() {
      if (!dirty || writing || conflict) return;
      writing=true;
      dirty=false;
      try {
        const saved=await options.request(record,resource+"/draft",{},snapshot());
        revision=saved.revision;
        draftStatus.textContent="参数已暂存";
      } catch(e) {
        conflict=e.status===409;
        draftStatus.textContent="参数未暂存。"+e.message;
      } finally {
        writing=false;
        if (dirty && !conflict && !form.isConnected) void flush();
        else if (dirty && !conflict) schedule();
      }
    }
    function schedule() {
      if (!options.persistStudyDraft || conflict) return;
      dirty=true;
      clearTimeout(timer);
      timer=setTimeout(flush,350);
    }
    if (options.persistStudyDraft) {
      form.inert=true;
      options.request(record,resource+"/draft",{fingerprint:auditRun.fingerprint}).then(({draft})=>{
        if (draft?.fingerprint===auditRun.fingerprint) hydrate(draft);
        form.addEventListener("input",schedule);
        form.addEventListener("change",schedule);
        form.addEventListener("focusout",event=>{if (!form.contains(event.relatedTarget)) void flush();});
      }).catch(e=>{draftStatus.textContent="暂存不可用。"+e.message;}).finally(()=>{form.inert=false;});
    }
    return form;
  }

  function render() {
    const input = run?.input ?? prepared?.input;
    fields = [];
    compare = single = selectGoal = upload = undefined;
    changed = false;
    content.replaceChildren();
    content.scrollTop = 0;
    choose.hidden = !input;
    if (input) {
      tools.insertBefore(reports, choose);
      tools.insertBefore(local, choose);
    }
    if (!input) {
      const empty = node("div", null, "study-empty");
      upload = button("选择文件", () => picker.click(), true);
      const actions = node("div", null, "energy-database-actions");
      actions.append(upload, reports, local);
      empty.append(node("h3", "选择项目资料，比较九个优化目标"),
        node("p", "上传能源审计 PDF 自动分析，也可导入测算工作簿或项目情景 JSON", "study-muted"), actions);
      content.append(empty);
      controls();
      return;
    }
    const { portfolio } = input;
    const limits = portfolio.constraints;
    const names = new Map(portfolio.tiers.map(t => [t.id, t.name || t.measureId]));
    const heading = node("div", null, "study-bar");
    heading.append(node("h3", input.projectName), node("span", input.year + " 年基准 · " + portfolio.finance.analysisYears + " 年测算", "study-muted"));
    const contract = input.financialReview?.contract;
    const contractLabel = run?.contractCase ? "合同情景 · 待审草案" : run?.audit ? "合同类型待核 · 业主自投试算"
      : contractLabels[contract?.type] ? `合同试算口径 · ${contractLabels[contract.type]} · 依据 ${contract.sourceId}` : "合同类型待核";
    content.append(heading, node("p", input.boundary, "study-muted"), node("p", contractLabel, "study-muted"),
      stats([["年购电量", format(input.electricityKwh, " kWh", count)], ["年用水量", format(input.waterM3," m³",count)],
        ["年供热量", format(input.heatGj, " GJ",count)], ...(input.gasM3 !== undefined ? [["年用气量", format(input.gasM3, " m³", count)]] : []),
        ["折现率", format(portfolio.finance.discountRatePct, "%", count)]]));
    if (run?.audit) {
      const { fileName, pages: totalPages, evidence: e, analysis } = run.audit;
      const ledger = node("div");
      ledger.append(table(["年度", "用电 kWh", "电费 元", "用水 m³", "水费 元"],
        e.annual.map(y => [y.year, format(y.electricityKwh), format(y.electricityCost), format(y.waterM3), format(y.waterCost)])),
        list(analysis), details("月度账单与页码", () => pages(e.bills, rows =>
          table(["年月", "能源", "用量", "费用 元", "单价", "页"], rows.map(b =>
            [b.year + "/" + b.month, b.resource === "electricity" ? "电 kWh" : "水 m³", format(b.quantity), format(b.amount), b.price, b.page])))));
      content.append(node("p", fileName + " · " + totalPages + " 页 · " + e.bills.length + " 条账单 · 本地提取", "study-summary"),
        details("审计数据与现状分析", () => ledger),
        details("资料冲突与待核项（" + (e.issues.length + e.missing.length) + "）", () => list([...e.issues, ...e.missing])),
        node("p", "业主自投税前估算，含异地参考价格。未计入未经确认的托管收入。", "study-muted"));
    }
    if (run?.audit) content.append(details("合同情景复算 · 报价与热源", () => contractPanel(run)));
    if (run?.contractCase) content.append(button("返回审计初筛", refresh),
      node("p", "依据 · " + run.contractCase.basis, "study-muted"));
    const results = node("div");
    if (prepared || run?.audit) {
      const bounds = node("div", null, "study-limits");
      const budget = numericField("总投资上限（元）", limits.budget);
      const floor = numericField("年最低节电量（kWh）", limits.minElectricitySavingKwh ?? 0);
      fields = [budget.field, floor.field];
      compare = button(run ? "重新比选" : "开始比选", () => {
        if (!fields.every(field => field.reportValidity())) return;
        void execute("正在枚举组合并逐年复核现金流…", async signal => {
          const body = { ...(run?.audit ? { operation: "reassess", fingerprint: run.fingerprint } : { operation: "compare", ...prepared.source }), budget: Number(budget.field.value),
            minElectricitySavingKwh: Number(floor.field.value) };
          const response = await request(body, signal);
          return () => { run = response.run; render(); };
        });
      }, !run);
      bounds.append(budget.label, floor.label, compare);
      content.append(bounds);
      bounds.addEventListener("input", () => {
        changed = Boolean(run && (Number(budget.field.value) !== limits.budget ||
          Number(floor.field.value) !== (limits.minElectricitySavingKwh ?? 0) || fields.some(field => !field.value)));
        results.hidden = changed;
        notify(changed ? "约束已更改，请重新比选。" : "");
        controls();
      });
    } else {
      content.append(node("p", "总投资上限 " + format(limits.budget, " 元") + " · 年最低节电量 "
        + format(limits.minElectricitySavingKwh ?? 0, " kWh", count) + " · 重新导入资料可调整约束。", "study-muted"));
    }
    if (run) {
      const summary = "共 " + run.combinations + " 组 · " + run.candidates.length + " 组可比 · " + run.constraintRejected
        + " 组未满足约束 · " + run.exclusions.length + " 组待核";
      results.append(node("p", summary, "study-summary"));
      if (run.candidates.length) results.append(renderGoals(run, names));
      else results.append(node("p", "暂无可比组合，请核对预算、节电下限和档位数据。", "study-summary"));
      if (input.reference) results.append(showReconciliation(run));
      const { exclusions, diagnoses } = run;
      if (exclusions.length) results.append(details("待核组合", () => pages(exclusions, rows => list(rows.map(item =>
        item.tierIds.map(id => names.get(id) ?? id).join("、") + " · " + item.issues.join("、"))))));
      results.append(details("用能诊断与改造建议", () => table(["方向", "现状与问题", "改造与核验"],
        diagnoses.map(item => [item.label, item.problem, item.action]))));
      content.append(results);
    }
    const assumptions = details("测算假设与边界", () => pages(input.notes, list));
    assumptions.open = !run;
    content.append(assumptions, details("改造档位与报价", () => pages(portfolio.tiers, rows =>
      table(["措施", "规模", "工程投资（元）", "依据"], rows.map(t =>
        [names.get(t.id), format(t.capacity, t.capacityUnit ?? "", count), format(t.investment), t.sourceIds?.join("、")])))),
      details("数据来源", () => pages(input.sources, rows =>
        table(["编号", "性质", "出处"], rows.map(s => [s.id, kinds[s.kind], s.title])))));
    controls();
  }

  function refresh() {
    if (prepared || job) return;
    return execute("正在读取最近一次比选…", async signal => {
      const response = await request(undefined, signal);
      return () => {
        run = response.run;
        savedWord = response.savedWord && run?.audit ? {id:response.savedWord,fingerprint:run.fingerprint} : undefined;
        render();
      };
    });
  }
  const opened = new WeakSet();
  return { panel, refresh, close: () => { retryAction = undefined; reportsList.hidden = true; stop(""); }, update(code) {
    if ((code?.audit || code?.workbook) && !opened.has(code)) {
      opened.add(code);
      stop("");
      if (code.workbook) void inspect(null, false, code);
      else if (code.file || code.path) void runAudit(code.file, code.path, code.objective, code.compose);
      else void browseReports(code.objective, code.compose);
      return;
    }
    if (typeof code !== "string") return;
    selected = code;
    selectGoal?.(code);
  } };
}
