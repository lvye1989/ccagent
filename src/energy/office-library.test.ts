import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { OfficeLibrary, officeLibraryId } from "./office-library.js";
import type { ReportedUtilityReference } from "./office-survey-audit-utility-references.js";

async function project(run: (library: OfficeLibrary, folder: string) => Promise<void>) {
  const parent = await realpath(os.tmpdir());
  const folder = await mkdtemp(path.join(parent, "ccagent-project-library-"));
  try { await run(new OfficeLibrary(folder), folder); }
  finally {
    const target = await realpath(folder);
    assert.equal(path.dirname(target).toLowerCase(), parent.toLowerCase());
    assert(path.basename(target).startsWith("ccagent-project-library-"));
    await rm(target, { recursive: true, force: true });
  }
}

test("archives original and Markdown by stable ID and indexes Chinese terms and evidence locations", async () => {
  await project(async (library, folder) => {
    assert.deepEqual(await library.list(), []);
    const bytes = Buffer.from([37, 80, 68, 70, 255, 0, 19]);
    const upload = {
      name: "办公楼现场记录.pdf", mimeType: "application/pdf", bytes,
      sections: [
        { locator: "第 2 页", page: 2, text: "办公楼年度用电量78000kWh，分项计量记录完整。" },
        { locator: "第 4 页 · 表 3-2", page: 4, text: "经台账核验，有效雨水回用量为240立方米。", fieldIds: ["rainEffectiveReuseM3"],
          markdown: "| 取数项 | 调研值 |\n| --- | --- |\n| 有效雨水回用量 | 240 m³ |" },
      ],
    };
    const archived = await library.add(upload);
    assert.equal(archived.id, officeLibraryId(bytes));
    assert.equal(archived.sectionCount, 2);
    assert.deepEqual(await library.add({ ...upload, name: "原文件重命名.pdf" }), archived);
    const restarted = new OfficeLibrary(folder);
    assert.deepEqual(await restarted.list(), [archived]);
    assert.deepEqual(await restarted.get(archived.id), archived);
    const original = await restarted.asset(archived.id, "original");
    assert.equal(original?.mimeType, "application/pdf");
    assert.deepEqual(Buffer.from(original!.bytes), bytes);
    const md = await restarted.asset(archived.id, "markdown");
    assert.equal(md?.name, "办公楼现场记录.md");
    assert.match(Buffer.from(md!.bytes).toString("utf8"), /## 第 4 页 · 表 3-2[\s\S]*\| 有效雨水回用量 \| 240 m³ \|/u);
    const [result] = await restarted.search("雨水");
    assert.equal(result?.page, 4);
    assert.equal(result?.documentId, archived.id);
    assert.equal(result?.locator, "第 4 页 · 表 3-2");
    assert.match(result?.text ?? "", /240立方米/u);
    assert.equal((await restarted.search("水"))[0]?.page, 4);
    assert.equal((await restarted.search("78000kWh"))[0]?.page, 2);
    assert.deepEqual(await restarted.fieldSources(["rainEffectiveReuseM3"]), [result]);
    assert.deepEqual(await restarted.fieldSources(["unrecordedField"]), []);
    assert.deepEqual(await restarted.search("雨水", { documentId: "1".repeat(64) }), []);
    assert.deepEqual(await restarted.search('"NEAR("'), []);

    const unrelated = new OfficeLibrary(path.join(folder, "unrelated-project"));
    assert.deepEqual(await unrelated.search("雨水"), []);
    assert.equal(await unrelated.asset(archived.id, "original"), undefined);
    assert.equal(await unrelated.delete(archived.id), false);
    assert.equal(await restarted.delete(archived.id), true);
    assert.equal(await restarted.delete(archived.id), false);
    assert.deepEqual(await restarted.search("雨水"), []);
    assert.deepEqual(await restarted.fieldSources(["rainEffectiveReuseM3"]), []);
    assert.equal(await restarted.asset(archived.id, "markdown"), undefined);
    assert.equal(await restarted.asset(archived.id, "original"), undefined);
  });
});

test("preserves whole table rows at excerpt boundaries and keeps only their exact fields in the graph index", async () => {
  await project(async library => {
    const note = "项目核查过程的长段落。".repeat(180);
    const detail = "回用记录说明。".repeat(220);
    const completeRow = `有效雨水回用量\t240\tm³\t${detail}\trainEffectiveReuseM3`;
    const archived = await library.add({
      name: "公式溯源验证.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      bytes: Buffer.from("field boundary fixture"),
      sections: [{ locator: "表 7-1", text: `${note}\n${completeRow}\n数据取数结束。` }],
      matchFields: excerpt => excerpt.split("\n").includes(completeRow) ? ["rainEffectiveReuseM3"] : [],
    });
    const matches = await library.fieldSources(["rainEffectiveReuseM3"]);
    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.locator, "表 7-1");
    assert.equal(matches[0]?.text, completeRow);
    const markdown = await library.asset(archived.id, "markdown");
    assert(Buffer.from(markdown!.bytes).toString("utf8").includes(completeRow));
  });
});

test("retains an unindexed original and upgrades the same archive after extraction succeeds", async () => {
  await project(async library => {
    const upload = { name: "扫描件.pdf", mimeType: "application/pdf", bytes: Buffer.from("image-only fixture") };
    const originalOnly = await library.add({ ...upload, sections: [], warnings: ["扫描件尚无可检索文字。"] });
    assert.equal(originalOnly.sectionCount, 0);
    assert.deepEqual(originalOnly.warnings, ["扫描件尚无可检索文字。"]);
    assert.deepEqual(await library.search("扫描件"), []);
    assert.equal(Buffer.from((await library.asset(originalOnly.id, "original"))!.bytes).toString(), "image-only fixture");
    const upgraded = await library.add({ ...upload, sections: [{ locator: "第 6 页", page: 6, text: "气候补偿节热率已有记录" }] });
    assert.equal(upgraded.name, originalOnly.name);
    assert.equal(upgraded.id, originalOnly.id);
    assert.equal(upgraded.addedAt, originalOnly.addedAt);
    assert.equal(upgraded.sectionCount, 1);
    assert.equal(upgraded.warnings, undefined);
    assert.equal((await library.search(["气候补偿", "节热率"]))[0]?.locator, "第 6 页");
  });
});

test("commits once under duplicate uploads and rolls back an incomplete archive write", async () => {
  await project(async (library, folder) => {
    const second = new OfficeLibrary(folder);
    const upload = {
      name: "调研账单.txt", mimeType: "text/plain", bytes: Buffer.from("统一的账单原件"),
      sections: [
        { locator: "记录 1", text: "年度电费已经核对" },
        { locator: "记录 2", text: "年度水费已经核对" },
      ],
    };
    await assert.rejects(library.add({ ...upload, matchFields: text => {
      if (text.includes("水费")) throw new Error("暂未获取字段");
      return ["electricityCost"];
    } }), /暂未获取字段/u);
    assert.deepEqual(await library.list(), []);
    assert.deepEqual(await library.search("电费"), []);
    assert.equal(await library.asset(officeLibraryId(upload.bytes), "original"), undefined);
    const [first, duplicate] = await Promise.all([library.add(upload), second.add(upload)]);
    assert.deepEqual(duplicate, first);
    assert.deepEqual(await second.list(), [first]);
  });
});

test("migrates existing archives and toggles report retrieval without removing search or attachments", async () => {
  await project(async (library, folder) => {
    const bytes = Buffer.from("用能调研文件");
    const archived = await library.add({ name: "用能调研.txt", mimeType: "text/plain", bytes,
      sections: [{ locator: "第 1 段", text: "基准年用水量", fieldIds: ["waterM3"] }] });
    const { DatabaseSync } = await import("node:sqlite");
    const legacy = new DatabaseSync(path.join(folder, "project-library.sqlite"));
    try { legacy.exec("ALTER TABLE archive_documents DROP COLUMN enabled; PRAGMA user_version=1;"); }
    finally { legacy.close(); }
    const reopened = new OfficeLibrary(folder);
    assert.equal((await reopened.get(archived.id))?.enabled, true);
    assert(await reopened.setEnabled(archived.id, false));
    assert.equal((await library.get(archived.id))?.enabled, false);
    const results = await library.search("用水量");
    assert.equal(results[0]?.enabled, false);
    assert.deepEqual(await library.search("用水量", { enabledOnly: true }), []);
    assert.deepEqual(await library.fieldSources(["waterM3"]), []);
    assert.deepEqual(Buffer.from((await library.asset(archived.id, "original"))!.bytes), bytes);
    assert((await library.asset(archived.id, "markdown"))?.bytes.length);
    assert(await reopened.setEnabled(archived.id, true));
    assert.equal((await library.search("用水量", { enabledOnly: true }))[0]?.enabled, true);
    assert.equal((await library.fieldSources(["waterM3"]))[0]?.enabled, true);
    assert.equal(await library.setEnabled("1".repeat(64), true), false);
  });
});

test("upgrades both version 3 archive layouts without losing documents", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  for (const change of ["DROP TABLE archive_vectors", "ALTER TABLE archive_documents DROP COLUMN utility_references"]) {
    await project(async (library, folder) => {
      const bytes = Buffer.from("version 3 archive");
      const { id } = await library.add({ name: "meter.md", mimeType: "text/markdown", bytes,
        sections: [{ locator: "page 1", text: "meter reading" }] });
      const legacy = new DatabaseSync(path.join(folder, "project-library.sqlite"));
      try { legacy.exec(change + "; PRAGMA user_version=3;"); }
      finally { legacy.close(); }

      const reopened = new OfficeLibrary(folder, { id: "fixture", model: "fixture", embed: async inputs => inputs.map(() => [1, 0]) });
      assert.deepEqual(await reopened.utilityReferences(), []);
      assert.equal((await reopened.retrievalStatus()).totalChunks, 1);
      assert.deepEqual(Buffer.from((await reopened.asset(id, "original"))!.bytes), bytes);
    });
  }
});

test("backfills existing archives for semantic search and keeps vector results scoped to enabled documents", async () => {
  await project(async (library, folder) => {
    const lighting = await library.add({ name: "现场调研.md", mimeType: "text/markdown", bytes: Buffer.from("lighting fixture"),
      sections: [{ locator: "表 3-2 · 第 4 页", page: 4, text: "走廊照明采用感应控制。", fieldIds: ["lightingCurrentControl"] }] });
    const water = await library.add({ name: "用水台账.md", mimeType: "text/markdown", bytes: Buffer.from("water fixture"),
      sections: [{ locator: "第 6 页", page: 6, text: "雨水水箱储水 240 立方米。" }] });
    const query = "occupancy based illumination";
    assert.deepEqual(await library.search(query), []);

    const embedding = {
      id: "qwen-test-vectors", model: "text-embedding-v4",
      embed: async (inputs: readonly string[]) => inputs.map(text => /occupancy based illumination|感应控制/u.test(text) ? [1, 0] : [0, 1]),
    };
    const indexed = new OfficeLibrary(folder, embedding);
    const [result] = await indexed.search(query, { enabledOnly: true, limit: 1 });
    assert.equal(result?.documentId, lighting.id);
    assert.equal(result?.page, 4);
    assert.equal(result?.locator, "表 3-2 · 第 4 页");
    assert.deepEqual(result?.fieldIds, ["lightingCurrentControl"]);
    assert.deepEqual(await indexed.retrievalStatus(), {
      mode: "hybrid", model: "text-embedding-v4", indexedChunks: 2, totalChunks: 2,
    });

    const reused: string[] = [];
    const reopened = new OfficeLibrary(folder, { ...embedding,
      async embed(inputs: readonly string[]) {
        reused.push(...inputs);
        return embedding.embed(inputs);
      },
    });
    assert.equal((await reopened.search(query, { enabledOnly: true, limit: 1 }))[0]?.documentId, lighting.id);
    assert.equal(reused.length, 1, "a reopened archive embeds only the query once its chunks are indexed");
    assert(reused[0]?.includes(query));
    assert((await reopened.search(query, { documentId: water.id })).every(hit => hit.documentId === water.id));
    assert.deepEqual(await new OfficeLibrary(path.join(folder, "another-task"), embedding).search(query), []);
    assert(await reopened.setEnabled(lighting.id, false));
    assert((await reopened.search(query, { enabledOnly: true })).every(hit => hit.documentId !== lighting.id));
    assert(await reopened.delete(lighting.id));
    assert((await reopened.search(query)).every(hit => hit.documentId !== lighting.id));
  });
});

test("keeps keyword search and new archives available when the embedding service fails", async () => {
  await project(async (_, folder) => {
    let attempts = 0;
    const library = new OfficeLibrary(folder, { id: "unavailable-qwen", model: "text-embedding-v4", async embed() {
      attempts++;
      throw new Error("embedding provider unavailable");
    } });
    const bytes = Buffer.from("outage fixture");
    const archived = await library.add({ name: "物业账单.md", mimeType: "text/markdown", bytes,
      sections: [{ locator: "账单第 2 行", text: "年度电费 86000 元。" }] });
    const { results, retrieval } = await library.retrieve("年度电费");
    assert.equal(results[0]?.documentId, archived.id);
    assert.equal(retrieval.mode, "keyword");
    assert(attempts > 0);
    assert.deepEqual(Buffer.from((await library.asset(archived.id, "original"))!.bytes), bytes);
  });
});

test("re-imports restricted archive evidence without replacing an existing physical proof", async () => {
  await project(async library => {
    const input = { name: "医院账单.pdf", bytes: Buffer.from("fixture"), mimeType: "application/pdf",
      sections: [{ locator: "第 2 页", page: 2, text: "全院用电与合同用电", fieldIds: ["electricityKwh"] }] };
    const citation = { page: 2, startLine: 1, endLine: 1, quote: "原件计量范围" };
    const contract: ReportedUtilityReference = {
      kind: "billed-utility", site: "医院", resource: "electricity", unit: "kWh",
      flow: "published-contract-electricity-baseline", period: { kind: "calendar-year", year: 2018, printed: "2018 年" },
      claims: [{ label: "合同基准", value: "12345", citations: [citation] }],
    };
    const area: ReportedUtilityReference = {
      kind: "billed-utility", site: "医院", resource: "building-area", unit: "m²",
      flow: "published-retrofit-floor-area", period: { kind: "audit-parameter", printed: "改造范围" },
      claims: [{ label: "改造建筑面积", value: "6789.01", citations: [citation] }],
    };
    const { id } = await library.add({ ...input, reportedUtilityReferences: [] });
    assert.equal((await library.fieldSources(["electricityKwh"])).length, 1);
    const scoped = { ...input, reportedUtilityReferences: [contract] };
    await assert.rejects(library.add(scoped, undefined, async () => { throw Error("授权已失效"); }), /授权已失效/u);
    assert.deepEqual(await library.utilityReferences(), []);
    await library.add(scoped);
    assert.deepEqual(await library.fieldSources(["electricityKwh"]), []);
    await library.add({ ...input, reportedUtilityReferences: [contract, area] });
    await library.add(scoped);
    assert.deepEqual((await library.utilityReferences("6789.01"))[0]?.references, [area]);
    await library.setEnabled(id, false);
    assert.deepEqual(await library.utilityReferences("12345", { enabledOnly: true }), []);
    assert.deepEqual((await library.utilityReferences("12345"))[0]?.references, [contract]);
    assert.deepEqual(Buffer.from((await library.asset(id, "original"))!.bytes), input.bytes);
  });
});
