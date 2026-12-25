import { AssertFiniteNumber, FinancialMathError } from './errors.js';
import { NormSDist, NormSInv } from './statistics.js';

/** Symmetry tolerance when validating correlation matrices for Cholesky decomposition. */
const SYMMETRY_TOLERANCE = 1e-9;
/** Minimum pivot value accepted as strictly positive definite during Cholesky factorization. */
const POSITIVE_DEFINITE_TOLERANCE = 1e-12;
/** Default shape scaling parameter (`lambda`) for modified Beta-PERT distributions. */
const DEFAULT_PERT_LAMBDA = 4;
/** Maximum Lanczos/Lentz iterations for regularized incomplete beta evaluation. */
const BETA_MAX_ITERATIONS = 100;
/** Precision tolerance for incomplete beta evaluation and inversion. */
const BETA_TOLERANCE = 1e-10;
/** Binary search steps for inverting the monotone regularized incomplete beta CDF. */
const BETA_INVERT_STEPS = 48;
/** Lower standard-normal bound for z-indexed cubic Hermite lookup tables (falls back to exact evaluation outside). */
const Z_LUT_MIN = -6;
/** Upper standard-normal bound for z-indexed cubic Hermite lookup tables (falls back to exact evaluation outside). */
const Z_LUT_MAX = 6;
/** Interval count for z-indexed cubic Hermite lookup tables (`h = 12/256`; measured max error vs exact: < 1e-8 for Phi(z), < 1e-9 of range for PERT across tested shapes). */
const Z_LUT_INTERVALS = 256;
/** Grid spacing `h` for z-indexed cubic Hermite lookup tables. */
const Z_LUT_STEP = (Z_LUT_MAX - Z_LUT_MIN) / Z_LUT_INTERVALS;
/** Inverse grid spacing `1 / h` for fast table indexing. */
const Z_LUT_INV_STEP = 1 / Z_LUT_STEP;
/** Constant `-0.5 * ln(2 * pi)` for log-space standard normal PDF evaluation. */
const LOG_INV_SQRT_TWO_PI = -0.918_938_533_204_672_7;
/** Driver kind tag for normal marginals in the hot simulation loop. */
const DRIVER_KIND_NORMAL = 0;
/** Driver kind tag for lognormal marginals in the hot simulation loop. */
const DRIVER_KIND_LOGNORMAL = 1;
/** Driver kind tag for uniform marginals in the hot simulation loop. */
const DRIVER_KIND_UNIFORM = 2;
/** Driver kind tag for triangular marginals in the hot simulation loop. */
const DRIVER_KIND_TRIANGULAR = 3;
/** Driver kind tag for bernoulli marginals in the hot simulation loop. */
const DRIVER_KIND_BERNOULLI = 4;
/** Driver kind tag for PERT marginals using a z-indexed cubic Hermite table in the hot loop. */
const DRIVER_KIND_PERT = 5;
/** Default number of seeded samples used for Spearman rank sensitivity inside {@link RunTornadoSensitivity}. */
const DEFAULT_TORNADO_RANK_SAMPLES = 512;
/** Default Monte Carlo path count when not explicitly specified. */
const DEFAULT_PATH_COUNT = 10_000;
/** Default PRNG seed ensuring reproducible runs when caller omits one. */
const DEFAULT_PRNG_SEED = 42;
/** Default quantile used for Cash-at-Risk (`P50 - Q`). */
const DEFAULT_CAR_QUANTILE = 0.1;
/** Multiplier converting a 32-bit unsigned integer into `[0, 1)`. */
const INV_UINT32 = 1 / 4_294_967_296;
/** Standard two-pi constant used in Box-Muller Gaussian sampling. */
const TWO_PI = 2 * Math.PI;
/** Small floor preventing `Math.log(0)` inside Box-Muller transforms. */
const BOX_MULLER_MIN_U = 1e-15;

/**
 * Deterministic uniform PRNG returning floating-point numbers in `[0, 1)`.
 */
export interface SeededPrng {
  /** Emit next pseudo-random number in `[0, 1)`. */
  Next(): number;
}

/**
 * Supported parametric driver distributions for Monte Carlo & sensitivity engines.
 */
export type DistributionSpec =
  | { Kind: 'normal'; Mean: number; StdDev: number }
  | { Kind: 'lognormal'; Mu: number; Sigma: number }
  | { Kind: 'triangular'; Min: number; Mode: number; Max: number }
  | { Kind: 'pert'; Min: number; Mode: number; Max: number; Lambda?: number }
  | { Kind: 'uniform'; Min: number; Max: number }
  | { Kind: 'bernoulli'; Probability: number; LowValue?: number; HighValue?: number };

/**
 * Definition of a stochastic cash-flow or business driver in {@link RunCorrelatedMonteCarlo}.
 */
export interface MonteCarloDriver {
  /** Stable identifier used in tornado/sensitivity reporting. */
  Id: string;
  /** Human-readable driver label. */
  Name: string;
  /** Marginal probability distribution. */
  Distribution: DistributionSpec;
  /** Sign applied when summing default additive period cash flows (`1` = inflow, `-1` = outflow). */
  Sign?: 1 | -1;
  /** Optional per-period multiplier array (length `Periods`); defaults to `1` in every period. */
  PeriodWeights?: ReadonlyArray<number>;
}

/**
 * Configuration for {@link RunCorrelatedMonteCarlo}.
 */
export interface MonteCarloConfig {
  /** Number of simulated paths (e.g. `10_000`). */
  Paths?: number;
  /** Number of discrete time periods (e.g. `13` weeks). */
  Periods: number;
  /** Deterministic PRNG seed. */
  Seed?: number;
  /** Starting cash balance at `t = 0`. */
  StartingCash?: number;
  /** Minimum acceptable cash balance for breach probability calculation. */
  CashFloor?: number;
  /** Lower quantile used to compute `CashAtRisk = P50 - Q` (default `0.10`). */
  CashAtRiskQuantile?: number;
  /** Stochastic drivers. */
  Drivers: ReadonlyArray<MonteCarloDriver>;
  /** Optional symmetric positive-definite correlation matrix (`Drivers.length × Drivers.length`). */
  CorrelationMatrix?: ReadonlyArray<ReadonlyArray<number>>;
  /** Optional custom correlation matrix flag — set `false` to skip Spearman rank-correlation sorting on hot UI loops (default `true`). */
  ComputeDriverRankCorrelations?: boolean;
  /**
   * Optional custom path evaluator returning the period-`t` closing cash level for a sampled
   * driver vector. When omitted, closing cash accumulates `StartingCash + sum(Sign * driver * weight)`.
   */
  EvaluatePeriod?: (periodIndex: number, driverValues: Float64Array, prevCash: number) => number;
}

/**
 * Summary percentiles and moments for a single distribution slice.
 */
export interface DistributionSummary {
  P10: number;
  P25: number;
  P50: number;
  P75: number;
  P90: number;
  Mean: number;
  StdDev: number;
}

/**
 * Output of {@link RunCorrelatedMonteCarlo}.
 */
export interface MonteCarloResult {
  /** Number of executed simulation paths. */
  Paths: number;
  /** Number of simulated periods per path. */
  Periods: number;
  /** Per-period percentile fan statistics (`length === Periods`). */
  PeriodSummaries: DistributionSummary[];
  /** Distribution summary of final-period (`t = Periods - 1`) balance. */
  TerminalSummary: DistributionSummary;
  /** Distribution summary of per-path minimum (trough) balance. */
  TroughSummary: DistributionSummary;
  /** Probability in `[0, 1]` that a path's trough balance falls strictly below `CashFloor`. */
  BreachProbability: number;
  /** Cash-at-Risk computed on trough cash (`P50 - Q(CashAtRiskQuantile)`). */
  CashAtRisk: number;
  /** Spearman rank correlations between each driver's mean draw and path trough balance. */
  DriverRankCorrelations: Array<{ DriverId: string; DriverName: string; SpearmanRho: number }>;
  /** Wall-clock compute duration in milliseconds. */
  DurationMs: number;
}

/**
 * Configuration for one-way tornado and rank-correlation sensitivity analysis.
 */
export interface TornadoSensitivityConfig {
  /** Baseline driver values keyed by driver index (aligned with `Drivers`). */
  Drivers: ReadonlyArray<{
    Id: string;
    Name: string;
    BaseValue: number;
    LowValue: number;
    HighValue: number;
  }>;
  /** Objective function evaluated at baseline and at each driver's low/high swing. */
  Evaluate: (values: ReadonlyArray<number>) => number;
  /** Optional number of seeded samples across each driver's `[LowValue, HighValue]` range for Spearman ranking (default `512`). */
  RankSamples?: number;
  /** Optional deterministic PRNG seed used for Spearman rank-correlation sampling (default `42`). */
  Seed?: number;
}

/**
 * One driver's tornado bar and rank-correlation sensitivity result.
 */
export interface TornadoDriverImpact {
  DriverId: string;
  DriverName: string;
  BaseValue: number;
  LowInput: number;
  HighInput: number;
  LowOutcome: number;
  HighOutcome: number;
  Swing: number;
  AbsSwing: number;
  /** Spearman rank correlation between this driver and the objective over seeded low/high sampling. */
  SpearmanRho: number;
}

/**
 * Output of {@link RunTornadoSensitivity}.
 */
export interface TornadoSensitivityResult {
  /** Objective evaluated with all drivers at `BaseValue`. */
  BaseOutcome: number;
  /** Drivers sorted descending by `AbsSwing`. */
  Impacts: TornadoDriverImpact[];
  /** Drivers sorted descending by `|SpearmanRho|`. */
  RankCorrelations: Array<{ DriverId: string; DriverName: string; SpearmanRho: number }>;
}

/**
 * Create a fast, deterministic 32-bit `Mulberry32` pseudo-random number generator.
 */
export function CreateMulberry32(seed: number): SeededPrng {
  let state = seed >>> 0;
  return {
    Next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) * INV_UINT32;
    },
  };
}

function splitmix32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
}

function rotl32(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

/**
 * Create a deterministic `Xoshiro128**` pseudo-random number generator seeded via SplitMix32.
 */
export function CreateXoshiro128StarStar(seed: number): SeededPrng {
  const sm = splitmix32(seed);
  let s0 = sm();
  let s1 = sm();
  let s2 = sm();
  let s3 = sm();

  return {
    Next(): number {
      const result = Math.imul(rotl32(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
      const t = (s1 << 9) >>> 0;

      s2 = (s2 ^ s0) >>> 0;
      s3 = (s3 ^ s1) >>> 0;
      s1 = (s1 ^ s2) >>> 0;
      s0 = (s0 ^ s3) >>> 0;
      s2 = (s2 ^ t) >>> 0;
      s3 = rotl32(s3, 11);

      return result * INV_UINT32;
    },
  };
}

/**
 * Lower-triangular Cholesky decomposition (`A = L * L^T`) with strict symmetry and
 * positive-definiteness validation.
 */
export function CholeskyDecompose(matrix: ReadonlyArray<ReadonlyArray<number>>): number[][] {
  const n = matrix.length;
  if (n === 0) {
    throw new FinancialMathError('#VALUE!', 'Correlation matrix cannot be empty.');
  }
  const lower: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));

  for (let i = 0; i < n; i++) {
    if (matrix[i].length !== n) {
      throw new FinancialMathError('#VALUE!', 'Correlation matrix must be square.');
    }
    for (let j = 0; j < n; j++) {
      const v = matrix[i][j];
      if (!Number.isFinite(v)) {
        throw new FinancialMathError('#NUM!', `Correlation matrix entry [${i}][${j}] must be finite.`);
      }
      if (i === j) {
        if (Math.abs(v - 1) > SYMMETRY_TOLERANCE) {
          throw new FinancialMathError(
            '#VALUE!',
            `Correlation matrix diagonal entry [${i}][${i}] must equal 1 (got ${v}).`
          );
        }
      } else if (Math.abs(v) > 1 + SYMMETRY_TOLERANCE) {
        throw new FinancialMathError(
          '#VALUE!',
          `Correlation matrix entry [${i}][${j}] must lie in [-1, 1] (got ${v}).`
        );
      }
      if (Math.abs(v - matrix[j][i]) > SYMMETRY_TOLERANCE) {
        throw new FinancialMathError('#VALUE!', `Correlation matrix is not symmetric at [${i}][${j}].`);
      }
    }
  }

  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = 0;
      for (let k = 0; k < j; k++) {
        sum += lower[i][k] * lower[j][k];
      }
      if (i === j) {
        const diag = matrix[i][i] - sum;
        if (diag <= POSITIVE_DEFINITE_TOLERANCE) {
          throw new FinancialMathError(
            '#NUM!',
            `Correlation matrix is not positive definite at index ${i} (pivot=${diag}).`
          );
        }
        lower[i][j] = Math.sqrt(diag);
      } else {
        lower[i][j] = (matrix[i][j] - sum) / lower[j][j];
      }
    }
  }
  return lower;
}

function logGamma(z: number): number {
  const coeffs = [
    76.180_091_729_471_46,
    -86.505_320_329_416_77,
    24.014_098_240_830_91,
    -1.231_739_572_450_155,
    0.120_865_097_386_617_9e-2,
    -0.539_523_938_495_3e-5,
  ];
  let x = z;
  let y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000_000_000_190_015;
  for (let j = 0; j < coeffs.length; j++) {
    y += 1;
    ser += coeffs[j] / y;
  }
  return -tmp + Math.log((2.506_628_274_631_000_5 * ser) / x);
}

function betacf(a: number, b: number, x: number): number {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < 1e-30) d = 1e-30;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= BETA_MAX_ITERATIONS; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < 1e-30) d = 1e-30;
    c = 1 + aa / c;
    if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < 1e-30) d = 1e-30;
    c = 1 + aa / c;
    if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < BETA_TOLERANCE) break;
  }
  return h;
}

function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

function inverseRegularizedBeta(u: number, a: number, b: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < BETA_INVERT_STEPS; i++) {
    const mid = 0.5 * (lo + hi);
    if (regularizedIncompleteBeta(mid, a, b) < u) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

function validateDistributionSpec(spec: DistributionSpec, label: string): void {
  switch (spec.Kind) {
    case 'normal':
      if (!Number.isFinite(spec.Mean)) {
        throw new FinancialMathError('#VALUE!', `${label}: normal Mean must be finite.`);
      }
      if (!Number.isFinite(spec.StdDev) || spec.StdDev < 0) {
        throw new FinancialMathError('#NUM!', `${label}: normal StdDev must be finite and >= 0.`);
      }
      return;
    case 'lognormal':
      if (!Number.isFinite(spec.Mu)) {
        throw new FinancialMathError('#VALUE!', `${label}: lognormal Mu must be finite.`);
      }
      if (!Number.isFinite(spec.Sigma) || spec.Sigma < 0) {
        throw new FinancialMathError('#NUM!', `${label}: lognormal Sigma must be finite and >= 0.`);
      }
      return;
    case 'uniform':
      if (!Number.isFinite(spec.Min) || !Number.isFinite(spec.Max)) {
        throw new FinancialMathError('#VALUE!', `${label}: uniform Min and Max must be finite.`);
      }
      if (spec.Min > spec.Max) {
        throw new FinancialMathError('#NUM!', `${label}: uniform requires Min <= Max.`);
      }
      return;
    case 'triangular':
      if (!Number.isFinite(spec.Min) || !Number.isFinite(spec.Mode) || !Number.isFinite(spec.Max)) {
        throw new FinancialMathError('#VALUE!', `${label}: triangular Min, Mode, and Max must be finite.`);
      }
      if (spec.Min > spec.Mode || spec.Mode > spec.Max) {
        throw new FinancialMathError('#NUM!', `${label}: triangular requires Min <= Mode <= Max.`);
      }
      return;
    case 'pert': {
      if (!Number.isFinite(spec.Min) || !Number.isFinite(spec.Mode) || !Number.isFinite(spec.Max)) {
        throw new FinancialMathError('#VALUE!', `${label}: pert Min, Mode, and Max must be finite.`);
      }
      if (spec.Min > spec.Mode || spec.Mode > spec.Max) {
        throw new FinancialMathError('#NUM!', `${label}: pert requires Min <= Mode <= Max.`);
      }
      const lambda = spec.Lambda ?? DEFAULT_PERT_LAMBDA;
      if (!Number.isFinite(lambda) || lambda <= 0) {
        throw new FinancialMathError('#NUM!', `${label}: pert Lambda must be finite and > 0.`);
      }
      return;
    }
    case 'bernoulli': {
      if (!Number.isFinite(spec.Probability) || spec.Probability < 0 || spec.Probability > 1) {
        throw new FinancialMathError('#NUM!', `${label}: bernoulli Probability must be between 0 and 1.`);
      }
      const low = spec.LowValue ?? 0;
      const high = spec.HighValue ?? 1;
      if (!Number.isFinite(low) || !Number.isFinite(high)) {
        throw new FinancialMathError('#VALUE!', `${label}: bernoulli LowValue and HighValue must be finite.`);
      }
      return;
    }
  }
}

interface PertZTable {
  Values: Float64Array;
  Slopes: Float64Array;
  Min: number;
  Max: number;
  Span: number;
  Alpha: number;
  Beta: number;
}

let cachedNormSCdfTable: { Values: Float64Array; Slopes: Float64Array } | null = null;

function evalCubicHermite(
  values: Float64Array,
  slopes: Float64Array,
  z: number
): number {
  const scaled = (z - Z_LUT_MIN) * Z_LUT_INV_STEP;
  const idx = scaled | 0;
  const t = scaled - idx;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return (
    h00 * values[idx] +
    h10 * Z_LUT_STEP * slopes[idx] +
    h01 * values[idx + 1] +
    h11 * Z_LUT_STEP * slopes[idx + 1]
  );
}

function getNormSCdfTable(): { Values: Float64Array; Slopes: Float64Array } {
  if (cachedNormSCdfTable) return cachedNormSCdfTable;
  const count = Z_LUT_INTERVALS + 1;
  const values = new Float64Array(count);
  const slopes = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const z = Z_LUT_MIN + i * Z_LUT_STEP;
    values[i] = NormSDist(z, true);
    slopes[i] = NormSDist(z, false);
  }
  cachedNormSCdfTable = { Values: values, Slopes: slopes };
  return cachedNormSCdfTable;
}

function fastNormSCdf(z: number, values: Float64Array, slopes: Float64Array): number {
  if (z <= Z_LUT_MIN || z >= Z_LUT_MAX) {
    return NormSDist(z, true);
  }
  const u = evalCubicHermite(values, slopes, z);
  if (u < 0) return 0;
  if (u > 1) return 1;
  return u;
}

function buildPertZTable(min: number, mode: number, max: number, lambda: number): PertZTable {
  const count = Z_LUT_INTERVALS + 1;
  const values = new Float64Array(count);
  const slopes = new Float64Array(count);
  const span = max - min;
  if (span <= 0) {
    values.fill(min);
    return { Values: values, Slopes: slopes, Min: min, Max: max, Span: 0, Alpha: 1, Beta: 1 };
  }
  const alpha = 1 + (lambda * (mode - min)) / span;
  const beta = 1 + (lambda * (max - mode)) / span;
  const normTable = getNormSCdfTable();
  const logBetaNorm = logGamma(alpha + beta) - logGamma(alpha) - logGamma(beta);

  for (let i = 0; i < count; i++) {
    const z = Z_LUT_MIN + i * Z_LUT_STEP;
    const u = normTable.Values[i];
    const x = inverseRegularizedBeta(u, alpha, beta);
    values[i] = min + x * span;

    // Exact chain-rule derivative g'(z) = span * phi(z) / f_Beta(x; alpha, beta), evaluated in log space
    // to prevent overflow/underflow in extreme tails.
    const logPhi = LOG_INV_SQRT_TWO_PI - 0.5 * z * z;
    let logBetaPdf = logBetaNorm;
    if (alpha > 1) {
      logBetaPdf += (alpha - 1) * Math.log(Math.max(x, 1e-300));
    }
    if (beta > 1) {
      logBetaPdf += (beta - 1) * Math.log(Math.max(1 - x, 1e-300));
    }
    const deriv = span * Math.exp(logPhi - logBetaPdf);
    slopes[i] = Number.isFinite(deriv) ? deriv : 0;
  }
  return { Values: values, Slopes: slopes, Min: min, Max: max, Span: span, Alpha: alpha, Beta: beta };
}

function sampleFromPertTable(table: PertZTable, standardNormal: number): number {
  if (table.Span <= 0) return table.Min;
  if (standardNormal <= Z_LUT_MIN || standardNormal >= Z_LUT_MAX) {
    const u = NormSDist(standardNormal, true);
    return table.Min + inverseRegularizedBeta(u, table.Alpha, table.Beta) * table.Span;
  }
  const raw = evalCubicHermite(table.Values, table.Slopes, standardNormal);
  if (raw < table.Min) return table.Min;
  if (raw > table.Max) return table.Max;
  return raw;
}

function sampleValidatedDistribution(spec: DistributionSpec, standardNormal: number): number {
  switch (spec.Kind) {
    case 'normal':
      return spec.Mean + spec.StdDev * standardNormal;
    case 'lognormal':
      return Math.exp(spec.Mu + spec.Sigma * standardNormal);
    case 'uniform': {
      const u = NormSDist(standardNormal, true);
      return spec.Min + u * (spec.Max - spec.Min);
    }
    case 'triangular': {
      const span = spec.Max - spec.Min;
      if (span <= 0) return spec.Min;
      const u = NormSDist(standardNormal, true);
      const fc = (spec.Mode - spec.Min) / span;
      if (u < fc) {
        return spec.Min + Math.sqrt(u * span * (spec.Mode - spec.Min));
      }
      return spec.Max - Math.sqrt((1 - u) * span * (spec.Max - spec.Mode));
    }
    case 'pert': {
      const span = spec.Max - spec.Min;
      if (span <= 0) return spec.Min;
      const lambda = spec.Lambda ?? DEFAULT_PERT_LAMBDA;
      const alpha = 1 + (lambda * (spec.Mode - spec.Min)) / span;
      const beta = 1 + (lambda * (spec.Max - spec.Mode)) / span;
      const u = NormSDist(standardNormal, true);
      return spec.Min + inverseRegularizedBeta(u, alpha, beta) * span;
    }
    case 'bernoulli': {
      const high = spec.HighValue ?? 1;
      const low = spec.LowValue ?? 0;
      if (spec.Probability <= 0) return low;
      if (spec.Probability >= 1) return high;
      const u = NormSDist(standardNormal, true);
      // Keep the inverse CDF monotone in value so positive copula correlation works even when HighValue < LowValue.
      if (high >= low) {
        return u > 1 - spec.Probability ? high : low;
      }
      return u <= spec.Probability ? high : low;
    }
  }
}

/**
 * Sample a marginal probability distribution using a correlated standard normal draw
 * (mapped through `Phi(z)` for copula-correlated non-Gaussian marginals).
 */
export function SampleDistribution(spec: DistributionSpec, standardNormal: number): number {
  validateDistributionSpec(spec, 'SampleDistribution');
  return sampleValidatedDistribution(spec, standardNormal);
}

function summarizeSorted(sorted: Float64Array, mean: number, stdDev: number): DistributionSummary {
  const n = sorted.length;
  const pick = (q: number): number => {
    const rank = q * (n - 1);
    const lo = Math.floor(rank);
    const hi = Math.ceil(rank);
    return sorted[lo] + (rank - lo) * (sorted[hi] - sorted[lo]);
  };
  return {
    P10: pick(0.1),
    P25: pick(0.25),
    P50: pick(0.5),
    P75: pick(0.75),
    P90: pick(0.9),
    Mean: mean,
    StdDev: stdDev,
  };
}

function computeBufferStats(buffer: Float64Array): { mean: number; stdDev: number } {
  const n = buffer.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += buffer[i];
  const mean = sum / n;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const d = buffer[i] - mean;
    sumSq += d * d;
  }
  return { mean, stdDev: n > 1 ? Math.sqrt(sumSq / (n - 1)) : 0 };
}

function sortIndicesByValues(values: Float64Array, scratchVals: Float64Array, indices: Int32Array): void {
  const n = values.length;
  scratchVals.set(values);
  for (let i = 0; i < n; i++) indices[i] = i;

  // Iterative median-of-three quicksort over primitive typed arrays avoids JS comparator callbacks
  const stack = new Int32Array(128);
  let top = 0;
  stack[top++] = 0;
  stack[top++] = n - 1;

  while (top > 0) {
    const hi = stack[--top];
    const lo = stack[--top];
    if (lo >= hi) continue;

    if (hi - lo < 24) {
      for (let i = lo + 1; i <= hi; i++) {
        const kv = scratchVals[i];
        const ki = indices[i];
        let j = i - 1;
        while (j >= lo && scratchVals[j] > kv) {
          scratchVals[j + 1] = scratchVals[j];
          indices[j + 1] = indices[j];
          j--;
        }
        scratchVals[j + 1] = kv;
        indices[j + 1] = ki;
      }
      continue;
    }

    const mid = (lo + hi) >>> 1;
    // Median-of-three pivot avoids degenerate recursion on nearly sorted buffers
    const vLo = scratchVals[lo];
    const vMid = scratchVals[mid];
    const vHi = scratchVals[hi];
    const pivot =
      (vLo <= vMid && vMid <= vHi) || (vHi <= vMid && vMid <= vLo)
        ? vMid
        : (vMid <= vLo && vLo <= vHi) || (vHi <= vLo && vLo <= vMid)
          ? vLo
          : vHi;
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (scratchVals[i] < pivot) i++;
      while (scratchVals[j] > pivot) j--;
      if (i <= j) {
        const tv = scratchVals[i];
        scratchVals[i] = scratchVals[j];
        scratchVals[j] = tv;
        const ti = indices[i];
        indices[i] = indices[j];
        indices[j] = ti;
        i++;
        j--;
      }
    }
    if (lo < j) {
      stack[top++] = lo;
      stack[top++] = j;
    }
    if (i < hi) {
      stack[top++] = i;
      stack[top++] = hi;
    }
  }
}

function writeAverageRanks(
  values: Float64Array,
  scratchVals: Float64Array,
  indices: Int32Array,
  outRanks: Float64Array
): void {
  const n = values.length;
  sortIndicesByValues(values, scratchVals, indices);
  let i = 0;
  while (i < n) {
    let j = i;
    const ref = scratchVals[i];
    while (j + 1 < n && scratchVals[j + 1] === ref) {
      j++;
    }
    const avgRank = (i + j) * 0.5 + 1;
    for (let k = i; k <= j; k++) {
      outRanks[indices[k]] = avgRank;
    }
    i = j + 1;
  }
}

function computeTypedPearson(a: Float64Array, b: Float64Array): number {
  const n = a.length;
  if (n < 2) return 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += a[i];
    sumB += b[i];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  let s12 = 0;
  let s11 = 0;
  let s22 = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    s12 += da * db;
    s11 += da * da;
    s22 += db * db;
  }
  if (s11 === 0 || s22 === 0) return 0;
  return s12 / Math.sqrt(s11 * s22);
}

/**
 * Execute a high-performance, deterministic, Cholesky-correlated multi-driver × multi-period
 * Monte Carlo simulation using typed `Float64Array` buffers.
 *
 * Typical steady-state throughput on V8 for 10,000 correlated 5-driver × 13-period paths:
 * `< 30 ms` (fan + trough) for normal, lognormal, uniform, bernoulli, and PERT drivers
 * (`~30-36 ms` for triangular).
 */
export function RunCorrelatedMonteCarlo(config: MonteCarloConfig): MonteCarloResult {
  const startMs = performance.now();
  const paths = config.Paths ?? DEFAULT_PATH_COUNT;
  const periods = config.Periods;
  const driverCount = config.Drivers.length;

  if (!Number.isInteger(paths) || paths <= 0) {
    throw new FinancialMathError('#NUM!', 'Paths must be a positive integer.');
  }
  if (!Number.isInteger(periods) || periods <= 0) {
    throw new FinancialMathError('#NUM!', 'Periods must be a positive integer.');
  }
  if (driverCount === 0) {
    throw new FinancialMathError('#VALUE!', 'Drivers must contain at least one stochastic driver.');
  }

  let choleskyFlat: Float64Array | null = null;
  if (config.CorrelationMatrix) {
    if (config.CorrelationMatrix.length !== driverCount) {
      throw new FinancialMathError('#VALUE!', 'CorrelationMatrix dimensions must match Drivers.length.');
    }
    const lower = CholeskyDecompose(config.CorrelationMatrix);
    choleskyFlat = new Float64Array(driverCount * driverCount);
    for (let r = 0; r < driverCount; r++) {
      for (let c = 0; c <= r; c++) {
        choleskyFlat[r * driverCount + c] = lower[r][c];
      }
    }
  }

  let prngState = (config.Seed ?? DEFAULT_PRNG_SEED) >>> 0;
  const startingCash = AssertFiniteNumber(config.StartingCash ?? 0, 'StartingCash');
  const cashFloor = AssertFiniteNumber(config.CashFloor ?? 0, 'CashFloor');
  const carQuantile = AssertFiniteNumber(config.CashAtRiskQuantile ?? DEFAULT_CAR_QUANTILE, 'CashAtRiskQuantile');
  if (carQuantile < 0 || carQuantile > 1) {
    throw new FinancialMathError('#NUM!', 'CashAtRiskQuantile must be between 0 and 1.');
  }
  const customEvaluator = config.EvaluatePeriod;

  // Pre-unpack driver metadata to eliminate object lookups inside the tight simulation loop
  const signs = new Float64Array(driverCount);
  const weightMatrix = new Float64Array(driverCount * periods);
  const driverKinds = new Uint8Array(driverCount);
  const paramA = new Float64Array(driverCount);
  const paramB = new Float64Array(driverCount);
  const paramC = new Float64Array(driverCount);
  const paramD = new Float64Array(driverCount);
  const paramE = new Float64Array(driverCount);
  const pertTables: Array<PertZTable | null> = new Array(driverCount).fill(null);
  let needsNormTable = false;
  let allWeightsOne = true;

  for (let d = 0; d < driverCount; d++) {
    const drv = config.Drivers[d];
    signs[d] = AssertFiniteNumber(drv.Sign ?? 1, `Drivers[${d}].Sign`);
    const spec = drv.Distribution;
    validateDistributionSpec(spec, `Drivers[${d}] (${drv.Id})`);
    switch (spec.Kind) {
      case 'normal':
        driverKinds[d] = DRIVER_KIND_NORMAL;
        paramA[d] = spec.Mean;
        paramB[d] = spec.StdDev;
        break;
      case 'lognormal':
        driverKinds[d] = DRIVER_KIND_LOGNORMAL;
        paramA[d] = spec.Mu;
        paramB[d] = spec.Sigma;
        break;
      case 'uniform':
        driverKinds[d] = DRIVER_KIND_UNIFORM;
        paramA[d] = spec.Min;
        paramB[d] = spec.Max - spec.Min;
        needsNormTable = true;
        break;
      case 'triangular': {
        const span = spec.Max - spec.Min;
        driverKinds[d] = DRIVER_KIND_TRIANGULAR;
        paramA[d] = spec.Min;
        paramB[d] = spec.Max;
        paramC[d] = span > 0 ? (spec.Mode - spec.Min) / span : 0;
        paramD[d] = span * (spec.Mode - spec.Min);
        paramE[d] = span * (spec.Max - spec.Mode);
        needsNormTable = true;
        break;
      }
      case 'bernoulli': {
        const low = spec.LowValue ?? 0;
        const high = spec.HighValue ?? 1;
        const p = spec.Probability;
        driverKinds[d] = DRIVER_KIND_BERNOULLI;
        // Map (below, above, zThreshold) so `z > zThreshold ? above : below` is always monotone in z.
        if (p <= 0) {
          paramA[d] = low;
          paramB[d] = low;
          paramC[d] = 0;
        } else if (p >= 1) {
          paramA[d] = high;
          paramB[d] = high;
          paramC[d] = 0;
        } else if (high >= low) {
          paramA[d] = low;
          paramB[d] = high;
          paramC[d] = NormSInv(1 - p);
        } else {
          paramA[d] = high;
          paramB[d] = low;
          paramC[d] = NormSInv(p);
        }
        break;
      }
      case 'pert':
        driverKinds[d] = DRIVER_KIND_PERT;
        pertTables[d] = buildPertZTable(
          spec.Min,
          spec.Mode,
          spec.Max,
          spec.Lambda ?? DEFAULT_PERT_LAMBDA
        );
        break;
    }
    if (drv.PeriodWeights !== undefined) {
      if (drv.PeriodWeights.length !== periods) {
        throw new FinancialMathError(
          '#VALUE!',
          `Drivers[${d}].PeriodWeights length (${drv.PeriodWeights.length}) must equal Periods (${periods}).`
        );
      }
      for (let t = 0; t < periods; t++) {
        const w = AssertFiniteNumber(drv.PeriodWeights[t], `Drivers[${d}].PeriodWeights[${t}]`);
        weightMatrix[d * periods + t] = w;
        if (w !== 1) allWeightsOne = false;
      }
    } else {
      for (let t = 0; t < periods; t++) {
        weightMatrix[d * periods + t] = 1;
      }
    }
  }

  const normTable = needsNormTable ? getNormSCdfTable() : null;
  const normValues = normTable ? normTable.Values : null;
  const normSlopes = normTable ? normTable.Slopes : null;

  const computeRankCorrs = config.ComputeDriverRankCorrelations ?? true;
  const periodBuffers: Float64Array[] = Array.from({ length: periods }, () => new Float64Array(paths));
  const troughBuffer = new Float64Array(paths);
  const driverSums: Float64Array[] | null = computeRankCorrs
    ? Array.from({ length: driverCount }, () => new Float64Array(paths))
    : null;

  const rawZ = new Float64Array(driverCount);
  const pathDriverSum = computeRankCorrs ? new Float64Array(driverCount) : null;
  const driverSample = customEvaluator ? new Float64Array(driverCount) : null;

  let breachCount = 0;

  for (let p = 0; p < paths; p++) {
    let cash = startingCash;
    let trough = Number.POSITIVE_INFINITY;
    if (pathDriverSum) pathDriverSum.fill(0);

    for (let t = 0; t < periods; t++) {
      // Branchless pair-step Box-Muller eliminates spare-value branching across 650k+ draws
      for (let d = 0; d < driverCount; d += 2) {
        prngState = (prngState + 0x6d2b79f5) >>> 0;
        let t1 = Math.imul(prngState ^ (prngState >>> 15), 1 | prngState);
        t1 = (t1 + Math.imul(t1 ^ (t1 >>> 7), 61 | t1)) ^ t1;
        let u1 = ((t1 ^ (t1 >>> 14)) >>> 0) * INV_UINT32;
        if (u1 < BOX_MULLER_MIN_U) u1 = BOX_MULLER_MIN_U;

        prngState = (prngState + 0x6d2b79f5) >>> 0;
        let t2 = Math.imul(prngState ^ (prngState >>> 15), 1 | prngState);
        t2 = (t2 + Math.imul(t2 ^ (t2 >>> 7), 61 | t2)) ^ t2;
        const u2 = ((t2 ^ (t2 >>> 14)) >>> 0) * INV_UINT32;

        const radius = Math.sqrt(-2 * Math.log(u1));
        const theta = TWO_PI * u2;
        rawZ[d] = radius * Math.cos(theta);
        if (d + 1 < driverCount) {
          rawZ[d + 1] = radius * Math.sin(theta);
        }
      }

      let delta = 0;
      for (let r = 0; r < driverCount; r++) {
        let z = rawZ[r];
        if (choleskyFlat) {
          z = 0;
          const rowOffset = r * driverCount;
          for (let c = 0; c <= r; c++) {
            z += choleskyFlat[rowOffset + c] * rawZ[c];
          }
        }
        const kind = driverKinds[r];
        let val: number;
        if (kind === DRIVER_KIND_NORMAL) {
          val = paramA[r] + paramB[r] * z;
        } else if (kind === DRIVER_KIND_LOGNORMAL) {
          val = Math.exp(paramA[r] + paramB[r] * z);
        } else if (kind === DRIVER_KIND_BERNOULLI) {
          val = z > paramC[r] ? paramB[r] : paramA[r];
        } else if (kind === DRIVER_KIND_PERT) {
          const table = pertTables[r];
          val = table ? sampleFromPertTable(table, z) : 0;
        } else if (kind === DRIVER_KIND_UNIFORM) {
          const u = normValues && normSlopes ? fastNormSCdf(z, normValues, normSlopes) : NormSDist(z, true);
          val = paramA[r] + u * paramB[r];
        } else {
          const min = paramA[r];
          const max = paramB[r];
          if (max <= min) {
            val = min;
          } else {
            const u = normValues && normSlopes ? fastNormSCdf(z, normValues, normSlopes) : NormSDist(z, true);
            val =
              u < paramC[r]
                ? min + Math.sqrt(u * paramD[r])
                : max - Math.sqrt((1 - u) * paramE[r]);
          }
        }

        if (pathDriverSum) pathDriverSum[r] += val;
        if (driverSample) {
          driverSample[r] = val;
        } else if (allWeightsOne) {
          delta += signs[r] * val;
        } else {
          delta += signs[r] * val * weightMatrix[r * periods + t];
        }
      }

      if (customEvaluator && driverSample) {
        cash = customEvaluator(t, driverSample, cash);
      } else {
        cash += delta;
      }

      if (!Number.isFinite(cash)) {
        throw new FinancialMathError(
          '#NUM!',
          `Simulated cash is non-finite at path ${p}, period ${t} (got ${cash}).`
        );
      }

      periodBuffers[t][p] = cash;
      if (cash < trough) trough = cash;
    }

    if (driverSums && pathDriverSum) {
      for (let d = 0; d < driverCount; d++) {
        driverSums[d][p] = pathDriverSum[d];
      }
    }
    troughBuffer[p] = trough;
    if (trough < cashFloor) breachCount++;
  }

  const periodSummaries: DistributionSummary[] = new Array(periods);
  for (let t = 0; t < periods; t++) {
    const buf = periodBuffers[t];
    const stats = computeBufferStats(buf);
    buf.sort();
    periodSummaries[t] = summarizeSorted(buf, stats.mean, stats.stdDev);
  }

  const troughStats = computeBufferStats(troughBuffer);
  let sortedTrough = troughBuffer;
  let driverRankCorrelations: Array<{ DriverId: string; DriverName: string; SpearmanRho: number }> = [];

  if (driverSums) {
    // Spearman rank correlations computed with typed-array iterative quicksort (zero comparator callbacks);
    // copy the sorted trough array before writeAverageRanks reuses scratchVals for each driver.
    const scratchVals = new Float64Array(paths);
    const rankIndices = new Int32Array(paths);
    const troughRanks = new Float64Array(paths);
    const driverRanks = new Float64Array(paths);
    writeAverageRanks(troughBuffer, scratchVals, rankIndices, troughRanks);
    sortedTrough = scratchVals.slice();
    driverRankCorrelations = config.Drivers.map((drv, d) => {
      writeAverageRanks(driverSums[d], scratchVals, rankIndices, driverRanks);
      return {
        DriverId: drv.Id,
        DriverName: drv.Name,
        SpearmanRho: computeTypedPearson(driverRanks, troughRanks),
      };
    });
  } else {
    troughBuffer.sort();
  }

  const troughSummary = summarizeSorted(sortedTrough, troughStats.mean, troughStats.stdDev);

  const carRank = Math.max(0, Math.min(1, carQuantile)) * (paths - 1);
  const carLo = Math.floor(carRank);
  const carHi = Math.ceil(carRank);
  const carThreshold = sortedTrough[carLo] + (carRank - carLo) * (sortedTrough[carHi] - sortedTrough[carLo]);

  return {
    Paths: paths,
    Periods: periods,
    PeriodSummaries: periodSummaries,
    TerminalSummary: periodSummaries[periods - 1],
    TroughSummary: troughSummary,
    BreachProbability: breachCount / paths,
    CashAtRisk: troughSummary.P50 - carThreshold,
    DriverRankCorrelations: driverRankCorrelations,
    DurationMs: performance.now() - startMs,
  };
}

/**
 * Perform deterministic one-way low/high swing sensitivity analysis (tornado chart)
 * plus Spearman rank-correlation sensitivity ranking over seeded uniform sampling
 * across each driver's `[LowValue, HighValue]` range.
 */
export function RunTornadoSensitivity(config: TornadoSensitivityConfig): TornadoSensitivityResult {
  const driverCount = config.Drivers.length;
  for (let i = 0; i < driverCount; i++) {
    const drv = config.Drivers[i];
    AssertFiniteNumber(drv.BaseValue, `Drivers[${i}].BaseValue`);
    AssertFiniteNumber(drv.LowValue, `Drivers[${i}].LowValue`);
    AssertFiniteNumber(drv.HighValue, `Drivers[${i}].HighValue`);
  }
  const baseValues = config.Drivers.map((d) => d.BaseValue);
  const baseOutcome = config.Evaluate(baseValues);
  if (!Number.isFinite(baseOutcome)) {
    throw new FinancialMathError(
      '#NUM!',
      `Tornado Evaluate returned a non-finite base outcome (got ${baseOutcome}).`
    );
  }
  const rankSamples = config.RankSamples ?? DEFAULT_TORNADO_RANK_SAMPLES;

  if (!Number.isInteger(rankSamples) || rankSamples < 2) {
    throw new FinancialMathError('#NUM!', 'RankSamples must be an integer >= 2.');
  }

  const prng = CreateMulberry32(config.Seed ?? DEFAULT_PRNG_SEED);
  const driverDraws = Array.from({ length: driverCount }, () => new Float64Array(rankSamples));
  const outcomes = new Float64Array(rankSamples);
  const pointValues = new Array<number>(driverCount);

  for (let s = 0; s < rankSamples; s++) {
    for (let d = 0; d < driverCount; d++) {
      const drv = config.Drivers[d];
      const lo = Math.min(drv.LowValue, drv.HighValue);
      const hi = Math.max(drv.LowValue, drv.HighValue);
      const draw = lo + prng.Next() * (hi - lo);
      driverDraws[d][s] = draw;
      pointValues[d] = draw;
    }
    const outcome = config.Evaluate(pointValues);
    if (!Number.isFinite(outcome)) {
      throw new FinancialMathError(
        '#NUM!',
        `Tornado Evaluate returned a non-finite outcome at rank sample ${s} (got ${outcome}).`
      );
    }
    outcomes[s] = outcome;
  }

  const scratchVals = new Float64Array(rankSamples);
  const rankIndices = new Int32Array(rankSamples);
  const outcomeRanks = new Float64Array(rankSamples);
  const driverRanks = new Float64Array(rankSamples);
  writeAverageRanks(outcomes, scratchVals, rankIndices, outcomeRanks);

  const impacts: TornadoDriverImpact[] = [];
  for (let i = 0; i < driverCount; i++) {
    const drv = config.Drivers[i];
    const lowValues = [...baseValues];
    lowValues[i] = drv.LowValue;
    const highValues = [...baseValues];
    highValues[i] = drv.HighValue;

    const lowOutcome = config.Evaluate(lowValues);
    if (!Number.isFinite(lowOutcome)) {
      throw new FinancialMathError(
        '#NUM!',
        `Tornado Evaluate returned a non-finite low outcome for driver "${drv.Id}" (got ${lowOutcome}).`
      );
    }
    const highOutcome = config.Evaluate(highValues);
    if (!Number.isFinite(highOutcome)) {
      throw new FinancialMathError(
        '#NUM!',
        `Tornado Evaluate returned a non-finite high outcome for driver "${drv.Id}" (got ${highOutcome}).`
      );
    }
    const swing = highOutcome - lowOutcome;
    if (!Number.isFinite(swing)) {
      throw new FinancialMathError(
        '#NUM!',
        `Tornado swing is non-finite for driver "${drv.Id}" (high=${highOutcome}, low=${lowOutcome}).`
      );
    }

    writeAverageRanks(driverDraws[i], scratchVals, rankIndices, driverRanks);
    const spearmanRho = computeTypedPearson(driverRanks, outcomeRanks);

    impacts.push({
      DriverId: drv.Id,
      DriverName: drv.Name,
      BaseValue: drv.BaseValue,
      LowInput: drv.LowValue,
      HighInput: drv.HighValue,
      LowOutcome: lowOutcome,
      HighOutcome: highOutcome,
      Swing: swing,
      AbsSwing: Math.abs(swing),
      SpearmanRho: spearmanRho,
    });
  }

  impacts.sort((a, b) => b.AbsSwing - a.AbsSwing);
  const rankCorrelations = impacts
    .map((item) => ({
      DriverId: item.DriverId,
      DriverName: item.DriverName,
      SpearmanRho: item.SpearmanRho,
    }))
    .sort((a, b) => Math.abs(b.SpearmanRho) - Math.abs(a.SpearmanRho));

  return { BaseOutcome: baseOutcome, Impacts: impacts, RankCorrelations: rankCorrelations };
}
