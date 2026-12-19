import { createHash } from "node:crypto";
import type { StoredEnergy } from "./office-draft-migration.js";
import type { Candidate } from "./office-parameter-learning.js";
import { feedbackProjectNameKey } from "./office-project-feedback.js";
import { effectiveOfficeReportBuilding, resolveOfficeBuildingType } from "./office-report-variants.js";
import { projectLearningRegion } from "./rainfall-locality.js";

type PeerDraft = { file: string; stored: StoredEnergy; buildingType?: string };
export type LearningPeers = (signal: AbortSignal) => AsyncIterable<PeerDraft>;
export type LearningContext = { taskId?: string; buildingType?: string; peers?: LearningPeers };
export type PeerEvidence = {
  building: string; region: string; projects: number; minimum: string; maximum: string; basis: string;
};
export type PeerStatus = { building?: string; region?: string; message: string };
const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const identityFields = new Set(["projectName", "projectAddress", "facilityUse"]);

export function identity(stored: StoredEnergy, declared?: string) {
  const { values, conflicts } = stored.state;
  if (conflicts.some(row => row.resolved === undefined && identityFields.has(row.field))) {
    return { message: "项目名称、项目地址或项目功能有未解决的冲突，请先核对调研报告。" };
  }
  const signed = stored.databaseBaselines?.at(-1)?.projectData?.fields;
  if (signed?.some(row => row.kind === "demo" && identityFields.has(row.id) && values[row.id] === row.value)) {
    return { message: "示例项目身份不能用于跨项目学习。" };
  }
  // Legacy tasks have no declared type. Use the same inference as the report
  // editor, without treating the default office navigation tab as evidence.
  const building = effectiveOfficeReportBuilding(undefined, declared, values.facilityUse);
  const usage = resolveOfficeBuildingType(undefined, values.facilityUse);
  if (building && usage && usage.id !== building.id) {
    return { message: "任务建筑类型与调研报告的「项目功能」不一致，请先核对。" };
  }
  const name = values.projectName?.normalize("NFKC").trim();
  const key = name && !/^(?:项目名称|本项目|待核|待定|未知|未填|暂无|不详|任务\s*\d*)$/u.test(name)
    ? feedbackProjectNameKey(name) : undefined;
  const region = projectLearningRegion(values.projectAddress);
  if (!building || !key || !region) {
    const missing = [!key && "项目名称", !region && "项目地址（含市、自治州、地区或盟）",
      !building && "项目功能（用于识别建筑类型）"].filter(Boolean);
    return { message: "请在调研报告中补充并保存" + missing.join("、") + "。" };
  }
  return { key, building, ...region };
}

type Observation = { candidate: Candidate; project: string };
const decimal = new Intl.NumberFormat("en-US", { useGrouping: false, maximumSignificantDigits: 15 });
function median(sorted: number[]) {
  const i = Math.floor(sorted.length / 2);
  return decimal.format(sorted.length % 2 ? sorted[i]! : (sorted[i - 1]! + sorted[i]!) / 2);
}

// Each other project contributes at most one latest, locally approved observation
// per measure and parameter. Neither a shared estimate nor its acceptance is a sample.
export async function peerCandidates(stored: StoredEnergy, context: LearningContext, signal: AbortSignal,
  local: (draft: PeerDraft) => Promise<Candidate[]>, allowed: (item: Candidate) => boolean):
  Promise<{ items: Candidate[]; status: PeerStatus }> {
  const unavailable = (message: string) => ({ items: [], status: { message } });
  const target = identity(stored, context.buildingType);
  if (!("key" in target)) return unavailable(target.message);
  if (!context.peers) return unavailable("当前任务未接入项目目录。");
  const region = target.province + target.city;
  const building = target.building.label;
  const provinces = new Set<string>();
  const groups = new Map<string, Map<string, Observation>>();
  try {
    for await (const peer of context.peers(signal)) {
      signal.throwIfAborted();
      const source = identity(peer.stored, peer.buildingType);
      if (!("key" in source) || source.key === target.key || source.building.id !== target.building.id || source.city !== target.city) continue;
      if (source.province) provinces.add(source.province);
      if (target.province && source.province && target.province !== source.province) continue;
      for (const candidate of await local(peer)) {
        if (candidate.peer || !allowed(candidate)) continue;
        const groupKey = JSON.stringify([candidate.tool, candidate.field, candidate.unit]);
        const group = groups.get(groupKey) ?? new Map<string, Observation>();
        const prior = group.get(source.key)?.candidate;
        // A more recent correction pending review must not fall back to an older approved copy.
        const order = (row: Candidate) => [row.samples[0]!.time, row.latest?.time ?? "", row.id].join("|");
        if (!prior || order(prior) < order(candidate)) group.set(source.key, { project: source.key, candidate });
        groups.set(groupKey, group);
      }
    }
  } catch {
    signal.throwIfAborted();
    // Do not calculate a new median from a partially readable catalog.
    return unavailable("同类项目记录未能完整读取，已暂停跨项目推荐。请刷新后重试。");
  }
  signal.throwIfAborted();
  if (!target.province && provinces.size > 1) return unavailable("存在同名城市，请在项目地址中补充省份。");
  const items: Candidate[] = [];
  for (const [groupKey, group] of groups) {
    const observations = [...group.values()].filter(({ candidate }) => candidate.latest?.action === "approve" && !candidate.latest.peer);
    if (!observations.length) continue;
    const { tool, field, unit, label } = observations[0]!.candidate;
    const numbers = observations.map(({ candidate }) => Number(candidate.value)).sort((a, b) => a - b);
    const value = median(numbers);
    const sources = observations.map(({ project, candidate }) =>
      digest(project, candidate.id, candidate.latest!.id, candidate.value)).sort();
    // Only the aggregate and an opaque evidence fingerprint leave this module.
    const basis = digest("peer-median-v1", target.key, target.building.id, region, groupKey, sources);
    const id = digest("review-peer-v1", context.taskId ?? "default", basis, value);
    const latest = stored.parameterLearning?.filter(row => row.candidateId === id && row.action !== "apply").at(-1);
    const peer = { building, region, projects: numbers.length, minimum: decimal.format(numbers[0]!),
      maximum: decimal.format(numbers.at(-1)!), basis };
    items.push({ id, tool, field, label, unit, value, samples: [], peer, latest,
      supporting: numbers.filter(n => n === Number(value)).length });
  }
  const status = { building, region, message: items.length
    ? "仅汇总当前账号和工作区内其他项目已审核的本地参数。每个项目每项参数只计一次。"
    : "暂无可补充的同类项目参数。请先在相同建筑类型和地区的其他项目中审核本地参数。" };
  return { items, status };
}
