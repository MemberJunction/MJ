import type { MJSplitTestEntity, MJSplitTestGoalEntity } from '@memberjunction/core-entities';

import {
  CreateSeededRandom,
  RoundToSixDecimals,
  SampleBetaDistribution,
} from './StatisticsEngine';

/** Observed performance state for one active bandit arm. */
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
}

/** Parameters controlling bandit weight updates and online arm selection. */
export interface BanditAllocationOptions {
  /** Partition strategy (`'Thompson Sampling'` or `'Upper Confidence Bound'`). */
  Strategy: MJSplitTestEntity['PartitionStrategy'];
  /** Primary goal optimization direction (`'Maximize'` or `'Minimize'`). */
  Direction: MJSplitTestGoalEntity['Direction'];
  /** Minimum exposed sample size per active variant before weights shift (burn-in floor). */
  MinSampleSizePerVariant: number;
  /** Minimum traffic share floor (0..1) retained per active arm during exploitation (default 0.05). */
  MinWeightFloor?: number | null;
  /** Optional exploration constant C for UCB1 (default sqrt(2)). */
  UcbExplorationFactor?: number;
  /** Optional deterministic PRNG seed for Thompson Sampling draws. */
  Seed?: number;
}

/** Per-variant weight outcome computed by {@link ComputeBanditWeights}. */
export interface BanditWeightResult {
  /** Variant primary key. */
  VariantID: string;
  /** Variant key. */
  VariantKey: string;
  /** Previous traffic weight. */
  PreviousWeight: number;
  /** Recomputed traffic weight (unchanged during burn-in). */
  NewWeight: number;
}

/** Output returned by {@link ComputeBanditWeights}. */
export interface ComputeBanditWeightsOutput {
  /** True when at least one active arm has `ExposedCount < MinSampleSizePerVariant`. */
  InBurnIn: boolean;
  /** True when traffic weights changed relative to previous weights. */
  WeightsShifted: boolean;
  /** Per-active-variant weight mapping. */
  Weights: BanditWeightResult[];
}

const DEFAULT_BANDIT_MIN_WEIGHT_FLOOR = 0.05; // 5% minimum exploration share per active arm post burn-in
const DEFAULT_UCB_EXPLORATION_C = Math.SQRT2; // Standard UCB1 exploration coefficient sqrt(2)
const DEFAULT_WEIGHT_BUDGET = 100; // Default percentage scale when existing weights sum to 0
const DEFAULT_PRIOR_ALPHA = 1; // Uninformative Beta(1, 1) alpha prior
const DEFAULT_PRIOR_BETA = 1; // Uninformative Beta(1, 1) beta prior
const WEIGHT_CHANGE_EPSILON = 0.0001; // SQL decimal(7, 4) precision floor for detecting meaningful weight shifts
const WEIGHT_DECIMAL_SCALE = 10_000; // 4 decimal places matching SQL decimal(7, 4) TrafficWeight column
const DEFAULT_BANDIT_SEED = 0x517cc1b7; // Deterministic fallback seed for Thompson Sampling draws
const UCB_SOFTMAX_TEMPERATURE = 0.15; // Temperature converting UCB1 scores into smooth traffic shares

function roundWeight(value: number): number {
  return Math.round(value * WEIGHT_DECIMAL_SCALE) / WEIGHT_DECIMAL_SCALE;
}

/**
 * Returns true when any active (non-holdout) arm has fewer confirmed exposures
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
  const active = arms.filter((a) => !a.IsHoldout);
  return active.some((a) => a.ExposedCount < floor);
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

function computeUcbShares(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  explorationFactor: number,
): number[] {
  const scores = ComputeUcbScores(activeArms, direction, explorationFactor);
  const maxScore = Math.max(...scores);
  const exps = scores.map((s) => Math.exp((s - maxScore) / UCB_SOFTMAX_TEMPERATURE));
  const sumExps = exps.reduce((sum, v) => sum + v, 0);
  return sumExps > 0 ? exps.map((v) => v / sumExps) : activeArms.map(() => 1 / activeArms.length);
}

function computeThompsonShares(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  seed: number,
): number[] {
  const hasSnapshotProbs = activeArms.every(
    (arm) => arm.BayesianProbBeatBest != null && Number.isFinite(arm.BayesianProbBeatBest),
  );
  if (hasSnapshotProbs) {
    return activeArms.map((arm) => Math.max(0, arm.BayesianProbBeatBest ?? 0));
  }

  const rand = CreateSeededRandom(seed);
  const draws = 2_000; // Lightweight deterministic Thompson draw count when snapshot probabilities were not precomputed
  const wins = new Array<number>(activeArms.length).fill(0);
  const minimize = direction === 'Minimize';

  for (let d = 0; d < draws; d++) {
    let bestIdx = 0;
    let bestVal = minimize ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
    for (let i = 0; i < activeArms.length; i++) {
      const arm = activeArms[i];
      const safeN = Math.max(0, arm.ExposedCount);
      const safeC = Math.max(0, Math.min(safeN, arm.ConversionsCount));
      const alpha = (arm.AlphaPrior ?? DEFAULT_PRIOR_ALPHA) + safeC;
      const beta = (arm.BetaPrior ?? DEFAULT_PRIOR_BETA) + Math.max(0, safeN - safeC);
      const sample = SampleBetaDistribution(alpha, beta, rand);
      if (minimize ? sample < bestVal : sample > bestVal) {
        bestVal = sample;
        bestIdx = i;
      }
    }
    wins[bestIdx] += 1;
  }

  return wins.map((w) => w / draws);
}

/**
 * Recomputes bandit `TrafficWeight` values for active variants under either
 * `'Thompson Sampling'` or `'Upper Confidence Bound'`.
 *
 * Strictly enforces `MinSampleSizePerVariant` burn-in floors: while any active
 * variant has `ExposedCount < MinSampleSizePerVariant`, weights remain untouched
 * and `InBurnIn` is returned as `true`.
 *
 * On bandit tests, the persisted `TrafficWeight` values produced here are
 * advisory allocation targets for dashboards, reporting, and downstream weighted
 * consumers; online serving in {@link SelectBanditArm} evaluates latest snapshot
 * arm counts directly rather than sampling from persisted `TrafficWeight`.
 */
export function ComputeBanditWeights(
  arms: readonly BanditArmState[],
  options: BanditAllocationOptions,
): ComputeBanditWeightsOutput {
  const activeArms = arms.filter((a) => !a.IsHoldout);
  if (activeArms.length === 0) {
    return { InBurnIn: false, WeightsShifted: false, Weights: [] };
  }

  const inBurnIn = IsBanditInBurnIn(activeArms, options.MinSampleSizePerVariant);
  if (
    inBurnIn ||
    (options.Strategy !== 'Thompson Sampling' && options.Strategy !== 'Upper Confidence Bound')
  ) {
    return {
      InBurnIn: inBurnIn,
      WeightsShifted: false,
      Weights: activeArms.map((arm) => ({
        VariantID: arm.VariantID,
        VariantKey: arm.VariantKey,
        PreviousWeight: arm.TrafficWeight,
        NewWeight: arm.TrafficWeight,
      })),
    };
  }

  const existingBudget = activeArms.reduce((sum, arm) => sum + Math.max(0, arm.TrafficWeight), 0);
  const weightBudget = existingBudget > 0 ? existingBudget : DEFAULT_WEIGHT_BUDGET;
  const minFloor = options.MinWeightFloor ?? DEFAULT_BANDIT_MIN_WEIGHT_FLOOR;

  const rawShares = options.Strategy === 'Thompson Sampling'
    ? computeThompsonShares(activeArms, options.Direction, options.Seed ?? DEFAULT_BANDIT_SEED)
    : computeUcbShares(activeArms, options.Direction, options.UcbExplorationFactor ?? DEFAULT_UCB_EXPLORATION_C);

  const boundedShares = applyExplorationFloor(rawShares, minFloor);

  // Preserve exact budget sum across decimal(7, 4) rounded weights.
  const scaled = boundedShares.map((s) => roundWeight(s * weightBudget));
  const roundedSum = scaled.reduce((sum, w) => sum + w, 0);
  if (scaled.length > 0 && Math.abs(weightBudget - roundedSum) > 0) {
    scaled[0] = roundWeight(Math.max(0, scaled[0] + (weightBudget - roundedSum)));
  }

  let weightsShifted = false;
  const weights: BanditWeightResult[] = activeArms.map((arm, idx) => {
    const nextWeight = scaled[idx];
    if (Math.abs(nextWeight - arm.TrafficWeight) >= WEIGHT_CHANGE_EPSILON) {
      weightsShifted = true;
    }
    return {
      VariantID: arm.VariantID,
      VariantKey: arm.VariantKey,
      PreviousWeight: arm.TrafficWeight,
      NewWeight: nextWeight,
    };
  });

  return {
    InBurnIn: false,
    WeightsShifted: weightsShifted,
    Weights: weights,
  };
}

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

function selectThompsonArm(
  activeArms: readonly BanditArmState[],
  direction: MJSplitTestGoalEntity['Direction'],
  rand: () => number,
): BanditArmState {
  const minimize = direction === 'Minimize';
  let bestIdx = 0;
  let bestSample = minimize ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  for (let i = 0; i < activeArms.length; i++) {
    const arm = activeArms[i];
    const safeN = Math.max(0, arm.ExposedCount);
    const safeC = Math.max(0, Math.min(safeN, arm.ConversionsCount));
    const alpha = (arm.AlphaPrior ?? DEFAULT_PRIOR_ALPHA) + safeC;
    const beta = (arm.BetaPrior ?? DEFAULT_PRIOR_BETA) + Math.max(0, safeN - safeC);
    const draw = RoundToSixDecimals(SampleBetaDistribution(alpha, beta, rand));
    if (minimize ? draw < bestSample : draw > bestSample) {
      bestSample = draw;
      bestIdx = i;
    }
  }
  return activeArms[bestIdx];
}

/**
 * Selects a single arm online for a subject under Thompson Sampling or UCB.
 *
 * During burn-in (`ExposedCount < MinSampleSizePerVariant`), prioritizes
 * under-sampled arms evenly so every arm crosses the burn-in floor deterministically.
 * After burn-in, evaluates the arms' snapshot exposure/conversion counts directly
 * (persisted `TrafficWeight` on bandit tests is advisory) and mixes a uniform
 * exploration floor of `MinWeightFloor` per active arm (probability
 * `effectiveFloor * armCount`) with the strategy pick: `'Thompson Sampling'` draws
 * Beta posterior samples per subject, whereas `'Upper Confidence Bound'` serves
 * greedily (deterministic UCB1 argmax) between snapshot refreshes.
 */
export function SelectBanditArm(
  arms: readonly BanditArmState[],
  options: BanditAllocationOptions,
): BanditArmState {
  const activeArms = arms.filter((a) => !a.IsHoldout);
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
  const minFloor = options.MinWeightFloor ?? DEFAULT_BANDIT_MIN_WEIGHT_FLOOR;
  const floorPick = selectFloorExplorationArm(activeArms, minFloor, rand);
  if (floorPick) {
    return floorPick;
  }

  if (options.Strategy === 'Upper Confidence Bound') {
    return selectUcbArm(activeArms, options.Direction, options.UcbExplorationFactor ?? DEFAULT_UCB_EXPLORATION_C);
  }

  return selectThompsonArm(activeArms, options.Direction, rand);
}
