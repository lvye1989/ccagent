import { z } from "zod";
import { energyToolFailure } from "./energy-tool-result.js";
import { EnergyError } from "../energy/energy-error.js";
import { calculateHeatingClimateCompensation, heatingClimateCompensationSchema } from "../energy/heating-climate-compensation.js";
import { runOfficeToolCalculation, validateOfficeToolNumbers } from "../energy/office-tool-runtime.js";
import { calculateHeatingDegreeDays } from "../energy/weather-calculations.js";
import { heatingDegreeDayInputs, projectWeatherDates, projectWeatherRequest, readProjectWeather, type ProjectWeatherLookup } from "./energyWeatherDataTool.js";
import type { Tool } from "./Tool.js";

export const heatingToolSchema = heatingClimateCompensationSchema.safeExtend({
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

function calculateWithWeather(parameters: z.infer<typeof heatingClimateCompensationSchema>,
  weather: z.infer<typeof heatingToolSchema>["weather"], lookup?: ProjectWeatherLookup) {
  if (!weather || lookup?.status !== "available") {
    const result = calculateHeatingClimateCompensation(parameters);
    return lookup ? { ...result, weather: lookup } : result;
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
  return { ...result, tiers: resultsWithWeather, weather: { status: "available", dataset, baseTemperatureC: weather.baseTemperatureC, periods } };
}

function validateHeatingResult(result: ReturnType<typeof calculateHeatingClimateCompensation>) {
  validateOfficeToolNumbers(result);
  for (const { estimate, verification } of result.tiers) {
    const baseline = estimate?.baselineHeatGj;
    const scheduledSaving = estimate?.annualHeatSavingGj;
    const verifiedSaving = verification.annualHeatSavingGj;
    const invalidEstimate = baseline != null && scheduledSaving != null && (scheduledSaving < 0 || scheduledSaving > baseline);
    const invalidVerification = verification.adjustedBaselineHeatGj !== null && verifiedSaving !== null &&
      verifiedSaving > verification.adjustedBaselineHeatGj;
    if (invalidEstimate || invalidVerification) {
      throw new EnergyError("供热节约量超出相应基线，请核对计量边界。", 500, "ENERGY_TOOL_OUTPUT");
    }
  }
}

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
      const lookup = weather && parameters.tiers.some(needsWeather)
        ? await readProjectWeather(projectWeatherRequest(weather, weather.meterPeriods), context) : undefined;
      const result = await runOfficeToolCalculation(() => {
        const output = calculateWithWeather(parameters, weather, lookup);
        validateHeatingResult(output);
        return output;
      }, { signal: context.abortSignal, metricTool: "heating-climate-compensation" });
      return { content: JSON.stringify(result) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      if (error instanceof EnergyError && error.code.startsWith("ENERGY_TOOL_")) {
        return energyToolFailure(`${error.message}（${error.code}）`, error);
      }
      if (!(error instanceof z.ZodError || error instanceof RangeError || error instanceof EnergyError)) throw error;
      const issues = error instanceof z.ZodError
        ? error.issues.slice(0, 8).map(issue => `${issue.path.join(".") || "输入"} ${issue.message}`).join("\n")
        : error.message;
      return energyToolFailure(`请核对供热气候补偿测算参数。\n${issues}`, error);
    }
  },
};
