import {test} from "node:test";
import assert from "node:assert/strict";
import {compareEnergyPortfolio,enumeratePortfolioCandidates} from "./portfolio.js";
import type {PortfolioInput} from "./portfolio-input.js";
import {diagnoseMeasures,measureCatalog,measureRequest} from "./measure-diagnosis.js";
import {implementationPlan} from "./measure-rules.js";
import {calculators,calculateMeasure,type CalculationInput} from "./measure-calculation.js";
import {batchCheck,experience,projectKey,recordMeasureAction} from "./measure-learning.js";
import type {StoredEnergy} from "./office-draft-migration.js";
import type {OfficeDraftStore} from "./office-draft-store.js";

const fingerprint="a".repeat(64);
const ctx={signal:new AbortController().signal,assertCurrent:async()=>{},actor:"tester"};
function draft(name="测试办公楼甲") {
  return {state:{revision:3,conflicts:[],values:{projectName:name,projectAddress:"河南省郑州市金水区花园路",electricityPrice:"0.85"}},
    measureReviews:[{fingerprint,selected:["E-03","E-07"],candidates:["E-03","E-07","E-09"]}]} as unknown as StoredEnergy;
}
test("coupled tiers require a sourced incremental basis or deduplicated claim; alternative measures cannot combine",async()=>{
  const order=implementationPlan(["W-01","W-04","W-05","W-03"]);
  assert.deepEqual(order.order,["W-04","W-03","W-05","W-01"]);
  assert.equal(implementationPlan(measureCatalog.measures.map(m=>m.code)).order.length,54);
  const input:PortfolioInput={finance:{analysisYears:10,discountRatePct:5},constraints:{budget:300,requiredMeasures:["E-02","E-03"]},sensitivity:false,
    tiers:["E-02","E-03"].map((measureId,i)=>({measureId,id:"t"+i,investment:100,annualOperatingCost:1,sourceIds:["audit-"+i],
      benefits:[{driver:"electricity",annualRevenue:100-i*50,annualElectricitySavingKwh:100-i*50,annualCarbonReductionTons:0.1}]}))};
  assert.equal((await compareEnergyPortfolio(input)).status,"infeasible");
  input.tiers[1]!.incrementalAfter=["t0"];
  const ok=await enumeratePortfolioCandidates(input);
  assert.equal(ok.candidates.length,1);
  assert.equal(ok.candidates[0]?.annualNetBenefit,148);
  assert.deepEqual(ok.candidates[0]?.implementation?.order,["E-02","E-03"]);
  input.tiers[1]!.incrementalAfter=["t1"];
  await assert.rejects(enumeratePortfolioCandidates(input));
  delete input.tiers[1]!.incrementalAfter;
  for(const t of input.tiers)t.benefits![0]!.overlapKey="same";
  assert.equal((await enumeratePortfolioCandidates(input)).candidates[0]?.annualNetBenefit,98);
  input.tiers[0]!.measureId="H-02";input.tiers[1]!.measureId="E-16";
  input.constraints.requiredMeasures=["H-02","E-16"];
  assert.equal((await compareEnergyPortfolio(input)).status,"infeasible");
});
test("six building packs localize diagnoses and preserve the exclusions and no invented evidence",()=>{
  for(const [type,text,code] of [["office","下班后电脑待机","E-10"],["education","假期照明未关","E-03"],
    ["healthcare","医技科室混表","E-11"],["commercial","租户费用混表","E-11"],["venue","空场仍开空调","K-05"],["industrial","停产时水泵空转","E-06"]] as const){
    const p=diagnoseMeasures(draft(),{observation:text},"t",type);
    assert(p.items.find(m=>m.code===code)?.reasons.some(r=>r.rule.startsWith("BLD-"+type)));
    assert(!diagnoseMeasures(draft(),{observation:"未发现"+text},"t",type).items.some(m=>m.reasons.some(r=>r.rule.startsWith("BLD-"))));
  }
  assert(!diagnoseMeasures(draft(),{observation:"租户费用混表"},"t","industrial").items.some(m=>m.reasons.some(r=>r.rule.startsWith("BLD-commercial"))));
  assert(diagnoseMeasures(draft(),{observation:"闭店后仍亮灯，全部为不可调应急照明"},"t","commercial").items.find(m=>m.code==="E-03")?.issue);
  assert.equal(diagnoseMeasures(draft(),{codes:["E-03"]},"t","commercial").items[0]?.defaults.price,0.85);
});
const values:Record<string,number|number[][]>={baseline:1000000,required:10,existing:6,unitPrice:100,installation:200,
  bins:[[20,12,500],[10,5,300]],units:5,dailyM3:1,days:300,riseC:35,beforeCop:1,afterCop:3,aux:5,
  before:100,after:60,reuse:40,oldBill:300,fixed:10,cooling:3000,availableKw:5,demandKw:6,efficiencyPct:80,hours:1000,cop:3,
  savingPct:20,meterPrice:10,power:10,usableKwh:10,powerKw:10,chargePct:90,dischargePct:90,
  profile:Array.from({length:24},(_,i)=>i===8?[10,0]:i===16?[0,10]:[0,0]),area:100,beforeU:2,afterU:1,heatingDegreeDays:2000,
  rate:30,months:12,mass:100,limit:100,investment:3000,maintenance:20,years:10,discount:0,price:1,carbon:0.5,powerPrice:1,powerCarbon:0.5};
function sample(code:string):CalculationInput{
  return {code,boundary:"东区",source:"A1",sameService:true,billingConfirmed:true,
    values:Object.fromEntries(calculators[code]!.fields.filter(f=>f.basis!=="projected").map(f=>[f.id,values[f.id]!]))};
}
test("W-09 credits only incremental liquid recovery, capped by heat substitution",()=>{
  const req=sample("W-09");
  const verified=calculateMeasure(req);
  assert.equal(verified.annualSaving,100*35*0.0041868);
  Object.assign(req.values,{steam:500,oldPct:40,targetPct:60});
  assert.throws(()=>calculateMeasure(req),/只能选择/);
  delete req.values.mass;
  assert.equal(calculateMeasure(req).mode,"初算");
  assert.equal(calculateMeasure(req).annualSaving,verified.annualSaving);
  req.values.limit=10;
  assert.equal(calculateMeasure(req).annualSaving,10);
  assert.equal(calculateMeasure({...req,billingConfirmed:false}).annualNetBenefit,null);
  req.values.targetPct=20;
  assert.throws(()=>calculateMeasure(req),/目标回收率/);
  req.values.targetPct=101;
  assert.throws(()=>calculateMeasure(req));
});
test("16 partial measures and 28 specialist verification paths have complete, unit-aware input and output contracts",()=>{
  for(const [prefix,mode,count] of [["只能","初算",16],["先诊断","实测核验",28]] as const) {
    const rows=measureCatalog.measures.filter(m=>m.capability.startsWith(prefix));
    assert.equal(rows.length,count);
    for(const m of rows) {
      const input=sample(m.code);
      const result=calculateMeasure(input);
      assert.equal(result.mode,mode,m.code);
      assert(Math.abs(result.npv!-(result.annualNetBenefit!*10-result.investment))<1e-7,m.code);
      assert.equal(result.source,"A1");
      delete input.values.maintenance;
      assert.throws(()=>calculateMeasure(input));
    }
  }
  const get=(code:string)=>calculateMeasure(sample(code));
  assert.equal(get("W-05").annualSaving,5500);
  assert.equal(get("W-10").annualSaving,80);
  assert.equal(get("W-10").annualGrossBenefit,75);
  assert.equal(get("G-06").investment,600);
  assert.equal(get("W-04").annualSaving,null);
  assert.equal(get("E-03").annualSaving,400);
  assert.equal(get("E-03").annualCarbonReductionTons,0.2);
  assert.equal(get("M-01").annualSaving,1600);
  assert.equal(get("K-07").investment,740);
  assert(Math.abs(get("E-13").annualSaving!-2430)<1e-6);
  for(const code of ["E-16","H-02","H-03"]){
    const r=calculateMeasure({...sample(code),billingConfirmed:false});
    assert.equal(r.annualNetBenefit,null);assert.equal(r.npv,null);assert.equal(r.paybackYears,null);
  }
  for(const [code,key,value] of [["W-10","reuse",65],["E-03","baseline",1],["E-15","bins",[[30,1,8785]]],["E-13","profile",[[5,6]]]] as const){
    const req=sample(code);req.values[key]=structuredClone(value) as number|number[][];
    assert.throws(()=>calculateMeasure(req));
  }
});
test("estimates require a confirmed receipt, stale revisions fail, and batch totals stay blocked for repeated boundaries",async()=>{
  const stored=draft(),declared="office";
  const run=(code:string,accept=true)=>recordMeasureAction(stored,{operation:"estimate",calc:sample(code),revision:3,accept,review:fingerprint},declared);
  run("E-03",false);assert.equal(stored.measureEstimates,undefined);
  assert.throws(()=>run("W-10"));
  run("E-03");run("E-07");
  const checks=batchCheck(stored.measureEstimates!);
  assert.equal(checks.annualNetBenefit,null);assert(checks.issues.length);
  const mock={read:async()=>stored} as unknown as OfficeDraftStore;
  await assert.rejects(measureRequest(mock,"office",{operation:"estimate",revision:2,accept:true,review:fingerprint,calc:sample("E-03")},ctx),{code:"ENERGY_REVISION"});
});
test("only approved, attributed actuals in the same region and building teach other projects, with no duplicate evidence",async()=>{
  const peers=[draft("甲机关办公楼"),draft("乙机关办公楼"),draft("丙机关办公楼")];
  const target=draft("丁机关办公楼");
  const study=()=>experience(target,{buildingType:"office",peers:async function*(){
    for(const stored of [...peers,peers[0]!])yield {file:"test",stored,buildingType:"office"};
  }},ctx.signal);
  const ev={review:fingerprint,code:"E-03",source:"P1",start:"2024-01-01",end:"2024-12-31",actual:80,predicted:100,
    reason:"按实测复核",boundary:"东区",independent:true as const};
  for(const stored of peers){
    assert(projectKey(stored,"office"));
    const a={operation:"outcome" as const,revision:3,evidence:ev};
    await assert.rejects(measureRequest({read:async()=>stored} as unknown as OfficeDraftStore,"office",a,ctx),e=>(e as Error).message.includes("管理员"));
    recordMeasureAction(stored,a,"office");
    assert.throws(()=>recordMeasureAction(stored,a,"office"));
  }
  assert.equal((await study()).stats.find(s=>s.code==="E-03")?.medianPct,null);
  for(const [i,stored] of peers.entries()) {
    const action={operation:"review" as const,revision:3,id:stored.measureOutcomes![0]!.id,approved:i!==2,note:"核验通过"};
    recordMeasureAction(stored,action,"office");
    assert.throws(()=>recordMeasureAction(stored,action,"office"));
  }
  const learned=await study();
  assert.equal(learned.priorities[0]?.code,"E-07");assert.equal(learned.priorities[0]?.selected,4);
  assert.equal(learned.stats.find(s=>s.code==="E-03")?.medianPct,80);
  assert(!JSON.stringify(learned).includes("甲机关"));
  peers[1]!.state.values.projectAddress="河南省开封市";
  assert.equal((await study()).stats.find(s=>s.code==="E-03")?.medianPct,null);
});
