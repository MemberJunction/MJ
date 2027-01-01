import {
    BaseEntity,
    IEntityDataProvider,
    IsOwnerOrSystemUser,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    AsMetadataProvider,
    RefusePermissionMutation,
    RefusePermissionMutationWithMessage,
    ThreeWayGranteeType,
} from './permissionEntityGuards';

/**
 * Write rules for the permission rows of records that have no owner column — MCP server
 * connections and file storage accounts. On these records, holding the management flag
 * (`CanModify` / `CanWrite`) through your own user or one of your roles is what lets you manage
 * the record's grants, so the rules keep a manager from handing out more than they hold:
 *
 * - A row saved by a manager may only switch on flags the manager holds themselves.
 * - A row being changed or deleted may only carry flags the manager holds, so a manager cannot
 *   take away or rewrite a grant wider than their own.
 * - `Everyone` rows reach every user, so only an Owner or the system user may create, change or
 *   delete one.
 *
 * Owners and the system user are not limited by these rules.
 */

/** Describes one grant-based permission entity. */
export interface GrantBasedPermissionConfig<TFlag extends string> {
    /** The permission entity, e.g. `MJ: MCP Server Connection Permissions`. */
    PermissionEntityName: string;
    /** The column naming the parent record, e.g. `MCPServerConnectionID`. */
    ParentIDColumn: string;
    /** The flag that lets its holder manage the parent's grants. */
    ManageFlag: TFlag;
    /** Every privilege flag the permission entity carries. */
    GrantFlags: readonly TFlag[];
}

/** The grantee and privilege flags of one permission row. */
export type GrantRowState<TFlag extends string> = {
    Type: ThreeWayGranteeType | null;
    UserID: string | null;
    RoleID: string | null;
} & { [K in TFlag]: boolean };

/** A stored permission row, as read back from the database. */
type StoredGrantRow<TFlag extends string> = GrantRowState<TFlag> & { ID: string };

/** The members of a permission entity this guard reads. */
export type GrantBasedPermissionRecord<TFlag extends string> = BaseEntity & GrantRowState<TFlag> & { ID: string };

/** What the caller holds on one parent record. */
interface CallerParentAccess<TFlag extends string> {
    IsManager: boolean;
    HeldFlags: ReadonlySet<TFlag>;
    StoredRows: StoredGrantRow<TFlag>[];
}

/** Copies the grantee and flag values out of a permission row. */
export function SnapshotGrantRow<TFlag extends string>(
    row: GrantRowState<TFlag>,
    flags: readonly TFlag[],
): GrantRowState<TFlag> {
    const snapshot = { Type: row.Type, UserID: row.UserID, RoleID: row.RoleID } as GrantRowState<TFlag>;
    for (const flag of flags) {
        (snapshot as Record<TFlag, boolean>)[flag] = row[flag] === true;
    }
    return snapshot;
}

/** Reads every permission row on the parent as the system user, or null when it cannot. */
async function loadParentGrantRows<TFlag extends string>(
    provider: IEntityDataProvider,
    config: GrantBasedPermissionConfig<TFlag>,
    parentId: string,
): Promise<StoredGrantRow<TFlag>[] | null> {
    const md = AsMetadataProvider(provider);
    if (!md) return null;
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
    if (!systemUser) return null;

    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<StoredGrantRow<TFlag>>(
        {
            EntityName: config.PermissionEntityName,
            ExtraFilter: `${config.ParentIDColumn} = '${EscapeSQLString(parentId)}'`,
            Fields: ['ID', 'Type', 'UserID', 'RoleID', ...config.GrantFlags],
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        systemUser,
    );
    return res.Success && Array.isArray(res.Results) ? res.Results : null;
}

/** True when the row grants to this user directly or to one of their roles. */
function rowNamesCaller<TFlag extends string>(row: GrantRowState<TFlag>, user: UserInfo, roleIds: UUIDSet): boolean {
    return (row.UserID != null && UUIDsEqual(row.UserID, user.ID)) || (row.RoleID != null && roleIds.Has(row.RoleID));
}

/**
 * Works out what the caller holds on the parent. Management needs the flag through the caller's
 * own user or one of their roles; the flags they hold also include what an `Everyone` row gives,
 * since everybody holds those already.
 */
function summarizeCallerAccess<TFlag extends string>(
    rows: StoredGrantRow<TFlag>[],
    config: GrantBasedPermissionConfig<TFlag>,
    user: UserInfo,
): CallerParentAccess<TFlag> {
    const roleIds = new UUIDSet(
        (user.UserRoles ?? []).map((r) => r.RoleID).filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
    );
    const held = new Set<TFlag>();
    let isManager = false;
    for (const row of rows) {
        const namesCaller = rowNamesCaller(row, user, roleIds);
        if (!namesCaller && row.Type !== 'Everyone') continue;
        if (namesCaller && row[config.ManageFlag] === true) isManager = true;
        for (const flag of config.GrantFlags) {
            if (row[flag] === true) held.add(flag);
        }
    }
    return { IsManager: isManager, HeldFlags: held, StoredRows: rows };
}

/** The first flag `row` switches on that the caller does not hold, or null. */
function firstUnheldFlag<TFlag extends string>(
    row: GrantRowState<TFlag>,
    flags: readonly TFlag[],
    held: ReadonlySet<TFlag>,
): TFlag | null {
    return flags.find((flag) => row[flag] === true && !held.has(flag)) ?? null;
}

/** The refusal for a manager's row, or null when every row is within what they hold. */
function managerRowRefusal<TFlag extends string>(
    rows: GrantRowState<TFlag>[],
    flags: readonly TFlag[],
    held: ReadonlySet<TFlag>,
): string | null {
    for (const row of rows) {
        if (row.Type === 'Everyone') {
            return 'Only an Owner may create, change or delete an access grant for Everyone.';
        }
        const unheld = firstUnheldFlag(row, flags, held);
        if (unheld) {
            return `You can only grant or change access you hold yourself; you do not hold ${unheld} on this resource.`;
        }
    }
    return null;
}

/**
 * The rows a write touches: the new values on create, the stored and the new values on update,
 * the stored values on delete. Null when a saved row cannot be found among the parent's rows.
 */
function rowsTouchedByWrite<TFlag extends string>(
    entity: GrantBasedPermissionRecord<TFlag>,
    config: GrantBasedPermissionConfig<TFlag>,
    access: CallerParentAccess<TFlag>,
    op: 'create' | 'update' | 'delete',
): GrantRowState<TFlag>[] | null {
    const current = SnapshotGrantRow(entity, config.GrantFlags);
    if (op === 'create') {
        return [current];
    }
    const stored = access.StoredRows.find((r) => UUIDsEqual(r.ID, entity.ID));
    if (!stored) {
        return null;
    }
    return op === 'update' ? [stored, current] : [stored];
}

/**
 * Decides whether the entity's user may create, update or delete this grant-based permission row,
 * recording the refusal on the entity when not. The parent reference must already be known to be
 * unchanged (see `IsPermissionParentReassigned`).
 */
export async function AuthorizeGrantBasedPermissionWrite<TFlag extends string>(
    entity: GrantBasedPermissionRecord<TFlag>,
    config: GrantBasedPermissionConfig<TFlag>,
    parentId: string | null | undefined,
    op: 'create' | 'update' | 'delete',
): Promise<boolean> {
    const user = entity.ContextCurrentUser;
    if (!user) return RefusePermissionMutation(entity, op);
    if (IsOwnerOrSystemUser(user)) return true;
    if (!parentId) return RefusePermissionMutation(entity, op);

    const rows = await loadParentGrantRows(entity.ProviderToUse, config, parentId);
    if (!rows) return RefusePermissionMutation(entity, op);
    const access = summarizeCallerAccess(rows, config, user);
    if (!access.IsManager) return RefusePermissionMutation(entity, op);

    const touched = rowsTouchedByWrite(entity, config, access, op);
    if (!touched) return RefusePermissionMutation(entity, op);
    const refusal = managerRowRefusal(touched, config.GrantFlags, access.HeldFlags);
    return refusal ? RefusePermissionMutationWithMessage(entity, op, refusal) : true;
}
