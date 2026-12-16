import { z } from "zod";
import { energyToolFailure } from "./energy-tool-result.js";
import { EnergyError } from "../energy/energy-error.js";
import { buildEnergyTierCoefficientTable, energyTierCoefficientTableSchema } from "../energy/tier-coefficients.js";
import type { Tool } from "./Tool.js";

const { $schema, ...inputSchema } = z.toJSONSchema(energyTierCoefficientTableSchema, { io: "input", target: "draft-7" });

export const energyTierCoefficientTableTool: Tool = {
  name: "EnergyTierCoefficientTable",
  description: "调用七类合同能源单措施公式，批量生成统一分档系数表。传入数据库已签认的基线版本、已启用方向、统一财务参数及各档工程参数与来源。合同类型明确时可传 contractType，托管走合规视角，效益分享走价值视角。初估、缺项和未启用方向会列为待核。返回投资、年运维、年收益、各能源节约量、减碳、NPV、回收期及来源。组合比选可直接使用返回的 portfolioTiers 和 finance。项目档位的底稿和报价用 sourceIds 标注，完全重复的收益使用同一 overlapKey，部分重复使用 overlapShares 和核定占比依据。",
  inputSchema: inputSchema as Tool["inputSchema"],
  decisionPolicy: "local",
  isReadOnly: () => true,
  isEnabled: () => true,
  async call(input, context) {
    context.abortSignal?.throwIfAborted();
    try {
      const result = await context.previewEnergyTiers?.(input, context.abortSignal)
        ?? await buildEnergyTierCoefficientTable(input, { workspace: context.cwd, signal: context.abortSignal });
      return { content: JSON.stringify(result) };
    } catch (error) {
      if (error instanceof EnergyError) return energyToolFailure(error.message, error);
      if (!(error instanceof z.ZodError)) throw error;
      const issues = error.issues.slice(0, 8).map(issue => `${issue.path.join(".") || "输入"} ${issue.message}`);
      return { content: `请核对统一分档测算参数。\n${issues.join("\n")}`, isError: true };
    }
  },
};
