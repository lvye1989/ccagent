import { createHash } from "node:crypto";
import { z } from "zod";
import { EnergyError } from "./energy-error.js";
import type { OfficeDatabaseBaselineVersion } from "./office-database-baseline.js";
import { MAX_MV_METER_ROWS, mvCommoditySchema, mvDateSchema, mvIdentifierSchema, mvMagnitudeSchema, mvMeterReadingSchema,
  mvNonnegativeSchema, mvUnits, type MvCommodity, type MvMeterReading, type MvReadingSource } from "./mv-meter-import.js";

export { MAX_MV_METER_BYTES, parseMvMeterFile, type MvReadingSource } from "./mv-meter-import.js";

const source = { sourceId: mvIdentifierSchema, sourceDate: mvDateSchema };
const expense = z.strictObject({ amount: mvNonnegativeSchema, ...source });
const verifiedBaselinePeriod = expense.extend({ baselinePeriodStart: mvDateSchema, baselinePeriodEnd: mvDateSchema,
  comparability: z.strictObject(source).optional()
    .describe("基线与报告期的日历窗口不一致时，用于登记双方核定可比性的依据。"),
});
const adjustment = z.strictObject({
  direct: z.strictObject({ amount: mvMagnitudeSchema, ...source }).optional()
    .describe("合同核准的同单位有符号修正量。双方确认无需修正时填 0，并保留该确认依据。"),
  variables: z.array(z.strictObject({ name: mvIdentifierSchema, unit: mvIdentifierSchema,
    baselineValue: mvMagnitudeSchema, reportingValue: mvMagnitudeSchema, coefficient: mvMagnitudeSchema, ...source,
  })).min(1).max(20).optional().describe("合同核准的气象或运行修正变量，修正量为（报告期值−基线期值）×核准系数。"),
}).refine(value => value.direct !== undefined || value.variables !== undefined, "须提供至少一项具有证据的基线修正或明确确认无需修正");

const billing = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("metered"), unitRate: mvNonnegativeSchema, ...source }),
  z.strictObject({ mode: z.literal("approved_amount"), amount: mvMagnitudeSchema, ...source }),
  z.strictObject({ mode: z.literal("excluded"), ...source }),
]);
const percent = z.number().finite().min(0).max(100);
const uncertainty = z.strictObject({
  lowerBound: mvMagnitudeSchema,
  upperBound: mvMagnitudeSchema,
  confidencePct: percent.positive().optional(),
  method: mvIdentifierSchema.describe("形成节约量上下限的方法，与已核准的结算期和介质口径一致。"),
  ...source,
  crossingZeroPolicy: z.discriminatedUnion("mode", [z.strictObject({ mode: z.literal("interval_lower"), ...source }),
    z.strictObject({ mode: z.literal("contract_lower"), amount: mvMagnitudeSchema, ...source })]).optional(),
}).refine(value => value.lowerBound <= value.upperBound, "不确定度区间下限不得大于上限");
const deficitPolicy = z.discriminatedUnion("mode", [z.strictObject({ mode: z.literal("hold") }), z.strictObject({ mode: z.literal("zero_payment") }),
  z.strictObject({ mode: z.literal("proportional"), serviceProviderPct: percent })]);
const sharing = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("proportional"), serviceProviderPct: percent, ...source, deficitPolicy: deficitPolicy.optional() }),
  z.strictObject({ mode: z.literal("marginal"), bands: z.array(z.strictObject({ through: mvNonnegativeSchema.nullable(), serviceProviderPct: percent })).min(1).max(20),
    ...source, deficitPolicy: deficitPolicy.optional() }),
]).superRefine((value, context) => {
  if (value.mode !== "marginal") return;
  let last = 0;
  value.bands.forEach((band, index) => {
    const final = index === value.bands.length - 1;
    if (final ? band.through !== null : band.through === null || Math.round(band.through * 100) <= last) {
      context.addIssue({ code: "custom", path: ["bands", index, "through"], message: "阶梯上限必须按金额递增且最后一级不设上限" });
    }
    if (band.through !== null) last = Math.round(band.through * 100);
  });
});

export const mvSettlementInputSchema = z.strictObject({
  baselineVersion: z.number().int().positive(),
  baselineFingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
  boundary: z.string().trim().min(1).max(500).regex(/^[^\u0000-\u001f\u007f]+$/u),
  periodStart: mvDateSchema,
  periodEnd: mvDateSchema,
  commodities: z.array(z.strictObject({
    commodity: mvCommoditySchema,
    meters: z.array(mvIdentifierSchema).min(1).max(400)
      .describe("合同已确认相互独立、合计覆盖该介质结算边界的表计。不要同时计入总表及相同用量的分表。"),
    meterScopeSourceId: mvIdentifierSchema,
    periodBaseline: verifiedBaselinePeriod.optional()
      .describe("非整年结算时，登记已核定的基线子期间、实测用量和证据。工具不按年总量摊估分期基线。"),
    adjustment: adjustment.optional(),
    billing: billing.optional(),
    uncertainty: uncertainty.optional(),
    emissionFactor: expense.optional().describe("核定的 kgCO₂e/计量单位排放或能水关联减碳因子。"),
  })).min(1).max(5),
  readings: z.array(mvMeterReadingSchema).max(MAX_MV_METER_ROWS),
  operatingCost: expense.optional().describe("同一结算期实付新增运维费用，核定为零时填 0 和凭证。"),
  actualInvestment: expense.optional().describe("与审定方案一致口径的已核定实际造价，含对应凭证。"),
  sharing: sharing.optional(),
}).superRefine((value, context) => {
  if (value.periodEnd < value.periodStart) context.addIssue({ code: "custom", path: ["periodEnd"], message: "结算期间结束日期不能早于开始日期" });
  const commodities = new Set<MvCommodity>();
  value.commodities.forEach((entry, index) => {
    if (commodities.has(entry.commodity)) context.addIssue({ code: "custom", path: ["commodities", index, "commodity"], message: "能源介质只能指定一次结算规则" });
    commodities.add(entry.commodity);
    if (new Set(entry.meters).size !== entry.meters.length) context.addIssue({ code: "custom", path: ["commodities", index, "meters"], message: "表计编号不能重复" });
    if (entry.adjustment?.variables && new Set(entry.adjustment.variables.map(item => item.name)).size !== entry.adjustment.variables.length) {
      context.addIssue({ code: "custom", path: ["commodities", index, "adjustment", "variables"], message: "同一修正变量不能重复计入" });
    }
  });
});

export type MvSettlementInput = z.infer<typeof mvSettlementInputSchema>;
type Commodity = MvSettlementInput["commodities"][number];
type MvIssue = { code: string; message: string; commodity?: MvCommodity; meterId?: string; sourceIds?: string[] };
type LocatedReading = MvMeterReading & { sourceRow?: number };

const baselineMetrics = { electricity: "electricityKwh", water: "waterM3", heat: "heatGj", gas: "gasM3", gasoline: "gasolineL" } as const;
const commodityLabels = { electricity: "电力", water: "用水", heat: "热力", gas: "燃气", gasoline: "汽油" } as const;
const dateStep = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const naturalYear = (start: string, end: string) => start.endsWith("-01-01") && end === `${start.slice(0, 4)}-12-31`;
const days = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
const close = (left: number, right: number) => Math.abs(left - right) <= Math.max(1e-8, Math.max(Math.abs(left), Math.abs(right)) * 1e-12);
const distinct = (items: string[]) => [...new Set(items)];
const cents = (amount: number): number | null => {
  const scaled = amount * 100;
  const rounded = Math.sign(scaled) * Math.round(Math.abs(scaled) + Math.min(1e-7, Math.abs(scaled) * Number.EPSILON));
  return Number.isSafeInteger(rounded) ? rounded || 0 : null;
};

function volume(row: MvMeterReading): number { return row.consumption ?? (row.endReading! - row.startReading!); }

function verifyMeter(commodity: MvCommodity, meterId: string, rows: LocatedReading[], start: string, end: string) {
  const sorted = [...rows].sort((left, right) => left.periodStart.localeCompare(right.periodStart) || left.periodEnd.localeCompare(right.periodEnd));
  const sourceIds = distinct(sorted.map(row => row.sourceId));
  const issues: MvIssue[] = [];
  const issue = (code: string, message: string, refs = sourceIds) => issues.push({ code, message, commodity, meterId, sourceIds: refs });
  let expected = start;
  let total = 0;
  let last: LocatedReading | undefined;
  for (const row of sorted) {
    if (row.periodStart < start || row.periodEnd > end) {
      issue("outside_period", "抄表记录超出结算期间，需提供准确的结算期分段记录。", [row.sourceId]);
      continue;
    }
    const refs = distinct([row.sourceId, ...(last ? [last.sourceId] : [])]);
    if (row.periodStart < expected) issue("overlapping_meter_period", "同一表计的抄表期间存在重复或重叠。", refs);
    else if (row.periodStart > expected) issue("missing_meter_period", `表计在 ${expected} 起缺少连续区间记录。`, refs);
    else if (last?.endReading !== undefined && row.startReading !== undefined && !close(last.endReading, row.startReading)) {
      issue("meter_register_discontinuity", "上一段期末读数与下一段期初读数不一致，请核对更换、归零或录入情况。", refs);
    }
    total += volume(row);
    const next = dateStep(row.periodEnd);
    if (next > expected) { expected = next; last = row; }
  }
  if (expected <= end) issue("incomplete_meter_coverage", `缺少截至 ${end} 的完整实测覆盖。`);
  return { meterId, measuredConsumption: issues.length ? null : total, sourceIds,
    rows: sorted.map(row => ({ periodStart: row.periodStart, periodEnd: row.periodEnd, measuredConsumption: volume(row), sourceId: row.sourceId,
      ...(row.sourceRow !== undefined && { sourceRow: row.sourceRow }) })), issues };
}

function approvedBaselineQuantity(input: MvSettlementInput, baseline: OfficeDatabaseBaselineVersion, entry: Commodity, issues: MvIssue[]) {
  const metricId = baselineMetrics[entry.commodity];
  const metric = baseline.metrics.find(item => item.id === metricId);
  const evidence = baseline.evidence[metricId];
  const label = commodityLabels[entry.commodity];
  const baselineRefs = evidence ? [evidence.source] : [];
  if (metric?.value === undefined || !Number.isFinite(metric.value) || metric.value < 0 || evidence?.kind !== "actual" || metric.unit !== mvUnits[entry.commodity]) {
    issues.push({ code: "missing_signed_baseline", commodity: entry.commodity, message: `核定基线缺少与当前单位对应的${label}实测量。`, sourceIds: baselineRefs });
    return null;
  }
  const subset = entry.periodBaseline;
  if (subset === undefined) {
    if (!naturalYear(input.periodStart, input.periodEnd) || !naturalYear(baseline.periodStart, baseline.periodEnd)) {
      issues.push({ code: "missing_period_baseline", commodity: entry.commodity,
        message: "非整年结算需提供核定的基线子期间和同口径实测量。", sourceIds: baselineRefs });
      return null;
    }
    return { amount: metric.value, periodStart: baseline.periodStart, periodEnd: baseline.periodEnd, sourceIds: baselineRefs,
      evidence: [{ sourceId: evidence.source, sourceDate: evidence.date }] };
  }
  const sourceIds = distinct([...baselineRefs, subset.sourceId, ...(subset.comparability ? [subset.comparability.sourceId] : [])]);
  if (subset.baselinePeriodStart < baseline.periodStart || subset.baselinePeriodEnd > baseline.periodEnd
    || subset.baselinePeriodEnd < subset.baselinePeriodStart || subset.amount > metric.value && !close(subset.amount, metric.value)) {
    issues.push({ code: "invalid_period_baseline", commodity: entry.commodity,
      message: "提交的实测用量或子期间超出已签认基线范围。", sourceIds });
    return null;
  }
  if (subset.baselinePeriodStart === baseline.periodStart && subset.baselinePeriodEnd === baseline.periodEnd && !close(subset.amount, metric.value)) {
    issues.push({ code: "inconsistent_period_baseline", commodity: entry.commodity, message: "整期基线实测用量需与签认数据一致。", sourceIds });
    return null;
  }
  const sameCalendarWindow = subset.baselinePeriodStart.slice(4) === input.periodStart.slice(4) && subset.baselinePeriodEnd.slice(4) === input.periodEnd.slice(4)
    && Math.abs(days(subset.baselinePeriodStart, subset.baselinePeriodEnd) - days(input.periodStart, input.periodEnd)) <= 1;
  if (!sameCalendarWindow && !subset.comparability) {
    issues.push({ code: "period_comparability_unverified", commodity: entry.commodity,
      message: "基线子期间和结算期的日历窗口不同，请登记双方确认可比性的依据。", sourceIds });
    return null;
  }
  return { amount: subset.amount, periodStart: subset.baselinePeriodStart, periodEnd: subset.baselinePeriodEnd, sourceIds,
    evidence: [{ sourceId: evidence.source, sourceDate: evidence.date }, { sourceId: subset.sourceId, sourceDate: subset.sourceDate },
      ...(subset.comparability ? [subset.comparability] : [])] };
}

function isFixedAreaHeat(baseline: OfficeDatabaseBaselineVersion) {
  return baseline.projectData.fields.some(field => field.id === "heatBillingMode" && /面积/u.test(field.value) && !/两部制/u.test(field.value));
}

function calculationLine(input: MvSettlementInput, baseline: OfficeDatabaseBaselineVersion, entry: Commodity, readings: LocatedReading[]) {
  const issues: MvIssue[] = [];
  const byMeter = new Map<string, LocatedReading[]>();
  for (const row of readings) {
    const group = byMeter.get(row.meterId) ?? [];
    group.push(row);
    byMeter.set(row.meterId, group);
  }
  const registered = new Set(entry.meters);
  for (const [meterId, group] of byMeter) {
    if (!registered.has(meterId)) issues.push({ code: "unregistered_meter", message: "表计未列入此介质的签认计量边界。", commodity: entry.commodity,
      meterId, sourceIds: distinct(group.map(row => row.sourceId)) });
  }
  const meters = entry.meters.map(id => verifyMeter(entry.commodity, id, byMeter.get(id) ?? [], input.periodStart, input.periodEnd));
  for (const meter of meters) issues.push(...meter.issues);
  const measuredConsumption = issues.length ? null : meters.reduce((sum, item) => sum + item.measuredConsumption!, 0);
  const unadjustedBaseline = approvedBaselineQuantity(input, baseline, entry, issues);
  const adjustmentTerms = [
    ...(entry.adjustment?.direct ? [{ name: "合同核准直接修正", ...entry.adjustment.direct }] : []),
    ...(entry.adjustment?.variables ?? []).map(item => ({ ...item, amount: (item.reportingValue - item.baselineValue) * item.coefficient })),
  ];
  const adjusted = unadjustedBaseline && entry.adjustment ? unadjustedBaseline.amount + adjustmentTerms.reduce((sum, item) => sum + item.amount, 0) : null;
  const adjustedBaseline = adjusted !== null && Number.isFinite(adjusted) && adjusted >= 0 ? adjusted : null;
  if (!entry.adjustment) issues.push({ code: "missing_adjustment", commodity: entry.commodity, message: "缺少合同核准的基线修正或者无需修正的确认。" });
  else if (adjusted !== null && adjustedBaseline === null) issues.push({ code: "invalid_adjusted_baseline", commodity: entry.commodity,
    message: "修正后基线超出可核算范围，请复核合同修正项。", sourceIds: adjustmentTerms.map(item => item.sourceId) });

  const savings = adjustedBaseline === null || measuredConsumption === null ? null : adjustedBaseline - measuredConsumption;
  let settlementQuantity = savings;
  let quantityBasis: "point" | "pending" | "interval_lower" | "contract_lower" = savings === null ? "pending" : "point";
  const interval = entry.uncertainty;
  const crossesZero = Boolean(interval && interval.lowerBound !== interval.upperBound && interval.lowerBound <= 0 && interval.upperBound >= 0);
  if (savings !== null && interval) {
    const { lowerBound, upperBound, sourceId, crossingZeroPolicy } = interval;
    if (savings < lowerBound && !close(savings, lowerBound) || savings > upperBound && !close(savings, upperBound)) {
      settlementQuantity = null;
      quantityBasis = "pending";
      issues.push({ code: "uncertainty_excludes_estimate", commodity: entry.commodity, message: "节约量点估计超出登记的不确定度区间。", sourceIds: [sourceId] });
    } else if (crossesZero && entry.billing?.mode === "metered") {
      const agreed = crossingZeroPolicy?.mode === "interval_lower" ? lowerBound : crossingZeroPolicy?.amount;
      if (!crossingZeroPolicy || agreed === undefined || agreed < lowerBound || agreed > upperBound) {
        settlementQuantity = null;
        quantityBasis = "pending";
        issues.push({ code: "uncertainty_crosses_zero", commodity: entry.commodity,
          message: "节约量区间跨零，请登记合同约定的下限结算口径和凭证。", sourceIds: [sourceId, ...(crossingZeroPolicy ? [crossingZeroPolicy.sourceId] : [])] });
      } else {
        settlementQuantity = agreed;
        quantityBasis = crossingZeroPolicy.mode;
      }
    }
  }
  let grossCents: number | null = null;
  if (!entry.billing) issues.push({ code: "missing_billing", commodity: entry.commodity, message: "缺少经确认的计价或不纳入结算依据。" });
  else if (entry.billing.mode === "metered" && entry.commodity === "heat" && isFixedAreaHeat(baseline)) {
    issues.push({ code: "heat_billing_mismatch", commodity: entry.commodity, message: "签认项目采用面积热价，请提供核定收益金额或不纳入结算依据。",
      sourceIds: [entry.billing.sourceId] });
  } else if (savings !== null && (entry.billing.mode !== "metered" || settlementQuantity !== null)) {
    const gross = entry.billing.mode === "approved_amount" ? entry.billing.amount : entry.billing.mode === "excluded" ? 0 : settlementQuantity! * entry.billing.unitRate;
    grossCents = cents(gross);
    if (grossCents === null) issues.push({ code: "invalid_gross_benefit", commodity: entry.commodity,
      message: "收益金额超出可核算范围。", sourceIds: [entry.billing.sourceId] });
  }
  const carbonReductionTons = savings !== null && entry.emissionFactor ? savings * entry.emissionFactor.amount / 1000 : null;
  const sourceIds = distinct([entry.meterScopeSourceId, ...(unadjustedBaseline?.sourceIds ?? []), ...readings.map(item => item.sourceId),
    ...issues.flatMap(item => item.sourceIds ?? []),
    ...adjustmentTerms.map(item => item.sourceId), ...(entry.billing ? [entry.billing.sourceId] : []), ...(entry.emissionFactor ? [entry.emissionFactor.sourceId] : []),
    ...(interval ? [interval.sourceId, ...(interval.crossingZeroPolicy ? [interval.crossingZeroPolicy.sourceId] : [])] : [])]);
  return { commodity: entry.commodity, unit: mvUnits[entry.commodity], meterScopeSourceId: entry.meterScopeSourceId, measuredConsumption, unadjustedBaseline,
    adjustmentTerms, adjustedBaseline, savings, billing: entry.billing ?? null, grossBenefit: grossCents === null ? null : grossCents / 100,
    settlementQuantity: entry.billing?.mode === "metered" ? settlementQuantity : null,
    settlementQuantityBasis: entry.billing?.mode === "metered" ? quantityBasis : "not_applicable" as const,
    uncertainty: interval ? { ...interval, crossesZero } : null,
    carbonReductionTons, emissionFactor: entry.emissionFactor ?? null, sourceIds, meters, issues };
}

function distribute(netCents: number, rules: NonNullable<MvSettlementInput["sharing"]>) {
  if (netCents < 0) {
    if (rules.deficitPolicy?.mode === "zero_payment") return { serviceProviderCents: 0, customerCents: 0, retainedDeficit: -netCents / 100 };
    if (rules.deficitPolicy?.mode !== "proportional") return null;
    const serviceProviderCents = -Math.round(-netCents * rules.deficitPolicy.serviceProviderPct / 100);
    return { serviceProviderCents, customerCents: netCents - serviceProviderCents, retainedDeficit: 0 };
  }
  let unrounded = 0;
  if (rules.mode === "proportional") unrounded = netCents * rules.serviceProviderPct / 100;
  else {
    let prior = 0;
    for (const { through, serviceProviderPct } of rules.bands) {
      const cap = through === null ? netCents : Math.min(netCents, Math.round(through * 100));
      unrounded += Math.max(0, cap - prior) * serviceProviderPct / 100;
      prior = cap;
      if (cap === netCents) break;
    }
  }
  const serviceProviderCents = Math.round(unrounded);
  return { serviceProviderCents, customerCents: netCents - serviceProviderCents, retainedDeficit: 0 };
}

export function calculateMvSettlement(value: unknown, baseline: OfficeDatabaseBaselineVersion, options: { readingSource?: MvReadingSource } = {}) {
  const parsed = mvSettlementInputSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new EnergyError(`运行核验参数无效（${issue.path.join(".")}）：${issue.message}。`, 400, "ENERGY_MV_INPUT");
  }
  const input = parsed.data;
  if (input.baselineVersion !== baseline.version || input.baselineFingerprint !== baseline.fingerprint || input.boundary !== baseline.boundary) {
    throw new EnergyError("运行核验所用版本或计量边界与项目已签认基线不一致。", 409, "ENERGY_MV_BASELINE");
  }
  if (input.periodStart <= baseline.periodEnd) {
    throw new EnergyError("运行核验时段必须晚于签认基线期间。", 400, "ENERGY_MV_PERIOD");
  }
  const readingSource = options.readingSource ?? null;
  if (readingSource && (readingSource.rows.length !== input.readings.length || !/^[0-9a-f]{64}$/u.test(readingSource.sha256))) {
    throw new EnergyError("抄表文件与记录的行号或哈希不匹配。", 400, "ENERGY_MV_METER_SOURCE");
  }
  const rowsByCommodity = new Map<MvCommodity, LocatedReading[]>();
  for (const [index, row] of input.readings.entries()) {
    const list = rowsByCommodity.get(row.commodity) ?? [];
    list.push({ ...row, ...(readingSource && { sourceRow: readingSource.rows[index] }) });
    rowsByCommodity.set(row.commodity, list);
  }
  const lines = input.commodities.map(item => calculationLine(input, baseline, item, rowsByCommodity.get(item.commodity) ?? []));
  const required = new Set(input.commodities.map(item => item.commodity));
  const unassigned: MvIssue[] = [...rowsByCommodity.entries()].filter(([commodity]) => !required.has(commodity)).map(([commodity, list]) =>
    ({ code: "unassigned_commodity", commodity, message: "上传的能源介质未配置合同计量及结算规则。", sourceIds: distinct(list.map(item => item.sourceId)) }));
  const issues: MvIssue[] = [...lines.flatMap(item => item.issues), ...unassigned];
  const grossCents = lines.every(item => item.grossBenefit !== null) && !unassigned.length
    ? cents(lines.reduce((total, item) => total + item.grossBenefit!, 0)) : null;
  if (lines.every(item => item.grossBenefit !== null) && !unassigned.length && grossCents === null) {
    issues.push({ code: "invalid_gross_benefit", message: "合计收益金额超出可核算范围。" });
  }
  const operatingCents = input.operatingCost ? cents(input.operatingCost.amount) : null;
  if (operatingCents === null) issues.push({ code: "missing_operating_cost", message: "请提供本结算期实际新增运维金额和凭证。" });
  if (!input.sharing) issues.push({ code: "missing_sharing", message: "请登记经双方确认的收益分享规则和合同凭证。" });
  const netCents = grossCents !== null && operatingCents !== null && Number.isSafeInteger(grossCents - operatingCents) ? grossCents - operatingCents : null;
  if (grossCents !== null && operatingCents !== null && netCents === null) issues.push({ code: "invalid_net_benefit", message: "净收益金额超出可核算范围。" });
  const parties = netCents !== null && input.sharing ? distribute(netCents, input.sharing) : null;
  if (netCents !== null && netCents < 0 && input.sharing && !parties) issues.push({ code: "missing_deficit_policy",
    message: "结算期为负净收益，须按合同确认亏损处理方式。", sourceIds: [input.sharing.sourceId] });
  const status = parties && !issues.length ? "ready" as const : "partial" as const;
  const sourceIds = distinct([...lines.flatMap(line => line.sourceIds), ...unassigned.flatMap(item => item.sourceIds ?? []),
    ...[input.operatingCost, input.actualInvestment, input.sharing].flatMap(item => item ? [item.sourceId] : [])]);
  const baselineRef = { version: baseline.version, fingerprint: baseline.fingerprint, projectDataFingerprint: baseline.projectData.fingerprint,
    reviewer: baseline.reviewer, reviewedAt: baseline.reviewedAt, boundary: baseline.boundary, periodStart: baseline.periodStart, periodEnd: baseline.periodEnd };
  const fingerprint = createHash("sha256").update(JSON.stringify({ input, baseline: baselineRef, readingSource })).digest("hex");
  return {
    schemaVersion: 1 as const, status, fingerprint, baseline: baselineRef, boundary: input.boundary,
    periodStart: input.periodStart, periodEnd: input.periodEnd, lines, sourceIds, readingSource, issues,
    settlement: { grossBenefit: grossCents === null ? null : grossCents / 100, operatingCost: input.operatingCost ?? null,
      netBenefit: netCents === null ? null : netCents / 100, sharing: input.sharing ?? null,
      serviceProviderBenefit: parties ? parties.serviceProviderCents / 100 : null,
      customerBenefit: parties ? parties.customerCents / 100 : null, retainedDeficit: parties?.retainedDeficit ?? null },
    actualInvestment: input.actualInvestment ?? null,
  };
}

export type MvSettlementResult = ReturnType<typeof calculateMvSettlement>;
