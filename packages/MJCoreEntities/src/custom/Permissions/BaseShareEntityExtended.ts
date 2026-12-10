import { BaseEntity, BaseEntityResult, EntityPermissionType, EntitySaveOptions, IMetadataProvider, LogError, UserInfo, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';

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

/** The caller's own rights on a shared resource; a new or updated grant may not exceed them. */
export interface ShareRights {
    CanRead: boolean;
    CanEdit: boolean;
    CanDelete: boolean;
    CanShare: boolean;
}

/** Full rights, used for the resource owner. */
export const OWNER_SHARE_RIGHTS: ShareRights = { CanRead: true, CanEdit: true, CanDelete: true, CanShare: true };

/** True when every flag set on `grant` is also held by the caller. */
export function IsWithinShareRights(
    grant: { CanRead?: boolean | null; CanEdit?: boolean | null; CanDelete?: boolean | null; CanShare?: boolean | null },
    caller: ShareRights
): boolean {
    return (
        (!grant.CanRead || caller.CanRead) &&
        (!grant.CanEdit || caller.CanEdit) &&
        (!grant.CanDelete || caller.CanDelete) &&
        (!grant.CanShare || caller.CanShare)
    );
}

/**
 * Returns the stored (`OldValue`) string for a field when the row is already saved,
 * falling back to the current value on unsaved entities. Authorization must use the
 * stored value: the current value is whatever the caller just set.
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

/** On a saved row, returns the first of `fieldNames` whose value differs from the stored value, else null. */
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

/**
 * Shared create/update checks for a user-grantee share row: the target and grantor
 * fields are fixed once saved, a new row's grantor is the caller, and the IDs are
 * real UUIDs (they are interpolated into the follow-up lookups). Returns a denial
 * reason, or null when the row may go on to the resource-rights check.
 */
export function CheckShareRowShape(
    entity: BaseEntity & { UserID: string; SharedByUserID: string | null },
    user: UserInfo,
    isNewShare: boolean,
    resourceIdField: string,
    resourceId: string | null | undefined
): string | null {
    const changed = HasImmutableShareFieldChanged(entity, [resourceIdField, 'UserID', 'SharedByUserID']);
    if (changed) return `Cannot reassign ${changed} on an existing share.`;

    if (isNewShare) {
        const rawGrantor = entity.SharedByUserID?.trim() ?? '';
        if (!rawGrantor) {
            entity.SharedByUserID = user.ID;
        } else if (!IsValidUUID(rawGrantor) || !UUIDsEqual(rawGrantor, user.ID)) {
            return 'SharedByUserID must match the calling user when creating a share.';
        }
    }

    if (!IsValidUUID(resourceId) || !IsValidUUID(entity.UserID) || !IsValidUUID(user.ID)) {
        return `${resourceIdField} and UserID must be valid UUIDs.`;
    }
    return null;
}

/**
 * Server-side gate for CREATING or UPDATING a share row. `denialReason` returns
 * null to allow the save, or the reason to report. Same short-circuits as
 * {@link assertCallerMayCreateShare} (client-side providers and calls without a
 * `ContextCurrentUser` are left to the other auth layers).
 */
export async function AssertCallerMaySaveShare(
    entity: BaseEntity,
    isNewShare: boolean,
    denialReason: (user: UserInfo) => Promise<string | null>
): Promise<boolean> {
    const provider = entity.ProviderToUse as unknown as IMetadataProvider;
    if (provider?.ProviderType !== 'Database') return true;
    const user = entity.ContextCurrentUser;
    if (!user) return true;

    const reason = await denialReason(user);
    if (reason === null) return true;
    return failSave(entity, user, reason, isNewShare ? 'create' : 'update');
}

/**
 * Server-side gate for DELETING a share row. Same contract as
 * {@link AssertCallerMaySaveShare}: `denialReason` returns null to allow.
 */
export async function AssertCallerMayDeleteShare(
    entity: BaseEntity,
    denialReason: (user: UserInfo) => Promise<string | null>
): Promise<boolean> {
    const provider = entity.ProviderToUse as unknown as IMetadataProvider;
    if (provider?.ProviderType !== 'Database') return true;
    const user = entity.ContextCurrentUser;
    if (!user) return true;

    const reason = await denialReason(user);
    if (reason === null) return true;
    return failSave(entity, user, reason, 'delete');
}

/**
 * Fail-the-save helper: marks `LatestResult` so the UI sees the reason, logs
 * server-side. Always returns `false` so callers can `return failSave(...)`.
 */
function failSave(entity: BaseEntity, user: UserInfo, reason: string, action: 'create' | 'update' | 'delete' = 'create'): false {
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
 * save enlisted in a transaction group, refuses any change to a field Save() authorized,
 * even if the entity was detached from the group afterwards. Adds the error to `result`.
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
