import { channel } from "node:diagnostics_channel";
import { EnergyError } from "./energy-error.js";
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
const samples = new Map<OfficeToolId, { elapsedMs: number; outcome: Outcome }[]>();

// A rolling, process-local window. Never retain project identifiers, prompts or input data.
export function recordToolOutcome(id: OfficeToolId, start: number, outcome: Outcome, code?: string) {
  const recent = samples.get(id) ?? [];
  const elapsedMs = performance.now() - start;
  recent.push({ elapsedMs, outcome });
  if (recent.length > 256) recent.shift();
  samples.set(id, recent);
  if (finished.hasSubscribers) finished.publish({ id, elapsedMs, outcome, code });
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

function checkNumbers(value: unknown): void {
  if (typeof value === "number" && !Number.isFinite(value)) invalid();
  if (value && typeof value === "object") Object.values(value).forEach(checkNumbers);
}

function bounded(value: number, ceiling: number) {
  if (!Number.isFinite(value) || !Number.isFinite(ceiling) || value < 0 || value > ceiling + Math.max(1e-6, ceiling * 1e-9)) invalid();
}

export function validateOfficeToolResult(id: OfficeToolId, state: EnergyState): void {
  const operation = state[toolCards[id]];
  if (operation?.status !== "done" || !operation.result) invalid();
  checkNumbers(operation.result);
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
