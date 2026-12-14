import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { extractLabeledFacts, extractOfficeSurveyFacts, type EnergyAsk } from "./agent.js";
import { migrateOfficeDraft, officeEditHash, type StoredEnergy } from "./office-draft-migration.js";
import type { OfficeSurveyWebSource } from "./office-survey-search.js";
import { extractEnergySourceContent, parseEnergyXml, wordChildren, WORD_NS } from "./sourceDocuments.js";
import { officeTemplate } from "./template.js";
import { EnergyWorkbench, publicEnergySnapshot } from "./workbench.js";

const webRoot = path.resolve(import.meta.dirname, "../../web");

test("survey import keeps heated floor area separate from the billed area", () => {
  const facts = extractLabeledFacts("供暖面积：15000㎡\n计费面积：13000㎡", officeTemplate.fields);
  assert.deepEqual(facts.map(({ field, value }) => [field, value]), [
    ["heatingArea", "15000"], ["heatingBillingArea", "13000"],
  ]);
});

test("upgrading the automatic lighting table restores field links and preserves recorded values", () => {
  const edits = { "t12-r1-c1-p0": "61", "t12-r1-c4-p0": "185", "t12-r1-c5-p0": "11285", p190: "保留原方案说明。" };
  const stored: StoredEnergy = { templateVersion: 33, evidence: {}, provenance: {},
    state: { revision: 5, values: { lamp1Count: "62" }, edits, conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null } };
  const upgraded = migrateOfficeDraft(stored, officeTemplate);
  assert.deepEqual(upgraded.state.values, { lamp1Count: "62", lamp1UnitCost: "185" });
  assert.deepEqual(upgraded.state.edits, { p190: edits.p190 });
  assert.equal(upgraded.retiredTemplateData?.edits["t12-r1-c5-p0"], "11285");
  assert.deepEqual(migrateOfficeDraft(upgraded, officeTemplate), upgraded);
});

test("saved cost notes and chapter 3.8 totals migrate to the linked design water rate while preserving edited findings", () => {
  const before = ["现场核对记录〔资料2〕。\n\n按可兑现的年度费用口径测算，节约电费", { field: "annualElectricitySavingCost" },
    "元、节约水费", { field: "annualWaterSavingCost" }, "元、节约热费", { field: "annualHeatSavingCost" },
    "元。扣除改造新增运维费用", { field: "annualIncrementalOpexUsed" }, "元/年，核定年净节约费用为", { field: "annualRealizableNetSaving" },
    "元/年。后续按月记录水表。"];
  const summary = ["项目按本期范围汇总，节水", { field: "annualWaterSaving" }, "m³，节水率", { field: "waterSavingsPct" }, "%。"];
  const stored: StoredEnergy = { templateVersion: 30, evidence: {}, provenance: {}, reportParagraphHashes: { p264: officeEditHash(before) },
    state: { revision: 60, values: { waterTargetPct: "4", annualIncrementalOpexWan: "500" }, edits: { p264: before, p271: summary },
      conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null } };
  const upgraded = migrateOfficeDraft(stored, officeTemplate);
  const note = upgraded.state.edits.p264;
  assert.ok(Array.isArray(note));
  const text = note.join("");
  assert.match(text, /^现场核对记录〔资料2〕/u);
  assert.match(text, /后续按月记录水表。$/u);
  const fields = note.flatMap(part => typeof part === "string" ? [] : [part.field]);
  assert.deepEqual(fields, ["annualElectricitySavingCost", "annualHeatSavingCost", "baselineWater", "proposalWaterTargetPct",
    "proposalTargetWaterSaving", "proposalTargetWaterSaving", "basisWaterPrice", "rainDesignSavingCost"]);
  assert.equal(upgraded.reportParagraphHashes?.p264, officeEditHash(note));
  assert.deepEqual(upgraded.state.values, stored.state.values);
  assert.deepEqual(upgraded.state.edits.p271, [summary[0], { field: "proposalTargetAnnualWaterSaving" }, summary[2], { field: "proposalTotalWaterSavingsPct" }, summary[4]]);
  assert.deepEqual(migrateOfficeDraft(upgraded, officeTemplate), upgraded);
});

test("imports legacy transformer labels in compact surveys and keeps site capacity separate", () => {
  const { facts } = extractOfficeSurveyFacts([
    "变压器实际负载\t60\tkVA", "变压器实际负载率\t60\t%", "变压器容量\t100\tkVA", "院区变压器总容量\t1045\tkVA",
  ].join("\n"), officeTemplate.fields);
  assert.deepEqual(Object.fromEntries(facts.map(fact => [fact.field, fact.value])), {
    transformerActualKva: "60", transformerLoadPct: "60", transformerCapacity: "100", transformerTotalCapacity: "1045",
  });
});

test("exports surveyed contract terms and preserves blank-template wording and existing edits", async hooks => {
  const workbench = await testWorkbench(hooks);
  const values = { projectName: project, contractYears: "8" };
  const baseline = await workbench.mutate("save", { revision: 0, values, confirm: true }, context);
  async function proposalText() {
    const exported = await workbench.export("docx", context.signal);
    const xml = parseEnergyXml(strFromU8(unzipSync(exported.bytes)["word/document.xml"]!));
    return Array.from(xml.getElementsByTagNameNS(WORD_NS, "t"), text => text.textContent).join("");
  }

  const legacy = await proposalText();
  assert.match(legacy, /本项目采用能源费用及运维托管模式/u);
  assert.match(legacy, /甲方按约定向我方支付托管费用，由我方承担托管范围内的水电费用、人员及维修支出/u);
  assert.match(legacy, /托管期限为8年，期满后改造设备及系统无偿移交甲方，后续节能收益归甲方所有/u);
  assert.match(legacy, /不含汽油费用及供热费用/u);
  assert.match(legacy, /不含汽油费用和供热费用/u);
  assert.equal(baseline.state.values.contractMode, undefined);

  const contract = { ...values, contractMode: "定额能源费用托管模式", paymentMode: "甲方按季度核对后付款",
    assetTransferMode: "期满后按双方签署的清单办理资产交接", serviceExclusions: "公务车辆用能及专线通信费" };
  const draft = await workbench.mutate("save", { revision: baseline.state.revision, values: contract, confirm: true }, context);
  const current = await proposalText();
  assert.match(current, /本项目采用定额能源费用托管模式/u);
  assert.match(current, /甲方按季度核对后付款。托管期限为8年，期满后按双方签署的清单办理资产交接/u);
  assert.equal([...current.matchAll(/不含公务车辆用能及专线通信费/gu)].length, 2);

  await workbench.mutate("save", { revision: draft.state.revision, values: contract,
    edits: { p169: "既有项目经甲方审阅的合作条款。" }, confirm: true }, context);
  const edited = await proposalText();
  assert.match(edited, /既有项目经甲方审阅的合作条款。/u);
  assert.doesNotMatch(edited, /本项目采用定额能源费用托管模式/u);
});

test("migrates saved supply descriptions to the aggregate capacity without reusing the single-unit input", () => {
  const overview = ["总容量", { field: "transformerCapacity" }, "kVA"];
  const stored: StoredEnergy = { templateVersion: 3, provenance: {}, evidence: {},
    reportParagraphHashes: { p99: officeEditHash(overview), p145: "older-generated-hash" },
    state: { revision: 2, values: { transformerCapacity: "100" }, edits: { p99: overview, p145: overview, "t0-r8-c1-p0": overview },
      conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
  };
  const migrated = migrateOfficeDraft(stored, officeTemplate);
  const linked = ["总容量", { field: "transformerTotalCapacity" }, "kVA"];
  assert.deepEqual(migrated.state.edits, { p99: linked, p145: ["总容量待核kVA"], "t0-r8-c1-p0": linked });
  assert.deepEqual(migrated.state.values, stored.state.values);
  assert.deepEqual(migrated.reportParagraphHashes, { p99: officeEditHash(linked), p145: "older-generated-hash" });
  assert.equal(migrated.state.revision, 3);

  const legacyHui = migrateOfficeDraft({ ...stored, provenance: { transformerCapacity: "旧调研表" },
    state: { ...stored.state, values: { projectName: "辉县市市委政府大院", transformerCapacity: "1,045" }, edits: {} },
  }, officeTemplate);
  assert.equal(legacyHui.state.values.transformerTotalCapacity, "1,045");
  assert.equal(legacyHui.provenance.transformerTotalCapacity, "旧调研表");
  assert.equal(legacyHui.state.values.transformerCapacity, undefined);
});

test("updates saved Hui transformer descriptions to editable model and per-unit links without replacing reviewed inputs", () => {
  const source = "测试合同能源管理项目调研模板.docx";
  const oldModelText = "S20-M-100/10 型能效二级油浸式配电变压器";
  const before = ["院区现配置", { field: "transformerCount" }, "台配电变压器，拟更换设备为", { field: "transformerRetrofitScope" }, "。保留现场记录。"];
  const stored: StoredEnergy = {
    templateVersion: 29, evidence: {}, provenance: { transformerNewModel: source, transformerSurvey: "手动填写" },
    reportParagraphHashes: { p246: officeEditHash(before) },
    state: { revision: 9, values: { projectName: "辉县市市委政府大院", transformerNewModel: oldModelText, transformerSurvey: "现场已复核。",
      transformerCapacity: "100", transformerTotalCapacity: "1045", transformerActualKva: "64", transformerInBaseline: "是" },
      edits: { p246: before, p264: ["变压器须核对", { field: "baselineYearUsed" }, "年购电基线。"] }, conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
  };
  const migrated = migrateOfficeDraft(stored, officeTemplate);
  assert.equal(migrated.state.values.transformerNewModel, undefined);
  assert.equal(migrated.retiredTemplateData?.values.transformerNewModel, oldModelText);
  assert.equal(migrated.retiredTemplateData?.provenance.transformerNewModel, source);
  assert.equal(migrated.state.values.transformerSurvey, "现场已复核。");
  assert.equal(migrated.state.values.transformerActualKva, "64");
  assert.equal(migrated.state.values.transformerInBaseline, "是");
  const paragraph = migrated.state.edits.p246;
  assert.ok(Array.isArray(paragraph));
  assert.ok(paragraph.includes("。保留现场记录。"));
  for (const field of ["transformerOldModel", "transformerNewModel", "transformerCapacity", "transformerActualKva", "transformerRetrofitCount"]) {
    assert.ok(paragraph.some(part => typeof part !== "string" && part.field === field));
  }
  assert.equal(migrated.reportParagraphHashes?.p246, officeEditHash(paragraph));
  assert.ok(JSON.stringify(migrated.state.edits.p264).includes("transformerOldModel"));
  assert.deepEqual(migrateOfficeDraft(migrated, officeTemplate), migrated);
  assert.equal(migrateOfficeDraft({ ...stored, provenance: { transformerNewModel: "手动填写" } }, officeTemplate).state.values.transformerNewModel, oldModelText);
});

test("removes retired material from a saved draft while preserving linked figures and reviewed prose", () => {
  const values = { waterM3: "4025", greenWaterM3: "320", transformerCount: "4", transformerTotalCapacity: "1045" };
  const stored: StoredEnergy = {
    templateVersion: 4, provenance: {}, evidence: {},
    state: {
      revision: 7, values,
      edits: {
        p125: ["基准年用水", { field: "baselineWater" }, "m³。基准年人均年生活用水量为", { field: "perPersonWater" },
          "m³/人，", { field: "highWaterMonths" }, "用水", { field: "highWaterTotal" }, "m³。人均生活用水量待核：旺季月份范围与用水合计、占比不一致，须按月度记录复核。"],
        p136: "项目核验基准",
        p137: "双方确认计量边界。",
        p145: ["配电及计量方面：配电盘待检。表1-2主要用水设备计量缺口", { field: "meter6Gap" }, "处，配备率", { field: "meter6Pct" },
          "%。第1.1节列有变压器", { field: "transformerCount" }, "台，总容量", { field: "transformerTotalCapacity" },
          "kVA。措施按适用情况见第3.6节和第3.4节。"],
        p170: "保留的合同审核意见。",
      },
      conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null,
    },
  };
  const migrated = migrateOfficeDraft(stored, officeTemplate);
  const draftText = (id: string) => {
    const edit = migrated.state.edits[id];
    assert.ok(Array.isArray(edit));
    return edit.map(part => typeof part === "string" ? part : `【${part.field}】`).join("");
  };
  assert.equal(draftText("p125"), "基准年用水【baselineWater】m³。【highWaterMonths】用水【highWaterTotal】m³。旺季月份范围与用水合计、占比不一致，须按月度记录复核。");
  assert.equal(draftText("p145"), "配电及计量方面：配电盘待检。表1-2主要用水设备计量缺口【meter6Gap】处，配备率【meter6Pct】%。");
  assert.equal(migrated.state.edits.p136, undefined);
  assert.equal(migrated.state.edits.p137, undefined);
  assert.equal(migrated.state.edits.p170, undefined);
  assert.equal(migrated.retiredTemplateData?.edits.p170, stored.state.edits.p170);
  assert.deepEqual(migrated.state.values, values);
  assert.equal(migrated.state.revision, 8);
  assert.deepEqual(migrateOfficeDraft(migrated, officeTemplate), migrated);
});

test("removes only the supplementary policy sentences from saved section 1.4 prose", () => {
  const policy = "该方案以2025年为基期，2030年统计目标为单位建筑面积碳排放下降8.5%、单位建筑面积能耗下降5%、人均用水量下降3%。";
  const custom = "保留已核定的项目目标说明。";
  const comparison = "下列项目预测值按第 3.8 节测算，并在表 1-9 与适用目标对照。";
  const draft: StoredEnergy = {
    templateVersion: 5, provenance: {}, evidence: {},
    state: {
      revision: 9, values: { targetYear: "2030" },
      edits: {
        p147: [policy + "项目另有适用目标时，依据", { field: "energyPolicy" }, "，以", { field: "policyOtherBaselineYear" },
          "年为基数，到", { field: "targetYear" }, "年，单位建筑面积能耗目标下降", { field: "policyEnergyIntensityTargetPct" },
          "%，单位建筑面积碳排放目标下降", { field: "policyCarbonIntensityTargetPct" }, "%。" + comparison + custom],
        p140: "供热计划按适用情况对应第3.5节。",
      },
      conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null,
    },
  };
  const migrated = migrateOfficeDraft(draft, officeTemplate);
  assert.deepEqual(migrated.state.edits, { ...draft.state.edits, p147: [policy + custom] });
  assert.deepEqual(migrated.state.values, draft.state.values);
  assert.equal(migrated.state.revision, 10);
  const plain = { ...draft, state: { ...draft.state, edits: { p147: policy + comparison + custom } } };
  assert.equal(migrateOfficeDraft(plain, officeTemplate).state.edits.p147, policy + custom);
});

test("links the separate heat and gas factors in older table 1-3 notes", () => {
  const intro = "注：电力按当量值计算。";
  const oldClause = "供热和燃料分别按";
  const suffix = "折算。保留的核对说明。";
  const expected = [intro + "将供热和燃气分别按", { field: "heatCoalFactor" }, " kgce/GJ、",
    { field: "gasCoalFactor" }, " kgce/m³" + suffix];
  const stored: StoredEnergy = {
    templateVersion: 6, evidence: {}, provenance: {},
    state: { revision: 3, values: { coalFactorSource: "原折标依据" }, edits: {},
      conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
  };
  for (const edit of [
    [intro + oldClause, { field: "coalFactorSource" }, suffix],
    intro + oldClause + "原折标依据" + suffix,
  ]) {
    const draft = { ...stored, state: { ...stored.state, edits: { p114: edit } }, reportParagraphHashes: { p114: officeEditHash(edit) } };
    const migrated = migrateOfficeDraft(draft, officeTemplate);
    assert.deepEqual(migrated.state.edits.p114, expected);
    assert.deepEqual(migrated.state.values, stored.state.values);
    assert.equal(migrated.reportParagraphHashes?.p114, officeEditHash(expected));
  }
});

test("upgrades saved benchmark deductions without replacing approved inputs or other edits", () => {
  const benchmark = ["按同口径建筑面积，电力和燃气中需另行扣除的供暖折标量为",
    { field: "heatingSupplementCoal" }, "tce。保留对标说明。"];
  const draft: StoredEnergy = {
    templateVersion: 10, evidence: {}, provenance: { retiredLegacyField: "历史来源" },
    state: { revision: 3, values: { heatingSupplementCoal: "0.5", retiredLegacyField: "原值" },
      edits: { p163: benchmark, p170: "已保存的托管范围说明。" }, conflicts: [],
      exhibits: [], sources: [], messages: [], savedAt: null },
    reportParagraphHashes: { p163: officeEditHash(benchmark) },
  };
  const migrated = migrateOfficeDraft(draft, officeTemplate);
  const edit = migrated.state.edits.p163;
  assert(Array.isArray(edit));
  assert.deepEqual(edit.flatMap(part => typeof part === "string" ? [] : [part.field]),
    ["heatingElectricityKwh", "heatingGasM3", "heatingDeductionCoal"]);
  assert.match(edit.at(-1) as string, /保留对标说明。$/u);
  assert.equal(migrated.state.edits.p170, draft.state.edits.p170);
  assert.deepEqual(migrated.state.values, { heatingSupplementCoal: "0.5" });
  assert.equal(migrated.retiredTemplateData?.values.retiredLegacyField, "原值");
  assert.equal(migrated.retiredTemplateData?.provenance.retiredLegacyField, "历史来源");
  assert.equal(migrated.reportParagraphHashes?.p163, officeEditHash(edit));
});

test("updates the saved section 1.4 effects summary to the new linked template", () => {
  const old = "以2025年为比较基准。照明改造与光伏自用预计合计减少外购电84,180.81 kWh/年。项目节水率设计目标为3%。"
    + "综合能耗降幅和碳排放降幅待核，分项依据见第3.8节，指标见表1-9。";
  const stored: StoredEnergy = {
    templateVersion: 7, evidence: {}, provenance: {},
    state: { revision: 8, values: { waterTargetPct: "3" }, edits: { p155: old, p154: "现场审核意见。" },
      conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
  };
  const migrated = migrateOfficeDraft(stored, officeTemplate);
  assert.deepEqual(migrated.state.edits, { p154: "现场审核意见。" });
  assert.deepEqual(migrated.state.values, { waterTargetPct: "3" });
  const effects = officeTemplate.blocks.find(block => block.id === "p155");
  assert.ok(effects?.kind === "paragraph");
  assert.deepEqual(effects.parts.filter(part => typeof part !== "string").map(part => part.field),
    ["annualElectricitySavingWan", "waterTargetPct", "proposalEnergySavingsPct", "proposalCarbonSavingsPct"]);
  assert.deepEqual(effects.formulas, ["annualElectricitySavingWan", "proposalWaterTargetPct", "proposalEnergySavingsPct", "proposalCarbonSavingsPct"]);
});

test("uses one forecast in the proposal summary, effect tables and saved custom paragraphs", async hooks => {
  const oldEffects = ["保留说明。降幅", { field: "energySavingsPct" }, "%、", { field: "carbonSavingsPct" }, "%。"];
  const baselineNote = "按台账复核。仅按原方案列示的电、热、汽油三项及费用折算供热量，初算基准年综合能耗约250.74 tce、碳排放约804.49 tCO₂。供热实测基线和燃气统计范围待核，综合基准值及相应强度均待核。参见附件。";
  const stored: StoredEnergy = {
    templateVersion: 28, evidence: {}, provenance: {}, reportParagraphHashes: { p271: officeEditHash(oldEffects) },
    state: { revision: 53, values: {}, edits: {
      p155: oldEffects, p271: oldEffects, p157: baselineNote, "t8-r4-c4-p0": ["降幅（%）", { field: "energySavingsPct" }],
      "t8-r3-c3-p0": ["待核（初算", { field: "retrofitHeat" }, "）"], "t8-r3-c2-p0": [{ field: "baselineHeat" }, "（费用折算，待实测）"],
      "t15-r8-c5-p0": [{ field: "annualCarbonSaving" }, "（供热基线及计量边界）"], p154: "保留现场说明。",
    }, conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
  };
  const migrated = migrateOfficeDraft(stored, officeTemplate);
  const { edits } = migrated.state;
  const expected = ["保留说明。降幅", { field: "proposalEnergySavingsPct" }, "%、", { field: "proposalCarbonSavingsPct" }, "%。"];
  assert.deepEqual(edits.p155, expected);
  assert.deepEqual(edits.p271, expected);
  assert.equal(migrated.reportParagraphHashes?.p271, officeEditHash(expected));
  assert.equal(edits.p154, "保留现场说明。");
  assert.deepEqual(edits["t8-r3-c3-p0"], [{ field: "proposalRetrofitHeat" }]);
  assert.deepEqual(edits["t8-r3-c2-p0"], [{ field: "baselineHeat" }, "（优先采用实测热量）"]);
  assert.deepEqual(edits["t8-r4-c4-p0"], ["降幅（%）", { field: "proposalEnergySavingsPct" }]);
  assert.deepEqual(edits["t15-r8-c5-p0"], [{ field: "proposalAnnualCarbonSaving" }, "（供热基线及计量边界）"]);
  assert.ok(Array.isArray(edits.p157));
  assert.deepEqual(edits.p157.filter(part => typeof part !== "string"), [{ field: "baselineCoal" }, { field: "baselineCarbon" }]);
  assert.match(edits.p157[0] as string, /^按台账复核。/u);
  assert.match(edits.p157.at(-1) as string, /参见附件。$/u);
  const workbench = await testWorkbench(hooks);
  const saved = await workbench.mutate("save", { revision: 0, edits, values: { heatGj: "6115.2", heatingTargetPct: "12" }, confirm: true }, context);
  assert.ok(saved.state.savedAt);
  assert.deepEqual((await workbench.view()).state.edits, edits);
  assert.equal(saved.calculations.heatingSavedGj.value, 733.824);
  for (const invalid of [
    { p157: [...edits.p157, { field: "baselineCoal" }] },
    { p157: [{ field: "heatingSavedGj" }] },
    { p154: [{ field: "baselineCarbon" }] },
  ]) {
    await assert.rejects(workbench.mutate("save", { revision: saved.state.revision, edits: invalid, confirm: true }, context),
      { code: "ENERGY_EDIT" });
  }
  assert.deepEqual(migrateOfficeDraft(migrated, officeTemplate), migrated);
  const table = officeTemplate.blocks.find(block => block.id === "t8");
  assert.ok(table?.kind === "table");
  for (const [row, field] of [[4, "proposalEnergySavingsPct"], [6, "proposalCarbonSavingsPct"],
    [5, "proposalRetrofitEnergyIntensitySavingsPct"], [7, "proposalCarbonIntensitySavingsPct"]] as const) {
    assert.deepEqual(table.rows[row]?.[4]?.[0]?.parts.filter(part => typeof part !== "string"), [{ field }]);
  }
});

test("replaces old water predictions and relinks the saved per-person decline while preserving its wording", () => {
  const annual = [{ field: "retrofitWater" }, "（回用及替代需求）"];
  const rate = ["设计目标3%。预计节水率（%）", { field: "waterSavingsPct" }];
  const population = "待核";
  const decline = ["降幅（%）", { field: "waterPerPersonSavingsPct" }];
  const stored: StoredEnergy = {
    templateVersion: 12, evidence: {}, provenance: {},
    state: { revision: 16, values: { waterTargetPct: "3" }, edits: {
      "t8-r2-c3-p0": annual, "t8-r2-c4-p0": rate, "t8-r8-c3-p0": population, "t8-r8-c4-p0": decline,
    }, conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
    reportParagraphHashes: { "t8-r2-c4-p0": officeEditHash(rate), "t8-r8-c4-p0": officeEditHash(decline) },
  };
  const migrated = migrateOfficeDraft(stored, officeTemplate);
  const updatedDecline = ["降幅（%）", { field: "proposalWaterPerPersonSavingsPct" }];
  assert.deepEqual(migrated.state.edits, { "t8-r8-c4-p0": updatedDecline });
  assert.deepEqual(migrated.retiredTemplateData?.edits, {
    "t8-r2-c3-p0": annual, "t8-r2-c4-p0": rate, "t8-r8-c3-p0": population,
  });
  assert.deepEqual(migrated.reportParagraphHashes, { "t8-r8-c4-p0": officeEditHash(updatedDecline) });
  assert.deepEqual(migrated.state.values, stored.state.values);
  assert.deepEqual(migrateOfficeDraft(migrated, officeTemplate), migrated);
});

test("archives a literal per-person decline without replacing newer water forecasts", () => {
  const decline = "降幅（%）待核";
  const annualUse = [{ field: "proposalRetrofitWater" }, "（按现有用水台账预测）"];
  const stored: StoredEnergy = {
    templateVersion: 14, evidence: {}, provenance: {},
    state: { revision: 17, values: { waterTargetPct: "3" }, edits: {
      "t8-r2-c3-p0": annualUse, "t8-r8-c4-p0": decline,
    }, conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
  };
  const migrated = migrateOfficeDraft(stored, officeTemplate);
  assert.deepEqual(migrated.state.edits, { "t8-r2-c3-p0": annualUse });
  assert.deepEqual(migrated.retiredTemplateData?.edits, { "t8-r8-c4-p0": decline });
});

test("replaces older PV yield paragraphs while retaining survey inputs and neighboring edits", () => {
  const prior = ["旧光伏测算", { field: "solarInvestmentEstimate" }, "元。"];
  const values = { solarEquivalentHours: "1100", solarYieldSource: "发电模拟记录", solarInvestmentBasis: "已核定预算" };
  const stored: StoredEnergy = { templateVersion: 19, evidence: {}, provenance: {}, reportParagraphHashes: { p206: officeEditHash(prior) },
    state: { revision: 7, values, edits: { p206: prior, p208: "保留光伏验收说明。" },
      conflicts: [], exhibits: [], sources: [], messages: [], savedAt: "2026-12-09" },
  };
  const migrated = migrateOfficeDraft(stored, officeTemplate);
  assert.deepEqual(migrated.state.edits, { p208: "保留光伏验收说明。" });
  assert.deepEqual(migrated.state.values, values);
  assert.deepEqual(migrated.retiredTemplateData?.edits, { p206: prior });
  assert.equal(migrated.reportParagraphHashes?.p206, undefined);
  assert.deepEqual(migrateOfficeDraft(migrated, officeTemplate), migrated);
});

test("replaces the existing heating forecast paragraph only and archives its former wording", () => {
  const prior = ["旧节热说明", { field: "heatingSavedGj" }, "GJ。"];
  const values = { heatingTargetPct: "10", heatingTargetSource: "原方案初估依据" };
  const stored: StoredEnergy = { templateVersion: 20, evidence: {}, provenance: {}, reportParagraphHashes: { p241: officeEditHash(prior) },
    state: { revision: 7, values, edits: { p206: "保留光伏说明", p241: prior }, conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
  };
  const migrated = migrateOfficeDraft(stored, officeTemplate);
  assert.deepEqual(migrated.state.edits, { p206: "保留光伏说明" });
  assert.deepEqual(migrated.state.values, values);
  assert.deepEqual(migrated.retiredTemplateData?.edits, { p241: prior });
  assert.equal(migrated.reportParagraphHashes?.p241, undefined);
});

test("replaces the existing transformer route without modifying other saved measure sections", () => {
  const values = { transformerNewModel: "S20-M-100/10", transformerAuditSavingKwh: "2397" };
  const stored: StoredEnergy = { templateVersion: 21, evidence: {}, provenance: {},
    state: { revision: 7, values, edits: { p248: "原技术路线。", p250: "原设备参数。" },
      conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
  };
  const migrated = migrateOfficeDraft(stored, officeTemplate);
  assert.deepEqual(migrated.state.edits, { p250: "原设备参数。" });
  assert.deepEqual(migrated.retiredTemplateData?.edits, { p248: "原技术路线。" });
  assert.deepEqual(migrated.state.values, values);
});

test("updates saved heat and water summary cells while retaining the metered heat subtotal", () => {
  for (const [templateVersion, heatField] of [[17, "heatingSavedGj"], [22, "proposalHeatingSavedGj"], [24, "tableHeatingSavedGj"]] as const) {
    const prior = [{ field: heatField }, "（供暖范围）"];
    const subtotal = [{ field: "proposalAnnualHeatSaving" }];
    const waterPrior = [{ field: "rainSavedWater" }, "（设计目标", { field: "proposalTargetWaterSaving" }, "）"];
    const waterSubtotal = [{ field: "annualWaterSaving" }, "（回用及替代需求）"];
    const waterPayback = [{ field: "waterPayback" }];
    const stored: StoredEnergy = { templateVersion, evidence: {}, provenance: {},
      state: { revision: 7, values: {}, edits: { "t15-r5-c2-p0": prior, "t15-r8-c2-p0": subtotal,
        "t15-r3-c3-p0": waterPrior, "t15-r8-c3-p0": waterSubtotal, "t15-r3-c7-p0": waterPayback },
        conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
    };
    const migrated = migrateOfficeDraft(stored, officeTemplate);
    assert.deepEqual(migrated.state.edits["t15-r5-c2-p0"], [{ field: "heatingSavedGj" }, "（供暖范围）"]);
    assert.deepEqual(migrated.state.edits["t15-r8-c2-p0"], subtotal);
    assert.equal(migrated.state.edits["t15-r3-c3-p0"], undefined);
    assert.equal(migrated.state.edits["t15-r8-c3-p0"], undefined);
    assert.deepEqual(migrated.retiredTemplateData?.edits?.["t15-r3-c3-p0"], waterPrior);
    assert.deepEqual(migrated.retiredTemplateData?.edits?.["t15-r8-c3-p0"], waterSubtotal);
    assert.equal(migrated.state.edits["t15-r3-c7-p0"], undefined);
    assert.deepEqual(migrated.retiredTemplateData?.edits?.["t15-r3-c7-p0"], waterPayback);
    assert.deepEqual(migrateOfficeDraft(migrated, officeTemplate), migrated);
  }
});

test("relinks a saved rainwater forecast and removes a saved legacy payback reference", () => {
  const p267 = ["（3）雨水回收节水投资", { field: "waterInvestmentUsed" }, "元。按有效回用量和可替代自来水需求估算，预计年节水量为",
    { field: "rainSavedWater" }, "m³，预计节水率为", { field: "waterSavingsPct" }, "%。保留试运行说明。"];
  const payback = [{ field: "waterPayback" }];
  const draft: StoredEnergy = { templateVersion: 27, evidence: {}, provenance: {}, reportParagraphHashes: { p267: officeEditHash(p267) },
    state: { revision: 3, values: { waterTargetPct: "3" }, edits: { p267, "t15-r3-c7-p0": payback, p268: "保留平台投资说明。" },
      conflicts: [], exhibits: [], sources: [], messages: [], savedAt: null },
  };
  const migrated = migrateOfficeDraft(draft, officeTemplate);
  const expected = [...p267.slice(0, 2), "元。按上述设计节水率测算，预计年节水量为", { field: "proposalTargetWaterSaving" },
    "m³，预计节水率为", { field: "proposalWaterTargetPct" }, "%。保留试运行说明。"];
  assert.deepEqual(migrated.state.edits, { p267: expected, p268: "保留平台投资说明。" });
  assert.equal(migrated.reportParagraphHashes?.p267, officeEditHash(expected));
  assert.deepEqual(migrated.retiredTemplateData?.edits["t15-r3-c7-p0"], payback);
  assert.deepEqual(migrated.state.values, draft.state.values);
});

const reportCommand = "请根据调研资料生成报告";
const reviewed = "已依据本项目的调研数据核查。";
const project = "现场数据验证办公楼";
const address = "河南省测试市中心路18号";
const addressSource = {
  field: "projectAddress",
  label: "项目地址",
  value: address,
  url: "https://example.gov.cn/project",
  title: "办公楼采购公告",
  quote: "现场数据验证办公楼位于河南省测试市中心路18号。",
} satisfies OfficeSurveyWebSource;

const paragraphIds = new Map([["p92", "p117"], ["p166", "p170"], ["p182", "p217"], ["p272", "p275"]]);
type ReportPrompt = {
  chapter: { id: string };
  paragraphs: { id: string; text: string }[];
  fields: { id: string; value: string | number }[];
};

function reportModel(observe?: (prompt: ReportPrompt) => void): EnergyAsk {
  return async (system, payload) => {
    assert.match(system, /合同能源管理整稿/u);
    const context = payload as ReportPrompt;
    assert.equal(context.paragraphs.length, 1);
    assert(!context.paragraphs.some(paragraph => paragraph.id === "p155"));
    observe?.(context);
    const [paragraph] = context.paragraphs;
    assert(paragraph);
    if (paragraph.id !== paragraphIds.get(context.chapter.id)) return { paragraphs: [], missing: [] };
    return { paragraphs: [{ id: paragraph.id, text: reviewed + paragraph.text }], missing: [] };
  };
}

async function testWorkspace(hooks: TestContext) {
  const temporaryParent = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(temporaryParent, "ccagent-office-survey-workflow-"));
  hooks.after(async () => {
    const resolved = await realpath(directory);
    assert.equal(path.dirname(resolved), temporaryParent);
    assert.match(path.basename(resolved), /^ccagent-office-survey-workflow-/u);
    await rm(resolved, { recursive: true, force: true, maxRetries: 5 });
  });
  return { account: path.join(directory, "account"), workspace: path.join(directory, "workspace") };
}

async function testWorkbench(hooks: TestContext) {
  const { account, workspace } = await testWorkspace(hooks);
  return new EnergyWorkbench(account, workspace, webRoot);
}

const context = {
  signal: new AbortController().signal,
  assertCurrent: async () => {},
};

test("shows and exports reviewable carbon references without storing unknown sources as project observations", async hooks => {
  const workbench = await testWorkbench(hooks);
  const values = { electricityKwh: "1000", heatGj: "100", gasM3: "20", gasolineL: "0" };
  const updated = await workbench.mutate("survey-save", { revision: 0, values }, context);
  const summary = publicEnergySnapshot(updated);
  assert.deepEqual(summary.state.values, values);
  for (const [field, value] of Object.entries({ electricityCarbonFactor: "0.5306", heatCarbonFactor: "110", gasCarbonFactor: "2.184" })) {
    assert.equal(summary.projectDefaults[field]!.requiresVerification, true);
    assert.equal(summary.projectDefaults[field]!.value, value);
    assert.equal(summary.linkedValues[field], value);
    assert.equal(summary.surveySources[field], undefined);
  }
  await workbench.mutate("save", { revision: updated.state.revision, confirm: true }, context);
  const exported = await workbench.export("docx", context.signal);
  const xml = parseEnergyXml(strFromU8(unzipSync(exported.bytes)["word/document.xml"]!));
  const body = Array.from(xml.getElementsByTagNameNS(WORD_NS, "t"), text => text.textContent).join("");
  assert.match(body, /初算采用2023年全国电力平均二氧化碳排放因子/u);
  assert.match(body, /供热方式未确认。仅在确认为外购热力时适用/u);
  assert.match(body, /燃气品种未确认。初算暂按天然气直接燃烧情形/u);
});

test("applies coefficient defaults in project formulas without recording them as survey observations", async hooks => {
  const workbench = await testWorkbench(hooks);
  const values = { projectAddress: "河南省辉县市", baselineYear: "2023", electricityKwh: "1000", heatGj: "100", gasM3: "20",
    gasolineL: "1", heatSource: "市政集中供热", fuelTypes: "天然气", applicableBenchmark: "DB41/T 1960.1—2020" };
  const defaulted = await workbench.mutate("survey-save", { revision: 0, values }, context);
  const summary = publicEnergySnapshot(defaulted);
  assert.deepEqual(summary.state.values, values);
  assert.equal(summary.surveySources.electricityCarbonFactor, undefined);
  assert.equal(summary.linkedValues.electricityCarbonFactor, "0.5897");
  assert.equal(summary.linkedValues.heatCarbonFactor, "110");
  const expected = (1000 * 0.5897 + 100 * 110 + 20 * 2.184 + 2.179) / 1000;
  assert(Math.abs(defaulted.calculations.baselineCarbon!.value! - expected) < 1e-10);

  const revised = await workbench.mutate("survey-save", { revision: defaulted.state.revision,
    values: { ...values, electricityCarbonFactor: "0.55", carbonFactorSource: "核定采购口径" } }, context);
  assert.equal(revised.linkedValues.electricityCarbonFactor, undefined);
  assert.equal(revised.state.values.electricityCarbonFactor, "0.55");
  assert.equal(revised.surveySources.electricityCarbonFactor, "手动填写");
  assert(Math.abs(revised.calculations.baselineCarbon!.value! - (expected - 0.0397)) < 1e-10);

  const preliminary = await workbench.mutate("survey-save", { revision: revised.state.revision,
    values: { ...values, baselineYear: "2025" } }, context);
  assert.equal(preliminary.projectDefaults.electricityCarbonFactor!.requiresVerification, true);
  assert.match(preliminary.linkedValues.carbonFactorSource!, /2025年为项目基准年.*初算.*2023年.*正式核算/u);
  await workbench.mutate("save", { revision: preliminary.state.revision, confirm: true }, context);
  const exported = await workbench.export("docx", context.signal);
  const xml = parseEnergyXml(strFromU8(unzipSync(exported.bytes)["word/document.xml"]!));
  const body = Array.from(xml.getElementsByTagNameNS(WORD_NS, "t"), text => text.textContent).join("");
  assert.match(body, /2025年为项目基准年.*初算.*2023年.*正式核算/u);
});

test("saves manually entered survey values independently, generates a report without upload and exports the formula result", async hooks => {
  const workbench = await testWorkbench(hooks);
  const first = await workbench.view();
  assert(first.surveyFields.some(field => field.id === "rainEffectiveReuseM3" && field.description && field.unit === "m³" && field.archiveOnly));
  const values = {
    projectName: project,
    baselineYear: "2025",
    waterM3: "1400",
    waterPrice: "4",
    waterTargetPct: "3",
    rainEffectiveReuseM3: "30",
    rainReplaceableDemandM3: "35",
  };
  const surveySaved = await workbench.mutate("survey-save", { revision: first.state.revision, values }, context);
  assert.deepEqual(surveySaved.state.values, values);
  const timestamp = surveySaved.state.surveySavedAt;
  assert(timestamp);
  assert.equal(surveySaved.state.savedAt, null);
  assert.equal(surveySaved.surveySources.rainEffectiveReuseM3, "手动填写");
  assert.deepEqual(surveySaved.state.sources, []);
  assert.equal((await workbench.view()).state.surveySavedAt, timestamp);
  assert.equal(surveySaved.calculations.rainSavedWater?.value, 42);
  assert.equal(surveySaved.calculations.rainWaterValue?.value, 168);
  await assert.rejects(workbench.export("docx", context.signal), { code: "ENERGY_NOT_SAVED" });

  const chatId = randomUUID();
  const counts = new Set<string>();
  let sawApplying = false;
  const report = await workbench.mutate("chat", { revision: surveySaved.state.revision, message: reportCommand, chatId }, {
    ...context,
    surveySearch: async () => assert.fail("Ordinary report generation should not turn on web search"),
    ask: reportModel(({ chapter, fields, paragraphs }) => {
      counts.add(chapter.id);
      const progress = workbench.chatProgress(chatId);
      assert.equal(progress?.phase, "model");
      assert.equal(progress.totalChapters, 4);
      if (paragraphs[0]?.id === "p217") {
        assert.equal(String(fields.find(field => field.id === "rainSavedWater")?.value), "42");
        assert.match(paragraphs.find(paragraph => paragraph.id === "p217")?.text ?? "", /\{\{field:rainSavedWater\}\}/u);
      }
    }),
    assertCurrent: async () => { sawApplying = workbench.chatProgress(chatId)?.phase === "applying"; },
  });
  assert.equal(counts.size, 4);
  assert.equal(sawApplying, true);
  assert.equal(workbench.chatProgress(chatId)?.phase, "completed");
  assert.equal(workbench.chatProgress(chatId)?.completedChapters, 4);
  assert.equal(report.state.surveySavedAt, timestamp);
  assert.equal(report.calculations.rainSavedWater?.value, 42);
  assert.match(report.state.messages.at(-1)?.text ?? "", /已按模板整理报告初稿，可在侧栏预览/u);
  assert.equal(Object.keys(report.state.edits).length, 4);

  const saved = await workbench.mutate("save", { revision: report.state.revision, confirm: true }, context);
  assert(saved.state.savedAt);
  assert.equal(saved.state.surveySavedAt, timestamp);
  const exported = await workbench.export("docx", context.signal);
  const xml = parseEnergyXml(strFromU8(unzipSync(exported.bytes)["word/document.xml"]!));
  const paragraphs = Array.from(xml.getElementsByTagNameNS(WORD_NS, "p"), paragraph =>
    Array.from(paragraph.getElementsByTagNameNS(WORD_NS, "t"), node => node.textContent).join("").replace(/\s+/gu, ""));
  assert(paragraphs.some(paragraph => paragraph.includes(project)));
  const rainParagraph = paragraphs.find(paragraph => paragraph.startsWith(reviewed + "设计节水目标"));
  assert.match(rainParagraph ?? "", /预计年节水42m³。/u);
  assert(!paragraphs.some(paragraph => paragraph.includes("{{field:")));
});

test("clears this task's survey values, sources of those values and conflicts while keeping its proposal and files", async hooks => {
  const { account, workspace } = await testWorkspace(hooks);
  const taskId = randomUUID();
  const workbench = new EnergyWorkbench(account, workspace, webRoot, taskId);
  const other = new EnergyWorkbench(account, workspace, webRoot, randomUUID());
  const otherSurvey = await other.mutate("survey-save", { revision: 0, values: { waterM3: "800" } }, context);
  const edits = { p275: "保留已保存的现场核验说明。" };
  const financeValues = { financeLightingConstruction: "49352" };
  const entered = await workbench.mutate("save", {
    revision: 0, values: { projectName: project, waterM3: "1400", electricityCoalFactor: "0.2" }, edits, financeValues,
  }, context);
  const paragraph = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
  const rows = [["数据项", "填写值", "单位"], ["基准年用水量", "1200", "m³"], ["水价", "4", "元/m³"]];
  const table = `<w:tbl>${rows.map(row => `<w:tr>${row.map(value => `<w:tc>${paragraph(value)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
  const document = zipSync({ "word/document.xml": strToU8(
    `<w:document xmlns:w="${WORD_NS}"><w:body>${paragraph("合同能源管理项目调研模板")}${table}</w:body></w:document>`,
  ) });
  const filename = "调研账单.docx";
  const files = [{ name: filename, data: Buffer.from(document).toString("base64") }];
  const imported = await workbench.mutate("import", { revision: entered.state.revision, archiveToLibrary: true, files }, context);
  assert.equal(imported.state.sources[0]?.archivedToLibrary, true);
  assert(imported.state.conflicts.some(item => item.field === "waterM3"));
  assert.equal(imported.surveySources.waterM3, "手动填写");
  assert.equal(imported.surveySources.waterPrice, filename);
  assert.equal(imported.calculations.electricityCoalFactorUsed?.value, 0.2);
  const saved = await workbench.mutate("survey-save", { revision: imported.state.revision }, context);
  assert(saved.state.surveySavedAt);

  await assert.rejects(workbench.mutate("survey-clear", { revision: imported.state.revision }, context), { code: "ENERGY_REVISION" });
  const cleared = await workbench.mutate("survey-clear", { revision: saved.state.revision }, context);
  assert.deepEqual(cleared.state.values, {});
  assert.deepEqual(cleared.surveySources, {});
  assert.deepEqual(cleared.state.conflicts, []);
  assert.equal(cleared.state.surveySavedAt, undefined);
  assert.equal(cleared.calculations.electricityCoalFactorUsed?.value, 0.1229);
  assert.deepEqual(cleared.state.edits, edits);
  assert.deepEqual(cleared.state.financeValues, financeValues);
  assert.deepEqual(cleared.state.sources, saved.state.sources);
  assert.equal((await workbench.libraryList()).items[0]?.name, filename);

  const reopened = await new EnergyWorkbench(account, workspace, webRoot, taskId).view();
  assert.deepEqual(reopened.state, cleared.state);
  assert.deepEqual((await other.view()).state, otherSurvey.state);

  const reimported = await workbench.mutate("import", { revision: reopened.state.revision, files }, context);
  assert.deepEqual(reimported.state.values, { waterM3: "1200", waterPrice: "4" });
  assert.deepEqual(reimported.surveySources, { waterM3: filename, waterPrice: filename });
  assert.deepEqual(reimported.state.sources, saved.state.sources);
  assert.equal((await workbench.libraryList()).items[0]?.name, filename);
});

test("keeps generated report figures linked when the same quote changes in proposal and finance exports", async hooks => {
  const workbench = await testWorkbench(hooks);
  const values = {
    projectName: project, contractYears: "10", contingencyPct: "5",
    lightingInvestment: "0", solarInvestment: "0", monitorInvestment: "200000", heatingInvestment: "0", transformerInvestment: "0",
    rainTotalUnits: "11", rainTankVolume: "1", waterInvestment: "11539",
  };
  const survey = await workbench.mutate("survey-save", { revision: 0, values }, context);
  let attempts = 0;
  const generate = reportModel();
  const report = await workbench.mutate("chat", { revision: survey.state.revision, message: reportCommand }, {
    ...context,
    ask: async (system, payload, limit) => {
      const chapter = payload as ReportPrompt;
      if (chapter.paragraphs[0]?.id !== "p217") return generate(system, payload, limit);
      const paragraph = chapter.paragraphs.find(({ id }) => id === "p217")!;
      assert.match(paragraph.text, /\{\{field:waterInvestmentUsed\}\}/u);
      assert.equal(chapter.fields.find(({ id }) => id === "waterInvestmentUsed")?.value, 11539);
      if (++attempts === 1) return { paragraphs: [{ ...paragraph, text: `雨水回收投资为11539元。${paragraph.text}` }] };
      assert.match(system, /11539.*新增数字或引用缺少依据/u);
      return { paragraphs: [{ ...paragraph, text: reviewed + paragraph.text }] };
    },
  });
  assert.equal(attempts, 2);
  assert.equal(report.calculations.rainTotalVolume?.value, 11);
  assert.equal(report.calculations.waterInvestmentUsed?.value, 11539);
  const saved = await workbench.mutate("save", {
    revision: report.state.revision, values: { ...report.state.values, waterInvestment: "11000" }, confirm: true,
  }, context);
  assert.equal(saved.calculations.waterInvestmentUsed?.value, 11000);
  assert.deepEqual(saved.state.edits.p217, report.state.edits.p217);

  const [proposal, finance] = await Promise.all([
    workbench.export("docx", context.signal), workbench.export("docx", context.signal, "finance"),
  ]);
  const xml = (bytes: Uint8Array) => parseEnergyXml(strFromU8(unzipSync(bytes)["word/document.xml"]!));
  const rows = (document: Document, label: string) => Array.from(document.getElementsByTagNameNS(WORD_NS, "tr"))
    .map(row => wordChildren(row, "tc").map(cell => cell.textContent?.replace(/[\s,]/gu, "")))
    .filter(row => row[0] === label);
  const proposalDoc = xml(proposal.bytes);
  const rainParagraph = Array.from(proposalDoc.getElementsByTagNameNS(WORD_NS, "p"), node => node.textContent ?? "")
    .find(text => text.startsWith(reviewed + "设计节水目标"));
  assert.match(rainParagraph ?? "", /雨水回收投资11,?000(?:\.00)?元/u);
  const proposalAmounts = rows(proposalDoc, "雨水回收节水").map(row => Number(row[row.length === 4 ? 2 : 6]));
  assert.deepEqual(proposalAmounts, [11000, 11000]);
  assert.ok(rows(xml(finance.bytes), "雨水回收投资").some(row => row.some(cell => Number(cell) === 11000)));
});

test("generates directly from a structured survey uploaded through the chat path", async hooks => {
  const workbench = await testWorkbench(hooks);
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const rows = [
    ["数据项", "填写值", "单位", "数据来源", "字段编号"],
    ["项目名称", project, "", "业主资料", "projectName"],
    ["基准年用水量", "1400", "m³", "基准年水费账单", "waterM3"],
    ["雨水回收目标节水率", "3", "%", "方案测算", "waterTargetPct"],
    ["年有效雨水回用量", "30", "m³", "雨水计量记录", "rainEffectiveReuseM3"],
    ["年可替代自来水需求", "35", "m³", "用水需求台账", "rainReplaceableDemandM3"],
  ];
  const tables = rows.map(row => `<w:tr>${row.map(value => `<w:tc>${paragraph(value)}</w:tc>`).join("")}</w:tr>`).join("");
  const xml = `<w:document xmlns:w="${WORD_NS}"><w:body>${paragraph("合同能源管理项目调研模板")}${paragraph("办公楼合同能源管理调研填报表")}<w:tbl>${tables}</w:tbl></w:body></w:document>`;
  const document = zipSync({ "word/document.xml": strToU8(xml) });
  const imported = await workbench.mutate("import", { revision: 0, files: [{
    name: "调研报告.docx", data: Buffer.from(document).toString("base64"),
  }] }, context);
  assert.equal(imported.state.sources[0]?.status, "processed");
  assert.equal(imported.state.values.projectName, project);
  assert.equal(imported.calculations.rainSavedWater?.value, 42);

  const report = await workbench.mutate("chat", { revision: imported.state.revision, message: reportCommand }, {
    ...context,
    ask: reportModel(({ paragraphs, fields }) => {
      if (paragraphs[0]?.id === "p217") assert.equal(fields.find(field => field.id === "rainSavedWater")?.value, 42);
    }),
  });
  assert.equal(report.calculations.rainSavedWater?.value, 42);
  assert.match(report.state.messages.at(-1)?.text ?? "", /报告初稿，可在侧栏预览/u);
  assert.equal(Object.keys(report.state.edits).length, 4);
});

test("imports audit report chapters independently and keeps original evidence in the conflict review", async hooks => {
  const workbench = await testWorkbench(hooks);
  const overview = `项目名称为${project}，审计范围为整个办公楼。`;
  const waterRow = "| 基准年用水量 | 1400 | m³ |";
  const otherWaterRow = "| 基准年用水量 | 1500 | m³ |";
  const report = [
    "# 办公楼能源审计报告", "## 目录", "1 项目概况 ...... 12", "2 能源消费 ...... 27", "3 用水系统 ...... 32",
    "## 1 项目概况", overview,
    "## 2 能源消费", "基准年度购买电量为 85000 kWh。",
    "## 3 用水系统", "| 数据项 | 数值 | 单位 |", "| --- | --- | --- |", waterRow, otherWaterRow,
    "## 4 审计单位资质", "此处为审计机构的人员资质和联系信息。",
  ].join("\n");
  const observed: string[] = [];
  const imported = await workbench.mutate("import", { revision: 0, files: [{
    name: "审计报告.md", data: Buffer.from(report).toString("base64"),
  }] }, {
    ...context,
    ask: async (system, payload) => {
      const { chapter, evidence } = payload as { chapter: string; evidence: string };
      assert.match(system, /单个章节/u);
      assert.doesNotMatch(evidence, /单位资质|\.\.\.\.\.\./u);
      observed.push(chapter);
      if (evidence.includes(waterRow)) return { facts: [
        { field: "waterM3", value: 1400, unit: "m³", quote: waterRow },
        { field: "waterM3", value: 1500, unit: "m³", quote: otherWaterRow },
        { field: "waterM3", value: 140, unit: "m³", quote: waterRow },
        { field: "waterM3", value: 2000, unit: "m³", quote: "基准年用水量为 2000 m³。" },
      ] };
      if (evidence.includes(overview)) return { facts: [{ field: "projectName", value: project, quote: overview }] };
      return { facts: [] };
    },
  });
  assert.equal(imported.state.sources[0]?.status, "processed");
  assert.equal(observed.length, 3);
  assert.equal(imported.state.values.projectName, project);
  assert.equal(imported.state.values.waterM3, "1400");
  const conflict = imported.state.conflicts.find(item => item.field === "waterM3");
  assert.deepEqual(conflict?.options.map(item => item.value), ["1400", "1500"]);
  assert(conflict?.options[0]?.source.includes(waterRow));
  assert(conflict?.options[1]?.source.includes(otherWaterRow));
});

test("imports and archives the three-column survey by full field label without invoking the model", async hooks => {
  const workbench = await testWorkbench(hooks);
  const paragraph = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
  const table = (rows: string[][]) => `<w:tbl>${rows.map(row => `<w:tr>${row.map(value => `<w:tc>${paragraph(value)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
  const rows = table([
    ["数据项", "填写值", "单位"],
    ["项目名称", project, ""],
    ["基准年用水量", "1400", "m³"],
    ["水价", "4", "元/m³"],
    ["雨水回收目标节水率", "3", "%"],
    ["年有效雨水回用量", "30", "立方米"],
    ["年可替代自来水需求", "35", "m³"],
    ["近三年（第1年）用电量", "148200", "kWh"],
    ["近三年（第2年）账单用电量", "14.3726", "万kWh"],
    ["近三年（第3年）账单用电量", "136451", "kWh"],
    ["近三年（第1年）电费", "102147.82", "元"],
    ["近三年（第2年）电费", "96520.22", "元"],
    ["近三年（第3年）电费", "93028.11", "元"],
    ["近三年(第１年)账单用水量", "2250", "m³"],
    ["近三年（第2年）用水量", "1440", "m³"],
    ["近三年（第3年）用水量", "0.4025", "万m³"],
    ["近三年（第1年）水费", "12375.00", "元"],
    ["近三年（第2年）水费", "7920.00", "元"],
    ["近三年（第3年）水费", "22137.00", "元"],
    ["近三年账单用水量", "9100", "m³"],
    ["上一完整年度用水量", "1300 m³", "kWh"],
    ["雨水回收年节水量", "9000", "m³"],
  ]);
  const other = table([["数据项", "示例值", "单位"], ["绿化用水量", "901", "m³"]]);
  const word = (title: string) => zipSync({ "word/document.xml": strToU8(
    `<w:document xmlns:w="${WORD_NS}"><w:body>${paragraph(title)}${paragraph("表 3-2 雨水回用与节水测算")}${rows}${other}</w:body></w:document>`,
  ) });
  const file = { name: "三列调研模板.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
  const generic = await extractEnergySourceContent({ ...file, bytes: word("办公楼能源审计报告") });
  assert.equal(generic.officeSurveyText, undefined);
  assert.match(generic.text, /基准年用水量\t1400\tm³/u);

  let modelCalls = 0;
  const imported = await workbench.mutate("import", { revision: 0, archiveToLibrary: true, files: [{ ...file,
    data: Buffer.from(word("合同能源管理项目调研模板")).toString("base64"),
  }] }, { ...context, ask: async () => { modelCalls++; return {}; } });
  assert.equal(modelCalls, 0);
  assert.equal(imported.state.sources[0]?.status, "processed");
  assert.match(imported.state.sources[0]?.detail ?? "", /已跳过 3 条/u);
  assert.equal(imported.state.values.projectName, project);
  assert.deepEqual([1, 2, 3].map(index => imported.state.values[`historyElectricityKwh${index}`]), ["148200", "143726", "136451"]);
  assert.deepEqual([1, 2, 3].map(index => imported.state.values[`historyWaterM3${index}`]), ["2250", "1440", "4025"]);
  assert.equal(imported.state.values.historyElectricity1, undefined);
  assert.equal(imported.state.values.historyWater2, undefined);
  assert.equal(imported.calculations.weightedElectricityPrice?.value, (102147.82 + 96520.22 + 93028.11) / 428377);
  assert.equal(imported.calculations.weightedWaterPrice?.value, 42432 / 7715);
  assert.equal(imported.state.values.previousYearWaterM3, undefined);
  assert.equal(imported.state.values.greenWaterM3, undefined);
  assert.equal(imported.calculations.rainSavedWater?.value, 42);
  assert.equal(imported.calculations.rainWaterValue?.value, 168);
  const graph = await workbench.libraryGraph({ formulaId: "rainWaterValue" });
  const designRate = graph.parameters.find(parameter => parameter.id === "waterTargetPct");
  assert(designRate?.sources.some(source => source.name === file.name && source.locator === "表 3-2"));
  assert(!graph.parameters.some(parameter => ["rainEffectiveReuseM3", "rainReplaceableDemandM3"].includes(parameter.id)));
  const priceGraph = await workbench.libraryGraph({ formulaId: "weightedElectricityPrice" });
  assert(priceGraph.parameters.find(parameter => parameter.id === "historyElectricityKwh1")?.sources.some(source => source.name === file.name));
  const report = await workbench.mutate("chat", { revision: imported.state.revision, message: reportCommand }, {
    ...context,
    ask: reportModel(({ paragraphs, fields }) => {
      if (paragraphs[0]?.id === "p217") assert.equal(fields.find(field => field.id === "rainSavedWater")?.value, 42);
    }),
  });
  assert.equal(report.calculations.rainWaterValue?.value, 168);
  assert.match(report.state.messages.at(-1)?.text ?? "", /报告初稿，可在侧栏预览/u);
  await workbench.mutate("save", { revision: report.state.revision, confirm: true }, context);
  const proposal = await workbench.export("docx", context.signal);
  const docText = Array.from(parseEnergyXml(strFromU8(unzipSync(proposal.bytes)["word/document.xml"]!)).getElementsByTagNameNS(WORD_NS, "t"))
    .map(node => node.textContent).join("");
  assert.match(docText, /148200.*143726.*136451/u);
  assert.match(docText, /0\.680933.*5\.499935/u);

  const ambiguous = extractOfficeSurveyFacts("相同名称\t12\tm³", [
    { id: "periodOne", label: "相同名称", unit: "m³" },
    { id: "periodTwo", label: "相同名称", unit: "m³" },
  ]);
  assert.deepEqual(ambiguous, { facts: [], skipped: 1 });
});

test("retired quick generation leaves the standard report and stored survey unchanged", async hooks => {
  const workbench = await testWorkbench(hooks);
  const contextWithModel = {
    ...context,
    ask: async () => { throw new Error("unexpected model request"); },
    surveySearch: async () => { throw new Error("unexpected survey search"); },
  };
  await assert.rejects(workbench.mutate("chat", { revision: 0, message: reportCommand }, contextWithModel), { code: "ENERGY_REPORT_SOURCES" });
  await assert.rejects(workbench.mutate("chat", {
    revision: 0, message: reportCommand, quick: { values: { projectName: project }, webSearch: true },
  }, contextWithModel), { status: 410, code: "ENERGY_PROJECT_RETIRED" });
  const unchanged = await workbench.view();
  assert.equal(unchanged.state.revision, 0);
  assert.deepEqual(unchanged.state.values, {});
});

test("persists explicit web backfill with its source and preserves field values during read-only questions", async hooks => {
  const workbench = await testWorkbench(hooks);
  const saved = await workbench.mutate("survey-save", { revision: 0, values: { projectName: project } }, context);
  const addressReply = { values: { projectAddress: address }, sources: [addressSource], reply: "已核验项目地址。" };
  const lookedUp = await workbench.mutate("chat", {
    revision: saved.state.revision, message: "只联网查询项目地点，无需回填",
  }, { ...context, ask: reportModel(), surveySearch: async () => addressReply });
  assert.equal(lookedUp.chatMode, "query");
  assert.equal(lookedUp.state.values.projectAddress, undefined);
  assert.equal(lookedUp.state.surveySavedAt, saved.state.surveySavedAt);
  assert.match(lookedUp.state.messages.at(-1)?.text ?? "", /中心路18号/u);

  const filled = await workbench.mutate("chat", {
    revision: lookedUp.state.revision, message: "联网查询并补齐调研报告中的项目地点",
  }, { ...context, ask: reportModel(), surveySearch: async () => ({
    ...addressReply,
    values: { ...addressReply.values, projectName: "其他办公楼" },
    sources: [...addressReply.sources, { ...addressSource, field: "projectName", label: "项目名称", value: "其他办公楼" }],
  }) });
  assert.equal(filled.chatMode, "survey-search");
  assert.equal(filled.state.values.projectName, project);
  assert.equal(filled.state.surveySavedAt, undefined);
  assert.deepEqual(filled.state.messages.at(-1)?.links, [{ title: addressSource.title, url: addressSource.url }]);
  const persisted = await workbench.view();
  assert.equal(persisted.state.values.projectAddress, address);
  assert.match(persisted.surveySources.projectAddress ?? "", /办公楼采购公告.*example\.gov\.cn/u);

  const read = await workbench.mutate("chat", {
    revision: persisted.state.revision, message: "只读查询项目位置", values: { projectName: "误提交的草稿" },
  }, { ...context, ask: async system => {
    assert.match(system, /只读查询助手/u);
    return { reply: "项目位置已核对。", fields: [{ id: "projectName", value: "其他项目" }] };
  } });
  assert.equal(read.chatMode, "query");
  assert.deepEqual(read.state.values, filled.state.values);
  assert.equal(read.surveySources.projectAddress, persisted.surveySources.projectAddress);
});

test("a model failure rolls back survey changes and preserves previous report state", async hooks => {
  const workbench = await testWorkbench(hooks);
  const saved = await workbench.mutate("survey-save", { revision: 0, values: { projectName: project } }, context);
  const chatId = randomUUID();
  await assert.rejects(workbench.mutate("chat", {
    revision: saved.state.revision, message: reportCommand, chatId,
    values: { projectName: "网络不可用测试项目" },
  }, {
    ...context,
    ask: async () => { throw new Error("测试模型未连接"); },
  }), { code: "ENERGY_REPORT_GENERATION", message: /生成失败.*测试模型未连接/u });
  const unchanged = await workbench.view();
  assert.deepEqual(unchanged.state, saved.state);
  assert.equal(workbench.chatProgress(chatId)?.phase, "failed");
});
