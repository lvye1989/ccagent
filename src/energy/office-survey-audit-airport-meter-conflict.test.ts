import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { verifyAirportChartLabels } from "./office-survey-audit-airport-chart.js";
import { readOfficeAuditAirportMeterConflict, verifyOfficeAuditAirportMeterConflict } from "./office-survey-audit-airport-meter-conflict.js";
import type { EnergyPdfPage } from "./sourceDocuments.js";

const site = "Meadow Willow Regional Airport";
const title = "ASHRAE Level II Energy Audit Report";
const runningHead = [site, title, "April 2021", "7"];
const meterCaption = "Figure 4: Electricity Usage and Cost by Utility Meter";
const combinedCaption = "Figure 5 – Total Electricity Usage from Jan to Dec 2020";
const headers = ["Electricity Usage Unit Cost Total Cost", "kWh/year $/kWh $/year"];
const meterOne = "117-002-019 Runway Lights 203,291 $0.10 $ 20,401 70.0%";
const meterTwo = "117-002-026 Terminal 87,225 $0.09 $ 8,220 30.0%";
const subtotal = "290,516 $0.10 $ 28,621";
const archiveKey = "synthetic-airport";

function fixture(native = false): EnergyPdfPage[] {
  const columns = native
    ? [meterCaption, combinedCaption, ...headers, meterOne, meterTwo, subtotal, "Location", "Total", "Utility Meter % of Total", "Usage"]
    : ["Utility Meter Location % of Total Usage", ...headers, meterOne, meterTwo, "Total " + subtotal, meterCaption, combinedCaption];
  return [
    ["AUDIT REPORT", "Appendix"],
    ["1", site, "Meadow Willow, Arizona", "", title, "Provided by", "Document issuer", "April 2021"],
    ["Table of Contents"],
    [...runningHead, "Executive Summary",
      "As part of the updated Master Plan for " + site + ", the provider performed a",
      "comprehensive energy audit of selected buildings at the airport to identify improvements."],
    [...runningHead, "Figure 2 – Annual Results Breakdown for Aggregated Measures (All Meters)", "Annual Electricity (kWh/year)",
      "Annual Cost ($/year)", "B0 Baseline Utility Usage 290,516 $28,591 0.0%", "ECM2 Individual Solar PV Installations 186,422 $18,120 35.9%"],
    ["Methodology"], ["Scope"], ["Conditions"],
    [...runningHead, "Project Information", "Project Name & Location", site, "Meadow Willow, AZ 89123", "Airport Contact",
      "Third-Party Energy Provider", "A different city, CA 93211"],
    [...runningHead, "Baseline Utility Summary",
      "Electricity bills from January 2020 to December 2020 were collected and analyzed for all utility meters",
      "in the scope. A summary of all utility meter annual electricity cost is provided below.", ...columns],
  ].map(lines => ({ text: lines.join("\n") }));
}

function testImage() {
  const values = Array.from({ length: 12 }, (_, index) => 20_000 + index * 1000);
  const words = values.map((value, index) => ({ value: value.toLocaleString("en-US"), x: index % 4 * 300 + 60,
    y: Math.floor(index / 4) * 150 + 40, width: 140, height: 25 }));
  return {
    heading: "Combined Electricity Usage Jan-Dec 2020 Electricity Usage (kWh)",
    bars: values.map((value, index) => ({ box: [100 + index * 85, 360 - index * 5, 80, 28] as [number, number, number, number],
      height: value / 100 })),
    low: words, high: words.map(word => ({ ...word })),
  };
}

describe("scoped airport purchase totals and bounded chart verification", () => {
  it("keeps a counted whole-meter total, model cost and proposed PV separate in two native layouts", () => {
    for (const native of [true, false]) {
      const project = readOfficeAuditAirportMeterConflict(fixture(native), archiveKey);
      assert(project);
      assert.equal(project.identity.value, site);
      assert.equal(project.siteFacts[0]?.value, "Meadow Willow, AZ 89123");
      assert.equal(project.siteFacts[0]?.evidence?.reviewRequired, true);
      assert.deepEqual(project.monthly, []);
      const rows = project.references.map(item => [item.flow, item.value]);
      assert.deepEqual(rows, [
        ["audited-utility-meter-total", "290516"], ["audited-utility-bill-total", "28621"],
        ["device-meter-annual-purchase", "203291"], ["device-meter-annual-purchase", "87225"],
        ["modelled-baseline-electricity-cost", "28591"], ["modelled-purchase-after-proposed-pv", "186422"],
      ]);
      assert.equal(project.references[0]?.reviewStatus, "incomplete-records");
      assert.equal(project.figure.printed.quote, combinedCaption);
    }
  });

  it("blocks a mismatched site, a different physical year, wrong native units and non-reconciling duplicate meters", () => {
    for (const page of [3, 8, 9]) {
      const source = fixture();
      source[page]!.text = source[page]!.text.replaceAll(site, "Meadow Willow Municipal Airport");
      assert.equal(readOfficeAuditAirportMeterConflict(source, archiveKey), undefined);
    }
    const badYear = fixture();
    badYear[9]!.text = badYear[9]!.text.replace("to December 2020", "to December 2021");
    assert.equal(readOfficeAuditAirportMeterConflict(badYear, archiveKey), undefined);
    for (const [original, replacement] of [["kWh/year", "kVAh/year"], [subtotal, "290,717 $0.10 $ 28,621"],
      ["117-002-026", "117-002-019"]]) {
      const source = fixture();
      source[9]!.text = source[9]!.text.replace(original!, replacement!);
      const result = readOfficeAuditAirportMeterConflict(source, archiveKey);
      assert(result);
      assert.equal(result.references.some(item => item.flow === "audited-utility-meter-total"), false);
    }
  });

  it("requires two agreeing OCR masks, the exact unit and interval and proportional bar heights", () => {
    const original = testImage();
    assert.equal(verifyAirportChartLabels(original, 2020)?.map(row => Number(row.value)).reduce((sum, value) => sum + value, 0), 306000);
    assert.equal(verifyAirportChartLabels(original, 2021), undefined);
    assert.equal(verifyAirportChartLabels({ ...original, heading: original.heading.replace("kWh", "kVAh") }, 2020), undefined);
    const differentReading = testImage();
    differentReading.high[4]!.value = "24,007";
    assert.equal(verifyAirportChartLabels(differentReading, 2020), undefined);
    const wrongSeries = testImage();
    wrongSeries.low[4]!.value = wrongSeries.high[4]!.value = "29,000";
    assert.equal(verifyAirportChartLabels(wrongSeries, 2020), undefined);
    const missingTile = testImage();
    missingTile.high.pop();
    assert.equal(verifyAirportChartLabels(missingTile, 2020), undefined);
  });

  it("keeps unresolved physical comparison archival when optical recognition or certified bytes are unavailable", async () => {
    const source = fixture();
    const text = readOfficeAuditAirportMeterConflict(source, archiveKey);
    const result = await verifyOfficeAuditAirportMeterConflict(source, archiveKey, new Uint8Array(), undefined, text);
    assert.equal(result, text);
    assert.equal(result?.references.some(row => row.visualChart), false);
    assert.deepEqual(result?.monthly, []);
    const aborted = AbortSignal.abort();
    await assert.rejects(verifyOfficeAuditAirportMeterConflict(source, archiveKey, new Uint8Array(), aborted));
  });
});
