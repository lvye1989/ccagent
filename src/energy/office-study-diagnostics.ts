import { officeEnergyDirections, type OfficeEnergyDirection } from "./office-database-baseline.js";
import { reviewStudyTiers } from "./office-study-evaluation.js";
import type { StudyInput } from "./office-study-input.js";

export type StudyDiagnosis = {
  measureId: OfficeEnergyDirection | "ac-control" | "office-control" | "lighting-panel" | "lighting-tube"; label: string; status: "available" | "pending";
  problem: string; action: string; sourceIds: string[]; tierIds: string[];
};

type Tier = ReturnType<typeof reviewStudyTiers>["eligible"][number];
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
  "heat-source": { focus: "需在相同供暖服务下比较增电、减气与外购热变化。", action: "核对逐温段供热能力、电力余量和原合同退出条款。" },
  "ac-control": { quantity: "annualElectricitySavingKwh", focus: "核实挂牌空调和分项计量。", action: "对照试点和基准运行时长、气温及室温。" },
  "office-control": { quantity: "annualElectricitySavingKwh", focus: "核实非工作时间待机负荷。", action: "排除常供电设备和混合回路。" },
  "central-ac": { quantity: "annualElectricitySavingKwh", focus: "核实负荷与冷站效率。", action: "核对分档供冷量、系统电耗与基准运行条件。" },
  envelope: { quantity:"annualElectricitySavingKwh", focus:"核对电采暖传热损失。", action:"分构件复核面积、传热系数、采暖度日与季节效率。" },
  "solar-storage": { quantity:"annualElectricitySavingKwh", focus:"核对既有弃光与夜间购电。", action:"复核逐时净负荷、储能可用容量、寿命及上网合同。" },
  "hot-water": { quantity:"annualElectricitySavingKwh", focus:"核对生活热水电耗。", action:"在相同水量和温升下核验热泵季节效率与辅机电耗。" },
  "heat-recovery": { quantity:"annualElectricitySavingKwh", focus:"核对可用余热与用热时段。", action:"复核热源温位、换热效率与同步利用小时数。" },
  "variable-drive": { quantity: "annualElectricitySavingKwh", focus: "核实风量、流量与变频前后功率。", action: "按相同服务工况和运行时长积分。" },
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
  const gasAmounts = tiers.flatMap(tier => tier.benefits.some(b => b.annualGasSavingM3 !== undefined)
    ? [tier.benefits.reduce((sum, b) => sum + (b.annualGasSavingM3 ?? 0), 0)] : []);
  const gas = gasAmounts.length ? (input.gasM3 === undefined ? "基准用气量待补" : "基准用气量 " + display(input.gasM3) + " m³")
    + "，预计年净节气量 " + range(gasAmounts) + " m³。" : "";
  if (!quantity) return gas || (tiers.every(tier => !tier.benefits.length) ? "平台未单列节能收益。" : "");
  const { base, unit } = siteContext(input, quantity);
  // Alternatives for the same measure are mutually exclusive. Never add them together.
  const amounts = tiers.flatMap(tier => {
    const values = tier.benefits.map(item => item[quantity]);
    if (!values.length || !values.every(value => value !== undefined)) return [];
    return [values.reduce((total, value) => total + value, 0)];
  });
  const generation = tiers.flatMap(tier => tier.pv ? [tier.pv.generationKwh] : []);
  const pv = generation.length ? `预计年发电 ${range(generation)} kWh。` : "";
  if (!amounts.length) return pv + (gas || "未提供可单列的节约量。");
  const share = base && base > 0 ? `，占项目基准的 ${range(amounts.map(n => n / base * 100))}%` : "";
  const scope = amounts.length < tiers.length ? "已量化档位" : "";
  return pv + `${scope}预计年净节约 ${range(amounts)} ${unit}${share}。`
    + (amounts.some(n => n < 0) ? "负值表示用量增加。" : "") + gas;
}

export function diagnoseStudy(input: StudyInput): StudyDiagnosis[] {
  const { eligible, excluded } = reviewStudyTiers(input);
  const sources = new Map(input.sources.map(source => [source.id, source.kind]));
  const baseline = input.baselineSourceId && sources.has(input.baselineSourceId) ? input.baselineSourceId : undefined;
  const enabled = new Set(input.portfolio.tiers.map(t => t.measureId));
  return officeEnergyDirections.filter(d => !["heat-source","ac-control","office-control","central-ac","variable-drive","envelope","solar-storage","hot-water","heat-recovery"].includes(d.id)
    || enabled.has(d.id)).map(({ id: measureId, label }) => {
    const { quantity, focus, action } = directions[measureId];
    const { base, unit, label: usage } = siteContext(input, quantity);
    const context = base === undefined ? "基准" + usage + "待补。"
      : `${input.year} 年项目${usage} ${display(base)} ${unit}${baseline ? "" : "（来源待补）"}。`;
    const missing = new Set(excluded.filter(t => t.measureId === measureId).flatMap(t => t.missing));
    const tiers = eligible.filter(tier => tier.measureId === measureId);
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
