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

export type InternalRateReview =
  | { status: "unique"; value: number }
  | { status: "none" | "multiple" | "unverified"; value: null };

// x = 1 + r > 0. Multiplying NPV by x^n gives a polynomial with the cash
// flows as its descending coefficients. Keep signs exact during subdivision.
function integerCoefficients(flows: number[]) {
  const parts = flows.map(flow => {
    const [decimal, exponent] = String(flow).split("e");
    const fraction = decimal.split(".")[1]?.length ?? 0;
    return { coefficient: BigInt(decimal.replace(".", "")), power: Number(exponent ?? 0) - fraction };
  });
  const lowest = Math.min(...parts.map(part => part.power));
  return parts.map(({ coefficient, power }) => coefficient * 10n ** BigInt(power - lowest));
}

// Taylor shift by one. In each branch the roots at the endpoint are excluded.
function shiftOne(coefficients: bigint[]) {
  const shifted = coefficients.slice();
  for (let i = shifted.length - 1; i >= 1; i--) {
    for (let j = 1; j <= i; j++) shifted[j] += shifted[j - 1];
  }
  return shifted;
}

type Roots = { count: number; exact?: number };
function positiveRoots(coefficients: bigint[], depth = 0): Roots | undefined {
  // Descartes' rule certifies 0 or 1 positive root. With more variations,
  // split at x = 1, mapping each open subinterval back onto (0, infinity).
  const nonzero = coefficients.filter(value => value !== 0n);
  const changes = nonzero.slice(1).filter((value, i) => (value > 0n) !== (nonzero[i] > 0n)).length;
  if (changes < 2) return { count: changes };
  if (coefficients.length === 3) {
    // With two sign changes, both real roots must be positive. The exact
    // discriminant distinguishes a double root from two very close rates.
    const [a, b, c] = coefficients;
    const discriminant = b * b - 4n * a * c;
    if (discriminant === 0n) return { count: 1, exact: Number(-b) / Number(2n * a) };
    return { count: discriminant > 0n ? 2 : 0 };
  }
  if (depth >= 64) return undefined; // Unresolved cluster, never guess a winner.
  const right = shiftOne(coefficients);
  const atOne = right.at(-1) === 0n;
  const upper = positiveRoots(right, depth + 1); // x = 1 + y
  const lower = positiveRoots(shiftOne(coefficients.slice().reverse()), depth + 1); // x = 1 / (1 + y)
  const count = Number(atOne) + (upper?.count ?? 0) + (lower?.count ?? 0);
  if (count > 1) return { count };
  if (!upper || !lower) return undefined;
  if (atOne) return { count, exact: 1 };
  if (upper.exact !== undefined) return { count, exact: 1 + upper.exact };
  if (lower.exact !== undefined) return { count, exact: 1 / (1 + lower.exact) };
  return { count };
}

export function internalRateReview(initial: number, values: readonly number[]): InternalRateReview {
  const unverified = { status: "unverified", value: null } as const;
  if (!(initial > 0) || !Number.isFinite(initial) || !values.length || values.some(value => !Number.isFinite(value))) return unverified;
  const flows = values.slice();
  while (flows.at(-1) === 0) flows.pop();
  const nonZero = [-initial, ...flows].filter(value => value !== 0);
  const changes = nonZero.slice(1).filter((value, index) => Math.sign(value) !== Math.sign(nonZero[index])).length;
  if (!changes) return { status: "none", value: null };
  if (changes > 1) {
    if (flows.length > 40) return unverified; // Same maximum term as the finance model.
    const roots = positiveRoots(integerCoefficients([-initial, ...flows]));
    if (!roots) return unverified;
    if (roots.count === 0) return { status: "none", value: null };
    if (roots.count > 1) return { status: "multiple", value: null };
    if (roots.exact !== undefined) {
      const value = (roots.exact - 1) * 100;
      return Number.isFinite(value) && value > -100 ? { status: "unique", value } : unverified;
    }
  }
  // A single sign-crossing root is bracketed by zero and positive infinity.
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
  const value = (lower + (upper - lower) / 2 - 1) * 100;
  return Number.isFinite(value) && value > -100 ? { status: "unique", value } : unverified;
}

export function internalRate(initial: number, values: readonly number[]): number {
  return internalRateReview(initial, values).value ?? NaN;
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
