import { strict as assert } from "node:assert";
import { test } from "node:test";
import { officeBenchmark } from "./office-benchmark.js";
import {
  pvAcCapacityKw,
  pvDcAcRatio,
  pvDcAcRatioConclusion,
  pvDcCapacityKw,
  pvMinimumAcKw,
  pvMinimumInverters,
  pvRecommendedMaxRatio,
} from "./office-pv.js";

test("benchmark lookup follows the source tables and keeps mismatched standards and classes unfilled", () => {
  const standard = "《公共机构能耗定额 第1部分：党政机关》（DB41/T 1960.1—2020）";
  const sourceRows = [
    ["area", "寒冷", "A、B1", [[9.48, 6.16, 3.91], [7.40, 5.25, 3.40], [6.99, 4.69, 2.21]]],
    ["area", "夏热冬冷", "A、B1", [[7.58, 5.31, 3.48], [6.99, 4.75, 3.32], [6.24, 4.25, 2.16]]],
    ["person", "寒冷", "A、B1", [[1347, 844, 527], [1180, 743, 448], [790, 585, 380]]],
    ["person", "寒冷", "B2", [[1235, 715, 411], [867, 603, 370], [536, 330, 214]]],
    ["person", "夏热冬冷", "A、B1", [[1056, 744, 508], [1016, 619, 382], [692, 378, 206]]],
    ["person", "夏热冬冷", "B2", [[1158, 680, 301], [813, 527, 308], [455, 263, 161]]],
  ] as const;
  for (const [metric, region, heating, limits] of sourceRows) {
    assert.deepEqual(["大型", "中型", "小型"].map(size => officeBenchmark(metric, standard, region, heating, size)), limits);
  }
  assert.deepEqual(officeBenchmark("area", standard, "寒冷地区", "Ａ类", "中型党政机关"), [7.4, 5.25, 3.4]);
  assert.deepEqual(officeBenchmark("person", standard, "夏热冬冷区", "空调独立供暖", "小型"), [455, 263, 161]);
  assert.equal(officeBenchmark("area", standard, "寒冷", "B2", "中型"), undefined);
  assert.equal(officeBenchmark("person", standard, "严寒", "A", "中型"), undefined);
  assert.equal(officeBenchmark("person", "DB41/T 1960.1—20201", "寒冷", "A", "大型"), undefined);
  assert.equal(officeBenchmark("area", "DB42/T 1079.1—2021", "寒冷", "A", "大型"), undefined);
});

test("PV recommendation uses the correct horizontal irradiation boundaries for non-storage systems", () => {
  assert.equal(pvRecommendedMaxRatio(1_399.99, "无储能"), 1.8);
  assert.equal(pvRecommendedMaxRatio(1_400, "无储能"), 1.5);
  assert.equal(pvRecommendedMaxRatio(1_749.99, "无储能"), 1.5);
  assert.equal(pvRecommendedMaxRatio(1_750, "无储能"), 1.3);
  assert.ok(Number.isNaN(pvRecommendedMaxRatio(1_750, "配置储能")));
  assert.ok(Number.isNaN(pvRecommendedMaxRatio(1_750, "")));
  assert.ok(Number.isNaN(pvRecommendedMaxRatio(0, "无储能")));
});

test("PV capacity, required AC capacity and reference inverter count keep DC and AC ratings distinct", () => {
  const dc = pvDcCapacityKw(160, 550);
  const ac = pvAcCapacityKw(2, 50);
  assert.equal(dc, 88);
  assert.equal(ac, 100);
  assert.equal(pvDcAcRatio(dc, ac), 0.88);
  assert.equal(pvMinimumAcKw(130, 1.3), 100);
  assert.equal(pvMinimumInverters(130, 1.3, 50), 2);
  assert.equal(pvMinimumInverters(130.1, 1.3, 50), 3);
  assert.ok(Number.isNaN(pvDcCapacityKw(160.1, 550)));
  assert.ok(Number.isNaN(pvDcAcRatio(88, 0)));
  assert.ok(Number.isNaN(pvMinimumInverters(88, 1.3, 0)));
  assert.match(pvDcAcRatioConclusion(0.88, 1.3, "无储能") ?? "", /不超过/);
  assert.match(pvDcAcRatioConclusion(1.31, 1.3, "无储能") ?? "", /超过.*复核/);
  assert.match(pvDcAcRatioConclusion(NaN, NaN, "有储能") ?? "", /耦合方式/);
  assert.equal(pvDcAcRatioConclusion(1.3, 1.5, ""), undefined);
});
