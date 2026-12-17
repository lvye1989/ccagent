import { EnergyError } from "./energy-error.js";
import { auditBaselineTables, auditQuota } from "./office-audit-report-baseline.js";
import { auditReportFields } from "./office-audit-report-fields.js";
import { auditImplementation } from "./office-audit-report-implementation.js";
import type { OfficeReportVariant } from "./office-report-variants.js";
import { verifyStudyNumbers } from "./office-study-checks.js";
import type { StudyRun } from "./office-study.js";
import { officeTemplate } from "./template.js";
import type { EnergyGraphic, EnergyState } from "./types.js";

const format = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const n = (v?: number | null) => v == null || !Number.isFinite(v) ? "—" : format.format(v);
const pct = (v?: number | null) => v == null ? "—" : n(v) + "%";
const short: Record<string, string> = { "ac-control": "空调控制", "lighting-panel": "平板灯", "lighting-tube": "灯管" };

// Preserve the editor's real paragraphs, styles, section breaks and merged cells.
// Only allow explicitly populated blocks into a single-source report.
function fillTemplate(edits: Record<string, string>, tables: Record<string, string[][]>) {
  const keep = new Set([4,92,93,95,98,100,105,107,109,111,113,116,120,122,124,128,130,132,134,138,146,156,158,
    166,182,184,185,187,189,194,196,198,209,220,233,244,272,274,276,278,280,282,284,286,288].map(i => "p" + i));
  const removed: string[] = [];
  for (const block of officeTemplate.blocks) {
    if (block.kind === "paragraph" && (keep.has(block.id) || edits[block.id])) continue;
    const data = tables[block.id];
    if (block.kind !== "table" || !data) { removed.push(block.id); continue; }
    if (block.rows.length !== data.length || block.rows.some((row, i) => row.length !== data[i].length)) {
      throw new EnergyError("方案模板表格结构变更，请检查 " + block.id, 409);
    }
    block.rows.forEach((row, i) => row.forEach((cell, j) => cell.forEach((p, k) => {
      edits[p.id] = k === 0 ? data[i][j] : "";
    })));
  }
  return { added: [], removed };
}

type AuditEdition = Pick<OfficeReportVariant, "focus" | "detail">;
type AuditReportBasis = { fields: Record<string, string>; baselineTables: ReturnType<typeof auditBaselineTables>; quota: ReturnType<typeof auditQuota> };

export function prepareAuditReport(run: StudyRun) {
  const audit = run.audit;
  const fields = auditReportFields(run);
  if (!audit || run.input.reference || !fields.projectName) {
    throw new EnergyError("请先上传审计 PDF 并完成多目标比选。", 409);
  }
  verifyStudyNumbers(run);
  const basis = { fields, baselineTables: auditBaselineTables(run, fields), quota: auditQuota(run) };
  return (variant?: AuditEdition) => renderAuditReport(run, audit, basis, variant);
}

export function buildAuditReport(run: StudyRun, variant?: AuditEdition) {
  return prepareAuditReport(run)(variant);
}

function renderAuditReport(run: StudyRun, audit: NonNullable<StudyRun["audit"]>, basis: AuditReportBasis, variant?: AuditEdition) {
  const focus = variant?.focus ?? "balanced";
  const concise = variant?.detail === "concise";
  const goal = run.objectives.find(o => o.code === focus);
  const choice = run.candidates.find(c => c.id === goal?.candidateId);
  const fields = { ...basis.fields };
  if (!goal || !choice) {
    throw new EnergyError(`当前比选中缺少可核定的${{ balanced: "综合", npv: "净现值导向", carbon: "减碳导向" }[focus]}方案。`, 409);
  }
  const { evidence: e, siteFacts: site, analysis } = audit;
  const { finance, tiers } = run.input.portfolio;
  const { analysisYears, discountRatePct } = finance;
  const { financialReview: f, metrics: m, id } = choice;
  const name = (ids: string[]) => ids.map(i => short[i] ?? tiers.find(t => t.id === i)?.name ?? i).join("＋");
  const chosen = name(m.tierIds);
  const note = (pattern: RegExp) => run.input.notes.find(s => pattern.test(s)) ?? "";
  const cite = (...ids: string[]) => run.input.sources.filter(s => ids.includes(s.id)).map(s => s.title.split("http")[0].trim()).join("。").replace(/。+/gu, "。");
  const peak = (resource: "electricity" | "water") => e.bills.filter(b => b.year === e.year && b.resource === resource)
    .sort((a,b) => b.quantity - a.quantity)[0];
  const el = peak("electricity"), water = peak("water");
  const saving = m.annualElectricitySavingKwh, after = e.electricityKwh - saving;
  const rate = e.electricityKwh ? pct(saving * 100 / e.electricityKwh) : "—";
  const carbon = e.gridKgPerKwh ? e.electricityKwh * e.gridKgPerKwh / 1000 : undefined;
  const intensity = (v: number, d?: number) => d ? n(v / d) : "—";
  const area = e.areaM2, people = e.people;
  const { quota, baselineTables } = basis;
  const implementation = auditImplementation(run, choice);
  const fees = run.fees?.filter(x => x.id === id) ?? [];
  const light = tiers.filter(t => t.measureId.startsWith("lighting-"));
  const ac = tiers.find(t => t.measureId === "ac-control");
  const acOnly = m.tierIds.length === 1 && m.tierIds[0] === ac?.id;
  const present = f.totalInvestment + f.projectNpv;
  const threshold = acOnly && present > 0 && e.acKwh ? saving / e.acKwh * f.totalInvestment / present : undefined;
  const byObjective = (code: string) => run.candidates.find(c => c.id === run.objectives.find(o => o.code === code)?.candidateId);
  const least = byObjective("economy"), green = byObjective("carbon");
  const { npv, payback, investment, carbon: co2 } = run.weights;
  const issueDate = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "long" }).format(new Date(run.createdAt));
  const positive = f.projectNpv > 0;
  const siteOverview = [e.buildings && "院内共有" + e.buildings + "栋建筑", area && "总建筑面积" + n(area) + "㎡", people && "用能人数" + n(people) + "人"].filter(Boolean).join("，");
  const selectedMetric = { balanced: "综合得分最高", npv: "全投资净现值最高", carbon: "预计年减碳量最高" }[focus];
  const edits: Record<string, string> = {
    p3: e.projectName, p5: "（节能改造前期方案）", p12: acOnly ? "分体空调控制与组网" : chosen, p13: issueDate,
    p96: e.projectName + "的建筑和设备现状见表1-1。" + (siteOverview ? siteOverview + "。" : "")
      + "本方案以" + e.year + "年为基准年，依据《能源审计报告》的账单、分项平衡表和设备台账评价改造潜力。",
    p97: "在" + goal.comparable + "个可比组合中，" + id + "（" + chosen + "）" + selectedMetric + "。"
      + (positive ? "建议先试点验证，估算投资" : "当前净现值未达正值，暂缓实施。估算投资") + n(f.totalInvestment) + "元，预计年节电" + n(saving) + " kWh，年节约电费" + n(m.annualGrossBenefit) + "元。比选依据见第3.8节。",
    p99: (site?.buildingComposition ? "院内建筑包括" + site.buildingComposition + "。" : "") + [site?.structure && "建筑以" + site.structure.replace(/结构$/u, "") + "结构为主", site?.coolingType && "制冷采用" + site.coolingType, e.acCount && "分体空调共" + e.acCount + "台",
      e.lamps.length && "台账合计灯具" + n(e.lamps.reduce((s,l) => s + l.count, 0)) + "盏（支）"].filter(Boolean).join("，") + "。空调与照明按各自分项用电核算。",
    p101: (site?.powerSupplier ? "供电单位为" + site.powerSupplier + "。" : "") + (site?.waterSupplier ? "供水单位为" + site.waterSupplier + "。" : "")
      + "电、水以进线总表和实付账单核定，设备用量按审计分项表分解。",
    p102: concise ? "供热、车辆燃料及表计分层单列，缺值待核。" : "供热与车辆燃料单独列示。表计按分户、分区和主要用能设备分层统计，未列出的读数不按零处理。",
    p106: "注：建筑情况取自审计正文及摘要。签约前应以权属资料核定地址、业主名称和实际服务面积。",
    p108: "注：配备率按实装数除以应装数计算。应装数为零时不计算配备率。",
    p112: "按" + e.bills.length + "条月度水电账单逐年汇总，电量、电费与水量、水费分别核对。" + (e.issues.find(t => t.includes("三年均值")) ?? ""),
    p114: site?.coalKgPerKwh ? "注：购电折标系数采用审计值" + site.coalKgPerKwh + " kgce/kWh，折标结果不含供热及车辆燃料。" : "注：电力折标系数以审计依据为准。",
    p115: note(/^各措施以/u),
    p117: "基准年购电" + n(e.electricityKwh) + " kWh，支出" + n(e.electricityCost) + "元。" + (el ? el.month + "月用电最高，达" + n(el.quantity) + " kWh。" : "") + (analysis.find(s => s.includes("相较")) ?? "") + analysis.filter(t => /^用电(?:费用同比|同比增量)/u.test(t)).join(""),
    p118: "表1-4  " + e.year + "年逐月用电量及占比",
    p119: "注：" + cite("bills") + "。" + (e.issues.find(t => t.includes("电量列")) ?? ""),
    p121: [e.acKwh && "空调通风用电" + n(e.acKwh) + " kWh，占全年购电的" + pct(e.acKwh * 100 / e.electricityKwh),
      e.lightingKwh && "照明用电" + n(e.lightingKwh) + " kWh"].filter(Boolean).join("，") + "。分项用电决定各措施可计入的节电上限。",
    p123: "注：" + cite("balance") + "。各项占比按未取整的电量计算。",
    p125: "基准年用水" + n(e.waterM3) + " m³，水费" + n(e.waterCost) + "元。" + (water ? water.month + "月用量最高，达" + n(water.quantity) + " m³。" : "") + analysis.filter(t => /^用水(?:费用同比|同比增量)/u.test(t)).join(""),
    p126: "表1-6  " + e.year + "年逐月用水量及占比",
    p127: "注：" + (e.issues.find(t => t.includes("用水") && t.includes("账单")) ?? "用水量以逐月账单为准。"),
    p129: (site?.heatSource ? "供暖热源为" + site.heatSource + "。" : "") + (e.heatUnpaid ? "审计记录的应付热费尚未缴纳，不能将节热量直接折为现金收入。" : "") + "车辆用油与本期改造无直接关联。",
    p131: "注：" + (site?.heatConflictGj ? "另一处热量为" + n(site.heatConflictGj) + " GJ，需核实计量周期和面积。" : "") + "供热量、计费方式和排放因子核清前，不计供暖减排。",
    p133: "人工与维修费用用于估算现有服务支出。缺少凭证的年份不计入均值，现有人员费用不作为改造节省。",
    p135: "注：" + (site?.partialRepairYear ? site.partialRepairYear + "年只有部分维修凭证，需补齐其余单据后重算。" : "各类费用按有记录的年度计算。"),
    p140: "空调控制主要依赖使用人员。不同房间作息不一，需查明非办公时段运行时长及温度设定。" + (e.issues.find(s => s.includes("空调运行")) ?? ""),
    p141: "照明改造要先核对灯具与灯管的统计单位。" + (e.issues.find(s => s.includes("盏 ×")) ?? ""),
    p142: "办公设备存在待机耗电。应先区分普通办公、值班和连续运行回路，避免将全部办公用电视为可控负荷。",
    p143: (e.missingWaterMeters ? "主要用水设备缺少" + e.missingWaterMeters + "块水表。" : "") + "仅凭总表无法区分跑漏、补水与正常需求变化，宜先对高用水区域分区计量。",
    p145: e.issues.find(s => s.includes("变压器节电")) ?? "变压器节电量须与产权范围内的实际损耗相符。",
    p147: "以" + id + "为测算对象，优先减少无效用电，维持正常办公条件。节电量以改造后同一边界、同等使用条件下的实测结果核验。",
    p155: "预计全年购电量从" + n(e.electricityKwh) + " kWh降至" + n(after) + " kWh，减少" + rate + "。用水、供热和车辆用油保持基准值。",
    p157: "注：" + note(/^按同一边界/u) + "面积和人数按基准年不变计算。",
    ...quota.paragraphs,
    p169: "建议将设备改造与运行服务分项定价。先以业主自筹资金比较技术方案，再按双方认可的费用范围测算托管条件。合同期、付款方式和服务范围须另行确认。",
    p170: "业主提供账单、场地和设备清单，确认办公日历及例外区域。服务单位负责现场复核、安装调试、运行记录和效果核验。新增负荷、电价调整及使用时间变化应单列结算。",
    p175: "表2-1按历史支出估算服务范围。水电费按年度取均值，人工与维修费按表1-8计算。未实际支付的热费、车辆费用不纳入该口径。",
    p176: "表2-1  托管范围内的历史年费用估算",
    p177: fees.length ? "以历史年费扣减预计净节省额，得到改造后年支出。再按" + pct(discountRatePct) + "折现率等额回收期初投资，得出各期限的保本年费。若仍按历史年费结算，净现值随合同期变化如下。"
      : "历史支出资料不全，暂不推定托管保本年费。",
    p186: (e.lightingKwh ? "照明年用电" + n(e.lightingKwh) + " kWh。" : "") + cite("lighting") + "。单管、双管和整套灯具须逐室核对。",
    p188: "按灯位抽查照度、色温、安装开孔与灯座兼容性，选取同等照明效果的低功率灯具。保留普通办公和会议室的独立控制。",
    p190: light.length ? "以下仅列具备材料参考价和功率依据的替换范围。拆装处置、辅材及其他施工费用另行询价。" : "暂缺可核实的灯位清单或价格，未纳入本次比选。",
    p195: note(/^照明按装机/u) + note(/^平板灯/u) || "按分区输入功率差与点灯时长复核，合计节电量不得超过照明分项。",
    p197: "先在样板间复测工作面照度和回路功率，再按同一测点验收。灯具故障、变更及更换规格纳入台账。",
    p200: "暂缓纳入。先核查可用屋面、结构承载、遮挡、并网条件与逐时自用比例，再按实际可消纳电量估算收入。",
    p211: "先补足计量，查清异常用水。取得逐日降雨、汇水面积、非饮用需求与蓄水池布置后，再按逐日水量平衡确定回用规模。",
    p222: "优先接入试点回路的用电与启停数据。平台节能效果与设备控制存在重叠，未单独计入收益。平台扩展须另核点位和运维成本。",
    p235: "先对各楼栋室温、支路流量与供回水温度进行同步记录，识别冷热不均的原因。待计费依据和节热收益核实后，再评价气候补偿及水力平衡改造。",
    p246: note(/^变压器按/u) || "需核对产权、容量、负荷曲线和计费范围，现阶段不估列收益。",
    p255: "分体空调控制与组网",
    p257: "以房间为控制单元，按办公日历设置分区启停和温度范围。值班室单列，加班可申请延时。离线时保留本地控制，恢复通信后核对启停记录和室温。" + (note(/^空调按审计/u) || "设备数量、接口或价格尚需核验，暂不计收益。"),
    p258: "建设投资、节能减碳与方案比选",
    p259: "本期按" + id + "（" + chosen + "）估算投资" + n(f.totalInvestment) + "元。年节电" + n(saving) + " kWh，对应购电减排" + n(m.annualCarbonReductionTons) + " tCO₂。其余措施不计入该组合。各组合共用相同的电价和比较期。",
    p261: "注：投资和净现值以元计，减排以吨二氧化碳每年计。空调控制采用异地采购限价，照明只含材料费。各组合均需以当地全费用报价复核。",
    p262: focus === "balanced"
      ? "综合评分权重为净现值" + pct(npv) + "、回收期" + pct(payback) + "、投资" + pct(investment) + "、减碳" + pct(co2) + "。具备完整指标的组合共" + goal.comparable + "个，" + id + "得" + n(goal.value) + "分。比较期内未收回投资的组合不参与回收期及综合评分排名。"
      : `本版按${goal.label}比较${goal.comparable}个同口径组合，${id}的指标为${n(goal.value)}${focus === "npv" ? "元" : " tCO₂"}。各目标的并列结果见表3-4。`,
    p264: concise ? "投资、回收指标和减碳目标对应的候选编号见表3-4。" : [least && "首期资金受限时，" + least.id + "的投资最低，其净现值为" + n(least.financialReview.projectNpv) + "元。",
      green && "若优先减碳，" + green.id + "可年减排" + n(green.metrics.annualCarbonReductionTons) + " tCO₂，需投资" + n(green.financialReview.totalInvestment) + "元。"].filter(Boolean).join(""),
    p265: note(/^业主自投/u) + note(/^未计新增/u),
    p266: "按" + analysisYears + "年现金流计算，" + id + "的净现值为" + n(f.projectNpv) + "元，资本金内部收益率为" + pct(f.equityIrr)
      + "，静态回收期" + n(f.staticPayback) + "年，动态回收期" + n(f.discountedPayback) + "年。下表为税前现金流，年末折现，金额单位为元。",
    p267: "注：表内金额按未取整值计算后显示至分。累计折现净额的期末值即净现值。",
    p271: threshold != null ? "在当前投资、电价和比较期下，空调分项节电率需达到约" + pct(threshold * 100) + "才能使净现值不低于零。建议先试装并实测，若新增运维支出或设备报价上升，应重新计算门槛。" : "实施前以试点实测结果及含安装报价重新计算净现值，确认投资边界。",
    ...implementation.paragraphs,
    p302: "附录  编制依据与签约前核查清单",
    p304: "项目依据为《" + audit.fileName.replace(/\.pdf$/iu, "") + "》，共" + audit.pages + "页。文中页号按 PDF 文件顺序计。下表列出关键取值依据及其适用范围。",
    p306: "建议由业主、服务单位和运维人员共同签认基线、设备清单、全费用报价、监测方案和结算条款，再确定实施范围。"
  };
  const tables: Record<string, string[][]> = {
    ...baselineTables, ...quota.tables, ...implementation.tables,
    t8: [["指标", "单位", "基准年", "改造后", "变化说明"],
      ["年购电量", "kWh", n(e.electricityKwh), n(after), "下降" + rate],
      ["年电费", "元", n(e.electricityCost), n(e.electricityCost - m.annualGrossBenefit), "按均价估算"],
      ["单位面积用电", "kWh/㎡", intensity(e.electricityKwh,area), intensity(after,area), "面积不变"],
      ["人均用电", "kWh/人", intensity(e.electricityKwh,people), intensity(after,people), "人数不变"],
      ["年用水量", "m³", n(e.waterM3), n(e.waterM3), "无节水收益"],
      ["人均用水", "m³/人", intensity(e.waterM3,people), intensity(e.waterM3,people), "不变"],
      ["购电碳排放", "tCO₂", n(carbon), n(carbon == null ? null : carbon - m.annualCarbonReductionTons), "仅计购电"],
      ["年节电量", "kWh", "—", n(saving), "相对基准年"]]
  };
  const exhibits: EnergyGraphic[] = [];
  const widths: Record<string, number[]> = {
    p177: [14,26,25,35], p190: [34,14,24,28], p257: [24,16,36,24], p259: [30,17,19,18,16], p262: [32,20,26,22],
    p266: [10,22,22,22,24], p304: [23,77], p306: [10,90],
  };
  const add = (after: string, title: string, columns: string[], rows: string[][]) => {
    if (rows.length) exhibits.push({ kind: "table", id: "audit-" + after, after, title, columns, rows, columnWeights: widths[after] });
  };
  add("p177", "表2-2  不同托管期限的保本测算（元）", ["期限","改造后年支出","保本年费","按历史年费的净现值"],
    fees.map(x => [x.years + "年",n(x.expense),n(x.fee),n(x.npv)]));
  add("p190", "表3-1  照明备选措施测算", ["灯具规格","数量","材料费（元）","年节电（kWh）"],
    light.map(t => [t.name ?? t.id,n(t.capacity) + (t.capacityUnit ?? ""),n(t.investment),n(t.benefits?.[0]?.annualElectricitySavingKwh)]));
  add("p257", "表3-2  分体空调控制点清单", ["设备类别","台数","制冷输入（kW/台）","台账电压"],
    e.acUnits.map(u => [u.name,n(u.count),n(u.coolingKw),u.voltageV ? u.voltageV + " V" : "待核实"]));
  add("p259", "表3-3  可行组合的投资与效益", ["组合及措施","投资（元）","净现值（元）","内部收益率","年减排量"],
    run.candidates.map(c => [c.id + " " + name(c.metrics.tierIds),n(c.financialReview.totalInvestment),n(c.financialReview.projectNpv),pct(c.financialReview.projectIrr),n(c.metrics.annualCarbonReductionTons)]));
  add("p262", "表3-4  各优化目标下的优选结果", ["目标","优选组合","指标值","可比组合数"],
    run.objectives.map(o => [o.label,o.ties.join("、") || "—",o.value == null ? "—" : n(o.value) + (/IRR/u.test(o.label) ? "%" : /回收期/u.test(o.label) ? "年" : /减碳/u.test(o.label) ? " tCO₂" : /评分/u.test(o.label) ? "分" : "元"), String(o.comparable)]));
  let cum = 0, discounted = 0;
  add("p266", "表3-5  " + id + "逐年投资回收与现金流（元）", ["年度","全投资净额","资本金净额","累计净额","累计折现净额"],
    f.projectFlows.map((flow,i) => [String(i),n(flow),n(f.equityFlows[i]),n(cum += flow),n(discounted += flow / (1 + discountRatePct / 100) ** i)]));
  add("p304", "附表1  测算依据与适用范围", ["项目","资料来源及说明"], [
    ["建筑及计量",cite("site","water")],["账单及用电分项",cite("bills","balance")],["空调设备及节电率",cite("ac")],
    ["空调控制单价",cite("control-price")],["平板灯材料价",cite("panel-price")],["灯管材料价",cite("tube-price")],
    ["购电排放因子",cite("carbon","grid-reference")],["比较期及折现率",cite("period","discount")]
  ].filter(row => row[1]));
  const pending = [...e.issues, ...e.missing];
  add("p306", "附表2  资料差异与核查事项", ["序号","差异及处理意见"], pending.map((s,i) => [String(i+1),s]));
  const state: EnergyState = { revision: 0, values: fields, edits, outline: fillTemplate(edits, tables), exhibits,
    messages: [], conflicts: [], sources: [], savedAt: run.createdAt };
  return { state, fields, candidateId: id, pending };
}
