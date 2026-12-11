import { z } from "zod";
import { calculateHeatingClimateCompensation, heatingClimateCompensationSchema } from "../energy/heating-climate-compensation.js";
import type { Tool } from "./Tool.js";

const { $schema, ...inputSchema } = z.toJSONSchema(heatingClimateCompensationSchema, { io: "input", target: "draft-7" });

export const heatingClimateCompensationTool: Tool = {
  name: "HeatingClimateCompensation",
  description: "独立调用供热气候补偿分档工具，计算两点供水温度补偿、节热初算、实测核验和合同收益。读取当前项目已填的供热改造参数时，调用 EnergyProjectContext 的 baseline 分类并搜索“供暖气候补偿”。用已确认的核验边界状态、同口径修正后实测基线热量和报告期热表实测用热量填 verification，将核验资料编号传入 sourceIds。原始实测基线只有在确认工况相同且核定无需修正后才可用于核验。热费和等效热价只传入 estimate，实际计量热价用于 billing；仅在账单或合同确认后将 billing.confirmed 设为 true。缺失数据可省略，返回待核项。",
  inputSchema: inputSchema as Tool["inputSchema"],
  decisionPolicy: "local",
  isReadOnly: () => true,
  isEnabled: () => true,
  async call(input, context) {
    context.abortSignal?.throwIfAborted();
    try {
      return { content: JSON.stringify(calculateHeatingClimateCompensation(input)) };
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error;
      const issues = error.issues.slice(0, 8).map(issue => `${issue.path.join(".") || "输入"} ${issue.message}`);
      return { content: `请核对供热气候补偿测算参数。\n${issues.join("\n")}`, isError: true };
    }
  },
};
