export function parseFinanceNumber(value: string | undefined, unit?: string): number {
  let normalized = value?.normalize("NFKC").trim();
  const suffix = unit?.normalize("NFKC");
  const explicitMoney = normalized && suffix && /^(?:万)?元(?:\/|$)/u.test(suffix)
    ? /(万?元)((?:\/[^\d]+)?)$/u.exec(normalized) : undefined;
  let scale = 1;
  if (explicitMoney && suffix && (!explicitMoney[2] || suffix.endsWith(explicitMoney[2]))) {
    if (explicitMoney[1]!.startsWith("万") !== suffix.startsWith("万")) scale = suffix.startsWith("万") ? .0001 : 10000;
    normalized = normalized!.slice(0, explicitMoney.index).trim();
  }
  if (normalized && suffix && normalized.endsWith(suffix)) normalized = normalized.slice(0, -suffix.length).trim();
  if (!normalized || !/^[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/iu.test(normalized)) return NaN;
  const number = Number(normalized.replaceAll(",", "")) * scale;
  return Number.isFinite(number) ? number : NaN;
}

export function parseCashFlowSeries(value: string, unit = "元"): number[] {
  return value.replace(/(\d)\s+(万?元)/gu, "$1$2")
    .split(/[，,；;、\s]+/u).filter(Boolean).map(part => parseFinanceNumber(part, unit));
}

export function netPresentValue(initial: number, flows: readonly number[], rate: number): number {
  if (!Number.isFinite(initial) || initial < 0 || !Number.isFinite(rate) || rate <= -1 || !flows.length || flows.some(value => !Number.isFinite(value))) return NaN;
  return flows.reduce((total, flow, period) => total + flow / (1 + rate) ** (period + 1), -initial);
}

export function cashPayback(initial: number, flows: readonly number[], rate = 0): number {
  if (!Number.isFinite(initial) || initial < 0 || !Number.isFinite(rate) || rate <= -1 || !flows.length || flows.some(value => !Number.isFinite(value))) return NaN;
  if (initial === 0) return 0;
  let balance = -initial;
  for (const [index, flow] of flows.entries()) {
    const present = flow / (1 + rate) ** (index + 1);
    if (present > 0 && balance + present >= -1e-10) return Math.min(index + 1, index - balance / present);
    balance += present;
  }
  return NaN;
}

export function internalRate(initial: number, values: readonly number[]): number {
  if (!(initial > 0) || !Number.isFinite(initial) || values.some(value => !Number.isFinite(value))) return NaN;
  const nonZero = [-initial, ...values].filter(value => value !== 0);
  if (nonZero.slice(1).filter((value, index) => Math.sign(value) !== Math.sign(nonZero[index])).length !== 1) return NaN;
  const flows = values.slice();
  while (flows.at(-1) === 0) flows.pop();
  const relativeValue = (denominator: number) => denominator >= 1
    ? netPresentValue(initial, flows, denominator - 1)
    : flows.reduce((value, flow) => value * denominator + flow, -initial);
  let lower = 0, upper = 2;
  while (relativeValue(upper) > 0 && upper < Number.MAX_VALUE / 2) upper *= 2;
  for (let index = 0; index < 100; index++) {
    const estimate = lower + (upper - lower) / 2;
    if (relativeValue(estimate) > 0) lower = estimate;
    else upper = estimate;
  }
  return (lower + (upper - lower) / 2 - 1) * 100;
}

export type DebtMethod = "annuity" | "principal" | "cashCapacity";
export type DebtPayment = { opening: number; principal: number; interest: number; closing: number };

export function debtPayment(opening: number, annualRate: number, term: number, period: number, method: DebtMethod, original: number, capacity: number): DebtPayment {
  if (opening === 0) return { opening: 0, principal: 0, interest: 0, closing: 0 };
  const interest = opening * annualRate;
  if (!Number.isFinite(interest) || !Number.isFinite(term) || term <= 0) return { opening, principal: NaN, interest, closing: NaN };
  const annuity = annualRate === 0 ? original / term : original * annualRate / -Math.expm1(-term * Math.log1p(annualRate));
  const scheduled = method === "cashCapacity" ? Math.max(0, capacity - interest) : method === "principal" ? original / term : annuity - interest;
  const principal = period >= term ? opening : Math.min(opening, Math.max(0, scheduled));
  return { opening, principal, interest, closing: Math.max(0, opening - principal) };
}

export function separateVat(gross: number, rate: number): number { return gross * rate / (1 + rate); }
