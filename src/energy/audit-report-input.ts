import { spawn, type SpawnOptions } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { terminateProcessTree } from "../utils/subprocess.js";

const maxPdfBytes = 24 * 1024 * 1024;
const maxMarkdownBytes = 8 * 1024 * 1024;

type RunOptions = Pick<SpawnOptions, "cwd" | "env"> & { signal: AbortSignal; timeout: number };
type RunMinerU = (file: string, args: string[], options: RunOptions) => Promise<unknown>;

async function runMinerU(file: string, args: string[], { signal, timeout, ...options }: RunOptions) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  deadline.throwIfAborted();
  const processGroup = process.platform !== "win32";
  const child = spawn(file, args, { ...options, detached: processGroup, stdio: "ignore", windowsHide: true });
  let terminating: Promise<void> | undefined;
  const cancel = () => { terminating = terminateProcessTree(child, { processGroup }); };
  deadline.addEventListener("abort", cancel, { once: true });
  try {
    const [code] = await once(child, "close", { signal: deadline });
    deadline.throwIfAborted();
    if (code !== 0) throw new Error(`MinerU exited with code ${code}`);
  } finally {
    deadline.removeEventListener("abort", cancel);
    await terminating;
  }
}

/** Use the stateless MinerU 4.x parser with locally prepared Basic models. */
export async function readAuditPdfMarkdown(
  bytes: Uint8Array, signal: AbortSignal, run: RunMinerU = runMinerU,
): Promise<string | undefined> {
  signal.throwIfAborted();
  if (bytes.length > maxPdfBytes || !Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-")) return;
  const configured = process.env.CCAGENT_MINERU?.trim();
  const command = configured && /[\\/]/u.test(configured) ? path.resolve(configured) : configured || "mineru-kit";
  const dir = await mkdtemp(path.join(os.tmpdir(), "ccagent-mineru-"));
  const input = path.join(dir, "report.pdf");
  const output = path.join(dir, "report.md");
  const config = path.join(dir, "config.yaml");
  const env: NodeJS.ProcessEnv = { ...process.env, MINERU_CONFIG: config, MINERU_MODEL_SOURCE: "local", MINERU_TELEMETRY_DISABLED: "1" };
  for (const key of Object.keys(env)) {
    if (/^MINERU_API_(?:URL|KEY)$/iu.test(key)) delete env[key];
  }
  try {
    const modelDir = process.env.CCAGENT_MINERU_MODELS?.trim();
    await writeFile(config, JSON.stringify({ model: { source: "local", ...(modelDir ? { base_dir: path.resolve(modelDir) } : {}) } }));
    await writeFile(input, bytes, { signal });
    await run(command, ["parse", input, "-o", output, "--tier", "basic", "--pages", "all"], {
      cwd: dir, env, signal, timeout: 180_000,
    });
    signal.throwIfAborted();
    const info = await stat(output);
    if (!info.isFile() || info.size > maxMarkdownBytes) return;
    return (await readFile(output, { encoding: "utf8", signal })).trim() || undefined;
  } catch {
    signal.throwIfAborted();
    return;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const kindPatterns = [
  ["electrical", /供配电|供电系统|配电系统|变压器|电气系统|电能质量|电力计量|电力系统|^(?:供电|配电)$|power(?:supply|distribution)/iu],
  ["water", /用水|供水|给排水|节水|雨水|water(?:supply|usage|consumption)/iu],
  ["lighting", /照明|灯具|lighting/iu],
  ["heatingCooling", /暖通|空调|供暖|采暖|供热|通风|冷源|热源|制冷|hvac/iu],
  ["savings", /节能|节电|节热|改造措施|改造潜力|energy(?:saving|conservation)/iu],
  ["equipment", /设备|主要系统|设施系统|equipment/iu],
  ["consumption", /能源(?:消[耗费]|利用|使用|账单|费用|计量)|能耗|用电|用能|电费|水费|energy(?:consumption|usage)/iu],
  ["overview", /概[况述览]|基本情况|审计范围|建筑情况|overview|background/iu],
] as const;

export type AuditReportSectionKind = typeof kindPatterns[number][0];
export type AuditReportSection = { heading: string; markdown: string; kind: AuditReportSectionKind };

type Heading = { title: string; level: number; kind?: AuditReportSectionKind; contents?: boolean; caption?: boolean };
const contentsTitles = /^(?:目\s*[录錄]|table\s+of\s+contents|contents)$/iu;
const tocEntry = /(?:\.{2,}|[·•．。…‥⋯—_-]{2,}|\t+|\s{2,})\s*(?:第\s*)?(?:\d+|[ivxlcdm]+)\s*(?:页)?\s*$/iu;
const chapterHeading = /^第\s*[\d一二三四五六七八九十百]+\s*([篇章节])\s*\S/u;
const numberedHeading = /^(\d{1,2}(?:\.\d{1,2})*)(?:[.、:：)）]\s*|\s+|(?=[\p{Script=Han}]))(?=[\p{L}(（])/u;
const chineseListHeading = /^(?:[一二三四五六七八九十]+[、．.]|[（(][一二三四五六七八九十]+[）)])\s*\S/u;
const tableCaption = /^表\s*[a-z]?\d+(?:\s*[.\-－—–]\s*\d+)*\s*(?:[：:]\s*)?\S/iu;
const fenceMarker = /^\s{0,3}(`{3,}|~{3,})/u;
const auditTitle = /能源\s*审计|能耗\s*审计|节能\s*诊断|\benergy\s+audit\b/iu;
const markdownImage = /^\s*!\[.*\]\([^)]*\)\s*$/u;
const plainHeadingEnding = /^(?:供配电|供电|配电|用水|用电|照明|供热|暖通|空调|设备|节能)$|(?:概[况述览]|现状|情况|范围|统计|明细|台账|分析|数据|系统|设备|用量|消耗|消费|费用|账单|电价|计量|潜力|诊断|措施|评估|测算)[)）]?$/u;

function classify(title: string) {
  const normalized = title.replace(/\s+/gu, "");
  return kindPatterns.find(([, pattern]) => pattern.test(normalized))?.[0];
}

function parseHeading(line: string): Heading | undefined {
  const atx = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/u.exec(line);
  const title = (atx?.[2] ?? line).trim().replace(/\s+#+$/u, "");
  if (!title || title.length > 120 || tocEntry.test(title) || /^\[.+\]\(#[^)]+\)$/u.test(title)) return;
  if (contentsTitles.test(title)) return { title, level: 1, contents: true };
  const normalized = title.normalize("NFKC");
  const chapter = chapterHeading.exec(normalized)?.[1];
  const numbered = numberedHeading.exec(normalized)?.[1];
  const kind = classify(normalized);
  if (tableCaption.test(normalized)) return { title, level: 7, kind, caption: true };
  if (chapter && (atx || (title.length <= 50 && !/[。！？；]/u.test(title)))) {
    return { title, level: chapter === "篇" ? 1 : chapter === "章" ? 2 : 3, kind };
  }
  if (numbered && (atx || (title.length <= 50 && !/[。！？；]/u.test(title)))) {
    return { title, level: Math.min(6, numbered.split(".").length + 1), kind };
  }
  if (atx) return { title, level: Math.min(6, atx[1]!.length + 1), kind };
  if (chineseListHeading.test(normalized) && title.length <= 40 && !/[。！？；]/u.test(title)) {
    return { title, level: normalized.startsWith("(") ? 3 : 2, kind };
  }
  if (kind && title.length <= 28 && !/^[|<]|[:：。！？；=]|\d/u.test(title) && plainHeadingEnding.test(normalized)) {
    return { title, level: 2, kind };
  }
  return;
}

/** Select source sections without altering Markdown or HTML table markup. */
export function locateAuditReportSections(markdown: string, { knownAudit = false }: { knownAudit?: boolean } = {}): AuditReportSection[] {
  const lines = markdown.replace(/^\ufeff/u, "").split(/\r\n?|\n/u);
  const selected: AuditReportSection[] = [];
  const ancestors: Heading[] = [];
  let active: { heading: Heading; kind: AuditReportSectionKind; start: number } | undefined;
  let inTable = false;
  let openFence = "";

  function finish(end: number) {
    if (!active) return;
    const body = lines.slice(active.start + 1, end);
    if (body.some(line => line.trim() && !markdownImage.test(line))) {
      selected.push({ heading: active.heading.title, kind: active.kind, markdown: [lines[active.start], ...body].join("\n").trim() });
    }
    active = undefined;
  }

  for (const [index, line] of lines.entries()) {
    const fence = fenceMarker.exec(line)?.[1];
    if (fence && !inTable) {
      if (!openFence) openFence = fence;
      else if (fence[0] === openFence[0] && fence.length >= openFence.length && /^\s{0,3}(?:`+|~+)\s*$/u.test(line)) openFence = "";
      continue;
    }
    if (openFence) continue;
    if (inTable || /<table\b/iu.test(line)) {
      inTable = !/<\/table\s*>/iu.test(line);
      continue;
    }
    if (index < 24 && line.length <= 120 && auditTitle.test(line) && !tocEntry.test(line)) knownAudit = true;
    const heading = parseHeading(line);
    if (!heading) continue;
    if (heading.caption) {
      if (active || !heading.kind || ancestors.some(parent => parent.contents)) continue;
      const start = index + 1 + lines.slice(index + 1, index + 4).findIndex(item => item.trim());
      const firstRow = lines[start] || "";
      let end = start;
      if (start > index && /^\s*<table\b/iu.test(firstRow)) {
        while (end < lines.length && !/<\/table\s*>/iu.test(lines[end]!)) end++;
        end = end < lines.length ? end + 1 : start;
      } else if (start > index && /^\s*\|/u.test(firstRow)) {
        while (end < lines.length && /^\s*\|/u.test(lines[end]!)) end++;
      }
      if (end > start) {
        selected.push({ heading: heading.title, kind: heading.kind, markdown: lines.slice(index, end).join("\n").trim() });
      }
      continue;
    }
    finish(index);
    while (ancestors.length && (ancestors.at(-1)!.level >= heading.level || ancestors.at(-1)!.contents)) ancestors.pop();
    const kind = heading.kind || ancestors.at(-1)?.kind;
    ancestors.push({ ...heading, kind });
    if (kind) active = { heading, kind, start: index };
  }
  finish(lines.length);
  const categories = new Set(selected.map(({ kind }) => kind));
  categories.delete("overview");
  categories.delete("equipment");
  return knownAudit || categories.size >= 3 ? selected : [];
}
