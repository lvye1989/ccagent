import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { strFromU8, unzipSync } from "fflate";
import { stringify } from "yaml";
import { decodeEnergyText, extractEnergySource, rasterizeEnergyPdfPages, readEnergyPdfPages } from "../../energy/sourceDocuments.js";
import { terminateProcessTree } from "../../utils/subprocess.js";

export type AuditReportTopic = "overview" | "consumption" | "power" | "water" | "lighting" | "hvac" | "potential";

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
};

type SourcePart = { text: string; page?: number };
type SourceLine = { text: string; number: number; page?: number };
type AuditReportSource = { filename: string; bytes: Uint8Array; signal?: AbortSignal };

const run = promisify(execFile);
const maxUpload = 24 * 1024 * 1024;
const maxLocalOcrPages = 8;
const maxChunk = 4800;
const maxChunkLines = 90;
const maxTopic = 14_000;
const maxSelection = 66_000;
const maxTopicChunks = 12;

const topics: ReadonlyArray<readonly [AuditReportTopic, RegExp]> = [
  ["lighting", /照明|灯具/u],
  ["water", /给排水|供排水|给水|排水|供水|用水|耗水|水耗|水资源|节水|雨水|卫生洁具|自来水/u],
  ["hvac", /暖通|空调|制冷|供热|供暖|采暖|热力|锅炉|换热|生活热水|冷源|热源|气候补偿/u],
  ["power", /供配电|输配电|变配电|配电|供电|变压器|变电|电力系统|电气(?:系统|设备)|电能质量/u],
  ["potential", /节能潜力|节能改造|节能措施|节能建议|节能分析|能效改进|改造(?:方案|措施)|光伏|新能源/u],
  ["consumption", /能源(?:消费|消耗|消?费量|利用|计量|管理|统计|结构)|能耗|能效|污染物排放|碳排放|用能|用电|耗电|节电/u],
  ["overview", /概况|概述|简介|总论|基本情况|建筑信息|建筑面积|主要建筑|建筑围护结构|建筑使用情况|功能分区/u],
];

function topicFor(title: string) {
  return topics.find(([, pattern]) => pattern.test(title))?.[0];
}

const listPrefix = /^(?:第[零〇一二三四五六七八九十百\d]+[章节篇]|[一二三四五六七八九十]+[、.．]|[（(][一二三四五六七八九十\d]+[）)]|\d+(?:[.．]\d+){1,5}(?:[、.．]|(?=\s|\p{Script=Han}))|\d{1,2}(?:[、.．]|\s+(?=\p{Script=Han})))\s*/u;
const tocPageNumber = /(?:[.．·…⋯]{2,}|\t+| {2,})\s*[0-9一二三四五六七八九十]+\s*$/u;
const isContentsTitle = /^(?:[目]\s*[录]|总目录|表格索引|插图索引|图片目录|表目录|图目录|content[s]?)$/iu;
const looksLikeTable = /^(?:\|[^\n]*\||<\/?(?:table|thead|tbody|tfoot|tr|th|td)\b)|\S(?:\t+| {3,})\S/imu;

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
  if (!markdown && !indexed && !commonTitle && !isContentsTitle.test(title)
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

function sectionSelection(parts: readonly SourcePart[]) {
  const candidates: Array<AuditReportSection & { score: number }> = [];
  const indexEntries = new Set<string>();
  let selectedTitle: { topic: AuditReportTopic; heading: string; level: number } | undefined;
  let pending: SourceLine[] = [];
  let pendingSize = 0, clipped = false;
  let readingContents = false;
  let sectionAnchor: number | undefined;

  function flush() {
    const lines = trimLines(pending);
    pending = [];
    pendingSize = 0;
    if (!selectedTitle || !lines.length || lines.every(line => line.number === sectionAnchor)) return;
    const { topic, heading } = selectedTitle;
    const start = lines[0]!;
    const end = lines.at(-1)!;
    const text = lines.map(line => line.text).join("\n");
    const score = Number(looksLikeTable.test(text)) * 4 + Number(sectionAnchor === start.number) * 2;
    candidates.push({ id: `audit-${start.number}`, topic, heading, text, startLine: start.number, endLine: end.number,
      ...(start.page ? { page: start.page } : {}), score });
  }

  const physicalLines = numberedLines(parts);
  for (const line of physicalLines) {
    const normalized = line.text.normalize("NFKC").trim().replace(/^#{1,6}\s*/u, "");
    if (isContentsTitle.test(normalized)) {
      flush();
      selectedTitle = undefined;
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
      if (!heading?.topic) continue;
      readingContents = false;
    }
    if (heading) {
      flush();
      sectionAnchor = line.number;
      if (heading.topic) selectedTitle = { topic: heading.topic, heading: heading.title, level: heading.level };
      else if (selectedTitle && heading.level > selectedTitle.level && !/附录|参考文献|签章|声明|法律|资质/u.test(heading.title)) {
        selectedTitle = { ...selectedTitle, heading: heading.title };
      } else selectedTitle = undefined;
    }
    if (!selectedTitle) continue;
    if (pending.length && (line.page !== pending[0]!.page || pending.length >= maxChunkLines || pendingSize + line.text.length + 1 > maxChunk)) flush();
    if (line.text.length > maxChunk) clipped = true;
    const text = line.text.slice(0, maxChunk);
    pending.push({ ...line, text });
    pendingSize += text.length + 1;
  }
  flush();

  const selected: AuditReportSection[] = [];
  const perTopic = new Map<AuditReportTopic, { length: number; count: number }>();
  let total = 0;
  candidates.sort((left, right) => right.score - left.score || left.startLine - right.startLine);
  const bestByTopic = new Map<AuditReportTopic, (typeof candidates)[number]>();
  for (const candidate of candidates) if (!bestByTopic.has(candidate.topic)) bestByTopic.set(candidate.topic, candidate);
  const ranked = [...bestByTopic.values(), ...candidates.filter(candidate => bestByTopic.get(candidate.topic) !== candidate)];
  for (const { score: _score, ...candidate } of ranked) {
    const limit = perTopic.get(candidate.topic) ?? { length: 0, count: 0 };
    if (limit.count >= maxTopicChunks || limit.length + candidate.text.length > maxTopic || total + candidate.text.length > maxSelection) {
      clipped = true;
      continue;
    }
    limit.length += candidate.text.length;
    limit.count++;
    perTopic.set(candidate.topic, limit);
    total += candidate.text.length;
    selected.push(candidate);
  }
  return { sections: selected.sort((left, right) => left.startLine - right.startLine), clipped };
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

async function parseWithMineru(bytes: Uint8Array, signal?: AbortSignal) {
  const converter = process.env.CCAGENT_MINERU?.trim() || "mineru-kit";
  return inTempDirectory("ccagent-audit-mineru-", async directory => {
    const input = path.join(directory, "report.pdf");
    const output = path.join(directory, "parsed.zip");
    await writeFile(input, bytes, { mode: 0o600, signal });
    const config = path.join(directory, "config.yaml");
    const modelHome = process.env.MINERU_HOME?.trim() || path.join(os.homedir(), ".mineru");
    const modelDir = path.resolve(process.env.CCAGENT_MINERU_MODELS?.trim() || path.join(modelHome, "models"));
    // Use a per-process configuration so remote VLM or document-level LLM services are never inherited from MinerU's user config.
    await writeFile(config, stringify({
      model: { source: "local", base_dir: modelDir },
      llm_aided: { features: { title_leveling: false, cross_page_table_cell_merge: false } },
    }), { mode: 0o600, signal });
    const env: NodeJS.ProcessEnv = {
      ...process.env, MINERU_CONFIG: config, MINERU_MODEL_SOURCE: "local", MINERU_TELEMETRY_DISABLED: "1", HF_HUB_OFFLINE: "1",
    };
    for (const key of Object.keys(env)) {
      if (/^MINERU_(?:API_(?:URL|KEY)|(?:MODEL_)?(?:VLM|VL)_(?:SERVER_URL|BASE_URL|API_KEY|MODEL(?:_NAME)?)|LLM_API_KEY)$/iu.test(key)) delete env[key];
    }
    const deadline = AbortSignal.timeout(180_000);
    const cancellation = signal ? AbortSignal.any([signal, deadline]) : deadline;
    cancellation.throwIfAborted();
    const processGroup = process.platform !== "win32";
    const child = spawn(converter, ["parse", input, "-o", output, "--format", "zip", "--tier", "standard"], {
      cwd: directory, windowsHide: true, detached: processGroup, stdio: "ignore", env,
    });
    let termination: Promise<void> | undefined;
    const cancel = () => { termination ??= terminateProcessTree(child, { processGroup }); };
    cancellation.addEventListener("abort", cancel, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", code => code === 0 ? resolve() : reject(new Error("本地 MinerU 转换失败。")));
        if (cancellation.aborted) cancel();
      });
      cancellation.throwIfAborted();
    } finally {
      cancellation.removeEventListener("abort", cancel);
      await termination;
    }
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

async function fallbackPdf(input: AuditReportSource, warnings: string[]) {
  const { filename, bytes, signal } = input;
  const pages = await readEnergyPdfPages(bytes, signal);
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
    return pages.map(({ text }, index) => ({ text, page: index + 1 }));
  }
  try {
    const text = await extractEnergySource({ name: filename, mimeType: "application/pdf", bytes }, signal);
    if (!/^\s*<!--\s*Page\s+\d+\s*-->/mu.test(text)) warnings.push("本地转换没有保留页码，证据按解析后的行号定位。");
    return [{ text }];
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error("暂未取得 PDF 正文。可配置本地 MinerU 或 OCR，或上传含标题和表格的 Markdown。", { cause: error });
  }
}

export async function parseAuditReport(input: AuditReportSource): Promise<ParsedAuditReport> {
  const { bytes, filename, signal } = input;
  signal?.throwIfAborted();
  if (!bytes.length || bytes.length > maxUpload) throw new Error("报告文件为空或超过 24 MB。");
  const ext = path.extname(filename).toLowerCase();
  const warnings: string[] = [];
  let parser: ParsedAuditReport["parser"];
  let parts: SourcePart[];
  if (ext === ".md" || ext === ".markdown") {
    parser = "markdown";
    parts = [{ text: decodeEnergyText(bytes) }];
    if (!parts[0]!.text.trim()) throw new Error("Markdown 文件没有可读取的正文。");
  } else if (ext === ".pdf") {
    if (Buffer.from(bytes.subarray(0, 1024)).indexOf("%PDF-") < 0) throw new Error("无法读取该 PDF 文件。");
    try {
      parts = await parseWithMineru(bytes, signal);
      parser = "mineru";
      if (!parts.some(part => part.page !== undefined)) warnings.push("MinerU 输出没有稳定页码，证据按解析后的行号定位。");
    } catch {
      signal?.throwIfAborted();
      parser = "pdf-text";
      warnings.push("本地 MinerU 不可用，已改用本地 PDF 文本解析。复杂表格的行列结构可能需要复核。");
      parts = await fallbackPdf(input, warnings);
    }
  } else throw new Error("请上传 PDF 或 Markdown 审计报告。");

  signal?.throwIfAborted();
  const { sections, clipped } = sectionSelection(parts);
  if (!sections.length) warnings.push("未定位到相关报告章节。请检查目录、章节标题或上传包含相关章节的 Markdown。");
  if (clipped) warnings.push("部分相关章节超过本次摘录限额。可将剩余章节另行上传处理。");
  return { parser, sections, warnings };
}
