import { describe, expect, it } from 'vitest';

import {
  ComputeBanditWeights,
  ComputeGoalStatistics,
  ComputeTwoProportionZTestPValue,
  EvaluateGuardrailBreaches,
  FormatGuardrailKillReason,
  SelectBanditArm,
  SplitTestEngine,
} from '../index';
import {
  CreateInMemorySplitTestProvider,
  CreateTestContextUser,
} from './testProviderHelper';

describe('StatisticsEngine (Bayesian & Frequentist)', () => {
  it('computes deterministic Bayesian P(beat best), credible intervals, and frequentist z-test p-values', () => {
    const variants = [
      {
        VariantID: 'var-ctrl',
        VariantKey: 'control',
        IsControl: true,
        IsHoldout: false,
        AssignedCount: 500,
        ExposedCount: 500,
        ConversionsCount: 50, // 10%
        ValueSum: 5000,
      },
      {
        VariantID: 'var-win',
        VariantKey: 'winner',
        IsControl: false,
        IsHoldout: false,
        AssignedCount: 500,
        ExposedCount: 500,
        ConversionsCount: 100, // 20%
        ValueSum: 10000,
      },
      {
        VariantID: 'var-holdout',
        VariantKey: 'holdout',
        IsControl: false,
        IsHoldout: true,
        AssignedCount: 50,
        ExposedCount: 0,
        ConversionsCount: 0,
        ValueSum: 0,
      },
    ];

    const runA = ComputeGoalStatistics(variants, { Direction: 'Maximize', Seed: 42 });
    const runB = ComputeGoalStatistics(variants, { Direction: 'Maximize', Seed: 42 });
    expect(runA).toEqual(runB);

    const ctrl = runA.find((s) => s.VariantKey === 'control')!;
    const win = runA.find((s) => s.VariantKey === 'winner')!;
    const holdout = runA.find((s) => s.VariantKey === 'holdout')!;

    expect(ctrl.ConversionRate).toBe(0.1);
    expect(win.ConversionRate).toBe(0.2);
    expect(win.BayesianProbBeatBest).toBeGreaterThan(0.99);
    expect(ctrl.BayesianProbBeatBest).toBeLessThan(0.01);
    expect(ctrl.FrequentistPValue).toBeNull();
    expect(win.FrequentistPValue).not.toBeNull();
    expect(win.FrequentistPValue!).toBeLessThan(0.001);
    expect(win.CredibleIntervalLow!).toBeLessThan(0.2);
    expect(win.CredibleIntervalHigh!).toBeGreaterThan(0.2);
    expect(holdout.BayesianProbBeatBest).toBeNull();
    expect(holdout.FrequentistPValue).toBeNull();
  });

  it('inverts Bayesian optimality for Minimize goals (e.g., bounce rate)', () => {
    const stats = ComputeGoalStatistics(
      [
        {
          VariantID: 'v1',
          VariantKey: 'high-bounce',
          IsControl: true,
          IsHoldout: false,
          AssignedCount: 200,
          ExposedCount: 200,
          ConversionsCount: 60, // 30% bounce
          ValueSum: 0,
        },
        {
          VariantID: 'v2',
          VariantKey: 'low-bounce',
          IsControl: false,
          IsHoldout: false,
          AssignedCount: 200,
          ExposedCount: 200,
          ConversionsCount: 10, // 5% bounce
          ValueSum: 0,
        },
      ],
      { Direction: 'Minimize', Seed: 7 },
    );

    const lowBounce = stats.find((s) => s.VariantKey === 'low-bounce')!;
    expect(lowBounce.BayesianProbBeatBest).toBeGreaterThan(0.99);
  });

  it('ComputeTwoProportionZTestPValue handles zero exposures and identical proportions cleanly', () => {
    expect(ComputeTwoProportionZTestPValue(10, 0, 10, 100)).toBeNull();
    expect(ComputeTwoProportionZTestPValue(10, 100, 10, 100)).toBe(1);
    expect(ComputeTwoProportionZTestPValue(0, 100, 0, 100)).toBe(1);
  });

  it('EvaluateGuardrailBreaches detects both Minimize upper breaches and Maximize lower breaches', () => {
    const breaches = EvaluateGuardrailBreaches([
      {
        GoalID: 'g-bounce',
        GoalName: 'Bounce Rate',
        Direction: 'Minimize',
        GuardrailKillThreshold: 0.1,
        Variants: [
          { VariantID: 'v1', VariantKey: 'control', IsHoldout: false, ExposedCount: 100, ConversionRate: 0.04 },
          { VariantID: 'v2', VariantKey: 'bad-arm', IsHoldout: false, ExposedCount: 100, ConversionRate: 0.25 },
        ],
      },
    ]);

    expect(breaches).toHaveLength(1);
    expect(breaches[0].VariantKey).toBe('bad-arm');
    expect(FormatGuardrailKillReason(breaches)).toContain("Guardrail 'Bounce Rate' breached on variant 'bad-arm'");
  });
});

describe('BanditAllocator (Thompson Sampling & UCB with Burn-In Floors)', () => {
  it('holds traffic weights unchanged during MinSampleSizePerVariant burn-in floor', () => {
    const arms = [
      {
        VariantID: 'v1',
        VariantKey: 'control',
        IsHoldout: false,
        TrafficWeight: 50,
        ExposedCount: 100,
        ConversionsCount: 5,
        BayesianProbBeatBest: 0.02,
      },
      {
        VariantID: 'v2',
        VariantKey: 'treatment',
        IsHoldout: false,
        TrafficWeight: 50,
        ExposedCount: 49, // Below burn-in floor of 50
        ConversionsCount: 25,
        BayesianProbBeatBest: 0.98,
      },
    ];

    const ts = ComputeBanditWeights(arms, {
      Strategy: 'Thompson Sampling',
      Direction: 'Maximize',
      MinSampleSizePerVariant: 50,
    });
    expect(ts.InBurnIn).toBe(true);
    expect(ts.WeightsShifted).toBe(false);
    expect(ts.Weights.map((w) => w.NewWeight)).toEqual([50, 50]);

    const ucb = ComputeBanditWeights(arms, {
      Strategy: 'Upper Confidence Bound',
      Direction: 'Maximize',
      MinSampleSizePerVariant: 50,
    });
    expect(ucb.InBurnIn).toBe(true);
    expect(ucb.WeightsShifted).toBe(false);

    // Online SelectBanditArm picks the under-sampled arm during burn-in
    const selected = SelectBanditArm(arms, {
      Strategy: 'Thompson Sampling',
      Direction: 'Maximize',
      MinSampleSizePerVariant: 50,
    });
    expect(selected.VariantKey).toBe('treatment');
  });

  it('shifts weights post burn-in for Thompson Sampling and UCB while respecting BanditMinWeightFloor', () => {
    const arms = [
      {
        VariantID: 'v1',
        VariantKey: 'control',
        IsHoldout: false,
        TrafficWeight: 50,
        ExposedCount: 200,
        ConversionsCount: 10, // 5%
        BayesianProbBeatBest: 0.001,
      },
      {
        VariantID: 'v2',
        VariantKey: 'winner',
        IsHoldout: false,
        TrafficWeight: 50,
        ExposedCount: 200,
        ConversionsCount: 60, // 30%
        BayesianProbBeatBest: 0.999,
      },
    ];

    const ts = ComputeBanditWeights(arms, {
      Strategy: 'Thompson Sampling',
      Direction: 'Maximize',
      MinSampleSizePerVariant: 100,
      MinWeightFloor: 0.1,
    });
    expect(ts.InBurnIn).toBe(false);
    expect(ts.WeightsShifted).toBe(true);
    const tsControl = ts.Weights.find((w) => w.VariantKey === 'control')!;
    const tsWinner = ts.Weights.find((w) => w.VariantKey === 'winner')!;
    expect(tsControl.NewWeight).toBeGreaterThanOrEqual(10); // 10% of 100 weight budget
    expect(tsWinner.NewWeight).toBeGreaterThan(80);
    expect(tsControl.NewWeight + tsWinner.NewWeight).toBeCloseTo(100, 3);

    const ucb = ComputeBanditWeights(arms, {
      Strategy: 'Upper Confidence Bound',
      Direction: 'Maximize',
      MinSampleSizePerVariant: 100,
      MinWeightFloor: 0.05,
    });
    expect(ucb.InBurnIn).toBe(false);
    expect(ucb.WeightsShifted).toBe(true);
    const ucbWinner = ucb.Weights.find((w) => w.VariantKey === 'winner')!;
    const ucbControl = ucb.Weights.find((w) => w.VariantKey === 'control')!;
    expect(ucbWinner.NewWeight).toBeGreaterThan(ucbControl.NewWeight);
    expect(ucbControl.NewWeight).toBeGreaterThanOrEqual(5);
  });
});

describe('SplitTestEngine.ComputeSnapshots & GetResults (IsMachineEvent exclusion, Bandits & KillReason)', () => {
  it('strictly excludes IsMachineEvent = 1 events (even when provider ignores SQL filter) and triggers guardrail kill-switch', async () => {
    const provider = CreateInMemorySplitTestProvider({ IgnoreMachineEventSqlFilter: true });
    const contextUser = CreateTestContextUser();
    const baseTime = new Date('2026-12-14T12:00:00.000Z');
    const eventTime = new Date('2026-12-14T12:15:00.000Z');

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Bandit Guardrail Test',
        Slug: 'bandit-guardrail-test',
        TargetKind: 'Page',
        PartitionStrategy: 'Thompson Sampling',
        MinSampleSizePerVariant: 10,
        ConfidenceThreshold: 0.95,
        Configuration: {
          BanditMinWeightFloor: 0.1,
          AutoKillOnGuardrailBreach: true,
        },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'aggressive', Name: 'Aggressive', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Checkout Complete',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Checkout Complete', ValuePropertyPath: 'Revenue' },
          },
          {
            Name: 'Bounce Guardrail',
            GoalRole: 'Guardrail',
            GoalKind: 'Engagement Event',
            Direction: 'Minimize',
            GuardrailKillThreshold: 0.2,
            Configuration: { EventType: 'Custom' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: baseTime },
    );

    const controlId = created.VariantIDsByKey['control'];
    const aggressiveId = created.VariantIDsByKey['aggressive'];

    // Seed 12 human exposed assignments per variant
    for (let i = 1; i <= 12; i++) {
      const ctrlVisitor = `aaaa0000-0000-0000-0000-${String(i).padStart(12, '0')}`;
      const aggVisitor = `bbbb0000-0000-0000-0000-${String(i).padStart(12, '0')}`;

      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: controlId,
        SubjectKind: 'Visitor',
        VisitorID: ctrlVisitor,
        SubjectKey: `v:${ctrlVisitor}`,
        AssignmentSource: 'Bandit',
        AssignedAt: baseTime,
        FirstExposedAt: baseTime,
        LastExposedAt: baseTime,
        ExposureCount: 1,
      });

      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: aggressiveId,
        SubjectKind: 'Visitor',
        VisitorID: aggVisitor,
        SubjectKey: `v:${aggVisitor}`,
        AssignmentSource: 'Bandit',
        AssignedAt: baseTime,
        FirstExposedAt: baseTime,
        LastExposedAt: baseTime,
        ExposureCount: 1,
      });

      // 2 human conversions on control, 6 human conversions on aggressive
      if (i <= 2) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: controlId,
          VisitorID: ctrlVisitor,
          EventType: 'Checkout Complete',
          Channel: 'Web',
          IsMachineEvent: false,
          Properties: JSON.stringify({ Revenue: 100 }),
          OccurredAt: eventTime,
        });
      }
      if (i <= 6) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: aggressiveId,
          VisitorID: aggVisitor,
          EventType: 'Checkout Complete',
          Channel: 'Web',
          IsMachineEvent: false,
          Properties: JSON.stringify({ Revenue: 150 }),
          OccurredAt: eventTime,
        });
      }

      // Inject 10 BOT/MACHINE conversions on control (IsMachineEvent = true) -> MUST be strictly excluded!
      if (i > 2) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: controlId,
          VisitorID: ctrlVisitor,
          EventType: 'Checkout Complete',
          Channel: 'Web',
          IsMachineEvent: true,
          Properties: JSON.stringify({ Revenue: 9999 }),
          OccurredAt: eventTime,
        });
      }

      // 4 human guardrail bounce events on aggressive (4/12 = 0.3333 > 0.20 threshold -> KILL!)
      if (i <= 4) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: aggressiveId,
          VisitorID: aggVisitor,
          EventType: 'Custom',
          Channel: 'Web',
          IsMachineEvent: false,
          OccurredAt: eventTime,
        });
      }
    }

    const snapResult = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: eventTime, Seed: 123 },
    );

    expect(snapResult.ExcludedMachineEventCount).toBe(10);

    // Control MUST show only 2 human conversions (not 12!) and ValueSum = 200 (not 100,190!)
    const ctrlPrimary = snapResult.Snapshots.find(
      (s) => s.VariantKey === 'control' && s.GoalName === 'Checkout Complete',
    )!;
    const aggPrimary = snapResult.Snapshots.find(
      (s) => s.VariantKey === 'aggressive' && s.GoalName === 'Checkout Complete',
    )!;
    expect(ctrlPrimary.ConversionsCount).toBe(2);
    expect(ctrlPrimary.ValueSum).toBe(200);
    expect(aggPrimary.ConversionsCount).toBe(6);
    expect(aggPrimary.ValueSum).toBe(900);

    // Guardrail breach MUST kill the split test and persist Status = 'Killed' and KillReason
    expect(snapResult.Killed).toBe(true);
    expect(snapResult.Status).toBe('Killed');
    expect(snapResult.KillReason).toContain("Guardrail 'Bounce Guardrail' breached on variant 'aggressive'");
    expect(snapResult.BreachedGuardrails).toHaveLength(1);

    // GetResults reflects persisted Killed status, KillReason, and latest snapshots
    const results = await SplitTestEngine.Instance.GetResults(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider },
    );
    expect(results.Status).toBe('Killed');
    expect(results.KillReason).toBe(snapResult.KillReason);
    expect(results.HasReachedMinSampleSize).toBe(true);
    expect(results.Goals).toHaveLength(2);
  });

  it('respects Thompson Sampling burn-in in ComputeSnapshots and shifts weights once burn-in clears', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const now = new Date('2026-12-14T14:00:00.000Z');

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Thompson Burn-In Lifecycle',
        Slug: 'thompson-burn-in-lifecycle',
        TargetKind: 'Page',
        PartitionStrategy: 'Thompson Sampling',
        MinSampleSizePerVariant: 5,
        Configuration: { BanditMinWeightFloor: 0.1 },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'fast', Name: 'Fast', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Signup',
            GoalRole: 'Primary',
            GoalKind: 'Manual',
            Direction: 'Maximize',
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: now },
    );

    const ctrlId = created.VariantIDsByKey['control'];
    const fastId = created.VariantIDsByKey['fast'];

    // Seed only 3 exposed subjects per variant (< MinSampleSizePerVariant = 5)
    for (let i = 1; i <= 3; i++) {
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: ctrlId,
        SubjectKind: 'Visitor',
        SubjectKey: `v:c-${i}`,
        AssignmentSource: 'Bandit',
        AssignedAt: now,
        FirstExposedAt: now,
        ExposureCount: 1,
      });
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: fastId,
        SubjectKind: 'Visitor',
        SubjectKey: `v:f-${i}`,
        AssignmentSource: 'Bandit',
        AssignedAt: now,
        FirstExposedAt: now,
        ExposureCount: 1,
      });
    }

    const burnInSnap = await SplitTestEngine.Instance.ComputeSnapshots(
      {
        SplitTestID: created.SplitTestID,
        ManualGoalMetrics: {
          'control:Signup': { ConversionsCount: 0 },
          'fast:Signup': { ConversionsCount: 3 },
        },
      },
      { ContextUser: contextUser, Provider: provider, Now: now, Seed: 11 },
    );
    expect(burnInSnap.InBurnIn).toBe(true);
    expect(burnInSnap.BanditWeightsUpdated).toBe(false);

    // Add 7 more exposed subjects per variant -> 10 >= 5 burn-in cleared
    for (let i = 4; i <= 10; i++) {
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: ctrlId,
        SubjectKind: 'Visitor',
        SubjectKey: `v:c-${i}`,
        AssignmentSource: 'Bandit',
        AssignedAt: now,
        FirstExposedAt: now,
        ExposureCount: 1,
      });
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: fastId,
        SubjectKind: 'Visitor',
        SubjectKey: `v:f-${i}`,
        AssignmentSource: 'Bandit',
        AssignedAt: now,
        FirstExposedAt: now,
        ExposureCount: 1,
      });
    }

    const postBurnIn = await SplitTestEngine.Instance.ComputeSnapshots(
      {
        SplitTestID: created.SplitTestID,
        ManualGoalMetrics: {
          'control:Signup': { ConversionsCount: 1 },
          'fast:Signup': { ConversionsCount: 9 },
        },
      },
      { ContextUser: contextUser, Provider: provider, Now: now, Seed: 11 },
    );
    expect(postBurnIn.InBurnIn).toBe(false);
    expect(postBurnIn.BanditWeightsUpdated).toBe(true);

    const fastWeight = postBurnIn.UpdatedWeights.find((w) => w.VariantKey === 'fast')!;
    const ctrlWeight = postBurnIn.UpdatedWeights.find((w) => w.VariantKey === 'control')!;
    expect(fastWeight.NewWeight).toBeGreaterThan(ctrlWeight.NewWeight);
    expect(ctrlWeight.NewWeight).toBeGreaterThanOrEqual(10); // 10% floor of 100 budget
  });

  it('enforces AttributionWindowHours and supports AutoPromoteWinner post burn-in + RecomputeIfMissing', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const exposedAt = new Date('2026-12-10T10:00:00.000Z');
    const beforeExposure = new Date('2026-12-10T09:00:00.000Z');
    const withinWindow = new Date('2026-12-10T18:00:00.000Z');
    const outsideWindow = new Date('2026-12-12T12:00:00.000Z'); // > 24h attribution window

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Attribution Window & Auto-Promote Test',
        Slug: 'attribution-window-auto-promote',
        TargetKind: 'Page',
        AttributionWindowHours: 24,
        MinSampleSizePerVariant: 20,
        ConfidenceThreshold: 0.95,
        Configuration: { AutoPromoteWinner: true },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'champion', Name: 'Champion', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Form Submit',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Form Submit' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: exposedAt },
    );

    const ctrlId = created.VariantIDsByKey['control'];
    const champId = created.VariantIDsByKey['champion'];

    for (let i = 1; i <= 25; i++) {
      const cVis = `cccc0000-0000-0000-0000-${String(i).padStart(12, '0')}`;
      const wVis = `dddd0000-0000-0000-0000-${String(i).padStart(12, '0')}`;
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: ctrlId,
        SubjectKind: 'Visitor',
        VisitorID: cVis,
        SubjectKey: `v:${cVis}`,
        AssignmentSource: 'Hash',
        AssignedAt: exposedAt,
        FirstExposedAt: exposedAt,
        ExposureCount: 1,
      });
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: champId,
        SubjectKind: 'Visitor',
        VisitorID: wVis,
        SubjectKey: `v:${wVis}`,
        AssignmentSource: 'Hash',
        AssignedAt: exposedAt,
        FirstExposedAt: exposedAt,
        ExposureCount: 1,
      });

      // Control gets 2 in-window conversions + 1 pre-exposure event + 1 post-window event (both excluded!)
      if (i <= 2) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: ctrlId,
          VisitorID: cVis,
          EventType: 'Form Submit',
          Channel: 'Web',
          IsMachineEvent: false,
          OccurredAt: withinWindow,
        });
      }
      if (i === 3) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: ctrlId,
          VisitorID: cVis,
          EventType: 'Form Submit',
          Channel: 'Web',
          IsMachineEvent: false,
          OccurredAt: beforeExposure,
        });
      }
      if (i === 4) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: ctrlId,
          VisitorID: cVis,
          EventType: 'Form Submit',
          Channel: 'Web',
          IsMachineEvent: false,
          OccurredAt: outsideWindow,
        });
      }

      // Champion gets 18 in-window conversions (72% vs 8%)
      if (i <= 18) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: champId,
          VisitorID: wVis,
          EventType: 'Form Submit',
          Channel: 'Web',
          IsMachineEvent: false,
          OccurredAt: withinWindow,
        });
      }
    }

    // RecomputeIfMissing triggers ComputeSnapshots automatically when none exist yet
    const results = await SplitTestEngine.Instance.GetResults(
      { SplitTestID: created.SplitTestID, RecomputeIfMissing: true },
      { ContextUser: contextUser, Provider: provider, Now: withinWindow, Seed: 5 },
    );

    const ctrlSummary = results.Goals[0].Variants.find((v) => v.VariantKey === 'control')!;
    const champSummary = results.Goals[0].Variants.find((v) => v.VariantKey === 'champion')!;
    expect(ctrlSummary.ConversionsCount).toBe(2); // Excludes pre-exposure and >24h events
    expect(champSummary.ConversionsCount).toBe(18);
    expect(results.Status).toBe('Promoted');
    expect(results.WinnerVariantID).toBe(champId);
    expect(results.RecommendedWinnerVariantID).toBe(champId);
  });
});
