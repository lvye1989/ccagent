// Offline acceptance of a 5% / 419958 yuan Huixian scenario bundle downloaded from the workbench.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { read, utils } from "xlsx";

const [file] = process.argv.slice(2);
assert.ok(file, "请传入辉县原件以 5% 节电量、419958 元上限计算后下载的比选 ZIP。");
const bytes = readFileSync(file);
const files = unzipSync(bytes);
const docs = Object.keys(files).filter(f => f.endsWith(".docx"));
const books = Object.keys(files).filter(f => f.endsWith(".xlsx"));
assert.equal(docs.length, 9);
assert.equal(books.length, 1);
const book = read(files[books[0]], { type: "array" });
const table = name => utils.sheet_to_json(book.Sheets[name], { header: 1, range: 4, blankrows: false }).slice(1);
const matrix = table("全部候选"), goals = table("目标比选"), flows = table("候选现金流"), ref = table("原表逐年核对");
const audit = table("现金流勾稽");
assert.equal(audit.length, 40);
assert.equal(matrix.length, 20);
assert.equal(goals.length, 9);
assert.equal(ref.length, 11);
assert.equal(flows.length, 220);
const close = (a,b,t = .005) => assert.ok(Number.isFinite(a) && Math.abs(a-b) < t, a + " ≠ " + b);
const npv = (series,rate) => series.reduce((sum,cash,i) => sum + cash / (1 + rate) ** i, 0);
function payback(series,rate) {
  let cumulative = series[0];
  for (let i = 1; i < series.length; ++i) {
    const flow = series[i] / (1 + rate) ** i;
    if (cumulative + flow >= 0) return i - 1 - cumulative / flow;
    cumulative += flow;
  }
}
for (const row of matrix) {
  const series = flows.filter(f => f[1] === row[1]);
  assert.equal(series.length,11);
  assert.ok(row[4] <= 419958.005 && row[13] >= 6822.55);
  close(row[4], row[17] * 1.155);
  for (let j = 0; j < 2; j++) {
    const cash = series.map(f => f[3 + j]);
    const matches = audit.filter(r => r[1] === row[1] && r[2] === (j ? "资本金" : "全投资"));
    assert.equal(matches.length, 1);
    close(matches[0][5], npv(cash, .042));
    close(matches[0][6], 0);
    close(npv(cash, matches[0][8] / 100), 0);
    close(matches[0][9], 0, 1e-6);
    close(cash[0], -row[4]);
    close(npv(cash, .042), row[5 + j]);
    close(npv(cash, row[7 + j]/100), 0);
    for (const [col,rate] of [[9,0],[10,.042]]) {
      const result = payback(cash, rate);
      if (result === undefined) assert.equal(row[col], "期内未回收");
      else close(result, row[col], 1e-6);
    }
  }
}
const comparable = matrix.filter(r => [5,9,4,11].every(i => Number.isFinite(r[i])));
const norm = (r,i,lower) => {
  const values = comparable.map(m => m[i]);
  const max = Math.max(...values), min = Math.min(...values);
  return max === min ? 100 : (lower ? max - r[i] : r[i] - min) * 100 / (max - min);
};
for (const r of matrix) {
  if (comparable.includes(r)) close(r[12], .4*norm(r,5,false)+.2*norm(r,9,true)+.2*norm(r,4,true)+.2*norm(r,11,false),1e-6);
  else assert.ok(!Number.isFinite(r[12]));
}
const summary = [];
for (const [index,col] of [5,6,7,8,9,10,4,11,12].entries()) {
  const [ ,title,id,value,unit] = goals[index], sign = [4,9,10].includes(col) ? 1 : -1;
  const candidates = matrix.filter(r => Number.isFinite(r[col])).sort((a,b) =>
    sign*(a[col]-b[col]) || b[5]-a[5] || a[4]-b[4] || Number(a[1].slice(1))-Number(b[1].slice(1)));
  const first = candidates[0];
  assert.equal(id, first[1]);
  close(value, first[col], 1e-7);
  const matching = docs.filter(f => f.endsWith("-"+title+".docx"));
  assert.equal(matching.length, 1);
  const document = strFromU8(unzipSync(files[matching[0]])["word/document.xml"]).replace(/<[^>]+>/gu, "");
  for (const text of ["辉县政府大院", title, "尚未签认", "优先复核 " + id, "方案比选与取舍", "逐年税后现金流", "9.1248%", "9.8672%",
    "投资构成与资金来源", "九项目标横向对照", "计量与验收要点", "核验频次与留存记录", ...goals.map(g => g[1])]) {
    assert.ok(document.includes(text), title + " 缺少 " + text);
  }
  assert.doesNotMatch(document,/undefined|NaN|Infinity|\[object Object\]/);
  summary.push({ title,id,measures:first[2],value,unit,ties:candidates.filter(c=>c[col]===value).map(c=>c[1]) });
}
for (const [i, r] of ref.entries()) {
  close(r[3],r[4]);
  close(r[6], i === 0 ? -419958 : i === 1 ? 100833.344 : i === 10 ? 65797.66676 : 61996.8611);
  close(r[7], i === 0 ? -419958 : 65797.66676);
  close(r[8], r[7]-r[6]);
}
console.log(JSON.stringify({ sha256: createHash("sha256").update(bytes).digest("hex"), documents:docs.length, worksheets:book.SheetNames.length,
  candidates:matrix.length, periods:flows.length, reconciled:audit.length, goals:summary, referenceYears:ref.length, maxProjectDelta: Math.max(...ref.map(r=>Math.abs(r[5]))) }, null, 2));
