import type { CompletedEnergyMeasurement } from "../energy/types.js";

export type EnergyWorkbenchRequest = { operation: "prepare" | "read_result"; taskId?: string };
export type EnergyWorkbenchResponse<Result> =
  | { status: "needs_clarification"; message: string }
  | { status: "awaiting_confirmation"; taskId: string; taskTitle?: string; operationId: string; sequence?: number; message: string }
  | ({ status: "completed"; taskId: string; pendingOperationId?: string; message?: string } & CompletedEnergyMeasurement<Result>)
  | { status: "pending_confirmation"; taskId: string; operationId: string; message: string }
  | { status: "cancelled" | "not_started"; taskId: string; message: string };

export function parseEnergyWorkbenchRequest(input: Record<string, unknown>): EnergyWorkbenchRequest | undefined {
  if (Object.keys(input).some(key => key !== "operation" && key !== "taskId")) return;
  const operation = input.operation ?? "prepare";
  const taskId = typeof input.taskId === "string" && !input.taskId.trim() ? undefined : input.taskId;
  if (operation !== "prepare" && operation !== "read_result") return;
  if (taskId === undefined) return { operation };
  if (typeof taskId === "string" && /^(?:default|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/u.test(taskId)) {
    return { operation, taskId };
  }
}
