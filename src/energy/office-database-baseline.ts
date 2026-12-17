import { createHash } from "node:crypto";
import { EnergyError } from "./energy-error.js";
import { parseFinanceNumber } from "./finance-math.js";
import { annualBillUsageAliases, officeFields } from "./office-fields.js";
import { calculateOfficeFields } from "./office-formulas.js";
import { officeSurveyFields } from "./office-survey-form.js";
import type { EnergyConflict } from "./types.js";

type BaselineEvidence = {
  source: string;
  date: string;
  kind: "actual" | "estimate" | "demo";
};

type ProjectDataField = {
  id: string;
  label: string;
  group: string;
  unit?: string;
  value: string;
  source?: string;
  evidenceSource?: string;
  sourceDate?: string;
  kind: BaselineEvidence["kind"] | "unverified";
};

type OfficeProjectData = {
  schemaVersion: 1;
  inputRevision: number;
  fingerprint: string;
  fields: ProjectDataField[];
  conflicts: EnergyConflict[];
};

type BaselineReading = {
  value: number;
  inputIds: string[];
  method: "declared" | "annual-bill" | "monthly-total";
};

type BaselineMetric = {
  id: string;
  label: string;
  unit?: string;
  value?: number;
  inputIds: string[];
  required: boolean;
  method?: BaselineReading["method"];
  source?: string;
};

export type OfficeDatabaseBaselineVersion = {
  version: number;
  inputRevision: number;
  fingerprint: string;
  reviewer: string;
  reviewedAt: string;
  boundary: string;
  periodStart: string;
  periodEnd: string;
  metrics: BaselineMetric[];
  evidence: Record<string, BaselineEvidence>;
  projectData: OfficeProjectData;
  enabledDirections?: OfficeEnergyDirection[];
  approvalFingerprint?: string;
  findings?: OfficeSiteFinding[];
};

export const officeEnergyDirections = [
  { id: "water-saving", label: "节水改造" },
  { id: "rainwater", label: "雨水回用" },
  { id: "lighting", label: "照明系统优化" },
  { id: "solar-pv", label: "分布式光伏" },
  { id: "monitoring-platform", label: "能源监测平台" },
  { id: "heating-climate-compensation", label: "供热气候补偿" },
  { id: "heat-source", label: "热源改造" },
  { id: "ac-control", label: "分体空调控制" },
  { id: "office-control", label: "办公回路控制" },
  { id: "central-ac", label: "中央空调优化" },
  { id: "envelope", label: "围护结构保温" },
  { id: "solar-storage", label: "既有光伏配储" },
  { id: "hot-water", label: "生活热水热泵" },
  { id: "heat-recovery", label: "余热回收" },
  { id: "variable-drive", label: "水泵与风机变频" },
  { id: "transformer-efficiency", label: "变压器能效提升" },
] as const;
export type OfficeEnergyDirection = typeof officeEnergyDirections[number]["id"];

type OfficeSiteFinding = {
  id: string;
  label: string;
  observation: string;
  direction?: OfficeEnergyDirection;
  evidence: { fieldId: string; source: string; sourceDate?: string; kind: ProjectDataField["kind"] };
};

const observationDirections: Record<string, OfficeEnergyDirection | null> = {
  electricityIssue: null,
  lightingIssue: "lighting",
  waterIssue: "water-saving",
  heatingIssue: "heating-climate-compensation",
};

function siteFindings(fields: ProjectDataField[], signed: boolean): OfficeSiteFinding[] {
  return fields.flatMap(field => {
    if (!Object.hasOwn(observationDirections, field.id)) return [];
    const source = field.evidenceSource ?? field.source;
    if (!source || signed && (field.kind !== "actual" || !field.sourceDate)) return [];
    return [{ id: `observation:${field.id}`, label: field.label, observation: field.value,
      direction: observationDirections[field.id] ?? undefined,
      evidence: { fieldId: field.id, source, sourceDate: field.sourceDate, kind: field.kind } }];
  });
}

type EvidenceAnchor = { fieldId: string; value?: string | number; unit?: string; source?: string; sourceDate?: string; kind?: BaselineEvidence["kind"] };
type BaselineDiagnostic = {
  code: "conflict" | "missing" | "invalid" | "mismatch";
  fieldId: string;
  conflictId?: string;
  message: string;
  evidence: EvidenceAnchor[];
};

type OfficeDatabaseBaselineInput = {
  revision: number;
  values: Record<string, string>;
  provenance: Record<string, string>;
  conflicts: EnergyConflict[];
  versions?: OfficeDatabaseBaselineVersion[];
};

const surveyFieldById = new Map(officeSurveyFields.map(field => [field.id, field]));
const historyYears = ["historyYear1", "historyYear2", "historyYear3"];
const unset = /^(?:[-—–]+|【?待(?:核定?|输入|确认|补充|核实|填写)】?)$/u;

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function projectDataFingerprint(fields: ProjectDataField[], conflicts: EnergyConflict[]): string {
  return fingerprint([fields.map(({ id, value, unit, source, evidenceSource, sourceDate, kind }) =>
    [id, value, unit, source, evidenceSource, sourceDate, kind]), conflicts]);
}

function validYear(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 9999;
}

function canonicalInputs(input: OfficeDatabaseBaselineInput) {
  const values = Object.fromEntries(officeSurveyFields.flatMap(({ id }) => {
    const value = input.values[id]?.trim();
    return value && !unset.test(value) ? [[id, value]] : [];
  }));
  const provenance = { ...input.provenance };
  for (const [alias, id] of annualBillUsageAliases) {
    if (values[id] || !input.values[alias]?.trim()) continue;
    const amount = parseFinanceNumber(input.values[alias], officeFields.get(alias)?.unit);
    if (!Number.isFinite(amount) || amount < 0) continue;
    values[id] = String(amount * 10000);
    if (provenance[alias]) provenance[id] = provenance[alias];
  }
  return { values, provenance };
}

function applyEvidence(
  fields: ProjectDataField[], metrics: BaselineMetric[], evidence: Record<string, BaselineEvidence>,
) {
  const fieldEvidence = new Map(Object.entries(evidence));
  for (const metric of metrics) {
    if (!evidence[metric.id]) continue;
    for (const id of metric.inputIds) {
      if (!fieldEvidence.has(id)) fieldEvidence.set(id, evidence[metric.id]!);
    }
  }
  return fields.map(field => {
    const entry = fieldEvidence.get(field.id);
    return entry ? { ...field, evidenceSource: entry.source, sourceDate: entry.date, kind: entry.kind } : field;
  });
}

export function buildOfficeDatabaseBaseline(input: OfficeDatabaseBaselineInput) {
  const { revision, versions = [] } = input;
  const { values, provenance } = canonicalInputs(input);
  const has = (id: string) => Object.hasOwn(values, id);
  const number = (id: string) => parseFinanceNumber(values[id], surveyFieldById.get(id)?.unit);
  const yearId = has("baselineYear") ? "baselineYear" : "historyYear3";
  const year = number(yearId);
  const matchingYears = historyYears.filter(id => validYear(year) && number(id) === year);
  const conflicts = input.conflicts.filter(conflict => conflict.resolved === undefined
    && (surveyFieldById.has(conflict.field) || annualBillUsageAliases.has(conflict.field)));
  const approved = versions.at(-1);
  const previousFields = new Map(approved?.projectData.fields.map(field => [field.id, field]));
  function anchor(fieldId: string): EvidenceAnchor {
    const previous = previousFields.get(fieldId);
    const same = previous && previous.value === values[fieldId] && previous.source === provenance[fieldId];
    return { fieldId, value: values[fieldId], unit: surveyFieldById.get(fieldId)?.unit,
      source: same ? previous.evidenceSource ?? provenance[fieldId] : provenance[fieldId],
      ...(same && { sourceDate: previous.sourceDate, ...(previous.kind !== "unverified" && { kind: previous.kind }) }) };
  }
  const diagnostics: BaselineDiagnostic[] = conflicts.map(conflict => ({
    code: "conflict", fieldId: conflict.field, conflictId: conflict.id,
    message: `调研字段「${conflict.label}」存在未解决的资料冲突。`,
    evidence: conflict.options.map(option => ({ ...anchor(conflict.field), value: option.value, source: option.source, sourceDate: undefined, kind: undefined })),
  }));
  for (const id of ["projectName", "facilityUse"]) {
    if (!has(id)) diagnostics.push({ code: "missing", fieldId: id, message: `请在调研报告中填写${surveyFieldById.get(id)!.label}。`, evidence: [anchor(id)] });
  }
  const calculated = calculateOfficeFields(values);
  const rawReading = (id: string, method: BaselineReading["method"] = "declared"): BaselineReading[] =>
    has(id) ? [{ value: number(id), inputIds: [id], method }] : [];
  const annual = (prefix: string) => matchingYears.flatMap(id => rawReading(prefix + id.slice(-1), "annual-bill"));
  const monthly = (prefix: "electricity" | "water"): BaselineReading[] => {
    const inputIds = Array.from({ length: 12 }, (_, index) => `${prefix}Month${index + 1}`);
    if (!inputIds.every(has)) return [];
    return [{ value: calculated[`${prefix}MonthTotal`]!.value ?? NaN, inputIds, method: "monthly-total" }];
  };
  const reviewedInputs = new Set([
    "projectName", "facilityUse", "owner", "projectAddress", "serviceBoundary", "meteringMethod", "buildingComposition",
    "electricMeterCount", "waterMeterCount", "heatMeterCount", "heatCost", "heatBillingMode", ...historyYears,
  ]);
  function metric(id: string, candidates: BaselineReading[], required: boolean, validate: (value: number) => boolean): BaselineMetric {
    const { label, unit } = surveyFieldById.get(id)!;
    const preferred = candidates[0];
    for (const candidate of candidates) candidate.inputIds.forEach(inputId => reviewedInputs.add(inputId));
    const inputIds = preferred?.inputIds ?? [];
    const sources = [...new Set(inputIds.map(inputId => provenance[inputId]).filter(Boolean))];
    const source = sources.join("；") || undefined;
    const value = preferred?.value ?? NaN;
    const evidence = candidates.flatMap(candidate => candidate.inputIds.map(anchor));
    if (required && !preferred) diagnostics.push({ code: "missing", fieldId: id, message: `请在调研报告中补录${label}。`,
      evidence: id === "heatGj" ? ["heatGj", "measuredBaselineHeatGj", "heatCost", "heatPrice", ...annual("historyHeatCost").flatMap(reading => reading.inputIds)].map(anchor) : [anchor(id)] });
    else if (preferred && candidates.some(candidate => !validate(candidate.value))) {
      diagnostics.push({ code: "invalid", fieldId: id, message: `请在调研报告中核对${label}的数值或单位。`, evidence });
    } else if (candidates.slice(1).some(candidate => Math.abs(candidate.value - value) > Math.max(1e-7, Math.abs(value) * 1e-9))) {
      diagnostics.push({ code: "mismatch", fieldId: id, message: `${label}的同年度申报值、账单或月度合计不一致，请核对原始记录。`, evidence });
    }
    return { id, label, unit, inputIds, required, value: validate(value) ? value : undefined, source, method: preferred?.method };
  }
  const positive = (value: number) => Number.isFinite(value) && value > 0;
  const nonnegative = (value: number) => Number.isFinite(value) && value >= 0;
  const heatInputs = [...rawReading("measuredBaselineHeatGj"), ...rawReading("heatGj"), ...annual("historyHeat")];
  const gasoline = [...rawReading("gasolineL"), ...annual("historyGasoline")];
  const metrics = [
    metric("buildingArea", rawReading("buildingArea"), true, positive),
    metric("baselineYear", rawReading(yearId, yearId === "baselineYear" ? "declared" : "annual-bill"), true, validYear),
    metric("electricityKwh", [...rawReading("electricityKwh"), ...annual("historyElectricityKwh"), ...monthly("electricity")], true, positive),
    metric("waterM3", [...rawReading("waterM3"), ...annual("historyWaterM3"), ...monthly("water")], true, positive),
    // A heat bill establishes expense. Converting it into heat consumption is an estimate.
    metric("heatGj", heatInputs, Boolean(heatInputs.length || has("heatCost") || annual("historyHeatCost").length), nonnegative),
    metric("gasM3", rawReading("gasM3"), has("gasM3"), nonnegative),
    metric("gasolineL", gasoline, gasoline.length > 0, nonnegative),
  ].filter(metric => metric.required);
  const fields = officeSurveyFields.flatMap(({ id, label, group, unit }): ProjectDataField[] => {
    if (!has(id)) return [];
    const value = values[id]!;
    const source = provenance[id];
    const previous = previousFields.get(id);
    const current: ProjectDataField = { id, label, group, unit, value, source, kind: "unverified" };
    if (previous && previous.value === value && previous.source === source) {
      current.kind = previous.kind;
      current.sourceDate = previous.sourceDate;
      current.evidenceSource = previous.evidenceSource;
    }
    return [current];
  });
  const projectData: OfficeProjectData = {
    schemaVersion: 1, inputRevision: revision, fingerprint: projectDataFingerprint(fields, conflicts), fields, conflicts,
  };
  const dataFingerprint = fingerprint([
    metrics.map(({ id, value, inputIds }) => [id, value, inputIds]),
    [...reviewedInputs].sort().map(id => [id, values[id], provenance[id]]),
  ]);
  const projectFingerprint = fingerprint(fields.map(({ id, value, unit, source }) => [id, value, unit, source]));
  const currentFingerprint = approved?.enabledDirections === undefined ? dataFingerprint : projectFingerprint;
  const issues = diagnostics.map(issue => issue.message);
  const status = issues.length ? "incomplete" : approved ? (approved.fingerprint === currentFingerprint ? "approved" : "stale") : "ready";
  const yearLabel = validYear(year) ? String(year).padStart(4, "0") : undefined;
  const samePeriod = Boolean(yearLabel && approved?.periodEnd.startsWith(yearLabel));
  return {
    revision, status, issues, diagnostics, findings: siteFindings(fields, false), metrics, projectData, fingerprint: currentFingerprint, projectFingerprint, approved,
    directionOptions: officeEnergyDirections,
    boundary: approved?.boundary ?? values.serviceBoundary,
    periodStart: samePeriod ? approved?.periodStart : yearLabel && `${yearLabel}-01-01`,
    periodEnd: samePeriod ? approved?.periodEnd : yearLabel && `${yearLabel}-12-31`,
    history: versions.map(({ version, reviewer, reviewedAt, boundary, periodStart, periodEnd, enabledDirections }) =>
      ({ version, reviewer, reviewedAt, boundary, periodStart, periodEnd, enabledDirections })).reverse(),
  };
}

function text(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new EnergyError(`请填写有效的${label}。`, 400, "ENERGY_BASELINE_INPUT");
  }
  return value.trim();
}

function date(value: unknown, label: string): string {
  const day = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!day || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value || value.startsWith("0000")) {
    throw new EnergyError(`请填写有效的${label}（YYYY-MM-DD）。`, 400, "ENERGY_BASELINE_DATE");
  }
  return value;
}

function parseEvidence(value: unknown, label: string): BaselineEvidence {
  const entry = value as Partial<BaselineEvidence> | undefined;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)
    || (entry.kind !== "actual" && entry.kind !== "estimate" && entry.kind !== "demo")) {
    throw new EnergyError(`请登记「${label}」的资料来源、日期与数据类型。`, 400, "ENERGY_BASELINE_EVIDENCE");
  }
  return { source: text(entry.source, `${label}的资料来源`, 500), date: date(entry.date, `${label}的资料日期`), kind: entry.kind };
}

export function approveOfficeDatabaseBaseline(
  input: OfficeDatabaseBaselineInput,
  body: Record<string, unknown>,
  reviewedAt = new Date().toISOString(),
): OfficeDatabaseBaselineVersion {
  if (Object.keys(body).some(key => !["revision", "reviewer", "boundary", "periodStart", "periodEnd", "evidence", "enabledDirections"].includes(key))) {
    throw new EnergyError("基线核定包含无效字段。", 400, "ENERGY_BASELINE_INPUT");
  }
  if (body.revision !== input.revision) throw new EnergyError("项目数据已更新，请刷新后重新核定。", 409, "ENERGY_REVISION");
  const current = buildOfficeDatabaseBaseline(input);
  if (current.issues.length) throw new EnergyError(current.issues.join(" "), 409, "ENERGY_BASELINE_BLOCKED");
  const reviewer = text(body.reviewer, "核定人姓名", 80);
  const boundary = text(body.boundary, "计量边界", 500);
  const periodStart = date(body.periodStart, "基线起始日期");
  const periodEnd = date(body.periodEnd, "基线结束日期");
  const year = String(current.metrics.find(metric => metric.id === "baselineYear")!.value).padStart(4, "0");
  if (periodStart !== `${year}-01-01` || periodEnd !== `${year}-12-31`) {
    throw new EnergyError("调研年账单和逐月资料对应同一个完整自然年，请核对基准年与基线期间。", 400, "ENERGY_BASELINE_PERIOD");
  }
  if (!body.evidence || typeof body.evidence !== "object" || Array.isArray(body.evidence)) {
    throw new EnergyError("请登记基线指标的资料来源、日期与数据类型。", 400, "ENERGY_BASELINE_EVIDENCE");
  }
  const byMetric = body.evidence as Record<string, unknown>;
  const evidenceEntries = new Map<string, BaselineEvidence>();
  for (const { id, label } of current.metrics) {
    const evidence = parseEvidence(byMetric[id], label);
    if (evidence.kind !== "actual") {
      throw new EnergyError(`「${label}」需要实测、账单或台账依据。估算或演示值不能用于基线核定。`, 409, "ENERGY_BASELINE_ESTIMATE");
    }
    evidenceEntries.set(id, evidence);
  }
  const otherFields = new Map(current.projectData.fields.map(({ id, label }) => [id, label]));
  const baselineInputs = new Set(current.metrics.flatMap(metric => metric.inputIds));
  for (const id of Object.keys(byMetric).sort()) {
    if (evidenceEntries.has(id)) continue;
    const label = otherFields.get(id);
    if (!label) throw new EnergyError("来源登记包含未填写的项目字段。", 400, "ENERGY_BASELINE_EVIDENCE");
    const evidence = parseEvidence(byMetric[id], label);
    if (baselineInputs.has(id) && evidence.kind !== "actual") {
      throw new EnergyError(`「${label}」使用了估算或演示值，请核对实测或台账依据。`, 409, "ENERGY_BASELINE_ESTIMATE");
    }
    evidenceEntries.set(id, evidence);
  }
  const evidence = Object.fromEntries(evidenceEntries);
  const fields = applyEvidence(current.projectData.fields, current.metrics, evidence);
  const projectData = { ...current.projectData, fields, fingerprint: projectDataFingerprint(fields, current.projectData.conflicts) };
  const latest = current.approved;
  const rawDirections = body.enabledDirections;
  if (rawDirections !== undefined && (!Array.isArray(rawDirections) || new Set(rawDirections).size !== rawDirections.length
    || rawDirections.some(id => !officeEnergyDirections.some(direction => direction.id === id)))) {
    throw new EnergyError("请选择目录中的措施方向，每个方向只能启用一次。", 400, "ENERGY_BASELINE_DIRECTIONS");
  }
  const enabledDirections = rawDirections === undefined ? latest?.enabledDirections
    : officeEnergyDirections.filter(direction => (rawDirections as unknown[]).includes(direction.id)).map(direction => direction.id);
  const sourceFingerprint = enabledDirections === undefined ? current.fingerprint : current.projectFingerprint;
  if (latest?.fingerprint === sourceFingerprint && latest.projectData.fingerprint === projectData.fingerprint
    && latest.reviewer === reviewer && latest.boundary === boundary && latest.periodStart === periodStart
    && latest.periodEnd === periodEnd && JSON.stringify(latest.evidence) === JSON.stringify(evidence)
    && JSON.stringify(latest.enabledDirections) === JSON.stringify(enabledDirections)) return latest;
  const approvalFingerprint = fingerprint([sourceFingerprint, projectData.fingerprint, boundary, periodStart, periodEnd, reviewer, evidence, enabledDirections]);
  return {
    version: (latest?.version ?? 0) + 1, inputRevision: input.revision, fingerprint: sourceFingerprint,
    reviewer, reviewedAt, boundary, periodStart, periodEnd, metrics: current.metrics, evidence, projectData, enabledDirections, approvalFingerprint,
    findings: siteFindings(fields, true),
  };
}
