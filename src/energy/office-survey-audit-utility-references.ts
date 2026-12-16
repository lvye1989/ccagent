import { z } from "zod";
import type { EnergyFact } from "./agent.js";
import { readOfficeAuditAirportMeterConflict, verifyOfficeAuditAirportMeterConflict } from "./office-survey-audit-airport-meter-conflict.js";
import { readOfficeAuditMissingMeterMonths } from "./office-survey-audit-missing-meter-months.js";
import type { OfficeAuditMonthlyLedger } from "./office-survey-audit-monthly-ledger.js";
import { readOfficePublishedExcludedEquipmentCase, verifyOfficePublishedExcludedEquipmentCase } from "./office-survey-published-excluded-equipment.js";
import { readEnergyPdfPages, type EnergyPdfPage } from "./sourceDocuments.js";

const physicalCitationSchema = z.object({
  page: z.number().int().positive(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  quote: z.string().min(1),
}).refine(({ startLine, endLine }) => startLine <= endLine);
const claimSchema = z.object({
  label: z.string().min(1),
  value: z.string().min(1),
  approximate: z.literal(true).optional(),
  basis: z.enum(["reported-summary", "bill-reading", "bill-subtotal", "bill-average", "scenario-projection", "installed-capacity",
    "reported-savings", "attributed-shared-use", "estimated-equivalent", "expense-share", "calculated-subtotal", "reported-difference"]).optional(),
  citations: z.array(physicalCitationSchema).min(1),
});
const labelledPeriod = z.object({ printed: z.string().min(1) });
const monthKey = z.string().regex(/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/u);
const periodYear = z.number().int().min(1900).max(2099);
const periodSchema = z.discriminatedUnion("kind", [
  labelledPeriod.extend({ kind: z.literal("calendar-year"), year: periodYear }),
  labelledPeriod.extend({ kind: z.literal("reported-year-range"), firstYear: periodYear, lastYear: periodYear }),
  labelledPeriod.extend({ kind: z.literal("billing-statement"), ending: z.string(), days: z.number().int().positive() }),
  labelledPeriod.extend({ kind: z.literal("billing-range"), firstEnding: z.string(), lastEnding: z.string(),
    days: z.number().int().positive() }),
  labelledPeriod.extend({ kind: z.literal("annualized"), firstEnding: z.string(), lastEnding: z.string(),
    days: z.number().int().positive(), sourceDays: z.number().int().positive() }),
  labelledPeriod.extend({ kind: z.literal("fiscal-year") }),
  labelledPeriod.extend({ kind: z.literal("fiscal-month-series"), firstMonth: monthKey, lastMonth: monthKey }),
  labelledPeriod.extend({ kind: z.literal("utility-month-range"), firstMonth: monthKey, lastMonth: monthKey }),
  labelledPeriod.extend({ kind: z.literal("partial-billing-range"), firstMonth: monthKey, lastMonth: monthKey,
    observedMonths: z.array(monthKey).min(1) }),
  labelledPeriod.extend({ kind: z.literal("labelled-month"), month: monthKey }),
  labelledPeriod.extend({ kind: z.literal("scenario-annual") }),
  labelledPeriod.extend({ kind: z.literal("audit-parameter") }),
  labelledPeriod.extend({ kind: z.literal("reported-academic-year") }),
  labelledPeriod.extend({ kind: z.literal("audit-as-of"), date: z.string().regex(/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u).optional() }),
  labelledPeriod.extend({ kind: z.literal("unresolved-measure-period") }),
  labelledPeriod.extend({ kind: z.literal("undated-annual") }),
  labelledPeriod.extend({ kind: z.literal("dated-interval"), start: z.string(), end: z.string() }),
]);
export const reportedUtilityReferenceSchema = z.object({
  kind: z.enum(["calendar-comparison", "fiscal-comparison", "period-comparison", "billed-utility"]),
  site: z.string().min(1),
  projectAlias: z.string().min(1).optional(),
  resource: z.enum(["electricity", "natural-gas", "diesel", "solar", "water", "composite-energy", "combined-thermal",
    "lpg", "energy-equivalent", "electricity-cost", "construction-duration", "building-area", "site-area", "energy-intensity"]),
  unit: z.enum(["kWh", "Therms", "kWh/month", "kW", "kWp", "kVA", "kVAh", "L", "m³", "%", "kg", "kGal", "ft²", "INR", "INR/kWh", "USD", "元", "元/kWh", "万元", "万kWh", "个月", "units", "panels", "tce", "m²", "万平方米", "acre", "kWh/m²", "MMBtu", "kBtu"]),
  flow: z.string().min(1).optional(),
  flowLabel: z.string().min(1).optional(),
  meteredBoundary: z.object({
    status: z.enum(["documented-subset", "unresolved"]),
    label: z.string().min(1),
    citations: z.array(physicalCitationSchema).min(1),
  }).optional(),
  reviewStatus: z.enum(["competing-reported-values", "incomplete-records", "unresolved-carrier-boundary", "shared-account", "draft-source", "estimated-value", "highlighted-value", "meter-scope-review", "reported-unit-review"]).optional(),
  sharedAccount: z.object({ supplier: z.string().min(1), accountHolder: z.string().min(1), meterSite: z.string().min(1),
    participants: z.array(z.string().min(1)).min(2), independentMeter: z.literal(false) }).optional(),
  comparisonGroup: z.string().min(1).optional(),
  visualEvidence: z.object({ method: z.literal("pdf-vector-fill"), page: z.number().int().positive(),
    cell: z.tuple([z.number(), z.number(), z.number(), z.number()]), fill: z.string().regex(/^#[0-9a-f]{6}$/u),
    legendFill: z.string().regex(/^#[0-9a-f]{6}$/u), legend: physicalCitationSchema }).optional(),
  visualChart: z.object({ method: z.literal("pdf-raster-chart-ocr"), page: z.number().int().positive(),
    caption: physicalCitationSchema, imageSha256: z.string().regex(/^[0-9a-f]{64}$/u),
    dimensions: z.tuple([z.number().int().positive(), z.number().int().positive()]),
    labels: z.array(z.object({ month: monthKey, printed: z.string().min(1), value: z.string().regex(/^\d+$/u),
      box: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative(), z.number().int().positive(), z.number().int().positive()]) })).min(1).max(12),
  }).optional(),
  period: periodSchema,
  claims: z.array(claimSchema).min(1),
  reportedPeriods: z.array(labelledPeriod.extend({ label: z.string().min(1), firstMonth: monthKey, lastMonth: monthKey,
    citations: z.array(physicalCitationSchema).min(1) })).optional(),
  observations: z.array(z.object({ printed: z.string().min(1), month: monthKey, value: z.string().min(1),
    exactCalendarMonth: z.literal(false), citation: physicalCitationSchema })).optional(),
});
export type ReportedUtilityReference = z.infer<typeof reportedUtilityReferenceSchema>;

export type OfficeRecentUtilityEvidence = {
  identity: EnergyFact;
  siteFacts: EnergyFact[];
  monthly: OfficeAuditMonthlyLedger[];
  references: ReportedUtilityReference[];
  reviewReason: string;
};

export async function collectOfficeRecentUtilityEvidence(pages: readonly EnergyPdfPage[], sourceId: string,
  bytes?: Uint8Array, signal?: AbortSignal): Promise<OfficeRecentUtilityEvidence | undefined> {
  signal?.throwIfAborted();
  const missing = readOfficeAuditMissingMeterMonths(pages, sourceId, signal);
  const airport = missing ? undefined : readOfficeAuditAirportMeterConflict(pages, sourceId, signal);
  const grid = missing ?? (airport && bytes
    ? await verifyOfficeAuditAirportMeterConflict(pages, sourceId, bytes, signal, airport) ?? airport : airport);
  if (grid) {
    const { identity, siteFacts, monthly, reviewReason } = grid;
    const site = identity.value;
    const references: ReportedUtilityReference[] = grid.references.map(({ label, value, citations, basis, companionClaims, ...item }) => ({
      kind: "billed-utility", site, ...item,
      claims: [{ label, value, citations, basis: basis ?? "reported-summary" }, ...(companionClaims ?? [])],
    }));
    for (const series of monthly) {
      for (const fact of series.facts) {
        const context = fact.evidence?.sourceClassification;
        if (context?.periodPrecision !== "month" || !context.sourcePage) continue;
        const spans = [context.sourcePage, ...(context.supportingPages ?? [])];
        const citations = spans.flatMap(({ page, start, end }) => {
          const quote = pages[page - 1]?.text.split(/\r?\n/u).slice(start - 1, end).join("\n");
          return quote?.trim() ? [{ page, startLine: start, endLine: end, quote }] : [];
        });
        if (citations.length !== spans.length) continue;
        references.push({
          kind: "billed-utility", site, resource: "electricity", unit: "kWh", flow: "grid-purchased",
          reviewStatus: "meter-scope-review",
          period: { kind: "labelled-month", month: context.periodStart, printed: context.periodStart },
          claims: [{ basis: "bill-reading", label: "原表所列月购电量", value: fact.value, citations }],
        });
      }
    }
    return { identity, siteFacts, monthly, references, reviewReason };
  }
  const published = bytes ? await verifyOfficePublishedExcludedEquipmentCase(pages, sourceId, bytes, signal)
    : readOfficePublishedExcludedEquipmentCase(pages, sourceId, signal);
  if (published) return {
    identity: published.identity, siteFacts: published.siteFacts, monthly: [], references: published.references,
    reviewReason: "全院历史账单、合同基准和已报告节约结果分别留档，供核对原件及计量边界。",
  };
}

export async function readOfficeRecentUtilityPdf(bytes: Uint8Array, sourceId: string, signal?: AbortSignal) {
  let pages: EnergyPdfPage[];
  try { pages = await readEnergyPdfPages(bytes, signal); }
  catch { signal?.throwIfAborted(); return; }
  return collectOfficeRecentUtilityEvidence(pages, sourceId, bytes, signal);
}

export function recentUtilityVerificationPending(references: readonly ReportedUtilityReference[]) {
  return references.some(reference => reference.flow === "audited-utility-meter-total" && !reference.visualChart)
    || (references.some(reference => reference.flow === "published-contract-electricity-baseline")
      && !references.some(reference => reference.flow === "published-retrofit-floor-area"));
}

export function auditUtilitySiteKey(name: string) {
  return name.normalize("NFKC").trim().toLowerCase()
    .replace(/^(?:《(.+)》|“(.+)”|「(.+)」|"(.+)")$/u, (_whole, book, double, corner, straight) =>
      book ?? double ?? corner ?? straight)
    .replace(/\b(college|university|campus|institute)\s*,\s*(?=[a-z])/gu, "$1 ")
    .replace(/[‐‑‒–—−]/gu, "-").replace(/\s+/gu, "");
}

export function recentUtilityReferenceMatches(reference: ReportedUtilityReference, query: string, name = "") {
  const { period, claims, resource, unit } = reference;
  const terms: Record<string, string> = {
    electricity: "电量 用电量 用电 购电 账单 分表 electricity",
    "electricity-cost": "电费 电价 账单 cost",
    "building-area": "改造面积 建筑面积",
    "composite-energy": "综合节能 标准煤",
    "construction-duration": "建设期 施工期",
  };
  const periodText = "month" in period ? period.month.replace(/^(\d{4})-0?(\d+)$/u, "$1年$2月") : "";
  const searchable = [
    reference.site, name, resource, terms[resource], unit, reference.flowLabel, reference.meteredBoundary?.label,
    period.printed, periodText, ...claims.flatMap(claim => [claim.label, claim.value]),
  ].join(" ");
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/(?<=\d),(?=\d{3}\b)/gu, "");
  const normalized = normalize(searchable);
  const compact = normalized.replace(/\s+/gu, "");
  return normalize(query).trim().split(/[\s,，、]+/u).every(term => normalized.includes(term) || compact.includes(term));
}
