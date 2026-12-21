import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
    RunQueryParams,
    RunQueryResult,
    SaveSQLResult,
    UserInfo,
} from '@memberjunction/core';
import { APPROVE_QUERIES_AUTHORIZATION, MJQueryEntityExtended, MJQueryPermissionEntity, QueryEngine } from '@memberjunction/core-entities';

class ProtectedQueryProvider extends GenericDatabaseProviderTestBase {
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
        return this.queries.find((q) => q.ID === params.QueryID);
    }

    public readonly Executed: string[] = [];
    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.Executed.push(sql);
        return [{ ID: 'row-1' }] as unknown as Array<T>;
    }

    public Run(params: RunQueryParams, user: UserInfo): Promise<RunQueryResult> {
        return this.InternalRunQuery(params, user);
    }
}

const CONV_ID = 'E0000000-0000-0000-0000-0000000000C1';
const DETAIL_ID = 'E0000000-0000-0000-0000-0000000000C2';
const UI_ROLE = 'R0000000-0000-0000-0000-0000000000C1';
const DEV_ROLE = 'R0000000-0000-0000-0000-0000000000C2';
const APPROVE_ID = 'A0000000-0000-0000-0000-0000000000C1';

function makeEntity(id: string, name: string, table: string, view: string): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseTable: table,
        BaseView: view,
        Permissions: [UI_ROLE, DEV_ROLE].map((r) => ({
            EntityID: id,
            RoleID: r,
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        })),
        Fields: [{ ID: `${id}-f`, EntityID: id, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
    });
}

function makeUser(id: string, roleId: string, type: 'User' | 'Owner' = 'User'): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        IsActive: true,
        Type: type,
        UserRoles: [{ UserID: id, RoleID: roleId, Role: `Role-${roleId}` }],
    });
}

function makeQuery(
    sql: string,
    status: MJQueryEntityExtended['Status'],
    permissionRoles: string[] = [],
    id = 'q-prot-1',
    name = 'ProtectedQuery',
): MJQueryEntityExtended {
    const q = Object.create(MJQueryEntityExtended.prototype) as MJQueryEntityExtended;
    const permissions = permissionRoles.map((r) => ({ QueryID: id, Role: `Role-${r}` }) as unknown as MJQueryPermissionEntity);
    const own: Record<string, unknown> = {
        ID: id,
        Name: name,
        SQL: sql,
        Status: status,
        SecurityMode: 'Invoker',
        Reusable: false,
        UsesTemplate: false,
        CacheEnabled: false,
        AuditQueryRuns: false,
        ExternalDataSourceID: null,
        CategoryID: null,
        CategoryPath: '',
        IsApproved: status === 'Approved',
        CacheValidationSQL: null,
        QueryPermissions: permissions,
        QueryEntities: [],
        QueryDependencies: [],
        QueryParameters: [],
        QueryFields: [],
    };
    for (const [key, value] of Object.entries(own)) {
        Object.defineProperty(q, key, { value, configurable: true });
    }
    Object.defineProperty(q, 'GetPlatformSQL', { value: () => sql, configurable: true });
    Object.defineProperty(q, 'UserHasRunPermissions', {
        value: (u: UserInfo) => permissionRoles.length === 0 || permissionRoles.some((r) => u.UserRoles.some((ur) => ur.RoleID === r)),
        configurable: true,
    });
    return q;
}

describe('Stored queries reading PostRunView-protected entities', () => {
    const uiUser = makeUser('U0000000-0000-0000-0000-0000000000C1', UI_ROLE, 'User');
    const devUser = makeUser('U0000000-0000-0000-0000-0000000000C2', DEV_ROLE, 'User');
    const ownerUser = makeUser('U0000000-0000-0000-0000-0000000000C3', DEV_ROLE, 'Owner');
    let provider: ProtectedQueryProvider;

    beforeEach(() => {
        RegisterPostRunViewProtectedEntity('MJ: Conversations');
        RegisterPostRunViewProtectedEntity('MJ: Conversation Details');
        provider = new ProtectedQueryProvider('sqlserver');
        provider.SeedEntities([
            makeEntity(CONV_ID, 'MJ: Conversations', 'Conversation', 'vwConversations'),
            makeEntity(DETAIL_ID, 'MJ: Conversation Details', 'ConversationDetail', 'vwConversationDetails'),
        ]);
        const roles = [new AuthorizationRoleInfo({ ID: 'ar-1', AuthorizationID: APPROVE_ID, RoleID: DEV_ROLE, Type: 'Allow' })];
        provider.SeedAuthorizations([
            new AuthorizationInfo(
                { ID: APPROVE_ID, Name: APPROVE_QUERIES_AUTHORIZATION, ParentID: null, IsActive: true },
                { AuthorizationRoles: roles } as unknown as IMetadataProvider,
            ),
        ]);
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({ Queries: [], QueryDependencies: [] } as unknown as typeof Metadata.Provider);
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({ Queries: [], QuerySQLs: [], Dependencies: [] } as unknown as QueryEngine);
    });

    afterEach(() => vi.restoreAllMocks());

    it('refuses a Developer (Queries: Approve) role-less draft reading a PostRunView-protected view', async () => {
        provider.SeedQueries([makeQuery('SELECT c.ID FROM __mj.vwConversations c', 'Pending')]);
        const res = await provider.Run({ QueryID: 'q-prot-1' }, devUser);
        expect(res.Success).toBe(false);
        expect(provider.Executed).toEqual([]);
    });

    it('refuses an Owner role-less draft reading a PostRunView-protected view', async () => {
        provider.SeedQueries([makeQuery('SELECT cd.ID FROM __mj.vwConversationDetails cd', 'Pending')]);
        const res = await provider.Run({ QueryID: 'q-prot-1' }, ownerUser);
        expect(res.Success).toBe(false);
        expect(provider.Executed).toEqual([]);
    });

    it('refuses a role-less Approved query reading a PostRunView-protected view or base table', async () => {
        provider.SeedQueries([makeQuery('SELECT cd.ID FROM __mj.ConversationDetail cd', 'Approved')]);
        const res = await provider.Run({ QueryID: 'q-prot-1' }, uiUser);
        expect(res.Success).toBe(false);
        expect(provider.Executed).toEqual([]);
    });

    it('permits an Approved query reading a PostRunView-protected entity when granted via explicit Query Permissions', async () => {
        provider.SeedQueries([makeQuery('SELECT cd.ID FROM __mj.vwConversationDetails cd', 'Approved', [DEV_ROLE])]);
        const res = await provider.Run({ QueryID: 'q-prot-1' }, devUser);
        expect(res.Success).toBe(true);
    });

    it('still permits the built-in self-scoped GetConversationComplete query without a role list', async () => {
        provider.SeedQueries([
            makeQuery(
                'SELECT cd.ID FROM __mj.vwConversationDetails cd',
                'Approved',
                [],
                '8f84dfb4-c38e-4b8d-80e7-9ccf30039e77',
                'GetConversationComplete',
            ),
        ]);
        const res = await provider.Run({ QueryID: '8f84dfb4-c38e-4b8d-80e7-9ccf30039e77' }, uiUser);
        expect(res.Success).toBe(true);
    });

    it('refuses a role-less Approved query spoofing GetConversationComplete by name with a non-built-in ID', async () => {
        provider.SeedQueries([
            makeQuery(
                'SELECT cd.ID FROM __mj.vwConversationDetails cd',
                'Approved',
                [],
                '99999999-9999-4999-8999-999999999999',
                'GetConversationComplete',
            ),
        ]);
        const res = await provider.Run({ QueryID: '99999999-9999-4999-8999-999999999999' }, uiUser);
        expect(res.Success).toBe(false);
        expect(provider.Executed).toEqual([]);
    });

    it('fails closed on a role-less query invoking a dialect-forbidden SQL function (e.g. PG query_to_xml)', async () => {
        const pgProvider = new ProtectedQueryProvider('postgresql');
        pgProvider.SeedEntities([
            makeEntity(CONV_ID, 'MJ: Conversations', 'Conversation', 'vwConversations'),
            makeEntity(DETAIL_ID, 'MJ: Conversation Details', 'ConversationDetail', 'vwConversationDetails'),
        ]);
        const roles = [new AuthorizationRoleInfo({ ID: 'ar-1', AuthorizationID: APPROVE_ID, RoleID: DEV_ROLE, Type: 'Allow' })];
        pgProvider.SeedAuthorizations([
            new AuthorizationInfo(
                { ID: APPROVE_ID, Name: APPROVE_QUERIES_AUTHORIZATION, ParentID: null, IsActive: true },
                { AuthorizationRoles: roles } as unknown as IMetadataProvider,
            ),
        ]);
        pgProvider.SeedQueries([
            makeQuery(
                `SELECT query_to_xml('SELECT * FROM __mj."vwConversationDetails"', true, false, '') AS x`,
                'Pending',
            ),
        ]);
        const res = await pgProvider.Run({ QueryID: 'q-prot-1' }, devUser);
        expect(res.Success).toBe(false);
        expect(pgProvider.Executed).toEqual([]);
    });

    it('Item 7: LogUnscopedProtectedEntityQueriesAtStartup logs Approved role-less queries reading protected entities and skips role-gated, draft, and built-in self-scoped queries', () => {
        const logged: string[] = [];
        const queries = [
            makeQuery('SELECT ID FROM __mj.vwConversationDetails', 'Approved', [], 'q-affected-1', 'CustomHostDetailsReport'),
            makeQuery('SELECT ID FROM __mj.vwConversations', 'Approved', ['role-1'], 'q-rolegated-1', 'RoleGatedConvQuery'),
            makeQuery('SELECT ID FROM __mj.vwConversations', 'Pending', [], 'q-draft-1', 'DraftConvQuery'),
            makeQuery('SELECT ID FROM __mj.vwConversationDetails', 'Approved', [], '8f84dfb4-c38e-4b8d-80e7-9ccf30039e77', 'GetConversationComplete'),
        ];

        const affected = provider.LogUnscopedProtectedEntityQueriesAtStartup(queries, (msg) => logged.push(msg));
        expect(affected).toHaveLength(1);
        expect(affected[0]).toEqual({
            QueryID: 'q-affected-1',
            QueryName: 'CustomHostDetailsReport',
            ProtectedEntities: ['MJ: Conversation Details'],
        });
        expect(logged).toHaveLength(1);
        expect(logged[0]).toContain('[Security Startup Notice]');
        expect(logged[0]).toContain('CustomHostDetailsReport');
        expect(logged[0]).toContain('MJ: Conversation Details');
        expect(logged[0]).not.toContain('RoleGatedConvQuery');
        expect(logged[0]).not.toContain('DraftConvQuery');
        expect(logged[0]).not.toContain('GetConversationComplete');
    });
});
