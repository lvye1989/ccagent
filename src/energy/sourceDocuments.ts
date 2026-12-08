import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { DOMParser } from "@xmldom/xmldom";
import { unzipSync, strFromU8 } from "fflate";
import { read as readWorkbook, utils as sheetUtils } from "xlsx";
import { convertDocumentBytes } from "../tools/documentConversionRuntime.js";

export const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const MAX_UPLOAD_BYTES = 24 * 1024 * 1024;
const MAX_DOCUMENT_XML = 32 * 1024 * 1024;
const MAX_EXTRACTED_TEXT = 320_000;
const DRAW_NS = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0";
const SVG_NS = "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0";
const TEXT_NS = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
const run = promisify(execFile);
const officeSurveyTitle = "合同能源管理项目调研模板";
const officeSurveyMarker = "办公楼合同能源管理调研填报表";
const officeSurveyHeader = "数据项\t填写值\t单位\t数据来源\t字段编号";

export type EnergySourceContent = { text: string; officeSurveyText?: string };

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

function wordParagraphText(element: Element): string {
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

function readWord(bytes: Uint8Array): EnergySourceContent {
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
  function rowCells(row: Element, clean = false): string[] {
    return wordChildren(row, "tc").map(cell => {
      const parts = blocks(cell);
      const values = clean ? parts.map(part => part.replace(/[\t\r\n\u0000]+/g, " ").trim()) : parts;
      return values.filter(Boolean).join(" / ");
    });
  }
  function blocks(container: Element): string[] {
    return wordChildren(container).flatMap((child) => {
      if (child.localName === "p") return [wordParagraphText(child)];
      if (child.localName === "tbl") return wordChildren(child, "tr").map(row => rowCells(row).join("\t"));
      if (child.localName === "sdt") return wordChildren(child, "sdtContent").flatMap(blocks);
      if (child.localName === "customXml" || child.localName === "ins") return blocks(child);
      return [];
    });
  }
  const text = blocks(body).join("\n");
  const front = wordChildren(body).slice(0, 6).filter(child => child.localName === "p").map(p => wordParagraphText(p).trim());
  const title = front.indexOf(officeSurveyTitle);
  if (title < 0 || !front.includes(officeSurveyMarker, title + 1)) return { text };

  const officeSurveyText = wordChildren(body, "tbl").flatMap(table => {
    const [header, ...rows] = wordChildren(table, "tr");
    if (!header || rowCells(header, true).join("\t") !== officeSurveyHeader) return [];
    return rows.map(row => rowCells(row, true)).filter(cells => cells[1]).map(cells => cells.join("\t"));
  }).join("\n");
  return { text, officeSurveyText };
}

function decodeText(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("gb18030", { fatal: true }).decode(bytes); }
}

function readSpreadsheet(bytes: Uint8Array): string {
  let total = 0, entries = 0, hasWorkbook = false;
  unzipSync(bytes, { filter(entry) {
    total += entry.originalSize;
    if (++entries > 2048 || entry.originalSize > MAX_DOCUMENT_XML || total > 96 * 1024 * 1024) throw new Error("工作簿解压后超出资料读取限制。");
    if (entry.name === "xl/workbook.xml") hasWorkbook = true;
    return false;
  } });
  if (!hasWorkbook) throw new Error("未找到可读取的工作簿。");
  const workbook = readWorkbook(bytes, { type: "array", dense: true, sheetRows: 2_001, cellFormula: false, bookVBA: false });
  if (workbook.SheetNames.length > 32) throw new Error("工作表过多，请将相关工作表另存为较小的工作簿。");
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
  if (bytes.length > MAX_UPLOAD_BYTES || Buffer.from(bytes.subarray(0, 1024)).indexOf("%PDF-") < 0) throw new Error("无法读取该 PDF 文件。");
  const dir = await mkdtemp(path.join(os.tmpdir(), "ccagent-energy-pdf-"));
  try {
    const input = path.join(dir, "source.pdf");
    await writeFile(input, bytes, { mode: 0o600 });
    return await read(dir, input);
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

function readDrawText(bytes: Uint8Array) {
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
  for (const [index, page] of Array.from(doc.getElementsByTagNameNS(DRAW_NS, "page")).entries()) {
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
    if (!lines.length) continue;
    const text = lines.map((line) => {
      line.sort((a, b) => a.x - b.x);
      return line.map((frame, i) => {
        const previous = line[i - 1];
        const gap = previous ? frame.x - previous.x - previous.width : 0;
        return (gap >= 0.45 ? "\t" : gap >= 0.12 ? " " : "") + frame.text;
      }).join("");
    }).join("\n");
    pages.push(`第 ${index + 1} 页\n${text}`);
    length += text.length;
    if (length > MAX_EXTRACTED_TEXT) throw new Error("PDF 文字量过大，请分批上传相关页面。");
  }
  return pages.join("\n\n");
}

async function readPdf(bytes: Uint8Array, signal?: AbortSignal) {
  return withInputPdf(bytes, async (cwd, input) => {
    const output = path.join(cwd, "source.txt");
    try {
      await run(process.env.CCAGENT_PDFTOTEXT || "pdftotext", ["-layout", "-enc", "UTF-8", input, output], { cwd, windowsHide: true, timeout: 60_000, signal, maxBuffer: 512 * 1024 });
      return await readFile(output, "utf-8");
    } catch {
      if (signal?.aborted) throw signal.reason;
      try { return (await convertDocumentBytes(bytes, "pdf-to-markdown", signal)).toString("utf-8"); }
      catch (error) {
        if (signal?.aborted) throw signal.reason;
        try { return readDrawText(await convertDocumentBytes(bytes, "pdf-to-odg", signal)); }
        catch {
          if (signal?.aborted) throw signal.reason;
          if (process.platform !== "win32") throw error;
          return readWord(await convertDocumentBytes(bytes, "pdf-to-docx", signal)).text;
        }
      }
    }
  });
}

export async function rasterizeEnergyPdf(bytes: Uint8Array, signal?: AbortSignal): Promise<Uint8Array[]> {
  return withInputPdf(bytes, async (cwd, input) => {
    await run(process.env.CCAGENT_PDFTOPPM || "pdftoppm", ["-f", "1", "-l", "8", "-scale-to", "1680", "-png", input, path.join(cwd, "page")], { cwd, windowsHide: true, timeout: 90_000, signal, maxBuffer: 512 * 1024 });
    const pages = (await readdir(cwd)).filter((file) => /^page-\d+\.png$/.test(file)).sort((a, b) => Number(a.slice(5, -4)) - Number(b.slice(5, -4)));
    return Promise.all(pages.map((page) => readFile(path.join(cwd, page))));
  });
}

type EnergyDocumentUpload = { name: string; mimeType: string; bytes: Uint8Array };

export async function extractEnergySourceContent(file: EnergyDocumentUpload, signal?: AbortSignal): Promise<EnergySourceContent> {
  const { bytes } = file;
  if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) throw new Error("文件为空或超过 24 MB。");
  const ext = path.extname(file.name).toLowerCase();
  let result: EnergySourceContent;
  try {
    if (ext === ".docx") result = readWord(bytes);
    else if (ext === ".doc") {
      if (Buffer.from(bytes.subarray(0, 8)).toString("hex") !== "d0cf11e0a1b11ae1") throw new Error("这不是有效的 DOC 文件。");
      result = readWord(await convertDocumentBytes(bytes, "doc-to-docx", signal));
    } else if (ext === ".pdf") result = { text: await readPdf(bytes, signal) };
    else if (ext === ".xlsx") result = { text: readSpreadsheet(bytes) };
    else if ([".txt", ".md", ".csv", ".json"].includes(ext)) result = { text: decodeText(bytes) };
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
