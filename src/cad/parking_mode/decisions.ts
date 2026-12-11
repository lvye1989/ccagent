import { z } from "zod";
import { officialAuxiliaryEnabled } from "../../platform/serviceState.js";
import { callOpenRouterJev, type JevDecisionRequest } from "../../services/jev/openRouterJev.js";
import { interiorFilletCoverage, interiorFilletSummary, preferences, scenes, uses, vehicleKinds } from "./protocol.js";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const count = z.number().nonnegative().int().max(100_000);
const distance = z.number().nonnegative().max(1e10);
const angle = z.union([z.literal(0), z.literal(30), z.literal(45), z.literal(60), z.literal(90)]);
const counts = z.partialRecord(z.enum(vehicleKinds), count);
const missingKey = z.enum(["siteSlopePercent", "accessibleAnchor", "evAnchor", "ramp", "floor", "regionClass", "housingType", "directBuild"]);
const metrics = z.object({ total: count, newCount: count, retainedCount: count, byVehicle: counts,
  accessible: count, evInstalled: count, evReady: count, evFast: count,
  greenArea: distance, routeLength: distance, minAisleWidth: distance,
  circulation: z.object({ measuredStalls: count.min(1), averageAccessMeters: distance, maxAccessMeters: distance }).strict().optional(),
  topology: z.object({ stronglyConnectedComponents: count, loopRegions: count, loopLaneMeters: distance }).strict().optional(),
}).strict();

export const parkingDecisionPayload = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("strategy"), scene: z.enum(scenes), use: z.enum(uses), retrofit: z.boolean(),
    shape: z.enum(["rectangle", "convex", "concave"]), area: distance, usableDepth: distance,
    columns: count, fixed: count, exclusions: count, green: z.boolean(), perimeterGreenWidth: distance.optional(), entrances: count,
    oneWay: z.boolean(), desiredTotal: count.optional(), vehicles: counts,
    preference: z.enum(preferences), jurisdiction: z.enum(["national", "local"]),
    layouts: z.array(z.object({ id, angle, rows: z.union([z.literal(1), z.literal(2)]),
      oneWay: z.boolean() }).strict()).min(1).max(30), missing: z.array(missingKey).max(8),
  }).strict(),
  z.object({ stage: z.literal("recommend"), preference: z.enum(preferences),
    engineeringGaps: z.array(id).max(64).optional(),
    candidates: z.array(z.object({ id, layoutIds: z.array(id).min(1).max(20), metrics,
      layoutCounts: z.record(id, count).optional(),
      perimeterGreenBelt: z.object({ width: distance, netArea: distance, parts: count }).strict().optional(),
      interiorFillets: interiorFilletSummary.optional(),
      localRank: z.number().int().min(1).max(3).optional(), alignedRows: z.boolean().optional(),
    }).strict()).min(2).max(3),
  }).strict(),
]);

type DecisionInput = z.infer<typeof parkingDecisionPayload>;
const inputLabels: Record<z.infer<typeof missingKey>, string> = {
  siteSlopePercent: "场地坡度", accessibleAnchor: "无障碍目的地位置", evAnchor: "拟接入充电设备的区域",
  ramp: "坡道宽度、坡度、方向及转弯条件", floor: "地下楼层", regionClass: "上海地区类别",
  housingType: "北京住宅类型", directBuild: "北京住宅充电设施是否采用直接建设方案",
};

export async function decideParking(input: DecisionInput, signal?: AbortSignal, invoke = callOpenRouterJev) {
  const fallback = { source: "local" } as const;
  if (input.stage === "recommend" && input.preference === "internal-curbs" && input.candidates.every(c => c.interiorFillets)) {
    const ranked = input.candidates.slice().sort((a, b) => a.interiorFillets!.unresolved - b.interiorFillets!.unresolved
      || b.metrics.total - a.metrics.total);
    return { ...fallback, candidateId: ranked[0]!.id };
  }
  if (input.stage === "recommend" && input.preference === "capacity") {
    const highest = Math.max(...input.candidates.map(candidate => candidate.metrics.total));
    const pool = input.candidates.filter(candidate => candidate.metrics.total >= highest * .9);
    const coverage = (c: typeof pool[number]) => c.interiorFillets ? interiorFilletCoverage(c.interiorFillets) : 1;
    const mostRounded = Math.max(...pool.map(coverage));
    const eligible = pool.filter(c => coverage(c) === mostRounded);
    const capacity = Math.max(...eligible.map(c => c.metrics.total));
    const leaders = eligible.filter(candidate => candidate.metrics.total === capacity);
    if (leaders.length === 1) return { ...fallback, candidateId: leaders[0]!.id };
    if (eligible.length < input.candidates.length) return { ...fallback, candidateId: leaders[0]!.id };
  }
  const apiKey = process.env.OPENROUTER_API_KEY?.trim() || "";
  if (invoke === callOpenRouterJev && !apiKey && !officialAuxiliaryEnabled()) return fallback;
  if (input.stage === "strategy" && input.layouts.length === 1 && !input.missing.length) return fallback;

  const request: JevDecisionRequest = { state: input, questions: {} };
  if (input.stage === "strategy") {
    const criteria = Object.fromEntries(input.layouts.map(layout => [layout.id,
      `${layout.angle} 度，${layout.rows} 排，${layout.oneWay ? "单向" : "双向"}模板`]));
    request.questions.primary = { type: "choice", criteria, instructions: "选择该场地先试的停车模板。以已声明目标和场地几何为依据。" };
    if (input.layouts.length > 1) request.questions.secondary = {
      type: "choice", criteria, instructions: "选择与首选不同的备选模板，优先提供有意义的排位或通行差异。",
    };
    if (input.missing.length) request.questions.first_missing = {
      type: "choice", criteria: Object.fromEntries(input.missing.map(key => [key, inputLabels[key]])),
      instructions: "从已知未提供的字段中选择最影响本案选型的一项。",
    };
  } else {
    const circulation = input.preference === "circulation"
      ? "通行优先时，若各方案均统计了全部新增泊位，比较从入口经泊位临车道至出口的平均路径，距离相近时比较最长路径。routeLength 为车道中心线总长。"
      : "";
    const topology = input.candidates.some(candidate => candidate.metrics.topology)
      ? "拓扑统计用于说明方案取舍。loopRegions 表示能从入口驶入、经环路绕行并驶向出口的区域，loopLaneMeters 是这些区域中可参与环行的车道总长。"
      : "";
    request.questions.candidate = { type: "choice",
      criteria: Object.fromEntries(input.candidates.map(candidate => [candidate.id, "已经过本地校验的候选"])),
      instructions: `按用户优先级比较泊位数、各布置方式的实际泊位数、绿地面积和通行指标。${circulation}${topology}主要指标相当时优先考虑内部转角待复核处较少、排位对齐和本地排序靠前的候选。只选择候选编号。`
    };
  }

  try {
    const response = await invoke(request, { apiKey, timeoutMs: 4500, signal });
    const choose = (name: string, ids: string[]) => {
      const answer = response.answers[name];
      return answer?.type === "choice" && ids.includes(answer.choice) ? answer.choice : undefined;
    };
    if (input.stage === "recommend") {
      const candidateId = choose("candidate", input.candidates.map(candidate => candidate.id));
      return candidateId ? { source: "jev", candidateId } as const : fallback;
    }
    const ids = input.layouts.map(layout => layout.id);
    const primary = choose("primary", ids);
    const secondary = choose("secondary", ids.filter(key => key !== primary));
    const firstMissing = choose("first_missing", input.missing);
    return primary || secondary || firstMissing ? { source: "jev", primary, secondary, firstMissing } as const : fallback;
  } catch (error) {
    if (signal?.aborted) throw error;
    return fallback;
  }
}
