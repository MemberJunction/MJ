import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

import {
    type DatabasePlatform,
    type DeleteSQLResult,
    type SaveSQLResult,
    type UserInfo,
} from '@memberjunction/core';
import { MJQueryEntityExtended, type MJQueryPermissionEntity, QueryEngine } from '@memberjunction/core-entities';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { UserCache } from '../UserCache.js';
import { SystemUserID } from '../systemUser.js';

const USER_ID = 'U0000000-0000-0000-0000-000000000101';
const UI_ROLE_ID = 'R0000000-0000-0000-0000-000000000101';
const SYSTEM_ROLE_ID = 'R0000000-0000-0000-0000-000000000102';
const QUERY_ID = '23F8423E-F36B-1410-8D9C-00021F8B792E';

const USER_ROWS: Record<string, unknown>[] = [
    { ID: USER_ID, Name: 'Integration User', Email: 'integration@example.com', Type: 'User', IsActive: true },
    { ID: SystemUserID, Name: 'System', Email: 'system@memberjunction.org', Type: 'Owner', IsActive: true },
];

const FULL_ROLE_ROWS: Record<string, unknown>[] = [
    { UserID: USER_ID, RoleID: UI_ROLE_ID, Role: 'UI' },
    { UserID: SystemUserID, RoleID: SYSTEM_ROLE_ID, Role: 'System' },
];

const SYSTEM_ONLY_ROLE_ROWS: Record<string, unknown>[] = [
    { UserID: SystemUserID, RoleID: SYSTEM_ROLE_ID, Role: 'System' },
];

class DeterminismTestProvider extends GenericDatabaseProviderTestBase {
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
    protected BuildPaginationSQL(maxRows: number, startRow: number): string { return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    public StampRoleCount: number = FULL_ROLE_ROWS.length;
    public StampUpdatedAt: string = '2026-12-22T00:00:00.000Z';
    public RoleReads: Record<string, unknown>[][] = [];
    public DefaultRoles: Record<string, unknown>[] = FULL_ROLE_ROWS;
    public StampReadCount: number = 0;

    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        if (sql.includes('UNION ALL')) {
            this.StampReadCount++;
            return [
                { Scope: 'users', RowCount: USER_ROWS.length, MaxUpdatedAt: this.StampUpdatedAt },
                { Scope: 'roles', RowCount: this.StampRoleCount, MaxUpdatedAt: this.StampUpdatedAt },
                { Scope: 'roledefs', RowCount: 0, MaxUpdatedAt: null },
            ] as unknown as Array<T>;
        }
        if (sql.includes('vwUserRoles')) {
            const next = this.RoleReads.shift() ?? this.DefaultRoles;
            return next.map((row) => ({ ...row })) as unknown as Array<T>;
        }
        if (sql.includes('vwUsers')) {
            return USER_ROWS.map((row) => ({ ...row })) as unknown as Array<T>;
        }
        return [];
    }

    public CheckRendered(query: MJQueryEntityExtended, renderedSQL: string, user: UserInfo): { NeedsColumnFiltering: boolean } {
        return this.ValidateRenderedQueryForExecution(query, renderedSQL, user, query.ID);
    }
}

function makeRoleGatedQuery(): MJQueryEntityExtended {
    const query = Object.create(MJQueryEntityExtended.prototype) as MJQueryEntityExtended;
    const sql = 'SELECT * FROM [__mj].flyway_schema_history ORDER BY installed_on DESC';
    const permission = { Role: 'UI', RoleID: UI_ROLE_ID, QueryID: QUERY_ID } as unknown as MJQueryPermissionEntity;
    const own: Record<string, unknown> = {
        ID: QUERY_ID,
        Name: 'Server Installed Version History',
        SQL: sql,
        Status: 'Approved',
        Reusable: false,
        UsesTemplate: false,
        CacheEnabled: false,
        AuditQueryRuns: false,
        ExternalDataSourceID: null,
        CategoryID: null,
        CategoryPath: '',
        IsApproved: true,
        CacheValidationSQL: null,
        QueryPermissions: [permission],
        QueryEntities: [],
        QueryDependencies: [],
        QueryParameters: [],
        QueryFields: [],
    };
    for (const [key, value] of Object.entries(own)) {
        Object.defineProperty(query, key, { value, configurable: true, enumerable: true });
    }
    Object.defineProperty(query, 'GetPlatformSQL', { value: () => sql, configurable: true });
    return query;
}

describe('ValidateRenderedQueryForExecution determinism on torn vwUsers/vwUserRoles reads (#6173)', () => {
    let provider: DeterminismTestProvider;
    let query: MJQueryEntityExtended;

    beforeEach(() => {
        delete GetGlobalObjectStore()['___SINGLETON__UserCache'];
        provider = new DeterminismTestProvider();
        query = makeRoleGatedQuery();
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({
            Queries: [query],
            QuerySQLs: [],
            Dependencies: [],
            GetQueryPermissions: () => query.QueryPermissions,
        } as unknown as QueryEngine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        delete GetGlobalObjectStore()['___SINGLETON__UserCache'];
    });

    it('retries a torn partial vwUserRoles array during warm refresh so ValidateRenderedQueryForExecution keeps passing', async () => {
        await UserCache.Instance.Refresh(provider);
        const warmUser = UserCache.Instance.UserByID(USER_ID);
        expect(warmUser?.UserRoles.map((r) => r.Role)).toEqual(['UI']);
        expect(() => provider.CheckRendered(query, query.SQL, warmUser!)).not.toThrow();

        // Simulate a real-provider array response missing the user's role between vwUsers and vwUserRoles
        // while the database stamp still reports both role rows.
        provider.RoleReads = [SYSTEM_ONLY_ROLE_ROWS, FULL_ROLE_ROWS];
        await expect(UserCache.Instance.RefreshNow()).resolves.toBeUndefined();

        const refreshedUser = UserCache.Instance.UserByID(USER_ID);
        expect(refreshedUser?.UserRoles.map((r) => r.Role)).toEqual(['UI']);
        expect(() => provider.CheckRendered(query, query.SQL, refreshedUser!)).not.toThrow();
    });

    it('aborts a persistently torn vwUserRoles refresh without stripping cached roles', async () => {
        await UserCache.Instance.Refresh(provider);

        provider.RoleReads = [SYSTEM_ONLY_ROLE_ROWS, SYSTEM_ONLY_ROLE_ROWS];
        await expect(UserCache.Instance.RefreshNow()).rejects.toThrow(/returned nothing/);

        const userAfterAbort = UserCache.Instance.UserByID(USER_ID);
        expect(userAfterAbort?.UserRoles.map((r) => r.Role)).toEqual(['UI']);
        expect(() => provider.CheckRendered(query, query.SQL, userAfterAbort!)).not.toThrow();
    });

    it('retries a torn empty vwUserRoles array on cold boot and populates complete roles', async () => {
        provider.RoleReads = [[], FULL_ROLE_ROWS];

        await UserCache.Instance.Refresh(provider);

        const loaded = UserCache.Instance.UserByID(USER_ID);
        expect(loaded?.UserRoles.map((r) => r.Role)).toEqual(['UI']);
        expect(() => provider.CheckRendered(query, query.SQL, loaded!)).not.toThrow();
    });

    it('leaves cold UserCache empty when vwUserRoles remains torn after retry', async () => {
        provider.RoleReads = [[], []];

        await UserCache.Instance.Refresh(provider);

        expect(UserCache.Instance.Users).toHaveLength(0);
    });

    it('accepts a genuine role deletion confirmed by a fresh database stamp', async () => {
        await UserCache.Instance.Refresh(provider);

        // Pre-read stamp still saw 2 rows; the role is genuinely deleted before vwUserRoles runs,
        // and the confirming stamp reports 1 row matching the returned array.
        const origExecuteSQL = provider.ExecuteSQL.bind(provider);
        let stampCalls = 0;
        vi.spyOn(provider, 'ExecuteSQL').mockImplementation(async <T>(sql: string): Promise<Array<T>> => {
            if (sql.includes('UNION ALL')) {
                stampCalls++;
                const roleCount = stampCalls === 1 ? FULL_ROLE_ROWS.length : SYSTEM_ONLY_ROLE_ROWS.length;
                return [
                    { Scope: 'users', RowCount: USER_ROWS.length, MaxUpdatedAt: provider.StampUpdatedAt },
                    { Scope: 'roles', RowCount: roleCount, MaxUpdatedAt: provider.StampUpdatedAt },
                    { Scope: 'roledefs', RowCount: 0, MaxUpdatedAt: null },
                ] as unknown as Array<T>;
            }
            if (sql.includes('vwUserRoles')) {
                return SYSTEM_ONLY_ROLE_ROWS.map((row) => ({ ...row })) as unknown as Array<T>;
            }
            return origExecuteSQL<T>(sql);
        });

        await expect(UserCache.Instance.RefreshNow()).resolves.toBeUndefined();

        const loaded = UserCache.Instance.UserByID(USER_ID);
        expect(loaded?.UserRoles).toEqual([]);
        expect(() => provider.CheckRendered(query, query.SQL, loaded!)).toThrow(/does not exist or you do not have permission/);
    });

    it('accepts a legitimate empty role array when the database stamp reports zero roles', async () => {
        provider.StampRoleCount = 0;
        provider.DefaultRoles = [];

        await UserCache.Instance.Refresh(provider);

        const loaded = UserCache.Instance.UserByID(USER_ID);
        expect(loaded).toBeDefined();
        expect(loaded?.UserRoles).toEqual([]);
        expect(provider.StampReadCount).toBe(1);
    });
});
