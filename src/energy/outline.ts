import { energyHeadingTitle } from "../../web/energy-outline.js";
import type { EnergyOutline, EnergyTemplate } from "./types.js";

const MAX_ADDED = 160;

export function validateEnergyOutline(value: unknown, template: EnergyTemplate): EnergyOutline {
  const input = value as Partial<EnergyOutline> | null;
  if (!input || !Array.isArray(input.added) || !Array.isArray(input.removed) || input.added.length > MAX_ADDED) throw new Error("标题列表无效。");
  const locations = new Set(template.blocks.map(block => block.id));
  const headings = new Set(template.blocks.flatMap(block => block.kind === "paragraph" && /^h[1-3]$/.test(block.style) ? [block.id] : []));
  const added: EnergyOutline["added"] = [];
  for (const item of input.added) {
    if (!item || typeof item.id !== "string" || !/^heading-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(item.id)
      || locations.has(item.id) || (item.after !== null && !locations.has(item.after))
      || ![1, 2, 3].includes(item.level) || typeof item.title !== "string" || /[\u0000-\u001f]/.test(item.title) || item.title.length > 200) throw new Error("新增标题、级别或位置无效。");
    const title = energyHeadingTitle(item.title);
    if (!title) throw new Error("请填写标题内容。");
    added.push({ id: item.id, after: item.after, level: item.level, title });
    locations.add(item.id);
    headings.add(item.id);
  }
  if (input.removed.length > headings.size || input.removed.some(id => !headings.has(id)) || new Set(input.removed).size !== input.removed.length) throw new Error("待删除的标题不存在。");
  return { added, removed: [...input.removed] };
}

export function getEnergyOutlineAnchorIds(template: EnergyTemplate, outline?: EnergyOutline): Set<string> {
  return new Set([...template.blocks.flatMap(block => block.kind === "paragraph" ? [block.id] : [block.id, ...block.rows.flat(2).map(paragraph => paragraph.id)]), ...(outline?.added.map(item => item.id) ?? [])]);
}
