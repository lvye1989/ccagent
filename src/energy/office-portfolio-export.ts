import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { strToU8, zipSync } from "fflate";
import { utils, write } from "xlsx";
import { evaluateObjectives, objectiveLabels } from "./office-objectives.js";
import { EnergyError } from "./energy-error.js";
import { exportEnergySectionsWord } from "./finance-export.js";
import { cashPayback, internalRateReview, netPresentValue, parseFinanceNumber } from "./finance-math.js";
import { mvUnits as settlementUnits } from "./mv-meter-import.js";
import { officeContractLabels, officeContractView } from "./office-contract-type.js";
import { verifyOfficeOutputPackage } from "./office-output-package.js";
import { assertOfficePortfolioIntegrity, type OfficePortfolioRun } from "./office-portfolio-review.js";
import { entrustedAnnualServiceFee, reviewCandidateFinance } from "./office-portfolio-finance.js";
import { enforceReportValidation, validateNamedReportTables, type ReportReviewCheck } from "./report-checklist.js";
import type { PortfolioBenefit } from "./portfolio-input.js";

type Cell = string | number | null;

function irrText(value: number | null, flows: readonly number[]) {
  if (value !== null) return value.toFixed(4) + "%";
  const { status } = internalRateReview(-flows[0], flows.slice(1));
  return status === "none" ? "无解" : status === "multiple" ? "存在多个解，待复核" : "暂未核定";
}

type Grid = { name: string; columns: string[]; rows: Cell[][]; money: number[] };
export type OfficePortfolioSettlementFeedback = {
  id: string; version: number; fingerprint: string; schemeId: string; schemeFingerprint: string; baselineVersion: number;
  approval?: { reviewer: string; approvedAt: string; reason: string };
  periodStart: string; periodEnd: string; sourceIds: string[];
  plannedInvestment: number; actualInvestment: { amount: number; sourceId: string } | null;
  investmentVariance?: number | null; plannedAnnualNetBenefit: number; settledNetBenefit: number | null;
  measuredPeriodSavings: { commodity: string; unit: string; quantity: number | null; sourceIds: string[] }[];
  settlement?: { netBenefit: number | null; grossBenefit: number | null; serviceProviderBenefit: number | null;
    customerBenefit: number | null; retainedDeficit: number | null };
};
const settlementLabels: Record<string, string> = { electricity: "节电", water: "节水", heat: "节热", gas: "节气", gasoline: "节汽油" };
const orientationLabels: Record<string, string> = { npv: "NPV 优先", carbon: "减碳优先", fast_payback: "快速回本", economy: "省钱优先" };
const shockLabels: Record<string, string> = { electricity_price: "电价", discount_rate: "折现率", pv_unit_price: "光伏单价", peak_sunshine: "峰值日照" };
const transitionLabels: Record<string, string> = { unchanged: "未翻转", measure_switch: "措施翻转", tier_switch: "档位翻转", infeasible: "无可行组合", unresolved: "待证明" };
const changeLabels: Record<string, string> = { budget_forced_downshift: "预算迫使降档", constraint_forced_downshift: "约束迫使降档", return_driven_upgrade: "收益排序升档", return_driven_downshift: "收益排序降档", other_tier_change: "档位变更" };
const riskLabels: Record<string, string> = { low: "低", medium: "中", high: "高", blocking: "红线处置前阻断" };

function cents(amount: number): number {
  const scaled = Math.abs(amount) * 100;
  const magnitude = Math.round(scaled + Math.min(scaled * Number.EPSILON, 0.00001));
  if (!Number.isSafeInteger(magnitude)) throw new EnergyError("测算金额超出正式出件的分位精度。", 409, "ENERGY_PORTFOLIO_EXPORT_AMOUNT");
  return amount < 0 ? -magnitude : magnitude;
}
const money = (amount: number | null | undefined) => amount == null ? null : cents(amount) / 100;

function near(actual: number, expected: number) {
  return Math.abs(actual - expected) <= Math.max(1e-7, Math.max(Math.abs(actual), Math.abs(expected)) * Number.EPSILON * 32);
}

function checkEqual(label: string, values: [number, number][]) {
  if (values.some(([actual, expected]) => !near(actual, expected))) throw new EnergyError(`${label}与审定版本的系数、收益或投资不一致。`, 409, "ENERGY_PORTFOLIO_EXPORT_RECONCILIATION");
}

function reconciled(run: OfficePortfolioRun) {
  assertOfficePortfolioIntegrity(run);
  const approval = run.approval;
  if (!approval) throw new EnergyError("请先由工程师审定方案。", 409, "ENERGY_PORTFOLIO_EXPORT_REVIEW");
  const contract = run.financialReview?.contract;
  const contractType = contract?.type ?? "shared";
  const years = contract?.type === "entrusted" ? run.portfolio.finance.analysisYears : approval.contract?.years;
  if (!years) throw new EnergyError("请核定合同年数、收益分配和合同来源。", 409, "ENERGY_PORTFOLIO_EXPORT_CONTRACT");
  if (run.contractType && run.contractType !== contractType) {
    throw new EnergyError("出件的合同类型与审定口径不一致。", 409, "ENERGY_PORTFOLIO_EXPORT_CONTRACT");
  }
  const decision = run.review.ranking.find(candidate => candidate.id === approval.candidateId);
  if (!decision) throw new EnergyError("审定方案不在已保存的候选集中。", 409);
  const finance = decision.financialReview?.status === "verified" ? decision.financialReview : undefined;
  if (run.financialReview || approval.scope === "financial" || finance) {
    if (!finance || !contract || approval.scope !== "financial" || years !== run.portfolio.finance.analysisYears
      || contract.type === "shared" && (approval.contract?.companySharePct !== contract.companySharePct || approval.contract.sourceId !== contract.sourceId)
      || contract.type === "entrusted" && approval.contract) {
      throw new EnergyError("请核对本版复算结果及签认合同后出件。", 409, "ENERGY_PORTFOLIO_EXPORT_CONTRACT");
    }
  }
  const source = new Map(run.coefficientTable.rows.map(row => [row.id, row]));
  const tiers = new Map(run.portfolio.tiers.map(row => [row.id, row]));
  for (const candidate of run.review.ranking) {
    const { metrics } = candidate;
    if (run.financialReview && !isDeepStrictEqual(candidate.financialReview, reviewCandidateFinance(metrics, run.portfolio, run.baseline, run.coefficientTable, run.financialReview))) {
      throw new EnergyError("逐年现金流复算与已签认版本不一致，请重新比选。", 409, "ENERGY_PORTFOLIO_EXPORT_RECONCILIATION");
    }
    const selected = metrics.tierIds.map(id => {
      const tier = tiers.get(id), coefficient = source.get(id);
      if (!tier || !coefficient || tier.investment == null || tier.annualOperatingCost == null || coefficient.investment == null || coefficient.annualOperatingCost == null
        || !tier.sourceIds?.length || JSON.stringify([...new Set(tier.sourceIds)].sort()) !== JSON.stringify([...new Set(coefficient.sourceIds)].sort())) {
        throw new EnergyError(`入选档位「${id}」缺少同版系数或来源。`, 409, "ENERGY_PORTFOLIO_EXPORT_SOURCE");
      }
      checkEqual(id, [[tier.investment, coefficient.investment], [tier.annualOperatingCost, coefficient.annualOperatingCost]]);
      return { tier, coefficient };
    });
    const capital = selected.reduce((sum, { coefficient }) => sum + coefficient.investment!, 0);
    const operating = selected.reduce((sum, { coefficient }) => sum + coefficient.annualOperatingCost!, 0);
    const claims: PortfolioBenefit[] = [], shared = new Map<string, PortfolioBenefit>();
    for (const { tier } of selected) for (const benefit of tier.benefits ?? []) {
      if (!benefit.overlapKey) claims.push(benefit);
      else {
        const previous = shared.get(benefit.overlapKey);
        if (!previous || benefit.annualRevenue > previous.annualRevenue) shared.set(benefit.overlapKey, benefit);
      }
    }
    claims.push(...shared.values());
    const gross = claims.reduce((sum, claim) => sum + claim.annualRevenue, 0);
    const keys = ["annualElectricitySavingKwh", "annualWaterSavingM3", "annualGasSavingM3", "annualHeatSavingGj", "annualCarbonReductionTons"] as const;
    const metricChecks = keys.map(key => [metrics[key], claims.reduce((sum, benefit) => sum + (benefit[key] ?? 0), 0)] satisfies [number, number]);
    const value = netPresentValue(capital, Array.from({ length: run.portfolio.finance.analysisYears }, () => gross - operating), run.portfolio.finance.discountRatePct / 100);
    checkEqual(candidate.id, [[metrics.investment, capital], [metrics.annualOperatingCost, operating], [metrics.annualGrossBenefit, gross],
      [metrics.annualNetBenefit, gross - operating], [metrics.npv, value], ...metricChecks]);
    const ids = new Set(selected.flatMap(({ coefficient }) => coefficient.sourceIds));
    if (metrics.sourceIds.some(id => !ids.has(id)) || metrics.sourceIds.length !== ids.size) throw new EnergyError("比选矩阵来源编号与系数表不一致。", 409);
  }
  if (run.review.objectives && finance) {
    const entries = run.review.ranking.map(item => {
      if (!item.financialReview) throw new EnergyError("缺少候选财务测算。", 409);
      return { ...item, financialReview: item.financialReview };
    });
    const recalculated = evaluateObjectives(entries.sort((a,b) => a.id.localeCompare(b.id, "en", { numeric: true })), run.review.preference.weights)
      .map(({ ranking: _, ...goal }) => goal);
    if (!isDeepStrictEqual(recalculated, run.review.objectives)) throw new EnergyError("目标比选与逐年财务复算不一致，请重新比选。", 409, "ENERGY_PORTFOLIO_EXPORT_RECONCILIATION");
  }
  return { approval, decision, source, finance, years, contractType, contractSource: contract?.sourceId ?? approval.contract!.sourceId };
}

function settledVersions(run: OfficePortfolioRun, audit: ReturnType<typeof reconciled>, versions: readonly OfficePortfolioSettlementFeedback[]) {
  if (versions.length > 1000) throw new EnergyError("运行核验记录过多，请按结算阶段出件。", 413, "ENERGY_PORTFOLIO_EXPORT_MV");
  const ordered = [...versions].sort((a, b) => a.periodStart.localeCompare(b.periodStart) || a.id.localeCompare(b.id));
  const ids = new Set<string>();
  let previous = run.baseline.periodEnd;
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/u.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  for (const item of ordered) {
    if (!item.approval?.reviewer || !item.approval.approvedAt || !item.approval.reason || !Number.isSafeInteger(item.version) || item.version < 2
      || !/^[a-f0-9]{64}$/u.test(item.fingerprint) || item.schemeId !== run.id || item.schemeFingerprint !== run.fingerprint || item.baselineVersion !== run.baseline.version
      || ids.has(item.id) || !validDate(item.periodStart) || !validDate(item.periodEnd) || item.periodStart <= previous || item.periodStart > item.periodEnd
      || item.settledNetBenefit === null || !Number.isFinite(item.settledNetBenefit) || !item.sourceIds.length) {
      throw new EnergyError("运行核验记录须已签认、关联同一审定方案和基线，且结算期不能重叠。", 409, "ENERGY_PORTFOLIO_EXPORT_MV");
    }
    const sourceIds = new Set(item.sourceIds);
    if (!item.measuredPeriodSavings.length || new Set(item.measuredPeriodSavings.map(row => row.commodity)).size !== item.measuredPeriodSavings.length
      || item.measuredPeriodSavings.some(row => !Object.hasOwn(settlementUnits, row.commodity) || settlementUnits[row.commodity as keyof typeof settlementUnits] !== row.unit
        || row.quantity === null || !Number.isFinite(row.quantity) || !row.sourceIds.length || row.sourceIds.some(id => !sourceIds.has(id)))) {
      throw new EnergyError("运行核验记录的计量单位、节约量或来源登记不完整。", 409, "ENERGY_PORTFOLIO_EXPORT_MV");
    }
    checkEqual("实施回流预估值", [[item.plannedInvestment, audit.finance?.totalInvestment ?? audit.decision.metrics.investment],
      [item.plannedAnnualNetBenefit, audit.decision.metrics.annualNetBenefit]]);
    if (item.actualInvestment) {
      if (!sourceIds.has(item.actualInvestment.sourceId) || !Number.isFinite(item.actualInvestment.amount) || item.actualInvestment.amount < 0) {
        throw new EnergyError("实际投资缺少对应来源或金额无效。", 409, "ENERGY_PORTFOLIO_EXPORT_MV");
      }
      if (item.investmentVariance != null && cents(item.investmentVariance) !== cents(item.actualInvestment.amount - item.plannedInvestment)) {
        throw new EnergyError("实施回流的实际投资偏差未勾稽。", 409, "ENERGY_PORTFOLIO_EXPORT_MV");
      }
    }
    if (item.settlement) {
      const { netBenefit, grossBenefit, serviceProviderBenefit, customerBenefit, retainedDeficit } = item.settlement;
      if (netBenefit === null || grossBenefit === null || serviceProviderBenefit === null || customerBenefit === null || retainedDeficit === null
        || cents(netBenefit) !== cents(item.settledNetBenefit) || cents(serviceProviderBenefit) + cents(customerBenefit) - cents(retainedDeficit) !== cents(netBenefit)) {
        throw new EnergyError("运行核验实际结算金额与双方收益未勾稽。", 409, "ENERGY_PORTFOLIO_EXPORT_MV");
      }
    }
    ids.add(item.id);
    previous = item.periodEnd;
  }
  return ordered;
}

function workbookTables(run: OfficePortfolioRun, audit: ReturnType<typeof reconciled>, feedback: OfficePortfolioSettlementFeedback[]): Grid[] {
  const { approval, decision, source } = audit;
  const { metrics } = decision;
  const rate = run.portfolio.finance.discountRatePct / 100;
  const years = run.portfolio.finance.analysisYears;
  const discounted = (investment: number | null | undefined, net: number | null | undefined) => {
    if (investment == null || net == null) return null;
    const value = cashPayback(investment, Array.from({ length: years }, () => net), rate);
    return Number.isFinite(value) ? value : null;
  };
  const coefficients: Grid = { name: "系数表", money: [2, 3, 4, 5, 11], columns: ["档位编号", "措施方向与档位", "投资额（元）", "年运维费（元）", "年毛收益（元）", "年净收益（元）",
    "年节电量（kWh）", "年节水量（m³）", "年节气量（m³）", "年节热量（GJ）", "年减碳量（tCO₂e）", "筛选 NPV（元）", "筛选静态回收期（年）", "筛选动态回收期（年）", "风险", "来源编号", "状态"],
  rows: run.coefficientTable.rows.map(row => [row.id, `${row.measureId} / ${row.name}`, money(row.investment), money(row.annualOperatingCost), money(row.annualGrossBenefit),
    money(row.annualNetBenefit), row.annualElectricitySavingKwh, row.annualWaterSavingM3, row.annualGasSavingM3, row.annualHeatSavingGj,
    row.annualCarbonReductionTons, money(row.npv), row.paybackYears, discounted(row.investment, row.annualNetBenefit),
    [...new Set(run.review.risks.filter(risk => risk.tierId === row.id).map(risk => riskLabels[risk.level]))].join("、") || "待核",
    row.sourceIds.join("、"), row.status === "confirmed" ? "已满足测算输入" : `待核 ${row.missing.join("、")}`]) };

  const candidates: Grid = { name: "比选矩阵表", money: [3, 4, 5, 11, 20, 21, 22], columns: ["候选编号", "场景取向", "组合构成", "工程费（元）", "年毛收益（元）", "年净收益（元）",
    "年节电量（kWh）", "年节水量（m³）", "年节气量（m³）", "年节热量（GJ）", "年减碳量（tCO₂e）", "筛选 NPV（元）", "筛选静态回收期（年）", "筛选动态回收期（年）", "实施风险", "硬约束校验", "规则评分", "排名", "审定", "来源编号",
    "复算总投资（元）", "税后全投资 NPV（元）", "税后资本金 NPV（元）", "税后静态回收期（年）", "税后动态回收期（年）", "复算依据或待核项",
    "税后全投资 IRR（%）", "税后资本金 IRR（%）"],
  rows: run.review.ranking.map(({ id, score, rank, risk, financialReview: review, metrics: row }) => [id, row.orientations.map(item => orientationLabels[item]).join("、"), row.measures.map(item => item.name ?? item.id).join(" + "),
    money(row.investment), money(row.annualGrossBenefit), money(row.annualNetBenefit), row.annualElectricitySavingKwh, row.annualWaterSavingM3, row.annualGasSavingM3, row.annualHeatSavingGj,
    row.annualCarbonReductionTons, money(row.npv), row.paybackYears, discounted(row.investment, row.annualNetBenefit),
    risk.map(item => `${riskLabels[item.level]} · ${item.reason}`).join(" / ") || "待核", row.checks.map(check => `${check.label} ${check.passed ? "PASS" : "FAIL"}`).join("、"),
    rank === null ? null : score, rank, id === decision.id ? audit.finance ? "工程师审定" : "技术筛选" : "备选", row.sourceIds.join("、"),
    ...(review?.status === "verified" ? [money(review.totalInvestment), money(review.projectNpv), money(review.equityNpv),
      review.staticPayback, review.discountedPayback, review.sourceIds.join("、"),
      review.projectIrr ?? irrText(null, review.projectFlows), review.equityIrr ?? irrText(null, review.equityFlows)]
      : [null, null, null, null, null, review?.issues.join("、") ?? "财务待核", null, null])]) };

  const investments: Grid = { name: "投资估算表", money: [4], columns: ["序号", "措施名称", "规模", "综合折算单价（元/单位）", "投资额（元）", "投资占比（%）", "来源编号"], rows: [] };
  let sumLineCents = 0;
  for (const [index, item] of metrics.measures.entries()) {
    const row = source.get(item.id)!;
    const investment = row.investment!, count = item.capacity;
    sumLineCents += cents(investment);
    if (!Number.isSafeInteger(sumLineCents)) throw new EnergyError("投资估算合计超出分位精度。", 409);
    investments.rows.push([index + 1, item.name ?? item.id, count === undefined ? null : `${count} ${item.capacityUnit ?? "单位"}`,
      count && count > 0 ? investment / count : null, money(investment), metrics.investment ? investment / metrics.investment * 100 : 0, row.sourceIds.join("、")]);
  }
  const revisionCents = cents(metrics.investment) - sumLineCents;
  if (revisionCents) investments.rows.push([null, "逐档金额分位列示差额", null, null, revisionCents / 100, null, decision.id]);
  investments.rows.push([null, "合计", null, null, money(metrics.investment), metrics.investment ? 100 : 0, metrics.sourceIds.join("、")]);

  const sensitivity: Grid = { name: "敏感性分析表", money: [4, 7], columns: ["筛选扰动场景", "该场景最优组合", "是否翻转", "翻转性质", "基准组合筛选 NPV（元）", "基准组合筛选回收期（年）", "基准组合是否超预算", "场景最优筛选 NPV（元）"], rows: [] };
  if (run.result.sensitivity) {
    const { cases, waterPriceBreakEven, skipped } = run.result.sensitivity;
    for (const result of cases) sensitivity.rows.push([`${shockLabels[result.parameter]} ${result.basis === "relative_change" && result.value > 0 ? "+" : ""}${result.value}%`,
      result.best?.tierIds.join(" + ") ?? null, transitionLabels[result.transition], result.tierChanges.map(change => `${change.measureId} ${changeLabels[change.reason]}`).join("、") || null,
      money(result.baseline.npv), result.baseline.paybackYears, result.baseline.failedChecks.some(check => check.id === "budget") ? "是" : "否", money(result.best?.npv)]);
    for (const scenario of skipped) sensitivity.rows.push([`${shockLabels[scenario.parameter]} · 待核`, scenario.reason]);
    for (const [name, result] of [["NPV 转正临界水价", waterPriceBreakEven.npv], ["回收期达标临界水价", waterPriceBreakEven.payback]] as const) {
      const best = "bestAtThreshold" in result ? result.bestAtThreshold : null;
      const baseline = "baseline" in result ? result.baseline : null;
      sensitivity.rows.push([result.pricePerM3 === null ? name : `${name} ${result.pricePerM3.toFixed(4)} 元/m³`, result.reason ?? best?.tierIds.join(" + ") ?? null,
        null, null, money(baseline?.npv), baseline?.paybackYears ?? null, null, money(best?.npv)]);
    }
  } else sensitivity.rows.push(["审定版未生成敏感性结果"]);

  const terms = approval.contract;
  const growth = run.financialReview ? parseFinanceNumber(run.financialReview.values.financeIncomeGrowthPct, "%") / 100 : 0;
  const sharing: Grid = { name: "效益分享测算表", money: [5, 8, 9, 10, 21, 22, 23, 24, 25, 26], columns: ["合同年份", "测算节电量（kWh）", "测算节水量（m³）", "测算节气量（m³）", "测算节热量（GJ）",
    "测算效益（元）", "节能服务方比例（%）", "用能方比例（%）", "节能服务方收益（元）", "用能方收益（元）", "节能服务方累计收益（元）", "累计回收进度（%）",
    "实际节能量（M&V）", "合同来源编号", "核验时段", "核验记录版本", "实际节电量（kWh）", "实际节水量（m³）", "实际节气量（m³）", "实际节热量（GJ）",
    "实际来源编号", "实际造价（元）", "实际毛收益（元）", "实际净收益（元）", "实际节能服务方收益（元）", "实际用能方收益（元）", "实际留存亏损（元）", "实际节汽油量（L）"], rows: [] };
  if (!terms) sharing.rows.push(["托管合同不适用效益分享分成，详见逐年现金流。"]);
  let cumulative = 0;
  for (let year = 1; terms && year <= audit.years; year++) {
    const annualCents = cents(metrics.annualGrossBenefit * (1 + growth) ** (year - 1));
    const serviceCents = cents(metrics.annualGrossBenefit * terms.companySharePct / 100 * (1 + growth) ** (year - 1));
    cumulative += serviceCents;
    if (!Number.isSafeInteger(cumulative)) throw new EnergyError("效益分享累计值超出分位精度。", 409);
    sharing.rows.push([year, metrics.annualElectricitySavingKwh, metrics.annualWaterSavingM3, metrics.annualGasSavingM3, metrics.annualHeatSavingGj,
      annualCents / 100, terms.companySharePct, 100 - terms.companySharePct, serviceCents / 100, (annualCents - serviceCents) / 100,
      cumulative / 100, terms.companyInvestment && terms.companyInvestment > 0 ? cumulative / terms.companyInvestment : null, null, terms.sourceId]);
  }
  for (const item of feedback) {
    const quantities = new Map(item.measuredPeriodSavings.map(line => [line.commodity, line.quantity]));
    sharing.rows.push(["签认运行记录", ...Array<Cell>(11).fill(null), item.measuredPeriodSavings.map(line => `${settlementLabels[line.commodity]} ${line.quantity} ${line.unit}`).join("、"), audit.contractSource,
      `${item.periodStart} 至 ${item.periodEnd}`, `${item.id} / r${item.version}`, quantities.get("electricity") ?? null, quantities.get("water") ?? null, quantities.get("gas") ?? null,
      quantities.get("heat") ?? null, item.sourceIds.join("、"), money(item.actualInvestment?.amount), money(item.settlement?.grossBenefit), money(item.settledNetBenefit),
      money(item.settlement?.serviceProviderBenefit), money(item.settlement?.customerBenefit), money(item.settlement?.retainedDeficit), quantities.get("gasoline") ?? null]);
  }
  const tables = [coefficients, candidates, investments, sensitivity, sharing];
  const { finance } = audit;
  if (finance) tables.push({ name: "逐年现金流", money: [1, 2], columns: ["年份", "税后全投资净现金流（元）", "税后资本金净现金流（元）", "复算依据"],
    rows: finance.projectFlows.map((amount, year) => [year, money(amount), money(finance.equityFlows[year]), finance.sourceIds.join("、")]) });
  return tables;
}

function evidenceGrid(run: OfficePortfolioRun, selected: ReturnType<typeof reconciled>["decision"]): Pick<Grid, "columns" | "rows"> {
  const rows: Cell[][] = run.baseline.projectData.fields.filter(field => field.evidenceSource || field.source).map(field => [
    field.label, field.value, field.unit ?? null, field.evidenceSource ?? field.source ?? null, field.sourceDate ?? null, field.kind,
  ]);
  for (const id of selected.metrics.sourceIds) rows.push(["入选档位资料编号", id, null, `系数表 ${run.coefficientTable.fingerprint}`, null, "登记编号"]);
  for (const [id, source] of Object.entries(run.coefficientTable.sourceCatalog)) rows.push(["系数表资料编号", id, null, source, null, "目录映射"]);
  if (run.approval?.contract) rows.push(["效益分享合同", run.approval.contract.companySharePct, "%", run.approval.contract.sourceId, null, "合同核定"]);
  if (run.financialReview && selected.financialReview?.status === "verified") {
    const { sourceId, costs, contract } = run.financialReview;
    for (const cost of costs.filter(item => selected.metrics.tierIds.includes(item.tierId))) {
      rows.push([cost.tierId + " 建安工程费", cost.construction, "元", cost.sourceId, null, "分档报价"]);
    }
    if (contract.type === "entrusted") {
      rows.push(["年服务费", entrustedAnnualServiceFee(contract), "元", contract.sourceId, null, "托管合同"],
        ["基准电费", contract.baselinePowerCost, "元", contract.sourceId, null, "托管合同"],
        ["基准水气暖费", contract.baselineUtilitiesCost, "元", contract.sourceId, null, "托管合同"]);
      if (contract.costPlus) rows.push(["核定年成本", contract.costPlus.annualCostBasis, "元", contract.sourceId, null, "托管合同"],
        ["成本加成比例", contract.costPlus.markupPct, "%", contract.sourceId, null, "托管合同"]);
    }
    for (const [key, value] of Object.entries(run.financialReview.values)) rows.push([key, value, null, sourceId, null, "财务核定"]);
    for (const assumption of selected.financialReview.assumptions) rows.push(["计算假设", assumption, null, "财务模型", null, "默认值"]);
    rows.push(["财务测算期", run.portfolio.finance.analysisYears, "年", sourceId, null, "财务核定"],
      ["折现率", run.portfolio.finance.discountRatePct, "%", sourceId, null, "财务核定"]);
  }
  return { columns: ["参数", "数值", "单位", "来源", "日期", "类型"], rows };
}

function projectGrid(grid: Grid, columns: readonly number[], rows = grid.rows) {
  return { columns: columns.map(index => grid.columns[index]!), rows: rows.map(row => columns.map(index => row[index] ?? null)) };
}

function decisionAppendix(run: OfficePortfolioRun, approval: NonNullable<OfficePortfolioRun["approval"]>, candidateGrid: Grid) {
  const paragraphs = [`工程师定案 ${approval.candidateId} · ${approval.reviewer} · ${approval.approvedAt}`, approval.reason,
    `审定指纹 ${run.fingerprint}`, `系数表指纹 ${run.coefficientTable.fingerprint}`];
  const tables = [projectGrid(candidateGrid, [0, 1, 2, 14, 16, 17, 18])];
  const decision = run.review.decision;
  if (!decision) return { paragraphs, tables };
  if (decision.status === "unavailable") {
    paragraphs.push("暂无符合决策条件的候选。");
    return { paragraphs, tables };
  }
  const { result, evaluatedCount, eligibleCount, scope, fallback } = decision;
  const source = result.backend === "jev" ? "Jev" : "本地规则";
  const percentage = (value: number) => (value * 100).toFixed(1) + "%";
  paragraphs.push(`决策建议 ${result.choice} · ${source} · 模型 ${result.model} · 策略 ${result.policyVersion}`,
    `${scope === "financial" ? "财务复算" : "技术筛选"} · 评估 ${evaluatedCount} / ${eligibleCount} 个合格候选`,
    "综合偏好建议供取舍参考。各目标的优选方案见方案比选章节。",
    `${result.calibrated ? "已校准" : "未经真实项目标注校准，仅供参考"} · ${result.gate.autoRecommend ? "达到推荐门槛" : "需人工复核"}`,
    `置信度 ${percentage(result.confidence)} · 估计接受概率 ${percentage(result.acceptanceProbability)}`,
    ...result.gate.reasons);
  if (fallback === "jev_unavailable") paragraphs.push("Jev 暂未返回可用决策，已使用本地规则。");
  tables.push({ columns: ["候选", "决策评分（0–10）", "相对选择概率", "待核项"],
    rows: result.rows.map(row => [row.candidateId, row.score, percentage(row.probability), row.reasons.join("、") || "—"]) });
  return { paragraphs, tables };
}

export function exportOfficePortfolioBundle(run: OfficePortfolioRun, feedback: readonly OfficePortfolioSettlementFeedback[] = []) {
  const audit = reconciled(run);
  const { approval, decision, finance } = audit;
  const revisions = settledVersions(run, audit, feedback);
  const tables = workbookTables(run, audit, revisions);
  const [coefficients, candidates, investments, sensitivity, sharing] = tables as [Grid, Grid, Grid, Grid, Grid];
  const objectives: Grid | undefined = !run.review.objectives?.length ? undefined : {
    name: "多目标比选", money: [], columns: ["目标", "可比数", "优选", "指标值", "单位", "同值方案", "取舍依据"],
    rows: run.review.objectives.map(g => [g.label, g.comparable, g.candidateId, g.value,
      g.code.endsWith("irr") ? "%" : g.code.endsWith("payback") ? "年" : g.code === "carbon" ? "tCO₂e/年" : g.code === "balanced" ? "分" : "元",
      g.ties.length > 1 ? g.ties.join("、") : "—", g.reason]),
  };
  const grids = objectives ? [...tables, objectives] : tables;
  const requiredTables = [
    { name: "系数表", columns: ["档位编号", "投资额（元）", "来源编号"] },
    { name: "比选矩阵表", columns: ["候选编号", "工程费（元）", "复算总投资（元）"] },
    { name: "投资估算表", columns: ["措施名称", "投资额（元）", "来源编号"], minimumRows: 2 },
    { name: "敏感性分析表", columns: ["筛选扰动场景"] },
    { name: "效益分享测算表", columns: ["测算效益（元）", "合同来源编号"] },
    ...(finance ? [{ name: "逐年现金流", columns: ["年份", "税后全投资净现金流（元）", "税后资本金净现金流（元）"],
      minimumRows: finance.projectFlows.length }] : []),
    ...(objectives ? [{ name: "多目标比选" }] : []),
  ];
  const checks: ReportReviewCheck[] = [];
  const totalInvestment = investments.rows.at(-1)?.[4];
  const lineCents = investments.rows.slice(0, -1).reduce((sum, row) => sum + (typeof row[4] === "number" ? cents(row[4]) : NaN), 0);
  if (typeof totalInvestment !== "number" || !Number.isFinite(lineCents) || cents(totalInvestment) !== lineCents) {
    checks.push({ code: "TOTAL_MISMATCH", itemId: investments.name, location: "合计 / 投资额（元）", message: "列示分项金额与投资估算合计不一致。",
      ...(Number.isFinite(lineCents) ? { expected: lineCents / 100 } : {}), ...(totalInvestment != null ? { actual: totalInvestment } : {}) });
  }
  const quality = finance ? "formal" : "draft";
  const preflight = validateNamedReportTables(grids, requiredTables, checks);
  enforceReportValidation(preflight, quality, "assembly");
  const selectedTierIds = new Set(decision.metrics.tierIds);
  const selectedCoefficients = coefficients.rows.filter(row => typeof row[0] === "string" && selectedTierIds.has(row[0]));
  const coefficientFinance = [0, 1, 2, 3, 4, 5, 11, 12, 13], coefficientEvidence = [0, 6, 7, 8, 9, 10, 14, 15, 16];
  const candidateFinance = [0, 1, 2, 3, 5, 11, 12, 13], candidateEvidence = [0, 6, 7, 8, 9, 10, 14, 15, 18, 19];
  const version = `${finance ? "审定版本" : "技术筛选草案"} ${run.id} / ${run.revision} · 基线 ${run.baseline.version}${revisions.length ? ` · 运行期签认 ${revisions.length} 个版本` : ""}`;
  const identified = run.baseline.projectData.fields.filter(field => field.kind !== "actual" && field.kind !== "unverified");
  const warning = [finance ? finance.assumptions.length ? "含默认假设，详见参数来源表" : "" : "筛选草案，完整财务待核", identified.some(field => field.kind === "demo") ? "演示量级，参数为演示值"
    : identified.length ? "本版含估算字段，核定类型见参数来源表" : ""].filter(Boolean).join(" · ") || undefined;
  const unissued = run.baseline.metrics.filter(metric => metric.value === undefined);
  const evidence = evidenceGrid(run, decision);
  const contractLabel = officeContractLabels[audit.contractType];
  evidence.rows.push(["合同类型", contractLabel, null, audit.contractSource, null, "合同核定"]);
  const title = run.projectName + (finance ? "合同能源方案审定报告" : "合同能源技术筛选草案");
  const advice = run.review.decision;
  const decisionSummary = advice?.status === "evaluated"
    ? `${advice.result.choice} · ${advice.result.backend === "jev" ? "Jev" : "本地规则"} · 评估 ${advice.evaluatedCount} / ${advice.eligibleCount} 个合格候选`
    : undefined;
  const shareRows = approval.contract ? audit.years : 1;
  const investmentSummary = finance ? [
    `措施工程费（元）${money(decision.metrics.investment)}，项目总投资（元）${money(finance.totalInvestment)}`,
    `税后全投资 NPV（元）${money(finance.projectNpv)}，税后资本金 NPV（元）${money(finance.equityNpv)}`,
    `税后全投资 IRR ${irrText(finance.projectIrr, finance.projectFlows)}，税后资本金 IRR ${irrText(finance.equityIrr, finance.equityFlows)}`,
  ] : [`筛选总投资（元）${money(decision.metrics.investment)}`, `筛选 NPV（元）${money(decision.metrics.npv)}`];
  const report = exportEnergySectionsWord({ title, subtitle: `${version}${warning ? ` · ${warning}` : ""}`, footer: warning, sections: [
    { title: "1 项目概况", paragraphs: [`项目 ${run.projectName}`, `合同类型 ${contractLabel}`, `计量边界 ${run.baseline.boundary}`, `预算（元）${money(run.portfolio.constraints.budget)}`, `基线期间 ${run.baseline.periodStart} 至 ${run.baseline.periodEnd}`] },
    { title: "2 现状分析", tables: [{ columns: ["核定指标", "数值", "单位", "依据"], rows: run.baseline.metrics.map(metric => [metric.label, metric.value ?? null, metric.unit ?? null, run.baseline.evidence[metric.id]?.source ?? metric.source ?? null]) }] },
    { title: "3 问题诊断", paragraphs: [
      ...(run.baseline.findings ?? []).map(finding => `${finding.label} · ${finding.observation} · 依据 ${finding.evidence.source}${finding.evidence.sourceDate ? ` · ${finding.evidence.sourceDate}` : ""}`),
      ...unissued.flatMap(item => run.baseline.evidence[item.id]?.source ? [`${item.label}待取得核定值，依据 ${run.baseline.evidence[item.id]!.source}`] : []),
    ],
      tables: run.review.risks.some(item => item.sourceId) ? [{ columns: ["档位", "问题", "影响等级", "依据"], rows: run.review.risks.filter(item => item.sourceId).map(item => [item.tierId, item.reason, riskLabels[item.level] ?? item.level, item.sourceId!]) }] : [] },
    { title: "4 节能技术方案", tables: [projectGrid(coefficients, coefficientFinance, selectedCoefficients), projectGrid(coefficients, coefficientEvidence, selectedCoefficients)] },
    { title: "5 方案比选", tables: [...(objectives ? [projectGrid(objectives, [0,1,2,3,4,5])] : []), projectGrid(candidates, candidateFinance), projectGrid(candidates, candidateEvidence),
      ...(finance ? [projectGrid(candidates, [0, 20, 21, 22, 23, 24, 25]), projectGrid(candidates, [0, 26, 27, 17])] : [])],
      paragraphs: ["筛选 NPV 采用稳定年净收益折现。", ...(finance ? ["入围组合按逐年税后现金流复算。"] : []),
        ...(objectives ? ["本次排序目标为" + objectiveLabels[run.review.preference.orientation ?? "npv"] + "。同值按全投资 NPV、总投资和编号依次排序。",
          "综合评分采用极差标准化，权重为 " + Object.entries(run.review.preference.weights ?? {}).map(([k,v]) => k + " " + v).join("、") + "。缺少必要指标的组合不参与该项排名。"] : []),
        ...run.result.scenarios.filter(scenario => scenario.status !== "optimal").map(scenario => `${scenario.label} ${scenario.status === "infeasible" ? "无可行方案" : "待核"}`)] },
    { title: finance ? "6 推荐方案与审定理由" : "6 技术筛选与复核理由", paragraphs: [`入选 ${decision.id} · ${decision.metrics.measures.map(item => item.name ?? item.id).join(" + ")}`, `审定人 ${approval.reviewer}`, `审定时间 ${approval.approvedAt}`, `工程师理由 ${approval.reason}`,
      ...(decisionSummary ? [`综合偏好建议 ${decisionSummary}，详见附录 C。`] : []),
      decision.rank === null ? "工程师定案未纳入本次目标排序。" : `规则排名 ${decision.rank} / 规则评分 ${decision.score}`,
      "审定闸门为人工复核。", ...approval.riskResolutions.map(item => `风险 ${item.riskId} · 处置 ${item.reason} · 依据 ${item.sourceId}`)] },
    { title: "7 投资与效益测算", paragraphs: [...investmentSummary, `筛选年净收益（元）${money(decision.metrics.annualNetBenefit)}`,
      `财务测算期 ${run.portfolio.finance.analysisYears} 年，折现率 ${run.portfolio.finance.discountRatePct}%`, approval.contract
        ? `效益分享按 ${audit.years} 年合同期与去重后的毛收益计列，合同依据 ${audit.contractSource}。`
        : `托管收入按核定服务费计列，合同依据 ${audit.contractSource}。`],
      tables: [investments, ...(finance ? [tables[5]!] : []),
        ...(approval.contract ? [projectGrid(sharing, [0, 1, 2, 3, 4, 5, 12, 13], sharing.rows.slice(0, shareRows)),
          projectGrid(sharing, [0, 5, 6, 7, 8, 9, 10, 11], sharing.rows.slice(0, shareRows))] : [])] },
    { title: "8 敏感性与风险", tables: [sensitivity], paragraphs: [...(run.result.sensitivity ? [`构成变化次数 ${run.result.sensitivity.robustness.compositionSwitches || 0}`] : []), ...decision.risk.map(item => `${riskLabels[item.level]} · ${item.reason}${item.sourceId ? ` · 依据 ${item.sourceId}` : ""}`)] },
    { title: "9 实施与 M&V 计划", paragraphs: [`核验以基线版本 ${run.baseline.version} 及其计量边界为准。`, `合同依据 ${audit.contractSource}。`,
      ...run.baseline.projectData.fields.filter(field => field.kind === "actual" && ["measurementMethod", "settlementInterim", "settlementFinal"].includes(field.id)).map(field => `${field.label} ${field.value} · 依据 ${field.evidenceSource ?? field.source ?? "待核"}`),
      "实施后在核验结算台账补录实测节能量。"] },
    { title: "附录 A 参数来源登记表", tables: [evidence] },
    { title: "附录 B 系数表全档位", tables: [projectGrid(coefficients, coefficientFinance), projectGrid(coefficients, coefficientEvidence)] },
    { title: "附录 C 决策记录", ...decisionAppendix(run, approval, candidates) },
    ...(revisions.length ? [{ title: "附录 D 签认实施核验与结算", paragraphs: revisions.map(item => `${item.periodStart} 至 ${item.periodEnd} · ${item.id} / r${item.version} · ${item.approval!.reviewer} · ${item.approval!.reason} · 指纹 ${item.fingerprint}`),
      tables: [projectGrid(sharing, [14, 16, 17, 18, 19, 27, 20], sharing.rows.slice(shareRows)),
        projectGrid(sharing, [14, 21, 22, 23, 24, 25, 26], sharing.rows.slice(shareRows))] }] : []),
  ] });

  const book = utils.book_new();
  book.Props = { Title: title, Subject: version, Comments: `审定指纹 ${run.fingerprint} · 系数表 ${run.coefficientTable.fingerprint}` };
  for (const grid of grids) {
    const sheet = utils.aoa_to_sheet([grid.columns, ...grid.rows, [], ["出件版本", version], ["审定指纹", run.fingerprint],
      ["系数表指纹", run.coefficientTable.fingerprint], ["合同类型", contractLabel, "合同依据", audit.contractSource],
      ...(warning ? [["资料口径", warning]] : []),
      ...(grid === candidates && decisionSummary ? [["综合偏好建议", decisionSummary], ["工程师定案", approval.candidateId]] : [])]);
    sheet["!cols"] = grid.columns.map((label, index) => ({ wch: index === 0 ? 22 : Math.min(36, Math.max(13, label.length * 2 + 4)) }));
    if (grid.rows.length) sheet["!autofilter"] = { ref: utils.encode_range({ s: { r: 0, c: 0 }, e: { r: grid.rows.length, c: grid.columns.length - 1 } }) };
    for (let index = 0; index < grid.rows.length; index++) for (const column of grid.money) {
      const cell = sheet[utils.encode_cell({ r: index + 1, c: column })];
      if (cell?.t === "n") cell.z = "#,##0.00;[Red]-#,##0.00";
    }
    utils.book_append_sheet(book, sheet, grid.name);
  }
  enforceReportValidation(preflight, quality, "export", "xlsx");
  const workbook = verifyOfficeOutputPackage(write(book, { bookType: "xlsx", type: "buffer", compression: true }) as Buffer, "xlsx");
  const settlementFingerprint = revisions.length ? createHash("sha256").update(JSON.stringify(revisions.map(item => item.fingerprint))).digest("hex") : null;
  const tag = `${finance ? "审定" : "技术筛选草案"}-${run.id}-r${run.revision}${settlementFingerprint ? `-实施-${settlementFingerprint.slice(0, 12)}` : ""}`;
  const reportName = `${tag}-方案报告.docx`, workbookName = `${tag}-${finance ? "测算与逐年现金流" : "测算五表"}.xlsx`;
  const checksum = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const products: Record<string,Uint8Array> = { [reportName]:report, [workbookName]:workbook };
  if (revisions.length) {
    const yuan = (value?:number|null)=>value == null ? "待核" : value.toFixed(2)+" 元";
    products[tag+"-实施核验与结算单.docx"] = exportEnergySectionsWord({
      title:"实施核验与结算单", subtitle:version+" · "+contractLabel,
      sections:revisions.map(item=>({
        title:item.periodStart+" 至 "+item.periodEnd+" · "+item.id+" / r"+item.version,
        paragraphs:[
          "基线版本 "+item.baselineVersion+" · 审定方案 "+decision.id+" · 合同依据 "+audit.contractSource,
          "计划投资 "+yuan(item.plannedInvestment)+"，实际投资 "+yuan(item.actualInvestment?.amount)+"，偏差 "+yuan(item.investmentVariance),
          ...item.measuredPeriodSavings.map(m=>(settlementLabels[m.commodity] ?? m.commodity)+" "+(m.quantity ?? "待核")+" "+m.unit+" · 依据 "+m.sourceIds.join("、")),
          "本期毛收益 "+yuan(item.settlement?.grossBenefit)+"，净收益 "+yuan(item.settledNetBenefit),
          "服务方 "+yuan(item.settlement?.serviceProviderBenefit)+"，用能单位 "+yuan(item.settlement?.customerBenefit)+"，留存亏损 "+yuan(item.settlement?.retainedDeficit),
          "签认人 "+item.approval!.reviewer+" · "+item.approval!.approvedAt+" · "+item.approval!.reason,
          "资料编号 "+item.sourceIds.join("、"), "核验指纹 "+item.fingerprint,
          "本单记录核验与收益分配，不证明实际收付款。"
        ]}))
    });
  }
  const bytes = zipSync({ ...products,
    [`${tag}-出件记录.json`]: strToU8(JSON.stringify({ reviewId: run.id, revision: run.revision,
      reviewFingerprint: run.fingerprint, baselineVersion: run.baseline.version, baselineFingerprint: run.baseline.fingerprint,
      coefficientFingerprint: run.coefficientTable.fingerprint, contractType: audit.contractType,
      viewpoint: officeContractView[audit.contractType], candidateId: decision.id, investment: money(finance?.totalInvestment ?? decision.metrics.investment),
      engineeringInvestment: money(decision.metrics.investment),
      annualNetBenefit: money(decision.metrics.annualNetBenefit), npv: money(finance?.projectNpv ?? decision.metrics.npv),
      npvBasis: finance ? "project_after_tax" : "screening", screeningNpv: money(decision.metrics.npv),
      financialReview: finance ?? null, financeEvidence: run.financialReview ?? null, sourceIds: finance?.sourceIds ?? decision.metrics.sourceIds,
      objectives: run.review.objectives, preference: run.review.preference, decision: run.review.decision, approval, settlementFingerprint, settlementVersions: revisions, files: Object.keys(products),
      preflight,
      fileFingerprints: Object.fromEntries(Object.entries(products).map(([name,bytes])=>[name,checksum(bytes)])) }, null, 2)) }, { level: 5 });
  return { name: `${tag}-联合出件.zip`, mimeType: "application/zip", bytes };
}
