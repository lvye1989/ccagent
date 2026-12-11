import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { read, utils } from "xlsx";
import { approveOfficeDatabaseBaseline, buildOfficeDatabaseBaseline } from "./office-database-baseline.js";
import { exportOfficePortfolioBundle } from "./office-portfolio-export.js";
import { OfficeProjectExecution } from "./office-project-execution.js";

const evidence = (source: string) => ({ source, date: "2026-01-05", kind: "actual" });
const survey = { revision: 1, provenance: {}, conflicts: [], values: { projectName: "联合出件办公楼", facilityUse: "公共办公", buildingArea: "1200",
  baselineYear: "2025", electricityKwh: "120000", waterM3: "2400", electricityPrice: "0.8", electricityCarbonFactor: "0.6" } };
const signed = { revision: 1, reviewer: "基线工程师", boundary: "办公楼供电和水费总表，排除出租空间", periodStart: "2025-01-01", periodEnd: "2025-12-31",
  enabledDirections: ["lighting"], evidence: { buildingArea: evidence("AREA"), baselineYear: evidence("P-2025"), electricityKwh: evidence("ENERGY-BILL"),
    waterM3: evidence("WATER-BILL"), electricityPrice: evidence("POWER-TARIFF"), electricityCarbonFactor: evidence("GRID-FACTOR") } };
const baseline = approveOfficeDatabaseBaseline(survey, signed, "2026-01-05T12:00:00.000Z");
const portfolioRequest = {
  baselineVersion: baseline.version, baselineFingerprint: baseline.fingerprint, finance: { analysisYears: 10, discountRatePct: 6 },
  constraints: { budget: 2000, requiredMeasures: ["lighting"], minElectricitySavingKwh: 400 },
  tiers: [{ id: "LED-20", measureId: "lighting", sourceIds: ["LIGHT-AUDIT", "LED-QUOTE"], basis: "approved_design", annualOperatingCost: 12,
    inputs: { baselineKwh: 800, installationUnitCost: 20, groups: [{ id: "g1", name: "办公区", count: 20, beforeW: 40,
      candidates: [{ id: "g1-led", name: "20W LED", afterW: 20, unitCost: 40, quantity: 20 }] }] } }],
  risks: [{ id: "risk-01", tierId: "LED-20", level: "blocking", reason: "样板区照度预审" }],
};

test("approved baseline flows through real tier computation, engineering approval, five-sheet and Word export, and CSV settlement", async () => {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-project-exec-")));
  try {
    const actor = { actor: "运行工程师" };
    let current = buildOfficeDatabaseBaseline({ ...survey, versions: [baseline] });
    const open = () => new OfficeProjectExecution(folder, folder, async () => current);
    let project = open();
    await assert.rejects(project.prepare({ ...portfolioRequest, baselineVersion: baseline.version + 1 }, actor), { code: "ENERGY_EXECUTION_BASELINE" });
    await assert.rejects(project.prepare({ ...portfolioRequest, tiers: [{ ...portfolioRequest.tiers[0], measureId: "solar-pv" }] }, actor),
      { code: "ENERGY_EXECUTION_DIRECTION" });
    const run = await project.prepare(portfolioRequest, actor);
    assert.equal(run.baseline.approvalFingerprint, baseline.approvalFingerprint);
    assert.equal(run.coefficientTable.baseline?.approvalFingerprint, baseline.approvalFingerprint);
    assert.equal(run.result.baselineStatus, "optimal");
    assert.equal(run.coefficientTable.rows[0]?.status, "confirmed");
    assert.equal(run.coefficientTable.rows[0]?.annualNetBenefit, 308);
    assert.equal(run.coefficientTable.rows[0]?.annualElectricitySavingKwh, 400);
    assert.ok(run.coefficientTable.rows[0]?.sourceIds.includes("POWER-TARIFF"));
    assert.deepEqual(run.portfolio.tiers, run.coefficientTable.portfolioTiers.map(tier => JSON.parse(JSON.stringify(tier))));
    assert.equal(run.review.ranking[0]?.risk[0]?.id, "risk-01");

    project = open();
    assert.equal((await project.review.list())[0]?.id, run.id);
    const persisted = await project.review.read(run.id);
    assert.equal(persisted.coefficientTable.fingerprint, run.coefficientTable.fingerprint);
    const candidateId = persisted.review.ranking[0]!.id;
    const decision = { id: run.id, revision: persisted.revision, candidateId,
      reason: "现场审核入选档位", contract: { companySharePct: 60, companyInvestment: 1200, years: 10, sourceId: "CONTRACT-1" } };
    assert.throws(() => exportOfficePortfolioBundle(persisted), /审定/u);
    await assert.rejects(project.approve(decision, actor), { code: "ENERGY_PORTFOLIO_REVIEW_RISK" });
    await assert.rejects(project.approve({ ...decision, revision: 0 }, actor), /revision/u);
    const approved = await project.approve({ ...decision,
      riskResolutions: [{ riskId: "risk-01", reason: "样板区照度已复查", sourceId: "LUX-ACCEPTED" }] }, actor);
    assert.equal(approved.revision, 2);
    assert.equal(approved.approval?.reviewer, actor.actor);
    await assert.rejects(project.approve(decision, actor), { code: "ENERGY_PORTFOLIO_REVIEW_STALE" });
    const bundle = exportOfficePortfolioBundle(approved);
    const parts = unzipSync(bundle.bytes);
    const word = Object.entries(parts).find(([name]) => name.endsWith(".docx"))?.[1];
    const excel = Object.entries(parts).find(([name]) => name.endsWith(".xlsx"))?.[1];
    const manifest = Object.entries(parts).find(([name]) => name.endsWith(".json"))?.[1];
    assert.ok(word && excel && manifest);
    const doc = strFromU8(unzipSync(word)["word/document.xml"]!);
    assert.match(doc, /LUX-ACCEPTED/u);
    assert.ok(/总投资（元）(?:1200|1,200\.00)<\/w:t>/u.test(doc), "Word 正文总投资须与核定投资相同");
    assert.match(doc, /POWER-TARIFF/u);
    const workbook = read(excel, { type: "array" });
    assert.deepEqual(workbook.SheetNames, ["系数表", "比选矩阵表", "投资估算表", "敏感性分析表", "效益分享测算表"]);
    const investment = utils.sheet_to_json<unknown[]>(workbook.Sheets["投资估算表"]!, { header: 1 });
    assert.equal(investment.find(row => row[1] === "合计")?.[4], 1200);
    assert.equal(JSON.parse(strFromU8(manifest)).candidateId, candidateId);
    assert.equal(JSON.parse(strFromU8(manifest)).reviewFingerprint, approved.fingerprint);

    const sourceEvidence = (sourceId: string) => ({ sourceId, sourceDate: "2027-01-05" });
    const meterCsv = "介质,表计编号,开始日期,结束日期,计量单位,区间用量,凭证编号\n电力,E1,2026-01-01,2026-12-31,kWh,100000,READ-1\n";
    const settleRequest = { schemeId: run.id, schemeFingerprint: approved.fingerprint,
      meterFile: { name: "运行台账.csv", data: Buffer.from(meterCsv, "utf8").toString("base64") },
      settlement: { periodStart: "2026-01-01", periodEnd: "2026-12-31",
        commodities: [{ commodity: "electricity", meters: ["E1"], meterScopeSourceId: "METER-SCOPE",
          adjustment: { direct: { amount: 0, ...sourceEvidence("ZERO-ADJUSTMENT") } },
          billing: { mode: "metered", unitRate: 0.8, ...sourceEvidence("POWER-TARIFF") }, emissionFactor: { amount: 0.6, ...sourceEvidence("GRID-FACTOR") } }],
        operatingCost: { amount: 200, ...sourceEvidence("OPEX-1") }, actualInvestment: { amount: 1500, ...sourceEvidence("ACTUAL-CAPEX-1") },
        sharing: { mode: "proportional", serviceProviderPct: 60, ...sourceEvidence("CONTRACT-1") } } };
    await assert.rejects(project.prepareSettlement({ ...settleRequest, schemeFingerprint: run.fingerprint }, actor), { code: "ENERGY_MV_SCHEME" });
    await assert.rejects(project.prepareSettlement({ ...settleRequest, settlement: { ...settleRequest.settlement,
      sharing: { ...settleRequest.settlement.sharing, serviceProviderPct: 90 } } }, actor), { code: "ENERGY_MV_CONTRACT" });
    const meterRecord = await project.prepareSettlement(settleRequest, actor);
    assert.equal(meterRecord.result.status, "ready");
    assert.equal(meterRecord.result.lines[0]?.savings, 20000);
    assert.equal(meterRecord.result.settlement.serviceProviderBenefit, 9480);
    assert.equal(meterRecord.result.settlement.customerBenefit, 6320);
    assert.equal(meterRecord.plannedInvestment, 1200);
    assert.equal(meterRecord.result.actualInvestment?.amount, 1500);
    project = open();
    assert.deepEqual((await project.readSettlement(meterRecord.id)).result.lines, meterRecord.result.lines);
    const sign = (record: typeof meterRecord) => ({ id: record.id, revision: record.revision, fingerprint: record.recordFingerprint, reason: "同边界实测年度结算审核" });
    const approvedMeterRecord = await project.approveSettlement(sign(meterRecord), actor);
    assert.equal(approvedMeterRecord.approval?.reviewer, actor.actor);
    await assert.rejects(project.approveSettlement(sign(meterRecord), actor), { code: "ENERGY_MV_STALE" });
    const duplicate = await project.prepareSettlement(settleRequest, actor);
    await assert.rejects(project.approveSettlement(sign(duplicate), actor), { code: "ENERGY_MV_OVERLAP" });

    const nextRun = await project.prepare(portfolioRequest, actor);
    const updated = { ...survey, revision: 2, versions: [baseline], values: { ...survey.values, electricityPrice: "0.9" } };
    const updatedBaseline = approveOfficeDatabaseBaseline(updated, { ...signed, revision: 2, evidence: { ...signed.evidence, electricityPrice: evidence("POWER-TARIFF-NEW") } });
    current = buildOfficeDatabaseBaseline({ ...updated, versions: [baseline, updatedBaseline] });
    await assert.rejects(project.prepare(portfolioRequest, actor), { code: "ENERGY_EXECUTION_BASELINE" });
    await assert.rejects(project.approve({ ...decision, id: nextRun.id, candidateId: nextRun.review.ranking[0]!.id }, actor),
      { code: "ENERGY_PORTFOLIO_REVIEW_BASELINE" });
    assert.equal((await project.review.read(approved.id)).fingerprint, approved.fingerprint);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
