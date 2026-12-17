import { probabilityDiagnostics } from "./office-decision-calibration.js";
import { EnergyError } from "./energy-error.js";
import { mvUnits } from "./mv-meter-import.js";
import type { ReviewBoard } from "./office-rsi-review.js";
import type { rsiArchive } from "./office-rsi-archive.js";

export type Archive = Awaited<ReturnType<typeof rsiArchive>>;
type Sample = Archive["items"][number];
type Project = Archive["projects"][number] & { title?: string };
type Maybe = number | null | undefined;
const valid = (n: Maybe): n is number => typeof n === "number" && Number.isFinite(n);
const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const pair = (project: string, id: string) => JSON.stringify([project, id]);
const day = 86400000;
const fuels = {
  electricity: ["节电量", "electricityKwh"], water: ["节水量", "waterM3"],
  gas: ["节气量", "gasM3"], heat: ["节热量", "heatGj"], gasoline: ["节油量", "gasolineL"],
} as const;
type Fuel = keyof typeof fuels;
type Plan = { schemeFingerprint: string; candidateId: string; plannedAnnualSavings?: Record<string, number>;
  plannedInvestment?: number; plannedAnnualNetBenefit?: number };
type Result = { fingerprint: string; periodStart: string; periodEnd: string; actualInvestment: Maybe;
  savings: { commodity: string; unit: string; quantity: Maybe }[] };
type Period = { row: Sample; plan: Plan; result: Result; net?: number };
type Difference = {
  projectId: string; scheme: string; candidate: string; year: string; metric: string; unit: string;
  predicted: number | null; actual: number | null; delta: number | null; relative: number | null;
  reason: string; sources: string[];
};
type Choice = { projectId: string; scheme: string; group: string; observedAt: string; selected: string | null;
  recommended: string; accepted: boolean; raw: number; used: number; version?: string; revision?: number;
  scope: string; backend: string; model: string; policy: string; reason: string };
const invalid = () => new EnergyError("实绩与签认版本无法对应，请复核来源。", 409, "ENERGY_RSI_LINK");

function assessment(rows: Choice[]) {
  const diagnostics = (key: "raw" | "used") =>
    probabilityDiagnostics(rows.map(row => ({ predicted: row[key], observed: row.accepted })));
  const before = diagnostics("raw"), after = diagnostics("used");
  return { count: rows.length, before, after,
    gain: before.brier === null || after.brier === null ? null : before.brier - after.brier };
}

// Compare the originally issued probabilities on the same replies, without refitting on those replies.
function choices(samples: Sample[], projects: Map<string, Project>) {
  const rows: Choice[] = [];
  for (const sample of samples) {
    if (sample.kind !== "decision" || sample.evidence !== "customer" || sample.origin !== "actual") continue;
    const projectId = sample.projectIds[0]!;
    const input = sample.input as { scope: string; evaluatedCount: number };
    const decision = sample.decision as { rawAcceptance: number; acceptance: number; backend: string; model: string;
      calibrationVersion?: string; policyRelease?: { revision: number }; choice: string };
    const result = sample.outcome as { accepted: boolean; observedAt: string; finalCandidateId: string | null };
    if (!decision || typeof result?.accepted !== "boolean" || !projects.has(projectId) ||
        ![decision.rawAcceptance, decision.acceptance].every(n => valid(n) && n >= 0 && n <= 1)) throw invalid();
    rows.push({ projectId, scheme: sample.runId, observedAt: result.observedAt, selected: result.finalCandidateId,
      group: projects.get(projectId)!.splitGroup, recommended: decision.choice, accepted: result.accepted,
      raw: decision.rawAcceptance, used: decision.acceptance, version: decision.calibrationVersion,
      revision: decision.policyRelease?.revision, scope: input.scope, backend: decision.backend,
      model: decision.model, policy: sample.version, reason: input.evaluatedCount > 1 ? "" : "非多候选比选" });
  }
  rows.sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt) || a.scheme.localeCompare(b.scheme));
  const seen = new Set<string>();
  const cohorts = new Map<string, Choice[]>();
  for (const row of rows) {
    if (row.reason) continue;
    const family = [row.scope, row.backend, row.model, row.policy];
    const key = JSON.stringify([row.group, ...family]);
    if (seen.has(key)) { row.reason = "同组重复答复"; continue; }
    seen.add(key);
    if (row.version) {
      const group = JSON.stringify([...family, row.revision]);
      const cohort = cohorts.get(group) ?? [];
      cohort.push(row);
      cohorts.set(group, cohort);
    }
  }
  const eligible = rows.filter(r => !r.reason);
  const calibrated = eligible.filter(r => r.version);
  return { rows, count: eligible.length, acceptedRate: mean(eligible.map(row => Number(row.accepted))),
    predictedRate: mean(eligible.map(row => row.used)), all: assessment(eligible), paired: assessment(calibrated),
    releases: Array.from(cohorts.values(), cohort => {
      const { scope, backend, model, policy, revision } = cohort[0]!;
      const { count, before, after, gain } = assessment(cohort);
      return { scope, backend, model, policy, revision, count, before: before.brier, after: after.brier, gain };
    }) };
}

function periods(samples: Sample[]) {
  const byId = new Map<string, Period>();
  const signed = new Map<string, Sample>();
  for (const row of samples) {
    if (row.kind === "decision") signed.set(pair(row.projectIds[0]!, row.runId), row);
  }
  for (const row of samples) {
    if (row.kind !== "settlement" || row.origin !== "actual" || row.evidence !== "measured") continue;
    const plan = row.input as Plan, result = row.outcome as Result;
    const scheme = signed.get(pair(row.projectIds[0]!, row.relatedRunId!));
    if (!scheme || (scheme.input as { fingerprint: string }).fingerprint !== plan.schemeFingerprint ||
        (scheme.correction as { candidateId?: string } | null)?.candidateId !== plan.candidateId) throw invalid();
    byId.set(pair(row.projectIds[0]!, row.runId), { row, plan, result });
  }
  for (const row of samples) {
    if (row.kind !== "financial" || row.origin !== "actual" || row.evidence !== "financial") continue;
    const meter = byId.get(pair(row.projectIds[0]!, row.runId));
    if (!meter) continue; // Legacy settlements never become measured P4 examples via a later receipt.
    const link = row.input as Plan & { settlementFingerprint: string; periodStart: string; periodEnd: string };
    const value = row.outcome as { metric: string; amount: number; currency: string };
    if (meter.row.relatedRunId !== row.relatedRunId || link.schemeFingerprint !== meter.plan.schemeFingerprint ||
        link.settlementFingerprint !== meter.result.fingerprint || link.candidateId !== meter.plan.candidateId ||
        link.periodStart !== meter.result.periodStart || link.periodEnd !== meter.result.periodEnd || value.currency !== "CNY") throw invalid();
    if (value.metric === "netBenefit") {
      if (meter.net !== undefined || !valid(value.amount)) throw invalid();
      meter.net = value.amount;
    }
  }
  return [...byId.values()];
}

function differences(verified: Period[]) {
  const rows: Difference[] = [];
  const years = new Map<string, Period[]>(), investments = new Map<string, Period[]>();
  function append(group: Period[], year: string, metric: string, unit: string, forecast: Maybe, actual: Maybe, reason = "") {
    const { row, plan } = group[0]!;
    const predicted = forecast ?? null;
    if (!reason && !valid(predicted)) reason = "缺少同口径预测";
    if (!reason && !valid(actual)) reason = "缺少实绩";
    const delta = !reason && valid(predicted) && valid(actual) ? actual - predicted : null;
    rows.push({ projectId: row.projectIds[0]!, scheme: row.relatedRunId!, candidate: plan.candidateId,
      year, metric, unit, predicted, actual: actual ?? null, delta,
      relative: delta !== null && predicted ? delta / Math.abs(predicted) : null,
      reason: !reason && predicted === 0 ? "预测为零，仅比较绝对差额" : reason, sources: group.map(p => p.row.runId) });
  }
  for (const p of verified) {
    const key = pair(p.row.projectIds[0]!, p.row.relatedRunId!);
    const start = p.result.periodStart.slice(0, 4), end = p.result.periodEnd.slice(0, 4);
    const year = key + (start === end ? start : p.row.runId);
    if (!years.has(year)) years.set(year, []);
    years.get(year)!.push(p);
    if (!investments.has(key)) investments.set(key, []);
    investments.get(key)!.push(p);
  }
  for (const group of investments.values()) {
    const costs = new Set(group.map(p => p.result.actualInvestment).filter(valid));
    append(group, "一次性", "项目投资", "元", group[0]!.plan.plannedInvestment, costs.size === 1 ? [...costs][0] : null,
      costs.size > 1 ? "多期造价不一致" : "");
  }
  for (const group of years.values()) {
    group.sort((a, b) => a.result.periodStart.localeCompare(b.result.periodStart));
    const { result, plan } = group[0]!;
    const year = result.periodStart.slice(0, 4);
    const coverage = !result.periodEnd.startsWith(year) ? "跨年期间不拆分"
      : result.periodStart !== year + "-01-01" || group.at(-1)!.result.periodEnd !== year + "-12-31" ||
        group.some((p, i) => i && Date.parse(p.result.periodStart) - Date.parse(group[i - 1]!.result.periodEnd) !== day)
        ? "未连续覆盖完整自然年" : "";
    const sum = (values: Maybe[]) => values.every(valid) ? values.reduce((a, b) => a + b, 0) : null;
    for (const code of Object.keys(fuels) as Fuel[]) {
      const [label, field] = fuels[code], predicted = plan.plannedAnnualSavings?.[field];
      const lines = group.map(p => p.result.savings.find(s => s.commodity === code));
      if (!predicted && !lines.some(Boolean)) continue;
      const mismatch = lines.some(line => line && line.unit !== mvUnits[code]);
      const actual = mismatch ? null : sum(lines.map(line => line?.quantity));
      append(group, year, label, mvUnits[code], predicted, actual, mismatch ? "计量单位不一致" : coverage ||
        (actual === null ? "部分期间缺少该介质实测" : ""));
    }
    const cents = sum(group.map(p => valid(p.net) ? Math.round(p.net * 100) : null));
    const net = cents === null ? null : cents / 100;
    append(group, year, "项目净收益", "元", plan.plannedAnnualNetBenefit, net,
      coverage || (net === null ? "缺少本期财务净收益凭证" : ""));
  }
  return rows;
}

function summarize(rows: Difference[]) {
  const previous = new Map(rows.filter(r => r.delta !== null).map(row =>
    [JSON.stringify([row.projectId, row.scheme, row.metric, row.year]), row]));
  return [...new Set(rows.map(row => row.metric))].map(metric => {
    const all = rows.filter(row => row.metric === metric);
    const paired = all.filter(row => row.delta !== null);
    const amounts = paired.map(row => row.delta!);
    const changes = paired.flatMap(row => {
      const prior = previous.get(JSON.stringify([row.projectId, row.scheme, row.metric, String(Number(row.year) - 1)]));
      return prior ? [Math.abs(prior.delta!) - Math.abs(row.delta!)] : [];
    });
    return { metric, unit: all[0]!.unit, count: paired.length, skipped: all.length - paired.length,
      bias: mean(amounts), mae: mean(amounts.map(Math.abs)),
      mape: mean(paired.flatMap(row => row.relative === null ? [] : [Math.abs(row.relative)])),
      repeats: changes.length, errorReduction: mean(changes) };
  });
}

export function analyzeRsi(archive: Archive) {
  const samples = archive.items;
  const meters = periods(samples);
  const customer = choices(samples, new Map(archive.projects.map(project => [project.projectId, project])));
  const rows = differences(meters);
  const metrics = summarize(rows);
  const suggestions: { topic: string; evidence: string; action: string }[] = [];
  function advise(topic: string, evidence: string, action: string) { suggestions.push({ topic, evidence, action }); }
  const missing = new Map<string, number>();
  for (const row of rows) {
    if (row.delta === null) missing.set(row.reason, (missing.get(row.reason) ?? 0) + 1);
  }
  for (const [reason, n] of missing) advise("可比性", n + " 项" + reason,
    reason.includes("自然年") ? "补齐同一方案的连续签认期，不按月份外推全年。" :
    reason.includes("财务") ? "逐期核对财务凭证，不能用结算收益或回款代填。" : "逐项核对期间、单位、原方案及凭证，缺失数据保留为空。");
  for (const m of metrics) {
    if (!m.bias) {
      if (m.mae) advise(m.metric, "正负偏差抵消，平均绝对误差 " + Number(m.mae.toFixed(4)) + " " + m.unit,
        "按项目核对高估和低估的来源，避免用平均偏差判断单个方案。");
      continue;
    }
    const direction = m.bias > 0 ? "高于" : "低于";
    advise(m.metric, m.count + " 项实绩平均" + direction + "预测 " + Number(Math.abs(m.bias).toFixed(4)) + " " + m.unit,
      m.metric === "项目投资" ? "复核工程量、报价有效期和追加工程的范围。" :
      m.metric === "项目净收益" ? "按期对照节费、运维支出和财务确认范围，区分估算与实收。" :
      "核对计量边界、运行时长和基线调整凭证，再判断是否需要修订项目输入。");
  }
  if (customer.count && customer.predictedRate !== customer.acceptedRate) {
    const gap = (customer.predictedRate! - customer.acceptedRate!) * 100;
    advise("客户选择", "平均预测接受率偏" + (gap > 0 ? "高 " : "低 ") + Math.abs(gap).toFixed(1) + " 个百分点",
      "分模型复查高置信拒绝和另选候选，核对答复证据与呈交方案。");
  }
  const gain = customer.paired.gain;
  if (gain !== null && gain < 0) advise("校准复核", "同批校准后 Brier 增加 " + Math.abs(gain).toFixed(4),
    "在校准验收中核对受影响版本与留出样本，评估是否需要暂停。");
  if (!customer.paired.count) advise("效果评估", "暂无采用校准且收到真实答复的可比项目",
    "等待已校准比选的独立客户答复，不能将未回复或工程师签认作为接受标签。");
  return { schemaVersion: 1, snapshot: archive.snapshot, projects: archive.projects,
    coverage: { periods: meters.length, netVerified: meters.filter(p => valid(p.net)).length,
      comparable: rows.filter(r => r.delta !== null).length, excluded: rows.filter(r => r.delta === null).length,
      legacy: samples.filter(s => s.origin === "legacy_signed" || s.origin === "legacy_verified").length },
    rows, metrics, customer, suggestions };
}
export type RsiAnalysis = ReturnType<typeof analyzeRsi> & { workflow?: ReviewBoard };
