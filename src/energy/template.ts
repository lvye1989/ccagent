import { officeFields, officeField } from "./office-fields.js";
import { paragraphFields, paragraphFormulas } from "./office-mapping.js";
import { officeSource } from "./office-source.js";
import type { EnergyParagraph, EnergyTemplate } from "./types.js";

export { calculateOfficeFields } from "./office-formulas.js";

function clean(text: string) {
  return text.replace(/\s*\[公式引用:\s*[^\]]+\]/gu, "").trimEnd();
}

function styleOf(id: string, style: string, text: string): EnergyParagraph["style"] {
  if (["p3", "p4", "p5", "p12", "p13"].includes(id)) return "title";
  if (style === "1" || style === "2" || style === "3") return `h${style}`;
  if (/^[表图][\dA-Z]+[-－][\d.]+/u.test(text)) return "caption";
  return /^(?:注[：:]|〔)/u.test(text) ? "note" : "p";
}

function yearLabels(id: string, text: string) {
  return /^(?:t2-r[1-3]-c0-p0|t[67]-r0-c[2-4]-p0)$/u.test(id) ? text.replace("20XX", "【20XX】") : text;
}

function endingUnit(text: string) {
  return /^(万kWh|万元|万m³|tCO₂|kgce\/人|kgce\/㎡|元\/kWh|kWp|kWh|kVA|kW|GJ|tce|㎡|m³|Wp|元|栋|台|盏|块|人|年|月|天|项|h|m|W|L|%)/u.exec(text.trimStart())?.[1];
}

function fallbackCaption(token: string, text: string, index: number, context: string, count: number) {
  const meaningful = token.trim() && !/^(\d+(\.\d+)?|N|X|Y|20XX)$/u.test(token.trim());
  if (meaningful) return token.trim().slice(0, 48);
  const clause = text.slice(0, index).split(/[，；。】【、】【：]/u).at(-1)?.replace(/【[^】]*】/gu, "").trim().slice(-24);
  return clause || (count === 1 ? context : `${context} ${count}`);
}

function makeParagraph(id: string, style: string, raw: string, context: string): EnergyParagraph {
  const text = yearLabels(id, clean(raw));
  const paragraph: EnergyParagraph = { kind: "paragraph", id, style: styleOf(id, style, text), parts: [] };
  let cursor = 0, count = 0;
  for (const match of text.matchAll(/【([^】]*)】/gu)) {
    const token = match[1], position = match.index;
    if (position > cursor) paragraph.parts.push(text.slice(cursor, position));
    const suffix = text.slice(position + match[0].length);
    let field = paragraphFields[id]?.[count++];
    if (!field) {
      field = officeField(`${id}-f${count}`, fallbackCaption(token, text, position, context, count), endingUnit(suffix));
    }
    const item = officeFields.get(field);
    if (!item) throw new Error(`未定义办公楼方案字段 ${field} (${id})`);
    if (!item.placeholder && token) item.placeholder = token;
    const inlinePattern = /^(.+?)__(%)$/u.exec(token);
    if (inlinePattern) paragraph.parts.push(inlinePattern[1]);
    paragraph.parts.push({ field });
    if (inlinePattern) paragraph.parts.push(inlinePattern[2]);
    cursor = position + match[0].length;
  }
  if (cursor < text.length) paragraph.parts.push(text.slice(cursor));
  if (paragraphFormulas[id]) paragraph.formulas = paragraphFormulas[id];
  return paragraph;
}

function createOfficeTemplate(): EnergyTemplate {
  const blocks: EnergyTemplate["blocks"] = [];
  let context = "方案信息";
  for (const [id, style, source] of officeSource) {
    if (typeof source === "string") {
      // Word maintains its own page-numbered TOC. Draft instructions are not project data.
      if (id === "p16" || style.startsWith("TOC") || /^〔编写要点〕/u.test(source) || /^p(?:28[6-9]|29[0-7])$/u.test(id)) continue;
      if (style === "1" || style === "2" || style === "3") context = clean(source).replace(/^(?:[\d.]+\s+|附录[A-Z]\s+)/u, "");
      blocks.push(makeParagraph(id, style, source, context));
    } else if (id !== "t19") {
      blocks.push({ kind: "table", id, rows: source.map((row, rowIndex) => row.map((cell, columnIndex) => {
        const heading = source[0]?.[columnIndex]?.join(" ").trim();
        const rowName = row[0]?.join(" ").replace(/【([^】]*)】/gu, "$1").trim();
        const cellContext = rowName && heading ? `${rowName} ${heading}` : rowName || heading || context;
        return cell.map((text, index) => makeParagraph(`${id}-r${rowIndex}-c${columnIndex}-p${index}`, "", text, cellContext));
      })) });
    }
  }
  return { title: "合同能源管理项目技术服务方案", fields: [...officeFields.values()], blocks };
}

export const officeTemplate = createOfficeTemplate();
