import { isOfficeCalculatedField } from "./office-formulas.js";
import type { EnergyParagraph, EnergyParagraphEdit, EnergyParagraphPart } from "./types.js";

const fieldMarker = /\{\{field:([\w.-]+)\}\}/gu;
const fieldMarkerStart = /\{\{\s*field\s*:/iu;

function fieldsIn(parts: readonly EnergyParagraphPart[]): string[] {
  return parts.flatMap(part => typeof part === "string" ? [] : [part.field]);
}

function editableParts(paragraph: EnergyParagraph, edit?: EnergyParagraphEdit): readonly EnergyParagraphPart[] {
  const originalFields = fieldsIn(paragraph.parts);
  if (paragraph.fixedText || edit === undefined) return paragraph.parts;
  if (typeof edit === "string") {
    // A legacy plain edit cannot locate values it may have already frozen as text.
    return originalFields.some(isOfficeCalculatedField) ? paragraph.parts : [edit];
  }

  const editedFields = fieldsIn(edit);
  let cursor = 0;
  for (const field of originalFields) {
    if (field === editedFields[cursor]) cursor++;
    else if (isOfficeCalculatedField(field)) return paragraph.parts;
  }
  return cursor === editedFields.length ? edit : paragraph.parts;
}

export function officeChatParagraphText(paragraph: EnergyParagraph, edit?: EnergyParagraphEdit): string {
  return editableParts(paragraph, edit).map(part => typeof part === "string" ? part : `{{field:${part.field}}}`).join("");
}

export function validateOfficeChatEdit(paragraph: EnergyParagraph, existingEdit: EnergyParagraphEdit | undefined, text: string): EnergyParagraphEdit {
  if (paragraph.fixedText) throw new Error("自动表格仅支持修改输入字段。");
  const value = text.trim();
  if (!value || value.includes("\0")) throw new Error(`段落 ${paragraph.id} 的正文无效。`);
  const fields = fieldsIn(editableParts(paragraph, existingEdit));
  const parts: EnergyParagraphPart[] = [];
  let offset = 0;
  let index = 0;

  function invalid(): never {
    throw new Error(`段落 ${paragraph.id} 的字段引用缺失、重复或顺序改变，请保留原有字段。`);
  }

  for (const marker of value.matchAll(fieldMarker)) {
    const field = fields[index++];
    if (field === undefined || marker[1] !== field) invalid();
    const before = value.slice(offset, marker.index);
    if (fieldMarkerStart.test(before)) invalid();
    if (before) parts.push(before);
    parts.push({ field });
    offset = marker.index + marker[0].length;
  }
  const trailing = value.slice(offset);
  if (index !== fields.length || fieldMarkerStart.test(trailing)) invalid();
  if (!fields.length) return value;
  if (trailing) parts.push(trailing);
  return parts;
}
