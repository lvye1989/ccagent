import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { read, utils } from "xlsx";
import { calculateEnergyFinance } from "./finance.js";
import { netPresentValue } from "./finance-math.js";
import { approveOfficeDatabaseBaseline, buildOfficeDatabaseBaseline } from "./office-database-baseline.js";
import { searchOfficeDiagnosisCases } from "./office-diagnosis-cases.js";
import { exportOfficePortfolioBundle } from "./office-portfolio-export.js";
import { OfficeProjectExecution } from "./office-project-execution.js";

const evidence = (source: string) => ({ source, date: "2026-01-05", kind: "actual" });
const survey = { revision: 1, provenance: {}, conflicts: [], values: { projectName: "联合出件办公楼", facilityUse: "公共办公", buildingArea: "1200",
  baselineYear: "2025", electricityKwh: "120000", waterM3: "2400", electricityPrice: "0.8", electricityCarbonFactor: "0.6",
  lightingIssue: "样板区老化灯具，工作日照度不足" } };
const signed = { revision: 1, reviewer: "基线工程师", boundary: "办公楼供电和水费总表，排除出租空间", periodStart: "2025-01-01", periodEnd: "2025-12-31",
  enabledDirections: ["lighting"], evidence: { buildingArea: evidence("AREA"), baselineYear: evidence("P-2025"), electricityKwh: evidence("ENERGY-BILL"),
    waterM3: evidence("WATER-BILL"), electricityPrice: evidence("POWER-TARIFF"), electricityCarbonFactor: evidence("GRID-FACTOR"),
    facilityUse: evidence("FACILITY-USE"), lightingIssue: evidence("LIGHT-AUDIT") } };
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
    assert.equal(approved.approval?.scope, "technical");
    await assert.rejects(project.approve(decision, actor), { code: "ENERGY_PORTFOLIO_REVIEW_STALE" });
    const bundle = exportOfficePortfolioBundle(approved);
    const parts = unzipSync(bundle.bytes);
    const word = Object.entries(parts).find(([name]) => name.endsWith(".docx"))?.[1];
    const excel = Object.entries(parts).find(([name]) => name.endsWith(".xlsx"))?.[1];
    const manifest = Object.entries(parts).find(([name]) => name.endsWith(".json"))?.[1];
    assert.ok(word && excel && manifest);
    const doc = strFromU8(unzipSync(word)["word/document.xml"]!);
    assert.match(doc, /技术筛选草案/u);
    assert.equal(JSON.parse(strFromU8(manifest)).npvBasis, "screening");
    assert.match(doc, /LUX-ACCEPTED/u);
    assert.ok(/总投资（元）(?:1200|1,200\.00)<\/w:t>/u.test(doc), "Word 正文总投资须与核定投资相同");
    assert.match(doc, /POWER-TARIFF/u);
    const workbook = read(excel, { type: "array" });
    assert.deepEqual(workbook.SheetNames, ["系数表", "比选矩阵表", "投资估算表", "敏感性分析表", "效益分享测算表"]);
    const investment = utils.sheet_to_json<unknown[]>(workbook.Sheets["投资估算表"]!, { header: 1 });
    assert.equal(investment.find(row => row[1] === "合计")?.[4], 1200);
    assert.equal(JSON.parse(strFromU8(manifest)).candidateId, candidateId);
    assert.equal(JSON.parse(strFromU8(manifest)).reviewFingerprint, approved.fingerprint);

    const sourceEvidence = (sourceId: string) => ({ sourceId, sourceDate: "2026-02-05" });
    const meterCsv = "介质,表计编号,开始日期,结束日期,计量单位,区间用量,凭证编号\n电力,E1,2026-01-01,2026-01-31,kWh,10000,READ-1\n";
    const settleRequest = { schemeId: run.id, schemeFingerprint: approved.fingerprint,
      meterFile: { name: "运行台账.csv", data: Buffer.from(meterCsv, "utf8").toString("base64") },
      settlement: { periodStart: "2026-01-01", periodEnd: "2026-01-31",
        commodities: [{ commodity: "electricity", meters: ["E1"], meterScopeSourceId: "METER-SCOPE",
          periodBaseline: { baselinePeriodStart: "2025-01-01", baselinePeriodEnd: "2025-01-31", amount: 30000, ...sourceEvidence("SUBSET") },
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
    const sign = (record: typeof meterRecord) => ({ origin: "actual", id: record.id, revision: record.revision, fingerprint: record.recordFingerprint, reason: "同边界实测月度结算审核" });
    await assert.rejects(project.approveSettlement({ ...sign(meterRecord), origin: "simulated" }, actor), { status: 400 });
    const approvedMeterRecord = await project.approveSettlement(sign(meterRecord), actor);
    assert.equal(approvedMeterRecord.approval?.reviewer, actor.actor);
    const learning = await open().learningFeedback();
    assert.equal(learning.engineering[0]?.approval?.candidateId, approved.approval?.candidateId);
    assert.equal(learning.engineering[0]?.customer, null);
    assert.equal(learning.measured[0]?.comparison.fingerprint, approved.fingerprint);
    assert.equal(learning.measured[0]?.measuredOutcome.savings[0]?.savings, 20000);
    assert.equal(learning.measured[0]?.manualCorrections.riskResolutions[0]?.sourceId, "LUX-ACCEPTED");
    const diagnoses = searchOfficeDiagnosisCases([learning], { query: "照度不足", buildingType: "office", direction: "lighting", measuredOnly: true });
    assert.equal(diagnoses.total, 1);
    assert.equal(diagnoses.items[0]?.schemeFingerprint, approved.fingerprint);
    assert.equal(diagnoses.items[0]?.finding.evidence.source, "LIGHT-AUDIT");
    assert.equal(diagnoses.items[0]?.measured[0]?.settlementId, approvedMeterRecord.id);
    assert.equal(diagnoses.items[0]?.measured[0]?.savings, 20000);
    await assert.rejects(project.approveSettlement(sign(meterRecord), actor), { code: "ENERGY_MV_STALE" });
    const duplicate = await project.prepareSettlement(settleRequest, actor);
    await assert.rejects(project.approveSettlement(sign(duplicate), actor), { code: "ENERGY_MV_OVERLAP" });

    const actual = { id: approvedMeterRecord.id, fingerprint: approvedMeterRecord.recordFingerprint, origin: "actual",
      metric: "netBenefit", amount: -100.12, sourceRef: "PRIVATE-ACCOUNTS", sourceDate: "2026-02-06" };
    const [saved, replay] = await Promise.all([project, open()].map(p => p.actuals.record(actual, actor)));
    assert.deepEqual(saved, replay);
    const outcomes = await open().outcomeBundle(approvedMeterRecord.id);
    assert.equal(outcomes.settlements[0]?.financial.length, 1);
    assert.equal(outcomes.settlements[0]?.financial[0]?.amount, -100.12);
    assert.equal(outcomes.settlements[0]?.meter.result.settlement.netBenefit, 15800);
    assert.equal(outcomes.decisions[0]?.customer, null);
    assert.equal((await open().learningFeedback()).measured[0]?.financial[0]?.amount, -100.12);
    assert.doesNotMatch(JSON.stringify(await project.settlementFeedback()), /PRIVATE-ACCOUNTS/);
    assert.deepEqual(await open().readSettlement(meterRecord.id), approvedMeterRecord);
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

const financialReview = {
  sourceId: "SIGNED-FINANCE", contract: { type: "shared", sourceId: "SIGNED-CONTRACT", companySharePct: 60 },
  costs: [{ tierId: "LED-20", construction: 400, sourceId: "LED-QUOTE" }],
  values: {
    financeConstructionMonths: "1", financePayroll: "0", financeOtherConstructionPct: "5", contingencyPct: "2",
    financeWorkingCapital: "20", financeResidual: "10", financeOtherOperating: "0", financeManagement: "0",
    financeIncomeGrowthPct: "2", financeOperatingGrowthPct: "0", financeEquityPct: "60", financeShareholderDebt: "0",
    financeBankConstructionRatePct: "3", financeBankRatePct: "3", financeBankTerm: "8", financeBankMethod: "annuity",
    financeVatConstructionPct: "9", financeVatEquipmentPct: "13", financeVatOtherConstructionPct: "6", financeVatContingencyPct: "6",
    financeVatOutputPct: "6", financeVatPowerPct: "13", financeVatUtilitiesPct: "9", financeVatMaintenancePct: "9",
    financeVatOtherPct: "0", financeVatSurtaxPct: "12", financeIncomeTaxPct: "25", financeLossYears: "5", financeVatCreditMode: "carry",
  },
};

test("derived products inherit project risk and receive their own measured financial cost breakdown", async () => {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-expanded-")));
  try {
    const project = new OfficeProjectExecution(folder, folder, async () => buildOfficeDatabaseBaseline({ ...survey, versions: [baseline] }));
    const original = portfolioRequest.tiers[0]!, group = original.inputs.groups[0]!;
    const expanded = { ...original, expansion: { enabled: true, products: true, installationSourceId: "LED-QUOTE" },
      inputs: { ...original.inputs, targetKwh: 400, groups: [{ ...group, candidates: [
        { ...group.candidates[0], sourceId: "LED-QUOTE" },
        { id: "alternative", name: "15W LED", afterW: 15, unitCost: 60, sourceId: "LED-15-QUOTE" },
      ] }] } };
    const actor = { actor: "核定员" };
    const request = { ...portfolioRequest, tiers: [expanded], financialReview };
    const run = await project.prepare(request, actor);
    const child = run.coefficientTable.rows.find(row => row.parentTierId === original.id)!;
    assert.equal(child.investment, 1280);
    assert.deepEqual(run.financialReview?.costs, [...financialReview.costs,
      { tierId: child.id, construction: 320, sourceId: "LED-QUOTE" }]);
    assert.equal(financialReview.costs.length, 1, "do not mutate the submitted quote table");
    const alt = run.review.ranking.find(candidate => candidate.metrics.tierIds.includes(child.id));
    assert.equal(alt?.financialReview?.status, "verified");
    assert.ok(alt?.metrics.sourceIds.includes("LED-15-QUOTE"));
    assert.equal(alt?.risk[0]?.level, "blocking");
    assert.equal(alt?.risk[0]?.tierId, child.id);
    assert.notEqual(alt?.risk[0]?.id, portfolioRequest.risks[0]!.id);
    await assert.rejects(project.prepare({ ...request, financialReview: { ...financialReview, costs: [
      ...financialReview.costs, { tierId: child.id, construction: 400, sourceId: "LED-QUOTE" },
    ] } }, actor), { code: "ENERGY_EXECUTION_COST_CONFLICT" });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("full after-tax cash flows drive approval and export for sharing and entrusted projects", async () => {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-finance-review-")));
  try {
    const actor = { actor: "财务审核人" };
    for (const contract of [financialReview.contract, { type: "entrusted" as const, sourceId: "SERVICE-AGREEMENT",
      costPlus: { annualCostBasis: 2500, markupPct: 20 }, baselinePowerCost: 2000, baselineUtilitiesCost: 200 }]) {
      const contractName = contract.type === "shared" ? "节能效益分享" : "能源费用托管";
      const selectedSurvey = { ...survey, values: { ...survey.values, contractMode: contractName,
        ...(contract.type === "entrusted" && { companySharePct: "55" }) } };
      const selectedBaseline = approveOfficeDatabaseBaseline(selectedSurvey,
        { ...signed, evidence: { ...signed.evidence, contractMode: evidence(contract.sourceId),
          ...(contract.type === "entrusted" && { companySharePct: evidence("旧合同留档") }) } }, "2026-01-05T12:00:00.000Z");
      const project = new OfficeProjectExecution(folder, folder, async () => buildOfficeDatabaseBaseline({ ...selectedSurvey, versions: [selectedBaseline] }));
      const request = { ...portfolioRequest, baselineFingerprint: selectedBaseline.fingerprint, risks: [], financialReview: { ...financialReview, contract } };
      await assert.rejects(project.prepare({ ...request, financialReview: { ...financialReview,
        contract: contract.type === "shared" ? { type: "entrusted", sourceId: "OTHER", annualServiceFee: 3000,
          baselinePowerCost: 2000, baselineUtilitiesCost: 200 } : financialReview.contract } }, actor),
        { code: "ENERGY_PORTFOLIO_REVIEW_CONTRACT", message: /签认基线的合同类型/u });
      const run = await project.prepare(request, actor);
      assert.equal(run.contractType, contract.type);
      assert(run.coefficientTable.rows.every(row => row.contractType === contract.type));
      assert.equal(run.review.preference.orientation, contract.type === "entrusted" ? "economy" : "npv");
      const ranked = run.review.ranking[0]!, review = ranked.financialReview;
      assert.ok(review?.status === "verified", JSON.stringify(review));
      assert.equal(review.modelInputs.financeIncome, contract.type === "shared" ? "192" : "3000");
      assert.equal(review.modelInputs.financePower, contract.type === "shared" ? "0" : "1680");
      assert.equal(review.modelInputs.financeUtilities, contract.type === "shared" ? "0" : "200");
      assert.equal(review.modelInputs.financeEquipment, "800");
      assert.equal(review.modelInputs.financeMaintenance, "12");
      assert.ok(review.totalInvestment > 1200);
      assert.equal(review.equityFlows.length, 11);
      assert.ok(Math.abs(netPresentValue(-review.equityFlows[0]!, review.equityFlows.slice(1), 0.06) - review.equityNpv) < 0.005);
      assert.notEqual(review.projectNpv, ranked.metrics.npv);
      const model = calculateEnergyFinance({}, {}, review.modelInputs, false);
      assert.equal(review.projectNpv, model.metrics.find(metric => metric.id === "projectNpv")?.value);
      assert.equal(review.equityIrr, model.metrics.find(metric => metric.id === "equityIrr")?.value);
      const decision = { id: run.id, revision: run.revision, candidateId: ranked.id, reason: "依据同版合同及报价签认" };
      await assert.rejects(project.approve({ ...decision, contractType: contract.type === "shared" ? "entrusted" : "shared" }, actor),
        { code: "ENERGY_PORTFOLIO_REVIEW_CONTRACT" });
      await assert.rejects(project.approve({ ...decision, contract: { companySharePct: 20, sourceId: "OTHER" } }, actor),
        { code: "ENERGY_PORTFOLIO_REVIEW_CONTRACT" });
      const approved = await project.approve(decision, actor);
      assert.equal(approved.contractType, contract.type);
      assert.equal(approved.approval?.scope, "financial");
      assert.equal((await project.currentReport(approved.id, approved.fingerprint)).approval?.candidateId, ranked.id);
      await assert.rejects(project.currentReport(approved.id, run.fingerprint), { code: "ENERGY_REPORT_STALE" });
      assert.equal((await project.review.list()).find(item => item.id === approved.id)?.approvalScope, "financial");
      assert.equal(approved.approval?.contract?.companySharePct, contract.type === "shared" ? 60 : undefined);
      const files = unzipSync(exportOfficePortfolioBundle(await project.review.read(run.id)).bytes);
      const part = (ext: string) => Object.entries(files).find(([name]) => name.endsWith(ext))![1];
      const workbook = read(part(".xlsx"), { type: "array" });
      const candidateRows = utils.sheet_to_json<string[]>(workbook.Sheets["比选矩阵表"]!, { header: 1 });
      assert.deepEqual(candidateRows.find(row => row[0] === "合同类型"), ["合同类型", contractName, "合同依据", contract.sourceId]);
      assert.equal(workbook.Sheets["逐年现金流"]!.A12.v, 10);
      assert.equal(workbook.Sheets["多目标比选"]!.C2.v, ranked.id);
      assert.equal(workbook.Sheets["多目标比选"]!.D2.v, review.projectNpv);
      assert.equal(workbook.Sheets["多目标比选"]!.D5.v, review.equityIrr);
      assert.equal(workbook.Sheets["逐年现金流"]!.C12.v, Number(review.equityFlows[10]!.toFixed(2)));
      if (contract.type === "shared") assert.equal(workbook.Sheets["效益分享测算表"]!.I3.v, 195.84);
      const doc = strFromU8(unzipSync(part(".docx"))["word/document.xml"]!);
      assert.ok(doc.includes("合同类型 " + contractName));
      assert.match(doc, /税后资本金 IRR/u);
      assert.match(doc, /摊销期默认与运营期一致/u);
      const manifest = JSON.parse(strFromU8(part(".json")));
      assert.equal(manifest.contractType, contract.type);
      assert.equal(manifest.viewpoint, contract.type === "entrusted" ? "compliance" : "value");
      assert.equal(manifest.npvBasis, "project_after_tax");
      assert.equal(manifest.investment, Number(review.totalInvestment.toFixed(2)));
      assert.equal(manifest.engineeringInvestment, 1200);
      assert.equal(manifest.npv, Number(review.projectNpv.toFixed(2)));
      assert.deepEqual(manifest.financialReview.equityFlows, review.equityFlows);
      assert.ok(manifest.sourceIds.includes(contract.sourceId));
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a requested financial review cannot be approved with missing inputs, unrelated quotes or excess investment", async () => {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-finance-pending-")));
  try {
    const actor = { actor: "财务审核人" };
    const project = new OfficeProjectExecution(folder, folder, async () => buildOfficeDatabaseBaseline({ ...survey, versions: [baseline] }));
    for (const changes of [{ values: {} }, { costs: [{ tierId: "LED-20", construction: 400, sourceId: "UNRELATED" }] },
      { costs: [{ tierId: "LED-20", construction: 400, sourceId: "POWER-TARIFF" }] },
      { values: { ...financialReview.values, financeWorkingCapital: "1000" } }]) {
      const run = await project.prepare({ ...portfolioRequest, risks: [], financialReview: { ...financialReview, ...changes } }, actor);
      const ranked = run.review.ranking[0]!;
      assert.equal(ranked.financialReview?.status, "pending");
      await assert.rejects(project.approve({ id: run.id, revision: run.revision, candidateId: ranked.id, reason: "待财务审核" }, actor),
        { code: "ENERGY_PORTFOLIO_FINANCE_PENDING" });
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("the after-tax result can reverse the flat annual screening order", async () => {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-finance-ranking-")));
  try {
    const project = new OfficeProjectExecution(folder, folder, async () => buildOfficeDatabaseBaseline({ ...survey, versions: [baseline] }));
    const intensive = { ...portfolioRequest.tiers[0], id: "LED-15", sourceIds: ["LED-15-QUOTE"],
      inputs: { baselineKwh: 800, installationUnitCost: 20, groups: [{ id: "g1", name: "办公区", count: 20, beforeW: 40,
        candidates: [{ id: "g1-led", name: "15W LED", afterW: 15, unitCost: 60, quantity: 20 }] }] } };
    const run = await project.prepare({ ...portfolioRequest, tiers: [...portfolioRequest.tiers, intensive], risks: [], economyBudgetPct: 70,
      financialReview: { ...financialReview, costs: [...financialReview.costs,
        { tierId: "LED-15", construction: 400, sourceId: "LED-15-QUOTE" }] } }, { actor: "财务审核人" });
    const [first, second] = run.review.ranking;
    assert.ok(first?.financialReview?.status === "verified" && second?.financialReview?.status === "verified");
    assert.deepEqual(first.metrics.tierIds, ["LED-20"]);
    assert.ok(first.financialReview.projectNpv > second.financialReview.projectNpv);
    assert.ok(first.metrics.npv < second.metrics.npv);
    assert.ok(first.score > second.score);
    assert.equal(run.review.objectives?.length, 9);
    assert.equal(run.review.objectives?.find(goal => goal.code === "npv")?.candidateId, first.id);
    assert.equal(run.review.objectives?.find(goal => goal.code === "carbon")?.candidateId, second.id);
    assert.equal(run.review.combinations, 2);
    assert.equal(run.review.gate, "human_review");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("the formal workflow ranks every eligible combination by the requested after-tax IRR", async t => {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-irr-ranking-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const actor = { actor: "财务审核人" };
  const project = new OfficeProjectExecution(folder, folder, async () => buildOfficeDatabaseBaseline({ ...survey, versions: [baseline] }));
  const original = portfolioRequest.tiers[0]!;
  const group = original.inputs.groups[0]!;
  const tiers = [
    { id: "LED-20", afterW: 20, unitCost: 40 },
    { id: "LED-15", afterW: 15, unitCost: 60 },
    { id: "LED-19", afterW: 19, unitCost: 50 },
  ].map(({ id, afterW, unitCost }) => ({
    ...original, id, sourceIds: [id], inputs: { ...original.inputs, baselineKwh: 2400,
      groups: [{ ...group, candidates: [{ ...group.candidates[0], afterW, unitCost }] }] },
  }));
  const request = { ...portfolioRequest, risks: [], tiers,
    financialReview: { ...financialReview, costs: tiers.map(({ id }) => ({ tierId: id, sourceId: id, construction: 400 })) } };
  await assert.rejects(project.prepare({ ...request, financialReview: undefined, preference: { orientation: "project_irr" } }, actor),
    { code: "ENERGY_OBJECTIVE_FINANCE_REQUIRED" });

  const run = await project.prepare({ ...request, preference: { orientation: "project_irr" } }, actor);
  const [first, second] = run.review.ranking;
  assert.ok(first?.financialReview?.status === "verified" && second?.financialReview?.status === "verified");
  assert.deepEqual(first.metrics.tierIds, ["LED-20"]);
  assert.ok(first.financialReview.projectIrr !== null && second.financialReview.projectIrr !== null);
  assert.ok(first.financialReview.projectIrr > second.financialReview.projectIrr);
  assert.ok(first.financialReview.projectNpv < second.financialReview.projectNpv);
  assert.equal(run.review.combinations, 3);
  assert.equal(run.review.ranking.length, 3);
  assert.ok(run.review.ranking.some(candidate => candidate.metrics.tierIds.includes("LED-19")));
  assert.ok(run.result.candidates.every(candidate => !candidate.tierIds.includes("LED-19")));
  const projectIrr = run.review.objectives?.find(goal => goal.code === "project_irr");
  assert.equal(projectIrr?.candidateId, first.id);
  assert.equal(projectIrr?.comparable, 3);
  assert.ok(run.review.decision?.status === "evaluated");
  assert.equal(run.review.decision.eligibleCount, 1);
  assert.equal(run.review.decision.result.choice, first.id);

  const equity = await project.prepare({ ...request, preference: { orientation: "equity_irr" } }, actor);
  assert.equal(equity.review.ranking[0]?.id, equity.review.objectives?.find(goal => goal.code === "equity_irr")?.candidateId);
  const equityRates = equity.review.ranking.map(candidate => {
    assert.ok(candidate.financialReview?.status === "verified" && candidate.financialReview.equityIrr !== null);
    return candidate.financialReview.equityIrr;
  });
  assert.deepEqual(equityRates, [...equityRates].sort((a, b) => b - a));

  const approved = await project.approve({ id: run.id, revision: run.revision, candidateId: first.id, reason: "按税后全投资 IRR 审定" }, actor);
  const files = unzipSync(exportOfficePortfolioBundle(approved).bytes);
  const workbook = read(Object.entries(files).find(([name]) => name.endsWith(".xlsx"))![1], { type: "array" });
  const [header, ...rows] = utils.sheet_to_json<unknown[]>(workbook.Sheets["比选矩阵表"]!, { header: 1 });
  const row = rows.find(row => row[0] === first.id)!;
  assert.equal(row[header.indexOf("税后全投资 IRR（%）")], first.financialReview.projectIrr);
  assert.equal(row[header.indexOf("税后资本金 IRR（%）")], first.financialReview.equityIrr);
  const doc = strFromU8(unzipSync(Object.entries(files).find(([name]) => name.endsWith(".docx"))![1])["word/document.xml"]!);
  assert.match(doc, /税后全投资 IRR（%）/u);

  const noRate = await project.prepare({ ...request, preference: { orientation: "project_irr" }, financialReview: {
    ...request.financialReview, values: { ...financialReview.values, financePayroll: "10000" },
  } }, actor);
  assert.equal(noRate.review.ranking.length, 3);
  assert.ok(noRate.review.ranking.every(candidate => candidate.financialReview?.status === "verified" && candidate.rank === null));
  assert.equal(noRate.review.objectives?.find(goal => goal.code === "project_irr")?.candidateId, null);
  assert.equal(noRate.review.decision?.status, "unavailable");
});
