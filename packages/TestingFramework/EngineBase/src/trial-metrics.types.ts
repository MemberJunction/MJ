/**
 * @fileoverview Pure deterministic math and shared types for parallel trial execution (`pass@k`,
 * `pass^k`), `ParallelParent` cost projection, Pareto frontier computation, and DecisionJudge vs
 * LLMJudge / human rubric calibration & disagreement metrics.
 *
 * UI-safe: zero server, database, or Angular dependencies. Usable identically on MJAPI, CLI,
 * `@memberjunction/testing-engine`, and `@memberjunction/ng-testing`.
 *
 * @module @memberjunction/testing-engine-base
 */

/** Default floating-point epsilon used for Pareto dominance comparisons. */
export const DEFAULT_PARETO_EPSILON = 1e-9; // Prevents IEEE-754 rounding noise from flipping dominance

/** Default pass threshold used for binary agreement/confusion checks when omitted. */
export const DEFAULT_CALIBRATION_PASS_THRESHOLD = 0.5; // Neutral midpoint for normalized [0, 1] scores

/** Default absolute score delta threshold that marks an oracle disagreement. */
export const DEFAULT_ORACLE_DISAGREEMENT_THRESHOLD = 0.15; // Meaningful divergence between judges on [0, 1]

/** Default absolute score delta threshold that flags a run for calibration review. */
export const DEFAULT_ORACLE_CALIBRATION_FLAG_THRESHOLD = 0.25; // Larger delta warrants human/fit calibration

/** Minimum multiplier for 32-bit deterministic trial seed derivation (SplitMix-style avalanche). */
const SEED_GOLDEN_GAMMA = 0x9e3779b9; // Weyl sequence constant for uniform seed spacing

// ============================================================================
// TRIAL METADATA & `pass@k` / `pass^k`
// ============================================================================

/**
 * Strongly-typed trial coordinates matching `MJTestRunEntity_ITestRunConfiguration['trial']`.
 */
export interface TrialRunMetadata {
  /** 1-based trial index within the trial group. */
  index: number;
  /** Total number of requested trials in the group. */
  total: number;
  /** Optional identifier linking sibling trial runs and their parent summary. */
  parentTrialGroupId?: string;
  /**
   * Deterministic provenance seed derived for this specific trial (`DeriveTrialSeed(baseSeed, index)`).
   * Recorded for correlation/audit; current built-in drivers do not forward it to model sampling.
   */
  seed?: number;
}

/**
 * Strongly-typed disagreement telemetry matching
 * `MJTestRunEntity_ITestRunConfiguration['oracleDisagreement']`.
 */
export interface OracleDisagreementPayload {
  /** True when the judges disagreed in verdict or exceeded the configured delta threshold. */
  hasDisagreement: boolean;
  /** Normalized DecisionJudge score in [0, 1], when present. */
  decisionScore?: number;
  /** Normalized LLMJudge (or reference) score in [0, 1], when present. */
  llmJudgeScore?: number;
  /** Absolute difference `|decisionScore - llmJudgeScore|`. */
  delta?: number;
  /** True when the disagreement exceeded the calibration review flag threshold. */
  flaggedForCalibration?: boolean;
}

/**
 * Minimal run shape needed for `ParallelParent` cost projection.
 */
export interface CostProjectionRunInput {
  /** Unique test run ID. */
  TestRunId: string;
  /** Cost attributed to this run record in USD. */
  CostUSD: number;
  /** Trial group identifier when this run belongs to a parallel/repeated trial group. */
  ParentTrialGroupId?: string | null;
  /** True when this record represents a synthetic parent summary row aggregating child trials. */
  IsParallelParent?: boolean;
}

/**
 * Breakdown produced by {@link ProjectParallelParentCost}. Guarantees child trial costs
 * are never double-counted inside parent summaries.
 */
export interface ParallelParentCostProjection {
  /** Authoritative total cost in USD with zero double-counting. */
  TotalCostUSD: number;
  /** Sum of costs across standalone (non-grouped) runs. */
  StandaloneCostUSD: number;
  /** Sum of costs across trial groups (each counted once). */
  GroupedCostUSD: number;
  /** Number of trial groups represented. */
  GroupCount: number;
  /** Number of parent summary rows whose duplicate rollup was excluded in favor of child trials (or vice versa). */
  DeduplicatedParentCount: number;
  /** Per-group projected cost in USD. */
  ByGroup: Record<string, number>;
}

/**
 * Aggregated statistical summary across a set of trials for one test.
 */
export interface TrialSummaryStats {
  /** Total number of trial outcomes observed. */
  TotalTrials: number;
  /** Number of trials with passing outcome. */
  PassedTrials: number;
  /** Simple observed pass rate (`passed / total`, 0 when empty). */
  PassRate: number;
  /** Unbiased Chen et al. `pass@k` map keyed by `k` (e.g. `1 -> 0.85`). */
  PassAtK: Record<number, number>;
  /** Exact without-replacement `pass^k` consistency map keyed by `k`. */
  PassHatK: Record<number, number>;
  /** Median trial latency in milliseconds, or null if no latencies recorded. */
  MedianLatencyMs: number | null;
  /** 95th percentile trial latency in milliseconds, or null if no latencies recorded. */
  P95LatencyMs: number | null;
  /** Total non-double-counted cost in USD. */
  TotalCostUSD: number;
}

/**
 * Minimal per-trial input accepted by {@link ComputeTrialSummaryStats}.
 */
export interface TrialOutcomeInput {
  /** True if the trial passed. */
  Passed: boolean;
  /** Trial duration in milliseconds, when measured. */
  DurationMs?: number | null;
  /** Trial cost in USD, when measured. */
  CostUSD?: number | null;
}

/**
 * Derives a deterministic unsigned 32-bit seed for a specific trial index from a base seed.
 * Uses a SplitMix32-style integer avalanche so consecutive indices produce uncorrelated seeds.
 */
export function DeriveTrialSeed(baseSeed: number, trialIndex: number): number {
  let state = (Math.trunc(baseSeed) + Math.imul(Math.trunc(trialIndex), SEED_GOLDEN_GAMMA)) >>> 0;
  state = Math.imul(state ^ (state >>> 16), 0x85ebca6b) >>> 0;
  state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35) >>> 0;
  return (state ^ (state >>> 16)) >>> 0;
}

/**
 * Computes the unbiased `pass@k` estimator from Chen et al. (2021):
 * `1 - C(n - c, k) / C(n, k)`.
 *
 * Evaluated strictly as a multiplicative ratio `∏_{i=0}^{k-1} (n - c - i) / (n - i)` so
 * it never computes factorials, never overflows for large `n`, and never emits `NaN`.
 *
 * @param n Total number of trials executed (must be >= 0).
 * @param c Number of passing trials (`0 <= c <= n`).
 * @param k Number of samples drawn without replacement.
 * @returns Estimated probability in `[0, 1]`, or `null` when undefined (`k > n`, `n <= 0`, `k <= 0`, or non-finite input).
 */
export function ComputePassAtK(n: number, c: number, k: number): number | null {
  if (!Number.isFinite(n) || !Number.isFinite(c) || !Number.isFinite(k)) {
    return null;
  }
  const total = Math.floor(n);
  const passed = Math.max(0, Math.min(total, Math.floor(c)));
  const draws = Math.floor(k);

  if (total <= 0 || draws <= 0 || draws > total) {
    return null;
  }
  if (passed <= 0) {
    return 0;
  }
  const failed = total - passed;
  if (failed < draws) {
    return 1;
  }

  let failProbability = 1;
  for (let i = 0; i < draws; i++) {
    failProbability *= (failed - i) / (total - i);
  }
  const result = 1 - failProbability;
  return Math.max(0, Math.min(1, Number.isFinite(result) ? result : 0));
}

/**
 * Computes the exact without-replacement consistency probability `pass^k`
 * (`C(c, k) / C(n, k)`): the probability that `k` independent draws from the
 * `n` trials ALL pass. Safe against factorial overflow and `NaN`.
 *
 * @param n Total number of trials executed.
 * @param c Number of passing trials.
 * @param k Number of draws.
 * @returns Probability in `[0, 1]`, or `null` when undefined (`k > n`, `n <= 0`, `k <= 0`, or non-finite input).
 */
export function ComputePassHatK(n: number, c: number, k: number): number | null {
  if (!Number.isFinite(n) || !Number.isFinite(c) || !Number.isFinite(k)) {
    return null;
  }
  const total = Math.floor(n);
  const passed = Math.max(0, Math.min(total, Math.floor(c)));
  const draws = Math.floor(k);

  if (total <= 0 || draws <= 0 || draws > total) {
    return null;
  }
  if (passed <= 0 || passed < draws) {
    return 0;
  }

  let allPassProbability = 1;
  for (let i = 0; i < draws; i++) {
    allPassProbability *= (passed - i) / (total - i);
  }
  return Math.max(0, Math.min(1, Number.isFinite(allPassProbability) ? allPassProbability : 0));
}

/**
 * Computes the q-quantile using linear interpolation between order statistics
 * (R type 7), returning `null` for an empty input. Does not mutate caller arrays.
 */
export function ComputeLatencyQuantile(values: readonly number[], quantile: number): number | null {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) {
    return null;
  }
  const sorted = [...finite].sort((a, b) => a - b);
  const clampedQ = Math.max(0, Math.min(1, quantile));
  const position = (sorted.length - 1) * clampedQ;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

/**
 * Projects total USD cost without double-counting child trials inside `ParallelParent` summaries.
 *
 * Rules:
 * - Runs with no `ParentTrialGroupId` are summed as standalone costs.
 * - For a trial group with child trial rows AND a parent summary row (`IsParallelParent: true`),
 *   the child trial sum is authoritative and the parent summary row is excluded from summation
 *   (preventing double-counting).
 * - If a group has ONLY parent summary row(s) and zero loaded child rows, the parent summary
 *   cost is used so totals remain accurate on summary-only queries.
 */
export function ProjectParallelParentCost(runs: readonly CostProjectionRunInput[]): ParallelParentCostProjection {
  let standaloneCost = 0;
  let deduplicatedParentCount = 0;
  const childrenByGroup = new Map<string, number>();
  const parentsByGroup = new Map<string, number>();
  const groupIds = new Set<string>();

  for (const run of runs) {
    const cost = Number.isFinite(run.CostUSD) && run.CostUSD > 0 ? run.CostUSD : 0;
    const groupId = run.ParentTrialGroupId?.trim();
    if (!groupId) {
      standaloneCost += cost;
      continue;
    }

    groupIds.add(groupId);
    if (run.IsParallelParent) {
      parentsByGroup.set(groupId, (parentsByGroup.get(groupId) ?? 0) + cost);
    } else {
      childrenByGroup.set(groupId, (childrenByGroup.get(groupId) ?? 0) + cost);
    }
  }

  let groupedCost = 0;
  const byGroup: Record<string, number> = {};
  for (const groupId of [...groupIds].sort(compareOrdinal)) {
    const hasChildren = childrenByGroup.has(groupId);
    const hasParent = parentsByGroup.has(groupId);
    if (hasChildren) {
      const childSum = childrenByGroup.get(groupId) ?? 0;
      byGroup[groupId] = childSum;
      groupedCost += childSum;
      if (hasParent) {
        deduplicatedParentCount++;
      }
    } else {
      const parentSum = parentsByGroup.get(groupId) ?? 0;
      byGroup[groupId] = parentSum;
      groupedCost += parentSum;
    }
  }

  return {
    TotalCostUSD: standaloneCost + groupedCost,
    StandaloneCostUSD: standaloneCost,
    GroupedCostUSD: groupedCost,
    GroupCount: groupIds.size,
    DeduplicatedParentCount: deduplicatedParentCount,
    ByGroup: byGroup,
  };
}

/**
 * Computes `pass@k`, `pass^k`, pass rate, median/p95 latency, and total cost over a trial batch.
 */
export function ComputeTrialSummaryStats(
  trials: readonly TrialOutcomeInput[],
  passAtKValues: readonly number[] = [1]
): TrialSummaryStats {
  const total = trials.length;
  const passed = trials.filter((t) => t.Passed).length;
  const durations = trials
    .map((t) => t.DurationMs)
    .filter((d): d is number => typeof d === 'number' && Number.isFinite(d) && d >= 0);
  const totalCost = trials
    .map((t) => (typeof t.CostUSD === 'number' && Number.isFinite(t.CostUSD) && t.CostUSD > 0 ? t.CostUSD : 0))
    .sort((a, b) => a - b)
    .reduce((sum, c) => sum + c, 0);

  const uniqueKs = [...new Set(passAtKValues.filter((k) => Number.isFinite(k) && k >= 1).map((k) => Math.floor(k)))].sort(
    (a, b) => a - b
  );
  const passAtK: Record<number, number> = {};
  const passHatK: Record<number, number> = {};
  for (const k of uniqueKs) {
    const pAtK = ComputePassAtK(total, passed, k);
    const pHatK = ComputePassHatK(total, passed, k);
    if (pAtK !== null) {
      passAtK[k] = pAtK;
    }
    if (pHatK !== null) {
      passHatK[k] = pHatK;
    }
  }

  return {
    TotalTrials: total,
    PassedTrials: passed,
    PassRate: total > 0 ? passed / total : 0,
    PassAtK: passAtK,
    PassHatK: passHatK,
    MedianLatencyMs: ComputeLatencyQuantile(durations, 0.5),
    P95LatencyMs: ComputeLatencyQuantile(durations, 0.95),
    TotalCostUSD: totalCost,
  };
}

// ============================================================================
// PARETO FRONTIER COMPUTATION
// ============================================================================

/** One candidate variant/configuration evaluated for Pareto optimality. */
export interface ParetoCandidate {
  /** Stable identifier for the candidate (model ID, config ID, etc.). */
  Id: string;
  /** Optional display label. */
  Label?: string;
  /** Cost per run in USD (lower is better). */
  CostUSD: number;
  /** Accuracy or `pass@k` value (higher is better; any consistent finite scale, e.g. 0..1 or 0..100). */
  Accuracy: number;
  /** Optional latency in milliseconds (lower is better when `MinimizeLatency` is enabled). */
  LatencyMs?: number | null;
  /** Optional count of gate failures. Candidates with `> 0` are excluded when `ExcludeGateFailures` is true. */
  GateFailures?: number;
}

/** Options controlling Pareto dominance evaluation. */
export interface ParetoFrontierOptions {
  /** Floating-point tolerance preventing IEEE-754 noise from flipping dominance. */
  Epsilon?: number;
  /** Include `LatencyMs` as a third minimization objective (default: false for 2D cost × accuracy). */
  MinimizeLatency?: boolean;
  /** Exclude candidates with `GateFailures > 0` from the optimal frontier (default: true). */
  ExcludeGateFailures?: boolean;
}

/** Evaluated Pareto status for a single candidate (never mutates caller objects). */
export interface EvaluatedParetoPoint<T extends ParetoCandidate = ParetoCandidate> {
  /** Shallow copy of the original candidate. */
  Candidate: T;
  /** True when eligible and non-dominated by any other eligible candidate. */
  IsParetoOptimal: boolean;
  /** True when strictly dominated by at least one eligible candidate. */
  IsDominated: boolean;
  /** True when excluded from frontier consideration due to gate failures. */
  IsExcludedByGate: boolean;
  /** IDs of eligible candidates that strictly dominate this candidate. */
  DominatedByIds: string[];
  /** IDs of eligible candidates that this candidate strictly dominates. */
  DominatesIds: string[];
}

/** Directed dominance relationship edge (`DominatorId` dominates `DominatedId`). */
export interface ParetoDominanceRelation {
  DominatorId: string;
  DominatedId: string;
}

/** Complete immutable output of {@link ComputeParetoFrontier}. */
export interface ParetoFrontierResult<T extends ParetoCandidate = ParetoCandidate> {
  /** Non-dominated frontier points sorted by `CostUSD` asc, `Accuracy` desc, `Id` asc. */
  Frontier: EvaluatedParetoPoint<T>[];
  /** Eligible points strictly dominated by at least one frontier point, sorted deterministically. */
  Dominated: EvaluatedParetoPoint<T>[];
  /** Candidates excluded due to `GateFailures > 0`, sorted deterministically. */
  Excluded: EvaluatedParetoPoint<T>[];
  /** All evaluated points sorted deterministically by `CostUSD` asc, `Accuracy` desc, `Id` asc. */
  Points: EvaluatedParetoPoint<T>[];
  /** Pairwise dominance edges between eligible candidates. */
  DominanceRelations: ParetoDominanceRelation[];
}

/**
 * Pure, deterministic Pareto frontier computation over `(CostUSD, Accuracy, LatencyMs?)`.
 * Never mutates caller arrays or objects. Uses an explicit epsilon tolerance for IEEE-754
 * stability and handles ties cleanly (equal cost & accuracy remain co-optimal on the frontier).
 */
export function ComputeParetoFrontier<T extends ParetoCandidate>(
  candidates: readonly T[],
  options: ParetoFrontierOptions = {}
): ParetoFrontierResult<T> {
  const epsilon = options.Epsilon ?? DEFAULT_PARETO_EPSILON;
  const minimizeLatency = options.MinimizeLatency === true;
  const excludeGateFailures = options.ExcludeGateFailures !== false;

  // Deterministic sort on copied candidate snapshots so output order never depends on input order.
  const sorted = candidates
    .filter((c) => Number.isFinite(c.CostUSD) && Number.isFinite(c.Accuracy))
    .map((c) => ({ ...c }))
    .sort((a, b) => compareCandidates(a, b, epsilon));

  const eligible: T[] = [];
  const excluded: EvaluatedParetoPoint<T>[] = [];
  for (const c of sorted) {
    if (excludeGateFailures && (c.GateFailures ?? 0) > 0) {
      excluded.push({
        Candidate: c,
        IsParetoOptimal: false,
        IsDominated: false,
        IsExcludedByGate: true,
        DominatedByIds: [],
        DominatesIds: [],
      });
    } else {
      eligible.push(c);
    }
  }

  const dominatedByMap = new Map<string, string[]>();
  const dominatesMap = new Map<string, string[]>();
  const relations: ParetoDominanceRelation[] = [];

  for (let i = 0; i < eligible.length; i++) {
    dominatedByMap.set(eligible[i].Id, []);
    dominatesMap.set(eligible[i].Id, []);
  }

  for (let i = 0; i < eligible.length; i++) {
    for (let j = 0; j < eligible.length; j++) {
      if (i === j) {
        continue;
      }
      if (dominates(eligible[i], eligible[j], epsilon, minimizeLatency)) {
        dominatesMap.get(eligible[i].Id)?.push(eligible[j].Id);
        dominatedByMap.get(eligible[j].Id)?.push(eligible[i].Id);
        relations.push({ DominatorId: eligible[i].Id, DominatedId: eligible[j].Id });
      }
    }
  }

  const frontier: EvaluatedParetoPoint<T>[] = [];
  const dominated: EvaluatedParetoPoint<T>[] = [];
  const evaluatedEligible: EvaluatedParetoPoint<T>[] = [];

  for (const c of eligible) {
    const dominatedByIds = [...(dominatedByMap.get(c.Id) ?? [])].sort(compareOrdinal);
    const dominatesIds = [...(dominatesMap.get(c.Id) ?? [])].sort(compareOrdinal);
    const isDominated = dominatedByIds.length > 0;
    const evaluated: EvaluatedParetoPoint<T> = {
      Candidate: c,
      IsParetoOptimal: !isDominated,
      IsDominated: isDominated,
      IsExcludedByGate: false,
      DominatedByIds: dominatedByIds,
      DominatesIds: dominatesIds,
    };
    evaluatedEligible.push(evaluated);
    if (isDominated) {
      dominated.push(evaluated);
    } else {
      frontier.push(evaluated);
    }
  }

  relations.sort((a, b) => compareOrdinal(a.DominatorId, b.DominatorId) || compareOrdinal(a.DominatedId, b.DominatedId));

  return {
    Frontier: frontier,
    Dominated: dominated,
    Excluded: excluded,
    Points: [...evaluatedEligible, ...excluded].sort((a, b) => compareCandidates(a.Candidate, b.Candidate, epsilon)),
    DominanceRelations: relations,
  };
}

function dominates(
  a: ParetoCandidate,
  b: ParetoCandidate,
  epsilon: number,
  minimizeLatency: boolean
): boolean {
  const costNoWorse = a.CostUSD <= b.CostUSD + epsilon;
  const accNoWorse = a.Accuracy >= b.Accuracy - epsilon;
  const costBetter = a.CostUSD < b.CostUSD - epsilon;
  const accBetter = a.Accuracy > b.Accuracy + epsilon;

  if (!minimizeLatency) {
    return costNoWorse && accNoWorse && (costBetter || accBetter);
  }

  const hasLatA = typeof a.LatencyMs === 'number' && Number.isFinite(a.LatencyMs);
  const hasLatB = typeof b.LatencyMs === 'number' && Number.isFinite(b.LatencyMs);
  if (!hasLatA || !hasLatB) {
    // Missing latency falls back conservatively to 2D comparison only when both are missing;
    // a candidate lacking latency cannot dominate one with a known latency on that axis.
    if (hasLatA !== hasLatB) {
      return false;
    }
    return costNoWorse && accNoWorse && (costBetter || accBetter);
  }

  const latA = a.LatencyMs as number;
  const latB = b.LatencyMs as number;
  const latNoWorse = latA <= latB + epsilon;
  const latBetter = latA < latB - epsilon;
  return costNoWorse && accNoWorse && latNoWorse && (costBetter || accBetter || latBetter);
}

function compareCandidates(a: ParetoCandidate, b: ParetoCandidate, epsilon: number): number {
  if (Math.abs(a.CostUSD - b.CostUSD) > epsilon) {
    return a.CostUSD - b.CostUSD;
  }
  if (Math.abs(a.Accuracy - b.Accuracy) > epsilon) {
    return b.Accuracy - a.Accuracy;
  }
  return compareOrdinal(a.Id, b.Id);
}

// ============================================================================
// DECISION JUDGE CALIBRATION & DISAGREEMENT METRICS
// ============================================================================

/** One paired evaluation comparing DecisionJudge against LLMJudge or a human rubric score. */
export interface JudgeComparisonPair {
  /** Optional identifier (testRunId, criterion key, etc.). */
  Id?: string;
  /** DecisionJudge probability/score in [0, 1]. */
  DecisionScore: number;
  /** Reference score (LLMJudge or human rubric) in [0, 1]. */
  ReferenceScore: number;
  /** Optional explicit DecisionJudge binary verdict override. */
  DecisionPassed?: boolean;
  /** Optional explicit reference binary verdict override. */
  ReferencePassed?: boolean;
}

/** Options controlling disagreement evaluation and calibration metrics. */
export interface JudgeCalibrationOptions {
  /** Pass threshold for DecisionJudge scores (default: 0.5). */
  DecisionThreshold?: number;
  /** Pass threshold for reference scores (default: 0.5). */
  ReferenceThreshold?: number;
  /** Absolute score delta above which `hasDisagreement` is true (default: 0.15). */
  DisagreementThreshold?: number;
  /** Absolute score delta above which `flaggedForCalibration` is true (default: 0.25). */
  CalibrationFlagThreshold?: number;
}

/** Binary confusion matrix comparing DecisionJudge (predicted) against Reference (actual). */
export interface JudgeConfusionMatrix {
  TruePositive: number;
  FalsePositive: number;
  TrueNegative: number;
  FalseNegative: number;
}

/** Aggregated calibration metrics between DecisionJudge and LLMJudge / human scores. */
export interface JudgeCalibrationMetrics {
  /** Number of finite paired observations evaluated. */
  SampleCount: number;
  /** Share of pairs where binary pass/fail verdicts agree (0..1, null if empty). */
  AgreementRate: number | null;
  /** Balanced accuracy / balanced agreement between positive and negative reference classes (null if empty). */
  BalancedAgreementRate: number | null;
  /** Cohen's kappa chance-corrected agreement (null if empty or undefined denominator). */
  CohensKappa: number | null;
  /** Pearson linear correlation coefficient r (null if < 2 samples or zero variance). */
  PearsonR: number | null;
  /** Spearman rank correlation coefficient rho with tie averaging (null if < 2 samples or zero variance). */
  SpearmanRho: number | null;
  /** Mean absolute error `mean(|decision - reference|)` (null if empty). */
  MeanAbsDelta: number | null;
  /** Confusion matrix comparing DecisionJudge verdict vs Reference verdict. */
  Confusion: JudgeConfusionMatrix;
  /** Count of pairs flagged as disagreements (verdict mismatch or delta >= DisagreementThreshold). */
  DisagreementCount: number;
  /** Fraction of pairs with disagreement (null if empty). */
  DisagreementRate: number | null;
  /** Count of pairs flagged for calibration review (verdict mismatch or delta >= CalibrationFlagThreshold). */
  FlaggedCount: number;
  /** Effective thresholds used to compute the metrics. */
  Thresholds: {
    DecisionThreshold: number;
    ReferenceThreshold: number;
    DisagreementThreshold: number;
    CalibrationFlagThreshold: number;
  };
}

/**
 * Evaluates structured oracle disagreement telemetry for a single test run.
 * Produces the exact shape stored in `MJTestRunEntity.ConfigurationObject.oracleDisagreement`.
 */
export function EvaluateOracleDisagreement(
  decisionScore: number | undefined | null,
  llmJudgeScore: number | undefined | null,
  options: JudgeCalibrationOptions & { DecisionPassed?: boolean; ReferencePassed?: boolean } = {}
): OracleDisagreementPayload {
  const hasDecision = typeof decisionScore === 'number' && Number.isFinite(decisionScore);
  const hasLlm = typeof llmJudgeScore === 'number' && Number.isFinite(llmJudgeScore);

  if (!hasDecision || !hasLlm) {
    return {
      hasDisagreement: false,
      ...(hasDecision ? { decisionScore: decisionScore as number } : {}),
      ...(hasLlm ? { llmJudgeScore: llmJudgeScore as number } : {}),
      flaggedForCalibration: false,
    };
  }

  const dThreshold = options.DecisionThreshold ?? DEFAULT_CALIBRATION_PASS_THRESHOLD;
  const rThreshold = options.ReferenceThreshold ?? DEFAULT_CALIBRATION_PASS_THRESHOLD;
  const disagreeThreshold = options.DisagreementThreshold ?? DEFAULT_ORACLE_DISAGREEMENT_THRESHOLD;
  const flagThreshold = options.CalibrationFlagThreshold ?? DEFAULT_ORACLE_CALIBRATION_FLAG_THRESHOLD;

  const dScore = decisionScore as number;
  const lScore = llmJudgeScore as number;
  const delta = Math.abs(dScore - lScore);
  const dPassed = options.DecisionPassed ?? dScore >= dThreshold;
  const rPassed = options.ReferencePassed ?? lScore >= rThreshold;
  const verdictMismatch = dPassed !== rPassed;
  const hasDisagreement = verdictMismatch || delta >= disagreeThreshold;
  const flaggedForCalibration = verdictMismatch || delta >= flagThreshold;

  return {
    hasDisagreement,
    decisionScore: dScore,
    llmJudgeScore: lScore,
    delta,
    flaggedForCalibration,
  };
}

/**
 * Computes calibration & agreement metrics between DecisionJudge scores and reference
 * (`LLMJudge` or human rubric) scores. Pure and deterministic; never mutates caller arrays.
 */
export function ComputeJudgeCalibrationMetrics(
  pairs: readonly JudgeComparisonPair[],
  options: JudgeCalibrationOptions = {}
): JudgeCalibrationMetrics {
  const decisionThreshold = options.DecisionThreshold ?? DEFAULT_CALIBRATION_PASS_THRESHOLD;
  const referenceThreshold = options.ReferenceThreshold ?? DEFAULT_CALIBRATION_PASS_THRESHOLD;
  const disagreementThreshold = options.DisagreementThreshold ?? DEFAULT_ORACLE_DISAGREEMENT_THRESHOLD;
  const calibrationFlagThreshold = options.CalibrationFlagThreshold ?? DEFAULT_ORACLE_CALIBRATION_FLAG_THRESHOLD;

  const valid = pairs.filter(
    (p) => Number.isFinite(p.DecisionScore) && Number.isFinite(p.ReferenceScore)
  );
  const n = valid.length;
  const thresholds = {
    DecisionThreshold: decisionThreshold,
    ReferenceThreshold: referenceThreshold,
    DisagreementThreshold: disagreementThreshold,
    CalibrationFlagThreshold: calibrationFlagThreshold,
  };

  if (n === 0) {
    return {
      SampleCount: 0,
      AgreementRate: null,
      BalancedAgreementRate: null,
      CohensKappa: null,
      PearsonR: null,
      SpearmanRho: null,
      MeanAbsDelta: null,
      Confusion: { TruePositive: 0, FalsePositive: 0, TrueNegative: 0, FalseNegative: 0 },
      DisagreementCount: 0,
      DisagreementRate: null,
      FlaggedCount: 0,
      Thresholds: thresholds,
    };
  }

  const confusion: JudgeConfusionMatrix = {
    TruePositive: 0,
    FalsePositive: 0,
    TrueNegative: 0,
    FalseNegative: 0,
  };
  let absDeltaSum = 0;
  let disagreementCount = 0;
  let flaggedCount = 0;
  const decisionScores: number[] = [];
  const referenceScores: number[] = [];

  for (const pair of valid) {
    decisionScores.push(pair.DecisionScore);
    referenceScores.push(pair.ReferenceScore);
    const delta = Math.abs(pair.DecisionScore - pair.ReferenceScore);
    absDeltaSum += delta;

    const dPass = pair.DecisionPassed ?? pair.DecisionScore >= decisionThreshold;
    const rPass = pair.ReferencePassed ?? pair.ReferenceScore >= referenceThreshold;
    const verdictMismatch = dPass !== rPass;

    if (verdictMismatch || delta >= disagreementThreshold) {
      disagreementCount++;
    }
    if (verdictMismatch || delta >= calibrationFlagThreshold) {
      flaggedCount++;
    }

    if (dPass && rPass) confusion.TruePositive++;
    else if (dPass && !rPass) confusion.FalsePositive++;
    else if (!dPass && !rPass) confusion.TrueNegative++;
    else confusion.FalseNegative++;
  }

  const agreementRate = (confusion.TruePositive + confusion.TrueNegative) / n;
  const balancedAgreementRate = computeBalancedAgreement(confusion);
  const cohensKappa = computeCohensKappa(confusion, n);
  const pearsonR = computePearsonCorrelation(decisionScores, referenceScores);
  const spearmanRho = computeSpearmanCorrelation(decisionScores, referenceScores);

  return {
    SampleCount: n,
    AgreementRate: agreementRate,
    BalancedAgreementRate: balancedAgreementRate,
    CohensKappa: cohensKappa,
    PearsonR: pearsonR,
    SpearmanRho: spearmanRho,
    MeanAbsDelta: absDeltaSum / n,
    Confusion: confusion,
    DisagreementCount: disagreementCount,
    DisagreementRate: disagreementCount / n,
    FlaggedCount: flaggedCount,
    Thresholds: thresholds,
  };
}

function computeBalancedAgreement(c: JudgeConfusionMatrix): number | null {
  const actualPos = c.TruePositive + c.FalseNegative;
  const actualNeg = c.TrueNegative + c.FalsePositive;
  const rates: number[] = [];
  if (actualPos > 0) rates.push(c.TruePositive / actualPos);
  if (actualNeg > 0) rates.push(c.TrueNegative / actualNeg);
  if (rates.length === 0) return null;
  return rates.reduce((sum, v) => sum + v, 0) / rates.length;
}

function computeCohensKappa(c: JudgeConfusionMatrix, n: number): number | null {
  if (n === 0) return null;
  const po = (c.TruePositive + c.TrueNegative) / n;
  const pDecisionPos = (c.TruePositive + c.FalsePositive) / n;
  const pDecisionNeg = (c.TrueNegative + c.FalseNegative) / n;
  const pRefPos = (c.TruePositive + c.FalseNegative) / n;
  const pRefNeg = (c.TrueNegative + c.FalsePositive) / n;
  const pe = pDecisionPos * pRefPos + pDecisionNeg * pRefNeg;
  const denom = 1 - pe;
  if (Math.abs(denom) <= DEFAULT_PARETO_EPSILON) {
    return null;
  }
  return (po - pe) / denom;
}

function computePearsonCorrelation(xs: readonly number[], ys: readonly number[]): number | null {
  const n = xs.length;
  if (n < 2 || ys.length !== n) return null;

  const meanX = xs.reduce((s, v) => s + v, 0) / n;
  const meanY = ys.reduce((s, v) => s + v, 0) / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  const denom = Math.sqrt(varX * varY);
  if (denom <= DEFAULT_PARETO_EPSILON) {
    return null;
  }
  const r = cov / denom;
  return Math.max(-1, Math.min(1, r));
}

function computeSpearmanCorrelation(xs: readonly number[], ys: readonly number[]): number | null {
  if (xs.length < 2 || ys.length !== xs.length) return null;
  return computePearsonCorrelation(averageRanks(xs), averageRanks(ys));
}

function averageRanks(values: readonly number[]): number[] {
  const indexed = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const ranks = new Array<number>(values.length);
  let start = 0;
  while (start < indexed.length) {
    let end = start;
    while (end + 1 < indexed.length && indexed[end + 1].value === indexed[start].value) {
      end++;
    }
    const avgRank = (start + end) / 2 + 1;
    for (let k = start; k <= end; k++) {
      ranks[indexed[k].index] = avgRank;
    }
    start = end + 1;
  }
  return ranks;
}

function compareOrdinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
