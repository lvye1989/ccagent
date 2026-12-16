import { createHash } from "node:crypto";
import { hasPhysicalPdfRaisedSquareUnit } from "../tools/documentConversionRuntime.js";
import type { EnergyFact } from "./agent.js";
import type { ReportedUtilityReference } from "./office-survey-audit-utility-references.js";
import type { EnergyPdfPage } from "./sourceDocuments.js";

type Span = { index: number; start: number; end: number };
type Line = { at: number; text: string };
type Page = { index: number; raw: string[]; lines: Line[] };
type Reference = Pick<ReportedUtilityReference, "resource" | "unit" | "period" | "flow" | "flowLabel" | "meteredBoundary">;
type Area = { value: string; index: number; inlineUnit: boolean; spans: [Span, Span] };
type CaseProfile = {
  site: string;
  caseScope: string;
  reportedInstitution: string;
  documentId: string;
  referenceOnly: true;
  spans: Span[];
  observations: [];
};
type Result = { identity: EnergyFact; profile: CaseProfile; references: ReportedUtilityReference[]; siteFacts: EnergyFact[] };

const compact = (text: string) => text.normalize("NFKC").replace(/\s+/gu, "");
const baselinePattern = /^医院((?:19|20)\d{2})年、((?:19|20)\d{2})年、((?:19|20)\d{2})年总(?:耗电量|用电量)分别为([\d,]+)kWh、([\d,]+)kWh、([\d,]+)kWh,项目以((?:19|20)\d{2})年总(?:耗电量|用电量)[-−–—]特殊设备用电量\(([^()]{3,120})\)作为基准能耗,即([\d,]+)kWh。/iu;
const costsPattern = /项目综合电价根据((?:19|20)\d{2})年建筑能源消耗账单确定,((?:19|20)\d{2})年总能耗([\d,]+)kWh,电费([\d,]+(?:\.\d{1,2})?)元,单位电价为(\d+(?:\.\d+)?)元\/kWh。/iu;
const implementationPattern = /^节能改造项目建设期(\d+(?:\.\d+)?)个月,于((?:19|20)\d{2})年(\d{1,2})月(\d{1,2})日竣工验收,项目综合节电率达(\d+(?:\.\d+)?)%,年节电量约([\d,]+(?:\.\d+)?)万(?:度|千瓦时),折合标准煤约([\d,]+(?:\.\d+)?)吨,年节电费约([\d,]+(?:\.\d+)?)万元。/iu;

function one<T>(items: readonly T[]) {
  return items.length === 1 ? items[0] : undefined;
}

function span(page: Page, lines: readonly Line[]): Span {
  return { index: page.index, start: lines[0]!.at, end: lines.at(-1)!.at + 1 };
}

function projection(pages: readonly EnergyPdfPage[], signal?: AbortSignal) {
  return pages.map(({ text }, index) => {
    signal?.throwIfAborted();
    const raw = text.split(/\r?\n/u);
    const lines = raw.flatMap((value, at) => {
      const text = compact(value);
      return text && !/^[-–—]+\d{1,5}[-–—]+$/u.test(text) ? [{ at, text }] : [];
    });
    return { index, raw, lines };
  });
}

function cites(pages: readonly Page[], spans: readonly Span[]) {
  return spans.map(({ index, start, end }) => ({
    page: index + 1, startLine: start + 1, endLine: end, quote: pages[index]!.raw.slice(start, end).join("\n"),
  }));
}

function captureArea(cover: Page, next: Page, baselineStart: number): Area | undefined {
  const start = cover.lines.findIndex(line => /^改造建筑范围包括/u.test(line.text));
  if (start < 0 || cover.lines.length - start > 3 || baselineStart === 0 || baselineStart > 5) return;
  const coverLines = cover.lines.slice(start);
  const continuation = next.lines.slice(0, baselineStart);
  const scope = coverLines.map(line => line.text).join("") +
    continuation.filter((line, index) => index > 0 || line.text !== "2").map(line => line.text).join("");
  const match = /^改造建筑范围包括.{4,150},改造总建筑面积为(\d{2,8}(?:\.\d{1,4})?)m(2)?[。.]?$/iu.exec(scope);
  return match ? { value: match[1]!, index: next.index, inlineUnit: Boolean(match[2]), spans: [span(cover, coverLines), span(next, continuation)] } : undefined;
}

function scopedBaseline(page: Page) {
  const start = one(page.lines.flatMap((line, index) => /^医院(?:19|20)\d{2}年、/u.test(line.text) ? [index] : []));
  if (start === undefined) return;
  const upcoming = page.lines.slice(start, start + 10);
  const stop = upcoming.findIndex(line => /^[一二三四五六七八九十]+、/u.test(line.text));
  const lines = stop >= 0 ? upcoming.slice(0, stop) : upcoming;
  const text = lines.map(line => line.text).join("");
  const match = baselinePattern.exec(text);
  if (!match) return;
  const years = match.slice(1, 4).map(Number);
  const annualReads = match.slice(4, 7).map(value => value.replaceAll(",", ""));
  const baseline = match[9]!.replaceAll(",", "");
  if (years[0]! + 1 !== years[1] || years[1]! + 1 !== years[2] || Number(match[7]) !== years[2] ||
      !annualReads.every(value => /^[1-9]\d{0,10}$/u.test(value)) || !/^[1-9]\d{0,10}$/u.test(baseline) ||
      Number(baseline) >= Number(annualReads[2])) return;
  const exclusions = match[8]!;
  if (!exclusions.includes("CT室") || !exclusions.includes("磁共振室") || !exclusions.includes("实验室")) return;
  const costs = costsPattern.exec(text);
  const billing = costs && Number(costs[1]) === years[2] && Number(costs[2]) === years[2] &&
    costs[3]!.replaceAll(",", "") === annualReads[2] ? [costs[4]!.replaceAll(",", ""), costs[5]!] as const : undefined;
  return { start, years, annualReads, baseline, exclusions, billing, proof: span(page, lines) };
}

function completedRetrofit(pages: readonly Page[], siteKey: string) {
  const candidates = pages.slice(2).flatMap(page => {
    const start = page.lines.findIndex(line => /^[一二三四五六七八九十]+、成果效益$/u.test(line.text));
    if (start === -1) return [];
    const lines = page.lines.slice(start + 1, start + 6);
    const text = lines.map(line => line.text).join("");
    const values = text.startsWith(siteKey) && implementationPattern.exec(text.slice(siteKey.length));
    if (!values) return [];
    const [, duration, year, month, day, rate, savings, coal, expense] = values;
    const date = year + "-" + month!.padStart(2, "0") + "-" + day!.padStart(2, "0");
    const timestamp = new Date(date);
    if (!Number.isFinite(timestamp.valueOf()) || timestamp.toISOString().slice(0, 10) !== date || Number(rate) <= 0 || Number(rate) > 100) return [];
    return [{ date, duration: duration!, rate: rate!, savings: savings!.replaceAll(",", ""), coal: coal!.replaceAll(",", ""),
      expense: expense!.replaceAll(",", ""), proof: span(page, [page.lines[start]!, ...lines]) }];
  });
  return one(candidates);
}

/** Read historical campus bills, the narrower contract basis, and reported implementation as independent reference roles. */
export function readOfficePublishedExcludedEquipmentCase(input: readonly EnergyPdfPage[], id: string, signal?: AbortSignal):
  (Result & { area?: Area }) | undefined {
  const front = input[0]?.text.slice(0, 16_000) ?? "";
  if (!id || input.length < 4 || !/^\s*单位名称\s*[:：]/mu.test(front) || !/^\s*摘\s*要\s*[:：]/mu.test(front) ||
      !/^\s*(?:主\s*题|方\s*向)\s*[:：]/mu.test(front)) return;
  const pages = projection(input, signal);
  const [cover, next] = pages;
  if (!cover || !next || !cover.lines.some(line => line.text === "合同能源管理示范案例")) return;
  const publisher = one(cover.lines.filter(line => /^单位名称:[\p{Script=Han}]{4,55}医院$/u.test(line.text)));
  const siteKey = publisher?.text.slice("单位名称:".length);
  if (!publisher || !siteKey) return;
  const summaryStart = cover.lines.findIndex(line => line.text.startsWith("摘要:"));
  const summaryEnd = cover.lines.findIndex((line, index) => index > summaryStart && line.text.startsWith("关键词:"));
  if (summaryStart < 0 || summaryEnd <= summaryStart || summaryEnd - summaryStart > 12) return;
  const summary = cover.lines.slice(summaryStart, summaryEnd);
  const declared = summary.map(line => line.text).join("");
  if (!declared.startsWith("摘要:" + siteKey + "与") || !/公司采用合同能源管理模式/u.test(declared) ||
      /拟签约|计划实施|预计节约|未经核定/u.test(declared)) return;
  const basics = cover.lines.findIndex(line => /^[一二三四五六七八九十]+、基本情况$/u.test(line.text));
  const physical = cover.lines[basics + 1];
  if (basics < 0 || !physical?.text.startsWith(siteKey + "位于")) return;
  const baseline = scopedBaseline(next);
  const completion = completedRetrofit(pages, siteKey);
  if (!baseline || !completion || Number(completion.date.slice(0, 4)) <= baseline.years[2]!) return;
  const sharing = pages.slice(completion.proof.index + 1).some(page =>
    page.lines.map(line => line.text).join("").includes("本项目采用合同能源管理节能效益分享模式"));
  if (!sharing) return;

  const site = cover.raw[publisher.at]!.replace(/^\s*单位名称\s*[:：]\s*/u, "").trim();
  const spans = [span(cover, [publisher]), span(cover, summary), span(cover, [cover.lines[basics]!, physical]), baseline.proof, completion.proof];
  const identityCitations = cites(pages, spans.slice(0, 3));
  const quote = identityCitations.map(citation => citation.quote).join("\n\n");
  if (!quote.trim() || quote.length > 1000) return;
  const locator = identityCitations.map(({ page, startLine, endLine }) =>
    `第 ${page} 页第 ${startLine}${startLine === endLine ? "" : `–${endLine}`} 行`).join(" · ");
  const evidence = { grade: "direct_quote", quote, locator, retrieval: "rule", sourceKind: "survey" } as const;
  const identity: EnergyFact = { field: "projectName", value: site, reference: locator, evidence };
  const profile: CaseProfile = { site, caseScope: site, reportedInstitution: site,
    documentId: id, referenceOnly: true, spans, observations: [] };
  const references: ReportedUtilityReference[] = [];
  const add = (reference: Reference, label: string, value: string, proofs: Span[],
    basis: ReportedUtilityReference["claims"][number]["basis"] = "reported-summary", approximate?: true) => {
    references.push({ ...reference, kind: "billed-utility", site,
      claims: [{ label, value, basis, citations: cites(pages, proofs), ...(approximate && { approximate }) }] });
  };
  const electric = { resource: "electricity", unit: "kWh" } as const;
  const last = baseline.years[2]!;
  const history = (year: number) => ({ kind: "calendar-year", year, printed: year + " 年" } as const);
  for (const [index, year] of baseline.years.entries()) {
    add({ ...electric, period: history(year), flow: "published-whole-hospital-electricity" },
      "案例所载全院年用电量", baseline.annualReads[index]!, [baseline.proof]);
  }
  const boundary = { status: "documented-subset" as const, label: "合同改造基准扣除原文列明的" + baseline.exclusions,
    citations: cites(pages, [baseline.proof]) };
  add({ ...electric, period: history(last), flow: "published-contract-electricity-baseline", meteredBoundary: boundary },
    "案例所载扣除特殊设备后的合同用电基准", baseline.baseline, [baseline.proof]);
  add({ ...electric, period: history(last), flow: "published-excluded-electricity-calculation" }, "全院与合同基准的复算差额，原件未逐项分摊",
    String(Number(baseline.annualReads[2]) - Number(baseline.baseline)), [baseline.proof], "calculated-subtotal");
  if (baseline.billing) {
    add({ resource: "electricity-cost", unit: "元", period: history(last), flow: "published-historical-electricity-bill" },
      "案例所载全院历史账单电费", baseline.billing[0], [baseline.proof]);
    add({ resource: "electricity-cost", unit: "元/kWh", period: history(last), flow: "published-historical-electricity-rate" },
      "案例所载历史账单折算电价", baseline.billing[1], [baseline.proof]);
  }

  const outcomes = { kind: "undated-annual", printed: "案例成果所载年节约结果" } as const;
  const result = { period: outcomes, flow: "published-retrofit-outcome" };
  add({ ...result, resource: "electricity", unit: "%" }, "案例所载综合节电率", completion.rate, [completion.proof], "reported-savings");
  add({ ...result, resource: "electricity", unit: "万kWh" }, "案例所载年节电量", completion.savings, [completion.proof], "reported-savings", true);
  add({ ...result, resource: "composite-energy", unit: "tce" }, "案例所载年节电量折合标准煤", completion.coal, [completion.proof], "reported-savings", true);
  add({ ...result, resource: "electricity-cost", unit: "万元" }, "案例所载年节电费", completion.expense, [completion.proof], "reported-savings", true);
  add({ resource: "construction-duration", unit: "个月", period: { kind: "audit-as-of", date: completion.date, printed: completion.date + " 竣工验收" },
    flow: "published-construction-duration" }, "案例所载项目建设期", completion.duration, [completion.proof]);

  const area = captureArea(cover, next, baseline.start);
  if (area?.inlineUnit) appendOfficePublishedExcludedEquipmentArea(references, site, area, cites(pages, area.spans));
  return { identity, profile, references, siteFacts: [], ...(area && { area }) };
}

export async function verifyOfficePublishedExcludedEquipmentCase(input: readonly EnergyPdfPage[], id: string, bytes: Uint8Array,
  signal?: AbortSignal): Promise<Result | undefined> {
  const observed = readOfficePublishedExcludedEquipmentCase(input, id, signal);
  if (!observed || createHash("sha256").update(bytes).digest("hex") !== id) return;
  const { area, ...result } = observed;
  if (area && !area.inlineUnit && await hasPhysicalPdfRaisedSquareUnit(bytes, area.index + 1, area.value, signal)) {
    appendOfficePublishedExcludedEquipmentArea(result.references, result.profile.site, area, cites(projection(input, signal), area.spans));
  }
  return result;
}

function appendOfficePublishedExcludedEquipmentArea(references: ReportedUtilityReference[], site: string, area: Area,
  citations: ReportedUtilityReference["claims"][number]["citations"]) {
  references.push({ kind: "billed-utility", site, resource: "building-area", unit: "m²",
    period: { kind: "audit-parameter", printed: "案例所列节能改造建筑范围" }, flow: "published-retrofit-floor-area",
    claims: [{ label: "案例所载改造建筑面积", value: area.value, basis: "reported-summary", citations }] });
}
