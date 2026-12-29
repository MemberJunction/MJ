// ResolverBase transitively pulls in type-graphql decorators, which need the
// Reflect.metadata polyfill at import time.
import 'reflect-metadata';
import { describe, it, expect } from 'vitest';
import { EntityFieldTSType } from '@memberjunction/core';
import type { EntityInfo, IMetadataProvider, RunViewParameters, UserInfo } from '@memberjunction/core';
import { PostgreSQLDataProvider } from '@memberjunction/postgresql-dataprovider';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { ResolverBase } from '../generic/ResolverBase.js';
// The Web Studio Visitors stream builds these clauses in the browser and sends them through the
// GraphQL RunView boundary. The builders are pure TypeScript with no Angular imports, so the
// probe exercises the exact strings production sends against the real screens below.
import {
    BuildLikeContainsPattern,
    BuildStreamFilter,
    DEFAULT_VISITOR_BASE_VIEW,
    EmptySearchMatches,
    type StreamFilterSQL,
    type StreamSearchMatches,
    type StreamSubqueryViews,
} from '../../../Angular/Explorer/dashboards/src/WebStudio/visitors-filter-sql';
import { STREAM_ORDER_BY } from '../../../Angular/Explorer/dashboards/src/WebStudio/visitors-queries';
import type { VisitorStreamFilters } from '../../../Angular/Explorer/dashboards/src/WebStudio/visitors-view-model';

/**
 * Execution-backed probe for the Visitors stream filter: every generated `ExtraFilter` and the
 * `OrderBy` must pass, on BOTH dialects,
 * 1. the GraphQL boundary screen (`ResolverBase.assertClientClauseUsesEntityBaseViews`: stacked
 *    statements, balance, backslash-in-literal, then `ClientClauseScreen`), with and without a user;
 * 2. the provider's own `PrepareExtraFilterSQL` (parameter binding + `TransformExternalSQLClause`
 *    + balance), with the single `@pattern` parameter bound to one placeholder however often it
 *    appears.
 */

interface FieldSpec { Name: string; TSType: EntityFieldTSType }

const text = (...names: string[]): FieldSpec[] => names.map((Name) => ({ Name, TSType: EntityFieldTSType.String }));

const ENGAGEMENT_EVENT_FIELDS: FieldSpec[] = [
    ...text('ID', 'VisitorID', 'EventType', 'Channel', 'SourceEntity', 'SourceRecordID', 'SplitTestVariantID', 'PageURL', 'UTMSource', 'UTMCampaign'),
    { Name: 'IsMachineEvent', TSType: EntityFieldTSType.Boolean },
    { Name: 'OccurredAt', TSType: EntityFieldTSType.Date },
];

function entity(name: string, baseView: string, baseTable: string, fields: FieldSpec[]): EntityInfo {
    return {
        ID: name,
        Name: name,
        SchemaName: '__mj',
        BaseView: baseView,
        BaseTable: baseTable,
        Fields: fields.map((f) => ({ ...f, NeedsQuotes: f.TSType === EntityFieldTSType.String })),
        // The boundary screen asks, per subquery target, for unscoped read access.
        GetUserPermisions: () => ({ CanRead: true }),
        GetEffectiveRowFilterWhereClause: () => '',
        GetDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;
}

const ENGAGEMENT_EVENTS = entity('MJ: Engagement Events', 'vwEngagementEvents', 'EngagementEvent', ENGAGEMENT_EVENT_FIELDS);
const VISITORS = entity('MJ: Visitors', 'vwVisitors', 'Visitor', text('ID', 'VisitorKeyHash', 'IdentityConfidence', 'EnrichmentProfile', 'PrincipalEntity', 'PrincipalRecordID'));
const USERS = entity('MJ: Users', 'vwUsers', 'User', text('ID', 'Name', 'Email'));

type Dialect = 'sqlserver' | 'postgresql';

/** The metadata the resolver screens against (`PlatformKey` picks the parser dialect). */
function metadataProvider(dialect: Dialect): IMetadataProvider {
    return { PlatformKey: dialect, Entities: [ENGAGEMENT_EVENTS, VISITORS, USERS] } as unknown as IMetadataProvider;
}

const fakeUser = (): UserInfo => ({ ID: 'U1', Email: 'tester@example.com' }) as unknown as UserInfo;

class Probe extends ResolverBase {
    public Screen(clause: string, label: string, dialect: Dialect, user?: UserInfo): void {
        this.assertClientClauseUsesEntityBaseViews(clause, label, metadataProvider(dialect), user);
    }
}

/** Reaches the database providers' protected clause preparation. */
interface PreparesClauses {
    PrepareExtraFilterSQL(extraFilter: string, entityInfo: EntityInfo, parameters?: RunViewParameters, queryParameters?: Array<{ Name: string; Value: unknown }>): string;
    TransformExternalSQLClause(clause: string, entityInfo: EntityInfo): string;
}

function databaseProvider(dialect: Dialect): PreparesClauses {
    return (dialect === 'postgresql' ? new PostgreSQLDataProvider() : new SQLServerDataProvider()) as unknown as PreparesClauses;
}

const VIEWS_WITH_USERS: StreamSubqueryViews = { Visitors: DEFAULT_VISITOR_BASE_VIEW, Users: { SchemaName: '__mj', BaseView: 'vwUsers' } };
const VIEWS_WITHOUT_USERS: StreamSubqueryViews = { Visitors: DEFAULT_VISITOR_BASE_VIEW, Users: null };

function filters(overrides: Partial<VisitorStreamFilters>): VisitorStreamFilters {
    return { SearchText: '', EventType: null, IdentityConfidence: null, Traffic: null, Channel: null, ...overrides };
}

const PAGE_MATCHES: StreamSearchMatches = {
    PageIDs: ['A1B2C3D4-0000-4000-8000-00000000ABCD'],
    VariantIDs: ['10000000-0000-4000-8000-000000000009'],
};

const CASES: Array<{ Name: string; Filter: StreamFilterSQL }> = [
    { Name: 'ordinary search', Filter: BuildStreamFilter(filters({ SearchText: 'Elena' }), VIEWS_WITH_USERS, EmptySearchMatches()) },
    ...['%', '_', '[', '!', "'", '\\', "O'Brien\\%_[!x]", 'a]b', '--', '/*', ';'].map((s) => ({
        Name: `search containing ${JSON.stringify(s)}`,
        Filter: BuildStreamFilter(filters({ SearchText: s }), VIEWS_WITH_USERS, EmptySearchMatches()),
    })),
    { Name: 'identity Anonymous', Filter: BuildStreamFilter(filters({ IdentityConfidence: 'Anonymous' }), VIEWS_WITH_USERS, EmptySearchMatches()) },
    { Name: 'identity Verified', Filter: BuildStreamFilter(filters({ IdentityConfidence: 'Verified' }), VIEWS_WITH_USERS, EmptySearchMatches()) },
    {
        Name: 'every filter + search + page/variant matches',
        Filter: BuildStreamFilter(
            filters({ SearchText: 'pricing', EventType: 'Page View', IdentityConfidence: 'Anonymous', Traffic: 'Human', Channel: 'Web' }),
            VIEWS_WITH_USERS,
            PAGE_MATCHES,
        ),
    },
    { Name: 'machine traffic', Filter: BuildStreamFilter(filters({ Traffic: 'Machine' }), VIEWS_WITH_USERS, EmptySearchMatches()) },
    { Name: 'search without MJ: Users metadata', Filter: BuildStreamFilter(filters({ SearchText: 'smith' }), VIEWS_WITHOUT_USERS, EmptySearchMatches()) },
];

describe.each<Dialect>(['sqlserver', 'postgresql'])('Visitors stream clauses on %s', (dialect) => {
    it.each(CASES)('$Name passes the GraphQL boundary screen (anonymous + user)', ({ Filter }) => {
        expect(() => new Probe().Screen(Filter.ExtraFilter, 'ExtraFilter', dialect)).not.toThrow();
        expect(() => new Probe().Screen(Filter.ExtraFilter, 'ExtraFilter', dialect, fakeUser())).not.toThrow();
    });

    it.each(CASES)('$Name binds and transforms in the database provider', ({ Filter }) => {
        const bound: Array<{ Name: string; Value: unknown }> = [];
        const sql = databaseProvider(dialect).PrepareExtraFilterSQL(Filter.ExtraFilter, ENGAGEMENT_EVENTS, Filter.Parameters, bound);
        expect(sql).not.toContain('@pattern');
        if (Filter.Parameters) {
            // One placeholder, reused by every LIKE in the clause (including the nested subqueries).
            expect(bound).toHaveLength(1);
            expect(bound[0].Value).toBe(Filter.Parameters['pattern']);
            const placeholder = dialect === 'postgresql' ? '$1' : '@p0';
            expect(sql.split(placeholder).length - 1).toBeGreaterThanOrEqual(8);
        } else {
            expect(bound).toHaveLength(0);
        }
        if (dialect === 'postgresql') {
            expect(sql).not.toMatch(/\[\w+\]/); // every bracketed identifier was converted
            if (Filter.ExtraFilter.includes('vwVisitors')) expect(sql).toContain('"__mj"."vwVisitors"');
            if (Filter.Parameters) expect(sql).toContain('LOWER("PageURL") LIKE $1 ESCAPE \'!\'');
        }
    });

    it('the stream ORDER BY passes the screen and transforms', () => {
        expect(() => new Probe().Screen(STREAM_ORDER_BY, 'OrderBy', dialect, fakeUser())).not.toThrow();
        const sql = databaseProvider(dialect).TransformExternalSQLClause(STREAM_ORDER_BY, ENGAGEMENT_EVENTS);
        expect(sql).toBe(dialect === 'postgresql' ? '"OccurredAt" DESC, "ID" DESC' : STREAM_ORDER_BY);
    });
});

describe('Visitors stream clause contract', () => {
    it('never puts search text into the SQL text — only into the bound parameter', () => {
        const filter = BuildStreamFilter(filters({ SearchText: "x' OR 1=1 --\\" }), VIEWS_WITH_USERS, EmptySearchMatches());
        expect(filter.ExtraFilter).not.toContain('1=1');
        expect(filter.ExtraFilter).not.toContain('\\');
        expect(filter.Parameters).toEqual({ pattern: BuildLikeContainsPattern("x' OR 1=1 --\\") });
    });

    it('PostgreSQL turns the linked-user subquery into quoted identifiers with a text cast', () => {
        const filter = BuildStreamFilter(filters({ SearchText: 'smith' }), VIEWS_WITH_USERS, EmptySearchMatches());
        const sql = databaseProvider('postgresql').PrepareExtraFilterSQL(filter.ExtraFilter, ENGAGEMENT_EVENTS, filter.Parameters, []);
        expect(sql).toContain('LOWER(CAST("ID" AS VARCHAR(36))) FROM "__mj"."vwUsers" WHERE LOWER("Name") LIKE $1 ESCAPE \'!\'');
        expect(sql).toContain('LOWER("PrincipalRecordID") IN (');
    });

    it('the screen still refuses the user subquery when the caller cannot read MJ: Users unscoped', () => {
        const filter = BuildStreamFilter(filters({ SearchText: 'smith' }), VIEWS_WITH_USERS, EmptySearchMatches());
        const restricted = entity('MJ: Users', 'vwUsers', 'User', text('ID', 'Name'));
        (restricted as unknown as { GetUserPermisions: () => { CanRead: boolean } }).GetUserPermisions = () => ({ CanRead: false });
        const md = { PlatformKey: 'sqlserver', Entities: [ENGAGEMENT_EVENTS, VISITORS, restricted] } as unknown as IMetadataProvider;
        class RestrictedProbe extends ResolverBase {
            public Screen(clause: string): void {
                this.assertClientClauseUsesEntityBaseViews(clause, 'ExtraFilter', md, fakeUser());
            }
        }
        expect(() => new RestrictedProbe().Screen(filter.ExtraFilter)).toThrow();
    });

    it('the old backslash escape is what the resolver refuses (regression anchor)', () => {
        expect(() => new Probe().Screen(`LOWER(Name) LIKE '%elena%' ESCAPE '\\'`, 'ExtraFilter', 'sqlserver')).toThrow(/backslash/);
    });
});
