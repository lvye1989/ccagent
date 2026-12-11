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
