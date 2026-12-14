import {
  callOpenRouterJev,
  type JevDecisionRequest,
  type JevDecisionResponse,
  type OpenRouterJevOptions,
} from "../services/jev/openRouterJev.js";
import { officeDecisionThresholds } from "./office-decision-calibration.js";

/**
 * 合同能源方案比选的决策层（Jev 式类型化决策）。
 *
 * MILP 负责硬约束下的最优组合与 Pareto 候选；本层负责候选之间的软偏好取舍：
 * Choice 在候选中选一、Score 给每个候选打分排序、Noul 判断用户接受概率，
 * 置信度闸门决定自动推荐还是转人工。决策后端可插拔：
 * - rule：本地确定性规则打分（零依赖、立即可用，概率未经真实数据校准）；
 * - jev：调用仓库既有的 Jev Decisions 客户端，合同能源场景需要单独校准。
 * 本层只消费测算层给出的数字，不改写任何测算结果。
 */

export interface SchemeCandidate {
  id: string;
  name: string;
  investment: number;
  npvYuan: number;
  paybackYears: number | null;
  annualKwhSaved?: number;
  annualWaterSavedM3?: number;
  co2ReductionT?: number;
  /** 实施风险 0..1（0 最低）；缺省按 0.3 计并在结果中标注为缺省。 */
  riskLevel?: number;
  notes?: string;
}

export interface SchemePreferences {
  /** 净现值权重 0..1。 */
  npvWeight?: number;
  /** 碳减排权重 0..1。 */
  carbonWeight?: number;
  /** 风险厌恶 0..1（越高越怕麻烦）。 */
  riskAversion?: number;
  /** 回收期权重 0..1。 */
  paybackWeight?: number;
  /** 预算利用率权重 0..1（越高越倾向把预算用满换价值）。 */
  budgetUseWeight?: number;
  /** 控制投资的权重 0..1。 */
  investmentWeight?: number;
}

export interface DecisionGateOptions {
  /** 自动推荐所需的最低置信度，缺省 0.8。 */
  minConfidence?: number;
  /** 自动推荐所需的最低接受概率，缺省 0.5。 */
  minAcceptance?: number;
  /** 第一名与第二名的最小分差（0..1），缺省 0.05。 */
  minMargin?: number;
  /** Verified office-project calibrators can override the backend's self-reported state. */
  calibrate?: (input: { backend: DecisionBackendKind; model: string; policyVersion: string;
    choiceProbability: number; acceptanceProbability: number }) => { version: string; confidence: number; acceptanceProbability: number } | undefined;
}

export type DecisionBackendKind = "rule" | "jev";

export interface DecisionBackend {
  kind: DecisionBackendKind;
  /** 概率是否经校准；rule 后端恒为 false，闸门据此收紧自动推荐。 */
  calibrated: boolean;
  decide(request: JevDecisionRequest, signal?: AbortSignal): Promise<JevDecisionResponse>;
}

export interface SchemeDecisionRow {
  candidateId: string;
  score: number | null;
  probability: number;
  reasons: string[];
}

export interface SchemeDecisionResult {
  backend: DecisionBackendKind;
  model: string;
  policyVersion: string;
  calibrated: boolean;
  choice: string;
  confidence: number;
  acceptanceProbability: number;
  rawAcceptanceProbability?: number;
  calibrationVersion?: string;
  rows: SchemeDecisionRow[];
  gate: {
    autoRecommend: boolean;
    reasons: string[];
  };
}

const maxCandidates = 64;
const policyVersion = "energy-scheme-v1";

function record(value: unknown, context: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`请填写${context}。`);
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 200) {
    throw new Error(`${label}须为 1 至 200 个字符。`);
  }
  return value.trim();
}

function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label}须为有限数。`);
  return value;
}

function unitInterval(value: unknown, label: string, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  const amount = finiteNumber(value, label);
  if (amount < 0 || amount > 1) throw new Error(`${label}须在 0 到 1 之间。`);
  return amount;
}

export function reviewSchemeCandidates(value: unknown): SchemeCandidate[] {
  if (!Array.isArray(value) || !value.length || value.length > maxCandidates) {
    throw new Error(`方案决策至少需要 1 个候选方案，且不超过 ${maxCandidates} 个。`);
  }
  const ids = new Set<string>();
  return value.map((raw, index) => {
    const candidate = record(raw, `第 ${index + 1} 个候选方案`);
    const id = requiredText(candidate.id, `第 ${index + 1} 个候选方案的编号`);
    if (ids.has(id)) throw new Error(`候选方案编号「${id}」重复。`);
    ids.add(id);
    const paybackYears = candidate.paybackYears === undefined || candidate.paybackYears === null
      ? null
      : finiteNumber(candidate.paybackYears, `候选方案「${id}」的回收期`);
    if (paybackYears !== null && paybackYears < 0) throw new Error(`候选方案「${id}」的回收期不得为负。`);
    return {
      id,
      name: requiredText(candidate.name, `候选方案「${id}」的名称`),
      investment: finiteNumber(candidate.investment, `候选方案「${id}」的投资`),
      npvYuan: finiteNumber(candidate.npvYuan, `候选方案「${id}」的净现值`),
      paybackYears,
      annualKwhSaved: candidate.annualKwhSaved === undefined ? undefined : finiteNumber(candidate.annualKwhSaved, `候选方案「${id}」的年节电量`),
      annualWaterSavedM3: candidate.annualWaterSavedM3 === undefined ? undefined : finiteNumber(candidate.annualWaterSavedM3, `候选方案「${id}」的年节水量`),
      co2ReductionT: candidate.co2ReductionT === undefined ? undefined : finiteNumber(candidate.co2ReductionT, `候选方案「${id}」的年减碳量`),
      riskLevel: candidate.riskLevel === undefined ? undefined : unitInterval(candidate.riskLevel, `候选方案「${id}」的风险等级`, 0.3),
      notes: candidate.notes === undefined ? undefined : requiredText(candidate.notes, `候选方案「${id}」的说明`),
    } satisfies SchemeCandidate;
  });
}

function reviewPreferences(value: SchemePreferences | undefined): Required<SchemePreferences> {
  const preferences = value ?? {};
  return {
    npvWeight: unitInterval(preferences.npvWeight, "净现值权重", 0.4),
    carbonWeight: unitInterval(preferences.carbonWeight, "碳减排权重", 0.3),
    riskAversion: unitInterval(preferences.riskAversion, "风险厌恶", 0.5),
    paybackWeight: unitInterval(preferences.paybackWeight, "回收期权重", 0.3),
    budgetUseWeight: unitInterval(preferences.budgetUseWeight, "预算利用权重", 0.2),
    investmentWeight: unitInterval(preferences.investmentWeight, "投资控制权重", 0.1),
  };
}

function candidateState(candidates: SchemeCandidate[], preferences: Required<SchemePreferences>) {
  return {
    preferences,
    candidates: candidates.map(candidate => ({
      id: candidate.id,
      name: candidate.name,
      investmentYuan: candidate.investment,
      npvYuan: candidate.npvYuan,
      paybackYears: candidate.paybackYears,
      annualKwhSaved: candidate.annualKwhSaved ?? 0,
      annualWaterSavedM3: candidate.annualWaterSavedM3 ?? 0,
      co2ReductionT: candidate.co2ReductionT ?? 0,
      riskLevel: candidate.riskLevel ?? 0.3,
      riskLevelDefaulted: candidate.riskLevel === undefined,
      notes: candidate.notes ?? "",
    })),
  };
}

function decisionRequest(candidates: SchemeCandidate[], preferences: Required<SchemePreferences>): JevDecisionRequest {
  const criteria = Object.fromEntries(candidates.map(candidate => [
    candidate.id,
    `${candidate.name}：投资 ${candidate.investment} 元，净现值 ${candidate.npvYuan} 元，回收期 ${candidate.paybackYears ?? "未知"} 年，年减碳 ${candidate.co2ReductionT ?? 0} t，实施风险 ${candidate.riskLevel ?? 0.3}。${candidate.notes ?? ""}`,
  ]));
  const questions: JevDecisionRequest["questions"] = {
    best_scheme: {
      type: "choice",
      instructions: "在候选合同能源改造方案中，按 state 中的测算数字和偏好权重选出一个综合建议。请为所有候选提供合计为 1 的概率，并选择概率最高的候选。风险为缺省值或回收期未知时保留不确定性。",
      criteria,
    },
  };
  for (const candidate of candidates) {
    questions[`score_${candidate.id}`] = {
      type: "score",
      instructions: `给候选方案「${candidate.name}」按 0 到 10 分打分：经济性（净现值与回收期）、减碳、实施风险、与用户偏好的契合度综合判断。`,
      criteria: ["0-2 很差", "3-4 较差", "5-6 一般", "7-8 良好", "9-10 优秀"],
    };
    questions[`accepts_${candidate.id}`] = {
      type: "noul",
      instructions: `估计用户在当前偏好下接受候选「${candidate.id}」的概率。只评价这个候选，依据已有的测算和风险信息。`,
      criteria: { true: "用户会接受该方案并推进实施", false: "用户会拒绝或要求大幅修改该方案" },
    };
  }
  return { state: candidateState(candidates, preferences), questions };
}

function normalized(values: number[]): number[] {
  const max = Math.max(...values);
  const min = Math.min(...values);
  if (!(max > min)) return values.map(() => 0.5);
  return values.map(value => (value - min) / (max - min));
}

/**
 * 本地规则后端：确定性打分模拟类型化决策的输出形态。
 * 概率由 softmax 产生、未经真实数据校准，calibrated 恒为 false。
 */
export function createRuleDecisionBackend(preferencesInput?: SchemePreferences): DecisionBackend {
  const preferences = reviewPreferences(preferencesInput);
  return {
    kind: "rule",
    calibrated: false,
    async decide(request) {
      const state = request.state as ReturnType<typeof candidateState>;
      const candidates = state.candidates;
      const npvNorm = normalized(candidates.map(candidate => candidate.npvYuan));
      const carbonNorm = normalized(candidates.map(candidate => candidate.co2ReductionT));
      const slowestKnown = Math.max(12, ...candidates.map(candidate => candidate.paybackYears ?? 0));
      const paybackNorm = normalized(candidates.map(candidate => candidate.paybackYears ?? slowestKnown));
      const investNorm = normalized(candidates.map(candidate => candidate.investmentYuan));
      const rawScores = candidates.map((candidate, index) =>
        preferences.npvWeight * npvNorm[index]!
        + preferences.carbonWeight * 0.4 * carbonNorm[index]!
        + preferences.paybackWeight * 0.3 * (1 - paybackNorm[index]!)
        + preferences.budgetUseWeight * 0.2 * investNorm[index]!
        - preferences.riskAversion * 0.5 * candidate.riskLevel
        - preferences.investmentWeight * investNorm[index]!);
      const expScores = rawScores.map(score => Math.exp(score * 4));
      const total = expScores.reduce((sum, value) => sum + value, 0);
      const probabilities = expScores.map(value => value / total);
      const bestIndex = probabilities.indexOf(Math.max(...probabilities));
      const answers: JevDecisionResponse["answers"] = {
        best_scheme: {
          type: "choice",
          choice: candidates[bestIndex]!.id,
          probabilities: Object.fromEntries(candidates.map((candidate, index) => [candidate.id, probabilities[index]!])),
          confidence: probabilities[bestIndex],
        },
      };
      candidates.forEach((candidate, index) => {
        answers[`accepts_${candidate.id}`] = {
          type: "noul",
          noul: 1 / (1 + Math.exp(-(rawScores[index]! * 3 - 1))),
          confidence: probabilities[index],
        };
        answers[`score_${candidate.id}`] = {
          type: "score",
          score: Math.round(Math.min(1, Math.max(0, rawScores[index]!)) * 100) / 10,
          confidence: probabilities[index],
        };
      });
      return { model: "local-rule", answers };
    },
  };
}

/** Jev 后端：复用仓库既有的 OpenRouter Jev Decisions 客户端。 */
export function createJevDecisionBackend(options: OpenRouterJevOptions): DecisionBackend {
  return {
    kind: "jev",
    // Provider confidence alone does not establish accuracy on office projects.
    calibrated: false,
    decide: (request, signal) => callOpenRouterJev(request, { ...options, signal }),
  };
}

function gateDecision(
  calibrated: boolean,
  confidence: number,
  acceptanceProbability: number,
  margin: number,
  options: DecisionGateOptions,
  evidenceGaps: string[],
): { autoRecommend: boolean; reasons: string[] } {
  const minConfidence = options.minConfidence ?? officeDecisionThresholds.minConfidence;
  const minAcceptance = options.minAcceptance ?? officeDecisionThresholds.minAcceptance;
  const minMargin = options.minMargin ?? officeDecisionThresholds.minMargin;
  const reasons = [...evidenceGaps];
  if (!calibrated) reasons.push("当前决策后端概率未经真实数据校准，正式定案需人工确认。");
  if (confidence < minConfidence) reasons.push(`置信度 ${confidence.toFixed(2)} 低于自动推荐门槛 ${minConfidence}。`);
  if (acceptanceProbability < minAcceptance) reasons.push(`用户接受概率 ${acceptanceProbability.toFixed(2)} 低于门槛 ${minAcceptance}。`);
  if (margin < minMargin) reasons.push(`第一名与第二名概率差 ${margin.toFixed(2)} 小于最小分差 ${minMargin}，候选接近，需人工取舍。`);
  const autoRecommend = calibrated && evidenceGaps.length === 0
    && confidence >= minConfidence && acceptanceProbability >= minAcceptance && margin >= minMargin;
  if (autoRecommend) reasons.push("置信度、接受概率与分差均过闸门，可自动推荐。");
  return { autoRecommend, reasons };
}

/**
 * 对 Pareto 候选（或任意候选集）做类型化决策：
 * Choice 选一、Score 排序、Noul 判接受概率，闸门决定自动推荐或转人工。
 */
export async function decideScheme(
  candidatesInput: SchemeCandidate[],
  preferencesInput?: SchemePreferences,
  backend: DecisionBackend = createRuleDecisionBackend(preferencesInput),
  gateOptions: DecisionGateOptions = {},
  signal?: AbortSignal,
): Promise<SchemeDecisionResult> {
  signal?.throwIfAborted();
  const candidates = reviewSchemeCandidates(candidatesInput);
  const preferences = reviewPreferences(preferencesInput);
  const response = await backend.decide(decisionRequest(candidates, preferences), signal);
  signal?.throwIfAborted();
  const choiceAnswer = response.answers.best_scheme;
  if (!choiceAnswer || choiceAnswer.type !== "choice" || !candidates.some(candidate => candidate.id === choiceAnswer.choice)) {
    throw new Error("决策后端未返回有效的方案选择结果。");
  }
  const noulAnswer = response.answers[`accepts_${choiceAnswer.choice}`];
  const validProbability = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
  if (noulAnswer?.type !== "noul" || !validProbability(noulAnswer.noul)) throw new Error("决策后端未返回有效的入选方案接受概率。");
  const probabilities = choiceAnswer.probabilities ?? {};
  const values = candidates.map(candidate => Object.hasOwn(probabilities, candidate.id) ? probabilities[candidate.id] : undefined);
  if (Object.keys(probabilities).length !== candidates.length || !values.every(validProbability)) {
    throw new Error("决策后端未返回完整的候选选择概率。");
  }
  const sum = values.reduce((total, value) => total + value, 0);
  if (Math.abs(sum - 1) > 0.01 || probabilities[choiceAnswer.choice]! < Math.max(...values)) {
    throw new Error("决策后端的候选选择与概率分布不一致。");
  }
  const rows: SchemeDecisionRow[] = candidates.map(candidate => {
    const scoreAnswer = response.answers[`score_${candidate.id}`];
    const reasons: string[] = [];
    if (candidate.notes) reasons.push(candidate.notes);
    if (candidate.riskLevel === undefined) reasons.push("实施风险为缺省值 0.3，正式决策前应核定。");
    if (candidate.paybackYears === null) reasons.push(backend.kind === "rule"
      ? "回收期未知，按不优于已知最慢方案保守处理。" : "回收期未知，需核实。");
    const score = scoreAnswer?.type === "score" && Number.isFinite(scoreAnswer.score) && scoreAnswer.score >= 0 && scoreAnswer.score <= 10
      ? scoreAnswer.score : null;
    if (score === null) reasons.push("决策后端未返回有效的候选评分。");
    return {
      candidateId: candidate.id,
      score,
      probability: probabilities[candidate.id]! / sum,
      reasons,
    };
  }).sort((a, b) => b.probability - a.probability
    || Number(b.candidateId === choiceAnswer.choice) - Number(a.candidateId === choiceAnswer.choice)
    || (b.score ?? -1) - (a.score ?? -1));
  const calibration = gateOptions.calibrate?.({ backend: backend.kind, model: response.model, policyVersion,
    choiceProbability: rows[0]!.probability, acceptanceProbability: noulAnswer.noul });
  const calibrated = gateOptions.calibrate ? calibration !== undefined : backend.calibrated;
  const confidence = calibration?.confidence ?? (validProbability(choiceAnswer.confidence) ? choiceAnswer.confidence : rows[0]!.probability);
  const acceptanceProbability = calibration?.acceptanceProbability ?? noulAnswer.noul;
  const margin = (rows[0]?.probability ?? 0) - (rows[1]?.probability ?? 0);
  const evidenceGaps = [];
  if (rows.length < 2) evidenceGaps.push("可比较的候选不足两个。");
  if (rows.some(row => row.score === null)) evidenceGaps.push("候选评分不完整，需人工复核。");
  const chosen = candidates.find(candidate => candidate.id === choiceAnswer.choice)!;
  if (chosen.riskLevel === undefined || chosen.paybackYears === null) evidenceGaps.push("建议方案的实施风险或回收期尚待核实。");
  return {
    backend: backend.kind,
    model: response.model,
    policyVersion,
    calibrated,
    choice: choiceAnswer.choice,
    confidence,
    acceptanceProbability,
    ...(calibration && { calibrationVersion: calibration.version, rawAcceptanceProbability: noulAnswer.noul }),
    rows,
    gate: gateDecision(calibrated, confidence, acceptanceProbability, margin, gateOptions, evidenceGaps),
  };
}
