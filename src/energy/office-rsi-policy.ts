import { lstat, readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { historyVersion } from "../learning/rollout.js";
import { writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { buildDecisionCalibration, decisionCalibrationGroup, type DecisionCalibrationKey,
  type DecisionCalibrationSample, type OfficeDecisionCalibration } from "./office-decision-calibration.js";
import { gateSchema, runRegression, type RegressionGate } from "./office-rsi-gate.js";
import { rsiDigest } from "./office-rsi-journal.js";
import { monitorReviews, reviewAction, reviewBoard, reviewsSchema, type Exposure, type ObservedRow } from "./office-rsi-review.js";
import type { RsiAnalysis } from "./office-rsi-analysis.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/u);
const revision = z.number().int().nonnegative();
const control = z.strictObject({ action: z.enum(["pause", "resume"]), revision });
// No arbitrary configuration or serialized model. A hash can only identify a fit
// reconstructed by the existing calibrator from the current verified ledger.
const version = z.strictObject({ retrieval: historyVersion, calibration: digest.nullable() });
type Version = z.infer<typeof version>;
const safe: Version = { retrieval: "history-v1", calibration: null };
const mode = z.enum(["auto", "paused", "quarantined"]);
const reason = z.enum(["validated", "holdout_failed", "insufficient_projects", "insufficient_outcome_balance",
  "outcomes", "prediction", "removed", "regression", "pause", "resume", "disabled", "recheck", "review", "auto_rollback"]);
const event = z.strictObject({
  revision, at: z.iso.datetime(), group: digest.nullable(), actor: digest.nullable(),
  from: version, to: version, reason, failures: gateSchema.shape.failures,
});
const registry = z.strictObject({
  schemaVersion: z.literal(1), revision, mode, gate: gateSchema,
  active: z.record(digest, version), history: z.array(event).max(64), reviews: reviewsSchema.optional(),
}).refine(value => (value.mode === "auto" || !Object.keys(value.active).length) &&
  (value.history.at(-1)?.revision ?? 0) === value.revision &&
  value.history.every((row, i) => !i || row.revision >= value.history[i - 1]!.revision));
type Registry = z.infer<typeof registry>;
type Group = OfficeDecisionCalibration["groups"][number];
type Command = { body: unknown; actor: string; authorize: () => Promise<void> };
const disabled = () => process.env.CCAGENT_ENERGY_RSI_AUTO === "0";
const storageError = () => new EnergyError("策略记录不可用，已停用自动策略。请核对工作区备份。", 409, "ENERGY_RSI_STORAGE");

function candidate(group: Group): Version {
  return {
    retrieval: group.retrieval.effective,
    calibration: group.status === "validated" && "version" in group ? group.version ?? null : null,
  };
}

function transitionReason(group: Group | undefined, previous: Version, next: Version): z.infer<typeof reason> {
  if (!group) return "removed";
  if (previous.calibration && !next.calibration && group.status !== "validated") return group.status;
  if (previous.retrieval === "recent-v2" && next.retrieval === "history-v1") {
    if (process.env.CCAGENT_LEARNING_AUTO === "0") return "disabled";
    const change = group.retrieval.changes.at(-1);
    return change?.reason === "outcomes" || change?.reason === "prediction" ? change.reason : "recheck";
  }
  return "validated";
}

function reconcile(previous: Registry | undefined, groups: Group[], gate: RegressionGate,
  rows: readonly ObservedRow[], action?: "pause" | "resume", actor?: string): Registry {
  const priorMode = previous?.mode ?? "auto";
  const currentMode = action === "pause" ? "paused" : action === "resume" ? "auto"
    : gate.failures.length && priorMode === "auto" ? "quarantined" : priorMode;
  const permitted = currentMode === "auto" && !disabled() && !gate.failures.length;
  const active: Registry["active"] = {};
  const index = new Map(groups.map(group => [rsiDigest(group.key), group]));
  if (permitted) for (const [key, group] of index) {
    const next = candidate(group);
    if (!isDeepStrictEqual(safe, next)) active[key] = next;
  }
  const number = (previous?.revision ?? 0) + 1;
  const at = new Date().toISOString();
  const stop = gate.failures.length ? "固定回归失败" : disabled() ? "运行环境停用" :
    currentMode !== "auto" ? "工作区已暂停或隔离" : undefined;
  const reviews = previous?.reviews && monitorReviews(previous.reviews, active, rows, number, at, stop);
  if (previous && previous.mode === currentMode && isDeepStrictEqual(previous.active, active) &&
      isDeepStrictEqual(previous.gate, gate) && isDeepStrictEqual(previous.reviews, reviews)) return previous;
  const history = [...previous?.history ?? []];
  const change = (group: string | null, from: Version, to: Version, why: z.infer<typeof reason>) => {
    history.push({ revision: number, at, group, from, to, reason: why, failures: gate.failures,
      actor: actor ? rsiDigest(actor) : null });
  };
  const override = action ?? (gate.failures.length ? "regression" : disabled() ? "disabled" : undefined);
  for (const key of new Set([...Object.keys(previous?.active ?? {}), ...Object.keys(active)])) {
    const from = previous?.active[key] ?? safe, to = active[key] ?? safe;
    if (!isDeepStrictEqual(from, to)) change(key, from, to, override ?? transitionReason(index.get(key), from, to));
  }
  for (const r of reviews ?? []) {
    const last = r.events.at(-1)!;
    if (last.revision !== number || last.action !== "auto_rollback" || !r.group) continue;
    const prior = previous?.active[r.group] ?? safe;
    change(r.group, clamp(prior, r.kind), active[r.group] ?? safe, "auto_rollback");
  }
  if (history.at(-1)?.revision !== number) change(null, safe, safe, override ?? "recheck");
  return registry.parse({ schemaVersion: 1, mode: currentMode, revision: number, gate, active, history: history.slice(-64),
    ...(reviews && { reviews }) });
}

// Reviews can only narrow an already validated release. Never reinstate a stale fit.
function clamp(base: Version, kind?: string): Version {
  if (kind === "manual_calibration") return { ...base, calibration: null };
  if (kind === "full_history") return { ...base, retrieval: "history-v1" };
  return base;
}

function restricted(raw: OfficeDecisionCalibration, state: Registry | undefined, rows: readonly DecisionCalibrationSample[]) {
  const usable = () => state?.mode === "auto" && !state.gate.failures.length && !disabled();
  const interventions = new Map(state?.reviews?.filter(r => r.status === "applied").map(r => [r.group, r]));
  const active = (key: string) => {
    const group = rsiDigest(key);
    return usable() ? clamp(state!.active[group] ?? safe, interventions.get(group)?.kind) : safe;
  };
  const policy = {
    revision: state?.revision ?? 0, mode: !state ? "unavailable" : disabled() ? "disabled" : state.mode,
    snapshot: rsiDigest(rows),
    gate: state?.gate, history: state?.history ?? [],
  };
  const groups = raw.groups.map(group => {
    const release = active(group.key);
    return { ...group, release: { ...release, group: rsiDigest(group.key) },
      retrieval: { ...group.retrieval, effective: release.retrieval } };
  });
  return {
    groups, policy,
    exposure(key: DecisionCalibrationKey, project: string, choice: number, acceptance: number): Exposure | undefined {
      const id = decisionCalibrationGroup(key), group = rsiDigest(id);
      const review = interventions.get(group);
      if (!review || !usable() || !project || rows.some(row => row.project === project && decisionCalibrationGroup(row) === id)) return;
      const base = state!.active[group];
      if (review.kind === "manual_calibration") {
        const prior = raw.score(key, choice, acceptance);
        if (prior && prior.version === base?.calibration) return { reviewId: review.id, kind: review.kind,
          baseline: prior.acceptanceProbability, applied: acceptance };
      } else if (review.kind === "full_history" && base?.retrieval === "recent-v2") {
        const prior = raw.recall(key, project), current = raw.recall(key, project, false);
        if (prior?.retrieval === "recent-v2" && current) return { reviewId: review.id, kind: review.kind,
          baseline: prior.accepted / prior.projects, applied: current.accepted / current.projects };
      }
    },
    recall(key: DecisionCalibrationKey, currentProject: string) {
      const version = active(decisionCalibrationGroup(key));
      return raw.recall(key, currentProject, version.retrieval === "recent-v2");
    },
    score(key: DecisionCalibrationKey, choice: number, acceptance: number, project?: string) {
      const id = decisionCalibrationGroup(key);
      const approved = active(id).calibration;
      if (!approved || !project || rows.some(row => row.project === project && decisionCalibrationGroup(row) === id)) return;
      const result = raw.score(key, choice, acceptance);
      return result?.version === approved ? result : undefined;
    },
  };
}
export type ManagedCalibration = ReturnType<typeof restricted>;

// The caller holds the same cross-process transaction as customer-outcomes.json.
// Rebuild candidates on every consultation. Disk state alone never authorizes a version.
export class OfficePolicyRegistry {
  private readonly file: string;
  constructor(ledger: string, private readonly evaluate?: Parameters<typeof runRegression>[0]) {
    this.file = ledger + ".rsi-v1.json";
  }

  private async read(): Promise<Registry | undefined> {
    try {
      const info = await lstat(this.file);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 8 * 1024 * 1024) throw storageError();
      const { state, checksum } = z.strictObject({ state: registry, checksum: digest }).parse(JSON.parse(await readFile(this.file, "utf8")));
      if (rsiDigest(state) !== checksum) throw storageError();
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw storageError();
    }
  }

  async verifyCurrent(policy: ManagedCalibration["policy"], rows: readonly DecisionCalibrationSample[]) {
    const state = await this.read();
    if (!state || state.revision !== policy.revision || state.mode !== "auto" || disabled() ||
        state.gate.failures.length || rsiDigest(rows) !== policy.snapshot) {
      throw new EnergyError("策略或客户答复已变化，请重新比选。", 409, "ENERGY_RSI_CHANGED");
    }
  }

  async review(rows: readonly ObservedRow[], report: RsiAnalysis, projectId: string | null, command?: Command) {
    const { policy } = await this.synchronize(rows);
    if (policy.mode === "unavailable") {
      if (command) throw storageError();
      return { ...reviewBoard(report, projectId, { revision: 0, mode: policy.mode, active: {} }, policy.snapshot, rows), pending: [] };
    }
    const current = await this.read();
    if (!current) throw storageError();
    const board = reviewBoard(report, projectId, { ...current, mode: policy.mode }, policy.snapshot, rows);
    if (!command) return board;

    const reviews = reviewAction(command.body, command.actor, current, board);
    const revision = current.revision + 1;
    const row = reviews.find(r => r.events.at(-1)?.revision === revision)!;
    const change = row.events.at(-1)!;
    const base = row.group ? current.active[row.group] ?? safe : safe;
    const from = change.action === "rollback" ? clamp(base, row.kind) : base;
    const to = change.action === "apply" ? clamp(base, row.kind) : base;
    const history = [...current.history, { revision, at: change.at, actor: change.actor, group: row.group,
      from, to, reason: "review", failures: current.gate.failures }].slice(-64);
    const state = registry.parse({ ...current, revision, history, reviews });
    if (change.action !== "rollback" && Buffer.byteLength(JSON.stringify(state, null, 2)) > 7 * 1024 * 1024) {
      throw new EnergyError("审核台账空间不足，请核对备份。", 413, "ENERGY_RSI_CAPACITY");
    }
    await command.authorize();
    try { await writeJsonAtomically(this.file, { state, checksum: rsiDigest(state) }); }
    catch { throw storageError(); }
    return reviewBoard(report, projectId, { ...state, mode: policy.mode }, policy.snapshot, rows);
  }

  async synchronize(rows: readonly ObservedRow[], command?: Command): Promise<ManagedCalibration> {
    const parsed = command && control.safeParse(command.body);
    if (parsed && !parsed.success) throw new EnergyError("只允许暂停或恢复内置策略，请核对版本号。", 400, "ENERGY_RSI_CONTROL");
    const raw = buildDecisionCalibration(rows);
    let previous: Registry | undefined;
    try { previous = await this.read(); }
    catch (error) {
      if (command) throw error;
      return restricted(raw, undefined, rows);
    }
    if (parsed && parsed.data.revision !== (previous?.revision ?? 0)) {
      throw new EnergyError("策略版本已变化，请重新打开校准验收。", 409, "ENERGY_RSI_CHANGED");
    }
    const expectedAction = !previous || previous.mode === "auto" ? "pause" : "resume";
    if (parsed && parsed.data.action !== expectedAction) {
      throw new EnergyError("策略状态已变化，请重新打开校准验收。", 409, "ENERGY_RSI_CHANGED");
    }
    const gate = await runRegression(this.evaluate);
    if (parsed?.data.action === "resume" && (gate.failures.length || disabled())) {
      throw new EnergyError("回归未通过或自动策略已禁用，不能恢复。", 409, "ENERGY_RSI_BLOCKED");
    }
    const state = reconcile(previous, raw.groups, gate, rows, parsed?.data.action, command?.actor);
    await command?.authorize();
    if (state !== previous) {
      try { await writeJsonAtomically(this.file, { state, checksum: rsiDigest(state) }); }
      catch {
        if (command) throw storageError();
        return restricted(raw, undefined, rows);
      }
    }
    return restricted(raw, state, rows);
  }
}
