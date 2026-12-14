import { Worker } from "node:worker_threads";
import type { LegacyHighsOptions, LegacyHighsSolution } from "highs";
import { EnergyError, RetryableEnergyError } from "./energy-error.js";

declare const __CCAGENT_HIGHS_WORKER__: string;
declare const __CCAGENT_HIGHS_WASM__: string;

type SolveJob = {
  model: string;
  options: LegacyHighsOptions;
  resolve: (solution: LegacyHighsSolution) => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
};

type SolverSlot = { worker: Worker; running?: SolveJob; stopping: boolean };

// Each Web project has its own process. Reuse at most two WASM heaps per
// process and reject excess work before retaining a large backlog of models.
const maxWorkers = 2;
const maxWaiting = 32;
const workers = new Set<SolverSlot>();
const waiting: SolveJob[] = [];

function solveFailure() {
  return new EnergyError("求解器运行失败，请核对参数后重试。", 503, "ENERGY_SOLVER_FAILED");
}

function solveTimeout() {
  return new EnergyError("求解超时，未能确认最优解。请简化方案后重试。", 504, "ENERGY_SOLVER_TIMEOUT");
}

function stop(slot: SolverSlot, reason: unknown) {
  if (slot.stopping) return;
  slot.stopping = true;
  const job = slot.running;
  slot.running = undefined;
  job?.cleanup();
  job?.reject(reason);
  // A synchronous WASM solve cannot process a cancellation message. Keep
  // this slot occupied until the thread really exits, even under rapid aborts.
  void slot.worker.terminate();
}

function startWorker(): SolverSlot {
  const worker = typeof __CCAGENT_HIGHS_WORKER__ === "string"
    ? new Worker(__CCAGENT_HIGHS_WORKER__, { eval: true, execArgv: [], workerData: { wasm: __CCAGENT_HIGHS_WASM__ } })
    : new Worker(new URL("./highs-worker.cjs", import.meta.url), { execArgv: [] });
  const slot: SolverSlot = { worker, stopping: false };
  workers.add(slot);
  worker.on("message", (solution: LegacyHighsSolution) => {
    const job = slot.running;
    if (!job) return;
    job.cleanup();
    slot.running = undefined;
    if (solution.Status === "Time limit reached") job.reject(solveTimeout());
    else job.resolve(solution);
    worker.unref();
    dispatch();
  });
  worker.on("error", () => stop(slot, solveFailure()));
  worker.once("exit", () => {
    workers.delete(slot);
    slot.running?.cleanup();
    slot.running?.reject(solveFailure());
    dispatch();
  });
  return slot;
}

export function prewarmHighs(): void {
  if (workers.size) return;
  try { startWorker().worker.unref(); }
  catch {
    // Card preparation must remain usable if the worker cannot start.
    // The next solve will report the error if the problem persists.
  }
}

function dispatch() {
  while (waiting.length) {
    let slot = [...workers].find(worker => !worker.running && !worker.stopping);
    if (!slot && workers.size >= maxWorkers) return;
    const job = waiting.shift()!;
    try {
      slot ??= startWorker();
      slot.running = job;
      slot.worker.ref();
      slot.worker.postMessage({ model: job.model, options: job.options });
    } catch {
      if (slot) stop(slot, solveFailure());
      else {
        job.cleanup();
        job.reject(solveFailure());
      }
    }
  }
}

/** The deadline covers queueing, WASM startup and response in addition to the solver's own limit. */
export async function solveHighs(model: string, options: LegacyHighsOptions, signal?: AbortSignal): Promise<LegacyHighsSolution> {
  signal?.throwIfAborted();
  if (waiting.length >= maxWaiting) {
    throw new RetryableEnergyError("正在处理的测算过多，请稍后重试。", 503, "ENERGY_SOLVER_BUSY");
  }
  return new Promise((resolve, reject) => {
    function cancel(reason: unknown) {
      const index = waiting.indexOf(job);
      if (index >= 0) {
        waiting.splice(index, 1);
        job.cleanup();
        reject(reason);
        return;
      }
      const slot = [...workers].find(worker => worker.running === job);
      if (slot) stop(slot, reason);
    }
    const onAbort = () => cancel(signal?.reason);
    const timeoutMs = ((options.time_limit ?? 30) + 5) * 1000;
    const timer = setTimeout(() => cancel(solveTimeout()), timeoutMs);
    const job: SolveJob = {
      model, options, resolve, reject,
      cleanup() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      },
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    waiting.push(job);
    dispatch();
  });
}
