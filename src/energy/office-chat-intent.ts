import { routeOfficeToolRequest } from "./office-tool-routing.js";
export { routeOfficeToolRequest, officeToolPreparationQuestion, applyOfficeToolParameters, type OfficeToolRoute, type OfficeToolId } from "./office-tool-routing.js";
import { energyHeadingText, energyOutlineEntries } from "../../web/energy-outline.js";
import type { EnergyParagraph, EnergyState, EnergyTemplate, OfficeChatMode } from "./types.js";

export const RAINWATER_TOOL_REQUEST = "请采用雨水回用测算工具";
export const WATER_SAVING_TOOL_REQUEST = "请使用节水改造投资比选工具";
export const LIGHTING_OPTIMIZATION_TOOL_REQUEST = "请使用照明系统优化工具";
export const MONITORING_PLATFORM_TOOL_REQUEST = "请使用能源监测平台系统工具";
export const SOLAR_PV_TOOL_REQUEST = "请使用分布式光伏测算工具";
export const TRANSFORMER_EFFICIENCY_TOOL_REQUEST = "请使用变压器能效提升测算工具";

export function isTransformerEfficiencyToolRequest(request: unknown): request is string {
  const route = routeOfficeToolRequest(request);
  return route.kind === "open" && route.tool === "transformer-efficiency";
}

export function isSolarPvToolRequest(request: unknown): request is string {
  const route = routeOfficeToolRequest(request);
  return route.kind === "open" && route.tool === "solar-pv";
}

export function isMonitoringPlatformToolRequest(request: unknown): request is string {
  const route = routeOfficeToolRequest(request);
  return route.kind === "open" && route.tool === "monitoring-platform";
}

export function isLightingOptimizationToolRequest(request: unknown): request is string {
  const route = routeOfficeToolRequest(request);
  return route.kind === "open" && route.tool === "lighting-optimization";
}

export function isWaterSavingToolRequest(request: unknown): boolean {
  const route = routeOfficeToolRequest(request);
  return route.kind === "open" && route.tool === "water-saving";
}

export function isRainwaterToolRequest(request: unknown): request is string {
  const route = routeOfficeToolRequest(request);
  return route.kind === "open" && route.tool === "rainwater";
}

export function officeChatMode(request: string): OfficeChatMode {
  if (routeOfficeToolRequest(request).kind === "query") return "query";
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
