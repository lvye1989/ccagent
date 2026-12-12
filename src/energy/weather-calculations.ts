import { EnergyError } from "./energy-error.js";
import type { WeatherDailyTemperature, WeatherHourlyTemperature } from "./weather-database.js";

export type WeatherPeriod = { startDate: string; endDate: string };

const dayMs = 86_400_000;
const hourMs = 3_600_000;
const weatherDate = /^\d{4}-\d{2}-\d{2}$/u;

function dateTimestamp(date: string) {
  if (typeof date !== "string" || !weatherDate.test(date) || date < "1900-01-01") return NaN;
  const timestamp = Date.parse(date);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date ? timestamp : NaN;
}

export function weatherPeriodBounds({ startDate, endDate }: WeatherPeriod) {
  const startMs = dateTimestamp(startDate);
  const endMs = dateTimestamp(endDate);
  const days = (endMs - startMs) / dayMs + 1;
  if (!Number.isInteger(days) || days < 1 || days > 3660) {
    throw new EnergyError("气象日期须为有效的 YYYY-MM-DD，起止日均计入，单次最多 3,660 天。", 400, "ENERGY_WEATHER_PERIOD");
  }
  return { startMs, endMs, days };
}

export function weatherDayAt(startMs: number, index: number) {
  return new Date(startMs + dayMs * index).toISOString().slice(0, 10);
}

export function weatherHourAt(startMs: number, index: number) {
  return new Date(startMs + hourMs * index).toISOString().slice(0, 16);
}

export function validWeatherTemperature(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= -100 && value <= 100;
}

export function validateWeatherObservations(period: WeatherPeriod, daily: readonly WeatherDailyTemperature[], hourly: readonly WeatherHourlyTemperature[]) {
  const { startMs, days } = weatherPeriodBounds(period);
  // The timestamps are already in local standard time. Using UTC arithmetic here
  // enumerates those calendar labels without the process timezone changing them.
  if (daily.length !== days || hourly.length !== days * 24
    || daily.some((record, index) => record.date !== weatherDayAt(startMs, index) || !validWeatherTemperature(record.meanTempC))
    || hourly.some((record, index) => record.time !== weatherHourAt(startMs, index) || !validWeatherTemperature(record.tempC))) {
    throw new EnergyError("缺少完整的逐日日均或逐小时气温，或数据中存在重复、空值及无效气温。", 422, "ENERGY_WEATHER_COVERAGE");
  }
}

/** Each meter period includes its first and last local date. Do not double count boundary dates. */
export function calculateHeatingDegreeDays(daily: readonly WeatherDailyTemperature[], periods: readonly WeatherPeriod[], baseTemperatureC: number) {
  if (!validWeatherTemperature(baseTemperatureC)) {
    throw new EnergyError("请填写有效的采暖度日基准温度（℃）。", 400, "ENERGY_WEATHER_HDD");
  }
  if (!periods.length || periods.length > 366) {
    throw new EnergyError("请提供 1 至 366 个热表计量周期。", 400, "ENERGY_WEATHER_HDD");
  }
  const temperatures = new Map(daily.map(({ date, meanTempC }) => [date, meanTempC]));
  if (temperatures.size !== daily.length) {
    throw new EnergyError("逐日平均气温存在重复日期，请核对来源。", 422, "ENERGY_WEATHER_COVERAGE");
  }
  let previousEnd = -Infinity;
  return periods.map(period => {
    const { startMs, endMs, days } = weatherPeriodBounds(period);
    if (startMs <= previousEnd) throw new EnergyError("热表计量周期须按日期排序，起止日不能重叠。", 400, "ENERGY_WEATHER_HDD");
    previousEnd = endMs;
    let heatingDegreeDays = 0;
    for (let day = 0; day < days; day++) {
      const date = weatherDayAt(startMs, day);
      const temperature = temperatures.get(date);
      if (!validWeatherTemperature(temperature)) {
        throw new EnergyError(`${date} 缺少有效的逐日平均气温，无法计算该计量周期采暖度日数。`, 422, "ENERGY_WEATHER_COVERAGE");
      }
      heatingDegreeDays += Math.max(0, baseTemperatureC - temperature);
    }
    return { ...period, heatingDegreeDays: Number(heatingDegreeDays.toFixed(8)) };
  });
}

/** Match each hourly observation to the nearest bin center. */
export function calculateWeatherTemperatureBins(hourly: readonly WeatherHourlyTemperature[], binWidthC = 1) {
  if (!Number.isFinite(binWidthC) || binWidthC < 0.5 || binWidthC > 20) {
    throw new EnergyError("温度分档间隔须为 0.5 至 20℃。", 400, "ENERGY_WEATHER_BINS");
  }
  const hoursByCenter = new Map<number, number>();
  for (const { tempC } of hourly) {
    if (!validWeatherTemperature(tempC)) {
      throw new EnergyError("逐小时气温存在无效数值，无法统计温度分档。", 422, "ENERGY_WEATHER_COVERAGE");
    }
    const center = Number((Math.round(tempC / binWidthC) * binWidthC).toFixed(8));
    hoursByCenter.set(center, (hoursByCenter.get(center) ?? 0) + 1);
  }
  return [...hoursByCenter].sort(([left], [right]) => left - right).map(([temperatureC, hours]) => ({ temperatureC, hours }));
}
