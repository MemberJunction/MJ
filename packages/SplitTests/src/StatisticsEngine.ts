import type { MJSplitTestGoalEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';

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
  /** Optional Beta distribution alpha prior (defaults to 1). */
  AlphaPrior?: number | null;
  /** Optional Beta distribution beta prior (defaults to 1). */
  BetaPrior?: number | null;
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
  /** Bayesian posterior probability of beating all competing active arms (null for holdout). */
  BayesianProbBeatBest: number | null;
  /** Frequentist two-proportion z-test two-tailed p-value against control (null for control/holdout/zero-exposure). */
  FrequentistPValue: number | null;
  /** Lower bound of Bayesian credible interval for conversion rate. */
  CredibleIntervalLow: number | null;
  /** Upper bound of Bayesian credible interval for conversion rate. */
  CredibleIntervalHigh: number | null;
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

/**
 * Computes deterministic Bayesian probability-to-beat-best, 95% credible intervals,
 * and frequentist two-proportion z-test p-values across all variants for one goal.
 */
export function ComputeGoalStatistics(
  variants: readonly VariantGoalMetricInput[],
  options: ComputeGoalStatisticsOptions,
): VariantGoalStatisticsOutput[] {
  const credibleLevel = options.CredibleLevel ?? DEFAULT_CREDIBLE_LEVEL;
  const sampleCount = Math.max(100, Math.floor(options.MonteCarloSamples ?? DEFAULT_MONTE_CARLO_SAMPLES));
  const rand = CreateSeededRandom(options.Seed ?? DEFAULT_SEED);

  const activeVariants = variants.filter((v) => !v.IsHoldout);
  const controlVariant = activeVariants.find((v) => v.IsControl) ?? activeVariants[0] ?? null;

  const posteriors = variants.map((v) => {
    const safeAssigned = Math.max(0, v.AssignedCount);
    const safeExposed = Math.max(0, v.ExposedCount);
    const denominator = v.IsHoldout ? safeAssigned : safeExposed;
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

  // Draw Monte Carlo samples once per variant so credible intervals and P(beat best) share one consistent posterior.
  for (let i = 0; i < posteriors.length; i++) {
    const p = posteriors[i];
    for (let s = 0; s < sampleCount; s++) {
      p.Samples[s] = SampleBetaDistribution(p.Alpha, p.Beta, rand);
    }
  }

  // Compute Bayesian probability-to-beat-best across competing active (non-holdout) arms.
  const activeIndices = posteriors
    .map((p, idx) => ({ p, idx }))
    .filter(({ p }) => !p.Input.IsHoldout)
    .map(({ idx }) => idx);

  const winCounts = new Map<number, number>();
  for (const idx of activeIndices) {
    winCounts.set(idx, 0);
  }

  if (activeIndices.length === 1) {
    winCounts.set(activeIndices[0], sampleCount);
  } else if (activeIndices.length > 1) {
    const minimize = options.Direction === 'Minimize';
    for (let s = 0; s < sampleCount; s++) {
      let bestIdx = activeIndices[0];
      let bestVal = posteriors[bestIdx].Samples[s];
      for (let a = 1; a < activeIndices.length; a++) {
        const candidateIdx = activeIndices[a];
        const candidateVal = posteriors[candidateIdx].Samples[s];
        const isBetter = minimize ? candidateVal < bestVal : candidateVal > bestVal;
        if (isBetter) {
          bestVal = candidateVal;
          bestIdx = candidateIdx;
        }
      }
      winCounts.set(bestIdx, (winCounts.get(bestIdx) ?? 0) + 1);
    }
  }

  return posteriors.map((p, idx) => {
    const sorted = [...p.Samples].sort((a, b) => a - b);
    const ci = computeCredibleIntervalFromSamples(sorted, credibleLevel);
    const conversionRate = p.Denominator > 0 ? RoundToSixDecimals(p.SafeConversions / p.Denominator) : 0;

    const probBeatBest = p.Input.IsHoldout
      ? null
      : RoundToSixDecimals((winCounts.get(idx) ?? 0) / sampleCount);

    let pValue: number | null = null;
    if (!p.Input.IsHoldout && controlVariant && !UUIDsEqual(p.Input.VariantID, controlVariant.VariantID)) {
      pValue = ComputeTwoProportionZTestPValue(
        p.SafeConversions,
        p.SafeExposed,
        Math.max(0, Math.min(controlVariant.ExposedCount, controlVariant.ConversionsCount)),
        Math.max(0, controlVariant.ExposedCount),
      );
    }

    return {
      VariantID: p.Input.VariantID,
      VariantKey: p.Input.VariantKey,
      AssignedCount: p.Input.AssignedCount,
      ExposedCount: p.SafeExposed,
      ConversionsCount: p.SafeConversions,
      ValueSum: p.Input.ValueSum,
      ConversionRate: conversionRate,
      PosteriorAlpha: p.Alpha,
      PosteriorBeta: p.Beta,
      BayesianProbBeatBest: probBeatBest,
      FrequentistPValue: pValue,
      CredibleIntervalLow: ci.Low,
      CredibleIntervalHigh: ci.High,
    };
  });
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
