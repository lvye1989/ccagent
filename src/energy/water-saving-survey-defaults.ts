import type { EnergyProjectInputDefault } from "./types.js";

export const waterSavingSurveyFaucetFlowSourceId = "GB-25501-2019-TABLE-1";

const faucetSpecificationParts = [
  /(?:洗面器|洗手盆)(?:水嘴|龙头)/u,
  /(?:水效(?:等级)?[:=]?)?(?:2|二)级(?:水效)?/u,
  /(?:无|不带|不具备|不含)(?:压力|水压|压)补(?:偿)?(?:功能)?/u,
];

export function waterSavingSurveyFaucetFlowDefault(
  specification?: string,
  enteredValue?: number | string | null,
): EnergyProjectInputDefault | undefined {
  if (!specification?.trim() || (enteredValue != null && String(enteredValue).trim() !== "")) return undefined;

  const normalized = specification.normalize("NFKC").replace(/[\s,;、()\/]/gu, "");
  if (!faucetSpecificationParts.every(part => part.test(normalized)) ||
      faucetSpecificationParts.reduce((text, part) => text.replace(part, ""), normalized)) return undefined;

  return {
    value: "6",
    description: "拟采用无压力补偿的二级水效洗面器水嘴，缺少产品流量时按标准试验条件下 6.0 L/min 的等级上限初算。取得拟选产品报告或现场实测后按供水工况核验。",
    sources: [
      {
        label: `GB 25501—2019《水嘴水效限定值及水效等级》表 1（${waterSavingSurveyFaucetFlowSourceId}）`,
        url: "https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno=83B20F1CFE951394C97CB236A66A8AA2",
      },
      {
        label: "国家发展改革委《水嘴水效标识实施规则》附件 2 流量检验要求",
        url: "https://www.ndrc.gov.cn/xxgk/zcfb/ghxwj/202311/P020231124550231204322.pdf#page=12",
      },
    ],
    requiresVerification: true,
  };
}
