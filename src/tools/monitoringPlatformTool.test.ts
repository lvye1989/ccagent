import assert from "node:assert/strict";
import { test } from "node:test";
import { isMonitoringPlatformToolRequest, MONITORING_PLATFORM_TOOL_REQUEST } from "../energy/office-chat-intent.js";
import { enableMonitoringPlatformTool, monitoringPlatformTool } from "./monitoringPlatformTool.js";
import type { ToolContext } from "./Tool.js";

test("monitoring platform commands open the card while formula questions remain general chat", () => {
  for (const message of [
    MONITORING_PLATFORM_TOOL_REQUEST,
    "能源监测平台系统工具",
    "请重新打开能源监测平台参数卡。",
    "调用「能源监测平台系统」工具，测算计量配备率。",
    "帮我测算当前项目的能源监测平台投资",
  ]) assert.ok(isMonitoringPlatformToolRequest(message), message);
  for (const message of [
    "能源监测平台系统工具怎么计算点位缺口？",
    "能源监测平台工具，配备率怎么算？",
    "不要打开能源监测平台系统工具",
    "读取能源监测平台系统工具结果",
    "请打开照明系统优化工具",
  ]) assert.ok(!isMonitoringPlatformToolRequest(message), message);
  assert.ok(!isMonitoringPlatformToolRequest(null));
});

test("monitoring tool delegates preparation and result lookup to the current workbench", async () => {
  assert.equal(monitoringPlatformTool.isEnabled(), false);
  assert.equal((await monitoringPlatformTool.call({}, { cwd: "." })).isError, true);
  enableMonitoringPlatformTool();
  assert.equal(monitoringPlatformTool.isEnabled(), true);
  const controller = new AbortController();
  const operations: string[] = [];
  const context: ToolContext = {
    cwd: ".",
    abortSignal: controller.signal,
    runMonitoringPlatformWorkbench: async (request, signal) => {
      assert.equal(signal, controller.signal);
      operations.push(request.operation);
      const receipt = { taskId: "default", operationId: "monitoring-test", message: "等待确认" };
      return request.operation === "prepare" ? { ...receipt, status: "awaiting_confirmation" }
        : { ...receipt, status: "pending_confirmation" };
    },
  };
  assert.equal((await monitoringPlatformTool.call({ operation: "confirm" }, context)).isError, true);
  assert.equal((await monitoringPlatformTool.call({ operation: "prepare", inputs: {} }, context)).isError, true);
  assert.equal((await monitoringPlatformTool.call({ operation: "read_result", taskId: "foreign" }, context)).isError, true);
  assert.deepEqual(operations, []);

  const prepared = await monitoringPlatformTool.call({}, context);
  const reading = await monitoringPlatformTool.call({ operation: "read_result", taskId: "default" }, context);
  assert.equal(JSON.parse(String(prepared.content)).status, "awaiting_confirmation");
  assert.equal(JSON.parse(String(reading.content)).status, "pending_confirmation");
  assert.deepEqual(operations, ["prepare", "read_result"]);
});
