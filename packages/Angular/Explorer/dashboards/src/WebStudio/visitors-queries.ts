/**
 * @fileoverview Pure `RunViewParams` builders + result parsers for the Web Studio "Visitors" surface.
 *
 * The guarantee is bounded CLIENT retrieval with server-side paging and counting: no query returns
 * more than one page of events, the visitors / users that page references, or the one inspected
 * visitor. The KPIs and breakdowns are `count_only` (no row payload) and are sent as their own
 * all-`count_only` `RunViews` batch, which `GenericDatabaseProvider.InternalRunViews` coalesces into
 * one SQL statement. The database still evaluates those counts and the search predicates
 * (`LOWER(col) LIKE`) over the tables — this module does not claim index-only plans.
 */
import type { RunViewParams, RunViewResult } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { BuildIDInFilter, StreamFilterSQL } from './visitors-filter-sql';
import { CONSENT_ORDER, EmptyVisitorCounts, IDENTITY_ORDER, StreamEventRow, VisitorCountSnapshot, VisitorStreamRawRow } from './visitors-view-model';

/** Event fields the stream reads (a `simple` projection). */
export const EVENT_FIELDS: Array<keyof StreamEventRow> = ['ID', 'VisitorID', 'EventType', 'Channel', 'SourceEntity', 'SourceRecordID', 'SplitTestVariantID', 'IsMachineEvent', 'OccurredAt', 'PageURL', 'UTMSource', 'UTMCampaign'];

/** Narrow visitor fields the stream needs to name + classify a row (no attribution / consent payload). */
export const VISITOR_STREAM_FIELDS: Array<keyof VisitorStreamRawRow> = ['ID', 'VisitorKeyHash', 'PrincipalEntity', 'PrincipalRecordID', 'IdentityConfidence', 'EnrichmentProfile', 'LastSeenAt'];

/** Newest first, with `ID` as a stable tiebreaker so pages never overlap or skip rows. */
export const STREAM_ORDER_BY = 'OccurredAt DESC, ID DESC';

/** Lookup entities cached by the surface (loaded once, reloaded on manual refresh). Their totals are unused. */
export const PAGE_LOOKUP_QUERY: RunViewParams = { EntityName: 'MJ: Pages', Fields: ['ID', 'Name', 'Slug', 'ParentPageID'], ResultType: 'simple', SkipTotalRowCount: true };
export const VARIANT_LOOKUP_QUERY: RunViewParams = { EntityName: 'MJ: Split Test Variants', Fields: ['ID', 'VariantKey', 'Name'], ResultType: 'simple', SkipTotalRowCount: true };

/**
 * The 10 `count_only` KPI + breakdown queries, in the order {@link ParseVisitorCounts} reads them:
 * total visitors, one per identity, one per consent state, total events, machine events. Send them
 * as their own `RunViews` call — an all-`count_only` batch runs as one SQL statement.
 */
export function BuildVisitorCountQueries(): RunViewParams[] {
    const visitors = (extraFilter?: string): RunViewParams => ({ EntityName: 'MJ: Visitors', ...(extraFilter ? { ExtraFilter: extraFilter } : {}), ResultType: 'count_only' });
    return [
        visitors(),
        ...IDENTITY_ORDER.map((value) => visitors(`IdentityConfidence = '${EscapeSQLString(value)}'`)),
        ...CONSENT_ORDER.map((value) => visitors(`TrackingConsentState = '${EscapeSQLString(value)}'`)),
        { EntityName: 'MJ: Engagement Events', ResultType: 'count_only' },
        { EntityName: 'MJ: Engagement Events', ExtraFilter: 'IsMachineEvent = 1', ResultType: 'count_only' },
    ];
}

/** Number of slots {@link BuildVisitorCountQueries} produces. */
export const VISITOR_COUNT_QUERY_COUNT = 1 + IDENTITY_ORDER.length + CONSENT_ORDER.length + 2; // total + identities + consents + events + machine events

/** `TotalRowCount` of a `count_only` slot. Throws when the slot failed. */
export function CountOf(result: RunViewResult | undefined, label: string): number {
    if (!result || !result.Success) {
        throw new Error(`Counting ${label} failed: ${result?.ErrorMessage || 'no result returned'}`);
    }
    return result.TotalRowCount ?? 0;
}

/** Reads the {@link BuildVisitorCountQueries} slots (same order) into a snapshot. */
export function ParseVisitorCounts(results: readonly (RunViewResult | undefined)[]): VisitorCountSnapshot {
    const counts = EmptyVisitorCounts();
    let slot = 0;
    counts.VisitorCount = CountOf(results[slot++], 'MJ: Visitors');
    for (const value of IDENTITY_ORDER) counts.IdentityCounts[value] = CountOf(results[slot++], `MJ: Visitors (${value})`);
    for (const value of CONSENT_ORDER) counts.ConsentCounts[value] = CountOf(results[slot++], `MJ: Visitors (consent ${value})`);
    counts.EventCount = CountOf(results[slot++], 'MJ: Engagement Events');
    counts.MachineEventCount = CountOf(results[slot++], 'MJ: Engagement Events (machine)');
    return counts;
}

/** One server page of the stream (its `TotalRowCount` is the filtered total). An empty filter is omitted. */
export function BuildStreamPageQuery(page: number, pageSize: number, filter: StreamFilterSQL): RunViewParams {
    return {
        EntityName: 'MJ: Engagement Events',
        Fields: EVENT_FIELDS,
        OrderBy: STREAM_ORDER_BY,
        MaxRows: pageSize,
        StartRow: page * pageSize,
        ExtraFilter: filter.ExtraFilter || undefined,
        ...(filter.Parameters ? { Parameters: filter.Parameters } : {}),
        ResultType: 'simple',
    };
}

/** Exactly the visitors one page references (narrow `simple` rows). */
export function BuildPageVisitorsQuery(visitorIDs: readonly string[]): RunViewParams {
    return { EntityName: 'MJ: Visitors', Fields: VISITOR_STREAM_FIELDS, ExtraFilter: BuildIDInFilter(visitorIDs), ResultType: 'simple', SkipTotalRowCount: true };
}

/** Exactly the users not yet cached (ID + Name only). */
export function BuildUsersByIDQuery(userIDs: readonly string[]): RunViewParams {
    return { EntityName: 'MJ: Users', Fields: ['ID', 'Name'], ExtraFilter: BuildIDInFilter(userIDs), ResultType: 'simple', SkipTotalRowCount: true };
}

/**
 * The one inspected visitor (full entity — the inspector shows consent + attribution) and its event
 * count. The caller must pass a validated UUID (see `IsValidUUID`).
 */
export function BuildInspectorQueries(visitorID: string): RunViewParams[] {
    const id = EscapeSQLString(visitorID);
    return [
        { EntityName: 'MJ: Visitors', ExtraFilter: `ID = '${id}'`, ResultType: 'entity_object', MaxRows: 1, SkipTotalRowCount: true },
        { EntityName: 'MJ: Engagement Events', ExtraFilter: `VisitorID = '${id}'`, ResultType: 'count_only' },
    ];
}

/** Last valid 0-based page for a total (0 when empty). */
export function LastPageIndex(total: number, pageSize: number): number {
    return total > 0 ? Math.ceil(total / pageSize) - 1 : 0;
}

/** True when a refreshed page now starts past the end of a non-empty result (rows were removed). */
export function IsPagePastEnd(page: number, pageSize: number, total: number): boolean {
    return page > 0 && total > 0 && page * pageSize >= total;
}
