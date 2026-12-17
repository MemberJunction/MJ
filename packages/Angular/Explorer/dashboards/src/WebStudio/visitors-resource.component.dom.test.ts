import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject, EMPTY, Observable, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { CancelPendingUserJsonSetting, FlushPendingUserJsonSetting, NavigationService } from '@memberjunction/ng-shared';
import { Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { WebStudioDashboardsModule } from '../web-studio-dashboards.module';
import type { PageLookupRow, StreamEventRow, UserLookupRow, VariantLookupRow, VisitorRow } from './visitors-view-model';
import { VisitorsResourceComponent } from './visitors-resource.component';
import * as WebStudioData from './web-studio-data';
import { DEFAULT_INSPECTOR_WIDTH_PX, INSPECTOR_KEYBOARD_STEP_PX, MAX_INSPECTOR_WIDTH_PX, MIN_INSPECTOR_WIDTH_PX, VISITORS_PREFS_KEY } from './web-studio-prefs';

vi.mock('./web-studio-data', async (importOriginal) => {
    const actual = await importOriginal<typeof WebStudioData>();
    return { ...actual, LoadAllWithKeyset: vi.fn(actual.LoadAllWithKeyset) };
});

/**
 * DOM coverage for Web Studio → Visitors: chrome + toolbar (search + filter popover), count-based KPI
 * cards, the server-paged + server-filtered engagement stream (names, page paths, variant keys,
 * machine tint), single-visitor inspector hydration, pause/resume, the filter query-param round trip,
 * the read-only agent tools, and the request-ownership races. The fake provider is a small SQL
 * evaluator for exactly the clause grammar the component emits: it evaluates `ExtraFilter` predicates
 * (bound `LIKE @pattern ESCAPE '!'` with real LIKE semantics, base-view subqueries, `IN` lists),
 * sorts by `OrderBy`, pages by `StartRow` / `MaxRows`, counts for `count_only`, and THROWS on any
 * predicate it does not recognise — so an unexpected clause shape fails loudly instead of matching all.
 * The real GraphQL / provider screening of the same clauses is pinned in
 * `packages/MJServer/src/__tests__/WebStudioVisitorsFilter.screen.test.ts`.
 */

const USER = 'A0000000-0000-4000-8000-000000000001';
const ELENA = '10000000-0000-4000-8000-000000000001';
const MARCUS = '10000000-0000-4000-8000-000000000002';
const ANON = '10000000-0000-4000-8000-000000000003';
/** A visitor with no events on the first page (no events at all). */
const FAR = '10000000-0000-4000-8000-000000000004';
/** A valid UUID that no visitor has. */
const MISSING = '10000000-0000-4000-8000-0000000000ff';
/** Stored lower-case, as PostgreSQL returns UUIDs. */
const LANDING = 'b0000000-0000-4000-8000-000000000001';
const VARIANT_B = 'C0000000-0000-4000-8000-0000000000B0';
const PAGE_SIZE = VisitorsResourceComponent.PAGE_SIZE;

interface AgentTool {
    Name: string;
    Handler: (params: Record<string, unknown>) => Promise<unknown>;
}

function visitor(id: string, extra: Partial<VisitorRow>): VisitorRow {
    return {
        ID: id, VisitorKeyHash: `${id.slice(-8).toLowerCase()}0123456789abcdef`, PrincipalEntity: null, PrincipalRecordID: null, IdentityConfidence: 'Anonymous', ResolutionSource: null, ResolvedAt: null,
        TrackingConsentState: 'Granted', FirstSeenAt: new Date('2027-02-01T09:00:00Z'), LastSeenAt: new Date('2027-02-10T09:00:00Z'), IsErased: false,
        EnrichmentProfileObject: null, FirstTouchAttributionObject: null, LastTouchAttributionObject: null, ...extra,
    };
}

const VISITORS: VisitorRow[] = [
    visitor(ELENA, {
        PrincipalEntity: 'MJ: Users', PrincipalRecordID: USER.toLowerCase(), IdentityConfidence: 'Verified', ResolutionSource: 'Login',
        FirstTouchAttributionObject: { UTMSource: 'newsletter', UTMMedium: 'email', UTMCampaign: 'summit-2027', PageURL: 'https://summit.northstar-demo.example/summit-2027' },
    }),
    visitor(MARCUS, { IdentityConfidence: 'Self Asserted', ResolutionSource: 'Form Submit', EnrichmentProfileObject: { Provider: 'Form', MatchedAt: '2027-02-02', FullName: 'Marcus Hale' } }),
    visitor(ANON, { TrackingConsentState: 'Unknown', LastSeenAt: new Date('2027-02-11T09:00:00Z') }),
    visitor(FAR, { IdentityConfidence: 'Enrichment Inferred', TrackingConsentState: 'Denied', ResolutionSource: 'Enrichment Webhook', EnrichmentProfileObject: { Provider: 'Clearbit', MatchedAt: '2027-01-05', FullName: 'Priya Faraday' } }),
];
const USERS: UserLookupRow[] = [{ ID: USER, Name: 'Elena Vance', Email: 'elena.vance@northstar-demo.example' }];
const PAGES: PageLookupRow[] = [{ ID: LANDING, Name: 'Summit 2027 Landing', Slug: 'summit-2027', ParentPageID: null }];
const VARIANTS: VariantLookupRow[] = [{ ID: VARIANT_B, VariantKey: 'B', Name: 'Save my early-bird seat' }];

function ev(id: string, minutesAgo: number, extra: Partial<StreamEventRow>): StreamEventRow {
    return { ID: id, VisitorID: null, EventType: 'Page View', Channel: 'Web', SourceEntity: 'MJ: Pages', SourceRecordID: LANDING, SplitTestVariantID: null, IsMachineEvent: false, OccurredAt: new Date(Date.UTC(2027, 1, 10, 12) - minutesAgo * 60_000), PageURL: null, UTMSource: null, UTMCampaign: null, ...extra };
}

/** Newest first is what `OrderBy: 'OccurredAt DESC, ID DESC'` returns (the server stores them unordered). */
const EVENTS: StreamEventRow[] = [
    ev('e1', 1, { VisitorID: ELENA, EventType: 'Form Submit', SplitTestVariantID: VARIANT_B }),
    ev('e2', 5, { VisitorID: MARCUS, EventType: 'Page View' }),
    ev('e3', 9, { VisitorID: ANON, EventType: 'Page View', IsMachineEvent: true }),
    ev('e4', 20, { VisitorID: ANON, EventType: 'Split Test Expose', SplitTestVariantID: VARIANT_B, Channel: 'Web' }),
];

/** `count` events newest first, alternating Elena / Marcus, every third a machine event. */
function manyEvents(count: number): StreamEventRow[] {
    return Array.from({ length: count }, (_, i) => ev(`m${String(i).padStart(3, '0')}`, i + 1, { VisitorID: i % 2 === 0 ? ELENA : MARCUS, IsMachineEvent: i % 3 === 2 }));
}

// ── A small "server": a strict evaluator for exactly the SQL the component emits ─────────────

type Row = Record<string, unknown>;
type Leaf = (term: string, row: Row) => boolean;

/** A fixture visitor; `EnrichmentProfileRaw` overrides the JSON the server returns (malformed-data tests). */
type FixtureVisitor = VisitorRow & { EnrichmentProfileRaw?: string };

interface ServerData {
    Events: StreamEventRow[];
    Visitors: FixtureVisitor[];
    Users: UserLookupRow[];
}

/** Splits `expr` on a top-level keyword (outside parentheses and string literals). */
function splitTop(expr: string, keyword: ' AND ' | ' OR '): string[] {
    const parts: string[] = [];
    let depth = 0;
    let inQuote = false;
    let start = 0;
    for (let i = 0; i < expr.length; i++) {
        const c = expr[i];
        if (inQuote) {
            if (c === "'") {
                if (expr[i + 1] === "'") i++;
                else inQuote = false;
            }
            continue;
        }
        if (c === "'") inQuote = true;
        else if (c === '(') depth++;
        else if (c === ')') depth--;
        else if (depth === 0 && expr.startsWith(keyword, i)) {
            parts.push(expr.slice(start, i));
            start = i + keyword.length;
            i += keyword.length - 1;
        }
    }
    parts.push(expr.slice(start));
    return parts.map((p) => p.trim());
}

/** The inner text when `expr` is one parenthesized group, else `null`. */
function unwrap(expr: string): string | null {
    if (!expr.startsWith('(') || !expr.endsWith(')')) return null;
    let depth = 0;
    for (let i = 0; i < expr.length; i++) {
        if (expr[i] === '(') depth++;
        else if (expr[i] === ')') depth--;
        if (depth === 0 && i < expr.length - 1) return null;
    }
    return expr.slice(1, -1);
}

function evalWhere(expr: string, row: Row, leaf: Leaf): boolean {
    const ors = splitTop(expr.trim(), ' OR ');
    if (ors.length > 1) return ors.some((t) => evalWhere(t, row, leaf));
    const ands = splitTop(expr.trim(), ' AND ');
    if (ands.length > 1) return ands.every((t) => evalWhere(t, row, leaf));
    const inner = unwrap(expr.trim());
    return inner !== null ? evalWhere(inner, row, leaf) : leaf(expr.trim(), row);
}

const quotedList = (list: string): string[] => [...list.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"));
const literal = (text: string): string => text.replace(/''/g, "'");
const isIDColumn = (column: string): boolean => /ID$/.test(column);

/** Real `LIKE … ESCAPE '!'` semantics. An unescaped `[` would be a SQL Server char class — refuse it. */
function likeMatches(value: unknown, pattern: string): boolean {
    if (value == null) return false;
    let source = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '!') source += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        else if (c === '%') source += '[\\s\\S]*';
        else if (c === '_') source += '[\\s\\S]';
        else if (c === '[') throw new Error(`fake server: unescaped [ in LIKE pattern ${pattern}`);
        else source += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${source}$`).test(String(value).toLowerCase());
}

function equals(column: string, actual: unknown, expected: string): boolean {
    return isIDColumn(column) ? UUIDsEqual(String(actual ?? ''), expected) : actual === expected;
}

/** Leaves shared by every entity: `col = 'x'`, `col IN (...)`, `LOWER(col) IN (...)`, `LOWER(col) LIKE @pattern`, `1 = 0`. */
function commonLeaf(term: string, row: Row, pattern: string | undefined): boolean | undefined {
    if (term === '1 = 0') return false;
    let m = term.match(/^LOWER\(\[?(\w+)\]?\) LIKE @pattern ESCAPE '!'$/);
    if (m) {
        if (pattern === undefined) throw new Error('fake server: @pattern referenced without RunViewParams.Parameters.pattern');
        return likeMatches(row[m[1]], pattern);
    }
    m = term.match(/^LOWER\((\w+)\) IN \(('.*')\)$/);
    if (m) return quotedList(m[2]).includes(String(row[m[1]] ?? '').toLowerCase());
    m = term.match(/^\[?(\w+)\]? IN \(('.*')\)$/);
    if (m) {
        const column = m[1];
        return quotedList(m[2]).some((v) => equals(column, row[column], v));
    }
    m = term.match(/^\[?(\w+)\]? = '((?:[^']|'')*)'$/);
    if (m) return equals(m[1], row[m[1]], literal(m[2]));
    m = term.match(/^(\w+) = ([01])$/);
    if (m) return row[m[1]] === (m[2] === '1');
    return undefined;
}

function unsupported(term: string): never {
    throw new Error(`fake server: unsupported predicate «${term}»`);
}

/** The JSON `simple` read of a visitor: raw `EnrichmentProfile`, as `vwVisitors` returns it. */
function rawVisitor(v: FixtureVisitor): Row {
    return {
        ID: v.ID, VisitorKeyHash: v.VisitorKeyHash, PrincipalEntity: v.PrincipalEntity, PrincipalRecordID: v.PrincipalRecordID, IdentityConfidence: v.IdentityConfidence,
        EnrichmentProfile: v.EnrichmentProfileRaw ?? (v.EnrichmentProfileObject ? JSON.stringify(v.EnrichmentProfileObject) : null), LastSeenAt: v.LastSeenAt,
    };
}

const USER_SUBQUERY = /^LOWER\(\[PrincipalRecordID\]\) IN \(SELECT LOWER\(CAST\(\[ID\] AS VARCHAR\(36\)\)\) FROM \[__mj\]\.\[vwUsers\] WHERE (.*)\)$/s;
const VISITOR_SUBQUERY = /^VisitorID IN \(SELECT \[ID\] FROM \[__mj\]\.\[vwVisitors\] WHERE (.*)\)$/s;

function makeLeaves(data: ServerData, pattern: string | undefined) {
    const userLeaf: Leaf = (term, row) => commonLeaf(term, row, pattern) ?? unsupported(term);
    const visitorLeaf: Leaf = (term, row) => {
        const sub = term.match(USER_SUBQUERY);
        if (sub) {
            const ids = data.Users.filter((u) => evalWhere(sub[1], u as object as Row, userLeaf)).map((u) => u.ID.toLowerCase());
            return ids.includes(String(row['PrincipalRecordID'] ?? '').toLowerCase());
        }
        return commonLeaf(term, row, pattern) ?? unsupported(term);
    };
    const eventLeaf: Leaf = (term, row) => {
        if (term === 'VisitorID IS NULL') return row['VisitorID'] == null;
        const sub = term.match(VISITOR_SUBQUERY);
        if (sub) {
            const ids = data.Visitors.map((v): Row => ({ ...rawVisitor(v), TrackingConsentState: v.TrackingConsentState })).filter((v) => evalWhere(sub[1], v, visitorLeaf)).map((v) => String(v['ID']));
            return ids.some((id) => UUIDsEqual(id, String(row['VisitorID'] ?? '')));
        }
        return commonLeaf(term, row, pattern) ?? unsupported(term);
    };
    return { userLeaf, visitorLeaf, eventLeaf };
}

/** Sorts by an `OrderBy` of `Col [ASC|DESC]` terms. */
function sortRows<T>(rows: T[], orderBy: string | undefined): T[] {
    if (!orderBy) return rows;
    const terms = orderBy.split(',').map((t) => t.trim().match(/^(\w+)(?: (ASC|DESC))?$/i) ?? unsupported(orderBy));
    const value = (row: T, column: string): number | string => {
        const v = (row as Row)[column];
        return v instanceof Date ? v.getTime() : String(v ?? '');
    };
    return [...rows].sort((a, b) => {
        for (const [, column, dir] of terms) {
            const [x, y] = [value(a, column), value(b, column)];
            if (x !== y) return (x < y ? -1 : 1) * (dir?.toUpperCase() === 'DESC' ? -1 : 1);
        }
        return 0;
    });
}

/** The component only ever sends plain-string filters; narrow `string | PlatformSQL` for the fake server. */
const filterOf = (params: RunViewParams): string => (typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '');

function rowsFor(params: RunViewParams, data: ServerData): object[] {
    const filter = filterOf(params);
    if (/'[^']*\\[^']*'/.test(filter)) throw new Error('fake server: MJAPI refuses a backslash inside a client literal');
    const pattern = params.Parameters?.['pattern'];
    const leaves = makeLeaves(data, typeof pattern === 'string' ? pattern : undefined);
    const where = <T>(rows: T[], toRow: (r: T) => Row, leaf: Leaf): T[] => (filter ? rows.filter((r) => evalWhere(filter, toRow(r), leaf)) : rows);
    switch (params.EntityName) {
        case 'MJ: Engagement Events': return sortRows(where(data.Events, (e) => e as object as Row, leaves.eventLeaf), typeof params.OrderBy === 'string' ? params.OrderBy : undefined);
        case 'MJ: Visitors': {
            const rows = where(data.Visitors, (v) => ({ ...rawVisitor(v), TrackingConsentState: v.TrackingConsentState }), leaves.visitorLeaf);
            return params.ResultType === 'simple' ? rows.map(rawVisitor) : rows;
        }
        case 'MJ: Users': return where(data.Users, (u) => u as object as Row, leaves.userLeaf);
        case 'MJ: Pages': return PAGES;
        case 'MJ: Split Test Variants': return VARIANTS;
        default: throw new Error(`fake server: unexpected entity ${params.EntityName}`);
    }
}

function page(rows: object[], params: RunViewParams): RunViewResult {
    const start = params.StartRow ?? 0;
    const slice = params.ResultType === 'count_only' ? [] : rows.slice(start, params.MaxRows ? start + params.MaxRows : undefined);
    return { Success: true, Results: slice, RowCount: slice.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' } as RunViewResult;
}

interface FakeServerOptions {
    Events?: StreamEventRow[];
    Visitors?: FixtureVisitor[];
    Users?: UserLookupRow[];
    /** Optional artificial latency per query (ms) to force out-of-order responses. */
    Delay?: (params: RunViewParams) => number;
}

/** A controllable promise for deterministic race tests. */
function deferred(): { Promise: Promise<void>; Resolve: () => void } {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((r) => (resolve = r));
    return { Promise: promise, Resolve: resolve };
}

/** A fake provider backed by the mini "server" above; `Batches` records every RunView / RunViews call. */
function createServer(options: FakeServerOptions = {}) {
    const data: ServerData = { Events: [...(options.Events ?? EVENTS)].reverse(), Visitors: options.Visitors ?? VISITORS, Users: options.Users ?? USERS };
    const batches: RunViewParams[][] = [];
    /** Per-query hooks set by a test: hold a query until released, or fail it. */
    const control = {
        Hold: null as ((params: RunViewParams) => Promise<void> | undefined) | null,
        Fail: null as ((params: RunViewParams) => string | undefined) | null,
    };
    const run = async (params: RunViewParams): Promise<RunViewResult> => {
        const delay = options.Delay?.(params) ?? 0;
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        const hold = control.Hold?.(params);
        if (hold) await hold;
        const failure = control.Fail?.(params);
        if (failure) return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: failure, UserViewRunID: '' } as RunViewResult;
        return page(rowsFor(params, data), params);
    };
    const provider = {
        CurrentUser: { ID: 'test-user-id', Name: 'Test User', Email: 'test@example.com' },
        Entities: [],
        Roles: [],
        RunView: async (params: RunViewParams): Promise<RunViewResult> => {
            batches.push([params]);
            return run(params);
        },
        RunViews: async (list: RunViewParams[]): Promise<RunViewResult[]> => {
            batches.push(list);
            return Promise.all(list.map(run));
        },
        // Visitors + Users base views exist, as in a real MJ install.
        EntityByName: (name: string): { SchemaName: string; BaseView: string } | undefined =>
            name === 'MJ: Visitors' ? { SchemaName: '__mj', BaseView: 'vwVisitors' } : name === 'MJ: Users' ? { SchemaName: '__mj', BaseView: 'vwUsers' } : undefined,
    };
    // The fake implements only the IMetadataProvider slice RunView.FromMetadataProvider + the component use.
    return { Provider: provider as object as IMetadataProvider, Batches: batches, Data: data, Control: control };
}

type FakeServer = ReturnType<typeof createServer>;

const allQueries = (server: FakeServer): RunViewParams[] => server.Batches.flat();
const streamQueries = (server: FakeServer): RunViewParams[] => allQueries(server).filter((q) => q.EntityName === 'MJ: Engagement Events' && q.ResultType === 'simple');
const lookupQueries = (server: FakeServer, entity: string): RunViewParams[] => allQueries(server).filter((q) => q.EntityName === entity);
const isStreamQuery = (q: RunViewParams): boolean => q.EntityName === 'MJ: Engagement Events' && q.ResultType === 'simple';
const isInspectorRead = (id: string) => (q: RunViewParams): boolean => q.ResultType === 'entity_object' && filterOf(q) === `ID = '${id}'`;

/**
 * True when a query on a potentially large table returns a bounded slice to the client: a count (no
 * rows), one page, or explicit IDs. This is bounded CLIENT retrieval — the database still counts.
 */
function isBoundedRetrieval(q: RunViewParams): boolean {
    if (q.ResultType === 'count_only') return true;
    if (q.MaxRows != null && q.MaxRows <= PAGE_SIZE) return true;
    return /^ID IN \(|^ID = '/.test(filterOf(q));
}

function expectBoundedRetrieval(server: FakeServer): void {
    const large = allQueries(server).filter((q) => ['MJ: Visitors', 'MJ: Engagement Events', 'MJ: Users'].includes(q.EntityName ?? ''));
    expect(large.filter((q) => !isBoundedRetrieval(q))).toEqual([]);
    expect(allQueries(server).some((q) => q.AfterKey != null)).toBe(false);
    expect(WebStudioData.LoadAllWithKeyset).not.toHaveBeenCalled();
}

function createNavigationStub() {
    return {
        QueryParamChanged$: EMPTY,
        ResourceReattached$: EMPTY,
        ObserveTabQueryParams: vi.fn((): Observable<Record<string, string>> => EMPTY),
        IsTabShowingResource: vi.fn(() => true),
        UpdateTabQueryParams: vi.fn(),
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
        OpenEntityRecord: vi.fn(),
    };
}

async function settle(fixture: ComponentFixture<VisitorsResourceComponent>, rounds = 10): Promise<void> {
    for (let i = 0; i < rounds; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
    }
    fixture.detectChanges();
}

/** Lets the search debounce elapse, then settles the resulting server query. */
async function afterDebounce(fixture: ComponentFixture<VisitorsResourceComponent>): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, VisitorsResourceComponent.SEARCH_DEBOUNCE_MS + 50));
    await settle(fixture);
}

async function render(queryParams: Record<string, string> = {}, nav: ReturnType<typeof createNavigationStub> = createNavigationStub(), server = createServer()) {
    const notifySpy = vi.spyOn(VisitorsResourceComponent.prototype as object as { NotifyLoadComplete: () => void }, 'NotifyLoadComplete');
    const fixture = RenderComponentFixture(VisitorsResourceComponent, {
        imports: [WebStudioDashboardsModule],
        providers: [{ provide: NavigationService, useValue: nav }],
        inputs: { Provider: server.Provider, ParentTabId: 'tab-1' },
        setup: (instance) => {
            instance.Data = new ResourceData({ Configuration: { queryParams } });
        },
    });
    await settle(fixture);
    return { fixture, nav, notifySpy, server, component: fixture.componentInstance };
}

function tools(nav: ReturnType<typeof createNavigationStub>): AgentTool[] {
    const calls = nav.SetAgentClientTools.mock.calls;
    return (calls[calls.length - 1]?.[1] ?? []) as AgentTool[];
}

/** Reaches the protected query-param hook. */
function deliverParams(component: VisitorsResourceComponent, params: Record<string, string>): void {
    (component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void }).OnQueryParamsChanged(params, 'popstate');
}

const lastContext = (nav: ReturnType<typeof createNavigationStub>): Record<string, unknown> => (nav.SetAgentContext.mock.calls.at(-1)?.[1] ?? {}) as Record<string, unknown>;
const rowIDs = (component: VisitorsResourceComponent): string[] => component.Rows.map((r) => r.EventID);
const button = (fixture: ComponentFixture<VisitorsResourceComponent>, id: string): HTMLButtonElement => Query(fixture, `[data-testid="${id}"]`) as HTMLButtonElement;
const text = (fixture: ComponentFixture<VisitorsResourceComponent>, id: string): string => Query(fixture, `[data-testid="${id}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('VisitorsResourceComponent (DOM)', () => {
    afterEach(() => {
        vi.mocked(WebStudioData.LoadAllWithKeyset).mockClear();
        vi.restoreAllMocks();
    });

    it('renders chrome + toolbar, the live badge, count-based KPI cards, and calls NotifyLoadComplete once', async () => {
        const { fixture, notifySpy } = await render();
        expect(Query(fixture, 'mj-page-layout mj-page-header mj-page-search')).not.toBeNull();
        expect(Query(fixture, 'mj-page-header mj-filter-popover')).not.toBeNull();
        expect(notifySpy).toHaveBeenCalledTimes(1);
        expect(text(fixture, 'vs-live')).toContain('Live · newest first');
        expect(text(fixture, 'vs-kpi-visitors')).toBe('4');
        expect(text(fixture, 'vs-kpi-identified')).toBe('3');
        expect(text(fixture, 'vs-kpi-events')).toBe('4');
        expect(text(fixture, 'vs-kpi-machine')).toContain('25.0%');
        expect(fixture.nativeElement.textContent).not.toMatch(/workflow|enrol/i);
    });

    it('sends the 10 KPI counts as their own all-count_only RunViews, in parallel with ONE stream-page + lookups batch', async () => {
        const { server, component } = await render();
        const [counts, stream] = server.Batches;
        expect(counts.every((q) => q.ResultType === 'count_only')).toBe(true); // coalesced into one SQL statement server-side
        expect(counts.map((q) => [q.EntityName, q.ExtraFilter ?? null])).toEqual([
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
        expect(stream.map((q) => q.EntityName)).toEqual(['MJ: Engagement Events', 'MJ: Pages', 'MJ: Split Test Variants']);
        expect(stream.slice(1).every((q) => q.SkipTotalRowCount === true)).toBe(true);
        expect(streamQueries(server)[0]).toMatchObject({ OrderBy: 'OccurredAt DESC, ID DESC', MaxRows: 50, StartRow: 0, ExtraFilter: undefined, ResultType: 'simple' });
        expect(rowIDs(component)).toEqual(['e1', 'e2', 'e3', 'e4']); // the server sorted its unordered rows by OrderBy
        expect(component.IdentityItems.map((b) => `${b.Label}:${b.Count}`)).toEqual(['Verified:1', 'Self Asserted:1', 'Enrichment Inferred:1', 'Anonymous:1']);
        expect(component.ConsentItems.map((b) => `${b.Label}:${b.Count}`)).toEqual(['Granted:2', 'Unknown:1', 'Denied:1']);
        expectBoundedRetrieval(server);
    });

    it('hydrates only the visitors on the page (narrow fields) and only the users they link to', async () => {
        const { server } = await render();
        const visitorReads = lookupQueries(server, 'MJ: Visitors').filter((q) => q.ResultType === 'simple');
        expect(visitorReads).toHaveLength(1);
        expect(visitorReads[0].Fields).toEqual(['ID', 'VisitorKeyHash', 'PrincipalEntity', 'PrincipalRecordID', 'IdentityConfidence', 'EnrichmentProfile', 'LastSeenAt']);
        expect(visitorReads[0].ExtraFilter).toBe(`ID IN ('${ELENA}', '${MARCUS}', '${ANON}')`);
        expect(visitorReads[0].SkipTotalRowCount).toBe(true);
        const userReads = lookupQueries(server, 'MJ: Users');
        expect(userReads).toEqual([{ EntityName: 'MJ: Users', Fields: ['ID', 'Name'], ExtraFilter: `ID IN ('${USER.toLowerCase()}')`, ResultType: 'simple', SkipTotalRowCount: true }]);
        expectBoundedRetrieval(server);
    });

    it('resolves names (users + parsed enrichment JSON), page paths and variant keys, and tints machine rows', async () => {
        const { fixture } = await render();
        const rows = QueryAll(fixture, '[data-testid="vs-row"]');
        expect(rows).toHaveLength(4);
        expect(rows[0].textContent).toContain('Elena Vance');
        expect(rows[0].textContent).toContain('Verified');
        expect(rows[0].textContent).toContain('/summit-2027');
        expect(rows[0].querySelector('.vs-variant')?.textContent).toBe('B');
        expect(rows[1].textContent).toContain('Marcus Hale');
        expect(rows[2].classList.contains('vs-row--machine')).toBe(true);
        expect(rows[2].textContent).toContain('Machine');
    });

    it('renders rows without a visitor as non-focusable, non-selectable rows', async () => {
        const { fixture, component } = await render({}, createNavigationStub(), createServer({ Events: [...EVENTS, ev('e5', 30, { VisitorID: null })] }));
        const rows = QueryAll(fixture, '[data-testid="vs-row"]');
        expect(rows[0].getAttribute('tabindex')).toBe('0');
        expect(rows[4].getAttribute('tabindex')).toBeNull();
        expect(rows[4].getAttribute('aria-selected')).toBeNull();
        const before = component.SelectedVisitorID;
        (rows[4] as HTMLElement).click();
        expect(component.SelectedVisitorID).toBe(before);
    });

    it('survives malformed enrichment JSON (a non-string FullName) without breaking the page', async () => {
        const broken = { ...visitor(MARCUS, { IdentityConfidence: 'Self Asserted' }), EnrichmentProfileRaw: '{"FullName":42}' };
        const { component } = await render({}, createNavigationStub(), createServer({ Visitors: [VISITORS[0], broken, VISITORS[2], VISITORS[3]] }));
        expect(component.PageErrorMessage).toBeNull();
        expect(component.ErrorMessage).toBeNull();
        expect(component.Rows[1].VisitorName).toBe('Visitor 0000000201…');
    });

    it('hydrates the inspector for ONE visitor (entity_object + count_only event count) and re-hydrates on row select', async () => {
        const { fixture, component, server } = await render();
        expect(text(fixture, 'vs-profile-name')).toContain('Elena Vance'); // newest human event
        expect(text(fixture, 'vs-profile')).toContain('newsletter / email');
        const inspectorBatch = server.Batches.find((b) => b.some((q) => q.ResultType === 'entity_object'));
        expect(inspectorBatch).toEqual([
            { EntityName: 'MJ: Visitors', ExtraFilter: `ID = '${ELENA}'`, ResultType: 'entity_object', MaxRows: 1, SkipTotalRowCount: true },
            { EntityName: 'MJ: Engagement Events', ExtraFilter: `VisitorID = '${ELENA}'`, ResultType: 'count_only' },
        ]);
        component.SelectRow(component.Rows[2]);
        await settle(fixture);
        expect(text(fixture, 'vs-profile-name')).toContain('Visitor 0000000301');
        expect(component.Inspected?.EventCount).toBe(2); // both of ANON's events, server-counted
        component.SelectRow(component.Rows[1]);
        await settle(fixture);
        expect(text(fixture, 'vs-profile-name')).toContain('Marcus Hale');
        expect(text(fixture, 'vs-profile')).toContain('Form Submit');
        expect(text(fixture, 'vs-inspector')).toContain('Self Asserted');
        expectBoundedRetrieval(server);
    });

    it('applies filters server-side, re-reads only the stream page, pushes filters (and removes q) to the URL, and restores them from params', async () => {
        const { fixture, nav, component, server } = await render({ traffic: 'Machine' });
        expect(rowIDs(component)).toEqual(['e3']);
        expect(streamQueries(server)[0].ExtraFilter).toBe('IsMachineEvent = 1');
        expect(text(fixture, 'vs-count')).toContain('1');
        const before = server.Batches.length;
        component.OnFilterValuesChange({ Traffic: null, EventType: null, IdentityConfidence: 'Verified', Channel: null });
        await settle(fixture);
        expect(rowIDs(component)).toEqual(['e1']);
        expect(streamQueries(server).at(-1)?.ExtraFilter).toBe("VisitorID IN (SELECT [ID] FROM [__mj].[vwVisitors] WHERE [IdentityConfidence] = 'Verified')");
        expect(server.Batches.slice(before).flat().some((q) => q.ResultType === 'count_only' && q.EntityName === 'MJ: Visitors' && !q.ExtraFilter)).toBe(false);
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { q: null, type: null, identity: 'Verified', traffic: null, channel: null }, expect.anything());
        component.OnSearch('marcus');
        await afterDebounce(fixture);
        expect(component.Rows).toHaveLength(0);
        deliverParams(component, { q: 'expose' });
        await settle(fixture);
        expect(rowIDs(component)).toEqual(['e4']);
        expectBoundedRetrieval(server);
    });

    it('drops URL dropdown values outside the entity value lists', async () => {
        const { component, server } = await render({ type: "x' OR 1=1 --", identity: 'Robot', channel: 'Fax', traffic: 'Human' });
        expect(component.Filters).toEqual({ SearchText: '', EventType: null, IdentityConfidence: null, Traffic: 'Human', Channel: null });
        expect(streamQueries(server)[0].ExtraFilter).toBe('IsMachineEvent = 0');
    });

    it('treats the Anonymous identity filter as anonymous visitors OR events without a visitor', async () => {
        const events = [...EVENTS, ev('e5', 30, { VisitorID: null })];
        const { component, fixture } = await render({}, createNavigationStub(), createServer({ Events: events }));
        component.OnFilterValuesChange({ Traffic: null, EventType: null, IdentityConfidence: 'Anonymous', Channel: null });
        await settle(fixture);
        expect(rowIDs(component)).toEqual(['e3', 'e4', 'e5']);
    });

    it('debounces typed search, then searches server-side with ONE bound pattern (linked user names resolved in SQL)', async () => {
        const { fixture, component, server } = await render();
        const before = streamQueries(server).length;
        component.OnSearch('E');
        component.OnSearch('El');
        component.OnSearch('Elena');
        expect(component.Filters.SearchText).toBe('Elena');
        await settle(fixture, 2);
        expect(streamQueries(server)).toHaveLength(before); // still inside the debounce window
        await afterDebounce(fixture);
        expect(streamQueries(server)).toHaveLength(before + 1);
        const query = streamQueries(server).at(-1)!;
        expect(query.Parameters).toEqual({ pattern: '%elena%' });
        expect(filterOf(query)).toContain("LOWER(EventType) LIKE @pattern ESCAPE '!'");
        expect(filterOf(query)).toContain('FROM [__mj].[vwUsers] WHERE LOWER([Name]) LIKE @pattern');
        expect(filterOf(query).toLowerCase()).not.toContain('elena');
        // No separate (truncating) MJ: Users name search round trip.
        expect(lookupQueries(server, 'MJ: Users').every((q) => filterOf(q).startsWith('ID IN'))).toBe(true);
        expect(rowIDs(component)).toEqual(['e1']);
        expectBoundedRetrieval(server);
    });

    it('searches literally for LIKE wildcards, quotes, ! and backslashes (bound data, never SQL)', async () => {
        const events = [ev('w1', 1, { VisitorID: ELENA, UTMCampaign: '50%_off[x]!' }), ev('w2', 2, { VisitorID: MARCUS, UTMCampaign: '50 off x' }), ev('w3', 3, { VisitorID: MARCUS, PageURL: "https://x.example/o'brien\\path" })];
        const { fixture, component, server } = await render({}, createNavigationStub(), createServer({ Events: events }));
        for (const [search, expected] of [['%_off[x]!', ['w1']], ['50%', ['w1']], ['_', ['w1']], ["o'brien\\", ['w3']]] as const) {
            component.OnSearch(search);
            await afterDebounce(fixture);
            expect(component.PageErrorMessage).toBeNull();
            expect(rowIDs(component)).toEqual(expected);
        }
        expect(streamQueries(server).every((q) => !filterOf(q).includes('\\'))).toBe(true);
    });

    it('treats a null-byte-only search as no search', async () => {
        const { fixture, component, server } = await render();
        component.OnSearch('\0');
        await afterDebounce(fixture);
        expect(streamQueries(server).at(-1)?.ExtraFilter).toBeUndefined();
        expect(rowIDs(component)).toEqual(['e1', 'e2', 'e3', 'e4']);
    });

    it('finds every event of more than 50 users matching a common name (no client-side user cap)', async () => {
        const users: UserLookupRow[] = Array.from({ length: 70 }, (_, i) => ({ ID: `A0000000-0000-4000-8000-${String(i).padStart(12, '0')}`, Name: `Pat Smith ${i}`, Email: `p${i}@x.example` }));
        const visitors = users.map((u, i) => visitor(`20000000-0000-4000-8000-${String(i).padStart(12, '0')}`, { PrincipalEntity: 'MJ: Users', PrincipalRecordID: u.ID, IdentityConfidence: 'Verified' }));
        const events = visitors.map((v, i) => ev(`s${String(i).padStart(3, '0')}`, i + 1, { VisitorID: v.ID, SourceEntity: null, SourceRecordID: null }));
        const { fixture, component } = await render({}, createNavigationStub(), createServer({ Events: events, Visitors: visitors, Users: users }));
        component.OnSearch('smith');
        await afterDebounce(fixture);
        expect(component.TotalFilteredCount).toBe(70);
        expect(component.Rows).toHaveLength(50);
    });

    it('matches page references case-insensitively (a mixed-case SourceRecordID still matches the page search)', async () => {
        const other = 'b0000000-0000-4000-8000-000000000099';
        const events = [ev('p1', 1, { VisitorID: ANON, SourceRecordID: LANDING.toUpperCase() }), ev('p2', 2, { VisitorID: ANON, SourceRecordID: other })];
        const { fixture, component, server } = await render({}, createNavigationStub(), createServer({ Events: events }));
        component.OnSearch('landing'); // matches the page's name only
        await afterDebounce(fixture);
        expect(filterOf(streamQueries(server).at(-1)!)).toContain(`LOWER(SourceRecordID) IN ('${LANDING}')`);
        expect(rowIDs(component)).toEqual(['p1']);
    });

    it('pages server-side with Previous / Next controls and resets to page 1 on a filter change', async () => {
        const { fixture, component, server } = await render({}, createNavigationStub(), createServer({ Events: manyEvents(120) }));
        expect(component.Rows).toHaveLength(50);
        expect(text(fixture, 'vs-pagination-summary')).toBe('Showing 1–50 of 120 events');
        expect(text(fixture, 'vs-count')).toContain('120');
        expect(button(fixture, 'vs-page-prev').disabled).toBe(true);
        expect(button(fixture, 'vs-page-next').disabled).toBe(false);
        button(fixture, 'vs-page-next').click();
        await settle(fixture);
        expect(streamQueries(server).at(-1)).toMatchObject({ StartRow: 50, MaxRows: 50, OrderBy: 'OccurredAt DESC, ID DESC' });
        expect(text(fixture, 'vs-pagination-summary')).toBe('Showing 51–100 of 120 events');
        expect(component.Rows[0].EventID).toBe('m050');
        button(fixture, 'vs-page-next').click();
        await settle(fixture);
        expect(text(fixture, 'vs-pagination-summary')).toBe('Showing 101–120 of 120 events');
        expect(button(fixture, 'vs-page-next').disabled).toBe(true);
        button(fixture, 'vs-page-prev').click();
        await settle(fixture);
        expect(component.CurrentPage).toBe(1);
        component.OnFilterValuesChange({ Traffic: 'Machine', EventType: null, IdentityConfidence: null, Channel: null });
        await settle(fixture);
        expect(component.CurrentPage).toBe(0);
        expect(streamQueries(server).at(-1)).toMatchObject({ StartRow: 0, ExtraFilter: 'IsMachineEvent = 1' });
        expect(text(fixture, 'vs-pagination-summary')).toBe('Showing 1–40 of 40 events');
        expect(button(fixture, 'vs-page-next').disabled).toBe(true);
        expectBoundedRetrieval(server);
    });

    it('commits the page index together with its rows: buttons disabled and the range unchanged while a page loads', async () => {
        const server = createServer({ Events: manyEvents(120) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        const gate = deferred();
        server.Control.Hold = (q) => (isStreamQuery(q) && q.StartRow === 50 ? gate.Promise : undefined);
        const pending = component.NextPage();
        fixture.detectChanges();
        expect(component.IsLoadingPage).toBe(true);
        expect(component.CurrentPage).toBe(0);
        expect(text(fixture, 'vs-pagination-summary')).toBe('Showing 1–50 of 120 events');
        expect(button(fixture, 'vs-page-prev').disabled).toBe(true);
        expect(button(fixture, 'vs-page-next').disabled).toBe(true);
        gate.Resolve();
        await pending;
        await settle(fixture);
        expect(component.CurrentPage).toBe(1);
        expect(text(fixture, 'vs-pagination-summary')).toBe('Showing 51–100 of 120 events');
        expect(button(fixture, 'vs-page-prev').disabled).toBe(false);
    });

    it('scrolls the table back to the top on explicit paging, but keeps the scroll position on a live refresh', async () => {
        const { fixture, component } = await render({}, createNavigationStub(), createServer({ Events: manyEvents(120) }));
        const wrap = () => Query(fixture, '.vs-table-wrap') as HTMLElement;
        wrap().scrollTop = 500;
        await component.NextPage();
        await settle(fixture);
        expect(wrap().scrollTop).toBe(0);
        wrap().scrollTop = 300;
        await component.LoadData();
        await settle(fixture);
        expect(wrap().scrollTop).toBe(300);
    });

    it('clamps to the last valid page when a refresh finds the current page past the end (and still refreshes the inspector)', async () => {
        const server = createServer({ Events: manyEvents(160) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        await component.NextPage();
        await component.NextPage();
        await component.NextPage();
        await settle(fixture);
        expect(component.CurrentPage).toBe(3);
        const inspectorReadsBefore = allQueries(server).filter(isInspectorRead(ELENA)).length;
        server.Data.Events = manyEvents(70);
        await component.LoadData();
        await settle(fixture);
        expect(component.CurrentPage).toBe(1);
        expect(text(fixture, 'vs-pagination-summary')).toBe('Showing 51–70 of 70 events');
        expect(streamQueries(server).at(-1)).toMatchObject({ StartRow: 50 });
        expect(allQueries(server).filter(isInspectorRead(ELENA)).length).toBe(inspectorReadsBefore + 1); // full-refresh intent kept
    });

    it('goes back to page 1 when a live refresh shrinks the result to zero rows', async () => {
        const server = createServer({ Events: manyEvents(120) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        await component.NextPage();
        await settle(fixture);
        server.Data.Events = [];
        await component.LoadData();
        await settle(fixture);
        expect(component.CurrentPage).toBe(0);
        expect(component.Rows).toEqual([]);
        expect(component.TotalFilteredCount).toBe(0);
        expect(Query(fixture, '[data-testid="vs-pagination"]')).toBeNull();
    });

    it('caches page / variant lookups across paging, filters and live polls, and reloads them (and users) on manual refresh', async () => {
        const { fixture, component, server } = await render({}, createNavigationStub(), createServer({ Events: manyEvents(120) }));
        await component.NextPage();
        component.OnFilterValuesChange({ Traffic: 'Human', EventType: null, IdentityConfidence: null, Channel: null });
        await settle(fixture);
        await component.LoadData(); // what the 30s live tick calls
        await settle(fixture);
        component.OnSearch('summit');
        await afterDebounce(fixture);
        expect(lookupQueries(server, 'MJ: Pages')).toHaveLength(1);
        expect(lookupQueries(server, 'MJ: Split Test Variants')).toHaveLength(1);
        const userReadsBefore = lookupQueries(server, 'MJ: Users').length;
        expect(userReadsBefore).toBe(1); // the user cache spans pages + polls
        await component.RefreshData(); // the refresh button / Retry / RefreshVisitors handler
        await settle(fixture);
        expect(lookupQueries(server, 'MJ: Pages').length).toBe(2);
        expect(lookupQueries(server, 'MJ: Split Test Variants').length).toBe(2);
        expect(lookupQueries(server, 'MJ: Users').length).toBeGreaterThan(userReadsBefore);
        expectBoundedRetrieval(server);
    });

    it('waits for the shared lookup load before showing a page filtered during the initial load (no missing page paths)', async () => {
        const server = createServer();
        const gate = deferred();
        server.Control.Hold = (q) => (q.EntityName === 'MJ: Pages' ? gate.Promise : undefined);
        const nav = createNavigationStub();
        const notifySpy = vi.spyOn(VisitorsResourceComponent.prototype as object as { NotifyLoadComplete: () => void }, 'NotifyLoadComplete');
        const fixture = RenderComponentFixture(VisitorsResourceComponent, {
            imports: [WebStudioDashboardsModule],
            providers: [{ provide: NavigationService, useValue: nav }],
            inputs: { Provider: server.Provider, ParentTabId: 'tab-1' },
            setup: (instance) => (instance.Data = new ResourceData({ Configuration: { queryParams: {} } })),
        });
        await settle(fixture, 2);
        const component = fixture.componentInstance;
        component.OnFilterValuesChange({ Traffic: 'Human', EventType: null, IdentityConfidence: null, Channel: null });
        await settle(fixture, 3);
        expect(component.Rows).toEqual([]); // the filtered page is waiting for the in-flight lookups
        gate.Resolve();
        await settle(fixture);
        expect(rowIDs(component)).toEqual(['e1', 'e2', 'e4']);
        expect(component.Rows.every((r) => r.PagePath === '/summit-2027')).toBe(true);
        expect(lookupQueries(server, 'MJ: Pages')).toHaveLength(1); // one shared lookup load
        expect(notifySpy).toHaveBeenCalled();
    });

    it('ignores a stale stream response that arrives after a newer filter change', async () => {
        const server = createServer({ Delay: (q) => (q.ExtraFilter === 'IsMachineEvent = 1' ? 60 : 0) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        component.OnFilterValuesChange({ Traffic: 'Machine', EventType: null, IdentityConfidence: null, Channel: null }); // slow
        await new Promise((resolve) => setTimeout(resolve, 10)); // the Machine page request is now in flight
        expect(streamQueries(server).at(-1)?.ExtraFilter).toBe('IsMachineEvent = 1');
        component.OnFilterValuesChange({ Traffic: 'Human', EventType: null, IdentityConfidence: null, Channel: null }); // fast
        await settle(fixture);
        expect(rowIDs(component)).toEqual(['e1', 'e2', 'e4']);
        await new Promise((resolve) => setTimeout(resolve, 100));
        await settle(fixture);
        expect(rowIDs(component)).toEqual(['e1', 'e2', 'e4']); // the late Machine page was dropped
        expect(component.TotalFilteredCount).toBe(3);
    });

    it('ignores a stale inspector response that arrives after a newer selection', async () => {
        const server = createServer({ Delay: (q) => (isInspectorRead(MARCUS)(q) ? 60 : 0) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        component.SelectRow(component.Rows[1]); // Marcus — slow
        component.SelectRow(component.Rows[2]); // Anon — fast
        await new Promise((resolve) => setTimeout(resolve, 100));
        await settle(fixture);
        expect(component.SelectedVisitorID).toBe(ANON);
        expect(component.Inspected?.Visitor.ID).toBe(ANON);
    });

    it('pauses and resumes the stream', async () => {
        const { fixture, component } = await render();
        component.ToggleStreamPause();
        fixture.detectChanges();
        expect(text(fixture, 'vs-live')).toContain('Paused');
        expect(text(fixture, 'vs-pause')).toContain('Resume stream');
        component.ToggleStreamPause();
        await settle(fixture);
        expect(component.IsPaused).toBe(false);
    });

    it('exposes read-only tools that query the server immediately and an aggregate-only agent context (no visitor PII)', async () => {
        const { nav, component, server } = await render();
        expect(tools(nav).map((t) => t.Name)).toEqual(['RefreshVisitors', 'SearchEngagementEvents', 'FilterVisitorsByTraffic', 'FilterVisitorsByIdentity', 'ToggleStreamPause']);
        const traffic = (await tools(nav).find((t) => t.Name === 'FilterVisitorsByTraffic')?.Handler({ traffic: 'Machine' })) as { Success: boolean; Data: { MatchingEventCount: number } };
        expect(traffic).toEqual({ Success: true, Data: { MatchingEventCount: 1 } });
        expect(component.Filters.Traffic).toBe('Machine');
        const before = streamQueries(server).length;
        const search = (await tools(nav).find((t) => t.Name === 'SearchEngagementEvents')?.Handler({ query: 'page' })) as { Success: boolean; Data: { MatchingEventCount: number } };
        expect(streamQueries(server).length).toBe(before + 1); // no debounce for the agent
        expect(search).toEqual({ Success: true, Data: { MatchingEventCount: 1 } });
        const bad = (await tools(nav).find((t) => t.Name === 'FilterVisitorsByIdentity')?.Handler({ identity: 'Robot' })) as { Success: boolean };
        expect(bad.Success).toBe(false);
        const context = lastContext(nav);
        expect(context['FilteredEventCount']).toBe(1);
        expect(context['EventCount']).toBe(4);
        const json = JSON.stringify(context);
        expect(json).toContain('"Surface":"Visitors"');
        expect(json).not.toMatch(/Elena|Marcus|Priya|northstar-demo|0123456789abcdef/);
    });

    it('returns accurate counts from the filter tools when the navigation echoes the URL write synchronously', async () => {
        const nav = echoingNavigationStub();
        const { component, server } = await render({}, nav);
        const before = streamQueries(server).length;
        const traffic = (await tools(nav).find((t) => t.Name === 'FilterVisitorsByTraffic')?.Handler({ traffic: 'Machine' })) as { Success: boolean; Data: { MatchingEventCount: number } };
        expect(traffic).toEqual({ Success: true, Data: { MatchingEventCount: 1 } });
        expect(streamQueries(server).length).toBe(before + 1); // the echo was an acknowledgement, not a second load
        const identity = (await tools(nav).find((t) => t.Name === 'FilterVisitorsByIdentity')?.Handler({ identity: 'Verified' })) as { Success: boolean; Data: { MatchingEventCount: number } };
        expect(identity).toEqual({ Success: true, Data: { MatchingEventCount: 0 } }); // Verified AND Machine
        const search = (await tools(nav).find((t) => t.Name === 'SearchEngagementEvents')?.Handler({ query: 'form' })) as { Success: boolean; Data: { MatchingEventCount: number } };
        expect(search.Success).toBe(true);
        expect(component.IsLoadingPage).toBe(false);
        expect(search.Data.MatchingEventCount).toBe(component.TotalFilteredCount);
    });

    it('returns a stable failure message from the agent tools (never raw provider diagnostics)', async () => {
        const { nav, server } = await render();
        server.Control.Fail = (q) => (isStreamQuery(q) ? 'SQL error near [__mj].[vwEngagementEvents] at line 1' : undefined);
        const result = (await tools(nav).find((t) => t.Name === 'FilterVisitorsByTraffic')?.Handler({ traffic: 'Machine' })) as { Success: boolean; ErrorMessage: string };
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).not.toMatch(/SQL|vwEngagementEvents/);
    });

    it('RefreshVisitors reloads lookups and returns the server counts', async () => {
        const { nav, server } = await render();
        const result = (await tools(nav).find((t) => t.Name === 'RefreshVisitors')?.Handler({})) as { Success: boolean; Data: Record<string, number> };
        expect(result).toEqual({ Success: true, Data: { EventCount: 4, VisitorCount: 4 } });
        expect(lookupQueries(server, 'MJ: Pages')).toHaveLength(2);
    });

    it('keeps visitor search terms out of agent context and tab URL params', async () => {
        const { component, nav } = await render();
        const urlCallsBefore = nav.UpdateTabQueryParams.mock.calls.length;
        component.OnSearch('ana@northstar-demo.example');
        expect(JSON.stringify(lastContext(nav))).not.toContain('ana@northstar-demo.example');
        expect(nav.UpdateTabQueryParams.mock.calls.length).toBe(urlCallsBefore);
    });
});

describe('VisitorsResourceComponent — request ownership, errors and races (DOM)', () => {
    afterEach(() => {
        vi.mocked(WebStudioData.LoadAllWithKeyset).mockClear();
        vi.restoreAllMocks();
    });

    /** Holds the page-2 stream request until released. */
    function holdPageTwo(server: FakeServer) {
        const gate = deferred();
        server.Control.Hold = (q) => (isStreamQuery(q) && q.StartRow === PAGE_SIZE ? gate.Promise : undefined);
        return gate;
    }

    it('clears page loading when a full refresh supersedes a pending NextPage (P1-02)', async () => {
        const server = createServer({ Events: manyEvents(120) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        const gate = holdPageTwo(server);
        const pendingPage = component.NextPage();
        expect(component.IsLoadingPage).toBe(true);
        const refresh = component.RefreshData();
        expect(component.IsLoadingPage).toBe(false); // ownership moved to IsLoading synchronously
        expect(component.IsLoading).toBe(true);
        await refresh;
        gate.Resolve();
        await pendingPage;
        await settle(fixture);
        expect(component.IsLoading).toBe(false);
        expect(component.IsLoadingPage).toBe(false);
        expect(component.CurrentPage).toBe(0); // the superseded page never committed
        expect(button(fixture, 'vs-page-next').disabled).toBe(false);
        await component.NextPage(); // paging still works
        expect(component.CurrentPage).toBe(1);
        expect(component.HasPreviousPage).toBe(true);
    });

    it('clears page loading when a resume supersedes a pending NextPage', async () => {
        const server = createServer({ Events: manyEvents(120) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        component.ToggleStreamPause(); // pause
        await settle(fixture);
        const gate = holdPageTwo(server);
        const pendingPage = component.NextPage();
        component.ToggleStreamPause(); // resume → full load
        await settle(fixture);
        gate.Resolve();
        await pendingPage;
        await settle(fixture);
        expect(component.IsLoading).toBe(false);
        expect(component.IsLoadingPage).toBe(false);
        await component.NextPage();
        expect(component.CurrentPage).toBe(1);
    });

    it('recovers when a refresh fails while a NextPage is pending', async () => {
        const server = createServer({ Events: manyEvents(120) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        const gate = holdPageTwo(server);
        const pendingPage = component.NextPage();
        server.Control.Fail = (q) => (q.ResultType === 'count_only' && q.EntityName === 'MJ: Visitors' ? 'boom' : undefined);
        await component.RefreshData();
        gate.Resolve();
        await pendingPage;
        await settle(fixture);
        expect(component.IsLoading).toBe(false);
        expect(component.IsLoadingPage).toBe(false);
        expect(component.ErrorMessage).toBeTruthy();
        expect(Query(fixture, '[data-testid="vs-load-error"]')).not.toBeNull(); // a banner — the loaded dashboard stays
        expect(Query(fixture, '[data-testid="vs-kpis"]')).not.toBeNull();
        server.Control.Fail = null;
        await component.RefreshData();
        await settle(fixture);
        expect(component.ErrorMessage).toBeNull();
        expect(Query(fixture, '[data-testid="vs-load-error"]')).toBeNull();
    });

    it('shows a failed page inside the stream card, keeps KPIs + inspector, and clears it after a successful filter change', async () => {
        const server = createServer({ Events: manyEvents(120) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        server.Control.Fail = (q) => (isStreamQuery(q) && q.StartRow === PAGE_SIZE ? 'raw provider error' : undefined);
        await component.NextPage();
        await settle(fixture);
        expect(component.PageErrorMessage).toBeTruthy();
        expect(text(fixture, 'vs-page-error')).not.toContain('raw provider error');
        expect(component.ErrorMessage).toBeNull();
        expect(component.CurrentPage).toBe(0); // the failed page never committed
        expect(Query(fixture, '[data-testid="vs-kpis"]')).not.toBeNull();
        expect(Query(fixture, '[data-testid="vs-profile"]')).not.toBeNull();
        component.OnFilterValuesChange({ Traffic: 'Human', EventType: null, IdentityConfidence: null, Channel: null });
        await settle(fixture);
        expect(component.PageErrorMessage).toBeNull();
        expect(Query(fixture, '[data-testid="vs-page-error"]')).toBeNull();
    });

    it('never skips a retry of the same request after a failure', async () => {
        const server = createServer({ Events: manyEvents(120) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        server.Control.Fail = (q) => (isStreamQuery(q) && q.ExtraFilter === 'IsMachineEvent = 1' ? 'boom' : undefined);
        component.OnFilterValuesChange({ Traffic: 'Machine', EventType: null, IdentityConfidence: null, Channel: null });
        await settle(fixture);
        expect(component.PageErrorMessage).toBeTruthy();
        server.Control.Fail = null;
        const before = streamQueries(server).length;
        component.OnFilterValuesChange({ Traffic: 'Machine', EventType: null, IdentityConfidence: null, Channel: null }); // same filter again
        await settle(fixture);
        expect(streamQueries(server).length).toBe(before + 1);
        expect(component.PageErrorMessage).toBeNull();
        expect(component.TotalFilteredCount).toBe(40);
        component.OnFilterValuesChange({ Traffic: null, EventType: null, IdentityConfidence: null, Channel: null });
        await settle(fixture);
        server.Control.Fail = (q) => (isStreamQuery(q) && q.StartRow === PAGE_SIZE ? 'boom' : undefined);
        await component.NextPage();
        await settle(fixture);
        server.Control.Fail = null;
        expect(component.PageErrorMessage).toBeTruthy();
        expect(component.CurrentPage).toBe(0);
        button(fixture, 'vs-page-retry').click(); // stream-card Retry reloads the page that failed
        await settle(fixture);
        expect(component.PageErrorMessage).toBeNull();
        expect(component.CurrentPage).toBe(1);
    });

    it('uses one immutable snapshot per request: search typed during a load never mixes into it (P2-01)', async () => {
        const server = createServer();
        const { fixture, component } = await render({}, createNavigationStub(), server);
        const gate = deferred();
        server.Control.Hold = (q) => (isStreamQuery(q) && q.Parameters?.['pattern'] === '%form%' ? gate.Promise : undefined);
        component.OnSearch('form');
        await afterDebounce(fixture); // the 'form' request is now held
        component.OnSearch('expose');
        gate.Resolve();
        await afterDebounce(fixture);
        const patterns = streamQueries(server).map((q) => q.Parameters?.['pattern']).filter(Boolean);
        expect(patterns).toEqual(['%form%', '%expose%']); // the newer search was not suppressed
        expect(rowIDs(component)).toEqual(['e4']);
        expect(component.TotalFilteredCount).toBe(1);
    });

    it('cancels a pending search debounce on an immediate filter change, so it cannot reset later paging (P2-03)', async () => {
        const server = createServer({ Events: manyEvents(120) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        component.OnSearch('page'); // matches every event
        component.OnFilterValuesChange({ Traffic: 'Human', EventType: null, IdentityConfidence: null, Channel: null });
        await settle(fixture);
        expect(component.TotalFilteredCount).toBe(80);
        await component.NextPage();
        expect(component.CurrentPage).toBe(1);
        await afterDebounce(fixture); // the old debounce window has passed
        expect(component.CurrentPage).toBe(1);
        expect(streamQueries(server).at(-1)?.StartRow).toBe(PAGE_SIZE);
    });

    it('paging during a pending search debounce applies the search from page 1 instead', async () => {
        const server = createServer({ Events: manyEvents(120) });
        const { fixture, component } = await render({}, createNavigationStub(), server);
        component.OnSearch('page');
        await component.NextPage();
        await settle(fixture);
        expect(component.CurrentPage).toBe(0);
        expect(streamQueries(server).at(-1)).toMatchObject({ StartRow: 0, Parameters: { pattern: '%page%' } });
        const count = streamQueries(server).length;
        await afterDebounce(fixture);
        expect(streamQueries(server).length).toBe(count); // the cancelled debounce never fires
    });

    it('shares an identical in-flight stream request instead of sending it twice', async () => {
        const server = createServer();
        const { fixture, component } = await render({}, createNavigationStub(), server);
        const gate = deferred();
        server.Control.Hold = (q) => (isStreamQuery(q) && q.ExtraFilter === 'IsMachineEvent = 1' ? gate.Promise : undefined);
        const before = streamQueries(server).length;
        component.OnFilterValuesChange({ Traffic: 'Machine', EventType: null, IdentityConfidence: null, Channel: null });
        component.OnFilterValuesChange({ Traffic: 'Machine', EventType: null, IdentityConfidence: null, Channel: null });
        gate.Resolve();
        await settle(fixture);
        expect(streamQueries(server).length).toBe(before + 1);
        expect(rowIDs(component)).toEqual(['e3']);
    });

    it('clears the previous profile immediately on a new selection and shows an inspector error (with Retry) on failure (P2-05)', async () => {
        const server = createServer();
        const { fixture, component, nav } = await render({}, createNavigationStub(), server);
        expect(component.Inspected?.Visitor.ID).toBe(ELENA);
        server.Control.Fail = (q) => (isInspectorRead(MARCUS)(q) ? 'driver exploded' : undefined);
        component.SelectRow(component.Rows[1]);
        expect(component.SelectedVisitorID).toBe(MARCUS);
        expect(component.Inspected).toBeNull(); // never Elena's profile while Marcus is highlighted
        await settle(fixture);
        expect(component.InspectorError).toBeTruthy();
        expect(text(fixture, 'vs-inspector-error')).not.toContain('driver exploded');
        expect(Query(fixture, '[data-testid="vs-profile"]')).toBeNull();
        expect(lastContext(nav)).toMatchObject({ HasSelectedVisitor: false });
        expect(JSON.stringify(lastContext(nav))).not.toContain('Verified","SelectedVisitorConsent');
        server.Control.Fail = null;
        button(fixture, 'vs-inspector-retry').click();
        await settle(fixture);
        expect(component.InspectorError).toBeNull();
        expect(component.Inspected?.Visitor.ID).toBe(MARCUS);
        expect(lastContext(nav)).toMatchObject({ HasSelectedVisitor: true });
    });

    it('a live poll never overrides a pending deep-linked selection (P2-06)', async () => {
        const server = createServer();
        const { fixture, component } = await render({}, createNavigationStub(), server);
        const gate = deferred();
        server.Control.Hold = (q) => (isInspectorRead(MARCUS)(q) ? gate.Promise : undefined);
        deliverParams(component, { visitor: MARCUS });
        expect(component.SelectedVisitorID).toBe(MARCUS); // the desired selection moved at once
        await component.LoadData(); // a live poll completes while Marcus is still loading
        gate.Resolve();
        await settle(fixture);
        expect(component.SelectedVisitorID).toBe(MARCUS);
        expect(component.Inspected?.Visitor.ID).toBe(MARCUS);
    });

    it('clears both selection and profile when the inspected visitor is deleted between polls', async () => {
        const server = createServer();
        const { fixture, component } = await render({}, createNavigationStub(), server);
        component.SelectRow(component.Rows[1]);
        await settle(fixture);
        expect(component.Inspected?.Visitor.ID).toBe(MARCUS);
        server.Data.Visitors = server.Data.Visitors.filter((v) => v.ID !== MARCUS);
        await component.LoadData();
        await settle(fixture);
        expect(component.SelectedVisitorID).toBeNull();
        expect(component.Inspected).toBeNull();
    });

    it('defers the missing-visitor fallback until the newly filtered page commits', async () => {
        const { fixture, component } = await render();
        expect(component.SelectedVisitorID).toBe(ELENA);
        deliverParams(component, { visitor: MISSING, traffic: 'Machine' });
        await settle(fixture);
        expect(rowIDs(component)).toEqual(['e3']);
        expect(component.SelectedVisitorID).toBe(ANON); // default of the NEW (machine) page, not the old one
        expect(component.Inspected?.Visitor.ID).toBe(ANON);
    });

    it('never sends a malformed ?visitor= to SQL and falls back to the page default', async () => {
        installUserSettings(saved({ InspectorCollapsed: true }));
        const { component, server } = await render({ visitor: "x' OR 1=1 --" });
        expect(allQueries(server).some((q) => filterOf(q).includes('1=1'))).toBe(false);
        expect(component.SelectedVisitorID).toBe(ELENA);
        expect(component.InspectorCollapsed).toBe(true);
    });

    it('clears the selection when external navigation removes ?visitor=, and never replays an unchanged one', async () => {
        const { fixture, component } = await render({ visitor: MARCUS });
        expect(component.SelectedVisitorID).toBe(MARCUS);
        component.SelectRow(component.Rows[2]); // the user picks Anon
        await settle(fixture);
        deliverParams(component, { visitor: MARCUS }); // unchanged external target — e.g. a re-delivery
        await settle(fixture);
        expect(component.SelectedVisitorID).toBe(ANON);
        deliverParams(component, {}); // the external target was cleared
        await settle(fixture);
        expect(component.SelectedVisitorID).toBe(ELENA); // falls back to the page default
    });

    it('treats its own filter echo as an acknowledgement: no replayed ?q= or ?visitor=, no reopened inspector (P2-10)', async () => {
        installUserSettings();
        const nav = echoingNavigationStub({ q: 'original', visitor: MARCUS });
        const { fixture, component } = await render({ q: 'original', visitor: MARCUS }, nav);
        expect(nav.Current().q).toBeUndefined(); // the consumed ?q= was removed from the tab params
        component.OnSearch('expose');
        await afterDebounce(fixture);
        component.SelectRow(component.Rows[0]); // Anon (e4)
        await settle(fixture);
        component.ToggleInspector(); // collapse
        component.OnFilterValuesChange({ Traffic: 'Human', EventType: null, IdentityConfidence: null, Channel: null });
        await settle(fixture);
        expect(component.Filters.SearchText).toBe('expose');
        expect(component.SelectedVisitorID).toBe(ANON);
        expect(component.InspectorCollapsed).toBe(true);
        expect(JSON.stringify(nav.UpdateTabQueryParams.mock.calls.map((c) => c[1]))).not.toMatch(/expose|original/);
    });
});

/** In-memory `MJ: User Settings` behind `UserInfoEngine.Instance` (what the ng-shared pref helpers call). */
function installUserSettings(saved: Record<string, string> = {}) {
    const settings = new Map<string, string>(Object.entries(saved));
    const stub = {
        GetSetting: vi.fn((key: string) => settings.get(key)),
        SetSetting: vi.fn(async (key: string, value: string) => {
            settings.set(key, value);
            return true;
        }),
    };
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(stub as object as UserInfoEngine);
    return stub;
}

function savedPrefs(stub: ReturnType<typeof installUserSettings>): Record<string, unknown> | null {
    const call = stub.SetSetting.mock.calls.filter((c) => c[0] === VISITORS_PREFS_KEY).at(-1);
    return call ? (JSON.parse(call[1]) as Record<string, unknown>) : null;
}

function saved(prefs: Record<string, unknown>): Record<string, string> {
    return { [VISITORS_PREFS_KEY]: JSON.stringify(prefs) };
}

function splitter(fixture: ComponentFixture<VisitorsResourceComponent>): HTMLElement {
    const el = Query(fixture, '[data-testid="vs-splitter"]') as HTMLElement | null;
    if (!el) throw new Error('splitter not rendered');
    return el;
}

function pointer(type: string, clientX: number, button = 0): PointerEvent {
    // jsdom lacks the PointerEvent constructor; a MouseEvent carries clientX/button and dispatches under the pointer* type.
    return new MouseEvent(type, { clientX, button, bubbles: true, cancelable: true }) as PointerEvent;
}

describe('VisitorsResourceComponent — persisted layout, pause + filters (DOM)', () => {
    afterEach(() => {
        CancelPendingUserJsonSetting();
        vi.restoreAllMocks();
    });

    it('renders an accessible splitter at the default width when nothing is saved', async () => {
        installUserSettings();
        const { fixture, component } = await render();
        const handle = splitter(fixture);
        expect(handle.getAttribute('role')).toBe('separator');
        expect(handle.getAttribute('aria-orientation')).toBe('vertical');
        expect(handle.getAttribute('tabindex')).toBe('0');
        expect(handle.getAttribute('aria-valuenow')).toBe(String(DEFAULT_INSPECTOR_WIDTH_PX));
        expect(handle.getAttribute('aria-valuemin')).toBe(String(MIN_INSPECTOR_WIDTH_PX));
        expect(handle.getAttribute('aria-valuemax')).toBe(String(MAX_INSPECTOR_WIDTH_PX));
        expect(component.IsPaused).toBe(false);
        expect(component.InspectorCollapsed).toBe(false);
    });

    it('restores width (clamped), collapsed, paused and filters from the saved prefs', async () => {
        installUserSettings(saved({ InspectorWidthPx: 9000, InspectorCollapsed: true, IsPaused: true, Filters: { SearchText: '', EventType: null, IdentityConfidence: null, Traffic: 'Machine', Channel: null } }));
        const { fixture, nav, component } = await render();
        expect(component.InspectorWidthPx).toBe(MAX_INSPECTOR_WIDTH_PX);
        expect(component.InspectorCollapsed).toBe(true);
        expect(Query(fixture, '[data-testid="vs-inspector"]')).toBeNull();
        expect(Query(fixture, '[data-testid="vs-splitter"]')).toBeNull();
        expect(Query(fixture, '[data-testid="vs-main"]')?.classList.contains('vs-main--inspector-collapsed')).toBe(true);
        expect(component.IsPaused).toBe(true);
        expect(Query(fixture, '[data-testid="vs-live"]')?.textContent).toContain('Paused');
        expect(rowIDs(component)).toEqual(['e3']);
        // Restored dropdown filters are mirrored to the URL so the tab deep-links the same view.
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { q: null, type: null, identity: null, traffic: 'Machine', channel: null }, expect.anything());
    });

    it('lets filter query params override the saved filters entirely', async () => {
        installUserSettings(saved({ Filters: { SearchText: 'marcus', Traffic: 'Machine' } }));
        const { component } = await render({ identity: 'Verified' });
        expect(component.Filters).toEqual({ SearchText: '', EventType: null, IdentityConfidence: 'Verified', Traffic: null, Channel: null });
        expect(rowIDs(component)).toEqual(['e1']);
    });

    it('uses saved search text when no filter params are present (without pushing it to the URL)', async () => {
        installUserSettings(saved({ Filters: { SearchText: 'expose' } }));
        const { nav, component } = await render();
        expect(component.Filters.SearchText).toBe('expose');
        expect(rowIDs(component)).toEqual(['e4']);
        expect(nav.UpdateTabQueryParams).not.toHaveBeenCalled();
    });

    it('persists search, filter, reset and query-param filter changes', async () => {
        const stub = installUserSettings();
        const { component } = await render();
        component.OnSearch('elena');
        component.OnFilterValuesChange({ Traffic: 'Human', EventType: null, IdentityConfidence: null, Channel: 'Web' });
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)?.['Filters']).toEqual({ SearchText: 'elena', EventType: null, IdentityConfidence: null, Traffic: 'Human', Channel: 'Web' });
        component.ResetFilters();
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)?.['Filters']).toEqual({ SearchText: 'elena', EventType: null, IdentityConfidence: null, Traffic: null, Channel: null });
        deliverParams(component, { type: 'Page View' });
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)?.['Filters']).toMatchObject({ SearchText: '', EventType: 'Page View' });
    });

    it('persists the stream pause state', async () => {
        const stub = installUserSettings();
        const { component } = await render();
        component.ToggleStreamPause();
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)).toMatchObject({ IsPaused: true });
    });

    it('resizes with ArrowLeft (wider) / ArrowRight (narrower), clamps at the limits, and resets on double-click', async () => {
        const stub = installUserSettings();
        const { fixture, component } = await render();
        const handle = splitter(fixture);
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX + INSPECTOR_KEYBOARD_STEP_PX);
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX - INSPECTOR_KEYBOARD_STEP_PX);
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        expect(component.InspectorWidthPx).toBe(MAX_INSPECTOR_WIDTH_PX);
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        expect(component.InspectorWidthPx).toBe(MIN_INSPECTOR_WIDTH_PX);
        fixture.detectChanges();
        expect(handle.getAttribute('aria-valuenow')).toBe(String(MIN_INSPECTOR_WIDTH_PX));
        handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX);
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)).toMatchObject({ InspectorWidthPx: DEFAULT_INSPECTOR_WIDTH_PX });
    });

    it('drags via window pointer listeners (left widens), clamps, persists on release and removes its listeners', async () => {
        const stub = installUserSettings();
        const add = vi.spyOn(window, 'addEventListener');
        const remove = vi.spyOn(window, 'removeEventListener');
        const { fixture, component } = await render();
        splitter(fixture).dispatchEvent(pointer('pointerdown', 800));
        expect(component.IsResizingInspector).toBe(true);
        expect(add.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['pointermove', 'pointerup']));
        window.dispatchEvent(pointer('pointermove', 760));
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX + 40);
        window.dispatchEvent(pointer('pointermove', 0));
        expect(component.InspectorWidthPx).toBe(MAX_INSPECTOR_WIDTH_PX);
        window.dispatchEvent(pointer('pointermove', 2000));
        expect(component.InspectorWidthPx).toBe(MIN_INSPECTOR_WIDTH_PX);
        window.dispatchEvent(pointer('pointerup', 2000));
        expect(component.IsResizingInspector).toBe(false);
        expect(remove.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['pointermove', 'pointerup']));
        window.dispatchEvent(pointer('pointermove', 700)); // listener gone — no further change
        expect(component.InspectorWidthPx).toBe(MIN_INSPECTOR_WIDTH_PX);
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)).toMatchObject({ InspectorWidthPx: MIN_INSPECTOR_WIDTH_PX });
    });

    it('ignores non-primary buttons and removes in-flight drag listeners on destroy, flushing the pending write', async () => {
        const stub = installUserSettings();
        const remove = vi.spyOn(window, 'removeEventListener');
        const { fixture, component } = await render();
        splitter(fixture).dispatchEvent(pointer('pointerdown', 800, 2));
        expect(component.IsResizingInspector).toBe(false);
        splitter(fixture).dispatchEvent(pointer('pointerdown', 800));
        window.dispatchEvent(pointer('pointermove', 780));
        component.ToggleStreamPause();
        fixture.destroy();
        await Promise.resolve();
        expect(remove.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['pointermove', 'pointerup']));
        const width = component.InspectorWidthPx;
        window.dispatchEvent(pointer('pointermove', 100));
        expect(component.InspectorWidthPx).toBe(width);
        expect(savedPrefs(stub)).toMatchObject({ IsPaused: true });
    });

    it('collapses and expands the inspector from the toggle button (aria-expanded) and persists it', async () => {
        const stub = installUserSettings();
        const { fixture, component } = await render();
        const toggle = () => Query(fixture, '[data-testid="vs-inspector-toggle"]') as HTMLButtonElement;
        expect(toggle().getAttribute('aria-expanded')).toBe('true');
        toggle().click();
        fixture.detectChanges();
        expect(component.InspectorCollapsed).toBe(true);
        expect(toggle().getAttribute('aria-expanded')).toBe('false');
        expect(Query(fixture, '[data-testid="vs-inspector"]')).toBeNull();
        expect(Query(fixture, '[data-testid="vs-splitter"]')).toBeNull();
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)).toMatchObject({ InspectorCollapsed: true });
        toggle().click();
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="vs-inspector"]')).not.toBeNull();
    });

    it('preserves saved layout when the tab synchronously replays a deep link (H1)', async () => {
        const stub = installUserSettings(saved({ InspectorWidthPx: 511, InspectorCollapsed: true, IsPaused: true }));
        const params = { traffic: 'Machine' };
        const nav = { ...createNavigationStub(), ObserveTabQueryParams: vi.fn(() => of(params)) };
        const { fixture, component } = await render(params, nav);
        expect(component.Filters.Traffic).toBe('Machine'); // the staged deep link was applied over the restored prefs
        expect(component.InspectorWidthPx).toBe(511);
        fixture.destroy();
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(JSON.parse(stub.GetSetting(VISITORS_PREFS_KEY) ?? '{}')).toMatchObject({ InspectorWidthPx: 511, InspectorCollapsed: true, IsPaused: true });
    });

    it('selects ?visitor=<VisitorID> after load, and again when the param changes later (H2)', async () => {
        installUserSettings(saved({ InspectorCollapsed: true }));
        const { fixture, component } = await render({ visitor: MARCUS.toLowerCase() });
        expect(UUIDsEqual(component.SelectedVisitorID, MARCUS)).toBe(true);
        expect(component.InspectorCollapsed).toBe(false); // the navigation asked to show this visitor
        expect(Query(fixture, '[data-testid="vs-profile-name"]')?.textContent).toContain('Marcus Hale');
        deliverParams(component, { visitor: ANON });
        await settle(fixture);
        expect(component.SelectedVisitorID).toBe(ANON);
        expect(component.Filters.SearchText).toBe(''); // an opaque ID — never turned into a search
    });

    it('deep-links ?visitor= to a visitor that is NOT on the current page by loading that one visitor directly', async () => {
        installUserSettings(saved({ InspectorCollapsed: true }));
        const { fixture, component, server } = await render({ visitor: FAR });
        expect(component.Rows.some((r) => UUIDsEqual(r.VisitorID, FAR))).toBe(false);
        expect(component.SelectedVisitorID).toBe(FAR);
        expect(component.InspectorCollapsed).toBe(false);
        expect(Query(fixture, '[data-testid="vs-profile-name"]')?.textContent).toContain('Priya Faraday');
        expect(component.Inspected?.EventCount).toBe(0);
        expect(server.Batches.flat()).toContainEqual({ EntityName: 'MJ: Visitors', ExtraFilter: `ID = '${FAR}'`, ResultType: 'entity_object', MaxRows: 1, SkipTotalRowCount: true });
        // The page visitor hydration never widened to include the deep-linked visitor.
        const pageRead = server.Batches.flat().find((q) => q.EntityName === 'MJ: Visitors' && q.ResultType === 'simple');
        expect(pageRead?.ExtraFilter).not.toContain(FAR);
    });

    it('falls back to the page default when ?visitor= does not exist', async () => {
        installUserSettings(saved({ InspectorCollapsed: true }));
        const { component } = await render({ visitor: MISSING });
        expect(component.SelectedVisitorID).toBe(ELENA); // default: newest human event on the page
        expect(component.Inspected?.Visitor.ID).toBe(ELENA);
        expect(component.InspectorCollapsed).toBe(true); // a missing visitor does not force the panel open
    });

    it('keeps restored and typed search text when its own filter sync echoes back through the tab (M3)', async () => {
        installUserSettings(saved({ Filters: { SearchText: 'expose', Traffic: 'Human' } }));
        const nav = echoingNavigationStub();
        const { fixture, component } = await render({}, nav);
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { q: null, type: null, identity: null, traffic: 'Human', channel: null }, expect.anything());
        expect(component.Filters).toMatchObject({ SearchText: 'expose', Traffic: 'Human' });
        component.OnSearch('elena');
        component.OnFilterValuesChange({ Traffic: null, EventType: null, IdentityConfidence: 'Verified', Channel: null });
        expect(component.Filters).toMatchObject({ SearchText: 'elena', IdentityConfidence: 'Verified', Traffic: null });
        await afterDebounce(fixture);
        expect(rowIDs(component)).toEqual(['e1']);
        // External navigation is still a complete filter state.
        nav.Emit({ channel: 'Web' });
        expect(component.Filters).toMatchObject({ SearchText: '', IdentityConfidence: null, Channel: 'Web' });
        // Search text never reaches the URL.
        expect(JSON.stringify(nav.UpdateTabQueryParams.mock.calls)).not.toMatch(/expose|elena/);
        expect(nav.UpdateTabQueryParams.mock.calls.every((c) => c[1]['q'] == null)).toBe(true);
    });

    it('gives each instance a unique inspector id and drops aria-controls while the inspector is collapsed (L3)', async () => {
        installUserSettings();
        const first = await render();
        const id = (f: typeof first.fixture) => (Query(f, '[data-testid="vs-inspector"]') as HTMLElement).id;
        const secondFixture = TestBed.createComponent(VisitorsResourceComponent); // a second instance, never initialized
        const secondID = secondFixture.componentInstance.InspectorElementId;
        secondFixture.destroy();
        expect(id(first.fixture)).toBe(first.component.InspectorElementId);
        expect(secondID).not.toBe(first.component.InspectorElementId);
        const toggle = Query(first.fixture, '[data-testid="vs-inspector-toggle"]') as HTMLButtonElement;
        expect(toggle.getAttribute('aria-controls')).toBe(id(first.fixture));
        expect(splitter(first.fixture).getAttribute('aria-controls')).toBe(id(first.fixture));
        toggle.click();
        first.fixture.detectChanges();
        expect(toggle.getAttribute('aria-controls')).toBeNull();
    });

    it('ends the drag on window blur and ignores moves from another pointer (L2)', async () => {
        installUserSettings();
        const { fixture, component } = await render();
        splitter(fixture).dispatchEvent(pointerWithId('pointerdown', 800, 7));
        window.dispatchEvent(pointerWithId('pointermove', 700, 9)); // a second pointer — ignored
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX);
        window.dispatchEvent(pointerWithId('pointermove', 780, 7));
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX + 20);
        window.dispatchEvent(pointerWithId('pointerup', 780, 9)); // another pointer's release does not end this drag
        expect(component.IsResizingInspector).toBe(true);
        window.dispatchEvent(new Event('blur'));
        expect(component.IsResizingInspector).toBe(false);
    });
});

/** A pointer event carrying a `pointerId` (jsdom has no PointerEvent constructor). */
function pointerWithId(type: string, clientX: number, pointerId: number): PointerEvent {
    const event = pointer(type, clientX);
    Object.defineProperty(event, 'pointerId', { value: pointerId });
    return event;
}

/**
 * A navigation stub whose tab params live in a BehaviorSubject: `UpdateTabQueryParams` merges (null
 * removes) and re-emits, so the component receives the echo of its own URL writes like in Explorer.
 */
function echoingNavigationStub(initial: Record<string, string> = {}) {
    const params$ = new BehaviorSubject<Record<string, string>>(initial);
    const merge = (_tabId: string, update: Record<string, string | null>): void => {
        const next = { ...params$.value };
        for (const [key, value] of Object.entries(update)) {
            if (value == null) delete next[key];
            else next[key] = value;
        }
        params$.next(next);
    };
    return {
        ...createNavigationStub(),
        ObserveTabQueryParams: vi.fn(() => params$.asObservable()),
        UpdateTabQueryParams: vi.fn(merge),
        Emit: (next: Record<string, string>) => params$.next(next),
        Current: (): Record<string, string> => params$.value,
    };
}
