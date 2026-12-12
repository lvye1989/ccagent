import { officeEnergyDirections, type OfficeEnergyDirection } from "./office-database-baseline.js";
import { outsideBoundary } from "./office-study-evaluation.js";
import type { StudyInput } from "./office-study-input.js";
import { reviewedTiers } from "./portfolio.js";

export type StudyDiagnosis = {
  measureId: OfficeEnergyDirection | "ac-control" | "office-control" | "lighting-panel" | "lighting-tube"; label: string; status: "available" | "pending";
  problem: string; action: string; sourceIds: string[]; tierIds: string[];
};

type Tier = ReturnType<typeof reviewedTiers>["eligible"][number];
type Quantity = "annualElectricitySavingKwh" | "annualWaterSavingM3" | "annualHeatSavingGj";

// A metered site total alone cannot establish an equipment fault or its cause.
const directions: Record<OfficeEnergyDirection, { quantity?: Quantity; focus: string; action: string }> = {
  lighting: {
    quantity: "annualElectricitySavingKwh", focus: "照明节电潜力取决于分区功率、点灯时长和照度要求。",
    action: "按房间核对灯具功率与点灯时长，试装高效灯具并复测照度。",
  },
  "water-saving": {
    quantity: "annualWaterSavingM3", focus: "总表无法区分器具用水与管网漏损。",
    action: "先排查夜间漏损，再按末端实测流量选配节水器具。",
  },
  rainwater: {
    quantity: "annualWaterSavingM3", focus: "可替代水量受降雨时序、汇水面积与非饮用水需求共同限制。",
    action: "按逐日降雨和可替代需求复核水箱容量、弃流及管网，扣除与节水器具重复的水量。",
  },
  "monitoring-platform": {
    focus: "年度总量不足以定位分区、分时异常。",
    action: "核对现有计量点，按分项和结算边界补齐采集与告警功能，避免重复归集其他措施的节能量。",
  },
  "solar-pv": {
    quantity: "annualElectricitySavingKwh", focus: "光伏发电量与可抵扣的购电量取决于负荷匹配程度。",
    action: "复核安装面承载、遮挡和并网条件，以逐时负荷校核自用电量。",
  },
  "heating-climate-compensation": {
    quantity: "annualHeatSavingGj", focus: "节热量能否转化为费用节约取决于供热结算方式。",
    action: "核对热量表和计费合同，按室外温度调整供水曲线并校验室内舒适度。",
  },
  "transformer-efficiency": {
    quantity: "annualElectricitySavingKwh", focus: "总购电量无法单独识别空载和负载损耗。",
    action: "结合铭牌损耗、负载曲线和产权计量边界，核算运行调整与设备替换的收益。",
  },
};

const format = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4, useGrouping: false });
const display = (n: number) => n !== 0 && Math.abs(n) < 0.0001 ? n.toPrecision(3) : format.format(n);

function range(values: number[]) {
  const lo = display(Math.min(...values)), hi = display(Math.max(...values));
  return lo === hi ? lo : lo + "～" + hi;
}

function siteContext(input: StudyInput, quantity?: Quantity) {
  if (quantity === "annualWaterSavingM3") return { base: input.waterM3, unit: "m³", label: "用水量" };
  if (quantity === "annualHeatSavingGj") return { base: input.heatGj, unit: "GJ", label: "用热量" };
  return { base: input.electricityKwh, unit: "kWh", label: "用电量" };
}

function savings(input: StudyInput, tiers: Tier[], quantity?: Quantity) {
  if (!quantity) return tiers.every(tier => !tier.benefits.length) ? "平台未单列节能收益。" : "";
  const { base, unit } = siteContext(input, quantity);
  // Alternatives for the same measure are mutually exclusive. Never add them together.
  const amounts = tiers.flatMap(tier => {
    const values = tier.benefits.map(item => item[quantity]);
    if (!values.length || !values.every(value => value !== undefined)) return [];
    return [values.reduce((total, value) => total + value, 0)];
  });
  const generation = tiers.flatMap(tier => tier.pv ? [tier.pv.generationKwh] : []);
  const pv = generation.length ? `预计年发电 ${range(generation)} kWh。` : "";
  if (!amounts.length) return pv + "未提供可单列的节约量。";
  const share = base && base > 0 ? `，占项目基准的 ${range(amounts.map(n => n / base * 100))}%` : "";
  const scope = amounts.length < tiers.length ? "已量化档位" : "";
  return pv + `${scope}预计年净节约 ${range(amounts)} ${unit}${share}。`
    + (amounts.some(n => n < 0) ? "负值表示用量增加。" : "");
}

export function diagnoseStudy(input: StudyInput): StudyDiagnosis[] {
  const { eligible, excluded } = reviewedTiers(input.portfolio);
  const sources = new Map(input.sources.map(source => [source.id, source.kind]));
  const baseline = input.baselineSourceId && sources.has(input.baselineSourceId) ? input.baselineSourceId : undefined;
  const costs = new Map(input.financialReview.costs.map(cost => [cost.tierId, cost]));
  return officeEnergyDirections.map(({ id: measureId, label }) => {
    const { quantity, focus, action } = directions[measureId];
    const { base, unit, label: usage } = siteContext(input, quantity);
    const context = base === undefined ? "基准" + usage + "待补。"
      : `${input.year} 年项目${usage} ${display(base)} ${unit}${baseline ? "" : "（来源待补）"}。`;
    const missing = new Set(excluded.filter(t => t.measureId === measureId).flatMap(t => t.missing));
    const tiers = eligible.filter(tier => {
      if (tier.measureId !== measureId) return false;
      if (!tier.sourceIds.every(id => sources.has(id))) { missing.add("已登记的档位依据"); return false; }
      const cost = costs.get(tier.id);
      if (!cost || !tier.sourceIds.includes(cost.sourceId) || cost.construction > tier.investment) {
        missing.add("同版报价及建安费拆分");
        return false;
      }
      const sum = (key: Quantity) => tier.benefits.reduce((total, item) => total + (item[key] ?? 0), 0);
      const issue = outsideBoundary(input, {
        annualElectricitySavingKwh: sum("annualElectricitySavingKwh"),
        annualWaterSavingM3: sum("annualWaterSavingM3"),
        annualHeatSavingGj: sum("annualHeatSavingGj"),
      });
      if (issue) { missing.add(issue.replace(/^组合/u, "单档")); return false; }
      return true;
    });
    const sourceIds = [...new Set([...(baseline && base !== undefined ? [baseline] : []), ...tiers.flatMap(t => t.sourceIds)])];
    const tierIds = tiers.map(tier => tier.id);
    const provisional = sourceIds.some(id => sources.get(id) === "estimate" || sources.get(id) === "assumption");
    const warning = provisional ? "含估算或假设，实施前须核验。" : "";
    const gaps = [...missing].join("、");
    if (!tiers.length) return {
      measureId, label, status: "pending", sourceIds, tierIds,
      problem: context + (gaps ? "待核项目包括" + gaps + "。" : "尚无可比选的技术档位。"),
      action: action + "补齐资料后再纳入比选。" + warning,
    };
    return {
      measureId, label, status: "available", sourceIds, tierIds,
      problem: context + focus + savings(input, tiers, quantity),
      action: action + `可比选 ${tiers.length} 档，工程费 ${range(tiers.map(t => t.investment))} 元。`
        + (gaps ? "另有档位待核，涉及" + gaps + "。" : "") + warning,
    };
  });
}
