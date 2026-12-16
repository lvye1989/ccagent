import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { exactRainfallLocality, stripRainfallAdminSuffix } from "./rainfall-provider-utils.js";
import { validateWeatherObservations, weatherPeriodBounds, type WeatherPeriod } from "./weather-calculations.js";

export const weatherTimezone = "Asia/Shanghai";

export type WeatherRequest = WeatherPeriod & { locality: string };
export type WeatherDailyTemperature = { date: string; meanTempC: number };
export type WeatherHourlyTemperature = { time: string; tempC: number };

const metadataSchema = z.strictObject({
  locality: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  timezone: z.literal(weatherTimezone),
  label: z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/u),
  sourceUrl: z.string().max(2000).refine(value => {
    try {
      const url = new URL(value);
      return /^https?:$/u.test(url.protocol) && !url.username && !url.password && !url.hash
        && ![...url.searchParams.keys()].some(key => /^(?:api[_-]?key|token|key|access_token|authorization)$/iu.test(key));
    } catch { return false; }
  }),
  downloadedAt: z.iso.datetime(),
});
const idPattern = /^weather-[a-f\d]{64}$/u;
const seriesSchema = z.strictObject({
  daily: z.array(z.strictObject({ date: z.string(), meanTempC: z.number() })).max(3660),
  hourly: z.array(z.strictObject({ time: z.string(), tempC: z.number() })).max(3660 * 24),
});
const storageSchema = z.strictObject({
  version: z.literal(1),
  records: z.array(seriesSchema.extend({ dataset: metadataSchema.extend({ id: z.string().regex(idPattern) }) })),
});

type WeatherStorage = z.infer<typeof storageSchema>;
type WeatherSeries = z.infer<typeof seriesSchema>;
export type WeatherDatasetInput = z.infer<typeof metadataSchema> & WeatherSeries;
export type WeatherData = WeatherStorage["records"][number];
export type WeatherDatasetMetadata = WeatherData["dataset"];
type WeatherWriteContext = { signal?: AbortSignal; assertCurrent?: () => Promise<void> };

export class MissingWeatherCoverageError extends EnergyError {
  constructor({ locality, startDate, endDate }: WeatherRequest) {
    super(`本地气象数据缺少「${locality}」${startDate} 至 ${endDate} 的完整逐日日均和逐小时记录。`,
      404, "ENERGY_WEATHER_MISSING");
  }
}

export function checkedWeatherRequest(request: WeatherRequest): WeatherRequest {
  const { startDate, endDate } = request;
  weatherPeriodBounds({ startDate, endDate });
  try {
    const { name, qualifiers } = exactRainfallLocality(request.locality);
    const parts = [...qualifiers, name];
    const separator = parts.some(part => stripRainfallAdminSuffix(part) === part) ? " " : "";
    const locality = parts.join(separator);
    return { locality, startDate, endDate };
  } catch {
    throw new EnergyError("请填写中国城市或区县名称。同名地点可加省市限定。", 400, "ENERGY_WEATHER_LOCALITY");
  }
}

function covers(dataset: WeatherDatasetMetadata, period: WeatherPeriod) {
  return dataset.startDate <= period.startDate && dataset.endDate >= period.endDate;
}

function sliceWeather(record: WeatherData, period: WeatherPeriod): WeatherData {
  const { dataset, daily, hourly } = record;
  const { days: skip } = weatherPeriodBounds({ startDate: dataset.startDate, endDate: period.startDate });
  const { days: count } = weatherPeriodBounds(period);
  const offset = skip - 1;
  const selection = { dataset, daily: daily.slice(offset, offset + count), hourly: hourly.slice(offset * 24, (offset + count) * 24) };
  validateWeatherObservations(period, selection.daily, selection.hourly);
  return selection;
}

export class WeatherDatabase {
  constructor(private readonly file: string) {}

  private async storage(signal?: AbortSignal): Promise<WeatherStorage> {
    try {
      const stored = storageSchema.parse(JSON.parse(await readFile(this.file, { encoding: "utf8", signal })));
      signal?.throwIfAborted();
      return stored;
    } catch (error) {
      signal?.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, records: [] };
      throw new EnergyError("无法读取本地气象数据。", 500, "ENERGY_WEATHER_STORAGE");
    }
  }

  async list(signal?: AbortSignal): Promise<WeatherDatasetMetadata[]> {
    return (await this.storage(signal)).records.map(record => record.dataset).reverse();
  }

  async read(request: WeatherRequest, signal?: AbortSignal): Promise<WeatherData> {
    const target = checkedWeatherRequest(request);
    const { records } = await this.storage(signal);
    const record = records.reverse().find(({ dataset }) => dataset.locality === target.locality && covers(dataset, target));
    if (!record) throw new MissingWeatherCoverageError(target);
    return sliceWeather(record, target);
  }

  async readDataset(id: string, startDate: string, endDate: string, signal?: AbortSignal): Promise<WeatherData> {
    const period = { startDate, endDate };
    if (!idPattern.test(id)) throw new EnergyError("气象数据编号无效。", 400, "ENERGY_WEATHER_QUERY");
    weatherPeriodBounds(period);
    const record = await this.savedDataset(id, signal);
    if (!covers(record.dataset, period)) throw new MissingWeatherCoverageError({ ...period, locality: record.dataset.locality });
    return sliceWeather(record, period);
  }

  async savedDataset(id: string, signal?: AbortSignal): Promise<WeatherData> {
    if (!idPattern.test(id)) throw new EnergyError("气象数据编号无效。", 400, "ENERGY_WEATHER_QUERY");
    const record = (await this.storage(signal)).records.find(({ dataset }) => dataset.id === id);
    if (!record) throw new EnergyError("气象数据记录不存在。", 404, "ENERGY_WEATHER_NOT_FOUND");
    return record;
  }

  async remove(id: string, { signal, assertCurrent }: WeatherWriteContext) {
    if (!idPattern.test(id)) throw new EnergyError("气象数据编号无效。", 400, "ENERGY_WEATHER_QUERY");
    return withFileTransaction(this.file, async () => {
      const stored = await this.storage(signal);
      const records = stored.records.filter(record => record.dataset.id !== id);
      if (records.length === stored.records.length) throw new EnergyError("气象数据记录不存在。", 404, "ENERGY_WEATHER_NOT_FOUND");
      await assertCurrent?.();
      signal?.throwIfAborted();
      await writeJsonAtomically(this.file, { version: 1, records });
      return { deleted: true };
    });
  }

  async save(input: WeatherDatasetInput, { signal, assertCurrent }: WeatherWriteContext = {}): Promise<WeatherDatasetMetadata> {
    const { daily, hourly, ...rawMetadata } = input;
    const target = checkedWeatherRequest(rawMetadata);
    const metadata = metadataSchema.safeParse({ ...rawMetadata, ...target });
    const series = seriesSchema.safeParse({ daily, hourly });
    if (!metadata.success || !series.success) {
      throw new EnergyError("气象数据的来源、时区、坐标或观测记录格式无效。", 422, "ENERGY_WEATHER_DATA");
    }
    validateWeatherObservations(target, series.data.daily, series.data.hourly);
    const { downloadedAt, ...identity } = metadata.data;
    const id = `weather-${createHash("sha256").update(JSON.stringify([identity, series.data])).digest("hex")}`;
    return withFileTransaction(this.file, async () => {
      const stored = await this.storage(signal);
      await assertCurrent?.();
      signal?.throwIfAborted();
      const existing = stored.records.find(record => record.dataset.id === id);
      if (existing) return existing.dataset;
      const dataset = { ...identity, downloadedAt, id };
      await writeJsonAtomically(this.file, { version: 1, records: [...stored.records, { dataset, ...series.data }] });
      return dataset;
    });
  }
}
