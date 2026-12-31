/**
 * Traffic-weight arithmetic shared by bandit allocation, manual drop/restore, and auto-elimination.
 *
 * Every weight written to `SplitTestVariant.TrafficWeight` (SQL `decimal(7, 4)`) goes through
 * {@link DistributeWeightBudget}, which allocates whole `0.0001` units with the largest-remainder
 * method: no weight is ever negative and the rounded weights always sum exactly to the rounded budget.
 *
 * The browser analytics layer (`@memberjunction/ng-pages` `split-test-analytics.ts`) mirrors this
 * policy line-for-line so the Web Studio Drop/Restore preview matches what the server persists.
 */

/** 4 decimal places matching the SQL `decimal(7, 4)` `TrafficWeight` column. */
export const WEIGHT_DECIMAL_SCALE = 10_000;

/** Percentage scale used when the active arms' weights sum to 0 (uniform hash allocation). */
export const DEFAULT_WEIGHT_BUDGET = 100;

/** One arm's identity and current weight, as consumed by the drop/restore planners. */
export interface WeightedArm {
  /** Variant primary key. */
  ID: string;
  /** Current `TrafficWeight`. */
  TrafficWeight: number;
}

/** Rounds a weight to `decimal(7, 4)` precision. */
export function RoundTrafficWeight(value: number): number {
  return Math.round(value * WEIGHT_DECIMAL_SCALE) / WEIGHT_DECIMAL_SCALE;
}

function toWeightUnits(value: number): number {
  return Math.max(0, Math.round(value * WEIGHT_DECIMAL_SCALE));
}

function sanitizeShare(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Splits `budget` across `shares` proportionally (equally when every share is 0), in whole
 * `0.0001` units using the largest-remainder method. The result is never negative and always sums
 * exactly to `RoundTrafficWeight(budget)` (or 0 for a non-positive budget).
 */
export function DistributeWeightBudget(shares: readonly number[], budget: number): number[] {
  const count = shares.length;
  if (count === 0) {
    return [];
  }
  const totalUnits = toWeightUnits(budget);
  const clean = shares.map(sanitizeShare);
  const shareSum = clean.reduce((sum, s) => sum + s, 0);
  const normalized = shareSum > 0 ? clean.map((s) => s / shareSum) : clean.map(() => 1 / count);
  const exact = normalized.map((s) => s * totalUnits);
  const units = exact.map((e) => Math.floor(e));
  let remainder = totalUnits - units.reduce((sum, u) => sum + u, 0);
  const order = exact
    .map((e, idx) => ({ idx, frac: e - units[idx], share: normalized[idx] }))
    .sort((a, b) => b.frac - a.frac || b.share - a.share || a.idx - b.idx);
  for (let i = 0; remainder > 0 && count > 0; i = (i + 1) % count) {
    units[order[i].idx] += 1;
    remainder -= 1;
  }
  return units.map((u) => u / WEIGHT_DECIMAL_SCALE);
}

/** Result of {@link PlanDropWeights}. */
export interface DropWeightPlan {
  /** New weight per surviving arm, in input order. */
  SurvivorWeights: number[];
  /** Weight to record as `PreviousTrafficWeight` per dropped arm, in input order. */
  PreviousWeights: number[];
}

/**
 * Plans the weights for removing `dropped` arms from the active set.
 *
 * When the active arms (`survivors` + `dropped`) carry a positive total, each dropped arm records
 * its own weight and the survivors share the whole total proportionally. When every active weight
 * is 0 (uniform hash allocation), each dropped arm records its *effective* uniform share
 * (`100 / activeCount`) and the survivors share `100` evenly — so a later restore never starves it.
 */
export function PlanDropWeights(survivors: readonly WeightedArm[], dropped: readonly WeightedArm[]): DropWeightPlan {
  const activeTotal = [...survivors, ...dropped].reduce((sum, a) => sum + Math.max(0, a.TrafficWeight), 0);
  if (activeTotal > 0) {
    return {
      SurvivorWeights: DistributeWeightBudget(survivors.map((s) => s.TrafficWeight), activeTotal),
      PreviousWeights: dropped.map((d) => RoundTrafficWeight(Math.max(0, d.TrafficWeight))),
    };
  }
  const activeCount = survivors.length + dropped.length;
  return {
    SurvivorWeights: DistributeWeightBudget(survivors.map(() => 1), DEFAULT_WEIGHT_BUDGET),
    PreviousWeights: dropped.map(() => RoundTrafficWeight(DEFAULT_WEIGHT_BUDGET / Math.max(1, activeCount))),
  };
}

/** Result of {@link PlanRestoreWeights}. */
export interface RestoreWeightPlan {
  /** Weight for the restored arm. */
  RestoredWeight: number;
  /** New weight per surviving arm, in input order. */
  SurvivorWeights: number[];
}

/**
 * Plans the weights for returning one arm to the active set, preserving the active budget:
 *
 * - Survivors sum to 0 → `100` is split equally across the restored arm and every survivor.
 * - `0 < previousWeight < activeTotal` → the restored arm gets exactly `previousWeight` and the
 *   survivors share the rest proportionally (an exact round-trip of a normal drop).
 * - `previousWeight >= activeTotal` → `[previousWeight, ...survivors]` is scaled to `activeTotal`, so
 *   no survivor is starved to 0.
 * - No usable `previousWeight` → the restored arm targets `activeTotal / (survivors + 1)`.
 */
export function PlanRestoreWeights(survivors: readonly WeightedArm[], previousWeight: number | null): RestoreWeightPlan {
  const survivorWeights = survivors.map((s) => Math.max(0, s.TrafficWeight));
  const activeTotal = survivorWeights.reduce((sum, w) => sum + w, 0);
  if (activeTotal <= 0) {
    const all = DistributeWeightBudget([1, ...survivors.map(() => 1)], DEFAULT_WEIGHT_BUDGET);
    return { RestoredWeight: all[0], SurvivorWeights: all.slice(1) };
  }
  const budgetUnits = toWeightUnits(activeTotal);
  const hasPrevious = previousWeight != null && Number.isFinite(previousWeight) && previousWeight > 0;
  if (hasPrevious && previousWeight >= activeTotal) {
    const all = DistributeWeightBudget([previousWeight, ...survivorWeights], activeTotal);
    return { RestoredWeight: all[0], SurvivorWeights: all.slice(1) };
  }
  const targetUnits = hasPrevious
    ? Math.min(budgetUnits, toWeightUnits(previousWeight))
    : Math.round(budgetUnits / (survivors.length + 1));
  const restoredWeight = targetUnits / WEIGHT_DECIMAL_SCALE;
  return {
    RestoredWeight: restoredWeight,
    SurvivorWeights: DistributeWeightBudget(survivorWeights, (budgetUnits - targetUnits) / WEIGHT_DECIMAL_SCALE),
  };
}
