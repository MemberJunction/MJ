import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';
import { ClientClauseScreen, DeclaredRelationReference } from '../clientClauseScreen';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    DatabasePlatform,
    DeleteSQLResult,
    EntityInfo,
    IMetadataProvider,
    Metadata,
    RegisterPostRunViewProtectedEntity,
    RegisterDeclaredQueryRelation,
    ClearDeclaredQueryRelations,
    DeclaredQueryRelation,
    QueryCacheAuthorization,
    RunQueryParams,
    RunQueryResult,
    RunQueryWithCacheCheckParams,
    SaveSQLResult,
    UserInfo,
} from '@memberjunction/core';
import { APPROVE_QUERIES_AUTHORIZATION, MJQueryEntityExtended, MJQueryPermissionEntity, QueryEngine } from '@memberjunction/core-entities';

/**
 * The draft screen (#6746): a saved query that isn't Approved, run by a user who doesn't hold
 * `Queries: Approve`, must pass the ad-hoc statement screen on its rendered SQL. Raw SQL applies no
 * row-level security, so without the screen any user who may create queries could save SQL that
 * reads past their own row filters, or reads tables that aren't entities at all, and run it.
 *
 * Each bypass form found in review gets a case: each is refused as a draft and runs once Approved.
 */
class DraftScreenProvider extends GenericDatabaseProviderTestBase {
    constructor(private readonly platform: DatabasePlatform = 'sqlserver') {
        super();
    }
    override get PlatformKey(): DatabasePlatform { return this.platform; }
    protected get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^$/; }
    public QuoteIdentifier(name: string): string { return this.platform === 'postgresql' ? `"${name}"` : `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `${this.QuoteIdentifier(schema)}.${this.QuoteIdentifier(obj)}`; }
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

    private entities: EntityInfo[] = [];
    public SeedEntities(entities: EntityInfo[]): void { this.entities = entities; }
    public override get Entities(): EntityInfo[] { return this.entities; }

    private authorizations: AuthorizationInfo[] = [];
    public SeedAuthorizations(authorizations: AuthorizationInfo[]): void { this.authorizations = authorizations; }
    public override get Authorizations(): AuthorizationInfo[] { return this.authorizations; }

    private queries: MJQueryEntityExtended[] = [];
    public SeedQueries(queries: MJQueryEntityExtended[]): void { this.queries = queries; }
    protected override resolveQuery(params: RunQueryParams): MJQueryEntityExtended | undefined {
        return this.queries.find(q => q.ID === params.QueryID);
    }

    /** What the fake database catalog reports each object reads, keyed `schema.object` lowercased. */
    public readonly CatalogReferences = new Map<string, DeclaredRelationReference[]>();
    public readonly CatalogRequests: string[][] = [];
    /** When set, the fake catalog read throws this, as a lost connection or a revoked grant would. */
    public CatalogFailure: Error | null = null;
    protected override async LoadDeclaredRelationReferences(relations: readonly DeclaredQueryRelation[]): Promise<Map<string, DeclaredRelationReference[]>> {
        this.CatalogRequests.push(relations.map((r) => `${r.SchemaName}.${r.ObjectName}`));
        if (this.CatalogFailure) throw this.CatalogFailure;
        return new Map(Array.from(this.CatalogReferences.entries()).filter(([key]) =>
            relations.some((r) => `${r.SchemaName}.${r.ObjectName}`.toLowerCase() === key)));
    }

    public readonly Executed: string[] = [];
    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.Executed.push(sql);
        return [{ ID: 'r-1' }] as unknown as Array<T>;
    }

    public Run(params: RunQueryParams, user: UserInfo): Promise<RunQueryResult> {
        return this.InternalRunQuery(params, user);
    }

    /** The cache-serve seam's probe, which decides whether a cached slot may be served. */
    public ProbeCacheServe(params: RunQueryParams, user: UserInfo): QueryCacheAuthorization {
        return this.ResolveQueryCacheAuthorization(params, user);
    }
}

const RUNS_ID = 'E0000000-0000-0000-0000-0000000000D1';
const USERS_ID = 'E0000000-0000-0000-0000-0000000000D2';
const ROLES_ID = 'E0000000-0000-0000-0000-0000000000D3';
const CONVERSATIONS_ID = 'E0000000-0000-0000-0000-0000000000D4';
const UI_ROLE = 'R0000000-0000-0000-0000-0000000000D1';
const DEV_ROLE = 'R0000000-0000-0000-0000-0000000000D2';
const APPROVE_ID = 'A0000000-0000-0000-0000-0000000000D1';

function entity(id: string, name: string, table: string, view: string): EntityInfo {
    return new EntityInfo({
        ID: id, Name: name, SchemaName: '__mj', BaseTable: table, BaseView: view,
        Permissions: [UI_ROLE, DEV_ROLE].map(r => ({ EntityID: id, RoleID: r, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false })),
        Fields: [{ ID: `${id}-f`, EntityID: id, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
    });
}

function user(id: string, roleId: string): UserInfo {
    return new UserInfo(undefined, {
        ID: id, Name: id, Email: `${id}@example.com`, IsActive: true, Type: 'User',
        UserRoles: [{ UserID: id, RoleID: roleId, Role: `Role-${roleId}` }],
    });
}

/** Holds only the UI role: reads MJ: AI Agent Runs under a row filter, may not approve. */
const uiUser = user('U0000000-0000-0000-0000-0000000000D1', UI_ROLE);
/** Holds Developer, which holds Queries: Approve. */
const developer = user('U0000000-0000-0000-0000-0000000000D2', DEV_ROLE);
/** The same Developer, through an API key whose scope puts a row filter on MJ: AI Agent Runs. */
const developerViaFilteredKey = user('U0000000-0000-0000-0000-0000000000D2', DEV_ROLE);
developerViaFilteredKey.APIKeyRowFilters = [{ EntityID: RUNS_ID, PermissionType: 'Read', FilterID: 'F0000000-0000-0000-0000-0000000000D1' }];

function makeQuery(sql: string, status: MJQueryEntityExtended['Status'], permissionRoles: string[] = [], validationSQL: string | null = null): MJQueryEntityExtended {
    const q = Object.create(MJQueryEntityExtended.prototype) as MJQueryEntityExtended;
    const permissions = permissionRoles.map(r => ({ QueryID: 'q-1', Role: `Role-${r}` }) as unknown as MJQueryPermissionEntity);
    const own: Record<string, unknown> = {
        ID: 'q-1', Name: 'Draft', SQL: sql, Status: status, SecurityMode: 'Invoker', Reusable: false, UsesTemplate: false, CacheEnabled: false,
        AuditQueryRuns: false, ExternalDataSourceID: null, CategoryID: null, CategoryPath: '', IsApproved: status === 'Approved',
        CacheValidationSQL: validationSQL, QueryPermissions: permissions, QueryEntities: [], QueryDependencies: [], QueryParameters: [], QueryFields: [],
    };
    for (const [key, value] of Object.entries(own)) {
        Object.defineProperty(q, key, { value, configurable: true });
    }
    Object.defineProperty(q, 'GetPlatformSQL', { value: () => sql, configurable: true });
    // No role list lets everyone through to the entity checks; a role list admits only its holders.
    Object.defineProperty(q, 'UserHasRunPermissions', {
        value: (u: UserInfo) => permissionRoles.length === 0 || permissionRoles.some(r => u.UserRoles.some(ur => ur.RoleID === r)),
        configurable: true,
    });
    return q;
}

function setUp(platform: DatabasePlatform = 'sqlserver'): DraftScreenProvider {
    // A server registers the entities its RunView hooks confine at startup; conversations are one.
    RegisterPostRunViewProtectedEntity('MJ: Conversations');
    const provider = new DraftScreenProvider(platform);
    const runs = entity(RUNS_ID, 'MJ: AI Agent Runs', 'AIAgentRun', 'vwAIAgentRuns');
    // UI: Own AI Agent Runs — the UI role reads only its own runs; Developer reads them all, except
    // through an API key whose scope filters them.
    vi.spyOn(runs, 'GetEffectiveRowFilterWhereClause').mockImplementation((u: UserInfo) =>
        u.UserRoles.some(r => r.RoleID === UI_ROLE) || u.APIKeyRowFilters?.length ? `UserID = '${u.ID}'` : '');
    provider.SeedEntities([
        runs,
        entity(USERS_ID, 'MJ: Users', 'User', 'vwUsers'),
        entity(ROLES_ID, 'MJ: Roles', 'Role', 'vwRoles'),
        entity(CONVERSATIONS_ID, 'MJ: Conversations', 'Conversation', 'vwConversations'),
    ]);
    const roles = [new AuthorizationRoleInfo({ ID: 'ar-1', AuthorizationID: APPROVE_ID, RoleID: DEV_ROLE, Type: 'Allow' })];
    provider.SeedAuthorizations([new AuthorizationInfo(
        { ID: APPROVE_ID, Name: APPROVE_QUERIES_AUTHORIZATION, ParentID: null, IsActive: true },
        { AuthorizationRoles: roles } as unknown as IMetadataProvider,
    )]);
    return provider;
}

async function run(provider: DraftScreenProvider, sql: string, who: UserInfo, status: MJQueryEntityExtended['Status'], permissionRoles: string[] = []): Promise<RunQueryResult> {
    provider.SeedQueries([makeQuery(sql, status, permissionRoles)]);
    return provider.Run({ QueryID: 'q-1' }, who);
}

const UNAVAILABLE = "Query 'q-1' does not exist or you do not have permission to run it.";

describe('the draft screen on saved queries', () => {
    let provider: DraftScreenProvider;

    beforeEach(() => {
        provider = setUp();
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({ Queries: [], QueryDependencies: [] } as unknown as typeof Metadata.Provider);
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({ Queries: [], QuerySQLs: [], Dependencies: [] } as unknown as QueryEngine);
    });
    afterEach(() => vi.restoreAllMocks());

    const bypasses: Array<[string, string]> = [
        ['a plain read of a row-filtered entity', 'SELECT r.ID FROM __mj.vwAIAgentRuns r'],
        ['a comma join after JOIN … ON (form 1)', 'SELECT r.ID FROM __mj.vwUsers u JOIN __mj.vwRoles ro ON 1 = 1, __mj.vwAIAgentRuns r'],
        ["the entity's base table", 'SELECT a.ID FROM __mj.AIAgentRun a'],
        ['a system catalog (form 3)', 'SELECT name, definition FROM sys.sql_modules'],
        ['a relation that is not an entity', 'SELECT * FROM dbo.SomeTable'],
    ];

    for (const [what, sql] of bypasses) {
        it(`refuses a UI user's draft that reads ${what}, without running it`, async () => {
            const result = await run(provider, sql, uiUser, 'Pending');
            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toBe(UNAVAILABLE);
            expect(provider.Executed).toEqual([]);
        });

        it(`runs the same SQL for the UI user once it is Approved: ${what}`, async () => {
            const result = await run(provider, sql, uiUser, 'Approved');
            expect(result.Success).toBe(true);
        });
    }

    it('refuses a role-less query reading an entity confined by RunView hooks both as a draft and when Approved, until granted a role list', async () => {
        const sql = 'SELECT c.ID FROM __mj.vwConversations c';
        expect((await run(provider, sql, uiUser, 'Pending')).Success).toBe(false);
        expect((await run(provider, sql, uiUser, 'Approved')).Success).toBe(false);
        expect((await run(provider, sql, developer, 'Pending')).Success).toBe(false);
        expect((await run(provider, sql, uiUser, 'Approved', [UI_ROLE])).Success).toBe(true);
    });

    it('treats every status but Approved as a draft', async () => {
        for (const status of ['Rejected', 'Expired'] as const) {
            const result = await run(provider, 'SELECT r.ID FROM __mj.vwAIAgentRuns r', uiUser, status);
            expect(result.Success, status).toBe(false);
        }
    });

    it("runs a UI user's draft that reads only entities they read unscoped", async () => {
        const result = await run(provider, 'SELECT u.ID FROM __mj.vwUsers u JOIN __mj.vwRoles ro ON 1 = 1', uiUser, 'Pending');
        expect(result.Success).toBe(true);
    });

    it('does not screen a holder of Queries: Approve, who could approve the draft anyway', async () => {
        const result = await run(provider, 'SELECT name FROM sys.sql_modules', developer, 'Pending');
        expect(result.Success).toBe(true);
    });

    it("screens a holder's session whose API key carries a row filter", async () => {
        const result = await run(provider, 'SELECT r.ID FROM __mj.vwAIAgentRuns r', developerViaFilteredKey, 'Pending');
        expect(result.Success).toBe(false);
        expect(provider.Executed).toEqual([]);
    });

    it("refuses a UI user's draft at the cache-serve probe, so a cached slot is not served", () => {
        provider.SeedQueries([makeQuery('SELECT r.ID FROM __mj.vwAIAgentRuns r', 'Pending')]);
        expect(provider.ProbeCacheServe({ QueryID: 'q-1' }, uiUser)).toMatchObject({ resolvable: true, authorized: false });
        provider.SeedQueries([makeQuery('SELECT r.ID FROM __mj.vwAIAgentRuns r', 'Approved')]);
        expect(provider.ProbeCacheServe({ QueryID: 'q-1' }, uiUser)).toMatchObject({ resolvable: true, authorized: true });
    });

    it('does not screen a draft with a role list, which authorizes on its own', async () => {
        const result = await run(provider, 'SELECT r.ID FROM __mj.vwAIAgentRuns r', uiUser, 'Pending', [UI_ROLE]);
        expect(result.Success).toBe(true);
    });

    it('logs why a draft was refused, for the operator', async () => {
        const logged: string[] = [];
        vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); });
        await run(provider, 'SELECT r.ID FROM __mj.vwAIAgentRuns r', uiUser, 'Pending');
        expect(logged.some(l => l.includes('the draft screen') && l.includes('MJ: AI Agent Runs'))).toBe(true);
    });
});

describe('the draft screen on PostgreSQL', () => {
    beforeEach(() => {
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({ Queries: [], QueryDependencies: [] } as unknown as typeof Metadata.Provider);
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({ Queries: [], QuerySQLs: [], Dependencies: [] } as unknown as QueryEngine);
    });
    afterEach(() => vi.restoreAllMocks());

    it("refuses a UI user's draft that reads through TABLE in a subquery (form 2), and runs it once Approved", async () => {
        const provider = setUp('postgresql');
        const sql = 'SELECT * FROM (TABLE __mj."vwAIAgentRuns") t';
        const draft = await run(provider, sql, uiUser, 'Pending');
        expect(draft.Success).toBe(false);
        expect(provider.Executed).toEqual([]);
        expect((await run(provider, sql, uiUser, 'Approved')).Success).toBe(true);
    });

    it('refuses the comma join after JOIN … ON (form 1) on PostgreSQL too', async () => {
        const provider = setUp('postgresql');
        const sql = 'SELECT r."ID" FROM __mj."vwUsers" u JOIN __mj."vwRoles" ro ON true, __mj."vwAIAgentRuns" r';
        expect((await run(provider, sql, uiUser, 'Pending')).Success).toBe(false);
    });
});

/**
 * A query's `CacheValidationSQL` runs as written when a client checks its cache, outside the checks
 * the query's own SQL goes through. Only an Approved query's is ever run; a draft's is ignored and
 * the draft gets fresh rows from its normal (screened) run.
 */
describe('cache validation SQL on drafts', () => {
    const VALIDATION_SQL = 'SELECT MAX(__mj_UpdatedAt) AS MaxUpdatedAt, COUNT(*) AS TotalRows FROM __mj.AIAgentRun';
    const QUERY_SQL = 'SELECT u.ID FROM __mj.vwUsers u';
    let provider: DraftScreenProvider;

    beforeEach(() => {
        provider = setUp();
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({ Queries: [], QueryDependencies: [] } as unknown as typeof Metadata.Provider);
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({ Queries: [], QuerySQLs: [], Dependencies: [] } as unknown as QueryEngine);
    });
    afterEach(() => vi.restoreAllMocks());

    const withSlot: RunQueryWithCacheCheckParams = { params: { QueryID: 'q-1' }, cacheStatus: { maxUpdatedAt: '2026-01-01T00:00:00.000Z', rowCount: 1 } };
    const firstFetch: RunQueryWithCacheCheckParams = { params: { QueryID: 'q-1' } };

    // With a slot, a query without validation SQL answers 'no_validation'; a first fetch is 'stale'.
    for (const [what, item, draftStatus] of [['with a cache status', withSlot, 'no_validation'], ['on a first fetch', firstFetch, 'stale']] as const) {
        it(`never runs a UI user's Pending query's validation SQL, ${what}`, async () => {
            provider.SeedQueries([makeQuery(QUERY_SQL, 'Pending', [], VALIDATION_SQL)]);
            const response = await provider.RunQueriesWithCacheCheck([item], uiUser);
            expect(response.success).toBe(true);
            expect(response.results[0].status).toBe(draftStatus);
            expect(provider.Executed).not.toContain(VALIDATION_SQL);
            expect(provider.Executed.some(sql => sql.includes('vwUsers'))).toBe(true);
        });

        it(`still runs an Approved query's validation SQL, ${what}`, async () => {
            provider.SeedQueries([makeQuery(QUERY_SQL, 'Approved', [], VALIDATION_SQL)]);
            const response = await provider.RunQueriesWithCacheCheck([item], uiUser);
            expect(response.success).toBe(true);
            expect(provider.Executed).toContain(VALIDATION_SQL);
        });
    }
});

describe('PostRunView-protected entities gate on RunQuery (Finding 401)', () => {
    const CONCEPTS_ID = 'E0000000-0000-0000-0000-0000000000D5';
    const ownerUser = new UserInfo(undefined, {
        ID: 'u-owner',
        Name: 'Owner',
        Email: 'o@example.com',
        Type: 'Owner',
        UserRoles: [{ UserID: 'u-owner', RoleID: DEV_ROLE, Role: `Role-${DEV_ROLE}` }],
    });
    let provider: DraftScreenProvider;

    beforeEach(() => {
        RegisterPostRunViewProtectedEntity('MJ: Graph Concepts');
        provider = setUp();
        const conceptsEntity = new EntityInfo({
            ID: CONCEPTS_ID,
            Name: 'MJ: Graph Concepts',
            SchemaName: '__mj',
            BaseTable: 'GraphConcept',
            BaseView: 'vwGraphConcepts',
            Fields: [
                { ID: 'f-c1', EntityID: CONCEPTS_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'f-c2', EntityID: CONCEPTS_ID, Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2 },
                { ID: 'f-c3', EntityID: CONCEPTS_ID, Name: 'Description', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
            ],
            Permissions: [
                { EntityID: CONCEPTS_ID, RoleID: UI_ROLE, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
                { EntityID: CONCEPTS_ID, RoleID: DEV_ROLE, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
            ],
        });
        provider.SeedEntities([...provider.Entities, conceptsEntity]);
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({ Queries: [], QueryDependencies: [] } as unknown as typeof Metadata.Provider);
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({ Queries: [], QuerySQLs: [], Dependencies: [] } as unknown as QueryEngine);
    });
    afterEach(() => vi.restoreAllMocks());

    it('refuses an Approved saved query reading vwGraphConcepts for both UI users and Developers holding Queries: Approve', async () => {
        const sql = 'SELECT c.Name, c.Description FROM __mj.vwGraphConcepts c';
        const uiResult = await run(provider, sql, uiUser, 'Approved');
        expect(uiResult.Success).toBe(false);
        expect(uiResult.ErrorMessage).toContain('does not exist or you do not have permission to run it');
        expect(provider.Executed).toEqual([]);

        const devResult = await run(provider, sql, developer, 'Approved');
        expect(devResult.Success).toBe(false);
        expect(devResult.ErrorMessage).toContain('does not exist or you do not have permission to run it');
        expect(provider.Executed).toEqual([]);
    });

    it('refuses a role-list saved query reading vwGraphConcepts for non-Owner callers and blocks cache-serve probe', async () => {
        const sql = 'SELECT c.Name FROM __mj.vwGraphConcepts c';
        const roleResult = await run(provider, sql, uiUser, 'Approved', [UI_ROLE]);
        expect(roleResult.Success).toBe(false);
        expect(provider.Executed).toEqual([]);

        provider.SeedQueries([makeQuery(sql, 'Approved', [UI_ROLE])]);
        expect(provider.ProbeCacheServe({ QueryID: 'q-1' }, uiUser)).toMatchObject({ resolvable: true, authorized: false });
    });

    it('still permits an Owner to execute an Approved saved query over vwGraphConcepts', async () => {
        const sql = 'SELECT c.Name FROM __mj.vwGraphConcepts c';
        const ownerResult = await run(provider, sql, ownerUser, 'Approved');
        expect(ownerResult.Success).toBe(true);
        expect(provider.Executed).toHaveLength(1);
    });

    it('Finding 437: refuses base table, bracketed schema-qualified view, alternate base view, templated name, and unparseable SQL reading protected views', async () => {
        const altConceptEntity = new EntityInfo({
            ID: CONCEPTS_ID,
            Name: 'MJ: Graph Concepts',
            SchemaName: '__mj',
            BaseTable: 'GraphConcept',
            BaseView: 'vwGraphConcepts',
            AlternateBaseViews: [{ ID: 'abv-1', EntityID: CONCEPTS_ID, ViewName: 'vwGraphConcepts_Search', Description: 'Alt' }],
            Fields: [
                { ID: 'f-c1', EntityID: CONCEPTS_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'f-c2', EntityID: CONCEPTS_ID, Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2 },
            ],
            Permissions: [
                { EntityID: CONCEPTS_ID, RoleID: UI_ROLE, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
            ],
        });
        provider.SeedEntities([...provider.Entities.filter((e) => e.ID !== CONCEPTS_ID), altConceptEntity]);

        for (const sql of [
            'SELECT Name FROM __mj.GraphConcept',
            'SELECT Name FROM [__mj].[vwGraphConcepts]',
            'SELECT Name FROM __mj.vwGraphConcepts_Search',
            'SELECT Name FROM __mj.vwGraphConcepts WHERE Name = {{ param | sqlString }}',
            'SELECT * FROM __mj.vwGraphConcepts UNPARSEABLE (((',
        ]) {
            const res = await run(provider, sql, uiUser, 'Approved');
            expect(res.Success).toBe(false);
        }
        expect(provider.Executed).toEqual([]);
    });

    it('Finding 429: refuses Approved saved queries reading vwAIAgentContextItems, vwAIAgentLearningCycleProposals, and vwAIAgentLearningCycleProposalSources for non-Owners', async () => {
        const extraSpecs = [
            { id: 'E0000000-0000-0000-0000-0000000000D6', name: 'MJ: AI Agent Context Items', table: 'AIAgentContextItem', view: 'vwAIAgentContextItems' },
            { id: 'E0000000-0000-0000-0000-0000000000D7', name: 'MJ: AI Agent Learning Cycle Proposals', table: 'AIAgentLearningCycleProposal', view: 'vwAIAgentLearningCycleProposals' },
            { id: 'E0000000-0000-0000-0000-0000000000D8', name: 'MJ: AI Agent Learning Cycle Proposal Sources', table: 'AIAgentLearningCycleProposalSource', view: 'vwAIAgentLearningCycleProposalSources' },
            { id: 'E0000000-0000-0000-0000-0000000000DA', name: 'MJ: Graph Contradiction Sweep Verdicts', table: 'GraphContradictionSweepVerdict', view: 'vwGraphContradictionSweepVerdicts' },
        ];
        const extraEntities: EntityInfo[] = [];
        for (const spec of extraSpecs) {
            RegisterPostRunViewProtectedEntity(spec.name);
            extraEntities.push(new EntityInfo({
                ID: spec.id,
                Name: spec.name,
                SchemaName: '__mj',
                BaseTable: spec.table,
                BaseView: spec.view,
                Fields: [{ ID: `${spec.id}-f1`, EntityID: spec.id, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }],
                Permissions: [{ EntityID: spec.id, RoleID: UI_ROLE, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
            }));
        }
        provider.SeedEntities([...provider.Entities, ...extraEntities]);

        for (const spec of extraSpecs) {
            const res = await run(provider, `SELECT ID FROM __mj.${spec.view}`, uiUser, 'Approved');
            expect(res.Success).toBe(false);
        }
        expect(provider.Executed).toEqual([]);
    });

    it('Finding 428: permits non-Owner audit query over vwRecordChanges for non-graph rows while filtering out concept change rows via registered filter', async () => {
        const RC_ID = 'E0000000-0000-0000-0000-0000000000D9';
        RegisterPostRunViewProtectedEntity('MJ: Record Changes');
        const rcEntity = new EntityInfo({
            ID: RC_ID,
            Name: 'MJ: Record Changes',
            SchemaName: '__mj',
            BaseTable: 'RecordChange',
            BaseView: 'vwRecordChanges',
            Fields: [
                { ID: 'f-rc1', EntityID: RC_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'f-rc2', EntityID: RC_ID, Name: 'EntityID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2 },
                { ID: 'f-rc3', EntityID: RC_ID, Name: 'RecordID', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
            ],
            Permissions: [UI_ROLE, DEV_ROLE].map((RoleID) => ({
                EntityID: RC_ID,
                RoleID,
                CanRead: true,
                CanCreate: false,
                CanUpdate: false,
                CanDelete: false,
            })),
        });
        provider.SeedEntities([...provider.Entities, rcEntity]);

        const { RegisterRecordChangeQueryRowFilter } = await import('@memberjunction/core');
        RegisterRecordChangeQueryRowFilter(async (rows) => ({
            Allowed: true,
            Rows: rows.filter((r) => String(r['EntityID']) !== CONCEPTS_ID),
        }));
        try {
            vi.spyOn(provider, 'ExecuteSQL').mockResolvedValue([
                { ID: 'rc-1', EntityID: 'E0000000-0000-0000-0000-000000000001', RecordID: 'rec-customer-1' },
                { ID: 'rc-2', EntityID: CONCEPTS_ID, RecordID: 'rec-hidden-concept' },
            ] as never);

            const res = await run(provider, 'SELECT ID, EntityID, RecordID FROM __mj.vwRecordChanges', uiUser, 'Approved');
            expect(res.Success).toBe(true);
            expect(res.Results).toHaveLength(1);
            expect((res.Results as Array<Record<string, unknown>>)[0]['ID']).toBe('rc-1');

            // Refusal when filter rejects an unevaluable graph-referencing query
            RegisterRecordChangeQueryRowFilter(async () => ({ Allowed: false, Rows: [], RefusalReason: 'missing EntityID/RecordID' }));
            const refused = await run(provider, 'SELECT FullRecordJSON FROM __mj.vwRecordChanges', uiUser, 'Approved');
            expect(refused.Success).toBe(false);
        } finally {
            RegisterRecordChangeQueryRowFilter(null);
        }
    });

    it('Finding 443: paged saved query over vwRecordChanges with denied rows reports filtered page length instead of rawTotal - pageDenied (and filters full result on in-memory pagination)', async () => {
        const RC_ID = 'E0000000-0000-0000-0000-0000000000DA';
        RegisterPostRunViewProtectedEntity('MJ: Record Changes');
        const rcEntity = new EntityInfo({
            ID: RC_ID,
            Name: 'MJ: Record Changes',
            SchemaName: '__mj',
            BaseTable: 'RecordChange',
            BaseView: 'vwRecordChanges',
            Fields: [
                { ID: 'f-rc443-1', EntityID: RC_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'f-rc443-2', EntityID: RC_ID, Name: 'EntityID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2 },
                { ID: 'f-rc443-3', EntityID: RC_ID, Name: 'RecordID', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
            ],
            Permissions: [UI_ROLE, DEV_ROLE].map((RoleID) => ({
                EntityID: RC_ID,
                RoleID,
                CanRead: true,
                CanCreate: false,
                CanUpdate: false,
                CanDelete: false,
            })),
        });
        provider.SeedEntities([...provider.Entities, rcEntity]);

        const { RegisterRecordChangeQueryRowFilter } = await import('@memberjunction/core');
        RegisterRecordChangeQueryRowFilter(async (rows) => ({
            Allowed: true,
            Rows: rows.filter((r) => String(r['EntityID']) !== CONCEPTS_ID),
        }));
        try {
            const sql = 'SELECT ID, EntityID, RecordID FROM __mj.vwRecordChanges ORDER BY ID';
            provider.SeedQueries([makeQuery(sql, 'Approved')]);

            // 1. SQL-paged path (StartRow: 0, MaxRows: 2): raw CountSQL reports 10 rows total; page returns 1 visible + 1 denied.
            // TotalRowCount MUST be 1 (filtered page length), NOT 9 (10 - 1) which would leak denied rows on later pages!
            const execSpy = vi.spyOn(provider, 'ExecuteSQL').mockImplementation(async (executedSql: string) => {
                if (/COUNT\(\*\)\s+AS\s+\[?TotalRowCount\]?/i.test(executedSql)) {
                    return [{ TotalRowCount: 10 }] as never;
                }
                return [
                    { ID: 'rc-1', EntityID: 'E0000000-0000-0000-0000-000000000001', RecordID: 'rec-customer-1' },
                    { ID: 'rc-2', EntityID: CONCEPTS_ID, RecordID: 'rec-hidden-concept-1' },
                ] as never;
            });

            const pagedRes = await provider.Run({ QueryID: 'q-1', StartRow: 0, MaxRows: 2 }, uiUser);
            expect(pagedRes.Success).toBe(true);
            expect(pagedRes.RowCount).toBe(1);
            expect(pagedRes.TotalRowCount).toBe(1);

            // 2. In-memory pagination path (StartRow: 1, no MaxRows): full query has 2 visible + 2 denied rows.
            // Filtering runs on the full result before slicing, so TotalRowCount is the exact visible count (2), not 4 or 3!
            execSpy.mockResolvedValue([
                { ID: 'rc-1', EntityID: 'E0000000-0000-0000-0000-000000000001', RecordID: 'rec-customer-1' },
                { ID: 'rc-2', EntityID: CONCEPTS_ID, RecordID: 'rec-hidden-concept-1' },
                { ID: 'rc-3', EntityID: 'E0000000-0000-0000-0000-000000000001', RecordID: 'rec-customer-2' },
                { ID: 'rc-4', EntityID: CONCEPTS_ID, RecordID: 'rec-hidden-concept-2' },
            ] as never);

            const inMemRes = await provider.Run({ QueryID: 'q-1', StartRow: 1 }, uiUser);
            expect(inMemRes.Success).toBe(true);
            expect(inMemRes.RowCount).toBe(1);
            expect(inMemRes.TotalRowCount).toBe(2);
            expect((inMemRes.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual(['rc-3']);
        } finally {
            RegisterRecordChangeQueryRowFilter(null);
        }
    });

    it('Finding 470: refuses Approved and role-list saved queries referencing unrecognized views for non-Owner callers while CTEs and known entity views/tables pass', async () => {
        // Add a usable alternate base view on MJ: Users to verify alternate views pass too
        const usersWithAlt = new EntityInfo({
            ID: USERS_ID,
            Name: 'MJ: Users',
            SchemaName: '__mj',
            BaseTable: 'User',
            BaseView: 'vwUsers',
            AlternateBaseViews: [{ ID: 'abv-u1', EntityID: USERS_ID, ViewName: 'vwUsers_Summary', Status: 'Active', Description: 'Alt' }],
            Fields: [{ ID: `${USERS_ID}-f`, EntityID: USERS_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
            Permissions: [UI_ROLE, DEV_ROLE].map(r => ({ EntityID: USERS_ID, RoleID: r, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false })),
        });
        provider.SeedEntities([...provider.Entities.filter((e) => e.ID !== USERS_ID), usersWithAlt]);

        // Unrecognized wrapper view MUST be refused for UI user, Developer, and role-list queries (even Approved!)
        const wrapperSql = 'SELECT * FROM __mj.vwCustomRecordChangeWrapper';
        const uiRefused = await run(provider, wrapperSql, uiUser, 'Approved');
        expect(uiRefused.Success).toBe(false);
        expect(uiRefused.ErrorMessage).toBe(UNAVAILABLE);

        const devRefused = await run(provider, wrapperSql, developer, 'Approved');
        expect(devRefused.Success).toBe(false);

        const roleListRefused = await run(provider, wrapperSql, uiUser, 'Approved', [UI_ROLE]);
        expect(roleListRefused.Success).toBe(false);

        provider.SeedQueries([makeQuery(wrapperSql, 'Approved', [UI_ROLE])]);
        expect(provider.ProbeCacheServe({ QueryID: 'q-1' }, uiUser)).toMatchObject({ resolvable: true, authorized: false });
        expect(provider.Executed).toEqual([]);

        // Owner remains allowed to run unrecognized views
        const ownerAllowed = await run(provider, wrapperSql, ownerUser, 'Approved');
        expect(ownerAllowed.Success).toBe(true);

        // CTEs + known entity BaseView, BaseTable, and AlternateBaseView PASS for non-Owner callers
        const cteRes = await run(provider, 'WITH active_users AS (SELECT ID FROM __mj.vwUsers) SELECT ID FROM active_users', uiUser, 'Approved');
        expect(cteRes.Success).toBe(true);

        const knownJoinRes = await run(provider, 'SELECT u.ID FROM __mj.vwUsers u JOIN __mj.vwRoles r ON 1 = 1', uiUser, 'Approved');
        expect(knownJoinRes.Success).toBe(true);

        const baseTableRes = await run(provider, 'SELECT ID FROM __mj.User', uiUser, 'Approved');
        expect(baseTableRes.Success).toBe(true);

        const altViewRes = await run(provider, 'SELECT ID FROM __mj.vwUsers_Summary', uiUser, 'Approved');
        expect(altViewRes.Success).toBe(true);
    });

    it('Finding 471: paged saved query over vwRecordChanges where 0 rows are dropped on page 1 NEVER returns raw SQL TotalRowCount', async () => {
        const RC_ID = 'E0000000-0000-0000-0000-0000000000DB';
        RegisterPostRunViewProtectedEntity('MJ: Record Changes');
        const rcEntity = new EntityInfo({
            ID: RC_ID,
            Name: 'MJ: Record Changes',
            SchemaName: '__mj',
            BaseTable: 'RecordChange',
            BaseView: 'vwRecordChanges',
            Fields: [
                { ID: 'f-rc471-1', EntityID: RC_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'f-rc471-2', EntityID: RC_ID, Name: 'EntityID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2 },
                { ID: 'f-rc471-3', EntityID: RC_ID, Name: 'RecordID', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
            ],
            Permissions: [UI_ROLE, DEV_ROLE].map((RoleID) => ({
                EntityID: RC_ID,
                RoleID,
                CanRead: true,
                CanCreate: false,
                CanUpdate: false,
                CanDelete: false,
            })),
        });
        provider.SeedEntities([...provider.Entities, rcEntity]);

        const { RegisterRecordChangeQueryRowFilter } = await import('@memberjunction/core');
        RegisterRecordChangeQueryRowFilter(async (rows) => ({
            Allowed: true,
            Rows: rows.filter((r) => String(r['EntityID']) !== CONCEPTS_ID),
        }));
        try {
            const sql = 'SELECT ID, EntityID, RecordID FROM __mj.vwRecordChanges ORDER BY ID';
            provider.SeedQueries([makeQuery(sql, 'Approved')]);

            // 10 total rows in DB: page 1 (rows 1-2) has 2 visible non-graph rows (0 dropped on page 1!),
            // row 3 is also visible, and rows 4-10 are hidden graph concept rows.
            const allTenRows = [
                { ID: 'rc-1', EntityID: USERS_ID, RecordID: 'rec-u-1' },
                { ID: 'rc-2', EntityID: USERS_ID, RecordID: 'rec-u-2' },
                { ID: 'rc-3', EntityID: USERS_ID, RecordID: 'rec-u-3' },
                { ID: 'rc-4', EntityID: CONCEPTS_ID, RecordID: 'rec-hidden-1' },
                { ID: 'rc-5', EntityID: CONCEPTS_ID, RecordID: 'rec-hidden-2' },
                { ID: 'rc-6', EntityID: CONCEPTS_ID, RecordID: 'rec-hidden-3' },
                { ID: 'rc-7', EntityID: CONCEPTS_ID, RecordID: 'rec-hidden-4' },
                { ID: 'rc-8', EntityID: CONCEPTS_ID, RecordID: 'rec-hidden-5' },
                { ID: 'rc-9', EntityID: CONCEPTS_ID, RecordID: 'rec-hidden-6' },
                { ID: 'rc-10', EntityID: CONCEPTS_ID, RecordID: 'rec-hidden-7' },
            ];
            const executedSqls: string[] = [];
            vi.spyOn(provider, 'ExecuteSQL').mockImplementation(async (executedSql: string) => {
                executedSqls.push(executedSql);
                if (/COUNT\(\*\)\s+AS\s+\[?TotalRowCount\]?/i.test(executedSql)) {
                    return [{ TotalRowCount: 10 }] as never;
                }
                return allTenRows as never;
            });

            const page1 = await provider.Run({ QueryID: 'q-1', StartRow: 0, MaxRows: 2 }, uiUser);
            expect(page1.Success).toBe(true);
            expect(page1.RowCount).toBe(2);
            expect(page1.PageNumber).toBe(1);
            expect(page1.PageSize).toBe(2);
            // TotalRowCount MUST reflect the exact filtered total (3), NEVER raw SQL total (10)!
            expect(page1.TotalRowCount).not.toBe(10);
            expect(page1.TotalRowCount).toBe(3);
            expect(executedSqls.some((s) => /COUNT\(\*\)\s+AS\s+\[?TotalRowCount\]?/i.test(s))).toBe(false);
        } finally {
            RegisterRecordChangeQueryRowFilter(null);
        }
    });

    it('Finding 506 (D38): bounds non-exempt vwRecordChanges full-memory loads by fetching limit+1 rows and refuses (never truncates) when exceeded', async () => {
        const RC_ID = 'E0000000-0000-0000-0000-0000000000DC';
        RegisterPostRunViewProtectedEntity('MJ: Record Changes');
        const rcEntity = new EntityInfo({
            ID: RC_ID,
            Name: 'MJ: Record Changes',
            SchemaName: '__mj',
            BaseTable: 'RecordChange',
            BaseView: 'vwRecordChanges',
            Fields: [
                { ID: 'f-rc506-1', EntityID: RC_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'f-rc506-2', EntityID: RC_ID, Name: 'EntityID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2 },
                { ID: 'f-rc506-3', EntityID: RC_ID, Name: 'RecordID', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
            ],
            Permissions: [UI_ROLE, DEV_ROLE].map((RoleID) => ({
                EntityID: RC_ID,
                RoleID,
                CanRead: true,
                CanCreate: false,
                CanUpdate: false,
                CanDelete: false,
            })),
        });
        provider.SeedEntities([...provider.Entities, rcEntity]);

        const { RegisterRecordChangeQueryRowFilter } = await import('@memberjunction/core');
        RegisterRecordChangeQueryRowFilter(async (rows) => ({
            Allowed: true,
            Rows: [...rows],
        }));

        const prevLimit = process.env[GenericDatabaseProvider.RECORD_CHANGES_QUERY_MAX_ROWS_ENV];
        process.env[GenericDatabaseProvider.RECORD_CHANGES_QUERY_MAX_ROWS_ENV] = '3';
        try {
            const sql = 'SELECT ID, EntityID, RecordID FROM __mj.vwRecordChanges ORDER BY ID';
            provider.SeedQueries([makeQuery(sql, 'Approved')]);

            const fourRows = [
                { ID: '00000000-0000-4000-8000-000000000501', EntityID: USERS_ID, RecordID: 'rec-u-1' },
                { ID: '00000000-0000-4000-8000-000000000502', EntityID: USERS_ID, RecordID: 'rec-u-2' },
                { ID: '00000000-0000-4000-8000-000000000503', EntityID: USERS_ID, RecordID: 'rec-u-3' },
                { ID: '00000000-0000-4000-8000-000000000504', EntityID: USERS_ID, RecordID: 'rec-u-4' },
            ];
            const executedSqls: string[] = [];
            const execSpy = vi.spyOn(provider, 'ExecuteSQL').mockImplementation(async (executedSql: string) => {
                executedSqls.push(executedSql);
                return fourRows as never;
            });

            // 1. Non-exempt user returning limit + 1 (4 > 3) rows -> REFUSED (never truncated!), SQL wrapped with TOP 4!
            const refused = await provider.Run({ QueryID: 'q-1', StartRow: 0, MaxRows: 2 }, uiUser);
            expect(refused.Success).toBe(false);
            expect(refused.Results).toEqual([]);
            expect(refused.ErrorMessage).toMatch(/maximum of 3 rows/i);
            expect(executedSqls.some((s) => /\bTOP\s+4\b/i.test(s))).toBe(true);

            // 2. Non-exempt user returning exactly limit (3 <= 3) rows -> ALLOWED!
            execSpy.mockResolvedValue(fourRows.slice(0, 3) as never);
            const atLimit = await provider.Run({ QueryID: 'q-1', StartRow: 0, MaxRows: 2 }, uiUser);
            expect(atLimit.Success).toBe(true);
            expect(atLimit.RowCount).toBe(2);
            expect(atLimit.TotalRowCount).toBe(3);

            // 3. Owner is exempt from the filtered Record Changes ceiling and executes normally
            execSpy.mockResolvedValue(fourRows as never);
            const ownerAllowed = await provider.Run({ QueryID: 'q-1' }, ownerUser);
            expect(ownerAllowed.Success).toBe(true);
            expect(ownerAllowed.RowCount).toBe(4);
        } finally {
            RegisterRecordChangeQueryRowFilter(null);
            if (prevLimit === undefined) {
                delete process.env[GenericDatabaseProvider.RECORD_CHANGES_QUERY_MAX_ROWS_ENV];
            } else {
                process.env[GenericDatabaseProvider.RECORD_CHANGES_QUERY_MAX_ROWS_ENV] = prevLimit;
            }
        }
    });
});

describe('Approved saved queries over declared non-entity relations (#7624)', () => {
    const PROMPT_RUNS_ID = 'E0000000-0000-0000-0000-0000000000E1';
    const RUN_STEPS_ID = 'E0000000-0000-0000-0000-0000000000E2';
    const BUSINESS_TODAY = 'SELECT u.ID, t.Today FROM __mj.vwUsers u CROSS JOIN [__mj_BizAppsCommon].[fnBusinessToday]() t';
    let provider: DraftScreenProvider;

    beforeEach(() => {
        // Every MJAPI registers Record Changes at startup, which turns the relation gate on.
        RegisterPostRunViewProtectedEntity('MJ: Record Changes');
        provider = setUp();
        provider.SeedEntities([
            ...provider.Entities,
            entity(PROMPT_RUNS_ID, 'MJ: AI Prompt Runs', 'AIPromptRun', 'vwAIPromptRuns'),
            entity(RUN_STEPS_ID, 'MJ: AI Agent Run Steps', 'AIAgentRunStep', 'vwAIAgentRunSteps'),
        ]);
        GenericDatabaseProvider.RegisterMJDeclaredQueryRelations('__mj');
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({ Queries: [], QueryDependencies: [] } as unknown as typeof Metadata.Provider);
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({ Queries: [], QuerySQLs: [], Dependencies: [] } as unknown as QueryEngine);
    });
    afterEach(() => {
        ClearDeclaredQueryRelations();
        GenericDatabaseProvider.ClearDeclaredQueryRelationReferences();
        vi.restoreAllMocks();
    });

    it('runs an Approved query over MJ\'s declared reporting view for a UI user, on both platforms\' spellings', async () => {
        for (const sql of [
            'SELECT HourBucket, COUNT(*) AS Runs FROM [__mj].[vwAIUsageFacts] GROUP BY HourBucket',
            'SELECT "HourBucket", COUNT(*) AS "Runs" FROM __mj."vwAIUsageFacts" GROUP BY "HourBucket"',
        ]) {
            const result = await run(provider, sql, uiUser, 'Approved');
            expect(result.ErrorMessage || null).toBeNull();
            expect(result.Success).toBe(true);
        }
    });

    it('runs MJ\'s System queries over Flyway history and the SQL Server column catalog for a UI user', async () => {
        const history = await run(provider, 'SELECT * FROM [__mj].flyway_schema_history ORDER BY installed_on DESC', uiUser, 'Approved');
        expect(history.Success).toBe(true);
        const fingerprint = await run(provider, 'SELECT (SELECT COUNT(*) FROM sys.columns) AS ColumnCount, (SELECT COUNT(*) FROM [__mj].flyway_schema_history) AS MigrationCount', uiUser, 'Approved');
        expect(fingerprint.Success).toBe(true);
    });

    it('runs an Approved query joining an entity view to a declared, schema-qualified table function', async () => {
        RegisterDeclaredQueryRelation({ SchemaName: '__mj_BizAppsCommon', ObjectName: 'fnBusinessToday', ReadsEntities: [] });
        const result = await run(provider, BUSINESS_TODAY, uiUser, 'Approved');
        expect(result.ErrorMessage || null).toBeNull();
        expect(result.Success).toBe(true);
    });

    it('still refuses an Approved query over an undeclared table function or view (Finding 470)', async () => {
        expect((await run(provider, BUSINESS_TODAY, uiUser, 'Approved')).ErrorMessage).toBe(UNAVAILABLE);
        expect((await run(provider, 'SELECT * FROM __mj.vwCustomRecordChangeWrapper', uiUser, 'Approved')).ErrorMessage).toBe(UNAVAILABLE);
        expect(provider.Executed).toEqual([]);
    });

    it('refuses a declared relation that says it reads a PostRunView-protected entity', async () => {
        RegisterDeclaredQueryRelation({ SchemaName: '__mj', ObjectName: 'vwConversationDigest', ReadsEntities: ['MJ: Conversations'] });
        const result = await run(provider, 'SELECT * FROM __mj.vwConversationDigest', uiUser, 'Approved');
        expect(result.ErrorMessage).toBe(UNAVAILABLE);
        expect(provider.Executed).toEqual([]);
    });

    it('refuses a declared relation that names an entity the server does not have', async () => {
        RegisterDeclaredQueryRelation({ SchemaName: '__mj', ObjectName: 'vwOrphanFacts', ReadsEntities: ['MJ: No Such Entity'] });
        expect((await run(provider, 'SELECT * FROM __mj.vwOrphanFacts', uiUser, 'Approved')).ErrorMessage).toBe(UNAVAILABLE);
    });

    it('does not match a declared relation referenced without its schema', async () => {
        expect((await run(provider, 'SELECT HourBucket FROM vwAIUsageFacts', uiUser, 'Approved')).ErrorMessage).toBe(UNAVAILABLE);
    });

    it('keeps refusing a draft over a declared relation for a user who cannot approve', async () => {
        expect((await run(provider, 'SELECT HourBucket FROM [__mj].[vwAIUsageFacts]', uiUser, 'Pending')).ErrorMessage).toBe(UNAVAILABLE);
    });
    it('refuses a declared relation to a user without Read on an entity it reads, as a direct base-view read is refused (#7624 review)', async () => {
        // MJ: AI Prompt Runs grants Read to the Developer role only.
        const developerOnly = new EntityInfo({
            ID: PROMPT_RUNS_ID, Name: 'MJ: AI Prompt Runs', SchemaName: '__mj', BaseTable: 'AIPromptRun', BaseView: 'vwAIPromptRuns',
            Permissions: [{ EntityID: PROMPT_RUNS_ID, RoleID: DEV_ROLE, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
            Fields: [{ ID: `${PROMPT_RUNS_ID}-f`, EntityID: PROMPT_RUNS_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        });
        provider.SeedEntities([...provider.Entities.filter((e) => e.Name !== 'MJ: AI Prompt Runs'), developerOnly]);
        const facts = 'SELECT UserID, SUM(OwnCost) AS Cost FROM [__mj].[vwAIUsageFacts] GROUP BY UserID';

        expect((await run(provider, 'SELECT COUNT(*) AS Runs FROM [__mj].[vwAIPromptRuns]', uiUser, 'Approved')).ErrorMessage).toBe(UNAVAILABLE);
        expect((await run(provider, facts, uiUser, 'Approved')).ErrorMessage).toBe(UNAVAILABLE);

        // The same with the three tables under row-level security and the catalog proof present.
        vi.spyOn(provider, 'GetProtectedRLSBaseTables').mockReturnValue(
            new Set(['aipromptrun', '__mj.aipromptrun', 'aiagentrunstep', '__mj.aiagentrunstep', 'aiagentrun', '__mj.aiagentrun']));
        provider.CatalogReferences.set('__mj.vwaiusagefacts', [
            { SchemaName: '__mj', ObjectName: 'vwAIPromptRuns' },
            { SchemaName: '__mj', ObjectName: 'vwAIAgentRunSteps' },
            { SchemaName: '__mj', ObjectName: 'vwAIAgentRuns' },
        ]);
        await provider.RefreshDeclaredQueryRelationReferences();
        expect((await run(provider, facts, uiUser, 'Approved')).ErrorMessage).toBe(UNAVAILABLE);
        expect(provider.Executed).toEqual([]);

        const developerRun = await run(provider, facts, developer, 'Approved');
        expect(developerRun.ErrorMessage || null).toBeNull();
        expect(developerRun.Success).toBe(true);
    });

    it('refuses a declared relation reading an entity whose base table row-level security protects', () => {
        const sql = 'SELECT COUNT(*) AS Runs FROM [__mj].[vwAIUsageFacts]';
        const dialect = ClientClauseScreen.DialectFor(provider);
        const promptRuns = provider.Entities.find((e) => e.Name === 'MJ: AI Prompt Runs');
        const table = `${promptRuns?.SchemaName}.${promptRuns?.BaseTable}`.toLowerCase();

        expect(() => ClientClauseScreen.ResolveStatementEntities(sql, provider.Entities, dialect, 'saved query', new Set([table]), { AllowDeclaredRelations: true }))
            .toThrow(/declared relation '__mj\.vwAIUsageFacts' reads 'MJ: AI Prompt Runs', whose rows are protected by row-level security/);
    });

    it('runs MJ\'s AI usage queries for a UI user under row-level security once the catalog shows the view reads base views', async () => {
        const protectedTables = new Set(['aipromptrun', '__mj.aipromptrun', 'aiagentrunstep', '__mj.aiagentrunstep', 'aiagentrun', '__mj.aiagentrun']);
        vi.spyOn(provider, 'GetProtectedRLSBaseTables').mockReturnValue(protectedTables);
        const sql = 'SELECT DayBucket, SUM(OwnCost) AS Cost FROM [__mj].[vwAIUsageFacts] GROUP BY DayBucket';

        expect((await run(provider, sql, uiUser, 'Approved')).ErrorMessage).toBe(UNAVAILABLE);

        provider.CatalogReferences.set('__mj.vwaiusagefacts', [
            { SchemaName: '__mj', ObjectName: 'vwAIPromptRuns' },
            { SchemaName: '__mj', ObjectName: 'vwAIAgentRunSteps' },
            { SchemaName: '__mj', ObjectName: 'vwAIAgentRuns' },
        ]);
        await provider.RefreshDeclaredQueryRelationReferences();
        const result = await run(provider, sql, uiUser, 'Approved');
        expect(result.ErrorMessage || null).toBeNull();
        expect(result.Success).toBe(true);
        expect(provider.CatalogRequests).toEqual([['__mj.vwAIUsageFacts']]);
    });

    it('forgets an earlier catalog reading when a later refresh fails, so the gate fails closed (#7624 review)', async () => {
        vi.spyOn(provider, 'GetProtectedRLSBaseTables').mockReturnValue(new Set(['aipromptrun', '__mj.aipromptrun']));
        provider.CatalogReferences.set('__mj.vwaiusagefacts', [{ SchemaName: '__mj', ObjectName: 'vwAIPromptRuns' }]);
        await provider.RefreshDeclaredQueryRelationReferences();
        expect(GenericDatabaseProvider.GetDeclaredQueryRelationReferences('__mj', 'vwAIUsageFacts')).toHaveLength(1);

        provider.CatalogFailure = new Error('connection reset');
        await provider.RefreshDeclaredQueryRelationReferences();
        expect(GenericDatabaseProvider.GetDeclaredQueryRelationReferences('__mj', 'vwAIUsageFacts')).toBeUndefined();
    });

    describe('a declared relation over row-level-security-protected entities, checked against the database catalog', () => {
        const sql = 'SELECT COUNT(*) AS Runs FROM [__mj].[vwAIUsageFacts]';
        const protectedTables = new Set(['aipromptrun', '__mj.aipromptrun', 'aiagentrunstep', '__mj.aiagentrunstep', 'aiagentrun', '__mj.aiagentrun']);
        const resolve = (references: ReadonlyArray<{ SchemaName: string; ObjectName: string }> | undefined): string[] => {
            const read = ClientClauseScreen.ResolveStatementEntities(sql, provider.Entities, ClientClauseScreen.DialectFor(provider), 'saved query', protectedTables, {
                AllowDeclaredRelations: true,
                DeclaredRelationReferences: (schemaName, objectName) =>
                    schemaName.toLowerCase() === '__mj' && objectName.toLowerCase() === 'vwaiusagefacts' ? references : undefined,
            });
            return read.map((e) => e.Name).sort();
        };
        const throughBaseViews = [
            { SchemaName: '__mj', ObjectName: 'vwAIPromptRuns' },
            { SchemaName: '__mj', ObjectName: 'vwAIAgentRunSteps' },
            { SchemaName: '__mj', ObjectName: 'vwAIAgentRuns' },
        ];

        it('admits it when the catalog shows it reads only the entities\' base views, which apply their row-level security', () => {
            expect(resolve(throughBaseViews)).toEqual(['MJ: AI Agent Run Steps', 'MJ: AI Agent Runs', 'MJ: AI Prompt Runs']);
        });

        it('refuses it when the catalog shows it reads a protected base table directly', () => {
            expect(() => resolve([...throughBaseViews.slice(1), { SchemaName: '__mj', ObjectName: 'AIPromptRun' }]))
                .toThrow(/declared relation '__mj\.vwAIUsageFacts' reads the base table '__mj\.AIPromptRun' directly, which skips the row-level security/);
        });

        it('refuses it when the catalog lists nothing for it, such as when the server login lacks VIEW DEFINITION', () => {
            expect(() => resolve(undefined)).toThrow(/whose rows are protected by row-level security; the server could not read what the relation reads from the database catalog/);
        });

        it('refuses it when the catalog shows it reads a view that is not an entity\'s base view', () => {
            expect(() => resolve([...throughBaseViews, { SchemaName: '__mj', ObjectName: 'vwSomeWrapper' }]))
                .toThrow(/declared relation '__mj\.vwAIUsageFacts' reads '__mj\.vwSomeWrapper', which is not an entity's base view/);
        });

        it('names the database-level VIEW DEFINITION grant the catalog read needs (#7624 review)', () => {
            expect(() => resolve(undefined)).toThrow(/the server login needs VIEW DEFINITION on the database/);
        });

        it('refuses it when the catalog lists no reads at all, so no base view is shown to be read (#7624 review)', () => {
            expect(() => resolve([])).toThrow(/declared relation '__mj\.vwAIUsageFacts' reads 'MJ: AI Prompt Runs', but the database catalog does not show it reading that entity's base view/);
        });

        it('refuses it when the catalog shows a declared protected entity is not reached through its base view (#7624 review)', () => {
            expect(() => resolve(throughBaseViews.slice(1))).toThrow(/reads 'MJ: AI Prompt Runs', but the database catalog does not show it reading that entity's base view/);
        });

        it('admits a reference to a system catalog object, which holds no entity data (#7624 review)', () => {
            expect(resolve([...throughBaseViews, { SchemaName: 'sys', ObjectName: 'time_zone_info' }]))
                .toEqual(['MJ: AI Agent Run Steps', 'MJ: AI Agent Runs', 'MJ: AI Prompt Runs']);
        });

        it('refuses it when the catalog shows it reads an entity its declaration does not list', () => {
            expect(() => resolve([...throughBaseViews, { SchemaName: '__mj', ObjectName: 'vwUsers' }]))
                .toThrow(/declared relation '__mj\.vwAIUsageFacts' reads 'MJ: Users', which its declaration does not list/);
        });
    });

    describe('a declared relation that names no protected entity, checked against the catalog when it was read (#7624 review)', () => {
        const protectedTables = new Set(['aipromptrun', '__mj.aipromptrun']);
        const resolve = (references: ReadonlyArray<{ SchemaName: string; ObjectName: string }> | undefined): string[] => {
            RegisterDeclaredQueryRelation({ SchemaName: '__mj_BizAppsCommon', ObjectName: 'fnBusinessToday', ReadsEntities: ['MJ: Users'] });
            const read = ClientClauseScreen.ResolveStatementEntities(BUSINESS_TODAY, provider.Entities, ClientClauseScreen.DialectFor(provider), 'saved query', protectedTables, {
                AllowDeclaredRelations: true,
                DeclaredRelationReferences: (schemaName, objectName) => objectName.toLowerCase() === 'fnbusinesstoday' ? references : undefined,
            });
            return read.map((e) => e.Name).sort();
        };

        it('refuses it when a later edit makes it read a protected base table its declaration does not list', () => {
            expect(() => resolve([{ SchemaName: '__mj', ObjectName: 'User' }, { SchemaName: '__mj', ObjectName: 'AIPromptRun' }]))
                .toThrow(/declared relation '__mj_BizAppsCommon\.fnBusinessToday' reads the base table '__mj\.AIPromptRun' directly, which skips the row-level security/);
        });

        it('refuses it when a later edit makes it read an entity view its declaration does not list', () => {
            expect(() => resolve([{ SchemaName: '__mj', ObjectName: 'vwAIPromptRuns' }]))
                .toThrow(/reads 'MJ: AI Prompt Runs', which its declaration does not list/);
        });

        it('admits it when the catalog shows only declared entities and system objects', () => {
            expect(resolve([{ SchemaName: '__mj', ObjectName: 'User' }, { SchemaName: 'sys', ObjectName: 'time_zone_info' }])).toEqual(['MJ: Users']);
        });

        it('admits it when the catalog shows a non-entity object, such as a holidays table the function reads', () => {
            // SQL Server's catalog cannot tell a function from a view and lists direct reads only, so a
            // declaration that names no protected entity tolerates objects that are not entities.
            expect(resolve([{ SchemaName: '__mj', ObjectName: 'User' }, { SchemaName: '__mj_BizAppsCommon', ObjectName: 'BusinessHoliday' }])).toEqual(['MJ: Users']);
        });

        it('admits it when the catalog was not read, as before: nothing it declares is protected', () => {
            expect(resolve(undefined)).toEqual(['MJ: Users']);
        });
    });

    it('still admits a declared relation that reads no entity while row-level security protects other tables', () => {
        RegisterDeclaredQueryRelation({ SchemaName: '__mj_BizAppsCommon', ObjectName: 'fnBusinessToday', ReadsEntities: [] });
        const dialect = ClientClauseScreen.DialectFor(provider);
        const read = ClientClauseScreen.ResolveStatementEntities(BUSINESS_TODAY, provider.Entities, dialect, 'saved query', new Set(['aipromptrun', '__mj.aipromptrun']), { AllowDeclaredRelations: true });
        expect(read.map(e => e.Name)).toEqual(['MJ: Users']);
    });

    it('honors declarations only for saved queries, never for caller-written SQL such as an agent\'s ad-hoc query', () => {
        const sql = 'SELECT COUNT(*) AS Runs FROM [__mj].[vwAIUsageFacts]';
        const dialect = ClientClauseScreen.DialectFor(provider);

        expect(() => ClientClauseScreen.ResolveStatementEntities(sql, provider.Entities, dialect, 'ad-hoc SQL'))
            .toThrow(/does not resolve to a registered MemberJunction entity$/);

        const read = ClientClauseScreen.ResolveStatementEntities(sql, provider.Entities, dialect, 'saved query', undefined, { AllowDeclaredRelations: true });
        expect(read.map(e => e.Name).sort()).toEqual(['MJ: AI Agent Run Steps', 'MJ: AI Agent Runs', 'MJ: AI Prompt Runs']);
    });
});
