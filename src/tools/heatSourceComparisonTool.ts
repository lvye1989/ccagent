import { z } from "zod";
import { EnergyError } from "../energy/energy-error.js";
import { calculateHeatSourceComparison, heatSourceComparisonSchema } from "../energy/heat-source-comparison.js";
import { calculateWeatherTemperatureBins, weatherPeriodBounds } from "../energy/weather-calculations.js";
import { projectWeatherDates, projectWeatherRequest, readProjectWeather, temperatureBinWidth } from "./energyWeatherDataTool.js";
import type { Tool } from "./Tool.js";

const heatSourceToolSchema = z.strictObject({
  ...heatSourceComparisonSchema.shape,
  bins: heatSourceComparisonSchema.shape.bins.optional().describe("现场核定的温度档、时长和负荷。填写时优先采用。"),
  weather: z.strictObject({
    ...projectWeatherDates,
    binWidthC: temperatureBinWidth,
    loads: z.array(z.strictObject({
      temperatureC: z.number().min(-100).max(100).describe("温度档中心（℃），与气象数据生成的分档温度一致。"),
      averageLoadKw: z.number().nonnegative().max(1e12).describe("该档核定平均热负荷（kW），确认无供热要求时填 0。"),
      peakLoadKw: z.number().nonnegative().max(1e12).optional().describe("该档核定峰值热负荷（kW）。"),
    }).refine(load => load.peakLoadKw === undefined || load.peakLoadKw >= load.averageLoadKw, "峰值热负荷不得低于平均热负荷。"))
      .max(500).refine(loads => new Set(loads.map(load => load.temperatureC)).size === loads.length, "热负荷档位温度不得重复。").optional(),
  }).optional().describe("按当前项目采暖期的逐小时气温自动统计温度档小时数。档位负荷来自热表或核定模型。"),
});

const { $schema, ...inputSchema } = z.toJSONSchema(heatSourceToolSchema, { io: "input", target: "draft-7" });

export const heatSourceComparisonTool: Tool = {
  name: "HeatSourceComparison",
  description: "比选现状热源、供热控制优化及热泵与锅炉联供。已有核定温度档、小时数和热负荷时填写 bins。也可填写 weather 由本项目采暖期逐小时气温生成各档时数，再按各档中心温度填写 weather.loads 中的平均及峰值热负荷。缺失热负荷时先返回温度档和待补项。输出结果和气象数据来源，仅计算，不保存方案。",
  inputSchema: inputSchema as Tool["inputSchema"],
  decisionPolicy: "local",
  isReadOnly: () => true,
  isEnabled: () => true,
  async call(input, context) {
    context.abortSignal?.throwIfAborted();
    try {
      const { weather, bins, ...parameters } = heatSourceToolSchema.parse(input);
      if (bins) return { content: JSON.stringify(calculateHeatSourceComparison({ ...parameters, bins })) };
      if (!weather) return { content: "请提供核定温度档和热负荷，或使用项目气象数据统计分档时数。", isError: true };
      const period = projectWeatherRequest(weather);
      if (period.startDate && period.endDate && weatherPeriodBounds({ startDate: period.startDate, endDate: period.endDate }).days > 366) {
        throw new RangeError("热源比选应选取一个采暖季，气象时数不得超过全年。");
      }
      const lookup = await readProjectWeather(period, context);
      if (lookup.status !== "available") return { content: JSON.stringify({ status: "pending", weather: lookup }) };
      const { dataset, hourly } = lookup.data;
      if (hourly.length > 8784) throw new RangeError("热源比选应选取一个采暖季，气象时数不得超过全年。");
      const temperatureBins = calculateWeatherTemperatureBins(hourly, weather.binWidthC);
      const loads = new Map((weather.loads ?? []).map(load => [load.temperatureC, load]));
      const missingLoadBins = temperatureBins.filter(bin => !loads.has(bin.temperatureC));
      const provenance = { status: "available", dataset, temperatureBins };
      if (missingLoadBins.length) {
        return { content: JSON.stringify({
          status: "pending", weather: provenance, missingLoadBins,
          message: "请为缺少负荷的温度档填写核定平均热负荷，有测量结果时一并填写峰值热负荷。",
        }) };
      }
      const merged = temperatureBins.map(bin => ({ ...loads.get(bin.temperatureC)!, ...bin }));
      const result = calculateHeatSourceComparison({ ...parameters, bins: merged });
      return { content: JSON.stringify({ ...result, weather: provenance }) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      if (!(error instanceof z.ZodError || error instanceof RangeError || error instanceof EnergyError)) throw error;
      const detail = error instanceof z.ZodError
        ? error.issues.slice(0, 6).map(issue => `${issue.path.join(".") || "输入"} ${issue.message}`).join("\n")
        : error.message;
      return { content: `请核对热源、气象分档和热负荷。\n${detail}`, isError: true };
    }
  },
};
