import assert from "node:assert/strict";
import { test } from "node:test";
import type { StoredEnergy } from "./office-draft-migration.js";
import { officeEnergyDirections } from "./office-database-baseline.js";
import { surveyWritableFields } from "./office-workbench-input.js";
import { toolCards } from "./office-tool-runtime.js";
import { measureCatalog as db, diagnoseMeasures, checkDiagnosisSelection } from "./measure-diagnosis.js";

const fixture = (values:Record<string,string> = {}) => ({state:{ revision:0,values,conflicts:[] }} as unknown as StoredEnergy);
const from = (observation:string) => diagnoseMeasures(fixture(),{observation},"task");

test("54 unique measures map to supported directions and survey fields, with per-measure triggers and exclusions",()=>{
  assert.equal(new Set(db.measures.map(m=>m.code)).size,54);
  assert.deepEqual(["W","H","K","E","G","M","S"].map(id=>db.measures.filter(m=>m.code.startsWith(id)).length),[11,6,7,16,6,4,4]);
  assert.equal(new Set(db.measures.flatMap(m=>m.needs)).size,8);
<<<<<<< HEAD
  assert.equal(new Set(db.measures.flatMap(m=>m.directions)).size,16);
  for (const m of db.measures) {
    assert(m.conditions && m.criteria && m.survey && m.signal && m.exclude && m.note.endsWith("。"),m.code);
    assert(m.fields.length && m.fields.every(id=>surveyWritableFields.has(id)),m.code);
    assert(m.directions.every(id=>officeEnergyDirections.some(row=>row.id===id)));
=======
  assert.equal(new Set(db.measures.flatMap(m=>m.originalDirections)).size,16);
  const available = new Set<string>([...officeEnergyDirections.map(d=>d.id),"ac-control","office-control","heat-source"]);
  for (const m of db.measures) {
    assert(m.conditions && m.criteria && m.survey && m.signal && m.exclude && m.note.endsWith("。"),m.code);
    assert(m.fields.length && m.fields.every(id=>surveyWritableFields.has(id)),m.code);
    assert.deepEqual(m.directions,m.originalDirections.filter(id=>available.has(id)));
    if (m.originalDirections.length && !m.directions.length) {
      assert.equal(m.capability,"先诊断或专项核查");
      assert(!m.card);
    }
>>>>>>> 0f0d86f3fa3aa8a88a840056ea3a2f7c96c18f06
    assert(!m.card || Object.hasOwn(toolCards,m.card));
    assert(from(m.signal).items.some(row=>row.code===m.code),m.code);
    const result=diagnoseMeasures(fixture(),{observation:m.exclude, codes:[m.code]},"task");
    assert(result.items.find(row=>row.code===m.code)?.issue,m.code);
    assert.throws(()=>checkDiagnosisSelection(result,{selected:[m.code]}),{code:"ENERGY_MEASURE_SELECTION"});
  }
});

test("each original lookup row preserves the given order and reasons, including overlapping causes",()=>{
  assert.equal(db.rules.length,28);
  assert.equal(db.rules.flatMap(r=>r.codes).length,41);
  for(const rule of db.rules) {
    const matches=from(rule.signal).items;
    assert.deepEqual(matches.map(m=>m.code),rule.codes);
    for (const m of matches) assert(m.reasons.some(r=>r.rule===rule.id && r.cause===rule.cause));
  }
});

test("project survey is read-only, includes resource screens and respects corrections, conflicts and exclusions",()=>{
  const draft = fixture({waterSavingFaucetBeforeLpm:"10",solarRoofArea:"700",transformerLoadPct:"22",electricityIssue:"夜间用电很高，没有分体空调",
    heatBillingMode:"按面积收费",heatingIssue:"供水温度恒定",lightingIssue:"灯具老旧",lamp2Count:"50"});
  draft.state.conflicts.push({field:"solarRoofArea"} as StoredEnergy["state"]["conflicts"][number]);
  const copy = structuredClone(draft);
  const review = diagnoseMeasures(draft,{},"a","healthcare");
  const row = (id:string)=>review.items.find(i=>i.code===id);
  assert.equal(row("E-01"),undefined);
  assert(row("K-06")?.issue);
  assert(row("W-01") && row("E-04") && row("H-01")?.warning);
  assert(row("E-02")?.fields.some(f=>f.id==="lamp2Count" && f.state==="已填"));
  assert.equal(review.building,"医疗建筑");
  assert.deepEqual(draft,copy);
  assert.notEqual(review.fingerprint,diagnoseMeasures(draft,{},"b","healthcare").fingerprint);
  assert.equal(from("未发现漏水。没有漏损。已排除夜间用电过高").items.length,0);
  assert(from("夜间基础负荷偏高，未安装分体空调").items.find(m=>m.code==="K-06")?.issue);
  assert.equal(from("夜间基础负荷偏高，没有分体空调群控").items.find(m=>m.code==="K-06")?.issue,"");
  assert.deepEqual(diagnoseMeasures(fixture({solarRoofArea:"120"}),{},"a").items.map(m=>m.code),["E-01"]);
});

test("a user may request an existing parameter card only for one eligible selection",()=>{
  const preview = from("室内过热。灯具老旧。变压器长期低负载");
  for(const selected of [[],["H-01"],["E-04","E-02"],["E-04","E-04"],["W-03"]]) {
    assert.throws(()=>checkDiagnosisSelection(preview,{selected,open:true}));
  }
  assert.equal(checkDiagnosisSelection(preview,{selected:["E-04"],open:true}).rows[0]?.card,"transformer-efficiency");
});
