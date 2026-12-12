function positive(value: number) {
  return Number.isFinite(value) && value > 0;
}

export const officePvDefaults = {
  daytimeLoadPct: 70,
  targetDaytimeCoveragePct: 78,
  equivalentHours: 1100,
  selfUsePct: 80,
  panelWp: 550,
  roofUnitCost: 1.9,
  groundUnitCost: 2.7,
} as const;

const roofMount = /屋顶|屋面/u;
const groundMount = /地面|落地式/u;
const wallMount = /墙面|墙体|外墙|立面|幕墙/u;

export const officePvPlacements = [
  { name: "屋顶", suffix: "Roof", capacityField: "solarRoofCapacityKw", priceField: "solarRoofUnitCost", defaultPrice: officePvDefaults.roofUnitCost, match: roofMount },
  { name: "地面", suffix: "Ground", capacityField: "solarGroundCapacityKw", priceField: "solarGroundUnitCost", defaultPrice: officePvDefaults.groundUnitCost, match: groundMount },
  { name: "建筑墙面", suffix: "Wall", capacityField: "solarWallCapacityKw", priceField: "solarWallUnitCost", defaultPrice: undefined, match: wallMount },
] as const;

export function pvMountType(explicit: string, ...contexts: string[]): typeof officePvPlacements[number]["name"] | undefined {
  const value = explicit || contexts.find(context => officePvPlacements.some(site => site.match.test(context))) || "";
  const matches = officePvPlacements.filter(site => site.match.test(value));
  if (matches.length === 1) return matches[0]!.name;
  if (matches.length === 0 && !explicit) return "屋顶";
}

function wholeUnits(required: number) {
  // Treat a floating-point error at a whole-unit boundary as an exact quotient.
  const count = Math.ceil(required - Number.EPSILON * required);
  return Number.isSafeInteger(count) && count >= 0 ? count : NaN;
}

export function pvPanelCount(capacityKwp: number, panelWp: number) {
  if (capacityKwp === 0) return 0;
  return positive(panelWp) ? wholeUnits(capacityKwp * 1_000 / panelWp) : NaN;
}

function capacity(count: number, ratedPower: number) {
  if (!Number.isSafeInteger(count) || count < 0) return NaN;
  if (count === 0) return 0;
  return positive(ratedPower) ? count * ratedPower : NaN;
}

function storageConfigured(value: string): boolean | undefined {
  const mode = value.normalize("NFKC").replace(/\s+/gu, "");
  if (/^(?:无|否|无储能|不配置储能|未配置储能)$/u.test(mode)) return false;
  if (/^(?:有|是|有储能|配储能|配置储能)$/u.test(mode)) return true;
  return undefined;
}

export function pvDcCapacityKw(panelCount: number, panelWp: number): number {
  return capacity(panelCount, panelWp) / 1_000;
}

export function pvAcCapacityKw(inverterCount: number, inverterKw: number): number {
  return capacity(inverterCount, inverterKw);
}

export function pvDcAcRatio(dcKw: number, acKw: number): number {
  return positive(dcKw) && positive(acKw) ? dcKw / acKw : NaN;
}

/** GB 50797—2012（2024年版）6.1.4，6300/5040 MJ/㎡分别折合1750/1400 kWh/㎡。 */
export function pvRecommendedMaxRatio(irradiationKwhM2: number, storageMode: string): number {
  if (!positive(irradiationKwhM2) || storageConfigured(storageMode) !== false) return NaN;
  return irradiationKwhM2 >= 1_750 ? 1.3 : irradiationKwhM2 >= 1_400 ? 1.5 : 1.8;
}

export function pvMinimumAcKw(dcKw: number, maxRatio: number): number {
  return positive(dcKw) && positive(maxRatio) ? dcKw / maxRatio : NaN;
}

export function pvMinimumInverters(dcKw: number, maxRatio: number, inverterKw: number): number {
  if (!positive(inverterKw)) return NaN;
  return wholeUnits(pvMinimumAcKw(dcKw, maxRatio) / inverterKw);
}

export function pvDcAcRatioConclusion(ratio: number, maxRatio: number, storageMode: string): string | undefined {
  const stored = storageConfigured(storageMode);
  if (stored === true) return "配置储能，按耦合方式另行比较确定";
  if (stored !== false || !positive(ratio) || !positive(maxRatio)) return;
  return ratio - maxRatio > Number.EPSILON * maxRatio
    ? "超过标准推荐上限，需复核"
    : "不超过标准推荐上限";
}

/** 按面积测算光伏投资的默认参数。layoutFactor 为可铺装面积占总面积的比例（扣除间距、检修通道与遮挡）。 */
export const pvAreaDefaults = {
  /** 550Wp 组件外形约 2279×1134mm，单块面积约 2.58㎡。 */
  panelAreaM2: 2.58,
  roofLayoutFactor: 0.65,
  groundLayoutFactor: 0.5,
  wallLayoutFactor: 0.85,
} as const;

export type PvAreaInvestmentInput = {
  /** 可利用总面积（㎡）：屋顶面积、地面面积或墙面面积。 */
  areaM2: number;
  /** 铺设方式：屋顶、地面或建筑墙面，缺省按屋顶。 */
  mountType?: string;
  /** 可铺装面积占比（0–1），缺省按铺设方式取 pvAreaDefaults 的 layoutFactor。 */
  usableRatio?: number;
  panelWp?: number;
  panelAreaM2?: number;
  /** 综合单价（元/W），缺省屋顶 1.9、地面 2.7；建筑墙面无默认价，必须显式给出。 */
  unitCostYuanPerW?: number;
};

export type PvAreaInvestment = {
  mountType: typeof officePvPlacements[number]["name"];
  areaM2: number;
  usableAreaM2: number;
  panelCount: number;
  capacityKw: number;
  /** 单位总面积装机密度（W/㎡）。 */
  densityWPerM2: number;
  unitCostYuanPerW: number;
  investmentYuan: number;
};

const layoutFactorByMount = {
  "屋顶": pvAreaDefaults.roofLayoutFactor,
  "地面": pvAreaDefaults.groundLayoutFactor,
  "建筑墙面": pvAreaDefaults.wallLayoutFactor,
} as const;

/**
 * 根据面积测算光伏装机容量与投资额：可用面积 → 组件块数（向下取整）→ 容量 → 投资。
 * 输入无效（面积非正、占比越界、墙面未给单价等）时对应数值返回 NaN，与本文件其他测算函数口径一致。
 */
export function pvInvestmentByArea(input: PvAreaInvestmentInput): PvAreaInvestment {
  const mountType = pvMountType(input.mountType ?? "") ?? "屋顶";
  const placement = officePvPlacements.find(site => site.name === mountType)!;
  const usableRatio = input.usableRatio ?? layoutFactorByMount[mountType];
  const panelWp = input.panelWp ?? officePvDefaults.panelWp;
  const panelAreaM2 = input.panelAreaM2 ?? pvAreaDefaults.panelAreaM2;
  const unitCostYuanPerW = input.unitCostYuanPerW ?? placement.defaultPrice ?? NaN;
  const valid = positive(input.areaM2) && usableRatio > 0 && usableRatio <= 1
    && positive(panelWp) && positive(panelAreaM2);
  const usableAreaM2 = valid ? input.areaM2 * usableRatio : NaN;
  const panelCount = valid ? Math.floor(usableAreaM2 / panelAreaM2) : NaN;
  const capacityKw = valid ? pvDcCapacityKw(panelCount, panelWp) : NaN;
  return {
    mountType,
    areaM2: input.areaM2,
    usableAreaM2,
    panelCount,
    capacityKw,
    densityWPerM2: valid ? capacityKw * 1_000 / input.areaM2 : NaN,
    unitCostYuanPerW,
    investmentYuan: valid && positive(unitCostYuanPerW) ? capacityKw * 1_000 * unitCostYuanPerW : NaN,
  };
}
