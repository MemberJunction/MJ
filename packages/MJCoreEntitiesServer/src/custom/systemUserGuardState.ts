/**
 * @fileoverview What the system-user field-access guards read from the DATABASE, the lock that makes
 * them judge one write at a time, and the rule that keeps two guarded writes out of one transaction group.
 *
 * The guards on `MJ: User Roles` and `MJ: Entity Field Permissions` judge one write against the
 * state before it. Two cached inputs can make that state stale:
 *
 * - the system user's roles in `UserCache`, which refreshes on a debounce after a role save;
 * - field rules on loaded metadata, which refreshes after the rule save.
 *
 * Two quick saves (assign a role to the system user, then put a `Deny` on that role) each passed
 * against the cached state the other had not reached yet. So the guards read the system user's
 * roles and the relevant rules here, straight from the database, with the cache bypassed. Inside a
 * database transaction those reads see the transaction's own earlier writes.
 *
 * A read alone cannot see a write another request has not committed yet. So a guarded write takes a
 * database advisory lock before its check and holds it until its transaction ends
 * ({@link RunSerializedSystemUserGuardWrite}).
 *
 * A transaction group is different: its items are checked when they enrol and written together at
 * submit. Two rules follow from that:
 *
 * - No read can see the group's other items, so two guarded writes in one group that concern the
 *   system user are refused ({@link GuardedTransactionGroupRefusal}); each one saved on its own is
 *   checked against the state the other left.
 * - Another request can write between enrolment and submit, so the check runs again at submit, under
 *   the lock and inside the group's transaction ({@link QueuedSystemUserGuardCheck}). The check at
 *   enrolment only reports a refusal earlier.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import {
    BaseEntityResult,
    DatabasePlatform,
    EntityTransactionScope,
    ExecuteSQLOptions,
    FieldPermissionRuleForRole,
    IMetadataProvider,
    IRunViewProvider,
    RunInEntityTransaction,
    RunView,
    UserInfo,
    UserRoleInfo,
} from '@memberjunction/core';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    FindSystemUserFieldAccessViolations,
    SystemUserFieldAccessViolation,
    UserCache,
} from '@memberjunction/generic-database-provider';
import { IsRestrictingFieldRuleAnyCase } from './fieldPermissionAccess';

/** Database advisory lock resource shared by system-user field-security guards across server processes. */
export const SYSTEM_USER_FIELD_SECURITY_LOCK_RESOURCE = 'mj_system_user_field_security_guard';

/** Error raised when acquiring the cross-process system-user guard advisory lock fails. */
export class SystemUserGuardLockError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'SystemUserGuardLockError';
    }
}

interface TransactionalSqlProvider {
    ExecuteSQL<T>(
        query: string,
        parameters?: Array<string | number | boolean | Date | null | undefined>,
        options?: ExecuteSQLOptions,
        contextUser?: UserInfo,
    ): Promise<Array<T>>;
    SupportsEntityTransactions: true;
    BeginEntityTransaction: () => Promise<EntityTransactionScope>;
    /** Set while the calling async flow is inside a transaction that this provider has open. */
    TransactionScopeCacheKey?: string | null;
    PlatformKey?: DatabasePlatform;
    BuildParameterPlaceholder?: (index: number) => string;
}

/** The providers and the user a guarded write runs with. Every entity object has them. */
type GuardedWriteContext = {
    ProviderToUse?: unknown;
    RunViewProviderToUse?: unknown;
    ContextCurrentUser?: UserInfo | null;
};

interface LockResultRow {
    LockResult?: number | string | null;
}

/** Chain owner for guarded writes whose provider has no transactional SQL. */
const PROCESS_CHAIN_OWNER: object = {};

/** The owners whose chain the current async flow already holds. */
const heldGuardChains = new AsyncLocalStorage<ReadonlySet<object>>();

/** Tail of each owner's queue of guarded writes. */
const guardChains = new WeakMap<object, Promise<void>>();

/** Raised inside the guard transaction to roll it back when the guarded write reports failure. */
class GuardedWriteFailed extends Error {}

function isTransactionalSqlProvider(candidate: unknown): candidate is TransactionalSqlProvider {
    if (!candidate || typeof candidate !== 'object') {
        return false;
    }
    return (
        typeof Reflect.get(candidate, 'ExecuteSQL') === 'function' &&
        Reflect.get(candidate, 'SupportsEntityTransactions') === true &&
        typeof Reflect.get(candidate, 'BeginEntityTransaction') === 'function'
    );
}

function resolveTransactionalSqlProvider(
    providerToUse: unknown,
    runViewProviderToUse: unknown,
): TransactionalSqlProvider | null {
    if (isTransactionalSqlProvider(providerToUse)) {
        return providerToUse;
    }
    if (isTransactionalSqlProvider(runViewProviderToUse)) {
        return runViewProviderToUse;
    }
    return null;
}

/** Runs guarded writes that share `owner` one at a time. A write nested inside another runs at once. */
async function withInProcessGuardMutex(owner: object, work: () => Promise<boolean>): Promise<boolean> {
    const held = heldGuardChains.getStore();
    if (held?.has(owner)) {
        return work();
    }
    const previous = guardChains.get(owner);
    let release!: () => void;
    guardChains.set(owner, new Promise<void>((resolve) => {
        release = resolve;
    }));
    await previous;
    try {
        return await heldGuardChains.run(new Set([...(held ?? []), owner]), work);
    } finally {
        release();
    }
}

async function acquireSystemUserGuardAdvisoryLock(
    sqlProvider: TransactionalSqlProvider,
    contextUser?: UserInfo | null,
): Promise<void> {
    const isPg = sqlProvider.PlatformKey === 'postgresql';
    const p0 =
        typeof sqlProvider.BuildParameterPlaceholder === 'function'
            ? sqlProvider.BuildParameterPlaceholder(0)
            : isPg
              ? '$1'
              : '@p0';
    const user = contextUser ?? CachedSystemUser() ?? undefined;

    try {
        if (isPg) {
            await sqlProvider.ExecuteSQL<LockResultRow>(
                `SELECT pg_advisory_xact_lock(hashtextextended(${p0}, 0))`,
                [SYSTEM_USER_FIELD_SECURITY_LOCK_RESOURCE],
                { isMutation: false, ignoreLogging: true },
                user,
            );
            return;
        }

        const lockSql =
            `DECLARE @lockResult INT; ` +
            `EXEC @lockResult = sp_getapplock @Resource = ${p0}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 10000; ` +
            `SELECT @lockResult AS LockResult;`;
        const rows = await sqlProvider.ExecuteSQL<LockResultRow>(
            lockSql,
            [SYSTEM_USER_FIELD_SECURITY_LOCK_RESOURCE],
            { isMutation: false, ignoreLogging: true },
            user,
        );
        if (!Array.isArray(rows) || rows.length === 0 || rows[0]?.LockResult == null) {
            throw new SystemUserGuardLockError(
                `Failed to acquire system-user field-security advisory lock '${SYSTEM_USER_FIELD_SECURITY_LOCK_RESOURCE}' (sp_getapplock returned no LockResult).`,
            );
        }
        const code = Number(rows[0].LockResult);
        if (!Number.isFinite(code) || code < 0) {
            throw new SystemUserGuardLockError(
                `Failed to acquire system-user field-security advisory lock '${SYSTEM_USER_FIELD_SECURITY_LOCK_RESOURCE}' (sp_getapplock returned ${code}).`,
            );
        }
    } catch (e) {
        if (e instanceof SystemUserGuardLockError) {
            throw e;
        }
        const detail = e instanceof Error ? e.message : String(e);
        throw new SystemUserGuardLockError(
            `Failed to acquire system-user field-security advisory lock '${SYSTEM_USER_FIELD_SECURITY_LOCK_RESOURCE}': ${detail}`,
            { cause: e },
        );
    }
}

/** Runs `work` in a transaction that holds the advisory lock, and rolls it back when `work` returns false. */
async function runUnderAdvisoryLock(
    sqlProvider: TransactionalSqlProvider,
    contextUser: UserInfo | null | undefined,
    work: () => Promise<boolean>,
): Promise<boolean> {
    try {
        return await RunInEntityTransaction(sqlProvider, async () => {
            await acquireSystemUserGuardAdvisoryLock(sqlProvider, contextUser);
            if (!(await work())) {
                throw new GuardedWriteFailed();
            }
            return true;
        });
    } catch (e) {
        if (e instanceof GuardedWriteFailed) {
            return false;
        }
        throw e;
    }
}

/**
 * Serializes a standalone system-user-sensitive check-and-write.
 *
 * A transaction-scoped database advisory lock, held until the outermost commit, excludes every other
 * transaction in this and other server processes. The lock is re-entrant for its own transaction, so
 * writes that share one provider also queue in process. That queue is per provider: a queue shared by
 * several providers could block a transaction that holds the database lock. Writes with no
 * transactional SQL provider share one process-wide queue.
 *
 * @returns what `work` returns; when it returns false, its transaction is rolled back
 */
export async function RunSerializedSystemUserGuardWrite(
    providers: GuardedWriteContext,
    work: () => Promise<boolean>,
): Promise<boolean> {
    const sqlProvider = resolveTransactionalSqlProvider(providers.ProviderToUse, providers.RunViewProviderToUse);
    if (!sqlProvider) {
        return withInProcessGuardMutex(PROCESS_CHAIN_OWNER, work);
    }
    return withInProcessGuardMutex(sqlProvider, () => runUnderAdvisoryLock(sqlProvider, providers.ContextCurrentUser, work));
}

/**
 * Takes the advisory lock in the transaction the calling flow is inside, which holds it until it ends.
 * Throws outside a transaction, where the lock would end with its own statement and protect nothing.
 */
async function lockInOpenTransaction(context: GuardedWriteContext): Promise<void> {
    const sqlProvider = resolveTransactionalSqlProvider(context.ProviderToUse, context.RunViewProviderToUse);
    if (!sqlProvider?.TransactionScopeCacheKey) {
        throw new SystemUserGuardLockError(
            `Failed to acquire system-user field-security advisory lock '${SYSTEM_USER_FIELD_SECURITY_LOCK_RESOURCE}' ` +
            "(no open transaction on this record's provider). Create the transaction group and the record from the same provider.",
        );
    }
    await acquireSystemUserGuardAdvisoryLock(sqlProvider, context.ContextCurrentUser);
}

/** The transaction-group rule for one write: why it may not be in its group, given whether it concerns the system user. */
export type GuardedGroupRule = (concernsSystemUser: boolean) => string | null;

/** A guarded write queued into a transaction group, as its check at submit needs it. */
export type QueuedGuardedWrite = {
    Entity: GuardedWriteContext;
    /** The queued write's result, which receives the reason for a refusal. */
    Result: BaseEntityResult;
    /** The write's reserved place in its group. */
    Place: PendingGuardedGroupWrite | null;
    /** Why the write, with the values it was queued with, is refused on what is stored now; null when it is allowed. */
    RejectionReason: (groupRule: GuardedGroupRule) => Promise<string | null>;
    /** The refusal for a write that could not be checked. */
    UnverifiableReason: (error: unknown) => string;
};

/**
 * The check a guarded write runs when its transaction group is submitted, for the entity to return
 * from `BaseEntity.PrepareQueuedWriteCheck()`.
 *
 * It takes the advisory lock in the group's own transaction, which holds it until the group commits or
 * rolls back, and then applies the guard to what is stored. So of two groups submitted at once, the
 * second waits for the first and is judged on what the first one wrote.
 *
 * A refusal rejects the group. When the lock is not granted or a read fails, the error is thrown, which
 * fails the group without running its other checks. The write's result carries the reason in both cases.
 */
export function QueuedSystemUserGuardCheck(write: QueuedGuardedWrite): () => Promise<boolean> {
    const refuse = (reason: string): false => {
        write.Result.Success = false;
        write.Result.Message = reason;
        write.Result.EndedAt = new Date();
        return false;
    };
    return async () => {
        if (!CachedSystemUser()) {
            return true;
        }
        try {
            await lockInOpenTransaction(write.Entity);
            const reason = await write.RejectionReason((concernsSystemUser) =>
                GuardedTransactionGroupRefusal(write.Place?.Group, concernsSystemUser, write.Place)
            );
            return reason ? refuse(reason) : true;
        } catch (e) {
            refuse(write.UnverifiableReason(e));
            throw e;
        }
    };
}

/** A stored field rule with the field it is bound to. */
type StoredFieldRule = FieldPermissionRuleForRole & { EntityFieldID: string };

/** The cached system user, or null when the cache is cold. */
export function CachedSystemUser(): UserInfo | null {
    return UserCache.Instance?.GetSystemUser?.() ?? null;
}

/** Whether `userID` names the system user. False on a cold cache or a missing ID. */
export function IsSystemUserID(userID: string | null | undefined): boolean {
    const systemUser = CachedSystemUser();
    return !!systemUser && !!userID && UUIDsEqual(systemUser.ID, userID);
}

/**
 * The system user with its role set as stored in the database now, not as cached. Null when no
 * system user resolves (a cold cache, where the guards stand down and the startup sweep is the
 * backstop). Throws when the read fails, so a guard can refuse rather than permit unchecked.
 */
export async function LoadStoredSystemUser(runViewProvider: IRunViewProvider | null | undefined): Promise<UserInfo | null> {
    const cached = CachedSystemUser();
    if (!cached) {
        return null;
    }
    const rows = await readRows<{ RoleID: string; Role: string | null }>(runViewProvider, {
        EntityName: 'MJ: User Roles',
        ExtraFilter: `UserID = '${cached.ID}'`,
        Fields: ['RoleID', 'Role'],
    });
    const userRoles = rows.map((r) => new UserRoleInfo({ UserID: cached.ID, RoleID: r.RoleID, Role: r.Role }));
    return new UserInfo(undefined, { ...cached, UserRoles: userRoles });
}

/** Whether `user` holds `roleID`. False for a null user or a missing role. */
export function UserHoldsRole(user: UserInfo | null, roleID: string | null | undefined): boolean {
    return !!user && !!roleID && (user.UserRoles ?? []).some((ur) => UUIDsEqual(ur.RoleID, roleID));
}

/**
 * Every field the system user would lose by giving up `roleID`, judged on the role set and the
 * rules as stored now. Empty when no system user resolves. Throws when a read fails.
 */
export async function StoredRoleRemovalViolations(
    runViewProvider: IRunViewProvider | null | undefined,
    provider: IMetadataProvider,
    roleID: string
): Promise<SystemUserFieldAccessViolation[]> {
    const systemUser = await LoadStoredSystemUser(runViewProvider);
    if (!systemUser) {
        return [];
    }
    const roleIDs = (systemUser.UserRoles ?? []).map((ur) => ur.RoleID);
    const rules = await loadStoredRulesByField(runViewProvider, roleIDs);
    return FindSystemUserFieldAccessViolations(provider, systemUser, { WithoutRoleID: roleID, RulesByFieldID: rules });
}

/**
 * The `EntityFieldID`s on which `roleID` carries a restricting rule (a `Deny` on any verb, any
 * spelling), as stored now. Throws when the read fails.
 */
export async function StoredRestrictingFieldIDsForRole(
    runViewProvider: IRunViewProvider | null | undefined,
    roleID: string
): Promise<string[]> {
    if (!IsValidUUID(roleID)) {
        return [];
    }
    const rows = await readRows<StoredFieldRule>(runViewProvider, {
        EntityName: 'MJ: Entity Field Permissions',
        ExtraFilter: `RoleID = '${roleID}'`,
        Fields: ['EntityFieldID', 'RoleID', 'ReadAccess', 'UpdateAccess', 'CreateAccess'],
    });
    return rows.filter((r) => IsRestrictingFieldRuleAnyCase(r)).map((r) => r.EntityFieldID);
}

/** Stored rules bound to any of `roleIDs`, keyed by lower-case `EntityFieldID`. */
async function loadStoredRulesByField(
    runViewProvider: IRunViewProvider | null | undefined,
    roleIDs: string[]
): Promise<Map<string, FieldPermissionRuleForRole[]>> {
    const byField = new Map<string, FieldPermissionRuleForRole[]>();
    const ids = roleIDs.filter((id) => IsValidUUID(id));
    if (ids.length === 0) {
        return byField;
    }
    const rows = await readRows<StoredFieldRule>(runViewProvider, {
        EntityName: 'MJ: Entity Field Permissions',
        ExtraFilter: `RoleID IN (${ids.map((id) => `'${id}'`).join(', ')})`,
        Fields: ['EntityFieldID', 'RoleID', 'ReadAccess', 'UpdateAccess', 'CreateAccess'],
    });
    for (const row of rows) {
        const key = row.EntityFieldID.trim().toLowerCase();
        byField.set(key, [...(byField.get(key) ?? []), row]);
    }
    return byField;
}

/**
 * Plain rows from the database, cache bypassed, read as the system user: the guard decides an
 * access question about that account and returns nothing to the caller. Throws on failure.
 */
async function readRows<T>(
    runViewProvider: IRunViewProvider | null | undefined,
    params: { EntityName: string; ExtraFilter: string; Fields: string[] }
): Promise<T[]> {
    const rv = new RunView(runViewProvider ?? undefined);
    const result = await rv.RunView<T>({ ...params, ResultType: 'simple', BypassCache: true }, CachedSystemUser() ?? undefined);
    if (!result.Success) {
        throw new Error(`Could not read ${params.EntityName} to check the MJ system user's field access: ${result.ErrorMessage}`);
    }
    return result.Results ?? [];
}

/** Guarded writes holding a place in each transaction group: reserved at their check, kept once enrolled. */
const guardedWritesByGroup = new WeakMap<object, PendingGuardedGroupWrite[]>();

/** A guarded write's place in its transaction group, reserved when it passed the group check. */
export type PendingGuardedGroupWrite = { Group: object; ConcernsSystemUser: boolean };

/**
 * Why a guarded write may not enrol in `group`, or null. Refused when the group already holds a
 * guarded write and this one or any earlier one concerns the system user: each is checked against
 * the database before any is written, so none can see what the others change. A write outside a
 * group is never refused here.
 *
 * Earlier writes are those holding a place reserved by {@link ReserveGuardedTransactionGroupWrite}.
 * The place is taken when the check passes, not when the write enrols, so two guarded saves in
 * flight at once (a `Promise.all`) cannot both pass; a write that is then refused, returns false
 * or throws gives its place back ({@link ReleaseGuardedTransactionGroupWrite}), so a retry is not
 * mistaken for a second write.
 *
 * At submit every write holds its place, and one that began to concern the system user after it
 * enrolled is refused here when the group holds another.
 *
 * @param group the write's transaction group, if any
 * @param concernsSystemUser whether this write touches the system user's roles or a rule bound to one of them
 * @param ownPlace the place this write already holds, which does not count against it
 */
export function GuardedTransactionGroupRefusal(
    group: object | null | undefined,
    concernsSystemUser: boolean,
    ownPlace: PendingGuardedGroupWrite | null = null
): string | null {
    const others = (group ? (guardedWritesByGroup.get(group) ?? []) : []).filter((write) => write !== ownPlace);
    if (others.length === 0 || !(concernsSystemUser || others.some((write) => write.ConcernsSystemUser))) {
        return null;
    }
    return (
        "This transaction group changes the MJ system user's roles or field rules together with another role " +
        'assignment or field rule. Each change is checked against what is stored before any of them is written, ' +
        "so together they could remove the system user's field access without any one check seeing it. Save these " +
        'changes one at a time instead.'
    );
}

/**
 * Reserves a guarded write's place in `group` when it passes the group check, in the same
 * synchronous step as the check. Null outside a group, where nothing is reserved.
 */
export function ReserveGuardedTransactionGroupWrite(group: object | null | undefined, concernsSystemUser: boolean): PendingGuardedGroupWrite | null {
    if (!group) {
        return null;
    }
    const write: PendingGuardedGroupWrite = { Group: group, ConcernsSystemUser: concernsSystemUser };
    guardedWritesByGroup.set(group, [...(guardedWritesByGroup.get(group) ?? []), write]);
    return write;
}

/** Gives back a reserved place for a write that did not enrol. A null `write` releases nothing. */
export function ReleaseGuardedTransactionGroupWrite(write: PendingGuardedGroupWrite | null): void {
    if (!write) {
        return;
    }
    const remaining = (guardedWritesByGroup.get(write.Group) ?? []).filter((held) => held !== write);
    guardedWritesByGroup.set(write.Group, remaining);
}
