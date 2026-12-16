import { createHmac, randomBytes } from "node:crypto";
import { EnergyError } from "./energy-error.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import type { Context } from "./office-workbench-input.js";
import { projectRainfallLocality } from "./rainfall-locality.js";
import { checkedWeatherRequest, MissingWeatherCoverageError, type WeatherData, type WeatherDatabase, type WeatherRequest } from "./weather-database.js";
import { downloadHistoricalWeather } from "./weather-download.js";

type RequestedPeriod = { startDate?: string; endDate?: string };
export type ProjectWeatherOffer = WeatherRequest & { token: string };
type ProjectWeatherResult =
  | { status: "available"; request: WeatherRequest; data: WeatherData }
  | { status: "missing"; request: WeatherRequest; offer: ProjectWeatherOffer; message: string }
  | { status: "pending"; locality?: string; message: string };

const offerSecret = randomBytes(32);
const periodPattern = /(?<!\d)(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?:\s*日)?(?!\d)\s*(?:至|到|[~—–-])\s*(?:(\d{4})\s*[-/.年]\s*|次年\s*)(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?:\s*日)?(?!\d)/gu;

export function projectHeatingDates(value?: string): RequestedPeriod | undefined {
  const text = value?.normalize("NFKC").trim() ?? "";
  if (/待核|待填|未确认/u.test(text)) return;
  const [matched, other] = text.matchAll(periodPattern);
  if (!matched || other) return;
  const [, year, month, day, endYear, endMonth, endDay] = matched;
  const date = (y: string, m: string, d: string) => `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  return { startDate: date(year!, month!, day!), endDate: date(endYear ?? String(Number(year) + 1), endMonth!, endDay!) };
}

export class OfficeProjectWeather {
  constructor(private readonly folder: string, private readonly weather: WeatherDatabase,
    private readonly read: () => Promise<StoredEnergy>) {}

  private async target(period: RequestedPeriod): Promise<ProjectWeatherOffer | Extract<ProjectWeatherResult, { status: "pending" }>> {
    const { state } = await this.read();
    const { projectAddress, projectName, heatingPeriod } = state.values;
    const explicitlySelected = period.startDate !== undefined || period.endDate !== undefined;
    const unresolved = new Set(state.conflicts.filter(conflict => conflict.resolved === undefined).map(conflict => conflict.field));
    const locality = !unresolved.has("projectAddress") && (!unresolved.has("projectName") || projectAddress?.trim())
      ? projectRainfallLocality(projectAddress, projectName) : undefined;
    if (!locality) return { status: "pending", message: "请先在调研报告中填写并核对项目所在地。" };
    const dates = explicitlySelected ? period : unresolved.has("heatingPeriod") ? undefined : projectHeatingDates(heatingPeriod);
    if (!dates?.startDate || !dates.endDate) {
      if (explicitlySelected) throw new EnergyError("请同时填写气象数据的开始日期和结束日期。");
      return { status: "pending", locality, message: "请填写项目采暖期起止日期，或在此处选择要查询的日期范围。" };
    }
    let request: WeatherRequest;
    try { request = checkedWeatherRequest({ locality, startDate: dates.startDate, endDate: dates.endDate }); }
    catch (error) {
      if (explicitlySelected) throw error;
      return { status: "pending", locality, message: "调研报告中的采暖期日期无效，请核对起止日期。" };
    }
    const fields = [this.folder, request.locality, request.startDate, request.endDate, heatingPeriod ?? "", unresolved.has("heatingPeriod")];
    const token = createHmac("sha256", offerSecret).update(JSON.stringify(fields)).digest("hex");
    return { ...request, token };
  }

  async lookup(period: RequestedPeriod, signal: AbortSignal): Promise<ProjectWeatherResult> {
    signal.throwIfAborted();
    const target = await this.target(period);
    signal.throwIfAborted();
    if ("status" in target) return target;
    const { token, ...request } = target;
    try {
      return { status: "available", request, data: await this.weather.read(request, signal) };
    } catch (error) {
      if (!(error instanceof MissingWeatherCoverageError)) throw error;
      return { status: "missing", request, offer: { ...request, token }, message: "本地气象数据缺少该地点和日期范围的完整记录。" };
    }
  }

  async overview(period: RequestedPeriod, signal: AbortSignal) {
    const [items, lookup] = await Promise.all([this.weather.list(signal), this.lookup(period, signal)]);
    if (lookup.status === "pending") return { items, locality: lookup.locality, coverage: false, message: lookup.message };
    return { items, ...lookup.request, coverage: lookup.status === "available",
      ...(lookup.status === "missing" && { offer: lookup.offer, message: lookup.message }) };
  }

  list(signal?: AbortSignal) { return this.weather.list(signal); }

  async detail(id: string, date: string, signal: AbortSignal) {
    const { dataset, daily, hourly } = await this.weather.readDataset(id, date, date, signal);
    return { item: dataset, daily, hourly };
  }

  async downloadable(id: string, signal: AbortSignal) {
    const record = await this.weather.savedDataset(id, signal);
    return { name: "气温记录.json", bytes: Buffer.from(JSON.stringify(record, null, 2) + "\n") };
  }

  remove(id: string, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return this.weather.remove(id, ctx);
  }

  async acquire(offerToken: string, period: Required<RequestedPeriod>, ctx: Pick<Context, "signal" | "assertCurrent">,
    download = downloadHistoricalWeather) {
    const checked = async (): Promise<WeatherRequest> => {
      ctx.signal.throwIfAborted();
      await ctx.assertCurrent();
      const current = await this.target(period);
      if ("status" in current || current.token !== offerToken) {
        throw new EnergyError("项目所在地或采暖期已更新，请重新核对下载范围。", 409, "ENERGY_WEATHER_REQUEST_CHANGED");
      }
      ctx.signal.throwIfAborted();
      return { locality: current.locality, startDate: current.startDate, endDate: current.endDate };
    };
    const request = await checked();
    try { return await this.weather.read(request, ctx.signal); }
    catch (error) { if (!(error instanceof MissingWeatherCoverageError)) throw error; }
    const data = await download(request, ctx.signal);
    if (data.locality !== request.locality || data.startDate !== request.startDate || data.endDate !== request.endDate) {
      throw new EnergyError("气象数据的地点或日期与本次确认范围不符。", 502, "ENERGY_WEATHER_SOURCE");
    }
    await this.weather.save(data, { signal: ctx.signal, assertCurrent: async () => { await checked(); } });
    return this.weather.read(request, ctx.signal);
  }
}
