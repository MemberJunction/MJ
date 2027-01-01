import type { MJAIAgentPermissionEntity } from '@memberjunction/core-entities';

/**
 * Who a permission row grants access to, as the agent and skill permission panels present it.
 * - `user` — one named user.
 * - `role` — every member of one role.
 * - `everyone` — every signed-in user; anonymous and guest sessions are never included.
 */
export type PermissionGrantType = 'user' | 'role' | 'everyone';

/** The `Type` column shared by `MJ: AI Agent Permissions` and `MJ: AI Skill Permissions`. */
export type PermissionRowType = MJAIAgentPermissionEntity['Type'];

/** The grantee fields a permission row carries, on both agent and skill permission entities. */
export interface PermissionGranteeFields {
    Type: PermissionRowType;
    UserID: string | null;
    RoleID: string | null;
}

/** The grantee fields of a loaded row, where `Type` may be missing when the column was not read. */
export interface LoadedPermissionGrantee {
    Type?: PermissionRowType | null;
    UserID: string | null;
    RoleID: string | null;
}

/** Display name for an `Everyone` grant in a permissions list. */
export const EVERYONE_GRANTEE_NAME = 'Everyone (all signed-in users)';

/** Maps a panel grant type onto the row's `Type` column value. */
export function PermissionTypeForGrant(grantType: PermissionGrantType): PermissionRowType {
    switch (grantType) {
        case 'user':
            return 'User';
        case 'role':
            return 'Role';
        case 'everyone':
            return 'Everyone';
    }
}

/**
 * Reads which kind of grantee a loaded row names. `Type` decides; a row whose `Type` was not
 * loaded falls back to whichever of `UserID` / `RoleID` is set.
 */
export function GrantTypeOfPermission(row: LoadedPermissionGrantee): PermissionGrantType {
    if (row.Type === 'Everyone') {
        return 'everyone';
    }
    if (row.Type === 'User' || (row.Type == null && row.UserID)) {
        return 'user';
    }
    return 'role';
}

/**
 * Writes the grantee onto a permission entity: sets `Type` explicitly and clears whichever ID the
 * grant type does not use, so the row always satisfies the one-grantee-per-type rule.
 * @param entity - The agent or skill permission entity being saved.
 * @param grantType - Who the row grants access to.
 * @param granteeId - The user or role ID; ignored for `everyone`.
 */
export function ApplyPermissionGrantee(entity: PermissionGranteeFields, grantType: PermissionGrantType, granteeId: string | null): void {
    entity.Type = PermissionTypeForGrant(grantType);
    entity.UserID = grantType === 'user' ? granteeId : null;
    entity.RoleID = grantType === 'role' ? granteeId : null;
}

/** The user or role a displayed row names, or `null` for an `Everyone` row. */
export function GranteeIdOf(row: { GrantType: PermissionGrantType; UserID: string | null; RoleID: string | null }): string | null {
    switch (row.GrantType) {
        case 'user':
            return row.UserID;
        case 'role':
            return row.RoleID;
        case 'everyone':
            return null;
    }
}

/** True when one of the rows is an `Everyone` grant that allows at least viewing. */
export function HasEveryoneGrant(rows: readonly { GrantType: PermissionGrantType; EffectiveCanView: boolean }[]): boolean {
    return rows.some((row) => row.GrantType === 'everyone' && row.EffectiveCanView);
}

/** Display label for the grantee type column of a permissions list. */
export function DescribeGrantType(grantType: PermissionGrantType): string {
    switch (grantType) {
        case 'user':
            return 'User';
        case 'role':
            return 'Role';
        case 'everyone':
            return 'All signed-in users';
    }
}
