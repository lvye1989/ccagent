import { z } from "zod";
import { EnergyError } from "./energy-error.js";
import { specialNames, specialRequest, specialTier } from "./office-special-measures.js";
import { heatTier } from "./office-additional-measures.js";
import type { OfficeHeatSourceComparison } from "./office-heat-source-comparison.js";
import type { StudyRun } from "./office-study.js";
import { studyInputSchema } from "./office-study-input.js";

const money = z.number().nonnegative().max(1e12);
const pct = z.number().min(0).max(100);
const text = z.string().trim().min(1).max(140).regex(/^[^\u0000-\u001f]+$/u);
export const contractRequest = z.strictObject({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/), basis: text, budget: money.positive(),
  years: z.number().int().min(1).max(40), discount: pct, maintenance: money, payroll: money,
  incomeTax: pct, vat: pct, equity: pct.positive(), bankRate: pct.optional(), bankTerm: z.number().int().positive().optional(),
  terms: z.discriminatedUnion("mode", [
    z.strictObject({mode: z.literal("owner")}),
    z.strictObject({mode: z.literal("shared"), share: pct}),
    z.strictObject({mode: z.literal("entrusted"), fee: money, power: money, utilities: money}),
    z.strictObject({mode: z.literal("guaranteed"), guaranteedKwh: money.positive(), compensationPerKwh: money, cap: money}),
  ]),
  heat: z.strictObject({revision: z.number().int().positive(), construction: money, gasM3: money.optional(),
    heatGj: money.optional()}).optional(),
  specials: z.array(specialRequest).max(4).optional(),
  quotes: z.array(z.strictObject({id:text, units:z.number().int().positive(), unitPrice:money.positive(),
    installation:money, maintenance:money, source:text})).max(120).optional(),
});

type Heat = Awaited<ReturnType<OfficeHeatSourceComparison["read"]>>;
const reject = (message: string): never => { throw new EnergyError(message, 422, "ENERGY_CONTRACT_INPUT"); };

export function contractInput(parent: StudyRun, args: z.infer<typeof contractRequest>, heat?: Heat) {
  if (!parent.audit || args.fingerprint !== parent.fingerprint) throw new EnergyError("请刷新审计比选。",409);
  const input = structuredClone(parent.input);
  const { portfolio, financialReview: review } = input;
  const { terms, years, discount, payroll, maintenance, equity, bankRate, bankTerm } = args;
  const sourceId = "contract-scenario";
  const labels = { owner: "业主自投", shared: "效益分享", entrusted: "能源费用托管", guaranteed: "节能量保证（业主视角）" };
  input.boundary = labels[terms.mode] + " · 审计方案合同情景复算，未经签认。";
  input.sources.push({id:sourceId,kind:"assumption",title:args.basis});
  input.notes = input.notes.filter(n => !/^(业主自投税前|未计新增运维|未提供预算|本次试算以页面输入)/u.test(n));
  input.notes.unshift("按输入的合同及融资条件复算。未补充的工程报价沿用审计初筛估算，未列明的进项税、附加税、残值与调价按零试算。");
  portfolio.finance = {analysisYears:years,discountRatePct:discount};
  portfolio.constraints.budget = args.budget;
  review.sourceId = sourceId;
  review.projectMaintenance = maintenance;
  review.contract = terms.mode === "entrusted" ? {type:"entrusted", annualServiceFee:terms.fee,
    baselinePowerCost:terms.power, baselineUtilitiesCost:terms.utilities, sourceId}
    : {type:"shared", companySharePct:terms.mode === "shared" ? terms.share : 100, sourceId};
  if (terms.mode === "guaranteed") {
    input.guarantee = { guaranteedKwh:terms.guaranteedKwh, compensationPerKwh:terms.compensationPerKwh, cap:terms.cap };
    input.notes.push("保证节电量 " + terms.guaranteedKwh + " kWh/年，差额按 " + terms.compensationPerKwh +
      " 元/kWh 补偿，年上限 " + terms.cap + " 元。补偿只计入业主现金流，不计入物理节能或减碳。");
  }
  Object.assign(review.values,{financePayroll:String(payroll), financeIncomeTaxPct:String(args.incomeTax),
    financeVatOutputPct:String(args.vat), financeEquityPct:String(equity), financeDepreciationYears:String(years)});
  if (equity < 100) {
    if (bankRate == null || !bankTerm || bankTerm > years) return reject("请核对借款利率与还款期限。");
    Object.assign(review.values,{financeBankRatePct:String(bankRate), financeBankConstructionRatePct:String(bankRate),
      financeBankTerm:String(bankTerm), financeBankMethod:"principal"});
  }
  const quoted = new Set<string>();
  for (const q of args.quotes ?? []) {
    const tier = portfolio.tiers.find(t=>t.id === q.id);
    const cost = review.costs.find(t=>t.tierId === q.id);
    if (!tier || !cost || tier.capacity !== q.units || quoted.has(q.id)) return reject("报价与工程量不符或重复。");
    quoted.add(q.id);
    tier.investment = q.units*q.unitPrice + q.installation;
    tier.annualOperatingCost = q.maintenance;
    cost.construction = q.installation;
    cost.sourceId = "quote-" + q.id;
    tier.sourceIds = [...(tier.sourceIds ?? []).filter(id => !id.endsWith("-price")), cost.sourceId];
    input.sources.push({id:cost.sourceId,kind:"estimate",title:q.source+"，"+q.units+" × "+q.unitPrice+" 元，安装 "+q.installation+" 元"});
  }
  if (quoted.size) input.notes.push("原审计分析中的参考价只作历史记录，覆盖项按档位报价及建安费明细复算。");
  if (args.heat) {
    if (!heat?.enabled || !heat.input || !heat.result || heat.revision !== args.heat.revision) return reject("热源比选未启用或已更新，请刷新。");
    if (args.heat.gasM3 !== undefined) input.gasM3 = args.heat.gasM3;
    if (args.heat.heatGj !== undefined) input.heatGj = args.heat.heatGj;
    if (portfolio.constraints.minElectricitySavingKwh === 0) delete portfolio.constraints.minElectricitySavingKwh;
    const heatId = "heat-v" + heat.revision;
    input.sources.push({id:heatId,kind:"design",title:heat.input.basis?.slice(0,800) || "待核热源条件"});
    let added = 0;
    for (const row of heat.result.scenarios.slice(1)) {
      const gaps: string[] = [];
      const tier = heatTier({scenarioId:row.id,input:heat.input},portfolio.finance,gaps);
      if (!tier.benefits || tier.investment === null || args.heat.construction > tier.investment) {
        input.notes.push(row.name + "未参选，" + (gaps.join("、") || "建安费超出投资")); continue;
      }
      const id = "heat-" + row.id;
      portfolio.tiers.push({id,name:row.name,measureId:"heat-source",investment:tier.investment,
        annualOperatingCost:tier.annualOperatingCost, benefits:tier.benefits, sourceIds:[heatId,sourceId]});
      review.costs.push({tierId:id,construction:args.heat.construction,sourceId:sourceId});
      added++;
    }
    if (!added) return reject("无可行热源档位，请补齐负荷、容量、报价、排放及运维依据。");
    input.notes.push("热源档位取自本任务第 " + heat.revision + " 版，按同等供热服务逐项核算电、气、热，转供时计入新增用电。");
  }
  const seen = new Set<string>();
  for (const {inputs:x,maintenance:annualOperatingCost,source} of args.specials ?? []) {
    if (seen.has(x.kind)) return reject("同一专项请仅填报一次。");
    seen.add(x.kind);
    const e = parent.audit.evidence;
    if (!e.gridKgPerKwh || !e.electricityPrice || !input.baselineSourceId) return reject("专项缺少基准、电价或电力排放因子。");
    const {saving,detail,...cost} = specialTier(x,input.electricityKwh);
    const id = "special-" + x.kind, name = specialNames[x.kind];
    input.sources.push({id,kind:"estimate",title:source+"，"+cost.capacity+" "+cost.capacityUnit+" × "+x.unitPrice+
      " 元，安装 "+x.installation+" 元，年运维 "+annualOperatingCost+" 元。"});
    input.notes.push(name+"按专项假设试算。"+detail+"。年净节电 "+saving.toFixed(2)+" kWh，按审计均价计费。");
    portfolio.tiers.push({id,measureId:x.kind,name,...cost,annualOperatingCost,
      sourceIds:[id,sourceId,input.baselineSourceId,...input.sources.filter(s=>["carbon","grid-reference","bills"].includes(s.id)).map(s=>s.id)].filter((s,i,a)=>a.indexOf(s)===i),
      benefits:[{driver:"electricity",annualElectricitySavingKwh:saving,annualRevenue:saving*e.electricityPrice,
        annualCarbonReductionTons:saving*e.gridKgPerKwh/1000}]});
    review.costs.push({tierId:id,construction:x.installation,sourceId:id});
  }
  const result = studyInputSchema.safeParse(input);
  if (!result.success) return reject("请核对情景参数，" + result.error.issues[0]?.message);
  return result.data;
}
