import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { monthlyFindings, verifyStudyNumbers } from "./office-study-checks.js";
import { calculateOfficeFields } from "./office-formulas.js";
import { sampleAuditPages } from "./office-audit-fixture.js";
import { extractAuditEvidence } from "./office-audit-extraction.js";
import { OfficeHeatSourceComparison } from "./office-heat-source-comparison.js";
import { OfficeStudy } from "./office-study.js";
import { exportStudy } from "./office-study-export.js";
import { buildEnergyTierCoefficientTable } from "./tier-coefficients.js";

const heatInput = {
  basis:"受控工况", bins:[{temperatureC:5,hours:100,averageLoadKw:100,peakLoadKw:150}],
  existing:{kind:"gas",boilerCapacityKw:150},commonAuxKw:4,boilerAuxKw:6,
  gas:{heatingValueMjPerM3:40,efficiencyPct:90,pricePerM3:3,carbonKgPerM3:2},
  electricity:{availableKw:40,pricePerKwh:1,carbonKgPerKwh:0.5},
  hybrid:{sourceModificationConfirmed:true,fullBackupRequired:false,boilerCapacityKw:30,
    switchTemperaturesC:[5],heatPump:[{temperatureC:5,capacityKw:120,cop:4}],investment:1500,annualOperatingCost:100},
  finance:{analysisYears:10,discountRatePct:5},
};

test("renumbered captions, compact meters, dates and derived prices retain original evidence pages", () => {
  const pages = sampleAuditPages().map(({text})=>({text:text.replace(/表\s*\d+-\d+/gu,"表 12.8 ")
    .replaceAll("电力消耗数据","月度用电账单").replaceAll("自来水消耗数据","用水费用明细表")
    .replaceAll("发票金额","费用").replaceAll("能源资源实物消费平衡表","水电平衡表")
    .replaceAll("企业期内购入","购入量").replaceAll("电力 天然气 热力 汽油 自来水","电力 自来水")
    .replaceAll("kW·h m³ GJ L m³","kW·h m³").replaceAll("12000 0 60","12000 60")
    .replace(/^\d+\t(\d{4}) 年 (\d+) 月\t(\d+)\t(\d+)\t[\d.]+$/gmu,"$1-$2 $3 $4")}));
  pages[8].text += "\n现场调查，汇总灯具统计表如下。";
  const e = extractAuditEvidence(pages);
  assert.equal(e.balanceCaption,"表12.8");
  assert.equal(e.bills.length,72);
  assert.ok(monthlyFindings(e).some(t=>t.includes("用量变化影响 840 元")));
  assert.equal(e.bills[2].price,.7);
  assert.equal(e.lamps.length,2);
  assert.equal(e.acKwh,5000);
  assert.equal(e.gridKgPerKwh,.51);
  pages[6].text += "\n购入量 12000 60";
  assert.throws(()=>extractAuditEvidence(pages),/重复行/u);
});

test("formal measure adapters validate engineering conditions, consumption and separated cash flows",async()=>{
  const base = { version:1, fingerprint:"b".repeat(64), reviewer:"工程师", reviewedAt:"2025-02-01T00:00:00.000Z",
    boundary:"项目",periodStart:"2024-01-01",periodEnd:"2024-12-31",enabledDirections:["heat-source","central-ac","ac-control","office-control","variable-drive"],
    metrics:[{id:"gasM3",value:1200},{id:"electricityKwh",value:5000}]};
  const inputs = {baselineKwh:1000,units:10,unitPrice:20,installation:30,sameServiceConfirmed:true};
  const tiers = [
    {id:"h",measureId:"heat-source",inputs:{scenarioId:"hybrid-5",input:heatInput},annualOperatingCost:100},
    ...["central-ac","variable-drive"].map(id=>({id,measureId:id,inputs:{...inputs,bins:[{hours:100,beforeKw:10,afterKw:7}]}})),
    ...["ac-control","office-control"].map(id=>({id,measureId:id,inputs:{...inputs,savingPct:20}})),
  ];
  const out = await buildEnergyTierCoefficientTable({baseline:base,finance:heatInput.finance,
    assumptions:{electricityPrice:1,electricityCarbonFactor:.5,sourceIds:["basis"]},
    tiers:tiers.map(t=>({annualOperatingCost:0,basis:"approved_design",sourceIds:["proof"],...t}))});
  assert.deepEqual(out.rows.map(r=>r.status),["confirmed","confirmed","confirmed","confirmed","pending"]);
  assert.equal(out.rows[1].annualElectricitySavingKwh,300);
  assert.equal(out.rows[3].annualGrossBenefit,200);
  assert.equal(out.rows[3].investment,230);
  assert.ok(out.rows[0].annualElectricitySavingKwh! < 0);
  assert.equal(out.rows[0].annualGasSavingM3,1000);
});

test("contract branches preserve PDF, rerank all goals, price quotes and invalidate changed heat snapshots", async t=>{
  const folder = await mkdtemp(path.join(os.tmpdir(),"cccontract-"));
  t.after(()=>rm(folder,{force:true,recursive:true}));
  const study = new OfficeStudy(folder,undefined, async()=>sampleAuditPages());
  const heat = new OfficeHeatSourceComparison(folder);
  const ctx = {actor:"test",signal:new AbortController().signal,assertCurrent:async()=>{}};
  const result = await study.execute({operation:"audit",name:"sample.pdf",data:Buffer.from("%PDF-1.7").toString("base64")},ctx);
  assert.ok("run" in result);
  const original = result.run;
  const draft = {fingerprint:original.fingerprint,revision:0,mode:"owner",fields:{basis:"测试暂存"},quotes:[],specials:[]};
  assert.deepEqual(await study.saveDraft(draft,ctx),{revision:1});
  assert.equal((await study.readDraft(draft.fingerprint))?.fields.basis,"测试暂存");
  assert.equal(await study.readDraft("a".repeat(64)),undefined);
  await assert.rejects(study.saveDraft(draft,ctx),/另一页面/);
  await assert.rejects(study.saveDraft({...draft,fingerprint:"b".repeat(64)},ctx),/变化|更新/);
  const args = {fingerprint:original.fingerprint,basis:"试算",years:10,budget:100000,discount:5,
    maintenance:0,payroll:0,incomeTax:0,vat:0,equity:100,
    quotes:[{id:"ac-control",units:14,unitPrice:50,installation:100,maintenance:0,source:"报价单"}]};
  const common = {unitPrice:10,installation:20,baselineKwh:3000,sameServiceConfirmed:true};
  const profile = Array.from({length:24},(_,i)=>[i===12?10:0,i===20?9:0]);
  const specials = [
    {kind:"envelope",area:10,beforeU:2,afterU:1,heatingDegreeDays:2000,cop:2},
    {kind:"hot-water",dailyM3:1,days:20,riseC:40,beforeCop:1,afterCop:2,auxiliaryKwh:10},
    {kind:"heat-recovery",availableKw:10,demandKw:4,efficiencyPct:70,hours:100,cop:2,auxiliaryKwh:10},
    {kind:"solar-storage",usableKwh:8,powerKw:10,chargePct:80,dischargePct:90,days:100,profile,curtailmentConfirmed:true},
  ].map(inputs=>({inputs:{...common,...inputs},maintenance:1,source:"专项估算"}));
  const trial = (rows:unknown[])=>study.contract({...args,terms:{mode:"owner"},specials:rows},heat,ctx);
  const extra = await trial(specials);
  verifyStudyNumbers(extra);
  assert.deepEqual(extra.input.portfolio.tiers.slice(-4).map(t=>Math.round(t.benefits![0].annualElectricitySavingKwh!*10)),[2400,4552,1900,7200]);
  assert.equal(extra.objectives.length,9);
  assert.ok(extra.diagnoses.filter(d=>d.status==="available").length >= 4);
  for (const s of specials) assert.ok(extra.candidates.some(c=>c.metrics.tierIds.includes("special-"+s.inputs.kind)));
  for (const c of extra.candidates) {
    const ids=c.metrics.tierIds;
    assert.ok(!ids.includes("special-heat-recovery") || !ids.includes("special-hot-water"));
    assert.ok(!ids.includes("special-envelope") || !ids.includes("ac-control"));
  }
  assert.ok(exportStudy(extra,"balanced").bytes.length);
  await assert.rejects(trial([specials[0],specials[0]]),/仅填报一次/);
  await assert.rejects(trial([{...specials[0],inputs:{...specials[0].inputs,baselineKwh:120}}]),/超过分项/);
  await assert.rejects(trial([{...specials[3],inputs:{...specials[3].inputs,profile:[...profile].reverse()}}]),/正向/);
  const owner = await study.contract({...args,terms:{mode:"owner"}},heat,ctx);
  verifyStudyNumbers(owner);
  const stale = structuredClone(owner);
  stale.candidates[0].financialReview.projectFlows[1] += 1;
  assert.throws(()=>verifyStudyNumbers(stale),/现金流/u);
  assert.equal(owner.objectives.length,9);
  assert.equal(owner.candidates[0].metrics.investment,800);
  const flows = owner.candidates[0].financialReview.equityFlows;
  const shared = await study.contract({...args,terms:{mode:"shared",share:60}},heat,ctx);
  assert.equal(shared.candidates[0].financialReview.equityFlows[1],flows[1]*.6);
  const guaranteed = await study.contract({...args,terms:{mode:"guaranteed",guaranteedKwh:1000,compensationPerKwh:1,cap:100}},heat,ctx);
  assert.equal(guaranteed.candidates[0].financialReview.equityFlows[1],flows[1]+100);
  assert.equal(guaranteed.candidates[0].metrics.annualElectricitySavingKwh,800);
  const terms = {mode:"entrusted",fee:9000,power:8400,utilities:300};
  const entrusted = await study.contract({...args,terms,equity:60,bankRate:3,bankTerm:5},heat,ctx);
  assert.ok(entrusted.candidates.length, JSON.stringify(entrusted.exclusions));
  assert.notEqual(entrusted.candidates[0].financialReview.equityFlows[0],flows[0]);
  assert.ok(exportStudy(entrusted,"all").bytes.length);
  await heat.save({revision:0,enabled:true,input:heatInput},ctx);
  const withHeat = await study.contract({...args,terms:{mode:"owner"},heat:{revision:1,construction:0,gasM3:1200}},heat,ctx);
  assert.ok(withHeat.candidates.some(c=>c.metrics.annualGasSavingM3===1000));
  assert.equal((await study.readContract(heat,ctx)).fingerprint,withHeat.fingerprint);
  await heat.save({revision:1,enabled:false},ctx);
  await assert.rejects(study.readContract(heat,ctx),/更新/u);
  assert.equal((await study.read())?.fingerprint,original.fingerprint);
})

test("specialty metrics use matched submeter boundaries and reject inconsistent industrial totals",()=>{
  const inputs = {plantAuxiliaryKwh:"120",plantProductionKwh:"1000",schoolAnnualKwh:"55000",schoolStudentCount:"100",
    commercialCommonKwh:"20000",commonAnnualVisitors:"100000",venueEventKwh:"600",venueEventHours:"20",
    wardAnnualKwh:"5400",healthcarePatientDays:"200"};
  const fields=calculateOfficeFields(inputs);
  for (const [id,v] of Object.entries({auxiliaryPowerShare:12,schoolPerStudent:550,commercialPerVisit:.2,venueEventPower:30,wardPerDay:27})) {
    assert.equal(fields[id].value,v);
  }
  assert.equal(calculateOfficeFields({...inputs,plantAuxiliaryKwh:"1200"}).auxiliaryPowerShare.value,null);
});
