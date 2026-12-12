import type { StudyRun } from "./office-study.js";
import type { StudyCandidate } from "./office-study-evaluation.js";

const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

export function auditImplementation(run: StudyRun, choice: StudyCandidate): {
  paragraphs: Record<string, string>; tables: Record<string, string[][]>;
} {
  const selected = run.input.portfolio.tiers.filter(t => choice.metrics.tierIds.includes(t.id));
  const has = (id: string) => selected.some(t => t.measureId === id);
  const ac = has("ac-control"), panel = has("lighting-panel"), tube = has("lighting-tube");
  const lights = panel || tube;
  const names: Record<string, string> = { "ac-control": "分体空调控制", "lighting-panel": "平板灯更换", "lighting-tube": "灯管更换" };
  const scope = selected.map(t => (names[t.measureId] ?? t.name ?? t.measureId)
    + (t.capacity == null ? "" : "（" + t.capacity + (t.capacityUnit ?? "") + "）")).join("、");
  const survey = [ac && "铭牌电压与控制接口", panel && "安装开孔", tube && "灯座与双管分组"].filter(Boolean).join("、");
  const trial = [ac && "检验定时启停、临时延时及离线恢复，核对室温与运行记录",
    lights && "在同一测点和相近日照条件下复测照度，记录回路功率变化"].filter(Boolean).join("。");
  const risk = choice.financialReview.projectNpv < 0
    ? "按当前假设，" + run.input.portfolio.finance.analysisYears + "年全投资净现值为负。应先重询全费用报价，再评估是否实施。"
    : "节电率和价格均须复核。将现场试测值、完整报价和新增运维费代入模型，复核后再决定是否推广。";

  const paragraphs = {
    p275: "本方案拟实施" + scope + "。由业主指定联络人，会同运维人员逐室核对" + survey
      + "。选取典型办公室先行试点，记录改造前的用电和使用条件，经联合确认后分区实施。",
    p277: "注：表4-1按实施顺序列示。待核对工程量、交货日期和办公安排后，确定各阶段所需周数。",
    p279: "按楼层划分作业区，避开会议和值班时段。施工前确认停电范围并履行审批、告知手续，保障连续用电负荷和疏散通道。"
      + "每区完工后由运维人员检查功能、恢复使用，拆下的设备逐件登记移交。",
    p281: trial + "。逐项核对安装位置、规格及数量，整改后复测。移交竣工清单、调试记录、操作说明和培训签收单。",
    p283: "运维人员按月核对分项电量、工作日历和异常记录。"
      + (ac ? "对非办公时段运行的设备，查明加班授权或控制异常。" : "")
      + (lights ? "记录灯具故障、替换规格及点灯时长变化。" : "")
      + "本方案预计年节电" + number.format(choice.metrics.annualElectricitySavingKwh) + " kWh，实际节电量按表4-2复核。",
    p285: "注：建议按同一计量边界，以修正后的基准用电量减去同期实测用电量。总表仅作交叉核对，不能与分项节电量相加。核验周期与结算规则待双方确认。",
    p287: risk + "项目负责人按表4-3登记风险、责任人和处置结果。",
    p289: "注：签约前逐项明确验收条件、争议处理程序和运维责任，保留复核记录。",
  };

  const checks: string[][] = [];
  if (ac) checks.push(["空调节电", "空调回路电表", "同期分表比较", "气温、作息", "制冷期按月"]);
  if (panel) checks.push(["平板灯节电", "分区功率及时长", "按套复算", "照度、点灯时长", "月度"]);
  if (tube) checks.push(["灯管节电", "整组功率及时长", "按组复算", "灯管数、点灯时长", "月度"]);
  // The native M&V table has five detail rows plus a whole-site reconciliation.
  if (checks.length < 3 && ac) checks.push(["控制效果", "启停与室温记录", "抽核异常时段", "加班、值班", "制冷期按月"]);
  if (checks.length < 3 && lights) checks.push(["照明质量", "工作面照度", "同点复测", "日照、房间用途", "验收及变更时"]);
  if (checks.length < 3) checks.push(["运行时长", "分时记录", "对照工作日历", "假期、加班", "月度"]);
  const tables = {
    t16: [
      ["阶段", "主要工作", "周期（周）", "交付成果"],
      ["资料与现场核定", "清点设备，核对账单与回路", "待定", "基准核对单"],
      ["深化设计", ac && lights ? "按房间核定控制点与灯位" : ac ? "核定控制点及作息策略" : "按灯位核定规格和照度", "待定", "分区设计图"],
      ["设备采购", "确认样品，核对含安装报价", "待定", "到货验收单"],
      ["分区安装", "先做样板，确认后分批安装", "待定", "安装台账"],
      ["联动调试", ac ? "核对启停策略与现场反馈" : "核对开关分组及回路功率", "待定", "调试记录"],
      ["试运行与验收", "复测性能，培训运维人员", "待定", "验收移交单"],
    ],
    t17: [
      ["核验对象", "计量方式", "核验方法", "修正因素", "核验周期"],
      ...checks,
      ["计量边界", "回路与表号", "核对覆盖范围", "新增负荷", "变更时"],
      ["节约电费", "账单及分时电量", "按适用电价复算", "电价调整", "月度"],
      ["整体能耗", "总表及账单", "整表交叉核对", "面积、人数、工时", "年度"],
    ],
    t18: [
      ["风险类别", "具体风险", "影响", "应对措施"],
      ["技术风险", ac && lights ? "控制失灵或照度不足" : ac ? "控制器与现机不匹配" : "照度不足或规格不符",
        "返工、节电偏低", ac && lights ? "试装并复核电压与照度" : ac ? "核实电压，逐机型试装" : "试装并复测照度"],
      ["施工风险", "作业干扰办公", "使用中断", "错峰分区，逐区交接"],
      ["商务风险", lights ? "材料价未含拆装费" : "异地限价偏离本地报价", "投资低估", "按现场清单核全费用"],
      ["履约风险", "故障处理责任不清", "运行中断", "约定响应与报修流程"],
      ["政策风险", "采购要求变化", "选型调整", "采购前复核适用要求"],
      ["安全与合规", "施工审批或移交缺项", "验收延误", "查验手续，登记旧设备"],
    ],
  };
  return { paragraphs, tables };
}
