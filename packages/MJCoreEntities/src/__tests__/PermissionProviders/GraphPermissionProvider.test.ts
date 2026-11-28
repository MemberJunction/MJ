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
const runViewCalls: Array<{ EntityName: string; ExtraFilter?: string }> = [];

vi.mock('@memberjunction/core', async () => {
    const { buildPermissionProviderBase } = await import('./_mockPermissionProviderBase');
    class MockRunView {
        async RunView(args: { EntityName: string; ExtraFilter?: string }) {
            runViewCalls.push({ EntityName: args.EntityName, ExtraFilter: args.ExtraFilter });
            return runViewQueue.shift() ?? { Success: true, Results: [], ErrorMessage: '' };
        }
    }
    class MockUserRoleInfo {
        constructor(initData?: { UserID?: string; RoleID?: string }) {
            if (initData) Object.assign(this, initData);
        }
    }
    class MockUserInfo {
        constructor(_md?: unknown, initData?: { ID?: string; Name?: string; UserRoles?: MockUserRoleInfo[] }) {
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

import { GraphPermissionProvider } from '../../custom/PermissionProviders/GraphPermissionProvider';
import { Metadata, UserInfo, UserRoleInfo, type IMetadataProvider } from '@memberjunction/core';

function makeMockUser(id: string, name: string, roleIds: readonly string[]): UserInfo {
    return new UserInfo(Metadata.Provider, {
        ID: id,
        Name: name,
        UserRoles: roleIds.map((roleId) => new UserRoleInfo({ UserID: id, RoleID: roleId })),
    });
}

const USER_A = makeMockUser('U-1111', 'Alice UI', ['ROLE-UI']);
const USER_NO_ROLES = makeMockUser('U-9999', 'No Role User', []);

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
        it('exposes Graph Permissions domain, Graphs resource type, User+Role grantees, and Read/Execute/Admin actions', () => {
            expect(provider.DomainName).toBe('Graph Permissions');
            expect(provider.GetResourceTypes()).toEqual(['Graphs']);
            expect(provider.SupportedGranteeTypes).toEqual(['User', 'Role']);
            expect(provider.SupportedActions).toEqual(['Read', 'Execute', 'Admin']);
            expect(provider.SupportsDeny).toBe(false);
        });
    });

    describe('CheckPermission', () => {
        it('returns Allowed=false when resourceId is null', async () => {
            const result = await provider.CheckPermission(USER_A, 'Graphs', null, 'Read');
            expect(result.Allowed).toBe(false);
            expect(result.Reason).toContain('specific graph ID');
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

        it('aggregates actions across User and Role rows (case-insensitive UUID match)', async () => {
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
    });

    describe('GetEffectivePermissions', () => {
        it('returns normalized permission with graph name and aggregated actions', async () => {
            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'GP1', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-UI', PermissionLevel: 'Read' }],
            });
            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'G-CANON', Name: 'MJ Canon' }],
            });
            const perms = await provider.GetEffectivePermissions(USER_A, 'Graphs', 'G-CANON');
            expect(perms).toHaveLength(1);
            expect(perms[0].ResourceType).toBe('Graphs');
            expect(perms[0].ResourceID).toBe('G-CANON');
            expect(perms[0].ResourceName).toBe('MJ Canon');
            expect(perms[0].Actions).toEqual(['Read']);
        });

        it('returns [] when only None or another user holds grants', async () => {
            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'GP1', GraphID: 'G-NEW', UserID: 'OTHER', RoleID: null, PermissionLevel: 'Approve' }],
            });
            expect(await provider.GetEffectivePermissions(USER_A, 'Graphs', 'G-NEW')).toEqual([]);
        });
    });

    describe('GetUserResources', () => {
        it('returns [] when resourceType filter does not match Graphs', async () => {
            expect(await provider.GetUserResources(USER_A, 'AI Agents')).toEqual([]);
            expect(runViewCalls).toHaveLength(0);
        });

        it('deduplicates multiple grants on the same graph and skips PermissionLevel=None', async () => {
            runViewQueue.push({
                Success: true,
                Results: [
                    { ID: 'GP1', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-UI', Graph: 'MJ Canon', PermissionLevel: 'Read' },
                    { ID: 'GP2', GraphID: 'g-canon', UserID: 'U-1111', RoleID: null, Graph: 'MJ Canon', PermissionLevel: 'Use' },
                    { ID: 'GP3', GraphID: 'G-NONE', UserID: 'U-1111', RoleID: null, Graph: 'Blocked Graph', PermissionLevel: 'None' },
                ],
            });
            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'G-CANON', Name: 'MJ Canon' }],
            });

            const res = await provider.GetUserResources(USER_A);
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

        it('maps User and Role rows and omits None rows', async () => {
            runViewQueue.push({
                Success: true,
                Results: [
                    { ID: 'GP1', GraphID: 'G-CANON', UserID: null, RoleID: 'ROLE-UI', Role: 'UI', PermissionLevel: 'Read' },
                    { ID: 'GP2', GraphID: 'G-CANON', UserID: 'U-1111', RoleID: null, User: 'Alice UI', PermissionLevel: 'Approve' },
                    { ID: 'GP3', GraphID: 'G-CANON', UserID: 'U-9999', RoleID: null, User: 'No Role User', PermissionLevel: 'None' },
                ],
            });
            runViewQueue.push({
                Success: true,
                Results: [{ ID: 'G-CANON', Name: 'MJ Canon' }],
            });
            const mockProvider: IMetadataProvider = Object.assign({}, Metadata.Provider, {
                Roles: [{ ID: 'role-ui', Name: 'UI', Description: '', DirectoryID: null, SQLName: null }],
            });

            const res = await provider.GetResourcePermissions('Graphs', 'G-CANON', mockProvider);
            expect(res).toHaveLength(2);
            expect(res[0]).toMatchObject({
                GranteeType: 'Role',
                GranteeID: 'ROLE-UI',
                GranteeName: 'UI',
                Actions: ['Read'],
                SourceRecordID: 'GP1',
            });
            expect(res[1]).toMatchObject({
                GranteeType: 'User',
                GranteeID: 'U-1111',
                GranteeName: 'Alice UI',
                Actions: ['Read', 'Execute', 'Admin'],
                SourceRecordID: 'GP2',
            });
        });
    });
});
