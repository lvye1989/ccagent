import assert from "node:assert/strict";
import { test } from "node:test";
import { runTools } from "../core/agenticLoop.js";
import { prepareRequest } from "../services/api/providers/providerStream.js";
import { withTestAccount } from "../scripts/helpers/accountFixture.js";
import { toolResultText } from "./Tool.js";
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
