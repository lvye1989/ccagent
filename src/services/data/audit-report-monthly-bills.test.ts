import { strict as assert } from "node:assert";
import { test } from "node:test";
import { sampleAuditPages } from "../../energy/office-audit-fixture.js";
import { extractVerifiedMonthlyBills } from "./audit-report-monthly-bills.js";

test("verified baseline-year monthly bills retain the actual physical page and verbatim source row", () => {
  const pages = sampleAuditPages();
  const [baseline, ...result] = extractVerifiedMonthlyBills(pages);
  assert.equal(result.length, 24);
  assert.equal(new Set(result.map(field => field.fieldId)).size, 24);
  assert.equal(baseline?.value, "2021");
  assert.equal(baseline?.fieldId, "baselineYear");
  assert.equal(baseline?.evidence?.page, 7);
  assert.equal(baseline?.evidence?.quote, pages[6]!.text.split("\n")[0]);
  assert.match(baseline?.reasons[0] ?? "", /请确认项目基准年/u);
  for (const field of result) {
    const evidence = field.evidence!;
    assert(evidence.page !== undefined);
    const sourceLines = pages[evidence.page - 1]!.text.split("\n");
    assert.equal(evidence.quote, sourceLines[evidence.startLine - 1]);
    assert.equal(evidence.startLine, evidence.endLine);
    assert.match(evidence.quote, /2021 年 \d{1,2} 月/u);
    assert.equal(field.periodYear, 2021);
    assert(field.reviewable);
    assert.deepEqual(field.reasons, []);
    assert.equal(field.value, field.fieldId.startsWith("water") ? "5" : "1000");
  }
});

test("a conflicting audited annual total or a missing source row stops the deterministic path", () => {
  const pages = sampleAuditPages();
  const waterPage = pages[4]!;
  const text = waterPage.text;
  waterPage.text = text.replace("36\t2021 年 12 月\t5\t25\t5.00\n", "");
  assert.deepEqual(extractVerifiedMonthlyBills(pages), []);

  waterPage.text = text.replace("合计\t60\t300\t5.00", "合计\t61\t300\t5.00");
  assert.deepEqual(extractVerifiedMonthlyBills(pages), []);
});

test("does not attach a monthly value when two source lines on the cited page match", () => {
  const pages = sampleAuditPages();
  pages[4]!.text += "\n36\t2021 年 12 月\t5\t25\t5.00";
  const result = extractVerifiedMonthlyBills(pages);
  assert.equal(result.filter(field => field.fieldId !== "baselineYear").length, 23);
  assert(!result.some(field => field.fieldId === "waterMonth12"));
});

test("preserves a misprinted electric bill unit while using the balance table's verified unit", () => {
  const pages = sampleAuditPages();
  pages[2]!.text = pages[2]!.text.replace("发票用电量（kWh）", "发票用电量（m³）");
  const electricity = extractVerifiedMonthlyBills(pages).find(field => field.fieldId === "electricityMonth1");
  assert.equal(electricity?.unit, "kWh");
  assert.equal(electricity?.reportedUnit, "m³");
  assert.match(electricity?.evidence?.section ?? "", /表5-11核验/u);
});
