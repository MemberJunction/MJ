import { LogError, LogStatus, RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    RegisterAgentRequestNotificationHandler,
    ResourcePermissionEngine,
    UserInfoEngine,
    type AgentRequestNotificationEvent,
    type AgentRequestNotificationHandler,
    type MJUserNotificationEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { NotificationEngine } from './NotificationEngine';

const AGENT_REQUEST_NOTIFICATION_TYPE = 'Agent Feedback Request';
const STEWARD_FANOUT_BATCH_SIZE = 25;

/**
 * Builds the `NotificationEngine`-backed lifecycle handler for `MJ: AI Agent Requests`.
 * - `'created'`: notifies `RequestForUserID` (or active Canon stewards when unassigned).
 * - `'reassigned'`: marks the previous assignee's open notification(s) done (`ActionCompletedAt`)
 *   and sends a new `'Agent Feedback Request'` notification to the new assignee.
 * - `'resolved'`: marks ALL open notifications referencing `ResourceRecordID = RequestID` done
 *   so every assignee / Canon steward sees the item clear from `Needs you` immediately.
 */
export function CreateAgentRequestNotificationHandler(): AgentRequestNotificationHandler {
    return async (event: AgentRequestNotificationEvent): Promise<boolean> => {
        try {
            const systemUser = resolveSystemOrContextUser(event.ContextUser);
            await NotificationEngine.Instance.Config(false, systemUser, event.Provider);

            if (event.Kind === 'resolved') {
                await stampActionCompletedForRequest(event.RequestID, null, event.Provider, systemUser);
                return true;
            }

            if (event.Kind === 'reassigned') {
                if (event.PreviousAssigneeUserID) {
                    await stampActionCompletedForRequest(
                        event.RequestID,
                        event.PreviousAssigneeUserID,
                        event.Provider,
                        systemUser,
                    );
                }
                if (event.RequestForUserID) {
                    return await sendAgentRequestNotificationToUser(event, event.RequestForUserID, systemUser);
                }
                return true;
            }

            // event.Kind === 'created'
            if (event.Status !== 'Requested') {
                return true;
            }

            if (event.RequestForUserID) {
                return await sendAgentRequestNotificationToUser(event, event.RequestForUserID, systemUser);
            }

            if (event.IsCanonGovernance) {
                const stewards = await resolveCanonStewardUserIds(event.Provider, systemUser, event.CreatedByUserID);
                if (stewards.length === 0) {
                    LogStatus(`[AgentRequestNotification] No active stewards found for unassigned Canon request ${event.RequestID}.`);
                    return true;
                }
                let allSucceeded = true;
                for (let i = 0; i < stewards.length; i += STEWARD_FANOUT_BATCH_SIZE) {
                    const batch = stewards.slice(i, i + STEWARD_FANOUT_BATCH_SIZE);
                    const results = await Promise.all(
                        batch.map((userId) => sendAgentRequestNotificationToUser(event, userId, systemUser)),
                    );
                    if (results.some((ok) => !ok)) {
                        allSucceeded = false;
                    }
                }
                return allSucceeded;
            }

            return true;
        } catch (err) {
            LogError(
                `[AgentRequestNotificationHandler] ${event.Kind} failed for request ${event.RequestID}: ${
                    err instanceof Error ? err.message : String(err)
                }`,
            );
            return false;
        }
    };
}

/**
 * Installs the Agent Request lifecycle notification handler. Idempotent.
 */
export function RegisterDefaultAgentRequestNotificationHandler(): void {
    RegisterAgentRequestNotificationHandler(CreateAgentRequestNotificationHandler());
}

async function sendAgentRequestNotificationToUser(
    event: AgentRequestNotificationEvent,
    recipientUserId: string,
    systemUser: UserInfo,
): Promise<boolean> {
    const resourceTypeId = await resolveAgentRequestResourceTypeId(event.Provider, systemUser);
    const title = buildAgentRequestTitle(event);
    const message = buildAgentRequestMessage(event);

    const res = await NotificationEngine.Instance.SendNotification(
        {
            userId: recipientUserId,
            typeNameOrId: AGENT_REQUEST_NOTIFICATION_TYPE,
            title,
            message,
            priority: 'High',
            needsAction: true,
            sourceAgentId: event.AgentID ?? undefined,
            resourceEntityName: 'MJ: AI Agent Requests',
            resourceTypeId,
            resourceRecordId: event.RequestID,
            resourceConfiguration: {
                type: 'agent-request',
                requestId: event.RequestID,
                agentId: event.AgentID,
                requestTypeId: event.RequestTypeID,
                isCanonGovernance: event.IsCanonGovernance,
                expiresAt: event.ExpiresAt ? event.ExpiresAt.toISOString() : null,
            },
            templateData: {
                requestId: event.RequestID,
                requestText: event.RequestText,
                isCanonGovernance: event.IsCanonGovernance,
            },
        },
        systemUser,
    );
    return res.success;
}

/**
 * Marks matching open notifications (`ActionCompletedAt IS NULL`) for `requestId` as completed.
 * When `onlyForUserId` is provided, scopes the update to that prior assignee only.
 */
async function stampActionCompletedForRequest(
    requestId: string,
    onlyForUserId: string | null,
    provider: IMetadataProvider,
    systemUser: UserInfo,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(provider);
    const userClause = onlyForUserId ? ` AND UserID='${EscapeSQLString(onlyForUserId)}'` : '';
    const agentRequestType = (UserInfoEngine.Instance?.NotificationTypes ?? []).find(
        (t) => t.Name?.trim().toLowerCase() === AGENT_REQUEST_NOTIFICATION_TYPE.toLowerCase(),
    );
    const typeClause = agentRequestType?.ID
        ? ` AND NotificationTypeID='${EscapeSQLString(agentRequestType.ID)}'`
        : '';
    const res = await rv.RunView<MJUserNotificationEntity>(
        {
            EntityName: 'MJ: User Notifications',
            ExtraFilter: `ResourceRecordID='${EscapeSQLString(requestId)}' AND ActionCompletedAt IS NULL${typeClause}${userClause}`,
            ResultType: 'entity_object',
        },
        systemUser,
    );
    if (!res.Success) {
        LogError(`[AgentRequestNotification] Failed to load open notifications for request ${requestId}: ${res.ErrorMessage}`);
        return;
    }
    const now = new Date();
    for (const row of res.Results ?? []) {
        row.ActionCompletedAt = now;
        const saved = await row.Save();
        if (!saved) {
            LogError(`[AgentRequestNotification] Failed to stamp ActionCompletedAt on notification ${row.ID}`);
        }
    }
}

/**
 * Resolves active stewards eligible to review unassigned Canon governance requests:
 * active users holding a role authorized for `GRAPH_APPROVE_EDGES_AUTHORIZATION`,
 * plus active `Owner`-type users (excluding system/service accounts and the proposer).
 */
async function resolveCanonStewardUserIds(
    provider: IMetadataProvider,
    systemUser: UserInfo,
    excludeUserId?: string | null,
): Promise<string[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const roleIds = new UUIDSet();

    try {
        const authRes = await rv.RunView<{ RoleID: string }>(
            {
                EntityName: 'MJ: Authorization Roles',
                ExtraFilter: `Authorization='${EscapeSQLString(GRAPH_APPROVE_EDGES_AUTHORIZATION)}' AND Type='Allow'`,
                Fields: ['RoleID'],
                ResultType: 'simple',
            },
            systemUser,
        );
        if (authRes.Success) {
            for (const row of authRes.Results ?? []) {
                if (row.RoleID) {
                    roleIds.Add(row.RoleID);
                }
            }
        }
    } catch (err) {
        LogError(`[AgentRequestNotification] Failed to query steward authorization roles: ${err instanceof Error ? err.message : String(err)}`);
    }

    const recipientIds: string[] = [];
    const seen = new UUIDSet();
    const pushIfEligible = (userId: string | null | undefined): void => {
        const id = userId?.trim();
        if (!id) return;
        if (seen.Has(id)) return;
        if (excludeUserId && UUIDsEqual(id, excludeUserId)) return;
        seen.Add(id);
        recipientIds.push(id);
    };

    const cachedUsers = UserCache.Instance?.Users ?? [];
    for (const u of cachedUsers) {
        if (!u.IsActive) continue;
        if (WellKnownUserSource.Instance.IsSystemUser(u)) continue;
        const hasAuthorizedRole = (u.UserRoles ?? []).some((ur) => Boolean(ur.RoleID && roleIds.Has(ur.RoleID)));
        const isOwner = u.Type?.trim().toLowerCase() === 'owner' && Boolean(u.Email?.trim());
        if (hasAuthorizedRole || isOwner) {
            pushIfEligible(u.ID);
        }
    }

    return recipientIds;
}

async function resolveAgentRequestResourceTypeId(
    provider: IMetadataProvider,
    systemUser: UserInfo,
): Promise<string | undefined> {
    try {
        const engine =
            typeof ResourcePermissionEngine.GetProviderInstance === 'function'
                ? (ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
                      provider,
                      ResourcePermissionEngine,
                  ) as ResourcePermissionEngine)
                : ResourcePermissionEngine.Instance;
        await engine.Config(false, systemUser, provider);
        return (
            engine.ResourceTypeIdByName('AI Agent Requests') ??
            engine.ResourceTypeIdByName('Records') ??
            undefined
        );
    } catch {
        return undefined;
    }
}

function resolveSystemOrContextUser(contextUser: UserInfo): UserInfo {
    const systemUser =
        typeof UserCache.Instance?.GetSystemUser === 'function'
            ? UserCache.Instance.GetSystemUser()
            : undefined;
    return systemUser ?? contextUser;
}

function buildAgentRequestTitle(event: AgentRequestNotificationEvent): string {
    if (event.IsCanonGovernance) {
        return 'Review needed: Knowledge governance request';
    }
    return event.Kind === 'reassigned'
        ? 'Agent request reassigned to you'
        : 'Agent needs your input';
}

function buildAgentRequestMessage(event: AgentRequestNotificationEvent): string {
    const trimmed = (event.RequestText || '').trim();
    if (!trimmed) {
        return 'An AI agent has requested your review and response.';
    }
    return trimmed.length > 280 ? `${trimmed.slice(0, 277)}...` : trimmed;
}

// Auto-wire on package import alongside share and mention handlers.
RegisterDefaultAgentRequestNotificationHandler();
