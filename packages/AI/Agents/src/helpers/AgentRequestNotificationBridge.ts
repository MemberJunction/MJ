import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import { DispatchAgentRequestNotification, MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { IsOwnerOrSystemUser } from '../canon/CanonGovernanceRequestHelpers';

export interface AgentRequestLifecycleDispatchParams {
    readonly Request: MJAIAgentRequestEntity;
    readonly WasNewRecord: boolean;
    readonly WasRequested: boolean;
    readonly IsNowTerminal: boolean;
    readonly AssigneeChanged: boolean;
    readonly IsDirectClientCrud: boolean;
    readonly IsNonWakingCanon: boolean;
    readonly PreviousAssigneeUserID: string | null;
    readonly Provider: IMetadataProvider | undefined;
    readonly ContextUser: UserInfo | undefined;
}

/**
 * Evaluates lifecycle transitions on `MJ: AI Agent Requests` after `Save()` and fires
 * fire-and-forget Unified Inbox notifications (`created`, `reassigned`, `resolved`).
 *
 * Security (Opus H3): direct client CRUD creates/reassignments only notify when the caller
 * is an Owner/System user or is targeting themselves, preventing arbitrary cross-user branded emails.
 */
export function DispatchAgentRequestLifecycleNotificationIfNeeded(
    params: AgentRequestLifecycleDispatchParams,
): void {
    const { Request: req, Provider: md, ContextUser: contextUser } = params;
    if (!md || !contextUser) {
        return;
    }

    const callerMayNotifyTarget =
        !params.IsDirectClientCrud ||
        IsOwnerOrSystemUser(contextUser) ||
        Boolean(req.RequestForUserID && UUIDsEqual(req.RequestForUserID, contextUser.ID));

    let kind: 'created' | 'reassigned' | 'resolved' | null = null;
    if (params.WasNewRecord && req.Status === 'Requested' && callerMayNotifyTarget) {
        kind = 'created';
    } else if (params.AssigneeChanged && callerMayNotifyTarget) {
        kind = 'reassigned';
    } else if (params.WasRequested && params.IsNowTerminal) {
        kind = 'resolved';
    }

    if (!kind) {
        return;
    }

    void DispatchAgentRequestNotification({
        Kind: kind,
        Provider: md,
        ContextUser: contextUser,
        RequestID: req.ID,
        AgentID: req.AgentID ?? null,
        RequestTypeID: req.RequestTypeID ?? null,
        RequestText: req.Request ?? '',
        Status: req.Status,
        RequestForUserID: req.RequestForUserID ?? null,
        PreviousAssigneeUserID: params.PreviousAssigneeUserID,
        ResponseByUserID: req.ResponseByUserID ?? null,
        CreatedByUserID: contextUser.ID ?? null,
        ExpiresAt: req.ExpiresAt ?? null,
        ResponseSchema: req.ResponseSchema ?? null,
        IsCanonGovernance: params.IsNonWakingCanon,
    }).catch((error) => {
        LogError(`Failed to dispatch agent request '${kind}' notification for ${req.ID}: ${(error as Error).message}`);
    });
}
