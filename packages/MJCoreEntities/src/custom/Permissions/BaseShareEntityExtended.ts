import { BaseEntity, BaseEntityResult, EntityPermissionType, EntitySaveOptions, IMetadataProvider, LogError, UserInfo, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';

import { CreateShareNotification, ShareNotificationInput } from './shareNotification';

/**
 * Shared lifecycle for the four user-grantee sharing permission entities
 * (Dashboard, Artifact, Collection, Access Control Rule). Each of those
 * classes delegates three repetitive behaviors to the helpers in this module:
 *
 *  1. **Grantor Update/Delete relaxation** — {@link checkShareManagePermission}
 *     Lets the grantor (and, via the optional `additional` hook, resource owners
 *     or other privileged parties) revoke or edit their own grant without needing
 *     broader CRUD on the permission entity itself.
 *
 *  2. **Post-save share notification dispatch** — {@link dispatchShareNotificationAfterSave}
 *     After a successful server-side save of a new share, asks the caller for
 *     a notification payload and fires it off through `CreateShareNotification`.
 *     Returning `null` from the payload builder short-circuits (used by Access
 *     Control Rules for Role / Everyone grantees who have no single recipient).
 *
 *  3. **Action summary rendering** — {@link buildActionsSummary}
 *     Turns `{ view: this.CanRead, edit: this.CanEdit, … }` into `"view, edit"`.
 *
 * The original class inheritance shape is preserved (each extended class still
 * extends its generated entity base) — these are plain functions the subclasses
 * call from their `CheckPermissions` / `Save` overrides. We use functions rather
 * than another class in the chain because each permission entity already has a
 * fixed generated base, and multiple inheritance isn't available in TypeScript.
 */

/**
 * Determine whether `user` may Update/Delete a share row they don't own via
 * role permissions. Returns true when the user is the grantor, or when the
 * optional `additional(userId)` predicate says they have some domain-specific
 * management right (e.g., dashboard owner, Owner-level grantee).
 *
 * Use:
 * ```typescript
 * override CheckPermissions(type, throwError) {
 *     if ((type === Update || Delete) && this.ActiveUser &&
 *         checkShareManagePermission(this.ActiveUser, this.SharedByUserID, (u) => …)) {
 *         return true;
 *     }
 *     return super.CheckPermissions(type, throwError);
 * }
 * ```
 */
export function checkShareManagePermission(
    user: UserInfo,
    grantorUserId: string | null | undefined,
    additional?: (userId: string) => boolean
): boolean {
    if (grantorUserId && UUIDsEqual(grantorUserId, user.ID)) return true;
    if (additional && additional(user.ID)) return true;
    return false;
}

/**
 * Post-save share-notification dispatcher for extended permission entities.
 * Call immediately after `super.Save(options)` returns `true`:
 *
 * ```typescript
 * const saved = await super.Save(options);
 * if (saved) {
 *     await dispatchShareNotificationAfterSave(this, isNewShare, async (provider, grantorId) => {
 *         return { Provider: provider, ContextUser: this.ContextCurrentUser, … };
 *     });
 * }
 * return saved;
 * ```
 *
 * Handles the boilerplate each previous implementation repeated:
 *  - bail on client-side saves (`ProviderType !== 'Database'`)
 *  - bail on updates (`isNewShare === false`)
 *  - resolve the effective grantor ID (falls back to ContextCurrentUser.ID)
 *  - let `payloadBuilder` return `null` to skip (e.g., Role-grantee ACRs)
 *  - fire-and-forget via `void CreateShareNotification(...)` — notification
 *    failures never fail the save.
 */
export async function dispatchShareNotificationAfterSave(
    entity: BaseEntity,
    isNewShare: boolean,
    grantorUserId: string | null | undefined,
    payloadBuilder: (provider: IMetadataProvider, grantorId: string) => Promise<ShareNotificationInput | null> | ShareNotificationInput | null
): Promise<void> {
    const provider = entity.ProviderToUse as unknown as IMetadataProvider;
    const isServerSide = provider?.ProviderType === 'Database';
    if (!isServerSide || !isNewShare) return;

    const grantorId = grantorUserId ?? entity.ContextCurrentUser?.ID ?? null;
    if (!grantorId) return;

    try {
        const input = await payloadBuilder(provider, grantorId);
        if (input) void CreateShareNotification(input);
    } catch {
        // Defensive: payload builder never fails the save.
    }
}

/**
 * Turn `{ view: this.CanRead, edit: this.CanEdit, … }` into `"view, edit"`.
 * Truthy verbs are emitted in declaration order. Replaces the hand-rolled
 * `actionsSummary()` method each sharing entity used to carry.
 */
export function buildActionsSummary(flags: Record<string, boolean | null | undefined>): string {
    const parts: string[] = [];
    for (const [label, enabled] of Object.entries(flags)) {
        if (enabled) parts.push(label);
    }
    return parts.join(', ');
}

/**
 * Server-side gate for CREATING a new share. Blocks users who hold role-level
 * `CanCreate` on a sharing entity but don't own the target resource and don't
 * already hold a Share-capable grant on it.
 *
 * Separate from `checkShareManagePermission` (which handles Update/Delete) because
 * Angular's default role-based check can't express "the caller owns the underlying
 * resource" — that requires a resource-specific lookup.
 *
 * Usage in an extended entity's `Save()` override:
 * ```typescript
 * const isNewShare = !this.IsSaved;
 * if (!assertCallerMayCreateShare(this, isNewShare, () => this.callerIsAuthorizedToShare())) {
 *     return false; // save is short-circuited; LatestResult carries the reason
 * }
 * const saved = await super.Save(options);
 * ```
 *
 * Returns `true` when the save should proceed, `false` to short-circuit.
 * On `false`, sets `entity.LatestResult` with `Success=false` and a user-visible
 * `Message`, and emits a `LogError` for server logs.
 *
 * Short-circuits to `true` (allows the save) when:
 *  - `isNewShare` is false (not a create — Update/Delete handled by CheckPermissions)
 *  - provider is not the Database provider (client-side save, already trusted)
 *  - `entity.ContextCurrentUser` is missing (defer to downstream auth layers)
 */
export function assertCallerMayCreateShare(
    entity: BaseEntity,
    isNewShare: boolean,
    authorized: () => boolean | Promise<boolean>,
    reason: string = 'Only the resource owner or someone with Share permission can create this share.'
): Promise<boolean> | boolean {
    if (!isNewShare) return true;
    const provider = entity.ProviderToUse as unknown as IMetadataProvider;
    if (provider?.ProviderType !== 'Database') return true;
    const user = entity.ContextCurrentUser;
    if (!user) return true;

    const result = authorized();
    if (result instanceof Promise) {
        return result.then((ok) => ok || failSave(entity, user, reason));
    }
    return result || failSave(entity, user, reason);
}

/**
 * Returns the stored (`OldValue`) string for a field when updating or deleting an
 * existing share row, falling back to the current value on unsaved entities. Use
 * this for any authorization decision about who granted a row or whom it targets:
 * the current value is caller-editable until the save runs.
 */
export function GetStoredShareFieldString(entity: BaseEntity, fieldName: string): string | null {
    if (typeof entity.GetFieldByName !== 'function') return null;
    const field = entity.GetFieldByName(fieldName);
    if (!field) return null;
    const raw = entity.IsSaved && field.OldValue !== undefined ? field.OldValue : field.Value;
    if (raw === null || raw === undefined) return null;
    const trimmed = String(raw).trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * On an already-saved share row, returns the name of the first field in
 * `fieldNames` whose current value differs from its stored value, or `null` when
 * none changed. Used to pin a share's target and grantor columns on update.
 */
export function HasImmutableShareFieldChanged(entity: BaseEntity, fieldNames: string[]): string | null {
    if (!entity.IsSaved || typeof entity.GetFieldByName !== 'function') return null;
    for (const fieldName of fieldNames) {
        const field = entity.GetFieldByName(fieldName);
        if (!field || field.OldValue === undefined) continue;
        const oldStr = field.OldValue === null ? '' : String(field.OldValue).trim();
        const newStr = field.Value === undefined || field.Value === null ? '' : String(field.Value).trim();
        if (oldStr.length === 0 && newStr.length === 0) continue;
        if (oldStr.length === 0 || newStr.length === 0 || !UUIDsEqual(oldStr, newStr)) return fieldName;
    }
    return null;
}

/** The four share flags, as held by a caller or requested on a share row. */
export interface ShareRights {
    CanRead: boolean;
    CanEdit: boolean;
    CanDelete: boolean;
    CanShare: boolean;
}

export const NO_SHARE_RIGHTS: Readonly<ShareRights> = { CanRead: false, CanEdit: false, CanDelete: false, CanShare: false };
export const ALL_SHARE_RIGHTS: Readonly<ShareRights> = { CanRead: true, CanEdit: true, CanDelete: true, CanShare: true };

/** OR of the flags across a caller's grant rows (empty or missing rows give no rights). */
export function UnionShareRights(rows: ReadonlyArray<Partial<ShareRights>> | null | undefined): ShareRights {
    const out: ShareRights = { ...NO_SHARE_RIGHTS };
    for (const row of rows ?? []) {
        out.CanRead = out.CanRead || !!row.CanRead;
        out.CanEdit = out.CanEdit || !!row.CanEdit;
        out.CanDelete = out.CanDelete || !!row.CanDelete;
        out.CanShare = out.CanShare || !!row.CanShare;
    }
    return out;
}

/** True when every flag `requested` sets is also held in `held` (a grant can't exceed the grantor). */
export function ShareRightsWithinCeiling(requested: Partial<ShareRights>, held: ShareRights): boolean {
    return (!requested.CanRead || held.CanRead) &&
        (!requested.CanEdit || held.CanEdit) &&
        (!requested.CanDelete || held.CanDelete) &&
        (!requested.CanShare || held.CanShare);
}

const EXPLICIT_FAILURE_SET_KEY = '___MJ_SHARE_EXPLICIT_FAILURE_ENTITIES___';

/**
 * Entities whose authorization callback already recorded a specific denial reason via
 * {@link FailShareSave}; the gate then skips writing its generic reason on top of it.
 * Kept in the global object store so duplicated module copies share one set.
 */
function getExplicitFailureRecordedSet(): WeakSet<BaseEntity> {
    const store = GetGlobalObjectStore();
    if (!store) return new WeakSet<BaseEntity>();
    const existing = store[EXPLICIT_FAILURE_SET_KEY];
    if (existing instanceof WeakSet) return existing as WeakSet<BaseEntity>;
    const created = new WeakSet<BaseEntity>();
    store[EXPLICIT_FAILURE_SET_KEY] = created;
    return created;
}

/**
 * Server-side gate for CREATING or UPDATING a share row. Same short-circuits as
 * {@link assertCallerMayCreateShare} (non-Database provider, no ContextCurrentUser),
 * but runs on updates too. On denial it records the reason on `LatestResult`,
 * unless `authorized()` already recorded a more specific one via {@link FailShareSave}.
 */
export function AssertCallerMaySaveShare(
    entity: BaseEntity,
    isNewShare: boolean,
    authorized: () => boolean | Promise<boolean>,
    reason: string = 'Only the resource owner or someone with Share permission can save this share.'
): Promise<boolean> | boolean {
    const provider = entity.ProviderToUse as unknown as IMetadataProvider;
    if (provider?.ProviderType !== 'Database') return true;
    const user = entity.ContextCurrentUser;
    if (!user) return true;

    const recorded = getExplicitFailureRecordedSet();
    recorded.delete(entity);
    const action: 'create' | 'update' = isNewShare ? 'create' : 'update';
    const finish = (ok: boolean): boolean => {
        if (ok) return true;
        if (recorded.has(entity)) {
            recorded.delete(entity);
            return false;
        }
        return failSave(entity, user, reason, action);
    };
    const result = authorized();
    return result instanceof Promise ? result.then(finish) : finish(result);
}

/**
 * Server-side gate for DELETING (revoking) an existing share row. Same short-circuits
 * and failure recording as {@link AssertCallerMaySaveShare}.
 */
export function AssertCallerMayDeleteShare(
    entity: BaseEntity,
    authorized: () => boolean | Promise<boolean>,
    reason: string = 'Only the resource owner or someone with Share permission can revoke this share.'
): Promise<boolean> | boolean {
    const provider = entity.ProviderToUse as unknown as IMetadataProvider;
    if (provider?.ProviderType !== 'Database') return true;
    const user = entity.ContextCurrentUser;
    if (!user) return true;

    const recorded = getExplicitFailureRecordedSet();
    recorded.delete(entity);
    const finish = (ok: boolean): boolean => {
        if (ok) return true;
        if (recorded.has(entity)) {
            recorded.delete(entity);
            return false;
        }
        return failSave(entity, user, reason, 'delete');
    };
    const result = authorized();
    return result instanceof Promise ? result.then(finish) : finish(result);
}

/**
 * Records a failed save with a specific denial reason, and marks it so
 * {@link AssertCallerMaySaveShare} does not overwrite the reason.
 */
export function FailShareSave(
    entity: BaseEntity,
    user: UserInfo,
    reason: string,
    action: 'create' | 'update' | 'delete' = 'create'
): false {
    getExplicitFailureRecordedSet().add(entity);
    return failSave(entity, user, reason, action);
}

/**
 * Fail-the-save helper: marks `LatestResult` so the UI sees the reason, logs
 * server-side. Always returns `false` so callers can `return failSave(...)`.
 */
function failSave(
    entity: BaseEntity,
    user: UserInfo,
    reason: string,
    action: 'create' | 'update' | 'delete' = 'create'
): false {
    const verb = action === 'create' ? 'creating' : action === 'delete' ? 'deleting' : 'updating';
    LogError(`${entity.constructor.name}: user ${user.ID} (${user.Email ?? user.Name ?? 'unknown'}) blocked from ${verb} share — ${reason}`);
    const latest = entity.LatestResult as unknown as { Success: boolean; Message?: string } | undefined;
    if (latest) {
        latest.Success = false;
        latest.Message = reason;
    } else {
        // The gate fires before super.Save(), so a new entity has no result history yet
        // (LatestResult is null) — push one so the reason reaches callers/resolvers.
        entity.ResultHistory.push(new BaseEntityResult(false, reason, action));
    }
    return false;
}

/** Re-export for ergonomic `import { EntityPermissionType } from '...'` in subclasses. */
export { EntityPermissionType, EntitySaveOptions };

/** Share fields whose values Save() authorized, per entity object (server side only). */
const authorizedShareValues = new WeakMap<BaseEntity, Map<string, string>>();

function shareFieldText(entity: BaseEntity, fieldName: string): string {
    const raw = entity.GetFieldByName(fieldName)?.Value;
    return raw === null || raw === undefined ? '' : String(raw).trim().toLowerCase();
}

/**
 * Records the share field values that Save() just authorized, when the save is
 * enlisted in a transaction group (the only place values can change afterwards).
 * A save outside a group clears any earlier record. Call only after the
 * authorization gate passed.
 */
export function RecordAuthorizedShareValues(entity: BaseEntity, fieldNames: string[]): void {
    if (!entity.TransactionGroup) {
        authorizedShareValues.delete(entity);
        return;
    }
    const snapshot = new Map<string, string>();
    for (const name of fieldNames) snapshot.set(name, shareFieldText(entity, name));
    authorizedShareValues.set(entity, snapshot);
}

/**
 * For share entities that opt into `EnforceSyncValidateOnTransactionVariable`: after a
 * save enlisted in a transaction group, refuses any change to a field Save() authorized
 * (for example a transaction variable substituting it), even if the entity was detached
 * from the group afterwards. Adds the error to `result`.
 */
export function CheckAuthorizedShareValues(entity: BaseEntity, result: ValidationResult): void {
    const snapshot = authorizedShareValues.get(entity);
    if (!snapshot) return;
    for (const [name, authorized] of snapshot) {
        if (shareFieldText(entity, name) === authorized) continue;
        result.Success = false;
        result.Errors.push(new ValidationErrorInfo(
            name,
            `${name} cannot be set from a transaction variable on a share row.`,
            entity.GetFieldByName(name)?.Value,
            ValidationErrorType.Failure
        ));
    }
}
