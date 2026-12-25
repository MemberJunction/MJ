import Decimal from 'decimal.js';
import { AssertFiniteNumber, EnsureFiniteResult, FinancialMathError } from './errors.js';

/** Milliseconds in one UTC calendar day (24 × 60 × 60 × 1000). */
const MS_PER_UTC_DAY = 86_400_000;
/** Excel `XNPV`/`XIRR` year day-count basis. */
const XIRR_DAY_BASIS = 365;
/** Default starting guess used by Excel `IRR`, `XIRR`, and `RATE`. */
const DEFAULT_RATE_GUESS = 0.1;
/** Default convergence step count for 1D numerical root-finding solvers (Newton/Brent). */
const SOLVER_CONVERGENCE_STEPS = 200;
/** Root convergence tolerance guaranteeing better than `1e-10` accuracy across financial equations. */
const SOLVER_TOLERANCE = 1e-12;
/** Minimum normalized bracket endpoint residual required to distinguish a real sign change from float64 cancellation noise. */
const BRACKET_NOISE_FLOOR = SOLVER_TOLERANCE;
/** Relative residual tolerance accepted once a Newton-Raphson step has converged. */
const NEWTON_RESIDUAL_TOLERANCE = 1e-8;
/** Maximum relative Newton step `|f / f'| / (1 + |x|)` allowed for residual-based early exit. */
const NEWTON_STEP_TOLERANCE = 1e-8;
/** Working precision digits used when netting same-day XIRR cash flows to eliminate cancellation. */
const XIRR_NETTING_PRECISION = 34;

const NettingDecimal = Decimal.clone({ precision: XIRR_NETTING_PRECISION });
/** Relative residual tolerance accepted when Brent reaches its iteration limit. */
const BRENT_FALLBACK_TOLERANCE = 1e-7;
/** Relative derivative floor below which Newton abandons the tangent step for bracketing. */
const MIN_DERIVATIVE_SCALE = 1e-18;
/** Lower bound just above `-1` for the linear scan phase; deep-loss roots in `(-1, RATE_LOWER_BOUND]` are searched in `u = ln(1 + r)` space. */
const RATE_LOWER_BOUND = -0.999_999;
/** Step size in `u = ln(1 + r)` space when scanning downward toward `r -> -1` for deep-loss roots. */
const LOG_RATE_SCAN_STEP = 0.5;
/** Smallest `u = ln(1 + r)` where `Math.expm1(u)` remains strictly above `-1` in IEEE-754 float64 (`ln(EPSILON / 2)`). */
const LOG_RATE_FLOOR = Math.log(Number.EPSILON / 2);
/** Initial upper search bound for Brent bracketing before geometric expansion (10,000% per period). */
const RATE_UPPER_BOUND = 100;
/** Geometric multiplier when expanding the upper bracket beyond `RATE_UPPER_BOUND`. */
const RATE_EXPANSION_FACTOR = 2;
/** Upper bound on geometric expansion doublings so `100 * 2^1024` covers the full IEEE-754 float64 range. */
const RATE_EXPANSION_MAX_STEPS = 1024;
/** Number of bracket intervals scanned across candidate rate ranges when Newton diverges. */
const BRACKET_SCAN_STEPS = 80;
/** Threshold on `|r * nper|` below which the Taylor series for the annuity derivative avoids `1 / r^2` cancellation. */
const ANNUITY_TAYLOR_PRODUCT_LIMIT = 1e-2;
/** Threshold on `|r|` below which the Taylor series for the annuity derivative avoids `1 / r^2` cancellation. */
const ANNUITY_TAYLOR_RATE_LIMIT = 1e-4;
/** Number of higher-order Taylor terms evaluated for the annuity factor derivative near `r = 0`. */
const ANNUITY_TAYLOR_TERMS = 6;
/** Excel `DB` fixed-declining-balance rate rounding multiplier (3 decimal places). */
const DB_RATE_PRECISION_FACTOR = 1000;
/** Default months in first year for Excel `DB`. */
const DEFAULT_DB_FIRST_YEAR_MONTHS = 12;
/** Default declining-balance acceleration factor for Excel `DDB`. */
const DEFAULT_DDB_FACTOR = 2;

/**
 * Input specification for multi-stage discounted cash flow (DCF) valuation.
 */
export interface DcfValuationInput {
  /** Explicit forecast-period unlevered free cash flows starting at period 1. */
  FreeCashFlows: ReadonlyArray<number>;
  /** Weighted average cost of capital (discount rate) as a decimal. */
  Wacc: number;
  /** Terminal value method: Gordon Growth perpetuity or EV/EBITDA-style exit multiple. */
  TerminalMethod: 'gordon-growth' | 'exit-multiple';
  /** Perpetual terminal growth rate (required for `'gordon-growth'`). */
  TerminalGrowthRate?: number;
  /** Terminal exit multiple (required for `'exit-multiple'`). */
  ExitMultiple?: number;
  /** Base metric multiplied by `ExitMultiple` (defaults to final-period FCF). */
  TerminalMetric?: number;
  /** Apply mid-year discounting convention (`t - 0.5`) to explicit FCFs. */
  MidYearConvention?: boolean;
  /** Net debt (total debt minus cash) subtracted from Enterprise Value to derive Equity Value. */
  NetDebt?: number;
  /** Diluted share count used to compute implied share price when positive. */
  ShareCount?: number;
  /** Optional WACC values for 2D sensitivity grid (Gordon Growth mode). */
  SensitivityWaccValues?: ReadonlyArray<number>;
  /** Optional terminal growth values for 2D sensitivity grid (Gordon Growth mode). */
  SensitivityGrowthValues?: ReadonlyArray<number>;
}

/**
 * Output of {@link CalculateDcfValuation}.
 */
export interface DcfValuationResult {
  /** Present value of each explicit forecast period's free cash flow. */
  DiscountedCashFlows: number[];
  /** Sum of discounted explicit-period free cash flows. */
  PresentValueOfExplicitFcfs: number;
  /** Undiscounted terminal value at the end of the explicit forecast horizon. */
  TerminalValue: number;
  /** Present value of the terminal value. */
  PresentValueOfTerminalValue: number;
  /** Implied Enterprise Value (`PV(FCFs) + PV(TerminalValue)`). */
  EnterpriseValue: number;
  /** Net debt deducted from Enterprise Value. */
  NetDebt: number;
  /** Implied Equity Value (`EnterpriseValue - NetDebt`). */
  EquityValue: number;
  /** Implied share price when `ShareCount` is provided. */
  ImpliedSharePrice?: number;
  /** Optional 2D sensitivity matrix (`rows = WACC`, `cols = terminal growth`, values = Enterprise Value). */
  SensitivityGrid?: {
    WaccValues: number[];
    GrowthValues: number[];
    EnterpriseValues: Array<Array<number | null>>;
  };
}

function toUtcDays(date: Date | string | number, label: string): number {
  if (typeof date === 'number') {
    AssertFiniteNumber(date, label);
    return date;
  }
  if (date instanceof Date) {
    if (Number.isNaN(date.getTime())) {
      throw new FinancialMathError('#VALUE!', `${label} is an invalid Date.`);
    }
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / MS_PER_UTC_DAY;
  }
  if (typeof date === 'string') {
    const trimmed = date.trim();
    const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
    if (isoMatch) {
      const year = Number(isoMatch[1]);
      const month = Number(isoMatch[2]);
      const day = Number(isoMatch[3]);
      const dt = new Date(Date.UTC(year, month - 1, day));
      if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
        throw new FinancialMathError('#VALUE!', `${label} is not a valid calendar date.`);
      }
      return dt.getTime() / MS_PER_UTC_DAY;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isNaN(parsed)) {
      throw new FinancialMathError('#VALUE!', `${label} is not a valid date string.`);
    }
    const dt = new Date(parsed);
    return Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()) / MS_PER_UTC_DAY;
  }
  throw new FinancialMathError('#VALUE!', `${label} must be a Date, ISO date string, or day count.`);
}

function hasSignChange(values: ReadonlyArray<number>): boolean {
  let hasPos = false;
  let hasNeg = false;
  for (const v of values) {
    if (v > 0) hasPos = true;
    else if (v < 0) hasNeg = true;
    if (hasPos && hasNeg) return true;
  }
  return false;
}

/** Residual value paired with the sum of absolute term magnitudes for scale-invariant checks. */
interface EvaluatedResidual {
  value: number;
  scale: number;
}

function maxAbsValue(values: ReadonlyArray<number>): number {
  let max = 0;
  for (let i = 0; i < values.length; i++) {
    const abs = Math.abs(values[i]);
    if (abs > max) max = abs;
  }
  return max;
}

function normalizeResidual(evalFn: (x: number) => EvaluatedResidual, x: number): number {
  const res = evalFn(x);
  if (!Number.isFinite(res.value) || !Number.isFinite(res.scale) || res.scale <= 0) {
    return Number.NaN;
  }
  return res.value / res.scale;
}

function pickClosestCandidate(candidates: ReadonlyArray<number>, target: number): number | null {
  if (candidates.length === 0) return null;
  let best = candidates[0];
  let bestDist = Math.abs(best - target);
  for (let i = 1; i < candidates.length; i++) {
    const dist = Math.abs(candidates[i] - target);
    if (dist < bestDist) {
      best = candidates[i];
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Brent's method root finder over a sign-changing bracket `[a, b]` on a normalized residual.
 */
function solveBrent(
  fn: (x: number) => number,
  lower: number,
  upper: number,
  tolerance: number = SOLVER_TOLERANCE,
  maxIterations: number = SOLVER_CONVERGENCE_STEPS
): number | null {
  let a = lower;
  let b = upper;
  let fa = fn(a);
  let fb = fn(b);
  if (!Number.isFinite(fa) || !Number.isFinite(fb)) return null;
  if (Math.abs(fa) <= tolerance) return a;
  if (Math.abs(fb) <= tolerance) return b;
  if (fa * fb > 0) return null;

  if (Math.abs(fa) < Math.abs(fb)) {
    [a, b] = [b, a];
    [fa, fb] = [fb, fa];
  }

  let c = a;
  let fc = fa;
  let d = b - a;
  let e = d;
  let mflag = true;

  for (let iter = 0; iter < maxIterations; iter++) {
    if (Math.abs(fb) <= tolerance || Math.abs(b - a) <= tolerance * (1 + Math.abs(b))) {
      return b;
    }

    let s: number;
    if (fa !== fc && fb !== fc) {
      s =
        (a * fb * fc) / ((fa - fb) * (fa - fc)) +
        (b * fa * fc) / ((fb - fa) * (fb - fc)) +
        (c * fa * fb) / ((fc - fa) * (fc - fb));
    } else {
      s = b - (fb * (b - a)) / (fb - fa);
    }

    const cond1 = !(s > Math.min((3 * a + b) / 4, b) && s < Math.max((3 * a + b) / 4, b));
    const cond2 = mflag && Math.abs(s - b) >= Math.abs(b - c) / 2;
    const cond3 = !mflag && Math.abs(s - b) >= Math.abs(c - d) / 2;
    const cond4 = mflag && Math.abs(b - c) < tolerance;
    const cond5 = !mflag && Math.abs(c - d) < tolerance;

    if (cond1 || cond2 || cond3 || cond4 || cond5) {
      s = (a + b) / 2;
      mflag = true;
    } else {
      mflag = false;
    }

    const fs = fn(s);
    if (!Number.isFinite(fs)) return null;
    d = c;
    e = b - a;
    c = b;
    fc = fb;

    if (fa * fs < 0) {
      b = s;
      fb = fs;
    } else {
      a = s;
      fa = fs;
    }

    if (Math.abs(fa) < Math.abs(fb)) {
      [a, b] = [b, a];
      [fa, fb] = [fb, fa];
    }
    void e;
  }

  return Math.abs(fb) <= BRENT_FALLBACK_TOLERANCE ? b : null;
}

/**
 * Verify that `x` satisfies both the normalized residual tolerance and a converged,
 * well-defined Newton step `|f / f'| <= NEWTON_STEP_TOLERANCE * (1 + |x|)`.
 * Rejects runaway asymptotic tails where `f / scale -> 0` and identically-zero functions.
 */
function isConvergedNewtonRoot(
  evalFn: (x: number) => EvaluatedResidual,
  dfn: (x: number) => number,
  x: number,
  residualTolerance: number = SOLVER_TOLERANCE
): boolean {
  const { value: fx, scale } = evalFn(x);
  if (!Number.isFinite(fx) || !Number.isFinite(scale) || scale <= 0) return false;
  if (Math.abs(fx) > residualTolerance * scale) return false;
  const dfx = dfn(x);
  if (!Number.isFinite(dfx) || Math.abs(dfx) <= MIN_DERIVATIVE_SCALE * scale) return false;
  const step = fx / dfx;
  return Number.isFinite(step) && Math.abs(step) <= NEWTON_STEP_TOLERANCE * (1 + Math.abs(x));
}

/**
 * Verify that a root returned by `solveBrent` is backed by a sign-changing bracket above
 * the float64 noise floor and satisfies a residual check (plus a Newton-step check whenever
 * either bracket endpoint lies within the noise floor).
 */
function isValidBrentRoot(
  evalFn: (x: number) => EvaluatedResidual,
  dfn: (x: number) => number,
  x: number,
  fa: number,
  fb: number
): boolean {
  if (!Number.isFinite(x)) return false;
  if (Math.max(Math.abs(fa), Math.abs(fb)) <= BRACKET_NOISE_FLOOR) return false;
  const { value: fx, scale } = evalFn(x);
  if (!Number.isFinite(fx) || !Number.isFinite(scale) || scale <= 0) return false;
  if (Math.abs(fx) > BRENT_FALLBACK_TOLERANCE * scale) return false;
  if (Math.min(Math.abs(fa), Math.abs(fb)) > BRACKET_NOISE_FLOOR) return true;
  return isConvergedNewtonRoot(evalFn, dfn, x, BRENT_FALLBACK_TOLERANCE);
}

/**
 * Geometrically expands the upper bracket past `startX` to locate roots above `RATE_UPPER_BOUND`
 * (e.g. short-holding-period XIRRs or extreme positive IRRs/RATEs).
 */
function expandUpperBracket(
  fn: (x: number) => number,
  evalFn: (x: number) => EvaluatedResidual,
  dfn: (x: number) => number,
  startX: number,
  startF: number
): number | null {
  if (startX <= 0 || !Number.isFinite(startF)) return null;
  let prevX = startX;
  let prevF = startF;
  for (let step = 0; step < RATE_EXPANSION_MAX_STEPS; step++) {
    const curX = prevX * RATE_EXPANSION_FACTOR;
    if (!Number.isFinite(curX) || curX <= prevX) break;
    const curF = fn(curX);
    if (!Number.isFinite(curF)) break;
    if (
      Math.abs(curF) <= SOLVER_TOLERANCE &&
      Math.abs(prevF) > BRACKET_NOISE_FLOOR &&
      isConvergedNewtonRoot(evalFn, dfn, curX)
    ) {
      return curX;
    }
    if (prevF * curF < 0 && Math.max(Math.abs(prevF), Math.abs(curF)) > BRACKET_NOISE_FLOOR) {
      const root = solveBrent(fn, prevX, curX);
      if (root !== null && isValidBrentRoot(evalFn, dfn, root, prevF, curF)) return root;
    }
    prevX = curX;
    prevF = curF;
  }
  return null;
}

/**
 * Compute `(1 + rate)^nper - 1` without catastrophic cancellation when `rate` is tiny.
 */
function compoundMinusOne(rate: number, nper: number): number {
  if (rate <= -1) {
    return Math.pow(1 + rate, nper) - 1;
  }
  return Math.expm1(nper * Math.log1p(rate));
}

/**
 * Compute `(1 + rate)^nper` using `log1p` when `rate > -1` so tiny rates retain full precision.
 */
function compoundFactor(rate: number, nper: number): number {
  if (rate <= -1) {
    return Math.pow(1 + rate, nper);
  }
  return Math.exp(nper * Math.log1p(rate));
}

/**
 * Compute the ordinary annuity factor `((1 + rate)^nper - 1) / rate` safely for all rates.
 */
function annuityFactor(rate: number, nper: number): number {
  if (rate === 0) return nper;
  return compoundMinusOne(rate, nper) / rate;
}

/**
 * Evaluate the derivative of the ordinary annuity factor `A(r, n) = ((1 + r)^n - 1) / r`.
 * Uses a binomial Taylor series near `r = 0` to eliminate `1 / r^2` catastrophic cancellation.
 */
function annuityFactorDerivative(rate: number, nper: number): number {
  if (Math.abs(rate * nper) < ANNUITY_TAYLOR_PRODUCT_LIMIT && Math.abs(rate) < ANNUITY_TAYLOR_RATE_LIMIT) {
    let coeff = (nper * (nper - 1)) / 2;
    let sum = coeff;
    let rPow = 1;
    for (let k = 1; k <= ANNUITY_TAYLOR_TERMS; k++) {
      coeff *= (nper - (k + 1)) / (k + 2);
      rPow *= rate;
      sum += coeff * (k + 1) * rPow;
    }
    return sum;
  }
  const minusOne = compoundMinusOne(rate, nper);
  const dTerm = nper * compoundFactor(rate, nper - 1);
  return (dTerm * rate - minusOne) / (rate * rate);
}

/**
 * Evaluate a normalized, sign-preserving cash-flow NPV in `u = ln(1 + r)` space.
 * Shifting exponents by `maxOffset` avoids overflow as `u -> -Infinity`, and dividing
 * by the sum of absolute discounted terms keeps the residual in `[-1, 1]`.
 */
function evalNormalizedCashFlowLogSpace(
  u: number,
  values: ReadonlyArray<number>,
  offsets: ReadonlyArray<number>,
  maxOffset: number
): number {
  let num = 0;
  let scale = 0;
  for (let i = 0; i < values.length; i++) {
    const term = values[i] * Math.exp(u * (maxOffset - offsets[i]));
    num += term;
    scale += Math.abs(term);
  }
  return scale === 0 || !Number.isFinite(num) || !Number.isFinite(scale) ? Number.NaN : num / scale;
}

/**
 * Return true if `u` sits at an exact zero of `fnU` where the residual strictly changes sign across `u`.
 */
function hasExactSignChangeAtLogPoint(fnU: (u: number) => number, u: number): boolean {
  const probeDelta = Math.max(SOLVER_TOLERANCE, NEWTON_STEP_TOLERANCE * (1 + Math.abs(u)));
  const lowU = Math.max(LOG_RATE_FLOOR, u - probeDelta);
  const highU = u + probeDelta;
  if (lowU >= u || highU <= u) return false;
  const fLow = fnU(lowU);
  const fHigh = fnU(highU);
  return (
    Number.isFinite(fLow) &&
    Number.isFinite(fHigh) &&
    fLow * fHigh < 0 &&
    Math.max(Math.abs(fLow), Math.abs(fHigh)) > BRACKET_NOISE_FLOOR
  );
}

/**
 * Search for a root in `u = ln(1 + r)` space from `uStart` down to `LOG_RATE_FLOOR`
 * so arbitrarily severe losses with representable rates in `(-1, -0.999999]` converge.
 */
function solveLogLowerBracket(fnU: (u: number) => number, uStart: number): number | null {
  if (!Number.isFinite(uStart) || uStart <= LOG_RATE_FLOOR) return null;
  let prevU = uStart;
  let prevF = fnU(prevU);
  if (prevF === 0 && hasExactSignChangeAtLogPoint(fnU, prevU)) {
    const r = Math.expm1(prevU);
    return Number.isFinite(r) && r > -1 ? r : null;
  }

  const maxSteps = Math.ceil((uStart - LOG_RATE_FLOOR) / LOG_RATE_SCAN_STEP);
  for (let step = 0; step < maxSteps && prevU > LOG_RATE_FLOOR; step++) {
    const curU = Math.max(LOG_RATE_FLOOR, prevU - LOG_RATE_SCAN_STEP);
    if (curU >= prevU) break;
    const curF = fnU(curU);
    if (curF === 0) {
      if (hasExactSignChangeAtLogPoint(fnU, curU)) {
        const r = Math.expm1(curU);
        return Number.isFinite(r) && r > -1 ? r : null;
      }
      prevU = curU;
      prevF = curF;
      continue;
    }
    if (
      Number.isFinite(prevF) &&
      Number.isFinite(curF) &&
      prevF * curF < 0 &&
      Math.max(Math.abs(prevF), Math.abs(curF)) > BRACKET_NOISE_FLOOR
    ) {
      const rootU = solveBrent(fnU, curU, prevU);
      if (rootU !== null) {
        const r = Math.expm1(rootU);
        if (Number.isFinite(r) && r > -1) return r;
      }
    }
    prevU = curU;
    prevF = curF;
  }

  return null;
}

function runNewton(
  evalFn: (x: number) => EvaluatedResidual,
  dfn: (x: number) => number,
  guess: number,
  lowerBound: number
): number | null {
  if (!Number.isFinite(guess) || guess <= lowerBound) return null;
  let x = guess;
  for (let iter = 0; iter < SOLVER_CONVERGENCE_STEPS; iter++) {
    const { value: fx, scale } = evalFn(x);
    if (!Number.isFinite(fx) || !Number.isFinite(scale) || scale <= 0) break;
    const dfx = dfn(x);
    if (!Number.isFinite(dfx) || Math.abs(dfx) <= MIN_DERIVATIVE_SCALE * scale) break;
    const step = fx / dfx;
    if (!Number.isFinite(step)) break;
    if (Math.abs(fx) <= SOLVER_TOLERANCE * scale && Math.abs(step) <= NEWTON_STEP_TOLERANCE * (1 + Math.abs(x))) {
      return x;
    }
    const next = x - step;
    if (!Number.isFinite(next) || next <= lowerBound) break;
    if (Math.abs(next - x) <= SOLVER_TOLERANCE * (1 + Math.abs(next))) {
      const nextRes = evalFn(next);
      if (
        Number.isFinite(nextRes.value) &&
        Number.isFinite(nextRes.scale) &&
        nextRes.scale > 0 &&
        Math.abs(nextRes.value) <= NEWTON_RESIDUAL_TOLERANCE * nextRes.scale
      ) {
        return next;
      }
    }
    x = next;
  }
  return null;
}

function buildScanGrid(lowerBound: number, upperBound: number): number[] {
  const grid: number[] = [];
  for (let i = 0; i <= BRACKET_SCAN_STEPS; i++) {
    const t = i / BRACKET_SCAN_STEPS;
    if (t < 0.5) {
      const s = t * 2;
      grid.push(lowerBound + (0.5 - lowerBound) * s);
    } else {
      const s = (t - 0.5) * 2;
      grid.push(0.5 * Math.pow(upperBound / 0.5, s));
    }
  }
  return grid;
}

/**
 * Hybrid Newton-Raphson + bracketed Brent solver with scale-invariant residual checks.
 * When the fallback grid scan finds multiple sign-change brackets, selects the root nearest
 * to `guess`. Also checks `u = ln(1 + r)` space for representable roots arbitrarily close to `-1`.
 */
function solveHybrid(
  evalFn: (x: number) => EvaluatedResidual,
  dfn: (x: number) => number,
  guess: number,
  lowerBound: number = RATE_LOWER_BOUND,
  upperBound: number = RATE_UPPER_BOUND,
  fnU?: (u: number) => number
): number | null {
  const newtonRoot = runNewton(evalFn, dfn, guess, lowerBound);
  if (newtonRoot !== null) return newtonRoot;

  const normFn = (x: number): number => normalizeResidual(evalFn, x);
  const grid = buildScanGrid(lowerBound, upperBound);
  const candidates: number[] = [];

  let prevX = grid[0];
  let prevF = normFn(prevX);
  if (Number.isFinite(prevF) && Math.abs(prevF) <= SOLVER_TOLERANCE && isConvergedNewtonRoot(evalFn, dfn, prevX)) {
    candidates.push(prevX);
  }

  for (let i = 1; i < grid.length; i++) {
    const curX = grid[i];
    const curF = normFn(curX);
    if (!Number.isFinite(curF)) {
      prevX = curX;
      prevF = curF;
      continue;
    }
    if (Math.abs(curF) <= SOLVER_TOLERANCE && isConvergedNewtonRoot(evalFn, dfn, curX)) {
      candidates.push(curX);
    } else if (
      Number.isFinite(prevF) &&
      prevF * curF < 0 &&
      Math.max(Math.abs(prevF), Math.abs(curF)) > BRACKET_NOISE_FLOOR
    ) {
      const root = solveBrent(normFn, prevX, curX);
      if (root !== null && isValidBrentRoot(evalFn, dfn, root, prevF, curF)) {
        candidates.push(root);
      }
    }
    prevX = curX;
    prevF = curF;
  }

  if (candidates.length === 0 || (Number.isFinite(guess) && guess > upperBound)) {
    const upperRoot = expandUpperBracket(normFn, evalFn, dfn, prevX, prevF);
    if (upperRoot !== null) candidates.push(upperRoot);
  }
  if (fnU && (candidates.length === 0 || (Number.isFinite(guess) && guess <= lowerBound))) {
    const lowerRoot = solveLogLowerBracket(fnU, Math.log1p(lowerBound));
    if (lowerRoot !== null) candidates.push(lowerRoot);
  }

  return pickClosestCandidate(candidates, Number.isFinite(guess) ? guess : DEFAULT_RATE_GUESS);
}

/**
 * Excel-compatible `NPV(rate, cashFlows)`: cash flows begin at period 1.
 */
export function Npv(rate: number, cashFlows: ReadonlyArray<number>): number {
  AssertFiniteNumber(rate, 'rate');
  if (rate === -1 && cashFlows.length > 0) {
    throw new FinancialMathError('#DIV/0!', 'rate cannot be -1 for NPV.');
  }
  let total = 0;
  const base = 1 + rate;
  for (let i = 0; i < cashFlows.length; i++) {
    const cf = AssertFiniteNumber(cashFlows[i], `cashFlows[${i}]`);
    total += cf / Math.pow(base, i + 1);
  }
  return EnsureFiniteResult(total, 'NPV');
}

/**
 * Excel-compatible `XNPV(rate, values, dates)` using the exact `365`-day year basis.
 */
export function Xnpv(
  rate: number,
  values: ReadonlyArray<number>,
  dates: ReadonlyArray<Date | string | number>
): number {
  AssertFiniteNumber(rate, 'rate');
  if (rate <= -1) {
    throw new FinancialMathError('#NUM!', 'rate must be greater than -1 for XNPV.');
  }
  if (values.length === 0 || values.length !== dates.length) {
    throw new FinancialMathError('#VALUE!', 'values and dates must be non-empty arrays of equal length.');
  }
  const d0 = toUtcDays(dates[0], 'dates[0]');
  const base = 1 + rate;
  let total = 0;
  for (let i = 0; i < values.length; i++) {
    const v = AssertFiniteNumber(values[i], `values[${i}]`);
    const di = toUtcDays(dates[i], `dates[${i}]`);
    if (di < d0) {
      throw new FinancialMathError('#NUM!', `dates[${i}] cannot precede dates[0] for XNPV.`);
    }
    const years = (di - d0) / XIRR_DAY_BASIS;
    total += v / Math.pow(base, years);
  }
  return EnsureFiniteResult(total, 'XNPV');
}

/**
 * Excel-compatible `IRR(values, guess?)` solved with hybrid Newton-Raphson + bracketed Brent.
 */
export function Irr(values: ReadonlyArray<number>, guess: number = DEFAULT_RATE_GUESS): number {
  AssertFiniteNumber(guess, 'guess');
  if (values.length < 2) {
    throw new FinancialMathError('#NUM!', 'IRR requires at least two cash flows.');
  }
  const clean = values.map((v, i) => AssertFiniteNumber(v, `values[${i}]`));
  if (!hasSignChange(clean)) {
    throw new FinancialMathError('#NUM!', 'IRR requires at least one positive and one negative cash flow.');
  }
  const maxAbs = maxAbsValue(clean);
  const normClean = clean.map((v) => v / maxAbs);

  let lastNonZeroIndex = 0;
  for (let i = normClean.length - 1; i >= 0; i--) {
    if (normClean[i] !== 0) {
      lastNonZeroIndex = i;
      break;
    }
  }
  const activeClean = normClean.slice(0, lastNonZeroIndex + 1);

  const evalFn = (r: number): EvaluatedResidual => {
    const base = 1 + r;
    let value = 0;
    let scale = 0;
    for (let i = 0; i < activeClean.length; i++) {
      const cf = activeClean[i];
      if (cf === 0) continue;
      const term = cf / Math.pow(base, i);
      value += term;
      scale += Math.abs(term);
    }
    return { value, scale };
  };
  const dfn = (r: number): number => {
    const base = 1 + r;
    let sum = 0;
    for (let i = 1; i < activeClean.length; i++) {
      const cf = activeClean[i];
      if (cf === 0) continue;
      sum -= (i * cf) / Math.pow(base, i + 1);
    }
    return sum;
  };

  const offsets = activeClean.map((_, i) => i);
  const maxOffset = lastNonZeroIndex;
  const fnU = (u: number): number => evalNormalizedCashFlowLogSpace(u, activeClean, offsets, maxOffset);

  const root = solveHybrid(evalFn, dfn, guess, RATE_LOWER_BOUND, RATE_UPPER_BOUND, fnU);
  if (root === null) {
    throw new FinancialMathError('#NUM!', 'IRR did not converge to a valid rate.');
  }
  return EnsureFiniteResult(root, 'IRR');
}

interface NettedCashFlows {
  values: number[];
  dayOffsets: number[];
}

function netCashFlowsByDay(values: ReadonlyArray<number>, rawDays: ReadonlyArray<number>): NettedCashFlows {
  const byDay = new Map<number, Decimal>();
  for (let i = 0; i < values.length; i++) {
    const day = rawDays[i];
    const current = byDay.get(day);
    const amount = new NettingDecimal(values[i]);
    byDay.set(day, current ? current.plus(amount) : amount);
  }

  const nonZeroDays = Array.from(byDay.entries())
    .filter(([, total]) => !total.isZero())
    .sort((a, b) => a[0] - b[0]);

  if (nonZeroDays.length < 2) {
    return { values: [], dayOffsets: [] };
  }

  const baseDay = nonZeroDays[0][0];
  return {
    values: nonZeroDays.map(([, total]) => EnsureFiniteResult(total.toNumber(), 'XIRR')),
    dayOffsets: nonZeroDays.map(([day]) => day - baseDay),
  };
}

/**
 * Excel-compatible `XIRR(values, dates, guess?)` using the exact `365`-day year basis.
 */
export function Xirr(
  values: ReadonlyArray<number>,
  dates: ReadonlyArray<Date | string | number>,
  guess: number = DEFAULT_RATE_GUESS
): number {
  AssertFiniteNumber(guess, 'guess');
  if (values.length < 2 || values.length !== dates.length) {
    throw new FinancialMathError('#VALUE!', 'values and dates must have equal length of at least 2.');
  }
  const clean = values.map((v, i) => AssertFiniteNumber(v, `values[${i}]`));
  if (!hasSignChange(clean)) {
    throw new FinancialMathError('#NUM!', 'XIRR requires at least one positive and one negative cash flow.');
  }
  const d0 = toUtcDays(dates[0], 'dates[0]');
  const rawDays = dates.map((d, i) => {
    const di = toUtcDays(d, `dates[${i}]`);
    if (di < d0) {
      throw new FinancialMathError('#NUM!', `dates[${i}] cannot precede dates[0] for XIRR.`);
    }
    return di;
  });
  const netted = netCashFlowsByDay(clean, rawDays);
  if (netted.values.length < 2 || !hasSignChange(netted.values)) {
    throw new FinancialMathError('#NUM!', 'XIRR requires at least one positive and one negative cash flow.');
  }
  const maxAbs = maxAbsValue(netted.values);
  const normClean = netted.values.map((v) => v / maxAbs);
  const yearOffsets = netted.dayOffsets.map((d) => d / XIRR_DAY_BASIS);

  const evalFn = (r: number): EvaluatedResidual => {
    const base = 1 + r;
    let value = 0;
    let scale = 0;
    for (let i = 0; i < normClean.length; i++) {
      const term = normClean[i] / Math.pow(base, yearOffsets[i]);
      value += term;
      scale += Math.abs(term);
    }
    return { value, scale };
  };
  const dfn = (r: number): number => {
    const base = 1 + r;
    let sum = 0;
    for (let i = 0; i < normClean.length; i++) {
      sum -= (yearOffsets[i] * normClean[i]) / Math.pow(base, yearOffsets[i] + 1);
    }
    return sum;
  };

  const maxOffset = yearOffsets.reduce((m, t) => (t > m ? t : m), 0);
  const fnU = (u: number): number => evalNormalizedCashFlowLogSpace(u, normClean, yearOffsets, maxOffset);

  const root = solveHybrid(evalFn, dfn, guess, RATE_LOWER_BOUND, RATE_UPPER_BOUND, fnU);
  if (root === null) {
    throw new FinancialMathError('#NUM!', 'XIRR did not converge to a valid rate.');
  }
  return EnsureFiniteResult(root, 'XIRR');
}

/**
 * Excel-compatible `MIRR(values, financeRate, reinvestRate)`.
 */
export function Mirr(values: ReadonlyArray<number>, financeRate: number, reinvestRate: number): number {
  AssertFiniteNumber(financeRate, 'financeRate');
  AssertFiniteNumber(reinvestRate, 'reinvestRate');
  const n = values.length;
  if (n < 2) {
    throw new FinancialMathError('#DIV/0!', 'MIRR requires at least two cash flows.');
  }
  if (financeRate === -1 || reinvestRate === -1) {
    throw new FinancialMathError('#DIV/0!', 'Rates cannot be -1 for MIRR.');
  }

  let pvNeg = 0;
  let fvPos = 0;
  for (let i = 0; i < n; i++) {
    const cf = AssertFiniteNumber(values[i], `values[${i}]`);
    if (cf < 0) {
      pvNeg += cf / Math.pow(1 + financeRate, i);
    } else if (cf > 0) {
      fvPos += cf * Math.pow(1 + reinvestRate, n - 1 - i);
    }
  }

  if (pvNeg === 0 || fvPos === 0) {
    throw new FinancialMathError('#DIV/0!', 'MIRR requires at least one positive and one negative cash flow.');
  }
  return EnsureFiniteResult(Math.pow(-fvPos / pvNeg, 1 / (n - 1)) - 1, 'MIRR');
}

/**
 * Excel-compatible `PMT(rate, nper, pv, fv?, type?)`.
 */
export function Pmt(rate: number, nper: number, pv: number, fv: number = 0, type: number = 0): number {
  AssertFiniteNumber(rate, 'rate');
  AssertFiniteNumber(nper, 'nper');
  AssertFiniteNumber(pv, 'pv');
  AssertFiniteNumber(fv, 'fv');
  if (nper === 0) {
    throw new FinancialMathError('#NUM!', 'nper cannot be zero for PMT.');
  }
  const t = type ? 1 : 0;
  if (rate === 0) {
    return EnsureFiniteResult(-(pv + fv) / nper, 'PMT');
  }
  const pvif = compoundFactor(rate, nper);
  const pmtValue = -(pv * pvif + fv) / ((1 + rate * t) * annuityFactor(rate, nper));
  return EnsureFiniteResult(pmtValue, 'PMT');
}

/**
 * Excel-compatible `FV(rate, nper, pmt, pv?, type?)`.
 */
export function Fv(rate: number, nper: number, pmtValue: number, pv: number = 0, type: number = 0): number {
  AssertFiniteNumber(rate, 'rate');
  AssertFiniteNumber(nper, 'nper');
  AssertFiniteNumber(pmtValue, 'pmt');
  AssertFiniteNumber(pv, 'pv');
  const t = type ? 1 : 0;
  if (rate === 0) {
    return EnsureFiniteResult(-(pv + pmtValue * nper), 'FV');
  }
  const term = compoundFactor(rate, nper);
  const result = -pv * term - pmtValue * (1 + rate * t) * annuityFactor(rate, nper);
  return EnsureFiniteResult(result, 'FV');
}

/**
 * Excel-compatible `PV(rate, nper, pmt, fv?, type?)`.
 */
export function Pv(rate: number, nper: number, pmtValue: number, fv: number = 0, type: number = 0): number {
  AssertFiniteNumber(rate, 'rate');
  AssertFiniteNumber(nper, 'nper');
  AssertFiniteNumber(pmtValue, 'pmt');
  AssertFiniteNumber(fv, 'fv');
  const t = type ? 1 : 0;
  if (rate === 0) {
    return EnsureFiniteResult(-(fv + pmtValue * nper), 'PV');
  }
  const term = compoundFactor(rate, nper);
  const result = (-pmtValue * (1 + rate * t) * annuityFactor(rate, nper) - fv) / term;
  return EnsureFiniteResult(result, 'PV');
}

/**
 * Excel-compatible `IPMT(rate, per, nper, pv, fv?, type?)`.
 */
export function Ipmt(
  rate: number,
  per: number,
  nper: number,
  pv: number,
  fv: number = 0,
  type: number = 0
): number {
  AssertFiniteNumber(rate, 'rate');
  AssertFiniteNumber(per, 'per');
  AssertFiniteNumber(nper, 'nper');
  AssertFiniteNumber(pv, 'pv');
  AssertFiniteNumber(fv, 'fv');
  if (per < 1 || per > nper) {
    throw new FinancialMathError('#NUM!', 'per must be between 1 and nper for IPMT.');
  }
  const t = type ? 1 : 0;
  if (t === 1 && per === 1) {
    return 0;
  }
  const pmtValue = Pmt(rate, nper, pv, fv, t);
  let interest: number;
  if (t === 1) {
    interest = (Fv(rate, per - 2, pmtValue, pv, 1) - pmtValue) * rate;
  } else {
    interest = Fv(rate, per - 1, pmtValue, pv, 0) * rate;
  }
  return EnsureFiniteResult(interest, 'IPMT');
}

/**
 * Excel-compatible `PPMT(rate, per, nper, pv, fv?, type?)`.
 */
export function Ppmt(
  rate: number,
  per: number,
  nper: number,
  pv: number,
  fv: number = 0,
  type: number = 0
): number {
  const t = type ? 1 : 0;
  const pmtValue = Pmt(rate, nper, pv, fv, t);
  const ipmtValue = Ipmt(rate, per, nper, pv, fv, t);
  return EnsureFiniteResult(pmtValue - ipmtValue, 'PPMT');
}

/**
 * Excel-compatible `NPER(rate, pmt, pv, fv?, type?)`.
 */
export function Nper(rate: number, pmtValue: number, pv: number, fv: number = 0, type: number = 0): number {
  AssertFiniteNumber(rate, 'rate');
  AssertFiniteNumber(pmtValue, 'pmt');
  AssertFiniteNumber(pv, 'pv');
  AssertFiniteNumber(fv, 'fv');
  const t = type ? 1 : 0;
  if (rate === 0) {
    if (pmtValue === 0) {
      throw new FinancialMathError('#DIV/0!', 'pmt cannot be zero when rate is zero in NPER.');
    }
    return EnsureFiniteResult(-(pv + fv) / pmtValue, 'NPER');
  }
  const pmtAdj = pmtValue * (1 + rate * t);
  const num = pmtAdj - fv * rate;
  const den = pv * rate + pmtAdj;
  if (den === 0 || num / den <= 0 || rate <= -1) {
    throw new FinancialMathError('#NUM!', 'Invalid cash flows for NPER logarithm.');
  }
  const delta = -(rate * (pv + fv)) / den;
  const logNum = Math.abs(delta) < 0.5 ? Math.log1p(delta) : Math.log(num / den);
  return EnsureFiniteResult(logNum / Math.log1p(rate), 'NPER');
}

/**
 * Excel-compatible `RATE(nper, pmt, pv, fv?, type?, guess?)`.
 */
export function Rate(
  nper: number,
  pmtValue: number,
  pv: number,
  fv: number = 0,
  type: number = 0,
  guess: number = DEFAULT_RATE_GUESS
): number {
  AssertFiniteNumber(nper, 'nper');
  AssertFiniteNumber(pmtValue, 'pmt');
  AssertFiniteNumber(pv, 'pv');
  AssertFiniteNumber(fv, 'fv');
  AssertFiniteNumber(guess, 'guess');
  if (nper <= 0) {
    throw new FinancialMathError('#NUM!', 'nper must be positive for RATE.');
  }
  const t = type ? 1 : 0;
  const maxAbs = maxAbsValue([pv, pmtValue, fv]);
  if (maxAbs === 0) {
    return EnsureFiniteResult(guess, 'RATE');
  }
  const normPv = pv / maxAbs;
  const normPmt = pmtValue / maxAbs;
  const normFv = fv / maxAbs;
  if (t === 1 && nper === 1 && normPv + normPmt === 0 && normFv === 0) {
    throw new FinancialMathError('#NUM!', 'RATE is undefined because the cash flow equation is identically zero.');
  }

  const evalFn = (r: number): EvaluatedResidual => {
    if (r === 0) {
      const pmtTerm = normPmt * nper;
      return {
        value: normPv + pmtTerm + normFv,
        scale: Math.abs(normPv) + Math.abs(pmtTerm) + Math.abs(normFv),
      };
    }
    const term = compoundFactor(r, nper);
    const pvTerm = normPv * term;
    const pmtTerm = normPmt * (1 + r * t) * annuityFactor(r, nper);
    return {
      value: pvTerm + pmtTerm + normFv,
      scale: Math.abs(pvTerm) + Math.abs(pmtTerm) + Math.abs(normFv),
    };
  };
  const dfn = (r: number): number => {
    if (r === 0) {
      return nper * normPv + normPmt * ((nper * (nper - 1)) / 2 + t * nper);
    }
    const dTerm = nper * compoundFactor(r, nper - 1);
    const ann = annuityFactor(r, nper);
    const dAnn = annuityFactorDerivative(r, nper);
    return normPv * dTerm + normPmt * (t * ann + (1 + r * t) * dAnn);
  };
  const fnU = (u: number): number => {
    const r = Math.expm1(u);
    const term = Math.exp(nper * u);
    const ann = r === 0 ? nper : Math.expm1(nper * u) / r;
    const pvTerm = normPv * term;
    const pmtTerm = normPmt * (1 + r * t) * ann;
    const num = pvTerm + pmtTerm + normFv;
    const scale = Math.abs(pvTerm) + Math.abs(pmtTerm) + Math.abs(normFv);
    return scale === 0 || !Number.isFinite(num) || !Number.isFinite(scale) ? Number.NaN : num / scale;
  };

  const root = solveHybrid(evalFn, dfn, guess, RATE_LOWER_BOUND, RATE_UPPER_BOUND, fnU);
  if (root === null) {
    throw new FinancialMathError('#NUM!', 'RATE did not converge to a valid rate.');
  }
  return EnsureFiniteResult(root, 'RATE');
}

/**
 * Excel-compatible `SLN(cost, salvage, life)`.
 */
export function Sln(cost: number, salvage: number, life: number): number {
  AssertFiniteNumber(cost, 'cost');
  AssertFiniteNumber(salvage, 'salvage');
  AssertFiniteNumber(life, 'life');
  if (life === 0) {
    throw new FinancialMathError('#DIV/0!', 'life cannot be zero for SLN.');
  }
  return EnsureFiniteResult((cost - salvage) / life, 'SLN');
}

/**
 * Excel-compatible `DB(cost, salvage, life, period, month?)` with exact 3-decimal rate rounding.
 */
export function Db(
  cost: number,
  salvage: number,
  life: number,
  period: number,
  month: number = DEFAULT_DB_FIRST_YEAR_MONTHS
): number {
  AssertFiniteNumber(cost, 'cost');
  AssertFiniteNumber(salvage, 'salvage');
  AssertFiniteNumber(life, 'life');
  AssertFiniteNumber(period, 'period');
  AssertFiniteNumber(month, 'month');
  if (cost < 0 || salvage < 0 || life <= 0 || period <= 0 || month < 1 || month > 12) {
    throw new FinancialMathError('#NUM!', 'Invalid parameter bounds for DB.');
  }
  const intPeriod = Math.trunc(period);
  const maxPeriod = month < 12 ? life + 1 : life;
  if (intPeriod > maxPeriod) {
    throw new FinancialMathError('#NUM!', 'period exceeds depreciable life in DB.');
  }
  if (cost === 0) return 0;

  const rawRate = 1 - Math.pow(salvage / cost, 1 / life);
  const depRate = Math.round(rawRate * DB_RATE_PRECISION_FACTOR) / DB_RATE_PRECISION_FACTOR;

  let totalDep = 0;
  let dep = 0;
  for (let p = 1; p <= intPeriod; p++) {
    if (p === 1) {
      dep = (cost * depRate * month) / 12;
    } else if (p > life) {
      dep = ((cost - totalDep) * depRate * (12 - month)) / 12;
    } else {
      dep = (cost - totalDep) * depRate;
    }
    totalDep += dep;
  }
  return EnsureFiniteResult(dep, 'DB');
}

/**
 * Excel-compatible `DDB(cost, salvage, life, period, factor?)` using the closed-form
 * declining-balance expression (matching fractional periods in Excel/LibreOffice).
 */
export function Ddb(
  cost: number,
  salvage: number,
  life: number,
  period: number,
  factor: number = DEFAULT_DDB_FACTOR
): number {
  AssertFiniteNumber(cost, 'cost');
  AssertFiniteNumber(salvage, 'salvage');
  AssertFiniteNumber(life, 'life');
  AssertFiniteNumber(period, 'period');
  AssertFiniteNumber(factor, 'factor');
  if (cost < 0 || salvage < 0 || life <= 0 || period <= 0 || period > life || factor <= 0) {
    throw new FinancialMathError('#NUM!', 'Invalid parameter bounds for DDB.');
  }
  if (cost <= salvage) {
    return 0;
  }

  const rate = factor / life;
  if (rate >= 1) {
    if (period <= 1) {
      return EnsureFiniteResult(cost - salvage, 'DDB');
    }
    return 0;
  }

  const oldValue = period < 1 ? cost : cost * Math.pow(1 - rate, period - 1);
  if (oldValue <= salvage) {
    return 0;
  }
  const newValue = Math.max(salvage, cost * Math.pow(1 - rate, period));
  return EnsureFiniteResult(Math.max(0, oldValue - newValue), 'DDB');
}

/**
 * Excel-compatible `EFFECT(nominalRate, npery)`.
 */
export function Effect(nominalRate: number, npery: number): number {
  AssertFiniteNumber(nominalRate, 'nominalRate');
  AssertFiniteNumber(npery, 'npery');
  const periods = Math.trunc(npery);
  if (nominalRate <= 0 || periods < 1) {
    throw new FinancialMathError('#NUM!', 'nominalRate must be > 0 and npery >= 1 for EFFECT.');
  }
  return EnsureFiniteResult(Math.pow(1 + nominalRate / periods, periods) - 1, 'EFFECT');
}

/**
 * Excel-compatible `NOMINAL(effectRate, npery)`.
 */
export function Nominal(effectRate: number, npery: number): number {
  AssertFiniteNumber(effectRate, 'effectRate');
  AssertFiniteNumber(npery, 'npery');
  const periods = Math.trunc(npery);
  if (effectRate <= 0 || periods < 1) {
    throw new FinancialMathError('#NUM!', 'effectRate must be > 0 and npery >= 1 for NOMINAL.');
  }
  return EnsureFiniteResult(periods * (Math.pow(1 + effectRate, 1 / periods) - 1), 'NOMINAL');
}

function computeTerminalValue(input: DcfValuationInput, finalFcf: number): number {
  if (input.TerminalMethod === 'gordon-growth') {
    const g = AssertFiniteNumber(input.TerminalGrowthRate ?? 0, 'TerminalGrowthRate');
    if (input.Wacc <= g) {
      throw new FinancialMathError('#NUM!', 'Wacc must exceed TerminalGrowthRate for Gordon Growth DCF.');
    }
    return (finalFcf * (1 + g)) / (input.Wacc - g);
  }
  if (input.ExitMultiple === undefined) {
    throw new FinancialMathError('#VALUE!', 'ExitMultiple is required for exit-multiple terminal value.');
  }
  const multiple = AssertFiniteNumber(input.ExitMultiple, 'ExitMultiple');
  const metric = AssertFiniteNumber(input.TerminalMetric ?? finalFcf, 'TerminalMetric');
  return metric * multiple;
}

/**
 * Compute a multi-stage Discounted Cash Flow (DCF) valuation with Gordon Growth or Exit Multiple
 * terminal value, optional mid-year discounting, net-debt bridge, and 2D WACC × growth sensitivity.
 */
export function CalculateDcfValuation(input: DcfValuationInput): DcfValuationResult {
  if (input.FreeCashFlows.length === 0) {
    throw new FinancialMathError('#VALUE!', 'FreeCashFlows must contain at least one explicit period.');
  }
  const wacc = AssertFiniteNumber(input.Wacc, 'Wacc');
  if (wacc <= -1) {
    throw new FinancialMathError('#NUM!', 'Wacc must be greater than -1.');
  }

  const midYear = Boolean(input.MidYearConvention);
  const netDebt = AssertFiniteNumber(input.NetDebt ?? 0, 'NetDebt');
  const n = input.FreeCashFlows.length;

  const discountedCashFlows: number[] = [];
  let pvFcfs = 0;
  for (let i = 0; i < n; i++) {
    const fcf = AssertFiniteNumber(input.FreeCashFlows[i], `FreeCashFlows[${i}]`);
    const exp = midYear ? i + 0.5 : i + 1;
    const pv = fcf / Math.pow(1 + wacc, exp);
    discountedCashFlows.push(EnsureFiniteResult(pv, 'DiscountedCashFlow'));
    pvFcfs += pv;
  }

  const finalFcf = AssertFiniteNumber(input.FreeCashFlows[n - 1], `FreeCashFlows[${n - 1}]`);
  const terminalValue = EnsureFiniteResult(computeTerminalValue(input, finalFcf), 'TerminalValue');
  // Under mid-year convention, a Gordon Growth perpetuity is anchored to mid-year cash flows and discounted at n - 0.5.
  const tvExponent = midYear && input.TerminalMethod === 'gordon-growth' ? n - 0.5 : n;
  const pvTerminal = EnsureFiniteResult(terminalValue / Math.pow(1 + wacc, tvExponent), 'PresentValueOfTerminalValue');
  const enterpriseValue = EnsureFiniteResult(pvFcfs + pvTerminal, 'EnterpriseValue');
  const equityValue = EnsureFiniteResult(enterpriseValue - netDebt, 'EquityValue');

  const result: DcfValuationResult = {
    DiscountedCashFlows: discountedCashFlows,
    PresentValueOfExplicitFcfs: EnsureFiniteResult(pvFcfs, 'PresentValueOfExplicitFcfs'),
    TerminalValue: terminalValue,
    PresentValueOfTerminalValue: pvTerminal,
    EnterpriseValue: enterpriseValue,
    NetDebt: netDebt,
    EquityValue: equityValue,
  };

  if (input.ShareCount !== undefined) {
    const shareCount = AssertFiniteNumber(input.ShareCount, 'ShareCount');
    if (shareCount <= 0) {
      throw new FinancialMathError('#DIV/0!', 'ShareCount must be positive.');
    }
    result.ImpliedSharePrice = EnsureFiniteResult(equityValue / shareCount, 'ImpliedSharePrice');
  }

  if (input.SensitivityWaccValues && input.SensitivityGrowthValues && input.TerminalMethod === 'gordon-growth') {
    const waccValues = [...input.SensitivityWaccValues];
    const growthValues = [...input.SensitivityGrowthValues];
    const matrix: Array<Array<number | null>> = [];
    for (const w of waccValues) {
      const row: Array<number | null> = [];
      for (const g of growthValues) {
        if (!Number.isFinite(w) || !Number.isFinite(g) || w <= g || w <= -1) {
          row.push(null);
          continue;
        }
        let rowPv = 0;
        for (let i = 0; i < n; i++) {
          const exp = midYear ? i + 0.5 : i + 1;
          rowPv += input.FreeCashFlows[i] / Math.pow(1 + w, exp);
        }
        const tv = (finalFcf * (1 + g)) / (w - g);
        row.push(EnsureFiniteResult(rowPv + tv / Math.pow(1 + w, tvExponent), 'SensitivityEV'));
      }
      matrix.push(row);
    }
    result.SensitivityGrid = {
      WaccValues: waccValues,
      GrowthValues: growthValues,
      EnterpriseValues: matrix,
    };
  }

  return result;
}
