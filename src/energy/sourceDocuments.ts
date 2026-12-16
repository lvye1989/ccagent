import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { DOMParser } from "@xmldom/xmldom";
import { unzipSync, strFromU8 } from "fflate";
import { read as readWorkbook, utils as sheetUtils } from "xlsx";
import { convertDocumentBytes, readPhysicalPdfTextPages } from "../tools/documentConversionRuntime.js";
import { AUDIT_PDF_BYTES, AUDIT_PDF_MB } from "../../web/audit-upload.js";

export const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const MAX_UPLOAD_BYTES = 24 * 1024 * 1024;
const MAX_DOCUMENT_XML = 32 * 1024 * 1024;
const MAX_EXTRACTED_TEXT = 320_000;
const MAX_PHYSICAL_PDF_PAGES = 3000;
const DRAW_NS = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0";
const SVG_NS = "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0";
const TEXT_NS = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
const run = promisify(execFile);
const officeSurveyTitle = "合同能源管理项目调研模板";
const officeSurveyMarker = "办公楼合同能源管理调研填报表";
const officeSurveyHeader = "数据项\t填写值\t单位\t数据来源\t字段编号";
const compactOfficeSurveyHeader = "数据项\t填写值\t单位";

export const wordTableBreak = "\u001e";
export type EnergySourceContent = { text: string; officeSurveyText?: string; sectionText?: string; sourceTableText?: string };

export function parseEnergyXml(xml: string): Document {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("不支持包含外部实体声明的文档。");
  return new DOMParser({ errorHandler: () => { throw new Error("无法读取 Word 文档结构。"); } }).parseFromString(xml, "application/xml");
}

export function wordChildren(element: Node, name?: string): Element[] {
  return Array.from(element.childNodes).filter((item): item is Element => {
    const child = item as Element;
    return item.nodeType === 1 && child.namespaceURI === WORD_NS && (!name || child.localName === name);
  });
}

export function wordParagraphText(element: Element): string {
  let result = "";
  function read(node: Element) {
    if (node.namespaceURI !== WORD_NS) return;
    if (node.localName === "t") result += node.textContent ?? "";
    else if (node.localName === "tab") result += "\t";
    else if (["br", "cr"].includes(node.localName)) result += "\n";
    else if (!["pPr", "rPr", "del", "moveFrom", "drawing", "pict", "instrText"].includes(node.localName!)) wordChildren(node).forEach(read);
  }
  read(element);
  return result;
}

export function readEnergyWordBody(bytes: Uint8Array): Element {
  const files = unzipSync(bytes, { filter(entry) {
    if (entry.name !== "word/document.xml") return false;
    if (entry.originalSize > MAX_DOCUMENT_XML) throw new Error("Word 正文超出读取大小限制。");
    return true;
  } });
  const content = files["word/document.xml"];
  if (!content?.length || content.length > MAX_DOCUMENT_XML) throw new Error("未找到可读取的 Word 正文。");
  const document = parseEnergyXml(strFromU8(content));
  const body = document.getElementsByTagNameNS(WORD_NS, "body")[0];
  if (!body) throw new Error("未找到可读取的 Word 正文。");
  return body;
}

function readWord(bytes: Uint8Array): EnergySourceContent {
  const body = readEnergyWordBody(bytes);
  function rowCells(row: Element, clean = false): string[] {
    return wordChildren(row, "tc").map(cell => {
      const parts = blocks(cell);
      const values = clean ? parts.map(part => part.replace(/[\t\r\n\u0000]+/g, " ").trim()) : parts;
      return values.filter(Boolean).join(" / ");
    });
  }
  function blocks(container: Element, markHeadings = false, markTables = false): string[] {
    return wordChildren(container).flatMap((child) => {
      if (child.localName === "p") {
        const text = wordParagraphText(child);
        const properties = markHeadings ? wordChildren(child, "pPr")[0] : undefined;
        const style = properties && wordChildren(properties, "pStyle")[0]?.getAttributeNS(WORD_NS, "val");
        const outline = properties && wordChildren(properties, "outlineLvl")[0]?.getAttributeNS(WORD_NS, "val");
        const level = outline !== undefined && outline !== null ? Number(outline) + 1
          : Number(style?.match(/^(?:heading\s*|标题\s*)([1-6])$/iu)?.[1]);
        return [text.trim() && Number.isInteger(level) && level >= 1 && level <= 6 ? `${"#".repeat(level)} ${text}` : text];
      }
      if (child.localName === "tbl") {
        const rows = wordChildren(child, "tr").map(row => rowCells(row).join("\t"));
        return markTables ? [...rows, wordTableBreak] : rows;
      }
      if (child.localName === "sdt") return wordChildren(child, "sdtContent").flatMap(item => blocks(item, markHeadings, markTables));
      if (child.localName === "customXml" || child.localName === "ins") return blocks(child, markHeadings, markTables);
      return [];
    });
  }
  const text = blocks(body).join("\n");
  const marked = blocks(body, true, true);
  const sections = marked.filter(line => line !== wordTableBreak).join("\n");
  const plain: EnergySourceContent = { text, ...(sections !== text && { sectionText: sections }),
    ...(marked.includes(wordTableBreak) && { sourceTableText: marked.join("\n") }) };
  const front = wordChildren(body).slice(0, 6).filter(child => child.localName === "p").map(p => wordParagraphText(p).trim());
  const title = front.indexOf(officeSurveyTitle);
  if (title < 0) return plain;

  const identifiedSurvey = front.includes(officeSurveyMarker, title + 1);
  let foundCompactTable = false;
  const officeSurveyTables = wordChildren(body, "tbl").flatMap(table => {
    const [header, ...rows] = wordChildren(table, "tr");
    if (!header) return [];
    const headings = rowCells(header, true).join("\t");
    const compact = headings === compactOfficeSurveyHeader;
    if (!compact && !(identifiedSurvey && headings === officeSurveyHeader)) return [];
    foundCompactTable ||= compact;
    const width = compact ? 3 : 5;
    return [rows.map(row => rowCells(row, true)).filter(cells => cells.length === width && cells[1]).map(cells => cells.join("\t"))];
  });
  return identifiedSurvey || foundCompactTable ? { ...plain, officeSurveyText: officeSurveyTables.flat().join("\n"),
    sourceTableText: officeSurveyTables.flatMap(rows => [...rows, wordTableBreak]).join("\n") } : plain;
}

export function decodeEnergyText(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("gb18030", { fatal: true }).decode(bytes); }
}

export function readEnergyWorkbook(bytes: Uint8Array, includeFormulas = false) {
  let total = 0, entries = 0, hasWorkbook = false;
  unzipSync(bytes, { filter(entry) {
    total += entry.originalSize;
    if (++entries > 2048 || entry.originalSize > MAX_DOCUMENT_XML || total > 96 * 1024 * 1024) throw new Error("工作簿解压后超出资料读取限制。");
    if (entry.name === "xl/workbook.xml") hasWorkbook = true;
    return false;
  } });
  if (!hasWorkbook) throw new Error("未找到可读取的工作簿。");
  const workbook = readWorkbook(bytes, { type: "array", dense: true, sheetRows: 2_001, cellFormula: includeFormulas, sheetStubs: includeFormulas, bookVBA: false });
  if (workbook.SheetNames.length > 32) throw new Error("工作表过多，请将相关工作表另存为较小的工作簿。");
  return workbook;
}

function readSpreadsheet(bytes: Uint8Array): string {
  const workbook = readEnergyWorkbook(bytes);
  let length = 0;
  const sections: string[] = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    const rows = sheet?.["!data"] ?? [];
    if (rows.length > 2_000 || rows.some((row) => row && row.length > 128)) throw new Error("工作表数据范围过大，请上传相关区域。");
    const section = [`工作表：${name}`];
    for (const row of rows) {
      if (!row) continue;
      const line = row.map((cell) => cell && cell.t !== "e" ? sheetUtils.format_cell(cell).replace(/[\r\n\t]/g, " ") : "").join("\t").trimEnd();
      length += line.length + 1;
      if (length > MAX_EXTRACTED_TEXT) throw new Error("工作簿文字量过大，请分批上传相关工作表。");
      if (line.trim()) section.push(line);
    }
    if (section.length > 1) sections.push(section.join("\n"));
  }
  return sections.join("\n\n");
}

async function withInputPdf<T>(bytes: Uint8Array, read: (dir: string, input: string) => Promise<T>) {
  if (bytes.length > AUDIT_PDF_BYTES) throw new Error("PDF 不能超过 " + AUDIT_PDF_MB + " MB。");
  if (Buffer.from(bytes.subarray(0, 1024)).indexOf("%PDF-") < 0) throw new Error("无法读取该 PDF 文件。");
  const dir = await mkdtemp(path.join(os.tmpdir(), "ccagent-energy-pdf-"));
  try {
    const input = path.join(dir, "source.pdf");
    await writeFile(input, bytes, { mode: 0o600 });
    return await read(dir, input);
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

function readDrawPages(bytes: Uint8Array): string[] {
  const files = unzipSync(bytes, { filter(entry) {
    if (entry.name !== "content.xml") return false;
    if (entry.originalSize > MAX_DOCUMENT_XML) throw new Error("PDF 转换正文超出资料读取限制。");
    return true;
  } });
  const xml = files["content.xml"];
  if (!xml?.length || xml.length > MAX_DOCUMENT_XML) throw new Error("无法读取转换后的 PDF 文本。");
  const doc = parseEnergyXml(strFromU8(xml));
  type TextFrame = { text: string; x: number; y: number; height: number; width: number };
  const pages: string[] = [];
  let length = 0;
  for (const page of Array.from(doc.getElementsByTagNameNS(DRAW_NS, "page"))) {
    const frames = Array.from(page.getElementsByTagNameNS(DRAW_NS, "frame")).flatMap((frame): TextFrame[] => {
      const text = Array.from(frame.getElementsByTagNameNS(TEXT_NS, "p")).map((paragraph) => paragraph.textContent ?? "").join(" ");
      const coordinate = (key: string) => Number.parseFloat(frame.getAttributeNS(SVG_NS, key) || "0");
      const x = coordinate("x"), top = coordinate("y"), width = coordinate("width"), height = coordinate("height");
      return text.trim() && [x, top, height, width].every(Number.isFinite) ? [{ text, x, y: top + height / 2, height, width }] : [];
    });
    frames.sort((a, b) => a.y - b.y || a.x - b.x);
    const lines: TextFrame[][] = [];
    for (const frame of frames) {
      const line = lines.at(-1), first = line?.[0];
      if (first && Math.abs(first.y - frame.y) <= Math.max(0.09, Math.min(first.height, frame.height) * 0.45)) line!.push(frame);
      else lines.push([frame]);
    }
    const text = lines.map((line) => {
      line.sort((a, b) => a.x - b.x);
      return line.map((frame, i) => {
        const previous = line[i - 1];
        const gap = previous ? frame.x - previous.x - previous.width : 0;
        return (gap >= 0.45 ? "\t" : gap >= 0.12 ? " " : "") + frame.text;
      }).join("");
    }).join("\n");
    pages.push(text);
    length += text.length;
    if (length > MAX_EXTRACTED_TEXT) throw new Error("PDF 文字量过大，请分批上传相关页面。");
  }
  return pages;
}

async function readPopplerText(cwd: string, input: string, signal?: AbortSignal) {
  const output = path.join(cwd, "source.txt");
  await run(process.env.CCAGENT_PDFTOTEXT || "pdftotext", ["-layout", "-enc", "UTF-8", input, output], { cwd, windowsHide: true, timeout: 60_000, signal, maxBuffer: 512 * 1024 });
  return readFile(output, "utf-8");
}

async function readPdf(bytes: Uint8Array, signal?: AbortSignal) {
  return withInputPdf(bytes, async (cwd, input) => {
    try {
      return await readPopplerText(cwd, input, signal);
    } catch {
      if (signal?.aborted) throw signal.reason;
      try { return (await convertDocumentBytes(bytes, "pdf-to-markdown", signal)).toString("utf-8"); }
      catch (error) {
        if (signal?.aborted) throw signal.reason;
        try {
          return readDrawPages(await convertDocumentBytes(bytes, "pdf-to-odg", signal)).flatMap((page, index) =>
            page ? [`第 ${index + 1} 页\n${page}`] : []).join("\n\n");
        }
        catch {
          if (signal?.aborted) throw signal.reason;
          if (process.platform !== "win32") throw error;
          return readWord(await convertDocumentBytes(bytes, "pdf-to-docx", signal)).text;
        }
      }
    }
  });
}

export type EnergyPdfPage = { text: string; markdown?: string };

function hasReadablePdfPage(pages: readonly string[]) {
  const folio = /^(?:第\s*\d+\s*页|Page\s*\d+|[-–—\s]*\d{1,4}[-–—\s]*)$/iu;
  return pages.some(page => page.split(/\r?\n/u).some(line => {
    const text = line.trim();
    return /[\p{L}\p{N}]/u.test(text) && !folio.test(text);
  }));
}

export async function readEnergyPdfPages(bytes: Uint8Array, signal?: AbortSignal): Promise<EnergyPdfPage[]> {
  signal?.throwIfAborted();
  return withInputPdf(bytes, async (cwd, input) => {
    let blankPageCount = 0;
    try {
      const pages = (await readPopplerText(cwd, input, signal)).split("\f");
      // Poppler terminates each physical page with a form feed.
      if (pages.at(-1) === "") pages.pop();
      if (hasReadablePdfPage(pages)) return pages.map(text => ({ text }));
      if (pages.length <= MAX_PHYSICAL_PDF_PAGES) blankPageCount = pages.length;
    } catch { signal?.throwIfAborted(); }
    try {
      const pages = readDrawPages(await convertDocumentBytes(bytes, "pdf-to-odg", signal));
      if (hasReadablePdfPage(pages)) return pages.map(text => ({ text }));
      if (!blankPageCount && pages.length <= MAX_PHYSICAL_PDF_PAGES) blankPageCount = pages.length;
    } catch { signal?.throwIfAborted(); }
    try {
      const pages = await readPhysicalPdfTextPages(bytes, { maxPages: MAX_PHYSICAL_PDF_PAGES, maxCharacters: MAX_EXTRACTED_TEXT }, signal);
      return pages.map(text => ({ text }));
    } catch { signal?.throwIfAborted(); }
    if (blankPageCount) return Array.from({ length: blankPageCount }, () => ({ text: "" }));
    let pageCount = 0;
    try {
      const { stdout } = await run(process.env.CCAGENT_PDFINFO || "pdfinfo", [input], {
        cwd, windowsHide: true, timeout: 15_000, signal, maxBuffer: 256 * 1024, env: { ...process.env, LC_ALL: "C" },
      });
      pageCount = Number(/^Pages:\s+(\d+)\s*$/mu.exec(stdout)?.[1]);
      if (!Number.isInteger(pageCount) || pageCount > MAX_PHYSICAL_PDF_PAGES) pageCount = 0;
    } catch { signal?.throwIfAborted(); }
    // Text-only conversions can lose page boundaries, so leave these pages to OCR.
    return Array.from({ length: pageCount }, () => ({ text: "" }));
  });
}

export async function rasterizeEnergyPdf(bytes: Uint8Array, signal?: AbortSignal): Promise<Uint8Array[]> {
  return withInputPdf(bytes, async (cwd, input) => {
    await run(process.env.CCAGENT_PDFTOPPM || "pdftoppm", ["-f", "1", "-l", "8", "-scale-to", "1680", "-png", input, path.join(cwd, "page")], { cwd, windowsHide: true, timeout: 90_000, signal, maxBuffer: 512 * 1024 });
    const pages = (await readdir(cwd)).filter((file) => /^page-\d+\.png$/.test(file)).sort((a, b) => Number(a.slice(5, -4)) - Number(b.slice(5, -4)));
    return Promise.all(pages.map((page) => readFile(path.join(cwd, page))));
  });
}

export async function rasterizeEnergyPdfPages(bytes: Uint8Array, selected: readonly number[], signal?: AbortSignal): Promise<Uint8Array[]> {
  return withInputPdf(bytes, async (cwd, input) => {
    const pages: Uint8Array[] = [];
    for (const page of selected) {
      const target = path.join(cwd, `page-${page}`);
      await run(process.env.CCAGENT_PDFTOPPM || "pdftoppm", ["-f", String(page), "-l", String(page), "-singlefile",
        "-scale-to", "1680", "-png", input, target], { cwd, windowsHide: true, timeout: 30_000, signal, maxBuffer: 512 * 1024 });
      pages.push(await readFile(`${target}.png`));
    }
    return pages;
  });
}

type EnergyDocumentUpload = { name: string; mimeType: string; bytes: Uint8Array };

export async function extractEnergySourceContent(file: EnergyDocumentUpload, signal?: AbortSignal): Promise<EnergySourceContent> {
  const { bytes } = file;
  const ext = path.extname(file.name).toLowerCase();
  const limit = ext === ".pdf" ? AUDIT_PDF_BYTES : MAX_UPLOAD_BYTES;
  if (!bytes.length || bytes.length > limit) throw new Error("文件为空或超过 " + limit / (1024 * 1024) + " MB。");
  let result: EnergySourceContent;
  try {
    if (ext === ".docx") result = readWord(bytes);
    else if (ext === ".doc") {
      if (Buffer.from(bytes.subarray(0, 8)).toString("hex") !== "d0cf11e0a1b11ae1") throw new Error("这不是有效的 DOC 文件。");
      result = readWord(await convertDocumentBytes(bytes, "doc-to-docx", signal));
    } else if (ext === ".pdf") result = { text: await readPdf(bytes, signal) };
    else if (ext === ".xlsx") result = { text: readSpreadsheet(bytes) };
    else if ([".txt", ".md", ".csv", ".json"].includes(ext)) result = { text: decodeEnergyText(bytes) };
    else throw new Error("不支持该资料格式。");
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (ext === ".pdf") throw new Error("PDF 暂无可读文本，可能需要扫描页识别。", { cause: error });
    if (ext === ".doc") throw new Error("无法读取此 DOC。请确认 LibreOffice 可用，或将文件另存为 DOCX。", { cause: error });
    if (ext === ".docx") throw new Error("无法读取此 DOCX，请确认文件完整且未加密。", { cause: error });
    throw error;
  }
  const text = result.text.replace(/\u0000/g, "").trim();
  if (!text) throw new Error("该资料没有可读取的文字。");
  if (text.length > MAX_EXTRACTED_TEXT) throw new Error("资料文字量过大，请分成较小的文件上传。");
  return { ...result, text };
}

export async function extractEnergySource(file: EnergyDocumentUpload, signal?: AbortSignal): Promise<string> {
  return (await extractEnergySourceContent(file, signal)).text;
}
