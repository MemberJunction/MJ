import { AssertFiniteNumber, EnsureFiniteResult, FinancialMathError } from './errors.js';

/** `1 / sqrt(2 * pi)` for the standard normal PDF. */
const INV_SQRT_TWO_PI = 0.398_942_280_401_432_7;
/** `sqrt(2)` used when converting between `Phi(z)` and `erfc`. */
const SQRT_TWO = 1.414_213_562_373_095_1;
/** `1 / sqrt(2)` scaling factor for `erfc`. */
const INV_SQRT_TWO = 0.707_106_781_186_547_6;

// Acklam's rational approximation breakpoints for inverse standard normal CDF.
const ACKLAM_P_LOW = 0.02425;
const ACKLAM_P_HIGH = 1 - ACKLAM_P_LOW;

const ACKLAM_A = [
  -3.969_683_028_665_376e1,
  2.209_460_984_245_205e2,
  -2.759_285_104_469_687e2,
  1.383_577_518_672_69e2,
  -3.066_479_806_614_716e1,
  2.506_628_277_459_239,
];
const ACKLAM_B = [
  -5.447_609_879_822_406e1,
  1.615_858_368_580_409e2,
  -1.556_989_798_598_866e2,
  6.680_131_188_771_972e1,
  -1.328_068_155_288_572e1,
];
const ACKLAM_C = [
  -7.784_894_002_430_293e-3,
  -3.223_964_580_411_365e-1,
  -2.400_758_277_161_838,
  -2.549_732_539_343_734,
  4.374_664_141_464_968,
  2.938_163_982_698_783,
];
const ACKLAM_D = [
  7.784_695_709_041_462e-3,
  3.224_671_290_700_398e-1,
  2.445_134_137_142_996,
  3.754_408_661_907_416,
];

// W. J. Cody's rational Chebyshev coefficients for `erfc(x)` accurate to ~1e-15 across R.
const ERFC_A = [
  3.161_123_743_870_565_6,
  1.138_641_541_510_501_6e2,
  3.774_852_376_853_020_2e2,
  3.209_377_589_138_469_5e3,
  1.857_777_061_846_031_5e-1,
];
const ERFC_B = [
  2.360_129_095_234_412_1e1,
  2.440_246_379_344_441_7e2,
  1.282_616_526_077_372_3e3,
  2.844_236_833_439_170_6e3,
];
const ERFC_C = [
  5.641_884_969_886_700_9e-1,
  8.883_149_794_388_375_9,
  6.611_919_063_714_162_9e1,
  2.986_351_381_974_001_3e2,
  8.819_522_212_417_690_9e2,
  1.712_047_612_634_070_6e3,
  2.051_078_377_826_071_5e3,
  1.230_339_354_797_997_3e3,
  2.153_115_354_744_038_5e-8,
];
const ERFC_D = [
  1.574_492_611_070_983_5e1,
  1.176_939_508_913_125e2,
  5.371_811_018_620_098_6e2,
  1.621_389_574_566_690_2e3,
  3.290_799_235_733_459_6e3,
  4.362_619_090_143_247_2e3,
  3.439_367_674_143_721_6e3,
  1.230_339_354_803_749_4e3,
];
const ERFC_P = [
  3.053_266_349_612_323_4e-1,
  3.603_448_999_498_044_4e-1,
  1.257_817_261_112_292_5e-1,
  1.608_378_514_874_227_7e-2,
  6.587_491_615_298_378e-4,
  1.631_538_713_730_209_8e-2,
];
const ERFC_Q = [
  2.568_520_192_289_822_4,
  1.872_952_849_923_460_5,
  5.279_051_029_514_284_1e-1,
  6.051_834_131_244_131_9e-2,
  2.335_204_976_268_691_9e-3,
];
const ERFC_SQRT_PI_INV = 0.564_189_583_547_756_3;

/**
 * High-accuracy complementary error function `erfc(x)` using Cody's rational Chebyshev approximation
 * (maximum relative error `< 1e-14` across the entire real line).
 */
function erfcExact(x: number): number {
  const y = Math.abs(x);
  if (y <= 0.468_75) {
    const ysq = y * y;
    let xnum = ERFC_A[4] * ysq;
    let xden = ysq;
    for (let i = 0; i < 3; i++) {
      xnum = (xnum + ERFC_A[i]) * ysq;
      xden = (xden + ERFC_B[i]) * ysq;
    }
    const erfVal = (y * (xnum + ERFC_A[3])) / (xden + ERFC_B[3]);
    return x < 0 ? 1 + erfVal : 1 - erfVal;
  }
  if (y <= 4.0) {
    let xnum = ERFC_C[8] * y;
    let xden = y;
    for (let i = 0; i < 7; i++) {
      xnum = (xnum + ERFC_C[i]) * y;
      xden = (xden + ERFC_D[i]) * y;
    }
    const z = Math.trunc(y * 16) / 16;
    const del = (y - z) * (y + z);
    const result = Math.exp(-z * z) * Math.exp(-del) * ((xnum + ERFC_C[7]) / (xden + ERFC_D[7]));
    return x < 0 ? 2 - result : result;
  }
  if (y > 26.5) {
    return x < 0 ? 2 : 0;
  }
  const ysq = 1 / (y * y);
  let xnum = ERFC_P[5] * ysq;
  let xden = ysq;
  for (let i = 0; i < 4; i++) {
    xnum = (xnum + ERFC_P[i]) * ysq;
    xden = (xden + ERFC_Q[i]) * ysq;
  }
  const inner = (ysq * (xnum + ERFC_P[4])) / (xden + ERFC_Q[4]);
  const z = Math.trunc(y * 16) / 16;
  const del = (y - z) * (y + z);
  const result = (Math.exp(-z * z) * Math.exp(-del) * (ERFC_SQRT_PI_INV - inner)) / y;
  return x < 0 ? 2 - result : result;
}

function validateNumericArray(values: ReadonlyArray<number>, label: string): number[] {
  const out = new Array<number>(values.length);
  for (let i = 0; i < values.length; i++) {
    out[i] = AssertFiniteNumber(values[i], `${label}[${i}]`);
  }
  return out;
}

function computeMean(values: ReadonlyArray<number>): number {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

function computeVariance(values: ReadonlyArray<number>, sample: boolean): number {
  const minCount = sample ? 2 : 1;
  if (values.length < minCount) {
    throw new FinancialMathError('#DIV/0!', `Need at least ${minCount} values to compute variance.`);
  }
  const mean = computeMean(values);
  let sumSq = 0;
  let compensation = 0;
  for (let i = 0; i < values.length; i++) {
    const diff = values[i] - mean;
    sumSq += diff * diff;
    compensation += diff;
  }
  const adjusted = sumSq - (compensation * compensation) / values.length;
  const denom = sample ? values.length - 1 : values.length;
  return Math.max(0, adjusted / denom);
}

function validatePairedArrays(
  ys: ReadonlyArray<number>,
  xs: ReadonlyArray<number>,
  minCount: number,
  fnName: string
): { cleanYs: number[]; cleanXs: number[] } {
  if (ys.length !== xs.length) {
    throw new FinancialMathError('#VALUE!', `${fnName} requires arrays of equal length.`);
  }
  if (ys.length < minCount) {
    throw new FinancialMathError('#DIV/0!', `${fnName} requires at least ${minCount} data points.`);
  }
  return {
    cleanYs: validateNumericArray(ys, 'knownYs'),
    cleanXs: validateNumericArray(xs, 'knownXs'),
  };
}

function isConstantArray(values: ReadonlyArray<number>): boolean {
  if (values.length <= 1) return true;
  const first = values[0];
  for (let i = 1; i < values.length; i++) {
    if (values[i] !== first) return false;
  }
  return true;
}

function linearRegression(
  knownYs: ReadonlyArray<number>,
  knownXs: ReadonlyArray<number>,
  fnName: string
): { slope: number; intercept: number } {
  const { cleanYs, cleanXs } = validatePairedArrays(knownYs, knownXs, 2, fnName);
  if (isConstantArray(cleanXs)) {
    throw new FinancialMathError('#DIV/0!', `${fnName} encountered zero variance in X.`);
  }
  const meanX = computeMean(cleanXs);
  const meanY = computeMean(cleanYs);
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < cleanXs.length; i++) {
    const dx = cleanXs[i] - meanX;
    sxx += dx * dx;
    sxy += dx * (cleanYs[i] - meanY);
  }
  if (sxx === 0) {
    throw new FinancialMathError('#DIV/0!', `${fnName} encountered zero variance in X.`);
  }
  const slopeVal = sxy / sxx;
  const interceptVal = meanY - slopeVal * meanX;
  return { slope: slopeVal, intercept: interceptVal };
}

/**
 * Excel-compatible `VAR.S` (sample variance, denominator `n - 1`).
 */
export function VarS(values: ReadonlyArray<number>): number {
  const clean = validateNumericArray(values, 'values');
  return EnsureFiniteResult(computeVariance(clean, true), 'VAR.S');
}

/**
 * Excel-compatible `VAR.P` (population variance, denominator `n`).
 */
export function VarP(values: ReadonlyArray<number>): number {
  const clean = validateNumericArray(values, 'values');
  return EnsureFiniteResult(computeVariance(clean, false), 'VAR.P');
}

/**
 * Excel-compatible `STDEV.S` (sample standard deviation).
 */
export function StdevS(values: ReadonlyArray<number>): number {
  return EnsureFiniteResult(Math.sqrt(VarS(values)), 'STDEV.S');
}

/**
 * Excel-compatible `STDEV.P` (population standard deviation).
 */
export function StdevP(values: ReadonlyArray<number>): number {
  return EnsureFiniteResult(Math.sqrt(VarP(values)), 'STDEV.P');
}

/**
 * Excel-compatible `PERCENTILE.INC(values, k)` where `0 <= k <= 1`.
 */
export function PercentileInc(values: ReadonlyArray<number>, k: number): number {
  AssertFiniteNumber(k, 'k');
  const clean = validateNumericArray(values, 'values');
  if (clean.length === 0) {
    throw new FinancialMathError('#NUM!', 'PERCENTILE.INC requires at least one value.');
  }
  if (k < 0 || k > 1) {
    throw new FinancialMathError('#NUM!', 'k must be between 0 and 1 inclusive for PERCENTILE.INC.');
  }
  clean.sort((a, b) => a - b);
  const rank = k * (clean.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const weight = rank - lo;
  return EnsureFiniteResult(clean[lo] + weight * (clean[hi] - clean[lo]), 'PERCENTILE.INC');
}

/**
 * Excel-compatible `PERCENTILE.EXC(values, k)` where `1/(n+1) <= k <= n/(n+1)`.
 */
export function PercentileExc(values: ReadonlyArray<number>, k: number): number {
  AssertFiniteNumber(k, 'k');
  const clean = validateNumericArray(values, 'values');
  const n = clean.length;
  if (n === 0 || k <= 0 || k >= 1) {
    throw new FinancialMathError('#NUM!', 'PERCENTILE.EXC requires non-empty values and 0 < k < 1.');
  }
  const rank = k * (n + 1);
  if (rank < 1 || rank > n) {
    throw new FinancialMathError('#NUM!', 'k is outside the valid exclusive percentile range.');
  }
  clean.sort((a, b) => a - b);
  const lo = Math.floor(rank) - 1;
  const hi = Math.ceil(rank) - 1;
  const weight = rank - Math.floor(rank);
  return EnsureFiniteResult(clean[lo] + weight * (clean[hi] - clean[lo]), 'PERCENTILE.EXC');
}

/**
 * Excel-compatible `QUARTILE.INC(values, quart)` where `quart` is `0, 1, 2, 3, 4`.
 */
export function QuartileInc(values: ReadonlyArray<number>, quart: number): number {
  AssertFiniteNumber(quart, 'quart');
  const q = Math.trunc(quart);
  if (q < 0 || q > 4) {
    throw new FinancialMathError('#NUM!', 'quart must be an integer between 0 and 4.');
  }
  return PercentileInc(values, q / 4);
}

/**
 * Excel-compatible `COVARIANCE.P(array1, array2)`.
 */
export function CovarianceP(array1: ReadonlyArray<number>, array2: ReadonlyArray<number>): number {
  const { cleanYs, cleanXs } = validatePairedArrays(array1, array2, 1, 'COVARIANCE.P');
  const mean1 = computeMean(cleanYs);
  const mean2 = computeMean(cleanXs);
  let sum = 0;
  for (let i = 0; i < cleanYs.length; i++) {
    sum += (cleanYs[i] - mean1) * (cleanXs[i] - mean2);
  }
  return EnsureFiniteResult(sum / cleanYs.length, 'COVARIANCE.P');
}

/**
 * Excel-compatible `CORREL(array1, array2)` (Pearson correlation coefficient).
 */
export function Correl(array1: ReadonlyArray<number>, array2: ReadonlyArray<number>): number {
  const { cleanYs, cleanXs } = validatePairedArrays(array1, array2, 2, 'CORREL');
  if (isConstantArray(cleanYs) || isConstantArray(cleanXs)) {
    throw new FinancialMathError('#DIV/0!', 'CORREL requires non-zero variance in both arrays.');
  }
  const mean1 = computeMean(cleanYs);
  const mean2 = computeMean(cleanXs);
  let sum12 = 0;
  let sum11 = 0;
  let sum22 = 0;
  for (let i = 0; i < cleanYs.length; i++) {
    const d1 = cleanYs[i] - mean1;
    const d2 = cleanXs[i] - mean2;
    sum12 += d1 * d2;
    sum11 += d1 * d1;
    sum22 += d2 * d2;
  }
  if (sum11 === 0 || sum22 === 0) {
    throw new FinancialMathError('#DIV/0!', 'CORREL requires non-zero variance in both arrays.');
  }
  return EnsureFiniteResult(sum12 / Math.sqrt(sum11 * sum22), 'CORREL');
}

/**
 * Standard normal PDF / CDF helper (`NORM.S.DIST`).
 */
export function NormSDist(z: number, cumulative: boolean = true): number {
  AssertFiniteNumber(z, 'z');
  if (!cumulative) {
    return EnsureFiniteResult(INV_SQRT_TWO_PI * Math.exp(-0.5 * z * z), 'NORM.S.DIST');
  }
  return EnsureFiniteResult(0.5 * erfcExact(-z * INV_SQRT_TWO), 'NORM.S.DIST');
}

/**
 * Excel-compatible `NORM.S.INV(probability)` using Acklam rational approximation
 * refined with two Halley iterations for accuracy better than `1e-12`.
 */
export function NormSInv(probability: number): number {
  AssertFiniteNumber(probability, 'probability');
  if (probability <= 0 || probability >= 1) {
    throw new FinancialMathError('#NUM!', 'probability must lie strictly between 0 and 1.');
  }

  let z: number;
  if (probability < ACKLAM_P_LOW) {
    const q = Math.sqrt(-2 * Math.log(probability));
    z =
      (((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) * q + ACKLAM_C[5]) /
      ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1);
  } else if (probability <= ACKLAM_P_HIGH) {
    const q = probability - 0.5;
    const r = q * q;
    z =
      ((((((ACKLAM_A[0] * r + ACKLAM_A[1]) * r + ACKLAM_A[2]) * r + ACKLAM_A[3]) * r + ACKLAM_A[4]) * r + ACKLAM_A[5]) *
        q) /
      (((((ACKLAM_B[0] * r + ACKLAM_B[1]) * r + ACKLAM_B[2]) * r + ACKLAM_B[3]) * r + ACKLAM_B[4]) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - probability));
    z =
      -(((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) * q + ACKLAM_C[5]) /
      ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1);
  }

  // Two Halley refinement steps push error from ~1.15e-9 down to machine precision (~1e-15).
  for (let i = 0; i < 2; i++) {
    const err = 0.5 * erfcExact(-z * INV_SQRT_TWO) - probability;
    const pdf = INV_SQRT_TWO_PI * Math.exp(-0.5 * z * z);
    const u = err / pdf;
    z -= u / (1 + 0.5 * z * u);
  }

  return EnsureFiniteResult(z, 'NORM.S.INV');
}

/**
 * Excel-compatible `NORM.DIST(x, mean, standardDev, cumulative)`.
 */
export function NormDist(x: number, mean: number, standardDev: number, cumulative: boolean): number {
  AssertFiniteNumber(x, 'x');
  AssertFiniteNumber(mean, 'mean');
  AssertFiniteNumber(standardDev, 'standardDev');
  if (standardDev <= 0) {
    throw new FinancialMathError('#NUM!', 'standardDev must be strictly positive.');
  }
  const z = (x - mean) / standardDev;
  if (!cumulative) {
    return EnsureFiniteResult((INV_SQRT_TWO_PI / standardDev) * Math.exp(-0.5 * z * z), 'NORM.DIST');
  }
  return EnsureFiniteResult(0.5 * erfcExact(-z / SQRT_TWO), 'NORM.DIST');
}

/**
 * Excel-compatible `NORM.INV(probability, mean, standardDev)`.
 */
export function NormInv(probability: number, mean: number, standardDev: number): number {
  AssertFiniteNumber(mean, 'mean');
  AssertFiniteNumber(standardDev, 'standardDev');
  if (standardDev <= 0) {
    throw new FinancialMathError('#NUM!', 'standardDev must be strictly positive.');
  }
  return EnsureFiniteResult(mean + standardDev * NormSInv(probability), 'NORM.INV');
}

/**
 * Excel-compatible `LOGNORM.DIST(x, mean, standardDev, cumulative)`.
 */
export function LognormDist(x: number, mean: number, standardDev: number, cumulative: boolean): number {
  AssertFiniteNumber(x, 'x');
  AssertFiniteNumber(mean, 'mean');
  AssertFiniteNumber(standardDev, 'standardDev');
  if (x <= 0 || standardDev <= 0) {
    throw new FinancialMathError('#NUM!', 'x and standardDev must be strictly positive for LOGNORM.DIST.');
  }
  const z = (Math.log(x) - mean) / standardDev;
  if (!cumulative) {
    return EnsureFiniteResult((INV_SQRT_TWO_PI / (x * standardDev)) * Math.exp(-0.5 * z * z), 'LOGNORM.DIST');
  }
  return EnsureFiniteResult(NormSDist(z, true), 'LOGNORM.DIST');
}

/**
 * Excel-compatible `LOGNORM.INV(probability, mean, standardDev)`.
 */
export function LognormInv(probability: number, mean: number, standardDev: number): number {
  AssertFiniteNumber(mean, 'mean');
  AssertFiniteNumber(standardDev, 'standardDev');
  if (standardDev <= 0) {
    throw new FinancialMathError('#NUM!', 'standardDev must be strictly positive for LOGNORM.INV.');
  }
  return EnsureFiniteResult(Math.exp(mean + standardDev * NormSInv(probability)), 'LOGNORM.INV');
}

/**
 * Excel-compatible `CONFIDENCE.NORM(alpha, standardDev, size)`.
 */
export function ConfidenceNorm(alpha: number, standardDev: number, size: number): number {
  AssertFiniteNumber(alpha, 'alpha');
  AssertFiniteNumber(standardDev, 'standardDev');
  AssertFiniteNumber(size, 'size');
  const n = Math.trunc(size);
  if (alpha <= 0 || alpha >= 1 || standardDev <= 0 || n < 1) {
    throw new FinancialMathError('#NUM!', 'Invalid arguments for CONFIDENCE.NORM.');
  }
  const z = NormSInv(1 - alpha / 2);
  return EnsureFiniteResult((z * standardDev) / Math.sqrt(n), 'CONFIDENCE.NORM');
}

/**
 * Excel-compatible `SLOPE(knownYs, knownXs)`.
 */
export function Slope(knownYs: ReadonlyArray<number>, knownXs: ReadonlyArray<number>): number {
  return EnsureFiniteResult(linearRegression(knownYs, knownXs, 'SLOPE').slope, 'SLOPE');
}

/**
 * Excel-compatible `INTERCEPT(knownYs, knownXs)`.
 */
export function Intercept(knownYs: ReadonlyArray<number>, knownXs: ReadonlyArray<number>): number {
  return EnsureFiniteResult(linearRegression(knownYs, knownXs, 'INTERCEPT').intercept, 'INTERCEPT');
}

/**
 * Excel-compatible `FORECAST.LINEAR(x, knownYs, knownXs)`.
 */
export function ForecastLinear(
  x: number,
  knownYs: ReadonlyArray<number>,
  knownXs: ReadonlyArray<number>
): number {
  AssertFiniteNumber(x, 'x');
  const { slope, intercept } = linearRegression(knownYs, knownXs, 'FORECAST.LINEAR');
  return EnsureFiniteResult(intercept + slope * x, 'FORECAST.LINEAR');
}
