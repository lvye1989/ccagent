import { createHash } from "node:crypto";
import { z } from "zod";
import sourceCatalog from "./energy-measures.json" with { type: "json" };
import { officeEnergyDirections } from "./office-database-baseline.js";
import { EnergyError } from "./energy-error.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import type { OfficeDraftStore } from "./office-draft-store.js";
import { surveyWritableFields, type Context } from "./office-workbench-input.js";
import { feedbackActor } from "./office-feedback-log.js";
import { effectiveOfficeReportBuilding } from "./office-report-variants.js";
import { buildingSignals,implementationPlan } from "./measure-rules.js";
import { calculators } from "./measure-calculation.js";
import { actionSchema,batchCheck,experience,projectKey,recordMeasureAction } from "./measure-learning.js";
import type { LearningContext } from "./office-learning-peers.js";

// A pack can reference specialist modules not installed in this build. Keep their
// evidence and original associations, but only offer routes the workbench supports.
const available = new Set<string>(officeEnergyDirections.map(d => d.id));
const catalog = { ...sourceCatalog, measures: sourceCatalog.measures.map(m => {
  const directions = m.directions.filter(id => available.has(id));
  const manual = m.directions.length > 0 && !directions.length;
  return { ...m, originalDirections: m.directions, directions,
    capability: manual ? "先诊断或专项核查" : m.capability,
    note: manual && !calculators[m.code] ? "本版本需专项核查，不自动测算。" + m.note : m.note };
}) };
export const measureCatalog = catalog;
const codes = new Set(catalog.measures.map(m => m.code));
const code = z.string().refine(s => codes.has(s));
export const diagnosisQuery = z.strictObject({
  observation: z.string().trim().max(1600).optional(),
  codes: z.array(code).max(54).optional(),
  need: z.string().refine(s => catalog.measures.some(m => m.needs.includes(s))).optional(),
});
export type DiagnosisQuery = z.infer<typeof diagnosisQuery>;
const patterns = catalog.rules.map(rule => ({ ...rule, match: new RegExp(rule.pattern, "iu") }));
const indicators: Record<string,string> = {
  "W-01": "水嘴.{0,5}(?:流量大|老化)|器具老化|冲厕耗水",
  "W-02": "中水回用|洗浴废水|洗衣废水|中水设施闲置",
  "W-03": "管网漏损|隐蔽漏水|总分表.{0,4}差|漏水|检漏",
  "W-04": "仅有总水表|水费无法分摊|无分区水表",
  "W-05": "水压过高|供水压力过高|超压出流",
  "W-07": "开水器.{0,10}(?:反复|全天|24h|夜间)",
  "W-10": "雨水回用|雨水直排|雨水收集",
  "W-11": "泳池补水|淋浴无计量|浴室.{0,6}长流水",
  "H-01": "气候补偿|供暖过热|室温过高",
  "H-02": "按面积(?:包干|计费|收费)|独立供暖",
  "H-03": "水力失调|近热远冷|末端不热",
  "H-05": "不同朝向.{0,6}(?:室温差|冷热不均)|分室温控",
  "K-05": "大空间.{0,8}(?:空调|温差)|分层空调",
  "K-06": "空调.{0,7}(?:未关|不关|无人运行)|无人.{0,6}空调.{0,4}(?:开|运行)",
  "K-07": "面板.{0,5}不联网|分室计量",
  "E-01": "(?:屋顶|屋面|车棚).{0,8}(?:闲置|可用|可安装|充足)|闲置.{0,4}(?:屋顶|屋面)|光伏发电",
  "E-03": "人走灯不灭|灯.{0,4}常亮|照明智控",
  "E-10": "待机耗电|待机负荷高",
  "E-11": "只有.{0,4}总表|无分项计量|无法分项|缺少分表|人工抄表",
  "E-13": "储能|弃光",
  "E-14": "机房.{0,8}(?:热点|温度不均)|UPS效率",
  "E-15": "车库.{0,8}(?:风机|通风).{0,5}(?:常开|全天|24)",
  "E-16": "空气源热泵|电锅炉|电暖器|电热水器",
  "G-05": "直燃机|溴化锂机组",
  "G-06": "燃气.{0,6}(?:计量|泄漏|分摊)|一个燃气总表",
  "M-02": "西晒|外遮阳",
  "S-01": "系统.{0,6}(?:不联动|无法联动|不互通)|控制策略固化",
  "S-02": "无定额|无能耗公示|缺少用能定额",
  "S-03": "需求响应|虚拟电厂",
};
const aliases = new Map(Object.entries(indicators).map(([id, pattern]) => [id,new RegExp(pattern,"iu")]));
const exclusions: Record<string, RegExp> = {
  "W-03": /无漏损|无漏水|已排除(?:管网)?漏水/u,
  "H-01": /不可调节|热源不可调|无调节权|不具备调节条件/u,
  "K-06": /仅有中央空调/u,
  "E-01": /屋顶不能安装光伏|无可用屋面且无其他安装面|不具备光伏安装条件/u,
  "E-10": /全部.{0,6}(?:不可断电|不可停机|必须连续供电)|仅有常供电/u,
};
const observed = ["waterIssue","electricityIssue","lightingIssue","heatingIssue","distributionIssue","waterEquipmentState",
  "heatingSurvey","lightingSurvey","transformerSurvey","targetDescription","heatBillingMode","waterReuseStatus","equipmentLedger"];
const missing = /^(?:待核定?|待填写|未知|不详|待确认|[-—]+)$/u;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const pack = hash([catalog,"diagnosis-2",calculators]);

export function diagnoseMeasures(stored: StoredEnergy, query: DiagnosisQuery, taskScope: string, declared?: string) {
  const { values, revision, conflicts } = stored.state;
  const blocked = new Set(conflicts.filter(c => c.resolved === undefined).map(c => c.field));
  const signed = stored.databaseBaselines?.at(-1)?.projectData?.fields ?? [];
  for (const f of signed) if (f.kind === "demo" && values[f.id] === f.value) blocked.add(f.id);
  const value = (id: string) => {
    const v = values[id]?.trim();
    return !v || missing.test(v) || blocked.has(id) ? "" : v;
  };
  const buildingPack = effectiveOfficeReportBuilding(undefined, declared, value("facilityUse"));
  const building = buildingPack?.label;
  const evidence = [...new Set([...observed,"buildingComposition","mainEnergySystems","meteringMethod","acType","coolingType","heatSource","waterUse"])]
    .flatMap(id => value(id) ? [{ id, text: value(id), label: surveyWritableFields.get(id)?.label??id }] : []);
  if (query.observation) evidence.unshift({ id: "observation", text: query.observation, label: "本次描述" });
  const matches = new Map<string, { source: string; signal: string; cause: string; rule: string }[]>();
  function add(id: string, source: string, signal: string, cause: string, rule: string) {
    const list = matches.get(id) ?? [];
    if (!list.some(m => m.source === source && m.rule === rule)) list.push({ source, signal, cause, rule });
    matches.set(id, list);
  }
  for (const {text,label} of evidence) {
    for (const part of text.normalize("NFKC").split(/[。；;\n]/u)) {
      const positive = part.replace(/(?:没有|不存在|无)(?:管网)?(?:漏水|漏损|过热|异常|雨水回用需求|待机耗电)/gu,"").replace(/(?:未发现|已排除|否认|不存在|没有出现|并无|未出现)[^,，、]{1,80}/gu,"");
      for(const r of buildingSignals(buildingPack?.id,positive)) add(r.code,building+" · "+label,part.trim().slice(0,150),r.cause,r.id);
      for (const rule of patterns) if (positive.includes(rule.signal.normalize("NFKC")) || rule.match.test(positive)) {
        for (const id of rule.codes) add(id, label, part.trim().slice(0,150), rule.cause, rule.id);
      }
      for (const m of catalog.measures) if (positive.includes(m.signal) || positive.includes(m.name) ||
          positive.toUpperCase().includes(m.code) || aliases.get(m.code)?.test(positive)) {
        add(m.code,label,part.trim().slice(0,150),m.cause,m.code);
      }
    }
  }
  // Numeric clues are screens only. They never supply project facts or savings.
  const screen = (id: string, field: string, test: (n:number)=>boolean, reason: string) => {
    if (!/^\d+(\.\d+)?$/u.test(value(field)) || !test(Number(value(field)))) return;
    const def = surveyWritableFields.get(field)!;
    add(id,def.label,value(field)+(def.unit ?? ""),reason,id);
  };
  screen("W-01","waterSavingFaucetBeforeLpm",n => n>9,"水嘴流量超过文档参考值，先查水压");
  screen("E-04","transformerLoadPct",n => n>0 && (n<30 || n>85),"负载率偏离文档参考区间，核对持续时长");
  screen("E-01","solarRoofArea",n => n>0,"有屋面资源，核对承载、遮挡及消纳");
  const items = catalog.measures.flatMap(m => {
    const reasons = matches.get(m.code) ?? [];
    if (!reasons.length && !query.codes?.includes(m.code) && !(query.need && m.needs.includes(query.need))) return [];
    const negative = evidence.find(e => {
      const text = e.text.normalize("NFKC").replace(/没有|未设置|未安装|未配备/gu,"无");
      if (exclusions[m.code]?.test(text)) return true;
      // Lack of a control system is different from lack of the equipment itself.
      if (m.exclude.startsWith("无")) return text.split(m.exclude).slice(1).some(t =>
        !/^(?:群控|控制|计量|监控|改造记录|台账|数据|运行记录|能耗记录|分表)/u.test(t));
      return text.includes(m.exclude);
    });
    const fieldIds = [...m.fields];
    if (m.code === "E-02") {
      const groups = ["lamp1","lamp2","lamp3","lamp4","lamp5"].filter(key=>value(key+"Count") || value(key+"Name"));
      for (const key of groups.length ? groups : ["lamp1"]) {
        fieldIds.push(...["Count","BeforeW","AfterW","UnitCost"].map(suffix=>key+suffix));
      }
    }
    const fields = fieldIds.map(id => ({id, label:surveyWritableFields.get(id)!.label,
      state: blocked.has(id) ? "需核对" : value(id) ? "已填" : "待补"}));
    const issue = negative ? negative.label+"中存在排除条件，请核对「"+m.exclude+"」" : "";
    const warning = m.code==="H-01" && !/按热量|热量计费|按计量热量/u.test(value("heatBillingMode"))
      ? "计费合同待核，仅可初算节热量，不计可结算收益。" : "";
    const calc=calculators[m.code];
    const defaults=Object.fromEntries((calc?.fields??[]).flatMap(f=>{
      const raw=f.survey && value(f.survey);
      return raw && /^\d+(\.\d+)?$/u.test(raw) && Number(raw)<=f.max ? [[f.id,Number(raw)]] : [];
    }));
    return [{code:m.code,name:m.name,calc,defaults, reasons:reasons.length ? reasons.slice(0,5) : [{source:"主动筛选",signal:query.need ?? m.name,cause:m.cause,rule:m.code}],
      issue, warning, fields, conditions:m.conditions, check:m.survey, exclude:m.exclude, note:m.note,
      capability:calc?.fields.some(f=>f.basis)?"初算与实测核验":calc?.mode??m.capability,
      directions:m.directions, route:m.route, card:m.card, table:m.table,
      status:issue ? "暂排除" : fields.some(f=>f.state!=="已填") ? "待补证" : m.card ? "可复核参数" : "需专项复核" }];
  });
  const order = [...matches.keys()];
  const rank = (id:string) => matches.has(id) ? order.indexOf(id) : order.length;
  items.sort((a,b)=>Number(!!a.issue)-Number(!!b.issue) || rank(a.code)-rank(b.code));
  const fingerprint = hash([pack,taskScope,revision,building,query,items]);
  return { status:"preview" as const, revision, fingerprint, version:catalog.version, building, query, items,
    plan:implementationPlan(items.filter(m=>!m.issue).map(m=>m.code)) };
}

export type Diagnosis = ReturnType<typeof diagnoseMeasures>;
export type DiagnosisRecord = { time: string; actor: string; version: string; fingerprint: string;
  query: DiagnosisQuery; selected: string[]; revision: number; candidates?:string[];project?:string;
  plan?:ReturnType<typeof implementationPlan>;reasons?:Record<string,string[]> };
const choice = z.strictObject({ selected:z.array(code).min(1).max(54), open:z.boolean().optional() });
export function checkDiagnosisSelection(preview:Diagnosis, raw: unknown) {
  const parsed = choice.safeParse(raw);
  if (parsed.success) {
    const {selected,open} = parsed.data;
    const rows = preview.items.filter(m => selected.includes(m.code) && !m.issue);
    if (rows.length === selected.length && (!open || rows.length===1 && rows[0]?.card)) return {selected, open, rows};
  }
  throw new EnergyError("请勾选本次诊断中未排除的措施。打开参数卡时只选一项可用措施。",400,"ENERGY_MEASURE_SELECTION");
}

export type MeasureContext=Pick<Context,"assertCurrent"|"signal"|"actor"> & {
  admin?:boolean; checkSettlement?:(id:string,start:string,end:string)=>Promise<void> };
export async function measureRequest(draft: OfficeDraftStore, declared: string | undefined, input: unknown,
  ctx: MeasureContext, learning:LearningContext={buildingType:declared}) {
  const stored = await draft.read();
  const estimates=stored.measureEstimates??[];
  const history=(stored.measureReviews ?? []).slice(-20).reverse();
  if (input === undefined) return { status:"catalog" as const, ...catalog, history, revision:stored.state.revision,
    calculators,defaults:Object.fromEntries(diagnoseMeasures(stored,{codes:[...codes]},draft.file,declared).items.map(m=>[m.code,m.defaults])),
    learning:await experience(stored,learning,ctx.signal), estimates:estimates.slice(-40).reverse(),
    checks:batchCheck(estimates.filter(e=>e.review===history[0]?.fingerprint),history[0]?.selected),
    admin:!!ctx.admin,outcomes:ctx.admin?(stored.measureOutcomes??[]).slice().reverse():[] };
  const action=actionSchema.safeParse(input);
  if(action.success) {
    const req=action.data;
    if(req.operation!=="estimate" && !ctx.admin) throw new EnergyError("请由管理员登记和审核实绩。",403);
    if(req.operation==="outcome" && req.evidence.settlement) {
      if(!ctx.checkSettlement)throw new EnergyError("当前无法核验结算记录。",409);
      await ctx.checkSettlement(req.evidence.settlement,req.evidence.start,req.evidence.end);
    }
    if(req.operation==="estimate") {
      const row=diagnoseMeasures(stored,{codes:[req.calc.code]},draft.file,declared).items.find(m=>m.code===req.calc.code);
      if(!row || row.issue)throw new EnergyError("该措施已被排除，请重新诊断。",409);
    }
    const saved=recordMeasureAction(stored,req,declared,ctx.actor);
    if(req.operation!=="estimate"||req.accept) await draft.commit(stored,req.revision,ctx,new Map());
    return {...saved,revision:stored.state.revision};
  }
  const parsed = z.discriminatedUnion("operation",[
    z.strictObject({operation:z.literal("inspect"),query:diagnosisQuery}),
    z.strictObject({operation:z.literal("confirm"),query:diagnosisQuery, fingerprint:z.string().length(64), selected:z.array(code), accept:z.literal(true)}),
  ]).safeParse(input);
  if (!parsed.success) throw new EnergyError("请检查诊断条件和确认选项。",400,"ENERGY_MEASURE_INPUT");
  const req = parsed.data;
  const result = diagnoseMeasures(stored,req.query,draft.file,declared);
  if (req.operation==="inspect") return {...result,learning:await experience(stored,learning,ctx.signal,
    new Map(result.items.map(m=>[m.code,m.reasons.map(r=>r.rule)])))};
  if (req.fingerprint!==result.fingerprint) throw new EnergyError("调研数据、任务或规则已更新，请重新诊断。",409,"ENERGY_MEASURE_STALE");
  const {selected,rows} = checkDiagnosisSelection(result,{selected:req.selected});
  const plan=implementationPlan(selected);
  const receipt = {time:new Date().toISOString(), actor:feedbackActor(ctx.actor), version:catalog.version,plan,
    candidates:result.items.filter(m=>!m.issue).map(m=>m.code),project:projectKey(stored,declared),
    reasons:Object.fromEntries(result.items.map(m=>[m.code,m.reasons.map(r=>r.rule)])),
    query:req.query, fingerprint:result.fingerprint,selected,revision:stored.state.revision};
  (stored.measureReviews ??= []).push(receipt);
  await draft.commit(stored,result.revision,ctx,new Map());
  return {...result,status:"confirmed" as const,items:rows,plan, revision:stored.state.revision, selected, receipt};
}
