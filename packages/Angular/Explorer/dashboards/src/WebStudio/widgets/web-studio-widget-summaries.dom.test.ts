import { describe, expect, it } from 'vitest';
import type { MJBrandKitEntity } from '@memberjunction/core-entities';
import type { GuardrailResult, SplitTestAnalytics, VariantMetrics } from '@memberjunction/ng-pages';
import {
    CountPagesByStatus,
    GuardrailStateOf,
    IsEvaluableGuardrailState,
    LeadingArmOf,
    ReferencedVisitorIDs,
    SummarizeBrandKits,
    SummarizeGuardrailKpi,
} from './web-studio-widget-summaries';

function arm(key: string, overrides: Partial<VariantMetrics> = {}): VariantMetrics {
    return {
        VariantID: `SV-${key}`, VariantKey: key, Name: `Variant ${key}`, IsControl: key === 'A', IsHoldout: false, TrafficWeight: 1, TrafficShare: 0.5,
        Assigned: 100, Exposed: 100, Conversions: 10, ConversionRate: 0.1, LiftVsControl: null, CredibleLow: 0.05, CredibleHigh: 0.15, ProbBeatBest: 0.5, PValue: null,
        ExpectedLoss: null, Eliminated: false, EliminationReason: null, EliminatedAt: null, EliminationProbBeatBest: null,
        ...overrides,
    };
}

function guardrail(status: GuardrailResult['Status']): GuardrailResult {
    return { GoalID: `G-${status}`, Name: status, Direction: 'Minimize', Threshold: 0.1, Status: status, Arms: [] };
}

function analytics(overrides: Partial<SplitTestAnalytics> = {}): SplitTestAnalytics {
    const variants = overrides.Variants ?? [arm('A', { ProbBeatBest: 0.2 }), arm('B', { ProbBeatBest: 0.8, Conversions: 20, ConversionRate: 0.2 })];
    return {
        TestID: 'T1', Source: 'live', SnapshotAt: null, PrimaryGoalID: 'G1', PrimaryGoalName: 'Signup', Variants: variants,
        TotalAssigned: 200, TotalExposed: 200, TotalConversions: 30, ProbChallengerBeatsControl: 0.8, ChallengerKey: 'B', ControlKey: 'A', ChallengerPValue: 0.04,
        RecommendedWinner: null, InBurnIn: false, MinExposedPerArm: 100, Guardrails: [], GuardrailsHealthy: true, Series: { Days: [], Lines: [] },
        ExcludedMachineEventCount: 0, DayNumber: 3, DataNote: null,
        ValueRemaining: null, ProbInROPE: null, ProbInROPEVsControl: null, RopeHalfWidth: null, BanditAlgorithm: null,
        ...overrides,
    };
}

describe('CountPagesByStatus', () => {
    it('counts published, draft and paused pages and ignores the rest', () => {
        expect(CountPagesByStatus([{ Status: 'Published' }, { Status: 'Draft' }, { Status: 'Published' }, { Status: 'Paused' }, { Status: 'Archived' }]))
            .toEqual({ Published: 2, Draft: 1, Paused: 1 });
    });
});

describe('SummarizeBrandKits', () => {
    it('keeps active kits only, default first then by name', () => {
        const kit = (ID: string, Name: string, IsDefault: boolean, Status: MJBrandKitEntity['Status']) => ({ ID, Name, IsDefault, Status, StyleObject: null, ConfigurationObject: null });
        const summary = SummarizeBrandKits([kit('K1', 'Zeta', false, 'Active'), kit('K2', 'Alpha', false, 'Inactive'), kit('K3', 'Mid', true, 'Active'), kit('K4', 'Beta', false, 'Active')], [], []);
        expect(summary.ActiveKitCount).toBe(3);
        expect(summary.Items.map(i => i.Name)).toEqual(['Mid', 'Beta', 'Zeta']);
    });
});

describe('GuardrailStateOf', () => {
    it('is insufficient when analytics are unavailable', () => {
        expect(GuardrailStateOf(null)).toBe('insufficient');
    });

    it('is unconfigured with no primary goal or no guardrails', () => {
        expect(GuardrailStateOf(analytics({ PrimaryGoalID: null, Guardrails: [guardrail('Within limit')] }))).toBe('unconfigured');
        expect(GuardrailStateOf(analytics({ Guardrails: [] }))).toBe('unconfigured');
    });

    it('is breached when any guardrail is breached', () => {
        expect(GuardrailStateOf(analytics({ Guardrails: [guardrail('Within limit'), guardrail('Breached')] }))).toBe('breached');
    });

    it('is insufficient when no guardrail has enough data, healthy when at least one is within limit', () => {
        expect(GuardrailStateOf(analytics({ Guardrails: [guardrail('Insufficient data')] }))).toBe('insufficient');
        expect(GuardrailStateOf(analytics({ Guardrails: [guardrail('Insufficient data'), guardrail('Within limit')] }))).toBe('healthy');
    });
});

describe('SummarizeGuardrailKpi', () => {
    it('counts only evaluable tests in the denominator', () => {
        expect(SummarizeGuardrailKpi(['healthy', 'breached', 'insufficient', 'unconfigured', 'healthy'])).toEqual({ HealthyCount: 2, EvaluableCount: 3 });
        expect(SummarizeGuardrailKpi(['insufficient', 'unconfigured'])).toEqual({ HealthyCount: 0, EvaluableCount: 0 });
        expect(IsEvaluableGuardrailState('insufficient')).toBe(false);
    });
});

describe('LeadingArmOf', () => {
    it('prefers the recommended winner', () => {
        const winner = arm('C');
        expect(LeadingArmOf(analytics({ RecommendedWinner: winner }))).toBe(winner);
    });

    it('headlines the strictly highest P(best)', () => {
        expect(LeadingArmOf(analytics())?.VariantKey).toBe('B');
    });

    it('suppresses the leader without analytics, a primary goal, or conversion data', () => {
        expect(LeadingArmOf(null)).toBeNull();
        expect(LeadingArmOf(analytics({ PrimaryGoalID: null }))).toBeNull();
        expect(LeadingArmOf(analytics({ DataNote: 'Snapshot required for Manual goals.' }))).toBeNull();
        expect(LeadingArmOf(analytics({ TotalConversions: 0 }))).toBeNull();
        expect(LeadingArmOf(analytics({ TotalExposed: 0 }))).toBeNull();
    });

    it('never headlines an eliminated arm', () => {
        const variants = [
            arm('A', { ProbBeatBest: null, ConversionRate: 0.1 }),
            arm('B', { ProbBeatBest: null, ConversionRate: 0.2 }),
            arm('X', { ProbBeatBest: null, ConversionRate: 0.9, Eliminated: true, EliminationReason: 'manual' }),
        ];
        expect(LeadingArmOf(analytics({ Variants: variants }))?.VariantKey).toBe('B');
    });

    it('suppresses the leader on a tie or when every score is zero', () => {
        const tie = [arm('A', { ProbBeatBest: 0.5 }), arm('B', { ProbBeatBest: 0.5 })];
        expect(LeadingArmOf(analytics({ Variants: tie }))).toBeNull();
        const zero = [arm('A', { ProbBeatBest: null, ConversionRate: 0 }), arm('B', { ProbBeatBest: null, ConversionRate: 0 })];
        expect(LeadingArmOf(analytics({ Variants: zero }))).toBeNull();
    });

    it('falls back to conversion rate when no arm has P(best), ignoring holdouts and unexposed arms', () => {
        const variants = [
            arm('A', { ProbBeatBest: null, ConversionRate: 0.1 }),
            arm('B', { ProbBeatBest: null, ConversionRate: 0.3 }),
            arm('H', { ProbBeatBest: null, ConversionRate: 0.9, IsHoldout: true }),
            arm('Z', { ProbBeatBest: null, ConversionRate: 0.9, Exposed: 0 }),
        ];
        expect(LeadingArmOf(analytics({ Variants: variants }))?.VariantKey).toBe('B');
    });
});

describe('ReferencedVisitorIDs', () => {
    it('returns distinct visitor IDs case-insensitively, skipping events without one', () => {
        expect(ReferencedVisitorIDs([{ VisitorID: 'ab-1' }, { VisitorID: null }, { VisitorID: 'AB-1' }, { VisitorID: 'cd-2' }])).toEqual(['ab-1', 'cd-2']);
    });
});
