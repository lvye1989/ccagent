import { z } from "zod";
import { diagnosisQuery, measureCatalog } from "../energy/measure-diagnosis.js";
import { calcRequest } from "../energy/measure-calculation.js";
import { energyToolFailure } from "./energy-tool-result.js";
import type { Tool } from "./Tool.js";

let enabled = false;
export function enableEnergyMeasureDiagnosisTool() { enabled = true; }
export const measureInput = diagnosisQuery.extend({operation:z.enum(["inspect","request_review","calculate"]).optional(),
  calculation:calcRequest.optional()}).refine(v=>(v.operation==="calculate")===!!v.calculation);
export type MeasureInput = z.infer<typeof measureInput>;
export const measureOutput = z.looseObject({
  status:z.enum(["preview","confirmed","cancelled"]), fingerprint:z.string().length(64), revision:z.number().int().nonnegative(),
  version:z.string(), items:z.array(z.looseObject({code:z.string(),name:z.string(),status:z.string(),issue:z.string(),
    fields:z.array(z.object({id:z.string(),label:z.string(),state:z.string()})), reasons:z.array(z.object({
      source:z.string(),signal:z.string(),cause:z.string(),rule:z.string()})).min(1)})),
});
export const energyMeasureDiagnosisTool: Tool = {
  name: "EnergyMeasureDiagnosis",
  description: "诊断当前合同能源任务的改造机会。结合已保存调研和用户描述匹配技术措施、可能原因、排除条件及待补字段。只读分析用 inspect。用户要选择措施或发起诊断时用 request_review 显示确认卡。仅 confirmed 表示选择成功，不能代替基线签认或实际测算。取消后停止。",
  inputSchema: { type:"object", additionalProperties:false, properties:{
    operation:{type:"string",enum:["inspect","request_review","calculate"]},
    calculation:{type:"object",description:"仅 calculate 使用。先 inspect 对应编号的 calc.fields，按已核实同服务条件只读试算。不得假设计费已确认。",additionalProperties:false,
      properties:{code:{type:"string"},values:{type:"object",description:"按字段 ID 传值。公共字段必填，basis=projected 初算或 measured 实测二选一。profile 字段用二维数值数组。check 字段须用户核实后传 1，不得代确认。",additionalProperties:true},
        source:{type:"string"},boundary:{type:"string"},sameService:{type:"boolean"},billingConfirmed:{type:"boolean"}},
      required:["code","values","source","boundary","sameService"]},
    observation:{type:"string",description:"用户在本轮描述的现场现象和约束，保留否定词。不可捏造调查事实。"},
    codes:{type:"array",items:{type:"string"},description:"用户明确要求评估的措施编号，如 W-01。"},
    need:{type:"string",enum:[...new Set(measureCatalog.measures.flatMap(m=>m.needs))]},
  }},
  isEnabled:()=>enabled, decisionPolicy:"local",
  isReadOnly:()=>false,
  isConcurrencySafe:input=>input?.operation!=="request_review",
  async call(input,context) {
    const parsed=measureInput.safeParse(input);
    if(!parsed.success || !context.runMeasureDiagnosis) return {isError:true,content:"请在合同能源任务中使用有效的诊断条件。"};
    try { return {content:JSON.stringify(await context.runMeasureDiagnosis(parsed.data,context.abortSignal))}; }
    catch(error) {
      context.abortSignal?.throwIfAborted();
      return energyToolFailure(error instanceof Error ? error.message : "改造诊断暂不可用。",error);
    }
  },
};
