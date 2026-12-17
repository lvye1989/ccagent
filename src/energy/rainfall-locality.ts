const province = /^(?:内蒙古自治区|广西壮族自治区|宁夏回族自治区|新疆维吾尔自治区|西藏自治区|香港特别行政区|澳门特别行政区|(?:河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|台湾)省)/u;
const municipality = /^(?:北京|天津|上海|重庆)市$/u;
const administrativeName = /^[\p{Script=Han}·]{1,24}?(?:自治州|自治县|自治旗|特别行政区|新区|地区|林区|特区|县市|市|县|区|旗|盟)/u;
const siteNotAdministration = /(?:小区|社区|校区|园区|片区|院区|景区|办公区|工业区|住宅区|高新区|开发区|中心区|市辖区)$/u;
const streetOrBuilding = /(?:公路|高速|街道|大道|大街|[\p{Script=Han}][路街]|号|村|楼|栋|广场|办公|大厦|大院|项目)/u;

function administrativePrefix(text: string): string | undefined {
  const value = administrativeName.exec(text)?.[0];
  return value && !siteNotAdministration.test(value) && !streetOrBuilding.test(value) ? value : undefined;
}

function localityPrefix(input: string, useSubdivision: boolean): string | undefined {
  const text = input.normalize("NFKC").trim().replace(/[ \t]/gu, "").replace(/^(?:中华人民共和国|中国)/u, "");
  const provincePrefix = province.exec(text)?.[0] ?? "";
  const remainder = text.slice(provincePrefix.length).replace(/^[,，、/]/u, "");
  const first = administrativePrefix(remainder);
  if (!first) return /特别行政区$/u.test(provincePrefix) ? provincePrefix : undefined;
  const second = useSubdivision && (municipality.test(first) || /(?:市|州|盟|地区)$/u.test(first))
    ? administrativePrefix(remainder.slice(first.length).replace(/^[,，、/]/u, "")) : undefined;
  return provincePrefix + first + (second ?? "");
}

/** Extract only administrative place names. Street, building and project text stay local. */
export function projectRainfallLocality(address?: string, projectName?: string): string | undefined {
  if (address) {
    const fromAddress = localityPrefix(address, true);
    if (fromAddress) return fromAddress;
    const bare = address.normalize("NFKC").trim();
    if (/^[\p{Script=Han}·]{2,8}$/u.test(bare) && !streetOrBuilding.test(bare) && !siteNotAdministration.test(bare) &&
      !/(?:省|自治区|地点|未知|待核|待填|待定|未定|不详|暂无|不适用|公司|学校|医院|企业|机关|政府|工厂|厂|建筑|园|室)$/u.test(bare)) {
      return bare;
    }
  }
  return projectName ? localityPrefix(projectName, false) : undefined;
}

/** For peer matching use the city, never a street or an ambiguous district alone. */
export function projectLearningRegion(address?: string) {
  if (!address?.trim()) return;
  const place = localityPrefix(address, false);
  if (!place) return;
  if (/特别行政区$/u.test(place)) return { city: place, province: "" };
  const prefix = province.exec(place)?.[0] ?? "";
  const city = place.slice(prefix.length);
  if (!/(?:市|自治州|地区|盟)$/u.test(city) || /^(?:某|未知|待核|待定|不详|测试|示例)/u.test(city)) return;
  return { city, province: prefix };
}
