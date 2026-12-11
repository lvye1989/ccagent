import { z } from "zod";
import { calculateHeatingClimateCompensation, heatingClimateCompensationSchema } from "../energy/heating-climate-compensation.js";
import type { Tool } from "./Tool.js";

const { $schema, ...inputSchema } = z.toJSONSchema(heatingClimateCompensationSchema, { io: "input", target: "draft-7" });

export const heatingClimateCompensationTool: Tool = {
  name: "HeatingClimateCompensation",
  description: "独立调用供热气候补偿分档工具。适合对比一个或多个供热改造档位、计算两点气候补偿供水设定、初算节热、实测核验或评估合同收益。直接传入已有资料，每档可单独提供报价、年运维、设计节热率、热表数据、计费方式和来源编号。缺失数据可省略，返回待核项。热费折算的基准只用于初算。仅凭预测热量不得填写实测或核定结算；仅在账单或合同确认后才将 billing.confirmed 设为 true。",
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
