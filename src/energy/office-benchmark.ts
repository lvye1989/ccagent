import { officeSource } from "./office-source.js";

type Limits = readonly [constraint: number, baseline: number, target: number];
type HeatClass = "A/B1" | "B2";

// 与 Word 中从总技术方案.docx 提取的两张定额表共用数据。
function benchmarkRows(id: string) {
  const source = officeSource.find(([entryId]) => id === entryId)?.[2];
  return Array.isArray(source) ? source.slice(2).map(row => row.map(cell => cell.join(" ").trim())) : [];
}

export const benchmarks = {
  area: benchmarkRows("tBenchmarkNonHeating"),
  person: benchmarkRows("tBenchmarkPerPerson"),
};

function normalized(value: string) {
  return value.normalize("NFKC").replace(/\s+/gu, "").toUpperCase();
}

export function isOfficeBenchmarkStandard(standard: string): boolean {
  return /\bDB41\/T1960\.1[-‐‑–—−]2020(?!\d)/u.test(normalized(standard));
}

function heatGroup(value: string): HeatClass | undefined {
  const heat = normalized(value).replace(/类$/u, "");
  if (/^(?:A(?:[、,/／]B1)?|B1|市政集中供[暖热]|燃气锅炉独立供暖)$/u.test(heat)) return "A/B1";
  if (/^(?:B2|空调独立供暖)$/u.test(heat)) return "B2";
  return undefined;
}

export function officeBenchmark(
  metric: keyof typeof benchmarks,
  standard: string,
  climate: string,
  heatClass: string,
  size: string,
): Limits | undefined {
  if (!isOfficeBenchmarkStandard(standard)) return;
  const region = normalized(climate).replace(/(?:地区|区)$/u, "");
  if (region !== "寒冷" && region !== "夏热冬冷") return;
  const group = heatGroup(heatClass);
  if (!group) return;
  const scale = normalized(size).replace(/(?:党政机关(?:类)?)$/u, "");
  const sizeIndex = ["大型", "中型", "小型"].indexOf(scale);
  if (sizeIndex === -1) return;
  const row = benchmarks[metric].find(([rowRegion, rowHeat]) =>
    rowRegion === region && rowHeat !== undefined && heatGroup(rowHeat) === group);
  const firstColumn = 2 + 3 * sizeIndex;
  const [constraint, baseline, target] = row?.slice(firstColumn, firstColumn + 3) ?? [];
  if (!constraint || !baseline || !target) return;
  const limits: Limits = [Number(constraint), Number(baseline), Number(target)];
  return limits.every(Number.isFinite) ? limits : undefined;
}
