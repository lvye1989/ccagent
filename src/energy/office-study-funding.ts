import { calculateEnergyFinance } from "./finance.js";
import type { StudyCandidate } from "./office-study-evaluation.js";
import type { StudyRun } from "./office-study.js";

const currency = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const matches = (a: number, b: number) => Math.abs(a - b) < 0.005;

// Use the same gross investment and funding schedules as the candidate. Initial
// project cash flow may exclude interest and deferred construction payments.
export function studyFundingSections(run: Pick<StudyRun, "audit" | "input">, candidate: StudyCandidate) {
  if (run.audit) return [];
  const { financialReview: f, metrics } = candidate;
  const source = run.input.financialReview.sourceId;
  if (!f.sourceIds.includes(source) || !(f.totalInvestment > 0)) return [];
  const model = calculateEnergyFinance({}, {}, f.modelInputs, false);
  if (model.conflicts.length || model.groups.some(g => g.fields.some(field => field.error || field.required && !field.value))) return [];
  const amount = (section: "investment" | "funding", label: string) => {
    const value = model.sections.find(s => s.id === section)?.rows.find(row => row.label === label)?.values[0];
    return typeof value === "number" && Number.isFinite(value) ? value : NaN;
  };
  const costs = ["建安工程费", "设备购置费", "工程建设其他费用", "基本预备费", "建设期利息", "流动资金"]
    .map(label => ({ label, value: amount("investment", label) }));
  const funding = ["资本金投入", "银行借款", "股东借款"].map(label => ({ label, value: amount("funding", label) }));
  const sum = (rows: typeof costs) => rows.reduce((total, row) => total + row.value, 0);
  const total = f.totalInvestment;
  if (!matches(sum(costs.slice(0, 2)), metrics.investment) || !matches(funding[0]!.value, -f.equityFlows[0]!)
    || ![sum(costs), sum(funding), amount("investment", "动态总投资"), amount("funding", "资金需求"),
      amount("funding", "资金筹措")].every(n => matches(n, total))) return [];

  const rows = (category: string, entries: typeof costs, subtotal: string) => [
    ...entries.map(({ label, value }) => [category, label, value, value / total * 100]),
    [category, subtotal, total, 100],
  ];
  const noDebt = funding.slice(1).every(row => row.value === 0);
  const sameFlows = f.projectFlows.length === f.equityFlows.length && f.projectFlows.every((v, i) => matches(v, f.equityFlows[i]!));
  const fundingNote = noDebt
    ? "本方案按全部资本金投入测算，无银行或股东借款。" + (sameFlows ? "全投资与资本金逐年税后现金流一致。" : "")
    : "借款按测算条件计入资金来源。建设期利息计入总投资，运营期还本付息体现在资本金现金流中。";
  return [{
    title: "3.1  投资构成与资金来源",
    paragraphs: [
      candidate.id + " 的投资分项合计与筹资合计均为 " + currency.format(total) + " 元，与项目总投资一致。按未取整金额核对，分项显示至分。",
      fundingNote + "资金安排为测算假设，依据编号为“" + source + "”，实际出资以签认文件为准。",
    ],
    tables: [{ columns: ["类别", "项目", "金额（元）", "占总投资（%）"], labelShare: 0.2,
      rows: [...rows("投资构成", costs, "项目总投资"), ...rows("资金来源", funding, "筹资合计")] }],
  }];
}
