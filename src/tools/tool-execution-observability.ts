import { channel } from "node:diagnostics_channel";
import { readFile } from "node:fs/promises";
import path from "node:path";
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
  /** Schema paths only. An empty list denotes a result-wide validation failure. */
  outputIssueFields?: readonly string[];
  /** Absolute directory chosen by the runtime for the current account. */
  archiveDirectory?: string;
}

type Sample = Pick<ToolExecutionObservation, "durationMs" | "timeoutMs" | "success" | "attempts" | "idempotencyHit">;
type Alert = "low_success_rate" | "slow_p95";

export interface ToolExecutionMetrics {
  tool: string;
  calls: number;
  succeeded: number;
  failed: number;
  executed: number;
  idempotencyHits: number;
  retries: number;
  retryRate: number | null;
  successRate: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  p95BudgetRatio: number | null;
  alerts: Alert[];
}

const windowSize = 256;
const minimumSuccessRate = 0.99;
const maximumP95BudgetRatio = 2;
const windowByTool = new Map<string, { samples: Sample[]; alerts: Alert[] }>();
const executionEvents = channel("ccagent.tool.execution");
const alertEvents = channel("ccagent.tool.execution.alert");

function percentile(sorted: number[], fraction: number): number | null {
  return sorted[Math.ceil(fraction * sorted.length) - 1] ?? null;
}

function summarize(tool: string, samples: Sample[]): ToolExecutionMetrics {
  const freshCalls = samples.filter(sample => !sample.idempotencyHit);
  const executed = freshCalls.filter(sample => sample.attempts > 0);
  const durations = executed.map(sample => sample.durationMs).sort((left, right) => left - right);
  const budgetRatios = executed.filter(sample => sample.timeoutMs > 0)
    .map(sample => sample.durationMs / sample.timeoutMs).sort((left, right) => left - right);
  const succeeded = freshCalls.filter(sample => sample.success).length;
  const successRate = freshCalls.length ? succeeded / freshCalls.length : null;
  const p95BudgetRatio = percentile(budgetRatios, 0.95);
  const alerts: Alert[] = [];
  if (successRate !== null && successRate < minimumSuccessRate) alerts.push("low_success_rate");
  if (p95BudgetRatio !== null && p95BudgetRatio > maximumP95BudgetRatio) alerts.push("slow_p95");
  return {
    tool, calls: samples.length, succeeded, failed: freshCalls.length - succeeded, executed: executed.length,
    idempotencyHits: samples.length - freshCalls.length,
    retries: executed.reduce((total, sample) => total + sample.attempts - 1, 0),
    retryRate: executed.length ? executed.filter(sample => sample.attempts > 1).length / executed.length : null,
    successRate, p50Ms: percentile(durations, 0.50), p95Ms: percentile(durations, 0.95), p95BudgetRatio, alerts,
  };
}

export function getToolExecutionMetrics(): ToolExecutionMetrics[] {
  return Array.from(windowByTool, ([tool, { samples }]) => summarize(tool, samples));
}

const toolLabel = /^[A-Za-z][a-z\d_.-]{0,79}$/iu;
const taskIdentifier = /^[a-z\d][a-z\d_-]{0,127}$/iu;
const outputPath = /^[A-Za-z_$][\w$]*(?:\[\]|\.[A-Za-z_$][\w$]*)*$/u;
const archiveLimit = 64;
const fieldLimit = 8;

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
let archiveWriter: Promise<void> | undefined;

async function writeOutputIssues(): Promise<void> {
  try {
    while (pendingIssues.length) {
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
    }
  } finally { archiveWriter = undefined; }
}

/** Allow diagnostics consumers to await the pending local archive writes. */
export async function flushToolExecutionArchive(): Promise<void> {
  await archiveWriter;
}

export function recordToolExecution(event: ToolExecutionObservation): void {
  const tool = toolLabel.test(event.tool) ? event.tool : "unknown";
  const caller = toolLabel.test(event.caller) ? event.caller : "unknown";
  const taskId = event.taskId && taskIdentifier.test(event.taskId) ? event.taskId : undefined;
  const code = event.code && toolLabel.test(event.code) ? event.code : undefined;
  const sample: Sample = {
    durationMs: Number.isFinite(event.durationMs) ? Math.max(0, event.durationMs) : 0,
    timeoutMs: Number.isFinite(event.timeoutMs) ? Math.max(0, event.timeoutMs) : 0,
    attempts: Number.isSafeInteger(event.attempts) ? Math.max(0, event.attempts) : 0,
    success: event.success, idempotencyHit: event.idempotencyHit,
  };
  const timestamp = new Date().toISOString();
  const record = { timestamp, tool, caller, taskId, code, ...sample };
  executionEvents.publish(record);
  debugLog("tool-execution", "finished", record);

  const window = windowByTool.get(tool) ?? { samples: [], alerts: [] };
  window.samples.push(sample);
  if (window.samples.length > windowSize) window.samples.shift();
  const metrics = summarize(tool, window.samples);
  const previousAlerts = window.alerts;
  window.alerts = metrics.alerts;
  windowByTool.set(tool, window);
  for (const alert of metrics.alerts) {
    if (previousAlerts.includes(alert)) continue;
    alertEvents.publish({ timestamp, alert, ...metrics, alerts: [...metrics.alerts] });
    logWarn(alert === "low_success_rate"
      ? `工具 ${tool} 的近期成功率低于 99%。`
      : `工具 ${tool} 的近期 P95 耗时超过时限的 2 倍。`);
  }

  if (!sample.success && event.outputIssueFields && event.archiveDirectory && path.isAbsolute(event.archiveDirectory)) {
    pendingIssues.push({ file: path.join(event.archiveDirectory, "tool-output-issues.json"),
      issue: { timestamp, tool, code, fields: cleanIssueFields(event.outputIssueFields) } });
    if (pendingIssues.length > archiveLimit) pendingIssues.shift();
    archiveWriter ??= writeOutputIssues();
  }
}
