import path from "node:path";
import { read as readWorkbook, utils as sheetUtils, type WorkBook } from "xlsx";
import { convertDocumentBytes } from "../tools/documentConversionRuntime.js";
import {
  decodeEnergyText, rasterizeEnergyPdf, rasterizeEnergyPdfPages, readEnergyPdfPages, readEnergyWordBody,
  readEnergyWorkbook, WORD_NS, wordChildren, wordParagraphText, type EnergyPdfPage,
} from "./sourceDocuments.js";

export type OfficeLibrarySection = {
  locator: string;
  text: string;
  markdown?: string;
  page?: number;
};

type LibraryUpload = { name: string; bytes: Uint8Array; mimeType?: string };
type RecognizePages = (pages: Uint8Array[], signal: AbortSignal, extension?: ".jpg" | ".png") => Promise<string[]>;
type ExtractionOptions = { ocr?: RecognizePages };
type Extraction = { sections: OfficeLibrarySection[]; warnings?: string[] };

const maxText = 320_000;
const maxOcrPages = 8;
const maxLocator = 140;

const clean = (value: string) => value.replace(/\u0000/gu, "").trim();

function tableMarkdown(rows: string[][]) {
  const width = Math.max(...rows.map(row => row.length));
  const cell = (value: string) => value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/\r?\n/gu, "<br>");
  const line = (row: string[]) => `| ${Array.from({ length: width }, (_, index) => cell(row[index] ?? "")).join(" | ")} |`;
  return [line(rows[0]!), line(Array<string>(width).fill("---")), ...rows.slice(1).map(line)].join("\n");
}

function documentBlocks(container: Element): Element[] {
  return wordChildren(container).flatMap(child => {
    if (child.localName === "p" || child.localName === "tbl") return [child];
    if (child.localName === "sdt") return wordChildren(child, "sdtContent").flatMap(documentBlocks);
    return ["ins", "customXml"].includes(child.localName!) ? documentBlocks(child) : [];
  });
}

type WordTableCell = { display: string; searchable: string };

function wordTableRows(table: Element): WordTableCell[][] {
  return wordChildren(table, "tr").map(row => wordChildren(row, "tc").map(cell => {
    const paragraphs = documentBlocks(cell).map(block => block.localName === "p" ? wordParagraphText(block) :
      wordTableRows(block).map(nested => nested.map(value => value.display).join("\t")).join("\n")).map(clean).filter(Boolean);
    return {
      display: paragraphs.join("\n"),
      searchable: paragraphs.map(text => text.replace(/[\t\r\n]+/gu, " ").trim()).join(" / "),
    };
  }));
}

function wordHeading(paragraph: Element, text: string): number | undefined {
  const props = wordChildren(paragraph, "pPr")[0];
  const outline = props && wordChildren(props, "outlineLvl")[0]?.getAttributeNS(WORD_NS, "val");
  if (outline != null && outline !== "" && /^[0-5]$/u.test(outline)) return Number(outline) + 1;
  const style = props && wordChildren(props, "pStyle")[0]?.getAttributeNS(WORD_NS, "val");
  const level = /^(?:(?:heading|标题)\s*)?([1-6])$/iu.exec(style ?? "");
  if (level) return Number(level[1]);
  if (text.length < 100 && /^第[\d一二三四五六七八九十]+[章节]\s*\S/u.test(text)) return 2;
  return;
}

function tableNumber(text: string): string | undefined {
  const label = /^表\s*([A-ZＡ-Ｚ]?[\d０-９]+(?:\s*[-‐－—–.．]\s*[\d０-９]+)*|[A-ZＡ-Ｚ]\s*[-‐－—–.．]\s*[\d０-９]+)(?![\d０-９])/iu.exec(text)?.[1];
  return label && `表 ${label.replace(/\s/gu, "")}`;
}

function wordSections(bytes: Uint8Array): OfficeLibrarySection[] {
  const result: OfficeLibrarySection[] = [];
  let heading = "";
  let previousParagraph = "";
  let paragraphNumber = 0, tableIndex = 0;
  for (const block of documentBlocks(readEnergyWordBody(bytes))) {
    if (block.localName === "tbl") {
      tableIndex++;
      const caption = wordChildren(block, "tblPr").flatMap(properties => wordChildren(properties, "tblCaption"))[0]
        ?.getAttributeNS(WORD_NS, "val") || previousParagraph;
      const label = tableNumber(caption) ?? `正文第 ${tableIndex} 张表`;
      const rows = wordTableRows(block).filter(row => row.some(cell => cell.display));
      if (rows.length) {
        result.push({
          locator: label,
          text: rows.map(row => row.map(cell => cell.searchable).join("\t")).join("\n"),
          markdown: tableMarkdown(rows.map(row => row.map(cell => cell.display))),
        });
      }
      previousParagraph = "";
      continue;
    }
    paragraphNumber++;
    const text = clean(wordParagraphText(block));
    if (!text) continue;
    previousParagraph = text;
    const level = wordHeading(block, text);
    if (level !== undefined) heading = text.split(/\r?\n/u, 1)[0]!.slice(0, maxLocator - 24);
    const paragraphLabel = `正文第 ${paragraphNumber} 段`;
    result.push({
      locator: heading ? `${heading} · ${paragraphLabel}` : paragraphLabel,
      text,
      ...(level === undefined ? {} : { markdown: `${"#".repeat(level)} ${text}` }),
    });
  }
  return result;
}

function rowSections(workbook: WorkBook, csv = false): OfficeLibrarySection[] {
  const sections: OfficeLibrarySection[] = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    const rows = sheet?.["!data"] ?? [];
    if (rows.length > 2_000 || rows.some(row => row && row.length > 128)) throw new Error("表格范围过大，请按工作表或行拆分上传。");
    for (const [index, row] of rows.entries()) {
      if (!row) continue;
      const values = Array.from(row, cell => {
        if (!cell) return "";
        const shown = clean(sheetUtils.format_cell(cell));
        return cell.f ? [shown, `公式 =${cell.f}`].filter(Boolean).join(" ") : shown;
      });
      if (!values.some(Boolean)) continue;
      const displayedRow = `第 ${index + 1} 行`;
      sections.push({
        locator: csv ? displayedRow : `工作表「${name}」· ${displayedRow}`,
        text: values.map(value => value.replace(/[\t\r\n]+/gu, " ")).join("\t"),
        markdown: tableMarkdown([values.map((_, col) => sheetUtils.encode_col(col)), values]),
      });
    }
  }
  return sections;
}

function textSections(decoded: string, markdown: boolean): OfficeLibrarySection[] {
  const lines = decoded.replace(/^\ufeff/u, "").split(/\r\n|\n|\r/u);
  const sections: OfficeLibrarySection[] = [];
  let start = 0;
  while (start < lines.length) {
    if (!lines[start]?.trim()) { start++; continue; }
    let end = start + 1;
    while (end < lines.length && lines[end]?.trim() && end < start + 30 && !(markdown && /^#{1,6}\s+/u.test(lines[end]!))) end++;
    const locator = end === start + 1 ? `第 ${end} 行` : `第 ${start + 1}–${end} 行`;
    sections.push({ locator, text: clean(lines.slice(start, end).join("\n")) });
    start = end;
  }
  return sections;
}

async function pdfSections(bytes: Uint8Array, signal: AbortSignal, ocr?: RecognizePages): Promise<Extraction> {
  const pages = await readEnergyPdfPages(bytes, signal);
  const warnings: string[] = [];
  const empty = pages.flatMap(({ text }, index) => clean(text) ? [] : [index + 1]);
  const ocrPages = new Set<number>();
  if (ocr && (!pages.length || empty.length)) {
    try {
      const targeted = empty.slice(0, maxOcrPages);
      const images = pages.length ? await rasterizeEnergyPdfPages(bytes, targeted, signal) : await rasterizeEnergyPdf(bytes, signal);
      const recognized = await ocr(images, signal, ".png");
      for (const [index, text] of recognized.slice(0, images.length).entries()) {
        const page = targeted[index] ?? index + 1;
        if (clean(text)) {
          pages[page - 1] = { text, markdown: text };
          ocrPages.add(page);
        }
      }
    } catch { signal.throwIfAborted(); }
  }
  if (!pages.length) warnings.push("未能读取 PDF 页码及正文。已保留原件，可上传带文本层的版本。");
  else {
    const unreadable = pages.flatMap(({ text }, index) => clean(text) ? [] : [index + 1]);
    if (unreadable.length) warnings.push(`${unreadable.length} 页没有可索引的文本，可在原件查看。每次最多识别 ${maxOcrPages} 张无文本页。`);
    if (ocrPages.size) warnings.push(`第 ${[...ocrPages].join("、")} 页通过扫描识别转换，引用时请核对原件。`);
  }
  const toSection = ({ text, markdown }: EnergyPdfPage, index: number): OfficeLibrarySection[] => clean(text)
    ? [{ locator: `第 ${index + 1} 页`, page: index + 1, text: clean(text), ...(markdown ? { markdown } : {}) }] : [];
  return { sections: pages.flatMap(toSection), ...(warnings.length ? { warnings } : {}) };
}

export async function extractOfficeLibraryDocument(file: LibraryUpload, signal: AbortSignal, options: ExtractionOptions = {}): Promise<Extraction> {
  signal.throwIfAborted();
  if (!file.bytes.length || file.bytes.length > 24 * 1024 * 1024) throw new Error("文件为空或超过 24 MB。");
  const ext = path.extname(file.name).toLowerCase();
  const { bytes } = file;
  let result: Extraction;
  if (ext === ".pdf") result = await pdfSections(bytes, signal, options.ocr);
  else if (ext === ".docx") result = { sections: wordSections(bytes) };
  else if (ext === ".doc") {
    if (Buffer.from(bytes.subarray(0, 8)).toString("hex") !== "d0cf11e0a1b11ae1") throw new Error("这不是有效的 DOC 文件。");
    result = { sections: wordSections(await convertDocumentBytes(bytes, "doc-to-docx", signal)) };
  } else if (ext === ".xlsx") result = { sections: rowSections(readEnergyWorkbook(bytes, true)) };
  else if (ext === ".csv") result = { sections: rowSections(readWorkbook(decodeEnergyText(bytes), {
    type: "string", dense: true, raw: true, sheetRows: 2_001, cellFormula: false,
  }), true) };
  else if ([".md", ".txt", ".json"].includes(ext)) result = { sections: textSections(decodeEnergyText(bytes), ext === ".md") };
  else if ([".png", ".jpg", ".jpeg"].includes(ext)) {
    let recognized = "";
    if (options.ocr) {
      try {
        recognized = (await options.ocr([bytes], signal, ext === ".png" ? ".png" : ".jpg"))[0] ?? "";
      } catch { signal.throwIfAborted(); }
    }
    result = clean(recognized)
      ? { sections: [{ locator: "原图 · 识别文字", text: clean(recognized), markdown: clean(recognized) }],
        warnings: ["图片资料由扫描识别转换，引用时请核对原图。"] }
      : { sections: [], warnings: ["未取得可索引的图片文字，已保留原图。"] };
  } else if ([".mp3", ".wav", ".m4a", ".mp4", ".ogg", ".webm", ".flac"].includes(ext)) {
    result = { sections: [], warnings: ["已保留音频原件。上传转写稿后可检索正文。"] };
  } else throw new Error("项目知识库暂不支持该文件格式。");
  signal.throwIfAborted();
  result.sections = result.sections.filter(({ text }) => text.trim());
  if (result.sections.reduce((length, section) => length + section.text.length, 0) > maxText) {
    throw new Error("资料文字量过大，请按章节拆分上传。");
  }
  if (!result.sections.length && !result.warnings?.length) result.warnings = ["该资料没有可索引的文字，已保留原件。"];
  return result;
}
