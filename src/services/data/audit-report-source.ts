import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { strFromU8, unzipSync } from "fflate";
import { auditFileBytes, auditSizeHint } from "../../../web/audit-upload.js";
import { LocalMineruError, prepareLocalMineru, runLocalMineru, type RunLocalMineru } from "../../energy/local-mineru.js";
import type { OfficeLibrarySection } from "../../energy/office-library.js";
import { decodeEnergyText, extractEnergySource, rasterizeEnergyPdfPages, readEnergyPdfPages } from "../../energy/sourceDocuments.js";
import { hasBasicAuditRecord, matchAuditSurveyFields, type AuditReportField } from "./audit-report-fields.js";
import { extractVerifiedMonthlyBills } from "./audit-report-monthly-bills.js";
import { collectOfficeRecentUtilityEvidence, type OfficeRecentUtilityEvidence } from "../../energy/office-survey-audit-utility-references.js";

export type AuditReportTopic = "overview" | "consumption" | "power" | "water" | "lighting" | "hvac" | "solar" | "metering" | "finance" | "policy" | "potential" | "unclassified";

export type AuditReportSection = {
  id: string;
  topic: AuditReportTopic;
  heading: string;
  text: string;
  startLine: number;
  endLine: number;
  page?: number;
};

export type ParsedAuditReport = {
  parser: "mineru" | "pdf-text" | "markdown";
  sections: AuditReportSection[];
  warnings: string[];
  verifiedBillFields?: AuditReportField[];
  billingEvidence?: OfficeRecentUtilityEvidence;
  archive?: AuditArchiveContent;
};

export type AuditArchiveContent = { sections: OfficeLibrarySection[]; warnings: string[] };
type SourcePart = { text: string; page?: number };
type SourceLine = { text: string; number: number; page?: number };
type AuditReportSource = { filename: string; bytes: Uint8Array; signal?: AbortSignal; includeArchive?: boolean };

const run = promisify(execFile);
const maxLocalOcrPages = 8;
const maxChunk = 4800;
const maxChunkLines = 90;

const topics: ReadonlyArray<readonly [AuditReportTopic, RegExp]> = [
  ["solar", /光伏|太阳能发电|新能源发电/u],
  ["finance", /合同能源管理|合同模式|托管|结算|工资福利|维修费用/u],
  ["policy", /能耗定额|折标煤系数|标准煤系数|排放因子|碳排放因子|能效对标/u],
  ["metering", /计量(?:器具|表计|点位|设备|系统|配置|台账)|能耗监测|能源监测/u],
  ["lighting", /照明|灯具/u],
  ["water", /给排水|供排水|给水|排水|供水|用水|耗水|水耗|水资源|节水|雨水|卫生洁具|自来水/u],
  ["hvac", /暖通|空调|制冷|供热|供暖|采暖|热力|锅炉|换热|生活热水|冷源|热源|气候补偿/u],
  ["power", /供配电|输配电|变配电|配电|供电|变压器|变电|电力系统|电气(?:系统|设备)|电能质量/u],
  ["potential", /节能潜力|节能改造|节能措施|节能建议|节能分析|能效改进|改造(?:方案|措施)|实施计划|实施进度/u],
  ["consumption", /能源(?:消费|消耗|消?费量|利用|计量|管理|统计|结构)|能耗|能效|污染物排放|碳排放|用能|用电|耗电|节电|账单|账期|监测数据/u],
  ["overview", /概况|概述|简介|总论|基本情况|建筑信息|建筑面积|主要建筑|建筑围护结构|建筑使用情况|功能分区/u],
];

function topicFor(title: string) {
  return topics.find(([, pattern]) => pattern.test(title))?.[0];
}

const listPrefix = /^(?:第[零〇一二三四五六七八九十百\d]+[章节篇]|[一二三四五六七八九十]+[、.．]|[（(][一二三四五六七八九十\d]+[）)]|\d+(?:[.．]\d+){1,5}(?:[、.．]|(?=\s|\p{Script=Han}))|\d{1,2}(?:[、.．]|\s+(?=\p{Script=Han})))\s*/u;
const tocPageNumber = /(?:[.．·…⋯]{2,}|\t+| {2,})\s*[0-9一二三四五六七八九十]+\s*$/u;
const isContentsTitle = /^(?:[目]\s*[录]|总目录|表格索引|插图索引|图片目录|表目录|图目录|content[s]?)$/iu;
const looksLikeTable = /^(?:\|[^\n]*\||<\/?(?:table|thead|tbody|tfoot|tr|th|td)\b)|\S(?:\t+| {3,})\S/imu;
const caption = /^(?:表\s*[一二三四五六七八九十\d]+(?:[-－—.．]\d+)*\s*[:：]?\s*\S.{0,110})$/u;
const unrelatedSection = /^(?:参考文献|签章|声明|.*(?:人员名单|资质证书|签字表|机构资质))/u;

function headingOf(line: string, indexEntries: ReadonlySet<string>) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 125 || looksLikeTable.test(trimmed)) return undefined;
  const markdown = /^(#{1,6})\s*(\S.*?)\s*#*\s*$/u.exec(trimmed);
  const rawTitle = markdown?.[2] ?? trimmed;
  const prefix = listPrefix.exec(rawTitle)?.[0];
  const title = (prefix ? rawTitle.slice(prefix.length) : rawTitle).trim().replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, "");
  if (!title) return undefined;
  if (!markdown && /[：:。！？%；;]/u.test(title)) return undefined;
  const indexed = indexEntries.has(title.replace(/\s+/gu, ""));
  const commonTitle = /^(?:概况|概述|项目概况|建筑概况|基本情况|能源消费(?:情况|统计|分析)?|能耗(?:情况|统计|分析)?|供配电(?:系统)?|用水(?:情况|系统|分析)?|照明(?:系统|现状)?|供热(?:系统|现状)?|暖通空调(?:系统)?|节能潜力(?:分析)?|节能改造(?:方案)?)$/u.test(title);
  const topic = topicFor(title);
  if (!markdown && !indexed && !commonTitle && !isContentsTitle.test(title) && !caption.test(title)
    && (!prefix || /^\d+\s*$/u.test(prefix) && !topic)) return undefined;
  const numbered = prefix?.match(/\d+(?:[.．]\d+)+/u)?.[0];
  const level = markdown?.[1]?.length ?? (numbered ? numbered.split(/[.．]/u).length : 1);
  return { title, level, topic };
}

function numberedLines(parts: readonly SourcePart[]): SourceLine[] {
  const result: SourceLine[] = [];
  for (const part of parts) {
    let page = part.page;
    for (const line of part.text.replace(/^\ufeff/u, "").replace(/\u0000/gu, "").split(/\r\n|\n|\r/u)) {
      const marker = /^\s*<!--\s*Page\s+(\d+)\s*-->\s*$/iu.exec(line);
      if (marker && part.page === undefined && Number.isSafeInteger(Number(marker[1]))) page = Number(marker[1]);
      result.push({ text: marker ? "" : line, number: result.length + 1, ...(page ? { page } : {}) });
    }
  }
  return result;
}

function trimLines(lines: SourceLine[]) {
  let start = 0, end = lines.length;
  while (start < end && !lines[start]!.text.trim()) start++;
  while (end > start && !lines[end - 1]!.text.trim()) end--;
  return lines.slice(start, end);
}

function archiveSections(parts: readonly SourcePart[]): OfficeLibrarySection[] {
  const sections: OfficeLibrarySection[] = [];
  const noIndex = new Set<string>();
  let pending: SourceLine[] = [];
  let heading: string | undefined;
  let size = 0;
  function flush() {
    const lines = trimLines(pending);
    pending = [];
    size = 0;
    if (!lines.length) return;
    const first = lines[0]!, last = lines.at(-1)!;
    const position = first.page !== undefined ? `第 ${first.page} 页`
      : first.number === last.number ? `第 ${first.number} 行` : `第 ${first.number}–${last.number} 行`;
    sections.push({ locator: heading ? `${heading} · ${position}` : position,
      text: lines.map(line => line.text).join("\n"), page: first.page });
  }
  for (const line of numberedLines(parts)) {
    const next = headingOf(line.text.normalize("NFKC"), noIndex)?.title;
    if (pending.length && (next || line.page !== pending[0]!.page || size + line.text.length > maxChunk)) flush();
    if (next) heading = next;
    if (!pending.length && !line.text.trim()) continue;
    pending.push(line);
    size += line.text.length + 1;
  }
  flush();
  return sections;
}

function relevantSections(parts: readonly SourcePart[]) {
  const sections: AuditReportSection[] = [];
  const indexEntries = new Set<string>();
  let selectedTitle: { topic: AuditReportTopic; heading: string; level: number } | undefined;
  let pending: SourceLine[] = [];
  let pendingSize = 0, excluded = false;
  let readingContents = false;
  let sectionAnchor: number | undefined;

  function flush() {
    const lines = trimLines(pending);
    pending = [];
    pendingSize = 0;
    if (!lines.length) return;
    const { topic, heading } = selectedTitle ?? { topic: "unclassified" as const, heading: "未分节正文" };
    const start = lines[0]!;
    const end = lines.at(-1)!;
    const text = lines.map(line => line.text).join("\n");
    if (lines.every(line => line.number === sectionAnchor) && !hasBasicAuditRecord(text)) return;
    if (topic === "unclassified" && !matchAuditSurveyFields(text).size) return;
    sections.push({ id: `audit-${start.number}-${sections.length + 1}`, topic, heading, text, startLine: start.number, endLine: end.number,
      ...(start.page ? { page: start.page } : {}) });
  }

  const physicalLines = numberedLines(parts);
  for (const line of physicalLines) {
    const normalized = line.text.normalize("NFKC").trim().replace(/^#{1,6}\s*/u, "");
    if (isContentsTitle.test(normalized)) {
      flush();
      selectedTitle = undefined;
      excluded = false;
      readingContents = true;
      continue;
    }
    const titleWithNumber = normalized.replace(tocPageNumber, "");
    const tocLinked = /^[-*+]?\s*\[([^\]]+)\]\(#[^)]+\)\s*$/u.exec(normalized)?.[1];
    if (readingContents && (titleWithNumber !== normalized || tocLinked)) {
      const label = (tocLinked ?? titleWithNumber).replace(listPrefix, "").replace(/\s+/gu, "");
      if (label) indexEntries.add(label);
      continue;
    }
    // Dotted entries can appear on an unlabelled second page of a table of contents.
    if (/[.·…⋯]{2,}\s*\d+$/u.test(normalized)) continue;
    const heading = headingOf(line.text.normalize("NFKC"), indexEntries);
    if (readingContents) {
      if (!heading || isContentsTitle.test(heading.title)) continue;
      readingContents = false;
    }
    if (heading) {
      flush();
      sectionAnchor = line.number;
      excluded = unrelatedSection.test(heading.title);
      if (heading.topic) selectedTitle = { topic: heading.topic, heading: heading.title, level: heading.level };
      else if (selectedTitle && heading.level > selectedTitle.level && !/附录|参考文献|签章|声明|法律|资质/u.test(heading.title)) {
        selectedTitle = { ...selectedTitle, heading: heading.title };
      } else selectedTitle = { topic: "unclassified", heading: heading.title, level: heading.level };
    }
    if (excluded) continue;
    for (let offset = 0; offset < Math.max(1, line.text.length); offset += maxChunk) {
      const text = line.text.slice(offset, offset + maxChunk);
      if (pending.length && (line.page !== pending[0]!.page || pending.length >= maxChunkLines || pendingSize + text.length > maxChunk)) flush();
      pending.push({ ...line, text });
      pendingSize += text.length + 1;
    }
  }
  flush();

  return sections;
}

async function inTempDirectory<T>(label: string, action: (directory: string) => Promise<T>) {
  const root = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(root, label));
  try { return await action(directory); }
  finally {
    // The converter runs inside this folder. Recheck that the workspace still owns the path before removal.
    const resolved = await realpath(directory).catch(() => null);
    if (resolved === directory && path.dirname(resolved) === root) {
      await rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
    }
  }
}

function asRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  const item = asRecord(value);
  return item ? strings(item.content ?? item.text ?? item.html) : [];
}

function tableBody(value: unknown): string | undefined {
  const block = asRecord(value);
  if (!block) return undefined;
  for (const field of ["html", "table_body", "text", "content"] as const) {
    const content = strings(block[field]).find(text => /<table\b|\n\s*\|/iu.test(text));
    if (content) return content.replace(/<img\b[^>]*>/giu, "").replace(/>\s*<\/?(?:tr|table)\b/giu, match => match.replace(/>\s*</u, ">\n<"));
  }
  const children = block.blocks ?? block.children;
  for (const child of Array.isArray(children) ? children : []) {
    const content = tableBody(child);
    if (content) return content;
  }
  return undefined;
}

function structuredBlock(value: unknown): string {
  const block = asRecord(value);
  if (!block) return "";
  const kind = block.type;
  if (kind === "table") {
    const nested = block.blocks ?? block.children;
    const children = Array.isArray(nested) ? nested : [];
    const captions = children.filter(child => asRecord(child)?.type === "table_caption").map(structuredBlock).filter(Boolean);
    const footnotes = children.filter(child => asRecord(child)?.type === "table_footnote").map(structuredBlock).filter(Boolean);
    return [...captions, tableBody(block) ?? "", ...footnotes].filter(Boolean).join("\n");
  }
  if (["image", "chart", "header", "footer", "page_number", "page_footnote"].includes(String(kind))) return "";
  const content = strings(block.content ?? block.text).join("");
  const rawLevel = block.level ?? block.text_level;
  if (kind === "paragraph_title" || kind === "doc_title" || kind === "title") {
    const level = typeof rawLevel === "number" && Number.isInteger(rawLevel) && rawLevel >= 1 && rawLevel <= 6 ? rawLevel : kind === "doc_title" ? 1 : 2;
    return content.trim() ? `${"#".repeat(level)} ${content.trim()}` : "";
  }
  if (content.trim()) return content.trim();
  const children = block.blocks ?? block.children;
  if (Array.isArray(children)) return children.map(structuredBlock).filter(Boolean).join("\n");
  return "";
}

export function readMineruReportArchive(zip: Uint8Array): SourcePart[] {
  const entries = unzipSync(zip, { filter(entry) {
    const wanted = /^(?:markdown\.md|structured_content\.json)$/u.test(entry.name);
    if (wanted && entry.originalSize > 8 * 1024 * 1024) throw new Error("MinerU 解析正文超出读取限制。");
    return wanted;
  } });
  let pages: SourcePart[] = [];
  if (entries["structured_content.json"]) {
    try {
      const content = asRecord(JSON.parse(strFromU8(entries["structured_content.json"])));
      if (Array.isArray(content?.pages)) {
        pages = content.pages.flatMap(raw => {
          const item = asRecord(raw);
          if (!item || !Array.isArray(item.blocks) || typeof item.page_idx !== "number" || !Number.isSafeInteger(item.page_idx) || item.page_idx < 0) return [];
          const text = item.blocks.map(structuredBlock).filter(Boolean).join("\n\n");
          return [{ page: item.page_idx + 1, text }];
        });
      }
    } catch { /* Markdown remains a valid output from compatible MinerU versions. */ }
  }
  const ordered = pages.sort((left, right) => left.page! - right.page!);
  const markdown = entries["markdown.md"] ? strFromU8(entries["markdown.md"]) : "";
  const structuredHasTables = ordered.some(part => looksLikeTable.test(part.text));
  // Some MinerU builds emit table content only in Markdown. Preserve the available table instead of dropping its cells.
  if (ordered.some(part => part.text.trim()) && (structuredHasTables || !looksLikeTable.test(markdown))) return ordered;
  return markdown.trim() ? [{ text: markdown }] : ordered;
}

async function parseWithMineru(bytes: Uint8Array, signal: AbortSignal | undefined, runMineru: RunLocalMineru) {
  return inTempDirectory("ccagent-audit-mineru-", async directory => {
    const input = path.join(directory, "report.pdf");
    const output = path.join(directory, "parsed.zip");
    await writeFile(input, bytes, { mode: 0o600, signal });
    const { command, tier, options } = await prepareLocalMineru(directory, signal);
    await runMineru(command, ["parse", input, "-o", output, "--format", "zip", "--tier", tier, "--pages", "all"], options);
    signal?.throwIfAborted();
    const info = await stat(output);
    if (!info.isFile() || info.size > 160 * 1024 * 1024) throw new Error("无法读取 MinerU 解析包。");
    const result = readMineruReportArchive(await readFile(output, { signal }));
    if (!result.some(page => page.text.trim())) throw new Error("MinerU 没有返回可读取的正文。");
    return result;
  });
}

async function localOcr(bytes: Uint8Array, target: number[], signal?: AbortSignal) {
  const executable = process.env.CCAGENT_TESSERACT?.trim() || "tesseract";
  const language = process.env.CCAGENT_TESSERACT_LANG?.trim() || "chi_sim+eng";
  const options = { windowsHide: true, timeout: 25_000, signal, maxBuffer: 512 * 1024 };
  const { stdout: languages } = await run(executable, ["--list-langs"], options);
  if (!language.split("+").every(lang => languages.split(/\r?\n/u).map(line => line.trim()).includes(lang))) throw new Error("未找到对应的本地 OCR 语言包。");
  const images = await rasterizeEnergyPdfPages(bytes, target, signal);
  return inTempDirectory("ccagent-audit-ocr-", async directory => {
    const text: string[] = [];
    for (const [index, image] of images.entries()) {
      const file = path.join(directory, `${index}.png`);
      await writeFile(file, image, { mode: 0o600, signal });
      const { stdout } = await run(executable, [file, "stdout", "-l", language], { ...options, cwd: directory });
      text.push(stdout);
    }
    return text;
  });
}

async function nativeBilling(pages: Awaited<ReturnType<typeof readEnergyPdfPages>>, bytes: Uint8Array, signal?: AbortSignal) {
  const billingEvidence = await collectOfficeRecentUtilityEvidence(pages, createHash("sha256").update(bytes).digest("hex"), bytes, signal);
  const verifiedBillFields = billingEvidence ? [] : extractVerifiedMonthlyBills(pages);
  return { billingEvidence, verifiedBillFields };
}

async function fallbackPdf(input: AuditReportSource, warnings: string[]) {
  const { filename, bytes, signal } = input;
  const pages = await readEnergyPdfPages(bytes, signal);
  const billing = await nativeBilling(pages, bytes, signal);
  const missing = pages.flatMap(({ text }, index) => text.trim() ? [] : [index + 1]);
  if (missing.length) {
    const target = missing.slice(0, maxLocalOcrPages);
    try {
      const recovered = await localOcr(bytes, target, signal);
      const recognized: number[] = [];
      for (const [index, text] of recovered.entries()) {
        if (!text.trim()) continue;
        const number = target[index]!;
        pages[number - 1] = { text };
        recognized.push(number);
      }
      if (recognized.length) warnings.push(`已用本地 OCR 识别 ${recognized.length} 页。表格行列及数值请与原件核对。`);
    } catch { signal?.throwIfAborted(); }
  }
  if (pages.some(page => page.text.trim())) {
    const unreadable = pages.filter(page => !page.text.trim()).length;
    if (unreadable) warnings.push(`${unreadable} 页仍无可读正文。可使用本地 MinerU 或上传对应章节的 Markdown。`);
    return { parts: pages.map(({ text }, index) => ({ text, page: index + 1 })), ...billing };
  }
  try {
    const text = await extractEnergySource({ name: filename, mimeType: "application/pdf", bytes }, signal);
    if (!/^\s*<!--\s*Page\s+\d+\s*-->/mu.test(text)) warnings.push("本地转换没有保留页码，证据按解析后的行号定位。");
    return { parts: [{ text }], ...billing };
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error("暂未取得 PDF 正文。可配置本地 MinerU 或 OCR，或上传含标题和表格的 Markdown。", { cause: error });
  }
}

export async function parseAuditReport(input: AuditReportSource, runMineru = runLocalMineru): Promise<ParsedAuditReport> {
  const { bytes, filename, signal } = input;
  signal?.throwIfAborted();
  if (!bytes.length || bytes.length > auditFileBytes(filename)) throw new Error("请上传非空报告。" + auditSizeHint + "。");
  const ext = path.extname(filename).toLowerCase();
  const warnings: string[] = [];
  let parser: ParsedAuditReport["parser"];
  let parts: SourcePart[];
  let verifiedBillFields: AuditReportField[] | undefined;
  let billingEvidence: OfficeRecentUtilityEvidence | undefined;
  if (ext === ".md" || ext === ".markdown") {
    parser = "markdown";
    parts = [{ text: decodeEnergyText(bytes) }];
    if (!parts[0]!.text.trim()) throw new Error("Markdown 文件没有可读取的正文。");
  } else if (ext === ".pdf") {
    if (Buffer.from(bytes.subarray(0, 1024)).indexOf("%PDF-") < 0) throw new Error("无法读取该 PDF 文件。");
    try {
      parts = await parseWithMineru(bytes, signal, runMineru);
      parser = "mineru";
      const pages = await readEnergyPdfPages(bytes, signal).catch(() => {
        signal?.throwIfAborted();
        return [];
      });
      ({ verifiedBillFields, billingEvidence } = await nativeBilling(pages, bytes, signal));
      if (!parts.some(part => part.page !== undefined)) warnings.push("MinerU 输出没有稳定页码，证据按解析后的行号定位。");
    } catch (error) {
      signal?.throwIfAborted();
      parser = "pdf-text";
      const reason = error instanceof LocalMineruError ? error.reason : "failed";
      const detail = reason === "missing" ? "未找到本地 MinerU 命令" : reason === "timeout" ? "本地 MinerU 解析超时" : "本地 MinerU 转换文件失败，请检查本地模型和 PDF";
      warnings.push(`${detail}，已改用本地 PDF 文本解析。复杂表格的行列结构可能需要复核。`);
      ({ parts, verifiedBillFields, billingEvidence } = await fallbackPdf(input, warnings));
    }
  } else throw new Error("请上传 PDF 或 Markdown 审计报告。");

  signal?.throwIfAborted();
  const sections = relevantSections(parts);
  const archive = input.includeArchive ? { sections: archiveSections(parts), warnings: [...warnings] } : undefined;
  if (!sections.length && !verifiedBillFields?.length && !billingEvidence) warnings.push("未定位到调研报告所需的字段或相关章节。请检查文件是否含可读正文和表格。");
  return { parser, sections, warnings, ...(verifiedBillFields?.length && { verifiedBillFields }),
    ...(billingEvidence && { billingEvidence }), ...(archive && { archive }) };
}
