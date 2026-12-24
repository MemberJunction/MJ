import { describe, it, expect } from 'vitest';
import {
  ComputeGoalStatisticsDetailed,
  ComputeSampleRatioMismatch,
  ComputeTwoProportionZTestPValue,
  ResolveEffectiveDenominator,
} from '../StatisticsEngine';

const VARIANT_A = '11111111-1111-4111-8111-111111111111';
const VARIANT_B = '22222222-2222-4222-8222-222222222222';
const VARIANT_C = '33333333-3333-4333-8333-333333333333';

describe('ResolveEffectiveDenominator', () => {
  it('uses EvaluatedDenominator when provided as a non-negative number', () => {
    expect(
      ResolveEffectiveDenominator({
        IsHoldout: false,
        AssignedCount: 500,
        ExposedCount: 480,
        EvaluatedDenominator: 120,
      }),
    ).toBe(120);
  });

  it('preserves ExposedCount for active arms and AssignedCount for holdouts when null/undefined', () => {
    expect(
      ResolveEffectiveDenominator({
        IsHoldout: false,
        AssignedCount: 500,
        ExposedCount: 480,
        EvaluatedDenominator: null,
      }),
    ).toBe(480);

    expect(
      ResolveEffectiveDenominator({
        IsHoldout: true,
        AssignedCount: 500,
        ExposedCount: 0,
        EvaluatedDenominator: undefined,
      }),
    ).toBe(500);
  });
});

describe('ComputeGoalStatisticsDetailed with EvaluatedDenominator', () => {
  it('computes conversion rate, z-test p-value, and Bayesian posterior from EvaluatedDenominator', () => {
    const detailed = ComputeGoalStatisticsDetailed(
      [
        {
          VariantID: VARIANT_A,
          VariantKey: 'control',
          IsControl: true,
          IsHoldout: false,
          AssignedCount: 1000,
          ExposedCount: 1000,
          EvaluatedDenominator: 100,
          ConversionsCount: 70,
          ValueSum: 70,
        },
        {
          VariantID: VARIANT_B,
          VariantKey: 'challenger',
          IsControl: false,
          IsHoldout: false,
          AssignedCount: 1000,
          ExposedCount: 1000,
          EvaluatedDenominator: 100,
          ConversionsCount: 90,
          ValueSum: 90,
        },
      ],
      {
        Direction: 'Maximize',
        Seed: 42,
        MonteCarloSamples: 5000,
      },
    );

    const control = detailed.Variants[0];
    const challenger = detailed.Variants[1];
    expect(control.EvaluatedDenominator).toBe(100);
    expect(control.ConversionRate).toBe(0.7);
    expect(challenger.EvaluatedDenominator).toBe(100);
    expect(challenger.ConversionRate).toBe(0.9);
    expect(challenger.FrequentistPValue).toBe(ComputeTwoProportionZTestPValue(90, 100, 70, 100));
    expect(challenger.BayesianProbBeatBest).not.toBeNull();
    expect((challenger.BayesianProbBeatBest ?? 0) > 0.99).toBe(true);
    expect(control.FrequentistPValue).toBeNull();
  });

  it('omits EvaluatedDenominator on output when input does not supply it', () => {
    const detailed = ComputeGoalStatisticsDetailed(
      [
        {
          VariantID: VARIANT_A,
          VariantKey: 'control',
          IsControl: true,
          IsHoldout: false,
          AssignedCount: 200,
          ExposedCount: 200,
          ConversionsCount: 50,
          ValueSum: 50,
        },
      ],
      { Direction: 'Maximize', Seed: 7, MonteCarloSamples: 500 },
    );

    expect('EvaluatedDenominator' in detailed.Variants[0]).toBe(false);
    expect(detailed.Variants[0].ConversionRate).toBe(0.25);
  });
});

describe('ComputeSampleRatioMismatch', () => {
  it('returns no alert when counts closely match expected traffic weights', () => {
    const result = ComputeSampleRatioMismatch([902, 98], [90, 10]);
    expect(result.DegreesOfFreedom).toBe(1);
    expect(result.AlertTriggered).toBe(false);
    expect(result.PValue).not.toBeNull();
    expect((result.PValue ?? 0) > 0.5).toBe(true);
  });

  it('triggers an alert on severe 2-variant imbalance (df=1)', () => {
    const result = ComputeSampleRatioMismatch([820, 180], [90, 10]);
    expect(result.DegreesOfFreedom).toBe(1);
    expect(result.ChiSquare).toBeGreaterThan(70);
    expect(result.AlertTriggered).toBe(true);
    expect((result.PValue ?? 1) < 0.0001).toBe(true);
  });

  it('handles 3+ variants (df >= 2) using regularized upper incomplete gamma', () => {
    const balanced = ComputeSampleRatioMismatch([330, 340, 330], [1, 1, 1]);
    expect(balanced.DegreesOfFreedom).toBe(2);
    expect(balanced.AlertTriggered).toBe(false);
    expect((balanced.PValue ?? 0) > 0.8).toBe(true);

    const skewed = ComputeSampleRatioMismatch([500, 250, 250], [1, 1, 1]);
    expect(skewed.DegreesOfFreedom).toBe(2);
    expect(skewed.AlertTriggered).toBe(true);
  });

  it('returns null PValue when total observed count is zero', () => {
    const result = ComputeSampleRatioMismatch([0, 0], [90, 10]);
    expect(result.PValue).toBeNull();
    expect(result.AlertTriggered).toBe(false);
  });
});
