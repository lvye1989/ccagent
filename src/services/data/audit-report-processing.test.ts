import assert from "node:assert/strict";
import { access, link, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { EnergyWorkbench } from "../../energy/workbench.js";
import { AuditProcessingError, AuditReportProcessing } from "./audit-report-processing.js";
import type { AuditReportField } from "./audit-report-fields.js";

test("persists imported evidence and review decisions in the submitting account and workspace", async () => {
  const base = await mkdtemp(path.join(await realpath(os.tmpdir()), "ccagent-audit-processing-"));
  const home = path.join(base, "home"), workspace = path.join(base, "project"), other = path.join(base, "other");
  await Promise.all([mkdir(workspace), mkdir(other)]);
  const scope = { accountId: "account-a", workspace };
  const source = Buffer.from("# 项目概况\n总建筑面积 1,200 m²\n办公人数 100 人\n现场人员 120 人\n年度购电量 60000 kWh\n");
  const evidence = { chunkId: "overview-1", section: "项目概况", quote: "总建筑面积 1,200 m²", startLine: 2, endLine: 2 };
  const baseField: AuditReportField = {
    id: "area", fieldId: "buildingArea", label: "总建筑面积", value: "1200", unit: "m²", confidence: 0.98,
    evidence, reportedValue: "1,200", reportedUnit: "m²", reasons: [], reviewable: true,
  };
  const electric: AuditReportField = { ...baseField, id: "electricity", fieldId: "electricityKwh", label: "年度购电量",
    value: "60000", unit: "kWh", reportedValue: "60000", reportedUnit: "kWh",
    evidence: { ...evidence, quote: "年度购电量 60000 kWh", startLine: 5, endLine: 5 } };
  const first: AuditReportField = { ...baseField, id: "staff-1", fieldId: "occupants", label: "用能人数", value: "100", unit: "人", reportedValue: "100", reportedUnit: "人",
    evidence: { ...evidence, quote: "办公人数 100 人", startLine: 3, endLine: 3 }, reasons: ["存在冲突"] };
  const second: AuditReportField = { ...first, id: "staff-2", value: "120", reportedValue: "120", evidence: { ...evidence, quote: "现场人员 120 人", startLine: 4, endLine: 4 } };
  const unsupported: AuditReportField = { ...first, id: "water", fieldId: "waterM3", value: "10", reportedValue: "10", label: "基准年用水量", unit: "m³", reportedUnit: "m³", evidence: null, reviewable: false };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let modelCalls = 0, checks = 0;
  const service = new AuditReportProcessing({ home,
    parse: async ({ bytes, includeArchive }) => {
      assert.deepEqual(bytes, source);
      assert.equal(includeArchive, true);
      await gate;
      return { parser: "markdown", sections: [{ id: "overview-1", topic: "overview", heading: "项目概况", text: source.toString("utf8"), startLine: 1, endLine: 5 }], warnings: [],
        archive: { sections: [{ locator: "表 1 · 第 4 页", page: 4, text: source.toString("utf8").trim() }], warnings: [] } };
    },
    extract: async (sections, ask) => {
      await ask("抽取字段", { text: sections[0]?.text });
      return { accepted: [baseField, electric], review: [first, second, unsupported], notices: [] };
    },
  });
  try {
    const report = { name: "审计报告.md", data: source.toString("base64") };
    const run = await service.start(scope, report, () => async (_, payload) => {
      modelCalls++;
      assert.match(JSON.stringify(payload), /总建筑面积/u);
      return {};
    }, async () => { checks++; });
    assert.equal(run.status, "queued");
    const otherWorker = new AuditReportProcessing({ home });
    for (const worker of [service, otherWorker]) {
      await assert.rejects(worker.remove(scope, run.id), { status: 409, code: "audit_processing_busy" });
    }
    await assert.rejects(otherWorker.remove(scope, "../" + run.id), { status: 400 });
    await assert.rejects(otherWorker.remove({ ...scope, accountId: "other" }, run.id), { status: 404 });
    await assert.rejects(otherWorker.remove({ ...scope, workspace: other }, run.id), { status: 404 });
    await assert.rejects(service.start(scope, report, () => async () => ({}), async () => {}), /已.*报告正在处理/u);
    await assert.rejects(service.get({ ...scope, accountId: "account-b" }, run.id), { status: 404 });
    await assert.rejects(service.source({ ...scope, workspace: other }, run.id), { status: 404 });
    const pending = await service.get(scope, run.id);
    assert.equal(pending.sourceFingerprint, createHash("sha256").update(source).digest("hex"));
    await assert.rejects(service.withCompletedRun(scope, run.id, pending.revision, async () => assert.fail("pending transfer")), { status: 409 });
    await assert.rejects(service.archiveSource(scope, run.id, pending.revision), { status: 409, code: "audit_processing_busy" });
    assert.deepEqual((await service.source(scope, run.id)).bytes, source);
    release();

    let result = await service.get(scope, run.id);
    for (let i = 0; i < 100 && ["queued", "parsing", "extracting"].includes(result.status); i++) {
      await delay(20);
      result = await service.get(scope, run.id);
    }
    assert.equal(result.status, "completed", result.error);
    assert.equal(modelCalls, 1);
    assert.equal(checks, 2);
    assert.deepEqual(result.fields.map(row => [row.fieldId, row.status]),
      [["buildingArea", "accepted"], ["electricityKwh", "accepted"], ["occupants", "review"], ["waterM3", "review"]]);
    const emptySamples = await otherWorker.extractionSamples(scope, run.id);
    assert.equal(emptySamples.revision, result.revision);
    assert.equal(emptySamples.diagnostics.accepted.firstPassRate, null);
    assert.equal(emptySamples.diagnostics.review.firstPassRate, null);
    await assert.rejects(service.review(scope, run.id, { revision: result.revision, fieldId: "waterM3", decision: "approve" }), /原文证据/u);
    await assert.rejects(service.review(scope, run.id, { revision: result.revision, fieldId: "occupants", decision: "approve" }), /候选值/u);
    const revisions = await Promise.allSettled(["staff-1", "staff-2"].map(candidateId => service.review(scope, run.id, {
      revision: result.revision, fieldId: "occupants", decision: "approve", candidateId,
    })));
    assert.equal(revisions.filter(item => item.status === "fulfilled").length, 1);
    const stale = revisions.find(item => item.status === "rejected");
    assert.ok(stale?.reason instanceof AuditProcessingError && stale.reason.status === 409);

    const reopened = new AuditReportProcessing({ home, parse: async () => assert.fail("cached reports should not be parsed for archive") });
    const persistent = await reopened.get(scope, run.id);
    await assert.rejects(reopened.withCompletedRun(scope, run.id, result.revision, async () => assert.fail("stale transfer")), { status: 409 });
    assert.deepEqual(await reopened.withCompletedRun(scope, run.id, persistent.revision,
      async latest => latest.fields.filter(row => row.status === "accepted").map(row => row.fieldId)), ["buildingArea", "electricityKwh", "occupants"]);
    const approved = persistent.fields.find(row => row.fieldId === "occupants");
    const archive = await reopened.archiveSource(scope, run.id, persistent.revision);
    assert.deepEqual(archive.bytes, source);
    assert.equal((await archive.content(new AbortController().signal)).sections[0]?.locator, "表 1 · 第 4 页");
    assert.equal(approved?.status, "accepted");
    assert.equal(approved?.candidates?.length, 2);
    assert.ok(approved?.evidence?.quote.includes(approved.value));
    await reopened.review(scope, run.id, { revision: persistent.revision, fieldId: "waterM3", decision: "reject" });
    const { samples } = await otherWorker.extractionSamples(scope, run.id);
    const sample = samples.find(item => item.fieldId === "occupants");
    assert.equal(sample?.reviewerId, scope.accountId);
    assert.equal(sample?.inputRevision, result.revision);
    assert.equal(sample?.proposed.value, "100");
    assert.equal(sample?.verified?.value, approved.value);
    assert.deepEqual(sample?.alternatives.map(item => item.value), ["100", "120"]);
    assert.equal(samples.find(item => item.fieldId === "waterM3")?.verified, undefined);
    await assert.rejects(otherWorker.extractionSamples({ ...scope, accountId: "another" }, run.id), { status: 404 });
    const latest = await reopened.get(scope, run.id);
    await reopened.review(scope, run.id, { revision: latest.revision, fieldId: "buildingArea", decision: "approve", verifyAccepted: true });
    const beforeRejection = await reopened.get(scope, run.id);
    await reopened.review(scope, run.id, { revision: beforeRejection.revision, fieldId: "electricityKwh", decision: "reject", verifyAccepted: true });
    const diagnostics = (await reopened.extractionSamples(scope, run.id)).diagnostics;
    assert.deepEqual(diagnostics.accepted, { examined: 2, verified: 1, matched: 1, corrected: 0, rejected: 1, agreement: 1, firstPassRate: 0.5 });
    const originalPassed = Number(approved.value === "100");
    assert.deepEqual(diagnostics.review, { examined: 2, verified: 1, matched: originalPassed, corrected: 1 - originalPassed,
      rejected: 1, agreement: originalPassed, firstPassRate: originalPassed / 2 });
    const [summary] = await reopened.list(scope);
    assert.deepEqual([summary?.acceptedCount, summary?.reviewCount, summary?.rejectedCount], [2, 0, 2]);
    let deletion!: ReturnType<typeof service.remove>;
    const sent = await reopened.withCompletedRun(scope, run.id, summary.revision, async current => {
      deletion = service.remove(scope, run.id);
      await delay(35);
      assert.deepEqual((await reopened.source(scope, run.id)).bytes, source);
      return current.fields.filter(field => field.status === "accepted");
    });
    assert.deepEqual(await deletion, { deleted: true, id: run.id });
    assert.equal(sent.length, 2);
    assert.deepEqual(await reopened.list(scope), []);
    const dataRoot = path.join(home, "data-processing");
    const directory = path.join(dataRoot, (await readdir(dataRoot))[0]!);
    await assert.rejects(access(path.join(directory, `${run.id}.parsed`)), { code: "ENOENT" });
    await assert.rejects(reopened.remove(scope, run.id), { status: 404 });
    await assert.rejects(reopened.get(scope, run.id), { status: 404 });
    await assert.rejects(reopened.source(scope, run.id), { status: 404 });
    await assert.rejects(reopened.retry(scope, run.id, () => async () => ({}), async () => {}), { status: 404 });
  } finally {
    release();
    service.dispose();
    await rm(base, { recursive: true, force: true });
  }
});

test("deletion handles interrupted runs and recovers only staged removals without following linked files", async () => {
  const home = await mkdtemp(path.join(await realpath(os.tmpdir()), "ccagent-audit-delete-"));
  const scope = { accountId: "test", workspace: home };
  const service = new AuditReportProcessing({ home });
  try {
    await service.list(scope);
    const root = path.join(home, "data-processing"), directory = path.join(root, (await readdir(root))[0]!);
    async function fixture(status: string) {
      const id = randomUUID(), file = path.join(directory, id + ".json"), source = path.join(directory, id + ".source");
      await writeFile(file, JSON.stringify({ id, name: "audit.md", createdAt: new Date().toISOString(), status, fields: [], notices: [] }));
      await writeFile(source, "original");
      return { id, file, source };
    }
    const interrupted = await fixture("extracting");
    assert.equal((await service.get(scope, interrupted.id)).status, "failed");
    await service.remove(scope, interrupted.id);
    await assert.rejects(access(interrupted.file), { code: "ENOENT" });
    await assert.rejects(access(interrupted.source), { code: "ENOENT" });

    const failed = await fixture("failed"), keep = await fixture("completed"), staged = await fixture("failed");
    await rename(staged.file, staged.file + ".deleting");
    await rename(failed.file, failed.file + ".deleting");
    await unlink(failed.source);
    assert.deepEqual((await service.list(scope)).map(row => row.id), [keep.id]);
    for (const file of [staged.source, staged.file + ".deleting", failed.file + ".deleting"]) {
      await assert.rejects(access(file), { code: "ENOENT" });
    }
    const extra = path.join(home, "copy");
    await link(keep.source, extra);
    await assert.rejects(service.remove(scope, keep.id), { status: 500 });
    assert.equal((await service.get(scope, keep.id)).id, keep.id);
    assert.equal(await readFile(extra, "utf8"), "original");
    await unlink(extra);
    await unlink(keep.source);
    await service.remove(scope, keep.id);
    assert.deepEqual(await service.list(scope), []);
  } finally {
    service.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test("verified bills survive missing model fields and require a matching survey baseline", async hooks => {
  const home = await mkdtemp(path.join(await realpath(os.tmpdir()), "ccagent-audit-bills-"));
  const scope = { workspace: home, accountId: "test" };
  const authorize = async () => {};
  const evidence = { chunkId: "bill-4-10", page: 4, section: "逐月用水发票", table: "表5-7",
    quote: "2025年1月 110 605 5.50", startLine: 10, endLine: 10 };
  const january: AuditReportField = { id: "pdf-month-1", fieldId: "waterMonth1", label: "1月用水量", value: "110", unit: "m³",
    reportedValue: "110", reportedUnit: "m³", confidence: 1, periodYear: 2025, evidence, reasons: [], reviewable: true };
  const february: AuditReportField = { ...january, id: "pdf-month-2", fieldId: "waterMonth2", value: "120",
    evidence: { ...evidence, quote: "2025年2月 120 660 5.50" } };
  const baseline: AuditReportField = { ...january, id: "year", fieldId: "baselineYear", label: "基准年", value: "2025",
    unit: "年", reportedValue: "2025", reportedUnit: "年", periodYear: undefined, reasons: ["请确认基准年"],
    evidence: { ...evidence, quote: "表5-11 2025年能源资源实物消费平衡表" } };
  let modelUnavailable = false;
  const service = new AuditReportProcessing({ home,
    parse: async () => ({ parser: "mineru", warnings: [], verifiedBillFields: [baseline, january, february],
      sections: [{ id: "bills", heading: "账单", topic: "water", text: evidence.quote, startLine: 1, endLine: 1 }] }),
    extract: async () => {
      if (modelUnavailable) throw new Error("model unavailable");
      return { accepted: [{ ...february, id: "model-conflict", value: "140" }],
        review: [{ ...january, id: "model-duplicate", reasons: ["表头缺失"], periodYear: undefined }], notices: [] };
    },
  });
  hooks.after(async () => { service.dispose(); await rm(home, { recursive: true, force: true }); });
  async function complete(id: string) {
    for (let i = 0; i < 100; i++) {
      const run = await service.get(scope, id);
      if (run.status === "completed") return run;
      assert.notEqual(run.status, "failed", run.error);
      await delay(20);
    }
    assert.fail("bill extraction did not finish");
  }
  const started = await service.start(scope, { name: "账单.pdf", data: Buffer.from("%PDF-1.7").toString("base64") },
    () => async () => ({}), authorize);
  const extracted = await complete(started.id);
  assert.deepEqual(extracted.fields.map(field => [field.fieldId, field.status]), [
    ["waterMonth1", "accepted"], ["baselineYear", "review"], ["waterMonth2", "review"],
  ]);
  assert.equal(extracted.fields.find(field => field.fieldId === "waterMonth1")?.id, january.id);
  assert.deepEqual(extracted.fields.find(field => field.fieldId === "waterMonth2")?.candidates?.map(field => field.value), ["120", "140"]);

  const context = { signal: new AbortController().signal, assertCurrent: authorize };
  const workbench = new EnergyWorkbench(path.join(home, "account"), home, path.resolve(import.meta.dirname, "../../../web"));
  const transfer = (run: typeof extracted) => service.withCompletedRun(scope, run.id, run.revision, source => workbench.fillSurveyFromAudit(source, context));
  assert.equal((await transfer(extracted)).skippedConflict, 1, "A pending baseline cannot be assumed during transfer");
  const confirmed = await service.review(scope, extracted.id, { revision: extracted.revision, fieldId: "baselineYear", decision: "approve" });
  assert.equal((await transfer(confirmed)).applied, 2);
  const survey = await workbench.view();
  assert.equal(survey.state.values.waterMonth1, "110");
  assert.equal(survey.state.values.waterMonth2, undefined);
  assert.match(survey.surveySources.waterMonth1 ?? "", /第 4 页.*表5-7/u);

  const other = new EnergyWorkbench(path.join(home, "other"), home, path.resolve(import.meta.dirname, "../../../web"));
  await other.mutate("survey-save", { revision: 0, values: { baselineYear: "2024" } }, context);
  assert.equal((await other.fillSurveyFromAudit(confirmed, context)).skippedConflict, 2);
  assert.equal((await other.view()).state.values.waterMonth1, undefined);

  modelUnavailable = true;
  const retried = await complete((await service.retry(scope, extracted.id, () => async () => ({}), authorize)).id);
  assert.deepEqual(retried.fields.filter(field => field.status === "accepted").map(field => field.fieldId), ["waterMonth1", "waterMonth2"]);
  assert.match(retried.notices.join(" "), /已保留可独立核验的月度账单/u);
});

test("reviewed audit measurements retain source scope in later survey conflict decisions", async hooks => {
  const home = await mkdtemp(path.join(await realpath(os.tmpdir()), "ccagent-audit-survey-scope-"));
  const scope = { workspace: home, accountId: "test" };
  const service = new AuditReportProcessing({ home });
  hooks.after(async () => { service.dispose(); await rm(home, { recursive: true, force: true }); });
  const context = { signal: new AbortController().signal, assertCurrent: async () => {} };
  const quote = "2025年基准年用水量：1000 m³";
  const boundary = "示例星桥校区总水表";
  const document = (additionalMetadata: string, period: string) => [
    "# 项目概况", "本项目选用2025年作为基准年。", "", "# 用水现状", `计量边界：${boundary}`,
    `统计期：${period}`, "出具日期：2026年1月5日", ...(additionalMetadata ? [additionalMetadata] : []), quote,
  ].join("\n");
  async function audit(text: string) {
    const started = await service.start(scope, { name: "星桥校区能源审计报告.md", data: Buffer.from(text).toString("base64") },
      () => async (_prompt, input) => {
        const { sections, fields } = input as { sections: { id: string; text: string }[]; fields: { id: string }[] };
        return { facts: fields.some(field => field.id === "waterM3") ? sections.filter(section => section.text.includes(quote)).map(section => ({
          fieldId: "waterM3", chunkId: section.id, value: "1000", unit: "m³", quote, confidence: 0.99,
        })) : [] };
      }, context.assertCurrent);
    for (let i = 0; i < 100; i++) {
      const run = await service.get(scope, started.id);
      assert.notEqual(run.status, "failed", run.error);
      if (run.status === "completed") {
        assert.equal(run.fields.find(field => field.fieldId === "waterM3")?.status, "accepted");
        return service.review(scope, run.id, { revision: run.revision, fieldId: "waterM3", decision: "approve", verifyAccepted: true });
      }
      await delay(20);
    }
    assert.fail("audit extraction did not finish");
  }
  const normalPeriod = "2025年1月1日至2025年12月31日";
  const reviewed = await audit(document("", normalPeriod));
  assert.deepEqual(reviewed.fields.find(field => field.fieldId === "waterM3")?.evidence?.measurementContext, {
    scope: boundary, periodStart: "2025-01-01", periodEnd: "2025-12-31", recordedOn: "2026-01-05", startLine: 4, endLine: 8,
  });

  const workbench = (id: string) => new EnergyWorkbench(path.join(home, id), home, path.resolve(import.meta.dirname, "../../../web"));
  const transfer = (bench: EnergyWorkbench, run: typeof reviewed) =>
    service.withCompletedRun(scope, run.id, run.revision, source => bench.fillSurveyFromAudit(source, context));
  async function upload(bench: EnergyWorkbench, kind: "现场调研表" | "能源账单", value: number) {
    const source = [`资料类型：${kind}`, `计量边界：${boundary}`, "统计期开始日期：2025-01-01", "统计期结束日期：2025-12-31",
      "记录日期：2026-02-01", `基准年用水量：${value} m³`].join("\n");
    return bench.mutate("import", { revision: (await bench.view()).state.revision,
      files: [{ name: `${kind}.md`, mimeType: "text/markdown", data: Buffer.from(source).toString("base64") }] }, context);
  }
  const bench = workbench("approved");
  assert.equal((await transfer(bench, reviewed)).applied, 2);
  const surveyed = await upload(bench, "现场调研表", 1100);
  assert.equal(surveyed.state.values.waterM3, "1000");
  assert.equal(surveyed.state.conflicts.at(-1)?.adjudication?.rule, "higher_source_priority");
  assert.deepEqual(surveyed.state.conflicts.at(-1)?.options.map(option => option.evidence?.sourceClassification?.kind), ["audit", "survey"]);
  assert.match(surveyed.state.conflicts.at(-1)?.options[0]?.evidence?.sourceClassification?.reference ?? "", /计量口径第 4–8 行/u);
  const metered = await upload(bench, "能源账单", 1200);
  assert.equal(metered.state.values.waterM3, "1200");
  assert.equal(metered.state.conflicts.at(-1)?.adjudication?.rule, "higher_source_priority");
  assert.equal(metered.state.conflicts.at(-1)?.firstDisposition?.kind, "automatic");
  assert.deepEqual(metered.state.conflicts.at(-1)?.options.map(option => option.evidence?.sourceClassification?.kind), ["audit", "meter"]);
  const retried = await transfer(bench, reviewed);
  assert.equal(retried.skippedExisting, 1);
  assert.equal(retried.revision, metered.state.revision);
  assert.equal((await bench.view()).state.values.waterM3, "1200");

  for (const [id, text] of [
    ["ambiguous", document("核算边界：另一栋楼分表", normalPeriod)],
    ["partial", document("", "2025年2月1日至2025年12月31日")],
  ]) {
    const unsafe = workbench(id!);
    assert.equal((await transfer(unsafe, await audit(text!))).applied, 2);
    const unresolved = await upload(unsafe, "能源账单", 1200);
    assert.equal(unresolved.state.values.waterM3, "1000");
    assert.equal(unresolved.state.conflicts.at(-1)?.reviewReason, "missing_verified_evidence");
    assert.equal(unresolved.state.conflicts.at(-1)?.firstDisposition?.kind, "manual_queue");
  }
});
