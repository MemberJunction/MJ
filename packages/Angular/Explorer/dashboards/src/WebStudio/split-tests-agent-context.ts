/**
 * @fileoverview Pure, unit-testable agent context for the Web Studio "Split Tests" surface.
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * The Split Tests surface exposes ONLY read-only / navigational tools to the agent: refresh and
 * select a test. DELIBERATELY NOT exposed — these stay human-driven behind a confirm in the UI:
 * pausing / resuming a test, promoting a winner (changes live traffic for every visitor), killing a
 * test, and editing variants, weights or goals. The context carries aggregate statistics only —
 * never visitor identities or subject keys.
 */
import type { MJSplitTestEntity } from '@memberjunction/core-entities';
import type { SplitTestAnalytics } from '@memberjunction/ng-pages';
import { AddBoundedNames } from './web-studio-agent-helpers';

/** Snapshot of the Split Tests surface state. */
export interface SplitTestsAgentState {
    Tests: ReadonlyArray<Pick<MJSplitTestEntity, 'ID' | 'Name' | 'Slug' | 'Status'>>;
    SelectedTest: Pick<MJSplitTestEntity, 'ID' | 'Name' | 'Slug' | 'Status' | 'TargetKind' | 'PartitionStrategy'> | null;
    Analytics: SplitTestAnalytics | null;
    IsLoading: boolean;
}

/** Rounds a probability / rate to 4 decimals for the agent (enough precision, compact JSON). */
function round4(value: number | null): number | null {
    return value == null ? null : Math.round(value * 10_000) / 10_000;
}

/** Bounded, PII-free context passed to `SetAgentContext`. */
export function BuildSplitTestsAgentContext(state: SplitTestsAgentState): Record<string, unknown> {
    const a = state.Analytics;
    const context: Record<string, unknown> = {
        Surface: 'Split Tests',
        App: 'Web Studio',
        IsLoading: state.IsLoading,
        TotalTestCount: state.Tests.length,
        RunningTestCount: state.Tests.filter((t) => t.Status === 'Running').length,
        SelectedTestID: state.SelectedTest?.ID ?? null,
        SelectedTestName: state.SelectedTest?.Name ?? null,
        SelectedTestSlug: state.SelectedTest?.Slug ?? null,
        SelectedTestStatus: state.SelectedTest?.Status ?? null,
        TargetKind: state.SelectedTest?.TargetKind ?? null,
        PartitionStrategy: state.SelectedTest?.PartitionStrategy ?? null,
        DataSource: a?.Source ?? null,
        PrimaryGoal: a?.PrimaryGoalName ?? null,
        Assigned: a?.TotalAssigned ?? 0,
        Exposed: a?.TotalExposed ?? 0,
        Conversions: a?.TotalConversions ?? 0,
        ProbChallengerBeatsControl: round4(a?.ProbChallengerBeatsControl ?? null),
        RecommendedWinnerKey: a?.RecommendedWinner?.VariantKey ?? null,
        InBurnIn: a?.InBurnIn ?? false,
        GuardrailsHealthy: a?.GuardrailsHealthy ?? true,
        BreachedGuardrails: (a?.Guardrails ?? []).filter((g) => g.Status === 'Breached').map((g) => g.Name),
        DayNumber: a?.DayNumber ?? null,
        Variants: (a?.Variants ?? []).map((v) => ({
            Key: v.VariantKey, Name: v.Name, IsControl: v.IsControl, Exposed: v.Exposed, Conversions: v.Conversions,
            ConversionRate: round4(v.ConversionRate), LiftVsControl: round4(v.LiftVsControl), ProbBest: round4(v.ProbBeatBest),
        })),
    };
    AddBoundedNames(context, 'AvailableTestNames', state.Tests.map((t) => t.Name));
    return context;
}
