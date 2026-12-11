import assert from "node:assert/strict";
import { test } from "node:test";
import {
  rainwaterSurveyFirstFlushDefault,
  rainwaterSurveyFirstFlushSourceId,
  rainwaterSurveyRunoffDefault,
  rainwaterSurveyRunoffSourceId,
} from "./rainwater-survey-defaults.js";

test("suggests traceable preliminary runoff midpoints for the three documented roof surfaces", () => {
  const examples = [
    ["硬屋面", "0.85", "0.80～0.90"],
    ["屋顶材料：沥青屋顶", "0.85", "0.80～0.90"],
    ["未铺石子的平屋面", "0.85", "0.80～0.90"],
    ["硬质屋面、钢筋混凝土平屋面、平屋顶（无砾石）", "0.85", "0.80～0.90"],
    ["铺石子的平屋面", "0.65", "0.60～0.70"],
    ["屋面材质：平屋顶（铺有砾石）", "0.65", "0.60～0.70"],
    ["绿化屋面（基质层厚度 ≥ ３００ mm）", "0.35", "0.30～0.40"],
    ["种植屋顶覆土厚度 30 厘米及以上", "0.35", "0.30～0.40"],
    ["屋顶绿化（覆土至少0.3 m）", "0.35", "0.30～0.40"],
  ] as const;
  for (const [roof, value, range] of examples) {
    const suggestion = rainwaterSurveyRunoffDefault(roof);
    assert.equal(suggestion?.value, value, roof);
    assert.equal(suggestion?.requiresVerification, true, roof);
    assert.ok(suggestion?.description.includes(range), roof);
    assert.ok(suggestion?.sources?.[0]?.label.includes(rainwaterSurveyRunoffSourceId), roof);
    assert.match(suggestion?.sources?.[0]?.url ?? "", /^https:\/\/www\.mohurd\.gov\.cn\/.+#page=52$/u);
  }
});

test("leaves runoff for survey when roof composition or green roof depth is ambiguous", () => {
  for (const roof of [
    undefined, "", "平屋面", "钢筋混凝土框架结构", "硬屋面或", "其他", "砾石屋面", "绿化屋面", "绿化屋面覆土小于300 mm",
    "绿化屋面基质层厚度为250 mm", "绿化屋面覆土厚度20～35 cm", "硬屋面和未知屋面", "一半硬屋面，另一半未知",
    "硬屋面／铺石子的平屋面", "绿化屋面(基质层厚度350 mm)及沥青屋面", "硬屋面与平屋面（铺石子）",
  ]) {
    assert.equal(rainwaterSurveyRunoffDefault(roof), undefined, roof);
  }
});

test("preserves supplied runoff coefficients, including numeric and textual zero", () => {
  for (const value of [0, "0", " 0.00 ", 0.9, "0.9"]) {
    assert.equal(rainwaterSurveyRunoffDefault("硬屋面", value), undefined);
  }
  assert.equal(rainwaterSurveyRunoffDefault("硬屋面", "   ")?.value, "0.85");
});

test("derives a provisional first-flush volume from a measured connected area", () => {
  const suggestion = rainwaterSurveyFirstFlushDefault(435);
  assert.equal(suggestion?.value, "1.0875");
  assert.equal(suggestion?.requiresVerification, true);
  assert.match(suggestion?.description ?? "", /2～3 mm.*435 m² × 2\.5 mm ÷ 1,000 = 1\.0875 m³.*有雨日.*降雨场次/u);
  assert.ok(suggestion?.sources?.[0]?.label.includes(rainwaterSurveyFirstFlushSourceId));
  assert.equal(suggestion?.sources?.[0]?.url, "https://gf.cabr-fire.com/m/article-37813.htm");
  assert.equal(rainwaterSurveyFirstFlushDefault(440, "   ")?.value, "1.1");
});

test("does not propose first flush without an actual connected area or over a supplied volume", () => {
  for (const area of [undefined, 0, -100, NaN, Infinity]) {
    assert.equal(rainwaterSurveyFirstFlushDefault(area), undefined);
  }
  for (const value of [0, "0", " 0.00 ", 0.1, "0.1"]) {
    assert.equal(rainwaterSurveyFirstFlushDefault(435, value), undefined);
  }
});
