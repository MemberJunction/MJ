import { describe, it, expect, vi, afterEach } from 'vitest';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  CANARY_PREFS_SETTING_KEY,
  ComputeCanaryPairSummary,
  ComputeCanarySRM,
  ComputeCanaryZTestPValue,
  ResolveCanaryDenominator,
} from '../lib/models/canary-stats';
import { CanaryPreferencesService } from '../lib/services/canary-preferences.service';

describe('canary-stats (browser-safe EvaluatedDenominator parity)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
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

  it('does not latch loaded=true before UserInfoEngine is configured and preserves sibling keys under mj.testing.workbench.filters.v1 (PR-12)', () => {
    expect(CANARY_PREFS_SETTING_KEY).toBe('mj.testing.workbench.filters.v1');
    const engine = UserInfoEngine.Instance;
    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(false);
    const getSpy = vi.spyOn(engine, 'GetSetting').mockReturnValue(undefined);
    const setSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation(() => undefined);

    const svc = new CanaryPreferencesService();
    expect(svc.Load().DenominatorPolicy).toBe('Evaluated Only');
    expect(svc.IsLoaded).toBe(false);

    // Engine becomes ready with sibling keys already stored
    loadedSpy.mockReturnValue(true);
    getSpy.mockReturnValue(
      JSON.stringify({
        overviewCohort: 'Active',
        canary: { selectedCanaryId: 'abc', denominatorMode: 'Full Cohort' },
      }),
    );
    expect(svc.Load().DenominatorPolicy).toBe('Full Cohort');
    expect(svc.IsLoaded).toBe(true);

    svc.Update({ DenominatorPolicy: 'Evaluated Only' });
    expect(setSpy).toHaveBeenCalledWith(
      'mj.testing.workbench.filters.v1',
      expect.stringContaining('"overviewCohort":"Active"'),
    );
    expect(setSpy).toHaveBeenCalledWith(
      'mj.testing.workbench.filters.v1',
      expect.stringContaining('"selectedCanaryId":"abc"'),
    );
  });
});
