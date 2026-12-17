import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { read, utils } from "xlsx";
import type { JevDecisionRequest } from "../services/jev/openRouterJev.js";
import type { DecisionBackend } from "./decision-layer.js";
import { approveOfficeDatabaseBaseline } from "./office-database-baseline.js";
import { exportOfficePortfolioBundle, type OfficePortfolioSettlementFeedback } from "./office-portfolio-export.js";
import { OfficePortfolioReview } from "./office-portfolio-review.js";
import { baselineConsumptionIssues } from "./office-portfolio-finance.js";
import { enumeratePortfolioCandidates } from "./portfolio.js";
import { buildEnergyTierCoefficientTable } from "./tier-coefficients.js";

const finance = { analysisYears: 10, discountRatePct: 6 };
const ctx = { actor: "审定工程师" };
const actual = (source: string) => ({ source, date: "2026-01-05", kind: "actual" });
const source = {
  revision: 3,
  values: { projectName: "办公楼验收项目", facilityUse: "公共办公", buildingArea: "1200", baselineYear: "2025", electricityKwh: "120000", waterM3: "2400",
    electricityPrice: "0.8", electricityCarbonFactor: "0.6", solarRoofArea: "100", companySharePct: "40", contractYears: "10", companyInvestment: "100" },
  provenance: {}, conflicts: [],
};
const lock = { revision: source.revision, enabledDirections: ["lighting"], reviewer: "签认工程师", boundary: "办公楼总表",
  periodStart: "2025-01-01", periodEnd: "2025-12-31", evidence: {
    buildingArea: actual("A-1"), baselineYear: actual("A-2"), electricityKwh: actual("A-3"), waterM3: actual("A-4"), electricityPrice: actual("PRICE-1"),
    electricityCarbonFactor: actual("CARBON-1"), solarRoofArea: { ...actual("DEMO-ROOF"), kind: "demo" },
    companySharePct: actual("SIGNED-CONTRACT"), contractYears: actual("SIGNED-CONTRACT"), companyInvestment: actual("SIGNED-CONTRACT"),
  } };

async function setup(secondTierWatts = 28, contractMode?: string) {
  const workspace = await mkdtemp(path.join(await realpath(os.tmpdir()), "ccagent-scheme-review-"));
  const service = new OfficePortfolioReview(workspace);
  const baseline = approveOfficeDatabaseBaseline(
    contractMode ? { ...source, values: { ...source.values, contractMode } } : source,
    contractMode ? { ...lock, evidence: { ...lock.evidence, contractMode: actual("SIGNED-CONTRACT-TYPE") } } : lock, "2026-02-01T00:00:00.000Z");
  const coefficientTable = await buildEnergyTierCoefficientTable({ baseline, finance, tiers: [
    { id: "LIGHT-1", name: "走廊照明", measureId: "lighting", basis: "approved_design", sourceIds: ["QUOTE-LIGHT-1"], annualOperatingCost: 10,
      inputs: { baselineKwh: 2000, installationUnitCost: 35, groups: [{ id: "g1", name: "走廊", beforeW: 40, count: 10, candidates: [
        { id: "led", name: "高效灯", afterW: 18, unitCost: 50, quantity: 2 },
      ] }] } },
    { id: "LIGHT-2", name: "重点区域照明", measureId: "lighting", basis: "approved_design", sourceIds: ["QUOTE-LIGHT-2"], annualOperatingCost: 10,
      inputs: { baselineKwh: 2000, installationUnitCost: 35, groups: [{ id: "g1", name: "走廊", beforeW: 40, count: 10, candidates: [
        { id: "led", name: "高效灯", afterW: secondTierWatts, unitCost: 45, quantity: 3 },
      ] }] } },
  ] });
  const portfolio = { finance, tiers: coefficientTable.portfolioTiers, constraints: { budget: 600, maxPaybackYears: 10, requiredMeasures: ["lighting"] } };
  assert.ok(coefficientTable.rows.every(item => item.status === "confirmed"), JSON.stringify(coefficientTable.rows));
  return { service, baseline, coefficientTable, portfolio, dispose: () => rm(workspace, { recursive: true, force: true }) };
}

test("signed review checks positive gas savings against the approved gas meter", async () => {
  const { baseline, portfolio, dispose } = await setup();
  try {
    const gasBaseline = (gasM3: number) => approveOfficeDatabaseBaseline(
      { ...source, values: { ...source.values, gasM3: String(gasM3) } },
      { ...lock, evidence: { ...lock.evidence, gasM3: actual("GAS-METER") } }, "2026-02-01T00:00:00.000Z");
    const [candidate] = (await enumeratePortfolioCandidates(portfolio)).candidates;
    assert.ok(candidate);
    const claim = { ...candidate, annualGasSavingM3: 40 };
    assert.match(baselineConsumptionIssues(claim, baseline).join(" "), /缺少基准用气量/);
    for (const limit of [0, 39]) assert.match(baselineConsumptionIssues(claim, gasBaseline(limit)).join(" "), /节气量超过/);
    assert.deepEqual(baselineConsumptionIssues(claim, gasBaseline(40)), []);
    assert.deepEqual(baselineConsumptionIssues({ ...claim, annualGasSavingM3: -1 }, baseline), []);
  } finally { await dispose(); }
});

test("signed entrusted contracts use the entrusted approval path even when an old sharing percentage remains", async () => {
  const { service, baseline, coefficientTable, portfolio, dispose } = await setup(28, "定额能源费用托管模式");
  try {
    const run = await service.create({ portfolio }, baseline, ctx, coefficientTable);
    assert.equal(run.contractType, "entrusted");
    assert.equal(run.coefficientTable.contractType, "entrusted");
    assert.equal(run.coefficientTable.viewpoint, "compliance");
    assert.equal(run.review.preference.orientation, "economy");
    assert.ok(run.review.ranking[0]!.metrics.checks.every(check => check.passed));
    assert.equal(run.review.ranking[0]!.metrics.investment, Math.min(...run.review.ranking.map(candidate => candidate.metrics.investment)));
    await assert.rejects(service.create({ portfolio, contractType: "shared" }, baseline, ctx, coefficientTable),
      { code: "ENERGY_PORTFOLIO_REVIEW_CONTRACT", message: /签认基线.*能源费用托管.*节能效益分享/u });
    const preferred = await service.create({ portfolio, preference: { orientation: "carbon" } }, baseline, ctx, coefficientTable);
    assert.equal(preferred.review.preference.orientation, "carbon");
    const approve = { id: run.id, revision: run.revision, candidateId: run.review.ranking[0]!.id, reason: "现场技术审定" };
    await assert.rejects(service.approve({ ...approve, contract: { companySharePct: 40, sourceId: "SIGNED-CONTRACT" } }, baseline, ctx),
      { code: "ENERGY_PORTFOLIO_REVIEW_CONTRACT" });
    const accepted = await service.approve({ ...approve, contractType: "entrusted" }, baseline, ctx);
    assert.equal(accepted.contractType, "entrusted");
    assert.equal(accepted.approval?.scope, "technical");
    assert.equal(accepted.approval?.contract, undefined);
    assert.equal((await service.list()).find(item => item.id === accepted.id)?.contractType, "entrusted");
  } finally { await dispose(); }
});

test("mixed signed contract text stays pending while a legacy signed sharing percentage remains usable", async () => {
  const legacy = await setup();
  const mixed = await setup(28, "能源费用托管或节能效益分享");
  try {
    const old = await legacy.service.create({ portfolio: legacy.portfolio }, legacy.baseline, ctx, legacy.coefficientTable);
    assert.equal(old.contractType, "shared");
    assert.equal(old.coefficientTable.viewpoint, "value");
    assert.equal(old.review.preference.orientation, "npv");
    const run = await mixed.service.create({ portfolio: mixed.portfolio }, mixed.baseline, ctx, mixed.coefficientTable);
    assert.equal(run.contractType, undefined);
    const approval = { id: run.id, revision: run.revision, candidateId: run.review.ranking[0]!.id, reason: "仅审定技术方案" };
    await assert.rejects(mixed.service.approve({ ...approval, contractType: "shared" }, mixed.baseline, ctx),
      { code: "ENERGY_PORTFOLIO_REVIEW_CONTRACT", message: /无法确定测算口径/u });
    const approved = await mixed.service.approve(approval, mixed.baseline, ctx);
    assert.equal(approved.contractType, undefined);
    assert.equal(approved.approval?.contract, undefined);
  } finally { await Promise.all([legacy.dispose(), mixed.dispose()]); }
});

test("persists the advisory decision and preserves an engineer's independent choice", async () => {
  // The second tier saves more electricity, while the first is cheaper.
  const { service, baseline, coefficientTable, portfolio, dispose } = await setup(4);
  try {
    const run = await service.create({ portfolio }, baseline, ctx, coefficientTable);
    const decision = run.review.decision;
    assert.ok(decision && decision.status === "evaluated");
    assert.equal(decision.scope, "technical");
    assert.equal(decision.eligibleCount, 2);
    assert.equal(decision.evaluatedCount, 2);
    assert.equal(decision.result.calibrated, false);
    assert.equal(decision.result.gate.autoRecommend, false);
    assert.equal(run.approval, undefined);
    assert.deepEqual((await service.read(run.id)).review.decision, decision);

    const other = run.review.ranking.find(candidate => candidate.id !== decision.result.choice);
    assert.ok(other);
    const approved = await service.approve({
      id: run.id, revision: run.revision, candidateId: other.id, reason: "根据现场施工安排选择另一组合。",
    }, baseline, ctx);
    assert.equal(approved.approval?.candidateId, other.id);
    assert.deepEqual(approved.review.decision, decision);
    assert.deepEqual((await service.read(run.id)).review.decision, decision);
    const bundle = unzipSync(exportOfficePortfolioBundle(approved).bytes);
    const word = unzipSync(Object.entries(bundle).find(([name]) => name.endsWith(".docx"))![1]);
    const document = strFromU8(word["word/document.xml"]!);
    assert.ok(document.includes("综合偏好建议 " + decision.result.choice));
    assert.ok(document.includes("工程师定案 " + other.id));
    const excel = read(Object.entries(bundle).find(([name]) => name.endsWith(".xlsx"))![1], { type: "array" });
    const rows = utils.sheet_to_json<(string | number)[]>(excel.Sheets["比选矩阵表"]!, { header: 1 });
    assert.ok(String(rows.find(row => row[0] === "综合偏好建议")?.[1]).startsWith(decision.result.choice + " · "));
    assert.deepEqual(rows.find(row => row[0] === "工程师定案"), ["工程师定案", other.id]);

    const risks = portfolio.tiers.map(tier => ({
      id: `R-${tier.id}`, tierId: tier.id, level: "blocking", reason: "尚未核定施工接入条件。",
    }));
    const blocked = await service.create({ portfolio, risks }, baseline, ctx, coefficientTable);
    assert.equal(blocked.review.ranking.length, 2);
    const unavailable = blocked.review.decision;
    assert.ok(unavailable && unavailable.status === "unavailable");
    assert.equal(unavailable.scope, "technical");
    assert.equal(unavailable.eligibleCount, 0);
    assert.equal(unavailable.evaluatedCount, 0);
  } finally { await dispose(); }
});

test("calls Jev only on request, excludes project text, and handles provider failure or cancellation", async () => {
  const { service, baseline, coefficientTable, portfolio, dispose } = await setup(4);
  try {
    const projectName = "项目名仅供本地保存";
    const risks = [{ id: "R1", tierId: "LIGHT-1", level: "medium", reason: "现场风险说明仅供本地保存", sourceId: "PRIVATE-REPORT" }];
    const input = { portfolio, projectName, risks };
    const requests: JevDecisionRequest[] = [];
    const jevBackend: DecisionBackend = {
      kind: "jev",
      calibrated: false,
      async decide(request) {
        requests.push(request);
        return { model: "test-jev", answers: {
          best_scheme: { type: "choice", choice: "C2", probabilities: { C1: 0.1, C2: 0.9 }, confidence: 0.9 },
          score_C1: { type: "score", score: 6 },
          score_C2: { type: "score", score: 9 },
          accepts_C2: { type: "noul", noul: 0.75 },
        } };
      },
    };
    const local = await service.create(input, baseline, { ...ctx, jevBackend }, coefficientTable);
    assert.equal(requests.length, 0);
    assert.ok(local.review.decision && local.review.decision.status === "evaluated");
    assert.equal(local.review.decision.result.backend, "rule");

    const remoteInput = { ...input, decisionBackend: "jev" };
    const remote = await service.create(remoteInput, baseline, { ...ctx, jevBackend }, coefficientTable);
    assert.equal(requests.length, 1);
    const request = requests[0]!;
    const choice = request.questions.best_scheme;
    assert.ok(choice && choice.type === "choice");
    assert.deepEqual(Object.keys(choice.criteria).sort(), ["C1", "C2"]);
    const payload = JSON.stringify(request);
    for (const privateText of [projectName, ctx.actor, lock.boundary, risks[0]!.reason, risks[0]!.sourceId, "LIGHT-1", "走廊照明", "重点区域照明", "QUOTE-LIGHT-1"]) {
      assert.equal(payload.includes(privateText), false, privateText);
    }
    assert.ok(remote.review.decision && remote.review.decision.status === "evaluated");
    assert.equal(remote.review.decision.result.backend, "jev");
    assert.equal(remote.review.decision.result.model, "test-jev");
    assert.equal(remote.review.decision.result.choice, "C2");
    assert.equal(remote.review.decision.result.acceptanceProbability, 0.75);
    assert.equal(remote.review.decision.result.gate.autoRecommend, false);
    assert.equal(remote.approval, undefined);
    assert.deepEqual(remote.review.ranking, local.review.ranking);

    const failed = await service.create(remoteInput, baseline, { ...ctx, jevBackend: {
      ...jevBackend, async decide() { throw new Error("fixture provider down"); },
    } }, coefficientTable);
    assert.ok(failed.review.decision && failed.review.decision.status === "evaluated");
    assert.equal(failed.review.decision.fallback, "jev_unavailable");
    assert.deepEqual(failed.review.decision.result, local.review.decision.result);

    const cancellation = new AbortController();
    const before = await service.list();
    await assert.rejects(() => service.create(remoteInput, baseline, { ...ctx, signal: cancellation.signal, jevBackend: {
      ...jevBackend, async decide(_request, signal) {
        assert.equal(signal, cancellation.signal);
        cancellation.abort(new Error("fixture cancelled"));
        signal?.throwIfAborted();
        throw new Error("expected cancellation");
      },
    } }, coefficientTable), /fixture cancelled/u);
    assert.deepEqual(await service.list(), before);
  } finally { await dispose(); }
});

test("persists signed solver output, prevents stale or automatic approval and retains manual resolution evidence", async () => {
  const { service, baseline, coefficientTable, portfolio, dispose } = await setup();
  try {
    const risks = [{ id: "R1", tierId: "LIGHT-1", level: "blocking", reason: "配电接入复核待确认", sourceId: "SITE-REPORT" }];
    const run = await service.create({ portfolio, risks }, baseline, ctx, coefficientTable);
    assert.equal(run.review.gate, "human_review");
    assert.equal(run.review.mode, "rule");
    assert.equal(run.approval, undefined);
    await assert.rejects(() => service.create({ portfolio: { ...portfolio, tiers: portfolio.tiers.map(item => ({ ...item, investment: 1 })) } },
      baseline, ctx, coefficientTable), { code: "ENERGY_PORTFOLIO_REVIEW_COEFFICIENTS" });
    assert.throws(() => exportOfficePortfolioBundle(run), { code: "ENERGY_PORTFOLIO_EXPORT_REVIEW" });
    const preferred = run.review.ranking.find(item => item.metrics.tierIds.includes("LIGHT-1"));
    assert.ok(preferred);
    const decision = { id: run.id, revision: run.revision, candidateId: preferred.id, reason: "核定预算和接入条件后采用。" };
    await assert.rejects(() => service.approve(decision, { ...baseline, version: baseline.version + 1 }, ctx), { code: "ENERGY_PORTFOLIO_REVIEW_BASELINE" });
    await assert.rejects(() => service.approve(decision, baseline, ctx), { code: "ENERGY_PORTFOLIO_REVIEW_RISK" });
    const form = { ...decision, riskResolutions: [{ riskId: "R1", reason: "配电工程师已复核容量。", sourceId: "FIELD-QC" }] };
    const results = await Promise.allSettled([service.approve(form, baseline, ctx), service.approve(form, baseline, ctx)]);
    assert.equal(results.filter(item => item.status === "fulfilled").length, 1);
    const approved = await service.read(run.id);
    assert.equal(approved.revision, 2);
    assert.equal(approved.approval?.reviewer, ctx.actor);
    assert.equal(approved.approval?.riskResolutions[0]?.sourceId, "FIELD-QC");
    assert.equal((await service.list())[0]?.status, "approved");
    await assert.rejects(() => service.approve({ ...decision, revision: approved.revision }, baseline, ctx), { code: "ENERGY_PORTFOLIO_REVIEW_STALE" });
  } finally { await dispose(); }
});

test("joint DOCX and Excel issue use the same approved investment, NPV, sources and benefit sharing", async () => {
  const { service, baseline, coefficientTable, portfolio, dispose } = await setup();
  try {
    const run = await service.create({ portfolio }, baseline, ctx, coefficientTable);
    const candidate = run.review.ranking.find(item => item.metrics.tierIds.includes("LIGHT-1"))!;
    const approved = await service.approve({ id: run.id, revision: run.revision, candidateId: candidate.id, reason: "采用熟悉的走廊改造施工方式。" }, baseline, ctx);
    assert.equal(approved.approval?.contract?.sourceId, "SIGNED-CONTRACT");
    const bundle = exportOfficePortfolioBundle(await service.read(run.id));
    const files = unzipSync(bundle.bytes);
    const excel = read(Object.entries(files).find(([name]) => name.endsWith(".xlsx"))![1], { type: "array" });
    assert.deepEqual(excel.SheetNames, ["系数表", "比选矩阵表", "投资估算表", "敏感性分析表", "效益分享测算表"]);
    const grid = (name: string) => utils.sheet_to_json<(string | number | null)[]>(excel.Sheets[name]!, { header: 1, defval: null });
    const coefficient = grid("系数表").find(row => row[0] === "LIGHT-1")!;
    const matrix = grid("比选矩阵表").find(row => row[0] === candidate.id)!;
    const investment = grid("投资估算表").find(row => row[1] === "合计")!;
    const sharing = grid("效益分享测算表").find(row => row[0] === 1)!;
    assert.equal(coefficient[2], 170);
    assert.equal(coefficient[2], matrix[3]);
    assert.equal(matrix[3], investment[4]);
    assert.equal(matrix[11], coefficient[11]);
    assert.match(String(matrix[19]), /QUOTE-LIGHT-1/u);
    assert.equal(Math.round((Number(sharing[8]) + Number(sharing[9])) * 100), Math.round(Number(sharing[5]) * 100));
    assert.equal(sharing[12], null);
    const word = unzipSync(Object.entries(files).find(([name]) => name.endsWith(".docx"))![1]);
    const document = strFromU8(word["word/document.xml"]!);
    assert.match(document, /附录 C 决策记录/u);
    assert.match(document, /QUOTE-LIGHT-1/u);
    assert.match(document, /采用熟悉的走廊改造施工方式/u);
    assert.match(document, /总投资（元）170/u);
    assert.match(strFromU8(word["word/footer1.xml"]!), /演示量级/u);
    const manifest = JSON.parse(strFromU8(Object.entries(files).find(([name]) => name.endsWith(".json"))![1]));
    assert.equal(manifest.reviewFingerprint, approved.fingerprint);
    assert.equal(manifest.baselineFingerprint, baseline.fingerprint);
    assert.equal(manifest.investment, matrix[3]);
    assert.equal(manifest.npv, matrix[11]);

    const feedback: OfficePortfolioSettlementFeedback = { id: "MV-1", version: 2, fingerprint: "c".repeat(64), schemeId: approved.id,
      schemeFingerprint: approved.fingerprint, baselineVersion: baseline.version, periodStart: "2026-01-01", periodEnd: "2026-03-31",
      approval: { reviewer: "核验工程师", reason: "核对实测账单", approvedAt: "2026-04-05T00:00:00Z" }, sourceIds: ["ACTUAL-POWER", "ACTUAL-COST"],
      plannedInvestment: candidate.metrics.investment, plannedAnnualNetBenefit: candidate.metrics.annualNetBenefit,
      actualInvestment: { amount: 165, sourceId: "ACTUAL-COST" }, investmentVariance: -5, settledNetBenefit: 90,
      measuredPeriodSavings: [{ commodity: "electricity", unit: "kWh", quantity: 126, sourceIds: ["ACTUAL-POWER"] }],
      settlement: { grossBenefit: 100, netBenefit: 90, serviceProviderBenefit: 36, customerBenefit: 54, retainedDeficit: 0 } };
    const audited = unzipSync(exportOfficePortfolioBundle(approved, [feedback]).bytes);
    const actualWorkbook = read(Object.entries(audited).find(([name]) => name.endsWith(".xlsx"))![1], { type: "array" });
    const actualRows = utils.sheet_to_json<(string | number | null)[]>(actualWorkbook.Sheets["效益分享测算表"]!, { header: 1, defval: null });
    const actualRow = actualRows.find(row => row[0] === "签认运行记录")!;
    assert.deepEqual(actualRow.slice(21, 27), [165, 100, 90, 36, 54, 0]);
    assert.equal(actualRow[16], 126);
    assert.equal(actualRow[5], null);
    assert.equal(actualRows.find(row => row[0] === 1)?.[16], null);
    const actualWord = unzipSync(Object.entries(audited).find(([name]) => name.endsWith(".docx"))![1]);
    assert.match(strFromU8(actualWord["word/document.xml"]!), /附录 D 签认实施核验与结算/u);
    assert.match(strFromU8(actualWord["word/document.xml"]!), /ACTUAL-POWER/u);
    const actualManifest = JSON.parse(strFromU8(Object.entries(audited).find(([name]) => name.endsWith(".json"))![1]));
    assert.equal(actualManifest.settlementVersions[0].fingerprint, feedback.fingerprint);
    const receipt = actualManifest.files.find((name:string)=>name.endsWith("结算单.docx"));
    assert.ok(receipt && actualManifest.fileFingerprints[receipt]);
    const receiptText=strFromU8(unzipSync(audited[receipt]!)["word/document.xml"]!);
    assert.match(receiptText,/ACTUAL-POWER/);
    assert.match(receiptText,/36\.00 元/);
    assert.equal(actualManifest.reviewFingerprint, approved.fingerprint);
    assert.throws(() => exportOfficePortfolioBundle(approved, [{ ...feedback, schemeFingerprint: "0".repeat(64) }]), { code: "ENERGY_PORTFOLIO_EXPORT_MV" });
    assert.throws(() => exportOfficePortfolioBundle(approved, [{ ...feedback, settlement: { ...feedback.settlement!, customerBenefit: 1 } }]), { code: "ENERGY_PORTFOLIO_EXPORT_MV" });
    assert.throws(() => exportOfficePortfolioBundle(approved, [feedback, { ...feedback, id: "MV-2" }]), { code: "ENERGY_PORTFOLIO_EXPORT_MV" });
  } finally { await dispose(); }
});
