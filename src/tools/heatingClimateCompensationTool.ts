import { z } from "zod";
import { EnergyError } from "../energy/energy-error.js";
import { calculateHeatingClimateCompensation, heatingClimateCompensationSchema } from "../energy/heating-climate-compensation.js";
import { calculateHeatingDegreeDays } from "../energy/weather-calculations.js";
import { heatingDegreeDayInputs, projectWeatherDates, projectWeatherRequest, readProjectWeather } from "./energyWeatherDataTool.js";
import type { Tool } from "./Tool.js";

const heatingToolSchema = heatingClimateCompensationSchema.safeExtend({
  weather: z.strictObject({
    ...projectWeatherDates,
    ...heatingDegreeDayInputs,
    hddModel: z.strictObject({
      interceptGjPerPeriod: z.number().describe("已验证的改造前基线模型每计量周期截距（GJ）。"),
      slopeGjPerDegreeDay: z.number().nonnegative().describe("已验证的改造前基线模型斜率（GJ/(℃·d)）。"),
    }),
  }).optional().describe("缺少手填核定修正基线和度日序列时，从当地气象数据库按报告期热表计量周期推算。"),
});
const { $schema, ...inputSchema } = z.toJSONSchema(heatingToolSchema, { io: "input", target: "draft-7" });

const needsWeather = (tier: z.infer<typeof heatingClimateCompensationSchema>["tiers"][number]) =>
  tier.verification?.conditionsConfirmed === true &&
  tier.verification.adjustedBaselineHeatGj === undefined && !tier.verification.hddModel;

export const heatingClimateCompensationTool: Tool = {
  name: "HeatingClimateCompensation",
  description: "独立调用供热气候补偿分档工具，计算两点供水温度补偿、节热初算、实测核验和合同收益。调用 EnergyProjectContext 的 baseline 分类可读取项目供热改造参数。同口径修正后实测基线热量和报告期热表实测用热量填入 verification，资料编号传入 sourceIds。核验边界确认且未填修正热量或手填度日模型时，可在 weather 中填写已验证的模型参数、采暖基准温度和报告期各热表计量周期，由当前任务气象数据计算 HDD。原始实测基线须确认工况相同且核定无需修正后用于核验。热费和等效热价只传入 estimate，实际计量热价用于 billing。账单或合同确认后将 billing.confirmed 设为 true。缺失数据返回待核项。",
  inputSchema: inputSchema as Tool["inputSchema"],
  decisionPolicy: "local",
  isReadOnly: () => true,
  isEnabled: () => true,
  async call(input, context) {
    context.abortSignal?.throwIfAborted();
    try {
      const { weather, ...parameters } = heatingToolSchema.parse(input);
      if (!weather || !parameters.tiers.some(needsWeather)) {
        return { content: JSON.stringify(calculateHeatingClimateCompensation(parameters)) };
      }
      const lookup = await readProjectWeather(projectWeatherRequest(weather, weather.meterPeriods), context);
      if (lookup.status !== "available") {
        return { content: JSON.stringify({ ...calculateHeatingClimateCompensation(parameters), weather: lookup }) };
      }
      const { dataset, daily } = lookup.data;
      const periods = calculateHeatingDegreeDays(daily, weather.meterPeriods, weather.baseTemperatureC);
      const hddModel = { ...weather.hddModel, reportingPeriodHdd: periods.map(period => period.heatingDegreeDays) };
      const tiers = parameters.tiers.map(tier => needsWeather(tier) ? {
        ...tier, verification: { ...tier.verification, hddModel },
      } : tier);
      const result = calculateHeatingClimateCompensation({ ...parameters, tiers });
      const resultsWithWeather = result.tiers.map((tier, index) => needsWeather(parameters.tiers[index]!) ? {
        ...tier,
        projectSourceIds: [...new Set([...tier.projectSourceIds, dataset.id])],
        sourceIds: [...new Set([...tier.sourceIds, dataset.id])],
      } : tier);
      return { content: JSON.stringify({
        ...result, tiers: resultsWithWeather, weather: { status: "available", dataset, baseTemperatureC: weather.baseTemperatureC, periods },
      }) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      if (!(error instanceof z.ZodError || error instanceof RangeError || error instanceof EnergyError)) throw error;
      const issues = error instanceof z.ZodError
        ? error.issues.slice(0, 8).map(issue => `${issue.path.join(".") || "输入"} ${issue.message}`).join("\n")
        : error.message;
      return { content: `请核对供热气候补偿测算参数。\n${issues}`, isError: true };
    }
  },
};
