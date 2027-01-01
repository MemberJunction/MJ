/**
 * Unit tests for AIAgentPermissionHelper
 * Tests permission hierarchy logic, owner checks, and default behavior.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Create a mock AIEngineBase Instance
const mockAgents: Array<{ ID: string; OwnerUserID: string }> = [];
const mockAgentPermissions: Array<{
    AgentID: string;
    Type?: 'Everyone' | 'Role' | 'User';
    UserID: string | null;
    RoleID: string | null;
    CanView: boolean;
    CanRun: boolean;
    CanEdit: boolean;
    CanDelete: boolean;
}> = [];

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        UserInfo: class {
            ID: string = '';
            UserRoles: Array<{ RoleID: string }> = [];
        },
    };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...actual,
        MJAIAgentEntity: class {},
    };
});

vi.mock('../BaseAIEngine', () => ({
    AIEngineBase: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            get Agents() { return mockAgents; },
            get AgentPermissions() { return mockAgentPermissions; },
        }
    }
}));

import { AIAgentPermissionHelper, EffectiveAgentPermissions } from '../AIAgentPermissionHelper';
import { ANONYMOUS_USER_ID, UserInfo } from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import { EvaluateAIAgentViewAccess, type AIAgentPermissionAccessRow, type MJAIAgentEntity } from '@memberjunction/core-entities';

function createUser(id: string, roleIds: string[] = []): { ID: string; UserRoles: Array<{ RoleID: string }> } {
    return {
        ID: id,
        UserRoles: roleIds.map(rid => ({ RoleID: rid })),
    };
}

describe('AIAgentPermissionHelper', () => {
    beforeEach(() => {
        mockAgents.length = 0;
        mockAgentPermissions.length = 0;
    });

    describe('GetEffectivePermissions', () => {
        it('should grant all permissions to owner', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'user-1' });
            const user = createUser('user-1');

            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', user as never);
            expect(perms).toEqual({
                canView: true,
                canRun: true,
                canEdit: true,
                canDelete: true,
                canInstantiate: true,
                isOwner: true,
            });
        });

        it('should deny everything to a non-owner when a root agent has no permission records', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            const user = createUser('user-2');

            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', user as never);
            expect(perms).toEqual({
                canView: false,
                canRun: false,
                canEdit: false,
                canDelete: false,
                canInstantiate: false,
                isOwner: false,
            });
        });

        it('should grant an Everyone row to any signed-in user, at that row\'s level only', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            mockAgentPermissions.push({
                AgentID: 'agent-1',
                Type: 'Everyone',
                UserID: null,
                RoleID: null,
                CanView: true,
                CanRun: true,
                CanEdit: false,
                CanDelete: false,
            });

            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', createUser('user-2') as never);
            expect(perms.canView).toBe(true);
            expect(perms.canRun).toBe(true);
            expect(perms.canEdit).toBe(false);
            expect(perms.canDelete).toBe(false);
        });

        it('should never grant an Everyone row to the anonymous user', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            mockAgentPermissions.push({
                AgentID: 'agent-1',
                Type: 'Everyone',
                UserID: null,
                RoleID: null,
                CanView: true,
                CanRun: true,
                CanEdit: false,
                CanDelete: false,
            });

            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', createUser(ANONYMOUS_USER_ID) as never);
            expect(perms.canView).toBe(false);
            expect(perms.canRun).toBe(false);
        });

        it('should deny all permissions when agent not found', async () => {
            const user = createUser('user-1');
            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('non-existent', user as never);
            expect(perms.canView).toBe(false);
            expect(perms.canRun).toBe(false);
            expect(perms.canEdit).toBe(false);
            expect(perms.canDelete).toBe(false);
        });

        it('should apply hierarchical logic: delete implies edit, run, view', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            mockAgentPermissions.push({
                AgentID: 'agent-1',
                UserID: 'user-2',
                RoleID: null,
                CanView: false,
                CanRun: false,
                CanEdit: false,
                CanDelete: true,
            });
            const user = createUser('user-2');

            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', user as never);
            expect(perms.canDelete).toBe(true);
            expect(perms.canEdit).toBe(true);
            expect(perms.canRun).toBe(true);
            expect(perms.canView).toBe(true);
        });

        it('should apply hierarchical logic: edit implies run and view', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            mockAgentPermissions.push({
                AgentID: 'agent-1',
                UserID: 'user-2',
                RoleID: null,
                CanView: false,
                CanRun: false,
                CanEdit: true,
                CanDelete: false,
            });
            const user = createUser('user-2');

            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', user as never);
            expect(perms.canDelete).toBe(false);
            expect(perms.canEdit).toBe(true);
            expect(perms.canRun).toBe(true);
            expect(perms.canInstantiate).toBe(true);
            expect(perms.canView).toBe(true);
        });

        it('should apply hierarchical logic: run implies view', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            mockAgentPermissions.push({
                AgentID: 'agent-1',
                UserID: 'user-2',
                RoleID: null,
                CanView: false,
                CanRun: true,
                CanEdit: false,
                CanDelete: false,
            });
            const user = createUser('user-2');

            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', user as never);
            expect(perms.canDelete).toBe(false);
            expect(perms.canEdit).toBe(false);
            expect(perms.canRun).toBe(true);
            expect(perms.canInstantiate).toBe(false);
            expect(perms.canView).toBe(true);
        });

        it('should grant view-only permissions', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            mockAgentPermissions.push({
                AgentID: 'agent-1',
                UserID: 'user-2',
                RoleID: null,
                CanView: true,
                CanRun: false,
                CanEdit: false,
                CanDelete: false,
            });
            const user = createUser('user-2');

            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', user as never);
            expect(perms.canView).toBe(true);
            expect(perms.canRun).toBe(false);
            expect(perms.canEdit).toBe(false);
            expect(perms.canDelete).toBe(false);
        });

        it('should match permissions by role', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            mockAgentPermissions.push({
                AgentID: 'agent-1',
                UserID: null,
                RoleID: 'role-admin',
                CanView: true,
                CanRun: true,
                CanEdit: true,
                CanDelete: false,
            });
            const user = createUser('user-2', ['role-admin']);

            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', user as never);
            expect(perms.canView).toBe(true);
            expect(perms.canRun).toBe(true);
            expect(perms.canEdit).toBe(true);
            expect(perms.canDelete).toBe(false);
        });

        it('should combine user and role permissions with OR logic', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            // User permission: view only
            mockAgentPermissions.push({
                AgentID: 'agent-1',
                UserID: 'user-2',
                RoleID: null,
                CanView: true,
                CanRun: false,
                CanEdit: false,
                CanDelete: false,
            });
            // Role permission: run only
            mockAgentPermissions.push({
                AgentID: 'agent-1',
                UserID: null,
                RoleID: 'role-runner',
                CanView: false,
                CanRun: true,
                CanEdit: false,
                CanDelete: false,
            });
            const user = createUser('user-2', ['role-runner']);

            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', user as never);
            // Combined: view (user) + run (role) + hierarchical (run->view)
            expect(perms.canView).toBe(true);
            expect(perms.canRun).toBe(true);
            expect(perms.canEdit).toBe(false);
            expect(perms.canDelete).toBe(false);
        });

        it('should not match permissions for a different agent', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            mockAgentPermissions.push({
                AgentID: 'agent-2',  // Different agent
                UserID: 'user-2',
                RoleID: null,
                CanView: true,
                CanRun: true,
                CanEdit: true,
                CanDelete: true,
            });
            const user = createUser('user-2');

            // Rows for agent-2 never apply to agent-1, which has no rows of its own and so is
            // closed to everyone but its owner.
            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', user as never);
            expect(perms.canView).toBe(false);
            expect(perms.canRun).toBe(false);
        });

        it('should deny all when no matching user or role permissions exist for the agent', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            mockAgentPermissions.push({
                AgentID: 'agent-1',
                UserID: 'other-user',
                RoleID: null,
                CanView: true,
                CanRun: true,
                CanEdit: true,
                CanDelete: true,
            });
            const user = createUser('user-2');

            const perms = await AIAgentPermissionHelper.GetEffectivePermissions('agent-1', user as never);
            // Permissions exist for agent-1 but not for user-2, so no match found
            // No matching permissions = all false
            expect(perms.canView).toBe(false);
            expect(perms.canRun).toBe(false);
            expect(perms.canEdit).toBe(false);
            expect(perms.canDelete).toBe(false);
        });
    });

    describe('HasPermission', () => {
        it('should return true for owner with any permission', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'user-1' });
            const user = createUser('user-1');

            expect(await AIAgentPermissionHelper.HasPermission('agent-1', user as never, 'view')).toBe(true);
            expect(await AIAgentPermissionHelper.HasPermission('agent-1', user as never, 'run')).toBe(true);
            expect(await AIAgentPermissionHelper.HasPermission('agent-1', user as never, 'edit')).toBe(true);
            expect(await AIAgentPermissionHelper.HasPermission('agent-1', user as never, 'delete')).toBe(true);
        });

        it('should return false for delete when user only has edit permission', async () => {
            mockAgents.push({ ID: 'agent-1', OwnerUserID: 'owner-1' });
            mockAgentPermissions.push({
                AgentID: 'agent-1',
                UserID: 'user-2',
                RoleID: null,
                CanView: true,
                CanRun: true,
                CanEdit: true,
                CanDelete: false,
            });
            const user = createUser('user-2');

            expect(await AIAgentPermissionHelper.HasPermission('agent-1', user as never, 'delete')).toBe(false);
            expect(await AIAgentPermissionHelper.HasPermission('agent-1', user as never, 'edit')).toBe(true);
        });
    });

    // The filter the Find Best Agent / Find Candidate Agents actions and agent decision discovery
    // share. It moved here from the actions, and these tests moved with it.
    describe('FilterRunnableAgents', () => {
        /** A user with no roles, built from the mocked UserInfo class. */
        function userWithID(id: string): UserInfo {
            const user = new UserInfo();
            user.ID = id;
            return user;
        }

        function agent(id: string, status: MJAIAgentEntity['Status']): Pick<MJAIAgentEntity, 'ID' | 'Status'> {
            return { ID: id, Status: status };
        }

        /** A permission row giving `userId` only the listed rights on `agentId`. */
        function grant(agentId: string, userId: string, rights: { CanView?: boolean; CanRun?: boolean }): void {
            mockAgentPermissions.push({
                AgentID: agentId,
                Type: 'User',
                UserID: userId,
                RoleID: null,
                CanView: rights.CanView ?? false,
                CanRun: rights.CanRun ?? false,
                CanEdit: false,
                CanDelete: false,
            });
        }

        beforeEach(() => {
            mockAgents.push(
                { ID: 'agent-open', OwnerUserID: 'owner-1' },
                { ID: 'agent-runner', OwnerUserID: 'owner-1' },
                { ID: 'agent-viewer', OwnerUserID: 'owner-1' },
                { ID: 'agent-other', OwnerUserID: 'owner-1' },
                { ID: 'agent-inactive', OwnerUserID: 'owner-1' },
            );
            grant('agent-runner', 'user-2', { CanRun: true });
            grant('agent-viewer', 'user-2', { CanView: true });
            grant('agent-other', 'other-user', { CanRun: true });
            // agent-open and agent-inactive are open to every signed-in user through an Everyone row.
            for (const agentId of ['agent-open', 'agent-inactive']) {
                mockAgentPermissions.push({
                    AgentID: agentId, Type: 'Everyone', UserID: null, RoleID: null,
                    CanView: true, CanRun: true, CanEdit: false, CanDelete: false,
                });
            }
        });

        it('keeps the agents the user may run, Active only, in their original order', async () => {
            const agents = [
                agent('agent-runner', 'Active'),
                agent('agent-viewer', 'Active'),
                agent('agent-other', 'Active'),
                agent('agent-inactive', 'Disabled'),
                agent('agent-open', 'Active'),
            ];

            const runnable = await AIAgentPermissionHelper.FilterRunnableAgents(agents, userWithID('user-2'));

            // agent-viewer is view-only, agent-other is granted to someone else, agent-inactive is not Active.
            expect(runnable.map(a => a.ID)).toEqual(['agent-runner', 'agent-open']);
        });

        it('keeps inactive agents the user may run when includeInactive is set', async () => {
            const agents = [agent('agent-inactive', 'Disabled'), agent('agent-other', 'Active'), agent('agent-open', 'Pending')];

            const runnable = await AIAgentPermissionHelper.FilterRunnableAgents(agents, userWithID('user-2'), true);

            expect(runnable.map(a => a.ID)).toEqual(['agent-inactive', 'agent-open']);
        });

        it('checks the run permission, not view', async () => {
            const spy = vi.spyOn(AIAgentPermissionHelper, 'GetAccessibleAgents');
            const user = userWithID('user-2');

            await AIAgentPermissionHelper.FilterRunnableAgents([agent('agent-open', 'Active')], user);

            expect(spy).toHaveBeenCalledWith(user, 'run');
        });

        it('matches IDs whatever their case, and returns the objects it was given', async () => {
            const upper = agent('AGENT-OPEN', 'Active');

            const runnable = await AIAgentPermissionHelper.FilterRunnableAgents([upper], userWithID('user-2'));

            expect(runnable).toEqual([upper]);
            expect(runnable[0]).toBe(upper);
        });

        it('drops agents the engine does not know', async () => {
            const runnable = await AIAgentPermissionHelper.FilterRunnableAgents([agent('agent-unknown', 'Active')], userWithID('user-2'));

            expect(runnable).toEqual([]);
        });
    });

    describe('IsDirectlyDiscoverable', () => {
        it.each([
            ['a top-level agent', 'Top-Level', null, true],
            ['an agent invocable either way', 'Any', null, true],
            ['a Sub-Agent', 'Sub-Agent', null, false],
            ['a child agent', 'Top-Level', 'parent-1', false],
            ['a child Sub-Agent', 'Sub-Agent', 'parent-1', false],
        ] as const)('decides for %s', (_label, invocationMode, parentId, expected) => {
            expect(AIAgentPermissionHelper.IsDirectlyDiscoverable({ InvocationMode: invocationMode, ParentID: parentId })).toBe(expected);
        });
    });

    describe('Finding 308: parity with EvaluateAIAgentViewAccess in @memberjunction/core-entities', () => {
        it('agrees across root/derived, owner/non-owner, zero/non-zero ACL, and Delete->Edit->Run->View hierarchy', () => {
            const owner = createUser('u-owner', ['r-a']) as unknown as UserInfo;
            const grantee = createUser('u-grantee', ['r-team']) as unknown as UserInfo;
            const outsider = createUser('u-outsider', ['r-other']) as unknown as UserInfo;
            type ParityCase = {
                label: string;
                agent: { ID: string; OwnerUserID: string; BaseAgentID: string | null; IsRestricted: boolean };
                perms: AIAgentPermissionAccessRow[];
            };
            const cases: ParityCase[] = [
                {
                    label: 'root agent, 0 ACL rows',
                    agent: { ID: 'ag-1', OwnerUserID: 'u-owner', BaseAgentID: null, IsRestricted: false },
                    perms: [],
                },
                {
                    label: 'derived agent, 0 ACL rows',
                    agent: { ID: 'ag-2', OwnerUserID: 'u-owner', BaseAgentID: 'ag-root', IsRestricted: false },
                    perms: [],
                },
                {
                    label: 'root agent, user CanRun grant',
                    agent: { ID: 'ag-3', OwnerUserID: 'u-owner', BaseAgentID: null, IsRestricted: false },
                    perms: [{ AgentID: 'ag-3', Type: 'User', UserID: 'u-grantee', RoleID: null, CanView: false, CanRun: true, CanEdit: false, CanDelete: false }],
                },
                {
                    label: 'derived agent, role CanEdit grant',
                    agent: { ID: 'ag-4', OwnerUserID: 'u-owner', BaseAgentID: 'ag-root', IsRestricted: false },
                    perms: [{ AgentID: 'ag-4', Type: 'Role', UserID: null, RoleID: 'r-team', CanView: false, CanRun: false, CanEdit: true, CanDelete: false }],
                },
                {
                    label: 'root agent, Everyone CanView grant',
                    agent: { ID: 'ag-5', OwnerUserID: 'u-owner', BaseAgentID: null, IsRestricted: false },
                    perms: [{ AgentID: 'ag-5', Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: false, CanEdit: false, CanDelete: false }],
                },
            ];

            for (const c of cases) {
                for (const u of [owner, grantee, outsider]) {
                    const roleSet = new UUIDSet((u.UserRoles ?? []).map(r => r.RoleID));
                    const helperPerms = AIAgentPermissionHelper.ComputeEffectivePermissionsSync(
                        c.agent,
                        [c.agent],
                        c.perms as never,
                        u,
                        roleSet,
                    );
                    const graphCanView = EvaluateAIAgentViewAccess(c.agent, c.perms, u, roleSet);
                    expect(graphCanView, `${c.label} for ${u.ID}`).toBe(helperPerms.canView);
                }
            }
        });
    });
});
