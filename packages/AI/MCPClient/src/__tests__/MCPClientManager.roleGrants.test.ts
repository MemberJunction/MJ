/**
 * @fileoverview Role grants on an MCP server connection apply to a caller whose `UserInfo`
 * arrives without its roles loaded (a hand-built or API-key `UserInfo`): the roles are read from
 * `MJ: User Roles` before grants are matched.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    RunView,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { MCPClientManager } from '../MCPClientManager.js';

const CONNECTION_ID = '7a000000-0000-4000-8000-000000000001';
const ROLE_ID = '7b000000-0000-4000-8000-000000000001';
const CALLER_ID = '7c000000-0000-4000-8000-000000000001';
const SYSTEM_USER = new UserInfo(undefined, { ID: '7c000000-0000-4000-8000-0000000000ff', Name: 'System', Type: 'Owner', UserRoles: [] });

type CheckPermission = (
    connectionId: string,
    contextUser: UserInfo,
    permission: 'execute' | 'modify' | 'viewCredentials',
    provider?: IMetadataProvider,
) => Promise<boolean>;

function result(rows: object[], success = true): RunViewResult {
    return { Success: success, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: success ? '' : 'read refused', UserViewRunID: '' };
}

/** Answers the permission read with one role grant, and the role read with `roleRows`. */
function stubReads(roleRows: object[] | null): ReturnType<typeof vi.spyOn> {
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    return vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
        if (params.EntityName === 'MJ: MCP Server Connection Permissions') {
            return result([{ ID: 'p1', MCPServerConnectionID: CONNECTION_ID, Type: 'Role', UserID: null, RoleID: ROLE_ID, CanExecute: true, CanModify: false, CanViewCredentials: false }]);
        }
        if (params.EntityName === 'MJ: User Roles') {
            return roleRows ? result(roleRows) : result([], false);
        }
        return result([]);
    });
}

function caller(roleIds: string[]): UserInfo {
    return new UserInfo(undefined, {
        ID: CALLER_ID,
        Name: 'Caller',
        Type: 'User',
        UserRoles: roleIds.map((id) => ({ UserID: CALLER_ID, RoleID: id })),
    });
}

function checkPermission(user: UserInfo): Promise<boolean> {
    const manager = new MCPClientManager() as unknown as { checkPermission: CheckPermission };
    return manager.checkPermission(CONNECTION_ID, user, 'execute', {} as IMetadataProvider);
}

describe('MCPClientManager.checkPermission role grants', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('applies a role grant when the caller arrives without roles loaded and holds the role', async () => {
        const spy = stubReads([{ RoleID: ROLE_ID }]);

        expect(await checkPermission(caller([]))).toBe(true);

        const roleRead = spy.mock.calls.map((c) => c[0] as RunViewParams).find((p) => p.EntityName === 'MJ: User Roles');
        expect(roleRead?.ExtraFilter).toBe(`UserID = '${CALLER_ID}'`);
    });

    it('uses the roles already on the caller without reading them again', async () => {
        const spy = stubReads([]);

        expect(await checkPermission(caller([ROLE_ID]))).toBe(true);
        expect(spy.mock.calls.some((c) => (c[0] as RunViewParams).EntityName === 'MJ: User Roles')).toBe(false);
    });

    it('does not apply the role grant when the caller does not hold the role', async () => {
        stubReads([{ RoleID: '7b000000-0000-4000-8000-000000000099' }]);

        expect(await checkPermission(caller([]))).toBe(false);
    });

    it('does not apply role grants when the role read fails', async () => {
        stubReads(null);

        expect(await checkPermission(caller([]))).toBe(false);
    });
});
