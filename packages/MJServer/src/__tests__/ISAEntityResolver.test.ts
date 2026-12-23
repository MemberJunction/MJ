import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';
import {
    ClearPostRunViewProtectedEntities,
    DatabaseProviderBase,
    EntityInfo,
    EntityPermissionType,
    GetPostRunViewProtectedEntities,
    RegisterPostRunViewProtectedEntity,
    RLSSessionContext,
    RowLevelSecurityFilterInfo,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import type {
    DeleteSQLResult,
    QueryExecutionSpec,
    RunQueryResult,
    RunViewParams,
    RunViewResult,
    SaveSQLResult,
} from '@memberjunction/core';
import { ISAEntityResolver } from '../resolvers/ISAEntityResolver.js';
import type { AppContext, UserPayload } from '../types.js';

const PARENT_ID = 'E0000000-0000-0000-0000-000000000101';
const CHILD_READABLE_ID = 'E0000000-0000-0000-0000-000000000102';
const CHILD_RESTRICTED_ID = 'E0000000-0000-0000-0000-000000000103';
const USER_ROLE_ID = 'B0000000-0000-0000-0000-000000000101';
const ADMIN_ROLE_ID = 'B0000000-0000-0000-0000-000000000102';
const USER_ID = 'C0000000-0000-0000-0000-000000000101';
const RECORD_ID = '11111111-1111-1111-1111-111111111111';

interface MockEntitySpec {
    id: string;
    name: string;
    parentId?: string | null;
    isParentType?: boolean;
    canReadRoles?: string[];
    readRowFilter?: string;
}

function makeEntity(spec: MockEntitySpec): EntityInfo {
    const entity = new EntityInfo({
        ID: spec.id,
        Name: spec.name,
        SchemaName: 'dbo',
        BaseTable: spec.name.replace(/\s+/g, ''),
        BaseView: `vw${spec.name.replace(/\s+/g, '')}`,
        ParentID: spec.parentId ?? null,
        Permissions: (spec.canReadRoles ?? []).map((roleId, idx) => ({
            ID: `perm-${spec.id}-${idx}`,
            EntityID: spec.id,
            RoleID: roleId,
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
            Type: 'Allow',
        })),
        Fields: [
            {
                ID: `pk-${spec.id}`,
                EntityID: spec.id,
                Sequence: 1,
                Name: 'ID',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
                NeedsQuotes: true,
            },
        ],
    });
    if (spec.isParentType !== undefined) {
        Object.defineProperty(entity, 'IsParentType', {
            value: spec.isParentType,
            configurable: true,
        });
    }
    if (spec.readRowFilter !== undefined) {
        vi.spyOn(entity, 'GetEffectiveRowFilterWhereClause').mockImplementation(
            (_user: UserInfo, type: EntityPermissionType) =>
                type === EntityPermissionType.Read ? spec.readRowFilter! : ''
        );
    }
    return entity;
}

class MockISAProvider extends DatabaseProviderBase {
    public readonly FindSingleSpy = vi.fn();
    public readonly FindManySpy = vi.fn();
    public readonly RunViewSpy = vi.fn();
    public readonly RunViewsSpy = vi.fn();
    private readonly _entities: EntityInfo[];

    constructor(entities: EntityInfo[]) {
        super();
        this._entities = entities;
    }

    public override get Entities(): EntityInfo[] {
        return this._entities;
    }

    public override get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] {
        return [];
    }

    public override async FindISAChildEntity(
        entityInfo: EntityInfo,
        recordPKValue: string,
        contextUser?: UserInfo
    ): Promise<{ ChildEntityName: string } | null> {
        return this.FindSingleSpy(entityInfo, recordPKValue, contextUser);
    }

    public override async FindISAChildEntities(
        entityInfo: EntityInfo,
        recordPKValue: string,
        contextUser?: UserInfo
    ): Promise<{ ChildEntityName: string }[]> {
        return this.FindManySpy(entityInfo, recordPKValue, contextUser);
    }

    public override async RunView<T = Record<string, unknown>>(
        params: RunViewParams,
        contextUser?: UserInfo
    ): Promise<RunViewResult<T>> {
        return this.RunViewSpy(params, contextUser);
    }

    public override async RunViews<T = Record<string, unknown>>(
        params: RunViewParams[],
        contextUser?: UserInfo
    ): Promise<RunViewResult<T>[]> {
        return this.RunViewsSpy(params, contextUser);
    }

    async ExecuteSQL<T>(): Promise<Array<T>> { return []; }
    protected get UUIDFunctionPattern(): RegExp { return /^newid\(\)$/i; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^getdate\(\)$/i; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec): Promise<RunQueryResult> {
        throw new Error('Not supported.');
    }
}

function makeUser(roleIds: string[]): UserInfo {
    return new UserInfo(null, {
        ID: USER_ID,
        Name: 'Test User',
        Email: 'user@example.com',
        IsActive: true,
        UserRoles: roleIds.map((roleId) => ({
            UserID: USER_ID,
            RoleID: roleId,
            Role: roleId === ADMIN_ROLE_ID ? 'Admin' : 'Standard',
        })),
    });
}

function makeContext(provider: MockISAProvider, user?: UserInfo): AppContext {
    const userPayload: UserPayload | undefined = user
        ? { email: user.Email, userRecord: user, sessionId: 'sess-1' }
        : undefined;
    return {
        dataSource: undefined,
        dataSources: [],
        providers: [{ provider, type: 'Read-Only' }],
        userPayload,
    } as unknown as AppContext;
}

describe('ISAEntityResolver', () => {
    const resolver = new ISAEntityResolver();

    it('refuses unauthenticated callers on both single and plural queries without invoking provider discovery', async () => {
        const parent = makeEntity({ id: PARENT_ID, name: 'Products', isParentType: true, canReadRoles: [USER_ROLE_ID] });
        const provider = new MockISAProvider([parent]);
        const anonCtx = makeContext(provider, undefined);

        const single = await resolver.FindISAChildEntity('NonExistentOrReal', RECORD_ID, anonCtx);
        const plural = await resolver.FindISAChildEntities('Products', RECORD_ID, anonCtx);

        expect(single).toEqual({ Success: false, ErrorMessage: 'Authentication required' });
        expect(plural).toEqual({ Success: false, ErrorMessage: 'Authentication required' });
        expect(provider.FindSingleSpy).not.toHaveBeenCalled();
        expect(provider.FindManySpy).not.toHaveBeenCalled();
    });

    it('refuses callers lacking CanRead on the parent entity', async () => {
        const parent = makeEntity({ id: PARENT_ID, name: 'Products', isParentType: true, canReadRoles: [ADMIN_ROLE_ID] });
        const provider = new MockISAProvider([parent]);
        const standardUser = makeUser([USER_ROLE_ID]);

        const single = await resolver.FindISAChildEntity('Products', RECORD_ID, makeContext(provider, standardUser));
        const plural = await resolver.FindISAChildEntities('Products', RECORD_ID, makeContext(provider, standardUser));

        expect(single.Success).toBe(false);
        expect(single.ErrorMessage).toContain('does not have read permission');
        expect(plural.Success).toBe(false);
        expect(plural.ErrorMessage).toContain('does not have read permission');
        expect(provider.FindSingleSpy).not.toHaveBeenCalled();
        expect(provider.FindManySpy).not.toHaveBeenCalled();
    });

    it('returns readable child and reports ChildAccessDenied (without leaking child name) when child is unreadable on FindISAChildEntity', async () => {
        const parent = makeEntity({ id: PARENT_ID, name: 'Products', isParentType: true, canReadRoles: [USER_ROLE_ID] });
        const readableChild = makeEntity({ id: CHILD_READABLE_ID, name: 'Meetings', parentId: PARENT_ID, canReadRoles: [USER_ROLE_ID] });
        const restrictedChild = makeEntity({ id: CHILD_RESTRICTED_ID, name: 'InternalContracts', parentId: PARENT_ID, canReadRoles: [ADMIN_ROLE_ID] });
        const provider = new MockISAProvider([parent, readableChild, restrictedChild]);
        const user = makeUser([USER_ROLE_ID]);

        provider.FindSingleSpy.mockResolvedValueOnce({ ChildEntityName: 'Meetings' });
        const okRes = await resolver.FindISAChildEntity('Products', RECORD_ID, makeContext(provider, user));
        expect(okRes).toEqual({ Success: true, ChildEntityName: 'Meetings' });
        expect(provider.RunViewSpy).not.toHaveBeenCalled();
        expect(provider.RunViewsSpy).not.toHaveBeenCalled();

        provider.FindSingleSpy.mockResolvedValueOnce({ ChildEntityName: 'InternalContracts' });
        const deniedRes = await resolver.FindISAChildEntity('Products', RECORD_ID, makeContext(provider, user));
        expect(deniedRes.Success).toBe(false);
        expect(deniedRes.ChildAccessDenied).toBe(true);
        expect(deniedRes.ChildEntityName).toBeUndefined();
        expect(deniedRes.ErrorMessage).toContain('does not have permission to read it');
        expect(deniedRes.ErrorMessage).not.toContain('InternalContracts');
    });

    it('filters unreadable children and reports ChildAccessDenied on FindISAChildEntities results', async () => {
        const parent = makeEntity({ id: PARENT_ID, name: 'Persons', isParentType: true, canReadRoles: [USER_ROLE_ID] });
        const readableChild = makeEntity({ id: CHILD_READABLE_ID, name: 'Members', parentId: PARENT_ID, canReadRoles: [USER_ROLE_ID] });
        const restrictedChild = makeEntity({ id: CHILD_RESTRICTED_ID, name: 'PayrollProfiles', parentId: PARENT_ID, canReadRoles: [ADMIN_ROLE_ID] });
        const provider = new MockISAProvider([parent, readableChild, restrictedChild]);
        const user = makeUser([USER_ROLE_ID]);

        // Mix of readable + restricted -> returns readable names AND signals ChildAccessDenied
        provider.FindManySpy.mockResolvedValueOnce([
            { ChildEntityName: 'Members' },
            { ChildEntityName: 'PayrollProfiles' },
        ]);
        const mixedRes = await resolver.FindISAChildEntities('Persons', RECORD_ID, makeContext(provider, user));
        expect(mixedRes).toEqual({ Success: true, ChildEntityNames: ['Members'], ChildAccessDenied: true });

        // All existing children restricted -> fails cleanly with ChildAccessDenied
        provider.FindManySpy.mockResolvedValueOnce([{ ChildEntityName: 'PayrollProfiles' }]);
        const allDeniedRes = await resolver.FindISAChildEntities('Persons', RECORD_ID, makeContext(provider, user));
        expect(allDeniedRes.Success).toBe(false);
        expect(allDeniedRes.ChildAccessDenied).toBe(true);
        expect(allDeniedRes.ChildEntityNames).toEqual([]);
        expect(allDeniedRes.ErrorMessage).not.toContain('PayrollProfiles');
    });

    it('enforces row-level read visibility via a single batched RunViews, skips RunView when no child exists, and hides unseen parents without ChildAccessDenied', async () => {
        const parent = makeEntity({
            id: PARENT_ID,
            name: 'Accounts',
            isParentType: true,
            canReadRoles: [USER_ROLE_ID],
            readRowFilter: `OwnerID = '${USER_ID}'`,
        });
        const child = makeEntity({
            id: CHILD_READABLE_ID,
            name: 'VIPAccounts',
            parentId: PARENT_ID,
            canReadRoles: [USER_ROLE_ID],
            readRowFilter: `OwnerID = '${USER_ID}'`,
        });
        const provider = new MockISAProvider([parent, child]);
        const user = makeUser([USER_ROLE_ID]);

        // 1. Bare parent (no child exists) -> returns empty Success=true with ZERO RunView/RunViews round-trips
        provider.FindSingleSpy.mockResolvedValueOnce(null);
        const bareRes = await resolver.FindISAChildEntity('Accounts', RECORD_ID, makeContext(provider, user));
        expect(bareRes).toEqual({ Success: true });
        expect(provider.RunViewSpy).not.toHaveBeenCalled();
        expect(provider.RunViewsSpy).not.toHaveBeenCalled();

        // 2. Parent row hidden by RLS -> returns empty Success=true (NO ChildAccessDenied, never leaks unseen parent's child)
        provider.FindSingleSpy.mockResolvedValueOnce({ ChildEntityName: 'VIPAccounts' });
        provider.RunViewsSpy.mockResolvedValueOnce([
            { Success: true, Results: [] },
            { Success: true, Results: [] },
        ]);
        const hiddenParent = await resolver.FindISAChildEntity('Accounts', RECORD_ID, makeContext(provider, user));
        expect(hiddenParent).toEqual({ Success: true });
        expect(hiddenParent.ChildAccessDenied).toBeUndefined();
        expect(provider.RunViewsSpy).toHaveBeenCalledTimes(1);

        // 3. Parent row visible, child row hidden by child's RLS -> reports ChildAccessDenied in one batched RunViews
        provider.FindSingleSpy.mockResolvedValueOnce({ ChildEntityName: 'VIPAccounts' });
        provider.RunViewsSpy.mockResolvedValueOnce([
            { Success: true, Results: [{ ID: RECORD_ID }] },
            { Success: true, Results: [] },
        ]);
        const hiddenChild = await resolver.FindISAChildEntity('Accounts', RECORD_ID, makeContext(provider, user));
        expect(hiddenChild.Success).toBe(false);
        expect(hiddenChild.ChildAccessDenied).toBe(true);
        expect(hiddenChild.ChildEntityName).toBeUndefined();
        expect(provider.RunViewsSpy).toHaveBeenCalledTimes(2);

        // 4. Both parent and child visible -> returns child name in one batched RunViews
        provider.FindSingleSpy.mockResolvedValueOnce({ ChildEntityName: 'VIPAccounts' });
        provider.RunViewsSpy.mockResolvedValueOnce([
            { Success: true, Results: [{ ID: RECORD_ID }] },
            { Success: true, Results: [{ ID: RECORD_ID }] },
        ]);
        const visible = await resolver.FindISAChildEntity('Accounts', RECORD_ID, makeContext(provider, user));
        expect(visible).toEqual({ Success: true, ChildEntityName: 'VIPAccounts' });
        expect(provider.RunViewsSpy).toHaveBeenCalledTimes(3);
    });

    it('uses IsPostRunViewProtectedEntity registry without hard-coding entity names', async () => {
        const parent = makeEntity({ id: PARENT_ID, name: 'MJ: Conversations', isParentType: true, canReadRoles: [USER_ROLE_ID] });
        const child = makeEntity({ id: CHILD_READABLE_ID, name: 'MJ: Comments', parentId: PARENT_ID, canReadRoles: [USER_ROLE_ID] });
        const provider = new MockISAProvider([parent, child]);
        const user = makeUser([USER_ROLE_ID]);

        const priorProtected = Array.from(GetPostRunViewProtectedEntities());
        ClearPostRunViewProtectedEntities();
        try {
            // Without PostRunView registration or row filters, no redundant RunView is issued even for MJ: Conversations
            provider.FindSingleSpy.mockResolvedValueOnce({ ChildEntityName: 'MJ: Comments' });
            const unregisteredRes = await resolver.FindISAChildEntity('MJ: Conversations', RECORD_ID, makeContext(provider, user));
            expect(unregisteredRes).toEqual({ Success: true, ChildEntityName: 'MJ: Comments' });
            expect(provider.RunViewSpy).not.toHaveBeenCalled();
            expect(provider.RunViewsSpy).not.toHaveBeenCalled();

            // Once registered via RegisterPostRunViewProtectedEntity, row visibility is enforced via RunView
            RegisterPostRunViewProtectedEntity('MJ: Conversations');
            provider.FindSingleSpy.mockResolvedValueOnce({ ChildEntityName: 'MJ: Comments' });
            provider.RunViewSpy.mockResolvedValueOnce({ Success: true, Results: [] });
            const protectedHidden = await resolver.FindISAChildEntity('MJ: Conversations', RECORD_ID, makeContext(provider, user));
            expect(protectedHidden).toEqual({ Success: true });
            expect(provider.RunViewSpy).toHaveBeenCalledTimes(1);
        } finally {
            ClearPostRunViewProtectedEntities();
            for (const name of priorProtected) {
                RegisterPostRunViewProtectedEntity(name);
            }
        }
    });

    it('sanitizes unexpected provider errors instead of exposing internal SQL messages', async () => {
        const parent = makeEntity({ id: PARENT_ID, name: 'Products', isParentType: true, canReadRoles: [USER_ROLE_ID] });
        const provider = new MockISAProvider([parent]);
        const user = makeUser([USER_ROLE_ID]);

        provider.FindSingleSpy.mockRejectedValueOnce(new Error('Invalid object name dbo.vwSecretInternalTable'));
        provider.FindManySpy.mockRejectedValueOnce(new Error('permission denied for relation internal_secret'));

        const single = await resolver.FindISAChildEntity('Products', RECORD_ID, makeContext(provider, user));
        const plural = await resolver.FindISAChildEntities('Products', RECORD_ID, makeContext(provider, user));

        expect(single.Success).toBe(false);
        expect(single.ErrorMessage).toBe("Failed to resolve IS-A child entity for 'Products'");
        expect(single.ErrorMessage).not.toContain('vwSecretInternalTable');

        expect(plural.Success).toBe(false);
        expect(plural.ErrorMessage).toBe("Failed to resolve IS-A child entities for 'Products'");
        expect(plural.ErrorMessage).not.toContain('internal_secret');
    });

    it('runs provider discovery as System inside RLSSessionContext while checking visibility as the caller', async () => {
        const systemUser = new UserInfo(null, {
            ID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e',
            Name: 'System',
            Email: 'system@example.com',
            IsActive: true,
            UserRoles: [{ UserID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e', RoleID: ADMIN_ROLE_ID, Role: 'System' }],
        });
        const getSystemSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        try {
            const parent = makeEntity({
                id: PARENT_ID,
                name: 'Accounts',
                isParentType: true,
                canReadRoles: [USER_ROLE_ID],
                readRowFilter: `OwnerID = '${USER_ID}'`,
            });
            const child = makeEntity({
                id: CHILD_READABLE_ID,
                name: 'VIPAccounts',
                parentId: PARENT_ID,
                canReadRoles: [USER_ROLE_ID],
                readRowFilter: `OwnerID = '${USER_ID}'`,
            });
            const provider = new MockISAProvider([parent, child]);
            const caller = makeUser([USER_ROLE_ID]);

            const observedSingle: Array<{ explicit?: string; ambient?: string }> = [];
            provider.FindSingleSpy.mockImplementationOnce(async (_ei, _pk, ctxUser?: UserInfo) => {
                observedSingle.push({ explicit: ctxUser?.ID, ambient: RLSSessionContext.Instance.GetAmbientUser()?.ID });
                return { ChildEntityName: 'VIPAccounts' };
            });
            provider.RunViewsSpy.mockResolvedValueOnce([
                { Success: true, Results: [{ ID: RECORD_ID }] },
                { Success: true, Results: [] },
            ]);

            const singleRes = await resolver.FindISAChildEntity('Accounts', RECORD_ID, makeContext(provider, caller));
            expect(singleRes.Success).toBe(false);
            expect(singleRes.ChildAccessDenied).toBe(true);
            expect(observedSingle).toEqual([{ explicit: systemUser.ID, ambient: systemUser.ID }]);
            // Visibility RunViews must run as the caller, never as System
            expect(provider.RunViewsSpy.mock.calls[0][1]?.ID).toBe(caller.ID);

            const observedPlural: Array<{ explicit?: string; ambient?: string }> = [];
            provider.FindManySpy.mockImplementationOnce(async (_ei, _pk, ctxUser?: UserInfo) => {
                observedPlural.push({ explicit: ctxUser?.ID, ambient: RLSSessionContext.Instance.GetAmbientUser()?.ID });
                return [{ ChildEntityName: 'VIPAccounts' }];
            });
            provider.RunViewsSpy.mockResolvedValueOnce([
                { Success: true, Results: [{ ID: RECORD_ID }] },
                { Success: true, Results: [{ ID: RECORD_ID }] },
            ]);

            const pluralRes = await resolver.FindISAChildEntities('Accounts', RECORD_ID, makeContext(provider, caller));
            expect(pluralRes).toEqual({ Success: true, ChildEntityNames: ['VIPAccounts'] });
            expect(observedPlural).toEqual([{ explicit: systemUser.ID, ambient: systemUser.ID }]);
            expect(provider.RunViewsSpy.mock.calls[1][1]?.ID).toBe(caller.ID);
        } finally {
            getSystemSpy.mockRestore();
        }
    });

    it('enforces row-level visibility in plural FindISAChildEntities (unseen parent, partial denial, and full denial)', async () => {
        const parent = makeEntity({
            id: PARENT_ID,
            name: 'Persons',
            isParentType: true,
            canReadRoles: [USER_ROLE_ID],
            readRowFilter: `OwnerID = '${USER_ID}'`,
        });
        const childA = makeEntity({
            id: CHILD_READABLE_ID,
            name: 'Members',
            parentId: PARENT_ID,
            canReadRoles: [USER_ROLE_ID],
            readRowFilter: `OwnerID = '${USER_ID}'`,
        });
        const childB = makeEntity({
            id: CHILD_RESTRICTED_ID,
            name: 'Donors',
            parentId: PARENT_ID,
            canReadRoles: [USER_ROLE_ID],
            readRowFilter: `OwnerID = '${USER_ID}'`,
        });
        const provider = new MockISAProvider([parent, childA, childB]);
        const user = makeUser([USER_ROLE_ID]);

        // 1. Parent hidden by row filter -> returns empty Success=true without ChildAccessDenied
        provider.FindManySpy.mockResolvedValueOnce([{ ChildEntityName: 'Members' }, { ChildEntityName: 'Donors' }]);
        provider.RunViewsSpy.mockResolvedValueOnce([
            { Success: true, Results: [] },
            { Success: true, Results: [{ ID: RECORD_ID }] },
            { Success: true, Results: [{ ID: RECORD_ID }] },
        ]);
        const hiddenParent = await resolver.FindISAChildEntities('Persons', RECORD_ID, makeContext(provider, user));
        expect(hiddenParent).toEqual({ Success: true, ChildEntityNames: [] });
        expect(hiddenParent.ChildAccessDenied).toBeUndefined();

        // 2. Parent visible, Members visible, Donors hidden by row filter -> partial result + ChildAccessDenied
        provider.FindManySpy.mockResolvedValueOnce([{ ChildEntityName: 'Members' }, { ChildEntityName: 'Donors' }]);
        provider.RunViewsSpy.mockResolvedValueOnce([
            { Success: true, Results: [{ ID: RECORD_ID }] },
            { Success: true, Results: [{ ID: RECORD_ID }] },
            { Success: true, Results: [] },
        ]);
        const partial = await resolver.FindISAChildEntities('Persons', RECORD_ID, makeContext(provider, user));
        expect(partial).toEqual({ Success: true, ChildEntityNames: ['Members'], ChildAccessDenied: true });

        // 3. Parent visible, all children hidden by row filters -> Success=false + ChildAccessDenied without leaking names
        provider.FindManySpy.mockResolvedValueOnce([{ ChildEntityName: 'Members' }, { ChildEntityName: 'Donors' }]);
        provider.RunViewsSpy.mockResolvedValueOnce([
            { Success: true, Results: [{ ID: RECORD_ID }] },
            { Success: true, Results: [] },
            { Success: true, Results: [] },
        ]);
        const allHidden = await resolver.FindISAChildEntities('Persons', RECORD_ID, makeContext(provider, user));
        expect(allHidden.Success).toBe(false);
        expect(allHidden.ChildAccessDenied).toBe(true);
        expect(allHidden.ChildEntityNames).toEqual([]);
        expect(allHidden.ErrorMessage).not.toContain('Members');
        expect(allHidden.ErrorMessage).not.toContain('Donors');
    });

    it('uses EntityByName and handles missing and non-parent entities', async () => {
        const nonParent = makeEntity({
            id: PARENT_ID,
            name: 'NonParent',
            isParentType: false,
            canReadRoles: [USER_ROLE_ID],
        });
        const provider = new MockISAProvider([nonParent]);
        const entityByNameSpy = vi.spyOn(provider, 'EntityByName');
        const user = makeUser([USER_ROLE_ID]);
        const ctx = makeContext(provider, user);

        expect(await resolver.FindISAChildEntity('Unknown', RECORD_ID, ctx)).toEqual({
            Success: false,
            ErrorMessage: "Entity 'Unknown' not found",
        });
        expect(await resolver.FindISAChildEntity('NonParent', RECORD_ID, ctx)).toEqual({ Success: true });
        expect(await resolver.FindISAChildEntities('NonParent', RECORD_ID, ctx)).toEqual({
            Success: true,
            ChildEntityNames: [],
        });
        expect(entityByNameSpy).toHaveBeenCalledTimes(3);
        expect(provider.FindSingleSpy).not.toHaveBeenCalled();
        expect(provider.FindManySpy).not.toHaveBeenCalled();
    });

    it('returns child entity name(s) using caller context when System user is unavailable and handles unsupported providers', async () => {
        const parent = makeEntity({ id: PARENT_ID, name: 'Products', isParentType: true, canReadRoles: [USER_ROLE_ID] });
        const books = makeEntity({ id: CHILD_READABLE_ID, name: 'Books', parentId: PARENT_ID, canReadRoles: [USER_ROLE_ID] });
        const ebooks = makeEntity({ id: CHILD_RESTRICTED_ID, name: 'Ebooks', parentId: PARENT_ID, canReadRoles: [USER_ROLE_ID] });
        const provider = new MockISAProvider([parent, books, ebooks]);
        const user = makeUser([USER_ROLE_ID]);
        const ctx = makeContext(provider, user);

        const getSystemSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        try {
            provider.FindSingleSpy.mockResolvedValueOnce({ ChildEntityName: 'Books' });
            provider.FindManySpy.mockResolvedValueOnce([{ ChildEntityName: 'Books' }, { ChildEntityName: 'Ebooks' }]);

            expect(await resolver.FindISAChildEntity('Products', RECORD_ID, ctx)).toEqual({
                Success: true,
                ChildEntityName: 'Books',
            });
            expect(provider.FindSingleSpy).toHaveBeenCalledWith(parent, RECORD_ID, user);

            expect(await resolver.FindISAChildEntities('Products', RECORD_ID, ctx)).toEqual({
                Success: true,
                ChildEntityNames: ['Books', 'Ebooks'],
            });
            expect(provider.FindManySpy).toHaveBeenCalledWith(parent, RECORD_ID, user);
        } finally {
            getSystemSpy.mockRestore();
        }

        const unsupportedProvider = new MockISAProvider([parent]);
        Object.defineProperty(unsupportedProvider, 'FindISAChildEntity', { value: undefined, configurable: true });
        Object.defineProperty(unsupportedProvider, 'FindISAChildEntities', { value: undefined, configurable: true });
        const unsupportedCtx = makeContext(unsupportedProvider, user);

        expect(await resolver.FindISAChildEntity('Products', RECORD_ID, unsupportedCtx)).toEqual({
            Success: false,
            ErrorMessage: 'Provider does not support FindISAChildEntity',
        });
        expect(await resolver.FindISAChildEntities('Products', RECORD_ID, unsupportedCtx)).toEqual({
            Success: false,
            ErrorMessage: 'Provider does not support FindISAChildEntities',
        });
    });
});
