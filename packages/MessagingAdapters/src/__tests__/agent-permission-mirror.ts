/**
 * Test helper: computes effective agent permissions from an in-memory agent and permission
 * catalog using the same rules as `AIAgentPermissionHelper.GetEffectivePermissions` on this
 * release line (owner has full access; no permission rows means anyone may view and run;
 * otherwise matching user/role rows are OR-ed with Delete → Edit → Run → View implication).
 */
export interface MirroredPermissions {
    canView: boolean;
    canRun: boolean;
    canEdit: boolean;
    canDelete: boolean;
    isOwner: boolean;
}

type Row = Record<string, unknown>;
type UserLike = { ID: string; UserRoles?: Array<{ RoleID: string }> };

const same = (a: unknown, b: unknown): boolean =>
    typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

export function MirrorEffectivePermissions(agent: Row, permissions: Row[], user: UserLike): MirroredPermissions {
    if (same(agent['OwnerUserID'], user.ID)) {
        return { canView: true, canRun: true, canEdit: true, canDelete: true, isOwner: true };
    }
    const rows = permissions.filter(p => same(p['AgentID'], agent['ID']));
    if (rows.length === 0) {
        return { canView: true, canRun: true, canEdit: false, canDelete: false, isOwner: false };
    }
    const roleIds = (user.UserRoles ?? []).map(r => r.RoleID);
    const matching = rows.filter(p => same(p['UserID'], user.ID) || roleIds.some(r => same(r, p['RoleID'])));
    const has = (field: string): boolean => matching.some(p => p[field] === true);
    const canDelete = has('CanDelete');
    const canEdit = canDelete || has('CanEdit');
    const canRun = canEdit || has('CanRun');
    const canView = canRun || has('CanView');
    return { canView, canRun, canEdit, canDelete, isOwner: false };
}
