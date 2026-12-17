import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import { FormatCanonicalSubjectKey } from '@memberjunction/split-tests-client';

import {
  type BanditArmState,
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
  TEST_ENTITY_IDS,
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

  it('attributes Comms Activity goals per variant via Communication Logs while excluding IsMachineEvent = 1 and enforcing attribution window', async () => {
    const provider = CreateInMemorySplitTestProvider({ IgnoreMachineEventSqlFilter: true });
    const contextUser = CreateTestContextUser();
    const exposedAt = new Date('2026-12-14T10:00:00.000Z');
    const validClickAt = new Date('2026-12-14T11:00:00.000Z');
    const lateClickAt = new Date('2026-12-18T11:00:00.000Z'); // > 24h window

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Email Click Comms Activity Test',
        Slug: 'email-click-comms-activity-test',
        TargetKind: 'Email',
        AttributionWindowHours: 24,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'new-copy', Name: 'New Copy', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Human Click',
            GoalRole: 'Primary',
            GoalKind: 'Comms Activity',
            Direction: 'Maximize',
            Configuration: { CommsEventType: 'Clicked' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: exposedAt },
    );

    const ctrlId = created.VariantIDsByKey['control'];
    const copyId = created.VariantIDsByKey['new-copy'];
    const entityId = '10000000-0000-0000-0000-000000000012'; // Contacts

    // 2 exposed principals on control, 2 exposed principals on new-copy
    for (const [variantId, recId, logId] of [
      [ctrlId, 'contact-c1', 'log-c1'],
      [ctrlId, 'contact-c2', 'log-c2'],
      [copyId, 'contact-n1', 'log-n1'],
      [copyId, 'contact-n2', 'log-n2'],
    ] as const) {
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: variantId,
        SubjectKind: 'Principal',
        EntityID: entityId,
        RecordID: recId,
        SubjectKey: FormatCanonicalSubjectKey({
          SubjectKind: 'Principal',
          EntityID: entityId,
          RecordID: recId,
        }),
        AssignmentSource: 'Audience Partition',
        AssignedAt: exposedAt,
        FirstExposedAt: exposedAt,
        ExposureCount: 1,
      });
      provider.InsertRow('MJ: Communication Logs', {
        ID: logId,
        EntityID: entityId,
        RecordID: recId,
        CorrelationData: JSON.stringify({ SplitTestID: created.SplitTestID, SplitTestVariantID: variantId }),
      });
    }

    // Control: 1 bot click (IsMachineEvent=true) + 1 expired click (>24h) -> MUST be 0 conversions
    provider.InsertRow('MJ: Communication Activities', {
      CommunicationLogID: 'log-c1',
      EventType: 'Clicked',
      IsMachineEvent: true,
      OccurredAt: validClickAt,
    });
    provider.InsertRow('MJ: Communication Activities', {
      CommunicationLogID: 'log-c2',
      EventType: 'Clicked',
      IsMachineEvent: false,
      OccurredAt: lateClickAt,
    });

    // New Copy: 2 human clicks in-window -> MUST be 2 conversions (and NOT leaked to control!)
    provider.InsertRow('MJ: Communication Activities', {
      CommunicationLogID: 'log-n1',
      EventType: 'Clicked',
      IsMachineEvent: false,
      OccurredAt: validClickAt,
    });
    provider.InsertRow('MJ: Communication Activities', {
      CommunicationLogID: 'log-n2',
      EventType: 'Clicked',
      IsMachineEvent: false,
      OccurredAt: validClickAt,
    });

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: validClickAt, Seed: 19 },
    );

    expect(snap.ExcludedMachineEventCount).toBe(1);
    const ctrlSnap = snap.Snapshots.find((s) => s.VariantKey === 'control')!;
    const copySnap = snap.Snapshots.find((s) => s.VariantKey === 'new-copy')!;
    expect(ctrlSnap.ConversionsCount).toBe(0);
    expect(copySnap.ConversionsCount).toBe(2);
  });

  it('evaluates Entity Condition goals per variant and does not mutate terminal Killed tests on re-snapshot', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T11:00:00.000Z');
    const entityId = '10000000-0000-0000-0000-000000000012'; // Contacts

    provider.InsertRow('Contacts', { ID: 'c-1', Name: 'Alice', Tier: 'Enterprise', Region: 'NA' });
    provider.InsertRow('Contacts', { ID: 'c-2', Name: 'Bob', Tier: 'Growth', Region: 'NA' });
    provider.InsertRow('Contacts', { ID: 'c-3', Name: 'Cara', Tier: 'Enterprise', Region: 'EMEA' });

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Entity Condition Goal Test',
        Slug: 'entity-condition-goal-test',
        TargetKind: 'Email',
        PartitionStrategy: 'Thompson Sampling',
        MinSampleSizePerVariant: 1,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'vip', Name: 'VIP', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Upgraded To Enterprise',
            GoalRole: 'Primary',
            GoalKind: 'Entity Condition',
            Direction: 'Maximize',
            Configuration: { EntityName: 'Contacts', EntityFilter: "Tier = 'Enterprise'" },
          },
          {
            Name: 'Min Enterprise Floor',
            GoalRole: 'Guardrail',
            GoalKind: 'Entity Condition',
            Direction: 'Maximize',
            GuardrailKillThreshold: 0.6,
            Configuration: { EntityName: 'Contacts', EntityFilter: "Tier = 'Enterprise'" },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    const ctrlId = created.VariantIDsByKey['control'];
    const vipId = created.VariantIDsByKey['vip'];

    // Control has c-1 (Enterprise) + c-2 (Growth) -> 1/2 = 0.50 (< 0.60 Maximize guardrail -> KILLED!)
    for (const recId of ['c-1', 'c-2']) {
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: ctrlId,
        SubjectKind: 'Principal',
        EntityID: entityId,
        RecordID: recId,
        SubjectKey: FormatCanonicalSubjectKey({
          SubjectKind: 'Principal',
          EntityID: entityId,
          RecordID: recId,
        }),
        AssignmentSource: 'Audience Partition',
        AssignedAt: t0,
        FirstExposedAt: t0,
        ExposureCount: 1,
      });
    }
    // VIP has c-3 (Enterprise) -> 1/1 = 1.00
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: vipId,
      SubjectKind: 'Principal',
      EntityID: entityId,
      RecordID: 'c-3',
      SubjectKey: `p:${entityId}:c-3`,
      AssignmentSource: 'Audience Partition',
      AssignedAt: t0,
      FirstExposedAt: t0,
      ExposureCount: 1,
    });

    const firstSnap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: t0, Seed: 31 },
    );
    expect(firstSnap.Killed).toBe(true);
    expect(firstSnap.Status).toBe('Killed');
    expect(firstSnap.Snapshots.find((s) => s.VariantKey === 'control' && s.GoalName === 'Upgraded To Enterprise')?.ConversionsCount).toBe(1);
    expect(firstSnap.Snapshots.find((s) => s.VariantKey === 'vip' && s.GoalName === 'Upgraded To Enterprise')?.ConversionsCount).toBe(1);

    // Re-running ComputeSnapshots later must NOT overwrite EndedAt or shift bandit weights on the Killed test
    const secondSnap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: t1, Seed: 31 },
    );
    expect(secondSnap.Status).toBe('Killed');
    expect(secondSnap.BanditWeightsUpdated).toBe(false);
    const savedTest = provider.GetTableRows('MJ: Split Tests').find((r) => r['ID'] === created.SplitTestID);
    expect(savedTest?.['EndedAt']).toEqual(t0);
  });

  it('spreads burn-in traffic across both arms without waiting for a snapshot', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };
    const t = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'B',
        Slug: 'b',
        TargetKind: 'Page',
        PartitionStrategy: 'Thompson Sampling',
        MinSampleSizePerVariant: 5,
        Variants: [
          { VariantKey: 'a', Name: 'A', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
        ],
        Goals: [{ Name: 'g', GoalRole: 'Primary', GoalKind: 'Engagement Event', Direction: 'Maximize' }],
      },
      opts,
    );
    const counts: Record<string, number> = {};
    for (let i = 0; i < 40; i++) {
      const a = await SplitTestEngine.Instance.Assign(
        {
          SplitTestID: t.SplitTestID,
          Subject: { SubjectKind: 'Visitor', VisitorID: randomUUID() },
          RecordExposureImmediately: true,
        },
        opts,
      );
      counts[a.VariantKey] = (counts[a.VariantKey] ?? 0) + 1;
    }
    expect(counts['a'] ?? 0).toBeGreaterThanOrEqual(5);
    expect(counts['b'] ?? 0).toBeGreaterThanOrEqual(5);
  });

  it('spreads unexposed burn-in traffic across arms and honours HoldoutPct before bandit arm selection', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };
    const t = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Bandit Holdout Test',
        Slug: 'bandit-holdout-test',
        TargetKind: 'Page',
        PartitionStrategy: 'Upper Confidence Bound',
        MinSampleSizePerVariant: 10,
        HoldoutPct: 25,
        Variants: [
          { VariantKey: 'a', Name: 'A', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
        ],
        Goals: [{ Name: 'g', GoalRole: 'Primary', GoalKind: 'Engagement Event', Direction: 'Maximize' }],
      },
      opts,
    );

    const counts: Record<string, number> = {};
    for (let i = 1; i <= 80; i++) {
      const vid = `53000000-0000-0000-0000-${String(i).padStart(12, '0')}`;
      const a = await SplitTestEngine.Instance.Assign(
        {
          SplitTestID: t.SplitTestID,
          Subject: { SubjectKind: 'Visitor', VisitorID: vid },
          RecordExposureImmediately: false,
        },
        opts,
      );
      counts[a.VariantKey] = (counts[a.VariantKey] ?? 0) + 1;
    }

    // HoldoutPct = 25% must route subjects into holdout before bandit selection
    expect(counts['holdout'] ?? 0).toBeGreaterThanOrEqual(10);
    // Remaining traffic must spread across both active arms even with 0 exposures recorded
    expect(counts['a'] ?? 0).toBeGreaterThanOrEqual(15);
    expect(counts['b'] ?? 0).toBeGreaterThanOrEqual(15);
  });

  it('does not trigger a guardrail kill at n=1 below the minimum-sample floor and supports credible-interval guardrail bounds', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const now = new Date('2026-12-14T16:00:00.000Z');

    // Default MinSampleSizePerVariant = 100 -> a single n=1 100% bounce MUST NOT kill the test
    const defaultFloorTest = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Guardrail Sample Floor Test',
        Slug: 'guardrail-sample-floor-test',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'variant-b', Name: 'Variant B', TrafficWeight: 50 },
        ],
        Goals: [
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
      { ContextUser: contextUser, Provider: provider, Now: now },
    );

    const bVariantId = defaultFloorTest.VariantIDsByKey['variant-b'];
    const singleVisitor = '54000000-0000-0000-0000-000000000001';
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: defaultFloorTest.SplitTestID,
      SplitTestVariantID: bVariantId,
      SubjectKind: 'Visitor',
      VisitorID: singleVisitor,
      SubjectKey: `v:${singleVisitor}`,
      AssignmentSource: 'Hash',
      AssignedAt: now,
      FirstExposedAt: now,
      ExposureCount: 1,
    });
    provider.InsertRow('MJ: Engagement Events', {
      SplitTestID: defaultFloorTest.SplitTestID,
      SplitTestVariantID: bVariantId,
      VisitorID: singleVisitor,
      EventType: 'Custom',
      Channel: 'Web',
      IsMachineEvent: false,
      OccurredAt: now,
    });

    const n1Snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: defaultFloorTest.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: now, Seed: 7 },
    );
    expect(n1Snap.Killed).toBe(false);
    expect(n1Snap.Status).toBe('Running');
    expect(n1Snap.BreachedGuardrails).toHaveLength(0);

    // Credible-interval guardrail mode: point estimate 0.30 > 0.20 at n=10 does not kill when CI low <= 0.20,
    // whereas 0.60 at n=50 (CI low > 0.20) DOES kill.
    const ciBreachesNoisy = EvaluateGuardrailBreaches([
      {
        GoalID: 'g-ci',
        GoalName: 'CI Bounce',
        Direction: 'Minimize',
        GuardrailKillThreshold: 0.2,
        MinSampleSize: 10,
        UseCredibleIntervalBound: true,
        Variants: [
          {
            VariantID: 'v1',
            VariantKey: 'noisy',
            IsHoldout: false,
            ExposedCount: 10,
            ConversionRate: 0.3,
            CredibleIntervalLow: 0.11,
            CredibleIntervalHigh: 0.6,
          },
        ],
      },
    ]);
    expect(ciBreachesNoisy).toHaveLength(0);

    const ciBreachesClear = EvaluateGuardrailBreaches([
      {
        GoalID: 'g-ci',
        GoalName: 'CI Bounce',
        Direction: 'Minimize',
        GuardrailKillThreshold: 0.2,
        MinSampleSize: 10,
        UseCredibleIntervalBound: true,
        Variants: [
          {
            VariantID: 'v1',
            VariantKey: 'clearly-bad',
            IsHoldout: false,
            ExposedCount: 50,
            ConversionRate: 0.6,
            CredibleIntervalLow: 0.46,
            CredibleIntervalHigh: 0.72,
          },
        ],
      },
    ]);
    expect(ciBreachesClear).toHaveLength(1);
    expect(ciBreachesClear[0].VariantKey).toBe('clearly-bad');
  });

  it('scopes Comms Activity queries by OccurredAt window and send linkage, uses ResultType simple with narrow Fields, excludes unrelated runs, and throws on RunView failure', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const startedAt = new Date('2026-12-14T10:00:00.000Z');
    const clickAt = new Date('2026-12-14T12:00:00.000Z');
    const entityId = '10000000-0000-0000-0000-000000000012';
    const testRunId = '88880000-0000-0000-0000-000000000001';
    const unrelatedRunId = '88880000-0000-0000-0000-000000000999';

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Scoped Comms Run Test',
        Slug: 'scoped-comms-run-test',
        TargetKind: 'Email',
        AttributionWindowHours: 24,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Scoped Click',
            GoalRole: 'Primary',
            GoalKind: 'Comms Activity',
            Direction: 'Maximize',
            Configuration: {
              CommsEventType: 'Clicked',
              Custom: { CommunicationRunID: testRunId },
            },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: startedAt },
    );

    const ctrlId = created.VariantIDsByKey['control'];
    const altId = created.VariantIDsByKey['alt'];

    // Expose one subject on control and one on alt
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: ctrlId,
      SubjectKind: 'Principal',
      EntityID: entityId,
      RecordID: 'contact-s1',
      SubjectKey: `p:${entityId}:contact-s1`,
      AssignmentSource: 'Audience Partition',
      AssignedAt: startedAt,
      FirstExposedAt: startedAt,
      ExposureCount: 1,
    });
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: altId,
      SubjectKind: 'Principal',
      EntityID: entityId,
      RecordID: 'contact-s2',
      SubjectKey: `p:${entityId}:contact-s2`,
      AssignmentSource: 'Audience Partition',
      AssignedAt: startedAt,
      FirstExposedAt: startedAt,
      ExposureCount: 1,
    });

    // Control's recipient clicked an UNRELATED newsletter send -> MUST NOT be attributed
    provider.InsertRow('MJ: Communication Logs', {
      ID: 'log-unrelated',
      CommunicationRunID: unrelatedRunId,
      EntityID: entityId,
      RecordID: 'contact-s1',
    });
    provider.InsertRow('MJ: Communication Activities', {
      CommunicationLogID: 'log-unrelated',
      EventType: 'Clicked',
      IsMachineEvent: false,
      OccurredAt: clickAt,
    });

    // Alt's recipient clicked the ACTUAL split test send -> MUST be attributed
    provider.InsertRow('MJ: Communication Logs', {
      ID: 'log-test-send',
      CommunicationRunID: testRunId,
      EntityID: entityId,
      RecordID: 'contact-s2',
    });
    provider.InsertRow('MJ: Communication Activities', {
      CommunicationLogID: 'log-test-send',
      EventType: 'Clicked',
      IsMachineEvent: false,
      OccurredAt: clickAt,
    });

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: clickAt, Seed: 23 },
    );

    expect(snap.Snapshots.find((s) => s.VariantKey === 'control')?.ConversionsCount).toBe(0);
    expect(snap.Snapshots.find((s) => s.VariantKey === 'alt')?.ConversionsCount).toBe(1);

    // Assert the Comms Activities query used ResultType 'simple' with narrow Fields, OccurredAt window, and CommunicationLogID filter
    const commsActQuery = provider.RecordedRunViews.find(
      (rv) => rv.EntityName === 'MJ: Communication Activities' && rv.ResultType !== 'count_only',
    );
    expect(commsActQuery).toBeDefined();
    expect(commsActQuery?.ResultType).toBe('simple');
    expect(commsActQuery?.Fields).toEqual(['ID', 'CommunicationLogID', 'EventType', 'IsMachineEvent', 'OccurredAt']);
    expect(commsActQuery?.ExtraFilter).toContain('CommunicationLogID IN');
    expect(commsActQuery?.ExtraFilter).toContain('OccurredAt >=');
    expect(commsActQuery?.ExtraFilter).toContain('OccurredAt <=');

    // Verify RunView failure on MJ: Communication Activities throws rather than silently returning empty
    const failingProvider = CreateInMemorySplitTestProvider({
      FailRunViewOnEntities: ['MJ: Communication Activities'],
    });
    const failCreated = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Fail Comms Test',
        Slug: 'fail-comms-test',
        TargetKind: 'Email',
        Variants: [{ VariantKey: 'control', Name: 'C', IsControl: true, TrafficWeight: 100 }],
        Goals: [
          {
            Name: 'Click',
            GoalRole: 'Primary',
            GoalKind: 'Comms Activity',
            Direction: 'Maximize',
            Configuration: { CommsEventType: 'Clicked' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: failingProvider, Now: startedAt },
    );
    failingProvider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: failCreated.SplitTestID,
      SplitTestVariantID: failCreated.VariantIDsByKey['control'],
      SubjectKind: 'Principal',
      EntityID: entityId,
      RecordID: 'contact-fail',
      SubjectKey: `p:${entityId}:contact-fail`,
      AssignmentSource: 'Audience Partition',
      AssignedAt: startedAt,
      FirstExposedAt: startedAt,
      ExposureCount: 1,
    });
    failingProvider.InsertRow('MJ: Communication Logs', {
      ID: 'log-fail',
      EntityID: entityId,
      RecordID: 'contact-fail',
      CorrelationData: JSON.stringify({ SplitTestID: failCreated.SplitTestID }),
    });

    await expect(
      SplitTestEngine.Instance.ComputeSnapshots(
        { SplitTestID: failCreated.SplitTestID },
        { ContextUser: contextUser, Provider: failingProvider, Now: clickAt },
      ),
    ).rejects.toThrow(/Failed to load communication activities/);
  });

  it('fails closed on unscoped Comms Activity goals by rejecting unrelated communication logs without matching CorrelationData.SplitTestID', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const startedAt = new Date('2026-12-14T10:00:00.000Z');
    const clickAt = new Date('2026-12-14T11:30:00.000Z');
    const entityId = TEST_ENTITY_IDS.Contacts;

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Unscoped Comms Fail Closed Test',
        Slug: 'unscoped-comms-fail-closed-test',
        TargetKind: 'Email',
        AttributionWindowHours: 24,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Unscoped Click',
            GoalRole: 'Primary',
            GoalKind: 'Comms Activity',
            Direction: 'Maximize',
            Configuration: { CommsEventType: 'Clicked' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: startedAt },
    );

    const ctrlId = created.VariantIDsByKey['control'];
    const altId = created.VariantIDsByKey['alt'];
    for (const [variantId, recId] of [
      [ctrlId, 'contact-unlinked-1'],
      [ctrlId, 'contact-unlinked-2'],
      [altId, 'contact-correlated-1'],
    ] as const) {
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: variantId,
        SubjectKind: 'Principal',
        EntityID: entityId,
        RecordID: recId,
        SubjectKey: FormatCanonicalSubjectKey({ SubjectKind: 'Principal', EntityID: entityId, RecordID: recId }),
        AssignmentSource: 'Audience Partition',
        AssignedAt: startedAt,
        FirstExposedAt: startedAt,
        ExposureCount: 1,
      });
    }

    // Unrelated password-reset email (CorrelationData null) + unrelated promo email (CorrelationData without SplitTestID)
    provider.InsertRow('MJ: Communication Logs', {
      ID: 'log-unrelated-null',
      EntityID: entityId,
      RecordID: 'contact-unlinked-1',
      CorrelationData: null,
    });
    provider.InsertRow('MJ: Communication Logs', {
      ID: 'log-unrelated-empty-json',
      EntityID: entityId,
      RecordID: 'contact-unlinked-2',
      CorrelationData: JSON.stringify({ Campaign: 'transactional-reset' }),
    });
    // Explicitly correlated log for this split test on alt
    provider.InsertRow('MJ: Communication Logs', {
      ID: 'log-correlated-alt',
      EntityID: entityId,
      RecordID: 'contact-correlated-1',
      CorrelationData: JSON.stringify({ SplitTestID: created.SplitTestID, SplitTestVariantID: altId }),
    });

    for (const logId of ['log-unrelated-null', 'log-unrelated-empty-json', 'log-correlated-alt']) {
      provider.InsertRow('MJ: Communication Activities', {
        CommunicationLogID: logId,
        EventType: 'Clicked',
        IsMachineEvent: false,
        OccurredAt: clickAt,
      });
    }

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: clickAt, Seed: 31 },
    );

    // Control's two unrelated logs MUST NOT be attributed (0 conversions); alt's correlated log IS attributed (1 conversion)
    expect(snap.Snapshots.find((s) => s.VariantKey === 'control')?.ConversionsCount).toBe(0);
    expect(snap.Snapshots.find((s) => s.VariantKey === 'alt')?.ConversionsCount).toBe(1);
  });

  it('measures holdout baseline conversions using AssignedCount as denominator and AssignedAt attribution window', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const assignedAt = new Date('2026-12-14T10:00:00.000Z');
    const beforeAssignedAt = new Date('2026-12-14T09:00:00.000Z');
    const inWindowAt = new Date('2026-12-14T16:00:00.000Z');
    const afterWindowAt = new Date('2026-12-16T12:00:00.000Z'); // > 24h after AssignedAt
    const entityId = TEST_ENTITY_IDS.Contacts;

    const contactIds = Array.from({ length: 10 }, (_, i) => `holdout-c-${i + 1}`);
    for (let i = 0; i < contactIds.length; i++) {
      provider.InsertRow('Contacts', {
        ID: contactIds[i],
        Name: `Contact ${i + 1}`,
        Tier: i < 4 ? 'Enterprise' : 'Growth',
      });
    }

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Holdout Baseline Measurement Test',
        Slug: 'holdout-baseline-measurement-test',
        TargetKind: 'Email',
        HoldoutPct: 40,
        AttributionWindowHours: 24,
        MinSampleSizePerVariant: 2,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'treatment', Name: 'Treatment', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Organic Purchase',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Checkout Complete', ValuePropertyPath: 'Revenue' },
          },
          {
            Name: 'Enterprise Upgrade',
            GoalRole: 'Secondary',
            GoalKind: 'Entity Condition',
            Direction: 'Maximize',
            Configuration: { EntityName: 'Contacts', EntityFilter: "Tier = 'Enterprise'" },
          },
          {
            Name: 'Holdout Guardrail Never Kills',
            GoalRole: 'Guardrail',
            GoalKind: 'Engagement Event',
            Direction: 'Minimize',
            GuardrailKillThreshold: 0.1,
            Configuration: { EventType: 'Custom' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: assignedAt },
    );

    const holdoutId = created.VariantIDsByKey['holdout'];
    // Seed 4 unexposed holdout assignments (ExposureCount = 0, FirstExposedAt = null)
    for (let i = 0; i < 4; i++) {
      const recId = contactIds[i];
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: holdoutId,
        SubjectKind: 'Principal',
        EntityID: entityId,
        RecordID: recId,
        SubjectKey: FormatCanonicalSubjectKey({ SubjectKind: 'Principal', EntityID: entityId, RecordID: recId }),
        AssignmentSource: 'Audience Partition',
        AssignedAt: assignedAt,
        FirstExposedAt: null,
        ExposureCount: 0,
      });
    }

    // holdout-c-1 & holdout-c-2 convert within [AssignedAt, AssignedAt + 24h] (SplitTestVariantID null = organic)
    provider.InsertRow('MJ: Engagement Events', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: null,
      PrincipalEntityID: entityId,
      PrincipalRecordID: contactIds[0],
      EventType: 'Checkout Complete',
      Channel: 'Web',
      IsMachineEvent: false,
      Properties: JSON.stringify({ Revenue: 100 }),
      OccurredAt: inWindowAt,
    });
    provider.InsertRow('MJ: Engagement Events', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: null,
      PrincipalEntityID: entityId,
      PrincipalRecordID: contactIds[1],
      EventType: 'Checkout Complete',
      Channel: 'Web',
      IsMachineEvent: false,
      Properties: JSON.stringify({ Revenue: 150 }),
      OccurredAt: inWindowAt,
    });
    // holdout-c-3 converted BEFORE AssignedAt -> MUST NOT attribute
    provider.InsertRow('MJ: Engagement Events', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: null,
      PrincipalEntityID: entityId,
      PrincipalRecordID: contactIds[2],
      EventType: 'Checkout Complete',
      Channel: 'Web',
      IsMachineEvent: false,
      Properties: JSON.stringify({ Revenue: 999 }),
      OccurredAt: beforeAssignedAt,
    });
    // holdout-c-4 converted AFTER 24h window -> MUST NOT attribute
    provider.InsertRow('MJ: Engagement Events', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: null,
      PrincipalEntityID: entityId,
      PrincipalRecordID: contactIds[3],
      EventType: 'Checkout Complete',
      Channel: 'Web',
      IsMachineEvent: false,
      Properties: JSON.stringify({ Revenue: 888 }),
      OccurredAt: afterWindowAt,
    });
    // Guardrail events on all 4 holdout subjects -> holdout MUST NEVER trigger guardrail kill
    for (let i = 0; i < 4; i++) {
      provider.InsertRow('MJ: Engagement Events', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: null,
        PrincipalEntityID: entityId,
        PrincipalRecordID: contactIds[i],
        EventType: 'Custom',
        Channel: 'Web',
        IsMachineEvent: false,
        OccurredAt: inWindowAt,
      });
    }

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: afterWindowAt, Seed: 41 },
    );

    expect(snap.Killed).toBe(false);
    expect(snap.Status).toBe('Running');

    const holdoutPrimary = snap.Snapshots.find(
      (s) => s.VariantKey === 'holdout' && s.GoalName === 'Organic Purchase',
    )!;
    expect(holdoutPrimary.AssignedCount).toBe(4);
    expect(holdoutPrimary.ExposedCount).toBe(0);
    expect(holdoutPrimary.ConversionsCount).toBe(2);
    expect(holdoutPrimary.ValueSum).toBe(250);
    expect(holdoutPrimary.ConversionRate).toBeCloseTo(0.5, 6);
    expect(holdoutPrimary.BayesianProbBeatBest).toBeNull();
    expect(holdoutPrimary.FrequentistPValue).toBeNull();
    expect(holdoutPrimary.CredibleIntervalLow).not.toBeNull();
    expect(holdoutPrimary.CredibleIntervalHigh).not.toBeNull();

    const holdoutEntityCond = snap.Snapshots.find(
      (s) => s.VariantKey === 'holdout' && s.GoalName === 'Enterprise Upgrade',
    )!;
    expect(holdoutEntityCond.AssignedCount).toBe(4);
    expect(holdoutEntityCond.ExposedCount).toBe(0);
    expect(holdoutEntityCond.ConversionsCount).toBe(4);
    expect(holdoutEntityCond.ConversionRate).toBeCloseTo(1.0, 6);

    const results = await SplitTestEngine.Instance.GetResults(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider },
    );
    const holdoutResult = results.Goals
      .find((g) => g.GoalName === 'Organic Purchase')!
      .Variants.find((v) => v.VariantKey === 'holdout')!;
    expect(holdoutResult.AssignedCount).toBe(4);
    expect(holdoutResult.ExposedCount).toBe(0);
    expect(holdoutResult.ConversionsCount).toBe(2);
    expect(holdoutResult.ConversionRate).toBeCloseTo(0.5, 6);

    // Defense-in-depth: even if a holdout row in storage has a stale non-zero ExposureCount,
    // ComputeSnapshots and GetResults must still force ExposedCount = 0 on holdout arms.
    const holdoutRows = provider
      .GetTableRows('MJ: Split Test Assignments')
      .filter((a) => a['SplitTestVariantID'] === created.VariantIDsByKey['holdout']);
    holdoutRows[0]['ExposureCount'] = 3;
    const forcedSnap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: afterWindowAt, Seed: 41 },
    );
    const forcedHoldout = forcedSnap.Snapshots.find(
      (s) => s.VariantKey === 'holdout' && s.GoalName === 'Organic Purchase',
    )!;
    expect(forcedHoldout.AssignedCount).toBe(4);
    expect(forcedHoldout.ExposedCount).toBe(0);
    expect(forcedHoldout.ConversionsCount).toBe(2);
  });

  it('distinguishes case-sensitive non-UUID record IDs in Entity Condition, Engagement Event, and Comms Activity goals', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T11:00:00.000Z');
    const entityId = '10000000-0000-0000-0000-000000000012';

    // Two distinct non-UUID primary keys differing ONLY by case: 'Acct-AbC' (Enterprise) vs 'Acct-abc' (Growth)
    provider.InsertRow('Contacts', { ID: 'Acct-AbC', Name: 'Upper Co', Tier: 'Enterprise', Region: 'NA' });
    provider.InsertRow('Contacts', { ID: 'Acct-abc', Name: 'Lower Co', Tier: 'Growth', Region: 'EMEA' });

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Case Sensitive PK Test',
        Slug: 'case-sensitive-pk-test',
        TargetKind: 'Email',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 100 },
        ],
        Goals: [
          {
            Name: 'Enterprise Condition',
            GoalRole: 'Primary',
            GoalKind: 'Entity Condition',
            Direction: 'Maximize',
            Configuration: { EntityName: 'Contacts', EntityFilter: "Tier = 'Enterprise'" },
          },
          {
            Name: 'Checkout Event',
            GoalRole: 'Secondary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Checkout Complete' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    const ctrlId = created.VariantIDsByKey['control'];
    for (const recId of ['Acct-AbC', 'Acct-abc']) {
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: ctrlId,
        SubjectKind: 'Principal',
        EntityID: entityId,
        RecordID: recId,
        SubjectKey: FormatCanonicalSubjectKey({
          SubjectKind: 'Principal',
          EntityID: entityId,
          RecordID: recId,
        }),
        AssignmentSource: 'Audience Partition',
        AssignedAt: t0,
        FirstExposedAt: t0,
        ExposureCount: 1,
      });
    }

    // Both distinct case-sensitive subjects emit Checkout Complete -> MUST count as 2 conversions (not collapsed to 1!)
    for (const recId of ['Acct-AbC', 'Acct-abc']) {
      provider.InsertRow('MJ: Engagement Events', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: ctrlId,
        PrincipalEntityID: entityId,
        PrincipalRecordID: recId,
        EventType: 'Checkout Complete',
        Channel: 'Web',
        IsMachineEvent: false,
        OccurredAt: t1,
      });
    }

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: t1, Seed: 17 },
    );

    const condSnap = snap.Snapshots.find((s) => s.GoalName === 'Enterprise Condition')!;
    const eventSnap = snap.Snapshots.find((s) => s.GoalName === 'Checkout Event')!;
    expect(condSnap.ExposedCount).toBe(2);
    expect(condSnap.ConversionsCount).toBe(1); // Only 'Acct-AbC' is Enterprise
    expect(eventSnap.ConversionsCount).toBe(2); // Both 'Acct-AbC' and 'Acct-abc' converted without key collision
  });

  it('uses ResultType simple with explicit Fields for read-only aggregation in ComputeSnapshots, GetResults, and latest-only bandit snapshot loads', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T11:00:00.000Z');

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Simple Projection Bandit Test',
        Slug: 'simple-projection-bandit',
        TargetKind: 'Page',
        PartitionStrategy: 'Thompson Sampling',
        MinSampleSizePerVariant: 2,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'variant-b', Name: 'Variant B', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Primary Purchase',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Checkout Complete' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    const ctrlId = created.VariantIDsByKey['control'];
    const varBId = created.VariantIDsByKey['variant-b'];
    const goalId = created.GoalIDsByName['Primary Purchase'];

    // Seed two historical snapshot timestamps so online bandit must fetch only the latest (MaxRows: 1)
    provider.InsertRow('MJ: Split Test Snapshots', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: ctrlId,
      SplitTestGoalID: goalId,
      AssignedCount: 5,
      ExposedCount: 5,
      ConversionsCount: 1,
      ValueSum: 0,
      ConversionRate: 0.2,
      BayesianProbBeatBest: 0.2,
      SnapshotAt: t0,
    });
    provider.InsertRow('MJ: Split Test Snapshots', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: ctrlId,
      SplitTestGoalID: goalId,
      AssignedCount: 10,
      ExposedCount: 10,
      ConversionsCount: 2,
      ValueSum: 0,
      ConversionRate: 0.2,
      BayesianProbBeatBest: 0.1,
      SnapshotAt: t1,
    });
    provider.InsertRow('MJ: Split Test Snapshots', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: varBId,
      SplitTestGoalID: goalId,
      AssignedCount: 10,
      ExposedCount: 10,
      ConversionsCount: 8,
      ValueSum: 0,
      ConversionRate: 0.8,
      BayesianProbBeatBest: 0.9,
      SnapshotAt: t1,
    });

    // 1. Inspect ComputeSnapshots read-only queries (batched in a single RunViews call)
    const beforeComputeIdx = provider.RecordedRunViews.length;
    const beforeComputeBatches = provider.RecordedRunViewBatches.length;
    await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: t1, Seed: 42 },
    );
    const computeBatches = provider.RecordedRunViewBatches.slice(beforeComputeBatches);
    expect(computeBatches[0].map((q) => q.EntityName)).toEqual([
      'MJ: Split Test Variants',
      'MJ: Split Test Goals',
      'MJ: Split Test Assignments',
      'MJ: Engagement Events',
      'MJ: Engagement Events',
    ]);
    const computeQueries = provider.RecordedRunViews.slice(beforeComputeIdx);
    const eventQuery = computeQueries.find(
      (q) => q.EntityName === 'MJ: Engagement Events' && q.ResultType !== 'count_only',
    );
    const assignmentQuery = computeQueries.find((q) => q.EntityName === 'MJ: Split Test Assignments');
    const goalQuery = computeQueries.find((q) => q.EntityName === 'MJ: Split Test Goals');

    expect(eventQuery?.ResultType).toBe('simple');
    expect(eventQuery?.Fields?.length).toBeGreaterThan(0);
    expect(assignmentQuery?.ResultType).toBe('simple');
    expect(assignmentQuery?.Fields?.length).toBeGreaterThan(0);
    expect(goalQuery?.ResultType).toBe('simple');
    expect(goalQuery?.Fields?.length).toBeGreaterThan(0);

    // 2. Inspect online bandit Assign queries — snapshots MUST be simple, MaxRows: 1, OrderBy SnapshotAt DESC, scoped by GoalID & VariantID
    const beforeAssignIdx = provider.RecordedRunViews.length;
    await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '55000001-0000-0000-0000-000000000001' },
      },
      { ContextUser: contextUser, Provider: provider, Now: t1, Seed: 42 },
    );
    const assignQueries = provider.RecordedRunViews.slice(beforeAssignIdx);
    const banditSnapshotQueries = assignQueries.filter((q) => q.EntityName === 'MJ: Split Test Snapshots');
    expect(banditSnapshotQueries).toHaveLength(2);
    for (const q of banditSnapshotQueries) {
      expect(q.ResultType).toBe('simple');
      expect(q.MaxRows).toBe(1);
      expect(q.OrderBy).toBe('SnapshotAt DESC');
      expect(q.ExtraFilter).toContain(`SplitTestGoalID = '${goalId}'`);
      expect(q.ExtraFilter).toContain('SplitTestVariantID =');
      expect(q.Fields?.length).toBeGreaterThan(0);
    }

    // 3. Inspect GetResults snapshot & goal loads (batched in a single RunViews call)
    const beforeResultsIdx = provider.RecordedRunViews.length;
    const beforeResultsBatches = provider.RecordedRunViewBatches.length;
    await SplitTestEngine.Instance.GetResults(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    const resultsBatches = provider.RecordedRunViewBatches.slice(beforeResultsBatches);
    expect(resultsBatches[0].map((q) => q.EntityName)).toEqual([
      'MJ: Split Test Variants',
      'MJ: Split Test Goals',
      'MJ: Split Test Snapshots',
    ]);
    const resultsQueries = provider.RecordedRunViews.slice(beforeResultsIdx);
    const resultsSnapshotQuery = resultsQueries.find((q) => q.EntityName === 'MJ: Split Test Snapshots');
    expect(resultsSnapshotQuery?.ResultType).toBe('simple');
    expect(resultsSnapshotQuery?.Fields?.length).toBeGreaterThan(0);
  });
});

describe('ComputeSnapshots must not mutate non-Running tests', () => {
  it('does not auto-promote a Paused test', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `42000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`);
    const provider = CreateInMemorySplitTestProvider();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider, Now: t0 };
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Paused Promote', Slug: 'paused-promote', TargetKind: 'Email', MinSampleSizePerVariant: 2,
        Configuration: { AutoPromoteWinner: true },
        AudienceSource: { Kind: 'adhoc', EntityName: 'Contacts', RecordIDs: ids },
        Variants: [
          { VariantKey: 'control', Name: 'C', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
        ],
        Goals: [{ Name: 'G', GoalRole: 'Primary', GoalKind: 'Engagement Event', Direction: 'Maximize', Configuration: { EventType: 'Checkout Complete' } }],
      },
      opts,
    );
    const rows = provider.GetTableRows('MJ: Split Test Assignments').filter((a) => a['SplitTestID'] === created.SplitTestID);
    for (const a of rows) {
      await SplitTestEngine.Instance.RecordExposure({ AssignmentID: String(a['ID']), Channel: 'Email' }, opts);
    }
    for (const a of rows.filter((r) => r['SplitTestVariantID'] === created.VariantIDsByKey['alt'])) {
      provider.InsertRow('MJ: Engagement Events', {
        SplitTestID: created.SplitTestID, SplitTestVariantID: a['SplitTestVariantID'],
        PrincipalEntityID: TEST_ENTITY_IDS.Contacts, PrincipalRecordID: a['RecordID'],
        EventType: 'Checkout Complete', Channel: 'Web', IsMachineEvent: false,
        OccurredAt: new Date('2026-12-14T10:30:00.000Z'),
      });
    }
    provider.GetTableRows('MJ: Split Tests').find((t) => t['ID'] === created.SplitTestID)!['Status'] = 'Paused';

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ...opts, Now: new Date('2026-12-14T11:00:00.000Z') },
    );
    expect(snap.Status).toBe('Paused');
    expect(snap.WinnerVariantID).toBeNull();
  });

  it('persists snapshots and reports guardrail breaches without shifting bandit weights, auto-killing, or auto-promoting Paused, Draft, or Scheduled tests', async () => {
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T10:30:00.000Z');
    for (const status of ['Paused', 'Draft', 'Scheduled'] as const) {
      const provider = CreateInMemorySplitTestProvider();
      const opts = { ContextUser: CreateTestContextUser(), Provider: provider, Now: t0 };
      const ids = Array.from({ length: 12 }, (_, i) => `42100000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`);
      const created = await SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: `${status} Guarded Bandit`,
          Slug: `${status.toLowerCase()}-guarded-bandit`,
          TargetKind: 'Email',
          PartitionStrategy: 'Thompson Sampling',
          MinSampleSizePerVariant: 2,
          Configuration: { AutoPromoteWinner: true, AutoKillOnGuardrailBreach: true },
          AudienceSource: { Kind: 'adhoc', EntityName: 'Contacts', RecordIDs: ids },
          Variants: [
            { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
            { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
          ],
          Goals: [
            { Name: 'Primary', GoalRole: 'Primary', GoalKind: 'Engagement Event', Direction: 'Maximize', Configuration: { EventType: 'Checkout Complete' } },
            { Name: 'Bounce', GoalRole: 'Guardrail', GoalKind: 'Engagement Event', Direction: 'Minimize', GuardrailKillThreshold: 0.2, Configuration: { EventType: 'Custom' } },
          ],
        },
        opts,
      );
      const rows = provider.GetTableRows('MJ: Split Test Assignments').filter((a) => a['SplitTestID'] === created.SplitTestID);
      for (const a of rows) {
        await SplitTestEngine.Instance.RecordExposure({ AssignmentID: String(a['ID']), Channel: 'Email' }, opts);
      }
      for (const a of rows.filter((r) => r['SplitTestVariantID'] === created.VariantIDsByKey['alt'])) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: a['SplitTestVariantID'],
          PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
          PrincipalRecordID: a['RecordID'],
          EventType: 'Checkout Complete',
          Channel: 'Web',
          IsMachineEvent: false,
          OccurredAt: t1,
        });
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: a['SplitTestVariantID'],
          PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
          PrincipalRecordID: a['RecordID'],
          EventType: 'Custom',
          Channel: 'Web',
          IsMachineEvent: false,
          OccurredAt: t1,
        });
      }
      provider.GetTableRows('MJ: Split Tests').find((t) => t['ID'] === created.SplitTestID)!['Status'] = status;

      const snap = await SplitTestEngine.Instance.ComputeSnapshots(
        { SplitTestID: created.SplitTestID },
        { ...opts, Now: new Date('2026-12-14T11:00:00.000Z'), Seed: 13 },
      );

      expect(snap.Snapshots.length).toBeGreaterThan(0);
      expect(snap.BreachedGuardrails.length).toBeGreaterThan(0);
      expect(snap.Status).toBe(status);
      expect(snap.Killed).toBe(false);
      expect(snap.KillReason).toBeNull();
      expect(snap.WinnerVariantID).toBeNull();
      expect(snap.BanditWeightsUpdated).toBe(false);
      const savedVariants = provider
        .GetTableRows('MJ: Split Test Variants')
        .filter((v) => v['SplitTestID'] === created.SplitTestID);
      for (const v of savedVariants) {
        expect(v['TrafficWeight']).toBe(50);
      }
    }
  });

  it('reloads SplitTest status before guardrail kill, bandit weight update, and winner auto-promotion and skips mutation if concurrently paused', async () => {
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T10:30:00.000Z');
    let concurrentPauseArmed = false;
    let pausedSplitTestId = '';

    const provider = CreateInMemorySplitTestProvider({
      BeforeSaveHook(entityName) {
        // Simulate an operator pausing the test mid-ComputeSnapshots while snapshots are persisting
        if (concurrentPauseArmed && entityName === 'MJ: Split Test Snapshots') {
          concurrentPauseArmed = false;
          const row = provider.GetTableRows('MJ: Split Tests').find((t) => t['ID'] === pausedSplitTestId);
          if (row) {
            row['Status'] = 'Paused';
          }
        }
      },
    });
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider, Now: t0 };
    const ids = Array.from({ length: 12 }, (_, i) => `42900000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`);

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Concurrent Pause Race Test',
        Slug: 'concurrent-pause-race-test',
        TargetKind: 'Email',
        PartitionStrategy: 'Thompson Sampling',
        MinSampleSizePerVariant: 2,
        Configuration: { AutoPromoteWinner: true, AutoKillOnGuardrailBreach: true },
        AudienceSource: { Kind: 'adhoc', EntityName: 'Contacts', RecordIDs: ids },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Primary',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Checkout Complete' },
          },
          {
            Name: 'Bounce',
            GoalRole: 'Guardrail',
            GoalKind: 'Engagement Event',
            Direction: 'Minimize',
            GuardrailKillThreshold: 0.2,
            Configuration: { EventType: 'Custom' },
          },
        ],
      },
      opts,
    );
    pausedSplitTestId = created.SplitTestID;

    const rows = provider.GetTableRows('MJ: Split Test Assignments').filter((a) => a['SplitTestID'] === created.SplitTestID);
    for (const a of rows) {
      await SplitTestEngine.Instance.RecordExposure({ AssignmentID: String(a['ID']), Channel: 'Email' }, opts);
    }
    for (const a of rows.filter((r) => r['SplitTestVariantID'] === created.VariantIDsByKey['alt'])) {
      provider.InsertRow('MJ: Engagement Events', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: a['SplitTestVariantID'],
        PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
        PrincipalRecordID: a['RecordID'],
        EventType: 'Checkout Complete',
        Channel: 'Web',
        IsMachineEvent: false,
        OccurredAt: t1,
      });
      provider.InsertRow('MJ: Engagement Events', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: a['SplitTestVariantID'],
        PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
        PrincipalRecordID: a['RecordID'],
        EventType: 'Custom',
        Channel: 'Web',
        IsMachineEvent: false,
        OccurredAt: t1,
      });
    }

    // Arm the concurrent pause so SplitTest starts as 'Running' when ComputeSnapshots begins,
    // then transitions to 'Paused' before guardrail/bandit/auto-promote mutations execute.
    concurrentPauseArmed = true;
    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ...opts, Now: new Date('2026-12-14T11:00:00.000Z'), Seed: 19 },
    );

    expect(snap.BreachedGuardrails.length).toBeGreaterThan(0);
    expect(snap.Status).toBe('Paused');
    expect(snap.Killed).toBe(false);
    expect(snap.KillReason).toBeNull();
    expect(snap.WinnerVariantID).toBeNull();
    expect(snap.BanditWeightsUpdated).toBe(false);
    const persistedTest = provider.GetTableRows('MJ: Split Tests').find((t) => t['ID'] === created.SplitTestID)!;
    expect(persistedTest['Status']).toBe('Paused');
    expect(persistedTest['KillReason'] ?? null).toBeNull();
    expect(persistedTest['WinnerVariantID'] ?? null).toBeNull();
    const savedVariants = provider
      .GetTableRows('MJ: Split Test Variants')
      .filter((v) => v['SplitTestID'] === created.SplitTestID);
    for (const v of savedVariants) {
      expect(v['TrafficWeight']).toBe(50);
    }
  });
});

describe('SelectBanditArm honors MinWeightFloor after burn-in', () => {
  const arms: BanditArmState[] = [
    { VariantID: 'a', VariantKey: 'control', IsHoldout: false, TrafficWeight: 50, ExposedCount: 200, ConversionsCount: 20 },
    { VariantID: 'b', VariantKey: 'treat', IsHoldout: false, TrafficWeight: 50, ExposedCount: 200, ConversionsCount: 60 },
  ];
  for (const strategy of ['Upper Confidence Bound', 'Thompson Sampling'] as const) {
    it(`${strategy}: losing arm keeps at least ~the floor share of traffic`, () => {
      let control = 0;
      const subjects = 2000;
      for (let seed = 0; seed < subjects; seed++) {
        const picked = SelectBanditArm(arms, {
          Strategy: strategy, Direction: 'Maximize', MinSampleSizePerVariant: 100, MinWeightFloor: 0.2, Seed: seed,
        });
        if (picked.VariantKey === 'control') control += 1;
      }
      // 20% floor => ~400 expected out of 2000; winning arm still gets ~80%
      expect(control / subjects).toBeGreaterThan(0.15);
      expect(control / subjects).toBeLessThan(0.30);
    });
  }

  it('allows pure exploitation when MinWeightFloor is explicitly 0', () => {
    let control = 0;
    for (let seed = 0; seed < 500; seed++) {
      const picked = SelectBanditArm(arms, {
        Strategy: 'Upper Confidence Bound',
        Direction: 'Maximize',
        MinSampleSizePerVariant: 100,
        MinWeightFloor: 0,
        Seed: seed,
      });
      if (picked.VariantKey === 'control') control += 1;
    }
    expect(control).toBe(0);
  });

  it('uses batched per-variant count_only queries during burn-in and skips live assignment counts once snapshots clear burn-in (never scanning assignment rows)', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider, Now: new Date('2026-12-14T10:00:00.000Z') };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Bandit Count Only Test',
        Slug: 'bandit-count-only-test',
        TargetKind: 'Page',
        PartitionStrategy: 'Upper Confidence Bound',
        MinSampleSizePerVariant: 5,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'treat', Name: 'Treatment', TrafficWeight: 50 },
        ],
        Goals: [{ Name: 'Click', GoalRole: 'Primary', GoalKind: 'Engagement Event', Direction: 'Maximize' }],
      },
      opts,
    );

    // 1. Burn-in Assign (no snapshots yet): MUST use count_only per active variant and zero unbounded simple/entity_object assignment scans
    const beforeBurnInIdx = provider.RecordedRunViews.length;
    await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '56000001-0000-0000-0000-000000000001' },
        RecordExposureImmediately: true,
      },
      opts,
    );
    const burnInQueries = provider.RecordedRunViews.slice(beforeBurnInIdx);
    const burnInAssignmentQueries = burnInQueries.filter((q) => q.EntityName === 'MJ: Split Test Assignments');
    const unboundedBurnInScans = burnInAssignmentQueries.filter(
      (q) => q.ResultType !== 'count_only' && (q.MaxRows == null || q.MaxRows > 1),
    );
    expect(unboundedBurnInScans).toHaveLength(0);
    const burnInCountOnlyQueries = burnInAssignmentQueries.filter((q) => q.ResultType === 'count_only');
    expect(burnInCountOnlyQueries).toHaveLength(2);
    for (const q of burnInCountOnlyQueries) {
      expect(q.ExtraFilter).toContain('SplitTestVariantID =');
      expect(q.ExtraFilter).toContain('ExposureCount > 0');
    }

    // 2. Seed latest snapshots showing every active arm past MinSampleSizePerVariant (ExposedCount = 10 >= 5)
    const goalId = created.GoalIDsByName['Click'];
    for (const variantKey of ['control', 'treat'] as const) {
      provider.InsertRow('MJ: Split Test Snapshots', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: created.VariantIDsByKey[variantKey],
        SplitTestGoalID: goalId,
        AssignedCount: 10,
        ExposedCount: 10,
        ConversionsCount: variantKey === 'treat' ? 6 : 2,
        ValueSum: 0,
        ConversionRate: variantKey === 'treat' ? 0.6 : 0.2,
        BayesianProbBeatBest: variantKey === 'treat' ? 0.95 : 0.05,
        SnapshotAt: new Date('2026-12-14T10:30:00.000Z'),
      });
    }

    // Post-burn-in Assign MUST skip live count_only queries completely and still issue zero unbounded scans
    const beforePostBurnInIdx = provider.RecordedRunViews.length;
    await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '56000001-0000-0000-0000-000000000002' },
      },
      opts,
    );
    const postBurnInQueries = provider.RecordedRunViews.slice(beforePostBurnInIdx);
    const postBurnInAssignmentQueries = postBurnInQueries.filter((q) => q.EntityName === 'MJ: Split Test Assignments');
    expect(postBurnInAssignmentQueries.filter((q) => q.ResultType === 'count_only')).toHaveLength(0);
    expect(
      postBurnInAssignmentQueries.filter((q) => q.ResultType !== 'count_only' && (q.MaxRows == null || q.MaxRows > 1)),
    ).toHaveLength(0);
  });
});

describe('ComputeSnapshots row-cap safety', () => {
  it('never lets UserViewMaxRows truncate assignment/event loads', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const ContextUser = CreateTestContextUser();
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Cap Test',
        Slug: 'cap-test',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
        ],
        Goals: [{ Name: 'Conv', GoalKind: 'Engagement Event', Configuration: { EventType: 'Checkout Complete' } }],
      },
      { ContextUser, Provider: provider },
    );
    provider.RecordedRunViews.length = 0;
    await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: created.SplitTestID }, { ContextUser, Provider: provider });
    const fullSetLoads = provider.RecordedRunViews.filter(
      (p) =>
        (p.EntityName === 'MJ: Split Test Assignments' || p.EntityName === 'MJ: Engagement Events') &&
        p.ResultType === 'simple' &&
        !(p.MaxRows && p.MaxRows > 0),
    );
    expect(fullSetLoads.length).toBeGreaterThan(0);
    for (const p of fullSetLoads) {
      expect(p.IgnoreMaxRows === true || p.AfterKey !== undefined).toBe(true);
    }
  });

  it('computes exact snapshots, guardrail decisions, and GetResults across >1000 assignments and events under UserViewMaxRows=1000', async () => {
    const provider = CreateInMemorySplitTestProvider({ UserViewMaxRows: 1000 });
    const ContextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T11:00:00.000Z');

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'High Volume Cap Test',
        Slug: 'high-volume-cap-test',
        TargetKind: 'Page',
        MinSampleSizePerVariant: 500,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'Variant B', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Checkout',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Checkout Complete', ValuePropertyPath: 'Amount' },
          },
          {
            Name: 'Bounce Guardrail',
            GoalRole: 'Guardrail',
            GoalKind: 'Engagement Event',
            Direction: 'Minimize',
            GuardrailKillThreshold: 0.25,
            Configuration: { EventType: 'Custom' },
          },
        ],
      },
      { ContextUser, Provider: provider, Now: t0 },
    );

    const controlId = created.VariantIDsByKey['control'];
    const variantBId = created.VariantIDsByKey['b'];

    // Seed 1,200 exposed assignments (600 control + 600 variant B) so Variant B's rows sit past row 1000
    for (let i = 0; i < 600; i++) {
      const visitorId = `80000001-0000-0000-0000-${String(i).padStart(12, '0')}`;
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: controlId,
        SubjectKind: 'Visitor',
        VisitorID: visitorId,
        SubjectKey: `v:${visitorId}`,
        AssignmentSource: 'Hash',
        AssignedAt: t0,
        FirstExposedAt: t0,
        LastExposedAt: t0,
        ExposureCount: 1,
      });
      if (i < 120) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: controlId,
          VisitorID: visitorId,
          EventType: 'Checkout Complete',
          Channel: 'Web',
          IsMachineEvent: false,
          Properties: JSON.stringify({ Amount: 10 }),
          OccurredAt: t1,
        });
      }
    }

    for (let i = 0; i < 600; i++) {
      const visitorId = `80000002-0000-0000-0000-${String(i).padStart(12, '0')}`;
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: variantBId,
        SubjectKind: 'Visitor',
        VisitorID: visitorId,
        SubjectKey: `v:${visitorId}`,
        AssignmentSource: 'Hash',
        AssignedAt: t0,
        FirstExposedAt: t0,
        LastExposedAt: t0,
        ExposureCount: 1,
      });
      // Put 500 primary conversions and 200 guardrail events (>33% > 25% threshold) past the 1,000th event
      if (i < 500) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: variantBId,
          VisitorID: visitorId,
          EventType: 'Checkout Complete',
          Channel: 'Web',
          IsMachineEvent: false,
          Properties: JSON.stringify({ Amount: 10 }),
          OccurredAt: t1,
        });
      }
      if (i < 200) {
        provider.InsertRow('MJ: Engagement Events', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: variantBId,
          VisitorID: visitorId,
          EventType: 'Custom',
          Channel: 'Web',
          IsMachineEvent: false,
          OccurredAt: t1,
        });
      }
    }
    // Add 300 filler non-goal engagement events before variant B's events? Already 120 + 500 + 200 = 820; add 400 page views -> 1,220 total human events!
    for (let i = 0; i < 400; i++) {
      const visitorId = `80000001-0000-0000-0000-${String(i).padStart(12, '0')}`;
      provider.InsertRow('MJ: Engagement Events', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: controlId,
        VisitorID: visitorId,
        EventType: 'Page View',
        Channel: 'Web',
        IsMachineEvent: false,
        OccurredAt: t1,
      });
    }

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser, Provider: provider, Now: t1, Seed: 77 },
    );

    const controlPrimary = snap.Snapshots.find((s) => s.VariantKey === 'control' && s.GoalName === 'Checkout')!;
    const variantBPrimary = snap.Snapshots.find((s) => s.VariantKey === 'b' && s.GoalName === 'Checkout')!;
    const variantBGuardrail = snap.Snapshots.find((s) => s.VariantKey === 'b' && s.GoalName === 'Bounce Guardrail')!;

    expect(controlPrimary.AssignedCount).toBe(600);
    expect(controlPrimary.ExposedCount).toBe(600);
    expect(controlPrimary.ConversionsCount).toBe(120);
    expect(controlPrimary.ValueSum).toBe(1200);

    expect(variantBPrimary.AssignedCount).toBe(600);
    expect(variantBPrimary.ExposedCount).toBe(600);
    expect(variantBPrimary.ConversionsCount).toBe(500);
    expect(variantBPrimary.ValueSum).toBe(5000);

    expect(variantBGuardrail.ExposedCount).toBe(600);
    expect(variantBGuardrail.ConversionsCount).toBe(200);
    expect(snap.InBurnIn).toBe(false);
    expect(snap.Killed).toBe(true);
    expect(snap.Status).toBe('Killed');
    expect(snap.KillReason).toContain('Bounce Guardrail');

    const results = await SplitTestEngine.Instance.GetResults(
      { SplitTestID: created.SplitTestID },
      { ContextUser, Provider: provider },
    );
    const primaryRes = results.Goals.find((g) => g.GoalName === 'Checkout')!;
    expect(primaryRes.Variants.find((v) => v.VariantKey === 'b')?.ConversionsCount).toBe(500);
  });

  it('sets IgnoreMaxRows on strata hydration, visitor promotion, comms logs/activities, entity condition, and GetResults full-set loads', async () => {
    const provider = CreateInMemorySplitTestProvider({
      UserViewMaxRows: 3,
      UserViewMaxRowsByEntity: { 'MJ: List Details': 0 },
    });
    const ContextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T11:00:00.000Z');
    const contactEntityId = '10000000-0000-0000-0000-000000000012';
    const commRunId = '90000000-0000-0000-0000-000000000011';

    const sourceListId = '90000000-0000-0000-0000-000000000022';
    provider.InsertRow('MJ: Lists', { ID: sourceListId, Name: 'Cap Test List', EntityID: contactEntityId });
    for (let i = 1; i <= 6; i++) {
      provider.InsertRow('Contacts', {
        ID: `c-cap-${i}`,
        Name: `Contact ${i}`,
        Region: i <= 3 ? 'NA' : 'EMEA',
        Tier: 'Enterprise',
      });
      provider.InsertRow('MJ: List Details', {
        ListID: sourceListId,
        RecordID: `c-cap-${i}`,
        Status: 'Active',
      });
    }

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'All Full-Set Loads Cap Test',
        Slug: 'all-full-set-loads-cap-test',
        TargetKind: 'Email',
        PartitionStrategy: 'Stratified',
        StratifyByFields: ['Region'],
        AudienceSource: { Kind: 'list', EntityName: 'Contacts', ListID: sourceListId },
        Configuration: { Custom: { CommunicationRunID: commRunId } },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'Variant B', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Email Click',
            GoalRole: 'Primary',
            GoalKind: 'Comms Activity',
            Configuration: { CommsEventType: 'Clicked' },
          },
          {
            Name: 'Enterprise Entity',
            GoalRole: 'Secondary',
            GoalKind: 'Entity Condition',
            Configuration: { EntityName: 'Contacts', EntityFilter: "Tier = 'Enterprise'" },
          },
        ],
      },
      { ContextUser, Provider: provider, Now: t0 },
    );

    // Strata hydration must have seen all 6 contacts across both NA and EMEA strata despite UserViewMaxRows=3
    expect(Object.keys(created.StrataBreakdown).sort()).toEqual(['Region=emea', 'Region=na']);

    // Expose all 6 partitioned assignments and add 6 comms logs + 6 click activities
    const assignments = provider.GetTableRows('MJ: Split Test Assignments');
    expect(assignments).toHaveLength(6);
    for (const row of assignments) {
      row['ExposureCount'] = 1;
      row['FirstExposedAt'] = t0;
      row['LastExposedAt'] = t0;
      const logRow = provider.InsertRow('MJ: Communication Logs', {
        CommunicationRunID: commRunId,
        EntityID: contactEntityId,
        RecordID: row['RecordID'],
      });
      provider.InsertRow('MJ: Communication Activities', {
        CommunicationLogID: logRow['ID'],
        EventType: 'Clicked',
        IsMachineEvent: false,
        OccurredAt: t1,
      });
    }

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser, Provider: provider, Now: t1, Seed: 19 },
    );
    const totalCommsConversions = snap.Snapshots
      .filter((s) => s.GoalName === 'Email Click')
      .reduce((sum, s) => sum + s.ConversionsCount, 0);
    const totalEntityConversions = snap.Snapshots
      .filter((s) => s.GoalName === 'Enterprise Entity')
      .reduce((sum, s) => sum + s.ConversionsCount, 0);
    expect(totalCommsConversions).toBe(6);
    expect(totalEntityConversions).toBe(6);

    // GetResults must not truncate when >3 snapshot rows exist
    const results = await SplitTestEngine.Instance.GetResults(
      { SplitTestID: created.SplitTestID },
      { ContextUser, Provider: provider },
    );
    expect(results.Goals).toHaveLength(2);
    expect(results.Goals[0].Variants.reduce((s, v) => s + v.ConversionsCount, 0)).toBe(6);
    expect(results.Goals[1].Variants.reduce((s, v) => s + v.ConversionsCount, 0)).toBe(6);

    // Visitor bulk promotion across 5 tests must promote all 5 despite UserViewMaxRows=3
    const visitorId = '80000003-0000-0000-0000-000000000099';
    for (let idx = 1; idx <= 5; idx++) {
      const t = await SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: `Promo Cap ${idx}`,
          Slug: `promo-cap-${idx}`,
          TargetKind: 'Page',
          Variants: [
            { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
            { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
          ],
        },
        { ContextUser, Provider: provider, Now: t0 },
      );
      await SplitTestEngine.Instance.Assign(
        { SplitTestID: t.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitorId } },
        { ContextUser, Provider: provider, Now: t0 },
      );
    }
    const promoRes = await SplitTestEngine.Instance.PromoteVisitorAssignments(
      {
        VisitorID: visitorId,
        PrincipalEntityID: contactEntityId,
        PrincipalRecordID: 'c-cap-promo-target',
      },
      { ContextUser, Provider: provider },
    );
    expect(promoRes.PromotedCount).toBe(5);

    // Every unbounded full-set RunView issued by SplitTestEngine must explicitly carry IgnoreMaxRows: true
    const splitTestEngineFullSetLoads = provider.RecordedRunViews.filter(
      (p) =>
        p.EntityName !== 'MJ: List Details' &&
        p.ResultType !== 'count_only' &&
        !(p.MaxRows && p.MaxRows > 0),
    );
    expect(splitTestEngineFullSetLoads.length).toBeGreaterThan(0);
    for (const q of splitTestEngineFullSetLoads) {
      expect(q.IgnoreMaxRows).toBe(true);
    }
  });
});

describe('Engagement Event goal without EventType', () => {
  it('does not count Split Test Expose events as conversions or auto-kill on them', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider, Now: new Date('2026-12-14T10:00:00Z') };
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Probe',
        Slug: 'probe-expose-not-conversion',
        TargetKind: 'Page',
        MinSampleSizePerVariant: 3,
        Configuration: { AutoKillOnGuardrailBreach: true },
        Variants: [
          { VariantKey: 'control', Name: 'C', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Rev',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { ValuePropertyPath: 'Amount' },
          },
          {
            Name: 'Bounce',
            GoalRole: 'Guardrail',
            GoalKind: 'Engagement Event',
            Direction: 'Minimize',
            GuardrailKillThreshold: 0.25,
            Configuration: { Channel: 'Web' },
          },
        ],
      },
      opts,
    );
    for (let i = 0; i < 12; i++) {
      await SplitTestEngine.Instance.Assign(
        {
          SplitTestID: created.SplitTestID,
          Subject: { SubjectKind: 'Visitor', VisitorID: `51000000-0000-0000-0000-0000000000${10 + i}` },
          RecordExposureImmediately: true,
        },
        opts,
      );
    }
    // No conversion events were ever recorded.
    const res = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ...opts, Now: new Date('2026-12-14T11:00:00Z') },
    );
    expect(res.Snapshots.every((s) => s.ConversionsCount === 0)).toBe(true);
    expect(res.Killed).toBe(false);
    expect(res.Status).toBe('Running');
  });

  it('defaults omitted or blank EventType to Split Test Goal while still narrowing by Channel and ValuePropertyPath, and honors explicit Split Test Expose when requested', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const t0 = new Date('2026-12-14T10:00:00Z');
    const t1 = new Date('2026-12-14T10:30:00Z');
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider, Now: t0 };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Default EventType Narrowing',
        Slug: 'default-event-type-narrowing',
        TargetKind: 'Page',
        MinSampleSizePerVariant: 2,
        Configuration: { AutoKillOnGuardrailBreach: false },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 100 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 0 },
        ],
        Goals: [
          {
            Name: 'Revenue Default EventType',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { Channel: 'Web', ValuePropertyPath: 'Amount' },
          },
          {
            Name: 'Explicit Expose Count',
            GoalRole: 'Secondary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Split Test Expose' },
          },
        ],
      },
      opts,
    );

    const v1 = '51000001-0000-0000-0000-000000000001';
    const v2 = '51000001-0000-0000-0000-000000000002';
    for (const visitorId of [v1, v2]) {
      await SplitTestEngine.Instance.Assign(
        {
          SplitTestID: created.SplitTestID,
          Subject: { SubjectKind: 'Visitor', VisitorID: visitorId },
          RecordExposureImmediately: true,
          ExposureChannel: 'Web',
        },
        opts,
      );
    }

    const controlId = created.VariantIDsByKey['control'];
    // Unrelated event type on Web must NOT match the default 'Split Test Goal'
    provider.InsertRow('MJ: Engagement Events', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      VisitorID: v1,
      EventType: 'Page View',
      Channel: 'Web',
      IsMachineEvent: false,
      Properties: JSON.stringify({ Amount: 500 }),
      OccurredAt: t1,
    });
    // 'Split Test Goal' on wrong channel ('Email') must NOT match Channel: 'Web'
    provider.InsertRow('MJ: Engagement Events', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      VisitorID: v2,
      EventType: 'Split Test Goal',
      Channel: 'Email',
      IsMachineEvent: false,
      Properties: JSON.stringify({ Amount: 250 }),
      OccurredAt: t1,
    });
    // 'Split Test Goal' on matching channel ('Web') MUST count and sum Amount
    provider.InsertRow('MJ: Engagement Events', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      VisitorID: v1,
      EventType: 'Split Test Goal',
      Channel: 'Web',
      IsMachineEvent: false,
      Properties: JSON.stringify({ Amount: 120 }),
      OccurredAt: t1,
    });

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ...opts, Now: t1 },
    );

    const revControl = snap.Snapshots.find(
      (s) => s.GoalName === 'Revenue Default EventType' && s.VariantKey === 'control',
    )!;
    expect(revControl.ExposedCount).toBe(2);
    expect(revControl.ConversionsCount).toBe(1);
    expect(revControl.ValueSum).toBe(120);

    const exposeControl = snap.Snapshots.find(
      (s) => s.GoalName === 'Explicit Expose Count' && s.VariantKey === 'control',
    )!;
    expect(exposeControl.ConversionsCount).toBe(2);
  });
});

describe('Comms Activity multi-goal SQL pushdown isolation', () => {
  it('does not drop conversions on a run-wide Comms Activity goal when a sibling goal narrows by CommunicationSenderID or CommunicationLogIDs', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T11:00:00.000Z');
    const runId = '90000000-0000-0000-0000-000000000001';
    const senderA = '90000000-0000-0000-0000-0000000000aa';
    const senderB = '90000000-0000-0000-0000-0000000000bb';
    const scopedLogId = '90000000-0000-0000-0000-0000000000cc';

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Multi-Goal Comms Scope Test',
        Slug: 'multi-goal-comms-scope-test',
        TargetKind: 'Email',
        Configuration: { Custom: { CommunicationRunID: runId } },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 100 },
          { VariantKey: 'b', Name: 'Variant B', TrafficWeight: 0 },
        ],
        Goals: [
          {
            Name: 'Run-Wide Clicks',
            GoalRole: 'Primary',
            GoalKind: 'Comms Activity',
            Configuration: { CommsEventType: 'Clicked' },
          },
          {
            Name: 'Sender-A Hard Bounces',
            GoalRole: 'Guardrail',
            GoalKind: 'Comms Activity',
            Direction: 'Minimize',
            GuardrailKillThreshold: 0.25,
            Configuration: { CommsEventType: 'Hard Bounce', Custom: { CommunicationSenderID: senderA } },
          },
          {
            Name: 'Single-Log Opens',
            GoalRole: 'Secondary',
            GoalKind: 'Comms Activity',
            Configuration: { CommsEventType: 'Opened', Custom: { CommunicationLogIDs: [scopedLogId] } },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: 'contact-1' },
        RecordExposureImmediately: true,
        ExposureChannel: 'Email',
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    const logRow = provider.InsertRow('MJ: Communication Logs', {
      CommunicationRunID: runId,
      CommunicationSenderID: senderB,
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: 'contact-1',
    });
    provider.InsertRow('MJ: Communication Activities', {
      CommunicationLogID: logRow['ID'],
      EventType: 'Clicked',
      IsMachineEvent: false,
      OccurredAt: t1,
    });
    provider.InsertRow('MJ: Communication Activities', {
      CommunicationLogID: logRow['ID'],
      EventType: 'Hard Bounce',
      IsMachineEvent: false,
      OccurredAt: t1,
    });

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: t1, Seed: 42 },
    );
    const clickSnap = snap.Snapshots.find((s) => s.GoalName === 'Run-Wide Clicks' && s.VariantKey === 'control')!;
    const bounceSnap = snap.Snapshots.find((s) => s.GoalName === 'Sender-A Hard Bounces' && s.VariantKey === 'control')!;
    expect(clickSnap.ConversionsCount).toBe(1);
    expect(bounceSnap.ConversionsCount).toBe(0);
  });

  it('does not push partial VariantRunIDs to SQL and matches VariantRunIDs keys case-insensitively', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T11:00:00.000Z');
    const runControl = '90000000-0000-0000-0000-000000000101';
    const runVariantB = '90000000-0000-0000-0000-000000000102';

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Partial VariantRunIDs Scope Test',
        Slug: 'partial-variant-run-ids-scope-test',
        TargetKind: 'Email',
        Configuration: { Custom: { VariantRunIDs: { CONTROL: runControl } } },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'variant-b', Name: 'Variant B', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Email Clicks',
            GoalRole: 'Primary',
            GoalKind: 'Comms Activity',
            Configuration: { CommsEventType: 'Clicked' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: created.VariantIDsByKey['control'],
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: 'contact-ctrl',
      SubjectKey: `p:${TEST_ENTITY_IDS.Contacts}:contact-ctrl`,
      AssignmentSource: 'Audience Partition',
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t0,
      ExposureCount: 1,
    });
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: created.VariantIDsByKey['variant-b'],
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: 'contact-b',
      SubjectKey: `p:${TEST_ENTITY_IDS.Contacts}:contact-b`,
      AssignmentSource: 'Audience Partition',
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t0,
      ExposureCount: 1,
    });

    const ctrlLog = provider.InsertRow('MJ: Communication Logs', {
      CommunicationRunID: runControl,
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: 'contact-ctrl',
    });
    const bLog = provider.InsertRow('MJ: Communication Logs', {
      CommunicationRunID: runVariantB,
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: 'contact-b',
    });
    provider.InsertRow('MJ: Communication Activities', {
      CommunicationLogID: ctrlLog['ID'],
      EventType: 'Clicked',
      IsMachineEvent: false,
      OccurredAt: t1,
    });
    provider.InsertRow('MJ: Communication Activities', {
      CommunicationLogID: bLog['ID'],
      EventType: 'Clicked',
      IsMachineEvent: false,
      OccurredAt: t1,
    });

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: t1, Seed: 42 },
    );

    expect(snap.Snapshots.find((s) => s.VariantKey === 'control')?.ConversionsCount).toBe(1);
    expect(snap.Snapshots.find((s) => s.VariantKey === 'variant-b')?.ConversionsCount).toBe(1);
  });
});

describe('Winner promotion and recommendation select highest BayesianProbBeatBest', () => {
  it('promotes and recommends the arm with the highest BayesianProbBeatBest rather than the first alphabetical VariantKey above ConfidenceThreshold', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Multi-Arm Winner Argmax Test',
        Slug: 'multi-arm-winner-argmax-test',
        TargetKind: 'Page',
        MinSampleSizePerVariant: 10,
        ConfidenceThreshold: 0.35,
        Configuration: { AutoPromoteWinner: true },
        Variants: [
          { VariantKey: 'a-mediocre', Name: 'Mediocre A', TrafficWeight: 33 },
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 34 },
          { VariantKey: 'z-best', Name: 'Best Z', TrafficWeight: 33 },
        ],
        Goals: [{ Name: 'Conv', GoalRole: 'Primary', GoalKind: 'Manual', Direction: 'Maximize' }],
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    for (const vKey of ['a-mediocre', 'control', 'z-best'] as const) {
      for (let i = 0; i < 20; i++) {
        const prefix = vKey === 'control' ? '0001' : vKey === 'a-mediocre' ? '0002' : '0003';
        const visitorId = `81000000-0000-0000-${prefix}-${String(i).padStart(12, '0')}`;
        provider.InsertRow('MJ: Split Test Assignments', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: created.VariantIDsByKey[vKey],
          SubjectKind: 'Visitor',
          VisitorID: visitorId,
          SubjectKey: `v:${visitorId}`,
          AssignmentSource: 'Hash',
          AssignedAt: t0,
          FirstExposedAt: t0,
          LastExposedAt: t0,
          ExposureCount: 1,
        });
      }
    }

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      {
        SplitTestID: created.SplitTestID,
        ManualGoalMetrics: {
          'control:Conv': { ConversionsCount: 1 },
          'a-mediocre:Conv': { ConversionsCount: 10 },
          'z-best:Conv': { ConversionsCount: 11 },
        },
      },
      { ContextUser: contextUser, Provider: provider, Now: t0, Seed: 42 },
    );

    expect(snap.Status).toBe('Promoted');
    expect(snap.WinnerVariantID).toBe(created.VariantIDsByKey['z-best']);
  });

  it('recommends the unique argmax arm in GetResults and never trusts stale stored P(best) values', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Recommend Argmax And Tie Test',
        Slug: 'recommend-argmax-and-tie-test',
        TargetKind: 'Page',
        MinSampleSizePerVariant: 10,
        ConfidenceThreshold: 0.35,
        Configuration: { AutoPromoteWinner: false },
        Variants: [
          { VariantKey: 'a-mediocre', Name: 'Mediocre A', TrafficWeight: 33 },
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 34 },
          { VariantKey: 'z-best', Name: 'Best Z', TrafficWeight: 33 },
        ],
        Goals: [{ Name: 'Conv', GoalRole: 'Primary', GoalKind: 'Manual', Direction: 'Maximize' }],
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    for (const vKey of ['a-mediocre', 'control', 'z-best'] as const) {
      for (let i = 0; i < 20; i++) {
        const prefix = vKey === 'control' ? '0011' : vKey === 'a-mediocre' ? '0012' : '0013';
        const visitorId = `81000001-0000-0000-${prefix}-${String(i).padStart(12, '0')}`;
        provider.InsertRow('MJ: Split Test Assignments', {
          SplitTestID: created.SplitTestID,
          SplitTestVariantID: created.VariantIDsByKey[vKey],
          SubjectKind: 'Visitor',
          VisitorID: visitorId,
          SubjectKey: `v:${visitorId}`,
          AssignmentSource: 'Hash',
          AssignedAt: t0,
          FirstExposedAt: t0,
          LastExposedAt: t0,
          ExposureCount: 1,
        });
      }
    }

    await SplitTestEngine.Instance.ComputeSnapshots(
      {
        SplitTestID: created.SplitTestID,
        ManualGoalMetrics: {
          'control:Conv': { ConversionsCount: 1 },
          'a-mediocre:Conv': { ConversionsCount: 10 },
          'z-best:Conv': { ConversionsCount: 11 },
        },
      },
      { ContextUser: contextUser, Provider: provider, Now: t0, Seed: 42 },
    );

    const results = await SplitTestEngine.Instance.GetResults(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider },
    );
    expect(results.RecommendedWinnerVariantID).toBe(created.VariantIDsByKey['z-best']);

    // Inject a newer snapshot whose STORED P(best) claims an exact 0.5/0.5 tie. GetResults recomputes
    // P(best), expected loss, and the decision together from the snapshot COUNTS, so the stored values
    // are ignored and the recommendation is the argmax of the recomputed (reported) P(best).
    const t1 = new Date('2026-12-14T11:00:00.000Z');
    const goalId = created.GoalIDsByName['Conv'];
    provider.InsertRow('MJ: Split Test Snapshots', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: created.VariantIDsByKey['a-mediocre'],
      SplitTestGoalID: goalId,
      AssignedCount: 20,
      ExposedCount: 20,
      ConversionsCount: 10,
      ValueSum: 0,
      ConversionRate: 0.5,
      BayesianProbBeatBest: 0.5,
      SnapshotAt: t1,
    });
    provider.InsertRow('MJ: Split Test Snapshots', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: created.VariantIDsByKey['z-best'],
      SplitTestGoalID: goalId,
      AssignedCount: 20,
      ExposedCount: 20,
      ConversionsCount: 10,
      ValueSum: 0,
      ConversionRate: 0.5,
      BayesianProbBeatBest: 0.5,
      SnapshotAt: t1,
    });
    provider.InsertRow('MJ: Split Test Snapshots', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: created.VariantIDsByKey['control'],
      SplitTestGoalID: goalId,
      AssignedCount: 20,
      ExposedCount: 20,
      ConversionsCount: 0,
      ValueSum: 0,
      ConversionRate: 0,
      BayesianProbBeatBest: 0,
      SnapshotAt: t1,
    });

    const tiedResults = await SplitTestEngine.Instance.GetResults(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider },
    );
    const primary = tiedResults.Goals.find((g) => g.GoalRole === 'Primary');
    const reported = (primary?.Variants ?? []).filter((v) => v.BayesianProbBeatBest != null);
    expect(reported.every((v) => v.BayesianProbBeatBest !== 0.5)).toBe(true);
    const argmax = [...reported].sort((a, b) => (b.BayesianProbBeatBest ?? 0) - (a.BayesianProbBeatBest ?? 0))[0];
    expect(tiedResults.RecommendedWinnerVariantID).toBe(argmax.VariantID);
    expect(primary?.Decision?.BestVariantID).toBe(argmax.VariantID);
  });
});

describe('Bandit weight updates and online serving without a Primary goal', () => {
  it('does not shift persisted TrafficWeight on phantom zero conversions when no Primary optimization goal is configured', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Bandit Without Primary Goal',
        Slug: 'bandit-without-primary-goal',
        TargetKind: 'Page',
        PartitionStrategy: 'Thompson Sampling',
        MinSampleSizePerVariant: 2,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'challenger', Name: 'Challenger', TrafficWeight: 50 },
        ],
        Goals: [],
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    for (let i = 0; i < 10; i++) {
      const vid = `82000001-0000-0000-0000-${String(i).padStart(12, '0')}`;
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: created.VariantIDsByKey['control'],
        SubjectKind: 'Visitor',
        VisitorID: vid,
        SubjectKey: `v:${vid}`,
        AssignmentSource: 'Bandit',
        AssignedAt: t0,
        FirstExposedAt: t0,
        LastExposedAt: t0,
        ExposureCount: 1,
      });
    }
    for (let i = 0; i < 2; i++) {
      const vid = `82000002-0000-0000-0000-${String(i).padStart(12, '0')}`;
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: created.VariantIDsByKey['challenger'],
        SubjectKind: 'Visitor',
        VisitorID: vid,
        SubjectKey: `v:${vid}`,
        AssignmentSource: 'Bandit',
        AssignedAt: t0,
        FirstExposedAt: t0,
        LastExposedAt: t0,
        ExposureCount: 1,
      });
    }

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: t0, Seed: 7 },
    );
    expect(snap.BanditWeightsUpdated).toBe(false);
    expect(snap.UpdatedWeights).toEqual([]);
    const persistedVariants = provider
      .GetTableRows('MJ: Split Test Variants')
      .filter((v) => v['SplitTestID'] === created.SplitTestID);
    for (const variant of persistedVariants) {
      expect(variant['TrafficWeight']).toBe(50);
    }
  });

  it('never optimizes a Guardrail goal online during Assign and does not shift weights in ComputeSnapshots for Guardrail-only bandit tests', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Guardrail-Only UCB Test',
        Slug: 'guardrail-only-ucb-test',
        TargetKind: 'Page',
        PartitionStrategy: 'Upper Confidence Bound',
        MinSampleSizePerVariant: 5,
        Configuration: { BanditMinWeightFloor: 0, AutoKillOnGuardrailBreach: false },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'challenger', Name: 'Challenger', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Bounce Guardrail',
            GoalRole: 'Guardrail',
            GoalKind: 'Manual',
            Direction: 'Minimize',
            GuardrailKillThreshold: 0.5,
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    const guardrailId = created.GoalIDsByName['Bounce Guardrail'];
    // Seed snapshots where challenger has a much better guardrail bounce rate (0% vs 40%)
    provider.InsertRow('MJ: Split Test Snapshots', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: created.VariantIDsByKey['control'],
      SplitTestGoalID: guardrailId,
      AssignedCount: 50,
      ExposedCount: 50,
      ConversionsCount: 20,
      ValueSum: 0,
      ConversionRate: 0.4,
      BayesianProbBeatBest: 0.01,
      SnapshotAt: t0,
    });
    provider.InsertRow('MJ: Split Test Snapshots', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: created.VariantIDsByKey['challenger'],
      SplitTestGoalID: guardrailId,
      AssignedCount: 50,
      ExposedCount: 50,
      ConversionsCount: 0,
      ValueSum: 0,
      ConversionRate: 0,
      BayesianProbBeatBest: 0.99,
      SnapshotAt: t0,
    });

    // If Assign wrongly optimized the Guardrail goal under UCB with MinWeightFloor = 0,
    // 100% of assignments would route to 'challenger'. Instead it must serve balanced by TrafficWeight (50/50).
    const beforeAssignQueries = provider.RecordedRunViews.length;
    const counts: Record<string, number> = {};
    for (let i = 0; i < 40; i++) {
      const vid = `82000003-0000-0000-0000-${String(i).padStart(12, '0')}`;
      const assigned = await SplitTestEngine.Instance.Assign(
        {
          SplitTestID: created.SplitTestID,
          Subject: { SubjectKind: 'Visitor', VisitorID: vid },
        },
        { ContextUser: contextUser, Provider: provider, Now: t0 },
      );
      counts[assigned.VariantKey] = (counts[assigned.VariantKey] ?? 0) + 1;
    }

    expect(counts['control'] ?? 0).toBeGreaterThanOrEqual(10);
    expect(counts['challenger'] ?? 0).toBeGreaterThanOrEqual(10);

    // Must not have queried Split Test Snapshots for the Guardrail goal during online serving
    const snapshotQueries = provider.RecordedRunViews
      .slice(beforeAssignQueries)
      .filter((q) => q.EntityName === 'MJ: Split Test Snapshots');
    expect(snapshotQueries).toHaveLength(0);

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: t0, Seed: 7 },
    );
    expect(snap.BanditWeightsUpdated).toBe(false);
    expect(snap.UpdatedWeights).toEqual([]);
  });
});
