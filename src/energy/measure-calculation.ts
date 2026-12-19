import { z } from "zod";
import { EnergyError } from "./energy-error.js";
import { netPresentValue } from "./finance-math.js";
import { specialSchema, specialTier } from "./office-special-measures.js";
import { endUseTier } from "./office-additional-measures.js";

import { projections,type Carrier,type Field } from "./measure-projections.js";
type Value = number | number[][];
type Spec = {kind:string; mode:"初算"|"实测核验"; carrier:Carrier; formula:string; fields:Field[];
  projectedFormula?:string; projectedCarrier?:Carrier};
const f=(id:string,label:string,survey?:string,max=1e9,integer=false,positive=false):Field=>({id,label,survey,max,integer,positive});
const count=(id:string,label:string,max=1e6)=>f(id,label,undefined,max,true,true);
const cop=(id:string,label:string)=>f(id,label,undefined,15,false,true);
const pct=(id:string,label:string)=>f(id,label+"（%）",undefined,100,false,true);
const hours=f("hours","等效年时长（h）",undefined,8784,false,true);
const days=count("days","运行天数（天/年）",366);
const baseline=f("baseline","同范围基准年购电量（kWh）",undefined,1e12,false,true);
const aux=f("aux","年新增辅机电耗（kWh）");
const quoted=[f("unitPrice","含税单价（元/单位）"),f("installation","配套及安装总额（元）")];
const investment=f("investment","核定总投资（元）");
const common=[f("maintenance","年增量运维（元）"),count("years","分析期（年）",40),f("discount","折现率（%）",undefined,100)];
const units={electricity:"kWh",water:"m³",heat:"GJ",gas:"m³",cost:"元",meter:"点"};
const points=[count("required","应装点位（个）"),f("existing","已覆盖有效点位（个）",undefined,1e6,true)];
export const calculators:Record<string,Spec>={};
function add(codes:string,kind:string,carrier:Carrier,formula:string,fields:Field[],mode:Spec["mode"]="初算") {
  const prices=carrier==="cost" || carrier==="meter" ? [] : [
    f("price","计量单价（元/"+units[carrier]+"）",carrier==="gas"?undefined:carrier+"Price"),
    f("carbon","排放因子（kgCO₂/"+units[carrier]+"）",carrier+"CarbonFactor")];
  for (const code of codes.split(" ")) calculators[code]={kind,mode,carrier,formula,fields:[...fields,...prices,...common]};
}
add("W-04 G-06","meter","meter","新增点位＝应装－已覆盖。仅计投资和运维，不分取节能收益。",[...points,...quoted]);
add("W-05 K-02 E-15","drive","electricity","年节电＝各工况整组输入功率差 × 对应时长之和。降压节水不计入节电，车库须先核准通风工况。",
  [baseline,{...f("bins","工况逐行填写　改造前 kW，改造后 kW，年小时"),profile:true},count("units","改造设备（台）"),...quoted]);
add("W-06","hot-water","electricity","同水量同温升，热量＝1.163 × 日水量 × 天数 × 温升，按新旧 COP 折电并扣辅机。",
  [baseline,f("dailyM3","日热水量（m³）"),days,f("riseC","温升（℃）",undefined,100),cop("beforeCop","原系统 COP"),cop("afterCop","改造后 COP"),aux,...quoted]);
add("W-10","rain","water","节水＝灌溉缩减量＋缩减后实际替代的自来水量。只计原自来水需求，辅助用电单列。",
  [f("before","原灌溉年自来水量（m³）"),f("after","节流后年需水量（m³）"),f("reuse","核定年雨水替代量（m³）"),aux,investment]);
add("H-02","billing","heat","按相同供暖服务折算节热量。年热费差＝原年热费－新购热量 × 热价－新固定费。合同未核不计收益。",
  [f("before","原年购热量（GJ）","heatGj"),f("after","新年购热量（GJ）"),f("oldBill","原年热费（元）","heatCost"),f("fixed","新年固定热费（元）"),investment]);
add("K-01","plant","electricity","相同年供冷量 × 新旧系统能效倒数差，综合能效含泵塔。不得另加已含输配节电。",
  [baseline,f("cooling","年供冷量（kWh 冷）"),cop("beforeCop","原系统季节能效"),cop("afterCop","新系统季节能效"),investment]);
add("K-04","heat-recovery","electricity","同时段回收热量按可回收功率 × 效率与需求功率的较小值折电，扣除风机等新增电耗。",
  [baseline,f("availableKw","可回收功率（kW）"),f("demandKw","同期需求（kW）"),pct("efficiencyPct","回收效率"),hours,cop("cop","被替代热源 COP"),aux,...quoted]);
add("K-07","panel","electricity","分室控制节电＝同范围分表基准 × 实测节电率。面板和新增分表分别计价，计量点位不分取收益。",
  [baseline,pct("savingPct","样板节电率"),count("units","控制面板（个）"),...points,f("meterPrice","分表单价（元）"),...quoted]);
add("E-03","light","electricity","新灯输入功率 × 节约时长。若同时换灯，只按新灯功率计算缩时收益。",
  [baseline,f("power","控制范围实际输入功率（kW）"),f("before","原年时长（h）","lightingHours",8784),f("after","控制后年时长（h）",undefined,8784),investment]);
add("E-13","solar-storage","electricity","原本弃光按小时充放电，扣效率损失并受容量、功率和净购电需求限制。典型日从空仓开始，不含套利或需量收益。",
  [baseline,f("usableKwh","可用容量（kWh）"),f("powerKw","功率（kW）"),pct("chargePct","充电效率"),pct("dischargePct","放电效率"),days,
    {...f("profile","24 行逐时净弃光、净购电（kWh），逗号分隔"),profile:true},...quoted]);
add("E-16","pump","heat","同一供暖负荷，原购热量折算有效热量后除以热泵季节 COP，加辅机电耗。分列少购热与多购电。",
  [f("before","可替代年购热量（GJ）","heatGj"),pct("efficiencyPct","原输配效率"),cop("cop","热泵季节 COP"),aux,
    f("fixed","新增或保留年固定费用（元）"),investment]);
add("M-01 M-03","envelope","electricity","电采暖节电＝净面积 × 传热系数差 × 采暖度日 × 24 ÷ 1000 ÷ COP。外窗与不透明围护面积分开。",
  [baseline,f("area","不重复净面积（㎡）"),f("beforeU","原传热系数（W/㎡·K）"),f("afterU","新传热系数（W/㎡·K）"),f("heatingDegreeDays","采暖度日（K·d）"),cop("cop","电采暖 COP"),...quoted]);
for(const code of ["E-16","W-10"]) calculators[code]!.fields.push(f("powerPrice","电价（元/kWh）","electricityPrice"),f("powerCarbon","电网排放因子（kgCO₂/kWh）","electricityCarbonFactor"));

// Specialist measurement inputs remain available alongside retrofit projections.
add("W-02 W-08 W-11","flow","water","日均自来水量差 × 可比运行天数，回用及循环补水只计替代的自来水。",[f("before","原日均自来水（m³）"),f("after","新日均自来水（m³）"),days,investment],"实测核验");
add("W-07 K-03 K-05 E-07 E-08 E-09 E-14 G-03","power","electricity","整组实测输入功率差 × 等效运行小时，包含辅机，按相同服务量归一。",[baseline,f("before","原功率（kW）"),f("after","新功率（kW）"),hours,investment],"实测核验");
add("E-12","demand","cost","月最大需量计费值差 × 需量电价 × 同工况月份。削峰不折算节电量。",[f("before","原计费需量（kW）"),f("after","新计费需量（kW）"),f("rate","需量电价（元/kW·月）"),count("months","适用月数",12),investment],"实测核验");
add("G-01 G-02 G-04","fuel","gas","相同产出下年用气量差，凝结水回收不得再次归因。",[f("before","原年气量（m³）"),f("after","新年气量（m³）"),investment],"实测核验");
add("H-03 H-04 H-05 H-06 M-04","heating","heat","同气象和服务水平归一后的年热量差，结算须核实边际热价。",[f("before","归一原年供热（GJ）"),f("after","归一新年供热（GJ）"),investment],"实测核验");
add("W-09","condensate","heat","实测新增回收量与年蒸汽量 ×（目标回收率－原回收率）二选一。新增回收量 × 有效温差 × 0.0041868 折算 GJ，以可替代热量封顶。仅计液态水显热，新增泵耗费用计入运维，不重复计取 G-04 收益。",[
  {...f("mass","实测年新增回收凝结水（t）"),basis:"measured"},
  {...f("steam","同范围年蒸汽量（t）",undefined,1e9,false,true),basis:"projected"},
  {...f("oldPct","原凝结水回收率（%）",undefined,100),basis:"projected"},
  {...f("targetPct","目标凝结水回收率（%）",undefined,100),basis:"projected"},
  f("riseC","回收点与被替代补水的有效温差（℃）",undefined,100),f("limit","可替代年热量（GJ）"),investment],"实测核验");
add("E-05 S-03","bill","cost","凭同口径年度结算差额复核，不据此推算物理节能或减碳。",[f("before","原年净支出（元）"),f("after","新年净支出（元）"),investment],"实测核验");
add("G-05 M-02 S-01 S-02 S-04","net","cost","跨系统仅登记按相同服务量核验的净能源费差，须含替代能源费用，不自动归因物理节能。",[f("before","原年能源费（元）"),f("after","新年能源费（元）"),investment],"实测核验");

for(const [code,survey] of Object.entries({"E-03":"lightingRetrofitBaselineKwh","K-01":"hvacKwh","K-02":"pumpKwh","W-05":"pumpKwh","K-07":"hvacKwh",
  "M-01":"heatingElectricityKwh","M-03":"heatingElectricityKwh"})) {
  const spec=calculators[code]!;
  spec.fields=spec.fields.map(field=>field.id==="baseline"?{...field,survey}:field);
}
for(const [code,projection] of Object.entries(projections)) {
  const spec=calculators[code]!;
  spec.projectedFormula=projection.formula;
  spec.projectedCarrier=projection.carrier??spec.carrier;
  const measuredOnly=["before","after","days","hours","rate","months"];
  const measured=spec.fields.filter(field=>measuredOnly.includes(field.id));
  const shared=spec.fields.filter(field=>!measuredOnly.includes(field.id));
  spec.fields=[
    ...measured.map(field=>({...field,basis:"measured" as const})),
    ...projection.fields.map(field=>({...field,basis:"projected" as const})),
    {...f("verified",projection.condition,undefined,1,true,true),check:true,basis:"projected"},
    ...shared
  ];
}
for(const spec of Object.values(calculators)) {
  if(spec.carrier==="heat")spec.fields=spec.fields.map(field=>["price","fixed","oldBill","powerPrice"].includes(field.id)
    ? {...field,label:field.label+"（结算时必填）"}:field);
}

export const calcRequest=z.strictObject({code:z.string().refine(c=>Object.hasOwn(calculators,c)),
  values:z.record(z.string(),z.union([z.number().nonnegative().max(1e12),z.array(z.array(z.number().min(0).max(1e9)).max(3)).min(1).max(500)])),
  source:z.string().trim().min(1).max(140),boundary:z.string().trim().min(1).max(100),
  sameService:z.literal(true), billingConfirmed:z.boolean().optional()});
export type CalculationInput=z.infer<typeof calcRequest>;
function reject(message:string):never {throw new EnergyError(message,422,"MEASURE_CALC");}
export function calculateMeasure(input:CalculationInput) {
  const {code,values:v}=calcRequest.parse(input);
  const spec=calculators[code]!;
  const x:Record<string,number>={};
  const basis=spec.fields.some(field=>field.basis==="projected"&&v[field.id]!==undefined)?"projected":"measured";
  const projection=basis==="projected"?projections[code]:undefined;
  const carrier=projection?.carrier??spec.carrier;
  let rows:number[][]=[];
  if (Object.keys(v).some(id=>!spec.fields.some(f=>f.id===id))) reject("请按该措施的参数清单填报。");
  for(const field of spec.fields) {
    const a:Value|undefined=v[field.id];
    if(field.basis && field.basis!==basis) {
      if(a!==undefined)reject("实测核验与改造前初算只能选择一种。");
      continue;
    }
    if(a===undefined && spec.carrier==="heat" && !input.billingConfirmed && ["price","fixed","oldBill","powerPrice"].includes(field.id))continue;
    if (field.profile) {
      const columns=field.columns??(field.id==="bins"?3:2);
      const expected=field.rows??(field.id==="profile"?24:undefined);
      if(!Array.isArray(a)||a.some(row=>row.length!==columns)||(expected&&a.length!==expected))
        reject("请核对"+field.label+"的行数和各列数值。");
      rows=a;
    } else {
      if(typeof a!=="number" || a>field.max || (field.integer&&!Number.isInteger(a)) || (field.positive && !a))
        reject("请核对"+field.label);
      x[field.id]=a;
    }
  }
  let saving=0, extraKwh=0, capital=x.investment!, detail=spec.formula;
  const gap=x.required!-x.existing!;
  if(gap<0) reject("已有点位多于应装点位，请核对计量边界。");
  const before=x.before!, after=x.after!;
  const kind=spec.kind;
  if(projection){
    const projected=projection.compute(x,rows);
    saving=projected.saving;extraKwh=projected.extraKwh??0;
    detail=projection.formula+" "+projection.condition+"。";
  } else if(["hot-water","solar-storage","envelope","heat-recovery"].includes(kind)) {
    const {maintenance,years,discount,price,carbon,baseline:base,aux,...args}=x;
    const parsed=specialSchema.safeParse({...args,kind,baselineKwh:base,sameServiceConfirmed:true,
      ...(aux!==undefined && {auxiliaryKwh:aux}),...(kind==="solar-storage" && {profile:v.profile,curtailmentConfirmed:true})});
    if(!parsed.success) reject("专项参数不完整或超出有效范围，请核对效率、负荷及工况。");
    const result=specialTier(parsed.data,base);
    capital=result.investment; saving=result.saving;detail=result.detail;
  } else if(kind==="drive" || kind==="panel") {
    const missing:string[]=[];
    if(kind==="drive" && (v.bins as number[][]).some(row=>!row[2]))reject("请核对各工况实际年时长。");
    const result=endUseTier(kind==="drive"?"variable-drive":"ac-control",{
      units:x.units,unitPrice:x.unitPrice,installation:x.installation,baselineKwh:x.baseline,sameServiceConfirmed:true,
      ...(kind==="panel"?{savingPct:x.savingPct}:{bins:(v.bins as number[][]).map(([beforeKw,afterKw,hours])=>({beforeKw,afterKw,hours}))})
    },x.baseline,missing);
    if(missing.length)reject(missing.join("、"));
    capital=result.investment+(kind==="panel"?gap*x.meterPrice!:0);saving=result.saving;
  } else if(kind==="meter") capital=gap*x.unitPrice!+x.installation!;
  else if(kind==="rain") {
    if(after>before||x.reuse!>after)reject("节流后需求不得超过原值，替代量不得超过节流后需求。");
    saving=before-after+x.reuse!; extraKwh=x.aux!;
  } else if(kind==="plant") {
    if(x.cooling!/x.beforeCop!>x.baseline!+1e-6) reject("冷站输入超出基准。");
    saving=x.cooling!*(1/x.beforeCop!-1/x.afterCop!);
  } else if(kind==="light"||kind==="power") {
    if((kind==="light"?x.power!*before:before*x.hours!)>x.baseline!+1e-6) reject("计算用电超出分项基准。");
    saving=(before-after)*(kind==="light"?x.power!:x.hours!);
  } else if(kind==="pump") {
    saving=before;extraKwh=before*x.efficiencyPct!/100/0.0036/x.cop!+x.aux!;
  } else if(kind==="demand") saving=(before-after)*x.rate!*x.months!;
  else if(kind==="condensate") {
    const mass=x.mass??x.steam!*(x.targetPct!-x.oldPct!)/100;
    if(mass<0)reject("目标回收率不得低于原回收率。");
    const heat=mass*x.riseC!*0.0041868;
    saving=Math.min(heat,x.limit!);
    detail="年新增回收 "+Number(mass.toFixed(3))+" t，显热 "+Number(heat.toFixed(3))+" GJ"+
      (heat>saving?"，按替代上限核减。":"。")+spec.formula;
  }
  else saving=(before-after)*(x.days??1);
  if(!Number.isFinite(saving)||saving<0||capital>1e12||saving>1e12||!Number.isFinite(capital))reject("请核对投资与节约量，不能将负节约量作为正向机会。");
  const pending=carrier==="heat" && !input.billingConfirmed;
  const gross=pending ? 0 : kind==="billing" ? x.oldBill!-after*x.price!-x.fixed!
    : saving*(x.price??1)-extraKwh*(x.powerPrice??0)-(x.fixed??0);
  const net=gross-x.maintenance!;
  if(Math.abs(gross)>1e12||extraKwh>1e12)reject("请核对年度费用或用电量级。");
  const carbon=carrier==="cost"||carrier==="meter"?null:(saving*x.carbon!-extraKwh*(x.powerCarbon??0))/1000;
  const npv=netPresentValue(capital,Array.from({length:x.years!},()=>net),x.discount!/100);
  if(![gross,net,npv,extraKwh,carbon??0].every(Number.isFinite))reject("请核对专项测算输入和单位。");
  return {code,carrier,mode:basis==="projected"?"初算":spec.mode,detail,source:input.source,boundary:input.boundary,investment:capital,annualOperatingCost:x.maintenance!,
    annualSaving:carrier==="meter"?null:saving,unit:units[carrier],newPoints:Number.isFinite(gap)?gap:undefined,
    extraKwh,annualCarbonReductionTons:carbon,annualGrossBenefit:pending?null:gross,annualNetBenefit:pending?null:net,
    npv:pending?null:npv,paybackYears:pending||net<=0?null:capital/net,status:pending?"计费待核":"待复核"};
}
