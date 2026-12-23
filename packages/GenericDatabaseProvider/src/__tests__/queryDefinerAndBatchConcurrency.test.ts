import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

import {
    ClearAllDataHooks,
    DatabasePlatform,
    DeleteSQLResult,
    EntityInfo,
    IMetadataProvider,
    Metadata,
    RegisterDataHook,
    RegisterPostRunViewProtectedEntity,
    RunQueryParams,
    RunQueryResult,
    RunQueryWithCacheCheckParams,
    SaveSQLResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ComputeQueryFingerprintAsync,
    MJQueryEntity,
    MJQueryEntityExtended,
    MJQueryParameterEntity,
    MJQueryPermissionEntity,
    QueryEngine,
} from '@memberjunction/core-entities';
import { UserCache } from '../UserCache';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';

const CONV_ENTITY_ID = 'E1000000-0000-0000-0000-000000000001';
const BLIND_REVIEW_ENTITY_ID = 'E1000000-0000-0000-0000-000000000002';
const REGULAR_ENTITY_ID = 'E1000000-0000-0000-0000-000000000003';
const PERMITTED_ROLE_ID = 'R1000000-0000-0000-0000-000000000001';
const OTHER_ROLE_ID = 'R1000000-0000-0000-0000-000000000002';
const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';

function makeEntity(id: string, name: string, table: string, view: string): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseTable: table,
        BaseView: view,
        Permissions: [PERMITTED_ROLE_ID, OTHER_ROLE_ID].map((r) => ({
            EntityID: id,
            RoleID: r,
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        })),
        Fields: [{ ID: `${id}-pk`, EntityID: id, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
    });
}

function makeUser(id: string, roleId: string, type: 'User' | 'Owner' = 'User', roleName?: string): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        IsActive: true,
        Type: type,
        UserRoles: [{ UserID: id, RoleID: roleId, Role: roleName ?? `Role-${roleId}` }],
    });
}

interface TestQueryOpts {
    id: string;
    name?: string;
    sql: string;
    status: MJQueryEntity['Status'];
    securityMode: MJQueryEntity['SecurityMode'];
    permissionRoles?: string[];
    usesTemplate?: boolean;
    parameters?: Array<{ Name: string; Type: string; IsRequired: boolean; IsServerSet: boolean; ValidationFilters?: string | null }>;
    cacheValidationSQL?: string | null;
    approvedFingerprint?: string | null;
    definitionFingerprint?: string | null;
}

async function makeQuery(opts: TestQueryOpts): Promise<MJQueryEntityExtended> {
    const q = Object.create(MJQueryEntityExtended.prototype) as MJQueryEntityExtended;
    const permissions = (opts.permissionRoles ?? []).map(
        (r) => ({ QueryID: opts.id, RoleID: r, Role: `Role-${r}` }) as unknown as MJQueryPermissionEntity,
    );
    const params = (opts.parameters ?? []).map(
        (p) => ({ QueryID: opts.id, ValidationFilters: null, ...p }) as unknown as MJQueryParameterEntity,
    );
    const realDefinitionFp = await ComputeQueryFingerprintAsync(
        {
            SQL: opts.sql,
            UsesTemplate: opts.usesTemplate ?? false,
            ExternalDataSourceID: null,
            SecurityMode: opts.securityMode,
        },
        { SQLs: [], Parameters: params, Permissions: permissions },
    );
    const computedFp =
        opts.approvedFingerprint !== undefined
            ? opts.approvedFingerprint
            : opts.status === 'Approved'
                ? realDefinitionFp
                : null;
    const own: Record<string, unknown> = {
        ID: opts.id,
        Name: opts.name ?? opts.id,
        SQL: opts.sql,
        Status: opts.status,
        SecurityMode: opts.securityMode,
        DefinitionFingerprint: opts.definitionFingerprint !== undefined ? opts.definitionFingerprint : realDefinitionFp,
        ApprovedFingerprint: computedFp,
        Reusable: false,
        UsesTemplate: opts.usesTemplate ?? false,
        AuditQueryRuns: false,
        CacheEnabled: false,
        CacheValidationSQL: opts.cacheValidationSQL ?? null,
        ExternalDataSourceID: null,
        CategoryPath: '',
        QueryPermissions: permissions,
        QueryEntities: [],
        QueryDependencies: [],
        QueryParameters: params,
        QueryFields: [],
        GetPlatformSQL: () => opts.sql,
    };
    for (const [key, val] of Object.entries(own)) {
        Object.defineProperty(q, key, { value: val, configurable: true, enumerable: true, writable: true });
    }
    return q;
}

class DefinerConcurrencyTestProvider extends GenericDatabaseProviderTestBase {
    public readonly ExecutedCalls: Array<{ sql: string; userId?: string }> = [];
    public readonly ValidationBatchCalls: Array<{ queryIds: string[]; userId?: string }> = [];
    public InFlight = 0;
    public PeakInFlight = 0;
    public DelayMs = 0;
    public FakeInTransaction = false;

    private entities: EntityInfo[] = [];
    private queries: MJQueryEntityExtended[] = [];

    override get PlatformKey(): DatabasePlatform { return 'sqlserver'; }
    override get IsInTransaction(): boolean { return this.FakeInTransaction; }
    protected get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^$/; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string { return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    public SeedEntities(entities: EntityInfo[]): void { this.entities = entities; }
    public override get Entities(): EntityInfo[] { return this.entities; }
    public SeedQueries(queries: MJQueryEntityExtended[]): void { this.queries = queries; }

    protected override resolveQuery(params: RunQueryParams): MJQueryEntityExtended | undefined {
        return this.queries.find(q => q.ID === params.QueryID);
    }

    protected override async getBatchedQueryCacheStatus(
        items: Array<{ index: number; item: RunQueryWithCacheCheckParams; query: MJQueryEntityExtended }>,
        contextUser?: UserInfo,
    ): Promise<Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>> {
        this.ValidationBatchCalls.push({
            queryIds: items.map(i => i.query.ID),
            userId: contextUser?.ID,
        });
        return new Map(items.map(({ index }) => [index, { success: true, maxUpdatedAt: '2026-01-01T00:00:00.000Z', rowCount: 1 }]));
    }

    override async ExecuteSQL<T>(sql: string, _params?: unknown[], _options?: unknown, contextUser?: UserInfo): Promise<Array<T>> {
        this.InFlight++;
        this.PeakInFlight = Math.max(this.PeakInFlight, this.InFlight);
        try {
            if (this.DelayMs > 0) {
                await new Promise(resolve => setTimeout(resolve, this.DelayMs));
            }
            this.ExecutedCalls.push({ sql, userId: contextUser?.ID });
            return [{ SQL: sql, RanAs: contextUser?.ID ?? 'none' }] as unknown as Array<T>;
        } finally {
            this.InFlight--;
        }
    }

    public RunSingle(params: RunQueryParams, user: UserInfo): Promise<RunQueryResult> {
        return this.InternalRunQuery(params, user);
    }

    public RunBatch(params: RunQueryParams[], user: UserInfo): Promise<RunQueryResult[]> {
        return this.InternalRunQueries(params, user);
    }

    public ProbeCacheAuth(params: RunQueryParams, user: UserInfo) {
        return this.ResolveQueryCacheAuthorization(params, user);
    }
}

describe('GenericDatabaseProvider SecurityMode = Definer and batch concurrency', () => {
    let provider: DefinerConcurrencyTestProvider;
    const systemUser = makeUser(SYSTEM_USER_ID, PERMITTED_ROLE_ID, 'Owner');
    const permittedUser = makeUser('u-permitted', PERMITTED_ROLE_ID, 'User');
    const unpermittedUser = makeUser('u-other', OTHER_ROLE_ID, 'User');
    let engineQueries: MJQueryEntityExtended[] = [];
    let engineDeps: Array<{ QueryID: string; DependsOnQueryID: string }> = [];
    let sigOverrides = new Map<string, string>();

    function seedAll(queries: MJQueryEntityExtended[], deps: Array<{ QueryID: string; DependsOnQueryID: string }> = []): void {
        engineQueries = queries;
        engineDeps = deps;
        provider.SeedQueries(queries);
    }

    beforeEach(() => {
        ClearAllDataHooks();
        engineQueries = [];
        engineDeps = [];
        sigOverrides = new Map<string, string>();
        provider = new DefinerConcurrencyTestProvider();
        provider.SeedEntities([
            makeEntity(CONV_ENTITY_ID, 'MJ: Graph Concepts', 'GraphConcept', 'vwGraphConcepts'),
            makeEntity(BLIND_REVIEW_ENTITY_ID, 'MJ: AI Agent Proposal Blind Reviews', 'AIAgentProposalBlindReview', 'vwAIAgentProposalBlindReviews'),
            makeEntity(REGULAR_ENTITY_ID, 'MJ: Users', 'User', 'vwUsers'),
        ]);
        RegisterPostRunViewProtectedEntity('MJ: Graph Concepts');
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider as unknown as IMetadataProvider);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u?: UserInfo) => u?.ID === SYSTEM_USER_ID,
        );
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({
            get Queries() { return engineQueries; },
            QuerySQLs: [],
            get Dependencies() { return engineDeps; },
            get QueryPermissions() { return engineQueries.flatMap(q => q.QueryPermissions ?? []); },
            GetQueryParameters: (id: string) => engineQueries.find(q => q.ID === id)?.QueryParameters ?? [],
            ResolveQuery: QueryEngine.prototype.ResolveQuery,
            GetDefinitionSignature: (id: string) => {
                const hash = sigOverrides.get(id);
                return hash ? { Hash: hash, UpdatedAt: 0 } : undefined;
            },
        } as unknown as QueryEngine);
    });

    afterEach(() => {
        ClearAllDataHooks();
        vi.restoreAllMocks();
    });

    it('allows Approved verified role-gated Definer query on PostRunView-protected entity and unrecognized helper view, executing SQL under system user', async () => {
        const q = await makeQuery({
            id: 'q-definer-ok',
            sql: 'SELECT c.ID FROM __mj.vwGraphConcepts c INNER JOIN dbo.vwCustomHelperSummary h ON h.ID = c.ID',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        seedAll([q]);

        const res = await provider.RunSingle({ QueryID: q.ID }, permittedUser);
        expect(res.Success).toBe(true);
        expect(provider.ExecutedCalls).toHaveLength(1);
        expect(provider.ExecutedCalls[0].userId).toBe(SYSTEM_USER_ID);
    });

    it('refuses Definer query whose ApprovedFingerprint is stale or tampered (even without RequireApproved)', async () => {
        const tampered = await makeQuery({
            id: 'q-definer-stale',
            sql: 'SELECT c.ID FROM __mj.vwGraphConcepts c',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            approvedFingerprint: 'deadbeef-stale-fingerprint',
        });
        seedAll([tampered]);

        const res = await provider.RunSingle({ QueryID: tampered.ID }, permittedUser);
        expect(res.Success).toBe(false);
        expect(provider.ExecutedCalls).toHaveLength(0);
    });

    it('refuses Definer elevation for confined sessions (impersonation, API-key filters, support scope, widget guest, magic-link) and when SystemUser is unavailable', async () => {
        const q = await makeQuery({
            id: 'q-definer-confined',
            sql: 'SELECT c.ID FROM __mj.vwGraphConcepts c',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        seedAll([q]);

        const confinedMutations: Array<(u: UserInfo) => void> = [
            (u) => { u.ImpersonationContext = { ActorUserID: 'admin-1', TargetUserID: u.ID, Mode: 'ViewAs', SessionID: 's-1', StartedAt: new Date() } as UserInfo['ImpersonationContext']; },
            (u) => { u.APIKeyRowFilters = [{ EntityName: 'MJ: Graph Concepts', Filter: '1=0' }] as unknown as UserInfo['APIKeyRowFilters']; },
            (u) => { u.APIKeyActingContext = { ActingUserID: 'u-1' } as unknown as UserInfo['APIKeyActingContext']; },
            (u) => { u.SupportAccessScope = { GrantID: 'g-1' } as unknown as UserInfo['SupportAccessScope']; },
            (u) => { u.WidgetGuestContext = { SessionID: 'w-1' } as unknown as UserInfo['WidgetGuestContext']; },
            (u) => { u.IsMagicLinkAnonymous = true; },
            (u) => { u.MagicLinkScope = { TokenID: 'ml-1' } as unknown as UserInfo['MagicLinkScope']; },
        ];

        for (const mutate of confinedMutations) {
            const confinedUser = makeUser('u-confined', PERMITTED_ROLE_ID, 'User');
            mutate(confinedUser);
            const res = await provider.RunSingle({ QueryID: q.ID }, confinedUser);
            expect(res.Success).toBe(false);
        }

        // Also fails closed when GetSystemUser() returns undefined
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(undefined);
        const noSysRes = await provider.RunSingle({ QueryID: q.ID }, permittedUser);
        expect(noSysRes.Success).toBe(false);
        expect(provider.ExecutedCalls).toHaveLength(0);
    });

    it('refuses a Definer query that composes an Invoker dependency query', async () => {
        const invokerChild = await makeQuery({
            id: 'CCCCCCCC-0000-0000-0000-000000000001',
            name: 'InvokerChild',
            sql: 'SELECT ID FROM __mj.vwGraphConcepts',
            status: 'Approved',
            securityMode: 'Invoker',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        const definerParent = await makeQuery({
            id: 'DDDDDDDD-0000-0000-0000-000000000001',
            name: 'DefinerParent',
            sql: 'SELECT ID FROM __mj.vwGraphConcepts',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        seedAll(
            [definerParent, invokerChild],
            [{ QueryID: definerParent.ID, DependsOnQueryID: invokerChild.ID }],
        );

        const res = await provider.RunSingle({ QueryID: definerParent.ID }, permittedUser);
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toContain("SecurityMode = 'Definer'");
        expect(provider.ExecutedCalls).toHaveLength(0);
    });

    it('keeps Invoker query refused on PostRunView-protected entity and unrecognized helper view even when Approved and role-gated', async () => {
        const protectedInvoker = await makeQuery({
            id: 'q-invoker-refused',
            sql: 'SELECT ID FROM __mj.vwGraphConcepts',
            status: 'Approved',
            securityMode: 'Invoker',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        const helperViewInvoker = await makeQuery({
            id: 'q-invoker-helper-refused',
            sql: 'SELECT ID FROM dbo.vwCustomHelperSummary',
            status: 'Approved',
            securityMode: 'Invoker',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        seedAll([protectedInvoker, helperViewInvoker]);

        expect((await provider.RunSingle({ QueryID: protectedInvoker.ID }, permittedUser)).Success).toBe(false);
        expect((await provider.RunSingle({ QueryID: helperViewInvoker.ID }, permittedUser)).Success).toBe(false);
        expect(provider.ExecutedCalls).toHaveLength(0);
    });

    it('fails closed for Pending Definer query, role-less Definer query, and caller lacking listed role', async () => {
        const pendingDefiner = await makeQuery({
            id: 'q-pending-definer',
            sql: 'SELECT ID FROM __mj.vwGraphConcepts',
            status: 'Pending',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        const rolelessDefiner = await makeQuery({
            id: 'q-roleless-definer',
            sql: 'SELECT ID FROM __mj.vwGraphConcepts',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [],
        });
        const roleGatedDefiner = await makeQuery({
            id: 'q-rolegated-definer',
            sql: 'SELECT ID FROM __mj.vwGraphConcepts',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        seedAll([pendingDefiner, rolelessDefiner, roleGatedDefiner]);

        expect((await provider.RunSingle({ QueryID: pendingDefiner.ID }, permittedUser)).Success).toBe(false);
        expect((await provider.RunSingle({ QueryID: rolelessDefiner.ID }, permittedUser)).Success).toBe(false);
        expect((await provider.RunSingle({ QueryID: roleGatedDefiner.ID }, unpermittedUser)).Success).toBe(false);
        expect(provider.ExecutedCalls).toHaveLength(0);
    });

    it('unconditionally refuses dynamic SQL (Finding 809) and server-only blind-review entities (Decision A50) even on Approved Definer queries', async () => {
        const dynamicSqlDefiner = await makeQuery({
            id: 'q-definer-exec',
            sql: "EXEC sp_executesql N'SELECT 1'",
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        const blindReviewDefiner = await makeQuery({
            id: 'q-definer-blind',
            sql: 'SELECT ID FROM __mj.vwAIAgentProposalBlindReviews',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        seedAll([dynamicSqlDefiner, blindReviewDefiner]);

        expect((await provider.RunSingle({ QueryID: dynamicSqlDefiner.ID }, permittedUser)).Success).toBe(false);
        expect((await provider.RunSingle({ QueryID: blindReviewDefiner.ID }, permittedUser)).Success).toBe(false);
        expect(provider.ExecutedCalls).toHaveLength(0);
    });

    it('ResolveQueryCacheAuthorization requires prior live verification, invalidates on signature drift, and parses SQLParser composition tokens', async () => {
        const q = await makeQuery({
            id: 'q-definer-param',
            sql: "SELECT ID FROM __mj.vwGraphConcepts WHERE OrgID = {{ OrgID | sqlString }}",
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: true,
            parameters: [{ Name: 'OrgID', Type: 'string', IsRequired: true, IsServerSet: true }],
        });
        seedAll([q]);
        sigOverrides.set(q.ID, 'sig-v1');

        // Before live async verification, Definer cache probe fails closed (forces verified miss)
        expect(provider.ProbeCacheAuth({ QueryID: q.ID, ServerParameters: { OrgID: 'ORG-123' } }, permittedUser).authorized).toBe(false);

        // Full execution runs async ValidateQueryApprovalAsync and records live verified signature
        const runRes = await provider.RunSingle({ QueryID: q.ID, ServerParameters: { OrgID: 'ORG-123' } }, permittedUser);
        expect(runRes.Success).toBe(true);

        const auth = provider.ProbeCacheAuth(
            { QueryID: q.ID, ServerParameters: { OrgID: 'ORG-123' } },
            permittedUser,
        );
        expect(auth.resolvable).toBe(true);
        expect(auth.authorized).toBe(true);

        // If QueryEngine definition signature drifts (e.g. permission row changed without parent restamp),
        // cache authorization immediately revokes even though stored DefinitionFingerprint === ApprovedFingerprint
        sigOverrides.set(q.ID, 'sig-v2-perm-changed');
        expect(provider.ProbeCacheAuth({ QueryID: q.ID, ServerParameters: { OrgID: 'ORG-123' } }, permittedUser).authorized).toBe(false);

        // Stale Definer fingerprint or Invoker composed dependency must NOT be cache-authorized
        const staleDefiner = await makeQuery({
            id: 'q-definer-cache-stale',
            sql: 'SELECT ID FROM __mj.vwUsers',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            approvedFingerprint: 'stale-fp-value',
        });
        const invokerChild = await makeQuery({
            id: 'EEEEEEEE-0000-0000-0000-000000000001',
            name: 'InvokerChild',
            sql: 'SELECT ID FROM __mj.vwUsers',
            status: 'Approved',
            securityMode: 'Invoker',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        const definerComposingInvoker = await makeQuery({
            id: 'EEEEEEEE-0000-0000-0000-000000000002',
            sql: 'SELECT ID FROM __mj.vwUsers',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        // Whitespace before `:` and trim dashes `{{- ... -}}` must be parsed identically to RenderPipeline
        const definerWithWhitespaceComp = await makeQuery({
            id: 'EEEEEEEE-0000-0000-0000-000000000003',
            sql: 'SELECT ID FROM {{ query : "InvokerChild" }}',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        const definerWithTrimDashComp = await makeQuery({
            id: 'EEEEEEEE-0000-0000-0000-000000000004',
            sql: 'SELECT ID FROM {{- query:"InvokerChild" -}}',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        seedAll(
            [staleDefiner, invokerChild, definerComposingInvoker, definerWithWhitespaceComp, definerWithTrimDashComp],
            [{ QueryID: definerComposingInvoker.ID, DependsOnQueryID: invokerChild.ID }],
        );

        expect(provider.ProbeCacheAuth({ QueryID: staleDefiner.ID }, permittedUser).authorized).toBe(false);
        expect(provider.ProbeCacheAuth({ QueryID: definerComposingInvoker.ID }, permittedUser).authorized).toBe(false);
        expect(provider.ProbeCacheAuth({ QueryID: definerWithWhitespaceComp.ID }, permittedUser).authorized).toBe(false);
        expect(provider.ProbeCacheAuth({ QueryID: definerWithTrimDashComp.ID }, permittedUser).authorized).toBe(false);
    });

    it('fails closed (never silently degrades to Invoker) on non-restricted entity vwUsers for confined sessions, Pending status, stale fingerprint, or missing SystemUser', async () => {
        const regularDefiner = await makeQuery({
            id: 'q-definer-vwusers-ok',
            sql: 'SELECT ID FROM __mj.vwUsers',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        const pendingRegularDefiner = await makeQuery({
            id: 'q-definer-vwusers-pending',
            sql: 'SELECT ID FROM __mj.vwUsers',
            status: 'Pending',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        const staleRegularDefiner = await makeQuery({
            id: 'q-definer-vwusers-stale',
            sql: 'SELECT ID FROM __mj.vwUsers',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            approvedFingerprint: 'stale-fingerprint',
        });
        const zeroPermRegularDefiner = await makeQuery({
            id: 'q-definer-vwusers-noperm',
            sql: 'SELECT ID FROM __mj.vwUsers',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [],
        });
        seedAll([regularDefiner, pendingRegularDefiner, staleRegularDefiner, zeroPermRegularDefiner]);

        // Pending Definer with role list must fail closed on non-restricted vwUsers
        expect((await provider.RunSingle({ QueryID: pendingRegularDefiner.ID }, permittedUser)).Success).toBe(false);
        // Stale Approved Definer must fail closed on non-restricted vwUsers
        expect((await provider.RunSingle({ QueryID: staleRegularDefiner.ID }, permittedUser)).Success).toBe(false);
        // Approved Definer with zero MJ: Query Permissions must fail closed even on plain entity vwUsers
        expect((await provider.RunSingle({ QueryID: zeroPermRegularDefiner.ID }, permittedUser)).Success).toBe(false);

        // Confined sessions (APIKeyRowFilters, ImpersonationContext) must fail closed on non-restricted vwUsers
        const apiKeyUser = makeUser('u-apikey-vwusers', PERMITTED_ROLE_ID, 'User');
        apiKeyUser.APIKeyRowFilters = [{ EntityName: 'MJ: Users', Filter: '1=0' }] as unknown as UserInfo['APIKeyRowFilters'];
        expect((await provider.RunSingle({ QueryID: regularDefiner.ID }, apiKeyUser)).Success).toBe(false);

        const impersonatedUser = makeUser('u-imp-vwusers', PERMITTED_ROLE_ID, 'User');
        impersonatedUser.ImpersonationContext = { ActorUserID: 'admin-1', TargetUserID: impersonatedUser.ID, Mode: 'ViewAs', SessionID: 's-2', StartedAt: new Date() } as UserInfo['ImpersonationContext'];
        expect((await provider.RunSingle({ QueryID: regularDefiner.ID }, impersonatedUser)).Success).toBe(false);

        // Missing SystemUser must fail closed on non-restricted vwUsers
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(undefined);
        expect((await provider.RunSingle({ QueryID: regularDefiner.ID }, permittedUser)).Success).toBe(false);

        // Process-wide confinement check (e.g. ALS impersonation) fails closed even without ImpersonationContext on UserInfo
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        const alsCheck = (u: UserInfo) => u.ID === permittedUser.ID;
        GenericDatabaseProvider.RegisterDefinerConfinementCheck(alsCheck);
        try {
            expect((await provider.RunSingle({ QueryID: regularDefiner.ID }, permittedUser)).Success).toBe(false);
        } finally {
            GenericDatabaseProvider.UnregisterDefinerConfinementCheck(alsCheck);
        }
        expect(provider.ExecutedCalls).toHaveLength(0);
    });

    it('CopyRLSSessionStampingConfigFrom propagates MaxConcurrentBatchQueries to per-request/read-only providers', () => {
        provider.MaxConcurrentBatchQueries = 2;
        const replica = new DefinerConcurrencyTestProvider();
        expect(replica.MaxConcurrentBatchQueries).toBe(5);
        replica.CopyRLSSessionStampingConfigFrom(provider);
        expect(replica.MaxConcurrentBatchQueries).toBe(2);
    });

    it('marks params in RunPreRunQueryHooks even with 0 PreRunQuery hooks so PostRunQuery does not double-fire', async () => {
        const q = await makeQuery({
            id: 'q-m1-single-post',
            sql: 'SELECT ID FROM __mj.vwUsers',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
        });
        seedAll([q]);

        let postCalls = 0;
        RegisterDataHook('PostRunQuery', (_p, r) => {
            postCalls++;
            return r;
        });

        // Simulate ProviderBase.RunQuery marking params with 0 PreRunQuery hooks then delegating to RunQueriesWithCacheCheck
        const hookedParams = await (provider as unknown as {
            RunPreRunQueryHooks: (p: RunQueryParams, u?: UserInfo) => Promise<RunQueryParams>;
        }).RunPreRunQueryHooks({ QueryID: q.ID }, permittedUser);

        const cc = await provider.RunQueriesWithCacheCheck([{ params: hookedParams }], permittedUser);
        expect(cc.success).toBe(true);
        // RunQueriesWithCacheCheck skips PostRunQuery because ProviderBase.RunQuery runs it once on return
        expect(postCalls).toBe(0);
    });

    it('skips unscoped static CacheValidationSQL under SystemUser for Definer queries when caller has TenantContext', async () => {
        const tenantDefiner = await makeQuery({
            id: 'q-definer-tenant-cc',
            sql: "SELECT ID FROM __mj.vwUsers WHERE OrganizationID = {{ OrganizationID | sqlString }}",
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: true,
            parameters: [{ Name: 'OrganizationID', Type: 'string', IsRequired: true, IsServerSet: true }],
            cacheValidationSQL: 'SELECT MAX(__mj_UpdatedAt) AS MaxUpdatedAt, COUNT(*) AS RowCount FROM __mj.vwUsers',
        });
        seedAll([tenantDefiner]);

        const tenantUser = makeUser('u-tenant-cc', PERMITTED_ROLE_ID, 'User');
        tenantUser.TenantContext = { TenantID: 'ORG-TENANT-1', Source: 'header' };

        RegisterDataHook('PreRunQuery', (p) => ({
            ...p,
            ServerParameters: { OrganizationID: 'ORG-TENANT-1' },
        }));

        const response = await provider.RunQueriesWithCacheCheck(
            [{ params: { QueryID: tenantDefiner.ID }, cacheStatus: { maxUpdatedAt: '2026-01-01T00:00:00.000Z', rowCount: 1 } }],
            tenantUser,
        );

        expect(response.success).toBe(true);
        expect(response.results[0].status).toBe('no_validation');
        expect(provider.ValidationBatchCalls).toHaveLength(0);
        expect(provider.ExecutedCalls).toHaveLength(1);
        expect(provider.ExecutedCalls[0].sql).toContain("'ORG-TENANT-1'");
    });

    it('caps concurrent executions in InternalRunQueries using MaxConcurrentBatchQueries and serializes inside transactions', async () => {
        provider.MaxConcurrentBatchQueries = 3;
        provider.DelayMs = 8;

        const queries = await Promise.all(
            Array.from({ length: 9 }, (_, i) =>
                makeQuery({
                    id: `q-batch-${i}`,
                    sql: `SELECT ${i} AS Num FROM __mj.vwGraphConcepts`,
                    status: 'Approved',
                    securityMode: 'Definer',
                    permissionRoles: [PERMITTED_ROLE_ID],
                }),
            ),
        );
        seedAll(queries);

        const results = await provider.RunBatch(
            queries.map(q => ({ QueryID: q.ID })),
            permittedUser,
        );

        expect(results).toHaveLength(9);
        expect(results.every(r => r.Success)).toBe(true);
        expect(results.map(r => r.QueryID)).toEqual(queries.map(q => q.ID));
        expect(provider.PeakInFlight).toBe(3);

        // Inside an active transaction, concurrency drops to 1
        provider.PeakInFlight = 0;
        provider.FakeInTransaction = true;
        const txResults = await provider.RunBatch(
            queries.slice(0, 4).map(q => ({ QueryID: q.ID })),
            permittedUser,
        );
        expect(txResults.every(r => r.Success)).toBe(true);
        expect(provider.PeakInFlight).toBe(1);
    });

    it('RunQueriesWithCacheCheck runs PreRunQuery/PostRunQuery, isolates hook errors, forces stale when PostRunQuery hook registered, caps concurrency, and splits Definer validation SQL', async () => {
        provider.MaxConcurrentBatchQueries = 2;
        provider.DelayMs = 6;

        const definerQ = await makeQuery({
            id: 'q-cc-definer',
            sql: "SELECT ID FROM __mj.vwGraphConcepts WHERE OrgID = {{ OrgID | sqlString }}",
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: true,
            parameters: [{ Name: 'OrgID', Type: 'string', IsRequired: true, IsServerSet: true }],
            cacheValidationSQL: 'SELECT MAX(__mj_UpdatedAt) AS MaxUpdatedAt, COUNT(*) AS RowCount FROM __mj.vwGraphConcepts',
        });
        const definerQ2 = await makeQuery({
            id: 'q-cc-definer-2',
            sql: "SELECT ID FROM __mj.vwGraphConcepts WHERE OrgID = {{ OrgID | sqlString }}",
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: true,
            parameters: [{ Name: 'OrgID', Type: 'string', IsRequired: true, IsServerSet: true }],
        });
        const definerQ3 = await makeQuery({
            id: 'q-cc-definer-3',
            sql: "SELECT ID FROM __mj.vwGraphConcepts WHERE OrgID = {{ OrgID | sqlString }}",
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: true,
            parameters: [{ Name: 'OrgID', Type: 'string', IsRequired: true, IsServerSet: true }],
        });
        seedAll([definerQ, definerQ2, definerQ3]);

        RegisterDataHook('PreRunQuery', (params) => {
            if (params.QueryID === 'q-denied-by-hook') {
                throw new Error('Blocked by tenant middleware');
            }
            return { ...params, ServerParameters: { OrgID: 'ORG-999' } };
        });
        RegisterDataHook('PostRunQuery', (_params, result) => ({
            ...result,
            Results: result.Results.map(r => ({ ...(r as Record<string, unknown>), PostHooked: true })),
        }));

        const response = await provider.RunQueriesWithCacheCheck(
            [
                { params: { QueryID: 'q-denied-by-hook' } },
                // Even with a matching cacheStatus, PostRunQuery hook forces 'stale' so hooks run
                { params: { QueryID: definerQ.ID }, cacheStatus: { maxUpdatedAt: '2026-01-01T00:00:00.000Z', rowCount: 1 } },
                { params: { QueryID: definerQ2.ID } },
                { params: { QueryID: definerQ3.ID } },
            ],
            permittedUser,
        );

        expect(response.success).toBe(true);
        expect(response.results).toHaveLength(4);
        expect(response.results[0]).toMatchObject({
            queryIndex: 0,
            status: 'error',
            errorMessage: 'Blocked by tenant middleware',
        });
        expect(response.results[1].status).toBe('stale');
        expect((response.results[1].results?.[0] as Record<string, unknown>)['PostHooked']).toBe(true);
        expect((response.results[1].results?.[0] as Record<string, unknown>)['SQL']).toContain("'ORG-999'");
        expect(provider.PeakInFlight).toBeLessThanOrEqual(2);
        expect(provider.ValidationBatchCalls).toHaveLength(1);
        expect(provider.ValidationBatchCalls[0]).toEqual({
            queryIds: [definerQ.ID],
            userId: SYSTEM_USER_ID,
        });
    });

    it('fails closed for Definer queries on TenantContext sessions when ServerParameters is missing or unstamped, and succeeds when stamped', async () => {
        const scopedDefiner = await makeQuery({
            id: 'q-definer-tenant-scoped',
            sql: "SELECT ID FROM __mj.vwGraphConcepts WHERE OrganizationID = {{ OrganizationID | sqlString }}",
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: true,
            parameters: [{ Name: 'OrganizationID', Type: 'string', IsRequired: true, IsServerSet: true }],
        });
        const unscopedDefiner = await makeQuery({
            id: 'q-definer-tenant-unscoped',
            sql: 'SELECT ID FROM __mj.vwUsers',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: false,
            parameters: [],
        });
        seedAll([scopedDefiner, unscopedDefiner]);
        sigOverrides.set(scopedDefiner.ID, 'sig-tenant-1');

        const tenantUser = makeUser('u-tenant-definer', PERMITTED_ROLE_ID, 'User');
        tenantUser.TenantContext = { TenantID: 'ORG-REAL', Source: 'header' };

        // No PreRunQuery hook registered (e.g. a host replaced mj:tenantFilter without PreRunQuery):
        // missing, blank, non-primitive, or inherited prototype-key ServerParameters MUST fail closed
        const protoParamDefiner = await makeQuery({
            id: 'q-definer-tenant-proto',
            sql: "SELECT ID FROM __mj.vwGraphConcepts WHERE OrganizationID = {{ toString | sqlString }}",
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: true,
            parameters: [{ Name: 'toString', Type: 'string', IsRequired: true, IsServerSet: true }],
        });
        seedAll([scopedDefiner, unscopedDefiner, protoParamDefiner]);
        sigOverrides.set(scopedDefiner.ID, 'sig-tenant-1');

        expect((await provider.RunSingle({ QueryID: scopedDefiner.ID }, tenantUser)).Success).toBe(false);
        expect((await provider.RunSingle({ QueryID: scopedDefiner.ID, ServerParameters: { OrganizationID: '   ' } }, tenantUser)).Success).toBe(false);
        expect((await provider.RunSingle({ QueryID: scopedDefiner.ID, ServerParameters: { OrganizationID: {} as unknown as string } }, tenantUser)).Success).toBe(false);
        expect((await provider.RunSingle({ QueryID: scopedDefiner.ID, ServerParameters: { OrganizationID: Number.NaN } }, tenantUser)).Success).toBe(false);
        expect((await provider.RunSingle({ QueryID: protoParamDefiner.ID, ServerParameters: {} }, tenantUser)).Success).toBe(false);
        expect((await provider.RunSingle({ QueryID: unscopedDefiner.ID, ServerParameters: { OrganizationID: 'ORG-REAL' } }, tenantUser)).Success).toBe(false);
        expect(provider.ProbeCacheAuth({ QueryID: scopedDefiner.ID }, tenantUser).authorized).toBe(false);

        const ccRefused = await provider.RunQueriesWithCacheCheck([{ params: { QueryID: scopedDefiner.ID } }], tenantUser);
        expect(ccRefused.results[0].status).toBe('error');
        expect(provider.ExecutedCalls).toHaveLength(0);

        // With non-empty ServerParameters stamped for the required IsServerSet parameter, execution succeeds
        const okRes = await provider.RunSingle(
            { QueryID: scopedDefiner.ID, ServerParameters: { OrganizationID: 'ORG-REAL' } },
            tenantUser,
        );
        expect(okRes.Success).toBe(true);
        expect(provider.ExecutedCalls).toHaveLength(1);
        expect(provider.ExecutedCalls[0].userId).toBe(SYSTEM_USER_ID);
        expect(provider.ExecutedCalls[0].sql).toContain("'ORG-REAL'");

        // Once verified, cache probe authorizes ONLY when ServerParameters is present
        expect(provider.ProbeCacheAuth({ QueryID: scopedDefiner.ID, ServerParameters: { OrganizationID: 'ORG-REAL' } }, tenantUser).authorized).toBe(true);
        expect(provider.ProbeCacheAuth({ QueryID: scopedDefiner.ID }, tenantUser).authorized).toBe(false);
    });

    it('refuses Definer queries in a tenant session when UsesTemplate is false or when UsesTemplate is true with zero required IsServerSet parameters', async () => {
        const tenantUser = makeUser('u-tenant-precond', PERMITTED_ROLE_ID, 'User');
        tenantUser.TenantContext = { TenantID: 'ORG-TENANT-PRECOND', Source: 'header' };

        // (a) UsesTemplate = false: refused both without parameters and even if a required IsServerSet parameter row exists
        const noTemplateNoParams = await makeQuery({
            id: 'q-definer-tenant-notpl-noparam',
            sql: 'SELECT ID FROM __mj.vwUsers',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: false,
            parameters: [],
        });
        const noTemplateWithParam = await makeQuery({
            id: 'q-definer-tenant-notpl-withparam',
            sql: 'SELECT ID FROM __mj.vwUsers',
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: false,
            parameters: [{ Name: 'OrganizationID', Type: 'string', IsRequired: true, IsServerSet: true }],
        });

        // (b) UsesTemplate = true with zero required IsServerSet parameters:
        //   - empty parameter list
        //   - optional IsServerSet parameter (IsRequired: false)
        //   - required client-supplied parameter (IsServerSet: false)
        const tplZeroParams = await makeQuery({
            id: 'q-definer-tenant-tpl-zeroparams',
            sql: "SELECT ID FROM __mj.vwUsers WHERE Name = {{ Name | sqlString }}",
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: true,
            parameters: [],
        });
        const tplOptionalServerParam = await makeQuery({
            id: 'q-definer-tenant-tpl-optserver',
            sql: "SELECT ID FROM __mj.vwUsers WHERE OrganizationID = {{ OrganizationID | sqlString }}",
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: true,
            parameters: [{ Name: 'OrganizationID', Type: 'string', IsRequired: false, IsServerSet: true }],
        });
        const tplClientOnlyRequiredParam = await makeQuery({
            id: 'q-definer-tenant-tpl-clientparam',
            sql: "SELECT ID FROM __mj.vwUsers WHERE OrganizationID = {{ OrganizationID | sqlString }}",
            status: 'Approved',
            securityMode: 'Definer',
            permissionRoles: [PERMITTED_ROLE_ID],
            usesTemplate: true,
            parameters: [{ Name: 'OrganizationID', Type: 'string', IsRequired: true, IsServerSet: false }],
        });

        const refusedQueries = [
            noTemplateNoParams,
            noTemplateWithParam,
            tplZeroParams,
            tplOptionalServerParam,
            tplClientOnlyRequiredParam,
        ];
        seedAll(refusedQueries);

        for (const q of refusedQueries) {
            const logSpy = vi.spyOn(provider as unknown as { logQueryRunRefusal: (...args: unknown[]) => void }, 'logQueryRunRefusal');
            const runRes = await provider.RunSingle(
                { QueryID: q.ID, ServerParameters: { OrganizationID: 'ORG-TENANT-PRECOND' } },
                tenantUser,
            );
            expect(runRes.Success).toBe(false);
            expect(logSpy).toHaveBeenCalledWith(
                q,
                tenantUser,
                expect.objectContaining({
                    unrecognizedRelationRefusal: expect.stringContaining('UsesTemplate = 1'),
                }),
            );
            expect(logSpy).toHaveBeenCalledWith(
                q,
                tenantUser,
                expect.objectContaining({
                    unrecognizedRelationRefusal: expect.stringContaining('IsServerSet'),
                }),
            );
            logSpy.mockRestore();
            expect(
                provider.ProbeCacheAuth({ QueryID: q.ID, ServerParameters: { OrganizationID: 'ORG-TENANT-PRECOND' } }, tenantUser).authorized,
            ).toBe(false);
        }
        expect(provider.ExecutedCalls).toHaveLength(0);
    });
});
