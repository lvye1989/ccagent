import assert from "node:assert/strict";
import { test } from "node:test";
import { isLightingOptimizationToolRequest, LIGHTING_OPTIMIZATION_TOOL_REQUEST } from "../energy/office-chat-intent.js";
import { enableLightingOptimizationTool, lightingOptimizationTool } from "./lightingOptimizationTool.js";
import type { ToolContext } from "./Tool.js";

test("direct lighting tool commands are distinct from questions about the formulas", () => {
  for (const text of [
    LIGHTING_OPTIMIZATION_TOOL_REQUEST,
    "照明系统优化工具",
    "帮我重开照明系统优化工具。",
    "请用“照明系统优化工具”算一下。",
    "比选当前项目的照明改造组合",
  ]) assert.ok(isLightingOptimizationToolRequest(text), text);
  for (const text of [
    "如何计算照明改造节电量？",
    "照明系统优化工具，怎么选出最优组合？",
    "不要打开照明系统优化工具",
    "读取照明系统优化工具结果",
    "请使用节水改造投资比选工具",
  ]) assert.ok(!isLightingOptimizationToolRequest(text), text);
  assert.ok(!isLightingOptimizationToolRequest(null));
});

test("the agent only opens the native confirmation card or reads an existing lighting result", async () => {
  assert.equal(lightingOptimizationTool.isEnabled(), false);
  assert.equal((await lightingOptimizationTool.call({}, { cwd: "." })).isError, true);
  enableLightingOptimizationTool();
  const controller = new AbortController();
  const operations: string[] = [];
  const context: ToolContext = {
    cwd: ".",
    abortSignal: controller.signal,
    runLightingOptimizationWorkbench: async (request, signal) => {
      assert.equal(signal, controller.signal);
      operations.push(request.operation);
      return request.operation === "prepare"
        ? { status: "awaiting_confirmation", taskId: "default", operationId: "lighting-1", message: "请复核参数" }
        : { status: "pending_confirmation", taskId: "default", operationId: "lighting-1", message: "等待确认" };
    },
  };
  assert.equal(lightingOptimizationTool.isEnabled(), true);
  assert.equal((await lightingOptimizationTool.call({ operation: "confirm" }, context)).isError, true);
  assert.equal((await lightingOptimizationTool.call({ operation: "read_result", taskId: "another-workspace" }, context)).isError, true);
  assert.equal((await lightingOptimizationTool.call({ operation: "prepare", inputs: {} }, context)).isError, true);
  assert.deepEqual(operations, []);

  const prepared = await lightingOptimizationTool.call({}, context);
  const reading = await lightingOptimizationTool.call({ operation: "read_result", taskId: "default" }, context);
  assert.equal(JSON.parse(String(prepared.content)).status, "awaiting_confirmation");
  assert.equal(JSON.parse(String(reading.content)).status, "pending_confirmation");
  assert.deepEqual(operations, ["prepare", "read_result"]);
});
