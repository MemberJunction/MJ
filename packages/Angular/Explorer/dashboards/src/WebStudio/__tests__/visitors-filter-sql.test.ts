/**
 * Tests for the pure server-side `ExtraFilter` builder of the Visitors engagement stream.
 * The execution-backed probe against the real GraphQL screen and both database providers lives in
 * `packages/MJServer/src/__tests__/WebStudioVisitorsFilter.screen.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
    BuildIDInFilter,
    BuildIdentityClause,
    BuildLikeContainsPattern,
    BuildLinkedUserSearchPredicate,
    BuildSearchClause,
    BuildStreamFilter,
    DEFAULT_VISITOR_BASE_VIEW,
    EmptySearchMatches,
    LikeContainsPredicate,
    MatchPageIDs,
    MatchVariantIDs,
    ResolveEntityBaseView,
    ResolveVisitorBaseView,
    SearchNeedle,
    SearchPageRow,
    StreamSubqueryViews,
    VisitorViewRef,
} from '../visitors-filter-sql';
import { EmptyVisitorFilters } from '../visitors-view-model';

const VIEW = DEFAULT_VISITOR_BASE_VIEW;
const VIEWS: StreamSubqueryViews = { Visitors: VIEW, Users: { SchemaName: '__mj', BaseView: 'vwUsers' } };
const VIEWS_NO_USERS: StreamSubqueryViews = { Visitors: VIEW, Users: null };
const LANDING = 'BBBB0000-0000-4000-8000-000000000001';
const SPEAK = 'BBBB0000-0000-4000-8000-000000000002';
const PAGES: SearchPageRow[] = [
    { ID: LANDING, Name: 'Summit Landing', Slug: 'summit-2027', ParentPageID: null },
    { ID: SPEAK, Name: 'Call for Speakers', Slug: 'speak', ParentPageID: LANDING },
];
const LIKE = "LIKE @pattern ESCAPE '!'";

describe('base view resolution', () => {
    it('reads schema + base view from entity metadata and falls back to __mj.vwVisitors', () => {
        expect(ResolveVisitorBaseView({ SchemaName: 'crm', BaseView: 'vwVisitorsX' })).toEqual({ SchemaName: 'crm', BaseView: 'vwVisitorsX' });
        expect(ResolveVisitorBaseView(undefined)).toEqual({ SchemaName: '__mj', BaseView: 'vwVisitors' });
        expect(ResolveVisitorBaseView({ SchemaName: ' ', BaseView: '' })).toEqual(VIEW);
    });
    it('refuses identifiers PostgreSQL bracket conversion cannot read, with a clear configuration error', () => {
        expect(() => ResolveVisitorBaseView({ SchemaName: 'my-crm', BaseView: 'vwVisitors' })).toThrow(/not a portable SQL identifier/);
        expect(() => ResolveVisitorBaseView({ SchemaName: 'a]b', BaseView: 'v' })).toThrow(/portable/);
        expect(() => ResolveEntityBaseView({ SchemaName: '__mj', BaseView: '1view' }, VIEW)).toThrow(/portable/);
        expect(ResolveEntityBaseView({ SchemaName: 'Crm_2', BaseView: 'vw_Users' }, VIEW)).toEqual({ SchemaName: 'Crm_2', BaseView: 'vw_Users' });
    });
    it('brackets schema and view (PG quoteIdentifiersInSQL turns [x] into "x")', () => {
        expect(VisitorViewRef(VIEW)).toBe('[__mj].[vwVisitors]');
    });
});

describe('search needle + LIKE pattern', () => {
    it('strips null bytes before trimming and lower-casing', () => {
        expect(SearchNeedle('\0')).toBe('');
        expect(SearchNeedle(' El\0ena ')).toBe('elena');
        expect(BuildSearchClause('\0\0', VIEWS, EmptySearchMatches())).toBe('');
    });
    it('lower-cases and escapes !, %, _ and [ with ! (quotes and backslashes are plain bound data)', () => {
        expect(BuildLikeContainsPattern('  Elena ')).toBe('%elena%');
        expect(BuildLikeContainsPattern('50%_off[x]!')).toBe('%50!%!_off![x]!!%');
        expect(BuildLikeContainsPattern("o'brien\\")).toBe("%o'brien\\%");
    });
    it('compares a lower-cased column with the bound pattern — never a literal', () => {
        expect(LikeContainsPredicate('PageURL')).toBe(`LOWER(PageURL) ${LIKE}`);
    });
});

describe('ID lists', () => {
    it('quote-escapes ID lists', () => {
        expect(BuildIDInFilter(['a', "b'c"])).toBe("ID IN ('a', 'b''c')");
    });
    it('matches nothing (instead of the invalid `ID IN ()`) for an empty list', () => {
        expect(BuildIDInFilter([])).toBe('1 = 0');
    });
});

describe('identity clause', () => {
    it('uses a bracketed base-view subquery', () => {
        expect(BuildIdentityClause('Verified', VIEW)).toBe("VisitorID IN (SELECT [ID] FROM [__mj].[vwVisitors] WHERE [IdentityConfidence] = 'Verified')");
    });
    it('treats Anonymous as anonymous visitors OR events with no visitor', () => {
        expect(BuildIdentityClause('Anonymous', VIEW)).toBe("(VisitorID IS NULL OR VisitorID IN (SELECT [ID] FROM [__mj].[vwVisitors] WHERE [IdentityConfidence] = 'Anonymous'))");
    });
    it('escapes the identity value', () => {
        expect(BuildIdentityClause("x' OR 1=1 --", VIEW)).toContain("[IdentityConfidence] = 'x'' OR 1=1 --'");
    });
});

describe('search clause', () => {
    it('is empty for blank search', () => {
        expect(BuildSearchClause('   ', VIEWS, EmptySearchMatches())).toBe('');
    });
    it('ORs the stream columns, case-insensitive page matches, variant matches and the visitor subquery', () => {
        const clause = BuildSearchClause('Speak', VIEWS_NO_USERS, { PageIDs: [SPEAK], VariantIDs: ['V1'] });
        for (const col of ['EventType', 'Channel', 'PageURL', 'UTMSource', 'UTMCampaign']) {
            expect(clause).toContain(`LOWER(${col}) ${LIKE}`);
        }
        expect(clause).toContain(`(SourceEntity = 'MJ: Pages' AND LOWER(SourceRecordID) IN ('${SPEAK.toLowerCase()}'))`);
        expect(clause).toContain("SplitTestVariantID IN ('V1')");
        expect(clause).toContain(`VisitorID IN (SELECT [ID] FROM [__mj].[vwVisitors] WHERE LOWER([VisitorKeyHash]) ${LIKE} OR LOWER([IdentityConfidence]) ${LIKE} OR LOWER([EnrichmentProfile]) ${LIKE})`);
        expect(clause.startsWith('(') && clause.endsWith(')')).toBe(true);
        expect(clause).not.toContain('PrincipalRecordID');
        expect(clause).not.toContain('speak'); // the text itself is never in the SQL
    });
    it('matches linked users by name server-side — no user list, no truncation', () => {
        expect(BuildLinkedUserSearchPredicate(VIEWS.Users!)).toBe(
            `([PrincipalEntity] = 'MJ: Users' AND LOWER([PrincipalRecordID]) IN (SELECT LOWER(CAST([ID] AS VARCHAR(36))) FROM [__mj].[vwUsers] WHERE LOWER([Name]) ${LIKE}))`,
        );
        const clause = BuildSearchClause('elena', VIEWS, EmptySearchMatches());
        expect(clause).toContain(BuildLinkedUserSearchPredicate(VIEWS.Users!));
        expect(clause).not.toContain('SourceRecordID');
        expect(clause).not.toContain('SplitTestVariantID');
    });
});

describe('BuildStreamFilter', () => {
    it('is empty, with no parameters, when nothing is filtered', () => {
        expect(BuildStreamFilter(EmptyVisitorFilters(), VIEWS, EmptySearchMatches())).toEqual({ ExtraFilter: '' });
    });
    it('ANDs every filter, mapping traffic to IsMachineEvent', () => {
        const filter = BuildStreamFilter({ SearchText: '', EventType: 'Page View', Channel: 'Web', Traffic: 'Machine', IdentityConfidence: 'Verified' }, VIEWS, EmptySearchMatches());
        expect(filter).toEqual({ ExtraFilter: "EventType = 'Page View' AND Channel = 'Web' AND IsMachineEvent = 1 AND VisitorID IN (SELECT [ID] FROM [__mj].[vwVisitors] WHERE [IdentityConfidence] = 'Verified')" });
        expect(BuildStreamFilter({ ...EmptyVisitorFilters(), Traffic: 'Human' }, VIEWS, EmptySearchMatches()).ExtraFilter).toBe('IsMachineEvent = 0');
    });
    it('appends the search group and binds the pattern as a parameter', () => {
        const filter = BuildStreamFilter({ ...EmptyVisitorFilters(), EventType: "a'b", SearchText: "X' OR 1=1 --\\" }, VIEWS, EmptySearchMatches());
        expect(filter.ExtraFilter.startsWith("EventType = 'a''b' AND (")).toBe(true);
        expect(filter.ExtraFilter).not.toContain('1=1');
        expect(filter.ExtraFilter).not.toContain('\\');
        expect(filter.Parameters).toEqual({ pattern: "%x' or 1=1 --\\%" });
    });
});

describe('client-side lookup matching', () => {
    it('matches pages by full path or name', () => {
        expect(MatchPageIDs(PAGES, 'summit-2027/speak')).toEqual([SPEAK]);
        expect(MatchPageIDs(PAGES, 'LANDING')).toEqual([LANDING]);
        expect(MatchPageIDs(PAGES, 'summit')).toEqual([LANDING, SPEAK]);
        expect(MatchPageIDs(PAGES, '  ')).toEqual([]);
    });
    it('matches variants by key or name', () => {
        const variants = [{ ID: 'V1', VariantKey: 'B', Name: 'Save my seat' }, { ID: 'V2', VariantKey: 'control', Name: 'Original' }];
        expect(MatchVariantIDs(variants, 'seat')).toEqual(['V1']);
        expect(MatchVariantIDs(variants, 'CONTROL')).toEqual(['V2']);
    });
});
