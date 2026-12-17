import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { createJevDecisionBackend, decideScheme, type DecisionBackend, type DecisionBackendKind, type SchemeDecisionResult, type SchemePreferences } from "./decision-layer.js";
import type { ManagedCalibration } from "./office-rsi-policy.js";
import { feedbackProjectNameKey, type OfficeCustomerOutcomes } from "./office-project-feedback.js";
import { EnergyError } from "./energy-error.js";
import { parseFinanceNumber } from "./finance-math.js";
import { officeContractTypeSchema, resolveOfficeContractType, type OfficeContractType } from "./office-contract-type.js";
import type { OfficeDatabaseBaselineVersion } from "./office-database-baseline.js";
import { baselineConsumptionIssues, portfolioFinanceReviewSchema, reviewCandidateFinance, type PortfolioFinanceInputs, type PortfolioFinanceReview } from "./office-portfolio-finance.js";
import { evaluateObjectives, isIrrObjective, objectiveSchema, defaultWeights, type ObjectiveResult } from "./office-objectives.js";
import { compareEnergyPortfolio, enumeratePortfolioCandidates } from "./portfolio.js";
import { energyPortfolioInputSchema, type PortfolioInput } from "./portfolio-input.js";
import type { EnergyTierCoefficientTable } from "./tier-coefficients.js";

const runId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const shortText = z.string().trim().min(1).max(160).regex(/^[^\u0000-\u001f\u007f]+$/u);
const description = z.string().trim().min(1).max(1200).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+$/u);
const weight = z.number().min(0).max(100);
const orientation = objectiveSchema;
export const officeDecisionBackendSchema = z.enum(["rule", "jev"]).describe("默认本地规则。仅在用户明确要求用 Jev 辅助决策时选 jev。");
const risk = z.strictObject({ id: shortText, tierId: shortText, level: z.enum(["low", "medium", "high", "blocking"]), reason: description, sourceId: shortText.optional() });
const preference = z.strictObject({ orientation: orientation.optional(), weights: z.strictObject({ npv: weight.optional(),
  carbon: weight.optional(), payback: weight.optional(), investment: weight.optional(), risk: weight.optional() }).optional() });
const contract = z.strictObject({ companySharePct: z.number().min(0).max(100), companyInvestment: z.number().min(0).max(1e14).optional(),
  years: z.number().int().min(1).max(40).optional(), sourceId: shortText });
const createRequest = z.strictObject({ portfolio: energyPortfolioInputSchema, projectName: shortText.optional(),
  contractType: officeContractTypeSchema.optional(), financialReview: portfolioFinanceReviewSchema.optional(),
  risks: z.array(risk).max(200).optional(), preference: preference.optional(), decisionBackend: officeDecisionBackendSchema.optional() });
const approveRequest = z.strictObject({ id: z.string().regex(runId), revision: z.number().int().positive(), candidateId: shortText,
  reason: description, acceptEconomyConstraints: z.boolean().optional(), contractType: officeContractTypeSchema.optional(), contract: contract.optional(),
  riskResolutions: z.array(z.strictObject({ riskId: shortText, reason: description, sourceId: shortText })).max(120).optional() });

type PortfolioResult = Awaited<ReturnType<typeof compareEnergyPortfolio>>;
type Candidate = PortfolioResult["candidates"][number];
type Risk = z.infer<typeof risk>;
type Contract = z.infer<typeof contract>;
type Preference = z.infer<typeof preference>;
type RankedCandidate = { id: string; score: number; rank: number | null; risk: Risk[]; metrics: Candidate; financialReview?: PortfolioFinanceReview };
type DecisionScope = "technical" | "financial";
export type OfficePortfolioDecision =
  | { status: "unavailable"; scope: DecisionScope; eligibleCount: 0; evaluatedCount: 0 }
  | { status: "evaluated"; scope: DecisionScope; eligibleCount: number; evaluatedCount: number;
      result: SchemeDecisionResult; fallback?: "jev_unavailable";
      policyRelease?: { revision: number; mode: string; snapshot: string; exposure?: import("./office-rsi-review.js").Exposure };
      history?: { projects: number; accepted: number; agreed: number;
        retrieval?: import("../learning/rollout.js").HistoryVersion; revision?: number; available?: number } };
export type OfficePortfolioRun = {
  id: string; schemaVersion: 1; revision: number; fingerprint: string;
  projectName: string; createdAt: string; createdBy: string;
  baseline: OfficeDatabaseBaselineVersion; coefficientTable: EnergyTierCoefficientTable; portfolio: PortfolioInput;
  contractType?: OfficeContractType; financialReview?: PortfolioFinanceInputs;
  result: PortfolioResult; review: { mode: "rule"; gate: "human_review"; preference: Preference; ranking: RankedCandidate[]; objectives?: ObjectiveResult[]; combinations?: number; risks: Risk[];
    decision?: OfficePortfolioDecision };
  approval?: { candidateId: string; reviewer: string; approvedAt: string; reason: string; acceptedEconomyConstraints: boolean; scope?: "technical" | "financial";
    riskResolutions: NonNullable<z.infer<typeof approveRequest>["riskResolutions"]>; contract?: Contract };
};
export type OfficePortfolioContext = { actor: string; signal?: AbortSignal; assertCurrent?: () => Promise<void>; jevBackend?: DecisionBackend };

function readRequest<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new EnergyError(result.error.issues.slice(0, 8).map(issue => `${issue.path.join(".") || "输入"} ${issue.message}`).join("。"), 400, "ENERGY_PORTFOLIO_REVIEW_INPUT");
}

function digest(value: unknown) { return createHash("sha256").update(JSON.stringify(value) ?? "undefined").digest("hex"); }

export function assertOfficePortfolioIntegrity(run: OfficePortfolioRun) {
  const { fingerprint, ...record } = run;
  if (digest(record) !== fingerprint) throw new EnergyError("方案审定版本校验失败。", 409, "ENERGY_PORTFOLIO_REVIEW_INTEGRITY");
}

function signed(record: Omit<OfficePortfolioRun, "fingerprint">): OfficePortfolioRun {
  return { ...record, fingerprint: digest(record) };
}

function actorName(context: OfficePortfolioContext) {
  const actor = shortText.safeParse(context.actor);
  if (!actor.success) throw new EnergyError("请确认操作人身份。", 403, "ENERGY_PORTFOLIO_REVIEW_ACTOR");
  return actor.data;
}

async function current(context: OfficePortfolioContext) {
  context.signal?.throwIfAborted();
  await context.assertCurrent?.();
  context.signal?.throwIfAborted();
}

function evidenceContract(baseline: OfficeDatabaseBaselineVersion): Contract | undefined {
  const share = baseline.projectData.fields.find(field => field.id === "companySharePct" && field.kind === "actual" && field.evidenceSource);
  if (!share) return;
  const years = baseline.projectData.fields.find(field => field.id === "contractYears" && field.kind === "actual" && field.evidenceSource);
  const investment = baseline.projectData.fields.find(field => field.id === "companyInvestment" && field.kind === "actual" && field.evidenceSource);
  const parsed = contract.safeParse({ companySharePct: parseFinanceNumber(share.value, "%"), sourceId: share.evidenceSource,
    ...(years && { years: parseFinanceNumber(years.value, "年") }), ...(investment && { companyInvestment: parseFinanceNumber(investment.value, "元") }) });
  return parsed.data;
}

function requiresEconomyConsent(candidate: Candidate, portfolio: PortfolioInput) {
  const target = portfolio.constraints.minElectricitySavingKwh;
  return target !== undefined && candidate.annualElectricitySavingKwh < target
    && candidate.orientations.length > 0 && candidate.orientations.every(item => item === "economy");
}

function decisionPreferences(requested: Preference | undefined): SchemePreferences | undefined {
  const weights = requested?.weights;
  if (!weights) return undefined;
  return {
    npvWeight: (weights.npv ?? 0) / 100,
    carbonWeight: (weights.carbon ?? 0) / 100,
    paybackWeight: (weights.payback ?? 0) / 100,
    investmentWeight: (weights.investment ?? 0) / 100,
    riskAversion: (weights.risk ?? 0) / 100,
    budgetUseWeight: 0,
  };
}

function configuredJevBackend() {
  const model = process.env.JEV_MODEL?.trim();
  let endpoint: string | undefined;
  try {
    const url = new URL(process.env.JEV_BASE_URL ?? "");
    if (url.protocol === "https:" && (url.hostname === "openrouter.ai" || url.hostname.endsWith(".openrouter.ai"))) endpoint = url.toString();
  } catch { /* Use the default OpenRouter endpoint. */ }
  return createJevDecisionBackend({
    apiKey: process.env.OPENROUTER_API_KEY?.trim() ?? "",
    model: model && /^~?typesafe\/jev[-/]/i.test(model) ? model : undefined,
    endpoint,
    timeoutMs: 8_000,
  });
}

async function assessCandidates(ranking: RankedCandidate[], scope: DecisionScope, portfolio: PortfolioInput,
  baseline: OfficeDatabaseBaselineVersion, requested: Preference | undefined, backend: DecisionBackendKind | undefined,
  context: OfficePortfolioContext, objective?: ObjectiveResult, calibration?: ManagedCalibration): Promise<OfficePortfolioDecision> {
  // Secondary advice can break an IRR tie within the financial shortlist.
  const irrLeaders = objective && isIrrObjective(objective.code) ? new Set(objective.ties) : undefined;
  const eligible = ranking.filter(({ id, metrics, risk, financialReview }) =>
    (!irrLeaders || irrLeaders.has(id)) && metrics.tierIds.length > 0 && metrics.checks.every(check => check.passed)
    && !baselineConsumptionIssues(metrics, baseline).length && !requiresEconomyConsent(metrics, portfolio)
    && !risk.some(item => item.level === "blocking") && (scope === "technical" || financialReview?.status === "verified"));
  if (!eligible.length) return { status: "unavailable", scope, eligibleCount: 0, evaluatedCount: 0 };

  const riskLevels = { low: 0.15, medium: 0.45, high: 0.8, blocking: 1 };
  // Limit paid requests and keep the shortlist in the selected objective's order.
  const candidates = eligible.slice(0, 12).map(({ id, metrics, risk, financialReview }) => {
    const finance = scope === "financial" && financialReview?.status === "verified" ? financialReview : undefined;
    const incompleteRisk = metrics.tierIds.some(tierId => !risk.some(item => item.tierId === tierId));
    return {
      id, name: id,
      investment: finance?.totalInvestment ?? metrics.investment,
      npvYuan: finance?.projectNpv ?? metrics.npv,
      paybackYears: finance ? finance.staticPayback : metrics.paybackYears,
      annualKwhSaved: metrics.annualElectricitySavingKwh,
      annualWaterSavedM3: metrics.annualWaterSavingM3,
      co2ReductionT: metrics.annualCarbonReductionTons,
      riskLevel: risk.length ? Math.max(incompleteRisk ? 0.3 : 0, ...risk.map(item => riskLevels[item.level])) : undefined,
      notes: risk.length && incompleteRisk ? "部分档位尚缺实施风险评估。" : undefined,
    };
  });
  const preferences = decisionPreferences(requested);
  const project = feedbackProjectNameKey(baseline.projectData.fields.find(field => field.id === "projectName")?.value);
  const gate = { calibrate: ({ backend, model, policyVersion, choiceProbability, acceptanceProbability }: {
    backend: DecisionBackendKind; model: string; policyVersion: string; choiceProbability: number; acceptanceProbability: number;
  }) => project ? calibration?.score({ scope, backend, model, policyVersion }, choiceProbability, acceptanceProbability, project) : undefined };
  const summary = { status: "evaluated" as const, scope, eligibleCount: eligible.length, evaluatedCount: candidates.length };
  if (backend === "jev" && candidates.length > 1) {
    try {
      const result = await decideScheme(candidates, preferences, context.jevBackend ?? configuredJevBackend(), gate, context.signal);
      return { ...summary, result };
    } catch {
      context.signal?.throwIfAborted();
      const result = await decideScheme(candidates, preferences, undefined, gate, context.signal);
      return { ...summary, result, fallback: "jev_unavailable" };
    }
  }
  return { ...summary, result: await decideScheme(candidates, preferences, undefined, gate, context.signal) };
}

async function rank(result: PortfolioResult, requested: Preference | undefined, risks: readonly Risk[],
  portfolio: PortfolioInput, baseline: OfficeDatabaseBaselineVersion, coefficients: EnergyTierCoefficientTable, finance: PortfolioFinanceInputs | undefined, signal?: AbortSignal) {
  // Static investment / savings is not a bound on after-tax payback under an entrusted contract.
  // Apply the contractual limit only once the full cash-flow model has been evaluated.
  if (finance) {
    const { maxPaybackYears: _, ...constraints } = portfolio.constraints;
    const { candidates, combinations } = await enumeratePortfolioCandidates({ ...portfolio, constraints }, signal);
    const entries = [];
    for (const candidate of candidates) {
      if (entries.length % 8 === 0) { await delay(0); signal?.throwIfAborted(); }
      const financialReview = reviewCandidateFinance(candidate, portfolio, baseline, coefficients, finance);
      const metrics = { ...candidate, orientations: result.candidates.find(c => JSON.stringify(c.tierIds) === JSON.stringify(candidate.tierIds))?.orientations ?? [] };
      entries.push({ id: "C" + (entries.length + 1), metrics, financialReview, risk: risks.filter(item => candidate.tierIds.includes(item.tierId)) });
    }
    const preference = { orientation: requested?.orientation ?? (requested?.weights ? "balanced" as const : "npv" as const), weights: requested?.weights ?? defaultWeights };
    const objectives = evaluateObjectives(entries, preference.weights);
    const chosen = objectives.find(goal => goal.code === preference.orientation)!;
    const positions = new Map(chosen.ranking.map((e, i) => [e.id, { position: i, score: e.score }]));
    const ordered = entries.sort((a,b) => (positions.get(a.id)?.position ?? Infinity) - (positions.get(b.id)?.position ?? Infinity)
      || Number(a.financialReview.status !== "verified") - Number(b.financialReview.status !== "verified"));
    return { mode: "rule" as const, gate: "human_review" as const, preference, risks: [...risks], combinations,
      objectives: objectives.map(({ ranking: _, ...goal }) => goal),
      ranking: ordered.map((entry, i) => ({ ...entry,
        rank: isIrrObjective(chosen.code) && !positions.has(entry.id) ? null : i + 1,
        score: positions.get(entry.id)?.score ?? 0 })) };
  }
  if (requested?.orientation && ["equity_npv", "project_irr", "equity_irr", "discounted_payback"].includes(requested.orientation)) {
    throw new EnergyError("该目标需要合同和项目财务参数，技术初筛不能代替现金流复算。", 422, "ENERGY_OBJECTIVE_FINANCE_REQUIRED");
  }
  const reviews = result.candidates.map(candidate => reviewCandidateFinance(candidate, portfolio, baseline, coefficients));
  const comparable = result.candidates.map(candidate => baselineConsumptionIssues(candidate, baseline).length ? null : candidate);
  const preference = requested ?? { orientation: "npv" as const };
  const weights: NonNullable<Preference["weights"]> = preference.weights ?? (preference.orientation === "carbon" ? { carbon: 100 }
    : preference.orientation === "fast_payback" ? { payback: 100 }
      : preference.orientation === "economy" ? { investment: 100 } : preference.orientation === "balanced" ? defaultWeights : { npv: 100 });
  const scoring = {
    npv: (candidate: Candidate) => candidate.npv,
    carbon: (candidate: Candidate) => candidate.annualCarbonReductionTons,
    payback: (candidate: Candidate) => candidate.paybackYears === null ? null : -candidate.paybackYears,
    investment: (candidate: Candidate) => -candidate.investment,
    risk: (candidate: Candidate) => {
      const scores = { low: 3, medium: 2, high: 1, blocking: 0 };
      const selected = risks.filter(item => candidate.tierIds.includes(item.tierId));
      return candidate.tierIds.some(id => !selected.some(item => item.tierId === id)) ? null : Math.min(...selected.map(item => scores[item.level]));
    },
  };
  let totalWeight = 0;
  const scores = result.candidates.map(() => 0);
  for (const key of Object.keys(scoring) as (keyof typeof scoring)[]) {
    const weight = weights[key] ?? 0;
    if (!weight) continue;
    const values = comparable.map(candidate => candidate && scoring[key](candidate));
    const present = values.filter((value): value is number => value !== null);
    if (!present.length) continue;
    const min = Math.min(...present), max = Math.max(...present);
    totalWeight += weight;
    values.forEach((value, index) => { scores[index]! += value === null ? 0 : weight * (min === max ? 1 : (value - min) / (max - min)); });
  }
  const ranked = result.candidates.map((metrics, index) => ({ id: `C${index + 1}`, score: totalWeight ? Math.round(scores[index]! * 1000 / totalWeight) / 100 : 0,
    metrics, financialReview: reviews[index]!, risk: risks.filter(item => metrics.tierIds.includes(item.tierId)) }));
  const npv = (candidate: typeof ranked[number]) => candidate.financialReview.status === "verified"
    ? candidate.financialReview.projectNpv : candidate.metrics.npv;
  ranked.sort((a, b) => Number(a.financialReview.status === "pending") - Number(b.financialReview.status === "pending")
    || Number(a.risk.some(item => item.level === "blocking")) - Number(b.risk.some(item => item.level === "blocking"))
    || b.score - a.score || Number(b.metrics.orientations.some(o => o === (preference.orientation ?? "npv"))) - Number(a.metrics.orientations.some(o => o === (preference.orientation ?? "npv")))
    || npv(b) - npv(a) || a.id.localeCompare(b.id, "en", { numeric: true }));
  return { mode: "rule" as const, gate: "human_review" as const, preference: { ...preference, weights }, risks: [...risks],
    ranking: ranked.map((item, index) => ({ ...item, rank: index + 1 })) };
}

function checkBinding(portfolio: PortfolioInput, baseline: OfficeDatabaseBaselineVersion, table: EnergyTierCoefficientTable) {
  const { fingerprint, ...payload } = table;
  const baselineApproval = digest([baseline.fingerprint, baseline.projectData.fingerprint, baseline.boundary, baseline.periodStart,
    baseline.periodEnd, baseline.reviewer, baseline.evidence, baseline.enabledDirections]);
  if (!table.baseline || !baseline.reviewer || !baseline.reviewedAt || !baseline.enabledDirections?.length
    || baseline.approvalFingerprint !== baselineApproval
    || digest(payload) !== fingerprint || table.baseline.version !== baseline.version || table.baseline.fingerprint !== baseline.fingerprint
    || table.baseline.approvalFingerprint !== baseline.approvalFingerprint
    || table.baseline.boundary !== baseline.boundary || table.baseline.periodStart !== baseline.periodStart || table.baseline.periodEnd !== baseline.periodEnd
    || table.baseline.reviewer !== baseline.reviewer || table.baseline.reviewedAt !== baseline.reviewedAt
    || digest(table.baseline.enabledDirections) !== digest(baseline.enabledDirections)
    || digest(table.finance) !== digest(portfolio.finance)) {
    throw new EnergyError("分档系数表的基线版本或财务口径不一致。", 409, "ENERGY_PORTFOLIO_REVIEW_COEFFICIENTS");
  }
  const mapped = energyPortfolioInputSchema.safeParse({ ...portfolio, tiers: table.portfolioTiers });
  if (!mapped.success || digest(mapped.data.tiers) !== digest(portfolio.tiers)) {
    throw new EnergyError("组合求解输入须来自同一版分档系数表。", 409, "ENERGY_PORTFOLIO_REVIEW_COEFFICIENTS");
  }
  const enabled = new Set<string>(baseline.enabledDirections);
  if (portfolio.tiers.some(tier => tier.status !== "pending" && !enabled.has(tier.measureId))) {
    throw new EnergyError("候选含有签认基线尚未启用的措施。", 409, "ENERGY_PORTFOLIO_REVIEW_COEFFICIENTS");
  }
}

export class OfficePortfolioReview {
  constructor(private readonly directory: string, private readonly outcomes?: OfficeCustomerOutcomes) {}

  private filename(id: string) {
    if (!runId.test(id)) throw new EnergyError("方案比选记录编号无效。");
    return path.join(this.directory, `${id}.json`);
  }

  async read(id: string): Promise<OfficePortfolioRun> {
    const file = this.filename(id);
    const info = await lstat(file).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new EnergyError("未找到方案比选记录。", 404, "ENERGY_PORTFOLIO_REVIEW_NOT_FOUND");
      throw error;
    });
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 16 * 1024 * 1024) throw new EnergyError("方案比选记录格式无效。", 409);
    const value = JSON.parse(await readFile(file, "utf8")) as OfficePortfolioRun;
    if (value.schemaVersion !== 1 || value.id !== id) throw new EnergyError("方案比选记录版本无效。", 409);
    assertOfficePortfolioIntegrity(value);
    return value;
  }

  async list() {
    const entries = await readdir(this.directory, { withFileTypes: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
    const result = [];
    for (const file of entries) {
      const id = path.basename(file.name, ".json");
      if (!file.isFile() || !file.name.endsWith(".json") || !runId.test(id)) continue;
      const run = await this.read(id);
      result.push({ id, revision: run.revision, fingerprint: run.fingerprint, projectName: run.projectName, createdBy: run.createdBy,
        createdAt: run.createdAt, baselineVersion: run.baseline.version, status: run.approval ? "approved" as const : "candidate_review" as const,
        candidateCount: run.review.ranking.length, approvedCandidateId: run.approval?.candidateId, contractType: run.contractType,
        approvalScope: run.approval ? run.approval.scope ?? "technical" : undefined });
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  }

  async create(value: unknown, baseline: OfficeDatabaseBaselineVersion, context: OfficePortfolioContext, coefficientTable: EnergyTierCoefficientTable) {
    const { portfolio, preference, financialReview, risks = [], projectName, decisionBackend, contractType: declaredType } = readRequest(createRequest, value);
    const financeType = financialReview?.contract.type;
    if (declaredType && financeType && declaredType !== financeType) {
      throw new EnergyError("标记的合同类型与所填财务条款不一致，请核对测算口径。", 409, "ENERGY_PORTFOLIO_REVIEW_CONTRACT");
    }
    const contractType = resolveOfficeContractType(baseline.projectData.fields, financeType ?? declaredType);
    if (coefficientTable.contractType && coefficientTable.contractType !== contractType) {
      throw new EnergyError("档位系数表的合同类型与本次比选不一致，请重新生成档位。", 409, "ENERGY_PORTFOLIO_REVIEW_CONTRACT");
    }
    const effectivePreference = contractType === "entrusted" && !preference?.orientation && !preference?.weights
      ? { orientation: "economy" as const } : preference;
    const actor = actorName(context), ids = new Set(portfolio.tiers.map(tier => tier.id));
    if (new Set(risks.map(item => item.id)).size !== risks.length || risks.some(item => !ids.has(item.tierId))) {
      throw new EnergyError("风险编号须唯一，档位须来自本次比选。", 400, "ENERGY_PORTFOLIO_REVIEW_RISK");
    }
    if (preference?.weights && !Object.values(preference.weights).some(amount => amount > 0)) {
      throw new EnergyError("请给至少一个偏好指标填写正权重。", 400, "ENERGY_PORTFOLIO_REVIEW_PREFERENCE");
    }
    checkBinding(portfolio, baseline, coefficientTable);
    if (financialReview?.costs.some(cost => !ids.has(cost.tierId))) {
      throw new EnergyError("建安费须引用本次比选的档位。", 400, "ENERGY_PORTFOLIO_FINANCE_TIER");
    }
    await current(context);
    const result = await compareEnergyPortfolio(portfolio, context.signal);
    const review = await rank(result, effectivePreference, risks, portfolio, baseline, coefficientTable, financialReview, context.signal);
    await current(context);
    const objective = "objectives" in review ? review.objectives?.find(goal => goal.code === review.preference.orientation) : undefined;
    const calibration = await this.outcomes?.calibration().catch(() => undefined);
    const decision = await assessCandidates(review.ranking, financialReview ? "financial" : "technical", portfolio, baseline, effectivePreference, decisionBackend, context, objective, calibration);
    const project = feedbackProjectNameKey(baseline.projectData.fields.find(field => field.id === "projectName")?.value);
    if (decision.status === "evaluated" && calibration) {
      const { revision, mode, snapshot } = calibration.policy;
      decision.policyRelease = { revision, mode, snapshot };
    }
    if (decision.status === "evaluated" && calibration && project) {
      const key = { scope: decision.scope, ...decision.result };
      const history = calibration.recall(key, project);
      const choice = key.rows.find(r => r.candidateId === key.choice);
      if (decision.policyRelease && choice && key.rows.length > 1) {
        const exposure = calibration.exposure(key, project, choice.probability, key.rawAcceptanceProbability ?? key.acceptanceProbability);
        if (exposure) decision.policyRelease.exposure = exposure;
      }
      if (history) decision.history = history;
    }
    const run = signed({ id: randomUUID(), schemaVersion: 1, revision: 1,
      projectName: projectName ?? baseline.projectData.fields.find(field => field.id === "projectName")?.value ?? "合同能源项目",
      createdAt: new Date().toISOString(), createdBy: actor, baseline, coefficientTable, portfolio,
      result, ...(contractType && { contractType }), ...(financialReview && { financialReview }), review: { ...review, decision } });
    const file = this.filename(run.id);
    const save = () => withFileTransaction(file, async () => { await current(context); await this.save(file, run); });
    if (this.outcomes && calibration && decision.status === "evaluated" &&
        (decision.result.calibrated || decision.history?.retrieval === "recent-v2" || decision.policyRelease?.exposure)) {
      await this.outcomes.commitPolicyUse(calibration.policy, save);
    } else await save();
    return run;
  }

  async approve(value: unknown, baseline: OfficeDatabaseBaselineVersion, context: OfficePortfolioContext) {
    const form = readRequest(approveRequest, value);
    const reviewer = actorName(context), file = this.filename(form.id);
    return withFileTransaction(file, async () => {
      await current(context);
      const existing = await this.read(form.id);
      if (existing.revision !== form.revision || existing.approval) {
        throw new EnergyError("方案已审定或版本已变更，请刷新比选记录。", 409, "ENERGY_PORTFOLIO_REVIEW_STALE");
      }
      if (existing.baseline.version !== baseline.version || existing.baseline.fingerprint !== baseline.fingerprint
        || existing.baseline.projectData.fingerprint !== baseline.projectData.fingerprint
        || existing.baseline.approvalFingerprint !== baseline.approvalFingerprint) {
        throw new EnergyError("签认基线已变更，请用新版本重新分档和比选。", 409, "ENERGY_PORTFOLIO_REVIEW_BASELINE");
      }
      const selected = existing.review.ranking.find(item => item.id === form.candidateId);
      if (!selected || selected.metrics.checks.some(check => !check.passed)) throw new EnergyError("选择的候选方案未通过约束校验。", 409);
      const issues = baselineConsumptionIssues(selected.metrics, baseline);
      if (issues.length) throw new EnergyError(issues.join(" "), 409, "ENERGY_PORTFOLIO_BOUNDARY");
      if (requiresEconomyConsent(selected.metrics, existing.portfolio) && !form.acceptEconomyConstraints) {
        throw new EnergyError("该省钱候选未达到基准节电目标，请确认使用降低后的约束。", 409, "ENERGY_PORTFOLIO_REVIEW_ECONOMY");
      }
      const resolutions = form.riskResolutions ?? [];
      if (new Set(resolutions.map(item => item.riskId)).size !== resolutions.length || resolutions.some(item => !selected.risk.some(risk => risk.id === item.riskId))) {
        throw new EnergyError("风险处置应引用入选档位的风险编号。", 400, "ENERGY_PORTFOLIO_REVIEW_RISK");
      }
      if (selected.risk.some(item => item.level === "blocking" && !resolutions.some(resolution => resolution.riskId === item.id))) {
        throw new EnergyError("请登记入选方案红线风险的处置及证据后再审定。", 409, "ENERGY_PORTFOLIO_REVIEW_RISK");
      }
      const finance = existing.financialReview;
      if (finance && selected.financialReview?.status !== "verified") {
        throw new EnergyError(selected.financialReview?.issues.join(" ") || "请先复核财务测算。", 409, "ENERGY_PORTFOLIO_FINANCE_PENDING");
      }
      const financeType = finance?.contract.type;
      const requestedType = form.contractType ?? financeType ?? existing.contractType ?? (form.contract && "shared");
      const contractType = resolveOfficeContractType(baseline.projectData.fields, requestedType);
      if (existing.contractType && contractType !== existing.contractType) {
        throw new EnergyError("合同类型与本版比选不一致，请重新比选。", 409, "ENERGY_PORTFOLIO_REVIEW_CONTRACT");
      }
      if (financeType && contractType !== financeType) {
        throw new EnergyError("合同类型与本版财务复算不一致，请重新比选。", 409, "ENERGY_PORTFOLIO_REVIEW_CONTRACT");
      }
      if (contractType === "entrusted" && form.contract) {
        throw new EnergyError("能源费用托管按核定服务费及成本复算，请核对提交的效益分享条款。", 409, "ENERGY_PORTFOLIO_REVIEW_CONTRACT");
      }
      const terms = finance?.contract.type === "shared" ? {
        companySharePct: finance.contract.companySharePct, years: existing.portfolio.finance.analysisYears,
        sourceId: finance.contract.sourceId, companyInvestment: form.contract?.companyInvestment,
      } : contractType === "shared" ? form.contract ?? evidenceContract(baseline) : undefined;
      if (finance && form.contract && (!terms || form.contract.companySharePct !== terms.companySharePct
        || form.contract.years !== undefined && form.contract.years !== terms.years || form.contract.sourceId !== terms.sourceId)) {
        throw new EnergyError("合同条件与本版财务复算不一致，请重新比选。", 409, "ENERGY_PORTFOLIO_REVIEW_CONTRACT");
      }
      const total = selected.financialReview?.status === "verified" ? selected.financialReview.totalInvestment : selected.metrics.investment;
      if (terms?.companyInvestment !== undefined && terms.companyInvestment > total + 0.000001) {
        throw new EnergyError("服务方投资不能超过入选方案总投资。", 400, "ENERGY_PORTFOLIO_REVIEW_CONTRACT");
      }
      const { fingerprint: _, ...body } = existing;
      const next = signed({ ...body, ...(contractType && { contractType }), revision: existing.revision + 1, approval: {
        scope: finance ? "financial" : "technical",
        candidateId: form.candidateId, reviewer, reason: form.reason, approvedAt: new Date().toISOString(),
        acceptedEconomyConstraints: form.acceptEconomyConstraints === true, riskResolutions: resolutions, ...(terms && { contract: terms }),
      } });
      await current(context);
      await this.save(file, next);
      return next;
    });
  }

  private async save(file: string, record: OfficePortfolioRun) {
    if (Buffer.byteLength(JSON.stringify(record, null, 2)) + 1 > 16 * 1024 * 1024) throw new EnergyError("方案比选记录超过保存大小限制。", 413);
    for (let retry = 0; ; retry++) {
      try { return await writeJsonAtomically(file, record); }
      catch (error) {
        if (process.platform !== "win32" || retry >= 4 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        await delay(20 * 2 ** retry);
      }
    }
  }
}
