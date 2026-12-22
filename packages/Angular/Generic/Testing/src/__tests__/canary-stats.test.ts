import { describe, it, expect } from 'vitest';
import {
  ComputeCanaryPairSummary,
  ComputeCanarySRM,
  ComputeCanaryZTestPValue,
  ResolveCanaryDenominator,
} from '../lib/models/canary-stats';

describe('canary-stats (browser-safe EvaluatedDenominator parity)', () => {
  it('resolves EvaluatedDenominator only when policy is Evaluated Only and value is finite', () => {
    expect(
      ResolveCanaryDenominator({
        Policy: 'Evaluated Only',
        EvaluatedDenominator: 80,
        ExposedCount: 200,
        AssignedCount: 220,
      }),
    ).toBe(80);

    expect(
      ResolveCanaryDenominator({
        Policy: 'Full Cohort',
        EvaluatedDenominator: 80,
        ExposedCount: 200,
        AssignedCount: 220,
      }),
    ).toBe(200);

    expect(
      ResolveCanaryDenominator({
        Policy: 'Evaluated Only',
        EvaluatedDenominator: null,
        ExposedCount: 200,
        AssignedCount: 220,
      }),
    ).toBe(200);
  });

  it('computes two-proportion z-test p-value consistently', () => {
    expect(ComputeCanaryZTestPValue(90, 100, 70, 100)).toBeLessThan(0.001);
    expect(ComputeCanaryZTestPValue(50, 100, 50, 100)).toBe(1);
    expect(ComputeCanaryZTestPValue(0, 0, 10, 20)).toBeNull();
  });

  it('computes SRM alerts on skewed allocations and stays quiet on balanced ones', () => {
    const balanced = ComputeCanarySRM([901, 99], [90, 10]);
    expect(balanced.AlertTriggered).toBe(false);
    expect(balanced.PValue).not.toBeNull();

    const skewed = ComputeCanarySRM([820, 180], [90, 10]);
    expect(skewed.AlertTriggered).toBe(true);
    expect((skewed.PValue ?? 1) < 0.001).toBe(true);
  });

  it('computes Bayesian posterior P(B > A), expected loss, and credible interval', () => {
    const summary = ComputeCanaryPairSummary({
      ControlConversions: 60,
      ControlDenominator: 100,
      ChallengerConversions: 85,
      ChallengerDenominator: 100,
      Direction: 'Maximize',
      Seed: 42,
      Samples: 2000,
    });
    expect(summary.ControlRate).toBe(0.6);
    expect(summary.ChallengerRate).toBe(0.85);
    expect(summary.AbsoluteLift).toBe(0.25);
    expect((summary.ProbChallengerBeatsControl ?? 0) > 0.99).toBe(true);
    expect(summary.ChallengerCILow).toBeLessThan(summary.ChallengerCIHigh);
  });
});
