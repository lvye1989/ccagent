import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { setImmediate as yieldToIO } from "node:timers/promises";
import { utils, write, type CellObject } from "xlsx";
import { EnergyError } from "./energy-error.js";
import { internalRateReview } from "./finance-math.js";
import { calculateEnergyFinance } from "./finance.js";
import { exportEnergySectionsWord } from "./finance-export.js";
import { verifyOfficeOutputPackage } from "./office-output-package.js";
import { evaluateObjectives, irrReason, type Objective } from "./office-objectives.js";
import { entrustedAnnualServiceFee } from "./office-portfolio-finance.js";
import { verifyStudyNumbers } from "./office-study-checks.js";
import { verifyStudy, type StudyRun } from "./office-study.js";
import { studyFundingSections } from "./office-study-funding.js";
import { reviewStudyTiers, type StudyCandidate } from "./office-study-evaluation.js";
import { enforceReportValidation, validateNamedReportTables, type ReportReviewCheck } from "./report-checklist.js";
import type { PortfolioTier } from "./portfolio-input.js";

type Decision = ReturnType<typeof evaluateObjectives>[number];
type Value = string | number | null | undefined;
const draft = "方案试算草案，尚未签认";
const money = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const format = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const unit: Record<Objective, string> = {
  npv: "元", equity_npv: "元", project_irr: "%", equity_irr: "%", fast_payback: "年",
  discounted_payback: "年", economy: "元", carbon: "tCO₂e/年", balanced: "分",
};
const evidence = { audit: "审计", estimate: "估算", design: "设计", actual: "实测或台账", assumption: "假设" };
const criteria = { npv: "全投资净现值", investment: "总投资", payback: "静态回收期", carbon: "年减碳量", risk: "风险" };
const period = (index: number) => index ? "运营第 " + index + " 年" : "建设期";
const amount = (value: number) => money.format(value) + " 元";
const indicator = (value: number | null, goal: Objective) => value === null ? "不可评价" : unit[goal] === "元"
  ? amount(value) : format.format(value) + (unit[goal] === "%" ? "%" : " " + unit[goal]);
const rate = (value: number | null, flows: number[]) => value ?? irrReason(flows);
const capacity = (tier: PortfolioTier) => tier.capacity === undefined
  ? tier.pv?.capacityKw === undefined ? "待核" : format.format(tier.pv.capacityKw) + " kW"
  : format.format(tier.capacity) + " " + (tier.capacityUnit || "单位待核");
const names = (item: StudyCandidate) => item.metrics.measures.map(m => m.name || m.id).join("、");
const tieText = (ids: string[]) => ids.length > 1 ? "同值候选 " + ids.slice(0, 8).join("、") +
  (ids.length > 8 ? " 等 " + ids.length + " 项" : "") + "，依次按全投资净现值高、总投资低、候选编号小的顺序选择。" : "";
const weights = (run: StudyRun) => Object.entries(run.weights).filter(([, value]) => value)
  .map(([key, value]) => criteria[key as keyof typeof criteria] + " " + value).join("、");

function contractSummary({ input, audit }: StudyRun) {
  if (audit) return "税前自投情景，按业主取得全部节省额估算。未签订的托管合同、未报价的附属工程和未确认的税费不计入本次现金流。";
  const { contract, projectMaintenance } = input.financialReview;
  const fee = input.guarantee ? "节能量保证型，业主保留全部节省并按约定核算差额补偿"
    : input.boundary.startsWith("业主自投 ·") ? "业主自主投资，保留全部节省"
    : contract.type === "shared" ? "效益分享型，服务方分成 " + format.format(contract.companySharePct) + "%"
    : "能源托管型，年托管费 " + amount(entrustedAnnualServiceFee(contract)) + "，基准电费 " + amount(contract.baselinePowerCost)
    + "，其他基准能源费 " + amount(contract.baselineUtilitiesCost);
  return fee + "。首年公共运维费" + (projectMaintenance === undefined ? "未单列" : "为 " + amount(projectMaintenance)) + "。";
}

function boundaries({ input }: StudyRun): [string, string | number, string][] {
  const c = input.portfolio.constraints;
  const effective: [string, number | undefined, string][] = [
    ["总投资上限", c.budget, "元"], ["年最低节电量", c.minElectricitySavingKwh, "kWh"],
    ["年最低节水量", c.minWaterSavingM3, "m³"], ["年最低减碳量", c.minCarbonReductionTons, "tCO₂e"],
    ["静态回收期上限", c.maxPaybackYears, "年"], ["光伏发电消纳上限", c.maxPvGenerationKwh, "kWh/年"],
    ["光伏屋面上限", c.maxPvRoofAreaM2, "m²"], ["光伏容量上限", c.maxPvCapacityKw, "kW"],
  ];
  return [
    ...effective.filter((r): r is [string, number, string] => r[1] !== undefined),
    ...(c.requiredMeasures?.length ? [["必选措施", c.requiredMeasures.join("、"), ""] as [string, string, string]] : []),
    ...(input.portfolio.mutualExclusions ?? []).map(group => ["互斥组 " + group.id, group.tierIds.join("、"), "至多一档"] as [string, string, string]),
  ];
}

function reconciliation(run: StudyRun) {
  const ref = run.reconciliation;
  if (run.audit) return "仅使用本次上传的审计资料与列明的公开参考和假设。资本金按全额自有资金模拟，合同收益须另行核定。";
  if (!ref) return run.input.reference ? "全部档位同时实施的组合未通过筛选，原表数据仅作留存，不能直接与入选方案对账。" : "未提供原表现金流，无法核对原表差异。";
  const current = run.candidates.find(c => c.id === ref.id)!.financialReview;
  const gap = ref.equityIrrDelta;
  return "原表按全部档位组合 " + ref.id + " 核对。原表资本金 IRR 为 " + indicator(ref.equityIrr, "equity_irr") +
    "，复算为 " + indicator(current.equityIrr, "equity_irr") + (gap === null ? "" : Math.abs(gap) < .00005 ? "，两者一致" :
      (gap > 0 ? "，比原表高 " : "，比原表低 ") + format.format(Math.abs(gap)) + " 个百分点") + "。";
}

function tradeoff(goal: Decision, picked: StudyCandidate, byId: Map<string, StudyCandidate>) {
  const next = goal.ranking[1];
  if (!next) return "只有一个方案具备该目标的可比指标。";
  const other = byId.get(next.id)!;
  const difference = (diff: number, label: string, suffix: string) => label + (Math.abs(diff) < 0.00005 ? "相同" :
    (diff > 0 ? "多 " : "少 ") + (suffix === "元" ? money : format).format(Math.abs(diff)) + " " + suffix);
  return "与排名第二的 " + other.id + "（" + names(other) + "，目标值 " + indicator(next.value, goal.code) + "）相比，" +
    [difference(picked.financialReview.totalInvestment - other.financialReview.totalInvestment, "总投资", "元"),
      difference(picked.financialReview.projectNpv - other.financialReview.projectNpv, "全投资净现值", "元"),
      difference(picked.metrics.annualCarbonReductionTons - other.metrics.annualCarbonReductionTons, "年减碳量", "tCO₂e")].join("，") + "。";
}

type RankedOption = Decision["ranking"][number];

function objectiveGap(code: Objective, winner: RankedOption, alternative: RankedOption) {
  const delta = (value: number, suffix: string) => {
    const moneyValue = suffix === "元";
    const number = value > 0 && value < (moneyValue ? 0.005 : 0.00005)
      ? "不足 " + (moneyValue ? "0.01" : "0.0001") : (moneyValue ? money : format).format(value);
    return number + " " + suffix;
  };
  const suffix = unit[code] === "%" ? "个百分点" : unit[code];
  if (winner.value !== alternative.value) {
    const difference = Math.abs(alternative.value - winner.value);
    const direction = code === "economy" ? "总投资高 " : code.endsWith("payback") ? "回收期长 "
      : code === "carbon" ? "年减碳量少 " : code === "balanced" ? "综合评分低 " : code.endsWith("_irr") ? "IRR 低 " : "净现值低 ";
    return direction + delta(difference, suffix);
  }
  const tie = "目标并列，差额 0 " + suffix + "。";
  if (winner.npv !== alternative.npv) return tie + "全投资净现值低 " + delta(winner.npv - alternative.npv, "元");
  if (winner.cost !== alternative.cost) return tie + "全投资净现值相同，总投资高 " + delta(alternative.cost - winner.cost, "元");
  return tie + "全投资净现值和总投资均相同，按编号优先选择 " + winner.id;
}

// Index the first ranked combination per tier. The table has at most one row
// per unselected tier, regardless of how many combinations were evaluated.
function unselectedTiers(run: StudyRun, goal: Decision, byId: Map<string, StudyCandidate>) {
  const winner = goal.ranking[0]!;
  const selected = new Set(byId.get(winner.id)!.metrics.tierIds);
  const others = run.input.portfolio.tiers.filter(t => !selected.has(t.id));
  if (!others.length) return [];
  const best = new Map<string, RankedOption>();
  for (const entry of goal.ranking) {
    for (const id of byId.get(entry.id)!.metrics.tierIds) if (!best.has(id)) best.set(id, entry);
  }
  const reasons = new Map<string, string>();
  for (const { id, missing } of reviewStudyTiers(run.input).excluded) reasons.set(id, "待核项目包括" + missing.join("、"));
  for (const { tierIds, issues } of run.exclusions) {
    if (!issues.length) continue;
    for (const id of tierIds) {
      if (!best.has(id) && !reasons.has(id)) reasons.set(id, "现有约束下无可比组合。相关复核意见包括“" + issues[0] + "”");
    }
  }
  for (const candidate of run.candidates) {
    for (const id of candidate.metrics.tierIds) {
      if (best.has(id)) continue;
      if (goal.code.endsWith("_irr")) reasons.set(id, "未得到可核定的唯一 IRR");
      if (goal.code.endsWith("payback")) reasons.set(id, "测算期内未回收");
      if (goal.code === "balanced") reasons.set(id, "综合评分所需指标不完整");
    }
  }
  const counts = new Map<string, number>();
  for (const { name, id } of run.input.portfolio.tiers) counts.set(name || id, (counts.get(name || id) ?? 0) + 1);
  const rows = others.map(t => {
    const label = t.name && (counts.get(t.name) ?? 0) > 1 ? t.name + "（" + t.id + "）" : t.name || t.id;
    const entry = best.get(t.id);
    return entry ? [label, entry.id + " · " + indicator(entry.value, goal.code), objectiveGap(goal.code, winner, entry)]
      : [label, "—", reasons.get(t.id) ?? "现有约束下无可比组合"];
  });
  return [{ labelShare: 0.3, columns: ["未选档位", "含该档位的最优组合及目标值", "与 " + winner.id + " 的组合差异或未排名原因"], rows }];
}

function measurementPlan(tier: PortfolioTier) {
  const checks: Record<string, [string, string]> = {
    lighting: ["分区核对灯具数量、功率、照度和实际点灯时长", "试装前后记录照度与实测功率，按月复核运行时长"],
    "lighting-panel": ["核对面板灯回路功率、照度与开关时段", "验收留存照度及功率记录，每月核实点灯时长"],
    "lighting-tube": ["按区域核对灯管数量、功率、照度与时长", "验收留存照度及功率记录，每月核实点灯时长"],
    "water-saving": ["区分器具流量与管网漏损，核实计量边界", "抽测末端流量，每月对照水表、人数和夜间漏损记录"],
    rainwater: ["分表计量回用量与自来水补水量，剔除重复节水量", "调试时核验溢流和补水，每月留存降雨与分表读数"],
    "solar-pv": ["分别计量发电、上网及自用电量，购电抵减以实际自用为准", "并网验收核对表计，按月对照逆变器记录及电网账单"],
    "monitoring-platform": ["校验分项表、总表及采集时间，不重复计入节约量", "调试时复核采集与告警，按月归档缺数和补录记录"],
    "transformer-efficiency": ["核验铭牌损耗和产权边界，按相同负载比较损耗", "投运前后记录负载曲线，按月复核电量及运行时数"],
    "heat-source": ["核实逐温段热负荷、配电容量、锅炉出力与切换温度", "分表记录增购电量、燃气与外购热，按相同室温和气象条件复核"],
    "central-ac": ["核对主机和系统供冷量、电耗、部分负荷效率", "按负荷档对照冷量与电表"],
    envelope: ["复测传热系数和保温面积", "按采暖度日与同等室温修正供暖电量"],
    "solar-storage": ["核实弃光与并网合同", "逐时核对充放电、购电、弃光和电池余量"],
    "hot-water": ["核实供水量与温升", "同步计量水量、水温及主辅机电耗"],
    "heat-recovery": ["核对余热温位与负荷同时率", "分表核实换热量、替代电量和辅机电耗"],
    "variable-drive": ["核对风量和水量调节要求", "分档记录运行功率与年时长"],
    "heating-climate-compensation": ["核实热表、收费方式、室温及供回水温度", "供暖季每日留存气温与热量，按月归一后对账"],
    "ac-control": ["核对空调回路电量、设定温度与运行时段", "按月留存电表、室温和天气记录，校正运行工况"],
    "office-control": ["按分项回路核实待机功率与运行时长", "调试时测试启停策略，每月留存分项用电记录"],
  };
  return [tier.name || tier.id, ...(checks[tier.measureId] ?? ["实施前确认分项表计与计量边界", "按月核对原始台账及运行时间"])];
}

function report(run: StudyRun, goal: Decision, byId: Map<string, StudyCandidate>, decisions: Decision[]) {
  const { input } = run;
  const chosen = byId.get(goal.candidateId!)!;
  const { id, metrics: m, financialReview: f } = chosen;
  const { analysisYears, discountRatePct } = input.portfolio.finance;
  const selected = input.portfolio.tiers.filter(t => m.tierIds.includes(t.id));
  const ref = run.reconciliation;
  const sources = new Set([input.baselineSourceId, ...f.sourceIds, input.reference?.sourceId,
    ...run.diagnoses.flatMap(d => d.sourceIds), ...input.portfolio.tiers.flatMap(t => t.sourceIds ?? [])]);
  const rows: Value[][] = selected.map(t => {
    const cost = input.financialReview.costs.find(c => c.tierId === t.id)!;
    return [t.name || t.id, capacity(t), t.investment! - cost.construction, cost.construction, t.investment, t.sourceIds?.join("、")];
  });
  const construction = input.financialReview.costs.reduce((sum, cost) => m.tierIds.includes(cost.tierId) ? sum + cost.construction : sum, 0);
  rows.push(["工程费合计", "", m.investment - construction, construction, m.investment, ""]);
  let project = 0, equity = 0;
  return exportEnergySectionsWord({
    title: input.projectName + "合同能源管理改造方案",
    subtitle: goal.label + "　" + draft,
    footer: draft + "　" + id + "　版本 " + run.fingerprint.slice(0, 12),
    sections: [
      { title: "1  项目现状与测算边界", paragraphs: [
        "按“" + goal.label + "”筛选，建议优先复核 " + id + "（" + names(chosen) + "）。目标值为 " + indicator(goal.value, goal.code) +
          "，总投资 " + amount(f.totalInvestment) + "。",
        input.boundary, contractSummary(run),
        "测算期 " + analysisYears + " 年，折现率 " + format.format(discountRatePct) + "%。" +
          boundaries(run).map(([label, value, suffix]) => label + " " + (typeof value === "number" ? format.format(value) : value) + " " + suffix).join("，") + "。",
      ], tables: [{ columns: ["能源品种", input.year + " 年基准用量", id + " 年预计节约量", "单位"], rows: [
        ["外购电力", input.electricityKwh, m.annualElectricitySavingKwh, "kWh"],
        ["自来水", input.waterM3, m.annualWaterSavingM3, "m³"], ["供热", input.heatGj ?? "待补", m.annualHeatSavingGj, "GJ"],
        ...(input.gasM3 !== undefined || m.annualGasSavingM3 ? [["燃气", input.gasM3 ?? "待补", m.annualGasSavingM3, "m³"]] : []),
      ] }] },
      ...(run.audit ? [{
        title: "1.1  年度账单与用能变化",
        paragraphs: [run.audit.fileName + "，共 " + run.audit.pages + " 页，提取 " + run.audit.evidence.bills.length +
          " 条月度账单。页码按 PDF 的物理页计。", ...run.audit.analysis],
        tables: [{ columns: ["年度", "购电量（kWh）", "电费（元）", "用水量（m³）", "水费（元）"],
          rows: run.audit.evidence.annual.map(y => [String(y.year), y.electricityKwh, y.electricityCost, y.waterM3, y.waterCost]) }],
      }, { title: "1.2  数据冲突与缺项", paragraphs: [...run.audit.evidence.issues, ...run.audit.evidence.missing] }] : []),
      { title: "2  用能分析与待核问题", paragraphs: ["按方向评估改造潜力。计量边界、现场条件和报价均须复核。"],
        tables: [{ columns: ["方向与处理意见", "现状分析与问题", "改造及现场核验措施"], rows: run.diagnoses.map(d =>
          [d.label + "（" + (d.tierIds.some(t => m.tierIds.includes(t)) ? "入选" : d.status === "pending" ? "待核" : "备选") + "）" +
            (d.sourceIds.length ? " 依据 " + d.sourceIds.join("、") : ""), d.problem, d.action]) }] },
      { title: "3  改造措施与投资", paragraphs: [
        "分项工程费 " + amount(m.investment) + "。计入其他建设费用、预备费、建设期利息及流动资金等 " +
          amount(f.totalInvestment - m.investment) + " 后，总投资为 " + amount(f.totalInvestment) + "。",
        "预计每年减碳 " + format.format(m.annualCarbonReductionTons) + " tCO₂e。年毛节约收益 " + amount(m.annualGrossBenefit) +
          "，分项新增年运维费 " + amount(m.annualOperatingCost) + "。合同现金流按约定的收费方式另计。",
        ...m.overlaps.map(overlap => "计量范围 " + overlap.key + " 存在重合，仅计 " + overlap.countedTierId + " 的收益，保留相关档位全部投资及运维费。"),
      ], tables: [{ columns: ["项目", "数量或规模", "设备费（元）", "建安费（元）", "工程费（元）", "依据编号"], rows }] },
      ...studyFundingSections(run, chosen),
      { title: "4  方案比选与取舍", paragraphs: [
        "共枚举 " + run.combinations + " 个非空组合。技术约束排除 " + run.constraintRejected + " 个，边界及财务复核排除 " +
          run.exclusions.length + " 个。通过复核 " + run.candidates.length + " 个，其中本目标可比较 " + goal.comparable + " 个。",
        tieText(goal.ties), tradeoff(goal, chosen, byId),
        ...(f.projectNpv < 0 ? ["此组合的净现值低于维持现状，若无强制改造要求，建议优先核价或暂缓实施。"] : []),
        ...(goal.comparable < run.candidates.length ? [(run.candidates.length - goal.comparable) + " 个组合" +
          (goal.code === "balanced" ? "缺少完整评分指标（包括期内回收期）" : goal.code.endsWith("_irr") ? "没有可核定的唯一 IRR" : "未在测算期内回收") + "，不参与本项排名。"] : []),
        ...(goal.comparable > 5 && !run.audit ? ["下表列前五名，完整排名见综合包的决策依据表。"] : []),
        ...(goal.code === "balanced" ? ["综合评分按同批可比指标的极值归一至百分制，回收期和投资越小越优。各项权重为" + weights(run) + "。"] : []),
      ].filter(Boolean), tables: [{ labelShare: 0.35, columns: ["候选与措施", "目标值（" + unit[goal.code] + "）", "总投资（元）", "全投资 NPV（元）", "年减碳（tCO₂e）"],
        rows: goal.ranking.slice(0, run.audit ? 10 : 5).map(r => {
          const c = byId.get(r.id)!;
          return [r.id + " " + names(c), r.value, r.cost, r.npv, c.metrics.annualCarbonReductionTons];
        }) }, ...unselectedTiers(run, goal, byId)] },
      { title: "4.1  九项目标横向对照", paragraphs: [
        "各目标采用同一批候选和约束，分别排序。缺少必要指标的候选不参加该项目标的排名及评分标准化。",
      ], tables: [{ columns: ["优化目标", "优先复核", "目标值", "可比组合数", "同值组合数"], rows: decisions.map(d =>
        [d.label, d.candidateId ?? "待核", d.candidateId ? indicator(d.value, d.code) : d.reason, d.comparable, d.ties.length]) }] },
      { title: run.audit ? "5  逐年税前现金流与回收" : "5  逐年税后现金流与回收", paragraphs: [
        "全投资净现值（NPV）为 " + amount(f.projectNpv) + "，内部收益率（IRR）为 " + indicator(f.projectIrr, "project_irr") +
          "。资本金 NPV 为 " + amount(f.equityNpv) + "，IRR 为 " + indicator(f.equityIrr, "equity_irr") + "。",
        "全投资静态回收期" + (f.staticPayback === null ? "超出测算期" : "为 " + indicator(f.staticPayback, "fast_payback")) +
          "，动态回收期" + (f.discountedPayback === null ? "超出测算期" : "为 " + indicator(f.discountedPayback, "discounted_payback")) + "。",
        reconciliation(run),
      ], tables: [{ columns: ["期间", "全投资净流量（元）", "全投资累计（元）", "资本金净流量（元）", "资本金累计（元）"],
        rows: f.projectFlows.map((n,i) => [period(i), n, project += n, f.equityFlows[i], equity += f.equityFlows[i]!]) }] },
      ...(run.fees?.length ? [{
        title: "5.1  托管期限与保本年费",
        paragraphs: ["假设覆盖水电、人工及维修，历史均费减年净节约额为年支出。保持历史运维水平不变，年末等额收付，税前保本年费等于年支出加总投资除以年金现值系数。下表净现值假设按历史均费收费，仅供洽谈参考。"],
        tables: [{ columns: ["期限", "预计年支出（元）", "保本年费（元）", "历史均费下 NPV（元）"],
          rows: run.fees.filter(row => row.id === id).map(row => [row.years + " 年", row.expense, row.fee, row.npv]) }],
      }] : []),
      { title: "6  风险与实施核验", paragraphs: [
        ...input.notes, ...f.assumptions,
        "实施前由业主与服务方复核计量范围、分项报价及合同条款，按复核结果重新比选，再由工程和财务人员签认。",
        "施工时分区试点，验收设备规格、运行效果与计量点位。运营期按月对照同口径表计和账单，记录使用强度、气候和运行时间变化，双方核定调整量后再结算。",
        "下表为入选措施的建议核验计划，验收阈值以最终技术协议为准。减碳量应按核定节约量和当期适用排放因子复核，保存因子出处、适用地区及年度。",
      ], tables: [{ columns: ["入选措施", "计量与验收要点", "核验频次与留存记录"], rows: selected.map(measurementPlan) }] },
      { title: "附录 A  主要测算依据", tables: [{ labelShare: 0.24, columns: ["编号与资料性质", "取数位置及依据"],
        rows: input.sources.filter(s => run.audit || sources.has(s.id)).map(s => [s.id + "（" + evidence[s.kind] + "）", s.title]) }] },
      ...(ref ? [{ title: "附录 B  全部档位组合 " + ref.id + " 与原表逐年对账",
        paragraphs: ["金额单位为元。差额为复算值减去原表值。原表核对仅适用于包含全部档位的组合。"],
        tables: [{ columns: ["期间", "原表全投资", "复算全投资", "全投资差额", "原表资本金", "复算资本金", "资本金差额"],
          rows: ref.projectFlows.map((n,i) => {
            const full = byId.get(ref.id)!.financialReview;
            return [period(i), n, full.projectFlows[i], ref.projectDeltas[i], ref.equityFlows[i], full.equityFlows[i], ref.equityDeltas[i]];
          }) }] }] : []),
    ],
  });
}

type Cell = Value | CellObject;
const formula = (f: string, v: number): CellObject => ({ t: "n", v, f });
const width = (text: string) => text.replace(/[^\x00-\x7F]/gu, "xx").length;

function workbook(run: StudyRun, decisions: Decision[], byId: Map<string, StudyCandidate>) {
  const book = utils.book_new();
  const { input, candidates, reconciliation: ref } = run;
  const { portfolio, financialReview: finance } = input;
  book.Props = { Title: input.projectName + "改造方案比选", Subject: draft, Comments: run.fingerprint };
  const tables: { name: string; columns: string[]; rows: Cell[][] }[] = [];
  const reconciliationIssues: ReportReviewCheck[] = [];
  function add(name: string, columns: string[], rows: Cell[][]) {
    tables.push({ name, columns, rows });
    const data = [columns, ...rows];
    const sheet = utils.aoa_to_sheet([]);
    utils.sheet_add_aoa(sheet, data, { origin: "B5" });
    utils.sheet_add_aoa(sheet, [[input.projectName + "　" + draft], [name]], { origin: "B2" });
    const lengths = columns.map((_, col) => data.reduce((w, row) => Math.max(w, Math.min(82,
      typeof row[col] === "string" ? width(row[col] as string) + 5 : 19)), 13));
    sheet["!cols"] = [{ wch: 2 }, ...lengths.map(wch => ({ wch }))];
    sheet["!rows"] = [{ hpt: 10 }, { hpt: 25 }, { hpt: 18 }, { hpt: 8 }, ...data.map(row => ({
      hpt: Math.min(400, 18 * Math.max(1, ...row.map((v, i) => typeof v === "string" ? Math.ceil(width(v) / (lengths[i]! - 4)) : 1))),
    }))];
    if (rows.length) sheet["!autofilter"] = { ref: "B5:" + utils.encode_cell({ r: 4 + rows.length, c: columns.length }) };
    utils.book_append_sheet(book, sheet, name);
  }
  add("目标比选", ["优化目标", "优胜方案", "目标值", "单位", "可比数", "并列最优", "选择依据"], decisions.map(goal =>
    [goal.label, goal.candidateId ?? "无", goal.value, unit[goal.code], goal.comparable, goal.ties.length > 1 ? goal.ties.join("、") : "", goal.reason]));
  const balanced = new Map(decisions.find(g => g.code === "balanced")?.ranking.map(r => [r.id, r.value]));
  add("全部候选", ["候选编号", "改造措施", "档位编号", "总投资（元）", "全投资 NPV（元）", "资本金 NPV（元）",
    "全投资 IRR（%）", "资本金 IRR（%）", "静态回收期（年）", "动态回收期（年）", "年减碳量（tCO₂e）", "综合评分（分）",
    "年节电（kWh）", "年节水（m³）", "年节热（GJ）", "年节气（m³）", "工程费（元）", "年毛收益（元）", "新增年运维（元）", "依据编号"],
    candidates.map(c => {
      const { metrics: m, financialReview: f } = c;
      return [c.id, names(c), m.tierIds.join("、"), f.totalInvestment, f.projectNpv, f.equityNpv, rate(f.projectIrr, f.projectFlows),
        rate(f.equityIrr, f.equityFlows), f.staticPayback ?? "期内未回收", f.discountedPayback ?? "期内未回收", m.annualCarbonReductionTons,
        balanced.get(c.id) ?? "指标不足", m.annualElectricitySavingKwh, m.annualWaterSavingM3, m.annualHeatSavingGj, m.annualGasSavingM3,
        m.investment, m.annualGrossBenefit, m.annualOperatingCost, f.sourceIds.join("、")];
    }));
  if (run.contractCase) {
    const params = run.contractCase;
    add("合同复算条件", ["项目", "数值或说明"], [["依据", params.basis], ["合同情景", input.boundary],
      ["审计比选版本", params.fingerprint], ["公共运维费（元/年）", params.maintenance], ["人工（元/年）", params.payroll],
      ["资本金比例（%）",params.equity], ["贷款利率（%）",params.bankRate ?? "—"], ["期限（年）",params.bankTerm ?? "—"],
      ["所得税（%）",params.incomeTax], ["销项税（%）",params.vat], ["结算",contractSummary(run)],
      ...input.notes.map(n => ["说明",n])]);
    if (params.specials?.length) add("专项复核参数",["专项","参数","数值或说明"], params.specials.flatMap(({inputs,maintenance,source}) =>
      Object.entries({...inputs,maintenance,source}).map(([key,value]) =>
        [inputs.kind,key,typeof value==="number" ? value : JSON.stringify(value)])));

  }
  add("决策依据", ["目标", "排序", "候选编号", "指标值", "单位", "归一得分", "全投资 NPV（元）", "总投资（元）", "取舍"],
    decisions.flatMap(g => g.ranking.map((r, i) => [g.label, i + 1, r.id, r.value, unit[g.code], r.score, r.npv, r.cost,
      i === 0 ? "优先复核" : r.value === g.value ? "同值，按净现值、投资、编号排序" : "该目标次于 " + g.candidateId])));
  add("项目约束", ["项目", "值或约定", "单位或说明"], [
    ["计量边界", input.boundary, input.baselineSourceId ?? "来源待补"], ["基准年", String(input.year), "年"],
    ["年购电量", input.electricityKwh, "kWh"], ["年用水量", input.waterM3, "m³"], ["年用热量", input.heatGj ?? "待补", "GJ"],
    ["年用气量", input.gasM3 ?? "待补", "m³"],
    ["合同", contractSummary(run), finance.contract.sourceId], ["运营期", portfolio.finance.analysisYears, "年"],
    ["折现率", portfolio.finance.discountRatePct, "%"], ...boundaries(run), ["同一措施", "最多一档", "至少选择一项措施"],
    ["综合评分权重", weights(run), "极值归一，投资及回收期越低越优"], ["非空组合", run.combinations, "个"],
    ["技术约束排除", run.constraintRejected, "个"], ["边界或财务复核排除", run.exclusions.length, "个"], ["可行方案", candidates.length, "个"],
    ["原表对照", reconciliation(run), input.reference?.sourceId], ["试算时间", run.createdAt, "UTC"],
    ["输入资料 SHA-256", run.digest], ["本次结果 SHA-256", run.fingerprint],
  ]);
  add("分项工程", ["档位编号", "措施名称", "数量与规格", "工程费（元）", "建安费（元）", "设备费（元）", "新增年运维（元）", "建安依据", "资料编号"],
    portfolio.tiers.map((t,i) => {
      const cost = finance.costs.find(c => c.tierId === t.id);
      return [t.id, t.name ?? t.measureId, capacity(t), t.investment, cost?.construction,
        cost && t.investment != null && cost.construction <= t.investment ? formula("E" + (6 + i) + "-F" + (6 + i), t.investment - cost.construction) : "待核",
        t.annualOperatingCost, cost?.sourceId, t.sourceIds?.join("、")];
    }));
  add("分项节约", ["档位编号", "收益项", "年收益（元）", "年节电（kWh）", "年节水（m³）", "年节热（GJ）", "年节气（m³）", "年减碳（tCO₂e）", "重合范围"],
    portfolio.tiers.flatMap(t => (t.benefits ?? []).map(b => [t.id, b.name ?? t.name ?? t.id, b.annualRevenue, b.annualElectricitySavingKwh,
      b.annualWaterSavingM3, b.annualHeatSavingGj, b.annualGasSavingM3, b.annualCarbonReductionTons, b.overlapKey])));
  const flows: Cell[][] = [], checks: Cell[][] = [];
  for (const { id, financialReview: f } of candidates) {
    let total = 0, equity = 0;
    const first = flows.length + 6;
    {
      const last = first + f.projectFlows.length - 1;
      for (const col of ["D", "E"]) {
        const project = col === "D", index = 6 + checks.length;
        const npv = project ? f.projectNpv : f.equityNpv, irr = project ? f.projectIrr : f.equityIrr;
        const series = "'候选现金流'!" + col;
        const cash = project ? f.projectFlows : f.equityFlows;
        const recomputed = cash.reduce((sum, value, i) => sum + value / (1 + portfolio.finance.discountRatePct / 100) ** i, 0);
        const checked = irr === null ? null : internalRateReview(-cash[0]!, cash.slice(1)).value;
        if (!Number.isFinite(recomputed) || Math.abs(recomputed - npv) >= 0.005 ||
            (irr !== null && (checked === null || Math.abs(checked - irr) > 1e-6))) {
          reconciliationIssues.push({ code: "TOTAL_MISMATCH", itemId: "现金流勾稽", location: id + (project ? " · 全投资" : " · 资本金"),
            message: "逐年现金流与 NPV 或 IRR 不一致，请重新比选。", expected: npv, actual: recomputed });
        }
        // Percentages in the study tables are percentage points. Excel IRR uses a fractional rate.
        checks.push([id, project ? "全投资" : "资本金", portfolio.finance.discountRatePct, npv,
          formula("NPV(D" + index + "/100," + series + (first + 1) + ":" + col + last + ")+" + series + first, recomputed),
          formula("F" + index + "-E" + index, recomputed - npv), rate(irr, cash),
          checked === null ? "待核" : formula("IRR(" + series + first + ":" + col + last + ",H" + index + "/100)*100", checked),
          checked === null || irr === null ? "待核" : formula("I" + index + "-H" + index, checked - irr)]);
      }
    }
    f.projectFlows.forEach((value,i) => {
      const row = first + i;
      flows.push([id, period(i), value, f.equityFlows[i], formula("SUM(D" + first + ":D" + row + ")", total += value),
        formula("SUM(E" + first + ":E" + row + ")", equity += f.equityFlows[i]!)]);
    });
  }
  add("候选现金流", ["候选编号", "期间", run.audit ? "税前全投资（元）" : "税后全投资（元）", run.audit ? "税前资本金（元）" : "税后资本金（元）", "全投资累计（元）", "资本金累计（元）"], flows);
  const full = ref && byId.get(ref.id)?.financialReview;
  const source = input.reference;
  const flowRows: Cell[][] = source ? source.projectFlows.map((value,i) => {
    const r = 6 + i;
    return [period(i), ref?.id ?? "未入围", value, full?.projectFlows[i], ref ? formula("E" + r + "-D" + r, ref.projectDeltas[i]!) : null,
      source.equityFlows[i], full?.equityFlows[i], ref ? formula("H" + r + "-G" + r, ref.equityDeltas[i]!) : null];
  }) : [[reconciliation(run)]];
  if (!run.audit) add("原表逐年核对", ["期间", "全组合", "原表全投资（元）", "复算全投资（元）", "复算减原表（元）", "原表资本金（元）", "复算资本金（元）", "复算减原表（元）"], flowRows);
  if (source) add("原表收益率", ["全组合", "IRR 口径", "原表（%）", "复算（%）", "复算减原表（百分点）", "依据"],
    [source.projectIrr, source.equityIrr].map((v,i) => {
      const current = i ? full?.equityIrr : full?.projectIrr;
      return [ref?.id ?? "未入围", i ? "资本金" : "全投资", v, current, current == null ? "待核" : formula("E" + (6 + i) + "-D" + (6 + i), current - v), source.sourceId];
    }));
  add("现金流勾稽", ["候选", "口径", "折现率 %", "系统 NPV 元", "复算 NPV 元", "差额 元", "系统 IRR %", "复算 IRR %", "差值 百分点"], checks);
  if (run.audit) {
    const { evidence: e, analysis, fileName, ledger } = run.audit;
    add("审计月账单", ["年", "月", "资源", "用量", "单位", "单价（元）", "金额（元）", "PDF 页"], e.bills.map(b =>
      [String(b.year), b.month, b.resource === "electricity" ? "电" : "水", b.quantity, b.resource === "electricity" ? "kWh" : "m³", b.price, b.amount, b.page]));
    add("年度核算", ["年度", "购电量 kWh", "电费 元", "用水 m³", "水费 元", "人工 元", "维修 元"], e.annual.map((a,i) => {
      const op = e.operatingHistory.find(h => h.year === a.year);
      const sum = (col: string, resource: string, value: number) => formula("SUMIFS('审计月账单'!" + col + "6:" + col + (5 + e.bills.length) +
        ",'审计月账单'!B6:B" + (5 + e.bills.length) + ",B" + (6 + i) + ",'审计月账单'!D6:D" + (5 + e.bills.length) + ',"' + resource + '")', value);
      return [String(a.year), sum("E", "电", a.electricityKwh), sum("H", "电", a.electricityCost), sum("E", "水", a.waterM3),
        sum("H", "水", a.waterCost), op?.payroll ?? "待核", op?.maintenance ?? "待核"];
    }));
    add("设备台账", ["系统", "名称", "数量", "参数", "单位", "PDF 页"], [
      ...e.lamps.map(l => ["照明", l.name, l.count, l.watts, "W", l.page]),
      ...e.acUnits.map(u => ["空调", u.name + " " + u.model, u.count, u.coolingKw, "kW 冷量", u.page]),
      ...e.officeDevices.map(o => ["办公", o.name, o.count, o.hours, "h", o.page]),
    ]);
    add("审计复核", ["资料", "类别", "发现与处理"], [
      ...analysis.map(a => [fileName, "现状", a]), ...e.issues.map(a => [fileName, "冲突", a]), ...e.missing.map(a => [fileName, "待核", a]),
      ...e.sources.map(s => [s.id, "第 " + s.pages.join("、") + " 页", s.title]),
    ]);
    if (run.fees?.length) add("托管敏感性", ["方案", "期限 年", "历史均费 元", "预计年支出 元", "税前保本年费 元", "按历史均费收费 NPV 元"],
      run.fees.map(r => [r.id, r.years, ledger.historicalFee, r.expense, r.fee, r.npv]));
  }
  add("用能诊断", ["措施", "比选条件", "现状分析与问题", "现场复核与措施", "档位编号", "依据编号"],
    run.diagnoses.map(d => [d.label, d.status === "available" ? "具备档位" : "资料待补", d.problem, d.action, d.tierIds.join("、"), d.sourceIds.join("、")]));
  add("证据与假设", ["编号或范围", "性质", "原始资料位置或假设"], [
    ...input.sources.map(s => [s.id, evidence[s.kind], s.title]),
    ...input.notes.map(s => ["项目", "测算说明", s]),
    ...(run.audit ? [["复核说明", "使用范围", "现金流勾稽表从各方案现金流独立复算净现值与收益率。目标、回收期和排序是出件时的快照，变更输入后请返回工作台重算。"]] : []),
    ...Array.from(new Set(candidates.flatMap(c => c.financialReview.assumptions)), s => ["财务", "复核事项", s]),
    ...run.exclusions.map(x => [x.tierIds.join("、"), "排除理由", x.issues.join("。")]),
  ]);
  const fields = new Map(calculateEnergyFinance({}, {}, candidates[0]!.financialReview.modelInputs, false).groups
    .flatMap(group => group.fields.map(field => [field.id, field] as const)));
  const parameter = (k: string, v: string) => {
    const field = fields.get(k);
    const value = field?.choices?.find(option => option.value === v)?.label ?? (/^-?\d+(?:\.\d+)?$/u.test(v) ? Number(v) : v);
    if (run.audit && k === "financeIncome") return ["首年业主节省额（税前）", value, "元", k];
    return [field?.label ?? k, value, field?.unit ?? "", k];
  };
  add("财务参数", ["适用范围", "参数", "输入值", "单位", "字段编号", "资料编号"], [
    ...Object.entries(finance.values).map(([k,v]) => ["公共参数", ...parameter(k,v), finance.sourceId]),
    ...candidates.flatMap(c => Object.entries(c.financialReview.modelInputs).filter(([key]) => !(key in finance.values))
      .map(([key,v]) => [c.id, ...parameter(key,v), c.financialReview.sourceIds.join("、")])),
  ]);
  const validation = validateNamedReportTables(tables, [
    { name: "目标比选", columns: ["优化目标", "优胜方案"] }, { name: "全部候选", columns: ["候选编号", "总投资（元）", "全投资 NPV（元）"] },
    { name: "决策依据", minimumRows: 0 }, { name: "项目约束", columns: ["项目", "值或约定"] },
    { name: "分项工程", columns: ["档位编号", "工程费（元）"] }, { name: "分项节约", minimumRows: 0 },
    { name: "候选现金流", columns: ["候选编号", "期间"] }, { name: "现金流勾稽", columns: ["系统 NPV 元", "复算 NPV 元", "差额 元"] },
    { name: "用能诊断", minimumRows: 0 }, { name: "证据与假设" }, { name: "财务参数", columns: ["字段编号", "输入值"] },
    ...(run.audit ? [{ name: "审计月账单", columns: ["年", "月", "用量", "金额（元）"] }, { name: "年度核算" },
      { name: "设备台账", minimumRows: 0 }, { name: "审计复核" }] : [{ name: "原表逐年核对" }]),
    ...(source ? [{ name: "原表收益率" }] : []),
  ], reconciliationIssues);
  enforceReportValidation(validation, "formal", "export", "xlsx");
  const bytes = verifyOfficeOutputPackage(write(book, { type: "buffer", bookType: "xlsx" }) as Uint8Array, "xlsx");
  return verifyOfficeOutputPackage(tableStyles(bytes), "xlsx");
}

// SheetJS CE writes the cells and formulas. Add native wrap, header and frozen panes for long schedules.
function tableStyles(bytes: Uint8Array) {
  const files = unzipSync(bytes);
  const body = '<alignment vertical="center" wrapText="1"/>';
  const style = (font: number, fill: number, fmt = 0) =>
    '<xf numFmtId="' + fmt + '" fontId="' + font + '" fillId="' + fill + '" borderId="0" xfId="0" applyAlignment="1" applyFont="1" applyFill="1" applyNumberFormat="1">' +
    (font === 1 ? '<alignment vertical="center"/>' : body) + '</xf>';
  const fonts = [10, 14, 10].map((size,i) => '<font>' + (i ? '<b/>' : '') + '<sz val="' + size +
    '"/><color rgb="' + (i === 2 ? 'FFFFFFFF' : 'FF233B50') + '"/><name val="Microsoft YaHei"/></font>');
  files["xl/styles.xml"] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00##;(#,##0.00##);0.00"/></numFmts>' +
    '<fonts count="3">' + fonts.join("") + '</fonts><fills count="3"><fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF233B50"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="4">' + style(0,0) + style(1,0) + style(2,2) + style(0,0,164) + '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  for (const file of Object.keys(files).filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))) {
    const xml = strFromU8(files[file]!)
      .replace(/<sheetViews>.*?<\/sheetViews>/u, '<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane xSplit="2" ySplit="5" topLeftCell="C6" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>')
      .replace(/<c r="([A-Z]+)(\d+)"([^>]*)>/gu, (_, col, row, attrs: string) => {
        const styleId = row === "2" ? 1 : row === "5" ? 2 : attrs.includes('t="str"') || attrs.includes('t="s"') ? 0 : 3;
        return '<c r="' + col + row + '" s="' + styleId + '"' + attrs.replace(/ s="\d+"/u, "") + '>';
      });
    files[file] = strToU8(xml);
  }
  return zipSync(files, { level: 4 });
}

type StudyFile = { bytes: Uint8Array; mimeType: string; name: string };

function* studyFiles(run: StudyRun, objective: Objective | "all"): Generator<void, StudyFile> {
  verifyStudy(run);
  verifyStudyNumbers(run);
  if (run.status !== "draft" || !run.candidates.length) {
    throw new EnergyError("未找到通过约束和财务复核的方案，请核对项目资料。", 409, "ENERGY_STUDY_PENDING");
  }
  const byId = new Map(run.candidates.map(c => [c.id, c]));
  const decisions = evaluateObjectives(run.candidates.map(c => ({ ...c, risk: [] })), run.weights);
  if (decisions.some(({ ranking: _, ...summary }, index) => JSON.stringify(summary) !== JSON.stringify(run.objectives[index]))) {
    throw new EnergyError("比选规则已更新，请重新比选后再生成报告。", 409, "ENERGY_STUDY_STALE");
  }
  const selected = decisions.filter(g => g.candidateId && (objective === "all" || objective === g.code));
  if (!selected.length) throw new EnergyError("该目标暂无可比选的优胜方案。", 422, "ENERGY_STUDY_OBJECTIVE");
  const project = run.input.projectName.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, "").replace(/^\.+/u, "").trim().slice(0, 48) || "合同能源管理";
  const base = project + "-比选草案";
  const files: Record<string, Uint8Array> = {};
  for (const goal of selected) {
    yield;
    const name = base + "-" + goal.label + ".docx";
    const bytes = report(run, goal, byId, decisions);
    if (objective !== "all") return { bytes, name, mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
    files[name] = bytes;
  }
  yield;
  files[base + "-测算与复核.xlsx"] = workbook(run, decisions, byId);
  yield;
  return { bytes: zipSync(files, { level: 0 }), name: base + ".zip", mimeType: "application/zip" };
}

export function exportStudy(run: StudyRun, objective: Objective | "all"): StudyFile {
  const steps = studyFiles(run, objective);
  for (let step = steps.next(); ; step = steps.next()) if (step.done) return step.value;
}

export async function exportStudyForWeb(run: StudyRun, objective: Objective | "all", signal: AbortSignal): Promise<StudyFile> {
  const steps = studyFiles(run, objective);
  while (true) {
    signal.throwIfAborted();
    const step = steps.next();
    if (step.done) return step.value;
    await yieldToIO(undefined, { signal });
  }
}
