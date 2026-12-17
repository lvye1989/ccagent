import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { calculateHeatSourceComparison, heatSourceComparisonSchema } from "./heat-source-comparison.js";
import { confirmedToolRun, validateOfficeToolNumbers } from "./office-tool-runtime.js";
import type { Context } from "./office-workbench-input.js";

type TaskContext = Pick<Context, "signal" | "assertCurrent">;
const updateSchema = z.strictObject({
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
  enabled: z.boolean(), input: heatSourceComparisonSchema.optional(),
});
const storedSchema = z.strictObject({
  schemaVersion: z.literal(1), revision: z.number().int().positive(), enabled: z.boolean(),
  input: heatSourceComparisonSchema.nullable(), savedAt: z.string().datetime(),
});
type Stored = z.infer<typeof storedSchema>;
const maxBytes = 1024 * 1024;
const invalid = () => new EnergyError("热源比选记录无效，请检查当前任务的存储文件。", 409, "ENERGY_HEAT_SOURCE_STORAGE");
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

async function checkScope(ctx: TaskContext) {
  ctx.signal.throwIfAborted();
  await ctx.assertCurrent();
  ctx.signal.throwIfAborted();
}

// Persist only the validated inputs. The client never supplies the computed scenario results.
function snapshot(record: Stored | null, saving = false) {
  try {
    return {
      revision: record?.revision ?? 0, enabled: record?.enabled ?? false, input: record?.input ?? null,
      result: record?.input ? calculateHeatSourceComparison(record.input) : null, savedAt: record?.savedAt ?? null,
    };
  } catch (error) {
    if (error instanceof RangeError) {
      if (!saving) throw invalid();
      throw new EnergyError(error.message, 422, "ENERGY_HEAT_SOURCE_INPUT");
    }
    throw error;
  }
}

export class OfficeHeatSourceComparison {
  private readonly file: string;
  constructor(private readonly folder: string, private readonly archiveDirectory?: string) {
    // The legacy and named tasks both own their schemes directory. Portfolio records use UUID filenames.
    this.file = path.join(folder, "schemes", "heat-source-comparison.json");
  }

  private async checkPaths() {
    for (const directory of [this.folder, path.dirname(this.file)]) {
      const info = await lstat(directory).catch(error => { if (!missing(error)) throw error; });
      if (!info) return;
      if (!info.isDirectory() || info.isSymbolicLink()) throw invalid();
    }
    const sentinel = await lstat(this.file + ".transaction").catch(error => { if (!missing(error)) throw error; });
    if (sentinel && (!sentinel.isFile() || sentinel.nlink !== 1 || sentinel.isSymbolicLink())) throw invalid();
  }

  private async load(signal: AbortSignal): Promise<Stored | null> {
    const info = await lstat(this.file).catch(error => { if (!missing(error)) throw error; });
    if (!info) return null;
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > maxBytes) throw invalid();
    const raw = await readFile(this.file, { encoding: "utf8", signal });
    try { return storedSchema.parse(JSON.parse(raw)); }
    catch { throw invalid(); }
  }

  async read(ctx: TaskContext) {
    await checkScope(ctx);
    await this.checkPaths();
    const result = snapshot(await this.load(ctx.signal));
    await checkScope(ctx);
    return result;
  }

  async save(body: unknown, ctx: TaskContext) {
    const submitted = body !== null && typeof body === "object" && Object.hasOwn(body, "input");
    const run = confirmedToolRun("heat-source-comparison", ctx.signal, this.archiveDirectory);
    try {
      await checkScope(ctx);
      const parsed = updateSchema.safeParse(body);
      if (!parsed.success) {
        const details = parsed.error.issues.slice(0, 3).map(issue =>
          [issue.path.join("."), issue.message.slice(0, 200)].filter(Boolean).join(" "));
        throw new EnergyError("请核对热源比选参数。" + details.join("，"), 422, "ENERGY_HEAT_SOURCE_INPUT");
      }
      await this.checkPaths();
      const saved = await withFileTransaction(this.file, async () => {
        await checkScope(ctx);
        const previous = await this.load(ctx.signal);
        const { revision, enabled, input } = parsed.data;
        if ((previous?.revision ?? 0) !== revision) {
          throw new EnergyError("热源比选已更新，请重新加载后再保存。", 409, "ENERGY_HEAT_SOURCE_REVISION");
        }
        const next: Stored = { schemaVersion: 1, revision: revision + 1, enabled,
          input: input ?? previous?.input ?? null, savedAt: new Date().toISOString() };
        const result = input ? await run.calculate(() => {
          const comparison = snapshot(next, true);
          run.validate(() => validateOfficeToolNumbers(comparison.result));
          return comparison;
        }) : snapshot(next);
        if (Buffer.byteLength(JSON.stringify(next, null, 2)) + 1 > maxBytes) {
          throw new EnergyError("热源比选参数过多，请减少工况后重试。", 413, "ENERGY_HEAT_SOURCE_LIMIT");
        }
        await checkScope(ctx);
        await writeJsonAtomically(this.file, next);
        return result;
      });
      if (submitted) await run.finish("completed");
      return saved;
    } catch (error) {
      if (submitted) await run.fail(error);
      throw error;
    }
  }
}
