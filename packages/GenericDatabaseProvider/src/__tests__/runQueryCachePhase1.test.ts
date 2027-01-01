/**
 * Failing-first regression tests for GenericDatabaseProvider RunQuery Phase 1 fixes:
 * - Record Changes CacheLocal skip (even when RLS session stamping is off)
 * - Audit log written on CacheLocal hit (AuditQueryRuns and ForceAuditLog)
 * - ServerParameters and TimeZone forwarded into pre-cache render (ResolveQueryCacheAuthorization)
 * - queryColumnFilter fails closed when FieldSecuritySQLGate.RelationEntities returns null
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

import {
    DatabasePlatform,
    DeleteSQLResult,
    EntityInfo,
    FieldSecuritySQLGate,
    LocalCacheManager,
    Metadata,
    QueryCacheAuthorization,
    RunQueryParams,
    SaveSQLResult,
    UserInfo,
} from '@memberjunction/core';
import { MJQueryEntityExtended } from '@memberjunction/core-entities';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { DescribeStatementSuccess, type DescribeStatementResult } from '../describeStatement';

class MockStorageProvider {
    private readonly store = new Map<string, string>();
    public async GetItem(key: string): Promise<string | null> { return this.store.get(key) ?? null; }
    public async SetItem(key: string, value: string): Promise<void> { this.store.set(key, value); }
    public async Remove(key: string): Promise<void> { this.store.delete(key); }
    public async Clear(): Promise<void> { this.store.clear(); }
    public async GetAllKeys(): Promise<string[]> { return Array.from(this.store.keys()); }
}

class Phase1GDPProvider extends GenericDatabaseProviderTestBase {
    override get PlatformKey(): DatabasePlatform { return 'sqlserver'; }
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
    protected BuildPaginationSQL(maxRows: number, startRow: number): string {
        return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`;
    }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    protected override get TrustLocalCacheCompletely(): boolean { return true; }

    private entities: EntityInfo[] = [];
    public SeedEntities(entities: EntityInfo[]): void { this.entities = entities; }
    public override get Entities(): EntityInfo[] { return this.entities; }

    private queries: MJQueryEntityExtended[] = [];
    public SeedQueries(queries: MJQueryEntityExtended[]): void { this.queries = queries; }
    protected override resolveQuery(params: RunQueryParams): MJQueryEntityExtended | undefined {
        return this.queries.find(q => q.ID === params.QueryID || q.Name === params.QueryName);
    }

    public readonly Executed: string[] = [];
    public Rows: Record<string, unknown>[] = [{ ID: 'row-1' }];
    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.Executed.push(sql);
        return this.Rows as unknown as Array<T>;
    }

    public readonly AuditCalls: Array<{ userId: string; type: string; details: string }> = [];
    public override async CreateAuditLogRecord(
        contextUser: UserInfo,
        auditLogTypeName: string,
        _auditLogTypeID: string,
        _status: string,
        details: string,
    ): Promise<void> {
        this.AuditCalls.push({ userId: contextUser.ID, type: auditLogTypeName, details });
    }

    public Description: Array<[string, string | null]> | null = [['ID', 'ID']];
    public override async DescribeStatement(_sql: string): Promise<DescribeStatementResult> {
        return DescribeStatementSuccess(
            (this.Description ?? []).map(([name, src]) => ({
                Name: name,
                SourceTable: null,
                SourceColumn: src,
                SourceSchema: null,
                BaseType: 'nvarchar',
            }))
        );
    }

    public ExposeResolveQueryCacheAuthorization(params: RunQueryParams, user?: UserInfo): QueryCacheAuthorization {
        return this.ResolveQueryCacheAuthorization(params, user);
    }

    public async ExposeQueryColumnFilter(query: MJQueryEntityExtended, renderedSQL: string, user: UserInfo) {
        // Access private method for targeted seam test
        return (this as unknown as {
            queryColumnFilter: (q: MJQueryEntityExtended, sql: string, label: string, u?: UserInfo) => Promise<unknown>;
        }).queryColumnFilter(query, renderedSQL, query.Name, user);
    }
}

const ROLE_UI = '11111111-1111-4111-8111-111111111111';
const ROLE_ADMIN = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
const USER_ID = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';

function makeUser(id: string, email: string, type: 'Owner' | 'User', roleIds: string[]): UserInfo {
    return new UserInfo(Metadata.Provider, {
        ID: id,
        Email: email,
        Name: email,
        Type: type,
        UserRoles: roleIds.map(rid => ({ UserID: id, RoleID: rid, Role: rid })),
    });
}

function makeEntity(
    id: string,
    name: string,
    baseView: string,
    baseTable: string,
    readableRoleIds: string[],
    fields: string[] = ['ID']
): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseView: baseView,
        BaseTable: baseTable,
        EntityFields: fields.map((f, i) => ({ ID: `${id}-f${i}`, EntityID: id, Name: f, Sequence: i + 1 })),
        EntityPermissions: readableRoleIds.map((rid, i) => ({
            ID: `${id}-p${i}`,
            EntityID: id,
            RoleID: rid,
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        })),
    });
}

function makeQuery(overrides: Partial<{
    ID: string;
    Name: string;
    SQL: string;
    UsesTemplate: boolean;
    AuditQueryRuns: boolean;
    Status: string;
    QueryEntities: Array<{ EntityID: string; Entity: string }>;
}>): MJQueryEntityExtended {
    const q = {
        ID: overrides.ID ?? 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC',
        Name: overrides.Name ?? 'TestQuery',
        CategoryPath: '/Test',
        SQL: overrides.SQL ?? 'SELECT ID FROM __mj.vwPublic',
        UsesTemplate: overrides.UsesTemplate ?? false,
        AuditQueryRuns: overrides.AuditQueryRuns ?? false,
        Status: overrides.Status ?? 'Approved',
        QueryPermissions: [],
        QueryEntities: overrides.QueryEntities ?? [],
        QueryParameters: [],
        GetPlatformSQL: () => overrides.SQL ?? 'SELECT ID FROM __mj.vwPublic',
        UserCanRun: () => ({ canRun: true, deniedEntities: [] }),
        UserCanRunRenderedSQL: MJQueryEntityExtended.prototype.UserCanRunRenderedSQL,
        declaredEntities: (MJQueryEntityExtended.prototype as unknown as Record<string, unknown>)['declaredEntities'],
    };
    return q as unknown as MJQueryEntityExtended;
}

describe('GenericDatabaseProvider RunQuery Phase 1 fixes', () => {
    let provider: Phase1GDPProvider;
    let owner: UserInfo;
    let regularUser: UserInfo;
    let publicEntity: EntityInfo;
    let secretEntity: EntityInfo;
    let recordChangesEntity: EntityInfo;

    beforeEach(async () => {
        const g = GetGlobalObjectStore();
        delete g['___SINGLETON__LocalCacheManager'];
        await LocalCacheManager.Instance.Initialize(new MockStorageProvider(), { enabled: true });

        provider = new Phase1GDPProvider();
        provider.EnableRLSSessionStamping = false; // mode: 'off' to expose Record Changes cross-user leak

        publicEntity = makeEntity('10000000-0000-4000-8000-000000000001', 'MJ: Public Items', 'vwPublic', 'Public', [ROLE_UI, ROLE_ADMIN]);
        secretEntity = makeEntity('10000000-0000-4000-8000-000000000002', 'MJ: Secret Items', 'vwSecret', 'Secret', [ROLE_ADMIN]);
        recordChangesEntity = makeEntity('10000000-0000-4000-8000-000000000003', 'MJ: Record Changes', 'vwRecordChanges', 'RecordChange', [ROLE_UI, ROLE_ADMIN]);
        const queriesEntity = makeEntity('10000000-0000-4000-8000-000000000004', 'MJ: Queries', 'vwQueries', 'Query', [ROLE_UI, ROLE_ADMIN]);

        provider.SeedEntities([publicEntity, secretEntity, recordChangesEntity, queriesEntity]);
        owner = makeUser(OWNER_ID, 'owner@test.local', 'Owner', [ROLE_ADMIN]);
        regularUser = makeUser(USER_ID, 'user@test.local', 'User', [ROLE_UI]);
    });

    afterEach(async () => {
        await LocalCacheManager.Instance.ClearAll();
        const g = GetGlobalObjectStore();
        delete g['___SINGLETON__LocalCacheManager'];
        vi.restoreAllMocks();
    });

    it('P0-4: skips CacheLocal for queries touching MJ: Record Changes even when RLS stamping is off', async () => {
        const rcQuery = makeQuery({
            ID: 'DDDDDDDD-0000-4000-8000-000000000001',
            Name: 'RecordChangeSummary',
            SQL: 'SELECT ID FROM __mj.vwRecordChanges',
            QueryEntities: [{ EntityID: recordChangesEntity.ID, Entity: 'MJ: Record Changes' }],
        });
        provider.SeedQueries([rcQuery]);

        const first = await provider.RunQuery({ QueryID: rcQuery.ID, CacheLocal: true }, owner);
        const second = await provider.RunQuery({ QueryID: rcQuery.ID, CacheLocal: true }, owner);

        expect(first.Success).toBe(true);
        expect(second.Success).toBe(true);
        expect(second.CacheHit).not.toBe(true);
        expect(provider.Executed.length).toBe(2);
    });

    it('P1: writes an audit log row on CacheLocal hit when AuditQueryRuns or ForceAuditLog is set', async () => {
        const auditedQuery = makeQuery({
            ID: 'DDDDDDDD-0000-4000-8000-000000000002',
            Name: 'AuditedPublicQuery',
            SQL: 'SELECT ID FROM __mj.vwPublic',
            AuditQueryRuns: true,
        });
        provider.SeedQueries([auditedQuery]);

        const first = await provider.RunQuery({ QueryID: auditedQuery.ID, CacheLocal: true }, owner);
        const second = await provider.RunQuery({ QueryID: auditedQuery.ID, CacheLocal: true }, owner);

        expect(first.Success).toBe(true);
        expect(second.Success).toBe(true);
        expect(second.CacheHit).toBe(true);
        expect(provider.Executed.length).toBe(1);
        expect(provider.AuditCalls.length).toBe(2);
    });

    it('P0-5: forwards ServerParameters into the pre-cache render in ResolveQueryCacheAuthorization', () => {
        const templatedQuery = makeQuery({
            ID: 'DDDDDDDD-0000-4000-8000-000000000003',
            Name: 'ConditionalSecretJoin',
            UsesTemplate: true,
            SQL: '{% if includeSecret %}SELECT ID FROM __mj.vwSecret{% else %}SELECT ID FROM __mj.vwPublic{% endif %}',
        });
        provider.SeedQueries([templatedQuery]);

        const authWithoutSecret = provider.ExposeResolveQueryCacheAuthorization(
            { QueryID: templatedQuery.ID, CacheLocal: true, ServerParameters: { includeSecret: false } },
            regularUser
        );
        expect(authWithoutSecret.resolvable).toBe(true);
        expect(authWithoutSecret.authorized).toBe(true);

        const authWithSecret = provider.ExposeResolveQueryCacheAuthorization(
            { QueryID: templatedQuery.ID, CacheLocal: true, ServerParameters: { includeSecret: true } },
            regularUser
        );
        expect(authWithSecret.resolvable).toBe(true);
        expect(authWithSecret.authorized).toBe(false);
    });

    it('P0-3: queryColumnFilter fails closed when RelationEntities returns null (unparseable SQL)', async () => {
        const q = makeQuery({
            ID: 'DDDDDDDD-0000-4000-8000-000000000004',
            Name: 'UnparseableSQL',
            SQL: 'SELECT ID FROM __mj.vwPublic',
        });
        vi.spyOn(FieldSecuritySQLGate, 'RelationEntities').mockReturnValue(null);

        await expect(
            provider.ExposeQueryColumnFilter(q, 'SELECT ??? FROM !!!', regularUser)
        ).rejects.toThrow(/does not exist or you do not have permission/i);
    });
});
