/** Tests for the Visitors `RunViewParams` builders and count parsers (bounded client retrieval). */
import { describe, expect, it } from 'vitest';
import type { RunViewResult } from '@memberjunction/core';
import {
    BuildInspectorQueries,
    BuildPageVisitorsQuery,
    BuildStreamPageQuery,
    BuildUsersByIDQuery,
    BuildVisitorCountQueries,
    IsPagePastEnd,
    LastPageIndex,
    PAGE_LOOKUP_QUERY,
    ParseVisitorCounts,
    VARIANT_LOOKUP_QUERY,
    VISITOR_COUNT_QUERY_COUNT,
} from '../visitors-queries';
import { ConsentBreakdownFromCounts, IdentityBreakdownFromCounts, KpisFromCounts } from '../visitors-view-model';

function count(n: number): RunViewResult {
    return { Success: true, Results: [], RowCount: 0, TotalRowCount: n, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' } as RunViewResult;
}

describe('count queries', () => {
    it('are all count_only, in a fixed order', () => {
        const queries = BuildVisitorCountQueries();
        expect(queries).toHaveLength(VISITOR_COUNT_QUERY_COUNT);
        expect(queries.every((q) => q.ResultType === 'count_only' && !q.Fields && !q.MaxRows)).toBe(true);
        expect(queries.map((q) => [q.EntityName, q.ExtraFilter ?? null])).toEqual([
            ['MJ: Visitors', null],
            ['MJ: Visitors', "IdentityConfidence = 'Verified'"],
            ['MJ: Visitors', "IdentityConfidence = 'Self Asserted'"],
            ['MJ: Visitors', "IdentityConfidence = 'Enrichment Inferred'"],
            ['MJ: Visitors', "IdentityConfidence = 'Anonymous'"],
            ['MJ: Visitors', "TrackingConsentState = 'Granted'"],
            ['MJ: Visitors', "TrackingConsentState = 'Unknown'"],
            ['MJ: Visitors', "TrackingConsentState = 'Denied'"],
            ['MJ: Engagement Events', null],
            ['MJ: Engagement Events', 'IsMachineEvent = 1'],
        ]);
    });

    it('derive KPIs and breakdowns from the counts', () => {
        const counts = ParseVisitorCounts([10, 2, 3, 1, 4, 6, 3, 1, 200, 50].map(count));
        expect(KpisFromCounts(counts)).toEqual({
            VisitorCount: 10, IdentifiedCount: 6, VerifiedCount: 2, SelfAssertedCount: 3, EnrichmentInferredCount: 1,
            EventCount: 200, MachineEventCount: 50, MachineEventShare: 0.25,
        });
        expect(IdentityBreakdownFromCounts(counts).map((b) => `${b.Label}:${b.Count}`)).toEqual(['Verified:2', 'Self Asserted:3', 'Enrichment Inferred:1', 'Anonymous:4']);
        expect(ConsentBreakdownFromCounts(counts).map((b) => `${b.Label}:${b.Count}`)).toEqual(['Granted:6', 'Unknown:3', 'Denied:1']);
    });

    it('machine share is 0 with no events, and a failed slot throws', () => {
        expect(KpisFromCounts(ParseVisitorCounts(Array.from({ length: VISITOR_COUNT_QUERY_COUNT }, () => count(0)))).MachineEventShare).toBe(0);
        const failed = [count(1), { ...count(0), Success: false, ErrorMessage: 'boom' } as RunViewResult];
        expect(() => ParseVisitorCounts(failed)).toThrow(/boom/);
    });
});

describe('stream + hydration queries', () => {
    it('reads one ordered server page', () => {
        const first = BuildStreamPageQuery(0, 50, { ExtraFilter: '' });
        expect(first).toMatchObject({ EntityName: 'MJ: Engagement Events', OrderBy: 'OccurredAt DESC, ID DESC', MaxRows: 50, StartRow: 0, ExtraFilter: undefined, ResultType: 'simple' });
        expect(first.Parameters).toBeUndefined();
        expect(first.SkipTotalRowCount).toBeUndefined(); // the page's TotalRowCount IS the filtered total
        expect(BuildStreamPageQuery(2, 50, { ExtraFilter: 'IsMachineEvent = 1' })).toMatchObject({ StartRow: 100, ExtraFilter: 'IsMachineEvent = 1' });
    });

    it('forwards the bound search pattern', () => {
        const query = BuildStreamPageQuery(0, 50, { ExtraFilter: "LOWER(PageURL) LIKE @pattern ESCAPE '!'", Parameters: { pattern: '%x%' } });
        expect(query.Parameters).toEqual({ pattern: '%x%' });
    });

    it('hydrates only referenced visitors / users with narrow fields', () => {
        const visitors = BuildPageVisitorsQuery(['a', 'b']);
        expect(visitors).toEqual({
            EntityName: 'MJ: Visitors',
            Fields: ['ID', 'VisitorKeyHash', 'PrincipalEntity', 'PrincipalRecordID', 'IdentityConfidence', 'EnrichmentProfile', 'LastSeenAt'],
            ExtraFilter: "ID IN ('a', 'b')",
            ResultType: 'simple',
            SkipTotalRowCount: true,
        });
        expect(BuildUsersByIDQuery(['u'])).toEqual({ EntityName: 'MJ: Users', Fields: ['ID', 'Name'], ExtraFilter: "ID IN ('u')", ResultType: 'simple', SkipTotalRowCount: true });
        expect(PAGE_LOOKUP_QUERY.SkipTotalRowCount).toBe(true);
        expect(VARIANT_LOOKUP_QUERY.SkipTotalRowCount).toBe(true);
    });

    it('loads one inspected visitor + its event count, escaped', () => {
        expect(BuildInspectorQueries("v'1")).toEqual([
            { EntityName: 'MJ: Visitors', ExtraFilter: "ID = 'v''1'", ResultType: 'entity_object', MaxRows: 1, SkipTotalRowCount: true },
            { EntityName: 'MJ: Engagement Events', ExtraFilter: "VisitorID = 'v''1'", ResultType: 'count_only' },
        ]);
    });
});

describe('page clamping', () => {
    it('computes the last page and detects a page past the end', () => {
        expect(LastPageIndex(0, 50)).toBe(0);
        expect(LastPageIndex(50, 50)).toBe(0);
        expect(LastPageIndex(51, 50)).toBe(1);
        expect(IsPagePastEnd(2, 50, 100)).toBe(true);
        expect(IsPagePastEnd(1, 50, 100)).toBe(false);
        expect(IsPagePastEnd(0, 50, 0)).toBe(false);
        expect(IsPagePastEnd(3, 50, 0)).toBe(false); // nothing matches: stay put, the empty state shows
    });
});
