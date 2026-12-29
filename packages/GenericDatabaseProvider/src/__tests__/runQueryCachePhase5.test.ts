/**
 * Failing-first unit tests for Phase 5: wiring Query.CacheEnabled and Query.CacheTTLMinutes
 * into server-side RunQuery execution.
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
    LocalCacheManager,
    Metadata,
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

class Phase5Provider extends GenericDatabaseProviderTestBase {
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
    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.Executed.push(sql);
        return [{ ID: 'row-1' }] as unknown as Array<T>;
    }

    public override async DescribeStatement(): Promise<DescribeStatementResult> {
        return DescribeStatementSuccess([{ Name: 'ID', SourceTable: null, SourceColumn: 'ID', SourceSchema: null, BaseType: 'nvarchar' }]);
    }
}

const ROLE_UI = '11111111-1111-4111-8111-111111111111';
const USER_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';

function makeQuery(id: string, cacheEnabled: boolean, cacheTTLMinutes: number | null): MJQueryEntityExtended {
    return {
        ID: id,
        Name: `Query-${id}`,
        CategoryPath: '/Test',
        SQL: 'SELECT ID FROM __mj.vwPublic',
        UsesTemplate: false,
        AuditQueryRuns: false,
        CacheEnabled: cacheEnabled,
        CacheTTLMinutes: cacheTTLMinutes,
        Status: 'Approved',
        QueryPermissions: [],
        QueryEntities: [],
        QueryParameters: [],
        GetPlatformSQL: () => 'SELECT ID FROM __mj.vwPublic',
        UserCanRun: () => ({ canRun: true, deniedEntities: [] }),
        UserCanRunRenderedSQL: MJQueryEntityExtended.prototype.UserCanRunRenderedSQL,
        declaredEntities: (MJQueryEntityExtended.prototype as unknown as Record<string, unknown>)['declaredEntities'],
    } as unknown as MJQueryEntityExtended;
}

describe('Phase 5: Query.CacheEnabled and CacheTTLMinutes server-side wiring', () => {
    let provider: Phase5Provider;
    let caller: UserInfo;

    beforeEach(async () => {
        const g = GetGlobalObjectStore();
        delete g['___SINGLETON__LocalCacheManager'];
        await LocalCacheManager.Instance.Initialize(new MockStorageProvider(), { enabled: true });

        provider = new Phase5Provider();
        provider.EnableRLSSessionStamping = false;
        const pub = new EntityInfo({
            ID: '10000000-0000-4000-8000-000000000001',
            Name: 'MJ: Public Items',
            SchemaName: '__mj',
            BaseView: 'vwPublic',
            BaseTable: 'Public',
            EntityFields: [{ ID: 'f1', EntityID: '10000000-0000-4000-8000-000000000001', Name: 'ID', Sequence: 1 }],
            EntityPermissions: [{ ID: 'p1', EntityID: '10000000-0000-4000-8000-000000000001', RoleID: ROLE_UI, CanRead: true }],
        });
        provider.SeedEntities([pub]);
        caller = new UserInfo(Metadata.Provider, {
            ID: USER_ID,
            Email: 'user@test.local',
            Name: 'User',
            Type: 'User',
            UserRoles: [{ UserID: USER_ID, RoleID: ROLE_UI, Role: ROLE_UI }],
        });
    });

    afterEach(async () => {
        await LocalCacheManager.Instance.ClearAll();
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
    });

    it('engages CacheLocal automatically on server runs when Query.CacheEnabled is true', async () => {
        const q = makeQuery('EEEEEEEE-0000-4000-8000-000000000001', true, 10);
        provider.SeedQueries([q]);

        const first = await provider.RunQuery({ QueryID: q.ID }, caller);
        await new Promise(r => setTimeout(r, 0));
        const second = await provider.RunQuery({ QueryID: q.ID }, caller);

        expect(first.Success).toBe(true);
        expect(second.Success).toBe(true);
        expect(second.CacheHit).toBe(true);
        expect(provider.Executed).toHaveLength(1);
    });

    it('respects explicit CacheLocal: false opt-out even when Query.CacheEnabled is true', async () => {
        const q = makeQuery('EEEEEEEE-0000-4000-8000-000000000002', true, 10);
        provider.SeedQueries([q]);

        await provider.RunQuery({ QueryID: q.ID, CacheLocal: false }, caller);
        await new Promise(r => setTimeout(r, 0));
        const second = await provider.RunQuery({ QueryID: q.ID, CacheLocal: false }, caller);

        expect(second.CacheHit).not.toBe(true);
        expect(provider.Executed).toHaveLength(2);
    });

    it('does not cache when Query.CacheEnabled is false and CacheLocal is omitted', async () => {
        const q = makeQuery('EEEEEEEE-0000-4000-8000-000000000003', false, 10);
        provider.SeedQueries([q]);

        await provider.RunQuery({ QueryID: q.ID }, caller);
        await new Promise(r => setTimeout(r, 0));
        const second = await provider.RunQuery({ QueryID: q.ID }, caller);

        expect(second.CacheHit).not.toBe(true);
        expect(provider.Executed).toHaveLength(2);
    });
});
