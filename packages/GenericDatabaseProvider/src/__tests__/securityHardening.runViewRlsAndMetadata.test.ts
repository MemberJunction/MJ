import { describe, expect, it, vi } from 'vitest';
import {
    EntityInfo,
    EntityPermissionType,
    InMemoryLocalStorageProvider,
    LocalCacheManager,
    UserInfo,
    type BaseEntity,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { GetDialect } from '@memberjunction/sql-dialect';
import { IsBalancedSQLFragment, IsReadOnlyQuery } from '@memberjunction/sql-parser';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider.js';
import { BuildRLSViewGraph } from '../rlsViewGraph.js';
import { SENSITIVE_RLS_ENTITY_NAMES } from '../rlsEnforcementDriver.js';

class TestRLSCacheProvider extends GenericDatabaseProvider {
    public TestEntities: EntityInfo[] = [];
    public Platform: 'sqlserver' | 'postgresql' = 'sqlserver';
    public ExecutedBatches: string[][] = [];
    public FakeDatasetItems: Array<Record<string, unknown>> = [];

    public override get PlatformKey(): 'sqlserver' | 'postgresql' {
        return this.Platform;
    }
    protected override getDialect() {
        return GetDialect(this.Platform);
    }
    public QuoteIdentifier(name: string): string {
        return GetDialect(this.Platform).QuoteIdentifier(name);
    }
    public QuoteSchemaAndView(schema: string, obj: string): string {
        return GetDialect(this.Platform).QuoteSchema(schema, obj);
    }
    public override get Entities(): EntityInfo[] {
        return this.TestEntities;
    }
    public override EntityByName(name: string): EntityInfo | undefined {
        const lower = name.trim().toLowerCase();
        return this.TestEntities.find(e => e.Name.trim().toLowerCase() === lower);
    }
    public override EntityByID(id: string): EntityInfo | undefined {
        const lower = id.trim().toLowerCase();
        return this.TestEntities.find(e => e.ID.trim().toLowerCase() === lower);
    }
    public SetRLSGraphForTest(graph: ReturnType<typeof BuildRLSViewGraph>, verifiedNative: Set<string>, stamp: string): void {
        (this as unknown as { _rlsViewGraphState: { graph: unknown } })._rlsViewGraphState.graph = graph;
        (this as unknown as { _verifiedRLSCatalogStamp: string })._verifiedRLSCatalogStamp = stamp;
        (this as unknown as { _verifiedNativeReadEntities: Set<string> })._verifiedNativeReadEntities = verifiedNative;
        (this as unknown as { _verifiedNativeReadEntitiesRef: EntityInfo[] })._verifiedNativeReadEntitiesRef = this.TestEntities;
        this.EnableRLSSessionStamping = true;
    }
    public ExposeComputeRunViewRLSWhereClause(params: RunViewParams, user?: UserInfo): string {
        return this.ComputeRunViewRLSWhereClause(params, user);
    }
    public ExposeComputeRunViewRLSCacheScopeSegment(params: RunViewParams, user?: UserInfo): string {
        return this.ComputeRunViewRLSCacheScopeSegment(params, user);
    }
    public ExposeResolveDatasetItemScope(
        datasetName: string,
        item: Record<string, unknown>,
        contextUser?: UserInfo
    ): { Filter: string; RowFilter: string; Refusal: string | null } {
        return (
            this as unknown as {
                resolveDatasetItemScope: (
                    ds: string,
                    item: Record<string, unknown>,
                    filters: undefined,
                    user: UserInfo | undefined
                ) => { Filter: string; RowFilter: string; Refusal: string | null };
            }
        ).resolveDatasetItemScope(datasetName, item, undefined, contextUser);
    }
    protected override async ExecuteSQL(): Promise<Array<Record<string, unknown>>> {
        return this.FakeDatasetItems;
    }
    public override async ExecuteSQLBatch(queries: string[]): Promise<Array<Array<Record<string, unknown>>>> {
        this.ExecutedBatches.push(queries);
        return queries.map(() => [{ ID: 'row-1' }]);
    }
}

describe('F-06 / F-25 / F-20 / M11: GenericDatabaseProvider cache key, RLS view graph, SENSITIVE_RLS_ENTITY_NAMES, and MJ_Metadata filtering', () => {
    const alice = new UserInfo(null, {
        ID: '11111111-1111-1111-1111-111111111111',
        Name: 'Alice',
        Email: 'alice@example.com',
        Type: 'User',
    });
    const bob = new UserInfo(null, {
        ID: '22222222-2222-2222-2222-222222222222',
        Name: 'Bob',
        Email: 'bob@example.com',
        Type: 'User',
    });

    it('F-25 / KF4 (INV-2): keeps ComputeRunViewRLSWhereClause equal to pure SQL while ComputeRunViewRLSCacheScopeSegment + fingerprint partition joined native-RLS views', () => {
        const provider = new TestRLSCacheProvider();
        const apiKeyEntity = new EntityInfo({
            ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            Name: 'MJ: API Keys',
            SchemaName: '__mj',
            BaseTable: 'APIKey',
            BaseView: 'vwAPIKeys',
        });
        vi.spyOn(apiKeyEntity, 'GetUserPermisions').mockReturnValue({
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        });
        vi.spyOn(apiKeyEntity, 'UserExemptFromRowLevelSecurity').mockReturnValue(false);
        vi.spyOn(apiKeyEntity, 'GetEffectiveRowFilterWhereClause').mockImplementation((u) => `[UserID] = '${u.ID}'`);

        const scopeEntity = new EntityInfo({
            ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
            Name: 'MJ: API Key Scopes',
            SchemaName: '__mj',
            BaseTable: 'APIKeyScope',
            BaseView: 'vwAPIKeyScopes',
            AllowCaching: true,
        });
        vi.spyOn(scopeEntity, 'GetEffectiveRowFilterWhereClause').mockReturnValue('');

        const directFilteredEntity = new EntityInfo({
            ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbc',
            Name: 'MJ: Query Categories',
            SchemaName: '__mj',
            BaseTable: 'QueryCategory',
            BaseView: 'vwQueryCategories',
            AllowCaching: true,
        });
        vi.spyOn(directFilteredEntity, 'GetEffectiveRowFilterWhereClause').mockReturnValue(`(([UserID] = '${alice.ID}'))`);

        provider.TestEntities = [apiKeyEntity, scopeEntity, directFilteredEntity];
        const stamp = 'stamp-1';
        const graph = BuildRLSViewGraph(
            {
                Platform: 'sqlserver',
                CatalogStamp: stamp,
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwAPIKeyScopes', SrcType: 'V', RefSchema: '__mj', RefObject: 'APIKeyScope', RefType: 'U' },
                    { SrcSchema: '__mj', SrcObject: 'vwAPIKeyScopes', SrcType: 'V', RefSchema: '__mj', RefObject: 'APIKey', RefType: 'U' },
                ],
                Policies: [
                    { TableSchema: '__mj', TableName: 'APIKey', PolicyName: 'MJ_RLS_APIKey', IsMJPolicy: true },
                ],
                Annotations: [],
            },
            provider.TestEntities
        );
        provider.SetRLSGraphForTest(graph, new Set(['MJ: API Keys']), stamp);

        // INV-2 (KF4): ComputeRunViewRLSWhereClause must NEVER append |scope: or |posture:
        expect(provider.ExposeComputeRunViewRLSWhereClause({ EntityName: 'MJ: API Key Scopes' }, alice)).toBe('');
        expect(provider.ExposeComputeRunViewRLSWhereClause({ EntityName: 'MJ: Query Categories' }, alice)).toBe(`(([UserID] = '${alice.ID}'))`);

        // F-25: ComputeRunViewRLSCacheScopeSegment and ComputeRunViewCacheFingerprint partition joined RLS views per caller
        const aliceScope = provider.ExposeComputeRunViewRLSCacheScopeSegment({ EntityName: 'MJ: API Key Scopes' }, alice);
        const bobScope = provider.ExposeComputeRunViewRLSCacheScopeSegment({ EntityName: 'MJ: API Key Scopes' }, bob);
        expect(aliceScope).toContain('posture:');
        expect(bobScope).toContain('posture:');
        expect(aliceScope).not.toBe(bobScope);

        const aliceFp = provider.ComputeRunViewCacheFingerprint({ EntityName: 'MJ: API Key Scopes' }, alice);
        const bobFp = provider.ComputeRunViewCacheFingerprint({ EntityName: 'MJ: API Key Scopes' }, bob);
        expect(aliceFp).toContain('|rls:');
        expect(bobFp).toContain('|rls:');
        expect(aliceFp).not.toBe(bobFp);
    });

    it('F-06: resolves ViewEntity without EntityName in GenericDatabaseProvider.ComputeRunViewRLSWhereClause', () => {
        const provider = new TestRLSCacheProvider();
        const conv = new EntityInfo({
            ID: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
        });
        vi.spyOn(conv, 'GetEffectiveRowFilterWhereClause').mockReturnValue(`[UserID] = '${alice.ID}'`);
        provider.TestEntities = [conv];

        const viewEntity = {
            Get: (field: string) => (field === 'EntityID' ? conv.ID : null),
        } as unknown as BaseEntity;
        const clause = provider.ExposeComputeRunViewRLSWhereClause({ ViewEntity: viewEntity }, alice);
        expect(clause).toBe(`[UserID] = '${alice.ID}'`);
    });

    it('M11 / P0-3: generates unambiguous, real-schema MJ: Dashboards SQL on both SQL Server and PostgreSQL and strips all 9 query/dashboard entities for every scope-limited principal', async () => {
        const omittedItems = [
            { Code: 'Dashboards', Entity: 'MJ: Dashboards', EntityBaseView: 'vwDashboards' },
            { Code: 'Queries', Entity: 'MJ: Queries', EntityBaseView: 'vwQueries' },
            { Code: 'QuerySQLs', Entity: 'MJ: Query SQLs', EntityBaseView: 'vwQuerySQLs' },
            { Code: 'QueryCategories', Entity: 'MJ: Query Categories', EntityBaseView: 'vwQueryCategories' },
            { Code: 'QueryPermissions', Entity: 'MJ: Query Permissions', EntityBaseView: 'vwQueryPermissions' },
            { Code: 'QueryFields', Entity: 'MJ: Query Fields', EntityBaseView: 'vwQueryFields' },
            { Code: 'QueryEntities', Entity: 'MJ: Query Entities', EntityBaseView: 'vwQueryEntities' },
            { Code: 'QueryParameters', Entity: 'MJ: Query Parameters', EntityBaseView: 'vwQueryParameters' },
            { Code: 'QueryDependencies', Entity: 'MJ: Query Dependencies', EntityBaseView: 'vwQueryDependencies' },
        ];

        const makeScopeLimitedUsers = (): Array<[string, UserInfo]> => {
            const anon = new UserInfo(null, { ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008', Name: 'Anon', Email: 'anon@example.com', Type: 'User' });
            anon.IsMagicLinkAnonymous = true;

            const magicScoped = new UserInfo(null, { ID: alice.ID, Name: 'Scoped', Email: 'scoped@example.com', Type: 'User' });
            magicScoped.MagicLinkScope = { ResourceID: 'res-1' };

            const widgetGuest = new UserInfo(null, { ID: alice.ID, Name: 'Widget', Email: 'widget@example.com', Type: 'User' });
            widgetGuest.WidgetGuestContext = { SessionID: 'wg-1' } as UserInfo['WidgetGuestContext'];

            const apiRowFiltered = new UserInfo(null, { ID: alice.ID, Name: 'KeyRow', Email: 'keyrow@example.com', Type: 'User' });
            apiRowFiltered.APIKeyRowFilters = [{ EntityName: 'Contacts', Filter: '1=0' }] as UserInfo['APIKeyRowFilters'];

            const apiActing = new UserInfo(null, { ID: alice.ID, Name: 'KeyAct', Email: 'keyact@example.com', Type: 'User' });
            apiActing.APIKeyActingContext = { AgentID: 'a-1' } as UserInfo['APIKeyActingContext'];

            const pubAnon = new UserInfo(null, { ID: alice.ID, Name: 'PubAnon', Email: 'pub@example.com', Type: 'User' });
            pubAnon.AuthMethod = 'PublicAnonymous';

            return [
                ['IsMagicLinkAnonymous', anon],
                ['MagicLinkScope', magicScoped],
                ['WidgetGuestContext', widgetGuest],
                ['APIKeyRowFilters', apiRowFiltered],
                ['APIKeyActingContext', apiActing],
                ['PublicAnonymous', pubAnon],
            ];
        };

        const provider = new TestRLSCacheProvider();

        // 1. Every scope-limited principal omits ALL 9 query/dashboard items (resolveDatasetItemScope + GetDatasetItemsByCode)
        for (const [label, principal] of makeScopeLimitedUsers()) {
            for (const item of omittedItems) {
                const scoped = provider.ExposeResolveDatasetItemScope('MJ_Metadata', { ...item, WhereClause: '' }, principal);
                expect(scoped.Filter, `${label} must omit ${item.Entity}`).toBe('1=0');
            }
        }

        // Verify GetDatasetItemsByCode strips all 9 items for scope-limited principals without running SQL against them
        provider.FakeDatasetItems = [
            ...omittedItems.map((item, idx) => ({
                DatasetID: 'ds-meta',
                EntityID: `ent-${idx}`,
                Entity: item.Entity,
                Code: item.Code,
                WhereClause: null,
                EntityBaseView: item.EntityBaseView,
                EntitySchemaName: '__mj',
                Columns: '*',
                DateFieldToCheck: '__mj_UpdatedAt',
            })),
            {
                DatasetID: 'ds-meta',
                EntityID: 'ent-core',
                Entity: 'MJ: Entities',
                Code: 'Entities',
                WhereClause: null,
                EntityBaseView: 'vwEntities',
                EntitySchemaName: '__mj',
                Columns: '*',
                DateFieldToCheck: '__mj_UpdatedAt',
            },
        ];
        const apiKeyUser = makeScopeLimitedUsers()[3][1]; // APIKeyRowFilters
        const deltaResult = await provider.GetDatasetItemsByCode(
            'MJ_Metadata',
            [...omittedItems.map((i) => i.Code), 'Entities'],
            undefined,
            apiKeyUser
        );
        expect(deltaResult.Success).toBe(true);
        for (const item of omittedItems) {
            const found = deltaResult.Results.find((r) => r.Code === item.Code);
            expect(found?.Results, `GetDatasetItemsByCode must return [] for ${item.Code}`).toEqual([]);
        }
        // Only the non-omitted Entities item executed SQL
        expect(provider.ExecutedBatches).toHaveLength(1);
        expect(provider.ExecutedBatches[0]).toHaveLength(1);
        expect(provider.ExecutedBatches[0][0]).toContain('vwEntities');

        // 2. SQL Server & PostgreSQL dashboard filter structure: real schema, zero ambiguous bare ID, parses cleanly
        for (const platform of ['sqlserver', 'postgresql'] as const) {
            const p = new TestRLSCacheProvider();
            p.Platform = platform;
            const dashScope = p.ExposeResolveDatasetItemScope(
                'MJ_Metadata',
                { Code: 'Dashboards', Entity: 'MJ: Dashboards', EntityBaseView: 'vwDashboards', WhereClause: '' },
                alice
            );
            const sql = dashScope.RowFilter;
            expect(sql).toContain(alice.ID);
            // Must use real DashboardPermission / DashboardCategoryPermission / DashboardCategory schema (NOT ResourcePermission / IsShared)
            expect(sql).toContain('DashboardPermission');
            expect(sql).toContain('DashboardCategoryPermission');
            expect(sql).toContain('DashboardCategory');
            expect(sql).not.toContain('ResourcePermission');
            expect(sql).not.toContain('IsShared');

            if (platform === 'sqlserver') {
                expect(sql).toContain('[vwDashboards].[ID]');
                expect(sql).toContain('[vwDashboards].[UserID]');
                expect(sql).toContain('[vwDashboards].[CategoryID]');
                expect(sql).toContain('dp.[CanRead] = 1');
                expect(sql).toContain('dcp.[CanRead] = 1');
                // Must never contain an unqualified bare [ID] inside EXISTS
                expect(sql).not.toMatch(/CAST\(\[ID\]/i);
                const dialect = GetDialect('sqlserver');
                expect(IsBalancedSQLFragment(sql, dialect).IsBalanced).toBe(true);
                const fullQuery = `SELECT * FROM [__mj].[vwDashboards] WHERE ${sql}`;
                expect(IsReadOnlyQuery(fullQuery, dialect).IsReadOnly).toBe(true);
            } else {
                expect(sql).toContain('"vwDashboards"."ID"');
                expect(sql).toContain('"vwDashboards"."UserID"');
                expect(sql).toContain('"vwDashboards"."CategoryID"');
                expect(sql).toContain('dp."CanRead" = true');
                expect(sql).toContain('dcp."CanRead" = true');
                expect(sql).not.toMatch(/CAST\("ID"/i);
                const dialect = GetDialect('postgresql');
                expect(IsBalancedSQLFragment(sql, dialect).IsBalanced).toBe(true);
                const fullQuery = `SELECT * FROM "__mj"."vwDashboards" WHERE ${sql}`;
                expect(IsReadOnlyQuery(fullQuery, dialect).IsReadOnly).toBe(true);
            }
        }

        // 3. Owner user sees all dashboards unfiltered
        const owner = new UserInfo(null, { ID: '33333333-3333-4333-8333-333333333333', Name: 'Owner', Email: 'owner@example.com', Type: 'Owner' });
        const ownerDash = provider.ExposeResolveDatasetItemScope(
            'MJ_Metadata',
            { Code: 'Dashboards', Entity: 'MJ: Dashboards', EntityBaseView: 'vwDashboards', WhereClause: '' },
            owner
        );
        expect(ownerDash.RowFilter).toBe('');
    });

    it('XS11: PrepareRunViewCache lazy-loads _rlsViewGraph so unprotected catalog views (MJ: Queries) retain empty RLS segment for row_delta maintenance', async () => {
        const provider = new TestRLSCacheProvider();
        const queriesEntity = new EntityInfo({
            ID: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
            Name: 'MJ: Queries',
            SchemaName: '__mj',
            BaseTable: 'Query',
            BaseView: 'vwQueries',
            AllowCaching: true,
        });
        vi.spyOn(queriesEntity, 'GetEffectiveRowFilterWhereClause').mockReturnValue('');
        provider.TestEntities = [queriesEntity];
        provider.EnableRLSSessionStamping = true;
        const stamp = 'stamp-xs11';
        (provider as unknown as { _verifiedRLSCatalogStamp: string })._verifiedRLSCatalogStamp = stamp;
        const loadGraphSpy = vi.spyOn(provider as unknown as { LoadRLSViewGraph: () => Promise<unknown> }, 'LoadRLSViewGraph').mockResolvedValue({
            Platform: 'sqlserver',
            CatalogStamp: stamp,
            Edges: [
                { SrcSchema: '__mj', SrcObject: 'vwQueries', SrcType: 'V', RefSchema: '__mj', RefObject: 'Query', RefType: 'U' },
            ],
            Policies: [],
            Annotations: [],
        });

        // Before PrepareRunViewCache, graph is null -> ComputeRunViewRLSWhereClause stays '' (INV-2) while scope segment fails closed to scope:<hash>
        expect(provider.ExposeComputeRunViewRLSWhereClause({ EntityName: 'MJ: Queries' }, alice)).toBe('');
        expect(provider.ExposeComputeRunViewRLSCacheScopeSegment({ EntityName: 'MJ: Queries' }, alice)).toMatch(/^scope:/);

        // PrepareRunViewCache lazy-loads _rlsViewGraph once; MJ: Queries now evaluates nothing-protected -> ''
        await (provider as unknown as { PrepareRunViewCache: (p: RunViewParams, u?: UserInfo) => Promise<void> }).PrepareRunViewCache(
            { EntityName: 'MJ: Queries' },
            alice
        );
        expect(loadGraphSpy).toHaveBeenCalledTimes(1);
        expect(provider.ExposeComputeRunViewRLSCacheScopeSegment({ EntityName: 'MJ: Queries' }, alice)).toBe('');
    });

    it('XS11: fails closed when policy visibility is incomplete (unreadable dbo) and keeps MJ: Queries maintainable for row_delta once database-level VIEW DEFINITION completes policy visibility', () => {
        const provider = new TestRLSCacheProvider();
        const queriesEntity = new EntityInfo({
            ID: 'dddddddd-dddd-dddd-dddd-dddddddddd01',
            Name: 'MJ: Queries',
            SchemaName: '__mj',
            BaseTable: 'Query',
            BaseView: 'vwQueries',
            AllowCaching: true,
        });
        vi.spyOn(queriesEntity, 'GetEffectiveRowFilterWhereClause').mockReturnValue('');

        const apiKeyEntity = new EntityInfo({
            ID: 'dddddddd-dddd-dddd-dddd-dddddddddd02',
            Name: 'MJ: API Keys',
            SchemaName: '__mj',
            BaseTable: 'APIKey',
            BaseView: 'vwAPIKeys',
        });
        vi.spyOn(apiKeyEntity, 'GetUserPermisions').mockReturnValue({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false });
        vi.spyOn(apiKeyEntity, 'UserExemptFromRowLevelSecurity').mockReturnValue(false);
        vi.spyOn(apiKeyEntity, 'GetEffectiveRowFilterWhereClause').mockImplementation((u) => `[UserID] = '${u.ID}'`);

        const scopeEntity = new EntityInfo({
            ID: 'dddddddd-dddd-dddd-dddd-dddddddddd03',
            Name: 'MJ: API Key Scopes',
            SchemaName: '__mj',
            BaseTable: 'APIKeyScope',
            BaseView: 'vwAPIKeyScopes',
            AllowCaching: true,
        });
        vi.spyOn(scopeEntity, 'GetEffectiveRowFilterWhereClause').mockReturnValue('');

        provider.TestEntities = [queriesEntity, apiKeyEntity, scopeEntity];
        const baseEdges = [
            { SrcSchema: '__mj', SrcObject: 'vwQueries', SrcType: 'V', RefSchema: '__mj', RefObject: 'Query', RefType: 'U' },
            { SrcSchema: '__mj', SrcObject: 'vwAPIKeyScopes', SrcType: 'V', RefSchema: '__mj', RefObject: 'APIKeyScope', RefType: 'U' },
            { SrcSchema: '__mj', SrcObject: 'vwAPIKeyScopes', SrcType: 'V', RefSchema: '__mj', RefObject: 'APIKey', RefType: 'U' },
        ];
        const basePolicies = [
            { TableSchema: '__mj', TableName: 'APIKey', PolicyName: 'sp_rls_APIKey', IsMJPolicy: true },
        ];

        // 1. Incomplete policy visibility (dbo unreadable) MUST fail closed to per-caller scope
        //    so a hidden SQL Server security policy in another schema can never leak via shared cache!
        const incompleteStamp = 'stamp-xs11-incomplete-vd';
        const incompleteGraph = BuildRLSViewGraph(
            {
                Platform: 'sqlserver',
                CatalogStamp: incompleteStamp,
                Edges: baseEdges,
                Policies: basePolicies,
                Annotations: [],
                ReadableSchemas: ['__mj'],
                UnreadablePolicySchemas: ['dbo'],
            },
            provider.TestEntities
        );
        provider.SetRLSGraphForTest(incompleteGraph, new Set(['MJ: API Keys']), incompleteStamp);
        expect(provider.ExposeComputeRunViewRLSCacheScopeSegment({ EntityName: 'MJ: Queries' }, alice)).toMatch(/^scope:/);
        expect(provider.ComputeRunViewCacheFingerprint({ EntityName: 'MJ: Queries', ResultType: 'simple' }, alice)).toContain('|rls:');

        // 2. Complete policy visibility (database-level VIEW DEFINITION granted -> UnreadablePolicySchemas: []):
        //    unprotected __mj catalog view retains clean maintainable fingerprint (no |rls:) -> row_delta works!
        const completeStamp = 'stamp-xs11-complete-vd';
        const completeGraph = BuildRLSViewGraph(
            {
                Platform: 'sqlserver',
                CatalogStamp: completeStamp,
                Edges: baseEdges,
                Policies: basePolicies,
                Annotations: [],
                ReadableSchemas: ['__mj', 'dbo'],
                UnreadablePolicySchemas: [],
            },
            provider.TestEntities
        );
        provider.SetRLSGraphForTest(completeGraph, new Set(['MJ: API Keys']), completeStamp);

        expect(provider.ExposeComputeRunViewRLSCacheScopeSegment({ EntityName: 'MJ: Queries' }, alice)).toBe('');
        const queriesFp = provider.ComputeRunViewCacheFingerprint({ EntityName: 'MJ: Queries', ResultType: 'simple' }, alice);
        expect(queriesFp).not.toContain('|rls:');
        expect(LocalCacheManager.Instance.IsRunViewFingerprintMaintainableOnSave(queriesFp)).toBe(true);

        // Joined native-RLS view in __mj STILL partitions by posture per caller (F-25)!
        const aliceScopeFp = provider.ComputeRunViewCacheFingerprint({ EntityName: 'MJ: API Key Scopes' }, alice);
        const bobScopeFp = provider.ComputeRunViewCacheFingerprint({ EntityName: 'MJ: API Key Scopes' }, bob);
        expect(aliceScopeFp).toContain('|rls:');
        expect(aliceScopeFp).not.toBe(bobScopeFp);
    });

    it('XS11: RunViewsWithCacheCheck prepares _rlsViewGraph and recovers after transient load failure + retry backoff expiry', async () => {
        await LocalCacheManager.Instance.Initialize(new InMemoryLocalStorageProvider(), { verboseLogging: false });

        class SmartCacheRecoveryProvider extends TestRLSCacheProvider {
            public InternalRunViewCalls = 0;
            protected override CheckUserReadPermissions(): void {
                // Allow alice in unit harness
            }
            protected override async InternalRunView<T = unknown>(params: RunViewParams): Promise<RunViewResult<T>> {
                this.InternalRunViewCalls++;
                const rows = [{ ID: 'q-1', Name: 'Catalog Query', __mj_UpdatedAt: '2027-01-02T00:00:00.000Z' }] as unknown as T[];
                return {
                    Success: true,
                    Results: rows,
                    UserViewRunID: '',
                    RowCount: rows.length,
                    TotalRowCount: rows.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                } as RunViewResult<T>;
            }
        }

        const provider = new SmartCacheRecoveryProvider();
        const queriesEntity = new EntityInfo({
            ID: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
            Name: 'MJ: Queries',
            SchemaName: '__mj',
            BaseTable: 'Query',
            BaseView: 'vwQueries',
            AllowCaching: true,
        });
        vi.spyOn(queriesEntity, 'GetEffectiveRowFilterWhereClause').mockReturnValue('');
        provider.TestEntities = [queriesEntity];
        provider.EnableRLSSessionStamping = true;
        const stamp = 'stamp-xs11-smart-cache';
        (provider as unknown as { _verifiedRLSCatalogStamp: string })._verifiedRLSCatalogStamp = stamp;

        const loadGraphSpy = vi
            .spyOn(provider as unknown as { LoadRLSViewGraph: () => Promise<unknown> }, 'LoadRLSViewGraph')
            .mockRejectedValueOnce(new Error('transient catalog query failure'))
            .mockResolvedValueOnce({
                Platform: 'sqlserver',
                CatalogStamp: stamp,
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwQueries', SrcType: 'V', RefSchema: '__mj', RefObject: 'Query', RefType: 'U' },
                ],
                Policies: [],
                Annotations: [],
            });

        const viewParams: RunViewParams = { EntityName: 'MJ: Queries', CacheLocal: true };

        // Call 1: transient graph load failure -> fails closed (per-user RLS scope segment) and hits DB
        const firstRes = await provider.RunViewsWithCacheCheck([{ params: viewParams }], alice);
        expect(firstRes.success).toBe(true);
        expect(loadGraphSpy).toHaveBeenCalledTimes(1);
        expect(provider.InternalRunViewCalls).toBe(1);
        expect(provider.ExposeComputeRunViewRLSWhereClause(viewParams, alice)).toBe('');
        expect(provider.ExposeComputeRunViewRLSCacheScopeSegment(viewParams, alice)).toMatch(/^scope:/);

        // Expire the retry backoff window so the next RunViewsWithCacheCheck retries loading the graph
        const graphState = (provider as unknown as { _rlsViewGraphState: { lastFailureAtMs: number } })._rlsViewGraphState;
        graphState.lastFailureAtMs = Date.now() - 120_000;

        // Call 2: RunViewsWithCacheCheck retries graph load, succeeds, clears |rls: segment, and populates clean cache slot
        const secondRes = await provider.RunViewsWithCacheCheck([{ params: viewParams }], alice);
        expect(secondRes.success).toBe(true);
        expect(loadGraphSpy).toHaveBeenCalledTimes(2);
        expect(provider.InternalRunViewCalls).toBe(2);
        expect(provider.ExposeComputeRunViewRLSCacheScopeSegment(viewParams, alice)).toBe('');
        expect(provider.ComputeRunViewCacheFingerprint(viewParams, alice)).not.toContain('|rls:');

        // Call 3: served directly from the clean shared server cache slot with zero DB hit
        const thirdRes = await provider.RunViewsWithCacheCheck([{ params: viewParams }], alice);
        expect(thirdRes.success).toBe(true);
        expect(loadGraphSpy).toHaveBeenCalledTimes(2);
        expect(provider.InternalRunViewCalls).toBe(2);
    });

    it('F-20: includes Inbox, Calendar Availability, COS Policy/Ledger/Bridge, Conversation Skills/Compaction, Push Devices, OAuth Tokens, and Artifact sub-entities in SENSITIVE_RLS_ENTITY_NAMES', () => {
        for (const name of [
            'MJ: Inbox Accounts',
            'MJ: Inbox Threads',
            'MJ: Inbox Messages',
            'MJ: Inbox Categories',
            'MJ: Inbox Entity Links',
            'MJ: Inbox Rules',
            'MJ: Calendar Availability Accounts',
            'MJ: Calendar Availability Projections',
            'MJ: AI Agent Channel Policy Rules',
            'MJ: AI Agent Channel Rate Ledgers',
            'MJ: AI Agent Session Bridges',
            'MJ: AI Agent User Policy Projects',
            'MJ: Conversation Skills',
            'MJ: Conversation Compaction Runs',
            'MJ: Project Record Links',
            'MJ: User Push Devices',
            'MJ: O Auth Tokens',
            'MJ: Artifact Renditions',
            'MJ: Artifact Working States',
            'MJ: Artifact Guest Share Links',
            'MJ: Artifact Uses',
        ]) {
            expect(SENSITIVE_RLS_ENTITY_NAMES.has(name), `${name} missing from SENSITIVE_RLS_ENTITY_NAMES`).toBe(true);
        }
    });
});
