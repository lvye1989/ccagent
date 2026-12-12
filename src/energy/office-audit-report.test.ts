import { strict as assert } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { sampleAuditPages } from "./office-audit-fixture.js";
import { buildAuditReport } from "./office-audit-report.js";
import { auditDiagnoses, auditFees, readAuditStudy } from "./office-audit-study.js";
import { evaluateStudy } from "./office-study-evaluation.js";
import { verifyStudy, type StudyRun } from "./office-study.js";
import { energyWorkspaceFolder } from "./office-workbench-input.js";
import { parseEnergyXml, WORD_NS, wordParagraphText } from "./sourceDocuments.js";
import { officeTemplate } from "./template.js";
import { EnergyWorkbench } from "./workbench.js";

// Three independently selectable measures. The best NPV, best IRR and balanced
// choices differ, so a hard-coded first/last candidate cannot satisfy the checks.
async function study(multiple = true): Promise<StudyRun> {
  const pages = sampleAuditPages().map(({ text }) => ({ text: !multiple ? text : text
    .replace("2匹柜机 4", "2匹柜机 1").replace("1匹挂机 10", "1匹挂机 1")
    .replace("平板灯 50 22 1100", "平板灯 60 5 300").replace("LED灯管 28 30 840", "LED灯管 30 30 900")
    .replace("20 50 1000 高效LED节能灯具 30 40", "20 60 1200 高效LED节能灯具 36 40") }));
  const file = { name: "办公楼审计样本.pdf", data: Buffer.from("%PDF-1.7\n" + JSON.stringify(pages)).toString("base64") };
  const { input, audit, digest } = await readAuditStudy(file, undefined, async () => pages);
  const evaluation = await evaluateStudy(input);
  const record: Omit<StudyRun, "fingerprint"> = {
    ...evaluation, audit, digest, status: "draft", elapsedMs: 1, createdAt: "2022-01-01T00:00:00Z",
    diagnoses: auditDiagnoses(input, audit.evidence), fees: auditFees(audit, input, evaluation.candidates),
    timings: { parse: 0, diagnosis: 0, evaluation: 1 }, stages: ["审计提取", "测算档位", "约束比选"],
  };
  return { ...record, fingerprint: createHash("sha256").update(JSON.stringify(record)).digest("hex") };
}

function wordText(bytes: Uint8Array) {
  const doc = parseEnergyXml(strFromU8(unzipSync(bytes)["word/document.xml"]!));
  return Array.from(doc.getElementsByTagNameNS(WORD_NS, "p")).map(wordParagraphText).join("\n");
}

test("the editable audit report ties the existing template, recommendation and financial tables to the same candidate", async () => {
  const run = await study();
  const { state, fields, candidateId, pending } = buildAuditReport(run);
  verifyStudy(run);
  const selection = (code: string) => run.objectives.find(g => g.code === code)?.candidateId;
  assert.equal(run.candidates.length, 7);
  assert.equal(candidateId, selection("balanced"));
  assert.ok(candidateId);
  assert.notEqual(candidateId, selection("npv"));
  assert.notEqual(candidateId, selection("project_irr"));
  const choice = run.candidates.find(c => c.id === candidateId)!;
  assert.ok(choice);
  assert.equal(fields.projectName, "星湾行政办公楼");
  assert.equal(fields.electricityKwh, undefined);
  assert.equal(fields.historyElectricityKwh3, "12000");
  assert.equal(fields.historyRepair1, undefined);
  assert.equal(fields.contractYears, undefined);
  assert.ok(pending.length > 0, "missing quote and contract data cannot be presented as final");
  const edits = state.edits;
  const text = (id: string) => String(edits[id]).replaceAll(",", "");
  assert.match(text("p3"), /星湾行政办公楼/u);
  assert.ok(text("p97").includes(candidateId), text("p97"));
  assert.ok(text("p259").includes(String(choice.financialReview.totalInvestment)), text("p259"));
  assert.ok(text("p264").includes(selection("economy")!), text("p264"));
  assert.ok(text("p264").includes(selection("carbon")!), text("p264"));
  assert.equal(text("t0-r1-c1-p0"), fields.projectName);
  assert.equal(text("t2-r1-c1-p0"), "9600");
  assert.equal(text("t2-r3-c1-p0"), "12000");
  assert.equal(text("t2-r4-c2-p0"), "7560");
  for (const bill of run.audit!.evidence.bills.filter(b => b.year === run.input.year)) {
    const table = bill.resource === "electricity" ? "t3" : "t5";
    const col = bill.month > 6 ? 4 : 1;
    const row = 1 + (bill.month - 1) % 6;
    assert.equal(text(table + "-r" + row + "-c" + col + "-p0"), String(bill.quantity));
  }
  assert.equal(text("t4-r7-c1-p0"), "12000");
  assert.match(text("t4-r1-c3-p0"), /第7页/u);
  assert.equal(text("t7-r2-c1-p0"), "未列明");
  assert.match(text("t7-r2-c4-p0"), /400.*2年/u);
  assert.match(text("p275"), /空调.*灯管|灯管.*空调/u);
  assert.doesNotMatch(text("p275"), /平板灯/u);
  assert.ok(text("p283").includes(String(choice.metrics.annualElectricitySavingKwh)));
  const anchors = new Set(officeTemplate.blocks.map(b => b.id));
  assert.equal(new Set(state.exhibits.map(x => x.id)).size, state.exhibits.length);
  for (const exhibit of state.exhibits) {
    assert.ok(anchors.has(exhibit.after), exhibit.after);
    assert.notEqual(exhibit.kind, "image");
    if (exhibit.kind !== "image") {
      assert.ok(exhibit.rows.length);
      for (const row of exhibit.rows) assert.equal(row.length, exhibit.columns.length, exhibit.title);
    }
  }
  const formatter = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
  const options = state.exhibits.find(x => x.after === "p259");
  assert.ok(options && options.kind === "table");
  assert.equal(options.rows.length, run.candidates.length);
  for (const c of run.candidates) {
    const row: string[] | undefined = options.rows.find(r => r[0].startsWith(c.id + " "));
    assert.ok(row, c.id);
    assert.equal(row[1], formatter.format(c.financialReview.totalInvestment));
    assert.equal(row[2], formatter.format(c.financialReview.projectNpv));
  }
  const goals = state.exhibits.find(x => x.after === "p262");
  assert.ok(goals && goals.kind === "table");
  assert.equal(goals.rows.length, 9);
  for (const goal of run.objectives) {
    const row: string[] | undefined = goals.rows.find(r => r[0] === goal.label);
    assert.ok(row, goal.code);
    assert.equal(row[1], goal.ties.join("、"));
    assert.equal(row[3], String(goal.comparable));
  }
  const cash = state.exhibits.find(x => x.title.includes("现金流"));
  assert.ok(cash && cash.kind === "table");
  assert.equal(cash.rows.length, choice.financialReview.equityFlows.length);
  let cumulative = 0, discounted = 0;
  for (const [i, flow] of choice.financialReview.equityFlows.entries()) {
    const project = choice.financialReview.projectFlows[i];
    cumulative += project;
    discounted += project / (1 + run.input.portfolio.finance.discountRatePct / 100) ** i;
    assert.deepEqual(cash.rows[i], [String(i), ...[project, flow, cumulative, discounted].map(v => formatter.format(v))]);
  }
  assert.equal(cash.rows.at(-1)![4], formatter.format(choice.financialReview.projectNpv));
  assert.doesNotMatch(JSON.stringify(state), /辉县|旧项目|NaN|Infinity|undefined/u);
});

test("a missing balanced result or missing audit cannot fall back to a different candidate or previous project", async () => {
  const incomplete = await study(false);
  assert.ok(incomplete.candidates.length > 0);
  assert.equal(incomplete.objectives.find(g => g.code === "balanced")?.candidateId, null);
  assert.throws(() => buildAuditReport(incomplete), { status: 409 });
  const valid = await study();
  assert.throws(() => buildAuditReport({ ...valid, audit: undefined }), { status: 409 });
  assert.throws(() => buildAuditReport({ ...valid, input: { ...valid.input, projectName: "另一项目" } }), { status: 409 });
});

test("the workbench composes and archives a verified study snapshot independently of a manual report draft", async hooks => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cca-audit-"));
  const previousHome = process.env.CCAGENT_PLATFORM_HOME;
  process.env.CCAGENT_PLATFORM_HOME = path.join(root, "platform");
  hooks.after(async () => {
    if (previousHome === undefined) delete process.env.CCAGENT_PLATFORM_HOME;
    else process.env.CCAGENT_PLATFORM_HOME = previousHome;
    await rm(root, { recursive: true, force: true });
  });
  const account = path.join(root, "account"), workspace = path.join(root, "workspace"), task = randomUUID();
  const folder = energyWorkspaceFolder(account, workspace, task);
  const file = path.join(folder, "scenario", "latest.json");
  await mkdir(path.dirname(file), { recursive: true });
  const run = await study();
  await writeFile(file, JSON.stringify(run), { flag: "wx" });
  const context = { signal: new AbortController().signal, assertCurrent: async () => {} };
  const bench = new EnergyWorkbench(account, workspace, path.resolve("web"), task);
  const other = new EnergyWorkbench(account, workspace, path.resolve("web"), randomUUID());
  await bench.composeReport({ operation: "set_fields", fields: [
    { id: "projectName", value: "旧项目临时草稿" }, { id: "waterM3", value: "987654" },
  ] }, context);
  const manual = path.join(folder, "report-composition", "draft.json");
  const before = await readFile(manual, "utf8");
  await assert.rejects(other.composeStudyReport(run.fingerprint, context), { status: 409 });
  await assert.rejects(bench.composeStudyReport("0".repeat(64), context), { code: "ENERGY_STUDY_STALE" });
  assert.equal((await bench.libraryList()).items.length, 0);
  const result = await bench.composeStudyReport(run.fingerprint, context);
  assert.equal(result.fingerprint, run.fingerprint);
  assert.equal(result.tool, "EnergyReportCompose");
  const expected = buildAuditReport(run);
  assert.equal(result.missingFields, expected.pending.length);
  const record = JSON.parse(await readFile(path.join(folder, "report-composition", "audit.json"), "utf8"));
  assert.equal(record.fingerprint, run.fingerprint);
  assert.equal(record.digest, run.digest);
  assert.equal(record.reportId, result.id);
  assert.equal(record.candidateId, expected.candidateId);
  assert.deepEqual(record.values, expected.fields);
  assert.equal(await readFile(manual, "utf8"), before);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), JSON.parse(JSON.stringify(run)));
  const output = await bench.exportComposedReport(result.id, context.signal);
  const doc = wordText(output.bytes);
  assert.ok(doc.includes(run.input.projectName));
  assert.ok(doc.includes(expected.candidateId));
  assert.match(doc, /比选/u);
  assert.match(doc, /现金流/u);
  for (const goal of run.objectives) assert.ok(doc.includes(goal.label), goal.label);
  for (const id of ["p97", "p259", "p264", "p275"]) {
    assert.ok(doc.includes(String(expected.state.edits[id])), id);
  }
  assert.doesNotMatch(doc, /旧项目临时草稿|987654|辉县|NaN|Infinity|undefined|【项目名称】/u);
  const { items } = await bench.libraryList();
  assert.equal(items.length, 1);
  assert.equal(items[0].id, result.projectDocumentId);
  assert.ok(items[0].name.includes(run.input.projectName));
  await assert.rejects(other.exportComposedReport(result.id, context.signal), { code: "ENERGY_REPORT_NOT_FOUND" });
  await writeFile(file, JSON.stringify({ ...run, digest: "0".repeat(64) }));
  await assert.rejects(bench.composeStudyReport(run.fingerprint, context), { code: "ENERGY_STUDY_INTEGRITY" });
  assert.equal((await bench.libraryList()).items.length, 1);
});
