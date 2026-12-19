import { z } from "zod";
import { implementationPlan } from "./measure-rules.js";

const limit = 1e12;
const signed = z.number().min(-limit).max(limit);
const nonnegative = z.number().min(0).max(limit);
const id = z.string().trim().min(1).max(140).regex(/^[^\u0000-\u001f\u007f]+$/u);

const claim = z.strictObject({
  name: id.optional(),
  annualRevenue: signed.describe("该项年毛收益（元/年），先与核定收费口径对齐。负数表示新增支出。"),
  driver: z.enum(["electricity", "pv_electricity", "water", "heat", "gas", "other"]).describe("electricity 为随电价变动的节电收益，pv_electricity 为随电价和日照变动的光伏收益，water 为随水价变动的节水收益。固定合同收益用 other。"),
  overlapKey: id.optional().describe("相同计量边界、对象、期间、基线且完全重合的收益/物理节约使用同一编号，每个编号只计一项。部分重合应先拆分为重合和独立分量。"),
  annualElectricitySavingKwh: signed.optional().describe("本项年度净购电节约量（kWh），含可替代购电的光伏自用量。"),
  annualWaterSavingM3: signed.optional(),
  annualHeatSavingGj: signed.optional(),
  annualGasSavingM3: signed.optional(),
  annualCarbonReductionTons: signed.describe("与本项收益同范围的年减碳量（tCO₂e）。有依据确认无减碳时填 0。"),
});

export const energyPortfolioInputSchema = z.strictObject({
  finance: z.strictObject({
    analysisYears: z.number().int().min(1).max(40),
    discountRatePct: z.number().min(0).max(100),
  }).describe("统一财务期和折现率（%）。使用稳定的年末现金流，年净收益和静态回收期按组合重算。"),
  constraints: z.strictObject({
    budget: nonnegative.describe("组合总投资预算上限（元）。"),
    maxPaybackYears: z.number().positive().max(100).optional().describe("组合静态回收期上限（年）。"),
    minElectricitySavingKwh: nonnegative.optional(),
    minWaterSavingM3: nonnegative.optional(),
    minCarbonReductionTons: nonnegative.optional(),
    maxPvGenerationKwh: nonnegative.optional().describe("全部光伏的年发电量消纳上限（kWh），由项目用电量和已核实消纳系数得出。"),
    maxPvRoofAreaM2: nonnegative.optional(),
    maxPvCapacityKw: nonnegative.optional(),
    requiredMeasures: z.array(id).max(40).optional().describe("必须选择一个档位的措施编号，例如满足结算边界所需的计量措施。"),
  }),
  tiers: z.array(z.strictObject({
    id: id.describe("全局唯一档位编号。"),
    measureId: id.describe("措施方向编号，同方向最多选择一个档位。"),
    incrementalAfter: z.array(id).min(1).max(20).optional().describe("增量收益所依据的前置档位 ID，须提供复测来源，按技术措施编号校验。"),
    name: id.optional(),
    status: z.enum(["confirmed", "pending"]).optional().describe("项目信息待核或只可初算时填 pending。"),
    capacity: nonnegative.optional().describe("用于敏感性的已核实规模，如光伏装机、设备套数、灯具数量。"),
    capacityUnit: id.optional(),
    investment: nonnegative.nullish().describe("档位投资（元）。"),
    annualOperatingCost: nonnegative.nullish().describe("本档新增年运维（元/年）。核定为零时填 0。"),
    benefits: z.array(claim).max(12).optional().describe("拆分后的年毛收益和物理节约项，独立叠加与共用计量边界须以项目证据区分。仅投资或运维且已确认无直接收益时传空数组。"),
    pv: z.strictObject({
      generationKwh: nonnegative.describe("年发电量（kWh）。"),
      variableInvestment: nonnegative.optional().describe("随光伏单价变化的本档投资部分（元）。"),
      roofAreaM2: nonnegative.optional().describe("屋顶占用（m²）。仅使用地面或墙面可填已核实的 0。"),
      capacityKw: nonnegative.optional().describe("并网容量（kW）。"),
    }).optional().describe("光伏档位必须提供；其他措施可省略。"),
    sourceIds: z.array(id).min(1).max(20).optional().describe("逐档项目资料来源编号。缺少时该档待核。"),
  })).min(1).max(120),
  mutualExclusions: z.array(z.strictObject({ id, tierIds: z.array(id).min(2).max(60) })).max(40).optional()
    .describe("跨方向的额外互斥组，每组列出的档位最多选一个。"),
  carbonWeight: nonnegative.optional().describe("仅兼容历史请求，已停用。减碳按年减碳量最大求解。"),
  economyBudgetPct: z.number().positive().max(100).optional().describe("仅兼容历史请求，已停用。所有目标使用项目预算上限。"),
  economyElectricityTargetPct: z.number().min(0).max(100).optional().describe("仅兼容历史请求，已停用。所有目标使用同一节电下限。"),
  waterPricePerM3: nonnegative.optional().describe("已确认的基准计量水价（元/m³），用于求水价盈亏平衡。"),
  sensitivity: z.boolean().optional().describe("默认执行敏感性分析。"),
}).superRefine((input, ctx) => {
  const tierIds = new Set<string>();
  input.tiers.forEach((tier, index) => {
    if (tierIds.has(tier.id)) ctx.addIssue({ code: "custom", path: ["tiers", index, "id"], message: "档位编号不能重复。" });
    tierIds.add(tier.id);
    if (tier.incrementalAfter) {
      const ids=tier.incrementalAfter;
      const ok=ids.every(previous=>input.tiers.some(t=>t.id===previous &&
        implementationPlan([t.measureId,tier.measureId]).rules.some(r=>r.after===tier.measureId && r.kind==="increment")));
      if (!ok || !tier.sourceIds?.length || new Set(ids).size!==ids.length) {
        ctx.addIssue({code:"custom",path:["tiers",index,"incrementalAfter"],message:"增量收益须注明复测来源，并引用不重复的有效前置档位。"});
      }
    }
    const keys = (tier.benefits ?? []).flatMap(benefit => benefit.overlapKey ? [benefit.overlapKey] : []);
    if (new Set(keys).size !== keys.length) ctx.addIssue({ code: "custom", path: ["tiers", index, "benefits"], message: "同一档位的重合收益编号不能重复。" });
    if (tier.investment != null && (tier.pv?.variableInvestment ?? 0) > tier.investment) {
      ctx.addIssue({ code: "custom", path: ["tiers", index, "pv", "variableInvestment"], message: "随光伏单价变动的投资不能超过本档投资。" });
    }
  });
  const groupIds = new Set<string>();
  input.mutualExclusions?.forEach((group, index) => {
    if (groupIds.has(group.id) || new Set(group.tierIds).size !== group.tierIds.length || group.tierIds.some(tierId => !tierIds.has(tierId))) {
      ctx.addIssue({ code: "custom", path: ["mutualExclusions", index], message: "互斥组编号须唯一，并引用不同的现有档位。" });
    }
    groupIds.add(group.id);
  });
});

export type PortfolioInput = z.infer<typeof energyPortfolioInputSchema>;
export type PortfolioTier = PortfolioInput["tiers"][number];
export type PortfolioBenefit = NonNullable<PortfolioTier["benefits"]>[number];
