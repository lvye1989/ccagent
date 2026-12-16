import { createHash } from "node:crypto";
import { extractAuditEvidence, type AuditBill } from "../../energy/office-audit-extraction.js";
import { officeFields } from "../../energy/office-fields.js";
import { readEnergyPdfPages, type EnergyPdfPage } from "../../energy/sourceDocuments.js";
import type { AuditReportField } from "./audit-report-fields.js";

export type VerifiedMonthlyBillField = AuditReportField & { periodYear: number };

function locateBillRow(page: EnergyPdfPage, bill: AuditBill) {
  const matches = page.text.split(/\r?\n/u).flatMap((quote, index) => {
    // Locate the exact source row for a bill already validated by extractAuditEvidence.
    const row = /^\d+\s+(\d{4})\s*年\s*(\d{1,2})\s*月\s+(\S+)\s+(\S+)\s+(\S+)$/u.exec(quote.normalize("NFKC").trim());
    if (!row || Number(row[1]) !== bill.year || Number(row[2]) !== bill.month ||
      Number(row[3]) !== bill.quantity || Number(row[4]) !== bill.amount || Number(row[5]) !== bill.price) return [];
    return [{ quote, line: index + 1, quantity: row[3]! }];
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function suggestBaselineYear(
  pages: readonly EnergyPdfPage[], audit: ReturnType<typeof extractAuditEvidence>,
): AuditReportField | undefined {
  const pageNumber = audit.sources.find(source => source.id === "balance")?.pages[0];
  if (!pageNumber) return;
  const sourceLines = pages[pageNumber - 1]?.text.split(/\r?\n/u) ?? [];
  const caption = `表5-11${audit.year}年${audit.projectName}能源资源实物消费平衡表`;
  const matches = sourceLines.flatMap((quote, index) =>
    quote.normalize("NFKC").replace(/\s+/gu, "") === caption ? [{ quote, line: index + 1 }] : []);
  if (matches.length !== 1) return;

  const { quote, line } = matches[0]!;
  const value = String(audit.year);
  const id = createHash("sha256").update(`baselineYear\0${pageNumber}\0${line}\0${quote}`).digest("hex").slice(0, 24);
  return {
    id, fieldId: "baselineYear", label: officeFields.get("baselineYear")!.label, unit: "年",
    value, reportedValue: value, reportedUnit: "年", confidence: 0.9, reviewable: true,
    reasons: ["审计区间末年，请确认项目基准年。"],
    evidence: {
      chunkId: `bill-${pageNumber}-${line}`, page: pageNumber, startLine: line, endLine: line, quote,
      section: "审计区间末年及同年能源资源实物消费平衡表", table: "表5-11",
    },
  };
}

export function extractVerifiedMonthlyBills(pages: readonly EnergyPdfPage[], verified?: ReturnType<typeof extractAuditEvidence>): AuditReportField[] {
  let audit: ReturnType<typeof extractAuditEvidence>;
  try { audit = verified ?? extractAuditEvidence(pages); }
  catch { return []; }

  const correctedElectricityUnit = audit.issues.some(issue => issue.includes("表5-6电量列标成 m³"));
  const bills: VerifiedMonthlyBillField[] = audit.bills.flatMap(bill => {
    if (bill.year !== audit.year) return [];
    const page = pages[bill.page - 1];
    const row = page && locateBillRow(page, bill);
    if (!row) return [];

    const fieldId = `${bill.resource}Month${bill.month}`;
    const { label, unit } = officeFields.get(fieldId)!;
    const water = bill.resource === "water";
    const table = water ? "表5-7" : "表5-6";
    const corrected = !water && correctedElectricityUnit;
    const section = `${bill.year} 年基准年逐月${water ? "用水" : "用电"}发票量${corrected ? "（电量单位经表5-11核验）" : ""}`;
    const id = createHash("sha256").update(`${fieldId}\0${bill.page}\0${row.line}\0${row.quote}`).digest("hex").slice(0, 24);
    return [{
      id, fieldId, label, unit, periodYear: bill.year, value: String(bill.quantity), reportedValue: row.quantity,
      reportedUnit: corrected ? "m³" : unit, confidence: 1, reviewable: true, reasons: [],
      evidence: {
        chunkId: `bill-${bill.page}-${row.line}`, page: bill.page, startLine: row.line, endLine: row.line,
        section, table, quote: row.quote,
      },
    }];
  });
  const baseline = bills.length > 0 ? suggestBaselineYear(pages, audit) : undefined;
  return baseline ? [baseline, ...bills] : bills;
}

export async function readVerifiedMonthlyBills(bytes: Uint8Array, signal?: AbortSignal): Promise<AuditReportField[]> {
  signal?.throwIfAborted();
  try {
    const pages = await readEnergyPdfPages(bytes, signal);
    signal?.throwIfAborted();
    return extractVerifiedMonthlyBills(pages);
  } catch {
    signal?.throwIfAborted();
    return [];
  }
}
