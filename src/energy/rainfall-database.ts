import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { projectRainfallLocality } from "./rainfall-locality.js";
import {
  parseRainfallRows, rainfallCityKey, rainfallDataSources, rainfallLocationMatch, readRainfall,
  type RainfallDataSource, type RainfallDay, type RainfallProfile,
} from "./rainwater-data.js";

type RainfallIdentity = {
  id: string;
  city: string;
  aliases: string[];
  location: string;
  label: string;
  sourceUrl?: string;
  kind: "bundled" | "installed" | "uploaded";
  uploadedAt?: string;
};

type RainfallYear = { year: number; days: number; mm: number; complete: boolean };
type RainfallItem = RainfallIdentity & {
  startDate: string;
  endDate: string;
  days: number;
  years: number[];
  completeYears: number[];
  hasOriginal?: true;
};
type RainfallOriginal = { name: string; base64: string };
type RainfallRecord = { identity: RainfallIdentity; observations: RainfallDay[]; annual: RainfallYear[]; original?: RainfallOriginal };
type RainfallStorage = { version: 1; records: RainfallRecord[] };
type RainfallRequest = { city: string; dailyRainCsv?: string; exactLocation?: boolean };
export type RainfallReader = Pick<RainfallDatabase, "read">;
type UploadContext = { signal: AbortSignal; assertCurrent: () => Promise<void> };
export type RainfallQuery = {
  query?: unknown;
  id?: unknown;
  year?: unknown;
  offset?: unknown;
  limit?: unknown;
};

const dayMs = 86_400_000;
const uploadLimit = 1024 * 1024;
const identifier = /^(?:bundled|installed|uploaded)-[a-f0-9]{64}$/u;
const bundledRecords = new Map<string, RainfallRecord>();

function datasetId(kind: RainfallIdentity["kind"], data: unknown) {
  return `${kind}-${createHash("sha256").update(JSON.stringify(data)).digest("hex")}`;
}

function textField(value: unknown, label: string, maxLength: number) {
  if (typeof value !== "string" || value.length > maxLength || !value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new EnergyError(`请填写有效的${label}。`, 400, "ENERGY_RAINFALL_INPUT");
  }
  return value.trim();
}

function readSourceUrl(value: unknown) {
  if (value === undefined || value === "") return undefined;
  const text = textField(value, "数据来源链接", 500);
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new EnergyError("降水数据来源链接应使用 HTTP 或 HTTPS。", 400, "ENERGY_RAINFALL_INPUT");
  }
  return url.href;
}

function rainfallAnnual(observations: RainfallDay[]): RainfallYear[] {
  const years = new Map<number, RainfallYear>();
  for (const { date, mm } of observations) {
    const year = Number(date.slice(0, 4));
    const annual = years.get(year) ?? { year, days: 0, mm: 0, complete: false };
    annual.days++;
    annual.mm += mm;
    if (!Number.isFinite(annual.mm)) throw new EnergyError(`${year} 年降水总量超出可处理范围。`, 400, "ENERGY_RAINFALL_INPUT");
    years.set(year, annual);
  }
  return [...years.values()].map(annual => ({
    ...annual,
    complete: annual.days === (Date.UTC(annual.year + 1, 0, 1) - Date.UTC(annual.year, 0, 1)) / dayMs,
  }));
}

function rainfallItem({ identity, observations, annual, original }: RainfallRecord): RainfallItem {
  return {
    ...identity, aliases: [...identity.aliases],
    startDate: observations[0]!.date,
    endDate: observations.at(-1)!.date,
    days: observations.length,
    years: annual.map(row => row.year),
    completeYears: annual.filter(row => row.complete).map(row => row.year),
    ...(original && { hasOriginal: true }),
  };
}

function builtInId({ kind, city, location, label, sourceUrl }: RainfallDataSource) {
  return datasetId(kind, { city, location, label, sourceUrl });
}

async function sourceRecord(source: RainfallDataSource, signal?: AbortSignal) {
  const { city, aliases, location, label, sourceUrl, kind } = source;
  const id = builtInId(source);
  const cached = kind === "bundled" ? bundledRecords.get(id) : undefined;
  if (cached) return cached;
  const { days: observations } = await source.read(signal);
  const record = { identity: { id, city, aliases, location, label, sourceUrl, kind },
    observations, annual: rainfallAnnual(observations) };
  if (kind === "bundled") bundledRecords.set(id, record);
  return record;
}

function containsText(identity: Pick<RainfallIdentity, "city" | "aliases" | "location" | "label">, term: string) {
  return !term || rainfallLocationMatch(identity, term) > 0 ||
    [identity.city, ...identity.aliases, identity.location, identity.label].some(value => rainfallCityKey(value).includes(term));
}

function queryInteger(value: unknown, label: string, min: number, max: number) {
  if (value === undefined || value === null || value === "") return undefined;
  const number = typeof value === "string" && /^\d+$/u.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new EnergyError(`${label}须在 ${min} 至 ${max} 之间。`, 400, "ENERGY_RAINFALL_QUERY");
  }
  return number;
}

function newestCompleteYears(records: RainfallYear[]) {
  const complete = records.filter(({ complete }) => complete).map(({ year }) => year);
  const last = complete.at(-1);
  if (last === undefined) return [];
  let index = complete.length - 1;
  while (index > 0 && complete[index - 1] === complete[index]! - 1) index--;
  return complete.slice(index);
}

/** The national data pack is the read-only catalog seed. Uploads are stored per account and workspace. */
export class MissingRainfallCoverageError extends Error {}

// The project worker can have several open tasks sharing one account database.
// Keep one immutable read snapshot per process. Atomic replacements change the fingerprint.
let recentCatalog: { file: string; fingerprint: string; reading: Promise<RainfallStorage> } | undefined;

async function readCatalog(file: string): Promise<RainfallStorage> {
  const stored = JSON.parse(await readFile(file, "utf8")) as RainfallStorage;
  if (stored.version !== 1 || !Array.isArray(stored.records)) throw new Error("Invalid rainfall catalog");
  return stored;
}

export class RainfallDatabase {
  constructor(private readonly file: string, private readonly workspace: string) {}

  private async storage(signal?: AbortSignal): Promise<RainfallStorage> {
    try {
      signal?.throwIfAborted();
      const info = await stat(this.file, { bigint: true });
      const fingerprint = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
      if (recentCatalog?.file !== this.file || recentCatalog.fingerprint !== fingerprint) {
        const reading = readCatalog(this.file);
        recentCatalog = { file: this.file, fingerprint, reading };
        reading.catch(() => { if (recentCatalog?.reading === reading) recentCatalog = undefined; });
      }
      const stored = await recentCatalog.reading;
      signal?.throwIfAborted();
      return stored;
    } catch (error) {
      signal?.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, records: [] };
      throw new EnergyError("无法读取已上传的降水数据。", 500, "ENERGY_RAINFALL_STORAGE");
    }
  }

  async query(input: RainfallQuery = {}, signal?: AbortSignal) {
    const [sources, stored] = await Promise.all([rainfallDataSources(this.workspace, signal), this.storage(signal)]);
    const year = queryInteger(input.year, "年份", 1000, 9999);
    if (input.id === undefined || input.id === null || input.id === "") {
      const term = input.query === undefined || input.query === null || input.query === ""
        ? "" : rainfallCityKey(textField(input.query, "降水搜索词", 160));
      const builtIn = await Promise.all(sources.filter(source => containsText(source, term)).map(source => sourceRecord(source, signal)));
      const uploaded = stored.records.filter(({ identity }) => containsText(identity, term)).slice().reverse();
      const items = [...uploaded, ...builtIn].map(rainfallItem);
      return { items: year === undefined ? items : items.filter(item => item.years.includes(year)) };
    }
    const { id } = input;
    if (typeof id !== "string" || !identifier.test(id)) throw new EnergyError("降水数据编号无效。", 400, "ENERGY_RAINFALL_QUERY");
    const offset = queryInteger(input.offset, "起始位置", 0, Number.MAX_SAFE_INTEGER) ?? 0;
    const limit = queryInteger(input.limit, "每页行数", 1, 366) ?? 31;
    const source = sources.find(item => builtInId(item) === id);
    const record = stored.records.find(item => item.identity.id === id) ?? (source && await sourceRecord(source, signal));
    if (!record) throw new EnergyError("降水数据不存在。", 404, "ENERGY_RAINFALL_NOT_FOUND");
    const observations = year === undefined ? record.observations
      : record.observations.filter(({ date }) => date.startsWith(String(year)));
    return { item: rainfallItem(record), days: structuredClone(observations.slice(offset, offset + limit)), annual: structuredClone(record.annual),
      offset, totalDays: observations.length };
  }

  async downloadable(id: string, signal: AbortSignal) {
    if (!identifier.test(id)) throw new EnergyError("降水数据编号无效。", 400, "ENERGY_RAINFALL_QUERY");
    const record = (await this.storage(signal)).records.find(item => item.identity.id === id);
    if (record?.original) return { name: record.original.name, bytes: Buffer.from(record.original.base64, "base64") };
    const source = record ? undefined : (await rainfallDataSources(this.workspace, signal)).find(item => builtInId(item) === id);
    const observations = record?.observations ?? (source && (await sourceRecord(source, signal)).observations);
    if (!observations) throw new EnergyError("降水数据不存在。", 404, "ENERGY_RAINFALL_NOT_FOUND");
    return { name: "逐日降水记录.csv", bytes: Buffer.from(`date,mm\n${observations.map(day => `${day.date},${day.mm}`).join("\n")}\n`) };
  }

  async remove(id: string, { signal, assertCurrent }: UploadContext) {
    if (!identifier.test(id)) throw new EnergyError("降水数据编号无效。", 400, "ENERGY_RAINFALL_QUERY");
    if (!id.startsWith("uploaded-")) throw new EnergyError("随平台提供或安装的降水数据不能删除。", 403, "ENERGY_RAINFALL_READ_ONLY");
    return withFileTransaction(this.file, async () => {
      const stored = await this.storage(signal);
      const remaining = stored.records.filter(record => record.identity.id !== id);
      if (remaining.length === stored.records.length) throw new EnergyError("降水数据不存在。", 404, "ENERGY_RAINFALL_NOT_FOUND");
      await assertCurrent();
      signal.throwIfAborted();
      await writeJsonAtomically(this.file, { version: 1, records: remaining });
      if (recentCatalog?.file === this.file) recentCatalog = undefined;
      return { deleted: true };
    });
  }

  async upload(body: Record<string, unknown>, { signal, assertCurrent }: UploadContext): Promise<{ item: RainfallItem }> {
    const city = textField(body.city, "城市或区县", 120);
    const location = textField(body.location, "测站或数据覆盖地点", 160);
    const label = textField(body.label, "数据来源名称", 200);
    const sourceUrl = readSourceUrl(body.sourceUrl);
    const inputAliases = body.aliases ?? [];
    if (!Array.isArray(inputAliases) || inputAliases.length > 30) {
      throw new EnergyError("地名别称须为不超过 30 个名称的列表。", 400, "ENERGY_RAINFALL_INPUT");
    }
    const aliases = inputAliases.map(alias => textField(alias, "地名别称", 120));
    let original: RainfallOriginal | undefined;
    let csv: unknown = body.csv;
    if (body.fileData !== undefined || body.fileName !== undefined) {
      const name = textField(body.fileName, "CSV 文件名", 255);
      const base64 = body.fileData;
      if (csv !== undefined || typeof base64 !== "string" || base64.length > Math.ceil(uploadLimit / 3) * 4 ||
        !/^[^/\\]+\.csv$/iu.test(name)) {
        throw new EnergyError("请上传不超过 1 MB 的逐日降水 CSV。", 400, "ENERGY_RAINFALL_INPUT");
      }
      const bytes = Buffer.from(base64, "base64");
      if (!bytes.length || bytes.byteLength > uploadLimit || bytes.toString("base64") !== base64) {
        throw new EnergyError("降水 CSV 文件内容无效。", 400, "ENERGY_RAINFALL_INPUT");
      }
      original = { name, base64 };
      csv = new TextDecoder().decode(bytes);
    }
    if (typeof csv !== "string" || !original && Buffer.byteLength(csv, "utf8") > uploadLimit) {
      throw new EnergyError("请上传不超过 1 MB 的逐日降水 CSV。", 400, "ENERGY_RAINFALL_INPUT");
    }
    let observations: RainfallDay[];
    try { observations = parseRainfallRows(csv); }
    catch (error) { throw new EnergyError((error as Error).message, 400, "ENERGY_RAINFALL_INPUT"); }
    const annual = rainfallAnnual(observations);
    const key = rainfallCityKey(city);
    for (const source of await rainfallDataSources(this.workspace, signal)) {
      const names = [source.city, ...source.aliases];
      if (names.some(name => rainfallCityKey(name) === key)) aliases.push(...names);
    }
    const names = [...new Map(aliases.map(alias => [rainfallCityKey(alias), alias])).values()]
      .filter(alias => rainfallCityKey(alias) !== key);
    const descriptor = { city, aliases: names, location, label, sourceUrl };
    const id = datasetId("uploaded", { descriptor, observations });
    return withFileTransaction(this.file, async () => {
      const stored = await this.storage(signal);
      await assertCurrent();
      signal.throwIfAborted();
      const existing = stored.records.find(record => record.identity.id === id);
      if (existing && (existing.original || !original)) return { item: rainfallItem(existing) };
      const record: RainfallRecord = existing ? { ...existing, original } :
        { identity: { ...descriptor, id, kind: "uploaded", uploadedAt: new Date().toISOString() }, observations, annual, ...(original && { original }) };
      const records = existing ? stored.records.map(item => item === existing ? record : item) : [...stored.records, record];
      await writeJsonAtomically(this.file, { version: 1, records });
      if (recentCatalog?.file === this.file) recentCatalog = undefined;
      return { item: rainfallItem(record) };
    });
  }

  read(input: RainfallRequest, signal?: AbortSignal) {
    return RainfallDatabase.resolve(input, this.workspace, signal, () => this.storage(signal));
  }

  // Unscoped tools may use a CSV or a workspace pack, never an account's uploaded records.
  static workspaceReader(workspace: string): RainfallReader {
    return { read: (input, signal) => RainfallDatabase.resolve(input, workspace, signal) };
  }

  private static async resolve(input: RainfallRequest, workspace: string, signal?: AbortSignal,
    load?: () => Promise<RainfallStorage>): Promise<RainfallProfile> {
    if (input.dailyRainCsv?.trim()) {
      const profile = await readRainfall(input, workspace, signal);
      return { ...profile, datasetId: `csv-${createHash("sha256").update(JSON.stringify(profile)).digest("hex")}` };
    }
    const city = input.city.trim();
    if (!city) throw new Error("请填写项目城市或区县。");
    const [sources, stored] = await Promise.all([rainfallDataSources(workspace, signal), load?.() ?? { records: [] }]);
    const keyLength = rainfallCityKey(city).length;
    const match = (site: { city: string; aliases: string[] }) => {
      const score = rainfallLocationMatch(site, city);
      return input.exactLocation && score !== keyLength ? 0 : score;
    };
    const builtIn = sources.map(source => ({ source, match: match(source) }))
      .filter(({ match }) => match > 0).sort((left, right) => right.match - left.match)[0];
    const uploaded = stored.records.slice().reverse().map(record => ({
      record, match: match(record.identity), years: newestCompleteYears(record.annual),
    })).filter(({ match, years }) => match > 0 && years.length > 0)
      .sort((left, right) => right.match - left.match || right.years.at(-1)! - left.years.at(-1)!)[0];
    if (uploaded && (!builtIn || uploaded.match >= builtIn.match)) {
      const { record, years } = uploaded;
      const { id: datasetId, label, location, sourceUrl } = record.identity;
      const first = `${years[0]}-01-01`;
      const last = `${years.at(-1)}-12-31`;
      return { label, location, sourceUrl, datasetId, years, days: record.observations.filter(({ date }) => date >= first && date <= last).map(day => ({ ...day })) };
    }
    if (builtIn) return { ...await builtIn.source.read(signal), datasetId: builtInId(builtIn.source) };
    if (stored.records.some(({ identity }) => match(identity) > 0)) {
      throw new MissingRainfallCoverageError(`${city} 的降水数据库记录没有完整日序列的年份，请补齐逐日数据后再模拟。`);
    }
    throw new MissingRainfallCoverageError(`离线降雨数据包未覆盖 ${city}，请填写已覆盖的地区名称，或导入该项目的逐日降雨 CSV。`);
  }
}

export function projectRainfallRequest({ city, dailyRainCsv }: RainfallRequest): RainfallRequest {
  const locality = projectRainfallLocality(city);
  return { city: locality ?? city, ...(locality && { exactLocation: true }), ...(dailyRainCsv && { dailyRainCsv }) };
}
