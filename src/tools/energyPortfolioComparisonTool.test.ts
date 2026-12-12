import assert from "node:assert/strict";
import { test } from "node:test";
import { runTools } from "../core/agenticLoop.js";
import { withTestAccount } from "../scripts/helpers/accountFixture.js";
import { prepareRequest } from "../services/api/providers/providerStream.js";
import { toolResultText } from "./Tool.js";
import { findEnabledToolByName, getToolsApiParams } from "./index.js";
import { energyPortfolioComparisonTool } from "./energyPortfolioComparisonTool.js";
import type { compareEnergyPortfolio } from "../energy/portfolio.js";

const name = "EnergyPortfolioComparison";
const input = {
  finance: { analysisYears: 10, discountRatePct: 6 },
  constraints: { budget: 1000, maxPaybackYears: 10 },
  tiers: [{ id: "a", measureId: "lighting", investment: 500, annualOperatingCost: 0, sourceIds: ["AUDIT1"],
    benefits: [{ annualRevenue: 100, driver: "electricity", annualCarbonReductionTons: 1, annualElectricitySavingKwh: 100 }] }],
  sensitivity: false,
};

test("legacy weights and percentages cannot change the four baseline objectives", async () => {
  const result = await energyPortfolioComparisonTool.call({ ...input, carbonWeight: 0, economyBudgetPct: 10, economyElectricityTargetPct: 10,
    constraints: { ...input.constraints, minElectricitySavingKwh: 100 }, tiers: [
      ...input.tiers,
      { ...input.tiers[0], id: "carbon", investment: 850, benefits: [{ ...input.tiers[0]!.benefits[0], annualCarbonReductionTons: 2 }] },
      { ...input.tiers[0], id: "cheap", investment: 5, benefits: [{ ...input.tiers[0]!.benefits[0], annualElectricitySavingKwh: 50 }] },
    ] }, { cwd: process.cwd() });
  assert.ok(!result.isError);
  const output: Awaited<ReturnType<typeof compareEnergyPortfolio>> = JSON.parse(toolResultText(result.content));
  assert.deepEqual(output.scenarios.map(item => item.candidate?.tierIds), [["a"], ["carbon"], ["a"], ["a"]]);
  assert.deepEqual(output.assumptions.ignoredLegacyOptions, ["carbonWeight", "economyBudgetPct", "economyElectricityTargetPct"]);
});

test("the agent can discover and call the portfolio calculation without a workbench task", async () => {
  assert.equal(findEnabledToolByName(name)?.isReadOnly(), true);
  const toolSchema = getToolsApiParams("plan").find(tool => tool.name === name);
  assert.ok(toolSchema);
  const { body } = prepareRequest({ id: "fixture", protocol: "openai-responses", model: "fixture" }, {
    messages: [{ role: "user", content: "请执行跨措施组合比选。" }], tools: [toolSchema],
  });
  const translated = (body.tools as { name: string; strict?: boolean; parameters: unknown }[]).find(tool => tool.name === name);
  assert.equal(translated?.strict, false);
  assert.deepEqual(translated?.parameters, toolSchema.input_schema);

  await withTestAccount(async ({ home }) => {
    for (const mode of ["default", "plan"] as const) {
      const result = await runTools([{ type: "tool_use", name, id: `energy-portfolio-${mode}`, input }],
        { cwd: home }, { permissionMode: mode, permissionSettings: { mode, allow: [], deny: [] } });
      assert.deepEqual(result.permissionRequests, []);
      const execution = result.executions[0]?.result;
      assert.ok(execution);
      const payload = toolResultText(execution.content);
      assert.equal(execution.isError !== true, true, payload);
      const output = JSON.parse(payload);
      assert.equal(output.status, "optimal");
      assert.equal(output.scenarios.length, 4);
      assert.equal(new Set(output.scenarios.map((scenario: { orientation: string }) => scenario.orientation)).size, 4);
      assert.deepEqual(output.scenarios.map((scenario: { candidate: { tierIds: string[] } }) => scenario.candidate.tierIds),
        Array.from({ length: 4 }, () => ["a"]));
    }
  });
});
