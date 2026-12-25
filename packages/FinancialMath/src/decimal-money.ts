import Decimal from 'decimal.js';
import { EnsureFiniteResult, FinancialMathError } from './errors.js';

/** Milliseconds in one UTC calendar day (24 × 60 × 60 × 1000). */
const MS_PER_UTC_DAY = 86_400_000;
/** Standard commercial banking year day-count basis. */
const DAYS_IN_360_YEAR = 360;
/** Standard fixed non-leap year day-count basis. */
const DAYS_IN_365_YEAR = 365;
/** Days in a leap calendar year for ACT/ACT ISDA proration. */
const DAYS_IN_LEAP_YEAR = 366;
/** Standard months per calendar year. */
const MONTHS_PER_YEAR = 12;
/** Default decimal scale for currency minor units (e.g. USD cents). */
const DEFAULT_DECIMAL_PLACES = 2;
/** Maximum allowed decimal places for fixed-precision money helpers (matches Decimal precision safety margin). */
const MAX_DECIMAL_PLACES = 18;
/** Default payment periods per year for amortization schedules (monthly). */
const DEFAULT_PAYMENTS_PER_YEAR = 12;
/** Working precision digits configured on the isolated Decimal constructor so financial division avoids drift. */
const DECIMAL_WORKING_PRECISION = 34;

const MoneyDecimal = Decimal.clone({ precision: DECIMAL_WORKING_PRECISION });

/**
 * Supported inputs accepted by exact decimal helpers.
 * Strings are preferred when callers hold exact decimal literals (e.g. `'13260.0325'`).
 */
export type DecimalInput = number | string | Decimal;

/**
 * Named rounding policies aligned with accounting standards (`ROUND_HALF_UP`, `ROUND_HALF_EVEN`).
 */
export type DecimalRoundingMode =
  | 'ROUND_HALF_UP'
  | 'ROUND_HALF_EVEN'
  | 'ROUND_HALF_DOWN'
  | 'ROUND_UP'
  | 'ROUND_DOWN'
  | 'ROUND_CEIL'
  | 'ROUND_FLOOR';

/**
 * Standard financial day-count conventions.
 */
export type DayCountConvention = 'ACT/360' | 'ACT/365' | 'ACT/ACT' | '30/360';

/**
 * Input specification for building an exact fixed-precision amortization schedule.
 */
export interface AmortizationScheduleInput {
  /** Initial principal / lease liability balance. */
  Principal: DecimalInput;
  /** Nominal annual interest rate expressed as a decimal (e.g. `0.06` for 6%). */
  AnnualRate: DecimalInput;
  /** Total number of amortization periods. */
  TotalPeriods: number;
  /** Number of compounding/payment periods per year (default `12`). */
  PaymentsPerYear?: number;
  /** Optional fixed periodic payment override; defaults to the exact level payment. */
  PaymentAmount?: DecimalInput;
  /** Currency minor-unit scale for rounding (default `2`). */
  DecimalPlaces?: number;
  /** Payment timing: `0` = end of period (ordinary annuity), `1` = beginning of period (annuity due). */
  Timing?: 0 | 1;
  /** Optional ISO date string or UTC Date for period 1; subsequent periods advance by `12 / PaymentsPerYear` months when aligned. */
  StartDate?: Date | string;
}

/**
 * Single period row emitted by {@link BuildAmortizationSchedule}.
 */
export interface AmortizationPeriodRow {
  /** 1-based period number. */
  Period: number;
  /** ISO calendar date (`YYYY-MM-DD`) when `StartDate` was provided. */
  Date?: string;
  /** Beginning balance entering this period. */
  BeginningBalance: number;
  /** Total cash payment in this period. */
  Payment: number;
  /** Interest expense / finance charge portion of payment. */
  Interest: number;
  /** Principal reduction portion of payment. */
  PrincipalPaid: number;
  /** Ending balance exiting this period (guaranteed exact `0` on final period). */
  EndingBalance: number;
}

/**
 * Complete amortization schedule with reconciled totals.
 */
export interface AmortizationScheduleResult {
  /** Periodic fixed payment before final-period penny true-up. */
  ScheduledPayment: number;
  /** Sum of all period payments. */
  TotalPayments: number;
  /** Sum of all period interest charges. */
  TotalInterest: number;
  /** Sum of all principal reductions (guaranteed equal to rounded `Principal`). */
  TotalPrincipal: number;
  /** Period-by-period schedule rows. */
  Schedule: AmortizationPeriodRow[];
}

function resolveRoundingMode(mode: DecimalRoundingMode): Decimal.Rounding {
  switch (mode) {
    case 'ROUND_HALF_UP':
      return Decimal.ROUND_HALF_UP;
    case 'ROUND_HALF_EVEN':
      return Decimal.ROUND_HALF_EVEN;
    case 'ROUND_HALF_DOWN':
      return Decimal.ROUND_HALF_DOWN;
    case 'ROUND_UP':
      return Decimal.ROUND_UP;
    case 'ROUND_DOWN':
      return Decimal.ROUND_DOWN;
    case 'ROUND_CEIL':
      return Decimal.ROUND_CEIL;
    case 'ROUND_FLOOR':
      return Decimal.ROUND_FLOOR;
  }
}

function toMoneyDecimal(value: DecimalInput, label: string): Decimal {
  try {
    const dec = new MoneyDecimal(value);
    if (!dec.isFinite()) {
      throw new FinancialMathError('#NUM!', `${label} must be finite.`);
    }
    return dec;
  } catch (err) {
    if (err instanceof FinancialMathError) throw err;
    throw new FinancialMathError('#VALUE!', `${label} is not a valid decimal value.`);
  }
}

function validateDecimalPlaces(decimalPlaces: number): number {
  if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > MAX_DECIMAL_PLACES) {
    throw new FinancialMathError('#VALUE!', `decimalPlaces must be an integer between 0 and ${MAX_DECIMAL_PLACES}.`);
  }
  return decimalPlaces;
}

/**
 * Round a value using exact base-10 `Decimal.js` arithmetic with no binary64 drift.
 */
export function RoundDecimal(
  value: DecimalInput,
  decimalPlaces: number = DEFAULT_DECIMAL_PLACES,
  roundingMode: DecimalRoundingMode = 'ROUND_HALF_UP'
): number {
  const scale = validateDecimalPlaces(decimalPlaces);
  const dec = toMoneyDecimal(value, 'value');
  const rounded = dec.toDecimalPlaces(scale, resolveRoundingMode(roundingMode));
  return EnsureFiniteResult(rounded.toNumber(), 'RoundDecimal');
}

/**
 * Add multiple values in exact base-10 arithmetic and optionally round to `decimalPlaces`.
 */
export function AddExact(
  values: ReadonlyArray<DecimalInput>,
  decimalPlaces?: number,
  roundingMode: DecimalRoundingMode = 'ROUND_HALF_UP'
): number {
  let acc = new MoneyDecimal(0);
  for (let i = 0; i < values.length; i++) {
    acc = acc.plus(toMoneyDecimal(values[i], `values[${i}]`));
  }
  const result =
    decimalPlaces === undefined
      ? acc
      : acc.toDecimalPlaces(validateDecimalPlaces(decimalPlaces), resolveRoundingMode(roundingMode));
  return EnsureFiniteResult(result.toNumber(), 'AddExact');
}

/**
 * Subtract `b` from `a` in exact base-10 arithmetic (e.g. `'13260.0325' - '9049.065' === 4210.9675`).
 */
export function SubtractExact(
  a: DecimalInput,
  b: DecimalInput,
  decimalPlaces?: number,
  roundingMode: DecimalRoundingMode = 'ROUND_HALF_UP'
): number {
  const diff = toMoneyDecimal(a, 'a').minus(toMoneyDecimal(b, 'b'));
  const result =
    decimalPlaces === undefined
      ? diff
      : diff.toDecimalPlaces(validateDecimalPlaces(decimalPlaces), resolveRoundingMode(roundingMode));
  return EnsureFiniteResult(result.toNumber(), 'SubtractExact');
}

/**
 * Allocate `total` proportionally across `weights` using the largest-remainder method
 * so that `SUM(result)` equals `RoundDecimal(total, decimalPlaces)` to the exact minor unit.
 * Handles negative totals cleanly by preserving sign while conserving magnitude.
 */
export function AllocateExact(
  total: DecimalInput,
  weights: ReadonlyArray<DecimalInput>,
  decimalPlaces: number = DEFAULT_DECIMAL_PLACES
): number[] {
  const scale = validateDecimalPlaces(decimalPlaces);
  if (weights.length === 0) {
    throw new FinancialMathError('#VALUE!', 'weights must contain at least one element.');
  }

  const decWeights = weights.map((w, idx) => {
    const dec = toMoneyDecimal(w, `weights[${idx}]`);
    if (dec.isNegative()) {
      throw new FinancialMathError('#VALUE!', `weights[${idx}] cannot be negative.`);
    }
    return dec;
  });

  const weightSum = decWeights.reduce((sum, w) => sum.plus(w), new MoneyDecimal(0));
  if (weightSum.isZero()) {
    throw new FinancialMathError('#DIV/0!', 'Sum of allocation weights must be greater than zero.');
  }

  const unitScale = new MoneyDecimal(10).pow(scale);
  const roundedTotal = toMoneyDecimal(total, 'total').toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
  const isNegative = roundedTotal.isNegative();
  const totalMinorUnits = roundedTotal.abs().times(unitScale).round();

  const floors: Decimal[] = [];
  const remainders: Array<{ index: number; remainder: Decimal }> = [];
  let floorSum = new MoneyDecimal(0);

  for (let i = 0; i < decWeights.length; i++) {
    const exactShare = totalMinorUnits.times(decWeights[i]).div(weightSum);
    const floorShare = exactShare.floor();
    floors.push(floorShare);
    floorSum = floorSum.plus(floorShare);
    remainders.push({ index: i, remainder: exactShare.minus(floorShare) });
  }

  const remainingUnits = totalMinorUnits.minus(floorSum).toNumber();
  remainders.sort((a, b) => {
    const cmp = b.remainder.cmp(a.remainder);
    return cmp !== 0 ? cmp : a.index - b.index;
  });

  for (let i = 0; i < remainingUnits; i++) {
    const targetIdx = remainders[i].index;
    floors[targetIdx] = floors[targetIdx].plus(1);
  }

  return floors.map((units) => {
    const signed = isNegative ? units.neg() : units;
    return EnsureFiniteResult(signed.div(unitScale).toNumber(), 'AllocateExact');
  });
}

/**
 * Prorate an amount across `activeDays / totalDays` with exact decimal rounding.
 */
export function ProrateExact(
  amount: DecimalInput,
  activeDays: DecimalInput,
  totalDays: DecimalInput,
  decimalPlaces: number = DEFAULT_DECIMAL_PLACES,
  roundingMode: DecimalRoundingMode = 'ROUND_HALF_UP'
): number {
  const scale = validateDecimalPlaces(decimalPlaces);
  const denom = toMoneyDecimal(totalDays, 'totalDays');
  if (denom.isZero()) {
    throw new FinancialMathError('#DIV/0!', 'totalDays cannot be zero.');
  }
  const value = toMoneyDecimal(amount, 'amount')
    .times(toMoneyDecimal(activeDays, 'activeDays'))
    .div(denom)
    .toDecimalPlaces(scale, resolveRoundingMode(roundingMode));
  return EnsureFiniteResult(value.toNumber(), 'ProrateExact');
}

function toUtcMidnightDate(input: Date | string, label: string): Date {
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) {
      throw new FinancialMathError('#VALUE!', `${label} is an invalid Date.`);
    }
    return new Date(Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate()));
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
    if (isoMatch) {
      const year = Number(isoMatch[1]);
      const month = Number(isoMatch[2]);
      const day = Number(isoMatch[3]);
      const dt = new Date(Date.UTC(year, month - 1, day));
      if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
        throw new FinancialMathError('#VALUE!', `${label} is not a valid calendar date.`);
      }
      return dt;
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new FinancialMathError('#VALUE!', `${label} is not a valid date string.`);
    }
    return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
  }
  throw new FinancialMathError('#VALUE!', `${label} must be a Date or ISO date string.`);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function computeActActIsdaFraction(start: Date, end: Date): number {
  const startYear = start.getUTCFullYear();
  const endYear = end.getUTCFullYear();
  if (startYear === endYear) {
    const days = (end.getTime() - start.getTime()) / MS_PER_UTC_DAY;
    return days / (isLeapYear(startYear) ? DAYS_IN_LEAP_YEAR : DAYS_IN_365_YEAR);
  }
  let total = 0;
  const endOfStartYear = new Date(Date.UTC(startYear + 1, 0, 1));
  const startDays = (endOfStartYear.getTime() - start.getTime()) / MS_PER_UTC_DAY;
  total += startDays / (isLeapYear(startYear) ? DAYS_IN_LEAP_YEAR : DAYS_IN_365_YEAR);

  for (let yr = startYear + 1; yr < endYear; yr++) {
    total += 1;
  }

  const startOfEndYear = new Date(Date.UTC(endYear, 0, 1));
  const endDays = (end.getTime() - startOfEndYear.getTime()) / MS_PER_UTC_DAY;
  total += endDays / (isLeapYear(endYear) ? DAYS_IN_LEAP_YEAR : DAYS_IN_365_YEAR);
  return total;
}

function computeThirty360UsFraction(start: Date, end: Date): number {
  const y1 = start.getUTCFullYear();
  const m1 = start.getUTCMonth() + 1;
  let d1 = start.getUTCDate();
  const y2 = end.getUTCFullYear();
  const m2 = end.getUTCMonth() + 1;
  let d2 = end.getUTCDate();

  if (d1 === 31) d1 = 30;
  if (d2 === 31 && d1 >= 30) d2 = 30;

  const days = (y2 - y1) * DAYS_IN_360_YEAR + (m2 - m1) * 30 + (d2 - d1);
  return days / DAYS_IN_360_YEAR;
}

/**
 * Compute the year fraction between `start` and `end` under the requested day-count convention.
 */
export function DayCountFraction(
  start: Date | string,
  end: Date | string,
  convention: DayCountConvention
): number {
  const s = toUtcMidnightDate(start, 'start');
  const e = toUtcMidnightDate(end, 'end');
  const sign = e.getTime() < s.getTime() ? -1 : 1;
  const lo = sign < 0 ? e : s;
  const hi = sign < 0 ? s : e;
  const actualDays = (hi.getTime() - lo.getTime()) / MS_PER_UTC_DAY;

  let fraction: number;
  switch (convention) {
    case 'ACT/360':
      fraction = actualDays / DAYS_IN_360_YEAR;
      break;
    case 'ACT/365':
      fraction = actualDays / DAYS_IN_365_YEAR;
      break;
    case 'ACT/ACT':
      fraction = computeActActIsdaFraction(lo, hi);
      break;
    case '30/360':
      fraction = computeThirty360UsFraction(lo, hi);
      break;
  }
  return EnsureFiniteResult(sign * fraction, 'DayCountFraction');
}

function computeLevelPaymentDecimal(
  principal: Decimal,
  periodRate: Decimal,
  totalPeriods: number,
  timing: 0 | 1,
  scale: number
): Decimal {
  if (periodRate.isZero()) {
    return principal.div(totalPeriods).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
  }
  const factor = new MoneyDecimal(1).plus(periodRate).pow(totalPeriods);
  const basePmt = principal.times(periodRate).times(factor).div(factor.minus(1));
  const adjusted = timing === 1 ? basePmt.div(new MoneyDecimal(1).plus(periodRate)) : basePmt;
  return adjusted.toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
}

function addMonthsIso(start: Date, monthOffset: number): string {
  const y = start.getUTCFullYear();
  const m0 = start.getUTCMonth() + monthOffset;
  const lastDay = new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
  const d = Math.min(start.getUTCDate(), lastDay);
  const dt = new Date(Date.UTC(y, m0, d));
  const yyyy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Build an exact `Decimal.js` effective-interest / loan / lease amortization schedule.
 * The final period absorbs any accumulated rounding residual so `EndingBalance === 0` exactly
 * and `TotalPrincipal === RoundDecimal(Principal, DecimalPlaces)`.
 */
export function BuildAmortizationSchedule(input: AmortizationScheduleInput): AmortizationScheduleResult {
  const scale = validateDecimalPlaces(input.DecimalPlaces ?? DEFAULT_DECIMAL_PLACES);
  const paymentsPerYear = input.PaymentsPerYear ?? DEFAULT_PAYMENTS_PER_YEAR;
  const timing: 0 | 1 = input.Timing ?? 0;

  if (!Number.isInteger(input.TotalPeriods) || input.TotalPeriods <= 0) {
    throw new FinancialMathError('#NUM!', 'TotalPeriods must be a positive integer.');
  }
  if (!Number.isFinite(paymentsPerYear) || paymentsPerYear <= 0) {
    throw new FinancialMathError('#VALUE!', 'PaymentsPerYear must be a positive number.');
  }

  const principal = toMoneyDecimal(input.Principal, 'Principal').toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
  if (principal.isNegative() || principal.isZero()) {
    throw new FinancialMathError('#NUM!', 'Principal must be positive.');
  }
  const annualRate = toMoneyDecimal(input.AnnualRate, 'AnnualRate');
  const periodRate = annualRate.div(paymentsPerYear);
  if (periodRate.lessThan(-1)) {
    throw new FinancialMathError('#NUM!', 'Periodic rate cannot be less than -100%.');
  }

  const scheduledPayment =
    input.PaymentAmount !== undefined
      ? toMoneyDecimal(input.PaymentAmount, 'PaymentAmount').toDecimalPlaces(scale, Decimal.ROUND_HALF_UP)
      : computeLevelPaymentDecimal(principal, periodRate, input.TotalPeriods, timing, scale);

  const startDate = input.StartDate !== undefined ? toUtcMidnightDate(input.StartDate, 'StartDate') : undefined;
  const monthsStep = MONTHS_PER_YEAR / paymentsPerYear;

  let balance = principal;
  let totalPayments = new MoneyDecimal(0);
  let totalInterest = new MoneyDecimal(0);
  let totalPrincipal = new MoneyDecimal(0);
  const schedule: AmortizationPeriodRow[] = [];

  for (let period = 1; period <= input.TotalPeriods; period++) {
    const beginningBalance = balance;
    const isFirstAnnuityDue = timing === 1 && period === 1;
    const isFinal = period === input.TotalPeriods;

    let interest: Decimal;
    let principalPaid: Decimal;
    let payment: Decimal;

    if (isFinal) {
      interest = isFirstAnnuityDue
        ? new MoneyDecimal(0)
        : beginningBalance.times(periodRate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
      principalPaid = beginningBalance;
      payment = principalPaid.plus(interest);
      balance = new MoneyDecimal(0);
    } else {
      interest = isFirstAnnuityDue
        ? new MoneyDecimal(0)
        : beginningBalance.times(periodRate).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
      const rawPrincipal = scheduledPayment.minus(interest);
      if (rawPrincipal.greaterThan(beginningBalance)) {
        principalPaid = beginningBalance;
        payment = principalPaid.plus(interest);
      } else {
        principalPaid = rawPrincipal;
        payment = scheduledPayment;
      }
      balance = beginningBalance.minus(principalPaid);
    }

    totalPayments = totalPayments.plus(payment);
    totalInterest = totalInterest.plus(interest);
    totalPrincipal = totalPrincipal.plus(principalPaid);

    const row: AmortizationPeriodRow = {
      Period: period,
      BeginningBalance: beginningBalance.toNumber(),
      Payment: payment.toNumber(),
      Interest: interest.toNumber(),
      PrincipalPaid: principalPaid.toNumber(),
      EndingBalance: balance.toNumber(),
    };
    if (startDate !== undefined && Number.isInteger(monthsStep)) {
      row.Date = addMonthsIso(startDate, (period - 1) * monthsStep);
    }
    schedule.push(row);
  }

  return {
    ScheduledPayment: scheduledPayment.toNumber(),
    TotalPayments: totalPayments.toNumber(),
    TotalInterest: totalInterest.toNumber(),
    TotalPrincipal: totalPrincipal.toNumber(),
    Schedule: schedule,
  };
}
