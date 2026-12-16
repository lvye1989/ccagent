import type { EnergyFact } from "./agent.js";
import { readAirportChartRaster } from "./office-survey-audit-airport-chart.js";
import type { OfficeAuditMonthlyLedger } from "./office-survey-audit-monthly-ledger.js";
import type { ReportedUtilityReference } from "./office-survey-audit-utility-references.js";
import type { EnergyPdfPage } from "./sourceDocuments.js";

type Claim = ReportedUtilityReference["claims"][number];
type Citation = Claim["citations"][number];
type Row = { id: string; location: string; kwh: number; dollars: number; proof: Citation };
type Page = { number: number; lines: string[] };
type Scope = { site: string; address: string; proof: Citation[]; addressProof: Citation };
type Reference = Pick<ReportedUtilityReference, "resource" | "unit" | "period" | "flow" | "flowLabel" | "reviewStatus" | "comparisonGroup" | "visualChart"> &
  Pick<Claim, "label" | "value" | "citations" | "basis"> & { companionClaims?: Claim[] };

export type OfficeAuditAirportMeterConflict = {
  kind: "airport-meter-conflict";
  identity: EnergyFact;
  siteFacts: EnergyFact[];
  monthly: OfficeAuditMonthlyLedger[];
  references: Reference[];
  reviewReason: string;
  figure: { year: number; printed: Citation; group: string };
};

const heading = /^ASHRAE Level II Energy Audit Report$/iu;
const clean = (value: string) => value.normalize("NFKC").trim().replace(/[\u0002\u2010-\u2015\u2212]/gu, "-").replace(/\s+/gu, " ");
const key = (value: string) => clean(value).toLowerCase();
const digits = /^(?:0|[1-9]\d{0,9}|[1-9]\d{0,2}(?:,\d{3}){1,3})$/u;
const airportName = /^[\p{Script=Latin}][\p{Script=Latin}\d .,'’&-]{3,125} Airport$/u;

function one<T>(items: readonly T[]) {
  return items.length === 1 ? items[0] : undefined;
}

function find(page: Page, pattern: RegExp, first = 0, last = page.lines.length) {
  return page.lines.slice(first, last).flatMap((line, index) => {
    const match = pattern.exec(clean(line));
    return match ? [{ at: index + first, match }] : [];
  });
}

function cite(page: Page, start: number, end = start + 1): Citation {
  return { page: page.number, startLine: start + 1, endLine: end, quote: page.lines.slice(start, end).join("\n") };
}

function amount(value?: string) {
  return value && digits.test(value) ? Number(value.replaceAll(",", "")) : undefined;
}

function sameAirportReport(page: Page, site: string) {
  const prefix = page.lines.slice(0, 6);
  return prefix.some(line => key(line) === key(site)) && prefix.some(line => heading.test(clean(line)));
}

function bindAirport(pages: readonly Page[]): Scope | undefined {
  const cover = one(pages.slice(0, 4).flatMap(page => {
    const title = one(find(page, heading, 0, 14));
    const issued = one(find(page, /^[A-Za-z]+ (?:19|20)\d{2}$/u, 0, 19));
    const site = one(find(page, airportName, 0, 14));
    const authority = one(find(page, /^Provided by$/iu, 0, 14));
    if (!title || !issued || !site || !authority) return [];
    const locality = /^([\p{Script=Latin} .'-]+), [\p{Script=Latin} .'-]+$/u.exec(clean(page.lines[site.at + 1] ?? ""));
    return locality ? [{ site: site.match[0], city: locality[1]!, proof: cite(page, site.at, Math.max(title.at, issued.at, authority.at) + 1) }] : [];
  }));
  if (!cover) return;
  const source = one(pages.slice(1, 15).flatMap(page => sameAirportReport(page, cover.site) ? find(page, /^Project Name & Location$/iu, 0, 17)
    .flatMap(section => {
      const subject = clean(page.lines[section.at + 1] ?? "");
      const address = clean(page.lines[section.at + 2] ?? "");
      const city = /^([\p{Script=Latin} .'-]+),? [A-Z]{2} \d{5}(?:-\d{4})?$/u.exec(address)?.[1];
      const contact = key(page.lines[section.at + 3] ?? "");
      return key(subject) === key(cover.site) && city && key(city) === key(cover.city) && contact === "airport contact"
        ? [{ address, proof: cite(page, section.at, section.at + 3) }] : [];
    }) : []));
  const executive = one(pages.slice(1, 15).flatMap(page => sameAirportReport(page, cover.site) ? find(page, /^Executive Summary$/iu, 0, 13)
    .flatMap(section => {
      const notes = key(page.lines.slice(section.at + 1, section.at + 5).join(" "));
      return notes.includes("updated master plan for " + key(cover.site)) && notes.includes("energy audit of selected buildings at the airport")
        ? [cite(page, section.at, section.at + 4)] : [];
    }) : []));
  return source && executive ? { site: cover.site, address: source.address, proof: [cover.proof, executive, source.proof], addressProof: source.proof } : undefined;
}

const meterCaption = /^Figure \d+[: -]+Electricity Usage and Cost by Utility Meter$/iu;
const combinedCaption = /^Figure \d+[: -]+Total Electricity Usage from Jan(?:uary)? to Dec(?:ember)? ((?:19|20)\d{2})$/iu;

function tableScope(pages: readonly Page[], scope: Scope) {
  return one(pages.flatMap(page => {
    if (!sameAirportReport(page, scope.site)) return [];
    const section = one(find(page, /^Baseline Utility Summary$/iu, 0, 13));
    if (!section) return [];
    const prose = clean(page.lines.slice(section.at + 1, section.at + 3).join(" "));
    const dates = /^Electricity bills from January ((?:19|20)\d{2}) to December ((?:19|20)\d{2}) were collected and analyzed for all utility meters in the scope\. A summary of all utility meter annual electricity cost is provided below\.$/iu.exec(prose);
    const meter = one(find(page, meterCaption, section.at + 3, 64));
    const graph = one(find(page, combinedCaption, section.at + 3, 64));
    return dates && dates[1] === dates[2] && meter && graph && graph.match[1] === dates[1]
      ? [{ page, section: section.at, year: Number(dates[1]), meter: cite(page, meter.at), graph: cite(page, graph.at) }] : [];
  }));
}

function annualMeters(context: NonNullable<ReturnType<typeof tableScope>>) {
  const { page, section } = context;
  const discovered = find(page, /^(\d{3}-\d{3}-\d{3}) (.+?) ([\d,]+) \$\d+(?:\.\d+)? \$\s*([\d,]+) \d+(?:\.\d+)?%$/u, section + 3, 65);
  if (discovered.length < 2 || discovered.length > 32 || discovered.some((row, i) => row.at !== discovered[0]!.at + i) ||
      new Set(discovered.map(row => row.match[1])).size !== discovered.length) return;
  const rawHeader = page.lines.slice(discovered[0]!.at - 4, discovered[0]!.at).join(" ");
  if (!/Electricity Usage/i.test(rawHeader) || !/kWh\/year/iu.test(rawHeader) ||
      !/\$\/kWh/u.test(rawHeader) || !/\$\/year/u.test(rawHeader) || !/Total Cost/iu.test(rawHeader)) return;
  const labels = rawHeader + " " + page.lines.slice(discovered.at(-1)!.at + 2, discovered.at(-1)!.at + 6).join(" ");
  if (!/Utility Meter/iu.test(labels) || !/Location/iu.test(labels)) return;
  const totalsAt = discovered.at(-1)!.at + 1;
  const printed = /^(?:Total )?([\d,]+) \$\d+(?:\.\d+)? \$\s*([\d,]+)$/u.exec(clean(page.lines[totalsAt] ?? ""));
  const electricity = amount(printed?.[1]), dollars = amount(printed?.[2]);
  if (electricity === undefined || dollars === undefined) return;
  const rows: Row[] = [];
  for (const { match, at } of discovered) {
    const kwh = amount(match[3]), bill = amount(match[4]);
    if (kwh === undefined || bill === undefined) return;
    rows.push({ id: match[1]!, location: match[2]!, kwh, dollars: bill, proof: cite(page, at) });
  }
  if (rows.reduce((total, row) => total + row.kwh, 0) !== electricity || rows.reduce((total, row) => total + row.dollars, 0) !== dollars) return;
  return { rows, electricity, dollars, header: cite(page, discovered[0]!.at - 4, discovered[0]!.at),
    full: cite(page, discovered[0]!.at, totalsAt + 1), total: cite(page, totalsAt), period: cite(page, section, section + 3) };
}

function modelReferences(pages: readonly Page[], scope: Scope, recorded?: number): Reference[] {
  return one(pages.flatMap(page => {
    if (!sameAirportReport(page, scope.site)) return [];
    const figure = one(find(page, /^Figure \d+[: -]+Annual Results Breakdown for Aggregated Measures \(All Meters\)$/iu));
    const base = one(find(page, /^B0 Baseline Utility Usage ([\d,]+) \$([\d,]+) 0\.0%$/u));
    const projection = one(find(page, /^ECM\d+ Individual Solar PV Installations ([\d,]+) \$[\d,]+ \d+(?:\.\d+)?%$/u));
    if (!figure || !base || !projection || projection.at <= base.at || Math.abs(base.at - figure.at) > 34) return [];
    const schema = clean(page.lines.slice(Math.max(0, base.at - 11), base.at).join(" "));
    if (!schema.includes("(kWh/year)") || !schema.includes("($/year)") || numberLikeBaseline(base.match[1], recorded) === false) return [];
    const costs = amount(base.match[2]), solar = amount(projection.match[1]);
    if (costs === undefined || solar === undefined) return [];
    return [[{
      resource: "electricity-cost", unit: "USD", flow: "modelled-baseline-electricity-cost",
      flowLabel: "汇总措施表B0模型基线电费", label: "年度措施汇总中的模型基线用费", value: String(costs), basis: "reported-summary",
      period: { kind: "scenario-annual", printed: "B0 Baseline Utility Usage" }, citations: [cite(page, base.at), cite(page, figure.at)],
    }, {
      resource: "electricity", unit: "kWh", flow: "modelled-purchase-after-proposed-pv",
      flowLabel: "计划安装光伏后的预测剩余购电量", label: "光伏方案表所列剩余年用电预测", value: String(solar), basis: "scenario-projection",
      period: { kind: "scenario-annual", printed: "Individual Solar PV Installations" }, citations: [cite(page, projection.at), cite(page, figure.at)],
    }] satisfies Reference[]];
  })) ?? [];
}

function numberLikeBaseline(value: string | undefined, recorded?: number) {
  const parsed = amount(value);
  return parsed !== undefined && (recorded === undefined || parsed === recorded);
}

function siteFact(scope: Scope, field: string, value: string, proofs: Citation[], reviewRequired?: true): EnergyFact {
  const locator = proofs.map(({ page, startLine, endLine }) => "第 " + page + " 页第 " + startLine +
    (startLine === endLine ? "" : "–" + endLine) + " 行").join(" · ");
  return { field, value, reference: locator, evidence: { projectScope: scope.site, sourceKind: "audit", retrieval: "rule",
    grade: "direct_quote", locator, quote: proofs.map(proof => proof.quote).join("\n\n"), ...(reviewRequired && { reviewRequired }) } };
}

/** Preserve the printed meter table and separate modelling claims before attempting chart recognition. */
export function readOfficeAuditAirportMeterConflict(input: readonly EnergyPdfPage[], sourceId: string,
  signal?: AbortSignal): OfficeAuditAirportMeterConflict | undefined {
  if (!sourceId.trim()) return;
  const pages = input.map(({ text }, index) => {
    signal?.throwIfAborted();
    return { number: index + 1, lines: text.split(/\r?\n/u) };
  });
  const scope = bindAirport(pages);
  if (!scope) return;
  const context = tableScope(pages, scope);
  if (!context) return;
  const table = annualMeters(context);
  const year = context.year;
  const period = { kind: "calendar-year", year, printed: "January–December " + year } as const;
  const group = "airport-meter-chart:" + sourceId + ":" + year;
  const references: Reference[] = [];
  if (table) {
    const proof = [table.period, table.header, table.full, context.meter];
    references.push({
      resource: "electricity", unit: "kWh", flow: "audited-utility-meter-total", flowLabel: "机场审计范围内全部表号的用量",
      label: "逐表核对后的原表年度购电汇总", value: String(table.electricity), basis: "bill-subtotal", period,
      reviewStatus: "incomplete-records", comparisonGroup: group, citations: [...proof, context.graph],
    }, {
      resource: "electricity-cost", unit: "USD", flow: "audited-utility-bill-total", flowLabel: "实际账单美元费用",
      label: "逐表核对后的原表年度账单费用", value: String(table.dollars), basis: "bill-subtotal", period, citations: proof,
    });
    for (const row of table.rows) references.push({
      resource: "electricity", unit: "kWh", flow: "device-meter-annual-purchase",
      flowLabel: row.location + " · " + row.id + (/^Unknown$/iu.test(row.location) ? "（原表未识别用途）" : ""),
      label: "原表分表账单用量 · " + row.location, value: String(row.kwh), basis: "reported-summary", period,
      citations: [table.period, table.header, row.proof, context.meter],
    });
  }
  return { kind: "airport-meter-conflict", identity: siteFact(scope, "projectName", scope.site, scope.proof),
    siteFacts: [siteFact(scope, "projectAddress", scope.address, [scope.addressProof], true)], monthly: [],
    references: [...references, ...modelReferences(pages, scope, table?.electricity)], figure: { year, printed: context.graph, group },
    reviewReason: "已保留机场审计范围内各电表账单和原表年度合计。图表数据标注待核，本资料仅供查阅。"
  };
}

/** When bounded local raster verification is unavailable, this yields the native references unchanged. */
export async function verifyOfficeAuditAirportMeterConflict(pages: readonly EnergyPdfPage[], sourceId: string, bytes: Uint8Array,
  signal?: AbortSignal, bound?: OfficeAuditAirportMeterConflict): Promise<OfficeAuditAirportMeterConflict | undefined> {
  signal?.throwIfAborted();
  const audit = bound ?? readOfficeAuditAirportMeterConflict(pages, sourceId, signal);
  const table = audit?.references.find(item => item.flow === "audited-utility-meter-total");
  if (!audit || !table) return audit;
  const { figure } = audit;
  const chart = await readAirportChartRaster(bytes, sourceId, figure.printed.page, figure.year, signal);
  if (!chart) return audit;
  const chartSum = chart.values.reduce((sum, label) => sum + Number(label.value), 0);
  const conflict = table.value !== String(chartSum);
  const reviewStatus = conflict ? "competing-reported-values" as const : undefined;
  const comparedAnnual: Reference = {
    ...table, reviewStatus,
    flowLabel: "机场审计范围内的逐表账单汇总与原图柱标注",
    companionClaims: [{ label: "原图十二根柱标注电量的核算合计",
      value: String(chartSum), basis: "calculated-subtotal", citations: [figure.printed] }],
    visualChart: { method: "pdf-raster-chart-ocr", page: figure.printed.page, caption: figure.printed,
      dimensions: chart.dimensions, imageSha256: chart.imageSha256,
      labels: chart.values.map((label, index) => ({ ...label, month: figure.year + "-" + String(index + 1).padStart(2, "0") })) },
  };
  return {
    ...audit, references: audit.references.map(item => item === table ? comparedAnnual : item),
    reviewReason: conflict
      ? "原表年度购电总量与原图十二根柱标注合计相差 " + Math.abs(Number(table.value) - chartSum) + " kWh。两项均保留供复核。"
      : "原表年度购电总量与原图十二根柱标注合计一致，均保留作为原件参考。",
  };
}
