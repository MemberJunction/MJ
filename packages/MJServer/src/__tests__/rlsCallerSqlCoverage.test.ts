// type-graphql decorators call `Reflect.getMetadata`, which only exists once this polyfill is loaded.
import 'reflect-metadata';

/**
 * B2.1 caller-SQL coverage tests across every MJServer entry point:
 * - AdhocQueryResolver.AuthorizeRenderedSQL (ad-hoc SQL)
 * - TestQuerySQLResolver.AuthorizeRenderedTestSQL (transient test SQL)
 * - GetDataContextDataResolver (data context SQL items)
 * - ResolverBase.screenClientViewClauses (GraphQL ExtraFilter / OrderBy / OverrideExcludeFilter / Aggregates)
 * - ViewOperationsHandler (REST view operations)
 *
 * Verifies each path passes the provider's `GetProtectedRLSBaseTables()` + `Entities` through
 * the parser-backed allow-list when RLS enforcement is active, refuses base tables, `*_Unfiltered`,
 * unknown relations, and CTE shadowing, while allowing registered entity base views and valid aggregates.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Resolver: noopDecorator, Mutation: noopDecorator, Query: noopDecorator, Subscription: noopDecorator,
        ObjectType: noopDecorator, InputType: noopDecorator, Field: noopDecorator, Arg: noopDecorator,
        Args: noopDecorator, Ctx: noopDecorator, PubSub: noopDecorator, Root: noopDecorator,
        Directive: noopDecorator, Authorized: noopDecorator, UseMiddleware: noopDecorator,
        createUnionType: () => class {},
        AuthorizationError: class AuthorizationError extends Error {},
        Float: class {}, Int: class {}, ID: class {},
    };
});

vi.mock('../config.js', () => ({ configInfo: { databaseSettings: { requestTimeout: 120_000 } } }));

const { mockRestRunViewFn, mockRestEntities, mockRestProtectedSet } = vi.hoisted(() => ({
    mockRestRunViewFn: vi.fn(),
    mockRestEntities: [] as Array<{
        Name: string;
        SchemaName: string;
        BaseTable: string;
        BaseView: string;
        GetUserPermisions: () => { CanRead: boolean };
        GetEffectiveRowFilterWhereClause: () => string;
        GetDeniedReadFields: () => Set<string>;
    }>,
    mockRestProtectedSet: new Set<string>(['conversation', '__mj.conversation']),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockMetadata {
        public static get Provider() {
            return {
                PlatformKey: 'sqlserver',
                Entities: mockRestEntities,
                GetProtectedRLSBaseTables: () => mockRestProtectedSet,
            };
        }
        public get Entities() {
            return mockRestEntities;
        }
    }
    class MockRunView {
        public RunView(params: Record<string, unknown>, contextUser?: unknown): Promise<unknown> {
            return mockRestRunViewFn(params, contextUser);
        }
    }
    return { ...actual, Metadata: MockMetadata, RunView: MockRunView, LogError: vi.fn(), LogStatus: vi.fn() };
});

import type { DatabaseProviderBase, EntityInfo, IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import { AdhocQueryResolver } from '../resolvers/AdhocQueryResolver.js';
import { TestQuerySQLResolver } from '../resolvers/TestQuerySQLResolver.js';
import { GetDataContextDataResolver } from '../resolvers/GetDataContextDataResolver.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { ViewOperationsHandler } from '../rest/ViewOperationsHandler.js';

interface MockProviderWithRLS {
    PlatformKey: 'sqlserver' | 'postgresql';
    Entities: EntityInfo[];
    GetProtectedRLSBaseTables: () => ReadonlySet<string>;
}

function makeMockEntities(): EntityInfo[] {
    const unscoped = {
        GetUserPermisions: () => ({ CanRead: true }),
        GetEffectiveRowFilterWhereClause: () => '',
        GetDeniedReadFields: () => new Set<string>(),
    };
    return [
        {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'MJ: Users',
            SchemaName: '__mj',
            BaseTable: 'User',
            BaseView: 'vwUsers',
            ...unscoped,
        } as EntityInfo,
        {
            ID: '22222222-2222-4222-8222-222222222222',
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            ...unscoped,
        } as EntityInfo,
    ];
}

function makeProvider(platform: 'sqlserver' | 'postgresql', protectedTables: ReadonlySet<string>): DatabaseProviderBase {
    const provider: MockProviderWithRLS = {
        PlatformKey: platform,
        Entities: makeMockEntities(),
        GetProtectedRLSBaseTables: () => protectedTables,
    };
    return provider as DatabaseProviderBase;
}

class TestableDataContextResolver extends GetDataContextDataResolver {
    public CallScreenItemSQL(sqlText: string, provider: DatabaseProviderBase, user: UserInfo): string | null {
        return this.screenItemSQL(sqlText, provider, user);
    }
}

class TestableResolver extends ResolverBase {
    public CallScreenClientViewClauses(
        clauses: {
            extraFilter?: string | null;
            orderBy?: string | null;
            overrideExcludeFilter?: string | null;
            aggregates?: Array<{ expression: string; alias?: string }> | null;
        },
        provider: IMetadataProvider,
        user: UserInfo,
    ): void {
        this.screenClientViewClauses(clauses, provider, user);
    }
}

const USER = { ID: '33333333-3333-4333-8333-333333333333', Email: 'reader@example.com' } as UserInfo;
const PROTECTED = new Set<string>(['conversation', '__mj.conversation']);

describe('B2.1 MJServer caller-SQL allow-list coverage with active RLS enforcement', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockRestEntities.length = 0;
        const unscoped = {
            GetUserPermisions: () => ({ CanRead: true }),
            GetEffectiveRowFilterWhereClause: () => '',
            GetDeniedReadFields: () => new Set<string>(),
        };
        mockRestEntities.push(
            { Name: 'MJ: Users', SchemaName: '__mj', BaseTable: 'User', BaseView: 'vwUsers', ...unscoped },
            { Name: 'MJ: Conversations', SchemaName: '__mj', BaseTable: 'Conversation', BaseView: 'vwConversations', ...unscoped },
        );
        mockRestRunViewFn.mockResolvedValue({ Success: true, Results: [] });
    });

    it('AdhocQueryResolver.AuthorizeRenderedSQL refuses enforced base tables, *_Unfiltered, unknown tables, and CTE shadowing while allowing entity BaseViews', () => {
        const resolver = new AdhocQueryResolver();
        const provider = makeProvider('sqlserver', PROTECTED);

        expect(resolver.AuthorizeRenderedSQL('SELECT ID FROM __mj.vwUsers', provider, USER)).toBeNull();
        expect(resolver.AuthorizeRenderedSQL('SELECT ID FROM __mj.Conversation', provider, USER)).toBeTruthy();
        expect(resolver.AuthorizeRenderedSQL('SELECT ID FROM __mj.vwConversations_Unfiltered', provider, USER)).toBeTruthy();
        expect(resolver.AuthorizeRenderedSQL('SELECT ID FROM __mj.UnknownRawTable', provider, USER)).toBeTruthy();
        expect(resolver.AuthorizeRenderedSQL('WITH Conversation AS (SELECT ID FROM __mj.vwUsers) SELECT ID FROM Conversation', provider, USER)).toBeTruthy();
    });

    it('TestQuerySQLResolver.AuthorizeRenderedTestSQL refuses enforced base tables, *_Unfiltered, and unknown tables while allowing entity BaseViews', () => {
        const resolver = new TestQuerySQLResolver();
        const provider = makeProvider('sqlserver', PROTECTED);

        expect(resolver.AuthorizeRenderedTestSQL({ SQL: 'SELECT ID FROM __mj.vwUsers' }, provider, USER)).toBeNull();
        expect(resolver.AuthorizeRenderedTestSQL({ SQL: 'SELECT ID FROM __mj.Conversation' }, provider, USER)).toBeTruthy();
        expect(resolver.AuthorizeRenderedTestSQL({ SQL: 'SELECT ID FROM __mj.vwConversations_Unfiltered' }, provider, USER)).toBeTruthy();
        expect(resolver.AuthorizeRenderedTestSQL({ SQL: 'SELECT ID FROM __mj.UnknownRawTable' }, provider, USER)).toBeTruthy();
    });

    it('GetDataContextDataResolver.screenItemSQL refuses enforced base tables, *_Unfiltered, and unknown tables while allowing entity BaseViews', () => {
        const resolver = new TestableDataContextResolver();
        const provider = makeProvider('sqlserver', PROTECTED);

        expect(resolver.CallScreenItemSQL('SELECT ID FROM __mj.vwUsers', provider, USER)).toBeNull();
        expect(resolver.CallScreenItemSQL('SELECT ID FROM __mj.Conversation', provider, USER)).toBeTruthy();
        expect(resolver.CallScreenItemSQL('SELECT ID FROM __mj.vwConversations_Unfiltered', provider, USER)).toBeTruthy();
        expect(resolver.CallScreenItemSQL('SELECT ID FROM __mj.UnknownRawTable', provider, USER)).toBeTruthy();
    });

    it('ResolverBase.screenClientViewClauses screens ExtraFilter, OrderBy, OverrideExcludeFilter, and Aggregates against the allow-list', () => {
        const resolver = new TestableResolver();
        const provider = makeProvider('sqlserver', PROTECTED);

        expect(() =>
            resolver.CallScreenClientViewClauses(
                {
                    extraFilter: `ID IN (SELECT ID FROM __mj.vwUsers)`,
                    orderBy: `ID DESC`,
                    aggregates: [{ expression: 'COUNT(*)' }, { expression: 'SUM(Amount)' }],
                },
                provider,
                USER,
            ),
        ).not.toThrow();

        expect(() =>
            resolver.CallScreenClientViewClauses({ extraFilter: `ID IN (SELECT ID FROM __mj.Conversation)` }, provider, USER),
        ).toThrow();
        expect(() =>
            resolver.CallScreenClientViewClauses({ orderBy: `(SELECT TOP 1 ID FROM __mj.UnknownTable)` }, provider, USER),
        ).toThrow();
        expect(() =>
            resolver.CallScreenClientViewClauses({ overrideExcludeFilter: `ID IN (SELECT ID FROM __mj.vwConversations_Unfiltered)` }, provider, USER),
        ).toThrow();
        expect(() =>
            resolver.CallScreenClientViewClauses({ aggregates: [{ expression: `SUM((SELECT 1 FROM __mj.Conversation))` }] }, provider, USER),
        ).toThrow();
    });

    it('ViewOperationsHandler (REST view operations) refuses enforced base tables and unknown relations in ExtraFilter and OrderBy', async () => {
        const badFilterParams: RunViewParams = {
            EntityName: 'MJ: Users',
            ExtraFilter: `ID IN (SELECT ID FROM __mj.Conversation)`,
        };
        const badFilterRes = await ViewOperationsHandler.runView(badFilterParams, USER);
        expect(badFilterRes.success).toBe(false);
        expect(badFilterRes.error).toMatch(/Conversation/);
        expect(mockRestRunViewFn).not.toHaveBeenCalled();

        const badOrderParams: RunViewParams = {
            EntityName: 'MJ: Users',
            OrderBy: `(SELECT TOP 1 ID FROM __mj.UnknownTable)`,
        };
        const badOrderRes = await ViewOperationsHandler.runView(badOrderParams, USER);
        expect(badOrderRes.success).toBe(false);
        expect(badOrderRes.error).toBeTruthy();
        expect(mockRestRunViewFn).not.toHaveBeenCalled();

        const goodParams: RunViewParams = {
            EntityName: 'MJ: Users',
            ExtraFilter: `ID IN (SELECT ID FROM __mj.vwUsers)`,
            OrderBy: `ID DESC`,
        };
        const goodRes = await ViewOperationsHandler.runView(goodParams, USER);
        expect(goodRes.success).toBe(true);
        expect(mockRestRunViewFn).toHaveBeenCalledTimes(1);
    });
});
