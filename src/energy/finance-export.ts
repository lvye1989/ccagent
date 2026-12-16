import { strToU8, zipSync } from "fflate";
import { convertDocumentBytes } from "../tools/documentConversionRuntime.js";
import { xmlText } from "./officeChart.js";
import type { EnergyFinance } from "./finance.js";
import { parseFinanceNumber } from "./finance-math.js";
import { verifyOfficeOutputPackage } from "./office-output-package.js";

type ExportOptions = { projectName?: string; format: "doc" | "docx" | "pdf"; signal: AbortSignal };
type WordValue = string | number | null | undefined;
const mime = { doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", pdf: "application/pdf" };
const PAGE_WIDTH = 14638;
const amount = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const money = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const relationships = "http://schemas.openxmlformats.org/package/2006/relationships";
const officeRelationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const financePageProperties = '<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="830" w:right="1100" w:bottom="830" w:left="1100" w:header="370" w:footer="370" w:gutter="0"/>';

function text(value: WordValue, unit: string): string {
  const formatter = /^元(?:\/|$)/u.test(unit) ? money : amount;
  return typeof value === "number" && Number.isFinite(value) ? formatter.format(value) : typeof value === "string" && value ? value : "—";
}

function paragraph(value: WordValue, { style = "", alignment = "", bold = false, red = false, unit = "", cell = false } = {}) {
  const properties = style || alignment || cell
    ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${cell ? '<w:spacing w:before="0" w:after="0" w:line="250" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="0"/>' : ""}${alignment ? `<w:jc w:val="${alignment}"/>` : ""}</w:pPr>`
    : "";
  const format = bold || red || cell
    ? `<w:rPr>${bold ? "<w:b/>" : ""}${red ? '<w:color w:val="A62F33"/>' : ""}${cell ? '<w:sz w:val="20"/><w:szCs w:val="20"/>' : ""}</w:rPr>`
    : "";
  return `<w:p>${properties}<w:r>${format}<w:t xml:space="preserve">${xmlText(text(value, unit))}</w:t></w:r></w:p>`;
}

function table(columns: string[], rows: WordValue[][], redRows = false, unitColumn?: number, labelShare?: number) {
  const labelWidth = labelShare ? Math.floor(PAGE_WIDTH * labelShare) : columns.length <= 4 ? Math.floor(PAGE_WIDTH * 0.35) : 3300;
  const unitWidth = unitColumn === undefined ? 0 : 1300;
  const remainder = Math.floor((PAGE_WIDTH - labelWidth - unitWidth) / Math.max(columns.length - (unitWidth ? 2 : 1), 1));
  const widths = columns.map((_, index) => index === 0 ? labelWidth : index === unitColumn ? unitWidth : remainder);
  const renderRow = (values: WordValue[], header: boolean) => `<w:tr><w:trPr><w:cantSplit/>${header ? "<w:tblHeader/>" : ""}</w:trPr>` + columns.map((_, index) => {
    const value = values[index];
    const unit = (unitColumn === undefined ? "" : String(values[unitColumn] ?? ""))
      || (/（元）$/u.test(columns[index] ?? "") ? "元" : "");
    const alignment = !header && (typeof value === "number" || value === "【待核】") ? "right" : "left";
    return `<w:tc><w:tcPr><w:tcW w:w="${widths[index]}" w:type="dxa"/>${header ? '<w:shd w:fill="EDF1F5"/>' : ""}</w:tcPr>${paragraph(value, { bold: header, red: redRows && !header, alignment, unit, cell: true })}</w:tc>`;
  }).join("") + "</w:tr>";
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map(side => `<w:${side} w:val="single" w:sz="4" w:color="D9DFE6"/>`).join("");
  return `<w:tbl><w:tblPr><w:tblW w:w="${PAGE_WIDTH}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="125" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="125" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>${renderRow(columns, true)}${rows.map(row => renderRow(row, false)).join("")}</w:tbl>`;
}

export function financeReviewFields(finance: EnergyFinance) {
  return finance.groups.flatMap(group => group.fields)
    .filter(field => field.error || !field.value && (field.required || field.missing?.length));
}

export function renderFinanceWordBlocks(finance: EnergyFinance, headingStyle = "Heading1"): string[] {
  const heading = (label: string) => paragraph(label, { style: headingStyle });
  const pendingFields = new Set(financeReviewFields(finance).map(field => field.id));
  const pending = pendingFields.size > 0;
  const result = (value: WordValue, review = pending) => review && value === null ? "【待核】" : value;
  const blocks = [heading("测算指标"),
    table(["指标", "结果", "单位"], finance.metrics.map(metric => [metric.label, result(metric.value), metric.unit]), false, 2)];
  if (finance.conflicts.length) blocks.push(heading("数据冲突"), table(["参数", "编辑方案", "投资运营测算"], finance.conflicts.map(conflict => [conflict.label, conflict.proposal, conflict.finance]), true));
  for (const section of finance.sections) {
    if (!section.rows.length || !section.columns.length) continue;
    for (let first = 0; first < section.columns.length; first += 7) {
      const columns = section.columns.slice(first, first + 7);
      const title = section.columns.length <= 7 ? section.label : `${section.label}（${columns[0]}至${columns.at(-1)}）`;
      blocks.push(heading(title));
      if (!first && section.note) blocks.push(paragraph(section.note));
      blocks.push(table(["项目", "单位", ...columns],
        section.rows.map(row => [row.label, row.unit, ...row.values.slice(first, first + 7).map(value => result(value, row.pending ?? pending))]), false, 1));
    }
  }
  for (const group of finance.groups) {
    const includeBasis = group.fields.some(field => field.usingDefault && field.defaultSource);
    const rows = group.fields.map(field => {
      const choice = field.choices?.find(item => item.value === field.value);
      const number = field.type === "text" || field.choices ? NaN : parseFinanceNumber(field.value, field.unit);
      const value = choice?.label ?? (Number.isFinite(number) ? number : field.value || (pendingFields.has(field.id) ? "【待核】" : null));
      return [field.usingDefault ? `${field.label}（默认值）` : field.label, value, field.unit,
        ...(includeBasis ? [field.usingDefault ? field.defaultSource ?? "" : ""] : [])];
    });
    blocks.push(heading(group.label), table(["输入参数", "数值", "单位", ...(includeBasis ? ["取值依据"] : [])], rows, false, 2));
  }
  return blocks;
}

function wordPackage(finance: EnergyFinance, options: ExportOptions): Uint8Array {
  const blocks = [paragraph("投资运营测算", { style: "Title" })];
  if (options.projectName?.trim()) blocks.push(paragraph(options.projectName.trim(), { style: "Subtitle" }));
  blocks.push(...renderFinanceWordBlocks(finance));
  return wordPackageFromBlocks(blocks);
}

export function exportEnergySectionsWord(input: { title: string; subtitle: string; footer?: string; sections: {
  title: string; paragraphs?: readonly string[]; tables?: readonly { columns: string[]; rows: WordValue[][]; labelShare?: number }[];
}[] }): Uint8Array {
  const blocks = [paragraph(input.title, { style: "Title" }), paragraph(input.subtitle, { style: "Subtitle" })];
  for (const section of input.sections) {
    blocks.push(paragraph(section.title, { style: "Heading1" }));
    for (const line of section.paragraphs ?? []) blocks.push(paragraph(line));
    for (const grid of section.tables ?? []) blocks.push(table(grid.columns, grid.rows, false, undefined, grid.labelShare));
  }
  return wordPackageFromBlocks(blocks, input.footer);
}

function wordPackageFromBlocks(blocks: readonly string[], footer?: string): Uint8Array {
  const ns = "http://schemas.openxmlformats.org/package/2006/content-types";
  const front = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const style = (id: string, label: string, size: number, extra: string) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${label}"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/>${extra}</w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  const parts: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="${ns}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>${footer ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ""}</Types>`,
    "_rels/.rels": `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${officeRelationships}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${officeRelationships}/styles" Target="styles.xml"/>${footer ? `<Relationship Id="rId2" Type="${officeRelationships}/footer" Target="footer1.xml"/>` : ""}</Relationships>`,
    "word/styles.xml": `<w:styles xmlns:w="${WORD}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Microsoft YaHei"/><w:sz w:val="21"/><w:color w:val="202733"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${style("Title", "Title", 46, '<w:spacing w:after="200"/>')}${style("Subtitle", "Subtitle", 25, '<w:spacing w:after="140"/>')}${style("Heading1", "heading 1", 28, '<w:spacing w:before="300" w:after="110"/><w:outlineLvl w:val="0"/>')}</w:styles>`,
    "word/document.xml": `<w:document xmlns:w="${WORD}"${footer ? ` xmlns:r="${officeRelationships}"` : ""}><w:body>${blocks.join("")}<w:sectPr>${footer ? '<w:footerReference w:type="default" r:id="rId2"/>' : ""}${financePageProperties}</w:sectPr></w:body></w:document>`,
  };
  if (footer) {
    const pages = '<w:r><w:t xml:space="preserve">　 </w:t></w:r><w:fldSimple w:instr="PAGE"/><w:r><w:t>/</w:t></w:r><w:fldSimple w:instr="NUMPAGES"/>';
    parts["word/footer1.xml"] = `<w:ftr xmlns:w="${WORD}">${paragraph(footer, { alignment: "center" }).replace("</w:p>", pages + "</w:p>")}</w:ftr>`;
  }
  const bytes = zipSync(Object.fromEntries(Object.entries(parts).map(([name, content]) => [name, strToU8(front + content)])), { level: 5 });
  return verifyOfficeOutputPackage(bytes, "docx");
}

export async function exportEnergyFinance(finance: EnergyFinance, options: ExportOptions) {
  const { format, signal } = options;
  signal.throwIfAborted();
  const name = options.projectName?.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim().slice(0, 75);
  const filename = `${name ? `${name}-` : ""}投资运营测算.${format}`;
  const docx = wordPackage(finance, options);
  if (format === "docx") return { bytes: docx, mimeType: mime.docx, filename };
  try {
    const bytes = await convertDocumentBytes(docx, format === "doc" ? "docx-to-doc" : "word-to-pdf", signal);
    const valid = format === "pdf" ? bytes.subarray(0, 5).toString("ascii") === "%PDF-" : bytes.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1";
    if (!valid) throw new Error("转换产物格式无效。");
    return { bytes, mimeType: mime[format], filename };
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(`无法导出 ${format.toUpperCase()}，请确认 Web 服务所在电脑可以运行 Microsoft Word 或 LibreOffice。`, { cause: error });
  }
}
