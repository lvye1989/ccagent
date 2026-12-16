import type { EnergyFact } from "./agent.js";
import type { OfficeAuditMonthlyLedger } from "./office-survey-audit-monthly-ledger.js";
import type { ReportedUtilityReference } from "./office-survey-audit-utility-references.js";
import type { EnergyPdfPage } from "./sourceDocuments.js";

type Claim = ReportedUtilityReference["claims"][number];
type Citation = Claim["citations"][number];
type Period = ReportedUtilityReference["period"];
type Reference = Pick<ReportedUtilityReference, "resource" | "unit" | "period" | "flow" | "flowLabel" | "reviewStatus"> &
  Claim & { companionClaims?: Claim[] };
type Line = { at: number; text: string };
type Page = { number: number; raw: string[]; lines: Line[] };
type Row = { year: number; month: number; key: string; printed: string; amount?: number; cost: number; line: Line };
export type OfficeAuditMissingMeterMonths = {
  sourceId: string;
  identity: EnergyFact;
  siteFacts: EnergyFact[];
  monthly: OfficeAuditMonthlyLedger[];
  references: Reference[];
  reviewReason: string;
};

const title = /^GREEN AUDIT REPORT ((?:19|20)\d{2})\s*-\s*['‘’]?(\d{2})$/iu;
const namedSite = /^(.{3,95}?\b(?:College|Institute|University|School)), ([\p{L}][\p{L} -]{1,54})$/iu;
const region = /^([\p{L}][\p{L} -]{1,54}) (\d{3}\s?\d{3}), ([\p{L}][\p{L} -]{1,40})$/u;
const campusAddress = /^(.{3,95}?\b(?:College|Institute|University|School)), ([\p{L}][\p{L} -]{1,54}), ([\p{L}][\p{L} -]{1,54}),? (\d{3}\s?\d{3}), ([\p{L}][\p{L} -]{1,40})$/iu;
const profileAddress = /^(?:(?:\d+\s+)?Address\s*)?:\s*([\p{L}][\p{L} -]{1,54}), ([\p{L}][\p{L} -]{1,54})\.\s*Pin:\s*(\d{3}\s?\d{3})$/iu;
const dateHeader = /^Month Electricity use in kWh Energy Charges Paid Rs\.$/iu;
const totalRow = /^Total for ((?:19|20)\d{2})\s*-\s*['‘’]?(\d{2}) ([\d,]+) ([\d,]+)$/iu;
const rowShape = /^([A-Za-z]{3,9}) ((?:19|20)\d{2}) (Door lock|[\d,]+) ([\d,]+)$/iu;
const unsupported = /\b(?:draft|sample|hypothetical|mock|illustrative|template|sub[- ]meter(?:ed|ing|s)?|meter (?:serves|shared with) another)\b/iu;
const printedNumber = /^(?:0|[1-9]\d{0,10}|[1-9]\d{0,2}(?:,\d{3}){1,3}|[1-9]\d?(?:,\d{2}){1,4},\d{3})$/u;
const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const clean = (text: string) => text.normalize("NFKC").replace(/[‐‑‒–—−]/gu, "-").trim().replace(/\s+/gu, " ");
const key = (text: string) => clean(text).toLowerCase().replace(/[,\s.]/gu, "");
const reviewReason = "原表有门锁导致的缺读。请逐月对照本校区原账单确认缺读前的购电记录，缺读月与其后读数按原件留档。";
const sum = (values: number[]) => values.reduce((amount, value) => amount + value, 0);

function one<T>(values: readonly T[]) {
  return values.length === 1 ? values[0] : undefined;
}

function physical(page: EnergyPdfPage, index: number): Page {
  const raw = page.text.split(/\r?\n/u);
  return { number: index + 1, raw, lines: raw.flatMap((line, at) => {
    const text = clean(line);
    return text ? [{ at, text }] : [];
  }) };
}

function clip(page: Page, head: Line, tail = head): Citation {
  return { page: page.number, startLine: head.at + 1, endLine: tail.at + 1, quote: page.raw.slice(head.at, tail.at + 1).join("\n") };
}

function location(clips: readonly Citation[]) {
  return clips.map(span => "第 " + span.page + " 页第 " + span.startLine +
    (span.startLine === span.endLine ? "" : "–" + span.endLine) + " 行").join(" · ");
}

function direct(field: string, value: string, scope: string, clips: Citation[], reviewRequired = false): EnergyFact {
  const locator = location(clips);
  return { field, value, reference: locator, evidence: { grade: "direct_quote", sourceKind: "audit", retrieval: "rule",
    locator, quote: clips.map(span => span.quote).join("\n\n"), projectScope: scope, ...(reviewRequired && { reviewRequired: true }) } };
}

function money(input: string | undefined) {
  return input && printedNumber.test(input) ? Number(input.replaceAll(",", "")) : undefined;
}

function reportSubject(pages: readonly Page[]) {
  const cover = pages[0];
  if (!cover || cover.lines.slice(0, 12).some(line => unsupported.test(line.text))) return;
  const titleAt = cover.lines.findIndex(line => title.test(line.text));
  const coverSite = cover.lines[titleAt - 2];
  const coverRegion = cover.lines[titleAt - 1];
  const reportTitle = cover.lines[titleAt];
  const heading = reportTitle && title.exec(reportTitle.text);
  const named = coverSite && namedSite.exec(coverSite.text);
  const located = coverRegion && region.exec(coverRegion.text);
  if (!reportTitle || !coverSite || !coverRegion || !heading || !named || !located) return;
  const firstYear = Number(heading[1]);
  const lastYear = firstYear + 1;
  if (lastYear % 100 !== Number(heading[2])) return;
  const profile = one(pages.slice(1, 16).flatMap(page => {
    if (!page.lines.slice(0, 6).some(line => /At a Glance|General Particulars/iu.test(line.text))) return [];
    const name = one(page.lines.flatMap((line, index) => {
      const value = /^Name of Educational Institution\s*:\s*(.+)$/iu.exec(line.text)?.[1];
      return value && key(value) === key(coverSite.text) ? [{ index, line }] : [];
    }));
    if (!name) return [];
    const surrounding = page.lines.slice(name.index + 1, name.index + 4);
    const address = one(surrounding.flatMap((line, index) => {
      const data = profileAddress.exec(line.text);
      if (!data || key(data[1]!) !== key(named[2]!) || key(data[2]!) !== key(located[1]!)) return [];
      const pin = data[3]!.replaceAll(" ", "");
      const labelled = /^\d*\s*Address/iu.test(line.text);
      const next = surrounding[index + 1];
      return pin === located[2]!.replaceAll(" ", "") && (labelled || next && /^\d+\s+Address$/iu.test(next.text))
        ? [{ proof: clip(page, line, labelled ? line : next!), pin }] : [];
    }));
    return address ? [{ name: clip(page, name.line), address }] : [];
  }));
  if (!profile) return;
  const compliance = one(pages.slice(1).flatMap(page => page.lines.slice(0, 10).flatMap((line, index) => {
    if (!/^Green Audit - Energy Audit$/iu.test(line.text)) return [];
    const label = page.lines[index + 1];
    const address = page.lines[index + 2];
    const year = /^Compliance Statement for AY ((?:19|20)\d{2})\s*-\s*['‘’]?(\d{2})$/iu.exec(label?.text ?? "");
    const campus = campusAddress.exec(address?.text ?? "");
    if (!year || !campus || Number(year[1]) !== firstYear || Number(year[2]) !== lastYear % 100 ||
        key(campus[1]! + "," + campus[2]!) !== key(coverSite.text) || key(campus[3]!) !== key(located[1]!) ||
        key(campus[5]!) !== key(located[3]!)) return [];
    return [{ page, site: campus[1]! + ", " + campus[2]!, shortName: campus[1]!, town: campus[2]!, district: campus[3]!,
      state: campus[5]!, proof: clip(page, line, address!) }];
  })));
  if (!compliance) return;
  const exactCertificate = pages[compliance.page.number];
  const certificateOffice = exactCertificate?.lines.slice(0, 13).findIndex(line => /^Energy Audit Certificate$/iu.test(line.text)) ?? -1;
  const certificate = certificateOffice >= 0 && exactCertificate ? exactCertificate.lines
    .slice(certificateOffice + 1, certificateOffice + 7).find(line => {
      const claim = line.text.split(/,\s*in accordance\b/iu)[0]!;
      return key(claim).startsWith(key(compliance.site + ", " + compliance.district)) && /\b\d{3}\s?\d{3}\b/u.test(claim);
    }) : undefined;
  const addressClips = [profile.address.proof, clip(cover, coverRegion), compliance.proof,
    ...(certificate && exactCertificate ? [clip(exactCertificate, certificate)] : [])];
  return { ...compliance, firstYear, lastYear, identityClips: [clip(cover, coverSite, reportTitle), profile.name, compliance.proof],
    addressClips };
}

function campusNarrative(page: Page, subject: NonNullable<ReturnType<typeof reportSubject>>) {
  const header = one(page.lines.filter(line => /^\d+(?:\.\d+)+\s+Energy Audit$/iu.test(line.text)));
  if (!header) return;
  return one(page.lines.flatMap((line, index) => {
    const previous = /^(.+?) in (.+?), (.+?) is currently paying an average$/iu.exec(line.text);
    const following = page.lines[index + 1];
    const rate = /^cost of Rs\.\s*([\d.]+) on every unit \(kWh\) of electricity it uses\b/iu.exec(following?.text ?? "");
    return previous && rate && line.at > header.at && key(previous[1]!) === key(subject.shortName) &&
      key(previous[2]!) === key(subject.town) && key(previous[3]!) === key(subject.district)
      ? [{ page, proof: clip(page, line, following!), rate: rate[1]! }] : [];
  }));
}

function monthKey(year: number, month: number) {
  return year + "-" + String(month).padStart(2, "0");
}

function observedRows(page: Page, subject: NonNullable<ReturnType<typeof reportSubject>>) {
  const header = one(page.lines.filter(line => dateHeader.test(line.text)));
  if (!header) return;
  const index = page.lines.indexOf(header);
  const rowLines = page.lines.slice(index + 1, index + 13);
  const rows = rowLines.map((line): Row | undefined => {
    const match = rowShape.exec(line.text);
    if (!match) return;
    const month = names.findIndex(name => name.toLowerCase() === match[1]!.toLowerCase()) + 1;
    const year = Number(match[2]);
    const missing = /^Door lock$/iu.test(match[3]!);
    const amount = missing ? undefined : money(match[3]);
    const cost = money(match[4]);
    if (!month || !missing && amount === undefined || cost === undefined) return;
    return { month, year, key: monthKey(year, month), printed: match[3]!, amount, cost, line };
  });
  if (rows.length !== 12 || rows.some(row => !row)) return;
  const monthly = rows as Row[];
  if (monthly[0]!.year !== subject.firstYear || monthly.at(-1)!.year !== subject.lastYear ||
      monthly.some((row, i) => i > 0 && row.year * 12 + row.month !== monthly[i - 1]!.year * 12 + monthly[i - 1]!.month + 1)) return;
  const subtotal = page.lines[index + 13];
  const declaration = subtotal && totalRow.exec(subtotal.text);
  const printedAmount = money(declaration?.[3]);
  const paid = money(declaration?.[4]);
  if (!subtotal || !declaration || Number(declaration[1]) !== subject.firstYear || Number(declaration[2]) !== subject.lastYear % 100 ||
      printedAmount === undefined || paid === undefined) return;
  const after = page.lines.slice(index + 14, index + 20);
  const caption = one(after.flatMap(line => {
    const label = /^Table (\d+(?:\.\d+)+): Monthly Electricity Consumption and Cost$/iu.exec(line.text)?.[1];
    return label ? [{ line, label }] : [];
  }));
  if (!caption) return;
  const intro = page.lines.slice(Math.max(0, index - 10), index);
  const cited = intro.some(line => line.text.includes("Table " + caption.label) && /\bsee Table\b/iu.test(line.text));
  if (!cited || intro.some(line => unsupported.test(line.text))) return;
  const rate = one(after.flatMap(line => {
    const value = /^Average per unit \(kWh\) cost = Rs\.\s*(\d+\.\d{2})$/iu.exec(line.text)?.[1];
    return value ? [{ line, value }] : [];
  }));
  const gap = one(monthly.filter(row => row.amount === undefined));
  if (!gap) return;
  return { page, header, rows: monthly, subtotal, printedAmount, paid, caption: caption.line, rate, gap };
}

function factFromRow(sourceId: string, site: string, row: Row, cards: Citation[]): EnergyFact {
  const locator = location(cards);
  const physicalSpan = (span: Citation) => ({ page: span.page, start: span.startLine, end: span.endLine, quote: span.startLine });
  return { field: "electricityMonth" + row.month, value: String(row.amount), reference: locator,
    evidence: { grade: "table_location", sourceKind: "audit", retrieval: "rule", reviewRequired: true,
      locator, quote: cards.map(span => span.quote).join("\n\n"), projectScope: site, sourceClassification: {
        kind: "audit", scope: site, unit: "kWh", sourceId, reference: locator, periodPrecision: "month",
        periodStart: row.key, periodEnd: row.key, sourcePage: physicalSpan(cards[0]!), supportingPages: cards.slice(1).map(physicalSpan),
      } } };
}

function readingPeriod(row: Row): Period {
  return { kind: "labelled-month", month: row.key, printed: names[row.month - 1] + " " + row.year };
}

function alternative(label: string, value: number, citations: Citation[]): Claim {
  return { label, value: String(value), citations, basis: "calculated-subtotal" };
}

function archival(result: OfficeAuditMissingMeterMonths, table: NonNullable<ReturnType<typeof observedRows>>,
  narrative: NonNullable<ReturnType<typeof campusNarrative>>, amount: number, paid: number, eligible: ReadonlySet<string>) {
  const { page, caption, header, subtotal, gap, rows } = table;
  const rawRows = clip(page, rows[0]!.line, rows.at(-1)!.line);
  const grid = [narrative.proof, clip(page, header), rawRows, clip(page, subtotal), clip(page, caption)];
  const { key: firstMonth } = rows[0]!;
  const { key: lastMonth } = rows.at(-1)!;
  const printed = names[rows[0]!.month - 1] + " " + rows[0]!.year + " – " + names[rows.at(-1)!.month - 1] + " " + rows.at(-1)!.year;
  const usePeriod: Period = { kind: "partial-billing-range", printed, firstMonth, lastMonth,
    observedMonths: rows.filter(row => row.amount !== undefined).map(row => row.key) };
  const chargePeriod: Period = { kind: "utility-month-range", printed, firstMonth, lastMonth };
  const show = (value: number, verified: number, label: string) => value === verified ? {} : {
    reviewStatus: "competing-reported-values" as const, companionClaims: [alternative(label, verified, [rawRows])],
  };
  result.references.push({ resource: "electricity", unit: "kWh", period: usePeriod, flow: "reported-incomplete-meter-read-total",
    reviewStatus: "incomplete-records", basis: "reported-summary", label: "原表仅加总已有 kWh 读数，含缺读后的未定口径记录",
    value: String(table.printedAmount), citations: grid, ...show(table.printedAmount, amount, "原表可见读数复算") },
  { resource: "electricity-cost", unit: "INR", period: chargePeriod, flow: "reported-meter-electricity-charges-paid",
    basis: "reported-summary", label: "跨期原表已付电费（含缺读月）", value: String(table.paid), citations: grid,
    ...show(table.paid, paid, "原表费用分行复算") });
  const gapProof = [clip(page, header), clip(page, gap.line), clip(page, caption), narrative.proof];
  result.references.push({ resource: "electricity", unit: "kWh", period: readingPeriod(gap), flow: "reported-meter-no-reading",
    reviewStatus: "incomplete-records", basis: "bill-reading", label: "原表未取得当期 kWh 读数",
    value: gap.printed, citations: gapProof },
  { resource: "electricity-cost", unit: "INR", period: readingPeriod(gap), flow: "reported-meter-no-reading-paid-charge",
    basis: "bill-reading", label: "缺读月实际已付电费（原表 Rs）", value: String(gap.cost), citations: gapProof });
  const afterGap = rows.indexOf(gap) + 1;
  for (const [index, row] of rows.entries()) {
    if (row.amount === undefined || eligible.has(row.key)) continue;
    const immediatelyFollows = index === afterGap;
    result.references.push({ resource: "electricity", unit: "kWh", period: readingPeriod(row),
      flow: "reported-meter-reading-outside-confirmed-run", reviewStatus: "meter-scope-review", basis: "bill-reading",
      label: immediatelyFollows ? "原表缺读后首笔用电，可能含前期未抄电量，账单范围待核" : "原表所记用电，该段独立计量范围待核",
      value: String(row.amount), citations: [clip(page, header), clip(page, row.line), clip(page, caption), narrative.proof,
        ...(immediatelyFollows ? [clip(page, gap.line)] : [])] });
  }
  if (table.rate && Number(table.rate.value) === Number(narrative.rate) && amount > 0) {
    const recomputed = Math.round(paid * 100 / amount) / 100;
    const proof = [clip(page, table.rate.line), narrative.proof, clip(page, gap.line), clip(page, subtotal)];
    result.references.push({ resource: "electricity-cost", unit: "INR/kWh", period: usePeriod,
      flow: "reported-incomplete-meter-blended-charge", reviewStatus: "incomplete-records", basis: "reported-summary",
      label: "原报告账期均价，已付费用含缺读月，该月无独立 kWh",
      value: table.rate.value, citations: proof, ...show(Number(table.rate.value), recomputed, "以原表实付费用和可见读数复算的历史比值") });
  }
}

export function readOfficeAuditMissingMeterMonths(pages: readonly EnergyPdfPage[], sourceId: string,
  signal?: AbortSignal): OfficeAuditMissingMeterMonths | undefined {
  signal?.throwIfAborted();
  const physicalPages = pages.map(physical);
  const subject = reportSubject(physicalPages);
  if (!subject) return;
  const result: OfficeAuditMissingMeterMonths = { sourceId,
    identity: direct("projectName", subject.site, subject.site, subject.identityClips),
    siteFacts: [direct("projectAddress", subject.town + ", " + subject.district + ", " + subject.state, subject.site, subject.addressClips, true)],
    monthly: [], references: [], reviewReason };
  const body = one(physicalPages.slice(1, subject.page.number - 1).flatMap(page => {
    const source = campusNarrative(page, subject);
    return source ? [source] : [];
  }));
  const next = body && physicalPages[body.page.number];
  const confirmed = next && observedRows(next, subject);
  if (!body || !confirmed) return result;
  const available = sum(confirmed.rows.flatMap(row => row.amount === undefined ? [] : [row.amount]));
  const paid = sum(confirmed.rows.map(row => row.cost));
  const verified = available === confirmed.printedAmount ? confirmed.rows.slice(0, confirmed.rows.indexOf(confirmed.gap))
    .filter(row => row.year === subject.firstYear) : [];
  const context = [clip(confirmed.page, confirmed.header), body.proof, clip(confirmed.page, confirmed.caption), subject.identityClips[0]!];
  if (verified.length) result.monthly.push({ year: subject.firstYear, table: confirmed.caption.text, conflicts: [],
    facts: verified.map(row => factFromRow(sourceId, subject.site, row, [clip(confirmed.page, row.line), ...context])) });
  archival(result, confirmed, body, available, paid, new Set(verified.map(row => row.key)));
  return result;
}
