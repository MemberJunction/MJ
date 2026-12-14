import type { MJSplitTestVariantEntity } from '@memberjunction/core-entities';

import { RoundToSixDecimals } from './StatisticsEngine';
import type { PredictiveVariantScoreOutput } from './types';

/** Default pseudo-observation strength used to convert a Predictive Studio score into Beta priors. */
export const DEFAULT_PREDICTIVE_PRIOR_STRENGTH = 10; // Equivalent to 10 pseudo-observations so live traffic overrides priors quickly

const PRIOR_DECIMAL_SCALE = 10_000; // 4 decimal places matching SQL decimal(12, 4) AlphaPrior/BetaPrior columns

function roundPrior(value: number): number {
  return Math.round(value * PRIOR_DECIMAL_SCALE) / PRIOR_DECIMAL_SCALE;
}

/**
 * Converts a Predictive Studio `PredictedScore` in `[0, 1]` into weakly-informative
 * Beta distribution priors `(AlphaPrior, BetaPrior)`.
 */
export function DeriveBetaPriorsFromPredictedScore(
  predictedScore: number,
  priorStrength: number = DEFAULT_PREDICTIVE_PRIOR_STRENGTH,
): { AlphaPrior: number; BetaPrior: number } {
  const clampedScore = Math.max(0, Math.min(1, predictedScore));
  const safeStrength = Math.max(0, priorStrength);
  return {
    AlphaPrior: roundPrior(1 + clampedScore * safeStrength),
    BetaPrior: roundPrior(1 + (1 - clampedScore) * safeStrength),
  };
}

/**
 * Applies a Predictive Studio score output onto an `MJSplitTestVariantEntity`,
 * persisting `PredictedScore` and populating `AlphaPrior` / `BetaPrior` when not
 * explicitly overridden by the caller.
 */
export function ApplyPredictiveScoreToVariant(
  variant: MJSplitTestVariantEntity,
  scoreOutput: PredictiveVariantScoreOutput,
): void {
  const clamped = RoundToSixDecimals(Math.max(0, Math.min(1, scoreOutput.PredictedScore)));
  variant.PredictedScore = clamped;
  if (variant.AlphaPrior == null && variant.BetaPrior == null) {
    const priors = DeriveBetaPriorsFromPredictedScore(
      clamped,
      scoreOutput.PriorStrength ?? DEFAULT_PREDICTIVE_PRIOR_STRENGTH,
    );
    variant.AlphaPrior = priors.AlphaPrior;
    variant.BetaPrior = priors.BetaPrior;
  }
}
