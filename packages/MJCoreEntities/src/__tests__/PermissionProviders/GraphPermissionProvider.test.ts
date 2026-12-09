import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
        UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) =>
            !!a && !!b && a.toLowerCase() === b.toLowerCase(),
        MJGlobal: {
            Instance: {
                GetGlobalObjectStore: () => ({}),
                ClassFactory: { CreateInstance: vi.fn(() => null) },
            },
        },
    };
});

const runViewQueue: Array<{ Success: boolean; Results: unknown[]; ErrorMessage?: string }> = [];
const runViewCalls: Array<{
    EntityName: string;
    ExtraFilter?: string;
    IgnoreMaxRows?: boolean;
    MaxRows?: number;
    provider?: unknown;
    contextUser?: unknown;
}> = [];

vi.mock('@memberjunction/core', async () => {
    const { buildPermissionProviderBase } = await import('./_mockPermissionProviderBase');
    class MockRunView {
        private readonly _provider: unknown;
        constructor(provider?: unknown) {
            this._provider = provider ?? null;
        }
        async RunView(
            args: { EntityName: string; ExtraFilter?: string; IgnoreMaxRows?: boolean; MaxRows?: number },
            contextUser?: unknown,
        ) {
            runViewCalls.push({
                EntityName: args.EntityName,
                ExtraFilter: args.ExtraFilter,
                IgnoreMaxRows: args.IgnoreMaxRows,
                MaxRows: args.MaxRows,
                provider: this._provider,
                contextUser,
            });
            return runViewQueue.shift() ?? { Success: true, Results: [], ErrorMessage: '' };
        }
    }
    class MockUserRoleInfo {
        constructor(initData?: { UserID?: string; RoleID?: string }) {
            if (initData) Object.assign(this, initData);
        }
    }
    class MockUserInfo {
        IsActive: boolean | null = null;
        constructor(
            _md?: unknown,
            initData?: { ID?: string; Name?: string; IsActive?: boolean; UserRoles?: MockUserRoleInfo[] }
        ) {
            if (initData) Object.assign(this, initData);
        }
    }
    return {
        PermissionProviderBase: buildPermissionProviderBase(MockRunView),
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        UserInfo: MockUserInfo,
        UserRoleInfo: MockUserRoleInfo,
        Metadata: { Provider: { Roles: [] } },
        BaseEngine: class {},
        BaseEnginePropertyConfig: class {},
        IMetadataProvider: class {},
        RunView: MockRunView,
    };
});

import {
    GraphPermissionProvider,
    GRAPH_PERMISSION_LEVEL_ACTIONS,
} from '../../custom/PermissionProviders/GraphPermissionProvider';
import { Metadata, UserInfo, UserRoleInfo, type IMetadataProvider, type IRunViewProvider } from '@memberjunction/core';

function makeMockUser(
    id: string,
    name: string,
    roleIds: readonly string[],
    isActive = true
): UserInfo {
    return new UserInfo(Metadata.Provider, {
        ID: id,
        Name: name,
        IsActive: isActive,
        UserRoles: roleIds.map((roleId) => new UserRoleInfo({ UserID: id, RoleID: roleId })),
    });
}

const USER_A = makeMockUser('U-1111', 'Alice UI', ['ROLE-UI']);
const USER_NO_ROLES = makeMockUser('U-9999', 'No Role User', []);
const USER_INACTIVE = makeMockUser('U-0000', 'Disabled User', ['ROLE-UI'], false);

beforeEach(() => {
    runViewQueue.length = 0;
    runViewCalls.length = 0;
});

describe('GraphPermissionProvider', () => {
    let provider: GraphPermissionProvider;
    beforeEach(() => {
        provider = new GraphPermissionProvider();
    });

    describe('metadata surface', () => {
        it('exposes Graph Permissions domain, Graphs resource type, User+Role grantees, SupportsDeny=true, and named level action map', () => {
            expect(provider.DomainName).toBe('Graph Permissions');
            expect(provider.GetResourceTypes()).toEqual(['Graphs']);
            expect(provider.SupportedGranteeTypes).toEqual(['User', 'Role']);
            expect(provider.SupportedActions).toEqual(['Read', 'Execute', 'Admin']);
            expect(provider.SupportsDeny).toBe(true);
            expect(GRAPH_PERMISSION_LEVEL_ACTIONS).toEqual({
                None: [],
                Read: ['Read'],
                Use: ['Read', 'Execute'],
                Approve: ['Read', 'Execute', 'Admin'],
            });
        });
    });

    describe('CheckPermission', () => {
        it('returns Allowed=false without throwing for null or inactive user', async () => {
            const nullResult = await provider.CheckPermission(null as unknown as UserInfo, 'Graphs', 'G-CANON', 'Read');
            expect(nullResult.Allowed).toBe(false);
            expect(runViewCalls).toHaveLength(0);

            const inactiveResult = await provider.CheckPermission(USER_INACTIVE, 'Graphs', 'G-CANON', 'Read');
            expect(inactiveResult.Allowed).toBe(false);
            expect(inactiveResult.Reason).toContain('inactive');
            expect(runViewCalls).toHaveLength(0);
        });

        it('returns Allowed=false when resourceId is null', async () => {
            const result = await provider.CheckPermission(USER_A, 'Graphs', null, 'Read');
            expect(result.Allowed).toBe(false);
            expect(result.Reason).toContain('specific graph ID');
        });

        it('forwards explicit IRunViewProvider and contextUser to RunView', async () => {
            const customProvider: IMetadataProvider & IRunViewProvider = Object.assign({}, Metadata.Provider, {
                RunView: vi.fn(),
                RunViews: vi.fn(),
                FullTextSearch: vi.fn(),
                SearchEntity: vi.fn(),
                SearchEntities: vi.fn(),
            });

            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'GP1', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-UI', PermissionLevel: 'Read' }],
            });
            const res = await provider.CheckPermission(USER_A, 'Graphs', 'G-CANON', 'Read', customProvider);
            expect(res.Allowed).toBe(true);
            expect(runViewCalls).toHaveLength(1);
            expect(runViewCalls[0].provider).toBe(customProvider);
            expect(runViewCalls[0].contextUser).toBe(USER_A);
        });

        it('grants Read (and denies Execute/Admin) for PermissionLevel=Read via RoleID', async () => {
            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'GP1', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-UI', PermissionLevel: 'Read' }],
            });
            expect((await provider.CheckPermission(USER_A, 'Graphs', 'G-CANON', 'Read')).Allowed).toBe(true);

            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'GP1', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-UI', PermissionLevel: 'Read' }],
            });
            expect((await provider.CheckPermission(USER_A, 'Graphs', 'G-CANON', 'Execute')).Allowed).toBe(false);
        });

        it('grants Read+Execute for PermissionLevel=Use and Read+Execute+Admin for PermissionLevel=Approve', async () => {
            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'GP2', GraphID: 'G-NEW', UserID: 'U-1111', RoleID: null, PermissionLevel: 'Use' }],
            });
            expect((await provider.CheckPermission(USER_A, 'Graphs', 'G-NEW', 'Execute')).Allowed).toBe(true);

            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'GP2', GraphID: 'G-NEW', UserID: 'U-1111', RoleID: null, PermissionLevel: 'Use' }],
            });
            expect((await provider.CheckPermission(USER_A, 'Graphs', 'G-NEW', 'Admin')).Allowed).toBe(false);

            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'GP3', GraphID: 'G-NEW', UserID: 'U-1111', RoleID: null, PermissionLevel: 'Approve' }],
            });
            expect((await provider.CheckPermission(USER_A, 'Graphs', 'G-NEW', 'Admin')).Allowed).toBe(true);
        });

        it('treats PermissionLevel=None and ungranted graphs as denied (fail-closed D4)', async () => {
            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'GP4', GraphID: 'G-NEW', UserID: null, RoleID: 'ROLE-UI', PermissionLevel: 'None' }],
            });
            expect((await provider.CheckPermission(USER_A, 'Graphs', 'G-NEW', 'Read')).Allowed).toBe(false);

            runViewQueue.push({ Success: true, Results: [] });
            expect((await provider.CheckPermission(USER_NO_ROLES, 'Graphs', 'G-NEW', 'Read')).Allowed).toBe(false);
        });

        it('enforces user-direct None over role Read or Approve grant (D3 explicit deny)', async () => {
            runViewQueue.push({
                Success: true,
                Results: [
                    { ID: 'GP-ROLE', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-UI', Graph: 'MJ Canon', PermissionLevel: 'Read' },
                    { ID: 'GP-DENY', GraphID: 'G-CANON', UserID: 'u-1111', RoleID: null, Graph: 'MJ Canon', PermissionLevel: 'None' },
                ],
            });
            const res = await provider.CheckPermission(USER_A, 'Graphs', 'G-CANON', 'Read');
            expect(res.Allowed).toBe(false);
            expect(res.Reason).toContain("'None' deny");
            expect(res.MatchedPermission?.Effect).toBe('Deny');
            expect(res.MatchedPermission?.SourceRecordID).toBe('GP-DENY');
        });

        it('aggregates actions across User and Role rows when no user-direct None exists', async () => {
            runViewQueue.push({
                Success: true,
                Results: [
                    { ID: 'GP5', GraphID: 'G-CANON', UserID: null, RoleID: 'role-ui', PermissionLevel: 'Read' },
                    { ID: 'GP6', GraphID: 'G-CANON', UserID: 'u-1111', RoleID: null, PermissionLevel: 'Approve' },
                ],
            });
            const res = await provider.CheckPermission(USER_A, 'Graphs', 'G-CANON', 'Admin');
            expect(res.Allowed).toBe(true);
        });

        it('Finding 373: throws loudly (fails closed) when MJ: Graph Permissions RunView fails instead of returning []', async () => {
            runViewQueue.push({ Success: false, Results: [], ErrorMessage: 'transient db timeout' });
            await expect(provider.CheckPermission(USER_A, 'Graphs', 'G-CANON', 'Read')).rejects.toThrow('transient db timeout');

            runViewQueue.push({ Success: false, Results: [], ErrorMessage: 'transient db timeout' });
            await expect(provider.GetEffectivePermissions(USER_A, 'Graphs', 'G-CANON')).rejects.toThrow('transient db timeout');

            runViewQueue.push({ Success: false, Results: [], ErrorMessage: 'transient db timeout' });
            await expect(provider.GetUserResources(USER_A)).rejects.toThrow('transient db timeout');

            runViewQueue.push({ Success: false, Results: [], ErrorMessage: 'transient db timeout' });
            await expect(provider.GetResourcePermissions('Graphs', 'G-CANON')).rejects.toThrow('transient db timeout');
        });
    });

    describe('GetEffectivePermissions', () => {
        it('returns normalized permission with graph name from row in a single query', async () => {
            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'GP1', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-UI', Graph: 'MJ Canon', PermissionLevel: 'Read' }],
            });
            const perms = await provider.GetEffectivePermissions(USER_A, 'Graphs', 'G-CANON');
            expect(runViewCalls).toHaveLength(1);
            expect(perms).toHaveLength(1);
            expect(perms[0].ResourceType).toBe('Graphs');
            expect(perms[0].ResourceID).toBe('G-CANON');
            expect(perms[0].ResourceName).toBe('MJ Canon');
            expect(perms[0].Actions).toEqual(['Read']);
        });

        it('returns [] when user-direct None overrides a role grant or user is inactive', async () => {
            runViewQueue.push({
                Success: true,
                Results: [
                    { ID: 'GP1', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-UI', Graph: 'MJ Canon', PermissionLevel: 'Read' },
                    { ID: 'GP2', GraphID: 'G-CANON', UserID: 'U-1111', RoleID: null, Graph: 'MJ Canon', PermissionLevel: 'None' },
                ],
            });
            expect(await provider.GetEffectivePermissions(USER_A, 'Graphs', 'G-CANON')).toEqual([]);
            expect(await provider.GetEffectivePermissions(USER_INACTIVE, 'Graphs', 'G-CANON')).toEqual([]);
        });

        it('returns [] when only another user holds grants', async () => {
            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'GP1', GraphID: 'G-NEW', UserID: 'OTHER', RoleID: null, PermissionLevel: 'Approve' }],
            });
            expect(await provider.GetEffectivePermissions(USER_A, 'Graphs', 'G-NEW')).toEqual([]);
        });
    });

    describe('GetUserResources', () => {
        it('returns [] when user is inactive or resourceType filter does not match Graphs', async () => {
            expect(await provider.GetUserResources(USER_INACTIVE)).toEqual([]);
            expect(await provider.GetUserResources(USER_A, 'AI Agents')).toEqual([]);
            expect(runViewCalls).toHaveLength(0);
        });

        it('deduplicates multiple grants on the same graph, excludes graphs with user-direct None, and uses row.Graph without a second query', async () => {
            runViewQueue.push({
                Success: true,
                Results: [
                    { ID: 'GP1', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-UI', Graph: 'MJ Canon', PermissionLevel: 'Read' },
                    { ID: 'GP2', GraphID: 'g-canon', UserID: 'U-1111', RoleID: null, Graph: 'MJ Canon', PermissionLevel: 'Use' },
                    { ID: 'GP3', GraphID: 'G-BLOCKED', UserID: null, RoleID: 'ROLE-UI', Graph: 'Blocked Graph', PermissionLevel: 'Read' },
                    { ID: 'GP4', GraphID: 'g-blocked', UserID: 'U-1111', RoleID: null, Graph: 'Blocked Graph', PermissionLevel: 'None' },
                ],
            });

            const res = await provider.GetUserResources(USER_A);
            expect(runViewCalls).toHaveLength(1);
            expect(res).toHaveLength(1);
            expect(res[0].ResourceName).toBe('MJ Canon');
            expect(res[0].Actions.sort()).toEqual(['Execute', 'Read']);
            expect(res[0].SourceRecordID).toBeUndefined();
        });
    });

    describe('GetResourcePermissions', () => {
        it('returns [] when resourceType is not Graphs', async () => {
            expect(await provider.GetResourcePermissions('Queries', 'Q1')).toEqual([]);
        });

        it('maps User and Role allow rows, emits Deny for user-direct None, and skips role None without a second query', async () => {
            runViewQueue.push({
                Success: true,
                Results: [
                    { ID: 'GP1', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-UI', Role: 'UI', Graph: 'MJ Canon', PermissionLevel: 'Read' },
                    { ID: 'GP2', GraphID: 'G-CANON', UserID: 'U-1111', RoleID: null, User: 'Alice UI', Graph: 'MJ Canon', PermissionLevel: 'Approve' },
                    { ID: 'GP3', GraphID: 'G-CANON', UserID: 'U-9999', RoleID: null, User: 'No Role User', Graph: 'MJ Canon', PermissionLevel: 'None' },
                    { ID: 'GP4', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-OTHER', Role: 'Other', Graph: 'MJ Canon', PermissionLevel: 'None' },
                ],
            });
            const mockProvider: IMetadataProvider = Object.assign({}, Metadata.Provider, {
                Roles: [{ ID: 'role-ui', Name: 'UI', Description: '', DirectoryID: null, SQLName: null }],
            });

            const res = await provider.GetResourcePermissions('Graphs', 'G-CANON', mockProvider);
            expect(runViewCalls).toHaveLength(1);
            expect(res).toHaveLength(3);
            expect(res[0]).toMatchObject({
                GranteeType: 'Role',
                GranteeID: 'ROLE-UI',
                GranteeName: 'UI',
                ResourceName: 'MJ Canon',
                Actions: ['Read'],
                Effect: 'Allow',
                SourceRecordID: 'GP1',
            });
            expect(res[1]).toMatchObject({
                GranteeType: 'User',
                GranteeID: 'U-1111',
                GranteeName: 'Alice UI',
                Actions: ['Read', 'Execute', 'Admin'],
                Effect: 'Allow',
                SourceRecordID: 'GP2',
            });
            expect(res[2]).toMatchObject({
                GranteeType: 'User',
                GranteeID: 'U-9999',
                GranteeName: 'No Role User',
                Actions: ['Read', 'Execute', 'Admin'],
                Effect: 'Deny',
                SourceRecordID: 'GP3',
            });
        });
    });

    describe('Finding 526: unbounded permission reads', () => {
        it('always passes IgnoreMaxRows: true to RunView across all permission lookup methods', async () => {
            runViewQueue.push(
                { Success: true, Results: [] },
                { Success: true, Results: [] },
                { Success: true, Results: [] },
                { Success: true, Results: [] },
                { Success: true, Results: [] },
            );

            await provider.CheckPermission(USER_A, 'Graphs', 'G-CANON', 'Read');
            await provider.GetEffectivePermissions(USER_A, 'Graphs', 'G-CANON');
            await provider.GetUserResources(USER_A, 'Graphs');
            await provider.GetResourcePermissions('Graphs', 'G-CANON');
            await provider.GetDirectUserDeniedGraphIds(USER_A, ['G-CANON']);

            expect(runViewCalls).toHaveLength(5);
            for (const call of runViewCalls) {
                expect(call.EntityName).toBe('MJ: Graph Permissions');
                expect(call.IgnoreMaxRows).toBe(true);
                expect(call.MaxRows).toBeUndefined();
            }
        });
    });
});
