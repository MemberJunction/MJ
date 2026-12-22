import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

import {
    type DatabasePlatform,
    type DeleteSQLResult,
    EntityInfo,
    FieldPermissionAccess,
    type SaveSQLResult,
    type UserInfo,
} from '@memberjunction/core';
import { MJQueryEntityExtended, type MJQueryPermissionEntity, QueryEngine } from '@memberjunction/core-entities';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { UserCache } from '../UserCache.js';
import { DatabaseWellKnownUserSource } from '../DatabaseWellKnownUserSource.js';
import { SystemUserID } from '../systemUser.js';

const USER_ID = 'U0000000-0000-0000-0000-000000000101';
const UI_ROLE_ID = 'R0000000-0000-0000-0000-000000000101';
const SYSTEM_ROLE_ID = 'R0000000-0000-0000-0000-000000000102';
const QUERY_ID = '23F8423E-F36B-1410-8D9C-00021F8B792E';
const MEETING_ENTITY_ID = 'E0000000-0000-0000-0000-000000000101';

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

    private entities: EntityInfo[] = [];
    public SeedEntities(entities: EntityInfo[]): void { this.entities = entities; }
    public override get Entities(): EntityInfo[] { return this.entities; }
    public override EntityByName(name: string): EntityInfo | undefined {
        const lower = name.trim().toLowerCase();
        return this.entities.find((e) => e.Name.trim().toLowerCase() === lower);
    }

    public UsersResponse: Record<string, unknown>[] | undefined | null = [
        { ID: USER_ID, Name: 'Integration User', Email: 'integration@example.com', Type: 'User', IsActive: true },
        { ID: SystemUserID, Name: 'System', Email: 'system@memberjunction.org', Type: 'Owner', IsActive: true },
    ];
    public RolesResponse: Record<string, unknown>[] | undefined | null = [
        { UserID: USER_ID, RoleID: UI_ROLE_ID, Role: 'UI' },
        { UserID: SystemUserID, RoleID: SYSTEM_ROLE_ID, Role: 'System' },
    ];

    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        if (sql.includes('UNION ALL')) {
            return [
                { Scope: 'users', RowCount: 2, MaxUpdatedAt: '2026-12-22T00:00:00.000Z' },
                { Scope: 'roles', RowCount: 2, MaxUpdatedAt: '2026-12-22T00:00:00.000Z' },
                { Scope: 'roledefs', RowCount: 0, MaxUpdatedAt: null },
            ] as unknown as Array<T>;
        }
        if (sql.includes('vwUserRoles')) {
            return this.RolesResponse as unknown as Array<T>;
        }
        if (sql.includes('vwUsers')) {
            return this.UsersResponse as unknown as Array<T>;
        }
        return [];
    }

    public CheckRendered(query: MJQueryEntityExtended, renderedSQL: string, user: UserInfo): { NeedsColumnFiltering: boolean } {
        return this.ValidateRenderedQueryForExecution(query, renderedSQL, user, query.ID);
    }
}

function makeMeetingEntity(): EntityInfo {
    return new EntityInfo({
        ID: MEETING_ENTITY_ID,
        Name: 'MJ: Meetings',
        SchemaName: '__mj',
        BaseTable: 'Meeting',
        BaseView: 'vwMeetings',
        EnableFieldLevelSecurity: true,
        Permissions: [
            { EntityID: MEETING_ENTITY_ID, RoleID: UI_ROLE_ID, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
            { EntityID: MEETING_ENTITY_ID, RoleID: SYSTEM_ROLE_ID, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
        ],
        Fields: [
            { ID: 'mf-id', EntityID: MEETING_ENTITY_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: [] },
            {
                ID: 'mf-code',
                EntityID: MEETING_ENTITY_ID,
                Sequence: 2,
                Name: 'PasscodeHash',
                Type: 'nvarchar',
                EntityFieldPermissions: [
                    {
                        ID: 'mfp-sys',
                        EntityFieldID: 'mf-code',
                        RoleID: SYSTEM_ROLE_ID,
                        ReadAccess: FieldPermissionAccess.Allow,
                        UpdateAccess: FieldPermissionAccess.Allow,
                        CreateAccess: FieldPermissionAccess.Allow,
                    },
                    {
                        ID: 'mfp-ui',
                        EntityFieldID: 'mf-code',
                        RoleID: UI_ROLE_ID,
                        ReadAccess: FieldPermissionAccess.Allow,
                        UpdateAccess: FieldPermissionAccess.NoAccess,
                        CreateAccess: FieldPermissionAccess.NoAccess,
                    },
                ],
            },
        ],
    });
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

describe('ValidateRenderedQueryForExecution determinism on incomplete role loads (#6173)', () => {
    let provider: DeterminismTestProvider;
    let query: MJQueryEntityExtended;

    beforeEach(() => {
        delete GetGlobalObjectStore()['___SINGLETON__UserCache'];
        provider = new DeterminismTestProvider();
        provider.SeedEntities([makeMeetingEntity()]);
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

    it('preserves warm user roles and keeps ValidateRenderedQueryForExecution deterministic when vwUserRoles returns undefined', async () => {
        await UserCache.Instance.Refresh(provider);
        const warmUser = UserCache.Instance.UserByID(USER_ID);
        expect(warmUser?.UserRoles.map((r) => r.Role)).toEqual(['UI']);
        expect(() => provider.CheckRendered(query, query.SQL, warmUser!)).not.toThrow();

        // Simulate a transient incomplete vwUserRoles read during refresh.
        provider.RolesResponse = undefined;
        await expect(UserCache.Instance.RefreshNow()).rejects.toThrow(/returned nothing/);

        const userAfterFailedRefresh = UserCache.Instance.UserByID(USER_ID);
        expect(userAfterFailedRefresh?.UserRoles.map((r) => r.Role)).toEqual(['UI']);
        expect(() => provider.CheckRendered(query, query.SQL, userAfterFailedRefresh!)).not.toThrow();
    });

    it('rejects a null vwUserRoles read instead of replacing cached roles with []', async () => {
        await UserCache.Instance.Refresh(provider);
        provider.RolesResponse = null;

        await expect(UserCache.Instance.RefreshNow()).rejects.toThrow(/returned nothing/);

        const userAfterFailedRefresh = UserCache.Instance.UserByID(USER_ID);
        expect(userAfterFailedRefresh?.UserRoles.map((r) => r.Role)).toEqual(['UI']);
        expect(() => provider.CheckRendered(query, query.SQL, userAfterFailedRefresh!)).not.toThrow();
    });

    it('does not populate cold UserCache with role-less users when vwUserRoles returns undefined', async () => {
        provider.RolesResponse = undefined;

        await UserCache.Instance.Refresh(provider);

        expect(UserCache.Instance.Users).toHaveLength(0);
    });

    it('still allows legitimate empty role arrays from vwUserRoles', async () => {
        provider.RolesResponse = [];

        await UserCache.Instance.Refresh(provider);

        const loaded = UserCache.Instance.UserByID(USER_ID);
        expect(loaded).toBeDefined();
        expect(loaded?.UserRoles).toEqual([]);
    });

    it('returns null from DatabaseWellKnownUserSource when vwUserRoles returns undefined', async () => {
        provider.RolesResponse = undefined;

        await expect(new DatabaseWellKnownUserSource().GetSystemUser(provider)).resolves.toBeNull();
    });
});
