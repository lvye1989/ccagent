import { parseFinanceNumber } from "./finance-math.js";

const constructionCategories = ["construction", "equipment", "otherConstruction", "contingency"] as const;
type ConstructionCategory = typeof constructionCategories[number];
type ConstructionItems = Record<ConstructionCategory | "engineering", number>;

export type ConstructionPaymentTerms = {
  progressRate: number;
  acceptanceRate: number;
  retentionRate: number;
};

export type ConstructionPeriod = {
  progress: ConstructionItems;
  payments: ConstructionItems;
  workingCapital: number;
  interest: number;
  plannedTotal: number;
  cashTotal: number;
  capitalShare: number;
  fundingShare: number;
};

export type ConstructionPlan = {
  periods: ConstructionPeriod[];
  retainedConstruction: number;
  fundingMonths: number;
};

type ConstructionPlanInputs = ConstructionItems & {
  workingCapital: number;
  interest: number;
  monthlySchedule: readonly number[];
  constructionMonths?: number;
  minimumQuarters?: number;
  shares?: Partial<Record<ConstructionCategory, readonly number[]>>;
  payment?: ConstructionPaymentTerms;
};

export const constructionQuarterCount = (months: number): number => Math.ceil(months / 3);

const sum = (values: readonly number[]) => values.reduce((total, amount) => total + amount, 0);
const amountAtShare = (total: number, share: number) => share === 0 ? 0 : total * share / 100;
const sameShare = (first: number, second: number) => Math.abs(first - second) <= 1e-8;

export function readConstructionQuarterShares(value: string, quarterCount: number): number[] | null {
  if (!Number.isInteger(quarterCount) || quarterCount <= 0) return null;
  const shares = value.split(/[，,；;]+/u).map(entry => parseFinanceNumber(entry, "%"));
  if (shares.length < quarterCount || shares.some(share => !Number.isFinite(share) || share < 0) ||
      !sameShare(sum(shares), 100) || shares.slice(quarterCount).some(share => share !== 0)) return null;
  return shares.slice(0, quarterCount);
}

export function validConstructionPaymentTerms(terms: ConstructionPaymentTerms) {
  return terms.progressRate >= 0 && terms.progressRate <= terms.acceptanceRate &&
    terms.acceptanceRate <= 1 && terms.retentionRate >= 0 &&
    sameShare((terms.acceptanceRate + terms.retentionRate) * 100, 100);
}

function shareOfAmounts(amounts: number[], fallback: number[]) {
  const total = sum(amounts);
  return total === 0 ? fallback : amounts.map(amount => amount / total * 100);
}

export function buildConstructionPlan(input: ConstructionPlanInputs): ConstructionPlan {
  const { monthlySchedule, shares } = input;
  const payment = input.payment?.progressRate === 1 && input.payment.acceptanceRate === 1 && input.payment.retentionRate === 0
    ? undefined : input.payment;
  if (!monthlySchedule.length) return { periods: [], retainedConstruction: NaN, fundingMonths: NaN };
  const months = input.constructionMonths ?? monthlySchedule.length;
  const completionCount = Math.max(1, constructionQuarterCount(months));
  // When acceptance is staged, Table04 pays the second installment in the following quarter.
  const paymentCount = payment && months > 0 ? Math.max(2, completionCount) : completionCount;
  const count = Math.max(paymentCount, input.minimumQuarters ?? 0);
  const commonShares = Array.from({ length: count }, (_, index) => sum(monthlySchedule.slice(index * 3, index * 3 + 3)));
  const retainedConstruction = payment && payment.retentionRate > 0 ? input.construction * payment.retentionRate : 0;

  let constructionPaid = 0;
  const byQuarter = commonShares.map((defaultShare, index) => {
    const quarterShares = Object.fromEntries(constructionCategories.map(category =>
      [category, shares?.[category] ? shares[category]![index] ?? 0 : defaultShare])) as Record<ConstructionCategory, number>;
    const completedConstruction = amountAtShare(input.construction, quarterShares.construction);
    const completedEquipment = amountAtShare(input.equipment, quarterShares.equipment);
    const engineeringSplit = completedConstruction + completedEquipment;
    const completedEngineering = Number.isFinite(engineeringSplit) ? engineeringSplit
      : sameShare(quarterShares.construction, quarterShares.equipment)
        ? amountAtShare(input.engineering, quarterShares.construction) : NaN;
    const progress = {
      engineering: completedEngineering, construction: completedConstruction, equipment: completedEquipment,
      otherConstruction: amountAtShare(input.otherConstruction, quarterShares.otherConstruction),
      contingency: amountAtShare(input.contingency, quarterShares.contingency),
    };
    let cashConstruction = completedConstruction;
    if (payment && index < paymentCount) {
      const acceptance = index === paymentCount - 1;
      cashConstruction = acceptance ? input.construction * payment.acceptanceRate - constructionPaid
        : completedConstruction * payment.progressRate;
      constructionPaid += cashConstruction;
    }
    const paidEngineering = payment && index < paymentCount ? cashConstruction + completedEquipment : completedEngineering;
    const payments = { ...progress, engineering: paidEngineering, construction: cashConstruction };
    const workingCapital = amountAtShare(input.workingCapital, defaultShare);
    const nonEngineering = progress.otherConstruction + progress.contingency + workingCapital;
    return { progress, payments, workingCapital,
      plannedPrincipal: progress.engineering + nonEngineering, cashPrincipal: payments.engineering + nonEngineering };
  });

  const fundingShares = shareOfAmounts(byQuarter.map(period => period.cashPrincipal), commonShares);
  let runningShare = 0;
  const exposure = fundingShares.map((share, index) => {
    const quarterMonths = paymentCount > completionCount && index < paymentCount ? 3
      : Math.max(0, Math.min(3, months - index * 3));
    return quarterMonths === 0 ? 0 : (runningShare += share) * quarterMonths;
  });
  const fundingMonths = sum(exposure) / 100;
  const interestShares = shareOfAmounts(exposure, commonShares);
  const periods = byQuarter.map(({ plannedPrincipal, cashPrincipal, ...period }, index) => {
    const interest = input.interest === 0 ? 0 : amountAtShare(input.interest, interestShares[index]!);
    return { ...period, interest, plannedTotal: plannedPrincipal + interest, cashTotal: cashPrincipal + interest,
      fundingShare: fundingShares[index]! };
  });
  const capitalShares = shareOfAmounts(periods.map(period => period.plannedTotal), commonShares);
  return { retainedConstruction, fundingMonths,
    periods: periods.map((period, index) => ({ ...period, capitalShare: capitalShares[index]! })) };
}
