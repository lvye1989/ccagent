import { EnergyError } from "./energy-error.js";

const directoryEndSignature = 0x06054b50;
const directoryEntrySignature = 0x02014b50;
const localEntrySignature = 0x04034b50;
const directoryEndLength = 22;
const directoryEntryLength = 46;
const localEntryLength = 30;
const maxZipCommentLength = 0xffff;

const commonParts = ["[Content_Types].xml", "_rels/.rels"];
const formats = {
  docx: { required: ["word/document.xml"] },
  xlsx: { required: ["xl/workbook.xml", "xl/_rels/workbook.xml.rels"], content: /^xl\/worksheets\/sheet\d+\.xml$/u },
  pptx: { required: ["ppt/presentation.xml", "ppt/_rels/presentation.xml.rels"], content: /^ppt\/slides\/slide\d+\.xml$/u },
};
type OfficeOutputFormat = keyof typeof formats;

function zipStructure(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid ZIP structure");
}

function directoryEnd(view: DataView) {
  const earliest = Math.max(0, view.byteLength - directoryEndLength - maxZipCommentLength);
  for (let offset = view.byteLength - directoryEndLength; offset >= earliest; offset--) {
    if (view.getUint32(offset, true) === directoryEndSignature &&
      offset + directoryEndLength + view.getUint16(offset + 20, true) === view.byteLength) return offset;
  }
  throw new Error("Missing ZIP directory");
}

function officeParts(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = directoryEnd(view);
  const entries = view.getUint16(end + 10, true);
  const start = view.getUint32(end + 16, true);
  const size = view.getUint32(end + 12, true);
  zipStructure(view.getUint32(end + 4, true) === 0 && entries === view.getUint16(end + 8, true) &&
    entries > 0 && entries * directoryEntryLength <= size && start + size === end);

  const parts = new Map<string, number>();
  const ranges: { start: number; end: number }[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let offset = start;
  for (let index = 0; index < entries; index++) {
    zipStructure(offset + directoryEntryLength <= end && view.getUint32(offset, true) === directoryEntrySignature);
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const originalSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const nameStart = offset + directoryEntryLength;
    const nameEnd = nameStart + nameLength;
    const next = nameEnd + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    zipStructure(nameLength > 0 && next <= end && view.getUint16(offset + 34, true) === 0 &&
      (flags & 1) === 0 && (method === 0 || method === 8) && (method !== 0 || compressedSize === originalSize) &&
      local + localEntryLength <= start && view.getUint32(local, true) === localEntrySignature &&
      view.getUint16(local + 6, true) === flags && view.getUint16(local + 8, true) === method &&
      view.getUint16(local + 26, true) === nameLength);
    const localNameStart = local + localEntryLength;
    const localNameEnd = localNameStart + nameLength;
    const payloadEnd = localNameEnd + view.getUint16(local + 28, true) + compressedSize;
    zipStructure(payloadEnd <= start && bytes.subarray(nameStart, nameEnd).every((value, position) => value === bytes[localNameStart + position]) &&
      (originalSize === 0 || compressedSize > 0));
    if ((flags & 8) === 0) {
      zipStructure(view.getUint32(local + 14, true) === view.getUint32(offset + 16, true) &&
        view.getUint32(local + 18, true) === compressedSize && view.getUint32(local + 22, true) === originalSize);
    }
    const name = decoder.decode(bytes.subarray(nameStart, nameEnd));
    zipStructure(!parts.has(name) && !/^[\/]|[\\\u0000-\u001f]|(?:^|\/)\.\.?(?:\/|$)/u.test(name));
    parts.set(name, originalSize);
    ranges.push({ start: local, end: payloadEnd });
    offset = next;
  }
  const ordered = ranges.sort((a, b) => a.start - b.start);
  zipStructure(offset === end && ordered.every((range, index) => !index || ordered[index - 1]!.end <= range.start));
  return parts;
}

/** Check the structure and required member names of an Office package produced by our writers. */
export function verifyOfficeOutputPackage<T extends Uint8Array>(bytes: T, format: OfficeOutputFormat): T {
  try {
    const parts = officeParts(bytes);
    const profile = formats[format];
    zipStructure([...commonParts, ...profile.required].every(name => (parts.get(name) ?? 0) > 0) &&
      (!("content" in profile) || [...parts].some(([name, size]) => size > 0 && profile.content.test(name))));
  } catch {
    throw new EnergyError(`生成的 ${format.toUpperCase()} 文件结构不完整，请重新出件。`, 500, "ENERGY_TOOL_OUTPUT");
  }
  return bytes;
}
