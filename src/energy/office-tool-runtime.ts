import { channel } from "node:diagnostics_channel";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { flushToolExecutionArchive, recordToolExecution } from "../tools/tool-execution-observability.js";
import { EnergyError, RetryableEnergyError } from "./energy-error.js";
import type { OfficeToolId } from "./office-chat-intent.js";
import type { EnergyState } from "./types.js";

export const toolCards = {
  "lighting-optimization": "lightingOptimization",
  "water-saving": "waterSaving",
  rainwater: "rainwater",
  "monitoring-platform": "monitoringPlatform",
  "solar-pv": "solarPv",
  "transformer-efficiency": "transformerEfficiency",
} as const satisfies Record<OfficeToolId, keyof EnergyState>;

const finished = channel("ccagent.energy.tool");
type Outcome = "completed" | "duplicate" | "cancelled" | "rejected" | "failed";
type MeasuredTool = OfficeToolId | "heating-climate-compensation" | "heat-source-comparison";
const samples = new Map<MeasuredTool, { elapsedMs: number; outcome: Outcome }[]>();

// A rolling, process-local window. Never retain project identifiers, prompts or input data.
export function recordToolOutcome(id: MeasuredTool, start: number, outcome: Outcome, code?: string) {
  const recent = samples.get(id) ?? [];
  const elapsedMs = performance.now() - start;
  recent.push({ elapsedMs, outcome });
  if (recent.length > 256) recent.shift();
  samples.set(id, recent);
  if (finished.hasSubscribers) finished.publish({ id, elapsedMs, outcome, code });
}

export function officeConfirmedToolArchive(accountHome: string) {
  return path.join(accountHome, "energy", "tool-execution", "confirmed-operations");
}

// One sample per confirmation, including any retries and the final commit. A successful
// validation and a failed commit must be distinguishable from an invalid output.
export function confirmedToolRun(id: MeasuredTool, signal: AbortSignal, archiveDirectory?: string) {
  const start = performance.now();
  let attempts = 0;
  let outputValid: boolean | undefined;
  async function finish(outcome: Outcome, code?: string) {
    recordToolOutcome(id, start, outcome, code);
    if (!archiveDirectory) return;
    const success = outcome === "completed" || outcome === "duplicate";
    recordToolExecution({
      tool: id, caller: "energy-workbench", durationMs: performance.now() - start, timeoutMs: 0,
      success, attempts, idempotencyHit: outcome === "duplicate", code,
      cancelledByCaller: outcome === "cancelled", rejected: outcome === "rejected",
      outputValid, outputIssueFields: outputValid === false ? [] : undefined, archiveDirectory,
    });
    await flushToolExecutionArchive();
  }
  return {
    calculate<T>(work: (signal: AbortSignal) => T | Promise<T>) {
      return runOfficeToolCalculation(work, { signal, onAttempt: () => { attempts++; } });
    },
    validate(check: () => void) {
      outputValid = false;
      check();
      outputValid = true;
    },
    finish,
    fail(error: unknown) {
      const failure = error instanceof EnergyError ? error : undefined;
      const outcome = signal.aborted ? "cancelled" : failure && failure.status < 500 ? "rejected" : "failed";
      return finish(outcome, failure?.code ?? (signal.aborted ? "CANCELLED" : "INTERNAL_ERROR"));
    },
  };
}

const defaultCalculationTimeoutMs = 45_000;
const retryDelaysMs = [150, 300] as const;

// The deadline includes queueing and backoff. Writes and human confirmation belong outside this runner.
export async function runOfficeToolCalculation<T>(
  calculate: (signal: AbortSignal) => T | Promise<T>,
  { signal: callerSignal, timeoutMs = defaultCalculationTimeoutMs, metricTool, onAttempt }:
    { signal?: AbortSignal; timeoutMs?: number; metricTool?: MeasuredTool; onAttempt?: () => void } = {},
): Promise<T> {
  const start = performance.now();
  const deadline = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
  const expire = () => deadline.abort(new EnergyError("工具测算超时，请核对参数后重试。", 504, "ENERGY_TOOL_TIMEOUT"));
  const ensureActive = () => {
    signal.throwIfAborted();
    // Synchronous calculations can finish before the event loop delivers an expired timer.
    if (performance.now() - start >= timeoutMs) expire();
    signal.throwIfAborted();
  };
  const timer = setTimeout(expire, timeoutMs);
  let onAbort!: () => void;
  const abort = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const run = async () => {
    for (let attempt = 0; ; attempt++) {
      ensureActive();
      try {
        onAttempt?.();
        const result = await calculate(signal);
        ensureActive();
        return result;
      } catch (error) {
        ensureActive();
        const pause = retryDelaysMs[attempt];
        if (!(error instanceof RetryableEnergyError) || pause === undefined) throw error;
        await delay(pause, undefined, { signal });
      }
    }
  };
  try {
    const result = await Promise.race([run(), abort]);
    if (metricTool) recordToolOutcome(metricTool, start, "completed");
    return result;
  } catch (error) {
    const reason = signal.aborted ? signal.reason : error;
    const failure = reason instanceof EnergyError ? reason : undefined;
    if (metricTool) recordToolOutcome(metricTool, start, callerSignal?.aborted ? "cancelled" :
      failure && failure.status < 500 ? "rejected" : "failed", failure?.code);
    throw reason;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

export function officeToolMetrics() {
  return Array.from(samples, ([tool, recent]) => {
    const executed = recent.filter(item => item.outcome === "completed" || item.outcome === "failed");
    const completed = executed.filter(item => item.outcome === "completed").length;
    const times = executed.map(item => item.elapsedMs).sort((a, b) => a - b);
    return { tool, requests: recent.length, executed: executed.length, completed,
      successRate: executed.length ? completed / executed.length : null,
      p95Ms: times[Math.ceil(times.length * 0.95) - 1] ?? null };
  });
}

function invalid(): never {
  throw new EnergyError("测算结果与输入不符，请复核基线、单位和造价。", 500, "ENERGY_TOOL_OUTPUT");
}

export function validateOfficeToolNumbers(value: unknown): void {
  if (typeof value === "number" && !Number.isFinite(value)) invalid();
  if (value && typeof value === "object") Object.values(value).forEach(validateOfficeToolNumbers);
}

export function energyFinancialIssueFields(value: unknown): (string | number)[][] {
  const issues: (string | number)[][] = [];
  const matches = (actual: number, expected: number) => Number.isFinite(expected) &&
    Math.abs(actual - expected) <= Math.max(1e-6, Math.abs(expected) * 0.01);
  function visit(item: unknown, at: (string | number)[]) {
    if (typeof item === "number" && !Number.isFinite(item)) issues.push(at);
    if (Array.isArray(item)) {
      item.forEach((entry, index) => visit(entry, [...at, index]));
      return;
    }
    if (!item || typeof item !== "object") return;
    const row = item as Record<string, unknown>;
    const { investment, annualNetBenefit, paybackYears, annualElectricitySavingKwh, electricityCarbonFactor, annualCarbonReductionTons } = row;
    if (typeof investment === "number" && investment < 0) issues.push([...at, "investment"]);
    if (typeof paybackYears === "number" && (paybackYears < 0 || typeof investment === "number" && typeof annualNetBenefit === "number" &&
      (annualNetBenefit <= 0 || !matches(paybackYears, investment / annualNetBenefit)))) issues.push([...at, "paybackYears"]);
    if (typeof annualElectricitySavingKwh === "number" && typeof electricityCarbonFactor === "number" &&
      typeof annualCarbonReductionTons === "number" && !matches(annualCarbonReductionTons, annualElectricitySavingKwh * electricityCarbonFactor / 1000)) {
      issues.push([...at, "annualCarbonReductionTons"]);
    }
    Object.entries(row).forEach(([key, entry]) => visit(entry, [...at, key]));
  }
  visit(value, []);
  return issues;
}

function bounded(value: number, ceiling: number) {
  if (!Number.isFinite(value) || !Number.isFinite(ceiling) || value < 0 || value > ceiling + Math.max(1e-6, ceiling * 1e-9)) invalid();
}

export function validateOfficeToolResult(id: OfficeToolId, state: EnergyState): void {
  const operation = state[toolCards[id]];
  if (operation?.status !== "done" || !operation.result) invalid();
  validateOfficeToolNumbers(operation.result);
  if ("investment" in operation.result && typeof operation.result.investment === "number" && operation.result.investment < 0) invalid();
  switch (id) {
    case "lighting-optimization": {
      const result = state.lightingOptimization!.result!;
      bounded(result.annualSavingKwh, result.baselineKwh);
      break;
    }
    case "water-saving": {
      const card = state.waterSaving!;
      bounded(card.result!.annualSavingM3, Number(card.inputs.baselineM3));
      break;
    }
    case "rainwater": {
      const card = state.rainwater!;
      bounded(card.result!.annualReuseM3, Number(card.inputs.baselineM3));
      break;
    }
    case "solar-pv": {
      const { solarGenerationKwh, solarSelfUseKwh, solarInvestmentUsed } = state.solarPv!.result!.calculations;
      if (solarGenerationKwh?.value != null && solarSelfUseKwh?.value != null) bounded(solarSelfUseKwh.value, solarGenerationKwh.value);
      if ((solarInvestmentUsed?.value ?? 0) < 0) invalid();
      break;
    }
    case "monitoring-platform":
      if ((state.monitoringPlatform!.result!.investment.total ?? 0) < 0) invalid();
      break;
    case "transformer-efficiency":
      if ((state.transformerEfficiency!.result!.calculations.transformerInvestmentUsed?.value ?? 0) < 0) invalid();
      break;
  }
}
