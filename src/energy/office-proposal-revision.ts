import { officePvDefaults } from "./office-pv.js";
import { defaultLightingInstallationUnitCost } from "./office-fields.js";
import type { EnergyParagraphPart } from "./types.js";

const retiredParagraphAnchors = new Map([
  ["p136", "p135"],
  ["p137", "p135"],
  ["p162", "t9"],
  ["p165", "t10"],
  ["p167", "p169"],
  ["p168", "p169"],
  ["p171", "p170"],
  ["p172", "p170"],
  ["p173", "p170"],
  ["p174", "p175"],
  ["p178", "p175"],
  ["p179", "p175"],
  ["p180", "p175"],
  ["p181", "p175"],
]);
export const retiredOfficeProposalParagraphs: ReadonlySet<string> = new Set(retiredParagraphAnchors.keys());
export const officeCooperationFeeRows: ReadonlySet<number> = new Set([0, 1, 4, 5, 7]);
export const officeWaterTargetTableCells: ReadonlySet<string> = new Set(["t8-r2-c3-p0", "t8-r2-c4-p0", "t8-r8-c3-p0"]);

export function currentOfficeProposalAnchor(id: string): string {
  const feeRow = /^t11-r(\d+)-c\d+-p\d+$/u.exec(id);
  return retiredParagraphAnchors.get(id) ?? (feeRow && !officeCooperationFeeRows.has(Number(feeRow[1])) ? "t11" : id);
}

export const officeCooperationParagraphs: ReadonlySet<string> = new Set(Array.from({ length: 15 }, (_, index) => `p${167 + index}`));
export const officeCooperationReferences: ReadonlySet<string> = new Set(["p241", "p271", "p285"]);
export const officeCooperationInputs: ReadonlySet<string> = new Set([
  "contractYears", "serviceStaff", "historyYear1", "historyYear2", "historyYear3",
  ...[1, 2, 3].flatMap(index => [`historyElectricityCost${index}`, `historyWaterCost${index}`, `historySalary${index}`]),
  "historyRepair2", "historyRepair3",
]);

export const officeCooperationInputFallbacks: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  p169: {
    contractMode: "能源费用及运维托管模式",
    paymentMode: "甲方按约定向我方支付托管费用，由我方承担托管范围内的水电费用、人员及维修支出",
    assetTransferMode: "期满后改造设备及系统无偿移交甲方，后续节能收益归甲方所有",
  },
  p175: { serviceExclusions: "汽油费用及供热费用" },
  p177: { serviceExclusions: "汽油费用和供热费用" },
};

export const officeCoalNoteFields = ["heatCoalFactor", "gasCoalFactor"] as const;
export const officeBaselineNoteFields = ["baselineCoal", "baselineCarbon"] as const;
export const officeBenchmarkDeductionFields = ["heatingElectricityKwh", "heatingGasM3", "heatingDeductionCoal"] as const;
export const officePhotovoltaicInvestmentParagraph = "p307";
export const officePvYieldInputs: ReadonlySet<string> = new Set([
  "solarAnnualElectricityKwh", "solarDaytimeLoadPct", "solarTargetDaytimeCoveragePct", "solarMountType",
  "solarEquivalentHours", "solarSelfUsePct", "solarPanelWp", "solarPanelSurfaceArea", "roofType", "solarGroundArea", "solarWallArea",
  "solarRoofCapacityKw", "solarGroundCapacityKw", "solarWallCapacityKw", "solarRoofUnitCost", "solarGroundUnitCost", "solarWallUnitCost",
]);
export const officeHeatingForecastInputs: ReadonlySet<string> = new Set([
  "heatControlCount", "heatValveCount", "heatUltrasonicCount", "heatAdjustedBuildings", "heatingLocation", "heatingTargetPct",
]);
export const officeTransformerRouteInputs: ReadonlySet<string> = new Set([
  "transformerOldModel", "transformerNewModel", "transformerCapacity", "transformerActualKva", "transformerOldIdleW", "transformerNewIdleW", "transformerOldLoadW", "transformerNewLoadW",
  "transformerRefLoadPct", "transformerHours", "transformerAuditSavingKwh", "transformerAuditElectricityPrice",
]);

export const transformerUnitBasisParts: EnergyParagraphPart[] = [
  "改造设备原型号为", { field: "transformerOldModel" }, "，拟选型号为", { field: "transformerNewModel" },
  "。单台额定容量为", { field: "transformerCapacity" }, "kVA，单台实际负载取", { field: "transformerActualKva" },
  "kVA，测算采用的单台等效负载率为", { field: "transformerLoadUsedPct" },
  "%。按相同工况更换", { field: "transformerRetrofitCount" }, "台，同型设备的年损耗和节电量按更换台数汇总。",
];
export const transformerTableNoteParts: EnergyParagraphPart[] = [
  "表中变压器由", { field: "transformerOldModel" }, "更换为", { field: "transformerNewModel" },
  "，按单台损耗和单台负载计算，再按更换台数汇总。",
];
const paragraphSlots = (parts: EnergyParagraphPart[]) => parts.map(part =>
  typeof part === "string" ? part : part.field === "transformerLoadUsedPct" ? "【（自动计算）】" : "【】").join("");

export function officeBenchmarkDeductionText(electricity: string, gas: string, coal: string): string {
  return `基准年用电、用气中应扣除的供暖专用电量为${electricity}kWh、供暖天然气量为${gas}m³，折标煤扣除量为${coal}tce。`
    + "各项用量按同口径系数折标煤，合计后除以1,000换算为tce。DB41/T 1960.1—2020 表B.1的电力、天然气参考系数分别为0.1229 kgce/kWh和1.2143 kgce/m³。"
    + "供暖专用电量按项目统计口径，以分表或运行记录核实。市政供热单列，已从非供暖能耗统计边界排除。确认无对应扣除项时填0，用量待核时留空。";
}

const officeEffectsText = "预计改造后，结合节能量与光伏发电量综合计算，年外购电量减少约【（自动计算）】万千瓦时；节水率目标为【节水率目标】%；年综合能耗下降约【（自动计算）】%，年碳排放下降约【（自动计算）】%。\n\n"
  + "项目实施后，将进一步完善能源计量、运行管理和节能成效评价体系。结合业主单位实际情况，我方将协助开展节约型公共机构示范单位创建，参与绿色低碳公共机构遴选，并结合主管部门有关要求，推进零碳公共机构建设。";
const rainPaybackNote = "雨水回收期为设计估算，取雨水回收投资除以基准年用水量、设计节水率与测算水价的乘积。供热回收期按合同核定的年净节热费测算。";
const heatSubtotalNote = "表内供暖气候补偿年节热量取第3.5.4节测算结果。供热量按费用折算时，节热合计列示初算值，待核定同一计量边界的实测供热量后更新。";
const waterHeatingEffectsNote = heatSubtotalNote + "雨水回收年节水量按基准年用水量乘设计节水率计列。" + rainPaybackNote;
const rainDesignForecast = "按上述设计节水率测算，预计年节水量为";

export function reviseRainDesignForecastText(text: string): string {
  return text.replace(/按(?:有效回用量和可替代自来水需求估算[，,]?预计年节水量为|可回用量和替代需求预计年节水约)/gu, rainDesignForecast);
}

export function reviseEffectForecastNote(text: string): string {
  return text.replace("变化率按同口径基准值计算，基准值为零或待核时用“—”表示并说明。",
    "变化率按同口径基准值计算。变压器购电计量边界或供热实测基线待核时，有计算依据的预测值标为初算。");
}

export function reviseWaterHeatingEffectsNote(text: string): string {
  return text.replace("表内供热“初算”取第3.5.4节，核定同一计量边界的实测供热基线后计入分项合计。雨水实际年节水量按有效雨水回用量和可替代自来水需求核定。雨水和供热回收期分别按可兑现的年净节水费和合同核定的年净节热费测算。", waterHeatingEffectsNote)
    .replace("表内供暖气候补偿年节热量取第3.5.4节测算结果，按同一计量边界实测供热基线核定后纳入节热合计。", heatSubtotalNote)
    .replace("水费和热费按第3.3节、第3.5节核定。", "雨水节约水费按第3.3节设计节水率估算，热费按第3.5节核定。")
    .replace("雨水和供热回收期分别按可兑现的年净节水费和合同核定的年净节热费测算。", rainPaybackNote)
    .replace(/(?<!其余措施)静态投资回收期(?=＝分项投资|按分项投资)/u, "其余措施静态投资回收期");
}
export const officeRainDesignCostParts: EnergyParagraphPart[] = [
  "雨水回收预计年节水量＝基准年用水量", { field: "baselineWater" }, "m³/年×设计节水率",
  { field: "proposalWaterTargetPct" }, "%＝", { field: "proposalTargetWaterSaving" }, "m³/年。",
  "预计年节约水费＝", { field: "proposalTargetWaterSaving" }, "m³/年×测算水价",
  { field: "basisWaterPrice" }, "元/m³＝", { field: "rainDesignSavingCost" }, "元/年。",
];
export const officeAnnualCostParts: EnergyParagraphPart[] = [
  "\n\n预计年节约电费", { field: "annualElectricitySavingCost" }, "元，年节约热费", { field: "annualHeatSavingCost" }, "元。", ...officeRainDesignCostParts,
];
export const officeAnnualCostFields = officeAnnualCostParts.flatMap(part => typeof part === "string" ? [] : [part.field]);
const officeBenchmarkText = "以【（自动计算）】年为现状基准，按院区建筑面积【建筑面积】㎡、用能人数【用能人数】人计算。电量取【（自动计算）】kWh，汽油取【（自动计算）】L，基准供热量为【（自动计算）】GJ。\n\n"
  + "人均综合能耗按电力、供热和燃料折标煤合计除以用能人数。单位面积非供暖能耗按扣除供暖及交通工具用能后的能耗除以同范围建筑面积。"
  + officeBenchmarkDeductionText("【应扣供暖专用电量】", "【应扣供暖天然气量】", "【（自动计算）】")
  + "现状人均综合能耗初算为【（自动计算）】kgce/人，单位面积非供暖能耗初算为【（自动计算）】kgce/㎡。对标结论见表1-10、表1-11。\n\n"
  + "面积指标依据实际年使用时间、人员密度修正。测算采用的年使用时间为【实际年使用时间】h，人员密度修正系数为【（自动计算）】，现状修正值约为【（自动计算）】kgce/㎡。依据面积台账、日平均用能人数及运行记录核定统计范围和修正参数，并以同范围实测热量更新供热参数。";

export function reviseOfficeCoalNote(text: string, heat: string, gas: string): string {
  return text.replace(/(?:将\s*)?供热\s*和\s*燃料\s*分别按[^。！？\r\n]*?折算/u,
    `将供热和燃气分别按${heat} kgce/GJ、${gas} kgce/m³折算`);
}

export const officeRainwaterParagraphText = {
  p211: "基准年用水【（自动计算）】m³，其中绿化浇灌用水【】m³，占【（自动计算）】%。结合现有回用设施和用水记录，确定适宜采用雨水回用的用途。",
  p215: "本项目拟配置【雨水回收设备总套数】套室外耐候 PE 回收桶，单套公称容积【】m³，公称总容积【（自动计算）】m³。设备结合雨水立管位置、通行与维护条件布置，设置承重基础、固定及防倾覆措施，桶盖密闭并设防虫网、溢流、排空和检修口。优先采用重力取水，需增压时另核设备配置及辅助电耗。",
  p217: "设计节水目标为【节水率】%。基准年用水量取表1-3同范围数据，乘以设计节水率后，预计年节水【（自动计算）】m³。预计年节约水费按设计节水量乘以测算水价计算。雨水回收投资【（自动计算）】元。回用量单独计量，按月与总表和用水记录核对。",
};

const proposalTextRevisions = new Map<string, (text: string) => string>([
  ["p99", text => text.replace("供配电系统配置", "院区供配电系统配置")],
  ["t0-r8-c1-p0", () => "院区在役【变压器数量】台，型号为【变压器型号】，总容量【变压器总容量】kVA"],
  ["p110", text => text.replace("第1.2.7节和第2章", "第2章")],
  ["p114", text => reviseOfficeCoalNote(text, "【热力折标准煤系数】", "【燃气折标准煤系数】")],
  ["p125", text => text.replace(/(?:基准年)?人均(?:年)?生活用水量(?:\s*待核\s*[:：；;，,。]|[^。；！？\r\n]*?(?:[，,](?!\d)|[。；;]|$))\s*/gu, "")],
  ["p127", text => text.replace(/，年生活用水量除以[^。]*人均(?:年)?生活用水量/u, "")],
  ["p140", text => text.replace(/[,，]\s*取自第\s*1\.2\.5\s*节/u, "")
    .replace(/按适用情况对应第\s*3\.5\s*节[。；;]?\s*/gu, "")],
  ["p141", text => text.replace(/按适用情况对应第\s*3\.1\s*节[。；;]?\s*/gu, "")],
  ["p142", text => text.replace(/按适用情况对应第\s*3\.4\s*节或第\s*3\.7\s*节[。；;]?\s*/gu, "")],
  ["p143", text => text.replace(/[,，]\s*其中绿化用水[^。；！？\r\n]*?m[³3]/gu, "")
    .replace(/按适用情况对应第\s*3\.3\s*节[。；;]?\s*/gu, "")],
  ["p145", text => text.replace(/第\s*1\.1\s*节列有变压器[^。；！？\r\n]*?台\s*[,，]\s*总容量[^。；！？\r\n]*?kVA[。；;]?\s*/gu, "")
    .replace(/措施按适用情况见第\s*3\.6\s*节和第\s*3\.4\s*节[。；;]?\s*/gu, "")],
  ["p147", text => text.replace(/\s*项目\s*另有\s*适用目标时\s*[,，]\s*依据[^。！？]*[。！？]?\s*/gu, "")
    .replace(/\s*下列项目预测值按第\s*3[.．]\s*8\s*节测算\s*[,，]\s*并在表\s*1\s*[-－—–]\s*9\s*与适用目标对照[。.]?\s*/gu, "")],
  ["p155", () => officeEffectsText],
  ["p157", reviseEffectForecastNote],
  ["t8-r2-c4-p0", () => "【（自动计算）目标节水率__%】"],
  ["p163", () => officeBenchmarkText],
  ["p169", () => "本项目采用【合同模式】，由我方投资实施节能改造，并开展托管范围内的能源管理和运行维护。年度托管费按【（自动计算）】万元计算，包括电费及自来水费【（自动计算）】万元、水电班组工资福利费用【（自动计算）】万元、水电维修费用【（自动计算）】万元。【合同付费方式】。托管期限为【托管期限】年，【期满资产处置方式】。"],
  ["p170", () => "我方根据院区历年电费、水费和热费账单、建筑面积与人员信息、设备台账、屋面及配电图纸，结合现场设备清点和运行调查，完成改造方案深化、设备采购安装、系统调试、运行维护及人员培训。实施中分栋组织施工，衔接屋面使用、供电接入和换热站调节，保障院区日常办公；投运后持续跟踪用能和设备状态，按约定周期核算节能效果。"],
  ["p175", () => "电费及自来水费依据能源审计报告【第一统计年】—【第三统计年】年账单费用平均值，分别为【（自动计算）】元/年和【（自动计算）】元/年，合计【（自动计算）】元/年，本方案取【（自动计算）】万元/年；水电班组工资福利费用按【第一统计年】—【第三统计年】年平均值【（自动计算）】元/年计列，对应【托管运维人数】人；水电维修费用按【第二统计年】—【第三统计年】年平均值【（自动计算）】元/年计列。上述取值合计【（自动计算）】万元/年，不含【托管费不包含费用】；供热气候补偿形成的核定节能效益按第3.5节另行结算。"],
  ["p177", () => "注：电费及自来水费按账单年均合计四舍五入至百元计取。各项占比按该项计取金额除以年度托管费计算。不含【托管费不包含费用】。"],
  ["p144", text => text.replace("屋面利用现状、结构条件及接入点负荷", "拟铺设场地现状、建设条件及接入点负荷")
    .replace("第3.2.1节拟布置光伏的屋面面积为", "第3.2.1节列示各场地条件，采用屋顶铺设时，可利用屋面面积为")],
  ["p150", text => text.replace("屋面分布式光伏发电建设", "分布式光伏发电建设")],
  ["p193", () => "照明投资估算＝∑（各类灯具改造数量×含税单价）＋安装及配套费用。安装及配套费用按改造灯具数量合计乘以单盏安装及配套费计算，"
    + `默认${defaultLightingInstallationUnitCost}元/盏（支）。本方案灯具设备投资为【（自动计算）】元，单盏安装及配套费取【（自动计算）】元/盏（支），`
    + "安装及配套费用为【（自动计算）】元，照明投资估算合计【（自动计算）】元。"],
  ["p195", text => text.replace("核定表3-1各类灯具年等效运行小时。", "核定表3-1各类灯具年等效运行小时。改造范围基准用电量优先取改造回路计量值。缺少单独计量时，可用基准年照明用电量除以台账原总功率，折算共同运行小时，再乘以改造范围的原总功率估算。")],
  ["p198", () => "3.2 分布式光伏"],
  ["p199", () => "3.2.1 布置场地与接入条件"],
  ["p200", () => "项目范围内共有建筑【N】栋，拟铺设位置为【拟布置场地】。按项目条件选择屋顶、地面、建筑墙面铺设方式，可组合采用。各接入点可开放容量及分时负荷见【配电系统资料】。\n\n"
    + "屋顶铺设可利用面积约【】㎡，核对屋面结构、承载力、防水、遮挡和检修通道。地面铺设可利用面积约【】㎡，核对用地、地形、地基、排水及与既有管线的间距。建筑墙面铺设可利用面积约【】㎡，核对立面朝向、遮挡、主体结构和锚固条件，预留门窗、消防和检修空间。"],
  ["p202", text => text + "\n\n屋顶按屋面类型选择机械固定或配重支架，并处理结构连接和防水。地面按地质、排水和行列遮挡条件选择基础与支架，组织线缆敷设。建筑墙面采用与主体结构可靠连接的附墙系统，核验风荷载、锚固、防坠和防水排水节点。采用建筑光伏一体化时，按立面或幕墙系统核定围护功能、构造做法和报价。不同朝向或遮挡条件的组串按电气设计分路。"],
  ["p204", text => text.replace("光伏拟装容量【】kWp，初选【】块【】Wp组件", "光伏估算装机容量为【（自动计算）】kWp，按容量和单块功率换算并向上取整，初配【（自动计算）】块【】Wp组件")
    .replace("既有屋顶加装前", "采用既有屋顶加装方案时，")
    + "工程量按屋顶、地面和建筑墙面分区统计，分别列明支架、基础或锚固以及相应配套工程。"],
  ["p206", () => "光伏测算采用年均用电量【（自动计算）】kWh。白天用电占比按【白天用电占比】%，目标白天用电覆盖率按【目标白天用电覆盖率】%，两者与年均用电量相乘得到目标年自用电量。未分场地填写装机容量时，按目标年自用电量除以年等效满发小时【光伏年等效利用小时数】h与光伏自用率【光伏自用率】%的乘积推算。分场地填写时按各处容量汇总。估算装机容量为【（自动计算）】kWp。"
    + "铺设方式为【（自动计算）】，光伏综合单价为【（自动计算）】元/Wp。各铺设方式分别计价后汇总，光伏投资估算为【（自动计算）】万元。"
    + "预计年可发电量为【（自动计算）】kWh，即【（自动计算）】万kWh，约占测算年均用电量的【（自动计算）】%。6—9月月均用电约【（自动计算）】万kWh，实际消纳能力按逐时负荷复核。系统按自发自用方式运行，预计全年自用电量约【（自动计算）】万kWh，限发电量约【（自动计算）】万kWh。"
    + "实际发电量、自用电量及减少购电量按同期负荷与计量结果核算。组件板面约【光伏组件总板面面积】㎡，布置需预留排间距、消防和检修通道。屋顶方案由结构专业逐栋核验【屋面结构形式】及支承条件。地面与建筑墙面方案按场地条件复核基础、锚固及运行维护条件。组合铺设时，按不同场地的朝向、倾角、遮挡和辐照条件模拟发电，核定项目等效利用小时和自用率。电气专业根据各接入点的分时负荷和可开放容量完成接入设计。"],
  ["p208", text => text.replace("按屋面分区组织", "按铺设场地分区组织").replace("定期检查支架、防水节点及电气连接", "定期检查支架、电气连接和适用的防水节点")
    + "屋顶检查防水恢复、支承和荷载控制。地面检查基础、排水、线缆及检修通道。建筑墙面检查锚固、防坠、防水收口和立面检修条件。"],
  [officePhotovoltaicInvestmentParagraph, () => "分项投资按各铺设方式的直流装机容量和含税综合单价计算。分场地填写正数容量时，应录入同口径的分项报价，缺少单价则该项投资待核。"
    + `沿用原单一场地自动推算方式时，屋顶和地面可分别按${officePvDefaults.roofUnitCost}元/Wp和${officePvDefaults.groundUnitCost}元/Wp初算。`
    + "共用的逆变、配电和接入工程在各分项中只计一次。\n\n"
    + "屋顶铺设投资＝屋顶装机容量（kWp）×屋顶含税综合单价（元/Wp）×1,000。容量【（自动计算）】kWp，综合单价【（自动计算）】元/Wp，投资【（自动计算）】元。报价应核对组件、屋顶支架、固定、防水恢复及配套安装。\n\n"
    + "地面铺设投资＝地面装机容量（kWp）×地面含税综合单价（元/Wp）×1,000。容量【（自动计算）】kWp，综合单价【（自动计算）】元/Wp，投资【（自动计算）】元。报价应核对组件、地面支架、基础及排水、线缆敷设等配套工程。\n\n"
    + "建筑墙面铺设投资＝墙面装机容量（kWp）×墙面含税综合单价（元/Wp）×1,000。容量【（自动计算）】kWp，综合单价【（自动计算）】元/Wp，投资【（自动计算）】元。单价按附墙支架或建筑光伏一体化方案的项目报价核定，并核对锚固、防水收口和高处安装。\n\n"
    + "计入方案的光伏投资合计【（自动计算）】元，汇入表3-3、表3-4和投资运营测算。"],
  ["p211", () => officeRainwaterParagraphText.p211],
  ["p215", () => officeRainwaterParagraphText.p215],
  ["p217", () => officeRainwaterParagraphText.p217],
  ["p226", text => text.replace("平台投资【】",
    "本地软件、边缘主机及 UPS、采集网关、新增照明代表回路电表、用水计量补点和通信线缆分别按工程量乘以对应含税单价，六项金额合计为平台投资【（自动计算）】")],
  ["t11-r1-c0-p0", () => "电费及自来水费"],
  ["t11-r1-c1-p0", () => "三年平均年电费与水费合计【（自动计算）】元，四舍五入至百元"],
  ["t11-r4-c1-p0", () => "三个统计年度的水电班组工资及福利平均值，对应【托管运维人数】人"],
  ["t11-r5-c1-p0", () => "表1-8所列最近两个统计年度的水电维修费用平均值"],
  ["t11-r7-c1-p0", () => "上述三项计取金额之和"],
  ["t11-r7-c3-p0", () => "【（自动计算）】"],
  ["p237", text => text + "\n\n调试确认冷端室外温度【气候补偿冷端室外温度】℃、目标供水温度【气候补偿冷端供水温度】℃，以及暖端室外温度【气候补偿暖端室外温度】℃、目标供水温度【气候补偿暖端供水温度】℃。室外温度为【待测算室外温度】℃时，目标供水温度为【（自动计算）】℃。"],
  ["p241", () => "供热气候补偿改造投资按【（自动计算）】万元计列，涵盖【气候补偿主控柜数量】套主控柜、【电动调节阀数量】套调节阀、【超声波热量表数量】套热量表、温度及压力测点、线缆、安装与局部保温、【调试平衡的建筑数量】栋支路调试及整定培训。设备和施工明细在本项总投资内深化核定。\n\n"
    + "【采暖季分析地区】采暖季室外温度随天气变化，初冬、末冬及白天回暖时的供热需求低于严寒时段。控制器按室外温度降低供水设定值，并结合代表房间室温调小一次侧阀门，减少过量供热。预计节热率约为【供暖目标节热率】%，以基准年供热量【（自动计算）】GJ初算，年节热量为【（自动计算）】GJ，改造后约【（自动计算）】GJ，年节约标准煤【（自动计算）】tce、减少碳排放【（自动计算）】tCO₂。实施前建立热量计量基线，运行后按气象、供暖面积和使用时长修正，并核对室温。核定年节热量为【（自动计算）】GJ，取同计量边界下修正后的实测基线与报告期热表读数之差。热费结算按合同计费口径核定。"],
  ["p246", text => text.replace("拟更换设备为", "改造范围为") + paragraphSlots(transformerUnitBasisParts)],
  ["p248", () => "原设备型号为【原变压器型号】，拟选【拟选变压器型号】。该系列采用高牌号取向硅钢与全斜接缝无冲孔铁芯结构，降低空载损耗；绕组采用低电阻率无氧铜并优化辐向尺寸与绝缘结构，抑制涡流及邻近效应损耗。更换前后单台损耗参数按能源审计报告测算取值，空载损耗由【原变压器空载损耗】W降至【新变压器空载损耗】W，额定负载损耗由【原变压器额定负载损耗】W降至【新变压器额定负载损耗】W。"
    + "按参考负载率【变压器底稿复算参考负载率】%、年带电【变压器年带电时间】h复算，年损耗电量由约【（自动计算）】kWh降至约【（自动计算）】kWh，年节电量约【（自动计算）】kWh，其中空载损耗下降贡献约【（自动计算）】kWh、负载损耗下降贡献约【（自动计算）】kWh。"
    + "能源审计报告载明单台年节电量约【能源审计报告载明的变压器年节电量】kWh，按更换台数合计约【（自动计算）】kWh。按该合计节电量及综合到户电价【变压器审计效益初估综合到户电价】元/kWh初估，年节约电费约【（自动计算）】元，折合【（自动计算）】万元，年节约标准煤约【（自动计算）】tce、减少二氧化碳排放约【（自动计算）】tCO₂。项目效益汇总按核定负载及购电计量边界确认。"],
  ["p250", text => "本项将【原变压器型号】更换为【拟选变压器型号】，按【更换台数】台计列。" + text.replace("改造前后主要损耗参数", "改造前后单台损耗参数").replace("购置、运输、安装和试验调试费用预计为【】元。",
    "本项投资按核定的改造总额计列，为【（自动计算）】元，费用包含设备购置、运输、安装及试验调试。")],
  ["p252", () => "采用第3.6.2节的设备损耗参数，按单台参考负载率【变压器底稿复算参考负载率】%、年带电【变压器年带电时间】h复算。原、新变压器年损耗电量按更换台数合计分别约为【（自动计算）】kWh和【（自动计算）】kWh，其中空载损耗下降贡献约【（自动计算）】kWh、负载损耗下降贡献约【（自动计算）】kWh。按审计单台节电量与更换台数计算，年节电量合计为【（自动计算）】kWh，按参考工况复算年节电量约为【（自动计算）】kWh，审计值与复算值的差额为【（自动计算）】kWh。\n\n"
    + "实际负载按同一台原变压器填写，汇总采用的核定等效负载率为【（自动计算）】%，购电计量边界核定结论为【（自动计算）】。纳入项目汇总的年节电量为【（自动计算）】kWh，按同口径折算年节约标准煤【（自动计算）】tce、年减排【（自动计算）】tCO₂、年节约电费【（自动计算）】元。"],
  ["p257", text => text + "分布式光伏投资估算为【（自动计算）】元，按第3.2.4节测算，计入表3-3和表3-4。"],
  ["p261", text => text.replace("未核定的投资仍为待填。基本预备费和总投资随已核定金额更新，占比按总投资计算。",
    "照明、光伏、雨水回收、能源监测平台和供暖气候补偿投资分别引用第3.1.3节、第3.2.4节、第3.3.4节、第3.4.3节和第3.5.4节测算结果。变压器改造投资取第3.6.3节的核定总额。分项投资待核时，相关合计、基本预备费、占比及回收期随之待核。")],
  ["p264", text => "注：照明与光伏预计年减少外购电小计【（自动计算）】kWh，年电力减排小计【（自动计算）】tCO₂。变压器损耗须核对是否纳入【（自动计算）】年购电基线。"
    + paragraphSlots(transformerTableNoteParts) + waterHeatingEffectsNote + reviseWaterHeatingEffectsNote(text.replace(/^注：/u, ""))
    + officeAnnualCostParts.map(part => typeof part === "string" ? part : "【（自动计算）】").join("")],
  ["p265", text => text + "以【（自动计算）】年为基准，改造范围照明用电量为【（自动计算）】kWh，改造前总功率为【（自动计算）】kW，共同年等效运行时长为【（自动计算）】h。"
    + "改造后总功率【（自动计算）】kW，功率差【（自动计算）】kW，预计年节电【（自动计算）】kWh。按【（自动计算）】kgce/kWh计算年节约标准煤【（自动计算）】tce，电力碳排放因子为【】kgCO₂/kWh。"],
  ["p266", text => text.replace("屋顶分布式光伏", "分布式光伏").replace("投资【】", "投资【（自动计算）】")
    + "以【（自动计算）】块、每块【】Wp组件计，组件标称直流容量合计为【（自动计算）】kWp。按估算装机容量和年等效满发【】h计算，预计年发电量【（自动计算）】kWh。按【】%自用率测算，年自用并替代外购电【（自动计算）】kWh，电力碳排放因子为【】kgCO₂/kWh。"],
  ["p267", () => "（3）雨水回收节水投资【（自动计算）】元。设计节水率为【节水率】%，以【（自动计算）】年用水【（自动计算）】m³计，目标节水量为【（自动计算）】m³/年。"
    + `【雨水回收设备总套数】套装置的公称总储水容积为【（自动计算）】m³。${rainDesignForecast}【（自动计算）】m³，预计节水率为【（自动计算）】%。`],
  ["p268", text => text.replace("投资【】", "投资【（自动计算）】")],
  ["p269", text => text.replace("投资【】", "投资【（自动计算）】")
    + "基准供热量【（自动计算）】GJ，设计节热率【】%，预计改造后供热量【（自动计算）】GJ，年节约标准煤【（自动计算）】tce。热力折标煤系数为【】kgce/GJ，碳排放因子为【】kgCO₂/GJ。供热基线按费用折算时，测算值作为初算，核定以同范围实测热量为准。"],
  ["p270", () => "（6）变压器能效提升。将【原变压器型号】更换为【拟选变压器型号】，共【更换台数】台，投资【（自动计算）】元。按审计单台节电量与更换台数计算，年节电量合计为【（自动计算）】kWh。按第3.6.2节和第3.6.4节的参考工况复算，年节电量约为【（自动计算）】kWh，审计值与复算值的差额为【（自动计算）】kWh。"
    + "表3-4按核定等效负载率【（自动计算）】%及购电计量边界汇总。边界核定结论为【（自动计算）】。计入年减少购电量【（自动计算）】万kWh、年节约标准煤【（自动计算）】tce、年减排【（自动计算）】tCO₂，对应年节约电费【（自动计算）】元。"],
  ["p271", text => text.replace(/按第\s*2[.．]4\s*节统一比较口径/gu, "按合同约定统一比较口径")
    + "改造后外购电量【（自动计算）】万kWh，降幅【（自动计算）】%。改造后供热量【（自动计算）】GJ，节热率【（自动计算）】%。改造后用水量【（自动计算）】m³，预计节水率【（自动计算）】%，节水率设计目标【（自动计算）】%。改造后综合能耗【（自动计算）】tce，降幅【（自动计算）】%，碳排放量【（自动计算）】tCO₂，降幅【（自动计算）】%。改造后单位面积能耗【（自动计算）】kgce/㎡，单位面积碳排放【（自动计算）】kgCO₂/㎡，人均用水量【（自动计算）】m³/人。"],
  ["t14-r6-c1-p0", () => "【原变压器型号】更换为【拟选变压器型号】，单台【额定容量】kVA，共【更换台数】台"],
  ["t14-r2-c0-p0", () => "分布式光伏"],
  ["t14-r2-c1-p0", () => "【（自动计算）】kWp、【（自动计算）】块组件、【】台逆变器"],
  ["t14-r3-c1-p0", text => text.replace("【（自动计算）】套回收装置", "【雨水回收设备总套数】套回收装置")],
  ["t14-r9-c3-p0", () => "【（自动计算）】"],
  ["t15-r2-c0-p0", () => "分布式光伏"],
  ["t20-r3-c1-p0", text => `${text}，以及变压器改造核定报价或投资清单`],
  ["t20-r18-c1-p0", () => "屋顶、地面及建筑墙面的可用面积、布置条件、接入点逐时负荷、当地辐照资料和分项报价"],
  ["t15-r2-c6-p0", () => "【（自动计算）】"],
  ["t15-r3-c6-p0", () => "【（自动计算）】"],
  ["t15-r4-c6-p0", () => "【（自动计算）】"],
  ["t15-r5-c6-p0", () => "【（自动计算）】"],
  ["t15-r6-c6-p0", () => "【（自动计算）】"],
  ["t15-r7-c2-p0", () => "【（自动计算）】"],
  ["t15-r7-c3-p0", () => "【（自动计算）】"],
  ["t15-r7-c6-p0", () => "【（自动计算）】"],
  ["p285", text => text.replace(/第\s*2[.．]4\s*节结算约定/gu, "第2章结算约定")],
  ["t19-r14-c4-p0", text => text.replace("第2.3节测算", "第2章测算")],
]);

export function reviseOfficeProposalText(id: string, text: string): string {
  return proposalTextRevisions.get(id)?.(text) ?? text;
}
