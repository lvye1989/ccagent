// Acceptance check for the Huixian PDF case. Read only the original PDF and browser download.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { read } from "xlsx";

const [pdf, bundle] = process.argv.slice(2);
assert.ok(/\.pdf$/i.test(pdf) && /\.zip$/i.test(bundle), "Expected PDF and downloaded study ZIP");
const digest = v => createHash("sha256").update(v).digest("hex");
const original = digest(readFileSync(pdf)), bytes = readFileSync(bundle);
const entries = unzipSync(bytes);
const names = Object.keys(entries);
const books = names.filter(p => p.endsWith(".xlsx"));
assert.equal(books.length, 1);
assert.equal(names.filter(p => p.endsWith(".docx")).length, 9);
const book = read(entries[books[0]], { type: "array" });
const value = (sheet, cell) => book.Sheets[sheet][cell]?.v;
const cells = name => Object.values(book.Sheets[name]).filter(c => c?.t);
const params = cells("项目约束").map(cell => cell.v);
assert.ok(params.includes(original), "Source digest mismatch");
assert.ok(cells("财务参数").some(c => c.v === "首年业主节省额（税前）"));
assert.ok(!book.Sheets["原表逐年核对"]);
const filtered = book.SheetNames.flatMap(cells);
assert.ok(!filtered.some(c => c.t === "e" || /#REF!|#DIV\/0!/.test(c.f ?? "")));
const close = (actual, expected) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 0.00001, actual + " vs " + expected);
const bills = new Map();
for (let i = 6; i < 78; i++) {
  const get = col => value("审计月账单", col + i);
  const key = [get("B"), get("C"), get("D")].join("/");
  assert.ok(!bills.has(key) && get("I") >= 38 && get("I") <= 40);
  bills.set(key, [get("E"), get("H")]);
}
for (const [i, row] of [[148200,102147.82,2250,12375],[143726,96520.22,1440,7920],[136451,93028.11,4025,22137]].entries()) {
  for (const [j, amount] of row.entries()) {
    const col = "CDEF"[j];
    const monthly = Array.from({length:12},(_,m) => bills.get([2023+i,m+1,j<2?"电":"水"].join("/"))[j%2]);
    close(monthly.reduce((a,b) => a+b), amount);
    close(value("年度核算",col+(6+i)), amount);
  }
}
const results = [];
for (let i=0;i<7;i++) {
  const get = col => value("全部候选",col+(6+i));
  const id = get("B"), parts = get("D").split("、");
  const has = key => Number(parts.includes(key));
  const cost = has("ac-control")*(110*500+34*670)+has("lighting-panel")*62*180+has("lighting-tube")*1136*24;
  const energy = has("ac-control")*95271*0.18+13704*(has("lighting-panel")*62*24+has("lighting-tube")*1136*12)/46218;
  const income = energy*0.6818;
  const flow = Array.from({length:11},(_,y) => y ? income : -cost);
  const npv = r => flow.reduce((sum,amt,y) => sum + amt/(1+r)**y,0);
  close(get("E"),cost); close(get("F"),npv(.035)); close(get("G"),npv(.035));
  close(get("L"),energy*.5897/1000); close(get("N"),energy);
  for (const col of ["H","I"]) close(npv(get(col)/100),0);
  const payback = (rate,col) => {
    let amount = cost;
    for (let y=1;y<=10;y++) {
      const step = income/(1+rate)**y;
      if (step >= amount) return close(get(col),y-1+amount/step);
      amount -= step;
    }
    assert.equal(get(col),"期内未回收");
  };
  payback(0,"J"); payback(.035,"K");
  for (const [year, amount] of flow.entries()) {
    const row = 6+11*i+year;
    assert.equal(value("候选现金流","B"+row),id);
    for(const col of ["D","E"]) close(value("候选现金流",col+row),amount);
  }
  for (const j of [0,1]) {
    const row = 6+i*2+j;
    close(value("现金流勾稽","F"+row),npv(.035)); close(npv(value("现金流勾稽","I"+row)/100),0);
    assert.match(book.Sheets["现金流勾稽"]["I"+row].f, /^IRR\(/u);
    const years = value("托管敏感性","C"+row);
    const factor = (1-1.035**-years)/.035;
    close(value("托管敏感性","F"+row),214854.05-income+cost/factor);
    close(value("托管敏感性","G"+row),income*factor-cost);
  }
  results.push([id, cost, energy, income, ...[..."FHJKLM"].map(get)]);
}
const winner = [];
for (let i=6;i<15;i++) {
  const title = value("目标比选","B"+i), chosen = value("目标比选","C"+i);
  assert.equal(chosen, i===12?"C2":i===13?"C7":"C1");
  const name = names.find(s=>s.endsWith("-"+title+".docx"));
  const xml = unzipSync(entries[name]);
  const text = strFromU8(xml["word/document.xml"]).replace(/<[^>]*>/gu,"");
  assert.match(strFromU8(xml["word/footer1.xml"]), /NUMPAGES/);
  for(const item of [title,chosen,"72 条月度账单","保本年费","资料","现状","问题","逐年税前","测算依据","改造措施","共用照明基准"]) assert.ok(text.includes(item),item);
  // The public Guangxi procurement portal uses a literal "undefined" segment in its published PDF address.
  assert.doesNotMatch(text.replace("guangxi-gov-open-doc/1035IC/undefined/450105/", ""),/NaN|undefined|原表资本金 IRR/);
  winner.push([title,chosen,value("目标比选","D"+i)]);
}
console.log(JSON.stringify({original, bundle:digest(bytes), sheets:book.SheetNames.length,
  formulas:filtered.filter(c=>c.f).length, bills:bills.size, results,winner},null,2));
