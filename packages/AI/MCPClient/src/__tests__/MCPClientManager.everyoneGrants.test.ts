/**
 * @fileoverview An `Everyone` grant on an MCP server connection applies to every signed-in user
 * but never to an anonymous principal: the anonymous user, a magic-link guest or a widget guest.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    ANONYMOUS_USER_ID,
    RunView,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { MCPClientManager } from '../MCPClientManager.js';

const CONNECTION_ID = '7a000000-0000-4000-8000-000000000002';
const SYSTEM_USER = new UserInfo(undefined, { ID: '7c000000-0000-4000-8000-0000000000ff', Name: 'System', Type: 'Owner', UserRoles: [] });

type CheckPermission = (
    connectionId: string,
    contextUser: UserInfo,
    permission: 'execute' | 'modify' | 'viewCredentials',
    provider?: IMetadataProvider,
) => Promise<boolean>;

function result(rows: object[]): RunViewResult {
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
}

/** Answers the permission read with a single Everyone grant that allows execution. */
function stubEveryoneGrant(): void {
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) =>
        params.EntityName === 'MJ: MCP Server Connection Permissions'
            ? result([{ ID: 'p1', MCPServerConnectionID: CONNECTION_ID, Type: 'Everyone', UserID: null, RoleID: null, CanExecute: true, CanModify: false, CanViewCredentials: false }])
            : result([]),
    );
}

function user(id: string): UserInfo {
    return new UserInfo(undefined, { ID: id, Name: 'Caller', Type: 'User', UserRoles: [] });
}

function canExecute(caller: UserInfo): Promise<boolean> {
    const manager = new MCPClientManager() as unknown as { checkPermission: CheckPermission };
    return manager.checkPermission(CONNECTION_ID, caller, 'execute', {} as IMetadataProvider);
}

describe('MCPClientManager.checkPermission Everyone grants', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('applies an Everyone grant to a signed-in user', async () => {
        stubEveryoneGrant();

        expect(await canExecute(user('7c000000-0000-4000-8000-000000000002'))).toBe(true);
    });

    it('does not apply an Everyone grant to the anonymous user', async () => {
        stubEveryoneGrant();

        expect(await canExecute(user(ANONYMOUS_USER_ID))).toBe(false);
    });

    it('does not apply an Everyone grant to a magic-link guest', async () => {
        stubEveryoneGrant();
        const guest = user('7c000000-0000-4000-8000-000000000003');
        guest.IsMagicLinkAnonymous = true;

        expect(await canExecute(guest)).toBe(false);
    });
});
