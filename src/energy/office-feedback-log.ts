import { createHash } from "node:crypto";
import { lstat, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import type { OfficeToolId } from "./office-chat-intent.js";
import { fieldById, surveyWritableFields, type Body } from "./office-workbench-input.js";
import { monitoringCostDefinitions } from "./monitoring-platform-formulas.js";
import { toolCards } from "./office-tool-runtime.js";
import { appendRsi, rsiDigest } from "./office-rsi-journal.js";

export const feedbackTools = {
  "water-saving": "节水改造比选", rainwater: "雨水回用测算", "lighting-optimization": "照明系统优化",
  "monitoring-platform": "能源监测平台系统", "solar-pv": "分布式光伏测算", "transformer-efficiency": "变压器能效提升测算",
} satisfies Record<OfficeToolId, string>;

type Entry = { field: string; label: string; unit: string; before: string; after: string; source: string; newSource: string;
  recommendationSourceId?: string; reviewId?: string; auditRunId?: string };
export type FeedbackEvent = Entry & {
  id: string; time: string; revision: number; actor: string; reason: string;
  kind: "survey" | "tool"; change: "新增" | "修正" | "清除"; tool?: OfficeToolId; operationId?: string;
};
export type FeedbackJournal = { recent: FeedbackEvent[]; blocks: string[] };
type Card = { id: string; inputs: object; sources: Record<string, string> };
type PendingCard = { id: string; original: [string, Parameter][]; sources: Record<string, string>; submitted: string[];
  applied?: Record<string, { value: string; source: string; sourceId: string; reviewId: string }> };
export type PendingFeedback = Partial<Record<OfficeToolId, PendingCard>>;

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const feedbackActor = (actor?: string) => actor ? "账号 " + digest(actor).slice(0, 8) : "本机用户";
const blockSize = 256;
const archiveError = () => new EnergyError("回流日志归档异常，请核对任务备份。", 409, "ENERGY_FEEDBACK_ARCHIVE");

async function archiveFolder(file: string, create: boolean) {
  const folder = path.join(path.dirname(file), "feedback-log");
  if (create) await mkdir(folder, { recursive: true, mode: 0o700 });
  const info = await lstat(folder);
  if (!info.isDirectory() || info.isSymbolicLink()) throw archiveError();
  return folder;
}

// The task draft is the commit point. Old blocks become visible only when its
// atomic write publishes their hashes. A stale or interrupted save adds no events.
async function append(file: string, stored: StoredEnergy, actor: string | undefined, reason: string,
  changes: Entry[], tool?: OfficeToolId, operationId?: string) {
  if (!changes.length) return;
  const journal = stored.feedbackLog ??= { recent: [], blocks: [] };
  const revision = stored.state.revision + 1;
  const time = new Date().toISOString();
  const who = feedbackActor(actor);
  const seen = new Set(journal.recent.filter(row => row.revision === revision).map(row => row.id));
  for (const entry of changes) {
    const id = digest(JSON.stringify([path.basename(path.dirname(file)), revision, tool, operationId, entry.field]));
    if (seen.has(id)) continue;
    seen.add(id);
    journal.recent.push({ ...entry, id, time, revision, actor: who, reason, tool, operationId,
      kind: tool ? "tool" : "survey", change: !entry.before ? "新增" : !entry.after ? "清除" : "修正" });
  }
  if (journal.recent.length >= blockSize) {
    const folder = await archiveFolder(file, true);
    while (journal.recent.length >= blockSize) {
      const rows = journal.recent.splice(0, blockSize);
      const hash = digest(JSON.stringify(rows));
      await writeJsonAtomically(path.join(folder, hash + ".json"), rows);
      journal.blocks.push(hash);
    }
  }
}

const comparable = (value: unknown) => value == null ? "" : String(value).trim();
function same(a: string, b: string) {
  const decimal = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/u;
  return a === b || decimal.test(a) && decimal.test(b) && a.length <= 15 && b.length <= 15 && Number(a) === Number(b);
}

export function surveyBefore(stored: StoredEnergy) {
  return { values: { ...stored.state.values }, sources: { ...stored.provenance } };
}

export async function recordSurveyFeedback(file: string, stored: StoredEnergy, prior: ReturnType<typeof surveyBefore>,
  reason: string, actor?: string) {
  const changes: Entry[] = [];
  for (const [field, definition] of surveyWritableFields) {
    const before = comparable(prior.values[field]), after = comparable(stored.state.values[field]);
    if (same(before, after)) continue;
    const selection = stored.surveyFieldSelections?.[field];
    const auditRunId = selection?.evidence?.sourceKind === "audit" && selection.value === after &&
      stored.provenance[field] === selection.source ? selection.sourceId : undefined;
    changes.push({ field, label: definition.label, unit: definition.unit ?? "", before, after, auditRunId,
      source: prior.sources[field] ?? "", newSource: stored.provenance[field] ?? "" });
  }
  await append(file, stored, actor, reason, changes);
}

const labels: Record<string, string> = {
  mode: "测算方式", city: "项目市县", equipmentName: "设备名称或型号", baselineM3: "基准年用水量|m³",
  targetRatePct: "目标节水率|%", unitCost: "单价|元", maxUnits: "数量上限", unitAnnualM3: "单套年回用量|m³",
  connectedRoofM2: "接入屋面面积|m²", roofProjectedM2: "屋面投影面积|m²", runoffCoefficient: "径流系数",
  firstFlushM3: "初期弃流量|m³", tankM3: "水箱容积|m³", dailyDemandM3: "日用水需求|m³",
  pumpM3PerDay: "日供水上限|m³", dailyRainCsv: "逐日降雨数据", waterPrice: "水价|元/m³",
  annualFixedOperatingCost: "年固定运维费|元", annualOperatingCostPerUnit: "单套年运维费|元",
  analysisYears: "测算年限|年", discountRatePct: "折现率|%", netEnergySavingKwhPerM3: "净节能|kWh/m³",
  netCarbonReductionKgCo2ePerM3: "净减碳|kgCO₂e/m³", sourceIds: "来源编号", baselineKwh: "基准用电量|kWh",
  electricityPrice: "电价|元/kWh", installationUnitCost: "安装及配套费|元/盏", fallbackHours: "备用运行时间|h",
  targetKwh: "目标节电量|kWh", name: "名称", count: "原有数量", quantity: "数量", beforeW: "原功率|W",
  afterW: "新功率|W", annualHours: "年运行时间|h", target: "目标点位", installed: "已装点位", total: "投资总额|元",
  electric: "电表", water: "水表", heat: "热表", meterScope: "计量范围", fixedCost: "固定费用|元",
  contingencyRatePct: "预备费率|%", toiletEnabled: "启用便器", faucetEnabled: "启用水嘴", leakEnabled: "启用检漏",
  beforeL: "原用水量|L", afterL: "新用水量|L", usesPerDay: "日使用次数", daysPerYear: "年使用天数|天",
  beforeLpm: "原流量|L/min", afterLpm: "新流量|L/min", minutesPerDay: "日使用时长|min", reductionLpm: "减少流量|L/min",
  hoursPerDay: "日运行时长|h", repairCost: "修复费|元", pipeLengthM: "管长|m", pipeUnitCost: "管道单价|元/m",
  method: "改造方式", stockLimit: "存量上限", exclusiveGroup: "互斥组", stockGroup: "存量组", detectionAreaId: "检测区域",
};

type Parameter = { value: string; group: string };
// Keep stable row IDs in the path so sorting a list does not create corrections.
function parameters(inputs: object, includeEmpty = false) {
  const values = new Map<string, Parameter>();
  function visit(node: unknown, key: string, group: string) {
    if (key.split(".").length > 10) return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => {
        const id = String(item?.id ?? index).replaceAll("%", "%25").replaceAll(".", "%2E");
        visit(item, key + "." + id, [group, item?.name || item?.id].filter(Boolean).join(" / "));
      });
    } else if (node && typeof node === "object") {
      for (const [part, item] of Object.entries(node)) {
        if (part !== "id") visit(item, key ? key + "." + part : part, group);
      }
    } else {
      const value = comparable(node);
      if (value || includeEmpty) values.set(key, { value: key === "dailyRainCsv" ? "数据摘要 " + digest(value).slice(0, 12) : value, group });
    }
  }
  visit(inputs, "", "");
  return values;
}

function sourceFor(card: Pick<Card, "sources">, field: string) {
  const candidate = field.replace(/^groups\.[^.]+\.candidates\./u, "candidates.");
  for (let key of [candidate, field]) {
    while (key) {
      if (Object.hasOwn(card.sources, key)) return card.sources[key]!;
      key = key.includes(".") ? key.slice(0, key.lastIndexOf(".")) : "";
    }
  }
  return "";
}

function parameterDefinition(field: string) {
  const meter = /^meterRows\.(meter\d+)\.(target|installed)$/u.exec(field);
  if (meter) return fieldById.get(meter[1] + (meter[2] === "target" ? "Target" : "Installed"));
  const item = /^investment\.items\.([^.]+)\.(quantity|unitCost)$/u.exec(field);
  if (item) {
    const row = monitoringCostDefinitions.find(([id]) => id === item[1]);
    if (row) return fieldById.get(row[item[2] === "quantity" ? 0 : 1]);
  }
  const aliases: Record<string, string> = {
    "existingMeters.electric": "electricMeterCount", "existingMeters.water": "waterMeterCount",
    "existingMeters.heat": "heatMeterCount", "connectedMeters.electric": "monitorElectricMeters",
    "connectedMeters.water": "monitorWaterMeters", "investment.total": "monitorInvestment",
  };
  return fieldById.get(aliases[field] ?? field);
}

function cardChanges(original: PendingCard, final: Card) {
  const prior = new Map(original.original), current = parameters(final.inputs);
  const changes: Entry[] = [];
  for (const field of original.submitted) {
    const old = prior.get(field), next = current.get(field);
    const before = old?.value ?? "", after = next?.value ?? "";
    if (same(before, after)) continue;
    const definition = parameterDefinition(field);
    const leaf = field.split(".").at(-1)!;
    const [name, unit] = (labels[leaf] ?? leaf).split("|");
    const label = definition?.label ?? [next?.group || old?.group, name].filter(Boolean).join(" · ");
    const applied = original.applied?.[field];
    const adopted = applied && same(after, applied.value) ? applied : undefined;
    const source = adopted?.source ?? sourceFor(final, field);
    changes.push({ field, label, unit: definition?.unit ?? unit ?? "", before, after,
      ...(adopted && { recommendationSourceId: adopted.sourceId, reviewId: adopted.reviewId }),
      source: before ? sourceFor(original, field) || "卡片预填" : "", newSource: after ? source || "本次确认" : "" });
  }
  return changes;
}

export async function recordCardFeedback(file: string, stored: StoredEnergy, latest: StoredEnergy,
  tool: OfficeToolId, body: Body, actor?: string) {
  const key = toolCards[tool], previous = latest.state[key], card = stored.state[key];
  if (!card) return;
  const initial = stored.pendingFeedback?.[tool];
  const adopting = body.op === "apply-recommendations";
  if ((card.status === "review" || adopting) && previous?.id === card.id) {
    const original: PendingCard = initial?.id === card.id ? initial : {
      id: previous.id, original: [...parameters(previous.inputs)], sources: previous.sources, submitted: [],
    };
    if (adopting) {
      const events = stored.parameterLearning?.slice(latest.parameterLearning?.length ?? 0) ?? [];
      for (const event of events) {
        if (event.action !== "apply" || event.operationId !== card.id || !event.decisionId) continue;
        (original.applied ??= {})[event.field] = { value: event.value, source: card.sources[event.field]!,
          sourceId: event.sourceId, reviewId: event.decisionId };
      }
      (stored.pendingFeedback ??= {})[tool] = original;
      return;
    }
    // Switching modes hides fields. Only an explicitly submitted blank is a removal.
    const supplied = body.inputs && typeof body.inputs === "object" ? parameters(body.inputs, true) : undefined;
    const keys = new Set([...original.original.map(([field]) => field), ...parameters(card.inputs).keys()]);
    const submitted = [...keys].filter(field => supplied?.has(field) || !supplied && original.applied?.[field]);
    (stored.pendingFeedback ??= {})[tool] = { ...original, submitted };
  } else if (card.status === "done" && previous?.status === "review" && previous.id === card.id) {
    const original = initial?.id === card.id ? initial : undefined;
    const changes = original ? cardChanges(original, card) : [];
    await append(file, stored, actor, "确认测算", changes, tool, card.id);
    const values = (entries: Iterable<[string, Parameter]>) =>
      Object.fromEntries(Array.from(entries, ([key, item]) => [key, item.value]));
    const confirmed = values(parameters(card.inputs));
    const revision = stored.state.revision + 1;
    const summary = Object.fromEntries(Object.entries(card.result ?? {}).filter(([, value]) => typeof value === "number"));
    await appendRsi(path.dirname(file), stored.rsiCards ??= { recent: [], blocks: [] }, [{
      kind: "measurement", runId: card.id, relatedRunId: stored.measurementBases?.[tool]?.routeRunId,
      at: new Date().toISOString(), version: "card-v1",
      input: { tool, revision, prefill: original ? values(original.original) : null },
      decision: { confirmed }, confidence: null, correction: original ? { fields: changes.map(row => row.field),
        recommended: Object.keys(original.applied ?? {}) } : null,
      outcome: { summary, resultFingerprint: rsiDigest(card.result) }, evidence: "confirmed",
    }]);
  }
  if (stored.pendingFeedback && card.status !== "review" && body.op !== "edit") {
    delete stored.pendingFeedback[tool];
  }
}

export function feedbackDate(time: string) {
  return new Date(Date.parse(time) + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ");
}

export async function* newestFirst(file: string, journal: FeedbackJournal, signal: AbortSignal) {
  yield* [...journal.recent].reverse();
  if (!journal.blocks.length) return;
  try {
    const folder = await archiveFolder(file, false);
    for (const hash of [...journal.blocks].reverse()) {
      signal.throwIfAborted();
      if (!/^[0-9a-f]{64}$/u.test(hash)) throw archiveError();
      const target = path.join(folder, hash + ".json");
      const info = await lstat(target);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw archiveError();
      const rows = JSON.parse(await readFile(target, { encoding: "utf8", signal }));
      if (!Array.isArray(rows) || rows.length !== blockSize || digest(JSON.stringify(rows)) !== hash) throw archiveError();
      yield* rows.reverse() as FeedbackEvent[];
    }
  } catch {
    signal.throwIfAborted();
    throw archiveError();
  }
}

export async function queryFeedback(file: string, journal: FeedbackJournal | undefined, params: URLSearchParams, signal: AbortSignal) {
  const get = (name: string) => params.get(name)?.trim() ?? "";
  const from = get("from"), to = get("to"), kind = get("kind"), change = get("change"), tool = get("tool");
  const q = get("q").normalize("NFKC").toLowerCase(), format = get("format");
  const offset = Number(get("offset")), limit = Number(get("limit") || 30);
  const validDay = (date: string) => !date || /^\d{4}-\d{2}-\d{2}$/u.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
  if (!validDay(from) || !validDay(to) || from && to && from > to || q.length > 150 ||
      !["", "survey", "tool"].includes(kind) || !["", "新增", "修正", "清除"].includes(change) ||
      tool && !Object.hasOwn(feedbackTools, tool) || !["", "xlsx", "json", "csv", "print"].includes(format) ||
      !Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new EnergyError("请检查回流日志的日期、查询条件或导出格式。", 400, "ENERGY_FEEDBACK_QUERY");
  }
  const items: FeedbackEvent[] = [];
  const counts = { survey: 0, tool: 0, corrections: 0, total: 0 };
  const seen = new Set<string>();
  let snapshot = "";
  if (journal) for await (const row of newestFirst(file, journal, signal)) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    snapshot ||= row.id;
    if (kind && row.kind !== kind || change && row.change !== change || tool && row.tool !== tool) continue;
    const day = feedbackDate(row.time).slice(0, 10);
    if (from && day < from || to && day > to) continue;
    if (q && ![row.label, row.field, row.before, row.after, row.source, row.newSource, row.id, row.actor, row.reason,
      row.tool && feedbackTools[row.tool], row.operationId, row.reviewId].some(text => text?.normalize("NFKC").toLowerCase().includes(q))) continue;
    counts[row.kind]++;
    if (row.change === "修正") counts.corrections++;
    if (format || counts.total >= offset && items.length < limit) items.push(row);
    counts.total++;
    if (format && items.length > 50000) throw new EnergyError("导出超过 5 万条，请缩短日期范围分批导出。", 413);
  }
  if (params.has("snapshot") && get("snapshot") !== snapshot) {
    throw new EnergyError("任务有新的回流记录，请刷新日志后再操作。", 409, "ENERGY_FEEDBACK_CHANGED");
  }
  return { items, counts, snapshot, tools: feedbackTools, offset, limit };
}
