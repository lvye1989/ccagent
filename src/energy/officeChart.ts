import { utils, write } from "xlsx";
import { strToU8 } from "fflate";
import type { EnergyGraphic } from "./types.js";

export const CHART_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart";
export const DRAW_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
export const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const PACKAGE_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";

export const officeText = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, "");

export function xmlText(value: string): string {
  return officeText(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function number(value: string): number | null {
  const cleaned = value.normalize("NFKC").trim().replaceAll(",", "").replace(/%$/, "");
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function createOfficeChart(exhibit: EnergyGraphic, index: number) {
  const { columns, rows } = exhibit;
  const numeric = columns.slice(1).flatMap((label, column) => {
    const values = rows.map((row) => number(row[column + 1] ?? ""));
    return values.some((value) => value !== null) ? [{ label, values, column: column + 1 }] : [];
  });
  if (!rows.length || !numeric.length) return null;
  const sheetName = "Data", lastRow = rows.length + 1;
  const sheet = utils.aoa_to_sheet([columns, ...rows.map((row) => row.map((item, column) => column ? number(item) ?? item : item))]);
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, sheetName);
  const workbook = new Uint8Array(write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
  const points = (items: readonly (string | number | null)[]) => items.map((item, order) => item === null ? "" : `<c:pt idx="${order}"><c:v>${xmlText(String(item))}</c:v></c:pt>`).join("");
  const categories = rows.map((row) => row[0] ?? "");
  const cache = `<c:strRef><c:f>${sheetName}!$A$2:$A$${lastRow}</c:f><c:strCache><c:ptCount val="${rows.length}"/>${points(categories)}</c:strCache></c:strRef>`;
  const series = numeric.map(({ label, values, column }, order) => {
    const letter = utils.encode_col(column);
    return `<c:ser><c:idx val="${order}"/><c:order val="${order}"/><c:tx><c:strRef><c:f>${sheetName}!$${letter}$1</c:f><c:strCache><c:ptCount val="1"/>${points([label])}</c:strCache></c:strRef></c:tx><c:invertIfNegative val="0"/><c:cat>${cache}</c:cat><c:val><c:numRef><c:f>${sheetName}!$${letter}$2:$${letter}$${lastRow}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${rows.length}"/>${points(values)}</c:numCache></c:numRef></c:val></c:ser>`;
  }).join("");
  const chart = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="${CHART_NS}" xmlns:a="${DRAW_NS}" xmlns:r="${REL_NS}"><c:lang val="zh-CN"/><c:roundedCorners val="0"/><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}<c:gapWidth val="65"/><c:overlap val="0"/><c:axId val="402911"/><c:axId val="402912"/></c:barChart><c:catAx><c:axId val="402911"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="402912"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/></c:catAx><c:valAx><c:axId val="402912"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="402911"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/><c:layout/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
  return {
    chart: strToU8(chart), workbook,
    relationships: strToU8(`<Relationships xmlns="${PACKAGE_REL_NS}"><Relationship Id="rId1" Type="${REL_NS}/package" Target="../embeddings/energy-chart-${index}.xlsx"/></Relationships>`),
  };
}
