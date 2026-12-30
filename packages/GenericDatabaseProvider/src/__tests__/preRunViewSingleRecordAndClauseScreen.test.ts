import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    AttachServerSecurityPredicate,
    AttachServerSecuritySessionScope,
    BaseEntity,
    ClearAllDataHooks,
    ClearPreRunViewProtectedEntities,
    CompositeKey,
    EntityInfo,
    EntityPermissionInfo,
    GetPreRunViewProtectedEntities,
    RegisterDataHook,
    RegisterPreRunViewProtectedEntity,
    RowLevelSecurityFilterInfo,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
    type RunViewParams,
} from '@memberjunction/core';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import { ClientClauseScreen } from '../clientClauseScreen.js';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider.js';

const ROLE_UI_ID = 'role-ui-sec02';
const REGULAR_USER = new UserInfo(null, {
    ID: 'user-regular-sec02',
    Name: 'Alice',
    Email: 'alice@tenant-a.example',
    Type: 'User',
    UserRoles: [new UserRoleInfo({ UserID: 'user-regular-sec02', RoleID: ROLE_UI_ID })],
});
const SYSTEM_USER = new UserInfo(null, {
    ID: 'user-system-sec02',
    Name: 'System',
    Email: 'system@internal.example',
    Type: 'Owner',
    UserRoles: [],
});

function makeContentItemEntity(): EntityInfo {
    return new EntityInfo({
        ID: 'ent-content-items',
        Name: 'Content Items',
        SchemaName: 'dbo',
        BaseTable: 'ContentItem',
        BaseView: 'vwContentItems',
        AlternateBaseViews: [
            {
                ID: 'abv-live',
                EntityID: 'ent-content-items',
                Name: 'Live',
                SchemaName: 'dbo',
                ViewName: 'vwContentItems_Live',
                Status: 'Active',
                AllowInRunView: true,
                AllowInSavedViews: true,
            },
        ],
        Fields: [
            {
                ID: 'fld-id',
                EntityID: 'ent-content-items',
                Sequence: 1,
                Name: 'ID',
                Entity: 'Content Items',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
            },
            {
                ID: 'fld-org',
                EntityID: 'ent-content-items',
                Sequence: 2,
                Name: 'OrganizationID',
                Entity: 'Content Items',
                Type: 'uniqueidentifier',
                IsPrimaryKey: false,
            },
        ],
        Permissions: [
            new EntityPermissionInfo({
                EntityID: 'ent-content-items',
                RoleID: ROLE_UI_ID,
                CanRead: true,
                ReadRLSFilterID: null,
            }),
        ],
    });
}

class StubGDP extends GenericDatabaseProvider {
    public readonly ExecutedSQL: Array<{ sql: string; params: unknown; contextUser?: UserInfo }> = [];
    public RowsToReturn: Record<string, unknown>[] = [];
    protected readonly _dialect = new SQLServerDialect();

    public override get PlatformKey(): 'sqlserver' { return 'sqlserver'; }
    public override get Dialect(): SQLServerDialect { return this._dialect; }
    public override get DatabaseConnection(): unknown { return {}; }
    public override get InstanceConnectionString(): string { return 'stub'; }

    public override async ExecuteSQL<T>(query: string, params?: unknown, _options?: unknown, contextUser?: UserInfo): Promise<T[]> {
        this.ExecutedSQL.push({ sql: query, params, contextUser });
        return this.RowsToReturn as unknown as T[];
    }
    protected override async PostProcessRows(rows: Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
        return rows;
    }
    protected override TrimFixedWidthValues(_entityInfo: EntityInfo, row: Record<string, unknown>): Record<string, unknown> {
        return row;
    }
    protected override buildFieldSecuritySelectList(): string {
        return '*';
    }
    protected override entityHasNativeRLSPolicy(): boolean {
        return false;
    }
    protected override shouldSkipAppLayerRoleRLSForVerifiedNativeRead(): boolean {
        return false;
    }
    public override QuoteIdentifier(name: string): string {
        return `[${name}]`;
    }
    public override QuoteSchemaAndView(schemaName: string, viewName: string): string {
        return `[${schemaName}].[${viewName}]`;
    }
    public override BuildParameterPlaceholder(index: number): string {
        return `@p${index}`;
    }
    public override get CurrentUser(): UserInfo {
        return SYSTEM_USER;
    }
    // Unused abstract members for unit test stub
    public override async BeginTransaction(): Promise<void> {}
    public override async CommitTransaction(): Promise<void> {}
    public override async RollbackTransaction(): Promise<void> {}
    protected override async InternalRunView(): Promise<never> { throw new Error('unused'); }
    protected override async InternalRunViews(): Promise<never> { throw new Error('unused'); }
    protected override async InternalRunQuery(): Promise<never> { throw new Error('unused'); }
    protected override async InternalRunQueries(): Promise<never> { throw new Error('unused'); }
    public override async Config(): Promise<boolean> { return true; }
    public override async Save(): Promise<Record<string, unknown> | null> { return null; }
    public override async Delete(): Promise<boolean> { return true; }
    protected override async ExecuteSQLInternal(): Promise<never[]> { return []; }
}

describe('SEC-02: ClientClauseScreen & GenericDatabaseProvider.Load PreRunView enforcement', () => {
    let savedPre: string[];

    beforeEach(() => {
        vi.restoreAllMocks();
        savedPre = Array.from(GetPreRunViewProtectedEntities());
        ClearPreRunViewProtectedEntities();
        ClearAllDataHooks();
    });

    afterEach(() => {
        ClearPreRunViewProtectedEntities();
        for (const name of savedPre) {
            RegisterPreRunViewProtectedEntity(name);
        }
        ClearAllDataHooks();
    });

    it('ClientClauseScreen.AssertUnscopedRead refuses direct SQL reads of PreRunView-protected entities', () => {
        const entity = makeContentItemEntity();
        // Unregistered: allowed (unfiltered CanRead, no FLS)
        expect(() => ClientClauseScreen.AssertUnscopedRead(entity, REGULAR_USER, 'ExtraFilter')).not.toThrow();

        // Registered as PreRunView-protected: refused
        RegisterPreRunViewProtectedEntity('Content Items');
        expect(() => ClientClauseScreen.AssertUnscopedRead(entity, REGULAR_USER, 'ExtraFilter')).toThrow(
            /enforces row-level access via server RunView hooks/,
        );
    });

    it('GenericDatabaseProvider.Load applies PreRunView-injected ExtraFilter and AlternateBaseView for non-system users', async () => {
        const entityInfo = makeContentItemEntity();
        const provider = new StubGDP();
        provider.RowsToReturn = [{ ID: '11111111-1111-4111-8111-111111111111', OrganizationID: 'org-a' }];
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u?.ID === SYSTEM_USER.ID);

        RegisterDataHook('PreRunView', (params: RunViewParams) => ({
            ...params,
            ExtraFilter: "[OrganizationID] = 'org-a'",
            AlternateBaseView: 'Live',
        }));

        const mockEntity = { EntityInfo: entityInfo } as unknown as BaseEntity;
        const key = CompositeKey.FromID('11111111-1111-4111-8111-111111111111');
        const row = await provider.Load(mockEntity, key, null, REGULAR_USER);

        expect(row).not.toBeNull();
        expect(provider.ExecutedSQL).toHaveLength(1);
        expect(provider.ExecutedSQL[0].sql).toContain('[dbo].[vwContentItems_Live]');
        expect(provider.ExecutedSQL[0].sql).toContain("([OrganizationID] = 'org-a')");
    });

    it('GenericDatabaseProvider.Load fails closed when a PreRunView hook throws a denial', async () => {
        const entityInfo = makeContentItemEntity();
        const provider = new StubGDP();
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);

        RegisterDataHook('PreRunView', () => {
            throw new Error('Tenant context required');
        });

        const mockEntity = { EntityInfo: entityInfo } as unknown as BaseEntity;
        const key = CompositeKey.FromID('11111111-1111-4111-8111-111111111111');

        await expect(provider.Load(mockEntity, key, null, REGULAR_USER)).rejects.toThrow('Tenant context required');
        expect(provider.ExecutedSQL).toHaveLength(0);
    });

    it('GenericDatabaseProvider.Load skips PreRunView hooks for system callers so system loads are unaffected', async () => {
        const entityInfo = makeContentItemEntity();
        const provider = new StubGDP();
        provider.RowsToReturn = [{ ID: '11111111-1111-4111-8111-111111111111' }];
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u?.ID === SYSTEM_USER.ID);

        const hook = vi.fn((params: RunViewParams) => ({
            ...params,
            ExtraFilter: '1=0',
        }));
        RegisterDataHook('PreRunView', hook);

        const mockEntity = { EntityInfo: entityInfo } as unknown as BaseEntity;
        const key = CompositeKey.FromID('11111111-1111-4111-8111-111111111111');
        const row = await provider.Load(mockEntity, key, null, SYSTEM_USER);

        expect(row).not.toBeNull();
        expect(hook).not.toHaveBeenCalled();
        expect(provider.ExecutedSQL[0].sql).toContain('[dbo].[vwContentItems]');
        expect(provider.ExecutedSQL[0].sql).not.toContain('1=0');
    });

    it('GenericDatabaseProvider.Load still runs PreRunView hooks for a cloned system user with TenantContext.isSystemUser === false', async () => {
        const entityInfo = makeContentItemEntity();
        const provider = new StubGDP();
        provider.RowsToReturn = [{ ID: '11111111-1111-4111-8111-111111111111', OrganizationID: 'org-a' }];

        const clonedSystemUser = new UserInfo(null, {
            ID: SYSTEM_USER.ID,
            Name: SYSTEM_USER.Name,
            Email: SYSTEM_USER.Email,
            Type: 'Owner',
            UserRoles: [],
        });
        clonedSystemUser.TenantContext = { isSystemUser: false, organizationID: 'org-a' };
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u?.ID === SYSTEM_USER.ID);

        const hook = vi.fn((params: RunViewParams) => ({
            ...params,
            ExtraFilter: "[OrganizationID] = 'org-a'",
        }));
        RegisterDataHook('PreRunView', hook);

        const mockEntity = { EntityInfo: entityInfo } as unknown as BaseEntity;
        const key = CompositeKey.FromID('11111111-1111-4111-8111-111111111111');
        const row = await provider.Load(mockEntity, key, null, clonedSystemUser);

        expect(row).not.toBeNull();
        expect(hook).toHaveBeenCalledTimes(1);
        expect(provider.ExecutedSQL).toHaveLength(1);
        expect(provider.ExecutedSQL[0].sql).toContain("([OrganizationID] = 'org-a')");
    });

    it('runs PreRunView hooks on overlapping concurrent Load() calls while preventing recursion from nested Load() inside a hook', async () => {
        const entityInfo = makeContentItemEntity();
        const provider = new StubGDP();
        provider.RowsToReturn = [{ ID: '11111111-1111-4111-8111-111111111111', OrganizationID: 'org-a' }];
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);

        const userA = new UserInfo(null, {
            ID: 'user-tenant-a',
            Name: 'Tenant A User',
            Email: 'a@tenant-a.example',
            Type: 'User',
            UserRoles: [new UserRoleInfo({ UserID: 'user-tenant-a', RoleID: ROLE_UI_ID })],
        });
        const userB = new UserInfo(null, {
            ID: 'user-tenant-b',
            Name: 'Tenant B User',
            Email: 'b@tenant-b.example',
            Type: 'User',
            UserRoles: [new UserRoleInfo({ UserID: 'user-tenant-b', RoleID: ROLE_UI_ID })],
        });

        let releaseA!: () => void;
        const gateA = new Promise<void>((resolve) => {
            releaseA = resolve;
        });
        let signalAEntered!: () => void;
        const aEntered = new Promise<void>((resolve) => {
            signalAEntered = resolve;
        });

        const hookCalls: string[] = [];
        const mockEntity = { EntityInfo: entityInfo } as unknown as BaseEntity;
        const nestedKey = CompositeKey.FromID('22222222-2222-4222-8222-222222222222');

        RegisterDataHook('PreRunView', async (params: RunViewParams, contextUser?: UserInfo) => {
            const uid = contextUser?.ID ?? 'unknown';
            hookCalls.push(uid);
            if (uid === userA.ID) {
                signalAEntered();
                // Perform a nested Load() inside the same async fiber: must NOT re-enter PreRunView.
                await provider.Load(mockEntity, nestedKey, null, userA);
                // Suspend fiber A while concurrent fiber B enters Load().
                await gateA;
                return { ...params, ExtraFilter: "[OrganizationID] = 'org-a'" };
            }
            return { ...params, ExtraFilter: "[OrganizationID] = 'org-b'" };
        });

        const keyA = CompositeKey.FromID('11111111-1111-4111-8111-111111111111');
        const keyB = CompositeKey.FromID('33333333-3333-4333-8333-333333333333');

        const promiseA = provider.Load(mockEntity, keyA, null, userA);
        await aEntered;
        // Fiber B starts while Fiber A is actively inside its PreRunView hook.
        const promiseB = provider.Load(mockEntity, keyB, null, userB);
        await promiseB;
        releaseA();
        await promiseA;

        // Both concurrent fibers executed PreRunView exactly once; the nested Load() inside A did not recurse.
        expect(hookCalls).toEqual([userA.ID, userB.ID]);
        const sqlTexts = provider.ExecutedSQL.map((e) => e.sql);
        expect(sqlTexts.some((s) => s.includes("([OrganizationID] = 'org-a')"))).toBe(true);
        expect(sqlTexts.some((s) => s.includes("([OrganizationID] = 'org-b')"))).toBe(true);
    });

    it('GenericDatabaseProvider.Load passes the PK ExtraFilter to PreRunView and applies SupportAccessScope onto a cloned user without mutating the caller', async () => {
        const supportRoleId = '9B3E6D14-2F7C-4A85-B1D9-4C7E2A915F02';
        const supportFilterId = 'BD7674B5-B7F7-4AB6-B171-E1C824C66C48';
        const convId = '7439FD30-B322-4209-BE0E-0C7898F3831B';
        const supportUser = new UserInfo(null, {
            ID: 'user-support-sec02',
            Name: 'Support Agent',
            Email: 'support@example.com',
            Type: 'User',
            UserRoles: [new UserRoleInfo({ UserID: 'user-support-sec02', RoleID: supportRoleId })],
        });
        const supportFilter = new RowLevelSecurityFilterInfo({
            ID: supportFilterId,
            Name: 'Support Compliance: Scoped Conversations',
            FilterText: "([UserID] = '{{SupportScopeUserID}}' OR [ID] = '{{SupportScopeConversationID}}')",
        });
        const convEntity = new EntityInfo({
            ID: 'ent-conversations',
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                {
                    ID: 'fld-conv-id',
                    EntityID: 'ent-conversations',
                    Sequence: 1,
                    Name: 'ID',
                    Entity: 'MJ: Conversations',
                    Type: 'uniqueidentifier',
                    IsPrimaryKey: true,
                },
            ],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: 'ent-conversations',
                    RoleID: supportRoleId,
                    CanRead: true,
                    ReadRLSFilterID: supportFilterId,
                }),
            ],
        });
        vi.spyOn(convEntity.Permissions[0], 'ReadRLSFilterObject', 'get').mockReturnValue(supportFilter);

        const provider = new StubGDP();
        provider.RowsToReturn = [{ ID: convId }];
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);

        const observedFilters: Array<string | undefined> = [];
        RegisterDataHook('PreRunView', (params: RunViewParams) => {
            observedFilters.push(typeof params.ExtraFilter === 'string' ? params.ExtraFilter : undefined);
            return AttachServerSecuritySessionScope(params, {
                SupportScopeConversationID: convId.toLowerCase(),
            });
        });

        const mockEntity = { EntityInfo: convEntity } as unknown as BaseEntity;
        const row = await provider.Load(mockEntity, CompositeKey.FromID(convId), null, supportUser);

        expect(row).not.toBeNull();
        expect(observedFilters).toEqual([`[ID] = '${convId}'`]);
        expect(provider.ExecutedSQL).toHaveLength(1);
        expect(provider.ExecutedSQL[0].contextUser?.SupportAccessScope?.ConversationID).toBe(convId.toLowerCase());
        expect(provider.ExecutedSQL[0].sql).toContain(`[ID] = '${convId.toLowerCase()}'`);
        expect(provider.ExecutedSQL[0].sql).not.toContain('[ID] = NULL');
        expect(supportUser.SupportAccessScope).toBeUndefined();
    });

    it('GenericDatabaseProvider.Load enforces ServerSecurityPredicates attached by PreRunView hooks', async () => {
        const entityInfo = makeContentItemEntity();
        const provider = new StubGDP();
        provider.RowsToReturn = [{ ID: '11111111-1111-4111-8111-111111111111', OrganizationID: 'org-a' }];
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);

        RegisterDataHook('PreRunView', (params: RunViewParams) =>
            AttachServerSecurityPredicate(params, "[OrganizationID] = 'org-a'"),
        );

        const mockEntity = { EntityInfo: entityInfo } as unknown as BaseEntity;
        const key = CompositeKey.FromID('11111111-1111-4111-8111-111111111111');
        const row = await provider.Load(mockEntity, key, null, REGULAR_USER);

        expect(row).not.toBeNull();
        expect(provider.ExecutedSQL).toHaveLength(1);
        expect(provider.ExecutedSQL[0].sql).toContain("([OrganizationID] = 'org-a')");
    });

    it('GenericDatabaseProvider.Load refuses external data source loads when PreRunView attaches SQL row predicates', async () => {
        const externalEntity = new EntityInfo({
            ID: 'ent-external-items',
            Name: 'External Items',
            SchemaName: 'dbo',
            BaseTable: 'ExternalItem',
            BaseView: 'vwExternalItems',
            ExternalDataSourceID: '99999999-9999-4999-8999-999999999999',
            Fields: [
                {
                    ID: 'fld-ext-id',
                    EntityID: 'ent-external-items',
                    Sequence: 1,
                    Name: 'ID',
                    Entity: 'External Items',
                    Type: 'uniqueidentifier',
                    IsPrimaryKey: true,
                },
            ],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: 'ent-external-items',
                    RoleID: ROLE_UI_ID,
                    CanRead: true,
                }),
            ],
        });
        const provider = new StubGDP();
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);

        RegisterDataHook('PreRunView', (params: RunViewParams) => ({
            ...params,
            ExtraFilter: "[TenantID] = 'tenant-a'",
        }));

        const mockEntity = { EntityInfo: externalEntity } as unknown as BaseEntity;
        const key = CompositeKey.FromID('11111111-1111-4111-8111-111111111111');

        await expect(provider.Load(mockEntity, key, null, REGULAR_USER)).rejects.toThrow(
            /External Load refused.*PreRunView hooks injected SQL row predicates/i,
        );
        expect(provider.ExecutedSQL).toHaveLength(0);
    });
});
