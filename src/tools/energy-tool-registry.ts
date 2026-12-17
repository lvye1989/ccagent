import { randomUUID } from "node:crypto";
import { z } from "zod";
import { energyFinancialIssueFields } from "../energy/office-tool-runtime.js";
import { energyPortfolioInputSchema } from "../energy/portfolio-input.js";
import { officeReportVariantLimit } from "../energy/office-report-variants.js";
import { solarPvInputFields } from "../energy/solar-pv.js";
import { energyTierCoefficientTableSchema } from "../energy/tier-coefficients.js";
import { transformerEfficiencyInputFields } from "../energy/transformer-efficiency.js";
import { energyProductCategories } from "../energy/types.js";
import { getCCAgentPath } from "../utils/paths.js";
import { distributedPhotovoltaicTool } from "./distributedPhotovoltaicTool.js";
import { throwEnergyToolFailure } from "./energy-tool-result.js";
import { energyPortfolioComparisonTool } from "./energyPortfolioComparisonTool.js";
import { energyPortfolioWorkflowRequestSchema, energyPortfolioWorkflowTool } from "./energyPortfolioWorkflowTool.js";
import { energyProjectContextTool, projectContextCollections } from "./energyProjectContextTool.js";
import { energyReportComposeTool } from "./energyReportComposeTool.js";
import { energySurveyCompleteTool } from "./energySurveyCompleteTool.js";
import { energyMeasureDiagnosisTool, measureInput, measureOutput } from "./energyMeasureDiagnosisTool.js";
import { energySurveyReviewTool } from "./energySurveyReviewTool.js";
import { energyTierCoefficientTableTool } from "./energyTierCoefficientTableTool.js";
import { energyWeatherDataTool, weatherDataSchema } from "./energyWeatherDataTool.js";
import { heatSourceComparisonTool, heatSourceToolSchema } from "./heatSourceComparisonTool.js";
import { heatingClimateCompensationTool, heatingToolSchema } from "./heatingClimateCompensationTool.js";
import { lightingOptimizationTool } from "./lightingOptimizationTool.js";
import { monitoringPlatformTool } from "./monitoringPlatformTool.js";
import { rainwaterReuseTool } from "./rainwaterReuseTool.js";
import { createToolIdempotencyKey, executeTool, type ToolExecutionDefinition } from "./tool-execution.js";
import type { Tool, ToolContext, ToolResult } from "./Tool.js";
import { transformerEfficiencyTool } from "./transformerEfficiencyTool.js";
import { waterSavingRetrofitTool } from "./waterSavingRetrofitTool.js";

type Input = Record<string, unknown>;
type ExecutionPolicy = Pick<ToolExecutionDefinition<Input, ToolResult>,
  "sideEffectLevel" | "idempotent" | "retryPolicy" | "timeoutMs" | "idempotencyManagedByRun">;

const local: ExecutionPolicy = { sideEffectLevel: "read", idempotent: true, timeoutMs: 5_000, retryPolicy: { maxRetries: 0 } };
const solver: ExecutionPolicy = { ...local, timeoutMs: 30_000, retryPolicy: { maxRetries: 3 } };
const lookup: ExecutionPolicy = { ...local, timeoutMs: 15_000, retryPolicy: { maxRetries: 3 } };
const write: ExecutionPolicy = { ...local, sideEffectLevel: "write", idempotent: false };
const exportReport: ExecutionPolicy = { ...write, timeoutMs: 60_000 };
const preparePortfolio: ExecutionPolicy = { ...write, timeoutMs: 30_000 };
const preparePortfolioWithDecision: ExecutionPolicy = { ...preparePortfolio, timeoutMs: 60_000 };
const humanWrite: ExecutionPolicy = { ...write, timeoutMs: Infinity };
const humanWeather: ExecutionPolicy = { ...humanWrite, sideEffectLevel: "external", retryPolicy: { maxRetries: 0 } };
const taskPattern = /^(?:default|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/u;
const taskId = z.string().max(40).refine(value => !value.trim() || taskPattern.test(value));
const text = z.string();
const identifier = text.min(1);
const rows = z.array(z.looseObject({}));
const number = z.number();
const count = number.int().nonnegative();
const nonnegative = number.nonnegative();
const dataObject = z.looseObject({});
const outputStatus = z.enum(["optimal", "partial", "pending", "infeasible", "unresolved"]);

const cardInput = z.strictObject({ operation: z.enum(["prepare", "read_result"]).nullish(), taskId: taskId.optional() });
const cardIdentity = { taskId: identifier, operationId: identifier };
const cardMessage = { taskId: identifier, message: text };
function cardResult(measurement: z.ZodType) {
  return z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("needs_clarification"), message: text }),
    z.looseObject({ status: z.literal("awaiting_confirmation"), ...cardIdentity, ...cardMessage,
      sequence: count.optional(), taskTitle: text.optional() }),
    z.looseObject({ status: z.literal("completed"), ...cardIdentity, result: measurement }),
    z.looseObject({ status: z.literal("pending_confirmation"), ...cardIdentity, ...cardMessage }),
    z.looseObject({ status: z.enum(["cancelled", "not_started"]), ...cardMessage }),
  ]);
}

const readings = z.record(text, z.looseObject({ value: number.nullable().optional() }));
const calculated = z.looseObject({ status: z.enum(["complete", "partial"]), calculations: readings });
const pvMountType = z.enum(["屋顶", "地面", "建筑墙面"]);
const pvAreaFields = { areaM2: number.positive(), mountType: pvMountType.optional(),
  usableRatio: number.positive().max(1).optional(), unitCostYuanPerW: number.positive().optional() };
const pvAreaOperations = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("estimate_by_area"), ...pvAreaFields }),
  z.strictObject({ operation: z.literal("compare_methods"), ...pvAreaFields,
    ...Object.fromEntries(solarPvInputFields.map(id => [id, text.max(100).optional()])) }),
]).superRefine((input, context) => {
  if (input.mountType === "建筑墙面" && input.unitCostYuanPerW === undefined) {
    context.addIssue({ code: "custom", path: ["unitCostYuanPerW"], message: "建筑墙面需要填写综合单价（元/W）。" });
  }
});
// Some model calls include a mounting hint when opening the card. The project
// and the user's confirmed inputs still determine the actual placement.
const pvPrepareWithMountHint = cardInput.extend({ operation: z.literal("prepare"), mountType: pvMountType })
  .transform(({ mountType: _mountType, ...request }) => request);
const pvInput = z.union([cardInput, pvPrepareWithMountHint, pvAreaOperations]);
const pvAreaEstimate = z.strictObject({ mountType: pvMountType, areaM2: number.positive(), usableAreaM2: nonnegative,
  panelCount: count, capacityKw: nonnegative, densityWPerM2: nonnegative, unitCostYuanPerW: number.positive(), investmentYuan: nonnegative,
}).superRefine((output, context) => {
  for (const [field, valid] of [
    ["usableAreaM2", output.usableAreaM2 <= output.areaM2],
    ["investmentYuan", Math.abs(output.investmentYuan - output.capacityKw * 1000 * output.unitCostYuanPerW) < 0.01],
  ] as const) {
    if (!valid) context.addIssue({ code: "custom", path: [field], message: "光伏面积与造价不一致。" });
  }
});
const pvComparison = z.strictObject({ areaMethod: pvAreaEstimate,
  loadMethod: z.strictObject({ status: z.enum(["complete", "partial"]), capacityKw: nonnegative.nullable(),
    investmentYuan: nonnegative.nullable(), generationKwh: nonnegative.nullable() }),
  delta: z.strictObject({ capacityKw: number.nullable(), investmentYuan: number.nullable() }),
  constraint: z.enum(["area_limited", "load_limited", "matched", "undetermined"]), recommendedCapacityKw: nonnegative.nullable(),
}).superRefine((output, context) => {
  const capacity = output.loadMethod.capacityKw;
  const expected = capacity === null ? null : Math.min(capacity, output.areaMethod.capacityKw);
  if (output.recommendedCapacityKw !== expected) {
    context.addIssue({ code: "custom", path: ["recommendedCapacityKw"], message: "推荐容量与两种测算不一致。" });
  }
});
const rawTransformerFields = Object.fromEntries(transformerEfficiencyInputFields.map(key => [
  key,
  (key === "transformerInBaseline" ? z.enum(["是", "否", "待核"])
    : key === "transformerOldModel" || key === "transformerNewModel" ? text : z.union([number, text])).optional(),
]));
const transformerInput = z.union([cardInput, z.strictObject({
  operation: z.literal("calculate"), inputs: z.strictObject(rawTransformerFields),
})]);
const waterResult = z.looseObject({
  status: z.enum(["optimal", "infeasible"]), annualSavingM3: nonnegative, investment: nonnegative, rows,
});
const rainfallResult = z.looseObject({
  status: z.enum(["feasible", "unattainable"]), annualReuseM3: nonnegative, units: count, investment: nonnegative, items: rows,
});
const lightingResult = z.looseObject({
  status: z.enum(["estimate", "optimal", "infeasible"]), annualSavingKwh: number, investment: nonnegative, rows,
});
const monitoringResult = z.looseObject({
  meterRows: rows, investment: z.looseObject({ total: nonnegative.nullable(), items: rows }),
});

const heatingResult = z.looseObject({ units: dataObject, finance: dataObject, formulaSources: dataObject,
  tiers: z.array(z.looseObject({ id: identifier, investment: number.nullable(), annualCarbonReductionTons: number.nullable(),
    annualHeatSavingGj: number.nullable(), sourceIds: z.array(text), missing: z.array(text) })).min(1),
});
const weatherPending = z.looseObject({ status: z.enum(["missing", "pending", "declined"]), message: text });
const weatherAvailable = z.looseObject({
  status: z.literal("available"), dataset: z.looseObject({ id: identifier }), dailyCount: count, hourlyCount: count,
  items: rows.optional(), total: count.optional(), nextOffset: count.nullable().optional(),
  bins: rows.optional(), periods: rows.optional(),
});
const weatherResult = z.discriminatedUnion("status", [weatherPending, weatherAvailable]);
const heatSourceResult = z.union([
  z.looseObject({ status: z.literal("pending"), weather: z.union([weatherPending, z.looseObject({
    status: z.literal("available"), dataset: z.looseObject({ id: identifier }), temperatureBins: rows,
  })]) }),
  z.looseObject({ draft: z.literal(true), assumptions: z.array(text), scenarios: rows.min(1), bestByObjective: dataObject, hours: nonnegative }),
]);

const checks = z.array(z.looseObject({ id: identifier, value: number.nullable(), limit: number,
  relation: z.enum(["<=", ">="]), passed: z.literal(true) }));
const candidate = z.looseObject({ tierIds: z.array(identifier).min(1), sourceIds: z.array(identifier),
  investment: nonnegative, annualNetBenefit: number, annualCarbonReductionTons: number,
  npv: number, paybackYears: nonnegative.nullable(), checks,
});
const portfolioResult = z.looseObject({
  status: outputStatus, baselineStatus: outputStatus, candidates: z.array(candidate),
  scenarios: z.array(z.looseObject({ status: outputStatus, orientation: identifier, label: identifier,
    candidate: candidate.nullable(),
  })).min(1),
  excludedTiers: rows, assumptions: dataObject,
});
const coefficientResult = z.looseObject({
  schemaVersion: z.literal(1), fingerprint: identifier, baseline: dataObject.nullable(), finance: dataObject.nullable(),
  rows: z.array(z.looseObject({ id: identifier, measureId: identifier, investment: nonnegative.nullable(),
    annualCarbonReductionTons: number.nullable(), sourceIds: z.array(text), missing: z.array(text),
  })),
  portfolioTiers: rows, sourceCatalog: z.record(text, text),
});

const rainfallInteger = z.union([z.int().nonnegative(), z.string().regex(/^\d*$/u), z.null()]);
const projectContextInput = z.strictObject({ section: text.max(80).optional(), query: text.max(300).optional(),
  taskId: text.max(40).optional(), collection: z.enum(projectContextCollections).optional(),
  productCategory: z.enum(energyProductCategories).optional(), id: text.nullable().optional(),
  year: rainfallInteger.optional(), offset: rainfallInteger.optional(),
  limit: z.int().min(1).max(120).optional(),
}).superRefine((input, ctx) => {
  if (input.productCategory && input.collection !== "products") {
    ctx.addIssue({ code: "custom", path: ["productCategory"], message: "此参数仅用于产品目录。" });
  }
  if (input.collection === "products" && input.limit !== undefined && input.limit > 40) {
    ctx.addIssue({ code: "too_big", origin: "number", maximum: 40, inclusive: true, path: ["limit"] });
  }
});
const task = { taskId: identifier };
const items = { items: rows };
const projectContextResult = z.union([
  z.looseObject({ ...task, title: identifier, fields: rows, chapters: z.array(text), sources: rows }),
  z.looseObject({ ...task, ...items }),
  z.looseObject({ ...task, results: rows }),
  z.looseObject({ ...task, item: dataObject, days: rows, totalDays: count }),
  z.looseObject({ ...task, versions: rows }),
  z.looseObject({ ...task, fields: rows, totalFields: count, status: identifier }),
]);
const workflowResult = z.union([
  z.looseObject({ ...task, ...items }),
  z.looseObject({ ...task, status: identifier, fingerprint: identifier, objectives: rows,
    stages: z.array(text), candidates: rows }),
  z.looseObject({ ...task, status: identifier, fingerprint: identifier, id: identifier, revision: count,
    candidates: rows, scenarios: rows, candidateCount: count, excludedTiers: rows }),
]);

const reportField = z.strictObject({ id: text.regex(/^[\w.-]{1,80}$/u), value: text.max(3_000).regex(/^[^\0]*$/u) });
const reportFields = z.array(reportField).max(60);
const reportBuildingType = text.trim().min(1).max(80).optional();
const reportVariant = z.strictObject({ contractType: z.enum(["entrusted", "shared"]),
  detail: z.enum(["concise", "full"]).optional(), focus: z.enum(["balanced", "npv", "carbon"]).optional() });
const format = z.enum(["docx", "pptx"]);
const reportFingerprint = text.regex(/^[a-f0-9]{64}$/u);
const reportInput = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("inspect"), section: text.max(80).refine(value => !!value.trim()).optional(),
    offset: count.max(1_000).optional() }),
  z.strictObject({ operation: z.literal("set_fields"), fields: reportFields.min(1) }),
  z.strictObject({ operation: z.literal("anchors"), reportId: z.uuid().optional(),
    factIds: z.array(text.regex(/^[\w.:-]{1,120}$/u)).min(1).max(25).optional() }),
  z.strictObject({ operation: z.literal("preflight"), fields: reportFields.optional(), buildingType: reportBuildingType }),
  z.strictObject({ operation: z.literal("compose"), fields: reportFields.optional(), buildingType: reportBuildingType,
    mode: z.enum(["draft", "formal"]).optional(), studyFingerprint: reportFingerprint.optional(),
    narrative: z.boolean().optional(), variants: z.array(reportVariant).min(1).max(officeReportVariantLimit).optional(),
    formats: z.array(format).min(1).max(2).optional() }),
]);
const downloadUrl = text.startsWith("/api/energy/database/projects/report-output?");
const reportDelivery = {
  reportId: identifier, name: identifier, generatedAt: identifier, templateVersion: identifier,
  missingFields: count, anchorFingerprint: reportFingerprint, downloadUrl,
  artifacts: z.array(z.looseObject({ id: identifier, name: identifier, format, downloadUrl })).min(1).max(2),
};
const validationIssue = z.looseObject({ code: identifier, itemId: identifier, location: identifier, message: identifier });
const validation = { passed: z.boolean(), missing: z.array(validationIssue), warnings: z.array(validationIssue) };
const blockedReport = z.looseObject({ code: z.literal("ENERGY_REPORT_PREFLIGHT"), error: identifier, ...validation });
const reportResult = z.discriminatedUnion("status", [
  z.looseObject({ status: z.literal("inspected"), templateVersion: identifier, chapters: rows, fields: rows }),
  z.looseObject({ status: z.literal("updated"), updated: count }),
  z.looseObject({ status: z.literal("anchors"), anchorFingerprint: reportFingerprint, facts: rows, evidence: rows }),
  z.looseObject({ status: z.literal("preflight"), templateVersion: identifier, anchorFingerprint: reportFingerprint, ...validation }),
  z.looseObject({ status: z.literal("completed"), ...task, ...reportDelivery }),
  z.looseObject({ status: z.literal("variants_completed"), ...task, anchorFingerprint: reportFingerprint,
    reports: z.array(z.looseObject(reportDelivery)).min(1).max(officeReportVariantLimit) }),
]);
const surveyInput = z.strictObject({ operation: z.enum(["inspect", "request_review"]).default("inspect") });
const surveyResult = z.looseObject({ status: z.enum(["resolve-conflicts", "needs-data", "ready", "verified", "stale", "cancelled"]),
  revision: count, fields: rows, conflicts: rows,
});

type PayloadCheck = (payload: unknown) => Array<Array<string | number>>;

function outputSchema(payloadSchema: z.ZodType, checkFinance: boolean, checkInputs?: PayloadCheck): z.ZodType<ToolResult> {
  return z.custom<ToolResult>((value: unknown) => !!value && typeof value === "object" &&
    "content" in value && typeof value.content === "string").superRefine((result, ctx) => {
    let payload: unknown;
    try { payload = JSON.parse(result.content as string); }
    catch {
      ctx.addIssue({ code: "custom", path: ["content"], message: "工具结果须为 JSON。" });
      return;
    }
    const validated = payloadSchema.safeParse(payload);
    if (!validated.success) {
      for (const issue of validated.error.issues) ctx.addIssue({ ...issue, path: ["content", ...issue.path] });
      return;
    }
    if (checkFinance) {
      for (const field of energyFinancialIssueFields(payload)) {
        ctx.addIssue({ code: "custom", path: ["content", ...field], message: "财务或工程系数超出允许范围。" });
      }
    }
    for (const field of checkInputs?.(validated.data) ?? []) {
      ctx.addIssue({ code: "custom", path: ["content", ...field], message: "结果与核定参数不一致。" });
    }
  });
}

function requestedTask(input: Input): string | undefined {
  const candidate = input.taskId;
  return typeof candidate === "string" && taskPattern.test(candidate) ? candidate : undefined;
}

function cardPolicy(input: Input): ExecutionPolicy {
  if (input.operation === "read_result" || input.operation === "calculate") return local;
  // A task selection question is possible unless a task was explicitly supplied.
  return requestedTask(input) ? write : humanWrite;
}

function weatherPolicy(usesWeather: boolean, context: ToolContext): ExecutionPolicy {
  // The Web callback can ask for consent and then persist an acquired dataset.
  // Its acquisition service owns the machine-time budget after consent.
  return usesWeather && context.readProjectWeather ? humanWeather : local;
}

function register(
  tool: Tool,
  inputSchema: z.ZodType<Input>,
  payloadSchema: z.ZodType,
  policy: ExecutionPolicy | ((input: Input, context: ToolContext) => ExecutionPolicy),
  unavailable: string,
  checkFinance = false,
  validateAgainstInput?: (payload: unknown, input: Input) => Array<Array<string | number>>,
) {
  if (!unavailable) throw new Error("Energy tools require an actionable failure message");
  const resultSchema = outputSchema(payloadSchema, checkFinance);
  const governed: Tool = {
    ...tool,
    async call(input, context) {
      const policyInput = input && typeof input === "object" && !Array.isArray(input) ? input : {};
      const selected = typeof policy === "function" ? policy(policyInput, context) : policy;
      const taskId = requestedTask(policyInput);
      const turn = context.executionScope;
      const callScope = context.sessionId && turn?.turnId && context.toolUseId
        ? [context.sessionId, turn.agentSessionId, turn.turnId, context.toolUseId] : undefined;
      // A new instruction to reopen/recompose gets a new tool invocation ID.
      const idempotencyKey = selected.sideEffectLevel === "write"
        ? createToolIdempotencyKey(taskId ?? (context.sessionId || "agent"), tool.name, callScope ?? randomUUID())
        : undefined;
      let parsedInput: Input | undefined;
      let preflightFailure: ToolResult | undefined;
      const validatedResult = validateAgainstInput ? outputSchema(payloadSchema, checkFinance,
        payload => parsedInput ? validateAgainstInput(payload, parsedInput) : []) : resultSchema;
      const result = await executeTool({
        name: tool.name, inputSchema, outputSchema: validatedResult, ...selected,
        async run(parsed, { signal }) {
          parsedInput = parsed;
          const response = await tool.call(parsed, { ...context, abortSignal: signal });
          if (response.isError) {
            if (tool.name === "EnergyReportCompose" && typeof response.content === "string") {
              try {
                if (blockedReport.safeParse(JSON.parse(response.content)).success) preflightFailure = response;
              } catch { /* The ordinary error mapping handles non-JSON tool errors. */ }
            }
            throwEnergyToolFailure(response, unavailable);
          }
          return response;
        },
      }, input, {
        caller: "agent",
        taskId,
        signal: context.abortSignal,
        idempotencyKey,
        authorizeReplay: context.assertEnergyExecutionCurrent,
        ...(callScope && { archiveDirectory: getCCAgentPath("energy", "tool-execution"),
          ...(idempotencyKey && !selected.idempotencyManagedByRun
            && { idempotencyDirectory: getCCAgentPath("energy", "tool-execution", "agent-receipts") }) }),
      });
      context.abortSignal?.throwIfAborted();
      if (result.ok) return result.value;
      if (preflightFailure) return { ...preflightFailure, ...(result.executionOutcome && { executionOutcome: result.executionOutcome }) };
      return {
        isError: true,
        content: JSON.stringify({ status: "error", error: result.error }),
        ...(result.executionOutcome && { executionOutcome: result.executionOutcome }),
      };
    },
  };
  return { tool: governed, inputSchema, outputSchema: resultSchema, policy };
}

const cardUnavailable = "请在当前合同能源任务的交互式对话中打开参数卡，或使用有效任务编号读取已确认结果。";
const reportUnavailable = "请在合同能源项目任务中查看报告字段，核对输入值后再保存或生成。";
function heatingCarbonIssues(payload: unknown, input: Input): Array<Array<string | number>> {
  const result = heatingResult.safeParse(payload);
  const request = heatingToolSchema.safeParse(input);
  if (!result.success || !request.success) return [];
  const factors = new Map(request.data.tiers.map(tier =>
    [tier.id, tier.carbonFactorKgPerGj ?? request.data.carbonFactorKgPerGj]));
  return result.data.tiers.flatMap(({ id, annualCarbonReductionTons: carbon, annualHeatSavingGj: heat }, index) => {
    const factor = factors.get(id);
    if (factor === undefined || heat === null) return carbon === null ? [] : [["tiers", index, "annualCarbonReductionTons"]];
    const expected = heat * factor / 1000;
    return carbon === null || Math.abs(carbon - expected) > Math.max(1e-6, Math.abs(expected) * 0.01)
      ? [["tiers", index, "annualCarbonReductionTons"]] : [];
  });
}

export const energyToolRegistrations = [
  register(energyMeasureDiagnosisTool, measureInput, measureOutput,
    input => input.operation === "request_review" ? humanWrite : local, "请在当前任务对话中诊断改造机会。"),
  register(waterSavingRetrofitTool, cardInput, cardResult(waterResult), cardPolicy, cardUnavailable),
  register(rainwaterReuseTool, cardInput, cardResult(rainfallResult), cardPolicy, cardUnavailable),
  register(lightingOptimizationTool, cardInput, cardResult(lightingResult), cardPolicy, cardUnavailable),
  register(monitoringPlatformTool, cardInput, cardResult(monitoringResult), cardPolicy, cardUnavailable),
  register(distributedPhotovoltaicTool, pvInput, z.union([cardResult(calculated), pvAreaEstimate, pvComparison]),
    input => input.operation === "estimate_by_area" || input.operation === "compare_methods" ? local : cardPolicy(input),
    "请核对面积、铺装比例和综合单价。建筑墙面需提供已核定的单价。"),
  register(transformerEfficiencyTool, transformerInput, z.union([cardResult(calculated), calculated]), cardPolicy,
    "合同能源任务请使用 prepare 打开参数卡并确认。独立试算时在 inputs 中填写参数。"),
  register(heatingClimateCompensationTool, heatingToolSchema, heatingResult,
    (input, context) => weatherPolicy(!!input.weather, context),
    "请核对供热气候补偿测算参数、采暖基准和各热表计量周期。", true, heatingCarbonIssues),
  register(heatSourceComparisonTool, heatSourceToolSchema, heatSourceResult,
    (input, context) => weatherPolicy(!!input.weather && !input.bins, context),
    "请提供核定温度档和热负荷，或使用项目气象数据统计分档时数。"),
  register(energyWeatherDataTool, weatherDataSchema, weatherResult, (_, context) => weatherPolicy(true, context),
    "请核对气象数据查询范围。计算采暖度日数还需核定采暖基准温度和热表计量周期。"),
  register(energyPortfolioComparisonTool, energyPortfolioInputSchema, portfolioResult, solver,
    "请核对档位系数、计量口径和组合约束。", true),
  register(energyTierCoefficientTableTool, energyTierCoefficientTableSchema, coefficientResult, solver,
    "请核对签认基线、工程参数和档位资料来源。", true),
  register(energyPortfolioWorkflowTool, energyPortfolioWorkflowRequestSchema, workflowResult,
    input => input.operation !== "prepare" ? local :
      (input.input as { decisionBackend?: string } | undefined)?.decisionBackend === "jev" ? preparePortfolioWithDecision : preparePortfolio,
    "请在对应合同能源项目的对话中生成或读取正式候选版本。", true),
  register(energyProjectContextTool, projectContextInput, projectContextResult, lookup,
    "请核对数据库分类、检索条件或任务编号。"),
  register(energyReportComposeTool, reportInput, reportResult,
    input => input.operation === "compose" ? { ...exportReport, timeoutMs: input.narrative ? 180_000 : 60_000 }
      : input.operation === "set_fields" ? write : lookup, reportUnavailable),
  register(energySurveyCompleteTool, z.strictObject({ source: z.string().trim().min(1).max(200).optional(),
    fieldIds: z.array(z.string().min(1).max(100)).min(1).max(500).optional() }),
    z.looseObject({ status: z.enum(["cancelled", "empty", "updated"]), applied: count, revision: count }),
    humanWrite, "请在当前合同能源任务的对话中补全调研报告。"),
  register(energySurveyReviewTool, surveyInput, surveyResult,
    input => input.operation === "request_review" ? humanWrite : local,
    "请在当前合同能源任务的对话中核验调研数据。"),
];
