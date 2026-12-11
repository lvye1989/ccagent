import { EnergyError } from "./energy-error.js";

const adminSuffix = /(?:特别行政区|自治区|自治州|自治县|自治旗|新区|地区|林区|特区|[省市区县盟旗])$/u;

export type RainfallLocality = { name: string; qualifiers: string[] };
export type RainfallPoint = { id: string; name: string; latitude: number; longitude: number };

export function normalRainfallLocality(value: unknown): string {
  return typeof value === "string" ? value.normalize("NFKC").replace(/\s+/gu, "").toLowerCase() : "";
}

export function stripRainfallAdminSuffix(value: unknown): string {
  return normalRainfallLocality(value).replace(adminSuffix, "");
}

export function exactRainfallLocality(raw: string): RainfallLocality {
  const parts = raw.normalize("NFKC").trim().split(/[\s,，、/]+/u);
  if (parts.length === 1) {
    const prefix = /[\p{Script=Han}·]{1,25}?(?:特别行政区|自治区|自治州|自治县|自治旗|新区|地区|林区|特区|[省市区县盟旗])/gu;
    const split = [...parts[0]!.matchAll(prefix)].map(([part]) => part);
    if (split.length && split.join("") === parts[0]) parts.splice(0, 1, ...split);
  }
  if (parts.length > 4 || parts.some(part => !/^[\p{Script=Han}·]{2,24}$/u.test(part)
    || /(?:街道|街|巷|大道|号|小区|大厦|路|楼|项目|公司|大学|学校|医院|建筑|中心|企业)$/u.test(part)) || !parts.at(-1)) {
    throw new EnergyError("请填写中国城市或区县名称。可加省市限定，例如「吉林省长春市朝阳区」。", 400, "ENERGY_RAINFALL_LOCALITY");
  }
  return { name: parts.at(-1)!, qualifiers: parts.slice(0, -1) };
}

export function matchesRainfallLocality(value: unknown, name: string): boolean {
  const key = normalRainfallLocality(value);
  const expected = normalRainfallLocality(name);
  return key === expected || !adminSuffix.test(expected) && key.replace(adminSuffix, "") === expected;
}

export function rainfallLocalityUnavailable() {
  return new EnergyError("未找到可核验的地点坐标。请在调研报告补充省市或区县名称，或上传该地逐日降水 CSV。", 422, "ENERGY_RAINFALL_LOCALITY");
}

export function rainfallLocalityAmbiguous() {
  return new EnergyError("存在同名地点。请在调研报告补充所在省市后重试，或上传该地逐日降水 CSV。", 409, "ENERGY_RAINFALL_AMBIGUOUS");
}
