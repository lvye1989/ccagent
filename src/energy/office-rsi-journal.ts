import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import type { OfficeToolRoute } from "./office-tool-routing.js";
import type { StudyIntent } from "./office-study-intent.js";

// Offline checklist fixtures must exercise real rejection logic without emitting business telemetry.
const evaluation = new AsyncLocalStorage<boolean>();
export const runOffline = <T>(run: () => T) => evaluation.run(true, run);
export const isOfflineEvaluation = () => evaluation.getStore() === true;

export const sampleKinds = ["extraction", "routing", "decision", "report", "correction", "measurement", "settlement", "financial"] as const;
export type SampleKind = typeof sampleKinds[number];
export type RsiEvent = {
  kind: SampleKind;
  runId: string;
  relatedRunId?: string;
  at: string;
  version: string;
  input: object;
  decision: object | null;
  confidence: number | null;
  correction: object | null;
  outcome: object | null;
  origin?: "actual" | "legacy_verified" | "legacy_signed";
  evidence: "financial" | "unverified" | "system" | "confirmed" | "reviewed" | "engineering" | "customer" | "measured";
};
export type RsiJournal = { recent: RsiEvent[]; blocks: string[] };
export const rsiDigest = (...values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const invalid = () => new EnergyError("RSI 样本归档校验失败，请核对任务备份。", 409, "ENERGY_RSI_ARCHIVE");
const blockSize = 64;

async function directory(task: string, create: boolean) {
  const dir = path.join(task, "rsi-v1");
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw invalid();
  return dir;
}

async function load(file: string) {
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.isSymbolicLink()) throw invalid();
  return JSON.parse(await readFile(file, "utf8"));
}

async function index(task: string): Promise<RsiJournal> {
  try {
    const data = await load(path.join(await directory(task, false), "events.json"));
    if (data.schemaVersion !== 1 || data.checksum !== rsiDigest(data.journal)) throw invalid();
    return data.journal;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { recent: [], blocks: [] };
    throw invalid();
  }
}

// Block hashes become visible only when the caller atomically commits the index or task draft.
export async function appendRsi(task: string, journal: RsiJournal, events: RsiEvent[]) {
  journal.recent.push(...events);
  while (journal.recent.length >= blockSize) {
    const rows = journal.recent.splice(0, blockSize);
    const hash = rsiDigest(rows);
    await writeJsonAtomically(path.join(await directory(task, true), hash + ".json"), rows);
    journal.blocks.push(hash);
  }
}

export async function* readRsi(task: string, signal: AbortSignal, cards?: RsiJournal) {
  try {
    for (const journal of [await index(task), cards]) {
      if (!journal) continue;
      if (!Array.isArray(journal.recent) || !Array.isArray(journal.blocks) || journal.recent.length >= blockSize) throw invalid();
      for (const hash of journal.blocks) {
        signal.throwIfAborted();
        if (!/^[a-f0-9]{64}$/u.test(hash)) throw invalid();
        const rows = await load(path.join(await directory(task, false), hash + ".json"));
        if (!Array.isArray(rows) || rows.length !== blockSize || rsiDigest(rows) !== hash) throw invalid();
        yield* rows as RsiEvent[];
      }
      yield* journal.recent;
    }
  } catch {
    signal.throwIfAborted();
    throw invalid();
  }
}

// A single request can preflight several formats concurrently. Never share their events across tasks.
const requests = new AsyncLocalStorage<{ runId: string; events: RsiEvent[] }>();
export async function captureRsi<T>(task: string, run: () => Promise<T>): Promise<T> {
  const state = { runId: randomUUID(), events: [] as RsiEvent[] };
  try { return await requests.run(state, run); }
  finally {
    if (state.events.length) {
      try {
        const file = path.join(await directory(task, true), "events.json");
        await withFileTransaction(file, async () => {
          const journal = await index(task);
          await appendRsi(task, journal, state.events);
          await writeJsonAtomically(file, { schemaVersion: 1, journal, checksum: rsiDigest(journal) });
        });
      } catch {
        // Preserve both the original checklist rejection and already committed business operations.
        console.warn("RSI 路由或预检记录写入失败，请检查任务归档。");
      }
    }
  }
}

export function recordRoute(channel: "chat" | "agent" | "study", message: unknown,
  route: OfficeToolRoute | StudyIntent | { kind: "formal"; objective: string }, selectedTool?: string) {
  const request = requests.getStore();
  if (!request || typeof message !== "string") return;
  const decision = route.kind === "open" ? { kind: route.kind, tool: route.tool, fields: Object.keys(route.parameters) }
    : "objective" in route ? { kind: route.kind, objective: route.objective }
    : route.kind === "multiple" ? { kind: route.kind, tools: route.tools } : { kind: route.kind };
  const runId = randomUUID();
  request.events.push({ kind: "routing", runId, at: new Date().toISOString(), version: "routing-v1",
    input: { channel, fingerprint: rsiDigest(message) }, decision, confidence: null, correction: null,
    outcome: selectedTool ? { selectedTool } : null, evidence: selectedTool ? "confirmed" : "unverified" });
  return runId;
}

export type Preflight = { phase: string; quality: string; format?: string; blocked: boolean; issues: string[] };
export function reportEvent(runId: string, at: string, event: Preflight): RsiEvent {
  const { phase, quality, format, blocked, issues } = event;
  return { kind: "report", runId, at, version: "checklist-v1", input: { phase, quality, format: format ?? "word" },
    decision: { blocked, issues }, confidence: null, correction: null, outcome: { blocked }, evidence: "system" };
}
export function recordPreflight(event: Preflight) {
  const request = requests.getStore();
  if (request) request.events.push(reportEvent(request.runId + "/" + request.events.length, new Date().toISOString(), event));
}
export function capturedRequestId() { return requests.getStore()?.runId; }
