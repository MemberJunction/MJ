/**
 * Tests for the pure split-test analytics (L0): live counting mirrors the server engine's goal
 * matching, snapshots win when every arm has one, statistics are deterministic, and guardrails /
 * burn-in / winner recommendation follow the test configuration.
 */
import { describe, expect, it } from 'vitest';
import {
    BuildCumulativeSeries,
    ComputeSplitTestAnalytics,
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
