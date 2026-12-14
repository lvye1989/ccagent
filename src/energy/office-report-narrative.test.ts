import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { buildOfficeReportAnchorPack, selectOfficeReportAnchors } from "./office-report-anchors.js";
import { generateOfficeReport } from "./office-report.js";
import type { EnergyCalculations, EnergyState } from "./types.js";

const signal = new AbortController().signal;
const input = (values: EnergyState["values"] = {}, edits: EnergyState["edits"] = {}): EnergyState => ({
  revision: 0, values, edits, sources: [], exhibits: [], conflicts: [], messages: [], savedAt: null,
});
const calculations = (savedWater: number): EnergyCalculations => ({
  rainSavedWater: { label: "年估算节水量", unit: "m³", expression: "年用水量 × 设计节水率", value: savedWater, missing: [] },
});
type Prompt = {
  anchorFingerprint: string;
  paragraphs: { id: string; text: string }[];
  documents: { id: string; text: string; marker: string }[];
};

test("packs field provenance, firm facts, derived conflicts and finance metrics for reuse", () => {
  const values = { waterM3: "1400", waterTargetPct: "3", projectName: "北楼" };
  const dependencies = new Map([["rainSavedWater", new Set(["waterM3", "waterTargetPct"])]]);
  const pack = buildOfficeReportAnchorPack({ values, dependencies, calculations: calculations(42),
    linkedValues: { electricityCarbonFactor: "0.5" }, provenance: { waterM3: "原始账单" }, conflicts: [
      { id: "c", field: "waterTargetPct", label: "设计节水率", options: [{ value: "3", source: "初稿" }, { value: "2", source: "复核" }] },
    ], metrics: [{ id: "finance.npv", label: "净现值", value: 0, unit: "元", source: "投资测算" }],
  });
  assert.equal(pack.facts.waterM3?.source, "原始账单");
  assert.equal(pack.facts.rainSavedWater?.value, null);
  assert.equal(pack.facts.rainSavedWater?.status, "conflict");
  assert.equal(pack.facts.electricityCarbonFactor?.status, "estimated");
  assert.equal(pack.facts["finance.npv"]?.value, 0);
  const before = selectOfficeReportAnchors(pack, { fields: ["projectName"] });
  const modified = buildOfficeReportAnchorPack({ values: { ...values, waterTargetPct: "2" } });
  assert.notEqual(modified.fingerprint, pack.fingerprint);
  assert.equal(selectOfficeReportAnchors(modified, { fields: ["projectName"] }).fingerprint, before.fingerprint);
});

test("generates independent anchored paragraphs concurrently and reuses unaffected prose when a single input changes", async () => {
  const values = { projectName: "北楼", waterM3: "1400", waterTargetPct: "3" };
  const dependencies = new Map([["rainSavedWater", new Set(["waterM3", "waterTargetPct"])]]);
  const firstInput = input(values, { p275: "经项目负责人核定的施工安排。" });
  const callOrder: string[] = [];
  let pending = 0;
  let overlap = 0;
  let firstFingerprint: string | undefined;
  const first = await generateOfficeReport({ request: "一键生成整稿", state: firstInput, calculations: calculations(42), dependencies, signal, maxParallel: 4,
    ask: async (_, context) => {
      const { anchorFingerprint, paragraphs } = context as Prompt;
      assert.equal(paragraphs.length, 1);
      const [paragraph] = paragraphs;
      firstFingerprint ??= anchorFingerprint;
      assert.equal(anchorFingerprint, firstFingerprint);
      callOrder.push(paragraph!.id);
      overlap = Math.max(overlap, ++pending);
      await setImmediate();
      pending--;
      return { paragraphs: [{ ...paragraph, text: "按经核对的口径编制。" + paragraph!.text }] };
    },
  });
  assert.equal(overlap, 4);
  assert.deepEqual(first.checks, []);
  assert(callOrder.includes("p169") && callOrder.includes("p170"));
  assert(!callOrder.includes("p275"));
  const secondInput = { ...firstInput, values: { ...values, waterTargetPct: "2" }, edits: { ...firstInput.edits, ...first.edits } };
  const changed: string[] = [];
  const second = await generateOfficeReport({ request: "一键生成整稿", state: secondInput, calculations: calculations(28), dependencies,
    previousSignatures: first.signatures, regenerate: new Set(Object.keys(first.edits)), signal,
    ask: async (_, context) => {
      const [paragraph] = (context as Prompt).paragraphs;
      changed.push(paragraph!.id);
      return { paragraphs: [{ ...paragraph, text: "已复核本轮节水参数。" + paragraph!.text }] };
    },
  });
  assert.deepEqual(changed, ["p217"]);
  assert.deepEqual(second.reset, ["p217"]);
  assert.deepEqual(Object.keys(second.edits), ["p217"]);
  assert.equal(second.signatures.p170, first.signatures.p170);
  assert.notEqual(second.signatures.p217, first.signatures.p217);
});

test("blocks copied numbers and changed units, then retains the cited project observation from the same pack", async () => {
  const state = { ...input({ projectName: "北楼", lightingIssue: "走廊照度未达既定目标" }),
    sources: [{ id: "survey", name: "北楼照明巡检", kind: "document" as const, status: "processed" as const }],
  };
  const quote = "东翼走廊保留了18盏荧光灯，照明巡检记录已归档。";
  const pack = buildOfficeReportAnchorPack({ values: state.values, sources: state.sources, survey: {
    survey: { facts: [], notes: [quote] },
  } });
  let attempts = 0;
  const result = await generateOfficeReport({ request: "一键生成整稿", state, anchorPack: pack, signal,
    ask: async (system, context) => {
      const { paragraphs: [paragraph], documents } = context as Prompt;
      if (paragraph?.id === "p217") {
        const text = system.includes("上次返回未通过校验") ? paragraph.text : paragraph.text.replace("{{field:rainSavedWater}}m³", "{{field:rainSavedWater}}万m³");
        return { paragraphs: [{ ...paragraph, text }] };
      }
      if (paragraph?.id !== "p141") return {};
      const evidence = documents.find(source => source.text === quote);
      assert(evidence);
      const text = ++attempts === 1 ? "西翼新装18盏，照度提高百分之五，耗时缩短三成并提前半小时关闭。"
        : "具体问题见现场巡检。" + "{{evidence:" + evidence.id + "}}";
      return { paragraphs: [{ id: paragraph.id, append: text }] };
    },
  });
  assert.equal(attempts, 2);
  assert.equal(result.anchorFingerprint, pack.fingerprint);
  assert.deepEqual(result.checks.filter(check => check.paragraphId === "p141"), [
    { paragraphId: "p141", attempt: 1, code: "grounding", details: ["18", "百分之五", "三成", "半小时"] },
  ]);
  assert.equal(result.checks.find(check => check.paragraphId === "p217")?.code, "structure");
  assert.match(result.checks.find(check => check.paragraphId === "p217")!.details[0]!, /rainSavedWater.*m3.*万m3/u);
  assert.match(JSON.stringify(result.edits.p141), /东翼走廊保留了18盏荧光灯.*〔资料\d+〕/u);
  assert.doesNotMatch(JSON.stringify(result.edits), /西翼新装|万m³/u);
  assert(result.evidence.some(chapter => chapter.sources.some(source => source.quote === quote && source.name === "北楼照明巡检")));
});

test("rolls back persistently malformed paragraphs individually and keeps verified siblings", async () => {
  const result = await generateOfficeReport({ request: "一键生成整稿", state: input(), signal,
    ask: async (_, payload) => {
      const [paragraph] = (payload as Prompt).paragraphs;
      assert(paragraph);
      switch (paragraph.id) {
        case "p117":
          return { paragraphs: [{ id: "p155", append: "试图编辑其他段落。" }] };
        case "p217":
          return { paragraphs: [{ id: paragraph.id, text: paragraph.text.replace("{{field:rainSavedWater}}", "待核") }] };
        case "p275":
          return { paragraphs: [{ id: paragraph.id, append: "先按功能区编制作业交接清单。" }] };
        default:
          return { paragraphs: [] };
      }
    },
  });
  assert.deepEqual(Object.keys(result.edits), ["p275"]);
  assert.match(String(result.edits.p275), /先按功能区编制作业交接清单。$/u);
  assert.deepEqual(result.checks.map(({ paragraphId, attempt, code }) => [paragraphId, attempt, code]), [
    ["p117", 1, "structure"], ["p117", 2, "structure"], ["p217", 1, "structure"], ["p217", 2, "structure"],
  ]);
  assert.match(result.reply, /p117.*已保留模板正文/u);
  assert.match(result.reply, /p217.*已保留模板正文/u);
});
