import { LogError, LogStatus, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    RegisterShareNotificationHandler,
    ShareNotificationHandler,
    ShareNotificationInput,
    ResourcePermissionEngine,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';

import { NotificationEngine } from './NotificationEngine';
import { ResolveAppBaseUrl } from './appBaseUrl';
import { NOTIFICATION_ORIGIN_SCOPE, type NotificationOrigin } from './scoped-notification-config-resolver';

const NOTIFICATION_TYPE_NAME = 'Resource Shared';
const SHARE_FANOUT_ENABLED_SETTING = 'NotificationShareFanOutEnabled';
const SHARE_FANOUT_MAX_RECIPIENTS_SETTING = 'NotificationShareFanOutMaxRecipients';
const SHARE_FANOUT_BATCH_SIZE = 25;
const PUBLIC_PSEUDO_GROUP_NAMES: ReadonlySet<string> = new Set([
    'everyone',
    'public',
    'anonymous',
    'all users',
]);

export interface ShareFanOutSettings {
    readonly Enabled: boolean;
    /** `null` means unlimited (no arbitrary hardcoded cap — Decision A4). */
    readonly MaxRecipients: number | null;
}

/**
 * Reads org-level Role share fan-out settings from `MJ: Application Settings` (`ApplicationID IS NULL`).
 * Runs under `systemUser` so caller RLS cannot hide an admin opt-out.
 * Fails closed (`Enabled: false`) if the settings read itself fails (Opus H2).
 */
export async function ReadShareFanOutSettings(
    provider: IMetadataProvider,
    systemUser: UserInfo,
): Promise<ShareFanOutSettings> {
    let enabled = true;
    let maxRecipients: number | null = null;
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ Name: string; Value: string | null }>(
            {
                EntityName: 'MJ: Application Settings',
                ExtraFilter: `ApplicationID IS NULL AND Name IN ('${SHARE_FANOUT_ENABLED_SETTING}', '${SHARE_FANOUT_MAX_RECIPIENTS_SETTING}')`,
                Fields: ['Name', 'Value'],
                ResultType: 'simple',
            },
            systemUser,
        );
        if (!res.Success) {
            LogError(
                `[ShareNotificationHandler] Failed to read share fan-out settings (${res.ErrorMessage ?? 'unknown error'}); failing closed (fan-out disabled).`,
            );
            return { Enabled: false, MaxRecipients: 0 };
        }
        if (Array.isArray(res.Results)) {
            for (const row of res.Results) {
                const name = (row.Name ?? '').trim();
                const val = (row.Value ?? '').trim();
                if (name === SHARE_FANOUT_ENABLED_SETTING && val.length > 0) {
                    const lower = val.toLowerCase();
                    if (lower === 'false' || lower === '0' || lower === 'no' || lower === 'off') {
                        enabled = false;
                    } else if (lower === 'true' || lower === '1' || lower === 'yes' || lower === 'on') {
                        enabled = true;
                    }
                } else if (name === SHARE_FANOUT_MAX_RECIPIENTS_SETTING && val.length > 0) {
                    const parsed = Number.parseInt(val, 10);
                    if (Number.isFinite(parsed) && parsed > 0) {
                        maxRecipients = parsed;
                    }
                }
            }
        }
    } catch (err) {
        LogError(
            `[ShareNotificationHandler] Error reading share fan-out settings; failing closed (fan-out disabled): ${
                err instanceof Error ? err.message : String(err)
            }`,
        );
        return { Enabled: false, MaxRecipients: 0 };
    }
    return { Enabled: enabled, MaxRecipients: maxRecipients };
}

/**
 * Build a handler that converts the share-notification payload into one or more
 * `SendNotificationParams` calls routed through `NotificationEngine`.
 * Supports direct User shares as well as Role fan-out governed by admin settings
 * (`NotificationShareFanOutEnabled` & `NotificationShareFanOutMaxRecipients`) with no
 * arbitrary hardcoded cap (Decision A4).
 */
export function CreateResourceSharedHandler(): ShareNotificationHandler {
    return async (input: ShareNotificationInput): Promise<boolean> => {
        try {
            const systemUser =
                typeof NotificationEngine.Instance.ResolveSystemUser === 'function'
                    ? NotificationEngine.Instance.ResolveSystemUser(input.ContextUser)
                    : input.ContextUser;
            await NotificationEngine.Instance.Config(false, systemUser, input.Provider);

            const granteeType = input.GranteeType ?? 'User';
            let recipientUserIds: string[];

            if (granteeType === 'User') {
                if (!input.GranteeUserID || UUIDsEqual(input.GrantorUserID, input.GranteeUserID)) {
                    return true;
                }
                recipientUserIds = [input.GranteeUserID];
            } else {
                const fanOutSettings = await ReadShareFanOutSettings(input.Provider, systemUser);
                if (!fanOutSettings.Enabled) {
                    LogStatus(
                        `[ShareNotificationHandler] Skipping ${granteeType} share fan-out for ${input.ResourceRecordID} (${SHARE_FANOUT_ENABLED_SETTING}=false or unreadable).`,
                    );
                    return true;
                }
                recipientUserIds = await resolveGroupRecipientUserIds(
                    input,
                    granteeType,
                    fanOutSettings.MaxRecipients,
                    systemUser,
                );
                if (recipientUserIds.length === 0) {
                    return true;
                }
            }

            const grantor = await resolveGrantor(input);
            const grantorName = grantor.name;
            const resourceTypeLabel = input.ResourceTypeLabel || 'resource';
            const resourceName = input.ResourceName ?? `a ${resourceTypeLabel.toLowerCase()}`;
            const actionsSummary = input.ActionsSummary ?? '';
            const permissionLevel = resolvePermissionLevel(input);
            const resourceTypeId = await resolveResourceTypeId(input);
            const resourceUrl = buildShareResourceUrl(input);

            const defaultTitle = `${grantorName} shared ${resourceTypeLabel} with you`;
            const defaultMessage = actionsSummary
                ? `${grantorName} shared "${input.ResourceName ?? resourceTypeLabel}" with you (${actionsSummary}).`
                : `${grantorName} shared "${input.ResourceName ?? resourceTypeLabel}" with you.`;

            const resourceConfiguration = {
                DomainName: input.ResourceTypeLabel,
                ...(input.ResourceTypeName ? { ResourceTypeName: input.ResourceTypeName } : {}),
                ResourceRecordID: input.ResourceRecordID,
                ...(permissionLevel ? { PermissionLevel: permissionLevel } : {}),
                ...(granteeType !== 'User' && input.GranteeRoleOrTeamID
                    ? { SharedViaGranteeType: granteeType, SharedViaGranteeID: input.GranteeRoleOrTeamID }
                    : {}),
                ...input.ExtraConfiguration,
            };

            const templateData = {
                grantorName,
                resourceName,
                resourceTypeLabel,
                ...(input.ResourceTypeName ? { resourceTypeName: input.ResourceTypeName } : {}),
                resourceRecordId: input.ResourceRecordID,
                permissionLevel: permissionLevel ?? actionsSummary,
                actionsSummary,
                resourceUrl,
            };

            let allSucceeded = true;
            for (let i = 0; i < recipientUserIds.length; i += SHARE_FANOUT_BATCH_SIZE) {
                const batch = recipientUserIds.slice(i, i + SHARE_FANOUT_BATCH_SIZE);
                const results = await Promise.all(
                    batch.map((recipientId) =>
                        NotificationEngine.Instance.SendNotification(
                            {
                                userId: recipientId,
                                typeNameOrId: NOTIFICATION_TYPE_NAME,
                                title: input.Title ?? defaultTitle,
                                message: input.Message ?? defaultMessage,
                                resourceTypeId,
                                resourceRecordId: input.ResourceRecordID,
                                resourceConfiguration,
                                templateData,
                                scope: { secondaryScopes: { [NOTIFICATION_ORIGIN_SCOPE]: grantor.origin } },
                            },
                            input.ContextUser,
                        ),
                    ),
                );
                if (results.some((r) => !r.success)) {
                    allSucceeded = false;
                }
            }
            return allSucceeded;
        } catch (err) {
            LogError(
                `createResourceSharedHandler: ${err instanceof Error ? err.message : String(err)}`,
            );
            return false;
        }
    };
}

/** @deprecated Use {@link CreateResourceSharedHandler}. */
export function createResourceSharedHandler(): ShareNotificationHandler {
    return CreateResourceSharedHandler();
}

/**
 * Install the handler so every `CreateShareNotification` call fans through
 * `NotificationEngine.SendNotification`. Idempotent — calling again replaces
 * the previously-registered handler.
 */
export function RegisterResourceSharedNotificationHandler(): void {
    RegisterShareNotificationHandler(CreateResourceSharedHandler());
}

/**
 * Resolves active, deduplicated user IDs belonging to a `Role` or `Team` grantee.
 * Skips unauthenticated/public pseudo-groups (`Everyone`, `Public`, `Anonymous`),
 * excludes the grantor and inactive users, and enforces `maxRecipients` only when
 * explicitly configured by an administrator.
 */
async function resolveGroupRecipientUserIds(
    input: ShareNotificationInput,
    granteeType: 'Role' | 'Team',
    maxRecipients: number | null,
    systemUser: UserInfo,
): Promise<string[]> {
    const groupId = input.GranteeRoleOrTeamID?.trim();
    if (!groupId) {
        return [];
    }

    const rv = RunView.FromMetadataProvider(input.Provider);

    if (granteeType === 'Role') {
        // Verify the role is not a public pseudo-group
        const roleRes = await rv.RunView<{ ID: string; Name: string }>(
            {
                EntityName: 'MJ: Roles',
                ExtraFilter: `ID='${EscapeSQLString(groupId)}'`,
                Fields: ['ID', 'Name'],
                ResultType: 'simple',
                MaxRows: 1,
            },
            systemUser,
        );
        if (!roleRes.Success) {
            LogError(`[ShareNotificationHandler] Failed to verify role ${groupId} (${roleRes.ErrorMessage ?? 'unknown error'}); failing closed.`);
            return [];
        }
        const roleName = roleRes.Results?.[0]?.Name?.trim().toLowerCase() ?? '';
        if (roleName && PUBLIC_PSEUDO_GROUP_NAMES.has(roleName)) {
            LogStatus(`[ShareNotificationHandler] Skipping share fan-out for public pseudo-role '${roleName}'.`);
            return [];
        }

        const userRolesRes = await rv.RunView<{ UserID: string }>(
            {
                EntityName: 'MJ: User Roles',
                ExtraFilter: `RoleID='${EscapeSQLString(groupId)}'`,
                Fields: ['UserID'],
                ResultType: 'simple',
            },
            systemUser,
        );
        if (!userRolesRes.Success) {
            LogError(`[ShareNotificationHandler] Failed to load members for role ${groupId}: ${userRolesRes.ErrorMessage}`);
            return [];
        }

        return await filterActiveDeduplicatedRecipients(
            rv,
            systemUser,
            (userRolesRes.Results ?? []).map((r) => r.UserID),
            input.GrantorUserID,
            maxRecipients,
        );
    }

    // Non-Role group types (e.g. future Team entities) are no-ops until a canonical MJ Team membership entity ships.
    LogStatus(`[ShareNotificationHandler] Unsupported group grantee type '${granteeType}' for ${groupId}; skipping fan-out.`);
    return [];
}

async function filterActiveDeduplicatedRecipients(
    rv: RunView,
    contextUser: UserInfo,
    rawUserIds: ReadonlyArray<string | null | undefined>,
    grantorUserId: string,
    maxRecipients: number | null,
): Promise<string[]> {
    const candidates: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawUserIds) {
        const id = raw?.trim();
        if (!id) continue;
        if (UUIDsEqual(id, grantorUserId)) continue;
        const lower = id.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        candidates.push(id);
    }
    if (candidates.length === 0) {
        return [];
    }

    // Verify active status directly from MJ: Users so inactive users are skipped and newly created users are included.
    const activeSet = new Set<string>();
    const chunkSize = 100;
    for (let i = 0; i < candidates.length; i += chunkSize) {
        const chunk = candidates.slice(i, i + chunkSize);
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const usersRes = await rv.RunView<{ ID: string; IsActive: boolean }>(
            {
                EntityName: 'MJ: Users',
                ExtraFilter: `ID IN (${inList}) AND IsActive=1`,
                Fields: ['ID', 'IsActive'],
                ResultType: 'simple',
            },
            contextUser,
        );
        if (usersRes.Success) {
            for (const u of usersRes.Results ?? []) {
                if (u.ID && u.IsActive !== false) {
                    activeSet.add(u.ID.toLowerCase());
                }
            }
        }
    }

    const out: string[] = [];
    for (const id of candidates) {
        if (!activeSet.has(id.toLowerCase())) continue;
        out.push(id);
        if (maxRecipients !== null && out.length >= maxRecipients) {
            break;
        }
    }
    return out;
}

/** The grantor's display name, and the notice's origin: `System` for MJ's Owner-type user, `Person` for anyone else. */
async function resolveGrantor(input: ShareNotificationInput): Promise<{ name: string; origin: NotificationOrigin }> {
    try {
        const user = await input.Provider.GetEntityObject<
            import('@memberjunction/core-entities').MJUserEntity
        >('MJ: Users', input.ContextUser);
        await user.Load(input.GrantorUserID);
        return {
            name: user.Name || user.Email || 'Another user',
            origin: OriginForUserType(user.Type),
        };
    } catch {
        return { name: 'Another user', origin: 'Person' };
    }
}

/** MJ's system user is the one of type `Owner`; a grant it writes is plumbing, not a person sharing. */
export function OriginForUserType(userType: string | null | undefined): NotificationOrigin {
    return (userType ?? '').trim().toLowerCase() === 'owner' ? 'System' : 'Person';
}

function resolvePermissionLevel(input: ShareNotificationInput): string | undefined {
    if (input.PermissionLevel && input.PermissionLevel.trim().length > 0) {
        return input.PermissionLevel.trim();
    }
    const extraLevel = input.ExtraConfiguration?.['PermissionLevel'];
    if (typeof extraLevel === 'string' && extraLevel.trim().length > 0) {
        return extraLevel.trim();
    }
    return undefined;
}

function buildShareResourceUrl(input: ShareNotificationInput): string | null {
    const baseUrl = ResolveAppBaseUrl();
    if (!baseUrl) {
        return null;
    }
    const recordId = encodeURIComponent(input.ResourceRecordID);
    const key = (input.ResourceTypeName ?? input.ResourceTypeLabel ?? '').trim().toLowerCase();

    switch (key) {
        case 'artifacts':
        case 'artifact':
            return `${baseUrl}/resource/artifact/${recordId}`;
        case 'dashboards':
        case 'dashboard':
            return `${baseUrl}/resource/dashboard/${recordId}`;
        case 'conversations':
        case 'conversation':
            return `${baseUrl}/app/chat/conversations?conversationId=${recordId}`;
        case 'projects':
        case 'project':
            return `${baseUrl}/app/chat/conversations?projectId=${recordId}`;
        case 'lists':
        case 'list':
            return `${baseUrl}/resource/record/MJ%3A%20Lists/${recordId}`;
        case 'collections':
        case 'collection':
            return `${baseUrl}/resource/record/MJ%3A%20Collections/${recordId}`;
        case 'user views':
        case 'user view':
        case 'views':
        case 'view':
            return `${baseUrl}/resource/view/${recordId}`;
        case 'records':
        case 'record': {
            const entityName =
                typeof input.ExtraConfiguration?.['Entity'] === 'string' && input.ExtraConfiguration['Entity'].trim()
                    ? input.ExtraConfiguration['Entity'].trim()
                    : input.ResourceTypeLabel?.trim();
            if (!entityName || entityName.toLowerCase() === 'record' || entityName.toLowerCase() === 'records') {
                return null;
            }
            return `${baseUrl}/resource/record/${encodeURIComponent(entityName)}/${recordId}`;
        }
        default:
            return null;
    }
}

async function resolveResourceTypeId(input: ShareNotificationInput): Promise<string | undefined> {
    const name = input.ResourceTypeName;
    if (!name) return undefined;
    try {
        const engine =
            input.Provider && typeof ResourcePermissionEngine.GetProviderInstance === 'function'
                ? (ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
                      input.Provider,
                      ResourcePermissionEngine,
                  ) as ResourcePermissionEngine)
                : ResourcePermissionEngine.Instance;
        await engine.Config(false, input.ContextUser, input.Provider);
        return engine.ResourceTypeIdByName(name) ?? undefined;
    } catch {
        return undefined;
    }
}

// Auto-wire the handler on package import. Any server that imports
// `@memberjunction/notifications` (MJServer does) gets the NotificationEngine-
// backed share-notification path automatically.
RegisterResourceSharedNotificationHandler();
