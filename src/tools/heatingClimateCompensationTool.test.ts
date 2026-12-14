import assert from "node:assert/strict";
import { test } from "node:test";
import { runTools } from "../core/agenticLoop.js";
import { prepareRequest } from "../services/api/providers/providerStream.js";
import { withTestAccount } from "../scripts/helpers/accountFixture.js";
import { toolResultText, type ToolContext } from "./Tool.js";
import { findEnabledToolByName, getToolsApiParams } from "./index.js";

const toolName = "HeatingClimateCompensation";

test("the agent can discover and run the heating calculation without an energy workbench session", async () => {
  assert.equal(findEnabledToolByName(toolName)?.isReadOnly(), true);
  const toolSchema = getToolsApiParams("plan").find(tool => tool.name === toolName);
  assert.ok(toolSchema);
  const { body } = prepareRequest({ id: "fixture", protocol: "openai-responses", model: "fixture" }, {
    messages: [{ role: "user", content: "请测算供热气候补偿分档。" }],
    tools: [toolSchema],
  });
  const translated = (body.tools as { name: string; strict?: boolean; parameters: unknown }[])
    .find(tool => tool.name === toolName);
  assert.ok(translated);
  assert.equal(translated.strict, false);
  assert.deepEqual(translated.parameters, toolSchema.input_schema);

  await withTestAccount(async ({ home }) => {
    for (const mode of ["default", "plan"] as const) {
      const result = await runTools([{
        type: "tool_use", name: toolName, id: `heating-tier-${mode}`,
        input: { tiers: [{ id: "base", investment: 100, annualOperatingCost: 20, billing: { mode: "area", confirmed: true } }] },
      }], { cwd: home }, { permissionMode: mode, permissionSettings: { mode, allow: [], deny: [] } });
      assert.deepEqual(result.permissionRequests, []);
      const execution = result.executions[0]?.result;
      assert.ok(execution);
      const payload = toolResultText(execution.content);
      assert.equal(execution.isError !== true, true, payload);
      assert.equal(JSON.parse(payload).tiers[0].annualNetBenefit, -20);
    }
  });
});

const startDate = "2025-12-01";
const endDate = "2025-12-04";
const meterPeriods = [
  { startDate, endDate: "2025-12-02" },
  { startDate: "2025-12-03", endDate },
];
const daily = [2, 5, 9, 17].map((meanTempC, index) => ({ date: `2025-12-0${index + 1}`, meanTempC }));
const hourly = daily.flatMap(({ date, meanTempC }) => Array.from({ length: 24 }, (_, hour) => ({
  time: `${date}T${String(hour).padStart(2, "0")}:00`, tempC: meanTempC,
})));
const dataset = {
  id: "weather-fixture", locality: "辉县市", label: "测算气象底稿", startDate, endDate,
  latitude: 35.46, longitude: 113.8, timezone: "Asia/Shanghai" as const,
  sourceUrl: "https://example.test/weather", downloadedAt: "2026-01-01T01:00:00.000Z",
};

const availableWeather: ToolContext = {
  cwd: process.cwd(),
  async readProjectWeather(request) {
    if (request.startDate) assert.deepEqual(request, { startDate, endDate });
    return { status: "available", data: { dataset, daily, hourly } };
  },
};

async function callTool(name: string, input: Record<string, unknown>, context: ToolContext = availableWeather) {
  const tool = findEnabledToolByName(name);
  assert.ok(tool);
  const result = await tool.call(input, context);
  assert.equal(result.isError, undefined, toolResultText(result.content));
  return JSON.parse(toolResultText(result.content));
}

test("weather data is discoverable by Responses and returns metered-period HDD and paged temperatures", async () => {
  const tools = getToolsApiParams("plan").filter(tool => ["EnergyWeatherData", "HeatSourceComparison"].includes(tool.name));
  assert.equal(tools.length, 2);
  const { body } = prepareRequest({ id: "fixture", protocol: "openai-responses", model: "fixture" }, {
    messages: [{ role: "user", content: "读取项目气象数据和热源比选。" }], tools,
  });
  assert.ok((body.tools as { strict?: boolean }[]).every(tool => tool.strict === false));
  const hdd = await callTool("EnergyWeatherData", { operation: "hdd", meterPeriods, baseTemperatureC: 16 });
  assert.equal(hdd.dataset.id, dataset.id);
  assert.deepEqual(hdd.periods.map((period: { heatingDegreeDays: number }) => period.heatingDegreeDays), [25, 7]);
  const temperatures = await callTool("EnergyWeatherData", { operation: "hourly", offset: 24, limit: 24 });
  assert.equal(temperatures.items[0].time, "2025-12-02T00:00");
  assert.equal(temperatures.items.length, 24);
  assert.equal(temperatures.nextOffset, 48);
  const declining: ToolContext = {
    cwd: process.cwd(), readProjectWeather: async () => ({ status: "declined", message: "待核" }),
  };
  assert.equal((await callTool("EnergyWeatherData", {}, declining)).status, "declined");
});

test("climate compensation uses local temperatures for degree days and preserves verified manual inputs", async () => {
  const result = await callTool("HeatingClimateCompensation", {
    tiers: [
      { id: "weather", sourceIds: ["meter-records"], verification: { conditionsConfirmed: true, reportingMeasuredHeatGj: 70 } },
      { id: "manual", verification: { conditionsConfirmed: true, adjustedBaselineHeatGj: 90, reportingMeasuredHeatGj: 70 } },
    ],
    weather: { meterPeriods, baseTemperatureC: 16, hddModel: { interceptGjPerPeriod: 10, slopeGjPerDegreeDay: 2 } },
  });
  assert.equal(result.weather.dataset.id, dataset.id);
  assert.deepEqual(result.tiers.map((tier: { annualHeatSavingGj: number }) => tier.annualHeatSavingGj), [14, 20]);
  assert.deepEqual(result.tiers[0].projectSourceIds, ["meter-records", dataset.id]);
  assert.deepEqual(result.tiers[1].projectSourceIds, []);
});

test("heat source comparison adds hours from local weather and waits for measured loads", async () => {
  const existing = { kind: "purchased", pricePerGj: 30 };
  const pending = await callTool("HeatSourceComparison", {
    existing, weather: { loads: [{ temperatureC: 2, averageLoadKw: 10 }] },
  });
  assert.equal(pending.status, "pending");
  assert.deepEqual(pending.missingLoadBins.map((bin: { temperatureC: number }) => bin.temperatureC), [5, 9, 17]);
  const complete = await callTool("HeatSourceComparison", {
    existing, weather: { loads: [2, 5, 9, 17].map(temperatureC => ({ temperatureC, averageLoadKw: 10, peakLoadKw: 12 })) },
  });
  assert.equal(complete.hours, 96);
  assert.equal(complete.weather.dataset.id, dataset.id);
  const manual = await callTool("HeatSourceComparison", {
    existing, bins: [{ temperatureC: 5, hours: 20, averageLoadKw: 10 }], weather: {},
  }, { cwd: process.cwd(), async readProjectWeather() { return assert.fail("Manual hours are already provided"); } });
  assert.equal(manual.hours, 20);
});

const weatherCalculations = [
  ["HeatingClimateCompensation", {
    tiers: [{ id: "weather", verification: { conditionsConfirmed: true, reportingMeasuredHeatGj: 70 } }],
    weather: { meterPeriods, baseTemperatureC: 16, hddModel: { interceptGjPerPeriod: 10, slopeGjPerDegreeDay: 2 } },
  }],
  ["HeatSourceComparison", { existing: { kind: "purchased", pricePerGj: 30 }, weather: {} }],
] as const;

test("heating calculation tools reject non-finite evidence before serialization", async () => {
  for (const [name, input] of weatherCalculations) {
    const tool = findEnabledToolByName(name);
    assert.ok(tool);
    let lookups = 0;
    const result = await tool.call(input, {
      cwd: process.cwd(),
      async readProjectWeather() {
        lookups++;
        return { status: "available", data: { dataset: { ...dataset, latitude: Number.NaN }, daily, hourly } };
      },
    });
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(toolResultText(result.content)).error.code, "OUTPUT_INVALID");
    assert.equal(lookups, 1);
  }
});

test("heating calculation tools honor cancellation during weather confirmation", async () => {
  for (const [name, input] of weatherCalculations) {
    const tool = findEnabledToolByName(name);
    assert.ok(tool);
    const controller = new AbortController();
    const cancelled = new Error("测试取消本轮气象查询");
    let lookups = 0;
    await assert.rejects(tool.call(input, {
      cwd: process.cwd(),
      abortSignal: controller.signal,
      async readProjectWeather(_request, signal) {
        lookups++;
        assert.strictEqual(signal, controller.signal);
        controller.abort(cancelled);
        return { status: "available", data: { dataset, daily, hourly } };
      },
    }), error => error === cancelled);
    assert.equal(lookups, 1);
  }
});
