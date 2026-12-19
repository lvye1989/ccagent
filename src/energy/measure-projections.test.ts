import { test } from "node:test";
import assert from "node:assert/strict";
import { calculators,calculateMeasure,type CalculationInput } from "./measure-calculation.js";
import { batchCheck,recordMeasureAction } from "./measure-learning.js";
import type {StoredEnergy} from "./office-draft-migration.js";
import { implementationPlan } from "./measure-rules.js";

const fields={price:2,carbon:0.5};
const motor={originalEff:72,newEff:90};
const power={powerPrice:1,powerCarbon:0.6};
const monthly=(a:number,b:number,c:number)=>Array.from({length:12},()=>[a,b,c]);
const cases:Record<string,[CalculationInput["values"],number,number?]>={
  "W-02":[{waterMonths:[[100,60,90],[10,50,90],...monthly(100,80,20).slice(2)],yieldPct:80,unitPower:0.5,...power},268,134],
  "W-07":[{holdKw:1,units:5,annualHours:1000,reheat:200},4800],
  "W-08":[{evap:600,drift:10,oldCycles:3,newCycles:5,makeup:900},150],
  "W-11":[{visits:2000,oldL:60,newL:40,poolOld:200,poolNew:100,waterBase:320},140],
  "H-03":[{heatBase:100,length:100,oldLoss:20,newLoss:10,annualHours:1000},3.6],
  "H-04":[{heatBase:100,normalKw:20,setbackKw:10,annualHours:1000,restartGj:6},30],
  "H-05":[{heatBase:100,rooms:10,days:100,oldDay:35,newDay:25},10],
  "H-06":[{heatBase:100,heatBands:[[20,15,1000],[10,12,500]]},14.4],
  "K-03":[{eligibleCooling:10000,cop:4,freeAux:300},2200],
  "K-05":[{oldCooling:10000,newCooling:8000,cop:4,fan:50},450],
  "E-05":[{eligibleBill:100000,oldPenalty:3,newPenalty:1},2000],
  "E-07":[{shaft:1.8,annualHours:1000,...motor},500],
  "E-08":[{braking:[[10,6,50],[10,12,50]],regen:80,aux:10},690],
  "E-09":[{idleOld:1,idleNew:0.4,idleHours:1000,avoidedTrips:100,tripKwh:0.2},620],
  "E-12":[{demandMonths:[[90,100,30],...monthly(120,100,30).slice(1)]},6300],
  "E-14":[{it:1800,...motor},500],
  "G-01":[{gasBase:10000,...motor,aux:100,...power},2000,100],
  "G-02":[{gasBase:500,meals:10000,oldMeal:5,newMeal:4},100],
  "G-03":[{fanBands:[[10,5,200],[10,11,50]]},950],
  "G-04":[{gasBase:5000,steamLoss:20,gasPerTon:100,aux:60,...power},2000,60],
  "G-05":[{gasBase:5000,cold:4000,heating:6000,coolCop:4,heatCop:3,aux:80,...fields,...power},5000,3080],
  "M-02":[{glass:100,irradiation:500,oldShgc:0.6,newShgc:0.4,cop:5,penaltyKwh:200,...fields,baseline:5000},1800],
  "M-04":[{heatBase:100,airflow:500,degreeHours:30000,capacity:1.2},18],
  "S-01":[{controlBands:[[10,9,1500]],...fields,baseline:15000},1500],
  "S-02":[{volume:1000,pilotOld:10,pilotNew:7,refOld:9,refNew:8},2000],
  "S-03":[{events:[[100,2,4],[50,1,2]],deduction:100},800],
  "S-04":[{actualBill:12000,targetBill:10000,proven:3000},2000]
};
function input(code:string):CalculationInput {
  const spec=calculators[code]!;
  return {code,boundary:code,source:"P1",billingConfirmed:true,sameService:true,values:{
    investment:8000,maintenance:30,years:5,discount:0,verified:1,
    ...(spec.carrier!=="cost"?fields:{}),...(spec.carrier==="electricity"?{baseline:100000}:{}),
    ...cases[code]![0]}};
}
test("27 project-specific models have explicit, exclusive inputs and reconciled finance",()=>{
  assert.deepEqual(Object.keys(cases).sort(),Object.keys(calculators).filter(k=>calculators[k]!.projectedFormula).sort());
  for(const [code,[,expected,kwh=0]] of Object.entries(cases)){
    const req=input(code),spec=calculators[code]!;
    const ids=spec.fields.map(f=>f.id);
    assert.equal(new Set(ids).size,ids.length,code);
    const r=calculateMeasure(req);
    assert.equal(r.mode,"初算",code);
    assert(Math.abs(r.annualSaving!-expected)<1e-6,code);
    assert.equal(r.extraKwh,kwh,code);
    const net=expected*(r.carrier==="cost"?1:2)-kwh-30;
    assert(Math.abs(r.annualNetBenefit!-net)<1e-6,code);
    assert(Math.abs(r.npv!-(5*net-8000))<1e-6,code);
    if(r.carrier==="cost")assert.equal(r.annualCarbonReductionTons,null);
    else assert(Math.abs(r.annualCarbonReductionTons!-(expected*0.5-kwh*0.6)/1000)<1e-7,code);
    if(r.carrier==="heat"){
      delete req.values.price;
      const pending=calculateMeasure({...req,billingConfirmed:false});
      assert.equal(pending.npv,null);assert.equal(pending.annualNetBenefit,null);
    }
    assert.throws(()=>calculateMeasure({...input(code),values:{...input(code).values,before:5}}),/只能选择/);
    assert.throws(()=>calculateMeasure({...input(code),values:{...input(code).values,verified:0}}));
    const missing=input(code);delete missing.values.verified;
    assert.throws(()=>calculateMeasure(missing));
  }
});
test("physical limits and monthly completeness block speculative projections",()=>{
  for(const [code,edits] of Object.entries({
    "W-08":{newCycles:100},"W-02":{waterMonths:[[1,1,2]]},"E-07":{baseline:10},"G-03":{fanBands:[[2,1,8780],[2,1,10]]},
    "S-03":{events:[[100,1]]},"E-08":{braking:[[2,2,0.5]]},"G-05":{cold:0,heating:0},"K-03":{freeAux:3000},
    "H-03":{heatBase:2},"E-12":{demandMonths:monthly(120,100,30).slice(1)}
  })){
    const req=input(code);Object.assign(req.values,edits);
    assert.throws(()=>calculateMeasure(req),code);
  }
  assert.deepEqual(implementationPlan(["E-08","E-09"]).order,["E-09","E-08"]);
});
test("a later measurement cannot become its own forecast or enter a mixed total",()=>{
  const review="a".repeat(64);
  const stored={state:{revision:3,values:{},conflicts:[]},measureReviews:[{fingerprint:review,selected:["E-07","E-14"]}]} as unknown as StoredEnergy;
  const save=(calc:CalculationInput)=>recordMeasureAction(stored,{operation:"estimate",revision:3,accept:true,review,calc},"office");
  save(input("E-07"));save(input("E-14"));
  save({...input("E-07"),values:{before:2,after:1.6,hours:1000,baseline:2500,...fields,investment:8000,maintenance:30,years:5,discount:0}});
  assert.equal(batchCheck(stored.measureEstimates!).annualNetBenefit,null);
  const evidence={review,code:"E-07",source:"P2",boundary:"E-07",start:"2024-01-01",end:"2024-12-31",
    predicted:970,actual:770,reason:"核验",independent:true as const};
  recordMeasureAction(stored,{operation:"outcome",revision:3,evidence},"office");
  assert.equal(stored.measureOutcomes![0]!.estimateId,stored.measureEstimates![0]!.id);
});
