const resource = "database/portfolio";
const orientations = { npv: "NPV 优先", carbon: "减碳优先", fast_payback: "快速回本", economy: "省钱优先" };
const risks = { low: "低", medium: "中", high: "高", blocking: "须处置" };
const parameters = { electricity_price: "电价", discount_rate: "折现率", pv_unit_price: "光伏单价", peak_sunshine: "峰值日照" };
const contractLabels = { entrusted: "能源费用托管", shared: "节能效益分享" };
const transitions = { unchanged: "未翻转", tier_switch: "换档", measure_switch: "换措施", infeasible: "无解", unresolved: "待证明" };
const calibrationStatuses = { insufficient_projects: "独立项目样本不足", insufficient_outcome_balance: "正反样本不足",
  holdout_failed: "留出验证未通过", validated: "留出验证通过" };
const commodityLabels = { electricity: "电力", water: "水", heat: "热力", gas: "燃气", gasoline: "汽油" };
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });
const currency = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const format = (value, amount = false) => typeof value === "number" && Number.isFinite(value) ? (amount ? currency : number).format(value) : "—";
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const formatPercent = value => Number.isFinite(value) ? percent.format(value) : "—";

function node(tag, text, className = "") {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function button(text, action, className = "energy-button") {
  const element = node("button", text, className);
  element.type = "button";
  if (action) element.addEventListener("click", action);
  return element;
}

function field(label, { type = "text", required = false, maxLength = 160, min, max, step } = {}) {
  const container = node("label", label, "energy-database-field");
  const input = node(type === "textarea" ? "textarea" : "input", undefined, "energy-modal-input");
  if (type === "textarea") input.rows = 2;
  else input.type = type;
  input.required = required;
  if (type === "text" || type === "textarea") input.maxLength = maxLength;
  if (min !== undefined) input.min = String(min);
  if (max !== undefined) input.max = String(max);
  if (step !== undefined) input.step = String(step);
  container.append(input);
  return { container, input };
}

function table(columns, values) {
  const wrapper = node("div", undefined, "energy-table-scroll");
  const grid = node("table", undefined, "energy-table");
  const header = grid.createTHead().insertRow();
  for (const label of columns) {
    const cell = node("th", label);
    cell.scope = "col";
    header.append(cell);
  }
  const body = grid.createTBody();
  for (const item of values) {
    const row = body.insertRow();
    for (const value of item) {
      const cell = row.insertCell();
      if (value instanceof HTMLElement) cell.append(value);
      else cell.textContent = value ?? "—";
    }
  }
  wrapper.append(grid);
  return wrapper;
}

function block(title, content) {
  const details = node("details", undefined, "energy-database-block");
  details.append(node("summary", title), content);
  return details;
}

function reliabilityChart(series) {
  const chart = node("canvas");
  const scale = Math.min(2, globalThis.devicePixelRatio || 1);
  chart.width = 320 * scale;
  chart.height = 192 * scale;
  chart.style.width = "320px";
  chart.style.maxWidth = "100%";
  chart.style.height = "auto";
  chart.setAttribute("aria-hidden", "true");
  const surface = chart.getContext("2d");
  if (!surface) return chart;
  surface.scale(scale, scale);
  surface.fillStyle = "#fff";
  surface.fillRect(0, 0, 320, 192);
  const x = value => 46 + 255 * value;
  const y = value => 145 - 123 * value;
  function line(points, color, dash = [], width = 1) {
    const [first, ...rest] = points;
    surface.beginPath();
    surface.moveTo(...first);
    for (const point of rest) surface.lineTo(...point);
    surface.strokeStyle = color;
    surface.lineWidth = width;
    surface.setLineDash(dash);
    surface.stroke();
  }
  line([[x(0), y(1)], [x(0), y(0)], [x(1), y(0)]], "#252c32");
  line([[x(0), y(0)], [x(1), y(1)]], "#626b73", [2, 4]);
  surface.font = "11px system-ui, sans-serif";
  surface.fillStyle = "#252c32";
  const label = (left, top, content, anchor = "middle") => {
    surface.textAlign = anchor === "middle" ? "center" : anchor;
    surface.fillText(content, left, top);
  };
  for (const tick of [0, 0.5, 1]) {
    label(x(tick), y(0) + 16, formatPercent(tick));
    label(x(0) - 5, y(tick) + 4, formatPercent(tick), "end");
  }
  label(x(0), 11, "实际比例", "start");
  label(x(0.5), 184, "平均预测概率");
  for (const { bins, color, dash } of series) {
    // Empty bins have no point. In particular, never plot a missing rate as zero.
    const points = bins.filter(bin => bin.count > 0 && Number.isFinite(bin.meanPredicted) && Number.isFinite(bin.observedRate))
      .map(bin => [x(bin.meanPredicted), y(bin.observedRate)]);
    if (points.length > 1) line(points, color, dash, 2.4);
    surface.setLineDash([]);
    surface.lineWidth = 2;
    surface.strokeStyle = color;
    surface.fillStyle = dash ? "#fff" : color;
    for (const [cx, cy] of points) {
      surface.beginPath();
      surface.arc(cx, cy, 3.3, 0, 2 * Math.PI);
      surface.fill();
      surface.stroke();
    }
  }
  return chart;
}

function calibrationOutcome(title, { raw, calibrated }) {
  const section = node("section");
  const series = [{ label: "校准前", ...raw, color: "#235d77", dash: [6, 4] }, { label: "校准后", ...calibrated, color: "#8a4d19" }];
  section.append(node("h3", title), table(["留出集", "Brier 分数", "平均校准误差（ECE）"], series.map(item => [
    item.label, format(item.brier), formatPercent(item.ece),
  ])), reliabilityChart(series), node("p", "校准前为虚线空心点，校准后为实线实心点，点线为理想校准。", "energy-database-muted"),
  block("查看可靠性分箱", table(["留出集", "预测区间", "项目数", "平均预测", "实际比例"], series.flatMap(item => item.bins.map(bin => [
    item.label, bin.range, format(bin.count), formatPercent(bin.meanPredicted), formatPercent(bin.observedRate),
  ])))));
  return section;
}

function showPolicies(policy, update) {
  const body = node("section");
  const modes = { auto: "按组自动验收", paused: "管理员已暂停", quarantined: "已自动回退，等待管理员恢复",
    disabled: "运行环境已禁用", unavailable: "版本记录异常，已安全回退" };
  const suites = { extraction: "抽取", routing: "路由", calibration: "决策校准", reports: "报告预检",
    baseline: "基线指纹", retrieval: "召回切换", evaluation: "评测执行" };
  const labels = failures => failures.map(key => suites[key] ?? key).join("、");
  body.append(node("h3", "工作区策略 · r" + policy.revision + " · " + modes[policy.mode]));
  if (policy.gate) {
    const result = policy.gate.failures.length ? "未通过：" + labels(policy.gate.failures) : "四组基线与召回回归通过";
    body.append(node("p", result + " · 基线 " + policy.gate.baseline.slice(0, 12)));
  }
  body.append(node("p", "仅控制本工作区的历史召回与概率校准。回退后使用全部历史项目，停止应用校准概率，保留人工审定。已保存方案不变。"));
  if (["auto", "paused", "quarantined"].includes(policy.mode)) {
    const pause = policy.mode === "auto";
    const control = button(pause ? "暂停并回退" : "重新验收并恢复", async () => {
      control.disabled = true;
      notice.textContent = "正在核验工作区策略…";
      try { await update({ action: pause ? "pause" : "resume", revision: policy.revision }); }
      catch (error) { notice.textContent = error.message; control.disabled = false; }
    });
    const notice = node("span", "", "energy-database-status");
    notice.setAttribute("role", "status");
    body.append(control, notice);
  }
  const why = { validated: "验证通过", holdout_failed: "留出验证失败", insufficient_projects: "样本不足",
    insufficient_outcome_balance: "正反样本不足", outcomes: "实绩下降", prediction: "预测误差增加",
    removed: "分组已移除", regression: "回归失败", pause: "管理员暂停", resume: "管理员恢复",
    disabled: "环境禁用", recheck: "重新核验", review: "建议审核与执行", auto_rollback: "审核策略自动回滚" };
  const version = value => value.retrieval + " / " + (value.calibration?.slice(0, 12) ?? "未校准");
  if (policy.history.length) {
    const history = table(["修订", "时间", "分组", "原版本", "生效版本", "原因"], [...policy.history].reverse().map(row =>
      ["r" + row.revision, new Date(row.at).toLocaleString("zh-CN"), row.group?.slice(0, 10) ?? "工作区",
        version(row.from), version(row.to), [why[row.reason], labels(row.failures)].filter(Boolean).join(" · ")]));
    body.append(block("策略变更记录", history));
  }
  return body;
}

function showCalibration(groups) {
  const content = node("div");
  content.append(node("p","同一模型及策略按项目去重，至少需 40 个训练项目和 20 个留出项目，两组均需有正反例。"));
  if (!groups.length) {
    content.append(node("p", "当前工作区暂无符合校准条件的项目答复，决策建议仍需人工复核。"));
    return content;
  }
  for (const [index, group] of groups.entries()) {
    const [scope, backend, model, policy] = JSON.parse(group.key);
    const summary = `${scope === "financial" ? "财务复算" : "技术筛选"} · ${backend === "jev" ? "Jev" : "本地规则"} · ${model} · ${policy}`;
    const body = node("div");
    const status = calibrationStatuses[group.status];
    body.append(node("p", `独立项目 ${group.projects} · 训练 ${group.trainingProjects} · 留出 ${group.holdoutProjects}`));
    if (group.release) {
      const id = group.release.calibration?.slice(0, 12);
      body.append(node("p", "分组 " + group.release.group.slice(0, 10) + " · " + (id ? "生效校准 " + id : "未启用校准，需人工复核")));
    }
    const review = group.experience;
    const policyState = group.retrieval;
    if (policyState) {
      const release = policyState.effective === "recent-v2" ? "近期项目 V2" : "全部项目 V1";
      body.append(node("p", `历史召回策略 · ${release} · r${policyState.revision}。比选时排除当前项目后重新验证，推荐门槛保持不变。`));
      const reasons = { validated: "连续两批验证通过", outcomes: "接受率或同意率下降", prediction: "预测误差上升" };
      for (const event of policyState.changes) {
        body.append(node("p", `r${event.revision} · ${event.from} → ${event.to} · ${reasons[event.reason]} · ${event.samples} 个验证项目`));
      }
    }
    if (review) {
      body.append(node("p", `全部历史项目中，客户接受率 ${formatPercent(review.successRate)}，工程师同意率 ${formatPercent(review.qualityRate)}。`));
      const delta = review.comparison;
      if (delta) {
        const points = value => `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)} 个百分点`;
        body.append(node("p", `与 ${delta.baseline}（${delta.baselineSamples} 项）相比，客户接受率变化 ${points(delta.successDelta)}，工程师同意率变化 ${points(delta.qualityDelta)}。项目构成可能不同，仅供复盘。`));
      }
    }
    if (group.status==="insufficient_projects") {
      body.append(node("p","当前分组训练还缺 "+Math.max(0,40-group.trainingProjects)+" 项，留出还缺 "+Math.max(0,20-group.holdoutProjects)+" 项。新增数据后按时间重分。"));
    }
    if (group.choice && group.acceptance && group.highConfidence) {
      body.append(node("p", `留出集达到置信度及接受概率门槛 ${group.highConfidence.count} 项，工程师同意且客户接受 ${group.highConfidence.successful} 项。`),
        calibrationOutcome("工程师同意推荐方案", group.choice), calibrationOutcome("客户接受推荐方案", group.acceptance));
    }
    const details = block(`${summary} · ${status ?? "状态待核"}`, body);
    details.open = index === 0;
    content.append(details);
  }
  return content;
}

function historicalCase(item) {
  const { finding } = item;
  const body = node("div");
  body.append(node("p", finding.observation), node("p", `原始证据 ${finding.evidence.source} · ${finding.evidence.sourceDate}`),
    node("p", `措施方向 ${item.directionLabel ?? finding.direction ?? "未分类"} · 基线 ${item.baselineVersion} · 审定候选 ${item.approvedCandidate} · ${item.approvedAt.slice(0, 10)}`));
  if (item.measurementBasis === "approved_scheme" && item.measured.length) {
    body.append(node("h3", "整套已审定方案的实测节约量"), table(["介质", "节约量", "结算期", "表计证据"], item.measured.map(row => [
      commodityLabels[row.commodity] ?? row.commodity, `${format(row.savings)} ${row.unit}`, `${row.periodStart} 至 ${row.periodEnd}`, row.sourceIds.join("、"),
    ])));
  } else body.append(node("p", "该历史方案暂无可核实的整套方案实测记录。", "energy-database-muted"));
  return block(`${item.buildingTypeLabel ?? item.buildingType} · ${finding.label}`, body);
}

function showDecision(decision) {
  if (decision.status === "unavailable") {
    return node("p", "暂无符合决策条件的候选。", "energy-database-muted");
  }
  const { result, evaluatedCount, eligibleCount, scope, fallback } = decision;
  const source = result.backend === "jev" ? "Jev" : "本地规则";
  const content = node("div");
  content.append(node("p", `${scope === "financial" ? "财务复算" : "技术筛选"} · 评估 ${evaluatedCount} / ${eligibleCount} 个合格候选 · 工程师审定`));
  content.append(node("p", "综合偏好建议供取舍参考。各目标的优选方案见下方比选结果。"));
  content.append(node("p", `决策来源 ${source} · 模型 ${result.model} · 策略 ${result.policyVersion}`));
  if (fallback === "jev_unavailable") content.append(node("p", "Jev 暂未返回可用决策，已使用本地规则。"));
  content.append(node("p", `${result.calibrated ? "已校准" : "未经真实项目标注校准，仅供参考"} · ${result.gate.autoRecommend ? "达到推荐门槛" : "需人工复核"}`));
  content.append(node("p", `置信度 ${format(result.confidence * 100)}% · 估计接受概率 ${format(result.acceptanceProbability * 100)}%`));
  for (const reason of result.gate.reasons) content.append(node("p", reason));
  if (decision.history) {
    const { projects, accepted, agreed } = decision.history;
    if (decision.history.retrieval) {
      const selection = decision.history.retrieval === "recent-v2" ? `近期 ${projects} / ${decision.history.available} 项` : "全部符合条件的项目";
      content.append(node("p", `历史召回 · ${decision.history.retrieval} · r${decision.history.revision} · ${selection}`));
    }
    content.append(node("p", `同策略的其他 ${projects} 个项目中，客户接受推荐 ${accepted} 次，工程师同意 ${agreed} 次。历史结果仅供参考。`));
  }
  content.append(table(["候选", "决策评分（0–10）", "相对选择概率", "待核项"], result.rows.map(row => [
    row.candidateId, format(row.score), `${format(row.probability * 100)}%`, row.reasons.join("、") || "—",
  ])));
  return block(`${result.gate.autoRecommend ? "自动推荐" : "决策建议"} ${result.choice} · ${source}`, content);
}

function conflictText(row) {
  const { relaxation } = row;
  if (relaxation?.status === "feasible" && relaxation.suggestedLimit !== undefined) return `保持其他约束时，可将限值调整至 ${format(relaxation.suggestedLimit)}。`;
  if (relaxation?.status === "feasible") return "单独移除此项可得到组合。";
  if (relaxation?.status === "insufficient") return "仅放宽此项仍无解。";
  return "单项放宽值待核。";
}

function contractType(run) {
  return run.financialReview?.contract.type ?? run.contractType ?? (run.approval?.contract ? "shared" : undefined);
}

export function createPortfolioPanel(options, record) {
  const panel = node("section", undefined, "energy-database-panel");
  panel.setAttribute("aria-label", "方案比选与审定");
  const header = node("header", undefined, "energy-database-panel-header");
  const actions = node("div", undefined, "energy-database-actions");
  const launch = button("让 Agent 准备组合比选", async () => {
    try { await options.launchPortfolio(record); }
    catch (error) { notify(error.message, true); }
  }, "energy-button energy-primary");
  const reload = button("刷新记录", () => void refresh());
  const importOutcomes = button("导入历史客户答复", () => openHistoricalOutcomes());
  const calibration = button("校准验收", () => void openCalibration());
  const diagnosis = button("历史诊断案例", () => openDiagnosisCases());
  importOutcomes.hidden = true;
  calibration.hidden = true;
  diagnosis.hidden = true;
  actions.append(launch, reload, importOutcomes, calibration, diagnosis);
  header.append(node("h2", "方案比选与审定"), actions);
  const status = node("p", undefined, "energy-database-status");
  status.setAttribute("role", "status");
  status.hidden = true;
  const content = node("div", undefined, "energy-database-scroll");
  const history = node("div", undefined, "energy-database-actions");
  const detail = node("section");
  content.append(history, detail);
  panel.append(header, status, content);
  let active = "", sequence = 0;

  function notify(message = "", failure = false) {
    status.hidden = !message;
    status.textContent = message;
    status.classList.toggle("energy-database-error", failure);
  }

  async function refresh(id = active) {
    const current = ++sequence;
    launch.disabled = !options.canInteract(record);
    for (const action of [importOutcomes, calibration, diagnosis]) {
      action.hidden = !options.canRecordCustomerOutcome?.(record);
      action.disabled = !options.canInteract(record);
    }
    reload.disabled = true;
    notify("正在读取比选记录…");
    try {
      const { items } = await options.request(record, resource);
      if (current !== sequence) return;
      history.replaceChildren();
      if (!items.length) {
        active = "";
        notify();
        detail.replaceChildren(node("p", "暂无比选记录。签认基线与措施方向后，让 Agent 使用经过核定的档位准备比选。", "energy-database-muted"));
        return;
      }
      active = items.find(item => item.id === id)?.id ?? items[0].id;
      const selector = node("select", undefined, "energy-modal-input");
      selector.setAttribute("aria-label", "方案比选记录");
      for (const item of items) {
        const label = [item.projectName, `基线 ${item.baselineVersion}`, item.status === "approved" ? (item.approvalScope === "financial" ? "财务已复核" : "技术已审定 · 财务待核") : "待复核", item.createdAt?.slice(0, 10)].filter(Boolean).join(" · ");
        const option = node("option", label);
        option.value = item.id;
        selector.append(option);
      }
      selector.value = active;
      selector.addEventListener("change", () => void refresh(selector.value));
      history.append(selector);
      const response = await options.request(record, resource, { id: active });
      if (current !== sequence) return;
      notify();
      render(response.run ?? response);
    } catch (error) { if (current === sequence) notify(error.message, true); }
    finally { if (current === sequence) reload.disabled = false; }
  }

  function render(run) {
    const review = run.review;
    const reviewed = run.approval?.scope === "financial";
    const canExport = reviewed || Boolean(run.approval?.contract?.years);
    const heading = node("div", undefined, "energy-database-actions");
    heading.append(node("h3", run.projectName), node("span", `基线 ${run.baseline.version} · 方案版本 ${run.revision}`));
    if (run.approval) {
      const download = button(reviewed ? "下载审定报告与测算表" : "下载报告与 Excel 五表", async () => {
        download.disabled = true;
        try { await options.downloadPortfolio(record, run.id); }
        catch (error) { notify(error.message, true); }
        finally { download.disabled = false; }
      }, "energy-button energy-primary");
      download.disabled = !canExport || !options.canInteract(record);
      if (!reviewed) download.title = "筛选草案 · 财务待核";
      heading.append(download);
      if (run.approval.scope === review.decision?.scope && review.decision?.status === "evaluated" &&
          options.canRecordCustomerOutcome?.(record)) {
        const recordOutcome = button("客户选择记录", () => void openCustomerOutcome(run));
        recordOutcome.disabled = !options.canInteract(record);
        heading.append(recordOutcome);
      }
    }
    detail.replaceChildren(heading, node("p", run.approval
      ? `已审定 ${run.approval.candidateId} · ${run.approval.reviewer} · ${run.approval.reason}` : "规则排序供工程师审定。", "energy-database-muted"));
    const basis = run.financialReview?.contract;
    detail.append(node("p", `合同类型 · ${contractLabels[contractType(run)] ?? "待核"}`, "energy-database-muted"));
    detail.append(node("p", basis ? `合同依据 ${basis.sourceId} · 按完整现金流复核入围方案` :
      "筛选草案 · 财务待核。初筛按年净收益估算，正式审定需补充合同与造价依据。", "energy-database-muted"));
    if (run.approval && !canExport) detail.append(node("p", "该审定记录的适用合同条款待核，联合出件待核。", "energy-database-muted"));
    if (review.decision) detail.append(showDecision(review.decision));

    if (review.objectives?.length) {
      const primary = review.objectives.find(goal => goal.code === review.preference?.orientation);
      if (primary) detail.append(node("p", `本次排序目标 · ${primary.label}`, "energy-database-muted"));
      detail.append(table(["目标", "可比方案", "优选", "指标值", "并列", "取舍依据"], review.objectives.map(goal => {
        const unit = goal.code.endsWith("irr") ? "%" : goal.code.endsWith("payback") ? " 年" : goal.code === "carbon" ? " tCO₂e/年" : goal.code === "balanced" ? " 分" : " 元";
        return [goal.label, String(goal.comparable), goal.candidateId ?? "—", goal.value == null ? "—" : format(goal.value, unit === " 元") + unit,
          goal.ties.length > 1 ? goal.ties.join("、") : "—", goal.reason];
      })));
    }
    if (review.ranking.length) detail.append(table(["候选", "取向与构成", "投资（元）", "年运维（元）", "年净收益（元）", "节电 / 水 / 气 / 热", "年减碳（t）", "初筛 NPV（元）", "初筛回收期（年）", "财务复核", "规则排名", "来源编号", "审定"],
      review.ranking.map(candidate => {
        const row = candidate.metrics;
        const sign = run.approval?.candidateId === candidate.id ? "已审定" : run.approval ? "备选" : button("选择并审定", () => openApproval(run, candidate));
        const finance = candidate.financialReview;
        const blocked = Boolean(run.financialReview && finance?.status !== "verified");
        if (sign instanceof HTMLElement) sign.disabled = blocked || !options.canInteract(record);
        const summary = finance?.status === "verified"
          ? [`总投资 ${format(finance.totalInvestment, true)} 元`, `项目 NPV ${format(finance.projectNpv, true)} 元`,
            `资本金 NPV ${format(finance.equityNpv, true)} 元`, `全投资 IRR ${finance.projectIrr == null ? "—" : format(finance.projectIrr) + "%"}`, `资本金 IRR ${finance.equityIrr == null ? "—" : format(finance.equityIrr) + "%"}`,
            ...(finance.assumptions ?? [])].join(" · ")
          : finance?.issues?.join(" ") || "待核";
        return [candidate.id, `${row.orientations.map(key => orientations[key] ?? key).join("、")} · ${row.measures.map(item => item.name || item.id).join(" + ")}`, format(row.investment, true),
          format(row.annualOperatingCost, true), format(row.annualNetBenefit, true), [row.annualElectricitySavingKwh, row.annualWaterSavingM3, row.annualGasSavingM3, row.annualHeatSavingGj].map(value => format(value)).join(" / "),
          format(row.annualCarbonReductionTons), format(row.npv, true), format(row.paybackYears), summary,
          candidate.rank === null ? "未纳入目标排序" : `${candidate.rank} / ${format(candidate.score)}`, row.sourceIds.join("、"), sign];
      })));
    else detail.append(node("p", "当前记录没有达到约束的候选档位。", "energy-database-muted"));

    const findings = node("div");
    for (const scenario of run.result.scenarios) {
      if (scenario.candidate) continue;
      const status = scenario.status === "infeasible" ? "无解" : "待核";
      findings.append(node("h4", `${orientations[scenario.orientation] ?? scenario.label} · ${status}`));
      if (scenario.conflicts?.conflicts?.length) findings.append(table(["约束", "当前限值", "诊断"], scenario.conflicts.conflicts.map(row => [row.label, format(row.limit), conflictText(row)])));
      for (const note of scenario.conflicts?.notes ?? []) findings.append(node("p", note));
      if (scenario.missingRequired?.length) findings.append(node("p", `待核的必选措施 ${scenario.missingRequired.join("、")}`));
    }
    for (const candidate of review.ranking) {
      const metrics = candidate.metrics;
      findings.append(node("h4", `${candidate.id} · 校验与风险`));
      if (metrics.checks.length) findings.append(table(["约束", "实际", "限值", "结果"], metrics.checks.map(item => [item.label, format(item.value), `${item.relation} ${format(item.limit)}`, item.passed ? "通过" : "未通过"])));
      if (candidate.risk.length) findings.append(table(["档位", "风险", "说明", "证据"], candidate.risk.map(item => [item.tierId, risks[item.level], item.reason, item.sourceId])));
      else findings.append(node("p", "该候选尚无登记的实施风险。", "energy-database-muted"));
      if (metrics.overlaps?.length) findings.append(table(["重复收益编号", "计入档位", "去重档位"], metrics.overlaps.map(item => [item.key, item.countedTierId, item.excludedTierIds.join("、")])));
    }
    if (findings.childNodes.length) detail.append(block("约束、冲突与风险", findings));

    const sensitivity = run.result.sensitivity;
    if (sensitivity) {
      const data = node("div");
      const band = sensitivity.robustness.baselineNpvBand;
      if (band) data.append(node("p", `基准 NPV 区间（元）${format(band.min, true)} 至 ${format(band.max, true)}`));
      const payback = sensitivity.robustness.baselinePaybackBand;
      if (payback) data.append(node("p", `基准回收期区间（年）${format(payback.min)} 至 ${format(payback.max)}`));
      data.append(table(["扰动", "方案变化", "场景最优档位", "基准 NPV（元）", "基准回收期（年）"], sensitivity.cases.map(item => [
        `${parameters[item.parameter] ?? item.parameter} ${item.basis === "relative_change" && item.value > 0 ? "+" : ""}${item.value}%`, transitions[item.transition] ?? item.transition,
        item.best?.tierIds.join(" + "), format(item.baseline.npv, true), format(item.baseline.paybackYears),
      ])));
      for (const item of sensitivity.skipped) data.append(node("p", `${parameters[item.parameter] ?? item.parameter}待核 · ${item.reason}`));
      const water = sensitivity.waterPriceBreakEven;
      if (water) for (const [label, value] of [["NPV 转正临界水价", water.npv], ["回收期达标临界水价", water.payback]]) {
        data.append(node("p", value.pricePerM3 == null ? `${label} · ${value.reason ?? "待核"}` : `${label} ${format(value.pricePerM3)} 元/m³`));
      }
      detail.append(block("敏感性分析", data));
    }
    const pending = run.result.excludedTiers ?? [];
    if (pending.length) detail.append(block("待核档位", table(["档位", "措施方向", "缺少资料"], pending.map(item => [item.id, item.measureId, item.missing.join("、")]))));
    const provenance = run.baseline.projectData.fields.filter(item => item.evidenceSource).map(item => [item.label, `${item.value} ${item.unit ?? ""}`, item.evidenceSource, item.sourceDate, item.kind]);
    for (const [id, source] of Object.entries(run.coefficientTable.sourceCatalog)) provenance.push([id, "", source, "", "登记编号"]);
    if (provenance.length) detail.append(block("基线与资料来源", table(["项目", "核定值", "资料来源", "日期", "类型"], provenance)));
  }

  function openApproval(run, candidate) {
    if (!options.canInteract(record)) return;
    const form = node("form", undefined, "energy-database-form");
    const reason = field("审定理由", { type: "textarea", required: true, maxLength: 1200 });
    form.append(node("p", `确认采用 ${candidate.id} · ${candidate.metrics.measures.map(item => item.name || item.id).join(" + ")}`), reason.container);
    const originalTarget = run.portfolio.constraints.minElectricitySavingKwh;
    const economy = candidate.metrics.orientations.every(item => item === "economy") && originalTarget !== undefined
      && candidate.metrics.annualElectricitySavingKwh < originalTarget;
    const accept = field("确认采用降低后的节电目标", { type: "checkbox", required: economy });
    if (economy) form.append(accept.container);
    const resolutions = candidate.risk.filter(item => item.level === "blocking").map(item => {
      const action = field("处置说明", { type: "textarea", required: true, maxLength: 1200 });
      const proof = field("处置来源编号", { required: true });
      form.append(node("h4", `${item.tierId} · ${item.reason}`), action.container, proof.container);
      return { item, action, proof };
    });
    const share = field("确认的服务方分享比例（%）", { type: "number", min: 0, max: 100, step: "any" });
    const investment = field("服务方合同投资（元）", { type: "number", min: 0, step: "any" });
    const years = field("合同年数", { type: "number", min: 1, max: 40, step: 1 });
    const proof = field("合同来源编号");
    const sharedTerms = node("fieldset", undefined, "energy-database-block");
    sharedTerms.append(node("legend", "效益分享条款"), node("p", "留空时读取签认基线中的合同资料。缺少分享依据时，仅保存技术审定。", "energy-database-muted"),
      share.container, investment.container, years.container, proof.container);
    const recordedType = contractType(run);
    const selection = node("select", undefined, "energy-modal-input");
    selection.name = "contractType";
    const account = node("div");
    if (recordedType) form.append(node("p", `合同类型 · ${contractLabels[recordedType]}`, "energy-database-muted"));
    else {
      const label = node("label", "合同类型", "energy-database-field");
      for (const [value, text] of [["", "待核"], ...Object.entries(contractLabels)]) {
        const option = node("option", text);
        option.value = value;
        selection.append(option);
      }
      label.append(selection);
      form.append(label);
    }
    const selectedType = () => recordedType ?? selection.value;
    const showTerms = () => {
      if (run.financialReview) account.replaceChildren(node("p", "沿用财务复算采用的签认合同与报价。", "energy-database-muted"));
      else if (selectedType() === "shared") account.replaceChildren(sharedTerms);
      else if (selectedType() === "entrusted") account.replaceChildren(node("p", "本次保存技术审定。财务复算需要签认托管费用、覆盖范围和原运维支出。", "energy-database-muted"));
      else account.replaceChildren(node("p", "合同类型待核时，可先保存技术审定。", "energy-database-muted"));
    };
    selection.addEventListener("change", showTerms);
    showTerms();
    form.append(account);
    const submit = button("确认审定并保存", null, "energy-button energy-primary");
    submit.type = "submit";
    form.append(submit);
    const error = node("p", undefined, "energy-database-status energy-database-error");
    error.setAttribute("role", "alert");
    error.hidden = true;
    form.append(error);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const type = selectedType();
      const provideTerms = !run.financialReview && type === "shared" && [share, investment, years, proof].some(item => item.input.value.trim());
      if (provideTerms && (!share.input.value.trim() || !proof.input.value.trim() || !years.input.value.trim())) {
        error.textContent = "填写合同年数、分享比例和来源编号后再审定。";
        error.hidden = false;
        return;
      }
      submit.disabled = true;
      error.hidden = true;
      try {
        await options.request(record, `${resource}/approve`, {}, { id: run.id, revision: run.revision, candidateId: candidate.id,
          reason: reason.input.value.trim(), ...(type && { contractType: type }), ...(economy && { acceptEconomyConstraints: accept.input.checked }),
          riskResolutions: resolutions.map(({ item, action, proof }) => ({ riskId: item.id, reason: action.input.value.trim(), sourceId: proof.input.value.trim() })),
          ...(provideTerms && { contract: { companySharePct: Number(share.input.value), sourceId: proof.input.value.trim(),
            ...(investment.input.value.trim() && { companyInvestment: Number(investment.input.value) }),
            ...(years.input.value.trim() && { years: Number(years.input.value) }) } }) });
        options.closeModal();
        await refresh(run.id);
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
      } finally { submit.disabled = false; }
    });
    options.openModal("工程师审定", form);
    reason.input.focus();
  }

  function feedbackDownload(title, view, params) {
    const control = button(title, async () => {
      if (!options.canInteract(record) || !options.canRecordCustomerOutcome?.(record)) return;
      control.disabled = true;
      try { await options.downloadFeedbackView(record, resource + "/" + view, params); }
      catch (error) { notify(error.message, true); }
      finally { control.disabled = false; }
    });
    return control;
  }

  async function openCalibration() {
    if (!options.canInteract(record) || !options.canRecordCustomerOutcome?.(record)) return;
    const owner = sequence;
    const modal = node("div");
    const feedback = node("p", "正在读取校准验收结果…", "energy-database-status");
    feedback.setAttribute("role", "status");
    modal.append(feedback);
    options.openModal("决策校准验收", modal);
    try {
      const current = () => owner === sequence && modal.isConnected && options.canInteract(record) && options.canRecordCustomerOutcome?.(record);
      const render = ({ groups, policy }) => {
        if (!current()) return;
        const controls = policy ? [showPolicies(policy, async body => {
          if (!current()) return;
          render(await options.request(record, resource + "/policy-control", { workspace: record.workspace }, body));
        })] : [];
        if (options.downloadFeedbackView) controls.push(feedbackDownload("下载校准与策略记录", "calibration"),
          feedbackDownload("下载项目学习样本", "samples"), feedbackDownload("下载跨项目反馈统计", "feedback-signals"));
        modal.replaceChildren(...controls, showCalibration(groups));
      };
      render(await options.request(record, resource + "/calibration"));
    } catch (error) {
      if (owner !== sequence || !modal.isConnected) return;
      feedback.textContent = error.message;
      feedback.classList.add("energy-database-error");
    }
  }

  function openDiagnosisCases() {
    if (!options.canInteract(record) || !options.canRecordCustomerOutcome?.(record)) return;
    const owner = sequence;
    const form = node("form", undefined, "energy-database-form");
    const controls = node("div", undefined, "energy-database-form-row");
    const query = field("问题、证据或措施方向", { maxLength: 300 });
    const building = field("建筑类型", { maxLength: 80 });
    building.input.placeholder = "例如医院";
    controls.append(query.container, building.container);
    const measured = node("input");
    measured.type = "checkbox";
    const measuredLabel = node("label");
    measuredLabel.append(measured, " 仅显示有整套方案实测的案例");
    const search = button("检索案例", null, "energy-button energy-primary");
    search.type = "submit";
    const actions = node("div", undefined, "energy-modal-actions");
    actions.append(search);
    const feedback = node("p", undefined, "energy-database-status");
    feedback.setAttribute("role", "status");
    const results = node("div");
    form.append(controls, measuredLabel, actions, feedback, results);
    form.addEventListener("submit", event => { event.preventDefault(); void load(); });
    options.openModal("历史诊断案例", form);
    void load();

    function current() {
      return owner === sequence && form.isConnected && options.canInteract(record) && options.canRecordCustomerOutcome?.(record);
    }

    async function load() {
      if (search.disabled || !current()) return;
      const q = query.input.value.trim();
      const buildingType = building.input.value.trim();
      const params = { ...(q && { q }), ...(buildingType && { buildingType }), ...(measured.checked && { measuredOnly: "1" }) };
      search.disabled = true;
      feedback.textContent = "正在检索历史审定案例…";
      feedback.classList.remove("energy-database-error");
      results.replaceChildren();
      try {
        const { basis, items, total } = await options.request(record, `${resource}/diagnosis-cases`, params);
        if (!current()) return;
        if (basis !== "historical_project_examples") throw new Error("案例来源暂无法核实。");
        feedback.textContent = items.length ? `找到 ${total} 个案例，当前显示 ${items.length} 个。` : "没有匹配的已签认历史诊断案例。";
        const cards = items.map(historicalCase);
        if (cards.length) cards[0].open = true;
        results.append(...cards);
      } catch (error) {
        if (!current()) return;
        feedback.textContent = error.message;
        feedback.classList.add("energy-database-error");
      } finally {
        search.disabled = false;
      }
    }
  }

  function openHistoricalOutcomes() {
    if (!options.canInteract(record) || !options.canRecordCustomerOutcome?.(record)) return;
    const owner = sequence;
    const form = node("form", undefined, "energy-database-form");
    const file = field("当前任务的客户答复 JSON", { type: "file", required: true });
    file.input.accept = ".json,application/json";
    const preview = button("校验记录", null);
    preview.type = "submit";
    const apply = button("导入已校验记录", () => void submit("apply"), "energy-button energy-primary");
    apply.disabled = true;
    const feedback = node("p", undefined, "energy-database-status");
    feedback.setAttribute("role", "status");
    const details = node("div");
    form.append(node("p", '每条答复须包含 "origin": "actual" 及真实凭证编号。禁止提交模拟或评测数据。'), file.container, preview, apply, feedback, details);
    let observations;
    let busy = false;

    file.input.addEventListener("change", () => {
      observations = undefined;
      apply.disabled = true;
      feedback.textContent = "";
      details.replaceChildren();
    });
    form.addEventListener("submit", event => { event.preventDefault(); void submit("preview"); });

    async function submit(mode) {
      if (busy || owner !== sequence || !options.canInteract(record) || !options.canRecordCustomerOutcome?.(record)) return;
      busy = preview.disabled = apply.disabled = file.input.disabled = true;
      feedback.textContent = "";
      feedback.classList.remove("energy-database-error");
      details.replaceChildren();
      try {
        if (mode === "preview") {
          const chosen = file.input.files?.[0];
          if (!chosen || chosen.size > 256 * 1024) throw new Error("请选择不超过 256 KB 的 JSON 文件。");
          try { observations = JSON.parse(await chosen.text()); }
          catch { throw new Error("无法读取所选文件中的 JSON。"); }
          if (!Array.isArray(observations)) throw new Error("文件须包含客户答复记录数组。");
        }
        if (!observations || owner !== sequence || !options.canInteract(record) || !form.isConnected) return;
        const result = await options.request(record, `${resource}/customer-outcome-import`, {}, { mode, observations });
        if (owner !== sequence || !form.isConnected) return;
        feedback.textContent = mode === "preview"
          ? `可导入 ${result.ready} 项，已登记 ${result.alreadyRecorded} 项，需修正 ${result.rejected} 项。`
          : `已导入 ${result.imported} 项，已登记 ${result.alreadyRecorded} 项，需修正 ${result.rejected} 项。`;
        const failures = result.results.filter(item => item.status === "rejected");
        if (failures.length) {
          details.append(table(["记录", "需修正"], failures.map(item => [String(item.row), item.message ?? "证据未通过校验"])));
        }
        apply.disabled = mode !== "preview" || !result.canApply || !result.ready;
      } catch (error) {
        feedback.textContent = error.message;
        feedback.classList.add("energy-database-error");
      } finally {
        busy = preview.disabled = file.input.disabled = false;
      }
    }
    options.openModal("导入历史客户答复", form);
  }

  async function openCustomerOutcome(run) {
    const resourcePath = `${resource}/customer-outcome`;
    const owner = sequence;
    try {
      const { outcome } = await options.request(record, resourcePath, { id: run.id });
      if (owner !== sequence || !options.canInteract(record)) return;
      if (outcome) {
        const summary = node("p",
          `${outcome.accepted ? "接受" : "拒绝"} ${outcome.candidateId} · ${new Date(outcome.observedAt).toLocaleString("zh-CN")} · ${outcome.sourceRef} · 最终候选 ${outcome.accepted ? outcome.candidateId : outcome.selectedCandidateId ?? "未明确"}`);
        if (options.downloadFeedbackView) summary.append(feedbackDownload("下载客户选择记录", "customer-outcome", { id: run.id }));
        options.openModal("客户选择记录", summary);
        return;
      }
      const form = node("form", undefined, "energy-database-form");
      const candidate = run.review.decision.result.choice;
      form.append(node("p", `仅记录客户对已呈交方案 ${candidate} 的真实答复。请核对凭证，禁止提交模拟数据。`));
      const selectionLabel = node("label", "客户答复", "energy-database-field");
      const selection = node("select", undefined, "energy-modal-input");
      for (const [value, label] of [["", "请选择"], ["accepted", "接受"], ["rejected", "拒绝"]]) {
        const option = node("option", label);
        option.value = value;
        selection.append(option);
      }
      selection.required = true;
      selectionLabel.append(selection);
      const selectedLabel = node("label", "另选候选（如已明确）", "energy-database-field");
      const selected = node("select", undefined, "energy-modal-input");
      for (const value of ["", ...run.review.ranking.map(item => item.id).filter(id => id !== candidate)]) {
        const option = node("option", value || "未登记");
        option.value = value;
        selected.append(option);
      }
      selectedLabel.append(selected);
      selectedLabel.hidden = true;
      selection.addEventListener("change", () => { selectedLabel.hidden = selection.value !== "rejected"; });
      const when = field("实际答复时间", { type: "datetime-local", required: true });
      const source = field("核实的客户答复证据编号", { required: true, maxLength: 200 });
      const submit = button("保存客户选择", null, "energy-button energy-primary");
      submit.type = "submit";
      const error = node("p", undefined, "energy-database-error");
      error.setAttribute("role", "alert");
      form.append(selectionLabel, selectedLabel, when.container, source.container, submit, error);
      form.addEventListener("submit", async event => {
        event.preventDefault();
        const observedAt = new Date(when.input.value);
        if (!selection.value || !source.input.value.trim() || !Number.isFinite(observedAt.getTime())) {
          error.textContent = "请填写客户答复、实际时间和证据编号。";
          return;
        }
        submit.disabled = true;
        error.textContent = "";
        try {
          await options.request(record, resourcePath, {}, { origin: "actual", id: run.id, fingerprint: run.fingerprint, candidateId: candidate,
            accepted: selection.value === "accepted", observedAt: observedAt.toISOString(), sourceRef: source.input.value.trim(),
            ...(selection.value === "rejected" && selected.value && { selectedCandidateId: selected.value }) });
          options.closeModal(form);
          if (owner === sequence) notify("客户选择已登记。");
        } catch (failure) {
          error.textContent = failure.message;
        } finally { submit.disabled = false; }
      });
      options.openModal("登记客户选择", form);
      selection.focus();
    } catch (failure) {
      if (owner === sequence) notify(failure.message, true);
    }
  }

  return { panel, refresh };
}
