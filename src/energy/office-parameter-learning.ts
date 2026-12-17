import { createHash, randomUUID } from "node:crypto";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { monitoringCostDefinitions } from "./monitoring-platform-formulas.js";
import type { OfficeToolId } from "./office-chat-intent.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import type { OfficeDraftStore } from "./office-draft-store.js";
import { feedbackActor, feedbackTools, newestFirst, type FeedbackEvent } from "./office-feedback-log.js";
import { peerCandidates, type LearningContext, type PeerEvidence, type PeerStatus } from "./office-learning-peers.js";
import { toolCards } from "./office-tool-runtime.js";
import { officePvPlacements, pvMountType } from "./office-pv.js";
import { fieldById, type Body, type Context } from "./office-workbench-input.js";

// Only reusable inputs with an explicit unit and a known destination are eligible.
// Do not transfer bills, identities, measurements, calculated outputs or row indexes.
type Rule = { tool: OfficeToolId; field: string; survey: string; max?: number; positive?: boolean; item?: string };
const rules: Rule[] = [
  { tool: "water-saving", field: "targetRatePct", survey: "waterSavingTargetRatePct", max: 100 },
  { tool: "water-saving", field: "fixedCost", survey: "waterSavingFixedCost" },
  { tool: "water-saving", field: "contingencyRatePct", survey: "waterSavingContingencyRatePct", max: 100 },
  { tool: "rainwater", field: "unitCost", survey: "rainUnitCost" },
  { tool: "rainwater", field: "targetRatePct", survey: "waterTargetPct", max: 100 },
  { tool: "rainwater", field: "runoffCoefficient", survey: "rainRunoffCoefficient", max: 1 },
  { tool: "rainwater", field: "tankM3", survey: "rainTankEffectiveM3", positive: true },
  { tool: "rainwater", field: "unitAnnualM3", survey: "rainUnitAnnualM3" },
  { tool: "lighting-optimization", field: "installationUnitCost", survey: "lightingInstallationUnitCost" },
  { tool: "lighting-optimization", field: "electricityPrice", survey: "electricityPrice" },
  ...monitoringCostDefinitions.map(([item, survey]) => ({
    tool: "monitoring-platform" as const, field: "investment.items." + item + ".unitCost", survey, item,
  })),
  ...["solarRoofUnitCost", "solarGroundUnitCost", "solarWallUnitCost", "solarPanelWp",
    "solarSelfUsePct", "solarTargetDaytimeCoveragePct", "solarDaytimeLoadPct", "solarEquivalentHours"].map(field => ({
    tool: "solar-pv" as const, survey: field, field, positive: field === "solarPanelWp",
    max: field.endsWith("Pct") ? 100 : field === "solarEquivalentHours" ? 8784 : undefined,
  })),
  ...["electricityCoalFactor", "electricityCarbonFactor", "electricityPrice", "transformerRefLoadPct"].map(field => ({
    tool: "transformer-efficiency" as const, survey: field, field, max: field.endsWith("Pct") ? 100 : undefined,
  })),
];
const digest = (...args: unknown[]) => createHash("sha256").update(JSON.stringify(args)).digest("hex");
const stale = () => new EnergyError("推荐或审核状态已更新，请刷新后重新选择。", 409, "ENERGY_LEARNING_CHANGED");
type Decision = "approve" | "reject" | "revoke";
export type LearningEvent = {
  id: string; candidateId: string; sourceId: string; action: Decision | "apply"; actor: string; time: string;
  tool: OfficeToolId; field: string; label: string; value: string; unit: string; note: string;
  operationId?: string; decisionId?: string; before?: string;
  peer?: PeerEvidence;
};
type Sample = Pick<FeedbackEvent, "id" | "kind" | "time" | "reason" | "newSource" | "before"> & { value: string };
export type Candidate = {
  id: string; tool: OfficeToolId; field: string; label: string; unit: string; value: string;
  samples: Sample[]; supporting: number; latest?: LearningEvent;
  peer?: PeerEvidence;
};

function numeric(raw: string, rule: Rule) {
  const text = raw.trim().normalize("NFKC");
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(text) || text.replace(".", "").length > 15) return;
  const n = Number(text);
  if (!Number.isFinite(n) || n > (rule.max ?? Number.MAX_SAFE_INTEGER) || rule.positive && n === 0) return;
  return String(n);
}

function usable(stored: StoredEnergy, rule: Rule) {
  if (stored.state.conflicts.some(row => row.field === rule.survey && row.resolved === undefined)) return false;
  const signed = stored.databaseBaselines?.at(-1)?.projectData?.fields.find(row => row.id === rule.survey);
  return !signed || signed.value !== stored.state.values[rule.survey] || signed.source !== stored.provenance[rule.survey]
    || signed.kind !== "demo" && signed.kind !== "actual";
}

// Recent confirmations in one task are not independent projects. Display the
// evidence and its dispersion, never a statistical confidence based on retries.
async function localCandidates(file: string, stored: StoredEnergy, signal: AbortSignal, tool?: OfficeToolId) {
  const eligible = rules.filter(rule => (!tool || rule.tool === tool) && usable(stored, rule));
  const groups = new Map<Rule, Sample[]>();
  const closed = new Set<Rule>();
  const seen = new Set<string>();
  let boundary = -1;
  if (stored.feedbackLog) for await (const row of newestFirst(file, stored.feedbackLog, signal)) {
    if (row.revision < boundary || closed.size === eligible.length) break;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (row.kind === "survey" && ["projectName", "projectAddress", "facilityUse", "baselineYear"].includes(row.field)) {
      boundary = row.revision;
    }
    if (row.recommendationSourceId || row.newSource.startsWith("学习推荐 · ")) continue;
    for (const rule of eligible) {
      if (closed.has(rule) || (row.kind === "survey" ? row.field !== rule.survey : row.tool !== rule.tool || row.field !== rule.field)) continue;
      const value = numeric(row.after, rule);
      // An explicit clearing, an invalid value or an unreviewed import is a boundary.
      if (!value || row.reason === "数据处理回填" || /示例|概算默认值|待核实/u.test(row.newSource)) {
        closed.add(rule);
        continue;
      }
      const group = groups.get(rule) ?? [];
      group.push({ id: row.id, kind: row.kind, value, time: row.time, reason: row.reason, newSource: row.newSource, before: row.before });
      groups.set(rule, group);
      if (group.length === 5) closed.add(rule);
    }
  }
  const decisions = new Map<string, LearningEvent>();
  for (const event of stored.parameterLearning ?? []) if (event.action !== "apply") decisions.set(event.candidateId, event);
  const result: Candidate[] = [];
  for (const [rule, samples] of groups) {
    const definition = fieldById.get(rule.survey);
    if (!definition) continue;
    const value = samples[0]!.value;
    const unit = definition.unit ?? "";
    const id = digest("task-input-v1", rule.tool, rule.field, unit, samples.map(row => [row.id, row.value]));
    result.push({ id, tool: rule.tool, field: rule.field, label: definition.label, unit, value,
      samples, supporting: samples.filter(sample => sample.value === value).length, latest: decisions.get(id) });
  }
  return result;
}

async function candidates(file: string, stored: StoredEnergy, signal: AbortSignal, context: LearningContext, tool?: OfficeToolId) {
  const items = await localCandidates(file, stored, signal, tool);
  // Card reads without an approved peer recommendation do not need to scan other tasks.
  if (tool && !stored.parameterLearning?.some(row => row.tool === tool && row.peer && row.action === "approve")) return { items };
  const eligible = rules.filter(rule => (!tool || rule.tool === tool) && usable(stored, rule)
    && !stored.state.values[rule.survey]?.trim()
    && !items.some(row => row.tool === rule.tool && row.field === rule.field));
  const peers = await peerCandidates(stored, context, signal,
    draft => localCandidates(draft.file, draft.stored, signal, tool),
    item => eligible.some(rule => rule.tool === item.tool && rule.field === item.field));
  return { items: [...items, ...peers.items], peerStatus: peers.status };
}

function evidenceId(item: Candidate) {
  return item.peer?.basis ?? item.samples[0]!.id;
}

function eventFor(item: Candidate, action: LearningEvent["action"], actor: string | undefined, note: string): LearningEvent {
  return { id: randomUUID(), action, candidateId: item.id, sourceId: evidenceId(item), actor: feedbackActor(actor),
    ...(item.peer && { peer: item.peer }),
    tool: item.tool, field: item.field, label: item.label, value: item.value, unit: item.unit, time: new Date().toISOString(), note };
}

function board(stored: StoredEnergy, result: { items: Candidate[]; peerStatus?: PeerStatus }) {
  return { ...result, tools: feedbackTools, history: (stored.parameterLearning ?? []).slice(-100).reverse() };
}

export async function reviewLearning(draft: OfficeDraftStore, body: Body, ctx: Context, context: LearningContext = {}) {
  const { action, candidateId, previousId, note = "" } = body;
  if ((action !== "approve" && action !== "reject" && action !== "revoke") || typeof candidateId !== "string" ||
      typeof note !== "string" || note.length > 300 || note.includes("\0") ||
      Object.keys(body).some(key => !["action", "candidateId", "previousId", "note"].includes(key))) {
    throw new EnergyError("请核对审核操作和意见。", 400, "ENERGY_LEARNING_REVIEW");
  }
  return withFileTransaction(draft.file, async () => {
    const stored = await draft.read();
    const result = await candidates(draft.file, stored, ctx.signal, context);
    const item = result.items.find(row => row.id === candidateId);
    if (!item || (item.latest?.id ?? null) !== previousId || item.latest?.action === action ||
        (item.latest?.action === "approve") !== (action === "revoke")) throw stale();
    item.latest = eventFor(item, action, ctx.actor, note.trim());
    (stored.parameterLearning ??= []).push(item.latest);
    await ctx.assertCurrent();
    ctx.signal.throwIfAborted();
    stored.state.revision++;
    await writeJsonAtomically(draft.file, stored);
    return board(stored, result);
  });
}

type Card = { id: string; revision: number; status: string; inputs: object; sources: Record<string, string> };
function destination(card: Card, rule: Rule) {
  if (rule.item) {
    const inputs = card.inputs as { investment?: { mode?: string; items: { id: string; unitCost?: number }[] } };
    const row = inputs.investment?.items.find(entry => entry.id === rule.item);
    if (!row || inputs.investment?.mode === "direct") return;
    return { target: row as Record<string, unknown>, key: "unitCost" };
  }
  const inputs = card.inputs as Record<string, unknown>;
  if (rule.tool === "solar-pv") {
    const estimating = (inputs.solarMountType || inputs.solarAnnualElectricityKwh) &&
      !officePvPlacements.some(site => String(inputs[site.capacityField] ?? "").trim());
    if (!estimating && ["solarDaytimeLoadPct", "solarTargetDaytimeCoveragePct"].includes(rule.field)) return;
    const placement = officePvPlacements.find(site => site.priceField === rule.field);
    if (estimating && placement && placement.name !== pvMountType(String(inputs.solarMountType ?? ""))) return;
  }
  if (rule.tool === "rainwater") {
    if (rule.field === "unitAnnualM3" && inputs.mode !== "known") return;
    if (["tankM3", "runoffCoefficient"].includes(rule.field) && inputs.mode !== "simulated") return;
  }
  return { target: inputs, key: rule.field };
}

async function offers(file: string, stored: StoredEnergy, tool: OfficeToolId, card: Card, signal: AbortSignal, context: LearningContext) {
  if (!stored.parameterLearning?.length) return [];
  const { items } = await candidates(file, stored, signal, context, tool);
  return items.flatMap(item => {
    if (item.latest?.action !== "approve") return [];
    const rule = rules.find(row => row.tool === tool && row.field === item.field)!;
    const dst = destination(card, rule);
    if (!dst) return [];
    const before = String(dst.target[dst.key] ?? "").trim();
    // A project-specific prefill or a value retained after manual review takes precedence.
    if (item.peer && before && /^(?:当前项目|项目调研|本次输入|本次填写)/u.test(card.sources[item.field] ?? "")) return [];
    if (numeric(before, rule) === item.value) return [];
    const token = digest(item.latest.id, card.id, card.revision, before);
    return [{ item, dst, offer: { token, field: item.field, label: item.label, unit: item.unit, before, value: item.value,
      source: card.sources[item.field] ?? "", sourceId: evidenceId(item), approvedAt: item.latest.time,
      ...(item.peer && { peer: item.peer }), supporting: item.supporting, total: item.peer?.projects ?? item.samples.length } }];
  });
}

export async function readLearning(draft: OfficeDraftStore, params: URLSearchParams, signal: AbortSignal, context: LearningContext = {}) {
  const stored = await draft.read();
  const tool = params.get("tool") as OfficeToolId | null;
  if (tool === null) return board(stored, await candidates(draft.file, stored, signal, context));
  if (!Object.hasOwn(toolCards, tool)) throw new EnergyError("请选择有效的工具。");
  const card = stored.state[toolCards[tool]];
  if (!card || card.status !== "choose" || params.get("operationId") !== card.id || params.get("cardRevision") !== String(card.revision)) throw stale();
  const items = await offers(draft.file, stored, tool, card, signal, context);
  return { recommendations: items.map(row => row.offer) };
}

// Run inside the normal card compare-and-swap. Never accept values, field paths
// or approval metadata from the browser. Only selected current tokens can apply.
export async function applyRecommendations(file: string, stored: StoredEnergy, tool: OfficeToolId, card: Card, body: Body, ctx: Context,
  context: LearningContext = {}) {
  const selected = body.recommendations;
  if (card.status !== "choose" || body.acceptRecommendations !== true || body.inputs !== undefined || body.useDefaults !== undefined ||
    !Array.isArray(selected) || !selected.length || selected.length > rules.length || new Set(selected).size !== selected.length ||
    selected.some(key => typeof key !== "string")) {
    throw new EnergyError("请勾选推荐参数并确认填入当前卡片。", 400, "ENERGY_LEARNING_CONSENT");
  }
  const available = await offers(file, stored, tool, card, ctx.signal, context);
  const chosen = available.filter(row => selected.includes(row.offer.token));
  if (chosen.length !== selected.length) throw stale();
  for (const { item, dst, offer } of chosen) {
    dst.target[dst.key] = tool === "solar-pv" || tool === "transformer-efficiency" ? item.value : Number(item.value);
    const origin = item.peer ? "跨项目 · " + item.peer.building + " · " + item.peer.region + " · " + item.peer.projects + " 个项目 · " : "";
    card.sources[item.field] = "学习推荐 · " + origin + offer.sourceId.slice(0, 12);
    (stored.parameterLearning ??= []).push({ ...eventFor(item, "apply", ctx.actor, ""), decisionId: item.latest!.id,
      operationId: card.id, before: offer.before });
  }
  card.revision++;
}
