import { z } from "zod";

export const surveyEvidenceGradeSchema = z.enum(["direct_quote", "table_location", "calculated", "model_inference"]);
export type SurveyEvidenceGrade = z.infer<typeof surveyEvidenceGradeSchema>;
const sourceLines = z.object({ start: z.number().int().positive(), end: z.number().int().positive(), quote: z.number().int().positive() });
const sourcePage = sourceLines.extend({ page: z.number().int().positive() }).refine(
  ({ start, end, quote }) => start <= quote && quote <= end,
);
export const verifiedSurveyEvidenceSchema = z.object({
  kind: z.enum(["meter", "audit", "survey", "estimate"]),
  sourceId: z.string().min(1),
  reference: z.string().min(1),
  scope: z.string().min(1),
  periodStart: z.string(),
  periodEnd: z.string(),
  periodPrecision: z.literal("month").optional(),
  unit: z.string().min(1),
  recordedOn: z.string().optional(),
  sourceLines: sourceLines.optional(),
  sourcePage: sourcePage.optional(),
  supportingPages: z.array(sourcePage).max(4).optional(),
});
export const factEvidenceSchema = z.object({
  grade: surveyEvidenceGradeSchema,
  quote: z.string().min(1).max(1000),
  locator: z.string().max(500).optional(),
  retrieval: z.literal("rule").optional(),
  reviewRequired: z.literal(true).optional(),
  projectScope: z.string().min(1).max(300).optional(),
  auditedUtilityScope: z.literal(true).optional(),
  auditedLedgerBaselineYear: z.number().int().min(1900).max(2099).optional(),
  sourceKind: z.enum(["meter", "audit", "survey", "estimate"]).optional(),
  sourceClassification: verifiedSurveyEvidenceSchema.optional(),
});
export type SurveyFactEvidence = z.infer<typeof factEvidenceSchema>;

export type SurveyMeasurementContext = Pick<z.infer<typeof verifiedSurveyEvidenceSchema>, "scope" | "periodStart" | "periodEnd" | "recordedOn">;

function calendarDate(value: string): string | undefined {
  const match = /^([1-9]\d{3})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/u.exec(value.normalize("NFKC").replace(/\s+/gu, ""));
  if (!match) return;
  const canonical = `${match[1]}-${match[2]!.padStart(2, "0")}-${match[3]!.padStart(2, "0")}`;
  const date = new Date(`${canonical}T00:00:00Z`);
  if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === canonical) return canonical;
}

/** Read only explicit measurement labels printed in the cited source block. */
export function readSurveyMeasurementContext(rows: readonly { label: string; value: string }[]): SurveyMeasurementContext | undefined {
  const values = (labels: RegExp) => rows.filter(row => labels.test(row.label)).map(row => row.value);
  const scopes = new Set(values(/^(?:计量|统计|核算)边界$/u).map(value => value.normalize("NFKC").trim().replace(/\s+/gu, " ")));
  const [scope] = scopes;
  if (scopes.size !== 1 || !scope || scope.length > 160 || /^(?:未知|不详|待核|待确认|同上|见表|本项目|全项目|不适用|n\/a|-)$/iu.test(scope)) return;
  const starts = values(/^(?:统计期|计量|账期|核算期)开始日期$/u).map(calendarDate);
  const ends = values(/^(?:统计期|计量|账期|核算期)结束日期$/u).map(calendarDate);
  for (const period of values(/^(?:统计期(?:间)?|计量期(?:间)?|核算期(?:间)?|账期)$/u)) {
    const dates = period.normalize("NFKC").split(/\s*(?:至|到|~|—|–)\s*|[ \t]+-[ \t]+/u);
    starts.push(dates.length === 2 ? calendarDate(dates[0]!) : undefined);
    ends.push(dates.length === 2 ? calendarDate(dates[1]!) : undefined);
  }
  const [periodStart] = starts, [periodEnd] = ends;
  if (!periodStart || !periodEnd || periodEnd < periodStart || starts.some(date => date !== periodStart) || ends.some(date => date !== periodEnd)) return;
  const recordedDates = values(/^(?:记录|出具)日期$/u).map(calendarDate);
  const [recordedOn] = recordedDates;
  return { scope, periodStart, periodEnd,
    ...(recordedOn && recordedOn >= periodEnd && recordedDates.every(date => date === recordedOn) && { recordedOn }) };
}

export const surveyEvidenceGradeRank: Readonly<Record<SurveyEvidenceGrade, number>> = {
  direct_quote: 4, table_location: 3, calculated: 2, model_inference: 1,
};
export const surveyEvidenceGradeLabel: Readonly<Record<SurveyEvidenceGrade, string>> = {
  direct_quote: "原文直引", table_location: "表格定位", calculated: "推算值", model_inference: "模型推断",
};
