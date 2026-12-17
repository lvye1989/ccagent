import type { AuditProcessingField, AuditProcessingRun } from "../services/data/audit-report-processing.js";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { recordSurveyFeedback, surveyBefore } from "./office-feedback-log.js";
import { EnergyError } from "./energy-error.js";
import { evaluateOfficeAgentWorkflow } from "./office-agent-workflow.js";
import { surveyInputCompleteness, surveyReadiness } from "./office-survey-completeness.js";
import { matchingOfficeFallbackErrors, type OfficeFallbackErrorProfile } from "./office-feedback-signals.js";
import { approveOfficeDatabaseBaseline, buildOfficeDatabaseBaseline } from "./office-database-baseline.js";
import { officeProjectInputDefaults } from "./office-project-defaults.js";
import { resolveOfficeBuildingType } from "./office-report-variants.js";
import { officeTemplate } from "./template.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import { billingEvidenceMatches } from "./office-survey-import.js";
import { checkRevision, checkedText, equivalent, surveyInputIds, surveyValues, surveyWritableFields, type Body, type Context } from "./office-workbench-input.js";
import type { SurveyFactEvidence, SurveyMeasurementContext } from "./survey-evidence-metadata.js";

export const baselineAuditFields = /^(?:baselineYear|electricity(?:Kwh|Cost|Month\d+)|water(?:M3|Cost|Month\d+)|(?:measuredBaselineHeat|heat)Gj|heatCost|gasM3|gasoline(?:L|Cost)|(?:domestic|nonDomestic|green)WaterM3)$/u;
const historicAuditMeasurements = /^history(?:Electricity(?:Kwh|Cost)?|Water(?:M3|Cost)?|Heat(?:Cost)?|Gasoline(?:Cost)?)[1-3]$/u;
type SurveyTransferSkip = "unverified" | "existing" | "field_conflict" | "year_conflict" | "year_missing";

function isMatchingMeteringPeriod(fieldId: string, year: string, context: SurveyMeasurementContext) {
  const month = /^(?:electricity|water)Month([1-9]|1[0-2])$/u.exec(fieldId)?.[1];
  if (!month) return context.periodStart === `${year}-01-01` && context.periodEnd === `${year}-12-31`;
  const monthStart = `${year}-${month.padStart(2, "0")}`;
  const lastDay = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return context.periodStart === `${monthStart}-01` && context.periodEnd === `${monthStart}-${lastDay}`;
}

function auditSurveyEvidence(sourceId: string, row: AuditProcessingField, evidence: NonNullable<AuditProcessingField["evidence"]>,
  locator: string, year: string | undefined, unit: string | undefined): SurveyFactEvidence {
  const { reasons, fieldId, value } = row;
  const { quote, measurementContext: context } = evidence;
  const grade = reasons.some(reason => /(?:逐月合计|逐项汇总|复算|推算)/u.test(reason)) ? "calculated"
    : evidence.table ? "table_location" : "direct_quote";
  const result = { grade, sourceKind: "audit", locator, quote: quote.slice(0, 1000) } as const;
  if (grade === "calculated" || !context || !unit || row.unit !== unit || !year || !/^[1-9]\d{3}$/u.test(year)
    || fieldId === "baselineYear" || !(baselineAuditFields.test(fieldId) || historicAuditMeasurements.test(fieldId))
    || !/^[+-]?\d+(?:\.\d+)?$/u.test(value) || /预计|预测|估算|推算|复算|设计值|测算值|方案目标/u.test(quote)
    || reasons.some(reason => /原文同时涉及预测或方案估算/u.test(reason)) || !isMatchingMeteringPeriod(fieldId, year, context)) return result;
  const { scope, periodStart, periodEnd, recordedOn, startLine, endLine } = context;
  return { ...result, sourceClassification: { kind: "audit", reference: `${locator} · 计量口径第 ${startLine}–${endLine} 行`,
    sourceId, unit, scope, periodStart, periodEnd, ...(recordedOn && { recordedOn }) } };
}

export class OfficeSurveyEvidence {
  constructor(private readonly file: string, private readonly read: () => Promise<StoredEnergy>,
    private readonly profilesFor?: (projectName: string | undefined, signal?: AbortSignal) => Promise<readonly OfficeFallbackErrorProfile[]>) {}

  workflowState(stored: StoredEnergy, errors?: Parameters<typeof surveyInputCompleteness>[1]) {
    const { state, provenance, agentReview } = stored;
    const { fingerprint, workflow } = evaluateOfficeAgentWorkflow(state.revision, surveyValues(state.values), provenance,
      state.conflicts.filter(conflict => surveyInputIds.has(conflict.field)), agentReview);
    return { fingerprint, workflow: { ...workflow, inputCompleteness: surveyInputCompleteness(stored, errors) } };
  }

  private async fallbackErrors(stored: StoredEnergy, signal?: AbortSignal) {
    if (!this.profilesFor) return;
    const { state, provenance, surveyFieldSelections } = stored;
    const baseline = stored.databaseBaselines?.at(-1);
    function currentEvidence(id: "projectName" | "facilityUse") {
      const value = state.values[id], source = provenance[id];
      if (!value?.trim() || !source || state.conflicts.some(row => row.field === id && row.resolved === undefined)) return;
      if (baseline?.approvalFingerprint && baseline.projectData.fields.some(field => field.id === id && field.kind === "actual" &&
        field.evidenceSource && field.sourceDate && field.value === value && field.source === source)) return value;
      if (state.surveySavedAt && source === "手动填写") return value;
      const selection = surveyFieldSelections?.[id];
      const evidence = selection?.evidence;
      if (selection?.value === value && selection.source === source && (evidence?.grade === "direct_quote" || evidence?.grade === "table_location") &&
        evidence.sourceKind !== "estimate" && evidence.sourceClassification?.kind !== "estimate") return value;
    }
    const building = resolveOfficeBuildingType(undefined, currentEvidence("facilityUse"));
    const project = currentEvidence("projectName");
    if (!building || !project) return;
    try {
      const profiles = await this.profilesFor(project, signal);
      return matchingOfficeFallbackErrors(profiles, building.id, officeTemplate.fields, officeProjectInputDefaults(state.values));
    } catch {
      signal?.throwIfAborted();
      // Historical estimates are supplementary evidence. The current data check remains available.
      return;
    }
  }

  async agentWorkflow(signal?: AbortSignal) {
    const stored = await this.read();
    return this.workflowState(stored, await this.fallbackErrors(stored, signal)).workflow;
  }

  async surveyReadiness(signal?: AbortSignal) {
    const stored = await this.read();
    return surveyReadiness(stored.state.revision, surveyInputCompleteness(stored, await this.fallbackErrors(stored, signal)));
  }

  private baselineInput({ state, provenance, databaseBaselines }: StoredEnergy) {
    return { revision: state.revision, values: surveyValues(state.values), provenance,
      conflicts: state.conflicts.filter(conflict => surveyInputIds.has(conflict.field)), versions: databaseBaselines };
  }

  async databaseBaseline() {
    return buildOfficeDatabaseBaseline(this.baselineInput(await this.read()));
  }

  async confirmDatabaseBaseline(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      const input = this.baselineInput(stored);
      const version = approveOfficeDatabaseBaseline(input, body);
      if (version !== stored.databaseBaselines?.at(-1)) {
        (stored.databaseBaselines ??= []).push(version);
        stored.state.revision++;
        await writeJsonAtomically(this.file, stored);
      }
      return buildOfficeDatabaseBaseline(this.baselineInput(stored));
    });
  }

  async confirmAgentWorkflow(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    if (Object.keys(body).some(key => key !== "revision" && key !== "reviewer")) {
      throw new EnergyError("核验请求包含无效字段。");
    }
    const reviewer = checkedText(body.reviewer, "核验人姓名", 80);
    if (/[\u0000-\u001f\u007f]/u.test(reviewer)) throw new EnergyError("核验人姓名无效。");
    const { workflow, stored } = await withFileTransaction(this.file, async () => {
      const stored = await this.read();
      const { fingerprint, workflow } = this.workflowState(stored);
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      if (workflow.status === "verified" && stored.agentReview?.reviewer === reviewer
        && stored.agentReview.inputRevision === body.revision) return { workflow, stored };
      checkRevision(body.revision, stored.state.revision);
      if (workflow.status === "verified") return { workflow, stored };
      if (workflow.status === "resolve-conflicts") {
        throw new EnergyError("请先处理调研资料中的冲突，再确认基础数据。", 409, "ENERGY_WORKFLOW_CONFLICT");
      }
      if (workflow.status === "needs-data") {
        const fields = workflow.fields.filter(field => field.issue).map(field => field.label);
        throw new EnergyError(`请先补齐或修正调研字段：${fields.join("、")}。`, 409, "ENERGY_WORKFLOW_DATA");
      }
      const reviewedAt = new Date().toISOString();
      stored.agentReview = { reviewer, reviewedAt, inputRevision: stored.state.revision, fingerprint, fields: workflow.fields };
      stored.state.revision++;
      await writeJsonAtomically(this.file, stored);
      return { workflow: { ...workflow, revision: stored.state.revision, status: "verified" as const, review: { reviewer, reviewedAt } }, stored };
    });
    const errors = await this.fallbackErrors(stored, ctx.signal).catch(error => {
      if (!ctx.signal.aborted) throw error;
      return undefined;
    });
    return errors ? { ...workflow, inputCompleteness: surveyInputCompleteness(stored, errors) } : workflow;
  }

  async fillSurveyFromAudit(run: AuditProcessingRun, { signal, assertCurrent, actor }: Pick<Context, "signal" | "assertCurrent" | "actor">) {
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      const { state, provenance } = stored;
      const prior = surveyBefore(stored);
      const unresolved = new Set(state.conflicts.filter(conflict => conflict.resolved === undefined).map(conflict => conflict.field));
      const selectedYear = state.values.baselineYear?.trim();
      const recent = run.billingEvidence;
      const recentMonths = new Map<string, { value: string; evidence: SurveyFactEvidence }>();
      if (recent && run.status === "completed") {
        const monthly = recent.monthly.find(series => String(series.year) === selectedYear && !series.conflicts.includes("electricity"));
        for (const fact of monthly?.facts ?? []) {
          if (!fact.evidence || !monthly) continue;
          const evidence = { ...fact.evidence, reviewRequired: true as const, auditedUtilityScope: true as const,
            projectScope: recent.identity.value, auditedLedgerBaselineYear: monthly.year };
          if (billingEvidenceMatches(fact.field, evidence, state.values.projectName?.trim(), selectedYear)) {
            recentMonths.set(fact.field, { value: fact.value, evidence });
          }
        }
      }
      const accepted = run.fields.filter(field => {
        if (field.status !== "accepted" || !field.reviewable || !field.evidence) return false;
        if (!recent) return true;
        const valid = recentMonths.get(field.fieldId);
        const recorded = valid?.evidence.sourceClassification;
        const source = recorded?.sourcePage;
        const approved = field.humanReview?.outcome === "approve" ? field.humanReview.verified : undefined;
        return valid && source && approved?.id === field.id && approved.value === field.value &&
          approved.unit === field.unit && approved.periodYear === field.periodYear && recorded?.unit === field.unit &&
          String(field.periodYear) === selectedYear && equivalent(valid.value, field.value) &&
          field.evidence.page === source.page && field.evidence.startLine === source.start && field.evidence.endLine === source.end;
      });
      const auditedValues = new Map<string, string>();
      const auditedConflicts = new Set<string>();
      for (const { fieldId, value } of accepted) {
        const previous = auditedValues.get(fieldId);
        if (previous !== undefined && !equivalent(previous, value)) auditedConflicts.add(fieldId);
        auditedValues.set(fieldId, value);
      }
      const conflictingYears = new Set(["baselineYear", "historyYear1", "historyYear2", "historyYear3"].filter(id => {
        const existing = state.values[id]?.trim();
        const audited = auditedValues.get(id);
        return unresolved.has(id) || auditedConflicts.has(id) || Boolean(existing && audited && !equivalent(existing, audited));
      }));
      const skippedFields: { id: string; label: string; reason: SurveyTransferSkip }[] = [];
      const result = { revision: state.revision, applied: 0, alreadyPresent: 0, skippedExisting: 0,
        skippedUnverified: 0, skippedConflict: 0, skippedFields };
      function skip(id: string, reason: SurveyTransferSkip) {
        skippedFields.push({ id, label: surveyWritableFields.get(id)?.label ?? id, reason });
        if (reason === "unverified") result.skippedUnverified++;
        else if (reason === "existing") result.skippedExisting++;
        else result.skippedConflict++;
      }
      const acceptedRows = new Set(accepted);
      for (const field of run.fields) if (!acceptedRows.has(field)) skip(field.fieldId, "unverified");
      const baseline = recent ? selectedYear : selectedYear || auditedValues.get("baselineYear")
        || state.values.historyYear3?.trim() || auditedValues.get("historyYear3");
      for (const row of accepted) {
        const { fieldId, value, evidence, periodYear } = row;
        const field = surveyWritableFields.get(fieldId);
        if (!field || field.archiveOnly || !evidence || !value.trim() || value.length > 3000 || value.includes("\0")) {
          skip(fieldId, "unverified");
          continue;
        }
        if (unresolved.has(fieldId) || auditedConflicts.has(fieldId)) {
          skip(fieldId, "field_conflict");
          continue;
        }
        const historicalYear = /^history[A-Za-z]+([1-3])$/u.exec(fieldId)?.[1];
        const yearField = historicalYear ? `historyYear${historicalYear}` : baselineAuditFields.test(fieldId) ? "baselineYear" : undefined;
        const isDatedMonth = periodYear !== undefined && /^(?:electricity|water)Month\d+$/u.test(fieldId);
        if (yearField && conflictingYears.has(yearField) || isDatedMonth && baseline && !equivalent(baseline, String(periodYear))) {
          skip(fieldId, "year_conflict");
          continue;
        }
        const existing = state.values[fieldId]?.trim();
        if (existing && equivalent(existing, value)) {
          result.alreadyPresent++;
          continue;
        }
        const sourceYear = isDatedMonth ? baseline : yearField && auditedValues.get(yearField)?.trim();
        if (yearField && yearField !== fieldId && !sourceYear) {
          skip(fieldId, "year_missing");
          continue;
        }
        if (existing) {
          skip(fieldId, "existing");
          continue;
        }
        const section = evidence.section.replace(/\s+/gu, " ").trim().slice(0, 160);
        const location = evidence.page === undefined ? `第 ${evidence.startLine}–${evidence.endLine} 行` : `第 ${evidence.page} 页`;
        const table = evidence.table && !section.includes(evidence.table) ? evidence.table : undefined;
        state.values[fieldId] = value;
        const locator = [location, table, section].filter(Boolean).join(" · ");
        const source = `${run.name}（${locator}）`;
        provenance[fieldId] = source;
        const original = recentMonths.get(fieldId)?.evidence;
        (stored.surveyFieldSelections ??= {})[fieldId] = { value, source, sourceId: run.id,
          evidence: original ? { ...original, sourceClassification: {
            ...original.sourceClassification!, sourceId: run.id,
          } } : auditSurveyEvidence(run.id, row, evidence, locator, sourceYear || undefined, field.unit) };
        result.applied++;
      }
      await assertCurrent();
      signal.throwIfAborted();
      if (result.applied) {
        (stored.rsiAuditLinks ??= {})[run.id] = run.revision;
        await recordSurveyFeedback(this.file, stored, prior, "数据处理回填", actor);
        signal.throwIfAborted();
        state.savedAt = null;
        delete state.surveySavedAt;
        result.revision = ++state.revision;
        await writeJsonAtomically(this.file, stored);
      }
      return result;
    });
  }
}
