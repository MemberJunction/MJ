/**
 * Tests for the pure split-test analytics (L0): live counting mirrors the server engine's goal
 * matching, snapshots win when every arm has one, statistics are deterministic, and guardrails /
 * burn-in / winner recommendation follow the test configuration.
 */
import { describe, expect, it } from 'vitest';
import {
    BuildCumulativeSeries,
    ComputeDropVariantUpdates,
    ComputeRestoreVariantUpdates,
    ComputeSplitTestAnalytics,
    ParseSplitTestDecisionConfig,
    ParseVariantEliminationState,
    EngagementEventRow,
    EventMatchesGoal,
    LatestSnapshotsForGoal,
    SplitTestAnalyticsInput,
    SplitTestAssignmentRow,
    SplitTestGoalRow,
    SplitTestRow,
    SplitTestSnapshotRow,
    SplitTestVariantRow,
    TestDayNumber,
    GoalSupportsLiveConversions,
    TwoProportionPValue,
} from '../lib/split-test-analytics';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';

const TEST_ID = 'AAAA0000-0000-4000-8000-000000000001';
const A = 'AAAA0000-0000-4000-8000-0000000000A0';
const B = 'AAAA0000-0000-4000-8000-0000000000B0';
const PRIMARY = 'AAAA0000-0000-4000-8000-0000000000F1';
const BOUNCE = 'AAAA0000-0000-4000-8000-0000000000F2';
const DAY = 86_400_000;
const START = Date.UTC(2027, 1, 1, 12);

const TEST: SplitTestRow = {
    ID: TEST_ID, Name: 'Hero CTA', Slug: 'hero-cta', Status: 'Running', TargetKind: 'Page', PartitionStrategy: 'Thompson Sampling',
    MinSampleSizePerVariant: 1000, ConfidenceThreshold: 0.95, AttributionWindowHours: 168, StartedAt: new Date(START), EndedAt: null, WinnerVariantID: null,
};
const VARIANTS: SplitTestVariantRow[] = [
    { ID: B, SplitTestID: TEST_ID, VariantKey: 'B', Name: 'Save my seat', IsControl: false, IsHoldout: false, TrafficWeight: 66, AlphaPrior: null, BetaPrior: null },
    { ID: A, SplitTestID: TEST_ID, VariantKey: 'A', Name: 'Reserve', IsControl: true, IsHoldout: false, TrafficWeight: 34, AlphaPrior: null, BetaPrior: null },
];
const GOALS: SplitTestGoalRow[] = [
    { ID: PRIMARY, SplitTestID: TEST_ID, Name: 'Form Submit', GoalRole: 'Primary', GoalKind: 'Engagement Event', Direction: 'Maximize', GuardrailKillThreshold: null, ConfigurationObject: { EventType: 'Form Submit', Channel: 'Web' } },
    { ID: BOUNCE, SplitTestID: TEST_ID, Name: 'Bounce rate', GoalRole: 'Guardrail', GoalKind: 'Engagement Event', Direction: 'Minimize', GuardrailKillThreshold: 0.65, ConfigurationObject: { EventType: 'Custom', Channel: 'Web' } },
];

function visitorID(arm: string, i: number): string {
    return `${arm === A ? 'A' : 'B'}${String(i).padStart(7, '0')}-0000-4000-8000-000000000000`;
}

/** n assignments per arm, all exposed on day (i % 5), the first `conv` converting a day later. */
function world(nA: number, convA: number, nB: number, convB: number): Pick<SplitTestAnalyticsInput, 'Assignments' | 'Events'> {
    const assignments: SplitTestAssignmentRow[] = [];
    const events: EngagementEventRow[] = [];
    for (const [arm, n, conv] of [[A, nA, convA], [B, nB, convB]] as const) {
        for (let i = 0; i < n; i++) {
            const vid = visitorID(arm, i);
            const exposed = new Date(START + (i % 5) * DAY);
            assignments.push({ ID: `S${vid}`, SplitTestID: TEST_ID, SplitTestVariantID: arm, VisitorID: vid, PromotedFromVisitorID: null, SubjectKey: `visitor:${vid}`, AssignedAt: exposed, FirstExposedAt: exposed, ExposureCount: 1 });
            if (i < conv) {
                events.push({ ID: `E${vid}`, VisitorID: vid, EventType: 'Form Submit', Channel: 'Web', SourceEntityID: null, SourceRecordID: null, SplitTestID: TEST_ID, SplitTestVariantID: arm, IsMachineEvent: false, OccurredAt: new Date(exposed.getTime() + DAY) });
            }
        }
    }
    return { Assignments: assignments, Events: events };
}

function input(overrides: Partial<SplitTestAnalyticsInput> = {}): SplitTestAnalyticsInput {
    return { Test: TEST, Variants: VARIANTS, Goals: GOALS, Snapshots: [], Now: new Date(START + 9 * DAY), MonteCarloSamples: 4000, ...world(300, 27, 600, 81), ...overrides };
}

describe('EventMatchesGoal', () => {
    const base: EngagementEventRow = { ID: 'e', VisitorID: null, EventType: 'Form Submit', Channel: 'Web', SourceEntityID: null, SourceRecordID: null, SplitTestID: null, SplitTestVariantID: null, IsMachineEvent: false, OccurredAt: new Date() };
    it('matches EventType + Channel and rejects other channels / types', () => {
        expect(EventMatchesGoal(base, GOALS[0])).toBe(true);
        expect(EventMatchesGoal({ ...base, Channel: 'Email' }, GOALS[0])).toBe(false);
        expect(EventMatchesGoal({ ...base, EventType: 'Page View' }, GOALS[0])).toBe(false);
    });
    it("defaults to 'Split Test Goal' and never counts exposures as conversions", () => {
        const goal: SplitTestGoalRow = { ...GOALS[0], ConfigurationObject: null };
        expect(EventMatchesGoal({ ...base, EventType: 'Split Test Goal' }, goal)).toBe(true);
        expect(EventMatchesGoal({ ...base, EventType: 'Split Test Expose' }, goal)).toBe(false);
    });
});

describe('ComputeSplitTestAnalytics — live', () => {
    it('counts assigned / exposed / converted per arm, control first', () => {
        const a = ComputeSplitTestAnalytics(input());
        expect(a.Source).toBe('live');
        expect(a.Variants.map((v) => v.VariantKey)).toEqual(['A', 'B']);
        const [ctl, trt] = a.Variants;
        expect([ctl.Assigned, ctl.Exposed, ctl.Conversions]).toEqual([300, 300, 27]);
        expect([trt.Assigned, trt.Exposed, trt.Conversions]).toEqual([600, 600, 81]);
        expect(ctl.ConversionRate).toBeCloseTo(0.09, 6);
        expect(trt.LiftVsControl).toBeCloseTo(0.5, 6);
        expect(ctl.TrafficShare).toBeCloseTo(0.34, 6);
        expect(a.TotalAssigned).toBe(900);
    });

    it('is deterministic and produces sane Bayesian + frequentist statistics', () => {
        const first = ComputeSplitTestAnalytics(input());
        const second = ComputeSplitTestAnalytics(input());
        expect(second.ProbChallengerBeatsControl).toBe(first.ProbChallengerBeatsControl);
        expect(first.ProbChallengerBeatsControl).toBeGreaterThan(0.95);
        const trt = first.Variants[1];
        expect(trt.CredibleLow).toBeLessThan(trt.ConversionRate);
        expect(trt.CredibleHigh).toBeGreaterThan(trt.ConversionRate);
        expect((trt.ProbBeatBest ?? 0) + (first.Variants[0].ProbBeatBest ?? 0)).toBeCloseTo(1, 6);
        expect(trt.PValue).toBeCloseTo(0.0502, 3); // pooled z = 0.045 / sqrt(0.12·0.88·(1/300+1/600)) ≈ 1.958
        expect(first.Variants[0].PValue).toBeNull();
        expect(first.RecommendedWinner?.VariantKey).toBe('B');
        expect(first.InBurnIn).toBe(true); // 300 exposed < 1000 MinSampleSizePerVariant
    });

    it('excludes machine events, events outside the attribution window, and events from unexposed subjects', () => {
        const w = world(10, 0, 10, 0);
        const vid = w.Assignments[0].VisitorID ?? '';
        const exposedAt = (w.Assignments[0].FirstExposedAt as Date).getTime();
        const ev = (extra: Partial<EngagementEventRow>): EngagementEventRow => ({ ID: crypto.randomUUID(), VisitorID: vid, EventType: 'Form Submit', Channel: 'Web', SourceEntityID: null, SourceRecordID: null, SplitTestID: TEST_ID, SplitTestVariantID: A, IsMachineEvent: false, OccurredAt: new Date(exposedAt + 1000), ...extra });
        w.Events.push(ev({ IsMachineEvent: true }), ev({ OccurredAt: new Date(exposedAt + 8 * DAY) }), ev({ OccurredAt: new Date(exposedAt - 1000) }));
        w.Assignments[1].FirstExposedAt = null;
        w.Assignments[1].ExposureCount = 0;
        w.Events.push(ev({ VisitorID: w.Assignments[1].VisitorID }));
        const a = ComputeSplitTestAnalytics(input(w));
        expect(a.Variants[0].Conversions).toBe(0);
        expect(a.Variants[0].Exposed).toBe(9);
        expect(a.ExcludedMachineEventCount).toBe(1);
    });

    it('builds a multi-day cumulative series ending at the converged rate', () => {
        const a = ComputeSplitTestAnalytics(input());
        expect(a.Series.Days.length).toBe(10);
        expect(a.Series.Days[0]).toBe('2027-02-01');
        const b = a.Series.Lines.find((l) => l.VariantKey === 'B');
        expect(b?.Rates.at(-1)).toBeCloseTo(81 / 600, 6);
        expect(a.DayNumber).toBe(10);
    });

    it('evaluates guardrails against their kill threshold with the min-sample floor', () => {
        const w = world(200, 0, 200, 0);
        w.Assignments.forEach((as, i) => {
            if (UUIDsEqual(as.SplitTestVariantID, B) && i % 10 < 7) {
                w.Events.push({ ID: `G${i}`, VisitorID: as.VisitorID, EventType: 'Custom', Channel: 'Web', SourceEntityID: null, SourceRecordID: null, SplitTestID: TEST_ID, SplitTestVariantID: B, IsMachineEvent: false, OccurredAt: new Date((as.FirstExposedAt as Date).getTime() + 1000) });
            }
        });
        const a = ComputeSplitTestAnalytics(input(w));
        const bounce = a.Guardrails[0];
        expect(bounce.Status).toBe('Breached');
        expect(bounce.Arms.find((x) => x.VariantKey === 'B')?.Rate).toBeCloseTo(0.7, 6);
        expect(a.GuardrailsHealthy).toBe(false);
        const small = ComputeSplitTestAnalytics(input(world(20, 0, 20, 0)));
        expect(small.Guardrails[0].Status).toBe('Insufficient data');
    });
});

describe('ComputeSplitTestAnalytics — snapshots', () => {
    const snap = (variant: string, assigned: number, exposed: number, conv: number, at: number, pBest: number): SplitTestSnapshotRow => ({
        SplitTestID: TEST_ID, SplitTestVariantID: variant, SplitTestGoalID: PRIMARY, AssignedCount: assigned, ExposedCount: exposed, ConversionsCount: conv,
        ConversionRate: conv / exposed, BayesianProbBeatBest: pBest, FrequentistPValue: variant === B ? 0.012 : null, CredibleIntervalLow: 0.05, CredibleIntervalHigh: 0.2, SnapshotAt: new Date(at),
    });
    it('prefers the latest snapshot per arm and keeps persisted statistics', () => {
        const snapshots = [snap(A, 1, 1, 0, START, 0.5), snap(B, 1, 1, 0, START, 0.5), snap(A, 400, 380, 30, START + DAY, 0.03), snap(B, 800, 760, 99, START + DAY, 0.97)];
        expect(LatestSnapshotsForGoal(snapshots, PRIMARY).Get(B)?.AssignedCount).toBe(800);
        const a = ComputeSplitTestAnalytics(input({ Snapshots: snapshots }));
        expect(a.Source).toBe('snapshot');
        expect(a.SnapshotAt?.getTime()).toBe(START + DAY);
        expect(a.Variants[1].Assigned).toBe(800);
        expect(a.Variants[1].ProbBeatBest).toBe(0.97);
        expect(a.Variants[1].PValue).toBe(0.012);
        expect(a.Series.Days.length).toBeGreaterThan(0); // the chart still uses live rows
    });
    it('falls back to live counts when an arm has no snapshot', () => {
        const a = ComputeSplitTestAnalytics(input({ Snapshots: [snap(B, 800, 760, 99, START, 0.97)] }));
        expect(a.Source).toBe('live');
    });
});

describe('helpers', () => {
    it('TwoProportionPValue handles empty arms and identical rates', () => {
        expect(TwoProportionPValue(1, 0, 1, 10)).toBeNull();
        expect(TwoProportionPValue(5, 50, 5, 50)).toBeCloseTo(1, 6);
    });
    it('TestDayNumber is 1-based and null before start', () => {
        expect(TestDayNumber({ ...TEST, StartedAt: null }, new Date())).toBeNull();
        expect(TestDayNumber(TEST, new Date(START + 1000))).toBe(1);
    });
    it('BuildCumulativeSeries returns an empty series without exposures', () => {
        expect(BuildCumulativeSeries(VARIANTS, new UUIDMap(), null, START)).toEqual({ Days: [], Lines: [] });
    });
    it('returns an empty result when the test has no primary goal', () => {
        const a = ComputeSplitTestAnalytics(input({ Goals: [GOALS[1]] }));
        expect(a.Source).toBe('none');
        expect(a.Variants).toEqual([]);
    });
});

describe('ComputeSplitTestAnalytics — unsupported goal kinds', () => {
    it.each(['Manual', 'Comms Activity', 'Entity Condition'] as const)('never infers %s conversions from engagement events and recommends no winner', (kind) => {
        const goals: SplitTestGoalRow[] = [{ ...GOALS[0], GoalKind: kind }, GOALS[1]];
        const a = ComputeSplitTestAnalytics(input({ Goals: goals }));
        expect(GoalSupportsLiveConversions(goals[0])).toBe(false);
        expect(a.Variants.map((v) => v.Conversions)).toEqual([0, 0]);
        expect(a.Variants.map((v) => v.Exposed)).toEqual([300, 600]); // exposure is still real
        expect(a.TotalConversions).toBe(0);
        expect(a.RecommendedWinner).toBeNull();
        expect(a.ProbChallengerBeatsControl).toBeNull();
        expect(a.Variants.every((v) => v.ProbBeatBest == null && v.CredibleLow == null && v.PValue == null)).toBe(true);
        expect(a.Series).toEqual({ Days: [], Lines: [] });
        expect(a.DataNote).toContain(`Snapshot required for ${kind} goals`);
    });

    it('still uses complete snapshots for a non-event goal', () => {
        const goals: SplitTestGoalRow[] = [{ ...GOALS[0], GoalKind: 'Manual' }];
        const snap = (variant: string, conv: number, pBest: number): SplitTestSnapshotRow => ({
            SplitTestID: TEST_ID, SplitTestVariantID: variant, SplitTestGoalID: PRIMARY, AssignedCount: 400, ExposedCount: 400, ConversionsCount: conv,
            ConversionRate: conv / 400, BayesianProbBeatBest: pBest, FrequentistPValue: null, CredibleIntervalLow: 0.05, CredibleIntervalHigh: 0.2, SnapshotAt: new Date(START),
        });
        const a = ComputeSplitTestAnalytics(input({ Goals: goals, Snapshots: [snap(A, 20, 0.02), snap(B, 60, 0.98)] }));
        expect(a.Source).toBe('snapshot');
        expect(a.DataNote).toBeNull();
        expect(a.TotalConversions).toBe(80);
        expect(a.RecommendedWinner?.VariantKey).toBe('B');
    });

    it('keeps engagement-event goals (and stubs without a GoalKind) on live inference', () => {
        expect(GoalSupportsLiveConversions({ GoalKind: 'Engagement Event' })).toBe(true);
        expect(GoalSupportsLiveConversions({})).toBe(true);
        expect(GoalSupportsLiveConversions({ GoalKind: null })).toBe(true);
        expect(ComputeSplitTestAnalytics(input()).DataNote).toBeNull();
    });
});

describe('ComputeSplitTestAnalytics — exposure guard', () => {
    const C = 'AAAA0000-0000-4000-8000-0000000000C0';
    const withC: SplitTestVariantRow[] = [...VARIANTS, { ID: C, SplitTestID: TEST_ID, VariantKey: 'C', Name: 'Unseen', IsControl: false, IsHoldout: false, TrafficWeight: 10, AlphaPrior: 50, BetaPrior: 1 }];

    it('never recommends an unexposed challenger, even when its prior dominates P(best)', () => {
        // C has no assignments at all, but a Beta(50, 1) prior makes its posterior P(best) ≈ 1.
        const a = ComputeSplitTestAnalytics(input({ Variants: withC }));
        const c = a.Variants.find((v) => v.VariantKey === 'C');
        expect(c?.Exposed).toBe(0);
        expect(c?.ProbBeatBest ?? 0).toBeGreaterThan(TEST.ConfidenceThreshold);
        expect(a.RecommendedWinner).toBeNull();
    });

    it('recommends nothing while the control is unexposed', () => {
        const w = world(300, 0, 600, 81);
        for (const as of w.Assignments) {
            if (UUIDsEqual(as.SplitTestVariantID, A)) {
                as.FirstExposedAt = null;
                as.ExposureCount = 0;
            }
        }
        const a = ComputeSplitTestAnalytics(input(w));
        expect(a.Variants[0].Exposed).toBe(0);
        expect(a.RecommendedWinner).toBeNull();
    });
});

// ── Bayesian decision statistics + arm elimination ───────────────────────────────────────────

const C = 'AAAA0000-0000-4000-8000-0000000000C0';
const H = 'AAAA0000-0000-4000-8000-0000000000D0';

function eliminatedConfig(reason: 'manual' | 'bayesian_prob_below_threshold' = 'bayesian_prob_below_threshold', extra: Record<string, unknown> = {}): string {
    return JSON.stringify({ Eliminated: true, EliminatedAt: '2027-02-05T00:00:00.000Z', EliminationReason: reason, EliminationProbBeatBest: 0.004, PreviousTrafficWeight: 20, ...extra });
}

function decimals(value: number): number {
    return (String(value).split('.')[1] ?? '').length;
}

describe('ComputeSplitTestAnalytics — expected loss', () => {
    it('gives the likely winner the lower expected loss (Maximize), rounded to 6 decimals', () => {
        const a = ComputeSplitTestAnalytics(input());
        const [ctl, trt] = a.Variants;
        expect(trt.ExpectedLoss).not.toBeNull();
        expect(ctl.ExpectedLoss).not.toBeNull();
        expect(trt.ExpectedLoss ?? 1).toBeLessThan(ctl.ExpectedLoss ?? 0);
        expect(trt.ExpectedLoss ?? -1).toBeGreaterThanOrEqual(0);
        expect(decimals(ctl.ExpectedLoss ?? 0)).toBeLessThanOrEqual(6);
        // Control is ~4.5 points behind, so its expected loss is near that gap.
        expect(ctl.ExpectedLoss ?? 0).toBeGreaterThan(0.03);
    });

    it('inverts for a Minimize goal (the lower rate is the better arm)', () => {
        const goals: SplitTestGoalRow[] = [{ ...GOALS[0], Direction: 'Minimize' }];
        const a = ComputeSplitTestAnalytics(input({ Goals: goals }));
        const [ctl, trt] = a.Variants;
        expect(ctl.ExpectedLoss ?? 1).toBeLessThan(trt.ExpectedLoss ?? 0);
    });

    it('is exactly 0 when only one arm is active', () => {
        const a = ComputeSplitTestAnalytics(input({ Variants: [VARIANTS[1]] }));
        expect(a.Variants).toHaveLength(1);
        expect(a.Variants[0].ExpectedLoss).toBe(0);
        expect(a.ValueRemaining).toBeNull();
    });

    it('is ≈0 for an overwhelming winner', () => {
        const a = ComputeSplitTestAnalytics(input(world(2000, 100, 2000, 400)));
        expect(a.Variants[1].ExpectedLoss ?? 1).toBeLessThan(1e-4);
    });

    it('is null for holdout and eliminated arms', () => {
        const variants: SplitTestVariantRow[] = [
            ...VARIANTS,
            { ID: C, SplitTestID: TEST_ID, VariantKey: 'C', Name: 'Dropped', IsControl: false, IsHoldout: false, TrafficWeight: 0, AlphaPrior: null, BetaPrior: null, Configuration: eliminatedConfig('manual') },
            { ID: H, SplitTestID: TEST_ID, VariantKey: 'H', Name: 'Holdout', IsControl: false, IsHoldout: true, TrafficWeight: 0, AlphaPrior: null, BetaPrior: null },
        ];
        const a = ComputeSplitTestAnalytics(input({ Variants: variants }));
        expect(a.Variants.find((v) => v.VariantKey === 'C')?.ExpectedLoss).toBeNull();
        expect(a.Variants.find((v) => v.VariantKey === 'H')?.ExpectedLoss).toBeNull();
    });
});

describe('ComputeSplitTestAnalytics — value remaining + ROPE', () => {
    it('reports a non-negative 95th-percentile value remaining with ≥ 2 exposed active arms', () => {
        const a = ComputeSplitTestAnalytics(input());
        expect(a.ValueRemaining).not.toBeNull();
        expect(a.ValueRemaining ?? -1).toBeGreaterThanOrEqual(0);
        expect(decimals(a.ValueRemaining ?? 0)).toBeLessThanOrEqual(6);
    });

    it('is null with fewer than two exposed active arms', () => {
        const a = ComputeSplitTestAnalytics(input(world(300, 27, 0, 0)));
        expect(a.ValueRemaining).toBeNull();
    });

    it('leaves ROPE metrics null when no RopeHalfWidth is configured', () => {
        const a = ComputeSplitTestAnalytics(input());
        expect(a.RopeHalfWidth).toBeNull();
        expect(a.ProbInROPE).toBeNull();
        expect(a.ProbInROPEVsControl).toBeNull();
    });

    it('is high for identical posteriors and low for well-separated ones', () => {
        const same = ComputeSplitTestAnalytics(input({ Test: { ...TEST, Configuration: JSON.stringify({ RopeHalfWidth: 0.05 }) }, ...world(500, 50, 500, 50) }));
        expect(same.RopeHalfWidth).toBe(0.05);
        expect(same.ProbInROPE ?? 0).toBeGreaterThan(0.9);
        const apart = ComputeSplitTestAnalytics(input({ Test: { ...TEST, Configuration: JSON.stringify({ RopeHalfWidth: 0.005 }) }, ...world(2000, 100, 2000, 400) }));
        expect(apart.ProbInROPE ?? 1).toBeLessThan(0.05);
    });

    it('compares the leader with the control, and is null when the control leads', () => {
        const config = JSON.stringify({ Custom: { RopeHalfWidth: 0.02 } });
        const trtLeads = ComputeSplitTestAnalytics(input({ Test: { ...TEST, Configuration: config } }));
        expect(trtLeads.ProbInROPEVsControl).not.toBeNull();
        // Two arms: the runner-up is the control, so both ROPE numbers coincide.
        expect(trtLeads.ProbInROPEVsControl).toBe(trtLeads.ProbInROPE);
        const ctlLeads = ComputeSplitTestAnalytics(input({ Test: { ...TEST, Configuration: config }, ...world(500, 100, 500, 10) }));
        expect(ctlLeads.ProbInROPE).not.toBeNull();
        expect(ctlLeads.ProbInROPEVsControl).toBeNull();
    });

    it('surfaces the configured bandit algorithm', () => {
        const a = ComputeSplitTestAnalytics(input({ Test: { ...TEST, Configuration: JSON.stringify({ BanditAlgorithm: 'Top-Two Thompson Sampling' }) } }));
        expect(a.BanditAlgorithm).toBe('Top-Two Thompson Sampling');
    });
});

describe('ComputeSplitTestAnalytics — eliminated arms', () => {
    const withC = (config: string | null): SplitTestVariantRow[] => [
        ...VARIANTS,
        { ID: C, SplitTestID: TEST_ID, VariantKey: 'C', Name: 'Prior darling', IsControl: false, IsHoldout: false, TrafficWeight: 0, AlphaPrior: 50, BetaPrior: 1, Configuration: config },
    ];

    it('excludes an eliminated arm from P(best) competition and reports its elimination state', () => {
        const active = ComputeSplitTestAnalytics(input({ Variants: withC(null) }));
        expect(active.Variants.find((v) => v.VariantKey === 'C')?.ProbBeatBest ?? 0).toBeGreaterThan(0.9); // the Beta(50,1) prior dominates
        const a = ComputeSplitTestAnalytics(input({ Variants: withC(eliminatedConfig()) }));
        const c = a.Variants.find((v) => v.VariantKey === 'C');
        expect(c?.Eliminated).toBe(true);
        expect(c?.EliminationReason).toBe('bayesian_prob_below_threshold');
        expect(c?.EliminatedAt).toBe('2027-02-05T00:00:00.000Z');
        expect(c?.EliminationProbBeatBest).toBe(0.004);
        expect(c?.ProbBeatBest).toBeNull();
        const sum = a.Variants.filter((v) => !v.Eliminated).reduce((s, v) => s + (v.ProbBeatBest ?? 0), 0);
        expect(sum).toBeCloseTo(1, 6);
        expect(a.ChallengerKey).toBe('B');
        expect(a.MinExposedPerArm).toBe(300); // C's zero exposure no longer drags burn-in
    });

    it('does not change the other arms\' draws (same deterministic posteriors)', () => {
        const base = ComputeSplitTestAnalytics(input({ Variants: withC(eliminatedConfig()) }));
        const again = ComputeSplitTestAnalytics(input({ Variants: withC(eliminatedConfig()) }));
        expect(again.Variants.map((v) => v.ExpectedLoss)).toEqual(base.Variants.map((v) => v.ExpectedLoss));
    });
});

describe('ComputeSplitTestAnalytics — expected-loss winner', () => {
    it('recommends the unique challenger under ExpectedLossThreshold when the confidence threshold is out of reach', () => {
        // Every active arm has reached MinSampleSizePerVariant (300 / 600 exposed) — the server's gate.
        const strict: SplitTestRow = { ...TEST, ConfidenceThreshold: 0.9999, MinSampleSizePerVariant: 300 };
        expect(ComputeSplitTestAnalytics(input({ Test: strict })).RecommendedWinner).toBeNull();
        const withLoss: SplitTestRow = { ...strict, Configuration: JSON.stringify({ ExpectedLossThreshold: 0.01 }) };
        const a = ComputeSplitTestAnalytics(input({ Test: withLoss }));
        expect(a.Variants[1].ExpectedLoss ?? 1).toBeLessThanOrEqual(0.01);
        expect(a.RecommendedWinner?.VariantKey).toBe('B');
        // Below MinSampleSizePerVariant the expected-loss rule never fires (server parity).
        const gated = ComputeSplitTestAnalytics(input({ Test: { ...withLoss, MinSampleSizePerVariant: 1000 } }));
        expect(gated.RecommendedWinner).toBeNull();
    });

    it('never recommends a higher-loss challenger over control (control wins → no recommendation)', () => {
        const Test: SplitTestRow = { ...TEST, Configuration: JSON.stringify({ ExpectedLossThreshold: 0.01 }) };
        const a = ComputeSplitTestAnalytics(input({ Test, ...world(1000, 101, 1000, 100) }));
        const control = a.Variants.find((v) => v.VariantKey === 'A');
        const treatment = a.Variants.find((v) => v.VariantKey === 'B');
        expect(control?.ExpectedLoss ?? 1).toBeLessThan(treatment?.ExpectedLoss ?? 0);
        expect(a.RecommendedWinner).toBeNull();
    });

    it('compares FULL-PRECISION loss, so a positive sub-1e-6 loss never clears a zero threshold', () => {
        const zero: SplitTestRow = { ...TEST, ConfidenceThreshold: 0.9999, Configuration: JSON.stringify({ ExpectedLossThreshold: 0 }) };
        const a = ComputeSplitTestAnalytics(input({ Test: zero, ...world(1000, 1, 1000, 12), MonteCarloSamples: 10_000 }));
        expect(a.RecommendedWinner).toBeNull();
        const loose: SplitTestRow = { ...zero, Configuration: JSON.stringify({ ExpectedLossThreshold: 0.001 }) };
        expect(ComputeSplitTestAnalytics(input({ Test: loose, ...world(1000, 1, 1000, 12), MonteCarloSamples: 10_000 })).RecommendedWinner?.VariantKey).toBe('B');
    });

    it('never recommends through expected loss while the control is unexposed', () => {
        const w = world(300, 0, 600, 81);
        for (const as of w.Assignments) {
            if (UUIDsEqual(as.SplitTestVariantID, A)) {
                as.FirstExposedAt = null;
                as.ExposureCount = 0;
            }
        }
        const test: SplitTestRow = { ...TEST, ConfidenceThreshold: 0.9999, Configuration: JSON.stringify({ ExpectedLossThreshold: 1 }) };
        expect(ComputeSplitTestAnalytics(input({ Test: test, ...w })).RecommendedWinner).toBeNull();
    });
});

describe('ParseVariantEliminationState / ParseSplitTestDecisionConfig', () => {
    it('reads top-level elimination keys', () => {
        const s = ParseVariantEliminationState(eliminatedConfig('manual'));
        expect(s).toEqual({ Eliminated: true, EliminatedAt: '2027-02-05T00:00:00.000Z', EliminationReason: 'manual', EliminationProbBeatBest: 0.004, PreviousTrafficWeight: 20 });
    });

    it('falls back to Custom.* when top-level Eliminated is absent', () => {
        const s = ParseVariantEliminationState(JSON.stringify({ Payload: { x: 1 }, Custom: { Eliminated: true, EliminationReason: 'bayesian_prob_below_threshold', PreviousTrafficWeight: 5 } }));
        expect(s.Eliminated).toBe(true);
        expect(s.EliminationReason).toBe('bayesian_prob_below_threshold');
        expect(s.PreviousTrafficWeight).toBe(5);
        expect(s.EliminatedAt).toBeNull();
    });

    it('treats empty, malformed, non-object and falsy configs as active', () => {
        for (const raw of [null, undefined, '', '   ', '{not json', '[1,2]', '"x"', JSON.stringify({ Eliminated: false }), JSON.stringify({ Eliminated: 'true' })]) {
            expect(ParseVariantEliminationState(raw).Eliminated).toBe(false);
        }
        expect(ParseVariantEliminationState(JSON.stringify({ Eliminated: true, EliminationReason: 'bogus' })).EliminationReason).toBeNull();
    });

    it('parses decision settings (top level wins over Custom) and nulls out-of-range values', () => {
        const c = ParseSplitTestDecisionConfig(JSON.stringify({ RopeHalfWidth: 0.01, AutoEliminateThreshold: 0.02, Custom: { RopeHalfWidth: 0.5, ExpectedLossThreshold: 0.001, BanditAlgorithm: 'Softmax' } }));
        expect(c).toEqual({ RopeHalfWidth: 0.01, BanditAlgorithm: 'Softmax', AutoEliminateThreshold: 0.02, ExpectedLossThreshold: 0.001 });
        const bad = ParseSplitTestDecisionConfig(JSON.stringify({ RopeHalfWidth: 0, AutoEliminateThreshold: 1, ExpectedLossThreshold: -1, BanditAlgorithm: 'Coin Flip' }));
        expect(bad).toEqual({ RopeHalfWidth: null, BanditAlgorithm: null, AutoEliminateThreshold: null, ExpectedLossThreshold: null });
        expect(ParseSplitTestDecisionConfig('{oops')).toEqual(bad);
        expect(ParseSplitTestDecisionConfig(JSON.stringify({ ExpectedLossThreshold: 0 })).ExpectedLossThreshold).toBe(0);
    });
});

describe('ComputeDropVariantUpdates / ComputeRestoreVariantUpdates', () => {
    const NOW = new Date('2027-02-10T12:00:00.000Z');
    type Row = Pick<SplitTestVariantRow, 'ID' | 'IsHoldout' | 'TrafficWeight' | 'Configuration'>;
    const arms = (): Row[] => [
        { ID: A, IsHoldout: false, TrafficWeight: 50, Configuration: null },
        { ID: B, IsHoldout: false, TrafficWeight: 30, Configuration: JSON.stringify({ Payload: { headline: 'Save my seat' } }) },
        { ID: C, IsHoldout: false, TrafficWeight: 20, Configuration: JSON.stringify({ TemplateID: 'T-1', Custom: { Tone: 'warm' } }) },
        { ID: H, IsHoldout: true, TrafficWeight: 10, Configuration: null },
    ];
    const weightOf = (plans: ReturnType<typeof ComputeDropVariantUpdates>, id: string): number | undefined => plans.find((p) => UUIDsEqual(p.VariantID, id))?.TrafficWeight;
    /** Applies drop/restore plans to rows the way the L3 host writes them to entities. */
    const apply = (rows: Row[], plans: ReturnType<typeof ComputeDropVariantUpdates>): Row[] =>
        rows.map((v) => {
            const plan = plans.find((p) => UUIDsEqual(p.VariantID, v.ID));
            return plan ? { ...v, TrafficWeight: plan.TrafficWeight, Configuration: plan.ConfigurationChanged ? (plan.Configuration ?? null) : v.Configuration } : v;
        });

    it('drops an arm: weight → 0, elimination merged into its config, weight redistributed proportionally', () => {
        const plans = ComputeDropVariantUpdates(arms(), C, NOW, 0.031);
        expect(UUIDsEqual(plans[0].VariantID, C)).toBe(true);
        expect(plans[0].TrafficWeight).toBe(0);
        expect(plans[0].ConfigurationChanged).toBe(true);
        const config = JSON.parse(plans[0].Configuration ?? '{}');
        expect(config).toEqual({ TemplateID: 'T-1', Custom: { Tone: 'warm' }, Eliminated: true, EliminatedAt: NOW.toISOString(), EliminationReason: 'manual', EliminationProbBeatBest: 0.031, PreviousTrafficWeight: 20 });
        expect(weightOf(plans, A)).toBe(62.5); // 50 + 20 × 50/80
        expect(weightOf(plans, B)).toBe(37.5); // 30 + 20 × 30/80
        expect(plans.find((p) => UUIDsEqual(p.VariantID, H))).toBeUndefined(); // holdouts never touched
        expect(plans.filter((p) => !p.ConfigurationChanged).every((p) => p.Configuration === undefined)).toBe(true);
    });

    it('rounds to 4 decimals and keeps the total exact', () => {
        const rows: Row[] = [
            { ID: A, IsHoldout: false, TrafficWeight: 1, Configuration: null },
            { ID: B, IsHoldout: false, TrafficWeight: 1, Configuration: null },
            { ID: C, IsHoldout: false, TrafficWeight: 1, Configuration: null },
        ];
        const plans = ComputeDropVariantUpdates(rows, A, NOW, null);
        const b = weightOf(plans, B) ?? 0;
        const c = weightOf(plans, C) ?? 0;
        expect(b + c).toBeCloseTo(3, 10);
        expect(decimals(b)).toBeLessThanOrEqual(4);
        expect(decimals(c)).toBeLessThanOrEqual(4);
    });

    it('splits equally when the survivors all weigh 0', () => {
        const rows: Row[] = [
            { ID: A, IsHoldout: false, TrafficWeight: 10, Configuration: null },
            { ID: B, IsHoldout: false, TrafficWeight: 0, Configuration: null },
            { ID: C, IsHoldout: false, TrafficWeight: 0, Configuration: null },
        ];
        const plans = ComputeDropVariantUpdates(rows, A, NOW, null);
        expect([weightOf(plans, B), weightOf(plans, C)]).toEqual([5, 5]);
    });

    it('ignores already-eliminated arms when redistributing', () => {
        const rows = arms();
        rows[2] = { ...rows[2], TrafficWeight: 0, Configuration: eliminatedConfig() };
        const plans = ComputeDropVariantUpdates(rows, B, NOW, null);
        expect(weightOf(plans, A)).toBe(80);
        expect(plans.find((p) => UUIDsEqual(p.VariantID, C))).toBeUndefined();
    });

    it('refuses holdouts, missing arms, already-eliminated arms and the last active arm', () => {
        expect(() => ComputeDropVariantUpdates(arms(), H, NOW, null)).toThrow(/holdout/);
        expect(() => ComputeDropVariantUpdates(arms(), 'AAAA0000-0000-4000-8000-0000000000FF', NOW, null)).toThrow(/not one of/);
        const rows = arms();
        rows[2] = { ...rows[2], Configuration: eliminatedConfig() };
        expect(() => ComputeDropVariantUpdates(rows, C, NOW, null)).toThrow(/already eliminated/);
        rows[1] = { ...rows[1], Configuration: eliminatedConfig() };
        expect(() => ComputeDropVariantUpdates(rows, A, NOW, null)).toThrow(/last active arm/);
    });

    it('restores an arm to its previous weight, scales the survivors to keep the budget, and clears only elimination keys', () => {
        const dropped = arms();
        const dropPlans = ComputeDropVariantUpdates(dropped, C, NOW, 0.031);
        const afterDrop: Row[] = dropped.map((v) => {
            const plan = dropPlans.find((p) => UUIDsEqual(p.VariantID, v.ID));
            return plan ? { ...v, TrafficWeight: plan.TrafficWeight, Configuration: plan.ConfigurationChanged ? (plan.Configuration ?? null) : v.Configuration } : v;
        });
        const plans = ComputeRestoreVariantUpdates(afterDrop, C);
        expect(UUIDsEqual(plans[0].VariantID, C)).toBe(true);
        expect(plans[0].TrafficWeight).toBe(20);
        expect(JSON.parse(plans[0].Configuration ?? 'null')).toEqual({ TemplateID: 'T-1', Custom: { Tone: 'warm' } });
        expect(weightOf(plans, A)).toBe(50); // 62.5 × 80/100
        expect(weightOf(plans, B)).toBe(30);
        expect((weightOf(plans, A) ?? 0) + (weightOf(plans, B) ?? 0) + plans[0].TrafficWeight).toBeCloseTo(100, 10);
    });

    it('restores a legacy Custom-stored elimination without deleting any Custom key (shadowed top-level)', () => {
        const custom = { Eliminated: true, EliminationReason: 'manual', PreviousTrafficWeight: 40 };
        const rows: Row[] = [
            { ID: A, IsHoldout: false, TrafficWeight: 60, Configuration: null },
            { ID: B, IsHoldout: false, TrafficWeight: 0, Configuration: JSON.stringify({ Custom: custom }) },
        ];
        const plans = ComputeRestoreVariantUpdates(rows, B);
        expect(JSON.parse(plans[0].Configuration ?? 'null')).toEqual({ Custom: custom, Eliminated: false });
        expect(ParseVariantEliminationState(plans[0].Configuration).Eliminated).toBe(false);
        expect(plans[0].TrafficWeight).toBe(40);
        expect(weightOf(plans, A)).toBe(20);
    });

    it('preserves colliding Custom keys across drop + restore', () => {
        const original = { Payload: { A: 1 }, Custom: { Eliminated: 'note', PreviousTrafficWeight: 'n/a' } };
        const rows: Row[] = [
            { ID: A, IsHoldout: false, TrafficWeight: 50, Configuration: null },
            { ID: B, IsHoldout: false, TrafficWeight: 50, Configuration: JSON.stringify(original) },
        ];
        const drop = ComputeDropVariantUpdates(rows, B, NOW, null);
        expect(JSON.parse(drop[0].Configuration ?? '{}')['Custom']).toEqual(original.Custom);
        const restore = ComputeRestoreVariantUpdates(apply(rows, drop), B);
        expect(JSON.parse(restore[0].Configuration ?? 'null')).toEqual(original);
    });

    it('targets an equal share of the active budget when PreviousTrafficWeight is missing or 0 (server parity)', () => {
        for (const config of [{ Eliminated: true }, { Eliminated: true, PreviousTrafficWeight: 0 }]) {
            const rows: Row[] = [
                { ID: A, IsHoldout: false, TrafficWeight: 30, Configuration: null },
                { ID: B, IsHoldout: false, TrafficWeight: 30, Configuration: null },
                { ID: C, IsHoldout: false, TrafficWeight: 0, Configuration: JSON.stringify(config) },
            ];
            const plans = ComputeRestoreVariantUpdates(rows, C);
            expect(plans[0].TrafficWeight).toBe(20);
            expect([weightOf(plans, A), weightOf(plans, B)]).toEqual([20, 20]);
        }
    });

    it('scales [previous, ...survivors] when PreviousTrafficWeight >= the active budget (server parity: 2 vs 1 → 0.6667 / 0.3333)', () => {
        const rows: Row[] = [
            { ID: A, IsHoldout: false, TrafficWeight: 1, Configuration: null },
            { ID: B, IsHoldout: false, TrafficWeight: 0, Configuration: JSON.stringify({ Eliminated: true, PreviousTrafficWeight: 2 }) },
        ];
        const plans = ComputeRestoreVariantUpdates(rows, B);
        expect(plans[0].TrafficWeight).toBe(0.6667);
        expect(weightOf(plans, A)).toBe(0.3333);
    });

    it('round-trips [50, 30, 20] exactly through drop + restore', () => {
        const rows: Row[] = [
            { ID: A, IsHoldout: false, TrafficWeight: 50, Configuration: null },
            { ID: B, IsHoldout: false, TrafficWeight: 30, Configuration: null },
            { ID: C, IsHoldout: false, TrafficWeight: 20, Configuration: null },
        ];
        const dropped = apply(rows, ComputeDropVariantUpdates(rows, C, NOW, null));
        const restored = apply(dropped, ComputeRestoreVariantUpdates(dropped, C));
        expect(restored.map((r) => r.TrafficWeight)).toEqual([50, 30, 20]);
        expect(restored[2].Configuration).toBeNull();
    });

    it('never starves the middle arm of a [0, 0, 0] (uniform hash) test across drop + restore', () => {
        const rows: Row[] = [A, B, C].map((ID) => ({ ID, IsHoldout: false, TrafficWeight: 0, Configuration: null }));
        const drop = ComputeDropVariantUpdates(rows, B, NOW, null);
        expect(ParseVariantEliminationState(drop[0].Configuration).PreviousTrafficWeight).toBe(33.3333);
        const dropped = apply(rows, drop);
        expect(dropped.map((r) => r.TrafficWeight)).toEqual([50, 0, 50]);
        const restored = apply(dropped, ComputeRestoreVariantUpdates(dropped, B)).map((r) => r.TrafficWeight);
        expect(restored[1]).toBe(33.3333);
        restored.forEach((w) => expect(w).toBeCloseTo(33.3333, 3));
        expect(restored.reduce((sum, w) => sum + Math.round(w * 10_000), 0)).toBe(1_000_000);
    });

    it('dropping 94 from [0, 1, 1, 4, 94] yields non-negative weights summing to exactly 100 (largest remainder)', () => {
        const ids = [A, B, C, H, 'AAAA0000-0000-4000-8000-0000000000E0'];
        const rows: Row[] = ids.map((ID, i) => ({ ID, IsHoldout: false, TrafficWeight: [0, 1, 1, 4, 94][i], Configuration: null }));
        const after = apply(rows, ComputeDropVariantUpdates(rows, ids[4], NOW, null)).map((r) => r.TrafficWeight);
        expect(after.every((w) => w >= 0)).toBe(true);
        expect(after.reduce((sum, w) => sum + Math.round(w * 10_000), 0)).toBe(1_000_000);
    });

    it('refuses to restore holdouts, missing arms and arms that are not eliminated', () => {
        expect(() => ComputeRestoreVariantUpdates(arms(), H)).toThrow(/holdout/);
        expect(() => ComputeRestoreVariantUpdates(arms(), 'AAAA0000-0000-4000-8000-0000000000FF')).toThrow(/not one of/);
        expect(() => ComputeRestoreVariantUpdates(arms(), A)).toThrow(/not eliminated/);
    });
});

describe('ComputeSplitTestAnalytics — review regressions (control identity, stale snapshots, eliminated history)', () => {
    const droppedControl = (): SplitTestVariantRow[] => VARIANTS.map((v) => (v.IsControl ? { ...v, Configuration: JSON.stringify({ Eliminated: true, EliminationReason: 'manual' }) } : v));

    it('never promotes a treatment to control when the control is dropped; control comparisons go null', () => {
        const Test: SplitTestRow = { ...TEST, Configuration: JSON.stringify({ RopeHalfWidth: 0.02 }) };
        const a = ComputeSplitTestAnalytics(input({ Test, Variants: droppedControl() }));
        expect(a.Variants.find((v) => v.VariantKey === 'B')?.IsControl).toBe(false);
        expect(a.Variants.find((v) => v.VariantKey === 'A')?.IsControl).toBe(true);
        expect(a.ProbChallengerBeatsControl).toBeNull();
        expect(a.ChallengerPValue).toBeNull();
        expect(a.ControlKey).toBeNull();
        expect(a.ProbInROPEVsControl).toBeNull();
        expect(a.Variants.find((v) => v.VariantKey === 'B')?.LiftVsControl).not.toBeNull(); // lift still vs the real control's history
    });

    it('recomputes P(best) for ALL active arms when snapshot membership is stale (restored arm)', () => {
        const at = new Date(START + 8 * DAY);
        const snap = (id: string, exposed: number, conv: number, prob: number | null): SplitTestSnapshotRow => ({
            SplitTestID: TEST_ID, SplitTestVariantID: id, SplitTestGoalID: PRIMARY, AssignedCount: exposed, ExposedCount: exposed, ConversionsCount: conv,
            ConversionRate: conv / exposed, BayesianProbBeatBest: prob, FrequentistPValue: null, CredibleIntervalLow: null, CredibleIntervalHigh: null, SnapshotAt: at,
        });
        // Taken while B was dropped: A holds P(best) = 1 and B none — but B is active again (and stronger).
        const a = ComputeSplitTestAnalytics(input({ Snapshots: [snap(A, 300, 27, 1), snap(B, 600, 81, null)] }));
        const pA = a.Variants.find((v) => v.VariantKey === 'A')?.ProbBeatBest ?? null;
        const pB = a.Variants.find((v) => v.VariantKey === 'B')?.ProbBeatBest ?? null;
        expect(a.Source).toBe('snapshot');
        expect(pA).not.toBe(1);
        expect(pB ?? 0).toBeGreaterThan(pA ?? 1);
        expect((pA ?? 0) + (pB ?? 0)).toBeCloseTo(1, 6);
    });

    it('keeps an eliminated arm\'s live history when it has no snapshot (never zeroed)', () => {
        const at = new Date(START + 8 * DAY);
        const variants = VARIANTS.map((v) => (v.IsControl ? v : { ...v, Configuration: JSON.stringify({ Eliminated: true, EliminationReason: 'manual' }) }));
        const controlSnap: SplitTestSnapshotRow = {
            SplitTestID: TEST_ID, SplitTestVariantID: A, SplitTestGoalID: PRIMARY, AssignedCount: 300, ExposedCount: 300, ConversionsCount: 27,
            ConversionRate: 0.09, BayesianProbBeatBest: 1, FrequentistPValue: null, CredibleIntervalLow: null, CredibleIntervalHigh: null, SnapshotAt: at,
        };
        const a = ComputeSplitTestAnalytics(input({ Variants: variants, Snapshots: [controlSnap] }));
        const b = a.Variants.find((v) => v.VariantKey === 'B');
        expect(a.Source).toBe('snapshot');
        expect(b?.Exposed).toBe(600);
        expect(b?.Conversions).toBe(81);
        expect(b?.ProbBeatBest).toBeNull();
    });
});
