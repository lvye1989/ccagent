import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { read } from "xlsx";
import { OfficeStudy } from "./office-study.js";
import { exportStudy, exportStudyForWeb } from "./office-study-export.js";
import { evaluateStudy } from "./office-study-evaluation.js";
import { studyFundingSections } from "./office-study-funding.js";
import { fixture } from "./office-study-workbook-fixture.js";
import { readStudyWorkbook } from "./office-study-workbook.js";

async function study(budget = 419_958, reduced = false, gasM3?: number) {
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
    if (gasM3 !== undefined) {
      input.gasM3 = gasM3;
      const heating = input.portfolio.tiers.find(t => t.id === "heating-climate-compensation")!;
      heating.benefits = [{ driver: "gas", annualRevenue: 300, annualGasSavingM3: 100, annualCarbonReductionTons: 0.2 }];
      input.portfolio.constraints.requiredMeasures = [heating.measureId];
      delete input.reference;
    }
    const upload = reduced || gasM3 !== undefined ? { name: "sample.json", data: Buffer.from(JSON.stringify(input)).toString("base64") }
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
  for (const title of ["目标比选", "全部候选", "决策依据", "候选现金流", "现金流勾稽", "原表逐年核对", "用能诊断", "证据与假设", "财务参数"]) {
    assert.ok(book.SheetNames.includes(title));
  }
  assert.equal(sheets["目标比选"]!.C6.v, run.objectives[0]?.candidateId);
  assert.equal(sheets["目标比选"]!.D6.v, run.objectives[0]?.value);
  for (const [index, c] of run.candidates.entries()) {
    assert.equal(sheets["全部候选"]!["B" + (index + 6)].v, c.id);
    assert.equal(sheets["全部候选"]!["E" + (index + 6)].v, c.financialReview.totalInvestment);
    for (const row of [6 + 2 * index, 7 + 2 * index]) {
      const check = sheets["现金流勾稽"]!;
      assert.equal(check["B" + row].v, c.id);
      assert.match(check["F" + row].f, /^NPV\(/);
      assert.match(check["I" + row].f, /^IRR\(/);
      assert.ok(Math.abs(check["G" + row].v) < 0.005 && Math.abs(check["J" + row].v) < 1e-6);
    }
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

test("a web bundle can be stopped between reports without exposing a partial archive", async () => {
  const run = await study();
  const controller = new AbortController();
  const exporting = exportStudyForWeb(run, "all", controller.signal);
  setImmediate(() => controller.abort());
  await assert.rejects(exporting, { name: "AbortError" });
  const single = await exportStudyForWeb(run, "balanced", new AbortController().signal);
  assert.match(single.name, /综合评分最高\.docx$/);
});

test("gas meter and savings are visible in both study exports", async () => {
  const run = await study(419_958, false, 1250);
  const files = unzipSync(exportStudy(run, "all").bytes);
  const xml = unzipSync(files[Object.keys(files).find(name => name.endsWith(".docx"))!]!);
  const text = strFromU8(xml["word/document.xml"]!).replace(/<[^>]+>/gu, " ");
  assert.match(text, /燃气\s+1,?250\s+100\s+m³/u);
  const book = read(files[Object.keys(files).find(name => name.endsWith(".xlsx"))!]!, { type: "array" });
  const sheet = book.Sheets["项目约束"]!;
  const address = Object.keys(sheet).find(key => sheet[key]?.v === "年用气量");
  assert.ok(address);
  assert.equal(sheet["C" + address.slice(1)].v, 1250);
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

test("each Huixian objective reports the selected investment and matching equity funding", async () => {
  const run = await study();
  const files = unzipSync(exportStudy(run, "all").bytes);
  assert.equal(run.objectives.length, 9);
  for (const goal of run.objectives) {
    const chosen = run.candidates.find(c => c.id === goal.candidateId)!;
    const name = Object.keys(files).find(path => path.endsWith(goal.label + ".docx"))!;
    const xml = strFromU8(unzipSync(files[name]!)["word/document.xml"]!);
    const section = xml.split("3.1  投资构成与资金来源")[1]?.split("4  方案比选")[0];
    assert.ok(section, name);
    assert.ok(section.includes(chosen.id + " 的投资分项合计"));
    assert.ok(section.includes("无银行或股东借款") && section.includes("逐年税后现金流一致"));
    const values = new Map([...section.matchAll(/<w:tr>(.*?)<\/w:tr>/gu)].map(row => {
      const cells = [...row[1]!.matchAll(/<w:t [^>]*>([^<]*)<\/w:t>/gu)].map(m => m[1]!);
      return [cells[1], Number(cells[2]!.replaceAll(",", ""))] as const;
    }));
    const engineering = chosen.metrics.investment;
    assert.equal(values.get("设备购置费"), engineering);
    assert.equal(values.get("建安工程费"), 0);
    assert.ok(Math.abs(values.get("工程建设其他费用")! - engineering * 0.1) < 0.005);
    assert.ok(Math.abs(values.get("基本预备费")! - engineering * 0.055) < 0.005);
    for (const item of ["项目总投资", "筹资合计", "资本金投入"]) {
      assert.ok(Math.abs(values.get(item)! - chosen.financialReview.totalInvestment) < 0.005, item);
    }
    for (const item of ["建设期利息", "流动资金", "股东借款", "银行借款"]) assert.equal(values.get(item), 0);
  }
});

test("funding distinguishes debt and interest from project cash flow and skips inconsistent totals", async () => {
  const input = readStudyWorkbook(fixture());
  delete input.reference;
  Object.assign(input.financialReview.values, { financeEquityPct: "60", financeBankTerm: "5", financeBankMethod: "annuity",
    financeShareholderDebt: "4000", financeShareholderTerm: "3", financeShareholderRatePct: "3" });
  const [chosen] = (await evaluateStudy(input)).candidates;
  assert.ok(chosen);
  const [section] = studyFundingSections({ input }, chosen);
  assert.ok(section);
  const amount = (key: string) => Number(section.tables[0]!.rows.find(row => row[1] === key)?.[2]);
  const f = chosen.financialReview;
  assert.ok(amount("建设期利息") > 0);
  assert.ok(Math.abs(amount("项目总投资") + f.projectFlows[0]! - amount("建设期利息")) < 0.005);
  assert.ok(Math.abs(amount("资本金投入") - f.totalInvestment * 0.6) < 0.005);
  assert.equal(amount("股东借款"), 4000);
  assert.ok(Math.abs(amount("银行借款") + 4000 + amount("资本金投入") - f.totalInvestment) < 0.005);
  assert.ok(!section.paragraphs.join("").includes("逐年税后现金流一致"));
  assert.deepEqual(studyFundingSections({ input }, { ...chosen, financialReview: { ...f, totalInvestment: f.totalInvestment + 1 } }), []);
});

test("each goal compares every unselected tier with its best ranked combination, including ties", async () => {
  const run = await study();
  const files = unzipSync(exportStudy(run, "all").bytes);
  const rainwater = {
    npv: "C5 · 177,216.75 元净现值低 5,068.30 元",
    equity_npv: "C5 · 177,216.75 元净现值低 5,068.30 元",
    project_irr: "C5 · 15.3726%IRR 低 0.7343 个百分点",
    equity_irr: "C5 · 15.3726%IRR 低 0.7343 个百分点",
    fast_payback: "C5 · 4.9338 年回收期长 0.1356 年",
    discounted_payback: "C5 · 5.6488 年回收期长 0.1736 年",
    economy: "C11 · 131,670.00 元总投资高 11,550.00 元",
    carbon: "C19 · 51.3403 tCO₂e/年目标并列，差额 0 tCO₂e/年。全投资净现值低 5,082.26 元",
    balanced: "C5 · 84.6083 分综合评分低 2.7537 分",
  };
  for (const goal of run.objectives) {
    const winner = run.candidates.find(c => c.id === goal.candidateId)!;
    const name = Object.keys(files).find(path => path.endsWith(goal.label + ".docx"))!;
    const xml = strFromU8(unzipSync(files[name]!)["word/document.xml"]!);
    const table = xml.split("未选档位")[1]?.split("</w:tbl>")[0];
    assert.ok(table, goal.label);
    const text = table.replace(/<[^>]+>/gu, "");
    assert.ok(text.includes("与 " + winner.id + " 的组合差异"));
    assert.ok(text.includes("雨水回收节水" + rainwater[goal.code]), goal.label);
    for (const tier of run.input.portfolio.tiers) {
      assert.equal(text.split(tier.name!).length - 1, winner.metrics.tierIds.includes(tier.id) ? 0 : 1);
    }
  }
});

test("unranked options distinguish documented review issues from unknown constraint failures", async () => {
  const run = await study(120120);
  const doc = unzipSync(exportStudy(run, "economy").bytes);
  const table = strFromU8(doc["word/document.xml"]!).split("未选档位")[1]!.split("</w:tbl>")[0]!.replace(/<[^>]+>/gu, "");
  assert.match(table, /屋顶分布式光伏—现有约束下无可比组合雨水回收节水/u);
  assert.match(table, /雨水回收节水—现有约束下无可比组合.*超过预算/u);
});
