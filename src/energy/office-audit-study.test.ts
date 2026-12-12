import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { read } from "xlsx";
import { strFromU8, unzipSync } from "fflate";
import { sampleAuditPages } from "./office-audit-fixture.js";
import { auditDiagnoses, auditFees, auditOverview, readAuditStudy } from "./office-audit-study.js";
import { evaluateStudy } from "./office-study-evaluation.js";
import { exportStudy } from "./office-study-export.js";
import type { StudyRun } from "./office-study.js";

// The converter is the only injected dependency. Extraction, pricing, evaluation and export use production paths.
const bytes = Buffer.from("%PDF-1.7\nSynthetic office test\n%%EOF");
const upload = { name: "办公楼审计样本.pdf", data: bytes.toString("base64") };
function pagesForStudy() {
  return sampleAuditPages().map(({ text }) => ({ text: text
    .replace("2匹柜机 4", "2匹柜机 1").replace("1匹挂机 10", "1匹挂机 1")
    .replace("平板灯 50 22 1100", "平板灯 60 5 300").replace("LED灯管 28 30 840", "LED灯管 30 30 900")
    .replace("20 50 1000 高效LED节能灯具 30 40", "20 60 1200 高效LED节能灯具 36 40") }));
}
const readSample = () => readAuditStudy(upload, undefined, async () => pagesForStudy());

test("the audit reader verifies the envelope, keeps page provenance and never imports a workbook reference", async () => {
  const controller = new AbortController();
  const { input, audit, digest } = await readAuditStudy(upload, controller.signal, async (pdf, signal) => {
    assert.equal(signal, controller.signal);
    assert.deepEqual(Buffer.from(pdf), bytes);
    return pagesForStudy();
  });
  assert.equal(digest, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(audit.fileName, upload.name);
  assert.equal(audit.pages, pagesForStudy().length);
  assert.equal(audit.evidence.bills.length, 72);
  assert.equal(input.year, 2021);
  assert.equal(input.projectName, "星湾行政办公楼");
  assert.equal(input.electricityKwh, 12000);
  assert.equal(input.waterM3, 60);
  assert.equal(input.reference, undefined);
  assert.match(input.sources.find(s => s.id === "ac")!.title, /第9、12页/u);
  assert.deepEqual(audit.ledger, { electricity: 7560, water: 300, historicalFee: 10260 });
  assert.match(audit.analysis.join(" "), /增长 11\.11%/u);
  assert.match(audit.analysis.join(" "), /用水持平/u);
  assert.match(audit.analysis.join(" "), /历史年费合计 10,260 元/u);
});

test("an invalid envelope, missing text, a mismatched annual total or cancellation cannot yield a study", async () => {
  let invoked = false;
  for (const data of [upload.data + "==", Buffer.from("not a PDF").toString("base64")]) {
    await assert.rejects(readAuditStudy({ ...upload, data }, undefined, async () => {
      invoked = true;
      return pagesForStudy();
    }), { code: "ENERGY_AUDIT_INPUT" });
  }
  assert.equal(invoked, false);
  await assert.rejects(readAuditStudy(upload, undefined, async () => [{ text: " " }]), /分页文本/u);
  const bad = pagesForStudy();
  bad[6].text = bad[6].text.replace("购入 12000", "购入 11400");
  await assert.rejects(readAuditStudy(upload, undefined, async () => bad), /购电或购水/u);
  const controller = new AbortController();
  await assert.rejects(readAuditStudy(upload, controller.signal, async () => {
    controller.abort(new Error("主动取消"));
    return pagesForStudy();
  }), /主动取消/u);
});

test("incomplete operating history suppresses indicative fees and billed heat is checked independently", async () => {
  const { audit, input } = await readSample();
  const { evidence } = audit;
  const noMaintenance = auditOverview({ ...evidence, maintenance: undefined, heatGj: 2500, heatCarbonTonsPerTj: .12 });
  assert.equal(noMaintenance.ledger.historicalFee, undefined);
  assert.match(noMaintenance.analysis.join(" "), /运维资料不全/u);
  assert.match(noMaintenance.analysis.join(" "), /0\.3 tCO₂/u);
  const result = await evaluateStudy(input);
  assert.ok(result.candidates.length);
  assert.deepEqual(auditFees({ ...audit, ...noMaintenance }, input, result.candidates), []);
  assert.equal(auditOverview({ ...evidence, payroll: undefined }).ledger.historicalFee, undefined);
  assert.throws(() => auditOverview({ ...evidence, annual: evidence.annual.slice(0, -1) }), /基准年/u);
});

test("audit diagnostics separate supplied measures from pending directions and verify break-even fees", async () => {
  const { audit, input } = await readSample();
  const diagnoses = auditDiagnoses(input, { ...audit.evidence, heatUnpaid: true });
  const row = (id: string) => diagnoses.find(d => d.measureId === id)!;
  for (const id of ["ac-control", "lighting-panel", "lighting-tube"]) assert.equal(row(id).status, "available");
  assert.match(row("ac-control").problem, /5,000 kWh.*41\.67%/u);
  assert.equal(row("office-control").status, "pending");
  assert.match(row("transformer-efficiency").problem, /350 kWh.*300 kWh/u);
  assert.match(row("water-saving").problem, /3 块/u);
  assert.match(row("heating-climate-compensation").problem, /未实际支付/u);
  assert.match(row("monitoring-platform").problem, /不叠加/u);

  const { candidates } = await evaluateStudy(input);
  const fees = auditFees(audit, input, candidates);
  assert.equal(candidates.length, 7);
  assert.equal(fees.length, candidates.length * 2);
  for (const c of candidates) {
    const terms = fees.filter(item => item.id === c.id);
    assert.deepEqual(terms.map(row => row.years), [5, input.portfolio.finance.analysisYears]);
    const rate = input.portfolio.finance.discountRatePct / 100;
    for (const item of terms) {
      const factor = (1 - (1 + rate) ** -item.years) / rate;
      const investment = c.financialReview.totalInvestment;
      assert.ok(Math.abs((item.fee - item.expense) * factor - investment) < .005);
      assert.ok(Math.abs((10260 - item.expense) * factor - investment - item.npv) < .005);
    }
  }
  const short = { ...input, portfolio: { ...input.portfolio, finance: { analysisYears: 3, discountRatePct: 0 } } };
  const annual = auditFees(audit, short, candidates);
  assert.equal(annual.length, candidates.length);
  assert.ok(Math.abs(annual[0].fee - annual[0].expense - candidates[0].financialReview.totalInvestment / 3) < .005);
});

test("synthetic audit evidence and nine goal selections flow into standalone reports", async () => {
  const { audit, input, digest } = await readSample();
  const result = await evaluateStudy(input);
  const record: Omit<StudyRun, "fingerprint"> = { ...result, audit, digest, status: "draft",
    elapsedMs: 1, createdAt: "2022-01-01T00:00:00Z", timings: { parse: 0, diagnosis: 0, evaluation: 1 },
    stages: ["审计提取", "诊断用能", "逐年财务复核"], diagnoses: auditDiagnoses(input, audit.evidence),
    fees: auditFees(audit, input, result.candidates) };
  const run = { ...record, fingerprint: createHash("sha256").update(JSON.stringify(record)).digest("hex") };
  assert.equal(run.objectives.length, 9);
  const zip = unzipSync(exportStudy(run, "all").bytes);
  const book = read(zip[Object.keys(zip).find(f => f.endsWith(".xlsx"))!], { type: "array" });
  const check = book.Sheets["现金流勾稽"]!;
  assert.equal(check.F6.f, "NPV(D6/100,'候选现金流'!D7:D16)+'候选现金流'!D6");
  assert.match(check.I7.f, /IRR\('候选现金流'!E6:E16/u);
  assert.equal(check.F8.f, "NPV(D8/100,'候选现金流'!D18:D27)+'候选现金流'!D17");
  assert.equal(check.J7.v, 0);
  assert.ok(Object.values(book.Sheets["财务参数"]!).some(cell => cell.v === "首年业主节省额（税前）"));
  assert.match(book.Sheets["年度核算"]!.C6.f, /^SUMIFS\('审计月账单'!E6:E77/u);
  for (const goal of run.objectives) {
    assert.ok(goal.candidateId, goal.code);
    const output = exportStudy(run, goal.code);
    assert.match(output.mimeType, /wordprocessingml/u);
    const text = strFromU8(unzipSync(output.bytes)["word/document.xml"]).replace(/<[^>]+>/gu, "");
    for (const term of [input.projectName, goal.label, upload.name, "72 条月度账单", "保本年费", "数据冲突与缺项",
      "待核", "年度账单", "第9、12页", "资本金", goal.candidateId]) {
      assert.ok(text.includes(term), goal.code + " 报告缺少 " + term);
    }
    assert.doesNotMatch(text, /NaN|undefined|原表资本金 IRR/u);
  }
});
