import { z } from "zod";
import { energyPortfolioInputSchema } from "../energy/portfolio-input.js";
import { compareEnergyPortfolio } from "../energy/portfolio.js";
import type { Tool } from "./Tool.js";

const { $schema, ...inputSchema } = z.toJSONSchema(energyPortfolioInputSchema, { io: "input", target: "draft-7" });

export const energyPortfolioComparisonTool: Tool = {
  name: "EnergyPortfolioComparison",
  description: "独立调用合同能源跨措施组合初筛与敏感性分析。输入同一年度和计量口径的各措施档位、来源编号、年度收益和运维费用，以及预算、静态回收期等项目约束。同一措施的各档互斥，也可指定跨措施互斥组。完全重合的收益分量共用同一 overlapKey，部分重合时拆成共用和独立分量。在相同项目约束下分别求净现值最大、年减碳量最大、正年净收益下静态回收期最短、投资最少的非空组合，并识别无解时的约束冲突。净现值采用等额年末现金流初筛。电价、光伏报价及辐照等情景按对应收益或投资分量重算，也可检查水价盈亏平衡点。用已核定数据进行比选，将预测和待核档位标为 pending。",
  inputSchema: inputSchema as Tool["inputSchema"],
  decisionPolicy: "local",
  isReadOnly: () => true,
  isEnabled: () => true,
  async call(input, context) {
    context.abortSignal?.throwIfAborted();
    try {
      const result = await compareEnergyPortfolio(input, context.abortSignal);
      context.abortSignal?.throwIfAborted();
      return { content: JSON.stringify(result) };
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error;
      const issues = error.issues.slice(0, 8).map(issue => `${issue.path.join(".") || "输入"} ${issue.message}`);
      return { content: `请核对组合比选参数。\n${issues.join("\n")}`, isError: true };
    }
  },
};
