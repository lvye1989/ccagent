import { utils, write } from "xlsx";
import { EnergyError } from "./energy-error.js";
import type { Archive, RsiAnalysis } from "./office-rsi-analysis.js";
import type { OfficeProjectExecution } from "./office-project-execution.js";

type Cell = string | number | boolean | null | undefined;
const tabNames: Record<string, string> = {
  "customer-choice": "客户选择", "parameter-reviews": "参数审核", "project-outcomes": "项目实绩",
  "mv-settlement": "核验结算", "decision-calibration": "决策校准", "project-samples": "项目学习样本",
  "feedback-signals": "反馈统计", "rsi-samples": "跨项目样本", "rsi-actuals": "跨项目实绩", "rsi-analysis": "效果评估",
};
const labels: Record<string, string> = {
  decisions: "方案决策", settlements: "签认核验", customer: "客户答复", financial: "财务实绩", outcome: "结果",
  items: "明细", history: "历史", groups: "分组", policy: "策略", versions: "签认版本", projects: "项目",
  engineering: "工程审定", measured: "核验实测", lines: "表计", sourceRef: "凭证编号", observedAt: "答复时间",
  candidateId: "候选编号", selectedCandidateId: "另选候选", finalCandidateId: "最终候选", accepted: "接受推荐",
  schemeId: "方案编号", projectId: "项目键", projectIds: "关联项目", runId: "运行编号", relatedRunId: "关联方案或运行",
  kind: "类别", evidence: "证据", input: "输入", decision: "预测", correction: "修正", confidence: "置信度",
  origin: "来源", amount: "金额", metric: "指标", sourceDate: "凭证日期", version: "版本", at: "记录时间",
  periodStart: "期间开始", periodEnd: "期间结束", revision: "修订", id: "编号", snapshot: "快照",
};

export function rsiWorkbook(name: string, data: unknown, analysis?: RsiAnalysis) {
  const book = utils.book_new();
  const overflow: Cell[][] = [];
  const large = () => new EnergyError("工作簿过大，请按项目或样本类型分批下载。", 413, "ENERGY_RSI_EXCEL_SIZE");
  let cells = 0;
  function sheet(title: string, headings: string[], rows: Cell[][], percent: number[] = []) {
    if (rows.length >= 1048576 || headings.length > 16384 || (cells += (rows.length + 1) * headings.length) > 2000000) throw large();
    // Only primitives reach SheetJS. In particular, uploaded objects cannot define formula cells.
    const table = utils.aoa_to_sheet([headings, ...rows]);
    table["!cols"] = headings.map((heading, i) => ({
      wch: Math.min(58, Math.max(14, heading.length * 2 + 3, ...rows.slice(0, 60).map(row => {
        const value = row[i];
        return typeof value === "string" ? value.slice(0, 60).replace(/[^\x00-\x7f]/gu, "xx").length + 2 : 0;
      }))),
    }));
    table["!autofilter"] = { ref: table["!ref"]! };
    for (const c of percent) for (let r = 1; r <= rows.length; r++) {
      const cell = table[utils.encode_cell({ r, c })];
      if (cell?.t === "n") cell.z = "0.00%";
    }
    utils.book_append_sheet(book, table, title);
  }
  function value(input: unknown, title: string, row: number, column: string): Cell {
    if (input == null || typeof input === "number" || typeof input === "boolean") return input;
    const text = typeof input === "string" ? input : JSON.stringify(input);
    if (text.length <= 32000) return text;
    const ref = title + "!" + row + "/" + column;
    for (let start = 0, part = 1; start < text.length; part++) {
      let end = Math.min(start + 30000, text.length);
      if (/[\ud800-\udbff]/u.test(text[end - 1]!)) end--;
      overflow.push([ref, part, text.slice(start, end)]);
      start = end;
    }
    return "详见长字段 " + ref;
  }
  function records(title: string, list: unknown[]) {
    const rows = list.map(item => item && typeof item === "object" && !Array.isArray(item)
      ? item as Record<string, unknown> : { value: item } as Record<string, unknown>);
    const keys = [...new Set(rows.flatMap(row => Object.keys(row)))];
    if (!keys.length) keys.push("记录");
    if (keys.length * rows.length > 2000000) throw large();
    sheet(title, keys.map(key => labels[key] ?? key), rows.map((row, i) => keys.map(k => value(row[k], title, i + 2, k))));
  }
  function metering(rows: Cell[][], amounts: Cell[][]) {
    sheet("分项实测", ["项目键","方案","核验记录","来源","开始","结束","介质","单位","调整基线","实测用量","节约量","结算净收益（元，整期）"], rows);
    sheet("财务凭证", ["项目键","方案","核验记录","开始","结束","类型","金额","币种","凭证日期","凭证编号或摘要"], amounts);
  }
  const title = tabNames[name] ?? "回流数据";
  if (analysis) {
    const { coverage, metrics, rows, customer, suggestions } = analysis;
    const projects = new Map(analysis.projects.map(p => [p.projectId, "title" in p ? String(p.title) : p.taskId]));
    sheet("效果概览", ["项目", "数值或说明"], [
      ["快照", analysis.snapshot], ["已签认实测期", coverage.periods], ["已登记净收益期", coverage.netVerified],
      ["可比较项", coverage.comparable], ["未比较项", coverage.excluded], ["旧版来源条数", coverage.legacy],
      ["有效答复", customer.count], ["平均预测接受概率", customer.predictedRate], ["实际接受率", customer.acceptedRate],
      ["比较口径", "仅用真实来源。年度要求同一签认版本连续覆盖自然年。偏差为实际减预测，相对偏差分母为预测绝对值。"],
      ["效果口径", "正改善值表示误差下降。客户校准按同批答复比较，年度差额按同版相邻年份比较。仅供复核，不代表因果。"],
      ...(analysis.workflow ? [["工作区策略修订", analysis.workflow.revision], ["策略模式", analysis.workflow.mode],
        ["审核来源摘要", analysis.workflow.source], ["跟踪批次大小", analysis.workflow.batch],
        ["回滚口径", "按独立项目实际答复入账顺序分批。每批采用预测的 Brier 高于原预测时自动回滚。"]] : []),
    ]);
    sheet("指标汇总", ["指标","单位","可比项","未比较","平均偏差","平均绝对误差","平均绝对百分比误差","相邻年对数","平均绝对误差减少量"],
      metrics.map(m => [m.metric,m.unit,m.count,m.skipped,m.bias,m.mae,m.mape,m.repeats,m.errorReduction]), [6]);
    sheet("偏差明细", ["任务","方案编号","候选","年度","指标","单位","预测","实绩或已核验期间合计","偏差","相对偏差","可比性说明","核验记录","项目键"],
      rows.map((r,i) => [projects.get(r.projectId),r.scheme,r.candidate,r.year,r.metric,r.unit,r.predicted,r.actual,r.delta,r.relative,r.reason,
        value(r.sources,"偏差明细",i+2,"核验记录"),r.projectId]), [9]);
    sheet("客户选择", ["任务","方案编号","答复时间","推荐","最终候选","接受推荐","原始概率","采用概率","校准指纹","策略修订","口径","后端","模型","决策版本","排除原因","项目键","隔离组"],
      customer.rows.map(r => [projects.get(r.projectId),r.scheme,r.observedAt,r.recommended,r.selected,r.accepted,r.raw,r.used,r.version,r.revision,
        r.scope,r.backend,r.model,r.policy,r.reason,r.projectId,r.group]), [6,7]);
    const comparisons = [["全部有效答复", customer.all], ["实际应用校准", customer.paired]] as const;
    sheet("校准效果", ["范围","答复数","原始 Brier","采用 Brier","Brier 改善","原始 ECE","采用 ECE"],
      comparisons.map(([label, p]) => [label,p.count,p.before.brier,p.after.brier,p.gain,p.before.ece,p.after.ece]), [5,6]);
    sheet("概率分箱", ["范围","阶段","区间","样本数","平均概率","实际接受率"],
      comparisons.flatMap(([label,p]) => [p.before,p.after].flatMap((d,i) => d.bins.map(b =>
        [label,i ? "采用" : "原始",b.range,b.count,b.meanPredicted,b.observedRate]))), [4,5]);
    sheet("版本评估", ["口径","后端","模型","决策版本","工作区修订","同批答复数","原始 Brier","采用 Brier","Brier 改善"],
      customer.releases.map(r => [r.scope,r.backend,r.model,r.policy,r.revision,r.count,r.before,r.after,r.gain]));
    sheet("改进建议", ["主题","依据","建议复核动作"], suggestions.map(s => [s.topic,s.evidence,s.action]));
    const flow = analysis.workflow;
    if (flow) {
      const statuses = { approved: "已通过", rejected: "已驳回", applied: "生效跟踪中", completed: "人工已完成", revoked: "已撤销", rolled_back: "已回滚" };
      const actions = { approve: "通过", reject: "驳回", apply: "应用", complete: "完成", revoke: "撤销", rollback: "人工回滚", auto_rollback: "自动回滚" };
      sheet("审核与应用", ["建议编号","范围","类别","分组","主题","依据","建议","状态","比较数","原 Brier","候选 Brier","审核依据快照","当前可应用","分组摘要","只读记录"],
        [...flow.pending.map(r => ({ ...r, status: null, source: flow.source, canApply: false, readOnly: false })), ...flow.history].map(r => [r.id,r.projectId ?? "工作区",r.kind,r.label,r.topic,r.evidence,r.action,
          r.status ? statuses[r.status] : "待审核",r.comparison?.count,r.comparison?.baseline,r.comparison?.applied,
          r.source,r.canApply,r.group,r.readOnly]));
      sheet("操作与回滚", ["建议编号","修订","时间（UTC）","动作","操作人摘要","依据"],
        flow.history.flatMap(r => r.events.map(e => [r.id,e.revision,e.at,actions[e.action],e.actor ?? "系统",e.note])));
      sheet("策略跟踪", ["建议编号","分组","状态","新增答复","每批数量","原策略 Brier","应用后 Brier","改善量"],
        flow.history.filter(r => r.tracking).map(r => {
          const t = r.tracking!;
          return [r.id,r.label,statuses[r.status],t.count,flow.batch,t.baseline,t.applied,
            t.baseline !== null && t.applied !== null ? t.baseline - t.applied : null];
        }));
      sheet("跟踪样本", ["建议编号","方案","比选时间","答复时间","原预测","采用预测","实际接受"],
        flow.observations.map(o => [o.id,o.scheme,o.issuedAt,o.observedAt,o.baseline,o.applied,o.observed]), [4,5]);
    }
    const source = data as Archive;
    records("项目索引", source.projects);
    records("分析源记录", source.items);
  } else {
    const summary: Cell[][] = [];
    const tables: [string, unknown[]][] = [];
    for (const [key, field] of Object.entries(data as Record<string, unknown>)) {
      if (Array.isArray(field)) {
        const tab = (labels[key] ?? key).slice(0, 31);
        tables.push([tab, field]);
        summary.push([tab + "（条）", field.length]);
      } else summary.push([labels[key] ?? key, value(field,title,summary.length+2,key)]);
    }
    sheet(title, ["字段","数据"], summary);
    for (const [tab, list] of tables) records(tab, list);
  }
  if (analysis || name === "rsi-actuals" || name === "rsi-samples") {
    const meters: Cell[][] = [], amounts: Cell[][] = [];
    for (const row of (data as Archive).items) {
      const ids = [row.projectIds[0], row.relatedRunId, row.runId];
      if (row.kind === "settlement") {
        const result = row.outcome as { periodStart: string; periodEnd: string; netBenefit: number | null;
          savings: { commodity: string; unit: string; quantity: number; adjustedBaseline: number; measuredConsumption: number }[] };
        result.savings.forEach((s,i) => meters.push([...ids,row.origin,result.periodStart,result.periodEnd,s.commodity,s.unit,
          s.adjustedBaseline,s.measuredConsumption,s.quantity,i === 0 ? result.netBenefit : null]));
      } else if (row.kind === "financial") {
        const { periodStart, periodEnd } = row.input as { periodStart: string; periodEnd: string };
        const actual = row.outcome as { metric: string; amount: number; currency: string; sourceDate: string; sourceRef: string };
        amounts.push([...ids,periodStart,periodEnd,actual.metric === "netBenefit" ? "项目实际净收益" : "服务方实际回款",
          actual.amount,actual.currency,actual.sourceDate,actual.sourceRef]);
      }
    }
    metering(meters, amounts);
  }
  if (name === "project-outcomes") {
    const meters: Cell[][] = [], amounts: Cell[][] = [];
    const bundle = data as Awaited<ReturnType<OfficeProjectExecution["outcomeBundle"]>>;
    for (const { meter, financial, origin } of bundle.settlements) {
      const ids = [null, meter.schemeId, meter.id];
      const result = meter.result;
      result.lines.forEach((line,i) => meters.push([...ids,origin,result.periodStart,result.periodEnd,line.commodity,line.unit,
        line.adjustedBaseline,line.measuredConsumption,line.savings,i === 0 ? result.settlement.netBenefit : null]));
      for (const a of financial) amounts.push([...ids,a.periodStart,a.periodEnd,a.metric === "netBenefit" ? "项目实际净收益" : "服务方实际回款",
        a.amount,a.currency,a.sourceDate,a.sourceRef]);
    }
    metering(meters, amounts);
    sheet("客户答复", ["方案","项目名称","推荐","接受推荐","最终候选","实际答复时间","凭证编号","来源"],
      bundle.decisions.map(({ schemeId,projectName,customer: c }) =>
        [schemeId,projectName,c?.candidateId,c?.accepted,c?.finalCandidateId,c?.observedAt,c?.sourceRef,c?.origin]));
  }
  if (name === "decision-calibration") {
    const policy = (data as { policy: { history: unknown[] } }).policy;
    records("策略变更", policy.history);
  }
  if (overflow.length) sheet("长字段", ["引用","顺序","内容"], overflow);
  return write(book, { type: "buffer", bookType: "xlsx", compression: true }) as Buffer;
}
