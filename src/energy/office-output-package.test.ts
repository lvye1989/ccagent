import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { verifyOfficeOutputPackage } from "./office-output-package.js";

const common = ["[Content_Types].xml", "_rels/.rels"];
const word = ["word/document.xml"];
const workbook = ["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/worksheets/sheet1.xml"];
const presentation = ["ppt/presentation.xml", "ppt/_rels/presentation.xml.rels", "ppt/slides/slide1.xml"];
const xml = strToU8("<text>" + "Fixture content".repeat(100) + "</text>");
const failed = { code: "ENERGY_TOOL_OUTPUT", status: 500 };

function fixture(parts: readonly string[]) {
  return zipSync(Object.fromEntries([...common, ...parts].map(name => [name, xml])));
}

test("generated Office files require a nonempty main part and the expected workbook or presentation content", () => {
  const docx = fixture(word);
  const xlsx = fixture(workbook);
  const pptx = fixture(presentation);
  const buffered = Buffer.concat([Buffer.from("prefix"), xlsx]).subarray(6);
  assert.equal(verifyOfficeOutputPackage(docx, "docx"), docx);
  assert.equal(verifyOfficeOutputPackage(buffered, "xlsx"), buffered);
  assert.equal(verifyOfficeOutputPackage(pptx, "pptx"), pptx);
  assert.throws(() => verifyOfficeOutputPackage(docx, "xlsx"), failed);
  assert.throws(() => verifyOfficeOutputPackage(fixture(workbook.slice(0, -1)), "xlsx"), failed);
  assert.throws(() => verifyOfficeOutputPackage(fixture(presentation.slice(0, -1)), "pptx"), failed);
  const emptyPart = zipSync({ "[Content_Types].xml": xml, "_rels/.rels": xml, "word/document.xml": new Uint8Array() });
  assert.throws(() => verifyOfficeOutputPackage(emptyPart, "docx"), failed);
});

test("binary validation identifies invalid headers and member bounds from ZIP metadata", () => {
  const good = fixture(word);
  assert.throws(() => verifyOfficeOutputPackage(strToU8("not an archive"), "docx"), failed);
  assert.throws(() => verifyOfficeOutputPackage(good.subarray(0, good.length - 1), "docx"), failed);
  const badLocal = good.slice();
  badLocal[0] = 0;
  assert.throws(() => verifyOfficeOutputPackage(badLocal, "docx"), failed);
  const badExtent = good.slice();
  const archive = new DataView(badExtent.buffer);
  const directory = archive.getUint32(badExtent.length - 6, true);
  archive.setUint32(directory + 20, badExtent.length, true);
  assert.throws(() => verifyOfficeOutputPackage(badExtent, "docx"), failed);

  const payload = good.slice();
  const local = new DataView(payload.buffer);
  const payloadStart = 30 + local.getUint16(26, true) + local.getUint16(28, true);
  payload[payloadStart] = 0xff;
  assert.throws(() => unzipSync(payload));
  assert.equal(verifyOfficeOutputPackage(payload, "docx"), payload);
});
