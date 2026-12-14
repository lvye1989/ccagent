import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { XMLSerializer } from "@xmldom/xmldom";
import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped } from "fflate";
import { energyExhibitOrder, energyHeadingText, energyImageCaptions, energyOutlineEntries, type EnergyOutlineEntry } from "../../web/energy-outline.js";
import { convertDocumentBytes } from "../tools/documentConversionRuntime.js";
import type { EnergyFinance } from "./finance.js";
import { financePageProperties, financeReviewFields, renderFinanceWordBlocks } from "./finance-export.js";
import { parseFinanceNumber } from "./finance-math.js";
import { CHART_NS, DRAW_NS, PACKAGE_REL_NS, REL_NS, createOfficeChart, officeText, xmlText } from "./officeChart.js";
import { WORD_NS, parseEnergyXml, wordChildren, wordParagraphText } from "./sourceDocuments.js";
import { paragraphFormulas } from "./office-mapping.js";
import { officeCooperationFeeRows, officePhotovoltaicInvestmentParagraph, retiredOfficeProposalParagraphs,
  reviseOfficeProposalText } from "./office-proposal-revision.js";
import { proposalSourceNotes, type ProposalAudit } from "./office-proposal-audit.js";
import { assertReportPreflight, buildReportChecklist, enforceReportValidation, type ReportChecklistIssue, type ReportChecklistQuality, type ReportPreflightOptions } from "./report-checklist.js";
import { officeDraftNoteIds } from "./template.js";
import { verifyOfficeOutputPackage } from "./office-output-package.js";
import { surveyEvidenceGradeLabel } from "./survey-evidence-metadata.js";
import type { EnergyCalculations, EnergyExhibit, EnergyGraphic, EnergyParagraph, EnergyParagraphEdit, EnergyParagraphPart, EnergyState, EnergyTemplate } from "./types.js";

export { extractEnergySource, rasterizeEnergyPdf } from "./sourceDocuments.js";

const WORD_DRAW_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const PIC_NS = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const CONTENT_NS = "http://schemas.openxmlformats.org/package/2006/content-types";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const templateFieldColor = "1F3864";

export type EnergyExportFormat = "doc" | "docx" | "pdf";
export type EnergyWordFragments = Record<string, string[]>;
export type EnergyWordRenderCache = {
  previous: Readonly<EnergyWordFragments>;
  rendered: EnergyWordFragments;
  dependencies?: ReadonlyMap<string, ReadonlySet<string>>;
  compiled: string[];
  reused: string[];
};
export interface ExportEnergyProposalInput {
  audit?: ProposalAudit;
  preflight?: ReportPreflightOptions & { quality: ReportChecklistQuality };
  templatePath: string;
  template: EnergyTemplate;
  state: EnergyState;
  calculations: EnergyCalculations;
  finance?: EnergyFinance;
  renderCache?: EnergyWordRenderCache;
  loadImage(assetId: string): Promise<Uint8Array>;
  signal?: AbortSignal;
}

function xmlPart(files: Unzipped, part: string) {
  const contents = files[part];
  if (!contents) throw new Error("方案模版缺少必需的 Word 内容。");
  return parseEnergyXml(strFromU8(contents));
}

function xmlBytes(document: Document) {
  return strToU8(new XMLSerializer().serializeToString(document));
}

export function wordReferenceTableId(table: Element): string | undefined {
  const properties = wordChildren(table, "tblPr")[0];
  const id = properties && wordChildren(properties, "tblDescription")[0]?.getAttributeNS(WORD_NS, "val");
  return id === "tBenchmarkNonHeating" || id === "tBenchmarkPerPerson" ? id : undefined;
}

function snippet(document: Document, contents: string): Element {
  const tree = parseEnergyXml(`<root xmlns:w="${WORD_NS}" xmlns:wp="${WORD_DRAW_NS}" xmlns:a="${DRAW_NS}" xmlns:pic="${PIC_NS}" xmlns:r="${REL_NS}" xmlns:c="${CHART_NS}">${contents}</root>`);
  return document.importNode(tree.documentElement!.firstChild!, true) as Element;
}

function anchorMap(body: Element) {
  const anchors = new Map<string, Element>();
  let paragraphIndex = 0, tableIndex = 0;
  for (const child of wordChildren(body)) {
    if (child.localName === "p") anchors.set(`p${paragraphIndex++}`, child);
    else if (child.localName === "tbl") {
      const id = wordReferenceTableId(child) ?? `t${tableIndex++}`;
      anchors.set(id, child);
      wordChildren(child, "tr").forEach((row, rowIndex) => {
        wordChildren(row, "tc").forEach((cell, columnIndex) => {
          wordChildren(cell, "p").forEach((paragraph, index) => anchors.set(`${id}-r${rowIndex}-c${columnIndex}-p${index}`, paragraph));
        });
      });
    }
  }
  return anchors;
}

function textElements(node: Element) {
  return Array.from(node.getElementsByTagNameNS(WORD_NS, "t"));
}

function stripFieldBrackets(text: string) {
  return text.replace(/[【】]/gu, "");
}

function stripFieldEmphasis(paragraph: Element, keepBold: boolean) {
  for (const run of Array.from(paragraph.getElementsByTagNameNS(WORD_NS, "r"))) {
    const properties = wordChildren(run, "rPr")[0];
    if (!properties) continue;
    const color = wordChildren(properties, "color")[0];
    if (color?.getAttributeNS(WORD_NS, "val") !== templateFieldColor) continue;
    properties.removeChild(color);
    if (!keepBold) {
      for (const mark of wordChildren(properties).filter(mark => mark.localName === "b" || mark.localName === "bCs")) {
        properties.removeChild(mark);
      }
    }
  }
}

function cleanExportText(document: Document, formal = false) {
  for (const part of textElements(document.documentElement!)) {
    const text = part.textContent ?? "";
    const cleaned = text.replace(/【待核】|[【】]/gu, token => token === "【待核】" ? formal ? "待核" : token : "");
    if (text !== cleaned) part.textContent = cleaned;
  }
}

type WordProseStyle = { fieldText: Set<Element>; properties?: Element };

function replaceText(node: Element, start: number, end: number, replacement: string, prose?: WordProseStyle) {
  replacement = officeText(replacement);
  const text = textElements(node);
  let offset = 0, inserted = false;
  for (const [index, part] of text.entries()) {
    const value = part.textContent ?? "", limit = offset + value.length;
    if (limit < start || (limit === start && index < text.length - 1)) { offset = limit; continue; }
    if (offset >= end && inserted) break;
    const left = Math.max(0, start - offset), right = Math.max(0, end - offset);
    const run = part.parentNode as Element;
    if (!inserted && replacement && prose?.fieldText.has(part) && run.localName === "r") {
      const doc = node.ownerDocument!;
      const replacementRun = snippet(doc, `<w:r><w:t xml:space="preserve">${xmlText(replacement)}</w:t></w:r>`);
      if (prose.properties) replacementRun.insertBefore(prose.properties.cloneNode(true), replacementRun.firstChild);
      const trailingRun = run.cloneNode(false) as Element;
      const properties = wordChildren(run, "rPr")[0];
      if (properties) trailingRun.appendChild(properties.cloneNode(true));
      if (right < value.length) trailingRun.appendChild(snippet(doc, `<w:t xml:space="preserve">${xmlText(value.slice(right))}</w:t>`));
      while (part.nextSibling) trailingRun.appendChild(part.nextSibling);
      part.textContent = value.slice(0, left);
      after(run, trailingRun.childNodes.length > (properties ? 1 : 0) ? [replacementRun, trailingRun] : [replacementRun]);
    } else {
      part.textContent = value.slice(0, left) + (inserted ? "" : replacement) + value.slice(right);
    }
    part.setAttributeNS(XML_NS, "xml:space", "preserve");
    inserted = true;
    offset = limit;
  }
  if (!inserted && replacement) node.appendChild(snippet(node.ownerDocument!, `<w:r><w:t xml:space="preserve">${xmlText(replacement)}</w:t></w:r>`));
}

const percentSlot = /^【(?:（自动计算）)?(.*?)__(%)】$/u;
const alternateUnits: Record<string, readonly string[]> = {
  "万kWh": ["万千瓦时"],
  "元/年": ["元"],
  "天": ["日"],
  "块": ["处"],
  "盏/支": ["盏（支）", "盏(支)"],
};

type WordFieldValue = { text: string; omitUnit?: string; missingInput?: true };
type WordFieldValues = ReadonlyMap<string, WordFieldValue>;

function numericSuffixLength(text: string, unit: string | undefined) {
  if (!unit) return 0;
  const space = /^[\p{Zs}\t]*/u.exec(text)![0].length;
  const suffix = [unit, ...(alternateUnits[unit] ?? [])].find(candidate => text.startsWith(candidate, space));
  return suffix ? space + suffix.length : 0;
}

function numericPrefixLength(text: string, omitUnit: string | undefined) {
  if (!omitUnit) return 0;
  const prefix = omitUnit === "%" ? /(?:下降约?|约)[\p{Zs}\t]*$/u : /约[\p{Zs}\t]*$/u;
  return prefix.exec(text)?.[0].length ?? 0;
}

function joinFieldText(value: string, followingText: string) {
  const terminal = /[。！？，、；：]$/u.exec(value)?.[0];
  return terminal && followingText.trimStart().startsWith(terminal) ? value.slice(0, -1) : value;
}

function replaceChangedText(node: Element, start: number, original: string, edited: string, prose?: WordProseStyle) {
  if (original === edited) return;
  let prefix = 0, suffix = 0;
  const shared = Math.min(original.length, edited.length);
  while (prefix < shared && original[prefix] === edited[prefix]) prefix++;
  while (suffix < shared - prefix && original.at(-suffix - 1) === edited.at(-suffix - 1)) suffix++;
  if (prefix > 0 && /[\uD800-\uDBFF]/u.test(original[prefix - 1]!)) prefix--;
  if (suffix > 0 && /[\uDC00-\uDFFF]/u.test(original[original.length - suffix]!)) suffix--;
  replaceText(node, start + prefix, start + original.length - suffix, edited.slice(prefix, edited.length - suffix), prose);
}

type WordSlot = { field: string; start: number; raw: string };

function editLinkedParagraph(node: Element, original: string, slots: WordSlot[], parts: EnergyParagraphPart[], values: WordFieldValues) {
  const changes: { start: number; end: number; text: string; field?: boolean }[] = [];
  const blanks = new Map(slots.map(({ field, raw }) => [field, percentSlot.test(raw)
    ? raw.startsWith("【（自动计算）") ? "【（自动计算）】" : "【】"
    : raw]));
  const fieldText = new Set<Element>();
  let normalRun: Element | undefined;
  let offset = 0;
  for (const part of textElements(node)) {
    const value = part.textContent ?? "";
    const end = offset + value.length;
    if (value && slots.some(slot => offset >= slot.start && end <= slot.start + slot.raw.length)) fieldText.add(part);
    else if (!normalRun && value.trim()) normalRun = part.parentNode as Element;
    offset = end;
  }
  const prose = { fieldText, properties: normalRun && wordChildren(normalRun, "rPr")[0] };
  let cursor = 0;
  let next = 0;
  let text = "";
  let omitUnit: string | undefined;
  for (const [partIndex, part] of parts.entries()) {
    if (typeof part === "string") {
      text += part.slice(numericSuffixLength(part, omitUnit));
      omitUnit = undefined;
      continue;
    }
    const value = values.get(part.field);
    const followingPart = parts[partIndex + 1];
    const shown = value?.text.trim()
      ? joinFieldText(value.text, typeof followingPart === "string" ? followingPart : "")
      : blanks.get(part.field) ?? "【】";
    omitUnit = value?.omitUnit;
    const index = slots.findIndex((slot, i) => i >= next && slot.field === part.field);
    if (index < 0) { text += shown; continue; }
    const slot = slots[index]!;
    const inline = omitUnit !== undefined ? percentSlot.exec(slot.raw) : null;
    if (inline && text.endsWith(inline[1]!)) text = text.slice(0, text.length - inline[1]!.length);
    text = text.slice(0, text.length - numericPrefixLength(text, omitUnit));
    changes.push({ start: cursor, end: slot.start, text });
    cursor = slot.start + slot.raw.length;
    changes.push({ start: slot.start, end: cursor, text: shown, field: true });
    next = index + 1;
    text = "";
  }
  changes.push({ start: cursor, end: original.length, text });
  // Leave untouched runs and keep surviving fields in their original styled runs.
  for (const change of changes.reverse()) {
    replaceChangedText(node, change.start, original.slice(change.start, change.end), change.text, change.field ? undefined : prose);
  }
}

function editParagraph(node: Element, paragraph: EnergyParagraph, values: WordFieldValues, edit?: EnergyParagraphEdit) {
  if (paragraph.inputFallbacks) {
    const resolved = new Map(values);
    for (const [id, text] of Object.entries(paragraph.inputFallbacks)) {
      const current = values.get(id);
      if (current?.missingInput || !current?.text.trim()) resolved.set(id, { text });
    }
    values = resolved;
  }
  const summary = /^(?:p(?:259|26[4-9]|27[01])|t1[45]-r\d+-c\d+-p\d+)$/u.test(paragraph.id);
  const retainInvestmentUnit = /^(?:p226|p241|p250|p268|p269|p270)$/u.test(paragraph.id);
  if (summary || retainInvestmentUnit) {
    const reviewMarks = paragraph.parts.flatMap(part => {
      if (typeof part === "string") return [];
      const value = values.get(part.field);
      if (retainInvestmentUnit && value?.text === "【待核】" &&
          (part.field === "monitorInvestmentUsed" || part.field === "heatingInvestmentUsed" || part.field === "transformerInvestmentUsed")) {
        return [[part.field, { text: value.text }] as const];
      }
      return summary && value?.text === "待核" ? [[part.field, { ...value, text: "【待核】" }] as const] : [];
    });
    if (reviewMarks.length) values = new Map([...values, ...reviewMarks]);
  }
  const sourceText = textElements(node).map((part) => part.textContent ?? "").join("");
  const original = reviseOfficeProposalText(paragraph.id, sourceText);
  replaceChangedText(node, 0, sourceText, original);
  const placeholders = Array.from(original.matchAll(/【[^【】]*】/g));
  const fields = paragraph.parts.flatMap((part) => typeof part === "string" ? [] : [part.field]);
  const slots = placeholders.length === fields.length
    ? placeholders.map((match, index) => ({ field: fields[index]!, start: match.index!, raw: match[0] }))
    : [];
  if (Array.isArray(edit)) {
    editLinkedParagraph(node, original, slots, edit, values);
    return;
  }
  // Work back from the last blank to keep the original run offsets stable.
  for (const { field, start, raw } of slots.reverse()) {
    const value = values.get(field);
    if (!value?.text.trim()) continue;
    const inline = percentSlot.exec(raw);
    const end = start + raw.length;
    const suffix = original.slice(end);
    const replacement = inline && value.omitUnit === undefined && value.text !== "—"
      ? inline[1] + value.text + inline[2]
      : joinFieldText(value.text, suffix);
    const begin = start - numericPrefixLength(original.slice(0, start), value.omitUnit);
    replaceText(node, begin, end + numericSuffixLength(suffix, value.omitUnit), replacement);
  }
  if (typeof edit === "string") replaceChangedText(node, 0, textElements(node).map(part => part.textContent ?? "").join(""), edit);
}

function after(anchor: Element, nodes: Element[]): Element {
  const parent = anchor.parentNode!;
  const next = anchor.nextSibling;
  for (const element of nodes) parent.insertBefore(element, next);
  return nodes.at(-1) ?? anchor;
}

function preserveLineBreaks(document: Document) {
  let added = false;
  for (const part of textElements(document.documentElement!)) {
    const lines = part.textContent?.split(/\r\n|\n|\r/);
    if (!lines || lines.length < 2) continue;
    added = true;
    part.textContent = lines[0]!;
    after(part, lines.slice(1).flatMap((line) => [snippet(document, '<w:br/>'), snippet(document, `<w:t xml:space="preserve">${xmlText(line)}</w:t>`)]));
  }
  return added;
}

function rebuildHeadingIndex(document: Document, body: Element, anchors: Map<string, Element>, entries: EnergyOutlineEntry[], financeHeading?: Element) {
  const cache = wordChildren(body, "p").filter(paragraph => /^TOC[1-9]$/.test(headingStyle(paragraph)?.getAttributeNS(WORD_NS, "val") ?? ""));
  if (!cache.length) return;
  const ending = cache.at(-1)?.nextSibling;
  let bookmarkId = Math.max(0, ...Array.from(document.getElementsByTagNameNS(WORD_NS, "bookmarkStart"), item => Number(item.getAttributeNS(WORD_NS, "id")) || 0));
  let index = 0;
  const headings = entries.flatMap(({ block, heading }) => {
    const source = anchors.get(block.id);
    return heading && source?.parentNode ? [{ source, level: heading.level, text: energyHeadingText(heading) }] : [];
  });
  if (financeHeading) headings.push({ source: financeHeading, level: 1, text: financeHeading.textContent ?? "" });
  for (const { source, level, text } of headings) {
    const id = ++bookmarkId, name = `EnergyHeading${id}`;
    source.insertBefore(snippet(document, `<w:bookmarkStart w:id="${id}" w:name="${name}"/>`), wordChildren(source, "pPr")[0]?.nextSibling ?? source.firstChild);
    source.appendChild(snippet(document, `<w:bookmarkEnd w:id="${id}"/>`));
    const start = index++ === 0 ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' : "";
    const page = `<w:r><w:tab/></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF ${name} \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
    body.insertBefore(snippet(document, `<w:p><w:pPr><w:pStyle w:val="TOC${level}"/></w:pPr>${start}<w:hyperlink w:anchor="${name}"><w:r><w:t xml:space="preserve">${xmlText(text)}</w:t></w:r>${page}</w:hyperlink></w:p>`), cache[0]!);
  }
  cache.forEach(paragraph => body.removeChild(paragraph));
  if (!index && ending?.parentNode === body && (ending as Element).getElementsByTagNameNS?.(WORD_NS, "fldChar")[0]?.getAttributeNS(WORD_NS, "fldCharType") === "end") body.removeChild(ending);
}

function appendFinanceAnnex(document: Document, body: Element, finance: EnergyFinance): Element {
  const originalSection = wordChildren(body, "sectPr").at(-1);
  const landscape = snippet(document, `<w:sectPr><w:type w:val="nextPage"/>${financePageProperties}</w:sectPr>`);
  if (originalSection) {
    const sectionBreak = snippet(document, "<w:p><w:pPr/></w:p>");
    wordChildren(sectionBreak, "pPr")[0]!.appendChild(originalSection.cloneNode(true));
    body.insertBefore(sectionBreak, originalSection);
    body.replaceChild(landscape, originalSection);
  } else {
    body.appendChild(landscape);
  }
  const heading = snippet(document, '<w:p><w:pPr><w:pStyle w:val="1"/><w:keepNext/></w:pPr><w:r><w:t>投资运营测算附表</w:t></w:r></w:p>');
  body.insertBefore(heading, landscape);
  if (financeReviewFields(finance).length) {
    body.insertBefore(snippet(document, '<w:p><w:r><w:t>已按本方案的同口径项目参数生成测算表。依赖未核定参数的结果标为【待核】。</w:t></w:r></w:p>'), landscape);
  }
  for (const block of renderFinanceWordBlocks(finance, "2")) body.insertBefore(snippet(document, block), landscape);
  return heading;
}

function headingStyle(paragraph: Element) {
  return wordChildren(wordChildren(paragraph, "pPr")[0] ?? paragraph, "pStyle")[0];
}

function caption(document: Document, title: string, keepNext = true) {
  return snippet(document, `<w:p><w:pPr>${keepNext ? "<w:keepNext/>" : ""}<w:spacing w:before="160" w:after="110"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="21"/></w:rPr><w:t>${xmlText(title)}</w:t></w:r></w:p>`);
}

function tableBlock(document: Document, exhibit: EnergyGraphic) {
  const { columns, rows } = exhibit;
  const widths = exhibit.columnWeights;
  const valid = Array.isArray(widths) && widths.length === columns.length && widths.every(w => Number.isFinite(w) && w > 0 && w <= 100);
  const weights = valid ? widths : columns.map(() => 1);
  const total = weights.reduce((a,b) => a+b, 0);
  const rowXml = (row: string[], heading: boolean) => `<w:tr><w:trPr><w:cantSplit/>${heading ? '<w:tblHeader/>' : ""}</w:trPr>${columns.map((_column, i) => {
    const align = heading || (valid && weights[i] / total < 0.4) ? "center" : "left";
    return `<w:tc><w:tcPr><w:tcW w:w="${Math.round(5000 * weights[i] / total)}" w:type="pct"/>${heading ? '<w:shd w:fill="E8EFF3"/>' : ""}<w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr>${heading ? "<w:keepNext/>" : ""}<w:spacing w:before="70" w:after="70" w:line="285" w:lineRule="auto"/><w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${align}"/></w:pPr><w:r><w:rPr>${heading ? "<w:b/>" : ""}<w:sz w:val="21"/></w:rPr><w:t xml:space="preserve">${xmlText(row[i] ?? "")}</w:t></w:r></w:p></w:tc>`;
  }).join("")}</w:tr>`;
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map((edge) => `<w:${edge} w:val="single" w:sz="4" w:color="CDD8DE"/>`).join("");
  return snippet(document, `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:jc w:val="center"/><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tblGrid>${weights.map(w => `<w:gridCol w:w="${Math.floor(9000 * w / total)}"/>`).join("")}</w:tblGrid>${rowXml(columns, true)}${rows.map((row) => rowXml(row, false)).join("")}</w:tbl>`);
}

function dimensions(bytes: Uint8Array, mime: string): [number, number] {
  const image = Buffer.from(bytes);
  if (mime === "image/png" && image.length >= 24 && image.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") {
    return [image.readUInt32BE(16), image.readUInt32BE(20)];
  }
  if (mime === "image/jpeg" && image[0] === 0xff && image[1] === 0xd8) {
    for (let cursor = 2; cursor + 8 < image.length;) {
      if (image[cursor++] !== 0xff) break;
      while (image[cursor] === 0xff) cursor++;
      const marker = image[cursor++];
      if (cursor + 7 >= image.length || marker === 0xda || marker === 0xd9) break;
      const size = image.readUInt16BE(cursor);
      if (size < 2 || cursor + size > image.length) break;
      if (size >= 7 && [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker!)) return [image.readUInt16BE(cursor + 5), image.readUInt16BE(cursor + 3)];
      cursor += size;
    }
  }
  throw new Error("方案中的一张图片已损坏或格式不受支持。");
}

function drawing(document: Document, index: number, title: string, width: number, height: number, graphicUri: string, contents: string, keepNext = false) {
  return snippet(document, `<w:p><w:pPr>${keepNext ? "<w:keepNext/>" : ""}<w:spacing w:before="80" w:after="160"/><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${width}" cy="${height}"/><wp:docPr id="${index}" name="方案附图 ${index}" descr="${xmlText(title)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="${graphicUri}">${contents}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`);
}

function addRelationship(document: Document, index: number, type: string, filename: string) {
  const id = `rIdEnergy${index}`;
  const relationship = document.createElementNS(PACKAGE_REL_NS, "Relationship");
  relationship.setAttribute("Id", id);
  relationship.setAttribute("Type", `${REL_NS}/${type}`);
  relationship.setAttribute("Target", filename);
  document.documentElement!.appendChild(relationship);
  return id;
}

function addContentType(document: Document, key: "Extension" | "PartName", value: string, mimeType: string) {
  const kind = key === "Extension" ? "Default" : "Override";
  if (Array.from(document.getElementsByTagNameNS(CONTENT_NS, kind)).some((item) => item.getAttribute(key) === value)) return;
  const element = document.createElementNS(CONTENT_NS, kind);
  element.setAttribute(key, value);
  element.setAttribute("ContentType", mimeType);
  document.documentElement!.appendChild(element);
}

async function exhibitBlocks(document: Document, files: Unzipped, relationships: Document, contentTypes: Document, exhibit: EnergyExhibit, index: number, loadImage: ExportEnergyProposalInput["loadImage"], imageTitle?: string) {
  if (exhibit.kind === "image") {
    const image = await loadImage(exhibit.assetId);
    const [width, height] = dimensions(image, exhibit.mimeType);
    if (!width || !height || width > 20000 || height > 20000) throw new Error("方案图片尺寸不受支持。");
    const factor = Math.min(5_350_000 / width, 3_700_000 / height, 9525);
    const cx = Math.round(width * factor), cy = Math.round(height * factor);
    const ext = exhibit.mimeType === "image/png" ? "png" : "jpg";
    const filename = `media/energy-image-${index}.${ext}`;
    files[`word/${filename}`] = image;
    addContentType(contentTypes, "Extension", ext, exhibit.mimeType);
    const id = addRelationship(relationships, index, "image", filename);
    return [drawing(document, index, exhibit.title, cx, cy, PIC_NS, `<pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="${xmlText(exhibit.title)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>`, true),
      caption(document, imageTitle ?? exhibit.title, false)];
  }
  const blocks = [caption(document, exhibit.title || (exhibit.kind === "chart" ? "数据图表" : "数据表"))];
  if (exhibit.kind === "table") return [...blocks, tableBlock(document, exhibit)];
  const chart = createOfficeChart(exhibit, index);
  if (!chart) return [...blocks, tableBlock(document, exhibit)];
  const part = `charts/energy-chart-${index}.xml`;
  files[`word/${part}`] = chart.chart;
  files[`word/charts/_rels/energy-chart-${index}.xml.rels`] = chart.relationships;
  files[`word/embeddings/energy-chart-${index}.xlsx`] = chart.workbook;
  addContentType(contentTypes, "PartName", `/word/${part}`, "application/vnd.openxmlformats-officedocument.drawingml.chart+xml");
  addContentType(contentTypes, "Extension", "xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const id = addRelationship(relationships, index, "chart", part);
  blocks.push(drawing(document, index, exhibit.title, 5_350_000, 3_150_000, CHART_NS, `<c:chart r:id="${id}"/>`));
  return blocks;
}

function formulaNotes(document: Document, paragraph: EnergyParagraph, formulas: EnergyCalculations) {
  return (paragraph.formulas ?? []).flatMap((id) => {
    const calculation = formulas[id];
    // These formulas already have a field or an explanation in the Word template.
    if (!calculation || paragraphFormulas[paragraph.id]?.includes(id)) return [];
    const shown = calculation.displayValue ?? calculation.value?.toLocaleString("zh-CN", { maximumFractionDigits: 6 });
    const value = shown === undefined ? "待核算" : shown === "—" ? shown : `${shown} ${calculation.unit}`.trim();
    const text = `${calculation.label}：${calculation.expression}　${value}`;
    return [snippet(document, `<w:p><w:pPr><w:spacing w:before="60" w:after="90"/></w:pPr><w:r><w:rPr><w:color w:val="39576B"/><w:sz w:val="18"/></w:rPr><w:t>${xmlText(text)}</w:t></w:r></w:p>`)];
  });
}

const moneyUnit = /^元(?:\/(?:人·)?年)?$/u;
const transformerSummaryResults = new Set(["transformerBasisSavingKwh", "transformerBasisSavingWan", "transformerBasisSavingCoal",
  "transformerBasisSavingCarbon", "transformerSavingCost", "transformerAuditSavingDeltaKwh"]);

function formatFieldNumber(value: number, unit: string | undefined, matchPreview = false) {
  const monetary = moneyUnit.test(unit ?? "");
  const concise = unit === "%" || unit === "年";
  return value.toLocaleString("zh-CN", {
    minimumFractionDigits: monetary ? 2 : 0, maximumFractionDigits: monetary || concise ? 2 : matchPreview ? 4 : 6,
    useGrouping: matchPreview,
  });
}

async function renderWordTemplate(input: ExportEnergyProposalInput) {
  const templateBytes = await readFile(input.templatePath);
  const files = unzipSync(templateBytes);
  const doc = xmlPart(files, "word/document.xml"), relationships = xmlPart(files, "word/_rels/document.xml.rels"), contentTypes = xmlPart(files, "[Content_Types].xml");
  const body = doc.getElementsByTagNameNS(WORD_NS, "body")[0];
  if (!body) throw new Error("方案模版没有正文。");
  const anchors = anchorMap(body), following = new Map<string, Element>();
  const { template, state, calculations } = input;
  if (input.preflight?.quality === "formal") {
    const checklist = input.preflight.checklist ?? buildReportChecklist(template);
    const missing: ReportChecklistIssue[] = [];
    const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/gu, "");
    for (const item of checklist.tables) {
      if (!item.required) continue;
      const table = anchors.get(item.id);
      const rows = table ? wordChildren(table, "tr").filter((_, index) => item.id !== "t11" || officeCooperationFeeRows.has(index)) : [];
      if (rows.length !== item.rowWidths.length || rows.some((row, index) => wordChildren(row, "tc").length !== item.rowWidths[index])) {
        missing.push({ code: "WORD_TABLE_STRUCTURE", itemId: item.id, location: item.title, message: "Word 模板缺少此表或其行列结构已变化。" });
        continue;
      }
      const header = rows[0] ? wordChildren(rows[0], "tc") : [];
      item.columns.forEach(({ fixed, label }, index) => {
        const cell = header[index];
        if (!fixed || !cell) return;
        const actual = wordChildren(cell, "p").map((paragraph, paragraphIndex) =>
          reviseOfficeProposalText(`${item.id}-r0-c${index}-p${paragraphIndex}`, wordParagraphText(paragraph))).join("");
        if (normalize(actual) !== normalize(label)) missing.push({ code: "WORD_TABLE_STRUCTURE", itemId: item.id,
          location: `${item.title} 第${index + 1}列`, message: "Word 模板表头与必备列不一致。" });
      });
    }
    if (missing.length) enforceReportValidation({ passed: false, missing, warnings: [] }, "formal", "export");
  }
  const entries = energyOutlineEntries(template.blocks, state.outline, state.edits);
  const imageTitles = energyImageCaptions(entries, state.exhibits);
  const isProjectExport = Boolean(state.savedAt) || Object.values(state.values).some(value => value.trim()) || Object.keys(state.edits).length > 0 ||
    state.exhibits.length > 0 || Boolean(state.outline?.added.length || state.outline?.removed.length);
  const fieldsById = new Map(template.fields.map(field => [field.id, field]));
  const values = new Map<string, WordFieldValue>();
  for (const [id, value] of Object.entries(state.values)) values.set(id, { text: stripFieldBrackets(value).trim() });
  for (const field of template.fields) {
    const calculated = field.classification === "calculated" || field.automatic;
    const value = values.get(field.id)?.text;
    if (calculated || !value) {
      if (isProjectExport) {
        values.set(field.id, !calculated && field.emptyDisplay
          ? { text: field.emptyDisplay } : { text: !calculated && field.missingInputDisplay || "待核", omitUnit: field.unit ?? "",
            ...(!calculated && { missingInput: true }) });
      }
      else values.delete(field.id);
    } else if (moneyUnit.test(field.unit ?? "")) {
      const amount = parseFinanceNumber(value, field.unit);
      if (Number.isFinite(amount)) values.set(field.id, { text: formatFieldNumber(amount, field.unit) });
    }
  }
  for (const [id, result] of isProjectExport ? Object.entries(calculations) : []) {
    if (result.displayValue !== undefined) {
      values.set(id, { text: result.displayValue, ...(result.displayValue === "—" && { omitUnit: result.unit }) });
    } else if (result.value !== null) values.set(id, { text: formatFieldNumber(result.value, result.unit, transformerSummaryResults.has(id)) });
    else values.set(id, { text: fieldsById.get(id)?.pendingDisplay ?? "待核", omitUnit: result.unit });
  }
  let previousBlock: Element | undefined;
  const firstBlock = anchors.get(template.blocks[0]?.id ?? "");
  for (const { block, custom, heading } of entries) {
    // This paragraph extends the original Word template without renumbering its fixed anchors.
    if (custom || block.id === officePhotovoltaicInvestmentParagraph && !anchors.has(block.id)) {
      const source = custom ? snippet(doc, `<w:p><w:pPr><w:pStyle w:val="${heading?.level ?? 1}"/></w:pPr></w:p>`) : snippet(doc, "<w:p/>");
      if (previousBlock) after(previousBlock, [source]);
      else body.insertBefore(source, firstBlock ?? body.firstChild);
      anchors.set(block.id, source);
    }
    previousBlock = anchors.get(block.id) ?? previousBlock;
  }
  const cache = state.exhibits.some(exhibit => /-r\d+-c\d+-p\d+$/u.test(exhibit.after)) ? undefined : input.renderCache;
  const templateDigest = cache && createHash("sha256").update(templateBytes).digest("hex");
  const serializer = cache && new XMLSerializer();
  for (const { block, heading, removed } of entries) {
    if (removed) continue;
    const paragraphs = block.kind === "paragraph" ? [block] : block.rows.flat(2);
    const headingText = heading && energyHeadingText(heading);
    const blockSource = anchors.get(block.id);
    if (!blockSource) throw new Error("方案模版与当前字段定义不匹配。");
    const key = cache && wordBlockKey(templateDigest!, block.id, paragraphs, headingText, heading?.level, state,
      values, calculations, cache.dependencies, isProjectExport);
    if (cache && key) {
      const fragment = cache.rendered[key] ?? cache.previous[key];
      if (fragment?.length) {
        const [replacement, ...notes] = fragment.map(xml => snippet(doc, xml));
        blockSource.parentNode!.replaceChild(replacement!, blockSource);
        anchors.set(block.id, replacement!);
        if (notes.length) following.set(block.id, after(replacement!, notes));
        cache.rendered[key] = fragment;
        cache.reused.push(block.id);
        continue;
      }
    }
    const blockNotes: Element[] = [];
    for (const paragraph of paragraphs) {
      const source = anchors.get(paragraph.id);
      if (!source) throw new Error("方案模版与当前字段定义不匹配。");
      if (isProjectExport) stripFieldEmphasis(source, paragraph.style === "title");
      editParagraph(source, paragraph, values, headingText ?? (paragraph.fixedText ? undefined : state.edits[paragraph.id]));
      if (heading) headingStyle(source)?.setAttributeNS(WORD_NS, "w:val", String(heading.level));
      const notes = formulaNotes(doc, paragraph, calculations);
      if (notes.length) following.set(paragraph.id, after(source, notes));
      if (block.kind === "paragraph") blockNotes.push(...notes);
    }
    if (cache && key && serializer) {
      cache.rendered[key] = [blockSource, ...blockNotes].map(node => serializer.serializeToString(node));
      cache.compiled.push(block.id);
    }
  }
  const headerPart = "word/header1.xml";
  const cover = template.blocks.find((block): block is EnergyParagraph => block.kind === "paragraph" && block.id === "p3");
  if (cover && files[headerPart]) {
    const header = xmlPart(files, headerPart);
    for (const paragraph of wordChildren(header.documentElement!, "p")) editParagraph(paragraph, cover, values);
    if (isProjectExport) cleanExportText(header, input.preflight?.quality === "formal");
    files[headerPart] = xmlBytes(header);
  }
  for (const id of [...officeDraftNoteIds, ...retiredOfficeProposalParagraphs]) {
    const note = anchors.get(id);
    note?.parentNode?.removeChild(note);
  }
  const cooperationTable = anchors.get("t11");
  if (cooperationTable) wordChildren(cooperationTable, "tr").forEach((row, index) => {
    if (!officeCooperationFeeRows.has(index)) cooperationTable.removeChild(row);
  });
  const exhibitSequence = new Map(state.exhibits.map((exhibit, index) => [exhibit.id, index + 1]));
  for (const exhibit of energyExhibitOrder(entries, state.exhibits)) {
    input.signal?.throwIfAborted();
    const storedAnchor = following.get(exhibit.after) ?? anchors.get(exhibit.after);
    const anchor = storedAnchor?.parentNode ? storedAnchor : Array.from(body.childNodes).reverse().find((node): node is Element => node.nodeType === 1 && (node as Element).localName !== "sectPr");
    if (!anchor?.parentNode) continue;
    const blocks = await exhibitBlocks(doc, files, relationships, contentTypes, exhibit, exhibitSequence.get(exhibit.id)!, input.loadImage, imageTitles.get(exhibit.id));
    if ((anchor.parentNode as Element).localName === "tc" && blocks.at(-1)?.localName === "tbl") blocks.push(snippet(doc, "<w:p/>"));
    following.set(exhibit.after, after(anchor, blocks));
  }
  for (const entry of entries) {
    if (!entry.removed) continue;
    const source = anchors.get(entry.block.id);
    if (source) source.parentNode?.removeChild(source);
  }
  for (const chapter of state.reportEvidence ?? []) {
    const first = anchors.get(chapter.chapterId);
    if (!first?.parentNode || !chapter.sources.length) continue;
    const blocks = [caption(doc, "本章资料依据", false), ...chapter.sources.map(source => {
      const locator = [source.marker, source.name, source.locator, source.grade && surveyEvidenceGradeLabel[source.grade]].filter(Boolean).join("　");
      return snippet(doc, `<w:p><w:pPr><w:spacing w:after="55"/></w:pPr><w:r><w:rPr><w:sz w:val="19"/></w:rPr><w:t xml:space="preserve">${xmlText(locator)}</w:t></w:r></w:p>`);
    })];
    after(following.get(chapter.chapterId) ?? first, blocks);
  }
  if (input.audit && isProjectExport) {
    const visible = new Set<string>();
    for (const { block, removed } of entries) {
      if (removed) continue;
      for (const paragraph of block.kind === "paragraph" ? [block] : block.rows.flat(2)) {
        const parts = (!paragraph.fixedText && state.edits[paragraph.id]) || paragraph.parts;
        if (Array.isArray(parts)) for (const part of parts) if (typeof part !== "string") visible.add(part.field);
        for (const id of paragraph.formulas ?? []) visible.add(id);
      }
    }
    const notes = proposalSourceNotes(input.audit, template.fields, visible, calculations);
    if (notes.length) {
      const end = wordChildren(body, "sectPr").at(-1) ?? null;
      body.insertBefore(caption(doc, "方案参数与测算依据", true), end);
      for (const note of notes) {
        body.insertBefore(snippet(doc, `<w:p><w:pPr><w:spacing w:after="80"/></w:pPr><w:r><w:rPr><w:sz w:val="19"/></w:rPr><w:t>${xmlText(note)}</w:t></w:r></w:p>`), end);
      }
    }
  }
  const financeHeading = input.finance?.sections.length ? appendFinanceAnnex(doc, body, input.finance) : undefined;
  rebuildHeadingIndex(doc, body, anchors, entries, financeHeading);
  if (input.preflight?.quality === "draft") {
    const coverAnchor = anchors.get("p5") ?? anchors.get(template.blocks[0]?.id ?? "");
    if (coverAnchor?.parentNode) after(coverAnchor, [caption(doc, "编排草稿 · 待复核", false)]);
  }
  if (isProjectExport) cleanExportText(doc, input.preflight?.quality === "formal");
  return saveWordTemplate(files, doc, relationships, contentTypes);
}

function wordBlockKey(templateDigest: string, id: string, paragraphs: EnergyParagraph[], heading: string | undefined,
  level: number | undefined, state: EnergyState, values: WordFieldValues, calculations: EnergyCalculations,
  dependencies: EnergyWordRenderCache["dependencies"], isProjectExport: boolean) {
  const fields = new Set<string>();
  function addField(field: string) {
    if (fields.has(field)) return;
    fields.add(field);
    for (const dependency of dependencies?.get(field) ?? []) addField(dependency);
  }
  const definitions = paragraphs.map(paragraph => {
    const edit = paragraph.fixedText ? undefined : state.edits[paragraph.id];
    for (const part of [...paragraph.parts, ...(Array.isArray(edit) ? edit : [])]) {
      if (typeof part !== "string") addField(part.field);
    }
    for (const id of Object.keys(paragraph.inputFallbacks ?? {})) addField(id);
    const notes = paragraph.formulas?.filter(id => !paragraphFormulas[paragraph.id]?.includes(id)).map(id => {
      addField(id);
      const formula = calculations[id];
      return formula && [id, formula.label, formula.expression, formula.unit, formula.displayValue ?? formula.value];
    });
    return [paragraph, edit, notes];
  });
  const fieldValues = [...fields].sort().map(field => [field, values.get(field)]);
  return createHash("sha256").update(JSON.stringify([1, templateDigest, id, heading, level, isProjectExport,
    definitions, fieldValues])).digest("hex");
}

function saveWordTemplate(files: Unzipped, doc: Document, relationships: Document, contentTypes: Document) {
  const hasNewLineBreaks = preserveLineBreaks(doc);
  files["word/document.xml"] = xmlBytes(doc);
  files["word/_rels/document.xml.rels"] = xmlBytes(relationships);
  files["[Content_Types].xml"] = xmlBytes(contentTypes);
  const settingsPart = "word/settings.xml";
  const settings = xmlPart(files, settingsPart);
  const root = settings.documentElement!;
  const update = wordChildren(root, "updateFields")[0] ?? snippet(settings, '<w:updateFields/>');
  update.setAttributeNS(WORD_NS, "w:val", "true");
  if (!update.parentNode) root.insertBefore(update, wordChildren(root, "hdrShapeDefaults")[0] ?? wordChildren(root, "footnotePr")[0] ?? null);
  const compat = wordChildren(root, "compat")[0];
  if (hasNewLineBreaks && compat) {
    const keepSpacing = wordChildren(compat, "doNotExpandShiftReturn")[0] ?? snippet(settings, "<w:doNotExpandShiftReturn/>");
    keepSpacing.setAttributeNS(WORD_NS, "w:val", "true");
    if (!keepSpacing.parentNode) compat.insertBefore(keepSpacing, wordChildren(compat, "compatSetting")[0] ?? null);
  }
  files[settingsPart] = xmlBytes(settings);
  return verifyOfficeOutputPackage(zipSync(files, { level: 5 }), "docx");
}

export async function exportEnergyProposal(input: ExportEnergyProposalInput, format: EnergyExportFormat) {
  input.signal?.throwIfAborted();
  if (input.preflight) assertReportPreflight({ ...input, ...input.preflight }, input.preflight.quality, "export");
  return exportWordDocument(await renderWordTemplate(input), input, format);
}

async function exportWordDocument(document: Uint8Array, input: ExportEnergyProposalInput, format: EnergyExportFormat): Promise<{ bytes: Uint8Array; mimeType: string; filename: string }> {
  const title = input.template.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim() || "办公楼合同能源管理方案";
  const filename = `${title}.${format}`;
  if (format === "docx") return { bytes: document, mimeType: DOCX_TYPE, filename };
  try {
    const bytes = await convertDocumentBytes(document, format === "pdf" ? "word-to-pdf" : "docx-to-doc", input.signal);
    if (format === "pdf" && bytes.subarray(0, 5).toString("ascii") === "%PDF-") return { bytes, mimeType: "application/pdf", filename };
    if (format === "doc" && bytes.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1") return { bytes, mimeType: "application/msword", filename };
    throw new Error("转换产物格式无效。");
  } catch (error) {
    if (input.signal?.aborted) throw input.signal.reason;
    throw new Error(`无法导出 ${format.toUpperCase()}，请确认 Web 服务所在电脑可以运行 Microsoft Word 或 LibreOffice。`, { cause: error });
  }
}
