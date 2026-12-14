import { z } from "zod";
import { energyBuildingTypes, type EnergyBuildingType } from "./energy-building-fields.js";
import { EnergyError } from "./energy-error.js";
import { isOfficeBenchmarkStandard } from "./office-benchmark.js";
import { officeContractLabels, officeContractTypeSchema } from "./office-contract-type.js";
import type { OfficeReportAnchorPack } from "./office-report-anchors.js";
import type { ReportReviewCheck } from "./report-checklist.js";
import { officeTemplate } from "./template.js";
import type { EnergyParagraphEdit, EnergyParagraphPart, EnergyState } from "./types.js";

const variantSchema = z.strictObject({
  contractType: officeContractTypeSchema,
  detail: z.enum(["concise", "full"]).default("full"),
  focus: z.enum(["balanced", "npv", "carbon"]).default("balanced"),
});
export const officeReportVariantLimit = 12;
export type OfficeReportVariantRequest = z.input<typeof variantSchema>;
export type OfficeReportVariant = z.output<typeof variantSchema> & { id: string; title: string };

const focusLabels = { balanced: "综合导向", npv: "净现值导向", carbon: "减碳导向" } as const;

export function resolveOfficeReportVariants(value: unknown): OfficeReportVariant[] | undefined {
  if (value === undefined) return undefined;
  const parsed = z.array(variantSchema).min(1).max(officeReportVariantLimit).safeParse(value);
  if (!parsed.success) throw new EnergyError("请为每份报告指定有效的合同口径、篇幅和导向。", 422, "ENERGY_REPORT_VARIANTS");
  const variants = parsed.data.map(variant => ({ ...variant,
    id: [variant.contractType, variant.detail, variant.focus].join("-"),
    title: `${officeContractLabels[variant.contractType]}·${variant.detail === "concise" ? "简版" : "完整版"}·${focusLabels[variant.focus]}`,
  }));
  if (new Set(variants.map(variant => variant.id)).size !== variants.length) {
    throw new EnergyError("同一批次的合同口径、篇幅和导向组合须唯一。", 422, "ENERGY_REPORT_VARIANTS");
  }
  return variants;
}

const paragraphs = new Map(officeTemplate.blocks.flatMap(block => (block.kind === "paragraph" ? [block] : block.rows.flat(2))
  .map(paragraph => [paragraph.id, paragraph] as const)));
const fieldIds = new Set(officeTemplate.fields.map(field => field.id));
export type OfficeBuildingTypePack = Readonly<EnergyBuildingType>;
const buildingPacks = energyBuildingTypes.map(pack => {
  for (const id of pack.evidenceFields) if (!fieldIds.has(id)) throw new Error(`建筑参数包字段无法定位：${id}`);
  for (const id of Object.keys(pack.sectionNotes)) if (paragraphs.get(id)?.style !== "p") throw new Error(`建筑参数包段落无法定位：${id}`);
  return pack;
});

const buildingKey = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
const packKeys = (pack: OfficeBuildingTypePack) => [pack.id, pack.label, ...pack.aliases].map(buildingKey);

export function officeReportBuildingTypes() {
  return buildingPacks.map(({ id, label }) => ({ id, label }));
}

export function resolveOfficeBuildingType(requested?: string, usage?: string): OfficeBuildingTypePack | undefined {
  if (requested !== undefined) {
    const key = typeof requested === "string" ? buildingKey(requested) : "";
    const matches = buildingPacks.filter(pack => packKeys(pack).includes(key));
    if (matches.length !== 1) throw new EnergyError("未找到建筑类型参数包，请选择报告编排列出的建筑类型。", 422, "ENERGY_REPORT_BUILDING_TYPE");
    return matches[0];
  }
  if (!usage?.trim()) return undefined;
  const key = buildingKey(usage);
  const exact = buildingPacks.find(pack => packKeys(pack).includes(key));
  if (exact) return exact;
  const matches = buildingPacks.filter(pack => packKeys(pack).some(alias => key.includes(alias)));
  return matches.length === 1 ? matches[0] : undefined;
}

export function effectiveOfficeReportBuilding(requested?: string, declared?: string, usage?: string) {
  if (requested !== undefined) return resolveOfficeBuildingType(requested);
  return buildingPacks.find(pack => pack.id === declared) ?? resolveOfficeBuildingType(undefined, usage);
}

const officeBenchmarkReferenceTables = new Set(["tBenchmarkNonHeating", "tBenchmarkPerPerson"]);
const isNonOffice = (pack?: OfficeBuildingTypePack): pack is OfficeBuildingTypePack => Boolean(pack && !pack.retainsOfficeTerms);

export function officeReportTemplateForBuilding(pack?: OfficeBuildingTypePack, checklist = false) {
  if (!isNonOffice(pack)) return officeTemplate;
  return { ...officeTemplate, title: `${pack.label}合同能源管理方案`,
    blocks: checklist ? officeTemplate.blocks.filter(block => !officeBenchmarkReferenceTables.has(block.id)) : officeTemplate.blocks };
}

function incompatibleOfficeBenchmark(values: Record<string, string>, pack?: OfficeBuildingTypePack) {
  return isNonOffice(pack) && isOfficeBenchmarkStandard(values.applicableBenchmark ?? "");
}

/** Keep the submitted benchmark in the survey; do not use its office-only thresholds in this report. */
export function officeReportCalculationInputs(values: Record<string, string>, pack?: OfficeBuildingTypePack) {
  return incompatibleOfficeBenchmark(values, pack) ? { ...values, applicableBenchmark: "" } : values;
}

export function officeReportBuildingChecks(values: Record<string, string>, pack?: OfficeBuildingTypePack): ReportReviewCheck[] {
  if (!pack) return [];
  const checks: ReportReviewCheck[] = [];
  const recorded = resolveOfficeBuildingType(undefined, values.facilityUse);
  if (recorded && recorded.id !== pack.id) checks.push({ code: "BUILDING_TYPE_CONFLICT", itemId: "facilityUse",
    location: "项目概况 · 建筑用途", message: "报告参数包与调研登记的建筑用途不一致，请核对后再正式交付。",
    expected: pack.label, actual: recorded.label });
  if (incompatibleOfficeBenchmark(values, pack)) checks.push({ code: "BUILDING_BENCHMARK_CONFLICT", itemId: "applicableBenchmark",
    location: "能耗定额对标 · 适用标准", message: "登记的党政机关定额与报告参数包不适用，请核定适用标准后再正式交付。" });
  return checks;
}

const contractSections = {
  entrusted: {
    summary: "本版按能源费用托管口径比较。托管范围、服务费及调价条件待双方确认。",
    detail: "以同一计量边界的历史账单和运维支出为基础，逐项确认托管服务范围、费用构成、价格联动、超范围责任及期满交接。",
    fees: "表2-1列示历史支出参考值。结合实际托管范围核定纳入的能源、人员与维护费用。",
    check: "签约前核定费用边界、风险承担和结算周期。",
  },
  shared: {
    summary: "本版按节能效益分享口径比较。可分享效益、分享比例及结算周期待双方确认。",
    detail: "双方先确认基线和计量边界，按运行条件修正后核算可兑现节能效益，明确投资承担、分配规则、价格变动及期满收益归属。",
    fees: "表2-1列示历史支出参考值。分享金额按确认的节能量、适用单价和分配规则核定。",
    check: "签约前确认核验方法、可分配金额及其结算依据。",
  },
} as const;

const comparisonNotes = {
  balanced: "结合投资、现金流、回收期及碳减排，按核定指标比较技术方案。",
  npv: "优先采用同一比较期、折现率及现金流口径下的全投资净现值进行比较。缺少核定现金流时，净现值待核。",
  carbon: "优先比较同一边界下按适用排放因子计算的年减碳量，交叉节能量经核验后去重。",
} as const;

const compactSections = {
  p170: "由双方核对账单、台账与现场工况，分区实施改造并完成调试、培训和运行核验。",
  p188: "照明优先采用高效 LED 原位替换。以样板实测确认照度和兼容性，符合要求的现有灯具保留。",
  p197: "施工前后按同一测点复测照度，验收数量、规格、功率及应急照明功能。",
  p224: "对既有表计联网并补齐关键点位。平台集中监测、告警和报表，采集链路按信息化及保密要求隔离。",
  p232: "竣工核验表计参数，将月度数据与账单核对，经实测核定平台作用及交叉节能量。",
  p275: "方案按表4-1组织现场核定、深化设计、安装、调试及验收，分区恢复使用并明确双方联络人。",
} as const;

const neutralBuildingText = {
  "保障院区日常办公": "保障项目正常使用",
  "保障日常办公": "保障项目正常使用",
  "办公及会议设备": "通用设备",
  "与办公网、涉密系统隔离": "与业务网、敏感系统隔离",
  "维持正常办公条件": "维持正常使用条件",
  "白天办公及空调用电": "日间主要用能设备",
  "办公照明质量": "照明质量",
  "办公室和会议室": "各实际功能区",
  "非办公时段、双休日及假期": "现场确认的低干扰作业时段",
  "非办公时段": "非使用时段",
  "影响正常办公": "影响正常使用",
  "典型办公室": "代表性功能区",
  "办公安排": "使用安排",
  "办公家具": "家具和设施",
  "办公设备存在待机耗电": "应核查通用设备的待机耗电",
  "普通办公、值班和连续运行回路": "常规、值班和连续运行回路",
  "全部办公用电": "全部设备用电",
  "按办公日历": "按实际运行日历",
  "加班可申请延时": "延时使用按项目管理规则执行",
  "避开会议和值班时段": "避开需保障连续使用的时段",
  "作业干扰办公": "作业干扰正常使用",
  "结合业主单位实际情况，我方将协助开展节约型公共机构示范单位创建，参与绿色低碳公共机构遴选，并结合主管部门有关要求，推进零碳公共机构建设。": "可结合业主单位实际情况和适用主管部门要求，完善节能运行评价及持续改进安排。",
} as const;
const adaptableSections = new Set(["p121", "p142", "p147", "p155", "p170", "p188", "p197", "p202", "p224", "p232", "p257", "p275", "p277", "p279", "p283",
  "t4-r3-c0-p0", "t13-r3-c1-p0", "t13-r5-c1-p0", "t18-r2-c1-p0"]);

export function officeBuildingProse(id: string, text: string, pack?: OfficeBuildingTypePack) {
  return isNonOffice(pack) && adaptableSections.has(id) ? Object.entries(neutralBuildingText)
    .reduce((value, [old, replacement]) => value.replaceAll(old, replacement), text) : text;
}

export function officeReportVariantEdits(state: Pick<EnergyState, "values" | "edits" | "outline">,
  variant?: OfficeReportVariant, pack?: OfficeBuildingTypePack, options: { audit?: boolean; anchors?: OfficeReportAnchorPack } = {}): Record<string, EnergyParagraphEdit> {
  const changes: Record<string, EnergyParagraphEdit> = {};
  const removed = new Set(state.outline?.removed);
  const read = (id: string) => changes[id] ?? state.edits[id] ?? paragraphs.get(id)?.parts;
  function append(id: string, text: string | EnergyParagraphPart[]) {
    const existing = read(id);
    if (removed.has(id) || existing === undefined) return;
    const suffix = typeof text === "string" ? [`\n\n${text}`] : ["\n\n", ...text];
    changes[id] = typeof existing === "string" && typeof text === "string" ? existing + suffix[0]
      : [...(typeof existing === "string" ? [existing] : existing), ...suffix];
  }
  if (variant) {
    const contract = contractSections[variant.contractType];
    const detailed = variant.detail === "full";
    const facts = options.anchors?.facts;
    changes.p5 = `（${variant.title}）`;
    changes.p169 = contract.summary + (detailed ? contract.detail : "");
    if (facts ? facts.contractMode?.status === "confirmed" : state.values.contractMode?.trim()) {
      changes.p169 = [changes.p169, "项目资料记录的合同模式为", { field: "contractMode" }, "。"];
    }
    changes.p175 = contract.fees;
    changes.p176 = "表2-1  历史支出参考";
    if (options.audit) {
      append("p177", contract.check);
      append("p265", "技术比选中的全投资、资本金现金流沿用业主自投测算假设。合同各方现金流待合同条件确认后另行核定。");
    } else {
      changes.p177 = `注：${contract.check}`;
      if (variant.contractType === "entrusted" && facts?.serviceFee?.status === "calculated") {
        changes.p175 = [contract.fees, "同口径的历史支出测算参考年额为", { field: "serviceFee" }, "元。"];
      }
      if (variant.contractType === "shared" && facts?.sharedBenefit?.status === "confirmed" && facts.companySharePct?.status === "confirmed"
        && facts.serviceCompanyBenefit?.status === "calculated" && facts.ownerBenefit?.status === "calculated") {
        changes.p175 = [contract.fees, "按项目录入的可分享节能效益", { field: "sharedBenefit" }, "元和服务方比例", { field: "companySharePct" },
          "%，测算服务方收益", { field: "serviceCompanyBenefit" }, "元、业主收益", { field: "ownerBenefit" }, "元。"];
      }
      append("p259", comparisonNotes[variant.focus]);
      if (!detailed) {
        for (const [id, content] of Object.entries(compactSections)) {
          if (!removed.has(id) && state.edits[id] === undefined && paragraphs.has(id)) changes[id] = content;
        }
      }
    }
  }
  if (isNonOffice(pack)) {
    if (!removed.has("p4") && state.edits.p4 === undefined) changes.p4 = `${pack.label}合同能源管理项目技术服务方案`;
    for (const id of adaptableSections) {
      const existing = read(id);
      if (removed.has(id) || existing === undefined) continue;
      const revised = typeof existing === "string" ? officeBuildingProse(id, existing, pack) : existing.map(part =>
        typeof part === "string" ? officeBuildingProse(id, part, pack) : part);
      if (typeof existing === "string" ? revised !== existing : !existing.every((part, index) => part === revised[index])) changes[id] = revised;
    }
    if (!options.audit) {
      if (state.edits.p160 === undefined) changes.p160 = ["本项目位于", { field: "projectAddress" }, "，总建筑面积", { field: "buildingArea" }, "㎡。按项目所在地、实际建筑用途和适用标准确定定额口径。",
        ...(!incompatibleOfficeBenchmark(state.values, pack) ? ["适用标准及条文为", { field: "applicableBenchmark" } as const, "。"] : []), "定额值与现状值对比见表1-10、表1-11。"];
      if (state.edits.p162 === undefined) changes.p162 = "注：比较阈值依核定的适用标准填写。气候区、供暖类型、用能边界及修正口径须与所用标准一致。";
      if (state.edits.p163 === undefined) changes.p163 = ["现状按", { field: "baselineYearUsed" }, "年、同口径建筑面积", { field: "buildingArea" }, "㎡和用能人数", { field: "occupants" },
        "人计算。人均综合能耗为", { field: "perPersonEnergy" }, "kgce/人，单位面积非供暖能耗为", { field: "noHeatEnergyIntensity" },
        "kgce/㎡。如适用标准规定修正，按项目核定的参数计算后再作比较。"];
      if (state.edits.p165 === undefined) changes.p165 = "注：人均指标的用量边界、人数和修正方法按适用标准执行。供热量按费用估算时按表1-7列明依据，并在实施前建立实测基线。";
    }
  }
  for (const [id, note] of Object.entries(pack?.sectionNotes ?? {})) append(id, note);
  const pendingBuildingChecks = officeReportBuildingChecks(state.values, pack);
  if (pendingBuildingChecks.length) append("p99", pendingBuildingChecks.map(issue => issue.message).join(""));
  const specialty = [...pack?.fields ?? [], ...pack?.ratios ?? []].flatMap(({ id, label, unit }): EnergyParagraphPart[] => {
    const fact = options.anchors?.facts[id];
    if (!fact || fact.value === null || fact.status === "conflict") return [];
    return [label + (fact.status === "estimated" ? "按参考值为" : "为"), { field: id }, (unit ?? "") + "。"];
  });
  if (specialty.length) append("p99", specialty);
  return changes;
}

export function officeReportEdition(state: EnergyState, variant?: OfficeReportVariant, pack?: OfficeBuildingTypePack,
  options: { audit?: boolean; anchors?: OfficeReportAnchorPack } = {}): EnergyState {
  if (!variant && !pack) return state;
  const edits = { ...state.edits, ...officeReportVariantEdits(state, variant, pack, options) };
  const outline = isNonOffice(pack) ? { added: state.outline?.added ?? [],
    removed: [...new Set([...(state.outline?.removed ?? []), ...officeBenchmarkReferenceTables])] } : state.outline;
  return { ...state, edits, outline };
}

export function officeReportBuildingInstruction(request: string, pack?: OfficeBuildingTypePack) {
  return !pack ? request : request + `按${pack.label}参数包组织核验项，具体用途按资料填写。没有资料依据时，参数包类别不作为项目现状。`;
}

export async function runOfficeReportVariants<Facts, Output>(variants: readonly OfficeReportVariant[], anchors: Facts,
  render: (variant: OfficeReportVariant, anchors: Facts) => Promise<Output>): Promise<Output[]> {
  const results = await Promise.allSettled(variants.map(async variant => render(variant, anchors)));
  return results.map(result => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}
