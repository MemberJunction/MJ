/**
 * @fileoverview Pure, unit-testable agent context for the Web Studio "Visitors" surface.
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * The Visitors surface exposes ONLY read-only tools to the agent: refresh, search the event stream,
 * filter by traffic class or identity, and pause/resume the (client-side) stream. DELIBERATELY NOT
 * exposed: erasing or merging visitors, changing consent, resolving identities, or enrolling visitors
 * anywhere. The context carries aggregate counts and active filters only — NEVER visitor names,
 * hashed keys, emails, IP-derived data, attribution URLs or enrichment profiles (visitor data is
 * personal data).
 */
import type { VisitorKpis, VisitorStreamFilters } from './visitors-view-model';

/** Snapshot of the Visitors surface state. */
export interface VisitorsAgentState {
    Kpis: VisitorKpis;
    Filters: VisitorStreamFilters;
    FilteredEventCount: number;
    IsPaused: boolean;
    IsLoading: boolean;
    HasSelectedVisitor: boolean;
    SelectedVisitorIdentity: string | null;
    SelectedVisitorConsent: string | null;
}

/** Aggregate-only context passed to `SetAgentContext`. */
export function BuildVisitorsAgentContext(state: VisitorsAgentState): Record<string, unknown> {
    const k = state.Kpis;
    return {
        Surface: 'Visitors',
        App: 'Web Studio',
        IsLoading: state.IsLoading,
        StreamPaused: state.IsPaused,
        VisitorCount: k.VisitorCount,
        IdentifiedVisitorCount: k.IdentifiedCount,
        VerifiedVisitorCount: k.VerifiedCount,
        SelfAssertedVisitorCount: k.SelfAssertedCount,
        EnrichmentInferredVisitorCount: k.EnrichmentInferredCount,
        EventCount: k.EventCount,
        MachineEventCount: k.MachineEventCount,
        MachineEventSharePct: Math.round(k.MachineEventShare * 1000) / 10,
        FilteredEventCount: state.FilteredEventCount,
        HasSearch: state.Filters.SearchText.trim().length > 0,
        EventTypeFilter: state.Filters.EventType,
        IdentityFilter: state.Filters.IdentityConfidence,
        TrafficFilter: state.Filters.Traffic,
        ChannelFilter: state.Filters.Channel,
        HasSelectedVisitor: state.HasSelectedVisitor,
        SelectedVisitorIdentity: state.SelectedVisitorIdentity,
        SelectedVisitorConsent: state.SelectedVisitorConsent,
    };
}
