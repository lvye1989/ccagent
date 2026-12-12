import assert from "node:assert/strict";
import { test } from "node:test";
import { runTools } from "../core/agenticLoop.js";
import { isTransformerEfficiencyToolRequest, TRANSFORMER_EFFICIENCY_TOOL_REQUEST } from "../energy/office-chat-intent.js";
import { withTestAccount } from "../scripts/helpers/accountFixture.js";
import { prepareRequest } from "../services/api/providers/providerStream.js";
import { toolResultText } from "./Tool.js";
import { findEnabledToolByName, getToolsApiParams } from "./index.js";
import { transformerEfficiencyTool } from "./transformerEfficiencyTool.js";

const name = "TransformerEfficiency";

test("transformer commands open a card and leave general formula questions to the conversation", () => {
  for (const text of [TRANSFORMER_EFFICIENCY_TOOL_REQUEST, "请打开变压器能效提升测算参数卡。", "帮我测算当前项目的变压器改造节电量"]) {
    assert.ok(isTransformerEfficiencyToolRequest(text), text);
  }
  for (const text of ["变压器损耗计算公式是什么？", "别打开变压器能效提升测算工具", "读取变压器测算结果"]) {
    assert.equal(isTransformerEfficiencyToolRequest(text), false, text);
  }
});

test("a project conversation requires the user to review the transformer card before calculation", async () => {
  const result = await transformerEfficiencyTool.call({
    operation: "calculate", inputs: { transformerRetrofitCount: 1, transformerAuditSavingKwh: "2397 kWh" },
  }, { cwd: ".", hasEnergyTask: () => true });
  assert.equal(result.isError, true);
  assert.match(toolResultText(result.content), /prepare.*核对并确认/u);
});

test("the transformer tool is discoverable and can calculate without a project session, including in Plan Mode", async () => {
  assert.ok(findEnabledToolByName(name));
  const schema = getToolsApiParams("plan").find(tool => tool.name === name);
  assert.ok(schema);
  const { body } = prepareRequest({ id: "fixture", protocol: "openai-responses", model: "fixture" }, {
    messages: [{ role: "user", content: "按提供的参数直接复算变压器损耗。" }], tools: [schema],
  });
  assert.ok((body.tools as { name: string }[]).some(tool => tool.name === name));

  await withTestAccount(async ({ home }) => {
    const result = await runTools([{
      type: "tool_use", name, id: "transformer-direct",
      input: { operation: "calculate", inputs: { transformerRetrofitCount: 1, transformerAuditSavingKwh: "2397 kWh",
        transformerHours: 8760, transformerRefLoadPct: 70, transformerOldIdleW: 290, transformerNewIdleW: 135,
        transformerOldLoadW: 1500, transformerNewLoadW: 1265, transformerInBaseline: "待核", transformerInvestment: 47015.75 } },
    }], { cwd: home }, { permissionMode: "plan", permissionSettings: { mode: "plan", allow: [], deny: [] } });
    assert.deepEqual(result.permissionRequests, []);
    const execution = result.executions[0]?.result;
    assert.ok(execution);
    const payload = toolResultText(execution.content);
    assert.notEqual(execution.isError, true, payload);
    const { status, calculations } = JSON.parse(payload);
    assert.equal(status, "partial");
    assert.equal(calculations.transformerAuditTotalSavingKwh.value, 2397);
    assert.ok(Math.abs(calculations.transformerRefSavingKwh.value - 2366.514) < 1e-6);
    assert.equal(calculations.transformerBasisSavingKwh.value, null);
    assert.equal(calculations.transformerInvestmentUsed.value, 47015.75);
  });
});
