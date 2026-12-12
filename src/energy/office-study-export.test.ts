import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { read } from "xlsx";
import { OfficeStudy } from "./office-study.js";
import { exportStudy } from "./office-study-export.js";
import { fixture } from "./office-study-workbook-fixture.js";
import { readStudyWorkbook } from "./office-study-workbook.js";

async function study(budget = 419_958, reduced = false) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ccagent-study-export-"));
  try {
    const app = new OfficeStudy(folder);
    const ctx = { actor: "测试" };
    const bytes = fixture();
    const input = readStudyWorkbook(bytes);
    if (reduced) {
      input.projectName = "../../验证项目";
      input.portfolio.tiers = input.portfolio.tiers.filter(tier => tier.id === "lighting");
      input.financialReview.costs = input.financialReview.costs.filter(cost => cost.tierId === "lighting");
      input.financialReview.contract = { type: "shared", companySharePct: 0, sourceId: "运营" };
      delete input.reference;
    }
    const upload = reduced ? { name: "sample.json", data: Buffer.from(JSON.stringify(input)).toString("base64") }
      : { name: "source.xlsx", data: Buffer.from(bytes).toString("base64") };
    const inspected = await app.execute({ operation: "inspect", ...upload }, ctx);
    assert.ok("digest" in inspected);
    const result = await app.execute({ operation: "compare", ...upload, digest: inspected.digest, budget,
      minElectricitySavingKwh: reduced ? 0 : input.portfolio.constraints.minElectricitySavingKwh }, ctx);
    assert.ok("run" in result);
    return result.run;
  } finally { await rm(folder, { recursive: true, force: true }); }
}

test("the signed snapshot hash gates standalone and bundled draft exports", async () => {
  const run = await study();
  const standalone = exportStudy(run, "equity_irr");
  assert.match(standalone.mimeType, /wordprocessingml/u);
  assert.match(standalone.name, /资本金 IRR 最高\.docx$/u);
  const bundle = exportStudy(run, "all");
  assert.equal(bundle.mimeType, "application/zip");
  const files = unzipSync(bundle.bytes);
  assert.equal(Object.keys(files).length, 10);
  for (const goal of run.objectives) {
    const report = Object.keys(files).find(name => name.endsWith(goal.label + ".docx"));
    assert.ok(report);
    const doc = unzipSync(files[report]!);
    const xml = strFromU8(doc["word/document.xml"]!);
    for (const label of [goal.label, "尚未签认", "用能分析", "改造措施", "方案比选", "逐年税后现金流", "实施核验",
      "运营第 10 年", "增值税抵扣", "原表资本金 IRR", "9.8672%", "9.1248%", "优先复核 " + goal.candidateId]) {
      assert.ok(xml.includes(label), goal.label + " 缺少 " + label);
    }
    if (goal.ties.length > 1) assert.match(xml, /同值候选/u);
    assert.doesNotMatch(xml, /NaN|undefined|Infinity/u);
    assert.match(xml, /w:tblHeader/u);
    assert.ok(strFromU8(doc["word/footer1.xml"]!).includes(run.fingerprint.slice(0, 12)));
  }
  const xlsx = Object.keys(files).find(name => name.endsWith(".xlsx"))!;
  const book = read(files[xlsx]!, { type: "array", cellFormula: true });
  const sheets = book.Sheets;
  for (const title of ["目标比选", "全部候选", "决策依据", "候选现金流", "原表逐年核对", "用能诊断", "证据与假设", "财务参数"]) {
    assert.ok(book.SheetNames.includes(title));
  }
  assert.equal(sheets["目标比选"]!.C6.v, run.objectives[0]?.candidateId);
  assert.equal(sheets["目标比选"]!.D6.v, run.objectives[0]?.value);
  for (const [index, c] of run.candidates.entries()) {
    assert.equal(sheets["全部候选"]!["B" + (index + 6)].v, c.id);
    assert.equal(sheets["全部候选"]!["E" + (index + 6)].v, c.financialReview.totalInvestment);
    for (let year = 0; year <= 10; year++) {
      const row = 6 + index * 11 + year;
      assert.equal(sheets["候选现金流"]!["D" + row].v, c.financialReview.projectFlows[year]);
      assert.equal(sheets["候选现金流"]!["E" + row].v, c.financialReview.equityFlows[year]);
    }
  }
  const original = sheets["原表逐年核对"]!;
  for (let i = 0; i <= 10; i++) {
    assert.equal(original["G" + (i + 6)].v, run.input.reference!.equityFlows[i]);
    assert.equal(original["I" + (i + 6)].v, run.reconciliation!.equityDeltas[i]);
    assert.equal(original["F" + (i + 6)].v, run.reconciliation!.projectDeltas[i]);
  }
  assert.equal(original.I7.f, "H7-G7");
  assert.ok(Math.abs(original.I7.v + 35035.67723631) < .005);
  assert.ok(Math.abs(sheets["原表收益率"]!.F7.v + .74248192) < 1e-7);
  const xml = unzipSync(files[xlsx]!);
  assert.match(strFromU8(xml["xl/worksheets/sheet2.xml"]!), /state="frozen"/u);
  assert.match(strFromU8(xml["xl/worksheets/sheet2.xml"]!), /autoFilter/u);
  run.input.projectName = "已更改";
  assert.throws(() => exportStudy(run, "all"), { code: "ENERGY_STUDY_INTEGRITY" });
});

test("unavailable objectives cannot be downloaded and unsolved cases never issue a report", async () => {
  const pending = await study(0);
  assert.throws(() => exportStudy(pending, "all"), { code: "ENERGY_STUDY_PENDING" });
  const run = await study(419_958, true);
  assert.ok(run.candidates.length);
  assert.throws(() => exportStudy(run, "equity_irr"), { code: "ENERGY_STUDY_OBJECTIVE" });
  const bundle = exportStudy(run, "all");
  assert.doesNotMatch(bundle.name, /[\\/]/u);
  const paths = Object.keys(unzipSync(bundle.bytes));
  assert.ok(paths.every(name => !/[\\/]/u.test(name) && !name.includes("IRR")));
  assert.ok(paths.some(name => name.includes("总投资最低")));
});
