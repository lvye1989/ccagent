import assert from "node:assert/strict";
import { access, link, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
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
  const source = Buffer.from("# 项目概况\n总建筑面积 1,200 m²\n办公人数 100 人\n现场人员 120 人\n");
  const evidence = { chunkId: "overview-1", section: "项目概况", quote: "总建筑面积 1,200 m²", startLine: 2, endLine: 2 };
  const baseField: AuditReportField = {
    id: "area", fieldId: "buildingArea", label: "总建筑面积", value: "1200", unit: "m²", confidence: 0.98,
    evidence, reportedValue: "1,200", reportedUnit: "m²", reasons: [], reviewable: true,
  };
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
      return { parser: "markdown", sections: [{ id: "overview-1", topic: "overview", heading: "项目概况", text: source.toString("utf8"), startLine: 1, endLine: 4 }], warnings: [],
        archive: { sections: [{ locator: "表 1 · 第 4 页", page: 4, text: source.toString("utf8").trim() }], warnings: [] } };
    },
    extract: async (sections, ask) => {
      await ask("抽取字段", { text: sections[0]?.text });
      return { accepted: [baseField], review: [first, second, unsupported], notices: [] };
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
    assert.deepEqual(result.fields.map(row => [row.fieldId, row.status]), [["buildingArea", "accepted"], ["occupants", "review"], ["waterM3", "review"]]);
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
      async latest => latest.fields.filter(row => row.status === "accepted").map(row => row.fieldId)), ["buildingArea", "occupants"]);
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
    const diagnostics = (await reopened.extractionSamples(scope, run.id)).diagnostics;
    assert.deepEqual(diagnostics.accepted, { examined: 1, verified: 1, matched: 1, rejected: 0, agreement: 1 });
    assert.equal(diagnostics.review.examined, 2);
    const [summary] = await reopened.list(scope);
    assert.deepEqual([summary?.acceptedCount, summary?.reviewCount, summary?.rejectedCount], [2, 0, 1]);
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
