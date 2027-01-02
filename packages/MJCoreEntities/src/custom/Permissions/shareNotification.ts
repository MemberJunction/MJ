import { LogError } from '@memberjunction/core';
import type { DatabaseProviderBase, IMetadataProvider } from '@memberjunction/core';
import { GetGlobalObjectStore } from '@memberjunction/global';

import { MJUserEntity, MJUserNotificationEntity } from '../../generated/entity_subclasses';
import { ResourcePermissionEngine } from '../ResourcePermissions/ResourcePermissionEngine';

/**
 * Input to {@link CreateShareNotification} — everything needed to deliver a
 * share notification to the grantee of a newly-created permission record.
 */
export interface ShareNotificationInput {
    /** Metadata provider — must be the Database provider (server-side). */
    Provider: IMetadataProvider;
    /** Context user to authorize the save. */
    ContextUser: import('@memberjunction/core').UserInfo;
    /** ID of the user who granted the share — the `from`. */
    GrantorUserID: string;
    /**
     * ID of the user receiving the share — required for direct `'User'` shares.
     * May be empty when `GranteeType` is `'Role'` or `'Team'` (use `GranteeRoleOrTeamID`).
     */
    GranteeUserID: string;
    /**
     * Type of share target (`'User'`, `'Role'`, or `'Team'`). Defaults to `'User'`.
     * Group targets (`'Role'` / `'Team'`) are fanned out server-side by the registered
     * share notification handler according to admin settings (skipping pseudo-groups like Everyone/Public).
     */
    GranteeType?: 'User' | 'Role' | 'Team';
    /** ID of the target `MJ: Roles` or Team record when `GranteeType` is `'Role'` or `'Team'`. */
    GranteeRoleOrTeamID?: string | null;
    /**
     * Human-readable resource type label used in notification text (e.g., "Dashboard",
     * "Collection"). Distinct from `ResourceTypeName` below — this is purely cosmetic.
     */
    ResourceTypeLabel: string;
    /**
     * Optional name from the {@link MJResourceTypeEntity} catalog (e.g., `"Dashboards"`,
     * `"Artifacts"`, `"Records"`). When provided AND found in the catalog, the resolved
     * ResourceType.ID is written to `MJUserNotification.ResourceTypeID` so the bell icon
     * can deep-link via the matching `DriverClass`.
     */
    ResourceTypeName?: string;
    /** Optional display name for the shared resource. */
    ResourceName?: string | null;
    /** Primary key of the shared resource. */
    ResourceRecordID: string;
    /** Short sentence describing what was granted. Goes in the notification body. */
    ActionsSummary?: string;
    /** Explicit permission level granted (e.g., `'View'`, `'Edit'`, `'Owner'`). */
    PermissionLevel?: string;
    /** Extra JSON payload for the notification (e.g., PermissionID, DomainName). */
    ExtraConfiguration?: Record<string, string | number | boolean | null | undefined>;
    /**
     * Optional override for the notification title. When omitted, the dispatcher
     * auto-generates `"<grantor> shared <resource> with you"`. Used by
     * access-request workflow notifications (e.g., "New request for access to …")
     * that don't match the default share-event phrasing.
     */
    Title?: string;
    /**
     * Optional override for the notification message body. When omitted, the
     * dispatcher auto-generates a short sentence from `ActionsSummary`.
     */
    Message?: string;
}

/**
 * Registerable handler that actually delivers a share notification. Declared
 * here so server-side code (e.g., `@memberjunction/notifications`) can plug in
 * richer delivery (in-app + email + SMS via `NotificationEngine`) without
 * `@memberjunction/core-entities` having to import the notifications package —
 * that direction would create a circular dependency.
 */
export type ShareNotificationHandler = (input: ShareNotificationInput) => Promise<boolean>;

const HANDLER_STORE_KEY = '___MJ_SHARE_NOTIFICATION_HANDLER___';
const DISPATCHED_ENTITIES_STORE_KEY = '___MJ_SHARE_NOTIFICATION_DISPATCHED_ENTITIES___';
let fallbackHandler: ShareNotificationHandler | null = null;
const fallbackDispatchedEntities = new WeakSet<object>();

function getDispatchedEntitiesSet(): WeakSet<object> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[DISPATCHED_ENTITIES_STORE_KEY];
        if (existing instanceof WeakSet) {
            return existing as WeakSet<object>;
        }
        const created = new WeakSet<object>();
        store[DISPATCHED_ENTITIES_STORE_KEY] = created;
        return created;
    }
    return fallbackDispatchedEntities;
}

/**
 * Records that an entity-level `Save()` override already dispatched a share
 * notification for `entity`, so an outer service wrapper (e.g. `ListSharing.Share`)
 * can avoid emitting a duplicate notification for the same share event.
 */
export function MarkEntityShareNotificationDispatched(entity: object): void {
    getDispatchedEntitiesSet().add(entity);
}

/**
 * Checks and clears the entity-level share notification dispatch marker for `entity`.
 * Returns `true` when the entity's `Save()` override already dispatched the notification.
 */
export function ConsumeEntityShareNotificationDispatched(entity: object): boolean {
    const set = getDispatchedEntitiesSet();
    if (!set.has(entity)) {
        return false;
    }
    set.delete(entity);
    return true;
}

function getRegisteredHandler(): ShareNotificationHandler | null {
    const store = GetGlobalObjectStore();
    if (store && HANDLER_STORE_KEY in store) {
        return (store[HANDLER_STORE_KEY] as ShareNotificationHandler | null) ?? null;
    }
    return fallbackHandler;
}

/**
 * Register a custom dispatcher (e.g., one backed by `NotificationEngine.SendNotification`).
 * Typically called once at server startup. Subsequent calls replace the handler.
 * Passing `null` restores the default in-app-only behavior.
 */
export function RegisterShareNotificationHandler(handler: ShareNotificationHandler | null): void {
    fallbackHandler = handler;
    const store = GetGlobalObjectStore();
    if (store) {
        store[HANDLER_STORE_KEY] = handler;
    }
}

/**
 * Create and deliver a share notification. If a custom handler has been
 * registered via {@link RegisterShareNotificationHandler}, it's called first;
 * otherwise (and as a fallback on handler error) we write an in-app
 * `MJ: User Notifications` row directly.
 *
 * Returns `true` when the notification was delivered successfully. Never
 * throws — sharing succeeds even if notification delivery fails.
 */
export async function CreateShareNotification(input: ShareNotificationInput): Promise<boolean> {
    const granteeType = input.GranteeType ?? 'User';
    if (granteeType === 'User') {
        // Self-shares are a no-op (guards against duplicate-notification loops on seeded data).
        if (input.GrantorUserID === input.GranteeUserID) return true;
        if (!input.GranteeUserID || !input.ResourceRecordID) return true;
    } else {
        // Role or Team fan-out requires the target Role/Team ID and ResourceRecordID.
        if (!input.GranteeRoleOrTeamID || !input.ResourceRecordID) return true;
    }

    const handler = getRegisteredHandler();
    if (handler) {
        try {
            return await handler(input);
        } catch (err) {
            LogError(
                `Share notification handler threw; falling back to in-app only delivery: ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            // Fall through to default implementation below
        }
    }

    if (granteeType !== 'User') {
        // Group fan-out requires the server-side NotificationEngine handler.
        return true;
    }

    return defaultInAppDispatch(input);
}

/**
 * {@link CreateShareNotification}, sent once the caller's open transaction commits. A `Save()` override
 * calls this: the share may be part of a larger transaction, and a share that is rolled back must not
 * tell anyone about it. With no transaction open it is sent straight away. Not awaited, because the
 * committer waits for its post-commit tasks and a notification can send email.
 */
export function CreateShareNotificationAfterCommit(input: ShareNotificationInput): void {
    const send = (): void => void CreateShareNotification(input);
    if (hasPostCommitQueue(input.Provider)) {
        input.Provider.RunAfterCommit(async () => send(), `Share notification for ${input.ResourceTypeLabel} ${input.ResourceRecordID}`);
    } else {
        send();
    }
}

/** True when `provider` can defer work until its transaction commits. Checked by shape, so a wrapped provider counts too. */
function hasPostCommitQueue(provider: IMetadataProvider): provider is IMetadataProvider & Pick<DatabaseProviderBase, 'RunAfterCommit'> {
    return 'RunAfterCommit' in provider && typeof provider.RunAfterCommit === 'function';
}

/**
 * Default dispatcher: saves a single `MJ: User Notifications` row. No email /
 * SMS delivery. Used when no custom handler is registered (e.g., on the client,
 * or before the server startup wires up the NotificationEngine handler).
 */
async function defaultInAppDispatch(input: ShareNotificationInput): Promise<boolean> {
    try {
        const grantor = await input.Provider.GetEntityObject<MJUserEntity>('MJ: Users', input.ContextUser);
        await grantor.Load(input.GrantorUserID);
        const grantorName = grantor.Name || grantor.Email || 'Another user';

        const notification = await input.Provider.GetEntityObject<MJUserNotificationEntity>(
            'MJ: User Notifications',
            input.ContextUser
        );

        const resourceLabel = input.ResourceName
            ? `"${input.ResourceName}"`
            : `a ${input.ResourceTypeLabel.toLowerCase()}`;

        notification.UserID = input.GranteeUserID;
        notification.Title = input.Title ?? `${grantorName} shared ${resourceLabel} with you`;
        notification.Message =
            input.Message ??
            (input.ActionsSummary
                ? `${grantorName} shared ${resourceLabel} with you (${input.ActionsSummary}).`
                : `${grantorName} shared ${resourceLabel} with you.`);
        notification.Unread = true;

        const resolvedTypeId = await resolveResourceTypeId(input.ResourceTypeName, input.ContextUser, input.Provider);
        if (resolvedTypeId) notification.ResourceTypeID = resolvedTypeId;

        notification.ResourceRecordID = input.ResourceRecordID;
        notification.ResourceConfiguration = JSON.stringify({
            DomainName: input.ResourceTypeLabel,
            ...(input.ResourceTypeName ? { ResourceTypeName: input.ResourceTypeName } : {}),
            ResourceRecordID: input.ResourceRecordID,
            ...(input.PermissionLevel ? { PermissionLevel: input.PermissionLevel } : {}),
            ...input.ExtraConfiguration,
        });

        const saved = await notification.Save();
        if (!saved) {
            LogError(`CreateShareNotification (default): save failed — ${notification.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            return false;
        }
        return true;
    } catch (err) {
        LogError(`CreateShareNotification (default): ${err instanceof Error ? err.message : String(err)}`);
        return false;
    }
}

/**
 * Ensure the `ResourcePermissionEngine` is configured, then resolve
 * `MJ: Resource Type.Name → ID`. Returns null when the engine fails to load or
 * the type isn't in the catalog.
 */
async function resolveResourceTypeId(
    name: string | undefined,
    contextUser: import('@memberjunction/core').UserInfo,
    provider?: IMetadataProvider
): Promise<string | null> {
    if (!name) return null;
    try {
        const engine = provider && typeof ResourcePermissionEngine.GetProviderInstance === 'function'
            ? (ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(provider, ResourcePermissionEngine) as ResourcePermissionEngine)
            : ResourcePermissionEngine.Instance;
        await engine.Config(false, contextUser, provider);
        return engine.ResourceTypeIdByName(name);
    } catch (err) {
        LogError(`resolveResourceTypeId('${name}'): ${err instanceof Error ? err.message : String(err)}`);
        return null;
    }
}
