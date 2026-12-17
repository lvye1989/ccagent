import { z } from "zod";
import { selectHistory, warmup, windowSize } from "../learning/rollout.js";
import { EnergyError } from "./energy-error.js";
import { decisionCalibrationGroup, probabilityDiagnostics, type DecisionCalibrationSample } from "./office-decision-calibration.js";
import type { RsiAnalysis } from "./office-rsi-analysis.js";
import { rsiDigest } from "./office-rsi-journal.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const rate = z.number().min(0).max(1);
const intervention = z.enum(["manual_calibration", "full_history"]);
export const exposureSchema = z.strictObject({
  reviewId: hash, kind: intervention, baseline: rate, applied: rate,
});
export type Exposure = z.infer<typeof exposureSchema>;
export type ObservedRow = DecisionCalibrationSample & {
  origin?: "actual"; exposure?: Exposure; issuedAt?: string;
};
const summary = z.strictObject({
  count: z.number().int().nonnegative(), baseline: rate.nullable(), applied: rate.nullable(),
});
const action = z.enum(["approve", "reject", "apply", "complete", "revoke", "rollback"]);
const note = z.string().trim().min(1).max(500).regex(/^[^\u0000-\u001f\u007f]+$/u);
const request = z.strictObject({ id: hash, snapshot: hash, action, note });
const event = z.strictObject({ action: z.enum([...action.options, "auto_rollback"]), note,
  actor: hash.nullable(), at: z.iso.datetime(), revision: z.number().int().positive() });
const proposal = z.strictObject({
  id: hash, projectId: hash.nullable(), group: hash.nullable(), label: z.string().max(800),
  kind: z.enum(["manual", ...intervention.options]), topic: z.string().max(80),
  evidence: z.string().max(600), action: z.string().max(600), comparison: summary.nullable(),
});
const review = proposal.extend({
  source: hash, status: z.enum(["approved", "rejected", "applied", "completed", "revoked", "rolled_back"]),
  events: z.array(event).min(1).max(3), tracking: summary.nullable(),
});
type Proposal = z.infer<typeof proposal>;
type Review = z.infer<typeof review>;
export const reviewsSchema = z.array(review).max(1500).refine(list => {
  const active = list.filter(r => r.status === "applied");
  return new Set(list.map(r => r.id)).size === list.length &&
    active.every(r => r.group && r.kind !== "manual" && r.projectId === null &&
      r.events[0]?.action === "approve" && r.events[1]?.action === "apply" && r.events.length === 2) &&
    new Set(active.map(r => r.group)).size === active.length;
});
type Releases = Record<string, { retrieval: string; calibration: string | null }>;
type Pair = { baseline: number; applied: number; observed: boolean };
function compare(rows: Pair[]) {
  const brier = (key: "baseline" | "applied") =>
    probabilityDiagnostics(rows.map(row => ({ predicted: row[key], observed: row.observed }))).brier;
  return { count: rows.length, baseline: brier("baseline"), applied: brier("applied") };
}
const applicable = (r: Proposal, releases: Releases) => {
  const base = r.group && releases[r.group];
  return !!base && (r.kind === "manual_calibration" ? !!base.calibration : base.retrieval === "recent-v2");
};

function proposals(report: RsiAnalysis, projectId: string | null, releases: Releases) {
  const result: Proposal[] = report.suggestions.map(s => ({
    ...s, id: rsiDigest("review-v1", projectId, s), projectId, group: null, label: "人工复核",
    kind: "manual", comparison: null,
  }));
  // A project filter may narrow the evidence but may never authorize a workspace policy.
  if (projectId !== null) return result;
  const groups = new Map<string, typeof report.customer.rows>();
  for (const row of report.customer.rows) {
    if (row.reason) continue;
    const group = rsiDigest(JSON.stringify([row.scope, row.backend, row.model, row.policy]));
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(row);
  }
  for (const [group, rows] of groups) {
    const base = releases[group];
    if (!base) continue;
    const first = rows[0]!;
    const label = [first.scope === "financial" ? "财务复算" : "技术筛选", first.backend, first.model, first.policy].join(" · ");
    function offer(kind: Exposure["kind"], pairs: Pair[], evidence: typeof rows) {
      const comparison = compare(pairs);
      if (comparison.count < windowSize || comparison.applied! >= comparison.baseline! - 1e-10) return;
      const calibration = kind === "manual_calibration";
      result.push({ id: rsiDigest("policy-review-v1", group, kind, evidence.map(r => r.scheme), pairs),
        kind, group, label, projectId: null, comparison,
        topic: calibration ? "概率校准" : "历史召回",
        evidence: (calibration ? "已校准答复" : "按答复时间留出回放") + " " + pairs.length +
          " 项，Brier " + comparison.baseline!.toFixed(4) + " → " + comparison.applied!.toFixed(4),
        action: calibration ? "暂停此组概率校准，保留原始概率，转人工复核。" : "此组改用全部合格历史，不再只显示近期项目。" });
    }
    if (base.calibration) {
      const last = rows.filter(row => row.version).slice(-windowSize);
      offer("manual_calibration", last.map(r => ({ baseline: r.used, applied: r.raw, observed: r.accepted })), last);
    }
    if (base.retrieval === "recent-v2" && rows.length >= warmup + windowSize) {
      let cut = rows.length - windowSize;
      while (cut && Date.parse(rows[cut - 1]!.observedAt) === Date.parse(rows[cut]!.observedAt)) cut--;
      if (cut < warmup) continue;
      const prior = rows.slice(0, cut);
      const acceptance = (items: Readonly<typeof rows>) => items.filter(r => r.accepted).length / items.length;
      const baseline = acceptance(selectHistory(prior, "recent-v2")), applied = acceptance(prior);
      offer("full_history", rows.slice(cut).map(r => ({ baseline, applied, observed: r.accepted })), rows);
    }
  }
  return result;
}

// Use the two predictions saved with each issued decision. A late import cannot
// masquerade as exposure merely because it was entered after deployment.
type Observation = Pair & { id: string; scheme: string; issuedAt: string; observedAt: string };
function observedPairs(reviews: Review[], rows: readonly ObservedRow[]) {
  const byId = new Map(reviews.map(r => [r.id, r]));
  const observed = new Map<string, Observation[]>();
  const seen = new Set<string>();
  for (const row of rows) {
    const exposure = row.exposure;
    if (row.origin !== "actual" || !exposure || !row.issuedAt) continue;
    const id = exposure.reviewId, r = byId.get(id);
    if (!r || r.events[1]?.action !== "apply" || exposure.kind !== r.kind ||
        rsiDigest(decisionCalibrationGroup(row)) !== r.group ||
        !(Date.parse(row.issuedAt) >= Date.parse(r.events[1].at) && Date.parse(row.observedAt) > Date.parse(row.issuedAt))) continue;
    const key = id + "/" + row.project;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!observed.has(id)) observed.set(id, []);
    observed.get(id)!.push({ id, scheme: row.id, issuedAt: row.issuedAt, observedAt: row.observedAt,
      baseline: exposure.baseline, applied: exposure.applied, observed: row.customerAccepted });
  }
  return observed;
}

export function monitorReviews(reviews: Review[], releases: Releases, rows: readonly ObservedRow[],
  revision: number, at: string, stop?: string): Review[] {
  const observed = observedPairs(reviews, rows);
  return reviews.map(r => {
    if (r.status !== "applied") return r;
    const pairs: Pair[] = [];
    let reason = stop ?? (!applicable(r, releases) ? "原策略不再通过分组验收，撤销覆盖" : "");
    for (const row of observed.get(r.id) ?? []) {
      pairs.push(row);
      if (pairs.length % windowSize === 0) {
        const batch = compare(pairs.slice(-windowSize));
        if (batch.applied! > batch.baseline! + 1e-10) {
          reason ||= "新增同批答复 Brier 恶化 " + (batch.applied! - batch.baseline!).toFixed(4);
          break;
        }
      }
    }
    const tracking = compare(pairs);
    if (tracking.count < (r.tracking?.count ?? 0)) reason ||= "跟踪样本减少";
    if (!reason) return { ...r, tracking };
    return { ...r, tracking, status: "rolled_back", events: [...r.events,
      { action: "auto_rollback", actor: null, note: reason, at, revision }] };
  });
}

export type ReviewState = {
  revision: number; mode: string; active: Releases; reviews?: Review[];
};
export function reviewBoard(report: RsiAnalysis, projectId: string | null, state: ReviewState, ledger: string, rows: readonly ObservedRow[]) {
  const source = rsiDigest(report.snapshot, ledger, projectId);
  const snapshot = rsiDigest("rsi-review-v1", source, state.revision, state.mode);
  const prior = new Map(state.reviews?.map(r => [r.id, r]));
  const candidates = proposals(report, projectId, state.active).map(candidate => {
    // Revoking approval allows a fresh review. Rejection and rollback close this evidence.
    let id = candidate.id;
    while (prior.get(id)?.status === "revoked") id = rsiDigest("review-again", id);
    return { ...candidate, id };
  });
  const pending = candidates.filter(r => !prior.has(r.id) && (r.kind === "manual" || state.mode === "auto" &&
    !state.reviews?.some(item => item.group === r.group && item.status === "applied")));
  const projects = new Set(report.projects.map(p => p.projectId));
  const history = (state.reviews ?? []).filter(r => r.projectId === projectId ||
    projectId === null && r.projectId && projects.has(r.projectId)).map(r => ({
    ...r, readOnly: r.projectId !== projectId, canApply: r.kind !== "manual" && r.status === "approved" && r.source === source &&
      state.mode === "auto" && candidates.some(c => c.id === r.id) &&
      !state.reviews?.some(item => item.group === r.group && item.status === "applied"),
  }));
  const pairs = observedPairs(history, rows);
  const observations = history.flatMap(r => (pairs.get(r.id) ?? []).slice(0, r.tracking?.count ?? 0));
  return { source, snapshot, revision: state.revision, mode: state.mode, batch: windowSize, pending, history, observations };
}
export type ReviewBoard = ReturnType<typeof reviewBoard>;

export function reviewAction(body: unknown, actor: string, state: ReviewState, board: ReviewBoard) {
  const parsed = request.safeParse(body);
  if (!parsed.success || !actor.trim()) throw new EnergyError("请指定有效建议、审核操作和依据。", 400, "ENERGY_RSI_REVIEW");
  const { id, snapshot, action, note } = parsed.data;
  const stale = () => new EnergyError("建议或策略状态已变化，请刷新看板后核对。", 409, "ENERGY_RSI_CHANGED");
  if (snapshot !== board.snapshot) throw stale();
  const event = { actor: rsiDigest(actor), at: new Date().toISOString(), revision: state.revision + 1, action, note };
  const reviews = [...state.reviews ?? []];
  if (action === "approve" || action === "reject") {
    const pending = board.pending.find(r => r.id === id);
    if (!pending) throw stale();
    if (reviews.length >= 1500) throw new EnergyError("审核台账已满，请先归档。", 413, "ENERGY_RSI_CAPACITY");
    reviews.push({ ...pending, status: action === "approve" ? "approved" : "rejected",
      source: board.source, events: [event], tracking: null });
  } else {
    const index = reviews.findIndex(r => r.id === id);
    const current = board.history.find(r => r.id === id);
    if (!current || current.readOnly || index < 0) throw stale();
    if (action === "apply" && !current.canApply) {
      throw new EnergyError("此建议不可应用，或证据、分组及回归验收已变化。", 409, "ENERGY_RSI_BLOCKED");
    }
    if (action === "rollback" ? current.status !== "applied" :
        current.status !== "approved" || action === "complete" && current.kind !== "manual") throw stale();
    const status = { apply: "applied", rollback: "rolled_back", revoke: "revoked", complete: "completed" } as const;
    reviews[index] = { ...reviews[index]!, status: status[action], events: [...current.events, event],
      tracking: action === "apply" ? compare([]) : current.tracking };
  }
  return reviewsSchema.parse(reviews);
}
