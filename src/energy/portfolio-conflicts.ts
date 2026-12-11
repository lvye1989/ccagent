export type PortfolioDiagnosticConstraint = { id: string; label: string; limit: number };

const objectives = {
  budget: { metric: "investment", direction: "min" },
  electricity_target: { metric: "annualElectricitySavingKwh", direction: "max" },
  water_target: { metric: "annualWaterSavingM3", direction: "max" },
  carbon_target: { metric: "annualCarbonReductionTons", direction: "max" },
  pv_generation: { metric: "pvGenerationKwh", direction: "min" },
  pv_roof_area: { metric: "pvRoofAreaM2", direction: "min" },
  pv_capacity: { metric: "pvCapacityKw", direction: "min" },
} as const;

type Objective = (typeof objectives)[keyof typeof objectives];
type DiagnosticCandidate = Record<Objective["metric"], number> & { tierIds: string[]; paybackYears: number | null };
type DiagnosticSolve = { status: "optimal" | "infeasible" | "unresolved"; candidate?: DiagnosticCandidate };
type Callbacks = {
  solve(activeIds: ReadonlySet<string>, objective?: Objective, paybackCap?: number): Promise<DiagnosticSolve>;
  signal?: AbortSignal;
};

type Relaxation =
  | { status: "feasible"; action: "raise" | "lower" | "remove"; tierIds: string[]; suggestedLimit?: number; difference?: number;
    precision?: "exact" | "upper_bound"; requiresEngineeringReview?: boolean }
  | { status: "insufficient" | "unverified" };

export type PortfolioConflictReport = {
  status: "complete" | "partial";
  coreStatus: "minimal" | "unverified";
  cores: string[][];
  conflicts: (PortfolioDiagnosticConstraint & { relaxation: Relaxation })[];
  checks: number;
  notes: string[];
};

const maxChecks = 36;
const maxPaybackYears = 100;

function objectiveFor(id: string): Objective | undefined {
  return Object.hasOwn(objectives, id) ? objectives[id as keyof typeof objectives] : undefined;
}

/** Diagnose a model already proven infeasible. Suggestions leave every other original constraint in force. */
export async function diagnosePortfolioConflict(
  rows: readonly PortfolioDiagnosticConstraint[], callbacks: Callbacks,
): Promise<PortfolioConflictReport> {
  const originalIds = new Set(rows.map(row => row.id));
  const cache = new Map<string, DiagnosticSolve>();
  let checks = 0;
  let unresolved = false;
  let exhausted = false;
  let coreMinimal = true;

  async function solve(activeIds: ReadonlySet<string>, objective?: Objective, paybackCap?: number): Promise<DiagnosticSolve> {
    callbacks.signal?.throwIfAborted();
    const key = JSON.stringify([[...activeIds].sort(), objective, paybackCap]);
    const cached = cache.get(key);
    if (cached) return cached;
    if (checks >= maxChecks) {
      exhausted = true;
      return { status: "unresolved" };
    }
    checks++;
    const solved = await callbacks.solve(activeIds, objective, paybackCap);
    callbacks.signal?.throwIfAborted();
    cache.set(key, solved);
    if (solved.status === "unresolved") unresolved = true;
    return solved;
  }

  async function findCore(infeasibleRows: readonly PortfolioDiagnosticConstraint[]) {
    let core = [...infeasibleRows];
    async function shrink(block: readonly PortfolioDiagnosticConstraint[]): Promise<void> {
      if (!block.length) return;
      const excluded = new Set(block.map(row => row.id));
      const remaining = core.filter(row => !excluded.has(row.id));
      const { status } = await solve(new Set(remaining.map(row => row.id)));
      if (status === "infeasible") {
        core = remaining;
      } else if (status === "unresolved") {
        coreMinimal = false;
      } else if (block.length > 1) {
        const split = Math.floor(block.length / 2);
        await shrink(block.slice(0, split));
        await shrink(block.slice(split));
      }
    }
    await shrink(infeasibleRows);
    return core;
  }

  async function relaxPayback(row: PortfolioDiagnosticConstraint, candidate: DiagnosticCandidate): Promise<Relaxation> {
    const remove: Relaxation = { status: "feasible", action: "remove", tierIds: candidate.tierIds };
    if (row.limit >= maxPaybackYears) return remove;

    let high = candidate.paybackYears;
    let witness = candidate;
    if (high === null || high > maxPaybackYears) {
      const alternative = await solve(originalIds, undefined, maxPaybackYears);
      if (alternative.status === "unresolved") return remove;
      if (alternative.status !== "optimal" || !alternative.candidate) return remove;
      witness = alternative.candidate;
      high = witness.paybackYears;
    }
    if (high === null || !Number.isFinite(high) || high <= row.limit || high > maxPaybackYears) return remove;

    let low = row.limit;
    for (let i = 0; i < 10 && high - low > 0.01; i++) {
      const midpoint: number = low + (high - low) / 2;
      const alternative = await solve(originalIds, undefined, midpoint);
      if (alternative.status === "infeasible") {
        low = midpoint;
      } else if (alternative.status === "optimal" && alternative.candidate?.paybackYears != null
        && alternative.candidate.paybackYears > low && alternative.candidate.paybackYears <= high) {
        witness = alternative.candidate;
        high = witness.paybackYears!;
      } else break;
    }
    const suggestedLimit = Math.min(maxPaybackYears, Math.ceil(high * 100) / 100);
    return { status: "feasible", action: "raise", precision: "upper_bound", suggestedLimit,
      difference: suggestedLimit - row.limit, tierIds: witness.tierIds };
  }

  async function relaxation(row: PortfolioDiagnosticConstraint): Promise<Relaxation> {
    const activeIds = new Set(originalIds);
    activeIds.delete(row.id);
    const objective = objectiveFor(row.id);
    const solved = await solve(activeIds, objective);
    if (solved.status === "infeasible") return { status: "insufficient" };
    if (solved.status !== "optimal" || !solved.candidate) {
      unresolved = true;
      return { status: "unverified" };
    }
    const candidate = solved.candidate;
    if (row.id === "payback") return relaxPayback(row, candidate);
    if (objective) {
      const suggestedLimit = candidate[objective.metric];
      const difference = objective.direction === "min" ? suggestedLimit - row.limit : row.limit - suggestedLimit;
      if (Number.isFinite(suggestedLimit) && suggestedLimit >= 0 && difference > 0) {
        return { status: "feasible", action: objective.direction === "min" ? "raise" : "lower", precision: "exact",
          suggestedLimit, difference, tierIds: candidate.tierIds };
      }
    }
    return { status: "feasible", action: "remove", tierIds: candidate.tierIds,
      ...(/^(?:same_measure|exclusive):/u.test(row.id) ? { requiresEngineeringReview: true } : {}) };
  }

  const cores: string[][] = [];
  const found: PortfolioDiagnosticConstraint[] = [];
  let remaining = [...rows];
  let implicitConflict = !remaining.length;
  while (remaining.length) {
    const core = await findCore(remaining);
    if (!core.length) { implicitConflict = true; break; }
    const ids = new Set(core.map(row => row.id));
    cores.push([...ids]);
    found.push(...core);
    remaining = remaining.filter(row => !ids.has(row.id));
    if (!remaining.length || !coreMinimal || (await solve(new Set(remaining.map(row => row.id)))).status !== "infeasible") break;
  }
  const conflicts: PortfolioConflictReport["conflicts"] = [];
  for (const row of found) conflicts.push({ id: row.id, label: row.label, limit: row.limit, relaxation: await relaxation(row) });
  const notes: string[] = [];
  if (exhausted) notes.push("诊断达到求解次数上限，部分冲突或放宽方案待核。");
  if (unresolved) notes.push("部分诊断模型没有得到明确求解结果，相关结论待核。");
  if (implicitConflict) notes.push("当前显式约束全部移除后仍无解，需核对档位可用性、基础模型和收益归属。");
  if (conflicts.length && conflicts.every(row => row.relaxation.status === "insufficient")) {
    notes.push("只放宽所列任意一项仍无解，需要同时调整约束或补充其他可选档位。");
  }
  return { status: unresolved || exhausted || implicitConflict ? "partial" : "complete", coreStatus: coreMinimal && !implicitConflict ? "minimal" : "unverified",
    cores, conflicts, checks, notes };
}
