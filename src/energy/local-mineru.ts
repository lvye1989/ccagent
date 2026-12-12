import { spawn, type SpawnOptions } from "node:child_process";
import { once } from "node:events";
import { stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { terminateProcessTree } from "../utils/subprocess.js";

const mineruTimeoutMs = 10 * 60_000;

export class LocalMineruError extends Error {
  constructor(readonly reason: "missing" | "timeout" | "failed") {
    super(`Local MinerU ${reason}`);
  }
}

type RunOptions = Pick<SpawnOptions, "cwd" | "env"> & { signal?: AbortSignal; timeout: number };
export type RunLocalMineru = (file: string, args: string[], options: RunOptions) => Promise<unknown>;

export async function prepareLocalMineru(directory: string, signal?: AbortSignal, environment = process.env) {
  const managed = process.platform === "win32" ? path.join(environment.LOCALAPPDATA?.trim() || path.join(os.homedir(), "AppData", "Local"), "CCAGENT", "mineru") : undefined;
  const managedCommand = managed && path.join(managed, "venv", "Scripts", "mineru-kit.exe");
  const configured = environment.CCAGENT_MINERU?.trim();
  const useManaged = managedCommand && (!configured
    ? await stat(managedCommand).then(info => info.isFile(), () => false)
    : path.resolve(configured).toLowerCase() === managedCommand.toLowerCase());
  const command = configured ? (/[\\/]/u.test(configured) ? path.resolve(configured) : configured)
    : useManaged ? managedCommand : "mineru-kit";
  const modelHome = useManaged ? managed! : environment.MINERU_HOME?.trim() || path.join(os.homedir(), ".mineru");
  const modelDir = path.resolve(environment.CCAGENT_MINERU_MODELS?.trim() || path.join(modelHome, "models"));
  const config = path.join(directory, "config.yaml");
  await writeFile(config, JSON.stringify({
    model: { source: "local", base_dir: modelDir, ...(useManaged && { small_backend: "onnx", onnx_device: "cpu" }) },
    llm_aided: { features: { title_leveling: false, cross_page_table_cell_merge: false } },
  }), { mode: 0o600, signal });
  const env: NodeJS.ProcessEnv = { ...environment };
  for (const key of Object.keys(env)) {
    if (/^(?:MINERU_(?:CONFIG|MODEL_SOURCE|TELEMETRY_DISABLED|UPDATE_CHECK_ENABLED|API_(?:URL|KEY)|(?:MODEL_)?(?:VLM|VL)_(?:SERVER_URL|BASE_URL|API_KEY|MODEL(?:_NAME)?)|LLM_API_KEY)|HF_HUB_OFFLINE)$/iu.test(key)) delete env[key];
  }
  Object.assign(env, { MINERU_CONFIG: config, MINERU_MODEL_SOURCE: "local", MINERU_TELEMETRY_DISABLED: "1",
    MINERU_UPDATE_CHECK_ENABLED: "false", HF_HUB_OFFLINE: "1" });
  const tier = environment.CCAGENT_MINERU_TIER?.trim().toLowerCase() === "standard" ? "standard" : "basic";
  return { command, tier, options: { cwd: directory, env, signal, timeout: mineruTimeoutMs } };
}

export const runLocalMineru: RunLocalMineru = async (file, args, { signal, timeout, ...options }) => {
  const deadline = AbortSignal.timeout(timeout);
  const cancellation = signal ? AbortSignal.any([signal, deadline]) : deadline;
  cancellation.throwIfAborted();
  const processGroup = process.platform !== "win32";
  const child = spawn(file, args, { ...options, detached: processGroup, stdio: "ignore", windowsHide: true });
  let termination: Promise<void> | undefined;
  const cancel = () => { termination ??= terminateProcessTree(child, { processGroup }); };
  cancellation.addEventListener("abort", cancel, { once: true });
  try {
    if (cancellation.aborted) cancel();
    const [code] = await once(child, "close", { signal: cancellation });
    cancellation.throwIfAborted();
    if (code !== 0) throw new LocalMineruError("failed");
  } catch (error) {
    signal?.throwIfAborted();
    if (deadline.aborted) throw new LocalMineruError("timeout");
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new LocalMineruError("missing");
    throw error;
  } finally {
    cancellation.removeEventListener("abort", cancel);
    await termination;
  }
};
