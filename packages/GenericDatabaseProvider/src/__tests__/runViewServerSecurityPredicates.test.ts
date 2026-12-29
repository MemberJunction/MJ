/**
 * Security unit tests for Findings 427, 439 & 441:
 * Verifies that server-authored security predicates attached via `AttachServerSecurityPredicate`
 * travel outside caller `ExtraFilter`, reach SQL across EVERY RunView execution path (data query
 * with keyset paging, `count_only`, coalesced count batch, aggregates, `buildWhereClauseForCacheCheck`),
 * isolate `LocalCacheManager` fingerprints, disable auto-caching (`shouldAutoCache` &
 * `runViewCacheEligible`), preserve caller `ExtraFilter` unchanged, reject external data sources,
 * and NEVER weaken `ValidateUserProvidedSQLClause` for caller-supplied `ExtraFilter`.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
    AttachServerSecurityPredicate,
    BaseEntity,
    CompositeKey,
    EntityInfo,
    EntityPermissionType,
    EntityRelationshipInfo,
    GetServerSecurityPredicates,
    LocalCacheManager,
    Metadata,
    ProviderBase,
    RowLevelSecurityFilterInfo,
    RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { GenericDatabaseProvider, RLSEnforcementHealthReport } from '../GenericDatabaseProvider';
import {
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    ComputeRLSEntityRuleHash,
    type RLSLiveEnforcementState,
} from '../rlsEnforcementDriver';
import { GetDialect } from '@memberjunction/sql-dialect';

const PG_RECURSIVE_PREDICATE =
    `EXISTS (WITH RECURSIVE "_sa_walk"("ID", "UserID") AS (` +
    `SELECT "ID", "UserID" FROM "__mj"."vwArtifacts" WHERE "ID" = "__mj"."vwArtifactVersions"."ArtifactID" ` +
    `UNION ALL ` +
    `SELECT "a"."ID", "a"."UserID" FROM "_sa_walk" "w" INNER JOIN "__mj"."vwArtifacts" "a" ON "a"."ID" = "w"."ID" WHERE 1 = 0` +
    `) SELECT 1 FROM "_sa_walk" WHERE "UserID" = '11111111-1111-4111-8111-111111111111')`;

class TestPgProvider extends GenericDatabaseProvider {
    public ExecutedSQL: string[] = [];
    public MockRowFilter?: (sql: string) => Record<string, unknown>[];
    public MockLiveRLSState?: RLSLiveEnforcementState;
    private _seededEntities: EntityInfo[] = [];
    private _seededRLSFilters: RowLevelSecurityFilterInfo[] = [];
    public override get PlatformKey(): 'postgresql' {
        return 'postgresql';
    }
    public override get Dialect() {
        return GetDialect('postgresql');
    }
    public QuoteIdentifier(name: string): string {
        return this.Dialect.QuoteIdentifier(name);
    }
    public QuoteSchemaAndView(schema: string, view: string): string {
        return this.Dialect.QuoteSchema(schema, view);
    }
    public override get TrustLocalCacheCompletely(): boolean {
        return true;
    }
    public override get Entities(): EntityInfo[] {
        return this._seededEntities;
    }
    public override get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] {
        return this._seededRLSFilters;
    }
    public override EntityByName(name: string): EntityInfo | undefined {
        const lower = name.trim().toLowerCase();
        return this._seededEntities.find((e) => e.Name.toLowerCase() === lower);
    }
    public override EntityByID(id: string): EntityInfo | undefined {
        const lower = id.trim().toLowerCase();
        return this._seededEntities.find((e) => e.ID.toLowerCase() === lower);
    }
    public async ExecuteSQL<T = Record<string, unknown>>(sql: string): Promise<Array<T>> {
        this.ExecutedSQL.push(sql);
        if (this.MockRowFilter) {
            return this.MockRowFilter(sql) as T[];
        }
        if (sql.includes('BatchIndex')) {
            return [
                { BatchIndex: 0, TotalRowCount: 0 } as unknown as T,
                { BatchIndex: 1, TotalRowCount: 0 } as unknown as T,
            ];
        }
        if (sql.includes('TotalRowCount') || sql.includes('COUNT(*)')) {
            return [{ TotalRowCount: 0, cnt: 0 } as unknown as T];
        }
        return [];
    }
    public SeedEntities(entities: EntityInfo[], rlsFilters: RowLevelSecurityFilterInfo[] = []): void {
        this._seededEntities = entities;
        this._seededRLSFilters = rlsFilters;
    }
    public SetLastHealthReportForTest(report: RLSEnforcementHealthReport | null): void {
        this._lastRLSEnforcementHealthReport = report;
    }
    public override async IntrospectLiveRLSEnforcementState(): Promise<RLSLiveEnforcementState> {
        if (this.MockLiveRLSState) {
            return this.MockLiveRLSState;
        }
        return super.IntrospectLiveRLSEnforcementState();
    }
    public async CheckRecordRLSForTest(entity: BaseEntity, user: UserInfo, type: EntityPermissionType): Promise<boolean> {
        return this.CheckRecordRLS(entity, user, type);
    }
    public BuildRelatedSQLForTest(
        relInfo: EntityRelationshipInfo,
        relEntityInfo: EntityInfo,
        pkValue: unknown,
        pkNeedsQuotes: boolean,
        user: UserInfo | undefined
    ): string | null {
        return this.BuildRelatedRowsLoadSQL(relInfo, relEntityInfo, pkValue, pkNeedsQuotes, user);
    }
    public BuildParamRelatedSQLForTest(
        relInfo: EntityRelationshipInfo,
        relEntityInfo: EntityInfo,
        pkValue: unknown,
        pkNeedsQuotes: boolean,
        user: UserInfo | undefined
    ): { sql: string } | null {
        return this.BuildParameterizedRelatedRowsLoadSQL(relInfo, relEntityInfo, pkValue, pkNeedsQuotes, user);
    }
    public CheckRunViewCacheEligible(params: RunViewParams): boolean {
        return this.runViewCacheEligible(params);
    }
    public CheckShouldAutoCache(params: RunViewParams): boolean {
        return this.shouldAutoCache(params, {
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        });
    }
    public async BuildCacheCheckWhere(params: RunViewParams, entity: EntityInfo, user: UserInfo): Promise<string> {
        return this.buildWhereClauseForCacheCheck(params, entity, user);
    }
}

const ROLE_UI = '22222222-2222-4222-8222-222222222222';
const ENTITY_ID = '33333333-3333-4333-8333-333333333333';

function makeFixture(): { provider: TestPgProvider; entity: EntityInfo; user: UserInfo } {
    const provider = new TestPgProvider();
    const entity = new EntityInfo({
        ID: ENTITY_ID,
        Name: 'MJ: Artifact Versions',
        SchemaName: '__mj',
        BaseTable: 'ArtifactVersion',
        BaseView: 'vwArtifactVersions',
        AllowCaching: true,
        Fields: [
            { ID: 'f1', EntityID: ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
            { ID: 'f2', EntityID: ENTITY_ID, Name: 'ArtifactID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2 },
            { ID: 'f3', EntityID: ENTITY_ID, Name: 'Content', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
        ],
        Permissions: [
            { EntityID: ENTITY_ID, RoleID: ROLE_UI, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
        ],
    });
    provider.SeedEntities([entity]);
    const user = new UserInfo(undefined, {
        ID: '11111111-1111-4111-8111-111111111111',
        Name: 'UI Reader',
        Email: 'ui@example.com',
        Type: 'User',
        UserRoles: [{ UserID: '11111111-1111-4111-8111-111111111111', RoleID: ROLE_UI, Role: 'UI' }],
    });
    return { provider, entity, user };
}

describe('RunView server security predicate channel (Findings 427, 439 & 441)', () => {
    it('applies PostgreSQL WITH RECURSIVE server security predicate on count_only while keeping caller ExtraFilter unchanged and rejecting caller UNION ALL', async () => {
        const { provider, user } = makeFixture();
        const callerFilter = "Content LIKE '%probe%'";
        const scopedParams = AttachServerSecurityPredicate(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: callerFilter,
                ResultType: 'count_only',
            },
            PG_RECURSIVE_PREDICATE,
        );
        // Caller's ExtraFilter is untouched
        expect(scopedParams.ExtraFilter).toBe(callerFilter);

        const res = await provider.InternalRunView(scopedParams, user);
        expect(res.Success).toBe(true);
        expect(provider.ExecutedSQL.some((s) => s.includes('WITH RECURSIVE "_sa_walk"'))).toBe(true);

        // Caller-supplied WITH RECURSIVE ... UNION ALL in ExtraFilter is STILL refused
        provider.ExecutedSQL = [];
        const badRes = await provider.InternalRunView(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: PG_RECURSIVE_PREDICATE,
                ResultType: 'count_only',
            },
            user,
        );
        expect(badRes.Success).toBe(false);
        expect(badRes.ErrorMessage).toMatch(/forbidden keywords/i);
        expect(provider.ExecutedSQL).toHaveLength(0);

        // JSON round-trip cannot forge or carry the Symbol predicate
        const wireCopy = JSON.parse(JSON.stringify(scopedParams)) as RunViewParams;
        expect(GetServerSecurityPredicates(wireCopy)).toEqual([]);
    });

    it('Finding 441: applies server security predicate on data query with keyset paging (AfterKey), coalesced count batch, aggregates, and buildWhereClauseForCacheCheck', async () => {
        const { provider, entity, user } = makeFixture();

        // 1. Data query with keyset paging (AfterKey)
        provider.ExecutedSQL = [];
        const pagedParams = AttachServerSecurityPredicate(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: "Content LIKE '%x%'",
                OrderBy: 'ID ASC',
                MaxRows: 10,
                AfterKey: CompositeKey.FromID('00000000-0000-4000-8000-000000000001'),
                ResultType: 'simple',
            },
            PG_RECURSIVE_PREDICATE,
        );
        const pagedRes = await provider.InternalRunView(pagedParams, user);
        expect(pagedRes.Success).toBe(true);
        expect(provider.ExecutedSQL.length).toBeGreaterThan(0);
        for (const sql of provider.ExecutedSQL) {
            expect(sql).toContain('WITH RECURSIVE "_sa_walk"');
        }

        // 2. Coalesced count batch (Finding 441 & 464: InternalRunViews with 2 count_only queries sharing
        //    IDENTICAL ExtraFilter and distinct server security predicates MUST coalesce into ONE UNION ALL
        //    statement preserving BOTH predicates without dropping or conflating either branch).
        provider.ExecutedSQL = [];
        const predA = `${PG_RECURSIVE_PREDICATE} AND "ArtifactID" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'`;
        const predB = `${PG_RECURSIVE_PREDICATE} AND "ArtifactID" = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'`;
        const batch1 = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Artifact Versions', ExtraFilter: "Content = 'shared'", ResultType: 'count_only' },
            predA,
        );
        const batch2 = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Artifact Versions', ExtraFilter: "Content = 'shared'", ResultType: 'count_only' },
            predB,
        );
        const batchRes = await provider.InternalRunViews([batch1, batch2], user);
        expect(batchRes.every((r) => r.Success)).toBe(true);
        // Proves the coalesced count batch path actually executed ONE combined UNION ALL query
        expect(provider.ExecutedSQL).toHaveLength(1);
        expect(provider.ExecutedSQL[0]).toContain('BatchIndex');
        expect(provider.ExecutedSQL[0]).toContain('UNION ALL');
        expect(provider.ExecutedSQL[0]).toContain('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
        expect(provider.ExecutedSQL[0]).toContain('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

        // 2b. Concurrent single-flight coalescing with identical ExtraFilter and DIFFERENT security
        //     predicates MUST NOT coalesce into one SQL execution (each predicate gets its own query).
        provider.ExecutedSQL = [];
        const sf1 = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Artifact Versions', ExtraFilter: "Content = 'shared'", ResultType: 'simple' },
            predA,
        );
        const sf2 = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Artifact Versions', ExtraFilter: "Content = 'shared'", ResultType: 'simple' },
            predB,
        );
        const [sfRes1, sfRes2] = await Promise.all([
            provider.InternalRunView(sf1, user),
            provider.InternalRunView(sf2, user),
        ]);
        expect(sfRes1.Success).toBe(true);
        expect(sfRes2.Success).toBe(true);
        expect(provider.ExecutedSQL.some((s) => s.includes('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'))).toBe(true);
        expect(provider.ExecutedSQL.some((s) => s.includes('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'))).toBe(true);

        // 3. Aggregates
        provider.ExecutedSQL = [];
        const aggParams = AttachServerSecurityPredicate(
            {
                EntityName: 'MJ: Artifact Versions',
                ResultType: 'count_only',
                Aggregates: [{ expression: 'COUNT(*)', alias: 'cnt' }],
            },
            PG_RECURSIVE_PREDICATE,
        );
        const aggRes = await provider.InternalRunView(aggParams, user);
        expect(aggRes.Success).toBe(true);
        expect(provider.ExecutedSQL.some((s) => s.includes('WITH RECURSIVE "_sa_walk"'))).toBe(true);

        // 4. buildWhereClauseForCacheCheck
        const cacheWhere = await provider.BuildCacheCheckWhere(aggParams, entity, user);
        expect(cacheWhere).toContain('WITH RECURSIVE "_sa_walk"');
    });

    it('Finding 439 & 441: two different server security predicates produce two different cache fingerprints AND disable runViewCacheEligible / shouldAutoCache', () => {
        const { provider } = makeFixture();
        const base: RunViewParams = { EntityName: 'MJ: Artifact Versions', ResultType: 'simple' };
        const p1 = AttachServerSecurityPredicate(base, `"ArtifactID" = '11111111-1111-4111-8111-111111111111'`);
        const p2 = AttachServerSecurityPredicate(base, `"ArtifactID" = '22222222-2222-4222-8222-222222222222'`);

        const fpBase = LocalCacheManager.Instance.GenerateRunViewFingerprint(base, 'conn-1');
        const fp1 = LocalCacheManager.Instance.GenerateRunViewFingerprint(p1, 'conn-1');
        const fp2 = LocalCacheManager.Instance.GenerateRunViewFingerprint(p2, 'conn-1');
        expect(fp1).not.toBe(fpBase);
        expect(fp2).not.toBe(fpBase);
        expect(fp1).not.toBe(fp2);
        expect(fp1).toContain('sec:');
        expect(fp2).toContain('sec:');

        // Finding 439: predicate-scoped reads are never cache-eligible or auto-cached
        expect(provider.CheckRunViewCacheEligible(p1)).toBe(false);
        expect(provider.CheckShouldAutoCache(p1)).toBe(false);
    });
});

describe('App-layer role-RLS skip fail-closed gates (positive proof & opt-in subsumption)', () => {
    const CONV_ENTITY_ID = '44444444-4444-4444-8444-444444444444';
    const ROLE_CUSTOM_NARROW = '55555555-5555-4555-8555-555555555555';
    const BUILTIN_CONV_FILTER_ID = '3B30EC22-0E54-45F1-9F3A-A6B7100662A4';
    const CUSTOM_NARROW_FILTER_ID = '66666666-6666-4666-8666-666666666666';
    const API_KEY_FILTER_ID = '77777777-7777-4777-8777-777777777777';
    const USER_ID = '11111111-1111-4111-8111-111111111111';
    const CONV_HOOK_PREDICATE = `"UserID" = '${USER_ID}'`;

    const savedMetadataProvider = Metadata.Provider;
    afterEach(() => {
        Metadata.Provider = savedMetadataProvider;
    });

    function makeHealthyReport(overrides: Partial<RLSEnforcementHealthReport> = {}): RLSEnforcementHealthReport {
        return {
            Status: 'healthy',
            Mode: 'sensitive',
            ActivePolicyCount: 14,
            MissingEntities: [],
            UnexpectedPolicyTables: [],
            DriftedEntities: [],
            LoginName: 'mj_service_user',
            LoginExempt: false,
            UnstampedProbeRan: true,
            UnstampedProbePassed: true,
            UnstampedProbeStatus: 'passed',
            Errors: [],
            Warnings: [],
            ...overrides,
        };
    }

    function makeConversationRLSFixture() {
        const provider = new TestPgProvider();
        provider.RLSEnforcementRolloutConfig = { Mode: 'sensitive' };
        provider.EnableRLSSessionStamping = true;

        const builtinFilter = new RowLevelSecurityFilterInfo({
            ID: BUILTIN_CONV_FILTER_ID,
            Name: 'UI: Accessible Conversations',
            FilterText: `"UserID" = '{{UserID}}' OR "Type" = 'Shared'`,
            PostgreSQLFilterText: `"UserID" = '{{UserID}}' OR "Type" = 'Shared'`,
        });
        const customNarrowFilter = new RowLevelSecurityFilterInfo({
            ID: CUSTOM_NARROW_FILTER_ID,
            Name: 'Custom: Active Conversations Only',
            FilterText: `"Status" = 'Active' AND "UserID" = '{{UserID}}'`,
            PostgreSQLFilterText: `"Status" = 'Active' AND "UserID" = '{{UserID}}'`,
        });
        const apiKeyFilter = new RowLevelSecurityFilterInfo({
            ID: API_KEY_FILTER_ID,
            Name: 'API Key: Pinned Environment',
            FilterText: `"Type" = 'AllowedByKey'`,
            PostgreSQLFilterText: `"Type" = 'AllowedByKey'`,
        });

        const convEntity = new EntityInfo({
            ID: CONV_ENTITY_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { ID: 'c1', EntityID: CONV_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'c2', EntityID: CONV_ENTITY_ID, Name: 'UserID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2 },
                { ID: 'c3', EntityID: CONV_ENTITY_ID, Name: 'Status', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
                { ID: 'c4', EntityID: CONV_ENTITY_ID, Name: 'Type', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 4 },
            ],
            Permissions: [
                {
                    EntityID: CONV_ENTITY_ID,
                    RoleID: ROLE_UI,
                    Type: 'Allow',
                    CanRead: true,
                    CanCreate: false,
                    CanUpdate: false,
                    CanDelete: false,
                    ReadRLSFilterID: BUILTIN_CONV_FILTER_ID,
                },
                {
                    EntityID: CONV_ENTITY_ID,
                    RoleID: ROLE_CUSTOM_NARROW,
                    Type: 'Allow',
                    CanRead: true,
                    CanCreate: false,
                    CanUpdate: false,
                    CanDelete: false,
                    ReadRLSFilterID: CUSTOM_NARROW_FILTER_ID,
                },
            ],
        });

        provider.SeedEntities([convEntity], [builtinFilter, customNarrowFilter, apiKeyFilter]);
        Metadata.Provider = provider as unknown as ProviderBase;

        const uiUser = new UserInfo(undefined, {
            ID: USER_ID,
            Name: 'UI Reader',
            Email: 'ui@example.com',
            Type: 'User',
            UserRoles: [{ UserID: USER_ID, RoleID: ROLE_UI, Role: 'UI' }],
        });
        const customNarrowUser = new UserInfo(undefined, {
            ID: USER_ID,
            Name: 'Custom Narrow Reader',
            Email: 'narrow@example.com',
            Type: 'User',
            UserRoles: [{ UserID: USER_ID, RoleID: ROLE_CUSTOM_NARROW, Role: 'CustomNarrowConvReader' }],
        });

        return { provider, uiUser, customNarrowUser };
    }

    function attachExactConversationPredicate(params: RunViewParams): RunViewParams {
        return AttachServerSecurityPredicate(params, CONV_HOOK_PREDICATE, {
            SubsumesRoleFilter: true,
            SubsumedRoleFilterIDs: [BUILTIN_CONV_FILTER_ID],
        });
    }

    it('keeps the app-layer role filter when the health report is null', async () => {
        const { provider, uiUser } = makeConversationRLSFixture();
        provider.SetLastHealthReportForTest(null);

        const params = attachExactConversationPredicate({ EntityName: 'MJ: Conversations', ResultType: 'simple' });
        const res = await provider.InternalRunView(params, uiUser);
        expect(res.Success).toBe(true);
        expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'Shared'`);
    });

    it('keeps the app-layer role filter when the DB login is exempt (even under strictStartupCheck: false)', async () => {
        const { provider, uiUser } = makeConversationRLSFixture();
        provider.SetLastHealthReportForTest(
            makeHealthyReport({ Status: 'misconfigured', LoginExempt: true })
        );

        const params = attachExactConversationPredicate({ EntityName: 'MJ: Conversations', ResultType: 'simple' });
        const res = await provider.InternalRunView(params, uiUser);
        expect(res.Success).toBe(true);
        expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'Shared'`);

        // Even if a caller forged Status: 'healthy' alongside LoginExempt: true, still fail-closed
        provider.ExecutedSQL = [];
        provider.SetLastHealthReportForTest(makeHealthyReport({ Status: 'healthy', LoginExempt: true }));
        const res2 = await provider.InternalRunView(params, uiUser);
        expect(res2.Success).toBe(true);
        expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'Shared'`);
    });

    it('keeps the app-layer role filter when the entity is drifted, missing, or needs runtime reconciliation, or probe is inconclusive', async () => {
        const { provider, uiUser } = makeConversationRLSFixture();
        const params = attachExactConversationPredicate({ EntityName: 'MJ: Conversations', ResultType: 'simple' });

        // 1. Report lists entity in DriftedEntities
        provider.SetLastHealthReportForTest(makeHealthyReport({ DriftedEntities: ['MJ: Conversations'] }));
        await provider.InternalRunView(params, uiUser);
        expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'Shared'`);

        // 2. Report lists entity in MissingEntities
        provider.ExecutedSQL = [];
        provider.SetLastHealthReportForTest(makeHealthyReport({ MissingEntities: ['MJ: Conversations'] }));
        await provider.InternalRunView(params, uiUser);
        expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'Shared'`);

        // 3. Probe was inconclusive (e.g. empty table at startup)
        provider.ExecutedSQL = [];
        provider.SetLastHealthReportForTest(makeHealthyReport({ UnstampedProbeStatus: 'inconclusive', UnstampedProbePassed: false }));
        await provider.InternalRunView(params, uiUser);
        expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'Shared'`);

        // 4. Runtime permission/filter mutation marked entity as needing reconciliation under a stale healthy report
        provider.ExecutedSQL = [];
        provider.SetLastHealthReportForTest(makeHealthyReport());
        provider.MarkRLSEntityNeedsReconciliation('MJ: Conversations', 'permission edited at runtime');
        await provider.InternalRunView(params, uiUser);
        expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'Shared'`);
    });

    it('keeps the app-layer role filter for plain non-conversation hook predicates even when DB RLS is verified healthy', async () => {
        const { provider, uiUser } = makeConversationRLSFixture();
        provider.SetLastHealthReportForTest(makeHealthyReport());

        // Plain AttachServerSecurityPredicate (used by Artifact, Canon, ProtectedEntity hooks) never opts in
        const params = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Conversations', ResultType: 'simple' },
            `"ID" IS NOT NULL`
        );
        const res = await provider.InternalRunView(params, uiUser);
        expect(res.Success).toBe(true);
        expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'Shared'`);
        expect(provider.ExecutedSQL[0]).toContain(`"ID" IS NOT NULL`);
    });

    it('keeps the custom role narrower filter and returns ONLY its rows even when the DB policy is switched off underneath a stale healthy report', async () => {
        const { provider, customNarrowUser } = makeConversationRLSFixture();
        // Stale healthy report from startup — simulate DB policy subsequently switched off underneath it
        // (MockRowFilter applies ONLY the SQL WHERE clause sent by RunView, with zero DB RLS filtering).
        provider.SetLastHealthReportForTest(makeHealthyReport());

        const allDbRows = [
            { ID: 'row-active', UserID: USER_ID, Status: 'Active', Type: 'Direct' },
            { ID: 'row-archived', UserID: USER_ID, Status: 'Archived', Type: 'Direct' },
        ];
        provider.MockRowFilter = (sql: string) => {
            if (sql.includes('COUNT(*)')) {
                return [{ TotalRowCount: 1 }];
            }
            // Simulate DB evaluating the WHERE clause with DB RLS turned OFF:
            const enforcesActive = sql.includes(`"Status" = 'Active'`);
            return enforcesActive ? allDbRows.filter((r) => r.Status === 'Active') : allDbRows;
        };

        const params = attachExactConversationPredicate({ EntityName: 'MJ: Conversations', ResultType: 'simple' });
        const res = await provider.InternalRunView<{ ID: string; Status: string }>(params, customNarrowUser);
        expect(res.Success).toBe(true);
        // Custom role's narrower ReadRLSFilterID is NOT in SubsumedRoleFilterIDs -> app-layer role filter KEPT
        expect(provider.ExecutedSQL[0]).toContain(`"Status" = 'Active'`);
        expect(res.Results.map((r) => r.ID)).toEqual(['row-active']);
    });

    it('skips only the redundant built-in role filter when DB RLS is positively verified healthy, while still keeping API-key row filters', async () => {
        const { provider, uiUser } = makeConversationRLSFixture();
        provider.SetLastHealthReportForTest(makeHealthyReport());
        uiUser.APIKeyRowFilters = [
            { EntityID: CONV_ENTITY_ID, PermissionType: EntityPermissionType.Read, FilterID: API_KEY_FILTER_ID },
        ];

        const params = attachExactConversationPredicate({ EntityName: 'MJ: Conversations', ResultType: 'simple' });
        const res = await provider.InternalRunView(params, uiUser);
        expect(res.Success).toBe(true);
        // Redundant built-in role filter omitted:
        expect(provider.ExecutedSQL[0]).not.toContain(`"Type" = 'Shared'`);
        // Exact conversation hook predicate + API-key row filter BOTH enforced:
        expect(provider.ExecutedSQL[0]).toContain(CONV_HOOK_PREDICATE);
        expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'AllowedByKey'`);
    });

    it('skips Role RLS on Load, related-row loads, CheckRecordRLS(Read), cache-check, and plain RunView ONLY after live Native Read health proof, while failing closed on materialized reads, write checks, drift, and metadata changes', async () => {
        const { provider, uiUser } = makeConversationRLSFixture();
        const convEntity = provider.EntityByName('MJ: Conversations')!;
        const matEntity = new EntityInfo({
            ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            Name: 'MJ: Materialized Results',
            SchemaName: '__mj',
            BaseTable: 'MaterializedResult',
            BaseView: 'vwMaterializedResults',
            Fields: [
                { ID: 'm1', EntityID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'm2', EntityID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'SourceType', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2 },
                { ID: 'm3', EntityID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'SourceEntityID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 3 },
                { ID: 'm4', EntityID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'Status', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 4 },
                { ID: 'm5', EntityID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'ViewName', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 5 },
            ],
            Permissions: [
                {
                    EntityID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                    RoleID: '22222222-2222-4222-8222-222222222222',
                    Type: 'Allow',
                    CanRead: true,
                    CanCreate: false,
                    CanUpdate: false,
                    CanDelete: false,
                },
            ],
        });
        provider.SeedEntities([convEntity, matEntity], provider.RowLevelSecurityFilters);
        const sysUserId = '99999999-9999-4999-8999-999999999999';
        const sysRoleId = '88888888-8888-4888-8888-888888888888';
        const prevGetSysUser = WellKnownUserSource.Instance.GetSystemUser.bind(WellKnownUserSource.Instance);
        WellKnownUserSource.Instance.GetSystemUser = async () =>
            new UserInfo(undefined, {
                ID: sysUserId,
                Name: 'System',
                Email: 'sys@example.com',
                Type: 'Owner',
                UserRoles: [{ UserID: sysUserId, RoleID: sysRoleId, Role: 'System' }],
            });

        try {
            const filtersById = new Map(provider.RowLevelSecurityFilters.map((f) => [f.ID.toLowerCase(), f]));
            const catalog = BuildRLSFilterCatalogFromMetadata(provider.Entities);
            const rules = CompileRLSEntityEnforcementRules(
                convEntity,
                convEntity.Permissions ?? [],
                filtersById,
                catalog,
                provider.PlatformKey,
                provider.Entities
            );
            const expectedHash = ComputeRLSEntityRuleHash(rules, 'mj_rls_bypass');

            provider.MockLiveRLSState = {
                LoginName: 'mj_service',
                LoginExempt: false,
                ActivePolicyCount: 1,
                PolicyHashes: new Map([['__mj.conversation', expectedHash]]),
                ViewHashes: new Map(),
                IntegrityViolationsByTable: new Map(),
            };
            // Return 0 rows unstamped, 1 row when stamped as System during startup probe
            provider.MockRowFilter = (sqlText: string) => {
                if (sqlText.includes('vwMaterializedResults')) {
                    return [{ Status: 'Active', ViewName: 'materialized_vwConversations' }];
                }
                if (sqlText.includes('COUNT(*)')) {
                    return [{ TotalRowCount: 0, cnt: 1 }];
                }
                return [];
            };
            // Intercept ExecuteSQL to distinguish unstamped vs stamped startup probe
            const baseExec = provider.ExecuteSQL.bind(provider);
            provider.ExecuteSQL = async <T = Record<string, unknown>>(
                sqlText: string,
                paramsArg?: unknown,
                optsArg?: unknown,
                userArg?: UserInfo
            ): Promise<Array<T>> => {
                if (sqlText.includes('LIMIT 1')) {
                    provider.ExecutedSQL.push(sqlText);
                    return (userArg ? [{ ID: 'probe-row' }] : []) as unknown as Array<T>;
                }
                return baseExec(sqlText);
            };

            const health = await provider.VerifyRLSEnforcementRuntimeHealth('mj_rls_bypass');
            expect(health.Status).toBe('healthy');
            expect(health.UnstampedProbeStatus).toBe('passed');

            uiUser.APIKeyRowFilters = [
                { EntityID: CONV_ENTITY_ID, PermissionType: EntityPermissionType.Read, FilterID: API_KEY_FILTER_ID },
            ];
            const convRecord = {
                EntityInfo: convEntity,
                PrimaryKeys: [{ Name: 'ID', Value: USER_ID }],
            } as unknown as BaseEntity;
            const relInfo = {
                Type: 'One To Many',
                RelatedEntityBaseView: 'vwConversations',
                RelatedEntityJoinField: 'UserID',
            } as unknown as EntityRelationshipInfo;

            // 1. Verified Native Read paths omit Role RLS while STILL enforcing API-key row filters
            provider.ExecutedSQL = [];
            await provider.Load(convRecord, new CompositeKey([{ FieldName: 'ID', Value: USER_ID }]), null, uiUser);
            expect(provider.ExecutedSQL[0]).not.toContain(`"Type" = 'Shared'`);
            expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'AllowedByKey'`);

            provider.ExecutedSQL = [];
            await provider.CheckRecordRLSForTest(convRecord, uiUser, EntityPermissionType.Read);
            expect(provider.ExecutedSQL[0]).not.toContain(`"Type" = 'Shared'`);
            expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'AllowedByKey'`);

            const relParamSql = provider.BuildParamRelatedSQLForTest(relInfo, convEntity, USER_ID, true, uiUser);
            expect(relParamSql?.sql).not.toContain(`"Type" = 'Shared'`);
            expect(relParamSql?.sql).toContain(`"Type" = 'AllowedByKey'`);

            const relLitSql = provider.BuildRelatedSQLForTest(relInfo, convEntity, USER_ID, true, uiUser);
            expect(relLitSql).not.toContain(`"Type" = 'Shared'`);
            expect(relLitSql).toContain(`"Type" = 'AllowedByKey'`);

            const cacheWhere = await provider.BuildCacheCheckWhere({ EntityName: 'MJ: Conversations' }, convEntity, uiUser);
            expect(cacheWhere).not.toContain(`"Type" = 'Shared'`);
            expect(cacheWhere).toContain(`"Type" = 'AllowedByKey'`);

            provider.ExecutedSQL = [];
            await provider.InternalRunView({ EntityName: 'MJ: Conversations', ResultType: 'simple' }, uiUser);
            expect(provider.ExecutedSQL[0]).not.toContain(`"Type" = 'Shared'`);
            expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'AllowedByKey'`);

            // 2. Fail-closed on DataSource: 'Materialized' (snapshot tables lack base-table native RLS)
            const matWhere = await provider.BuildCacheCheckWhere(
                { EntityName: 'MJ: Conversations', DataSource: 'Materialized' },
                convEntity,
                uiUser
            );
            expect(matWhere).toContain(`"Type" = 'Shared'`);
            provider.ExecutedSQL = [];
            await provider.InternalRunView(
                { EntityName: 'MJ: Conversations', DataSource: 'Materialized', ResultType: 'simple' },
                uiUser
            );
            expect(provider.ExecutedSQL.some((s) => s.includes(`"Type" = 'Shared'`))).toBe(true);

            // 3. Fail-closed on CheckRecordRLS(Update / Delete): role RLS still evaluated when permission filter exists
            const updatePerm = convEntity.Permissions[0] as unknown as { CanUpdate: boolean; UpdateRLSFilterID: string };
            updatePerm.CanUpdate = true;
            updatePerm.UpdateRLSFilterID = BUILTIN_CONV_FILTER_ID;
            provider.ExecutedSQL = [];
            await provider.CheckRecordRLSForTest(convRecord, uiUser, EntityPermissionType.Update);
            expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'Shared'`);

            // 4. Fail-closed on MarkRLSEntityNeedsReconciliation and Entities metadata refresh
            provider.MarkRLSEntityNeedsReconciliation('MJ: Conversations', 'runtime change');
            provider.ExecutedSQL = [];
            await provider.Load(convRecord, new CompositeKey([{ FieldName: 'ID', Value: USER_ID }]), null, uiUser);
            expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'Shared'`);

            // Re-verify, then replace Entities array reference without re-verifying -> fail-closed
            provider.ClearRLSEntitiesNeedingReconciliation();
            await provider.VerifyRLSEnforcementRuntimeHealth('mj_rls_bypass');
            provider.SeedEntities([...provider.Entities], provider.RowLevelSecurityFilters);
            provider.ExecutedSQL = [];
            await provider.Load(convRecord, new CompositeKey([{ FieldName: 'ID', Value: USER_ID }]), null, uiUser);
            expect(provider.ExecutedSQL[0]).toContain(`"Type" = 'Shared'`);
        } finally {
            WellKnownUserSource.Instance.GetSystemUser = prevGetSysUser;
        }
    });

    it('ReplacesAppLayerRoleFilter replaces allow-listed app-layer role RLS when native DB RLS is off, while failing closed on trivial predicates, custom roles, active native RLS, materialized reads, and preserving API-key filters', async () => {
        const STOCK_GRAPH_FILTER_ID = '462D8750-FF1F-4FEC-BF4B-074F1B451481';
        const CUSTOM_GRAPH_FILTER_ID = 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC';
        const API_KEY_FILTER_ID = 'DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDDD';
        const GRAPH_ENTITY_ID = 'EEEEEEEE-EEEE-4EEE-8EEE-EEEEEEEEEEEE';
        const ROLE_UI = '10000000-0000-4000-8000-000000000011';
        const ROLE_CUSTOM = '10000000-0000-4000-8000-000000000012';
        const HOST_PREDICATE = `"ID" IN ('11111111-1111-4111-8111-111111111111')`;

        const makeGraphFixture = (nativeRlsEnabled: boolean) => {
            const provider = new TestPgProvider();
            provider.EnableRLSSessionStamping = nativeRlsEnabled;
            provider.RLSEnforcementRolloutConfig = nativeRlsEnabled
                ? { Mode: 'all', Entities: [] }
                : { Mode: 'off', Entities: [] };

            const stockFilter = new RowLevelSecurityFilterInfo({
                ID: STOCK_GRAPH_FILTER_ID,
                Name: 'UI: Accessible Graphs',
                FilterText: `"Name" = 'StockGraphPermissionOnly'`,
                PostgreSQLFilterText: `"Name" = 'StockGraphPermissionOnly'`,
            });
            const customFilter = new RowLevelSecurityFilterInfo({
                ID: CUSTOM_GRAPH_FILTER_ID,
                Name: 'Custom Tenant Graph Filter',
                FilterText: `"Name" = 'CustomRoleOnly'`,
                PostgreSQLFilterText: `"Name" = 'CustomRoleOnly'`,
            });
            const apiKeyFilter = new RowLevelSecurityFilterInfo({
                ID: API_KEY_FILTER_ID,
                Name: 'API Key Graph Filter',
                FilterText: `"Name" = 'ApiKeyAllowed'`,
                PostgreSQLFilterText: `"Name" = 'ApiKeyAllowed'`,
            });
            const graphEntity = new EntityInfo({
                ID: GRAPH_ENTITY_ID,
                Name: 'MJ: Graphs',
                SchemaName: '__mj',
                BaseTable: 'Graph',
                BaseView: 'vwGraphs',
                Fields: [
                    { ID: 'gf-1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                    { ID: 'gf-2', Name: 'Name', IsPrimaryKey: false, Type: 'nvarchar' },
                ],
                Permissions: [
                    {
                        EntityID: GRAPH_ENTITY_ID,
                        RoleID: ROLE_UI,
                        CanRead: true,
                        CanCreate: false,
                        CanUpdate: false,
                        CanDelete: false,
                        ReadRLSFilterID: STOCK_GRAPH_FILTER_ID,
                    },
                    {
                        EntityID: GRAPH_ENTITY_ID,
                        RoleID: ROLE_CUSTOM,
                        CanRead: true,
                        CanCreate: false,
                        CanUpdate: false,
                        CanDelete: false,
                        ReadRLSFilterID: CUSTOM_GRAPH_FILTER_ID,
                    },
                ],
            });
            provider.SeedEntities([graphEntity], [stockFilter, customFilter, apiKeyFilter]);
            Metadata.Provider = provider as unknown as ProviderBase;

            const uiUser = new UserInfo(undefined, {
                ID: USER_ID,
                Name: 'Tenant UI User',
                Email: 'tenant-ui@example.com',
                Type: 'User',
                UserRoles: [{ UserID: USER_ID, RoleID: ROLE_UI, Role: 'UI' }],
            });
            const customRoleUser = new UserInfo(undefined, {
                ID: USER_ID,
                Name: 'Custom Role User',
                Email: 'custom-role@example.com',
                Type: 'User',
                UserRoles: [
                    { UserID: USER_ID, RoleID: ROLE_UI, Role: 'UI' },
                    { UserID: USER_ID, RoleID: ROLE_CUSTOM, Role: 'CustomTenantRole' },
                ],
            });
            return { provider, graphEntity, uiUser, customRoleUser };
        };

        // 1. Native DB RLS OFF + real predicate + allow-listed stock filter => stock filter replaced by host predicate
        const { provider, graphEntity, uiUser, customRoleUser } = makeGraphFixture(false);
        const replacedParams = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Graphs', ResultType: 'simple' },
            HOST_PREDICATE,
            {
                ReplacesAppLayerRoleFilter: true,
                SubsumedRoleFilterIDs: [STOCK_GRAPH_FILTER_ID],
            },
        );
        const resReplaced = await provider.InternalRunView(replacedParams, uiUser);
        expect(resReplaced.Success).toBe(true);
        expect(provider.ExecutedSQL[0]).toContain(HOST_PREDICATE);
        expect(provider.ExecutedSQL[0]).not.toContain(`"Name" = 'StockGraphPermissionOnly'`);

        // 2. API-key row filters are STILL enforced even when app-layer role filter is replaced
        uiUser.APIKeyRowFilters = [
            { EntityID: GRAPH_ENTITY_ID, PermissionType: EntityPermissionType.Read, FilterID: API_KEY_FILTER_ID },
        ];
        provider.ExecutedSQL = [];
        await provider.InternalRunView(replacedParams, uiUser);
        expect(provider.ExecutedSQL[0]).toContain(HOST_PREDICATE);
        expect(provider.ExecutedSQL[0]).not.toContain(`"Name" = 'StockGraphPermissionOnly'`);
        expect(provider.ExecutedSQL[0]).toContain(`"Name" = 'ApiKeyAllowed'`);
        uiUser.APIKeyRowFilters = [];

        // 3. Fail closed when predicate is a placeholder allow-all literal ('1 = 1', '((1 = 1))', 'TRUE', '0 = 0', '1')
        for (const trivial of ['1 = 1', '(( 1 = 1 ))', 'TRUE', '0 = 0', '1']) {
            provider.ExecutedSQL = [];
            const trivialParams = AttachServerSecurityPredicate(
                { EntityName: 'MJ: Graphs', ResultType: 'simple' },
                trivial,
                {
                    ReplacesAppLayerRoleFilter: true,
                    SubsumedRoleFilterIDs: [STOCK_GRAPH_FILTER_ID],
                },
            );
            await provider.InternalRunView(trivialParams, uiUser);
            expect(provider.ExecutedSQL[0], `trivial predicate ${trivial}`).toContain(`"Name" = 'StockGraphPermissionOnly'`);
        }

        // 4. Fail closed when a caller holds a custom role filter NOT in SubsumedRoleFilterIDs
        provider.ExecutedSQL = [];
        await provider.InternalRunView(replacedParams, customRoleUser);
        expect(provider.ExecutedSQL[0]).toContain(`"Name" = 'CustomRoleOnly'`);

        // 5. Fail closed when SubsumedRoleFilterIDs is omitted / empty
        provider.ExecutedSQL = [];
        const noIdsParams = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Graphs', ResultType: 'simple' },
            HOST_PREDICATE,
            { ReplacesAppLayerRoleFilter: true },
        );
        await provider.InternalRunView(noIdsParams, uiUser);
        expect(provider.ExecutedSQL[0]).toContain(`"Name" = 'StockGraphPermissionOnly'`);

        // 6. Fail closed on DataSource: 'Materialized'
        const matParams = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Graphs', DataSource: 'Materialized', ResultType: 'simple' },
            HOST_PREDICATE,
            {
                ReplacesAppLayerRoleFilter: true,
                SubsumedRoleFilterIDs: [STOCK_GRAPH_FILTER_ID],
            },
        );
        const matWhere = await provider.BuildCacheCheckWhere(matParams, graphEntity, uiUser);
        expect(matWhere).toContain(`"Name" = 'StockGraphPermissionOnly'`);

        // 7. Fail closed when native DB RLS IS active on the entity (app-layer predicate cannot override DB policy)
        const { provider: nativeProvider, uiUser: nativeUser } = makeGraphFixture(true);
        await nativeProvider.InternalRunView(replacedParams, nativeUser);
        expect(nativeProvider.ExecutedSQL[0]).toContain(`"Name" = 'StockGraphPermissionOnly'`);

        // 8. SubsumesRoleFilter: true (WITHOUT ReplacesAppLayerRoleFilter) MUST still keep the stock role filter
        //    when native DB RLS is off OR when native RLS rollout is disabled for the entity (no regression).
        const subsumesOnlyParams = AttachServerSecurityPredicate(
            { EntityName: 'MJ: Graphs', ResultType: 'simple' },
            HOST_PREDICATE,
            {
                SubsumesRoleFilter: true,
                SubsumedRoleFilterIDs: [STOCK_GRAPH_FILTER_ID],
            },
        );
        provider.ExecutedSQL = [];
        await provider.InternalRunView(subsumesOnlyParams, uiUser);
        expect(provider.ExecutedSQL[0]).toContain(`"Name" = 'StockGraphPermissionOnly'`);

        // Stamping ON + healthy report, but rollout Mode='sensitive' excludes MJ: Graphs -> SubsumesRoleFilter keeps stock filter
        provider.EnableRLSSessionStamping = true;
        provider.RLSEnforcementRolloutConfig = { Mode: 'sensitive', Entities: [] };
        provider.SetLastHealthReportForTest(makeHealthyReport());
        provider.ExecutedSQL = [];
        await provider.InternalRunView(subsumesOnlyParams, uiUser);
        expect(provider.ExecutedSQL[0]).toContain(`"Name" = 'StockGraphPermissionOnly'`);

        // 9. Unscoped anonymous magic-link caller MUST retain fail-closed `(1=0)` even under ReplacesAppLayerRoleFilter
        const { provider: anonProvider, graphEntity: anonGraphEntity, uiUser: anonUser } = makeGraphFixture(false);
        anonUser.IsMagicLinkAnonymous = true;
        anonProvider.ExecutedSQL = [];
        await anonProvider.InternalRunView(replacedParams, anonUser);
        expect(anonProvider.ExecutedSQL[0]).toContain('1=0');
        const anonCacheWhere = await anonProvider.BuildCacheCheckWhere(replacedParams, anonGraphEntity, anonUser);
        expect(anonCacheWhere).toContain('1=0');

        // 10. Entries-only symbol without matching predicate string MUST fail closed (never drop stock filter without WHERE SQL)
        const entriesOnlyParams: RunViewParams & Record<symbol, unknown> = {
            EntityName: 'MJ: Graphs',
            ResultType: 'simple',
            [Symbol.for('__MJ_RUNVIEW_SERVER_SECURITY_PREDICATE_ENTRIES__')]: [
                {
                    SQL: HOST_PREDICATE,
                    SubsumesRoleFilter: false,
                    ReplacesAppLayerRoleFilter: true,
                    SubsumedRoleFilterIDs: [STOCK_GRAPH_FILTER_ID],
                },
            ],
        };
        anonUser.IsMagicLinkAnonymous = false;
        anonProvider.ExecutedSQL = [];
        await anonProvider.InternalRunView(entriesOnlyParams, anonUser);
        expect(anonProvider.ExecutedSQL[0]).toContain(`"Name" = 'StockGraphPermissionOnly'`);
    });
});
