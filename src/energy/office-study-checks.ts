import type { AuditEvidence } from "./office-audit-extraction.js";
import type { StudyRun } from "./office-study.js";
import { EnergyError } from "./energy-error.js";
import { evaluateObjectives } from "./office-objectives.js";
import { netPresentValue } from "./finance-math.js";

// Compare like calendar months. A flagged month is an investigation lead, never a quantified saving.
export function monthlyFindings(e: AuditEvidence) {
  return (["electricity","water"] as const).flatMap(resource => {
    const rows = e.bills.filter(b => b.resource === resource);
    const current = rows.filter(b => b.year === e.year);
    if (current.length !== 12) return [];
    const pairs = current.flatMap(b => {
      const old = rows.find(o => o.year === b.year-1 && o.month === b.month);
      if (!old) return [];
      return [{b,old,delta:b.quantity-old.quantity}];
    });
    if (pairs.length !== 12) return [];
    const power = resource === "electricity";
    const title = power ? "用电" : "用水";
    const fmt = (n:number) => n.toLocaleString("zh-CN",{maximumFractionDigits:2});
    const peak = pairs.sort((a,b)=>b.delta-a.delta)[0]!;
    const volume = pairs.reduce((s,{b,old})=>s+(old.quantity ? (b.quantity-old.quantity)*old.amount/old.quantity : 0),0);
    const delta = pairs.reduce((s,{b,old})=>s+b.amount-old.amount,0);
    const statements = [];
    if (pairs.every(({old})=>old.quantity>0)) statements.push(title+"费用同比变动 "+fmt(delta)+" 元。按上年同月均价分解，用量变化影响 "+
      fmt(volume)+" 元，均价变化影响 "+fmt(delta-volume)+" 元。");
    if (peak.delta > 0) statements.push(title+"同比增量最大的是 "+peak.b.month+" 月，较上年同期增加 "+fmt(peak.delta)+
      (power?" kWh":" m³")+"（原文第 "+peak.old.page+"、"+peak.b.page+" 页）。"+
      (power?"先比对气温、工作日及夜间负荷曲线。":"先比对抄表间隔、灌溉和夜间流量。"));
    return statements;
  });
}

export function verifyStudyNumbers(run: StudyRun) {
  const fail = (detail: string): never => { throw new EnergyError("方案数据未通过复核，请重新比选。" + detail,409,"ENERGY_STUDY_CHECK"); };
  const near = (a:number,b:number) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a-b)<0.005;
  const tiers = new Map(run.input.portfolio.tiers.map(t=>[t.id,t]));
  const {analysisYears,discountRatePct} = run.input.portfolio.finance;
  const sources = new Set(run.input.sources.map(s=>s.id));
  if (run.audit) {
    const e = run.audit.evidence;
    if (e.projectName!==run.input.projectName || e.year!==run.input.year || !near(e.electricityKwh,run.input.electricityKwh) ||
      !near(e.waterM3,run.input.waterM3)) fail("审计基准不一致");
    for (const annual of e.annual) for (const resource of ["electricity","water"] as const) {
      const bills = e.bills.filter(b=>b.year===annual.year && b.resource===resource);
      if (bills.length!==12 || new Set(bills.map(b=>b.month)).size!==12 ||
        !near(bills.reduce((s,b)=>s+b.quantity,0),resource==="electricity"?annual.electricityKwh:annual.waterM3) ||
        !near(bills.reduce((s,b)=>s+b.amount,0),resource==="electricity"?annual.electricityCost:annual.waterCost)) fail("账单合计不一致");
    }
  }
  for (const {id,metrics:m,financialReview:f} of run.candidates) {
    const selected = m.tierIds.map(k=>tiers.get(k));
    if (new Set(m.tierIds).size!==selected.length || selected.some(t=>!t || !t.sourceIds?.length || t.sourceIds.some(s=>!sources.has(s))) ||
      !near(selected.reduce((s,t)=>s+(t?.investment??NaN),0),m.investment) ||
      !near(selected.reduce((s,t)=>s+(t?.annualOperatingCost??NaN),0),m.annualOperatingCost)) fail(id+" 投资、运维或来源不一致");
    for (const [flows,npv] of [[f.projectFlows,f.projectNpv],[f.equityFlows,f.equityNpv]] as const) {
      if (flows.length!==analysisYears+1 || !near(netPresentValue(-flows[0]!,flows.slice(1),discountRatePct/100),npv)) fail(id+" 现金流与净现值不符");
    }
  }
  const goals = evaluateObjectives(run.candidates.map(c=>({...c,risk:[]})),run.weights);
  if (goals.length!==run.objectives.length || goals.some((g,i)=>g.candidateId!==run.objectives[i]?.candidateId ||
    g.code!==run.objectives[i]?.code || g.value!==run.objectives[i]?.value)) fail("目标排序与候选指标不一致");
}
