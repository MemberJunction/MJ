import type { EntityPermissionInfo, RoleInfo } from '@memberjunction/core';
import { IndexByUUID } from '@memberjunction/global';

/** The four CRUD operations an `MJ: Entity Permissions` row speaks to. */
export type EntityPermissionOperation = 'Create' | 'Read' | 'Update' | 'Delete';

/**
 * What one row says about one operation.
 * - `allowed` — an Allow row with the flag set: the role is granted the operation.
 * - `not-granted` — an Allow row with the flag clear: this row grants nothing for it.
 * - `denied` — a Deny row with the flag set: the role is refused the operation, overriding
 *   Allow rows from any of the user's roles.
 * - `not-denied` — a Deny row with the flag clear: this row has no effect on the operation.
 */
export type EntityPermissionCellState = 'allowed' | 'not-granted' | 'denied' | 'not-denied';

/** One matrix cell: its state plus the icon and accessible text to show for it. */
export interface EntityPermissionCell {
    Operation: EntityPermissionOperation;
    State: EntityPermissionCellState;
    /** Font Awesome classes for the cell icon. */
    Icon: string;
    /** Screen-reader and tooltip text, e.g. "Delete denied". */
    Label: string;
}

/** A row-level security filter attached to an Allow row. */
export interface EntityPermissionRlsBadge {
    Code: 'R' | 'C' | 'U' | 'D';
    Title: string;
}

/** One matrix row, ready to render. */
export interface EntityPermissionMatrixRow {
    Key: string;
    RoleName: string;
    IsDeny: boolean;
    Cells: EntityPermissionCell[];
    /** Filters on an Allow row. Empty for Deny rows, which row-level security does not read. */
    RlsBadges: EntityPermissionRlsBadge[];
}

/** The `EntityPermissionInfo` members the matrix reads. */
export type MatrixPermission = Pick<
    EntityPermissionInfo,
    | 'ID' | 'RoleID' | 'IsDeny' | 'CanCreate' | 'CanRead' | 'CanUpdate' | 'CanDelete'
    | 'ReadRLSFilterID' | 'CreateRLSFilterID' | 'UpdateRLSFilterID' | 'DeleteRLSFilterID'
>;

/** The members that decide a cell's state. */
type CellSource = Pick<MatrixPermission, 'IsDeny' | 'CanCreate' | 'CanRead' | 'CanUpdate' | 'CanDelete'>;

const OPERATIONS: readonly EntityPermissionOperation[] = ['Create', 'Read', 'Update', 'Delete'];

const CELL_LOOK: Record<EntityPermissionCellState, { Icon: string; Suffix: string }> = {
    'allowed': { Icon: 'fa-solid fa-check', Suffix: 'allowed' },
    'not-granted': { Icon: 'fa-solid fa-xmark', Suffix: 'not granted' },
    'denied': { Icon: 'fa-solid fa-ban', Suffix: 'denied' },
    'not-denied': { Icon: 'fa-solid fa-minus', Suffix: 'not affected by this Deny row' },
};

/** Reads the `Can<Operation>` flag for one operation. */
function flagFor(perm: CellSource, operation: EntityPermissionOperation): boolean {
    switch (operation) {
        case 'Create': return perm.CanCreate === true;
        case 'Read': return perm.CanRead === true;
        case 'Update': return perm.CanUpdate === true;
        case 'Delete': return perm.CanDelete === true;
    }
}

/** Describes one cell; on a Deny row a set flag means "refused", never "granted". */
export function DescribeEntityPermissionCell(perm: CellSource, operation: EntityPermissionOperation): EntityPermissionCell {
    const set = flagFor(perm, operation);
    const state: EntityPermissionCellState = perm.IsDeny
        ? (set ? 'denied' : 'not-denied')
        : (set ? 'allowed' : 'not-granted');
    const look = CELL_LOOK[state];
    return { Operation: operation, State: state, Icon: look.Icon, Label: `${operation} ${look.Suffix}` };
}

function rlsBadgesFor(perm: MatrixPermission): EntityPermissionRlsBadge[] {
    if (perm.IsDeny) {
        return [];
    }
    const candidates: Array<[string | null, EntityPermissionRlsBadge]> = [
        [perm.ReadRLSFilterID, { Code: 'R', Title: 'Read RLS' }],
        [perm.CreateRLSFilterID, { Code: 'C', Title: 'Create RLS' }],
        [perm.UpdateRLSFilterID, { Code: 'U', Title: 'Update RLS' }],
        [perm.DeleteRLSFilterID, { Code: 'D', Title: 'Delete RLS' }],
    ];
    return candidates.filter(([filterId]) => Boolean(filterId)).map(([, badge]) => badge);
}

/** Builds the Security-matrix rows for an entity's permission rows. */
export function BuildEntityPermissionMatrixRows(
    permissions: readonly MatrixPermission[],
    roles: readonly Pick<RoleInfo, 'ID' | 'Name'>[],
): EntityPermissionMatrixRow[] {
    const rolesByID = IndexByUUID(roles);
    return permissions.map((perm, index) => ({
        Key: perm.ID || `row-${index}`,
        RoleName: (perm.RoleID && rolesByID.Get(perm.RoleID)?.Name) || 'Unknown',
        IsDeny: perm.IsDeny === true,
        Cells: OPERATIONS.map((operation) => DescribeEntityPermissionCell(perm, operation)),
        RlsBadges: rlsBadgesFor(perm),
    }));
}
