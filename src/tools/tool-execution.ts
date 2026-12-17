import { readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { executionHash } from "../session/execution.js";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { debugLog } from "../utils/log.js";
import { flushToolExecutionArchive, recordToolExecution } from "./tool-execution-observability.js";

export type ToolExecutionErrorCode = "INVALID_INPUT" | "TIMEOUT" | "SOLVER_INFEASIBLE"
  | "EXTERNAL_UNAVAILABLE" | "OUTPUT_INVALID" | "INTERNAL";

export interface ToolFailure {
  code: ToolExecutionErrorCode;
  message: string;
  field?: string;
  retryable: boolean;
  hint: string;
}

const messages: Record<ToolExecutionErrorCode, [message: string, hint: string]> = {
  INVALID_INPUT: ["工具参数不符合要求。", "请按提示修改参数后重试。"],
  TIMEOUT: ["工具执行超时。", "请缩小计算范围或核对任务状态后重试。"],
  SOLVER_INFEASIBLE: ["当前约束下未找到可行解。", "请复核基线和约束，必要时放宽目标。"],
  EXTERNAL_UNAVAILABLE: ["依赖服务暂时不可用。", "请稍后重试，持续失败时请转人工处理。"],
  OUTPUT_INVALID: ["工具结果未通过校验。", "请复核数据口径、单位与计算参数，或转人工处理。"],
  INTERNAL: ["工具执行失败。", "请核对任务状态，持续失败时请转人工处理。"],
};

type FailureOptions = { field?: string; retryable?: boolean; hint?: string; cause?: unknown };

/** Only boundary adapters should create these with messages safe to show to the caller. */
export class ToolExecutionError extends Error {
  readonly detail: ToolFailure;
  constructor(code: ToolExecutionErrorCode, message?: string, options?: FailureOptions) {
    super(message ?? messages[code][0], { cause: options?.cause });
    this.name = "ToolExecutionError";
    this.detail = {
      code, message: this.message, field: options?.field,
      retryable: code === "EXTERNAL_UNAVAILABLE" && options?.retryable === true,
      hint: options?.hint ?? messages[code][1],
    };
  }
}

export interface ToolExecutionContext {
  caller: string;
  taskId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  idempotencyKey?: string;
  idempotencyDirectory?: string;
  archiveDirectory?: string;
  authorizeReplay?: (signal: AbortSignal) => Promise<void>;
}

export interface ToolExecutionDefinition<Input, Output> {
  name: string;
  inputSchema: z.ZodType<Input>;
  outputSchema: z.ZodType<Output>;
  timeoutMs: number;
  retryPolicy: { maxRetries: number };
  sideEffectLevel: "read" | "write" | "external";
  idempotent: boolean;
  /** The operation atomically records its version and replays it in its own transaction. */
  idempotencyManagedByRun?: boolean;
  run(input: Input, context: { signal: AbortSignal; markIdempotencyHit: () => void }): Promise<Output> | Output;
}

export type ToolExecutionResult<Output> = { ok: true; value: Output; idempotencyHit: boolean }
  | { ok: false; error: ToolFailure; executionOutcome?: "unknown" };

type Receipt = { state: "pending" } | { state: "completed"; value: unknown };
const receiptSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("pending") }),
  z.strictObject({ state: z.literal("completed"), value: z.unknown() }),
]);

const memoryReceipts = new Map<string, Receipt>();
const active = new Map<string, Promise<ToolExecutionResult<unknown>>>();
const transientNetworkCodes = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EPIPE", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);

export function createToolIdempotencyKey(taskId: string, name: string, input: unknown): string {
  return executionHash([taskId, name, input]);
}

function missingReceipt(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function translate(error: unknown, signal: AbortSignal, parent?: AbortSignal): ToolExecutionError {
  if (signal.aborted) {
    return parent?.aborted
      ? new ToolExecutionError("TIMEOUT", "工具执行已取消。", { hint: "请核对任务状态，再决定是否重新执行。" })
      : new ToolExecutionError("TIMEOUT");
  }
  if (error instanceof ToolExecutionError) return error;
  if (error instanceof z.ZodError) return schemaError("INVALID_INPUT", error.issues[0]);
  for (const candidate of [error, error instanceof Error ? error.cause : undefined]) {
    if (candidate && typeof candidate === "object" && "code" in candidate && typeof candidate.code === "string"
      && transientNetworkCodes.has(candidate.code)) {
      return new ToolExecutionError("EXTERNAL_UNAVAILABLE", undefined, { retryable: true, cause: error });
    }
  }
  return new ToolExecutionError("INTERNAL", undefined, { cause: error });
}

const typeNames: Record<string, string> = { string: "文本", number: "数字", int: "整数", array: "数组",
  object: "对象", boolean: "布尔值", undefined: "未提供", null: "空值" };

function schemaError(code: "INVALID_INPUT" | "OUTPUT_INVALID", issue?: z.core.$ZodIssue): ToolExecutionError {
  const field = issue?.path.map(String).join(".") || undefined;
  if (code === "OUTPUT_INVALID" || !issue) return new ToolExecutionError(code, undefined, { field });
  const name = field ?? "输入";
  const actualType = issue.input === null ? "null" : Array.isArray(issue.input) ? "array" : typeof issue.input;
  const actual = typeof issue.input === "number" || typeof issue.input === "boolean"
    ? String(issue.input) : typeNames[actualType] ?? "其他类型";
  let expected = "符合工具参数定义";
  if (issue.code === "invalid_type") expected = typeNames[issue.expected] ?? "指定类型";
  else if (issue.code === "too_small") expected = `${issue.inclusive ? "不少于" : "大于"} ${issue.minimum}`;
  else if (issue.code === "too_big") expected = `${issue.inclusive ? "不超过" : "小于"} ${issue.maximum}`;
  else if (issue.code === "invalid_value") expected = issue.values.map(String).join("、");
  else if (issue.code === "unrecognized_keys") expected = "仅包含工具定义中的字段";
  return new ToolExecutionError(code, `字段「${name}」应为${expected}，实际为${actual}。`, { field });
}

function waitForResult<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

function safelyLog(tool: string, failure: ToolExecutionError): void {
  if (!failure.cause) return;
  // Stack frames are useful for developers. The first line can contain input values or remote response bodies.
  const stack = failure.cause instanceof Error ? failure.cause.stack?.split("\n").slice(1).join("\n") : undefined;
  if (stack) debugLog("tool-execution", "Tool execution failed", { tool, code: failure.detail.code, stack });
}

export async function executeTool<Input, Output>(
  tool: ToolExecutionDefinition<Input, Output>, input: unknown, context: ToolExecutionContext,
): Promise<ToolExecutionResult<Output>> {
  const start = performance.now();
  const timeoutMs = Math.max(1, Math.min(tool.timeoutMs, context.timeoutMs ?? tool.timeoutMs));
  const controller = new AbortController();
  const signal = context.signal && Number.isFinite(timeoutMs)
    ? AbortSignal.any([context.signal, controller.signal])
    : context.signal ?? controller.signal;
  const expire = () => controller.abort(new ToolExecutionError("TIMEOUT"));
  const timer = Number.isFinite(timeoutMs) ? setTimeout(expire, timeoutMs) : undefined;
  const checkDeadline = () => {
    // A synchronous calculation can finish after the deadline before a queued timer runs.
    if (performance.now() - start >= timeoutMs) expire();
    signal.throwIfAborted();
  };
  let attempts = 0;
  let uncertain = false;
  let issueFields: string[] | undefined;
  let outputValid: boolean | undefined;

  const checkOutput = (value: unknown): Output => {
    const result = tool.outputSchema.safeParse(value);
    outputValid = result.success;
    if (result.success) {
      checkDeadline();
      return result.data;
    }
    issueFields = result.error.issues.map(issue => issue.path.map(String).join(".")).filter(Boolean);
    throw schemaError("OUTPUT_INVALID", result.error.issues[0]);
  };

  const run = async (parsed: Input): Promise<ToolExecutionResult<Output>> => {
    const maxRetries = tool.idempotent ? Math.max(0, Math.min(3, tool.retryPolicy.maxRetries)) : 0;
    for (;;) {
      checkDeadline();
      attempts++;
      try {
        let idempotencyHit = false;
        const value = await waitForResult(Promise.resolve(tool.run(parsed, {
          signal, markIdempotencyHit: () => { idempotencyHit = true; },
        })), signal);
        checkDeadline();
        return { ok: true, value: checkOutput(value), idempotencyHit };
      } catch (error) {
        const failure = translate(error, signal, context.signal);
        if (attempts > maxRetries || !failure.detail.retryable) throw failure;
        await sleep(500 * 2 ** (attempts - 1) + Math.floor(Math.random() * 101), undefined, { signal });
      }
    }
  };

  const guardedRun = async (parsed: Input, key: string): Promise<ToolExecutionResult<Output>> => {
    const file = context.idempotencyDirectory && path.join(context.idempotencyDirectory, `${key}.json`);
    const runWithReceipt = async (): Promise<ToolExecutionResult<Output>> => {
      checkDeadline();
      const receipt = file
        ? await readFile(file, "utf8").then(raw => {
          const parsedReceipt = receiptSchema.safeParse(JSON.parse(raw));
          if (!parsedReceipt.success) throw new Error("Invalid tool execution receipt");
          return parsedReceipt.data;
        }, error => {
          if (!missingReceipt(error)) throw error;
          return undefined;
        })
        : memoryReceipts.get(key);
      if (receipt?.state === "completed") {
        if (context.authorizeReplay) await waitForResult(context.authorizeReplay(signal), signal);
        return { ok: true, value: checkOutput(receipt.value), idempotencyHit: true };
      }
      if (receipt?.state === "pending") {
        uncertain = true;
        throw new ToolExecutionError("INTERNAL", "同一操作已有未核定的执行记录。", { hint: "请先核对已有成果和操作状态。" });
      }
      const writeReceipt = async (value: Receipt) => {
        if (file) await writeJsonAtomically(file, value);
        else memoryReceipts.set(key, value);
      };
      checkDeadline();
      await writeReceipt({ state: "pending" });
      try {
        const result = await run(parsed);
        if (result.ok) await writeReceipt({ state: "completed", value: result.value });
        return result;
      } catch (error) {
        const failure = translate(error, signal, context.signal);
        const beforeEffects = attempts === 0 || ["INVALID_INPUT", "SOLVER_INFEASIBLE"].includes(failure.detail.code);
        if (beforeEffects) {
          if (file) await unlink(file);
          else memoryReceipts.delete(key);
        } else uncertain = true;
        throw failure;
      }
    };
    const identity = file ?? key;
    const existing = active.get(identity);
    if (existing) {
      uncertain = true;
      const outcome = await waitForResult(existing, signal);
      if (outcome.ok && context.authorizeReplay) await waitForResult(context.authorizeReplay(signal), signal);
      return outcome.ok ? { ok: true, value: checkOutput(outcome.value), idempotencyHit: true } : outcome;
    }
    const pending = (file ? withFileTransaction(file, runWithReceipt) : runWithReceipt()).catch(error => {
      const failure = translate(error, signal, context.signal);
      safelyLog(tool.name, failure);
      return { ok: false as const, error: failure.detail,
        ...(uncertain ? { executionOutcome: "unknown" as const } : {}) };
    });
    active.set(identity, pending);
    try { return await pending; }
    finally { active.delete(identity); }
  };

  let outcome: ToolExecutionResult<Output>;
  try {
    checkDeadline();
    const parsed = tool.inputSchema.safeParse(input, { reportInput: true });
    if (!parsed.success) throw schemaError("INVALID_INPUT", parsed.error.issues[0]);
    if (tool.sideEffectLevel === "write" && !context.idempotencyKey) {
      throw new ToolExecutionError("INVALID_INPUT", "写成果操作需要幂等键。", { field: "idempotencyKey", hint: "请通过原任务重新提交该操作。" });
    }
    outcome = context.idempotencyKey && !tool.idempotencyManagedByRun
      ? await guardedRun(parsed.data, executionHash([tool.name, context.taskId, context.idempotencyKey, parsed.data]))
      : await run(parsed.data);
  } catch (error) {
    const failure = translate(error, signal, context.signal);
    safelyLog(tool.name, failure);
    outcome = { ok: false, error: failure.detail, ...(uncertain ? { executionOutcome: "unknown" as const } : {}) };
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!outcome.ok && (!tool.idempotent || outcome.executionOutcome === "unknown") && outcome.error.retryable) {
    outcome = { ...outcome, error: { ...outcome.error, retryable: false,
      hint: outcome.executionOutcome === "unknown" ? "请先核对已有成果和操作状态，再决定是否重试。" : outcome.error.hint } };
  }
  if (!outcome.ok && outcome.error.code === "OUTPUT_INVALID") issueFields ??= outcome.error.field ? [outcome.error.field] : [];
  recordToolExecution({ tool: tool.name, caller: context.caller, taskId: context.taskId, timeoutMs,
    durationMs: performance.now() - start, success: outcome.ok, code: outcome.ok ? undefined : outcome.error.code,
    attempts, idempotencyHit: outcome.ok && outcome.idempotencyHit, outputIssueFields: issueFields, outputValid,
    cancelledByCaller: !outcome.ok && outcome.error.code === "TIMEOUT" && context.signal?.aborted === true,
    archiveDirectory: context.archiveDirectory, issueDirectory: context.idempotencyDirectory });
  if (context.archiveDirectory || (issueFields && context.idempotencyDirectory)) await flushToolExecutionArchive();
  return outcome;
}
