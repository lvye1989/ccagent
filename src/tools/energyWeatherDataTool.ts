import { z } from "zod";
import { energyToolFailure } from "./energy-tool-result.js";
import { EnergyError } from "../energy/energy-error.js";
import { calculateHeatingDegreeDays, calculateWeatherTemperatureBins, weatherPeriodBounds } from "../energy/weather-calculations.js";
import type { WeatherData, WeatherRequest } from "../energy/weather-database.js";
import type { Tool, ToolContext } from "./Tool.js";

const date = z.iso.date().describe("当地日期，YYYY-MM-DD。");
export const projectWeatherDates = {
  startDate: date.optional(),
  endDate: date.optional(),
};
export type ProjectWeatherRequest = { startDate?: string; endDate?: string };
export type ProjectWeatherLookup = { status: "available"; data: WeatherData } |
  { status: "missing" | "pending" | "declined"; message: string; request?: WeatherRequest };

export const heatingDegreeDayInputs = {
  baseTemperatureC: z.number().min(-100).max(100).describe("项目核定或基线模型已验证的采暖基准温度（℃）。"),
  meterPeriods: z.array(z.strictObject({
    startDate: date,
    endDate: date,
  }).refine(period => period.startDate <= period.endDate, "热表计量周期的开始日期不得晚于结束日期。"))
    .min(1).max(366).refine(periods => periods.every((period, index) => index === 0 || periods[index - 1]!.endDate < period.startDate),
      "热表计量周期须按日期排序，起止日不得重叠。")
    .describe("热表计量周期，按当地日期顺序填写，起止日均计入。"),
};
export const temperatureBinWidth = z.number().min(0.5).max(20).optional().describe("分档宽度（℃），默认 1℃。各档中心温度为分档宽度的整数倍。");

export const weatherDataSchema = z.strictObject({
  ...projectWeatherDates,
  operation: z.enum(["coverage", "daily", "hourly", "hdd", "temperature_bins"]).default("coverage"),
  baseTemperatureC: heatingDegreeDayInputs.baseTemperatureC.optional(),
  meterPeriods: heatingDegreeDayInputs.meterPeriods.optional(),
  binWidthC: temperatureBinWidth,
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(168).optional(),
});

export function projectWeatherRequest(dates: ProjectWeatherRequest,
  meterPeriods?: readonly { startDate: string; endDate: string }[]): ProjectWeatherRequest {
  const firstPeriod = meterPeriods?.[0];
  const lastPeriod = meterPeriods?.at(-1);
  if (dates.startDate || dates.endDate) {
    if (!dates.startDate || !dates.endDate) {
      throw new RangeError("请同时填写有效的起止日期，开始日期不得晚于结束日期。");
    }
    const period = { startDate: dates.startDate, endDate: dates.endDate };
    weatherPeriodBounds(period);
    if (firstPeriod && lastPeriod && (period.startDate > firstPeriod.startDate || period.endDate < lastPeriod.endDate)) {
      throw new RangeError("气象数据查询日期须覆盖全部热表计量周期。");
    }
    return period;
  }
  if (firstPeriod && lastPeriod) {
    const period = { startDate: firstPeriod.startDate, endDate: lastPeriod.endDate };
    weatherPeriodBounds(period);
    return period;
  }
  return {};
}

export async function readProjectWeather(request: ProjectWeatherRequest, context: ToolContext): Promise<ProjectWeatherLookup> {
  context.abortSignal?.throwIfAborted();
  if (!context.readProjectWeather) return { status: "pending", message: "请在合同能源项目任务中调用气象数据。" };
  const result = await context.readProjectWeather(request, context.abortSignal);
  context.abortSignal?.throwIfAborted();
  return result;
}

function pageRows<T>(rows: readonly T[], offset: number, limit: number) {
  const items = rows.slice(offset, offset + limit);
  return { items, total: rows.length, nextOffset: offset + items.length < rows.length ? offset + items.length : null };
}

const { $schema, ...inputSchema } = z.toJSONSchema(weatherDataSchema, { io: "input", target: "draft-7" });

export const energyWeatherDataTool: Tool = {
  name: "EnergyWeatherData",
  description: "读取合同能源项目的气象数据。按当前任务所在地和采暖期从数据库查找，日期采用北京时间，可传 startDate/endDate 限定其他经确认的热表期间。coverage 查看覆盖范围及来源编号；daily/hourly 分页查看日均或逐小时室外气温；hdd 输入核定采暖基准温度 baseTemperatureC 和热表计量周期 meterPeriods 计算各周期采暖度日数；temperature_bins 由逐小时气温统计温度档小时数。缺少本地数据时由工作台向用户询问是否下载，保留数据来源及采暖期。热量和热负荷仍取项目资料。",
  inputSchema: inputSchema as Tool["inputSchema"],
  decisionPolicy: "local",
  isEnabled: () => true,
  isReadOnly: () => true,
  async call(input, context) {
    try {
      const { operation, startDate, endDate, meterPeriods, baseTemperatureC, binWidthC, offset = 0, limit } = weatherDataSchema.parse(input);
      if (operation === "hdd" && (baseTemperatureC === undefined || !meterPeriods)) {
        return { content: "计算采暖度日数需要项目核定的采暖基准温度和各热表计量周期。", isError: true };
      }
      const lookup = await readProjectWeather(projectWeatherRequest({ startDate, endDate }, meterPeriods), context);
      if (lookup.status !== "available") return { content: JSON.stringify(lookup) };
      const { dataset, daily, hourly } = lookup.data;
      const result = { status: "available", dataset, dailyCount: daily.length, hourlyCount: hourly.length };
      switch (operation) {
        case "daily": return { content: JSON.stringify({ ...result, ...pageRows(daily, offset, limit ?? 31) }) };
        case "hourly": return { content: JSON.stringify({ ...result, ...pageRows(hourly, offset, limit ?? 48) }) };
        case "temperature_bins": return { content: JSON.stringify({ ...result, bins: calculateWeatherTemperatureBins(hourly, binWidthC) }) };
        case "hdd": return { content: JSON.stringify({
          ...result, baseTemperatureC, unit: "℃·d",
          periods: calculateHeatingDegreeDays(daily, meterPeriods!, baseTemperatureC!),
        }) };
        default: return { content: JSON.stringify(result) };
      }
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      if (!(error instanceof z.ZodError || error instanceof RangeError || error instanceof EnergyError)) throw error;
      const detail = error instanceof z.ZodError
        ? error.issues.slice(0, 6).map(issue => `${issue.path.join(".") || "输入"} ${issue.message}`).join("\n")
        : error.message;
      return energyToolFailure(`请核对气象数据和热表计量周期。\n${detail}`, error);
    }
  },
};
