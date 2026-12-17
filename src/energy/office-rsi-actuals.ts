import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { mvDateSchema, mvIdentifierSchema, mvMagnitudeSchema } from "./mv-meter-import.js";
import type { OfficePortfolioContext } from "./office-portfolio-review.js";
import type { OfficeProjectExecution } from "./office-project-execution.js";
import { rsiDigest } from "./office-rsi-journal.js";

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/u);
const request = z.strictObject({
  origin: z.literal("actual"), id: z.uuid(), fingerprint,
  metric: z.enum(["netBenefit", "cashReceived"]),
  amount: mvMagnitudeSchema.multipleOf(0.01), sourceDate: mvDateSchema, sourceRef: mvIdentifierSchema,
}).refine(row => row.metric !== "cashReceived" || row.amount >= 0);
const entry = request.safeExtend({
  schemeId: z.uuid(), schemeFingerprint: fingerprint, candidateId: mvIdentifierSchema,
  periodStart: mvDateSchema, periodEnd: mvDateSchema, currency: z.literal("CNY"),
  verifiedBy: mvIdentifierSchema, recordedAt: z.iso.datetime(),
});
type Actual = z.infer<typeof entry>;
type Meter = Awaited<ReturnType<OfficeProjectExecution["readSettlement"]>>;
const ledger = z.strictObject({ schemaVersion: z.literal(1), rows: z.array(entry).min(1).max(2), checksum: fingerprint });
const broken = () => new EnergyError("实际收益记录或签认版本校验失败，请核对原始凭证。", 409, "ENERGY_ACTUAL_LEDGER");

// Reporting dates in the contract energy workspace are civil dates in China.
export function reportingDay(date = new Date()) {
  return new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

function binding(meter: Meter) {
  return { id: meter.id, fingerprint: meter.recordFingerprint, schemeId: meter.schemeId,
    schemeFingerprint: meter.schemeFingerprint, candidateId: meter.candidateId,
    periodStart: meter.result.periodStart, periodEnd: meter.result.periodEnd };
}

// One final, evidenced value per metric per signed period. Never infer either value
// from the forecast, settlement calculation or another metric.
export class OfficeFinancialActuals {
  constructor(private readonly directory: string, private readonly signed: (id: string) => Promise<Meter>) {}

  private file(id: string) { return path.join(this.directory, z.uuid().parse(id) + ".actuals.json"); }

  async read(meter: Meter): Promise<Actual[]> {
    const file = this.file(meter.id);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 32768) throw broken();
      const { rows, checksum } = ledger.parse(JSON.parse(await readFile(file, "utf8")));
      const expected = binding(meter);
      if (!meter.approval || meter.result.status !== "ready" || rsiDigest(rows) !== checksum ||
          new Set(rows.map(row => row.metric)).size !== rows.length ||
          rows.some(row => (Object.keys(expected) as (keyof typeof expected)[]).some(key => row[key] !== expected[key]) ||
            row.sourceDate < expected.periodEnd || row.sourceDate > reportingDay(new Date(row.recordedAt)) ||
            Date.parse(row.recordedAt) < Date.parse(meter.approval!.approvedAt) || Date.parse(row.recordedAt) > Date.now())) throw broken();
      return rows;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw broken();
    }
  }

  async record(input: unknown, context: OfficePortfolioContext) {
    const parsed = request.safeParse(input), actor = mvIdentifierSchema.safeParse(context.actor);
    if (!parsed.success || !actor.success) {
      throw new EnergyError("请登记真实财务凭证、日期和金额，金额最多两位小数，回款不能为负。", 400, "ENERGY_ACTUAL_INPUT");
    }
    const value = parsed.data, file = this.file(value.id);
    const guard = async () => {
      context.signal?.throwIfAborted();
      await context.assertCurrent?.();
      context.signal?.throwIfAborted();
    };
    return withFileTransaction(file, async () => {
      await guard();
      const meter = await this.signed(value.id);
      if (!meter.approval || meter.recordFingerprint !== value.fingerprint || meter.result.status !== "ready") {
        throw new EnergyError("请刷新并选择已签认的结算版本。", 409, "ENERGY_ACTUAL_VERSION");
      }
      if (value.sourceDate < meter.result.periodEnd || value.sourceDate > reportingDay()) {
        throw new EnergyError("凭证日期不能早于结算期末或晚于今天。", 400, "ENERGY_ACTUAL_DATE");
      }
      const rows = await this.read(meter);
      const previous = rows.find(row => row.metric === value.metric);
      if (previous && (previous.amount !== value.amount || previous.sourceDate !== value.sourceDate || previous.sourceRef !== value.sourceRef)) {
        throw new EnergyError("本期该项已登记，不能重复入账或覆盖原始凭证。", 409, "ENERGY_ACTUAL_CONFLICT");
      }
      const next = previous ?? entry.parse({ ...value, ...binding(meter), currency: "CNY",
        verifiedBy: actor.data, recordedAt: new Date().toISOString() });
      await guard();
      if (!previous) {
        rows.push(next);
        await writeJsonAtomically(file, { schemaVersion: 1, rows, checksum: rsiDigest(rows) });
      }
      return next;
    });
  }
}
