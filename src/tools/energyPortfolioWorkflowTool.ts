import { energyToolFailure } from "./energy-tool-result.js";
import { z } from "zod";
import { objectiveSchema } from "../energy/office-objectives.js";
import { officePortfolioPreparationSchema } from "../energy/office-project-execution.js";
import type { Tool } from "./Tool.js";

export const energyPortfolioWorkflowRequestSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("list") }),
  z.strictObject({ operation: z.literal("study"), objective: objectiveSchema.optional() }),
  z.strictObject({ operation: z.literal("read"), id: z.uuid() }),
  z.strictObject({ operation: z.literal("prepare"), input: officePortfolioPreparationSchema }),
]);
export type EnergyPortfolioWorkflowRequest = z.infer<typeof energyPortfolioWorkflowRequestSchema>;
const { $schema, ...inputSchema } = z.toJSONSchema(energyPortfolioWorkflowRequestSchema, { io: "input", target: "draft-7" });

export const energyPortfolioWorkflowTool: Tool = {
  name: "EnergyPortfolioWorkflow",
  description: "在当前合同能源项目中生成可供工程师审定的组合候选。先用 EnergyProjectContext collection=baseline 读取当前核定版本、指纹和启用方向。从项目资料核对每档工程参数、运维、来源编号、预算、回收目标和财务年限，待核档位标为 estimate。prepare 从签认基线重算系数和组合。合同类型明确时可传 contractType，托管默认在相同约束下按最低投资比选，效益分享默认按全投资 NPV 比选。正式财务复算须按已核定资料传 financialReview，包含相应合同条款、逐档建安费和财务参数。资料缺失时仅作技术筛选，说明待核项，禁止编造输入。全投资与资本金 NPV、IRR、静态与动态回收期必须用完整现金流，按 preference.orientation 指定目标。IRR 或回收期口径不明确先询问。IRR 导向使用 objectives 和候选排名，无唯一税后 IRR 的候选不参与该指标排序。decision 供工程师复核。只有用户明确要求 Jev 才传 decisionBackend=jev。study 查询本任务最近多目标情景试算及待核问题，审计业主自投初算的合同类型待核。list 或 read 查询已有版本，工程师在数据库审定后联合导出。",
  inputSchema: { type: "object", ...inputSchema } as Tool["inputSchema"],
  decisionPolicy: "local",
  isEnabled: () => true,
  isReadOnly: () => false,
  async call(input, context) {
    if (!context.runEnergyPortfolioWorkflow) return { content: "请在对应合同能源项目的对话中生成或读取正式候选版本。", isError: true };
    const parsed = energyPortfolioWorkflowRequestSchema.safeParse(input);
    if (!parsed.success) return { content: parsed.error.issues.slice(0, 6).map(issue => `${issue.path.join(".")} ${issue.message}`).join("\n"), isError: true };
    try { return { content: JSON.stringify(await context.runEnergyPortfolioWorkflow(parsed.data, context.abortSignal)) }; }
    catch (error) {
      context.abortSignal?.throwIfAborted();
      return energyToolFailure(error instanceof Error ? error.message : "暂时无法生成组合候选。", error);
    }
  },
};
