import { EnergyError } from "./energy-error.js";
import { resolvePlace } from "./rainfall-download.js";
import { exactRainfallLocality, fetchRainfallJson } from "./rainfall-provider-utils.js";
import { validWeatherTemperature, weatherDayAt, weatherHourAt, weatherPeriodBounds } from "./weather-calculations.js";
import { checkedWeatherRequest, weatherTimezone, type WeatherDatasetInput, type WeatherRequest } from "./weather-database.js";

const archiveApi = "https://archive-api.open-meteo.com/v1/archive";
const customerArchiveHost = "customer-archive-api.open-meteo.com";
const historicalModel = "era5_land";
const modelStartDate = "1950-01-01";
export const WEATHER_DOWNLOAD_TIMEOUT_MS = 60_000;

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function convertTemperatureResponse(response: Record<string, unknown>, target: WeatherRequest) {
  const makeInvalid = () => new EnergyError("气象接口缺少完整的北京时间逐日日均气温或逐小时气温（℃）。请核对日期和数据源覆盖。", 502, "ENERGY_WEATHER_DATA");
  if (response.timezone !== weatherTimezone || response.utc_offset_seconds !== 28_800) throw makeInvalid();
  const dailyUnits = object(response.daily_units);
  const hourlyUnits = object(response.hourly_units);
  if (dailyUnits?.temperature_2m_mean !== "°C" || hourlyUnits?.temperature_2m !== "°C") throw makeInvalid();
  const daily = object(response.daily);
  const hourly = object(response.hourly);
  const { startMs, days } = weatherPeriodBounds(target);
  const dates = daily?.time;
  const dailyTemperatures = daily?.temperature_2m_mean;
  const times = hourly?.time;
  const hourlyTemperatures = hourly?.temperature_2m;
  if (!Array.isArray(dates) || !Array.isArray(dailyTemperatures) || dates.length !== days || dailyTemperatures.length !== days
    || !Array.isArray(times) || !Array.isArray(hourlyTemperatures) || times.length !== days * 24 || hourlyTemperatures.length !== days * 24) {
    throw makeInvalid();
  }
  return {
    daily: dates.map((date, index) => {
      const meanTempC = dailyTemperatures[index];
      if (typeof date !== "string" || date !== weatherDayAt(startMs, index) || !validWeatherTemperature(meanTempC)) throw makeInvalid();
      return { date, meanTempC };
    }),
    hourly: times.map((time, index) => {
      const tempC = hourlyTemperatures[index];
      if (typeof time !== "string" || time !== weatherHourAt(startMs, index) || !validWeatherTemperature(tempC)) throw makeInvalid();
      return { time, tempC };
    }),
  };
}

/** Only call after the user confirms a lookup for this location and date range. */
export async function downloadHistoricalWeather(request: WeatherRequest, signal?: AbortSignal, fetcher: typeof fetch = fetch,
  apiKey = process.env.OPEN_METEO_API_KEY ?? ""): Promise<WeatherDatasetInput> {
  signal?.throwIfAborted();
  const target = checkedWeatherRequest(request);
  if (target.startDate < modelStartDate) {
    throw new EnergyError("当前历史气象源 ERA5-Land 自 1950 年起提供数据，请核对采暖期。", 422, "ENERGY_WEATHER_PERIOD");
  }
  const timeout = AbortSignal.timeout(WEATHER_DOWNLOAD_TIMEOUT_MS);
  const downloadSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const place = await resolvePlace(exactRainfallLocality(target.locality), fetcher, downloadSignal, { interactive: true }).catch(error => {
    signal?.throwIfAborted();
    if (error instanceof EnergyError && error.code === "ENERGY_RAINFALL_AMBIGUOUS") {
      throw new EnergyError("存在同名地点，请在调研报告补充所在省市后重新确认。", 409, "ENERGY_WEATHER_AMBIGUOUS");
    }
    if (error instanceof EnergyError && error.code === "ENERGY_RAINFALL_LOCALITY") {
      throw new EnergyError("未找到可核验的地点坐标，请核对项目所在城市或区县。", 422, "ENERGY_WEATHER_LOCALITY");
    }
    throw new EnergyError("暂时无法查询项目所在地的代表坐标，请稍后重试。", 502, "ENERGY_WEATHER_PROVIDER");
  });
  const source = new URL(archiveApi);
  source.search = new URLSearchParams({
    latitude: place.latitude.toFixed(5),
    longitude: place.longitude.toFixed(5),
    start_date: target.startDate,
    end_date: target.endDate,
    daily: "temperature_2m_mean",
    hourly: "temperature_2m",
    timezone: weatherTimezone,
    temperature_unit: "celsius",
    models: historicalModel,
  }).toString();
  const url = new URL(source);
  const key = apiKey.trim();
  if (key) {
    url.hostname = customerArchiveHost;
    url.searchParams.set("apikey", key);
  }
  const payload = await fetchRainfallJson(fetcher, url, downloadSignal, {
    service: "Open-Meteo 气温下载", maxBytes: 5 * 1024 * 1024, timeoutMs: 25_000,
  }).catch(() => {
    signal?.throwIfAborted();
    throw new EnergyError("Open-Meteo 暂未返回可用的历史气象数据，请核对日期和接口配置后重试。", 502, "ENERGY_WEATHER_PROVIDER");
  });
  const temperatures = convertTemperatureResponse(payload, target);
  signal?.throwIfAborted();
  return {
    ...target, latitude: place.latitude, longitude: place.longitude, timezone: weatherTimezone,
    label: "Open-Meteo ERA5-Land 2 米气温（网格再分析）",
    sourceUrl: source.toString(),
    downloadedAt: new Date().toISOString(),
    ...temperatures,
  };
}
