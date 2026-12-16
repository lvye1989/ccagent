import assert from "node:assert/strict";
import { test } from "node:test";
import { readOfficeAuditMissingMeterMonths } from "./office-survey-audit-missing-meter-months.js";
import { billingEvidenceMatches } from "./office-survey-import.js";

function fixture(addressOrder = "word-first") {
  const profile = addressOrder === "word-first"
    ? ["1 Address : Rosebank, Leaf County. Pin: 777333"]
    : [": Rosebank, Leaf County. Pin: 777333", "1 Address"];
  const readings = [
    "June 2021 1,100 2,200", "July 2021 1,200 2,400", "August 2021 1,300 2,600",
    "September 2021 1,400 2,800", "October 2021 1,500 3,000", "November 2021 1,600 3,200",
    "December 2021 Door lock 3,300", "January 2022 2,000 4,000", "February 2022 2,100 4,200",
    "March 2022 2,200 4,400", "April 2022 2,300 4,600", "May 2022 2,400 4,800",
  ];
  return [
    ["1", "Page", "RRC COLLEGE, ROSEBANK", "LEAF COUNTY 777 333, WESTSHORE", "GREEN AUDIT REPORT 2021 – ‘22"],
    ["At a Glance", "I. 1: General Particulars", "Name of Educational Institution : R R C College, Rosebank",
      ...profile, "Local Body: River Panchayath"],
    ["2.2 Energy Audit", "RRC College in Rosebank, Leaf County is currently paying an average",
      "cost of Rs. 2.17 on every unit (kWh) of electricity it uses. A college records the bills."],
    ["The campus bills are used for the energy audit (see Table 2.2.1.3).",
      "Month Electricity use in kWh Energy Charges Paid Rs.", ...readings, "Total for 2021-‘22 19,100 41,500",
      "Average monthly 1591 3,458", "Average per unit (kWh) cost = Rs. 2.17",
      "Table 2.2.1.3: Monthly Electricity Consumption and Cost"],
    ["Green Audit – Energy Audit", "Compliance Statement for AY 2021-22",
      "RRC College, Rosebank, Leaf County, 777 333, Westshore"],
    ["Energy Audit Certificate", "RRC College, Rosebank, Leaf County, Westshore for 2021-22",
      "Energy Audit for the period of academic year 2021- 22 has been conducted at",
      "RRC College, Rosebank, Leaf County 777 999, Westshore, in accordance with the standards"],
  ].map(lines => ({ text: lines.join("\n") }));
}

for (const addressOrder of ["word-first", "column-first"]) {
  test("reads only individually dated kWh before the meter gap, with address scoped by " + addressOrder, () => {
    const pages = fixture(addressOrder);
    const result = readOfficeAuditMissingMeterMonths(pages, "original")!;
    assert.equal(result.identity.value, "RRC College, Rosebank");
    assert.equal(result.siteFacts[0]?.value, "Rosebank, Leaf County, Westshore");
    assert.equal(result.siteFacts[0]?.evidence?.reviewRequired, true);
    assert.match(result.siteFacts[0]?.evidence?.quote ?? "", /777333/u);
    assert.match(result.siteFacts[0]?.evidence?.quote ?? "", /777 999/u);
    assert.equal(result.monthly.length, 1);
    const block = result.monthly[0]!;
    assert.equal(block.year, 2021);
    assert.ok(!block.printedSubtotals);
    assert.deepEqual(block.conflicts, []);
    assert.deepEqual(block.facts.map(fact => [fact.field, fact.value]),
      [["electricityMonth6", "1100"], ["electricityMonth7", "1200"], ["electricityMonth8", "1300"],
        ["electricityMonth9", "1400"], ["electricityMonth10", "1500"], ["electricityMonth11", "1600"]]);
    for (const [index, fact] of block.facts.entries()) {
      const e = fact.evidence;
      const context = e?.sourceClassification;
      assert.equal(e?.reviewRequired, true);
      assert.equal(context?.scope, result.identity.value);
      assert.equal(context?.periodStart, "2021-" + String(index + 6).padStart(2, "0"));
      assert.equal(context?.periodEnd, context?.periodStart);
      assert.equal(context?.sourcePage?.page, 4);
      assert.ok(context?.supportingPages?.some(span => span.page === 3));
    }
    const [known, paid, missing, gapCharge, january] = result.references;
    assert.equal(known?.period.kind, "partial-billing-range");
    if (known?.period.kind === "partial-billing-range") {
      assert.equal(known.period.observedMonths.length, 11);
      assert.ok(!known.period.observedMonths.includes("2021-12"));
    }
    assert.equal(paid?.unit, "INR");
    assert.equal(missing?.value, "Door lock");
    assert.equal(gapCharge?.value, "3300");
    assert.equal(gapCharge?.unit, "INR");
    assert.equal(january?.value, "2000");
    assert.match(january?.label ?? "", /可能含前期/u);
    assert.ok(january?.citations.some(clip => /Door lock/u.test(clip.quote)));
    assert.equal(result.references.find(ref => ref.value === "2.17")?.unit, "INR/kWh");
    for (const ref of result.references) for (const citation of ref.citations) {
      assert.equal(citation.quote, pages[citation.page - 1]!.text.split("\n").slice(citation.startLine - 1, citation.endLine).join("\n"));
    }
  });
}

test("wrong basis, missing header roles, duplicated dates, and unnamed source never reach the campus ledger", () => {
  const foreign = fixture();
  foreign[2]!.text = foreign[2]!.text.replace("RRC College in", "RRC College Extension in");
  assert.deepEqual(readOfficeAuditMissingMeterMonths(foreign, "original")?.monthly, []);
  const units = fixture();
  units[3]!.text = units[3]!.text.replace("kWh Energy Charges", "kVAh Energy Charges");
  assert.deepEqual(readOfficeAuditMissingMeterMonths(units, "original")?.monthly, []);
  const date = fixture();
  date[3]!.text = date[3]!.text.replace("January 2022", "January 2021");
  assert.deepEqual(readOfficeAuditMissingMeterMonths(date, "original")?.monthly, []);
  const gap = fixture();
  gap[3]!.text = gap[3]!.text.replace("December 2021 Door lock", "December 2021 0");
  assert.deepEqual(readOfficeAuditMissingMeterMonths(gap, "original")?.monthly, []);
  const detached = fixture();
  detached[3]!.text = detached[3]!.text.replace("(see Table 2.2.1.3)", "(see Table 2.2.1.4)");
  assert.deepEqual(readOfficeAuditMissingMeterMonths(detached, "original")?.monthly, []);
  const name = fixture();
  name[1]!.text = name[1]!.text.replace("R R C College", "R M C College");
  assert.equal(readOfficeAuditMissingMeterMonths(name, "original"), undefined);
});

test("energy subtotal disputes are visible while charge disagreements do not change physical kWh", () => {
  const energy = fixture();
  energy[3]!.text = energy[3]!.text.replace("19,100 41,500", "19,101 41,500");
  const different = readOfficeAuditMissingMeterMonths(energy, "original")!;
  assert.deepEqual(different.monthly, []);
  const disputed = different.references.find(ref => ref.value === "19101");
  assert.equal(disputed?.reviewStatus, "competing-reported-values");
  assert.equal(disputed?.companionClaims?.[0]?.value, "19100");
  const money = fixture();
  money[3]!.text = money[3]!.text.replace("19,100 41,500", "19,100 41,550");
  const divided = readOfficeAuditMissingMeterMonths(money, "original")!;
  assert.equal(divided.monthly[0]?.facts.length, 6);
  const differentCharge = divided.references.find(ref => ref.value === "41550");
  assert.equal(differentCharge?.reviewStatus, "competing-reported-values");
  assert.equal(differentCharge?.companionClaims?.[0]?.value, "41500");
});

test("a confirmed campus month cannot carry to a different project, year or field", () => {
  const input = readOfficeAuditMissingMeterMonths(fixture(), "original")!.monthly[0]!.facts[0]!;
  const evidence = { ...input.evidence!, auditedUtilityScope: true as const, auditedLedgerBaselineYear: 2021 };
  assert.equal(billingEvidenceMatches(input.field, evidence, "R R C College Rosebank", "2021"), true);
  assert.equal(billingEvidenceMatches(input.field, evidence, "RRC College, Other Campus", "2021"), false);
  assert.equal(billingEvidenceMatches(input.field, evidence, "RRC College, Rosebank", undefined), false);
  assert.equal(billingEvidenceMatches(input.field, evidence, "RRC College, Rosebank", "2022"), false);
  assert.equal(billingEvidenceMatches("electricityMonth12", evidence, "RRC College, Rosebank", "2021"), false);
  assert.equal(billingEvidenceMatches("electricityKwh", evidence, "RRC College, Rosebank", "2021"), false);
});
