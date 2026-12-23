/**
 * @fileoverview Browser-safe live AI canary statistical helpers and DTO types
 * for `@memberjunction/ng-testing` widgets (`<mj-ai-canary-panel>`, `<mj-canary-health-widget>`).
 *
 * Mirrors `@memberjunction/split-tests` (`StatisticsEngine.ts`) so z-tests, Bayesian
 * posteriors, credible intervals, expected loss, and pre-sampling SRM agree between
 * server and Angular when evaluating `EvaluatedDenominator` vs `Full Cohort`.
 */

import type { MJSplitTestEntity, MJSplitTestGoalEntity, MJSplitTestRunObservationEntity } from '@memberjunction/core-entities';

/** Denominator policy matching `Testing.GetCanaryReport` and `ISplitTestSnapshotConfiguration`. */
export type CanaryDenominatorPolicy = 'Evaluated Only' | 'Full Cohort';

/** `MJ: User Settings` key matching PARITY_AUDIT.md §5 (`mj.testing.workbench.filters.v1`). */
export const CANARY_PREFS_SETTING_KEY = 'mj.testing.workbench.filters.v1' as const;

/** Persisted per-user canary UI preferences (never stored in `localStorage`/`sessionStorage`). */
export interface CanaryUserPreferences {
  DenominatorPolicy: CanaryDenominatorPolicy;
  SelectedGoalID: string | null;
  ShowAuditDetails: boolean;
}

export const DEFAULT_CANARY_USER_PREFERENCES: CanaryUserPreferences = {
  DenominatorPolicy: 'Evaluated Only',
  SelectedGoalID: null,
  ShowAuditDetails: false,
};

/** Pre-sampling Sample Ratio Mismatch (SRM) chi-square diagnostics. */
export interface CanarySRMDiagnostics {
  ChiSquare: number;
  DegreesOfFreedom: number;
  PValue: number | null;
  AlertTriggered: boolean;
  Alpha: number;
  TotalObserved: number;
  ObservedCounts: number[];
  ExpectedCounts: number[];
}

/** WorkQueue async scoring lag counters. */
export interface CanaryWorkQueueLagDTO {
  PendingCount: number;
  RunningCount: number;
  ScoredCount: number;
  FailedCount: number;
  UnavailableCount: number;
  ExcludedCount: number;
}

/** Per-variant telemetry summary matching `Testing.GetCanaryReport`. */
export interface CanaryVariantSummaryDTO {
  VariantID: string;
  VariantKey: string;
  Name: string;
  IsControl: boolean;
  IsHoldout: boolean;
  TrafficWeight: number;
  AssignedCount: number;
  ExposedCount: number;
  EvaluatedDenominator: number;
  FailedCount: number;
  ErrorRatePct: number;
  P50LatencyMS: number | null;
  P95LatencyMS: number | null;
  MeanCostUSD: number | null;
  CostPer1kUSD: number | null;
}

/** Per-variant statistical output matching `VariantGoalStatisticsOutput`. */
export interface CanaryVariantGoalStatsDTO {
  VariantID: string;
  VariantKey: string;
  AssignedCount: number;
  ExposedCount: number;
  ConversionsCount: number;
  ValueSum: number;
  ConversionRate: number;
  PosteriorAlpha: number;
  PosteriorBeta: number;
  BayesianProbBeatBest: number | null;
  ExpectedLoss: number | null;
  FrequentistPValue: number | null;
  CredibleIntervalLow: number | null;
  CredibleIntervalHigh: number | null;
  EvaluatedDenominator?: number | null;
}

/** Per-goal statistical comparison under both denominator policies. */
export interface CanaryGoalComparisonDTO {
  GoalID: string;
  GoalName: string;
  GoalRole: MJSplitTestGoalEntity['GoalRole'];
  Direction: MJSplitTestGoalEntity['Direction'];
  IsAIManaged: boolean;
  EvaluatedStats: CanaryVariantGoalStatsDTO[];
  FullCohortStats: CanaryVariantGoalStatsDTO[];
}

/** Losing live observation eligible for operator promotion into `MJ: Tests`. */
export interface CanaryLosingRunDTO {
  ObservationID: string;
  AgentRunID: string | null;
  PromptRunID: string | null;
  VariantID: string;
  VariantKey: string;
  GoalID: string | null;
  Score: number | null;
  Passed: boolean | null;
  Status: MJSplitTestRunObservationEntity['Status'];
  ErrorCode: string | null;
  CompletedAt: string | null;
  Summary: string;
}

/** Report payload returned by `Testing.GetCanaryReport` (100% read-only). */
export interface CanaryReportDTO {
  SplitTestID: string;
  Name: string;
  Slug: string;
  Status: MJSplitTestEntity['Status'];
  TargetType: 'Prompt' | 'Agent';
  TargetID: string;
  EligibilitySuiteRunID: string;
  StickinessScope: 'User' | 'Conversation' | 'Run';
  SampleRatePct: number;
  KillReason: string | null;
  StartedAt: string | null;
  EndedAt: string | null;
  ConfidenceThreshold: number;
  MinSampleSizePerVariant: number;
  DenominatorPolicy: CanaryDenominatorPolicy;
  ExcludedSharedConversationCount: number;
  SRM: CanarySRMDiagnostics;
  WorkQueueLag: CanaryWorkQueueLagDTO;
  Variants: CanaryVariantSummaryDTO[];
  Goals: CanaryGoalComparisonDTO[];
  LosingRuns: CanaryLosingRunDTO[];
  LatestSnapshotAt: string | null;
}

/** Event emitted when an operator clicks `Promote → Test` on a losing canary run. */
export interface CanaryPromoteRunEvent {
  SplitTestID: string;
  ObservationID: string;
  RunID: string;
  RunEntity: 'MJ: AI Agent Runs' | 'MJ: AI Prompt Runs' | null;
  VariantKey: string;
  Score: number | null;
  ErrorCode: string | null;
  Summary: string;
  Origin: 'CanaryLoss';
}

/** Event emitted when an operator requests a lifecycle control action on a canary. */
export interface CanaryControlRequestEvent {
  SplitTestID: string;
  Action: 'Activate' | 'Pause' | 'Resume' | 'Kill' | 'Complete' | 'Promote';
}

const DEFAULT_SRM_ALPHA = 0.01; // Standard strict SRM alert threshold (p < 0.01)
const DEFAULT_SEED = 0x9e3779b9; // Golden-ratio seed matching @memberjunction/split-tests
const DEFAULT_MC_SAMPLES = 4_000; // Fast browser-friendly Monte Carlo count (<0.008 SE)
const DEFAULT_CREDIBLE_LEVEL = 0.95; // Standard 95% equal-tailed Bayesian credible interval
const PRECISION_SCALE = 1_000_000; // Matches SQL decimal(9, 6) rounding in SplitTests
const GAMMA_MAX_ITERATIONS = 200; // Iteration ceiling for regularized incomplete gamma evaluation
const GAMMA_EPSILON = 1e-12; // Convergence tolerance for regularized incomplete gamma evaluation

function roundSix(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * PRECISION_SCALE) / PRECISION_SCALE;
}

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const raw = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return raw <= 0 ? 1e-12 : raw >= 1 ? 1 - 1e-12 : raw;
  };
}

function sampleStandardNormal(rand: () => number): number {
  return Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());
}

function sampleGamma(shape: number, rand: () => number): number {
  if (shape <= 0) return 0;
  if (shape < 1) return sampleGamma(shape + 1, rand) * Math.pow(rand(), 1 / shape);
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
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

function sampleBeta(alpha: number, beta: number, rand: () => number): number {
  const g1 = sampleGamma(Math.max(1e-6, alpha), rand);
  const g2 = sampleGamma(Math.max(1e-6, beta), rand);
  return g1 + g2 > 0 ? g1 / (g1 + g2) : alpha / (alpha + beta);
}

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
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  const shifted = z - 1;
  let accumulator = 0.99999999999980993;
  for (let i = 0; i < coefficients.length; i++) {
    accumulator += coefficients[i] / (shifted + i + 1);
  }
  const t = shifted + coefficients.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(accumulator);
}

function regularizedGammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  if (a <= 0) return 0;
  const gln = logGamma(a);
  if (x < a + 1) {
    let ap = a;
    let sum = 1 / a;
    let delta = sum;
    for (let n = 1; n <= GAMMA_MAX_ITERATIONS; n++) {
      ap += 1;
      delta *= x / ap;
      sum += delta;
      if (Math.abs(delta) < Math.abs(sum) * GAMMA_EPSILON) break;
    }
    return Math.max(0, Math.min(1, 1 - sum * Math.exp(-x + a * Math.log(x) - gln)));
  }
  let b = x + 1 - a;
  let c = 1 / 1e-30;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= GAMMA_MAX_ITERATIONS; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-30) d = 1e-30;
    c = b + an / c;
    if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < GAMMA_EPSILON) break;
  }
  return Math.max(0, Math.min(1, Math.exp(-x + a * Math.log(x) - gln) * h));
}

/** Resolves effective denominator matching server-side `ResolveEffectiveDenominator`. */
export function ResolveCanaryDenominator(input: {
  Policy: CanaryDenominatorPolicy;
  EvaluatedDenominator?: number | null;
  ExposedCount: number;
  AssignedCount: number;
  IsHoldout?: boolean;
}): number {
  if (
    input.Policy === 'Evaluated Only' &&
    input.EvaluatedDenominator !== null &&
    input.EvaluatedDenominator !== undefined &&
    Number.isFinite(input.EvaluatedDenominator)
  ) {
    return Math.max(0, Math.floor(input.EvaluatedDenominator));
  }
  return input.IsHoldout ? Math.max(0, input.AssignedCount) : Math.max(0, input.ExposedCount);
}

/** Two-proportion two-tailed z-test p-value using the resolved denominator. */
export function ComputeCanaryZTestPValue(
  treatmentConversions: number,
  treatmentDenominator: number,
  controlConversions: number,
  controlDenominator: number,
): number | null {
  if (treatmentDenominator <= 0 || controlDenominator <= 0) return null;
  const pT = Math.max(0, Math.min(1, treatmentConversions / treatmentDenominator));
  const pC = Math.max(0, Math.min(1, controlConversions / controlDenominator));
  const pooled = (treatmentConversions + controlConversions) / (treatmentDenominator + controlDenominator);
  const variance = pooled * (1 - pooled) * (1 / treatmentDenominator + 1 / controlDenominator);
  if (variance <= 0) return pT === pC ? 1 : 0;
  const z = Math.abs(pT - pC) / Math.sqrt(variance);
  return roundSix(Math.max(0, Math.min(1, erfc(z / Math.SQRT2))));
}

/** Client-side SRM chi-square test mirroring `@memberjunction/split-tests`. */
export function ComputeCanarySRM(
  observed: readonly number[],
  expectedWeights: readonly number[],
  alpha: number = DEFAULT_SRM_ALPHA,
): CanarySRMDiagnostics {
  const count = Math.min(observed.length, expectedWeights.length);
  const safeObs = observed.slice(0, count).map((n) => (Number.isFinite(n) && n > 0 ? n : 0));
  const safeWeights = expectedWeights.slice(0, count).map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const totalObs = safeObs.reduce((s, n) => s + n, 0);
  const totalWeight = safeWeights.reduce((s, w) => s + w, 0);
  const df = Math.max(0, count - 1);
  if (count < 2 || totalObs <= 0 || totalWeight <= 0) {
    return {
      ChiSquare: 0,
      DegreesOfFreedom: df,
      PValue: null,
      AlertTriggered: false,
      Alpha: alpha,
      TotalObserved: totalObs,
      ObservedCounts: safeObs,
      ExpectedCounts: safeWeights.map(() => 0),
    };
  }
  const expected = safeWeights.map((w) => (w / totalWeight) * totalObs);
  let chi2 = 0;
  for (let i = 0; i < count; i++) {
    if (expected[i] > 0) {
      const diff = safeObs[i] - expected[i];
      chi2 += (diff * diff) / expected[i];
    }
  }
  const rawP = df === 1 ? erfc(Math.sqrt(chi2 / 2)) : regularizedGammaQ(df / 2, chi2 / 2);
  const pValue = roundSix(Math.max(0, Math.min(1, rawP)));
  return {
    ChiSquare: roundSix(chi2),
    DegreesOfFreedom: df,
    PValue: pValue,
    AlertTriggered: pValue < alpha,
    Alpha: alpha,
    TotalObserved: totalObs,
    ObservedCounts: safeObs,
    ExpectedCounts: expected.map(roundSix),
  };
}

/**
 * Computes Bayesian posterior P(challenger beats control), expected loss, credible interval,
 * and frequentist z-test p-value for a two-arm canary using the selected denominator policy.
 */
export function ComputeCanaryPairSummary(args: {
  ControlConversions: number;
  ControlDenominator: number;
  ChallengerConversions: number;
  ChallengerDenominator: number;
  Direction: MJSplitTestGoalEntity['Direction'];
  CredibleLevel?: number;
  Seed?: number;
  Samples?: number;
}): {
  ControlRate: number;
  ChallengerRate: number;
  AbsoluteLift: number;
  ProbChallengerBeatsControl: number | null;
  ExpectedLoss: number | null;
  PValue: number | null;
  ChallengerCILow: number;
  ChallengerCIHigh: number;
} {
  const cDen = Math.max(0, args.ControlDenominator);
  const tDen = Math.max(0, args.ChallengerDenominator);
  const cConv = Math.max(0, Math.min(cDen, args.ControlConversions));
  const tConv = Math.max(0, Math.min(tDen, args.ChallengerConversions));
  const cRate = cDen > 0 ? roundSix(cConv / cDen) : 0;
  const tRate = tDen > 0 ? roundSix(tConv / tDen) : 0;
  const sampleCount = Math.max(200, Math.floor(args.Samples ?? DEFAULT_MC_SAMPLES));
  const rand = createSeededRandom(args.Seed ?? DEFAULT_SEED);
  const minimize = args.Direction === 'Minimize';
  const credibleLevel = args.CredibleLevel ?? DEFAULT_CREDIBLE_LEVEL;

  const tDraws = new Array<number>(sampleCount);
  let wins = 0;
  let lossSum = 0;
  for (let i = 0; i < sampleCount; i++) {
    const cSample = sampleBeta(1 + cConv, 1 + Math.max(0, cDen - cConv), rand);
    const tSample = sampleBeta(1 + tConv, 1 + Math.max(0, tDen - tConv), rand);
    tDraws[i] = tSample;
    const tWins = minimize ? tSample < cSample : tSample > cSample;
    if (tWins) wins += 1;
    lossSum += Math.max(0, minimize ? tSample - cSample : cSample - tSample);
  }
  tDraws.sort((a, b) => a - b);
  const tail = Math.max(0.0001, Math.min(0.4999, (1 - credibleLevel) / 2));
  const low = roundSix(tDraws[Math.floor(tail * (sampleCount - 1))]);
  const high = roundSix(tDraws[Math.ceil((1 - tail) * (sampleCount - 1))]);

  return {
    ControlRate: cRate,
    ChallengerRate: tRate,
    AbsoluteLift: roundSix(tRate - cRate),
    ProbChallengerBeatsControl: cDen > 0 && tDen > 0 ? roundSix(wins / sampleCount) : null,
    ExpectedLoss: cDen > 0 && tDen > 0 ? roundSix(lossSum / sampleCount) : null,
    PValue: ComputeCanaryZTestPValue(tConv, tDen, cConv, cDen),
    ChallengerCILow: low,
    ChallengerCIHigh: high,
  };
}
