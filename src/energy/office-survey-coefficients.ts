import { parseFinanceNumber } from "./finance-math.js";
import { isHuixianOfficeProject } from "./finance-workbook-defaults.js";
import { isOfficeBenchmarkStandard } from "./office-benchmark.js";
import type { EnergyProjectInputDefault } from "./types.js";

const coalStandard = {
  label: "GB/T 2589—2020《综合能耗计算通则》附录 A",
  url: "https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno=53D1440B68E6D50B8BA0CCAB619B6B3E",
};
const carbonStandard = "https://www.ggj.gov.cn/tzgg/202603/P020260323391227168041.pdf";
const fuelStandard = { label: "JS/T 303—2026《公共机构碳排放核算指南》表 A.1", url: `${carbonStandard}#page=9` };
const heatingStandard = { label: "JS/T 303—2026《公共机构碳排放核算指南》第 8.3.3 条", url: `${carbonStandard}#page=8` };
export const henanStandard = {
  label: "DB41/T 1960.1—2020《公共机构能耗定额 第1部分：党政机关》表 B.1",
  url: "https://std.samr.gov.cn/db/search/stdDBDetailedCNF?id=ADC1342B63E8B450E05397BE0A0A8CE6",
};

export const gridFactorSources = [
  { year: 2021, nationalFactor: 0.5568, url: "https://www.mee.gov.cn/xxgk2018/xxgk/xxgk01/202404/t20240412_1070565.html" },
  { year: 2022, nationalFactor: 0.5366, url: "https://www.mee.gov.cn/xxgk2018/xxgk/xxgk01/202412/t20241226_1099413.html" },
  { year: 2023, nationalFactor: 0.5306, url: "https://www.mee.gov.cn/xxgk2018/xxgk/xxgk01/202512/t20251231_1139517.html" },
] as const;
// Annual provincial electricity factors from table 3, in 2021, 2022, 2023 order.
// Tibet uses the southwest region values from table 2 per JS/T 303—2026 table A.2.
export const powerFactors: Readonly<Record<string, readonly [number, number, number]>> = {
  北京: [0.5688, 0.5580, 0.5554],
  天津: [0.7355, 0.7041, 0.6796],
  河北: [0.7901, 0.7252, 0.6516],
  山西: [0.7222, 0.7096, 0.6634],
  内蒙古: [0.7025, 0.6849, 0.6479],
  辽宁: [0.5876, 0.5626, 0.4878],
  吉林: [0.5629, 0.4932, 0.4671],
  黑龙江: [0.6342, 0.5368, 0.5229],
  上海: [0.5834, 0.5849, 0.5737],
  江苏: [0.6451, 0.5978, 0.5827],
  浙江: [0.5422, 0.5153, 0.4974],
  安徽: [0.7075, 0.6782, 0.6553],
  福建: [0.4711, 0.4092, 0.4211],
  江西: [0.5835, 0.5752, 0.5836],
  山东: [0.6838, 0.6410, 0.6191],
  河南: [0.6369, 0.6058, 0.5897],
  湖北: [0.3672, 0.4364, 0.4044],
  湖南: [0.5138, 0.4900, 0.4976],
  广东: [0.4715, 0.4403, 0.4419],
  广西: [0.5154, 0.4044, 0.4476],
  海南: [0.4524, 0.4184, 0.3648],
  重庆: [0.4743, 0.5227, 0.5581],
  四川: [0.1255, 0.1404, 0.1564],
  贵州: [0.5182, 0.4989, 0.5683],
  云南: [0.1235, 0.1073, 0.1333],
  西藏: [0.2113, 0.2268, 0.2472],
  陕西: [0.6336, 0.6558, 0.6335],
  甘肃: [0.4955, 0.4772, 0.4471],
  青海: [0.1326, 0.1567, 0.1796],
  宁夏: [0.6546, 0.6423, 0.6187],
  新疆: [0.6577, 0.6231, 0.6021],
};

const unconfirmed = /^(?:待填写|待核|待核实|待确认|待定|暂无资料|未知|未(?:填写|核实|提供|明确)|[-–—]+)$/u;

function surveyedText(value: string | undefined): string {
  const text = value?.normalize("NFKC").trim() ?? "";
  return unconfirmed.test(text) ? "" : text;
}

function gridFactor(values: Record<string, string>): EnergyProjectInputDefault | undefined {
  const address = surveyedText(values.projectAddress).replace(/\s+/gu, "").replace(/^中国[，,]*/u, "");
  if (/^(?:香港|澳门|台湾)/u.test(address)) return;
  const huixian = address.startsWith("辉县") || !address && isHuixianOfficeProject(values.projectName);
  const province = Object.keys(powerFactors).find(name => address.startsWith(name)) ?? (huixian ? "河南" : undefined);
  const inputYear = parseFinanceNumber(surveyedText(values.baselineYear) || surveyedText(values.historyYear3), "年");
  const year = Number.isInteger(inputYear) && inputYear >= 1000 && inputYear <= 9999 ? inputYear : undefined;
  const announcement = gridFactorSources.filter(entry => year === undefined || entry.year <= year).at(-1);
  if (!announcement) return;
  const value = province ? powerFactors[province]![gridFactorSources.indexOf(announcement)]! : announcement.nationalFactor;
  const factorYear = announcement.year;
  const tibet = province === "西藏";
  const powerScope = tibet ? "西南区域电力平均二氧化碳排放因子（西藏适用）" : `${province ? `${province}省级` : "全国"}电力平均二氧化碳排放因子`;
  const table = tibet ? "表 2（西南）" : province ? `表 3（${province}）` : "表 1（全国）";
  const source = { label: `生态环境部、国家统计局 ${factorYear} 年电力二氧化碳排放因子${table}`,
    url: announcement.url };
  const sources = tibet ? [source, { label: "JS/T 303—2026《公共机构碳排放核算指南》表 A.2 注 2", url: `${carbonStandard}#page=10` }] : [source];
  const requiresVerification = !province || year !== factorYear;
  const preliminaryBasis = `${province ? "" : "用电地区未确认。"}${year === undefined ? "基准年度未确认。" : year === factorYear ? "" : `${year}年为项目基准年。`}`;
  return {
    value: value.toFixed(4), sources,
    description: requiresVerification
      ? `${preliminaryBasis}初算采用${factorYear}年${powerScope}。正式核算请按项目用电地区和基准年度复核。`
      : `采用${factorYear}年${powerScope}。`,
    ...(requiresVerification && { requiresVerification: true }),
  };
}

export function officeSurveyCoefficientDefaults(values: Record<string, string>): Record<string, EnergyProjectInputDefault> {
  const defaults: Record<string, EnergyProjectInputDefault> = {
    electricityCoalFactor: { value: "0.1229", sources: [coalStandard], description: "采用电力当量折标准煤系数，适用于按当量核算的用电量。" },
    heatCoalFactor: { value: "34.12", sources: [coalStandard], description: "采用热力当量折标准煤系数 0.03412 kgce/MJ，折为 34.12 kgce/GJ。" },
    gasolineCoalFactor: { value: "1.074122", sources: [coalStandard, fuelStandard],
      description: "汽油折标系数 1.4714 kgce/kg，按汽油密度 0.73 kg/L 折算。按升计量时使用。" },
    gasolineCarbonFactor: { value: "2.179", sources: [fuelStandard], description: "采用表 A.1 中按升计量的汽油直接燃烧二氧化碳排放因子。" },
  };
  const appliesHenanBenchmark = isOfficeBenchmarkStandard(values.applicableBenchmark ?? "");
  const fuelTypes = surveyedText(values.fuelTypes);
  const heatSource = surveyedText(values.heatSource);
  const fuelDescription = `${fuelTypes} ${surveyedText(values.fuelUse)} ${heatSource}`;
  const otherGas = /液化石油气|液化气|沼气|煤气|混合气|人工燃气|合成气|LPG|氢气/iu.test(fuelDescription);
  const noGas = /^(?:无|没有|不涉及|不适用|仅用电)$/u.test(fuelTypes) || /(?:无|没有|不(?:使用|消耗|涉及|采购))\s*(?:天然气|燃气)/u.test(fuelDescription);
  const naturalGas = !otherGas && !noGas && /天然气/u.test(fuelDescription);
  if (!otherGas && !noGas) {
    defaults.gasCarbonFactor = { value: "2.184", sources: [fuelStandard],
      description: naturalGas ? "采用表 A.1 中按立方米计量的天然气直接燃烧二氧化碳排放因子。"
        : "燃气品种未确认。初算暂按天然气直接燃烧情形，仅在气源确认为天然气时适用，正式核算前请核对燃气账单或合同。",
      ...(!naturalGas && { requiresVerification: true }),
    };
  }
  if (appliesHenanBenchmark && (naturalGas || !otherGas && !noGas && !fuelTypes)) {
    defaults.gasCoalFactor = { value: "1.2143", sources: [henanStandard], description: "采用适用河南党政机关能耗定额时的天然气折标准煤参考系数。" };
  }
  const internalHeat = /自备|自供|自产|自建|自有|余热自用/u.test(heatSource);
  const purchasedHeat = /外购|市政|城市热网|区域热网|集中购买/u.test(heatSource) &&
    !/(?:无|不(?:使用|采用|采购|接入))\s*(?:外购|市政|城市热网|区域热网)/u.test(heatSource);
  if (!internalHeat && (purchasedHeat || !heatSource || /^集中供[暖热]$/u.test(heatSource))) {
    defaults.heatCarbonFactor = { value: "110", sources: [heatingStandard],
      description: `${purchasedHeat ? "" : "供热方式未确认。仅在确认为外购热力时适用。"}外购热力未取得适用排放因子时，按 0.11 tCO₂/GJ 初算。当地适用规则、因子库或核定数据给出适用值时，采用核定值。`,
      ...(!purchasedHeat && { requiresVerification: true }),
    };
  }
  const power = gridFactor(values);
  if (power) {
    defaults.electricityCarbonFactor = power;
    if (power.sources?.length && !values.electricityCarbonFactor?.trim()) {
      const sourceLabels = power.sources.map(source => source.label).join("、");
      defaults.carbonFactorSource = { ...power, value: `${sourceLabels}。${power.description}` };
    }
  }
  if (!["electricityCoalFactor", "heatCoalFactor", "gasCoalFactor", "gasolineCoalFactor"].some(id => values[id]?.trim())) {
    defaults.coalFactorSource = {
      value: [coalStandard, ...(defaults.gasCoalFactor ? [henanStandard] : []), fuelStandard].map(source => source.label).join("、"),
      description: "折标准煤默认系数的取值依据，汽油按指南参考密度将每千克系数折为每升。",
      sources: [coalStandard, ...(defaults.gasCoalFactor ? [henanStandard] : []), fuelStandard],
    };
  }
  const fallbackFactors = ["heatCarbonFactor", "gasCarbonFactor", "gasolineCarbonFactor"]
    .filter(id => !values[id]?.trim()).flatMap(id => defaults[id] ? [defaults[id]!] : []);
  if (fallbackFactors.length) {
    const sources = [...new Set(fallbackFactors.flatMap(factor => factor.sources ?? []))];
    const notes = fallbackFactors.filter(factor => factor.requiresVerification).map(factor => factor.description);
    const labels = sources.map(source => source.label).join("、");
    defaults.otherCarbonFactorSource = { value: notes.length ? `${labels}。${notes.join("")}` : labels,
      description: "化石燃料及外购热力排放系数的默认取值依据。", sources };
  }
  return defaults;
}
