import type { EnergyProjectInputDefault } from "./types.js";

export const rainwaterSurveyRunoffSourceId = "MOHURD-SPONGE-CITY-2014-TABLE-4-3";
export const rainwaterSurveyFirstFlushSourceId = "GB-50400-2016-5.3.4-5.3.5";

const roofRunoffSource = {
  label: `住房城乡建设部《海绵城市建设技术指南（试行）》表 4-3（${rainwaterSurveyRunoffSourceId}）`,
  url: "https://www.mohurd.gov.cn/file/2022/20220801/7f6280a1-540e-4ab9-b519-ac2f9cf0b938.pdf?n=%E6%B5%B7%E7%BB%B5%E5%9F%8E%E5%B8%82%E5%BB%BA%E8%AE%BE%E6%8A%80%E6%9C%AF%E6%8C%87%E5%8D%97%E2%80%94%E2%80%94%E4%BD%8E%E5%BD%B1%E5%93%8D%E5%BC%80%E5%8F%91%E9%9B%A8%E6%B0%B4%E7%B3%BB%E7%BB%9F%E6%9E%84%E5%BB%BA%EF%BC%88%E8%AF%95%E8%A1%8C%EF%BC%89#page=52",
};

const firstFlushSource = {
  label: `GB 50400—2016《建筑与小区雨水控制及利用工程技术规范》第 5.3.4、5.3.5 条（${rainwaterSurveyFirstFlushSourceId}）`,
  url: "https://gf.cabr-fire.com/m/article-37813.htm",
};

const roofBasis = {
  hard: { value: "0.85", range: "0.80～0.90", name: "硬屋面、未铺石子的平屋面或沥青屋面" },
  gravel: { value: "0.65", range: "0.60～0.70", name: "铺石子的平屋面" },
  green: { value: "0.35", range: "0.30～0.40", name: "基质层厚度至少为 300 mm 的绿化屋面" },
} as const;

const hardRoof = /^(?:(?:普通)?硬(?:质|化)?|(?:钢筋)?混凝土|沥青)(?:平)?屋[面顶]$/u;
const flatRoofWithoutGravel = /^(?:未铺|无)(?:石子|砾石|碎石)(?:的)?平屋[面顶]$|^平屋[面顶](?:未铺|无)(?:石子|砾石|碎石)$/u;
const flatRoofWithGravel = /^(?:已铺|铺有|铺)(?:石子|砾石|碎石)(?:的)?平屋[面顶]$|^平屋[面顶](?:已铺|铺有|铺)(?:石子|砾石|碎石)$/u;
const greenRoofLabel = /^(?:(?:绿化|绿色|植被|种植)屋[面顶]|屋顶绿化)/u;
const greenRoofDepth = /^(?:(?:基质层?|覆土|种植土)(?:厚度)?[:=]?)?(?:≥|>=|>|不少于|不小于|至少)?(\d+(?:\.\d+)?)(mm|cm|m|毫米|厘米|米)(?:以上|及以上)?$/iu;

function hasEnteredValue(value?: number | string | null): boolean {
  return value != null && String(value).trim() !== "";
}

function roofCategory(label: string): keyof typeof roofBasis | undefined {
  if (hardRoof.test(label) || flatRoofWithoutGravel.test(label)) return "hard";
  if (flatRoofWithGravel.test(label)) return "gravel";
  if (!greenRoofLabel.test(label)) return undefined;

  const thickness = greenRoofDepth.exec(label.replace(greenRoofLabel, ""));
  if (!thickness) return undefined;
  const unit = thickness[2]?.toLowerCase();
  const millimetersPerUnit = unit === "m" || unit === "米" ? 1000 : unit === "cm" || unit === "厘米" ? 10 : 1;
  const depthMm = Number(thickness[1]) * millimetersPerUnit;
  if (Number.isFinite(depthMm) && depthMm >= 300) return "green";
  return undefined;
}

export function rainwaterSurveyRunoffDefault(
  roofType?: string,
  enteredValue?: number | string | null,
): EnergyProjectInputDefault | undefined {
  if (!roofType?.trim() || hasEnteredValue(enteredValue)) return undefined;

  const categories = roofType.normalize("NFKC").trim()
    .split(/(?:以及|或|及(?!以上)|与|和|、|[,;\/|+\n])/u)
    .map(part => part.replace(/\s+/gu, "").replace(/^屋[面顶](?:材质|材料|类型):/u, "").replace(/\(([^()]+)\)/gu, "$1"))
    .map(roofCategory);
  const category = categories[0];
  if (!category || !categories.every(item => item === category)) return undefined;

  const { value, range, name } = roofBasis[category];
  return {
    value,
    description: `${name}的雨量径流系数参考区间为 ${range}。项目初算采用区间中值 ${value}，有实测或设计核定值时按项目值填写。`,
    sources: [roofRunoffSource],
    requiresVerification: true,
  };
}

export function rainwaterSurveyFirstFlushDefault(
  connectedRoofM2?: number,
  enteredValue?: number | string | null,
): EnergyProjectInputDefault | undefined {
  if (hasEnteredValue(enteredValue) || connectedRoofM2 === undefined || !Number.isFinite(connectedRoofM2) || connectedRoofM2 <= 0) {
    return undefined;
  }

  const depthMm = 2.5;
  const value = String(connectedRoofM2 / (1000 / depthMm));
  return {
    value,
    description: `没有项目水质资料时，屋面初期弃流厚度参考 2～3 mm。初算采用中值 ${depthMm} mm，接入屋面投影面积 ${connectedRoofM2} m² × ${depthMm} mm ÷ 1,000 = ${value} m³。逐日模拟按每个有雨日扣减一次，正式核验需按降雨场次和弃流装置复核。`,
    sources: [firstFlushSource],
    requiresVerification: true,
  };
}
