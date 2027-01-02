import { DatabaseProviderBase, IMetadataProvider, IsOwnerOrSystemUser, LogError, UserInfo } from '@memberjunction/core';
import { AgentRequestNotificationEvent, DispatchAgentRequestNotification, MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';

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
 * Evaluates lifecycle transitions on `MJ: AI Agent Requests` after `Save()` and sends Unified
 * Inbox notifications (`created`, `reassigned`, `resolved`) once the save is durable.
 *
 * A request is often saved inside a larger transaction, such as submitting a Canon proposal. The
 * notifications are sent after that transaction commits, so one that cannot be written (for
 * example, its recipient was just deleted) cannot roll back the caller's work, and a rolled-back
 * request notifies nobody.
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

    const event: AgentRequestNotificationEvent = {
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
    };
    // Started, not awaited: the committer waits for its post-commit tasks, and a notification can send email.
    const send = (): void => {
        void DispatchAgentRequestNotification(event).catch((error: unknown) => {
            LogError(`Failed to dispatch agent request '${kind}' notification for ${req.ID}: ${error instanceof Error ? error.message : String(error)}`);
        });
    };
    if (hasPostCommitQueue(md)) {
        md.RunAfterCommit(async () => send(), `Agent request '${kind}' notification (${req.ID})`);
    } else {
        send();
    }
}

/** True when `provider` can defer work until its transaction commits. Checked by shape, so a wrapped provider counts too. */
function hasPostCommitQueue(provider: IMetadataProvider): provider is IMetadataProvider & Pick<DatabaseProviderBase, 'RunAfterCommit'> {
    return 'RunAfterCommit' in provider && typeof provider.RunAfterCommit === 'function';
}
