import { channel } from "node:diagnostics_channel";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { debugLog, logWarn } from "../utils/log.js";

export interface ToolExecutionObservation {
  tool: string;
  caller: string;
  taskId?: string;
  durationMs: number;
  timeoutMs: number;
  success: boolean;
  code?: string;
  attempts: number;
  idempotencyHit: boolean;
  cancelledByCaller?: boolean;
  /** A caller, authorization or revision rejection with its original structured code. */
  rejected?: boolean;
  /** Absent when no output was checked, including preflight failures. */
  outputValid?: boolean;
  /** Schema paths only. An empty list denotes a result-wide validation failure. */
  outputIssueFields?: readonly string[];
  /** Absolute directory chosen by the runtime for the current account. */
  archiveDirectory?: string;
  /** Compatibility for callers that only have a receipt directory. */
  issueDirectory?: string;
}

type Sample = Pick<ToolExecutionObservation, "durationMs" | "timeoutMs" | "success" | "attempts" |
  "idempotencyHit" | "code" | "cancelledByCaller" | "rejected" | "outputValid"> & { timestamp: string };
type Alert = "low_success_rate" | "slow_p95";

export interface ToolExecutionMetrics {
  tool: string;
  from: string | null;
  through: string | null;
  calls: number;
  succeeded: number;
  failed: number;
  executed: number;
  idempotencyHits: number;
  replayRate: number | null;
  rejectedInputs: number;
  rejectedRequests: number;
  outputValidationSamples: number;
  outputValidationPassed: number;
  outputValidationPassRate: number | null;
  outputRejections: number;
  callerCancellations: number;
  retries: number;
  retryRate: number | null;
  reliabilitySamples: number;
  successRate: number | null;
  latencySamples: number;
  p50Ms: number | null;
  p95Ms: number | null;
  latencyBudgetSamples: number;
  p95BudgetRatio: number | null;
  alerts: Alert[];
}

const windowSize = 256;
const minimumSuccessRate = 0.99;
const maximumP95BudgetRatio = 2;
const windowByTool = new Map<string, { tool: string; directory?: string; samples: Sample[]; alerts: Alert[] }>();
const executionEvents = channel("ccagent.tool.execution");
const alertEvents = channel("ccagent.tool.execution.alert");

function percentile(sorted: number[], fraction: number): number | null {
  return sorted[Math.ceil(fraction * sorted.length) - 1] ?? null;
}

function sampleWindow(samples: readonly Sample[]) {
  let first = Infinity, last = -Infinity;
  for (const { timestamp } of samples) {
    const time = Date.parse(timestamp);
    first = Math.min(first, time);
    last = Math.max(last, time);
  }
  return { from: Number.isFinite(first) ? new Date(first).toISOString() : null,
    through: Number.isFinite(last) ? new Date(last).toISOString() : null };
}

function summarize(tool: string, samples: Sample[]): ToolExecutionMetrics {
  const freshCalls = samples.filter(sample => !sample.idempotencyHit);
  const executed = freshCalls.filter(sample => sample.attempts > 0);
  const rejectedInputs = freshCalls.filter(sample => !sample.success && sample.code === "INVALID_INPUT").length;
  const rejectedRequests = freshCalls.filter(sample => sample.rejected).length;
  const callerCancellations = freshCalls.filter(sample => sample.cancelledByCaller).length;
  const reliabilityCalls = freshCalls.filter(sample => !sample.cancelledByCaller && !sample.rejected &&
    (sample.success || sample.code !== "INVALID_INPUT"));
  const outputValidationPassed = reliabilityCalls.filter(sample => sample.outputValid === true).length;
  const outputRejections = reliabilityCalls.filter(sample => sample.outputValid === false).length;
  const outputValidationSamples = outputValidationPassed + outputRejections;
  const measuredExecutions = reliabilityCalls.filter(sample => sample.attempts > 0);
  const durations = measuredExecutions.map(sample => sample.durationMs).sort((left, right) => left - right);
  const budgetRatios = measuredExecutions.filter(sample => sample.timeoutMs > 0)
    .map(sample => sample.durationMs / sample.timeoutMs).sort((left, right) => left - right);
  const succeeded = reliabilityCalls.filter(sample => sample.success).length;
  const idempotencyHits = samples.length - freshCalls.length;
  const successRate = reliabilityCalls.length ? succeeded / reliabilityCalls.length : null;
  const p95BudgetRatio = percentile(budgetRatios, 0.95);
  const alerts: Alert[] = [];
  if (successRate !== null && successRate < minimumSuccessRate) alerts.push("low_success_rate");
  if (p95BudgetRatio !== null && p95BudgetRatio > maximumP95BudgetRatio) alerts.push("slow_p95");
  return {
    tool, ...sampleWindow(samples), calls: samples.length, succeeded, failed: reliabilityCalls.length - succeeded, executed: executed.length,
    idempotencyHits, replayRate: samples.length ? idempotencyHits / samples.length : null,
    rejectedInputs, rejectedRequests, outputRejections, callerCancellations,
    outputValidationSamples, outputValidationPassed,
    outputValidationPassRate: outputValidationSamples ? outputValidationPassed / outputValidationSamples : null,
    retries: executed.reduce((total, sample) => total + sample.attempts - 1, 0),
    retryRate: executed.length ? executed.filter(sample => sample.attempts > 1).length / executed.length : null,
    reliabilitySamples: reliabilityCalls.length, successRate, latencySamples: durations.length,
    p50Ms: percentile(durations, 0.50), p95Ms: percentile(durations, 0.95), latencyBudgetSamples: budgetRatios.length, p95BudgetRatio, alerts,
  };
}

export function getToolExecutionMetrics(directory?: string): ToolExecutionMetrics[] {
  return [...windowByTool.values()].filter(window => directory === undefined || window.directory === directory)
    .map(({ tool, samples }) => summarize(tool, samples));
}

const toolLabel = /^[A-Za-z][a-z\d_.-]{0,79}$/iu;
const taskIdentifier = /^[a-z\d][a-z\d_-]{0,127}$/iu;
const outputPath = /^[A-Za-z_$][\w$]*(?:\[\]|\.[A-Za-z_$][\w$]*)*$/u;
const archiveLimit = 64;
const fieldLimit = 8;
const historyLimit = windowSize * 16;
const historyFileName = "tool-timing-window.json";
const archivedSampleSchema = z.object({
  timestamp: z.iso.datetime(),
  tool: z.string().regex(toolLabel),
  durationMs: z.number().nonnegative(),
  timeoutMs: z.number().nonnegative(),
  success: z.boolean(),
  attempts: z.number().int().nonnegative(),
  idempotencyHit: z.boolean(),
  cancelledByCaller: z.boolean().optional(),
  rejected: z.boolean().optional(),
  outputValid: z.boolean().optional(),
  code: z.string().regex(toolLabel).optional(),
});
type ArchivedSample = z.infer<typeof archivedSampleSchema>;

async function readArchivedSamples(file: string): Promise<ArchivedSample[]> {
  const json = await readFile(file, "utf8").catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "[]";
    throw error;
  });
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) throw new SyntaxError("Invalid tool timing archive");
  return parsed.slice(-historyLimit).flatMap(row => {
    const checked = archivedSampleSchema.safeParse(row);
    if (!checked.success) return [];
    const sample = checked.data;
    // Earlier windows recorded explicit validation errors but no positive validation evidence.
    if (sample.outputValid === undefined && !sample.success && isOutputFailure(sample.code)) sample.outputValid = false;
    return [sample];
  });
}

function latestArchivedSamples(samples: ArchivedSample[]) {
  const counts = new Map<string, number>();
  return samples.sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp)).reverse().filter(sample => {
    const count = counts.get(sample.tool) ?? 0;
    counts.set(sample.tool, count + 1);
    return count < windowSize;
  }).slice(0, historyLimit).reverse();
}

/** The account window excludes caller, task, payload and result data. */
export async function getArchivedToolExecutionMetrics(directory: string) {
  const scope = "account-rolling" as const;
  const limits = { perTool: windowSize, total: historyLimit };
  try {
    if (!path.isAbsolute(directory)) throw new Error("Tool timing directory must be absolute");
    await flushToolExecutionArchive();
    const file = path.join(directory, historyFileName);
    if (failedWrites.has(file)) throw new Error("Last tool timing write failed");
    const rows = latestArchivedSamples(await readArchivedSamples(file));
    const byTool = new Map<string, Sample[]>();
    for (const row of rows) {
      const group = byTool.get(row.tool) ?? [];
      group.push(row);
      byTool.set(row.tool, group);
    }
    return { scope, available: true, limits, sampleCount: rows.length, ...sampleWindow(rows), summary: summarize("all", rows),
      items: [...byTool].map(([name, samples]) => summarize(name, samples)) };
  } catch {
    debugLog("tool-execution", "timing-window-unavailable");
    return { scope, available: false, limits, sampleCount: null, from: null, through: null, summary: null, items: [] };
  }
}

function cleanIssueFields(fields: readonly unknown[]): string[] {
  const clean = new Set<string>();
  for (const field of fields.slice(0, 64)) {
    if (typeof field !== "string" || field.length > 96) continue;
    const normalized = field.replace(/\[\d+\]|\.\d+(?=\.|\[|$)/gu, "[]");
    if (outputPath.test(normalized)) clean.add(normalized);
    if (clean.size >= fieldLimit) break;
  }
  return [...clean];
}

type OutputIssue = { timestamp: string; tool: string; code?: string; fields: string[] };

function cleanArchivedIssue(value: unknown): OutputIssue | undefined {
  if (!value || typeof value !== "object") return;
  const issue = value as Partial<OutputIssue>;
  if (typeof issue.timestamp !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(issue.timestamp) ||
    typeof issue.tool !== "string" || !toolLabel.test(issue.tool) || !Array.isArray(issue.fields)) return;
  const code = typeof issue.code === "string" && toolLabel.test(issue.code) ? issue.code : undefined;
  return { timestamp: issue.timestamp, tool: issue.tool, code, fields: cleanIssueFields(issue.fields) };
}

async function readOutputIssues(file: string): Promise<OutputIssue[]> {
  try {
    const previous: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!Array.isArray(previous)) return [];
    return previous.slice(-archiveLimit).flatMap(value => cleanArchivedIssue(value) ?? []);
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const pendingIssues: { file: string; issue: OutputIssue }[] = [];
const pendingTimings: { file: string; sample: ArchivedSample }[] = [];
// Retain a bounded batch for the next write when a directory is temporarily unavailable.
const failedWrites = new Map<string, ArchivedSample[]>();
let archiveWriter: Promise<void> | undefined;

async function writeToolArchives(): Promise<void> {
  try {
    while (pendingIssues.length || pendingTimings.length) {
      const byFile = new Map<string, OutputIssue[]>();
      for (const { file, issue } of pendingIssues.splice(0)) {
        const entries = byFile.get(file) ?? [];
        entries.push(issue);
        byFile.set(file, entries);
      }
      for (const [file, entries] of byFile) {
        try {
          await withFileTransaction(file, async () => {
            const previous = await readOutputIssues(file);
            await writeJsonAtomically(file, [...previous, ...entries].slice(-archiveLimit));
          }, { lockRetries: 4 });
        } catch {
          debugLog("tool-execution", "output-issue-archive-unavailable");
        }
      }
      const timingsByFile = new Map<string, ArchivedSample[]>();
      for (const { file, sample } of pendingTimings.splice(0)) {
        const entries = timingsByFile.get(file) ?? [];
        entries.push(sample);
        timingsByFile.set(file, entries);
      }
      for (const [file, entries] of timingsByFile) {
        const retry = failedWrites.get(file) ?? [];
        try {
          await withFileTransaction(file, async () => {
            const previous = await readArchivedSamples(file);
            await writeJsonAtomically(file, latestArchivedSamples([...previous, ...retry, ...entries]));
          });
          failedWrites.delete(file);
        } catch {
          failedWrites.set(file, latestArchivedSamples([...retry, ...entries]));
          debugLog("tool-execution", "timing-window-write-unavailable");
        }
      }
    }
  } finally { archiveWriter = undefined; }
}

/** Allow diagnostics consumers to await the pending local archive writes. */
export async function flushToolExecutionArchive(): Promise<void> {
  await archiveWriter;
}

function isOutputFailure(code?: string): boolean {
  return code === "OUTPUT_INVALID" || code === "ENERGY_TOOL_OUTPUT" || code === "ENERGY_TOOL_OUTPUT_INVALID";
}

export function recordToolExecution(event: ToolExecutionObservation): void {
  const tool = toolLabel.test(event.tool) ? event.tool : "unknown";
  const caller = toolLabel.test(event.caller) ? event.caller : "unknown";
  const taskId = event.taskId && taskIdentifier.test(event.taskId) ? event.taskId : undefined;
  const code = event.code && toolLabel.test(event.code) ? event.code : undefined;
  const sample: Sample = {
    timestamp: new Date().toISOString(),
    durationMs: Number.isFinite(event.durationMs) ? Math.max(0, event.durationMs) : 0,
    timeoutMs: Number.isFinite(event.timeoutMs) ? Math.max(0, event.timeoutMs) : 0,
    attempts: Number.isSafeInteger(event.attempts) ? Math.max(0, event.attempts) : 0,
    success: event.success, idempotencyHit: event.idempotencyHit, code,
    ...(event.cancelledByCaller && !event.success && { cancelledByCaller: true }),
    ...(event.rejected && !event.cancelledByCaller && !event.success && { rejected: true }),
    ...(event.outputValid !== undefined && { outputValid: event.outputValid }),
    ...(!event.success && isOutputFailure(code) && { outputValid: false }),
  };
  const record = { tool, caller, taskId, ...sample };
  executionEvents.publish(record);
  debugLog("tool-execution", "finished", record);

  const key = JSON.stringify([event.archiveDirectory, tool]);
  const window = windowByTool.get(key) ?? { tool, directory: event.archiveDirectory, samples: [], alerts: [] };
  window.samples.push(sample);
  if (window.samples.length > windowSize) window.samples.shift();
  const metrics = summarize(tool, window.samples);
  const previousAlerts = window.alerts;
  window.alerts = metrics.alerts;
  windowByTool.set(key, window);
  for (const alert of metrics.alerts) {
    if (previousAlerts.includes(alert)) continue;
    alertEvents.publish({ timestamp: sample.timestamp, alert, ...metrics, alerts: [...metrics.alerts] });
    logWarn(alert === "low_success_rate"
      ? `工具 ${tool} 的近期成功率低于 99%。`
      : `工具 ${tool} 的近期 P95 耗时超过时限的 2 倍。`);
  }

  if (event.archiveDirectory && path.isAbsolute(event.archiveDirectory)) {
    pendingTimings.push({ file: path.join(event.archiveDirectory, historyFileName), sample: { tool, ...sample } });
    if (pendingTimings.length > historyLimit) pendingTimings.shift();
  }
  const issueDirectory = event.archiveDirectory ?? event.issueDirectory;
  if (!sample.success && event.outputIssueFields && issueDirectory && path.isAbsolute(issueDirectory)) {
    pendingIssues.push({ file: path.join(issueDirectory, "tool-output-issues.json"),
      issue: { timestamp: sample.timestamp, tool, code, fields: cleanIssueFields(event.outputIssueFields) } });
    if (pendingIssues.length > archiveLimit) pendingIssues.shift();
  }
  if (pendingTimings.length || pendingIssues.length) archiveWriter ??= writeToolArchives();
}
