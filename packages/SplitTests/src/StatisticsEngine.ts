import type { MJSplitTestGoalEntity } from '@memberjunction/core-entities';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';

import type { GuardrailBreachInfo } from './types';

/** Input metrics for a single variant under a single goal. */
export interface VariantGoalMetricInput {
  /** Variant primary key. */
  VariantID: string;
  /** Variant key. */
  VariantKey: string;
  /** True for the baseline control arm. */
  IsControl: boolean;
  /** True for an unexposed holdout arm. */
  IsHoldout: boolean;
  /** Total assigned subjects. */
  AssignedCount: number;
  /** Total confirmed non-machine exposed subjects. */
  ExposedCount: number;
  /** Total confirmed non-machine attributed converting subjects. */
  ConversionsCount: number;
  /** Sum of extracted numeric conversion values. */
  ValueSum: number;
  /** Optional evaluated denominator for sampled AI canary snapshots (overrides ExposedCount/AssignedCount when non-null). */
  EvaluatedDenominator?: number | null;
  /** Optional Beta distribution alpha prior (defaults to 1). */
  AlphaPrior?: number | null;
  /** Optional Beta distribution beta prior (defaults to 1). */
  BetaPrior?: number | null;
  /** True when the arm was eliminated/dropped; it is then excluded from posterior competition (default false). */
  IsEliminated?: boolean;
}

/** Computed Bayesian & frequentist statistics for a single variant under a single goal. */
export interface VariantGoalStatisticsOutput {
  /** Variant primary key. */
  VariantID: string;
  /** Variant key. */
  VariantKey: string;
  /** Total assigned subjects. */
  AssignedCount: number;
  /** Total confirmed non-machine exposed subjects. */
  ExposedCount: number;
  /** Total confirmed non-machine attributed converting subjects. */
  ConversionsCount: number;
  /** Sum of extracted numeric conversion values. */
  ValueSum: number;
  /**
   * Observed conversion rate (`ConversionsCount / ExposedCount` for active arms,
   * or `ConversionsCount / AssignedCount` for unexposed holdout arms), rounded to 6 decimals.
   */
  ConversionRate: number;
  /** Beta posterior alpha parameter. */
  PosteriorAlpha: number;
  /** Beta posterior beta parameter. */
  PosteriorBeta: number;
  /** Bayesian posterior probability of beating all competing active arms (null for holdout/eliminated). */
  BayesianProbBeatBest: number | null;
  /** Bayesian expected loss of choosing this arm (null for holdout/eliminated; 0 when it is the only active arm). */
  ExpectedLoss: number | null;
  /** Frequentist two-proportion z-test two-tailed p-value against control (null for control/holdout/zero-exposure). */
  FrequentistPValue: number | null;
  /** Lower bound of Bayesian credible interval for conversion rate. */
  CredibleIntervalLow: number | null;
  /** Upper bound of Bayesian credible interval for conversion rate. */
  CredibleIntervalHigh: number | null;
  /** Optional evaluated denominator persisted for sampled AI canary snapshots (omitted/null for standard split tests). */
  EvaluatedDenominator?: number | null;
}

/** Input and result types for pre-sampling Sample Ratio Mismatch (SRM) chi-square diagnostics. */
export interface SampleRatioMismatchResult {
  /** Pearson chi-square test statistic across active variants. */
  ChiSquare: number;
  /** Degrees of freedom (`variantCount - 1`). */
  DegreesOfFreedom: number;
  /** Upper-tail chi-square p-value in `[0, 1]` (null when fewer than 2 variants or zero total observations). */
  PValue: number | null;
  /** True when `PValue < Alpha` and total observed count is positive. */
  AlertTriggered: boolean;
  /** Significance threshold used for `AlertTriggered` (defaults to 0.01). */
  Alpha: number;
  /** Total observed count summed across variants. */
  TotalObserved: number;
  /** Per-variant observed counts matching input order. */
  ObservedCounts: number[];
  /** Per-variant expected counts derived from normalized weights. */
  ExpectedCounts: number[];
}

/** Options controlling statistical computation. */
export interface ComputeGoalStatisticsOptions {
  /** Optimization direction (`'Maximize'` or `'Minimize'`). */
  Direction: MJSplitTestGoalEntity['Direction'];
  /** Credible interval probability mass (defaults to 0.95 for 95% credible interval). */
  CredibleLevel?: number;
  /** Deterministic PRNG seed for Monte Carlo Beta draws. */
  Seed?: number;
  /** Number of Monte Carlo draws for Bayesian probability-to-beat-best. */
  MonteCarloSamples?: number;
  /** Optional ROPE half-width (> 0) on the conversion-rate scale for `ProbInROPE` decision metrics. */
  RopeHalfWidth?: number | null;
}

/** Guardrail goal evaluation input for kill-switch detection. */
export interface GuardrailEvaluationInput {
  /** Guardrail goal ID. */
  GoalID: string;
  /** Guardrail goal name. */
  GoalName: string;
  /** Guardrail optimization direction (`Minimize` breaches above threshold; `Maximize` breaches below). */
  Direction: MJSplitTestGoalEntity['Direction'];
  /** Configured kill threshold on conversion rate. */
  GuardrailKillThreshold: number;
  /** Minimum exposed sample size required on a variant before it can trigger a guardrail kill (defaults to 100). */
  MinSampleSize?: number;
  /** When true, compares the Bayesian credible-interval bound (`CredibleIntervalLow`/`CredibleIntervalHigh`) against the threshold instead of the raw point estimate. */
  UseCredibleIntervalBound?: boolean;
  /** Variant statistics computed for this guardrail goal. */
  Variants: ReadonlyArray<{
    VariantID: string;
    VariantKey: string;
    IsHoldout: boolean;
    ExposedCount: number;
    ConversionRate: number;
    CredibleIntervalLow?: number | null;
    CredibleIntervalHigh?: number | null;
  }>;
}

const DEFAULT_CREDIBLE_LEVEL = 0.95; // Standard 95% equal-tailed Bayesian credible interval
const DEFAULT_MONTE_CARLO_SAMPLES = 10_000; // 10k deterministic draws yield <0.005 SE on P(beat best)
const DEFAULT_SEED = 0x9e3779b9; // Golden-ratio 32-bit fallback PRNG seed for deterministic replay
const DECIMAL_PRECISION_SCALE = 1_000_000; // 6 decimal places matching SQL decimal(9, 6) snapshot columns
const KILL_REASON_CHAR_BUDGET = 500; // SQL nvarchar(500) column width on SplitTest.KillReason
const UNINFORMATIVE_PRIOR = 1; // Beta(1, 1) uniform prior when AlphaPrior/BetaPrior are unset
const DEFAULT_GUARDRAIL_MIN_SAMPLE_SIZE = 100; // Default minimum exposed sample size before a guardrail breach can kill (matches SQL MinSampleSizePerVariant default)
const DEFAULT_SRM_ALPHA = 0.01; // Standard strict significance threshold (p < 0.01) for Sample Ratio Mismatch alerts
const CHI_SQUARE_MAX_ITERATIONS = 200; // Series/continued-fraction iteration ceiling for regularized gamma evaluation
const CHI_SQUARE_EPSILON = 1e-12; // Convergence tolerance for regularized gamma evaluation

/** Rounds a finite numeric value to 6 decimal places matching `decimal(9, 6)`. */
export function RoundToSixDecimals(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.round(value * DECIMAL_PRECISION_SCALE) / DECIMAL_PRECISION_SCALE;
}

/**
 * Deterministic Mulberry32 PRNG returning uniform values in `(0, 1)`.
 */
export function CreateSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const raw = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return raw <= 0 ? 1e-12 : raw >= 1 ? 1 - 1e-12 : raw;
  };
}

/**
 * Derives a deterministic 32-bit integer seed from arbitrary string inputs.
 */
export function HashStringToSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Standard normal draw via Box-Muller transform using a seeded uniform generator. */
function sampleStandardNormal(rand: () => number): number {
  const u1 = rand();
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Samples from `Gamma(shape, 1)` using Marsaglia and Tsang's method (2000),
 * handling `shape < 1` via Ahrens-Dieter boosting.
 */
function sampleGamma(shape: number, rand: () => number): number {
  if (shape <= 0) {
    return 0;
  }
  if (shape < 1) {
    const u = rand();
    return sampleGamma(shape + 1, rand) * Math.pow(u, 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  while (true) {
    let x: number;
    let v: number;
    do {
      x = sampleStandardNormal(rand);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rand();
    if (u < 1 - 0.0331 * (x * x) * (x * x)) {
      return d * v;
    }
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) {
      return d * v;
    }
  }
}

/**
 * Draws a deterministic sample from `Beta(alpha, beta)` using Gamma ratio sampling.
 */
export function SampleBetaDistribution(alpha: number, beta: number, rand: () => number): number {
  const safeAlpha = Math.max(1e-6, alpha);
  const safeBeta = Math.max(1e-6, beta);
  const g1 = sampleGamma(safeAlpha, rand);
  const g2 = sampleGamma(safeBeta, rand);
  const sum = g1 + g2;
  if (sum <= 0) {
    return safeAlpha / (safeAlpha + safeBeta);
  }
  return g1 / sum;
}

/** Complementary error function approximation (Abramowitz & Stegun 7.1.26, max error < 1.5e-7). */
function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const ans =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? ans : 2 - ans;
}

/**
 * Resolves the effective denominator for a variant: uses `EvaluatedDenominator` when supplied
 * (non-null, finite, non-negative) for sampled AI canary snapshots; otherwise preserves the
 * standard split-test behavior (`AssignedCount` for holdouts, `ExposedCount` for active arms).
 */
export function ResolveEffectiveDenominator(
  variant: Pick<VariantGoalMetricInput, 'IsHoldout' | 'AssignedCount' | 'ExposedCount' | 'EvaluatedDenominator'>,
): number {
  if (
    variant.EvaluatedDenominator !== null &&
    variant.EvaluatedDenominator !== undefined &&
    Number.isFinite(variant.EvaluatedDenominator)
  ) {
    return Math.max(0, Math.floor(variant.EvaluatedDenominator));
  }
  return variant.IsHoldout ? Math.max(0, variant.AssignedCount) : Math.max(0, variant.ExposedCount);
}

/** Lanczos log-gamma approximation (accurate to ~1e-12 across positive reals). */
function logGamma(z: number): number {
  const coefficients = [
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const shifted = z - 1;
  let accumulator = 0.99999999999980993;
  for (let i = 0; i < coefficients.length; i++) {
    accumulator += coefficients[i] / (shifted + i + 1);
  }
  const t = shifted + coefficients.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(accumulator);
}

/** Upper regularized incomplete gamma function `Q(a, x)` for chi-square p-values. */
function regularizedGammaQ(a: number, x: number): number {
  if (x <= 0) {
    return 1;
  }
  if (a <= 0) {
    return 0;
  }
  const gln = logGamma(a);
  if (x < a + 1) {
    // Lower gamma series P(a, x), returning 1 - P(a, x).
    let ap = a;
    let sum = 1 / a;
    let delta = sum;
    for (let n = 1; n <= CHI_SQUARE_MAX_ITERATIONS; n++) {
      ap += 1;
      delta *= x / ap;
      sum += delta;
      if (Math.abs(delta) < Math.abs(sum) * CHI_SQUARE_EPSILON) {
        break;
      }
    }
    return Math.max(0, Math.min(1, 1 - sum * Math.exp(-x + a * Math.log(x) - gln)));
  }
  // Lentz continued fraction for Q(a, x).
  let b = x + 1 - a;
  let c = 1 / 1e-30;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= CHI_SQUARE_MAX_ITERATIONS; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-30) d = 1e-30;
    c = b + an / c;
    if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < CHI_SQUARE_EPSILON) {
      break;
    }
  }
  return Math.max(0, Math.min(1, Math.exp(-x + a * Math.log(x) - gln) * h));
}

/**
 * Computes a Pearson chi-square Sample Ratio Mismatch (SRM) test comparing observed variant
 * counts against expected traffic weights. For `df === 1`, uses `erfc(sqrt(chi2 / 2))` for
 * direct numerical parity with the two-sided z-test.
 */
export function ComputeSampleRatioMismatch(
  observed: readonly number[],
  expectedWeights: readonly number[],
  alpha: number = DEFAULT_SRM_ALPHA,
): SampleRatioMismatchResult {
  const count = Math.min(observed.length, expectedWeights.length);
  const safeObserved = observed.slice(0, count).map((n) => (Number.isFinite(n) && n > 0 ? n : 0));
  const safeWeights = expectedWeights.slice(0, count).map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const totalObserved = safeObserved.reduce((sum, n) => sum + n, 0);
  const totalWeight = safeWeights.reduce((sum, w) => sum + w, 0);
  const df = Math.max(0, count - 1);

  if (count < 2 || totalObserved <= 0 || totalWeight <= 0) {
    return {
      ChiSquare: 0,
      DegreesOfFreedom: df,
      PValue: null,
      AlertTriggered: false,
      Alpha: alpha,
      TotalObserved: totalObserved,
      ObservedCounts: safeObserved,
      ExpectedCounts: safeWeights.map(() => 0),
    };
  }

  const expectedCounts = safeWeights.map((w) => (w / totalWeight) * totalObserved);
  let chiSquare = 0;
  for (let i = 0; i < count; i++) {
    const exp = expectedCounts[i];
    if (exp > 0) {
      const diff = safeObserved[i] - exp;
      chiSquare += (diff * diff) / exp;
    }
  }
  const rawP = df === 1 ? erfc(Math.sqrt(chiSquare / 2)) : regularizedGammaQ(df / 2, chiSquare / 2);
  const pValue = RoundToSixDecimals(Math.max(0, Math.min(1, rawP)));
  return {
    ChiSquare: RoundToSixDecimals(chiSquare),
    DegreesOfFreedom: df,
    PValue: pValue,
    AlertTriggered: pValue < alpha,
    Alpha: alpha,
    TotalObserved: totalObserved,
    ObservedCounts: safeObserved,
    ExpectedCounts: expectedCounts.map((e) => RoundToSixDecimals(e)),
  };
}

/**
 * Computes the frequentist two-tailed two-proportion z-test p-value comparing a
 * treatment arm against the control arm.
 *
 * Returns `null` when either arm has zero exposed subjects.
 */
export function ComputeTwoProportionZTestPValue(
  treatmentConversions: number,
  treatmentExposed: number,
  controlConversions: number,
  controlExposed: number,
): number | null {
  if (treatmentExposed <= 0 || controlExposed <= 0) {
    return null;
  }
  const pTreatment = Math.max(0, Math.min(1, treatmentConversions / treatmentExposed));
  const pControl = Math.max(0, Math.min(1, controlConversions / controlExposed));
  const pooled = (treatmentConversions + controlConversions) / (treatmentExposed + controlExposed);
  const variance = pooled * (1 - pooled) * (1 / treatmentExposed + 1 / controlExposed);

  if (variance <= 0) {
    return pTreatment === pControl ? 1 : 0;
  }

  const z = Math.abs(pTreatment - pControl) / Math.sqrt(variance);
  const pValue = erfc(z / Math.SQRT2);
  return RoundToSixDecimals(Math.max(0, Math.min(1, pValue)));
}

/**
 * Computes the equal-tailed Bayesian credible interval `[Low, High]` for a
 * Beta(alpha, beta) posterior from sorted deterministic draws.
 */
function computeCredibleIntervalFromSamples(
  sortedSamples: readonly number[],
  credibleLevel: number,
): { Low: number; High: number } {
  if (sortedSamples.length === 0) {
    return { Low: 0, High: 1 };
  }
  const tail = Math.max(0.0001, Math.min(0.4999, (1 - credibleLevel) / 2));
  const lowIndex = Math.floor(tail * (sortedSamples.length - 1));
  const highIndex = Math.ceil((1 - tail) * (sortedSamples.length - 1));
  return {
    Low: RoundToSixDecimals(Math.max(0, Math.min(1, sortedSamples[lowIndex]))),
    High: RoundToSixDecimals(Math.max(0, Math.min(1, sortedSamples[highIndex]))),
  };
}

/** Bayesian decision metrics for one goal, derived from the same Monte Carlo draws as `P(best)`. */
export interface GoalDecisionMetrics {
  /** 95th percentile of relative value remaining over the leading active arm; null when fewer than 2 active arms have exposures. */
  ValueRemaining: number | null;
  /** Fraction of draws where |θ_best - θ_runner_up| <= RopeHalfWidth; null when RopeHalfWidth is unset or fewer than 2 active arms. */
  ProbInROPE: number | null;
  /** Fraction of draws where |θ_best - θ_control| <= RopeHalfWidth; null when RopeHalfWidth is unset or no distinct active control exists. */
  ProbInROPEVsControl: number | null;
  /** Active arm with highest P(best) (null when no active arms). */
  BestVariantID: string | null;
  /** Active arm with second-highest P(best) (null when fewer than 2 active arms). */
  RunnerUpVariantID: string | null;
}

/** Output of {@link ComputeGoalStatisticsDetailed}. */
export interface GoalStatisticsDetailedOutput {
  /** Per-variant statistics in input order. */
  Variants: VariantGoalStatisticsOutput[];
  /** Goal-level Bayesian decision metrics. */
  Decision: GoalDecisionMetrics;
  /**
   * Full-precision (unrounded) expected loss per active arm, keyed by VariantID. Stopping and
   * recommendation rules compare THIS against `ExpectedLossThreshold`; the per-variant
   * `ExpectedLoss` field is rounded to 6 decimals for presentation/persistence only.
   */
  RawExpectedLossByVariant: UUIDMap<number>;
}

interface VariantPosterior {
  Input: VariantGoalMetricInput;
  SafeExposed: number;
  Denominator: number;
  SafeConversions: number;
  Alpha: number;
  Beta: number;
  Samples: number[];
}

const VALUE_REMAINING_PERCENTILE = 0.95; // Standard 95th-percentile "potential value remaining" stopping statistic
const RELATIVE_DENOMINATOR_FLOOR = 1e-9; // Guards relative value remaining against division by a ~0 conversion rate

/** Holdout and eliminated arms are excluded from posterior competition. */
function isActiveArm(input: VariantGoalMetricInput): boolean {
  return !input.IsHoldout && input.IsEliminated !== true;
}

function buildPosteriors(variants: readonly VariantGoalMetricInput[], sampleCount: number): VariantPosterior[] {
  return variants.map((v) => {
    const safeExposed = Math.max(0, v.ExposedCount);
    const denominator = ResolveEffectiveDenominator(v);
    const safeConversions = Math.max(0, Math.min(denominator, v.ConversionsCount));
    const alphaPrior = v.AlphaPrior != null && v.AlphaPrior > 0 ? v.AlphaPrior : UNINFORMATIVE_PRIOR;
    const betaPrior = v.BetaPrior != null && v.BetaPrior > 0 ? v.BetaPrior : UNINFORMATIVE_PRIOR;
    return {
      Input: v,
      SafeExposed: safeExposed,
      Denominator: denominator,
      SafeConversions: safeConversions,
      Alpha: alphaPrior + safeConversions,
      Beta: betaPrior + Math.max(0, denominator - safeConversions),
      Samples: new Array<number>(sampleCount),
    };
  });
}

/**
 * Draws Monte Carlo samples once per variant (every variant, in input order — including holdout and
 * eliminated arms) so the PRNG stream, credible intervals, and P(beat best) stay byte-identical to
 * prior releases regardless of which arms are active.
 */
function drawPosteriorSamples(posteriors: VariantPosterior[], sampleCount: number, rand: () => number): void {
  for (let i = 0; i < posteriors.length; i++) {
    const p = posteriors[i];
    for (let s = 0; s < sampleCount; s++) {
      p.Samples[s] = SampleBetaDistribution(p.Alpha, p.Beta, rand);
    }
  }
}

/** Index (into `posteriors`) of the best active arm for draw `s`. */
function bestIndexForDraw(
  posteriors: readonly VariantPosterior[],
  activeIndices: readonly number[],
  s: number,
  minimize: boolean,
): number {
  let bestIdx = activeIndices[0];
  let bestVal = posteriors[bestIdx].Samples[s];
  for (let a = 1; a < activeIndices.length; a++) {
    const candidateIdx = activeIndices[a];
    const candidateVal = posteriors[candidateIdx].Samples[s];
    if (minimize ? candidateVal < bestVal : candidateVal > bestVal) {
      bestVal = candidateVal;
      bestIdx = candidateIdx;
    }
  }
  return bestIdx;
}

function computeWinCounts(
  posteriors: readonly VariantPosterior[],
  activeIndices: readonly number[],
  sampleCount: number,
  minimize: boolean,
): Map<number, number> {
  const winCounts = new Map<number, number>();
  for (const idx of activeIndices) {
    winCounts.set(idx, 0);
  }
  if (activeIndices.length === 1) {
    winCounts.set(activeIndices[0], sampleCount);
  } else if (activeIndices.length > 1) {
    for (let s = 0; s < sampleCount; s++) {
      const bestIdx = bestIndexForDraw(posteriors, activeIndices, s, minimize);
      winCounts.set(bestIdx, (winCounts.get(bestIdx) ?? 0) + 1);
    }
  }
  return winCounts;
}

/**
 * Full-precision expected loss per active arm: `E[max(0, max_j θ_j − θ_i)]` (Maximize) or
 * `E[max(0, θ_i − min_j θ_j)]` (Minimize), from the shared posterior draws.
 */
function computeExpectedLosses(
  posteriors: readonly VariantPosterior[],
  activeIndices: readonly number[],
  sampleCount: number,
  minimize: boolean,
): Map<number, number> {
  const losses = new Map<number, number>();
  for (const idx of activeIndices) {
    losses.set(idx, 0);
  }
  if (activeIndices.length < 2) {
    return losses;
  }
  const sums = new Array<number>(posteriors.length).fill(0);
  for (let s = 0; s < sampleCount; s++) {
    const extreme = posteriors[bestIndexForDraw(posteriors, activeIndices, s, minimize)].Samples[s];
    for (const idx of activeIndices) {
      const theta = posteriors[idx].Samples[s];
      sums[idx] += Math.max(0, minimize ? theta - extreme : extreme - theta);
    }
  }
  for (const idx of activeIndices) {
    losses.set(idx, sums[idx] / sampleCount);
  }
  return losses;
}

/** Active indices ranked by win count descending (stable: ties keep input order). */
function rankActiveByWins(activeIndices: readonly number[], winCounts: Map<number, number>): number[] {
  return [...activeIndices].sort((a, b) => (winCounts.get(b) ?? 0) - (winCounts.get(a) ?? 0) || a - b);
}

function computeValueRemaining(
  posteriors: readonly VariantPosterior[],
  activeIndices: readonly number[],
  bestIdx: number,
  sampleCount: number,
  minimize: boolean,
): number | null {
  const exposedActive = activeIndices.filter((i) => posteriors[i].SafeExposed > 0).length;
  if (exposedActive < 2) {
    return null;
  }
  const relative = new Array<number>(sampleCount);
  for (let s = 0; s < sampleCount; s++) {
    const extreme = posteriors[bestIndexForDraw(posteriors, activeIndices, s, minimize)].Samples[s];
    const bestTheta = posteriors[bestIdx].Samples[s];
    const gap = minimize ? bestTheta - extreme : extreme - bestTheta;
    relative[s] = Math.max(0, gap / Math.max(bestTheta, RELATIVE_DENOMINATOR_FLOOR));
  }
  relative.sort((a, b) => a - b);
  return RoundToSixDecimals(relative[Math.ceil(VALUE_REMAINING_PERCENTILE * (sampleCount - 1))]);
}

function computeProbInRope(
  posteriors: readonly VariantPosterior[],
  aIdx: number,
  bIdx: number,
  ropeHalfWidth: number,
  sampleCount: number,
): number {
  let inside = 0;
  for (let s = 0; s < sampleCount; s++) {
    if (Math.abs(posteriors[aIdx].Samples[s] - posteriors[bIdx].Samples[s]) <= ropeHalfWidth) {
      inside += 1;
    }
  }
  return RoundToSixDecimals(inside / sampleCount);
}

function resolveRopeHalfWidth(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

function computeDecisionMetrics(
  posteriors: readonly VariantPosterior[],
  activeIndices: readonly number[],
  winCounts: Map<number, number>,
  options: ComputeGoalStatisticsOptions,
  sampleCount: number,
): GoalDecisionMetrics {
  const ranked = rankActiveByWins(activeIndices, winCounts);
  const bestIdx = ranked.length > 0 ? ranked[0] : null;
  const runnerUpIdx = ranked.length > 1 ? ranked[1] : null;
  const minimize = options.Direction === 'Minimize';
  const rope = resolveRopeHalfWidth(options.RopeHalfWidth);
  const controlIdx = activeIndices.find((i) => posteriors[i].Input.IsControl) ?? null;

  return {
    ValueRemaining:
      bestIdx === null ? null : computeValueRemaining(posteriors, activeIndices, bestIdx, sampleCount, minimize),
    ProbInROPE:
      rope !== null && bestIdx !== null && runnerUpIdx !== null
        ? computeProbInRope(posteriors, bestIdx, runnerUpIdx, rope, sampleCount)
        : null,
    ProbInROPEVsControl:
      rope !== null && bestIdx !== null && controlIdx !== null &&
      !UUIDsEqual(posteriors[controlIdx].Input.VariantID, posteriors[bestIdx].Input.VariantID)
        ? computeProbInRope(posteriors, bestIdx, controlIdx, rope, sampleCount)
        : null,
    BestVariantID: bestIdx === null ? null : posteriors[bestIdx].Input.VariantID,
    RunnerUpVariantID: runnerUpIdx === null ? null : posteriors[runnerUpIdx].Input.VariantID,
  };
}

function computeControlPValue(
  p: VariantPosterior,
  controlPosterior: VariantPosterior | null,
): number | null {
  if (p.Input.IsHoldout || !controlPosterior || UUIDsEqual(p.Input.VariantID, controlPosterior.Input.VariantID)) {
    return null;
  }
  return ComputeTwoProportionZTestPValue(
    p.SafeConversions,
    p.Denominator,
    controlPosterior.SafeConversions,
    controlPosterior.Denominator,
  );
}

function buildVariantOutput(
  p: VariantPosterior,
  idx: number,
  ctx: {
    CredibleLevel: number;
    SampleCount: number;
    WinCounts: Map<number, number>;
    ExpectedLosses: Map<number, number>;
    ControlPosterior: VariantPosterior | null;
  },
): VariantGoalStatisticsOutput {
  const sorted = [...p.Samples].sort((a, b) => a - b);
  const ci = computeCredibleIntervalFromSamples(sorted, ctx.CredibleLevel);
  const active = isActiveArm(p.Input);
  const output: VariantGoalStatisticsOutput = {
    VariantID: p.Input.VariantID,
    VariantKey: p.Input.VariantKey,
    AssignedCount: p.Input.AssignedCount,
    ExposedCount: p.SafeExposed,
    ConversionsCount: p.SafeConversions,
    ValueSum: p.Input.ValueSum,
    ConversionRate: p.Denominator > 0 ? RoundToSixDecimals(p.SafeConversions / p.Denominator) : 0,
    PosteriorAlpha: p.Alpha,
    PosteriorBeta: p.Beta,
    BayesianProbBeatBest: active ? RoundToSixDecimals((ctx.WinCounts.get(idx) ?? 0) / ctx.SampleCount) : null,
    ExpectedLoss: active ? RoundToSixDecimals(ctx.ExpectedLosses.get(idx) ?? 0) : null,
    FrequentistPValue: computeControlPValue(p, ctx.ControlPosterior),
    CredibleIntervalLow: ci.Low,
    CredibleIntervalHigh: ci.High,
  };
  if (p.Input.EvaluatedDenominator !== undefined) {
    output.EvaluatedDenominator = p.Input.EvaluatedDenominator;
  }
  return output;
}

/**
 * Computes deterministic Bayesian probability-to-beat-best, expected loss, 95% credible intervals,
 * frequentist two-proportion z-test p-values, and goal-level decision metrics (value remaining,
 * ROPE) across all variants for one goal. Holdout and eliminated (`IsEliminated`) arms are excluded
 * from posterior competition.
 */
export function ComputeGoalStatisticsDetailed(
  variants: readonly VariantGoalMetricInput[],
  options: ComputeGoalStatisticsOptions,
): GoalStatisticsDetailedOutput {
  const credibleLevel = options.CredibleLevel ?? DEFAULT_CREDIBLE_LEVEL;
  const sampleCount = Math.max(100, Math.floor(options.MonteCarloSamples ?? DEFAULT_MONTE_CARLO_SAMPLES));
  const rand = CreateSeededRandom(options.Seed ?? DEFAULT_SEED);
  const minimize = options.Direction === 'Minimize';

  // p-values keep their historical control resolution (the real control, even when eliminated, so its
  // historical counts stay the comparison baseline; first non-holdout only when no arm is flagged
  // control) for backwards compatibility. Decision metrics that need an ACTIVE control
  // (`ProbInROPEVsControl`) resolve it separately and return null when the control is eliminated.
  const nonHoldout = variants.filter((v) => !v.IsHoldout);
  const controlVariant = nonHoldout.find((v) => v.IsControl) ?? nonHoldout[0] ?? null;

  const posteriors = buildPosteriors(variants, sampleCount);
  drawPosteriorSamples(posteriors, sampleCount, rand);
  const controlPosterior = controlVariant
    ? (posteriors.find((p) => UUIDsEqual(p.Input.VariantID, controlVariant.VariantID)) ?? null)
    : null;

  const activeIndices = posteriors.map((p, idx) => ({ p, idx })).filter(({ p }) => isActiveArm(p.Input)).map(({ idx }) => idx);
  const winCounts = computeWinCounts(posteriors, activeIndices, sampleCount, minimize);
  const expectedLosses = computeExpectedLosses(posteriors, activeIndices, sampleCount, minimize);

  const ctx = { CredibleLevel: credibleLevel, SampleCount: sampleCount, WinCounts: winCounts, ExpectedLosses: expectedLosses, ControlPosterior: controlPosterior };
  const rawExpectedLossByVariant = new UUIDMap<number>();
  for (const idx of activeIndices) {
    rawExpectedLossByVariant.Set(posteriors[idx].Input.VariantID, expectedLosses.get(idx) ?? 0);
  }
  return {
    Variants: posteriors.map((p, idx) => buildVariantOutput(p, idx, ctx)),
    Decision: computeDecisionMetrics(posteriors, activeIndices, winCounts, options, sampleCount),
    RawExpectedLossByVariant: rawExpectedLossByVariant,
  };
}

/**
 * Computes deterministic Bayesian probability-to-beat-best, credible intervals, expected loss,
 * and frequentist two-proportion z-test p-values across all variants for one goal.
 * See {@link ComputeGoalStatisticsDetailed} for goal-level decision metrics.
 */
export function ComputeGoalStatistics(
  variants: readonly VariantGoalMetricInput[],
  options: ComputeGoalStatisticsOptions,
): VariantGoalStatisticsOutput[] {
  return ComputeGoalStatisticsDetailed(variants, options).Variants;
}

/**
 * Evaluates all Guardrail goals against their `GuardrailKillThreshold`.
 *
 * - For `Direction === 'Minimize'` (e.g., bounce rate, error rate, unsubscribe rate),
 *   a breach occurs when `ObservedMetric > GuardrailKillThreshold`.
 * - For `Direction === 'Maximize'` (e.g., minimum completion floor),
 *   a breach occurs when `ObservedMetric < GuardrailKillThreshold`.
 *
 * Only non-holdout variants meeting the guardrail's `MinSampleSize` floor
 * (defaulting to 100 when omitted) can trigger a guardrail breach. When
 * `UseCredibleIntervalBound` is enabled, the conservative credible-interval
 * bound (`CredibleIntervalLow` for Minimize, `CredibleIntervalHigh` for Maximize)
 * is evaluated instead of the raw point estimate.
 */
export function EvaluateGuardrailBreaches(
  guardrails: readonly GuardrailEvaluationInput[],
): GuardrailBreachInfo[] {
  const breaches: GuardrailBreachInfo[] = [];

  for (const guardrail of guardrails) {
    const rawFloor = guardrail.MinSampleSize ?? DEFAULT_GUARDRAIL_MIN_SAMPLE_SIZE;
    const minSampleFloor = Number.isFinite(rawFloor) ? Math.max(1, Math.floor(rawFloor)) : DEFAULT_GUARDRAIL_MIN_SAMPLE_SIZE;

    for (const variant of guardrail.Variants) {
      if (variant.IsHoldout || variant.ExposedCount < minSampleFloor) {
        continue;
      }

      const metricToCheck = guardrail.UseCredibleIntervalBound
        ? guardrail.Direction === 'Minimize'
          ? (variant.CredibleIntervalLow ?? variant.ConversionRate)
          : (variant.CredibleIntervalHigh ?? variant.ConversionRate)
        : variant.ConversionRate;

      const breached = guardrail.Direction === 'Minimize'
        ? metricToCheck > guardrail.GuardrailKillThreshold
        : metricToCheck < guardrail.GuardrailKillThreshold;

      if (breached) {
        breaches.push({
          GoalID: guardrail.GoalID,
          GoalName: guardrail.GoalName,
          VariantID: variant.VariantID,
          VariantKey: variant.VariantKey,
          Direction: guardrail.Direction,
          ObservedRate: variant.ConversionRate,
          Threshold: guardrail.GuardrailKillThreshold,
          ExposedCount: variant.ExposedCount,
        });
      }
    }
  }

  return breaches;
}

/**
 * Formats a concise human-readable `SplitTest.KillReason` fitting within the
 * 500-character database column limit.
 */
export function FormatGuardrailKillReason(breaches: readonly GuardrailBreachInfo[]): string {
  if (breaches.length === 0) {
    return '';
  }
  const parts = breaches.map((b) => {
    const comparator = b.Direction === 'Minimize' ? '>' : '<';
    return `Guardrail '${b.GoalName}' breached on variant '${b.VariantKey}' (${b.ObservedRate} ${comparator} ${b.Threshold}, n=${b.ExposedCount})`;
  });
  const combined = parts.join('; ');
  if (combined.length <= KILL_REASON_CHAR_BUDGET) {
    return combined;
  }
  return `${combined.slice(0, KILL_REASON_CHAR_BUDGET - 3)}...`;
}
