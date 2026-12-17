import assert from "node:assert/strict";
import { test } from "node:test";
import { runTools } from "../core/agenticLoop.js";
import { withTestAccount } from "../scripts/helpers/accountFixture.js";
import { prepareRequest } from "../services/api/providers/providerStream.js";
import { toolResultText, type ToolContext } from "./Tool.js";
import { findToolByName, getToolsApiParams } from "./index.js";
import { energyToolRegistrations } from "./energy-tool-registry.js";

test("governs the area-based and dual-method photovoltaic calculations", async () => {
  const tool = findToolByName("DistributedPhotovoltaic")!;
  const context: ToolContext = { cwd: process.cwd() };
  const capacity = await tool.call({ operation: "estimate_by_area", areaM2: 1_000, usableRatio: 0.65 }, context);
  assert(!capacity.isError);
  const area = JSON.parse(toolResultText(capacity.content));
  assert.equal(area.usableAreaM2, 650);
  assert(area.capacityKw > 0);
  const comparison = await tool.call({ operation: "compare_methods", areaM2: 1_000,
    solarAnnualElectricityKwh: "2500000", solarDaytimeLoadPct: "65", solarTargetDaytimeCoveragePct: "78", solarMountType: "屋顶" }, context);
  assert(!comparison.isError);
  const both = JSON.parse(toolResultText(comparison.content));
  assert.equal(both.recommendedCapacityKw, Math.min(both.areaMethod.capacityKw, both.loadMethod.capacityKw));
  const partial = await tool.call({ operation: "compare_methods", areaM2: 1_000 }, context);
  assert(!partial.isError);
  assert.equal(JSON.parse(toolResultText(partial.content)).constraint, "undetermined");
  const invalid = await tool.call({ operation: "estimate_by_area", areaM2: 0 }, context);
  assert(invalid.isError);
  assert.equal(JSON.parse(toolResultText(invalid.content)).error.code, "INVALID_INPUT");
});

test("photovoltaic prepare accepts a mounting hint without changing the card request", async () => {
  const tool = findToolByName("DistributedPhotovoltaic")!;
  const requests: unknown[] = [];
  const context: ToolContext = {
    cwd: process.cwd(),
    runDistributedPhotovoltaicWorkbench: async request => {
      requests.push(request);
      return { status: "awaiting_confirmation", taskId: "default", operationId: "card-pv", message: "请核对参数。" };
    },
  };
  const input = { operation: "prepare", taskId: "default", mountType: "屋顶" };
  const opened = await tool.call(input, context);
  assert.equal(opened.isError, undefined);
  assert.equal(JSON.parse(toolResultText(opened.content)).status, "awaiting_confirmation");
  for (const unexpected of [{ mountType: "未知" }, { areaM2: 1_000 }, { operation: "read_result" }]) {
    const rejected = await tool.call({ ...input, ...unexpected }, context);
    assert.equal(rejected.isError, true);
    assert.equal(JSON.parse(toolResultText(rejected.content)).error.code, "INVALID_INPUT");
  }
  assert.deepEqual(requests, [{ operation: "prepare", taskId: "default" }]);
});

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
    const output = { taskId: "default", status: "pending", id: "run-id", revision: 1, fingerprint: "a".repeat(64),
      candidates: [], scenarios: [], candidateCount: 0, excludedTiers: [] };
    const ctx: ToolContext = { cwd: home, runEnergyPortfolioWorkflow: async request => { calls.push(request); return output; } };
    const permissionSettings = { mode: "default" as const, allow: [], deny: [] };
    const prepare = { operation: "prepare", input: { baselineVersion: 1, baselineFingerprint: "a".repeat(64), decisionBackend: "jev",
      finance: { analysisYears: 10, discountRatePct: 6 }, constraints: { budget: 2000 },
      tiers: [{ id: "LED-1", measureId: "lighting", inputs: {}, basis: "estimate" }],
    } };
    const prepared = await runTools([{ type: "tool_use", id: "prepare-workflow", name, input: prepare }], ctx, { permissionSettings });
    assert.equal(toolResultText(prepared.executions[0]!.result.content), JSON.stringify(output));
    const blocked = await runTools([{ type: "tool_use", id: "approve-workflow", name, input: { operation: "approve" } }], ctx, { permissionSettings });
    assert.equal(blocked.executions[0]?.result.isError, true);
    assert.deepEqual(calls, [prepare]);
  });
});

test("all seventeen energy tools dispatch through the governed registry", async () => {
  assert.equal(energyToolRegistrations.length, 17);
  assert.equal(new Set(energyToolRegistrations.map(entry => entry.tool.name)).size, 17);
  for (const entry of energyToolRegistrations) assert.equal(findToolByName(entry.tool.name), entry.tool);

  const tool = findToolByName("EnergyPortfolioWorkflow")!;
  const invalid = await tool.call({ operation: "list" }, {
    cwd: process.cwd(),
    runEnergyPortfolioWorkflow: async () => ({ status: "fixture-secret" }),
  });
  assert.equal(invalid.isError, true);
  assert.equal(JSON.parse(toolResultText(invalid.content)).error.code, "OUTPUT_INVALID");
  assert.doesNotMatch(toolResultText(invalid.content), /fixture-secret/);

  const coefficients = await findToolByName("EnergyTierCoefficientTable")!.call({
    tiers: [{ id: "estimate", measureId: "lighting", inputs: {}, basis: "estimate" }],
  }, { cwd: process.cwd() });
  assert.ok(!coefficients.isError, toolResultText(coefficients.content));
  assert.equal(JSON.parse(toolResultText(coefficients.content)).rows[0].id, "estimate");

  const report = { status: "completed", taskId: "default", reportId: "report-a", name: "项目报告.docx",
    generatedAt: "2026-12-13T09:00:00.000Z", templateVersion: "1.0", missingFields: 2,
    anchorFingerprint: "a".repeat(64), downloadUrl: "/api/energy/database/projects/report-output?task=default&id=report-a",
    artifacts: [{ id: "report-a", name: "项目报告.docx", format: "docx",
      downloadUrl: "/api/energy/database/projects/report-output?task=default&id=report-a" }] };
  const composed = await findToolByName("EnergyReportCompose")!.call({ operation: "compose" }, {
    cwd: process.cwd(), composeEnergyReport: async () => report,
  });
  assert.equal(toolResultText(composed.content), JSON.stringify(report));

  const projectSearch = { taskId: "default", results: [{ text: "设备采购报告" }] };
  const found = await findToolByName("EnergyProjectContext")!.call({ collection: "projects", query: "采购" }, {
    cwd: process.cwd(), readEnergyProject: async () => projectSearch,
  });
  assert.equal(toolResultText(found.content), JSON.stringify(projectSearch));
});

test("a replay uses the same write receipt and an explicit reopen gets a new card", async () => {
  const tool = findToolByName("WaterSavingRetrofit")!;
  await withTestAccount(async ({ home }) => {
    let opens = 0;
    const context: ToolContext = {
      cwd: home,
      sessionId: "governance-test-session",
      executionScope: { turnId: "governance-test-turn", step: 1 },
      toolUseId: "first-open",
      runWaterSavingWorkbench: async request => {
        assert.deepEqual(request, { operation: "prepare", taskId: "default" });
        return { status: "awaiting_confirmation", taskId: "default", operationId: `open-${++opens}`, message: "请核对参数。" };
      },
    };
    const inputs = { operation: "prepare", taskId: "default" };
    const first = await tool.call(inputs, context);
    assert.equal(JSON.parse(toolResultText(first.content)).operationId, "open-1");
    assert.deepEqual(await tool.call(inputs, context), first);
    const reopened = await tool.call(inputs, { ...context, toolUseId: "reopened" });
    assert.equal(JSON.parse(toolResultText(reopened.content)).operationId, "open-2");
    assert.equal(opens, 2);
  });
});
