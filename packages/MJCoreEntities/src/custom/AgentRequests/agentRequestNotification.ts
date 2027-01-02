import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { LogError } from '@memberjunction/core';
import { GetGlobalObjectStore } from '@memberjunction/global';
import type { MJAIAgentRequestEntity } from '../../generated/entity_subclasses';

/**
 * Lifecycle events emitted by `MJAIAgentRequestEntityServer` so
 * `@memberjunction/notifications` can create, reassign, and resolve in-app/external
 * notifications without creating a circular dependency from `@memberjunction/ai-agents`.
 */
export type AgentRequestNotificationEventKind = 'created' | 'reassigned' | 'resolved';

export interface AgentRequestNotificationEvent {
    readonly Kind: AgentRequestNotificationEventKind;
    readonly Provider: IMetadataProvider;
    readonly ContextUser: UserInfo;
    readonly RequestID: string;
    readonly AgentID: string | null;
    readonly RequestTypeID: string | null;
    readonly RequestText: string;
    readonly Status: MJAIAgentRequestEntity['Status'];
    readonly RequestForUserID: string | null;
    readonly PreviousAssigneeUserID?: string | null;
    readonly ResponseByUserID?: string | null;
    readonly CreatedByUserID?: string | null;
    readonly ExpiresAt?: Date | null;
    readonly ResponseSchema?: string | null;
    readonly IsCanonGovernance: boolean;
}

export type AgentRequestNotificationHandler = (event: AgentRequestNotificationEvent) => Promise<boolean>;

const HANDLER_STORE_KEY = '___MJ_AGENT_REQUEST_NOTIFICATION_HANDLER___';
let fallbackHandler: AgentRequestNotificationHandler | null = null;

function getRegisteredHandler(): AgentRequestNotificationHandler | null {
    const store = GetGlobalObjectStore();
    if (store && HANDLER_STORE_KEY in store) {
        return (store[HANDLER_STORE_KEY] as AgentRequestNotificationHandler | null) ?? null;
    }
    return fallbackHandler;
}

/**
 * Registers the server-side handler for `MJ: AI Agent Requests` lifecycle notifications.
 * Called automatically when `@memberjunction/notifications` loads. Pass `null` to clear.
 */
export function RegisterAgentRequestNotificationHandler(handler: AgentRequestNotificationHandler | null): void {
    fallbackHandler = handler;
    const store = GetGlobalObjectStore();
    if (store) {
        store[HANDLER_STORE_KEY] = handler;
    }
}

/**
 * Dispatches an `MJ: AI Agent Requests` lifecycle event to the registered notification handler.
 * Never throws so request persistence never fails due to notification delivery errors.
 */
export async function DispatchAgentRequestNotification(event: AgentRequestNotificationEvent): Promise<boolean> {
    const handler = getRegisteredHandler();
    if (!handler) {
        return false;
    }
    try {
        return await handler(event);
    } catch (err) {
        LogError(
            `DispatchAgentRequestNotification(${event.Kind}, ${event.RequestID}) failed: ${
                err instanceof Error ? err.message : String(err)
            }`,
        );
        return false;
    }
}
