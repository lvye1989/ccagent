import { z } from "zod";

export const surveyEvidenceGradeSchema = z.enum(["direct_quote", "table_location", "calculated", "model_inference"]);
export type SurveyEvidenceGrade = z.infer<typeof surveyEvidenceGradeSchema>;
export const verifiedSurveyEvidenceSchema = z.object({
  kind: z.enum(["meter", "audit", "survey", "estimate"]),
  sourceId: z.string().min(1),
  reference: z.string().min(1),
  scope: z.string().min(1),
  periodStart: z.string(),
  periodEnd: z.string(),
  unit: z.string().min(1),
  recordedOn: z.string().optional(),
});
export const factEvidenceSchema = z.object({
  grade: surveyEvidenceGradeSchema,
  quote: z.string().min(1).max(1000),
  locator: z.string().max(500).optional(),
  sourceKind: z.enum(["meter", "audit", "survey", "estimate"]).optional(),
  sourceClassification: verifiedSurveyEvidenceSchema.optional(),
});
export type SurveyFactEvidence = z.infer<typeof factEvidenceSchema>;
export const surveyEvidenceGradeRank: Readonly<Record<SurveyEvidenceGrade, number>> = {
  direct_quote: 4, table_location: 3, calculated: 2, model_inference: 1,
};
export const surveyEvidenceGradeLabel: Readonly<Record<SurveyEvidenceGrade, string>> = {
  direct_quote: "原文直引", table_location: "表格定位", calculated: "推算值", model_inference: "模型推断",
};
