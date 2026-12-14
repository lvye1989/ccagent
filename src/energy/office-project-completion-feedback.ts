import { EnergyError } from "./energy-error.js";
import type { MvSettlementResult } from "./mv-settlement.js";
import { annualBillUsageAliases } from "./office-fields.js";
import type { OfficePortfolioRun } from "./office-portfolio-review.js";

type SignedSettlement = {
  id: string;
  revision: number;
  schemeId: string;
  schemeFingerprint: string;
  candidateId: string;
  result: MvSettlementResult;
  approval: { reviewer: string; approvedAt: string; reason: string };
};

/** Private, evidence-linked feedback from a signed M&V period. Customer selection requires separate signed evidence. */
export function officeProjectCompletionFeedback(scheme: OfficePortfolioRun, settlement: SignedSettlement) {
  const { approval, baseline } = scheme;
  const candidate = scheme.review.ranking.find(item => item.id === approval?.candidateId);
  if (!approval || !candidate || scheme.id !== settlement.schemeId || scheme.fingerprint !== settlement.schemeFingerprint ||
      candidate.id !== settlement.candidateId || baseline.projectData.fingerprint !== settlement.result.baseline.projectDataFingerprint) {
    throw new EnergyError("结算记录与已审定方案的版本不一致，请核对后签认。", 409, "ENERGY_MV_SCHEME");
  }
  const { financialReview, metrics } = candidate;
  const advisory = scheme.review.decision?.status === "evaluated" ? scheme.review.decision.result : undefined;
  const finalFields = baseline.projectData.fields.map(({ id, label, value, unit, kind, source, evidenceSource, sourceDate }) =>
    ({ id, label, value, unit, kind, source, evidenceSource, sourceDate }));
  const fieldValues = new Map(finalFields.map(field => [field.id, field.value]));
  const conflictResolutions = baseline.projectData.conflicts.flatMap(({ id, field, resolved, options }) => resolved === undefined ? [] : [{
    conflictId: id, field, resolvedValue: resolved, finalValue: fieldValues.get(annualBillUsageAliases.get(field) ?? field),
    alternatives: options.map(({ value, source }) => ({ value, source })),
  }]);
  const manualEntries = finalFields.filter(field => field.source === "手动填写").map(({ id, value }) => ({ field: id, value }));
  return {
    schemaVersion: 1 as const,
    completion: { kind: "settlement_approved" as const, id: settlement.id, revision: settlement.revision,
      periodStart: settlement.result.periodStart, periodEnd: settlement.result.periodEnd, resultFingerprint: settlement.result.fingerprint,
      approvedAt: settlement.approval.approvedAt },
    baseline: { version: baseline.version, inputRevision: baseline.projectData.inputRevision,
      projectDataFingerprint: baseline.projectData.fingerprint, approvalFingerprint: baseline.approvalFingerprint },
    finalFields,
    manualCorrections: { conflictResolutions, manualEntries, riskResolutions: approval.riskResolutions },
    comparison: {
      schemeId: scheme.id, revision: scheme.revision, fingerprint: scheme.fingerprint, coefficientFingerprint: scheme.coefficientTable.fingerprint,
      engineeringApproval: { candidateId: candidate.id, approvedAt: approval.approvedAt, scope: approval.scope ?? "technical", reason: approval.reason },
      ...(advisory && { advisory: { candidateId: advisory.choice, backend: advisory.backend, policyVersion: advisory.policyVersion } }),
      preferredObjective: scheme.review.preference.orientation,
      objectives: (scheme.review.objectives ?? []).map(({ code, candidateId, value, reason }) => ({ code, candidateId, value, reason })),
      selected: { rank: candidate.rank, tierIds: metrics.tierIds, sourceIds: metrics.sourceIds,
        investment: financialReview?.status === "verified" ? financialReview.totalInvestment : metrics.investment,
        npv: financialReview?.status === "verified" ? financialReview.projectNpv : metrics.npv,
        npvBasis: financialReview?.status === "verified" ? "project_after_tax" as const : "technical_screening" as const },
    },
    measuredOutcome: { actualInvestment: settlement.result.actualInvestment, netBenefit: settlement.result.settlement.netBenefit,
      savings: settlement.result.lines.map(({ commodity, savings, unit, sourceIds }) => ({ commodity, savings, unit, sourceIds })),
      sourceIds: settlement.result.sourceIds },
  };
}

export type OfficeProjectCompletionFeedback = ReturnType<typeof officeProjectCompletionFeedback>;
