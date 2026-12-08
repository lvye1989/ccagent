import { stat } from "node:fs/promises";
import path from "node:path";
import { readMergedEnv } from "./settings.js";
import { prepareToolTempEnvironment } from "./toolTemp.js";

export async function prepareShellEnvironment(cwd: string): Promise<NodeJS.ProcessEnv> {
  const settings: Record<string, string> = await readMergedEnv(cwd).catch(() => ({}));
  const temp = await prepareToolTempEnvironment();
  if (process.platform !== "win32") return { ...process.env, ...settings, ...temp };

  // Windows variable names are case insensitive. Node forwards only one spelling
  // when both Path and PATH are present, so apply the layers before spawning.
  const values = new Map<string, [string, string | undefined]>();
  const layers: readonly NodeJS.ProcessEnv[] = [process.env, settings, temp];
  for (const layer of layers) {
    for (const [name, value] of Object.entries(layer)) {
      const key = name.toUpperCase();
      values.set(key, [name, value]);
    }
  }

  const python = values.get("CCAGENT_PYTHON")?.[1]?.trim();
  if (python && path.isAbsolute(python) && path.basename(python).toLowerCase() === "python.exe" &&
      !/(?:^|[\\/])WindowsApps(?:[\\/]|$)/i.test(python) &&
      await stat(python).then(file => file.isFile() && file.size > 0, () => false)) {
    const directory = path.dirname(python);
    const inherited = (values.get("PATH")?.[1] ?? "").split(path.delimiter)
      .filter(value => value && path.normalize(value).toLowerCase() !== path.normalize(directory).toLowerCase());
    values.set("PATH", ["PATH", [directory, ...inherited].join(path.delimiter)]);
  }
  return Object.fromEntries(values.values());
}
