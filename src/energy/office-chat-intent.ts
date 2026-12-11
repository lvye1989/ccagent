import { energyHeadingText, energyOutlineEntries } from "../../web/energy-outline.js";
import type { EnergyParagraph, EnergyState, EnergyTemplate, OfficeChatMode } from "./types.js";

export const RAINWATER_TOOL_REQUEST = "请采用雨水回用测算工具";
export const WATER_SAVING_TOOL_REQUEST = "请使用节水改造投资比选工具";
export const LIGHTING_OPTIMIZATION_TOOL_REQUEST = "请使用照明系统优化工具";
export const MONITORING_PLATFORM_TOOL_REQUEST = "请使用能源监测平台系统工具";
export const SOLAR_PV_TOOL_REQUEST = "请使用分布式光伏测算工具";
export const TRANSFORMER_EFFICIENCY_TOOL_REQUEST = "请使用变压器能效提升测算工具";

export function isTransformerEfficiencyToolRequest(request: unknown): request is string {
  if (typeof request !== "string") return false;
  const text = request.normalize("NFKC").replace(/[\s“”"'「」]/gu, "").replace(/[。.!！]+$/u, "");
  const command = text.replace(/^(?:请|帮我|帮忙|麻烦|直接|现在|开始)+/u, "");
  const clause = command.split(/[,;:，；：。]/u, 1)[0]!;
  return /^(?:采用|使用|用|调用|启动|(?:重新)?打开|重开|运行|执行|启用|切换到)?变压器(?:能效提升|能效改造|能效|改造|节电)?(?:测算工具|测算|工具|计算器|测算参数卡|参数卡)(?:测算一下|算一下|吧)?$/u.test(clause)
    || /^(?:测算|计算|估算|算一下)(?:(?:本|该|这个|当前)项目的?)?变压器(?:改造|能效提升)?(?:损耗|节电量|减碳量|折标煤量|投资|能效)(?:一下|吧)?$/u.test(clause);
}

export function isSolarPvToolRequest(request: unknown): request is string {
  if (typeof request !== "string") return false;
  const text = request.normalize("NFKC").replace(/[\s“”"'「」]/gu, "").replace(/[。.!！]+$/u, "");
  const command = text.replace(/^(?:请|帮我|帮忙|麻烦|直接|现在|开始)+/u, "");
  const clause = command.split(/[,;:，；：。]/u, 1)[0]!;
  return /^(?:采用|使用|用|调用|启动|(?:重新)?打开|重开|运行|执行|启用|切换到)?(?:分布式)?光伏(?:发电)?(?:测算工具|测算|工具|计算器|测算参数卡|参数卡)(?:测算一下|算一下|吧)?$/u.test(clause)
    || /^(?:测算|计算|估算|算一下)(?:(?:本|该|这个|当前)项目的?)?(?:分布式|屋顶|屋面|地面|建筑墙面|墙面)?光伏(?:发电量|投资|装机容量|自用电量|方案)(?:一下|吧)?$/u.test(clause);
}

export function isMonitoringPlatformToolRequest(request: unknown): request is string {
  if (typeof request !== "string") return false;
  const text = request.normalize("NFKC").replace(/[\s“”"'「」]/gu, "").replace(/[。.!！]+$/u, "");
  const command = text.replace(/^(?:请|帮我|帮忙|麻烦|直接|现在|开始)+/u, "");
  if (/^能源监测平台(?:系统)?(?:工具|测算工具|计算器)$/u.test(command)) return true;
  const clause = command.split(/[,;:，；：。]/u, 1)[0]!;
  if (/^(?:采用|使用|用|调用|启动|(?:重新)?打开|重开|运行|执行|启用|切换到)能源监测平台(?:系统)?(?:工具|测算工具|计算器|参数卡)(?:进行测算|测算一下|测算|算一下|吧)?$/u.test(clause)) return true;
  return /^(?:测算|计算|估算)(?:(?:本|该|这个|当前)项目的?)?能源监测平台(?:系统)?(?:投资|计量配备率|点位缺口|工程量)(?:一下|吧)?$/u.test(clause);
}

export function isLightingOptimizationToolRequest(request: unknown): request is string {
  if (typeof request !== "string") return false;
  const text = request.normalize("NFKC").replace(/[\s“”"'「」]/gu, "").replace(/[。.!！]+$/u, "");
  const command = text.replace(/^(?:请|帮我|帮忙|麻烦|直接|现在|开始)+/u, "");
  if (/^照明(?:系统)?(?:优化|改造)(?:工具|比选工具|测算工具|计算器)$/u.test(command)) return true;
  const clause = command.split(/[,;:，；：。]/u, 1)[0]!;
  if (/^(?:采用|使用|用|调用|启动|打开|重开|运行|执行|启用|切换到)照明(?:系统)?(?:优化|改造)(?:工具|比选工具|测算工具|计算器)(?:进行测算|测算一下|测算|算一下|吧)?$/u.test(clause)) return true;
  return /^(?:测算|计算|估算|比选)(?:(?:本|该|这个|当前)项目的?)?照明(?:系统)?(?:改造|优化)(?:节电量|投资|组合|方案|效果)?(?:一下|吧)?$/u.test(clause);
}

export function isWaterSavingToolRequest(request: unknown): boolean {
  if (typeof request !== "string") return false;
  const text = request.normalize("NFKC").replace(/[\s“”"'「」]/gu, "").replace(/[。.!！]+$/u, "");
  if (/(?:雨水回用|雨水回收)(?:测算|计算|工具)/u.test(text) && !/(?:取消|排除|不考虑|不做)雨水/u.test(text)) return false;
  const firstClause = text.split(/[,;:，；：。]/u, 1)[0]!;
  return /^(?:请|帮我|帮忙|麻烦|直接|现在|开始)*(?:(?:采用|使用|用|调用|启动|打开|运行|执行|启用|进行)(?:一下)?)?(?:节水改造(?:投资比选|投资优化|组合比选|测算)?(?:工具|计算器)|节水改造(?:投资比选|投资优化|组合比选)|节水测算(?:工具|计算器))(?:进行测算|测算一下|测算|算一下|吧)?$/u.test(firstClause);
}

export function isRainwaterToolRequest(request: unknown): request is string {
  if (typeof request !== "string" || isWaterSavingToolRequest(request)) return false;
  const text = request.normalize("NFKC").replace(/[\s“”"'「」]/gu, "").replace(/[。.!！]+$/u, "");
  const command = text.replace(/^(?:请|帮我|帮忙|麻烦|直接|现在|开始)+/u, "");
  const clause = command.split(/[,;:，；：。]/u, 1)[0]!;
  if (/^(?:测算|计算|估算)(?:(?:本|该|这个|当前)?项目的?)?雨水(?:回用|回收)(?:量|率|节水量|方案|投资|设备数量)?(?:一下|吧)?$/u.test(clause)) return true;
  if (/^(?:进行)?雨水(?:回用|回收)(?:测算|计算)(?:一下|吧)?$/u.test(clause)) return true;
  const namedTool = /^(?:(?:采用|使用|用|调用|启动|打开|运行|执行|启用)(?:一下)?)?(?:独立)?(雨水(?:回用|回收)(?:测算|计算|节水)?|节水(?:改造(?:测算)?|测算))(?:工具|计算器)(?:接口)?(?:进行测算|测算一下|测算|进行计算|计算一下|计算|算一下|帮我测算|帮我算一下|吧)?$/u.exec(clause);
  if (!namedTool) return false;
  return !namedTool[1]!.startsWith("节水") || !/(水嘴|水龙头|冲厕|便器|检漏|漏点|四类|全组合)/u.test(command);
}

export function officeChatMode(request: string): OfficeChatMode {
  const text = request.normalize("NFKC").trim();
  const command = text.replace(/^(?:请\s*)?(?:(?:帮我|麻烦)\s*)?/u, "");
  const requestBody = command
    .replace(/^(?:根据|依据|基于|结合|使用)\s*(?:(?:我|我们)?(?:已)?上传的?|本项目的?|现有的?|相关的?|这份|本次)?\s*(?:(?:调研|调查|现场|项目|相关)?资料|调研报告)\s*,?\s*/u, "")
    .replace(/^按(?:照)?(?:当前|内置|现有)?模板\s*,?\s*/u, "");
  const generate = /^(?:(?:自动|重新|直接)\s*)?(?:生成|编制|起草|撰写)\s*/u;
  const wholeReport = /^(?:(?:一份|一篇|整份|完整的?|本项目的?|办公楼合同能源管理|合同能源管理|项目前期|前期|技术服务)\s*)*(?:报告|方案|整稿)(?:初稿|全文)?(?:吧)?(?:[。.!！,]|$)/u;
  if (generate.test(requestBody) && wholeReport.test(requestBody.replace(generate, ""))) return "report";
  const inquiry = /^(?:(?:只|仅)(?:需|做)?(?:读|查|看|说明|解释)|(?:不要|无需|不用|先别)(?:修改|改动|改写|编辑|生成)|问一下|为什么|为何|如何|怎么|是否|哪些|什么是|解释|说明(?:一下|为什么|如何|怎么)|核查一下|检查一下|建议如何)/u;
  if (inquiry.test(command)) return "query";
  return /改(?:为|成|写|动|一下)|修改|调整|更新|补(?:写|充|录|填)|润色|填写|填入|替换|重写|增(?:加|补)|插入|删除|删掉|(?:写|拟)(?:一段|第)|把.+(?:写|填|改|简化|压缩)/u.test(command) || generate.test(requestBody)
    ? "edit" : "query";
}

type OfficeChatScope = {
  title?: string;
  paragraphs: EnergyParagraph[];
  anchors: Set<string>;
};

function paragraphText(paragraph: EnergyParagraph): string {
  return paragraph.parts.filter(part => typeof part === "string").join("");
}

export function officeChatScope(template: EnergyTemplate, state: EnergyState, request: string, selected: string | undefined): OfficeChatScope | null {
  const entries = energyOutlineEntries(template.blocks, state.outline, state.edits).filter(entry => !entry.removed);
  const normalized = request.normalize("NFKC");
  const firstClause = normalized.split(/[,;。]/u, 1)[0]!;
  const text = /(?:只|仅)(?:需)?(?:修改|调整|更新|补写|润色)/u.test(firstClause) && /(?:第\s*[\d一二三四]|\d\s*节|表\s*\d|\bp\d+)/u.test(firstClause)
    ? firstClause : normalized;
  const headingTitles: string[] = [];
  const indexes = new Set<number>();
  const explicitParagraphs = new Set([...text.matchAll(/\b(?:p\d+|t[\w-]+-r\d+-c\d+-p\d+)\b/gu)].map(match => match[0]));
  const sections = [...text.matchAll(/(?:第\s*([\d]+(?:\.\d+){0,2}|[一二三四])\s*(?:章|节)|(?<![\d.])(\d+(?:\.\d+){1,2})\s*节)/gu)]
    .map(match => match[2] ?? ({ 一: "1", 二: "2", 三: "3", 四: "4" } as Record<string, string>)[match[1]!] ?? match[1]!);
  // Explicit references take precedence over the last caret location in the editor.
  if (explicitParagraphs.size) {
    const scope = collect(entries, explicitParagraphs);
    return scope.paragraphs.length === explicitParagraphs.size ? { ...scope, title: "指定段落" } : null;
  }
  const named = sections.length ? [] : entries.filter(({ heading }) => heading && heading.title.length >= 3 && text.includes(heading.title.normalize("NFKC")));
  const namedIds = new Set(named.filter(({ heading }) => !named.some(other => other.heading!.title.startsWith(heading!.title) && other.heading!.title.length > heading!.title.length)).map(({ block }) => block.id));
  if (sections.length || namedIds.size) {
    const resolved = new Set<string>();
    for (const [index, { heading, block }] of entries.entries()) {
      if (!heading || !sections.includes(heading.number) && !namedIds.has(block.id)) continue;
      resolved.add(heading.number);
      headingTitles.push(energyHeadingText(heading));
      indexes.add(index);
      if (/标题/u.test(text) && !/正文|内容|表格/u.test(text)) continue;
      for (let next = index + 1; next < entries.length; next++) {
        const nextHeading = entries[next]!.heading;
        if (nextHeading && nextHeading.level <= heading.level) break;
        indexes.add(next);
      }
    }
    if (sections.some(section => !resolved.has(section))) return null;
    return { ...collect(entries.filter((_, index) => indexes.has(index))), title: headingTitles.join("、") };
  }
  const tables = [...text.matchAll(/表\s*([\dA-Z]+\s*[-－—]\s*\d+)/giu)].map(match => match[1]!.replace(/\s/gu, "").replace(/[－—]/gu, "-").toUpperCase());
  if (tables.length) {
    const scopeEntries: typeof entries = [];
    const found = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      if (entry.block.kind !== "paragraph") continue;
      const caption = /^表\s*([\dA-Z]+-\d+)/iu.exec(paragraphText(entry.block))?.[1]?.toUpperCase();
      if (!caption || !tables.includes(caption)) continue;
      const table = entries[index + 1];
      if (table?.block.kind !== "table") continue;
      found.add(caption);
      scopeEntries.push(entry, table);
    }
    if (tables.some(table => !found.has(table))) return null;
    return { ...collect(scopeEntries), title: [...found].map(id => `表${id}`).join("、") };
  }
  if (/(?:这|该|本)(?:段|一段|个段落|单元格|个单元格)|选中(?:的)?(?:段落|文字)|当前(?:段落|单元格)/u.test(text)) {
    if (!selected) return null;
    const scope = collect(entries, new Set([selected]));
    return scope.paragraphs.length ? { ...scope, title: "选中内容" } : null;
  }
  return collect(entries);
}

function collect(entries: ReturnType<typeof energyOutlineEntries>, ids?: ReadonlySet<string>): OfficeChatScope {
  const paragraphs: EnergyParagraph[] = [];
  const anchors = new Set<string>();
  for (const { block } of entries) {
    const includeBlock = !ids || ids.has(block.id);
    if (includeBlock) anchors.add(block.id);
    const items = block.kind === "paragraph" ? [block] : block.rows.flat(2);
    for (const paragraph of items) if (includeBlock || ids?.has(paragraph.id)) {
      paragraphs.push(paragraph);
      anchors.add(paragraph.id);
    }
  }
  return { paragraphs, anchors };
}
