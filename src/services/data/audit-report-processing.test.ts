import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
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
    parse: async ({ bytes }) => {
      assert.deepEqual(bytes, source);
      await gate;
      return { parser: "markdown", sections: [{ id: "overview-1", topic: "overview", heading: "项目概况", text: source.toString("utf8"), startLine: 1, endLine: 4 }], warnings: [] };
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
    await assert.rejects(service.start(scope, report, () => async () => ({}), async () => {}), /已.*报告正在处理/u);
    await assert.rejects(service.get({ ...scope, accountId: "account-b" }, run.id), { status: 404 });
    await assert.rejects(service.source({ ...scope, workspace: other }, run.id), { status: 404 });
    const pending = await service.get(scope, run.id);
    await assert.rejects(service.withCompletedRun(scope, run.id, pending.revision, async () => assert.fail("pending transfer")), { status: 409 });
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

    const reopened = new AuditReportProcessing({ home });
    const persistent = await reopened.get(scope, run.id);
    await assert.rejects(reopened.withCompletedRun(scope, run.id, result.revision, async () => assert.fail("stale transfer")), { status: 409 });
    assert.deepEqual(await reopened.withCompletedRun(scope, run.id, persistent.revision,
      async latest => latest.fields.filter(row => row.status === "accepted").map(row => row.fieldId)), ["buildingArea", "occupants"]);
    const approved = persistent.fields.find(row => row.fieldId === "occupants");
    assert.equal(approved?.status, "accepted");
    assert.equal(approved?.candidates?.length, 2);
    assert.ok(approved?.evidence?.quote.includes(approved.value));
    await reopened.review(scope, run.id, { revision: persistent.revision, fieldId: "waterM3", decision: "reject" });
    const [summary] = await reopened.list(scope);
    assert.deepEqual([summary?.acceptedCount, summary?.reviewCount, summary?.rejectedCount], [2, 0, 1]);
  } finally {
    release();
    service.dispose();
    await rm(base, { recursive: true, force: true });
  }
});
