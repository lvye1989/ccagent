import { randomUUID,createHash } from "node:crypto";
import { z } from "zod";
import { identity, type LearningContext } from "./office-learning-peers.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import { feedbackActor } from "./office-feedback-log.js";
import { calcRequest, calculateMeasure,calculators,type CalculationInput } from "./measure-calculation.js";
import { reportingDay } from "./office-rsi-actuals.js";
import { EnergyError } from "./energy-error.js";
import { checkRevision } from "./office-workbench-input.js";
import { implementationPlan } from "./measure-rules.js";

export type Estimate = {id:string; review:string; time:string; by:string; input:CalculationInput; result:ReturnType<typeof calculateMeasure>};
const ref=z.string().trim().min(1).max(140);
const revision=z.number().int().nonnegative();
const fingerprint=z.string().regex(/^[a-f0-9]{64}$/);
const annual=z.number().min(-1e12).max(1e12);
const evidence=z.strictObject({review:fingerprint, code:ref, source:ref, boundary:ref, start:z.iso.date(), end:z.iso.date(),
  predicted:annual,actual:annual, reason:z.string().trim().min(2).max(400), settlement:z.uuid().optional(),independent:z.literal(true)});
export type Outcome=z.infer<typeof evidence> & {id:string; time:string; by:string; estimateId?:string; project?:string;
  decision?:{by:string;time:string;approved:boolean;note:string}};
export const actionSchema=z.discriminatedUnion("operation",[
  z.strictObject({operation:z.literal("estimate"),revision,review:fingerprint,calc:calcRequest,accept:z.boolean()}),
  z.strictObject({operation:z.literal("outcome"),revision,evidence}),
  z.strictObject({operation:z.literal("review"),revision,id:z.uuid(),approved:z.boolean(),note:ref}),
]);
export type MeasureAction=z.infer<typeof actionSchema>;
function fail(message:string):never {throw new EnergyError(message,422,"MEASURE_EVIDENCE");}
export function projectKey(stored:StoredEnergy,declared?:string) {
  const target=identity(stored,declared);
  if (!("key" in target)) return undefined;
  return createHash("sha256").update(JSON.stringify([target.key,target.building.id,target.city,target.province])).digest("hex");
}

export function recordMeasureAction(stored:StoredEnergy, action:MeasureAction, declared?:string, actor?:string) {
  checkRevision(action.revision,stored.state.revision);
  const by=feedbackActor(actor),time=new Date().toISOString(),id=randomUUID();
  const project=projectKey(stored,declared);
  const outcomes=stored.measureOutcomes??[];
  if(action.operation==="review") {
    const entry=outcomes.find(o=>o.id===action.id);
    if(!entry || entry.decision || entry.project!==project)fail("样本不存在、归属已变更或已审核。");
    entry.decision={time,by,approved:action.approved,note:action.note};
    return {status:"reviewed" as const,id:entry.id};
  }
  const review=action.operation==="estimate"?action.review:action.evidence.review;
  const code=action.operation==="estimate"?action.calc.code:action.evidence.code;
  const receipt=stored.measureReviews?.find(r=>r.fingerprint===review);
  if(!receipt || !receipt.selected.includes(code) || (receipt.project && receipt.project!==project))fail("请先在当前项目确认该措施。");
  if(action.operation==="estimate") {
    const result=calculateMeasure(action.calc);
    if(action.accept) {
      const item={id,review,by,time,input:action.calc,result};
      (stored.measureEstimates??=[]).push(item);
    }
    return {status:action.accept?"saved" as const:"estimated" as const,result};
  }
  const e=action.evidence;
  const days=(Date.parse(e.end)-Date.parse(e.start))/86400000+1;
  if(![365,366].includes(days)||e.end>reportingDay())fail("请提供已结束的完整年度，不能用单月外推实绩。");
  const conflict=outcomes.some(o=>o.decision?.approved!==false && o.start<=e.end && o.end>=e.start &&
    (o.code===code || o.source===e.source || o.boundary===e.boundary || (e.settlement&&o.settlement===e.settlement)));
  if(conflict)fail("同一年度的措施、计量边界或凭证存在重复，请先核对已有样本。");
  const prior=stored.measureEstimates?.filter(x=>x.review===review && x.result.code===code && x.result.mode==="初算").at(-1);
  if(prior && (prior.result.boundary!==e.boundary || prior.result.annualNetBenefit===null ||
    Math.abs(prior.result.annualNetBenefit-e.predicted)>0.01))fail("预测值或计量范围与保存的测算不一致，或计费尚待核。");
  (stored.measureOutcomes??=[]).push({...e,id,by,time,estimateId:prior?.id,project});
  return {status:"pending" as const,id};
}

// A project contributes at most one vote per code. Only aggregate peer statistics leave the workspace.
export async function experience(stored:StoredEnergy, context:LearningContext,signal:AbortSignal,
  active?:Map<string,string[]>) {
  const target=identity(stored,context.buildingType);
  const local=projectKey(stored,context.buildingType);
  type Stats={shown:Set<string>; selected:Set<string>; similar:Set<string>;localCount:number; effects:Map<string,Outcome>};
  const rows=new Map<string,Stats>();
  function entry(code:string) {
    let row=rows.get(code);
    if(!row){row={shown:new Set(),selected:new Set(),similar:new Set(),localCount:0,effects:new Map()};rows.set(code,row);}
    return row;
  }
  function collect(draft:StoredEnergy,project:string,current:boolean,declared?:string) {
    const key=projectKey(draft,declared);
    for(const receipt of draft.measureReviews??[]) {
      if(receipt.project && receipt.project!==key) continue;
      for(const code of receipt.candidates??receipt.selected)entry(code).shown.add(project);
      for(const code of receipt.selected) {
        const r=entry(code); r.selected.add(project); if(current)r.localCount++;
        if(receipt.reasons?.[code]?.some(id=>id!==code && active?.get(code)?.includes(id)))r.similar.add(project);
      }
    }
    for(const outcome of draft.measureOutcomes??[]) {
      if(!outcome.decision?.approved || !outcome.project || outcome.project!==key || outcome.predicted<=0)continue;
      const r=entry(outcome.code),previous=r.effects.get(project);
      if(!previous || outcome.end>previous.end)r.effects.set(project,outcome);
    }
  }
  collect(stored,"current",true,context.buildingType);
  let note="当前任务记录。跨项目参考需要项目名称、建筑类型与省市。";
  if("key" in target && target.province && local && context.peers) {
    note=target.building.label+" · "+target.province+target.city+"，按项目去重，含本项目。至少两个项目有已审核正预测样本时展示兑现率中位数。";
    try {
      for await(const peer of context.peers(signal)) {
        signal.throwIfAborted();
        const source=identity(peer.stored,peer.buildingType);
        if(!("key" in source)||source.key===target.key||source.province!==target.province||source.city!==target.city||
          source.building.id!==target.building.id)continue;
        collect(peer.stored,source.key,false,peer.buildingType);
      }
    } catch {
      signal.throwIfAborted(); rows.clear();collect(stored,"current",true,context.buildingType);
      note="同类项目读取不完整，仅统计本项目。";
    }
  }
  const stats=[...rows].map(([code,r])=>{
    const ratios=[...r.effects.values()].map(o=>o.actual/o.predicted).sort((a,b)=>a-b);
    const n=ratios.length;
    const medianPct=n>=2 ? Math.round(50*(ratios[Math.floor((n-1)/2)]!+ratios[Math.floor(n/2)]!)*100)/100 : null;
    const advice=medianPct!==null && medianPct<100 ? "可比实绩低于预测，建议先复核运行时长和计费边界，做下行情景。"
      : r.similar.size>=2 ? "同类现象有多项目选用记录，建议优先核对现场适用条件。" : "";
    return {code,shown:r.shown.size,selected:r.selected.size,localCount:r.localCount,samples:n,similar:r.similar.size,advice,medianPct};
  }).sort((a,b)=>b.selected-a.selected||b.shown-a.shown||a.code.localeCompare(b.code));
  return {note,stats,priorities:stats.filter(r=>r.selected && calculators[r.code]?.mode==="实测核验")};
}

export function batchCheck(estimates:Estimate[],selected?:string[]) {
  const latest=new Map(estimates.map(e=>[e.result.code,e]));
  const plan=implementationPlan(selected??[...latest.keys()]);
  const issues=plan.rules.filter(r=>r.kind!=="sequence").map(r=>r.before+" / "+r.after+" "+r.reason);
  if(new Set([...latest.values()].map(e=>e.result.mode)).size>1)issues.push("初算和实测核验不可混合汇总");
  const seen=new Set<string>();
  for(const {result} of latest.values()) {
    if(result.annualNetBenefit===null)issues.push(result.code+" 计费待核");
    const boundary=result.boundary.normalize("NFKC").toLowerCase().replace(/\s+/gu,"");
    if(seen.has(boundary))issues.push(result.code+" 与其他措施计量边界相同");
    seen.add(boundary);
  }
  return {...plan,issues,annualNetBenefit:issues.length||!latest.size?null:
    [...latest.values()].reduce((s,e)=>s+e.result.annualNetBenefit!,0)};
}
