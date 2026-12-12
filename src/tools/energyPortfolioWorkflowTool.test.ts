import assert from "node:assert/strict";
import { test } from "node:test";
import { runTools } from "../core/agenticLoop.js";
import { withTestAccount } from "../scripts/helpers/accountFixture.js";
import { prepareRequest } from "../services/api/providers/providerStream.js";
import { toolResultText, type ToolContext } from "./Tool.js";
import { getToolsApiParams } from "./index.js";

test("formal workflow is dispatched in a task and only offers draft generation or inspection", async () => {
  const name = "EnergyPortfolioWorkflow";
  const schema = getToolsApiParams().find(item => item.name === name);
  assert.ok(schema);
  const { body } = prepareRequest({ id: "fixture", protocol: "openai-responses", model: "fixture" }, {
    messages: [{ role: "user", content: "请生成正式候选版本" }], tools: [schema],
  });
  const translated = (body.tools as Array<{ type: string; strict?: boolean }>)[0];
  assert.equal(translated?.type, "function");
  assert.equal(translated?.strict, false);
  await withTestAccount(async ({ home }) => {
    const calls: unknown[] = [];
    const ctx: ToolContext = { cwd: home, runEnergyPortfolioWorkflow: async request => { calls.push(request); return { operation: request.operation }; } };
    const permissionSettings = { mode: "default" as const, allow: [], deny: [] };
    const prepare = { operation: "prepare", input: { baselineVersion: 1, baselineFingerprint: "a".repeat(64), decisionBackend: "jev",
      finance: { analysisYears: 10, discountRatePct: 6 }, constraints: { budget: 2000 },
      tiers: [{ id: "LED-1", measureId: "lighting", inputs: {}, basis: "estimate" }],
    } };
    const prepared = await runTools([{ type: "tool_use", id: "prepare-workflow", name, input: prepare }], ctx, { permissionSettings });
    assert.equal(toolResultText(prepared.executions[0]!.result.content), '{"operation":"prepare"}');
    const blocked = await runTools([{ type: "tool_use", id: "approve-workflow", name, input: { operation: "approve" } }], ctx, { permissionSettings });
    assert.equal(blocked.executions[0]?.result.isError, true);
    assert.deepEqual(calls, [prepare]);
  });
});
