import type { MJSplitTestEntity, MJSplitTestGoalEntity } from '@memberjunction/core-entities';
import { UUIDSet } from '@memberjunction/global';

import {
  CreateSeededRandom,
  RoundToSixDecimals,
  SampleBetaDistribution,
} from './StatisticsEngine';
import type { BanditAlgorithm } from './types';
import { DEFAULT_WEIGHT_BUDGET, DistributeWeightBudget } from './WeightAllocation';

/** Observed performance state for one bandit arm. */
export interface BanditArmState {
  /** Variant primary key. */
  VariantID: string;
  /** Variant key. */
  VariantKey: string;
  /** True for holdout arm (excluded from bandit optimization). */
  IsHoldout: boolean;
  /** Current traffic weight on the variant. */
  TrafficWeight: number;
  /** Non-machine confirmed exposure count. */
  ExposedCount: number;
  /** Non-machine attributed conversion count. */
  ConversionsCount: number;
  /** Optional Bayesian probability-to-beat-best from snapshot computation. */
  BayesianProbBeatBest?: number | null;
  /** Optional Beta alpha prior. */
  AlphaPrior?: number | null;
  /** Optional Beta beta prior. */
  BetaPrior?: number | null;
  /** True for the baseline control arm (protected from auto-elimination by default). */
  IsControl?: boolean;
  /** True when the arm was previously eliminated/dropped (receives no traffic). */
  IsEliminated?: boolean;
}

/** Parameters controlling bandit weight updates and online arm selection. */
export interface BanditAllocationOptions {
  /** Partition strategy (`'Thompson Sampling'` or `'Upper Confidence Bound'`). */
  Strategy: MJSplitTestEntity['PartitionStrategy'];
  /** Primary goal optimization direction (`'Maximize'` or `'Minimize'`). */
  Direction: MJSplitTestGoalEntity['Direction'];
  /** Minimum exposed sample size per active variant before weights shift (burn-in floor). */
  MinSampleSizePerVariant: number;
  /** Minimum traffic share floor (0..1) retained per active arm during exploitation (default 0.05; `0` disables). */
  MinWeightFloor?: number | null;
  /** Optional exploration constant C for UCB1 (default sqrt(2)). */
  UcbExplorationFactor?: number;
  /** Optional deterministic PRNG seed for Thompson Sampling draws. */
  Seed?: number;
  /** Allocation algorithm override (defaults to the algorithm named by `Strategy`). */
  BanditAlgorithm?: BanditAlgorithm;
  /** Epsilon-Greedy exploration probability (default 0.10). */
  Epsilon?: number;
  /** Epsilon-Greedy decay: when > 0, `ε_eff = ε / sqrt(1 + decay · totalExposures)`. */
  EpsilonDecay?: number;
  /** Softmax temperature on the conversion-rate scale (default 0.05). */
  SoftmaxTemperature?: number;
  /** Top-Two Thompson Sampling probability of serving the top draw (default 0.5). */
  TopTwoBeta?: number;
  /** Per-arm auto-elimination threshold ε: arms with `P(best) < ε` are eliminated. Unset disables. */
  AutoEliminateThreshold?: number | null;
  /** Minimum exposures before an arm can be auto-eliminated (defaults to `MinSampleSizePerVariant`). */
  MinSampleSizeBeforeElimination?: number;
  /** When true (default), the control arm is never auto-eliminated. */
  ProtectControlFromElimination?: boolean;
}

/** Per-variant weight outcome computed by {@link ComputeBanditWeights}. */
export interface BanditWeightResult {
  /** Variant primary key. */
  VariantID: string;
  /** Variant key. */
  VariantKey: string;
  /** Previous traffic weight. */
  PreviousWeight: number;
  /** Recomputed traffic weight (unchanged during burn-in unless an arm was eliminated). */
  NewWeight: number;
}

/** An arm that qualifies for auto-elimination. */
export interface BanditEliminationCandidate {
  /** Variant primary key. */
  VariantID: string;
  /** Variant key. */
  VariantKey: string;
  /** The arm's `P(best)` that fell below the elimination threshold. */
  ProbBeatBest: number;
}

/** Output returned by {@link ComputeBanditWeights}. */
export interface ComputeBanditWeightsOutput {
  /** True when at least one surviving active arm has `ExposedCount < MinSampleSizePerVariant`. */
  InBurnIn: boolean;
  /** True when traffic weights changed relative to previous weights. */
  WeightsShifted: boolean;
  /** Per-non-holdout-variant weight mapping (eliminated arms carry `NewWeight: 0`). */
  Weights: BanditWeightResult[];
  /** Arms newly auto-eliminated in this pass. */
  EliminatedArms: BanditEliminationCandidate[];
}

/** Options for {@link EvaluateEliminationCandidates}. */
export interface EliminationEvaluationOptions {
  /** Elimination threshold ε in (0, 1); unset, non-finite, <= 0, or >= 1 disables elimination. */
  AutoEliminateThreshold?: number | null;
  /** Minimum exposures an arm needs before it can be eliminated (fractional values round up). */
  MinSampleSizeBeforeElimination: number;
  /** When true (default), the control arm is never eliminated. */
  ProtectControlFromElimination?: boolean;
}

const DEFAULT_BANDIT_MIN_WEIGHT_FLOOR = 0.05; // 5% minimum exploration share per active arm post burn-in
const DEFAULT_UCB_EXPLORATION_C = Math.SQRT2; // Standard UCB1 exploration coefficient sqrt(2)
const DEFAULT_PRIOR_ALPHA = 1; // Uninformative Beta(1, 1) alpha prior
const DEFAULT_PRIOR_BETA = 1; // Uninformative Beta(1, 1) beta prior
const WEIGHT_CHANGE_EPSILON = 0.0001; // SQL decimal(7, 4) precision floor for detecting meaningful weight shifts
const DEFAULT_BANDIT_SEED = 0x517cc1b7; // Deterministic fallback seed for Thompson Sampling draws
const UCB_SOFTMAX_TEMPERATURE = 0.15; // Temperature converting UCB1 scores into smooth traffic shares
const DEFAULT_EPSILON = 0.1; // Conventional 10% exploration rate for Epsilon-Greedy
const DEFAULT_SOFTMAX_TEMPERATURE = 0.05; // Boltzmann temperature on the conversion-rate scale: a 5-point rate gap ≈ e× share ratio
const MIN_SOFTMAX_TEMPERATURE = 1e-6; // Lower clamp so a ~0 temperature degrades to argmax instead of dividing by zero
const DEFAULT_TOP_TWO_BETA = 0.5; // Russo (2016) recommended TTTS default: serve the top draw half the time
const MAX_TTTS_RESAMPLE_ATTEMPTS = 200; // Bounds TTTS re-draws when one arm wins ~every draw (P(win) > 0.99 leaves ~13% chance of no distinct challenger in 200 tries)
const SIMULATED_SHARE_DRAWS = 2_000; // Lightweight deterministic draw count for Thompson / TTTS share estimation (SE <= ~0.011)

function isBanditCandidate(arm: BanditArmState): boolean {
  return !arm.IsHoldout && arm.IsEliminated !== true;
}

/**
 * Resolves the effective bandit algorithm: `null` for non-bandit strategies (`Random`/`Stratified`),
 * otherwise the configured override, falling back to the algorithm named by the strategy.
 */
export function ResolveBanditAlgorithm(
  strategy: MJSplitTestEntity['PartitionStrategy'],
  configured?: BanditAlgorithm,
): BanditAlgorithm | null {
  if (strategy !== 'Thompson Sampling' && strategy !== 'Upper Confidence Bound') {
    return null;
  }
  return configured ?? strategy;
}

/**
 * Returns true when any active (non-holdout, non-eliminated) arm has fewer confirmed exposures
 * than `minSampleSizePerVariant`.
 */
export function IsBanditInBurnIn(
  arms: readonly BanditArmState[],
  minSampleSizePerVariant: number,
): boolean {
  const floor = Math.max(0, Math.floor(minSampleSizePerVariant));
  if (floor === 0) {
    return false;
  }
  return arms.filter(isBanditCandidate).some((a) => a.ExposedCount < floor);
}

/**
 * Applies a minimum per-arm exploration floor to raw shares summing to 1,
 * returning normalized shares summing to 1 where every share >= effectiveFloor.
 */
function applyExplorationFloor(rawShares: readonly number[], minWeightFloor: number): number[] {
  const count = rawShares.length;
  if (count === 0) {
    return [];
  }
  const maxFeasibleFloor = 1 / count;
  const floor = Math.max(0, Math.min(maxFeasibleFloor, minWeightFloor));
  const rawSum = rawShares.reduce((sum, s) => sum + Math.max(0, s), 0);
  const normalized = rawSum > 0
    ? rawShares.map((s) => Math.max(0, s) / rawSum)
    : rawShares.map(() => 1 / count);

  const residualBudget = Math.max(0, 1 - floor * count);
  return normalized.map((share) => floor + residualBudget * share);
}

function resolveMinWeightFloor(value: number | null | undefined): number {
  return value != null && Number.isFinite(value) ? value : DEFAULT_BANDIT_MIN_WEIGHT_FLOOR;
}

function armRate(arm: BanditArmState): number {
  const n = Math.max(0, arm.ExposedCount);
  return n > 0 ? Math.max(0, Math.min(1, arm.ConversionsCount / n)) : 0;
}

function armRewardMean(arm: BanditArmState, direction: MJSplitTestGoalEntity['Direction']): number {
  if (arm.ExposedCount <= 0) {
    return 0;
  }
  const rate = armRate(arm);
  return direction === 'Minimize' ? 1 - rate : rate;
}

function sampleArmPosterior(arm: BanditArmState, rand: () => number): number {
  const safeN = Math.max(0, arm.ExposedCount);
  const safeC = Math.max(0, Math.min(safeN, arm.ConversionsCount));
  const alpha = (arm.AlphaPrior ?? DEFAULT_PRIOR_ALPHA) + safeC;
  const beta = (arm.BetaPrior ?? DEFAULT_PRIOR_BETA) + Math.max(0, safeN - safeC);
  return SampleBetaDistribution(alpha, beta, rand);
}

// ---------------------------------------------------------------------------
// Upper Confidence Bound
// ---------------------------------------------------------------------------

/** Computes raw UCB1 scores for each active arm (higher is better regardless of Direction). */
export function ComputeUcbScores(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  explorationFactor: number = DEFAULT_UCB_EXPLORATION_C,
): number[] {
  const totalExposures = activeArms.reduce((sum, arm) => sum + Math.max(1, arm.ExposedCount), 0);
  const logTotal = Math.log(Math.max(2, totalExposures));

  return activeArms.map((arm) => {
    const n = Math.max(1, arm.ExposedCount);
    const rate = Math.max(0, Math.min(1, arm.ConversionsCount / n));
    const rewardMean = direction === 'Minimize' ? 1 - rate : rate;
    const bonus = explorationFactor * Math.sqrt((2 * logTotal) / n);
    return rewardMean + bonus;
  });
}

/** Numerically stable softmax of `scores` at `temperature`. */
function softmax(scores: readonly number[], temperature: number): number[] {
  const maxScore = Math.max(...scores);
  const exps = scores.map((s) => Math.exp((s - maxScore) / temperature));
  const sumExps = exps.reduce((sum, v) => sum + v, 0);
  return sumExps > 0 && Number.isFinite(sumExps) ? exps.map((v) => v / sumExps) : scores.map(() => 1 / scores.length);
}

function computeUcbShares(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  explorationFactor: number,
): number[] {
  return softmax(ComputeUcbScores(activeArms, direction, explorationFactor), UCB_SOFTMAX_TEMPERATURE);
}

function selectUcbArm(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  explorationFactor: number,
): BanditArmState {
  const scores = ComputeUcbScores(activeArms, direction, explorationFactor);
  let bestIdx = 0;
  for (let i = 1; i < scores.length; i++) {
    if (scores[i] > scores[bestIdx]) {
      bestIdx = i;
    }
  }
  return activeArms[bestIdx];
}

// ---------------------------------------------------------------------------
// Thompson Sampling & Top-Two Thompson Sampling
// ---------------------------------------------------------------------------

/** One posterior draw per arm (optionally rounded to 6 decimals). */
function drawArmPosteriors(
  activeArms: readonly BanditArmState[],
  rand: () => number,
  roundDraws: boolean,
): number[] {
  return activeArms.map((arm) => {
    const raw = sampleArmPosterior(arm, rand);
    return roundDraws ? RoundToSixDecimals(raw) : raw;
  });
}

/** Indices of `draws` ranked best-first for the direction (ties keep the earlier arm first). */
function rankDraws(draws: readonly number[], direction: MJSplitTestGoalEntity['Direction']): number[] {
  const minimize = direction === 'Minimize';
  return draws
    .map((value, idx) => ({ value, idx }))
    .sort((a, b) => (minimize ? a.value - b.value : b.value - a.value) || a.idx - b.idx)
    .map((d) => d.idx);
}

/** Index of the arm whose single posterior draw wins (ties keep the first arm). */
function drawThompsonWinnerIndex(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  rand: () => number,
  roundDraws: boolean,
): number {
  const minimize = direction === 'Minimize';
  const draws = drawArmPosteriors(activeArms, rand, roundDraws);
  let bestIdx = 0;
  for (let i = 1; i < draws.length; i++) {
    if (minimize ? draws[i] < draws[bestIdx] : draws[i] > draws[bestIdx]) {
      bestIdx = i;
    }
  }
  return bestIdx;
}

function computeThompsonShares(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  seed: number,
  allowSnapshotProbs: boolean,
): number[] {
  const hasSnapshotProbs = allowSnapshotProbs && activeArms.every(
    (arm) => arm.BayesianProbBeatBest != null && Number.isFinite(arm.BayesianProbBeatBest),
  );
  if (hasSnapshotProbs) {
    return activeArms.map((arm) => Math.max(0, arm.BayesianProbBeatBest ?? 0));
  }

  const rand = CreateSeededRandom(seed);
  const wins = new Array<number>(activeArms.length).fill(0);
  for (let d = 0; d < SIMULATED_SHARE_DRAWS; d++) {
    wins[drawThompsonWinnerIndex(activeArms, direction, rand, false)] += 1;
  }
  return wins.map((w) => w / SIMULATED_SHARE_DRAWS);
}

function selectThompsonArm(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  rand: () => number,
): BanditArmState {
  return activeArms[drawThompsonWinnerIndex(activeArms, direction, rand, true)];
}

/**
 * One Top-Two Thompson Sampling decision: draw a Thompson leader `i1`; with probability `beta`
 * serve it, otherwise serve a challenger distinct from `i1`. With two arms the challenger is simply
 * the other arm. With more arms the posterior is re-drawn (bounded by
 * {@link MAX_TTTS_RESAMPLE_ATTEMPTS}) until a distinct winner appears; if `i1` wins every re-draw, the
 * runner-up of the final draw is served — the challenger branch never collapses back onto `i1`.
 */
function selectTopTwoThompsonIndex(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  beta: number,
  rand: () => number,
): number {
  const leader = drawThompsonWinnerIndex(activeArms, direction, rand, false);
  if (activeArms.length < 2 || rand() < beta) {
    return leader;
  }
  if (activeArms.length === 2) {
    return 1 - leader;
  }
  let lastRanking: number[] = [];
  for (let attempt = 0; attempt < MAX_TTTS_RESAMPLE_ATTEMPTS; attempt++) {
    lastRanking = rankDraws(drawArmPosteriors(activeArms, rand, false), direction);
    if (lastRanking[0] !== leader) {
      return lastRanking[0];
    }
  }
  return lastRanking.find((idx) => idx !== leader) ?? leader;
}

function resolveTopTwoBeta(value: number | undefined): number {
  return value != null && Number.isFinite(value) && value > 0 && value < 1 ? value : DEFAULT_TOP_TWO_BETA;
}

function computeTopTwoThompsonShares(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  seed: number,
  beta: number,
): number[] {
  const rand = CreateSeededRandom(seed);
  const wins = new Array<number>(activeArms.length).fill(0);
  for (let d = 0; d < SIMULATED_SHARE_DRAWS; d++) {
    wins[selectTopTwoThompsonIndex(activeArms, direction, beta, rand)] += 1;
  }
  return wins.map((w) => w / SIMULATED_SHARE_DRAWS);
}

// ---------------------------------------------------------------------------
// Epsilon-Greedy
// ---------------------------------------------------------------------------

/** `ε_eff = ε / sqrt(1 + decay · totalExposures)` when decay > 0, clamped to [0, 1]. */
function computeEffectiveEpsilon(
  epsilon: number | undefined,
  epsilonDecay: number | undefined,
  totalExposures: number,
): number {
  const base = epsilon != null && Number.isFinite(epsilon) ? epsilon : DEFAULT_EPSILON;
  const decay = epsilonDecay != null && Number.isFinite(epsilonDecay) && epsilonDecay > 0 ? epsilonDecay : 0;
  const decayed = decay > 0 ? base / Math.sqrt(1 + decay * Math.max(0, totalExposures)) : base;
  return Math.max(0, Math.min(1, decayed));
}

function effectiveEpsilonFor(activeArms: readonly BanditArmState[], options: BanditAllocationOptions): number {
  const totalExposures = activeArms.reduce((sum, a) => sum + Math.max(0, a.ExposedCount), 0);
  return computeEffectiveEpsilon(options.Epsilon, options.EpsilonDecay, totalExposures);
}

/** Indices of arms tied for the best empirical reward mean. */
function findEmpiricalLeaders(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
): number[] {
  const means = activeArms.map((a) => armRewardMean(a, direction));
  const best = Math.max(...means);
  return means.map((m, i) => ({ m, i })).filter(({ m }) => m === best).map(({ i }) => i);
}

/**
 * Leaders split `1 − ε` evenly; non-leaders split `ε` evenly. When every arm ties (or there is a
 * single arm) shares are uniform.
 */
function computeEpsilonGreedyShares(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  effectiveEpsilon: number,
): number[] {
  const k = activeArms.length;
  const leaders = findEmpiricalLeaders(activeArms, direction);
  if (k === 1 || leaders.length === k) {
    return activeArms.map(() => 1 / k);
  }
  const leaderSet = new Set(leaders);
  const leaderShare = (1 - effectiveEpsilon) / leaders.length;
  const otherShare = effectiveEpsilon / (k - leaders.length);
  return activeArms.map((_, i) => (leaderSet.has(i) ? leaderShare : otherShare));
}

function pickUniform<T>(items: readonly T[], rand: () => number): T {
  return items[Math.min(items.length - 1, Math.floor(rand() * items.length))];
}

function selectEpsilonGreedyArm(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  effectiveEpsilon: number,
  rand: () => number,
): BanditArmState {
  const leaders = findEmpiricalLeaders(activeArms, direction);
  if (leaders.length === activeArms.length) {
    return pickUniform(activeArms, rand);
  }
  const leaderSet = new Set(leaders);
  if (rand() < effectiveEpsilon) {
    return pickUniform(activeArms.filter((_, i) => !leaderSet.has(i)), rand);
  }
  return activeArms[pickUniform(leaders, rand)];
}

// ---------------------------------------------------------------------------
// Softmax (Boltzmann)
// ---------------------------------------------------------------------------

function resolveSoftmaxTemperature(value: number | undefined): number {
  const tau = value != null && Number.isFinite(value) ? value : DEFAULT_SOFTMAX_TEMPERATURE;
  return Math.max(MIN_SOFTMAX_TEMPERATURE, tau);
}

function computeSoftmaxShares(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  temperature: number,
): number[] {
  const scores = activeArms.map((a) => (direction === 'Minimize' ? -armRate(a) : armRate(a)));
  return softmax(scores, temperature);
}

function sampleFromDistribution<T>(items: readonly T[], probabilities: readonly number[], rand: () => number): T {
  const roll = rand();
  let cumulative = 0;
  for (let i = 0; i < items.length; i++) {
    cumulative += probabilities[i];
    if (roll < cumulative) {
      return items[i];
    }
  }
  return items[items.length - 1];
}

// ---------------------------------------------------------------------------
// Auto-elimination
// ---------------------------------------------------------------------------

function findSingleBestIndex(candidates: readonly BanditArmState[]): number {
  let bestIdx = 0;
  let bestProb = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < candidates.length; i++) {
    const prob = candidates[i].BayesianProbBeatBest ?? Number.NEGATIVE_INFINITY;
    if (prob > bestProb) {
      bestProb = prob;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function isEliminationEligible(
  arm: BanditArmState,
  threshold: number,
  minExposures: number,
  protectControl: boolean,
): boolean {
  const prob = arm.BayesianProbBeatBest;
  return (
    !(protectControl && arm.IsControl === true) &&
    arm.ExposedCount >= minExposures &&
    prob != null &&
    Number.isFinite(prob) &&
    prob < threshold
  );
}

/**
 * Normalizes the elimination exposure gate to a non-negative integer. Fractional values round UP so a
 * fractional threshold never silently under-gates; non-finite values gate nothing (0).
 */
function resolveMinExposures(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.ceil(value)) : 0;
}

/**
 * Returns the active arms whose `P(best)` fell below `AutoEliminateThreshold`, sorted by lowest
 * `P(best)` first. Never returns the single best arm, never the control arm while
 * `ProtectControlFromElimination` is on (the default), never an arm below
 * `MinSampleSizeBeforeElimination` exposures, and always leaves at least one active arm.
 */
export function EvaluateEliminationCandidates(
  arms: readonly BanditArmState[],
  options: EliminationEvaluationOptions,
): BanditEliminationCandidate[] {
  const threshold = options.AutoEliminateThreshold;
  if (threshold == null || !Number.isFinite(threshold) || threshold <= 0 || threshold >= 1) {
    return [];
  }
  const candidates = arms.filter(isBanditCandidate);
  if (candidates.length <= 1) {
    return [];
  }
  const bestIdx = findSingleBestIndex(candidates);
  const minExposures = resolveMinExposures(options.MinSampleSizeBeforeElimination);
  const protectControl = options.ProtectControlFromElimination !== false;

  const eligible = candidates
    .filter((arm, idx) => idx !== bestIdx && isEliminationEligible(arm, threshold, minExposures, protectControl))
    .sort((a, b) => (a.BayesianProbBeatBest ?? 0) - (b.BayesianProbBeatBest ?? 0));
  return eligible.slice(0, candidates.length - 1).map((arm) => ({
    VariantID: arm.VariantID,
    VariantKey: arm.VariantKey,
    ProbBeatBest: arm.BayesianProbBeatBest ?? 0,
  }));
}

// ---------------------------------------------------------------------------
// Weight computation
// ---------------------------------------------------------------------------

function computeAlgorithmShares(
  surviving: readonly BanditArmState[],
  options: BanditAllocationOptions,
  algorithm: BanditAlgorithm,
  anyEliminated: boolean,
): number[] {
  const seed = options.Seed ?? DEFAULT_BANDIT_SEED;
  switch (algorithm) {
    case 'Upper Confidence Bound':
      return computeUcbShares(surviving, options.Direction, options.UcbExplorationFactor ?? DEFAULT_UCB_EXPLORATION_C);
    case 'Top-Two Thompson Sampling':
      return computeTopTwoThompsonShares(surviving, options.Direction, seed, resolveTopTwoBeta(options.TopTwoBeta));
    case 'Epsilon-Greedy':
      return computeEpsilonGreedyShares(surviving, options.Direction, effectiveEpsilonFor(surviving, options));
    case 'Softmax':
      return computeSoftmaxShares(surviving, options.Direction, resolveSoftmaxTemperature(options.SoftmaxTemperature));
    case 'Thompson Sampling':
    default:
      // Snapshot P(best) is only trusted when no arm was eliminated; otherwise re-simulate across survivors.
      return computeThompsonShares(surviving, options.Direction, seed, !anyEliminated);
  }
}

/** Shares preserving survivors' current relative weights (equal split when they sum to 0). */
function computeProportionalShares(surviving: readonly BanditArmState[]): number[] {
  const sum = surviving.reduce((acc, a) => acc + Math.max(0, a.TrafficWeight), 0);
  return surviving.map((a) => (sum > 0 ? Math.max(0, a.TrafficWeight) / sum : 1 / surviving.length));
}

/** Scales shares to `budget` in whole decimal(7, 4) units (largest remainder: never negative, sum exact). */
function scaleSharesToBudget(shares: readonly number[], budget: number): number[] {
  return DistributeWeightBudget(shares, budget);
}

interface ArmPartition {
  NonHoldout: BanditArmState[];
  Surviving: BanditArmState[];
  NewlyEliminated: BanditEliminationCandidate[];
  AnyEliminated: boolean;
  WeightBudget: number;
}

function partitionArms(arms: readonly BanditArmState[], options: BanditAllocationOptions): ArmPartition {
  const nonHoldout = arms.filter((a) => !a.IsHoldout);
  const newlyEliminated = EvaluateEliminationCandidates(arms, {
    AutoEliminateThreshold: options.AutoEliminateThreshold,
    MinSampleSizeBeforeElimination: options.MinSampleSizeBeforeElimination ?? options.MinSampleSizePerVariant,
    ProtectControlFromElimination: options.ProtectControlFromElimination,
  });
  const newlyIds = new UUIDSet(newlyEliminated.map((c) => c.VariantID));
  const budgetArms = nonHoldout.filter((a) => a.IsEliminated !== true);
  const existingBudget = budgetArms.reduce((sum, a) => sum + Math.max(0, a.TrafficWeight), 0);
  return {
    NonHoldout: nonHoldout,
    Surviving: budgetArms.filter((a) => !newlyIds.Has(a.VariantID)),
    NewlyEliminated: newlyEliminated,
    AnyEliminated: newlyEliminated.length > 0 || budgetArms.length < nonHoldout.length,
    WeightBudget: existingBudget > 0 ? existingBudget : DEFAULT_WEIGHT_BUDGET,
  };
}

function unchangedWeights(arms: readonly BanditArmState[]): BanditWeightResult[] {
  return arms.map((arm) => ({
    VariantID: arm.VariantID,
    VariantKey: arm.VariantKey,
    PreviousWeight: arm.TrafficWeight,
    NewWeight: arm.TrafficWeight,
  }));
}

function resolveSurvivorShares(
  partition: ArmPartition,
  options: BanditAllocationOptions,
  algorithm: BanditAlgorithm | null,
  inBurnIn: boolean,
): number[] {
  const surviving = partition.Surviving;
  if (surviving.length === 1) {
    return [1];
  }
  if (inBurnIn || algorithm === null) {
    return computeProportionalShares(surviving);
  }
  const raw = computeAlgorithmShares(surviving, options, algorithm, partition.AnyEliminated);
  return applyExplorationFloor(raw, resolveMinWeightFloor(options.MinWeightFloor));
}

function buildWeightResults(partition: ArmPartition, scaledSurvivors: readonly number[]): {
  Weights: BanditWeightResult[];
  WeightsShifted: boolean;
} {
  const survivorIdx = new Map(partition.Surviving.map((a, i) => [a, i]));
  let shifted = false;
  const weights = partition.NonHoldout.map((arm) => {
    const idx = survivorIdx.get(arm);
    const nextWeight = idx === undefined ? 0 : scaledSurvivors[idx];
    if (Math.abs(nextWeight - arm.TrafficWeight) >= WEIGHT_CHANGE_EPSILON) {
      shifted = true;
    }
    return { VariantID: arm.VariantID, VariantKey: arm.VariantKey, PreviousWeight: arm.TrafficWeight, NewWeight: nextWeight };
  });
  return { Weights: weights, WeightsShifted: shifted };
}

/**
 * Recomputes bandit `TrafficWeight` values for active variants under the resolved
 * {@link BanditAlgorithm} (`Thompson Sampling`, `Top-Two Thompson Sampling`, `Upper Confidence Bound`,
 * `Epsilon-Greedy`, or `Softmax`), optionally auto-eliminating arms whose `P(best)` fell below
 * `AutoEliminateThreshold`.
 *
 * While any surviving active variant has `ExposedCount < MinSampleSizePerVariant` (burn-in) — or the
 * strategy is not a bandit strategy — weights are untouched, unless an arm is eliminated, in which
 * case its weight is redistributed proportionally across the survivors. Newly and previously
 * eliminated arms always receive `NewWeight: 0`.
 *
 * On bandit tests, the persisted `TrafficWeight` values produced here are advisory allocation
 * targets for dashboards, reporting, and downstream weighted consumers; online serving in
 * {@link SelectBanditArm} evaluates latest snapshot arm counts directly.
 */
export function ComputeBanditWeights(
  arms: readonly BanditArmState[],
  options: BanditAllocationOptions,
): ComputeBanditWeightsOutput {
  const partition = partitionArms(arms, options);
  if (partition.NonHoldout.length === 0) {
    return { InBurnIn: false, WeightsShifted: false, Weights: [], EliminatedArms: [] };
  }
  const inBurnIn = IsBanditInBurnIn(partition.Surviving, options.MinSampleSizePerVariant);
  const algorithm = ResolveBanditAlgorithm(options.Strategy, options.BanditAlgorithm);
  const noElimination = partition.NewlyEliminated.length === 0;
  if (partition.Surviving.length === 0 || ((inBurnIn || algorithm === null) && noElimination)) {
    return { InBurnIn: inBurnIn, WeightsShifted: false, Weights: unchangedWeights(partition.NonHoldout), EliminatedArms: [] };
  }

  const shares = resolveSurvivorShares(partition, options, algorithm, inBurnIn);
  const scaled = scaleSharesToBudget(shares, partition.WeightBudget);
  const result = buildWeightResults(partition, scaled);
  return {
    InBurnIn: inBurnIn,
    WeightsShifted: result.WeightsShifted || !noElimination,
    Weights: result.Weights,
    EliminatedArms: partition.NewlyEliminated,
  };
}

// ---------------------------------------------------------------------------
// Online selection
// ---------------------------------------------------------------------------

function selectBurnInArm(
  underBurnIn: readonly BanditArmState[],
  seed: number,
): BanditArmState {
  let minExposed = underBurnIn[0].ExposedCount;
  for (let i = 1; i < underBurnIn.length; i++) {
    if (underBurnIn[i].ExposedCount < minExposed) {
      minExposed = underBurnIn[i].ExposedCount;
    }
  }
  const tiedLowest = underBurnIn.filter((a) => a.ExposedCount === minExposed);
  if (tiedLowest.length === 1) {
    return tiedLowest[0];
  }
  const tieRand = CreateSeededRandom(seed);
  const chosenIdx = Math.min(tiedLowest.length - 1, Math.floor(tieRand() * tiedLowest.length));
  return tiedLowest[chosenIdx];
}

function selectFloorExplorationArm(
  activeArms: readonly BanditArmState[],
  minWeightFloor: number,
  rand: () => number,
): BanditArmState | null {
  const effectiveFloor = Math.max(0, Math.min(1 / activeArms.length, minWeightFloor));
  if (effectiveFloor <= 0) {
    return null;
  }
  const gate = rand();
  const explorationBudget = effectiveFloor * activeArms.length;
  if (gate >= explorationBudget) {
    return null;
  }
  const uniformIdx = Math.min(activeArms.length - 1, Math.floor(gate / effectiveFloor));
  return activeArms[uniformIdx];
}

function dispatchOnlineSelection(
  activeArms: readonly BanditArmState[],
  options: BanditAllocationOptions,
  rand: () => number,
): BanditArmState {
  const algorithm = ResolveBanditAlgorithm(options.Strategy, options.BanditAlgorithm) ?? 'Thompson Sampling';
  switch (algorithm) {
    case 'Upper Confidence Bound':
      return selectUcbArm(activeArms, options.Direction, options.UcbExplorationFactor ?? DEFAULT_UCB_EXPLORATION_C);
    case 'Top-Two Thompson Sampling':
      return activeArms[selectTopTwoThompsonIndex(activeArms, options.Direction, resolveTopTwoBeta(options.TopTwoBeta), rand)];
    case 'Epsilon-Greedy':
      return selectEpsilonGreedyArm(activeArms, options.Direction, effectiveEpsilonFor(activeArms, options), rand);
    case 'Softmax': {
      const shares = computeSoftmaxShares(activeArms, options.Direction, resolveSoftmaxTemperature(options.SoftmaxTemperature));
      return sampleFromDistribution(activeArms, shares, rand);
    }
    case 'Thompson Sampling':
    default:
      return selectThompsonArm(activeArms, options.Direction, rand);
  }
}

/**
 * Selects a single arm online for a subject under the resolved {@link BanditAlgorithm}.
 *
 * Holdout and eliminated arms are never served (if corrupted state leaves no surviving arm, the
 * non-holdout arms are used instead). During burn-in (`ExposedCount < MinSampleSizePerVariant`),
 * prioritizes under-sampled arms evenly so every arm crosses the burn-in floor deterministically.
 * After burn-in, evaluates the arms' snapshot exposure/conversion counts directly and mixes a
 * uniform exploration floor of `MinWeightFloor` per active arm (probability
 * `effectiveFloor * armCount`) with the algorithm pick: Thompson / Top-Two Thompson draw Beta
 * posterior samples per subject, UCB serves the deterministic UCB1 argmax, Epsilon-Greedy explores
 * non-leaders with probability ε, and Softmax samples the Boltzmann distribution.
 */
export function SelectBanditArm(
  arms: readonly BanditArmState[],
  options: BanditAllocationOptions,
): BanditArmState {
  const surviving = arms.filter(isBanditCandidate);
  const activeArms = surviving.length > 0 ? surviving : arms.filter((a) => !a.IsHoldout);
  if (activeArms.length === 0) {
    throw new Error('Cannot select a bandit arm when no active variants exist.');
  }
  if (activeArms.length === 1) {
    return activeArms[0];
  }

  const seed = options.Seed ?? DEFAULT_BANDIT_SEED;
  const floor = Math.max(0, Math.floor(options.MinSampleSizePerVariant));
  const underBurnIn = activeArms.filter((a) => a.ExposedCount < floor);
  if (underBurnIn.length > 0) {
    return selectBurnInArm(underBurnIn, seed);
  }

  const rand = CreateSeededRandom(seed);
  const floorPick = selectFloorExplorationArm(activeArms, resolveMinWeightFloor(options.MinWeightFloor), rand);
  if (floorPick) {
    return floorPick;
  }
  return dispatchOnlineSelection(activeArms, options, rand);
}
