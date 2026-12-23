/**
 * @fileoverview Server-side singleton that manages pending client tool requests.
 *
 * BaseAgent publishes a request via PubSub and awaits the returned Promise.
 * The GraphQL resolver receives the client's response and resolves that Promise.
 *
 * @module @memberjunction/ai-agents
 */

import { BaseSingleton, MJLruCache, UUIDsEqual } from '@memberjunction/global';
import { CODE_FALLBACK_LIMITS, LimitsConfigResolver, LogStatus, LogError } from '@memberjunction/core';
import { ClientToolMetadata, ClientToolResponse } from '@memberjunction/ai-core-plus';

/** Internal record for a pending tool request */
interface PendingRequest {
    Resolve: (response: ClientToolResponse) => void;
    Timer: ReturnType<typeof setTimeout>;
    SessionID: string;
    OwnerUserID?: string;
}

/** Payload published to the CLIENT_TOOL_REQUEST PubSub topic */
export interface ClientToolRequestNotificationPayload {
    AgentRunID: string;
    SessionID: string;
    RequestID: string;
    ToolName: string;
    /** JSON-encoded parameters */
    Params: string;
    TimeoutMs: number;
    Description: string;
    /** Authenticated user ID that owns the session/request. Server-side filter key only; never returned to clients. */
    OwnerUserID?: string;
}

/** The PubSub topic used for client tool requests */
export const CLIENT_TOOL_REQUEST_TOPIC = 'CLIENT_TOOL_REQUEST';

const ANONYMOUS_OWNER_KEY_PREFIX = 'anon:';

/** Minimal principal shape needed to derive a client-tool ownership key. */
export interface ClientToolOwnerPrincipal {
    ID?: string | null;
    IsMagicLinkAnonymous?: boolean;
    AnonymousVisitorID?: string;
    MagicLinkScope?: { ResourceID?: string } | undefined;
}

function nonEmptyTrimmed(value: string | null | undefined): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Derives a single canonical ownership key for client-tool sessions and requests, shared by
 * `AgentActionExecutionHelper` and `ClientToolRequestResolver`.
 *
 * - Missing/empty `ID` → `null` (unauthenticated — fail closed).
 * - Named user (`!IsMagicLinkAnonymous`) → normalized lowercase `ID` string (preserves full
 *   backward compatibility with callers passing plain UUIDs).
 * - Anonymous magic-link / widget guest (`IsMagicLinkAnonymous === true`) with a scope
 *   (`MagicLinkScope.ResourceID` first, else `AnonymousVisitorID`, matching
 *   `ResolveRLSScopeResourceID` / `ResolveSessionScopeIdentity`) → `anon:<lower-user-id>:<scope>`
 *   where `<scope>` preserves case (opaque base64url token).
 * - Anonymous guest carrying neither `MagicLinkScope.ResourceID` nor `AnonymousVisitorID` →
 *   `null` (fail closed, matching `AuthorizeSessionAccess` / `IsUnscopedAnonymousMagicLinkUser`,
 *   because unscoped guests share a single database user ID and cannot be isolated).
 */
export function ResolveClientToolOwnerKey(principal: ClientToolOwnerPrincipal | null | undefined): string | null {
    const userID = nonEmptyTrimmed(principal?.ID);
    if (!userID) {
        return null;
    }
    const normalizedUserID = userID.toLowerCase();
    if (!principal?.IsMagicLinkAnonymous) {
        return normalizedUserID;
    }
    const scope = nonEmptyTrimmed(principal.MagicLinkScope?.ResourceID) ?? nonEmptyTrimmed(principal.AnonymousVisitorID);
    if (!scope) {
        return null;
    }
    return `${ANONYMOUS_OWNER_KEY_PREFIX}${normalizedUserID}:${scope}`;
}

/**
 * Compares two client-tool owner keys produced by {@link ResolveClientToolOwnerKey} (or legacy
 * plain user UUIDs). Anonymous keys compare strictly (`===`) because opaque base64url visitor
 * scopes are case-significant; named-user UUID keys compare case-insensitively via `UUIDsEqual`.
 */
export function ClientToolOwnersMatch(expectedOwner: string | null | undefined, callerOwner: string | null | undefined): boolean {
    if (!expectedOwner || !callerOwner) {
        return false;
    }
    if (expectedOwner.startsWith(ANONYMOUS_OWNER_KEY_PREFIX) || callerOwner.startsWith(ANONYMOUS_OWNER_KEY_PREFIX)) {
        return expectedOwner === callerOwner;
    }
    return UUIDsEqual(expectedOwner, callerOwner);
}

/** Internal combined session record so owner and tools share LRU recency, TTL, and eviction. */
interface SessionEntry {
    OwnerKey: string;
    Tools: ClientToolMetadata[];
}

/**
 * Singleton that manages pending client tool requests.
 * BaseAgent publishes a request and awaits the Promise.
 * The GraphQL resolver receives the response and resolves the Promise.
 */
export class ClientToolRequestManager extends BaseSingleton<ClientToolRequestManager> {
    private pendingRequests = new Map<string, PendingRequest>();

    /** Max sessions whose tool definitions are retained (least-recently-used evicted beyond this) */
    private static readonly MAX_SESSIONS = CODE_FALLBACK_LIMITS.Tuning.MaxClientToolSessions;
    /** Idle lifetime of a session's tool definitions; sessions have no production teardown hook yet */
    private static readonly SESSION_TTL_MS = 6 * 60 * 60 * 1000;
    /** Max tool definitions accepted per session — a client-supplied array must not be arbitrarily large */
    public static readonly MAX_TOOLS_PER_SESSION = CODE_FALLBACK_LIMITS.Tuning.MaxToolsPerSession;

    /**
     * Authenticated owner key and enriched tool definitions per session (from client decoration).
     * Keyed by a caller-supplied session ID and written from a GraphQL mutation, so it is stored
     * in a single bounded LRU+TTL cache. Keeping owner and tools in one entry guarantees they
     * share recency, TTL, and eviction, preventing an ownerless-but-existing session.
     */
    private sessions = new MJLruCache<string, SessionEntry>({
        maxSize: LimitsConfigResolver.Resolve().Limits.Tuning.MaxClientToolSessions,
        ttlMs: ClientToolRequestManager.SESSION_TTL_MS,
    });

    /** Optional PubSub publish function — injected by the server at startup */
    private publishFn: ((topic: string, payload: Record<string, unknown>) => void) | null = null;

    protected constructor() {
        super();
    }

    public static get Instance(): ClientToolRequestManager {
        return super.getInstance<ClientToolRequestManager>();
    }

    /**
     * Set the publish function used to send tool requests to clients.
     * Called once at server startup after PubSubManager is configured.
     */
    public SetPublishFunction(fn: (topic: string, payload: Record<string, unknown>) => void): void {
        this.publishFn = fn;
    }

    /**
     * Called by BaseAgent to send a request and await the response.
     * Publishes via PubSub and returns a Promise that resolves when
     * the client responds or times out.
     */
    public async RequestClientTool(
        requestID: string,
        toolName: string,
        params: Record<string, unknown>,
        sessionID: string,
        agentRunID: string,
        timeoutMs: number,
        description?: string,
        ownerUserID?: string
    ): Promise<ClientToolResponse> {
        if (!this.publishFn) {
            return {
                RequestID: requestID,
                Success: false,
                ErrorMessage: 'PubSub not configured — cannot send client tool requests'
            };
        }

        const existingEntry = this.sessions.Get(sessionID);
        if (existingEntry && (!ownerUserID || !ClientToolOwnersMatch(existingEntry.OwnerKey, ownerUserID))) {
            LogError(`ClientToolRequestManager: rejected RequestClientTool "${toolName}" for session ${sessionID} — owned by another user`);
            return {
                RequestID: requestID,
                Success: false,
                ErrorMessage: `Client tool "${toolName}" rejected: session is owned by another user`,
            };
        }
        const effectiveOwner = existingEntry?.OwnerKey ?? ownerUserID;
        if (ownerUserID && !existingEntry) {
            this.sessions.Set(sessionID, { OwnerKey: ownerUserID, Tools: [] });
        }

        return new Promise<ClientToolResponse>((resolve) => {
            const timer = setTimeout(() => {
                this.pendingRequests.delete(requestID);
                LogError(`Client tool "${toolName}" timed out after ${timeoutMs}ms (request ${requestID})`);
                resolve({
                    RequestID: requestID,
                    Success: false,
                    ErrorMessage: `Client tool "${toolName}" timed out after ${timeoutMs}ms`
                });
            }, timeoutMs);

            this.pendingRequests.set(requestID, {
                Resolve: resolve,
                Timer: timer,
                SessionID: sessionID,
                OwnerUserID: effectiveOwner,
            });

            const notification: ClientToolRequestNotificationPayload = {
                AgentRunID: agentRunID,
                SessionID: sessionID,
                RequestID: requestID,
                ToolName: toolName,
                Params: JSON.stringify(params),
                TimeoutMs: timeoutMs,
                Description: description ?? '',
                OwnerUserID: effectiveOwner,
            };

            this.publishFn!(CLIENT_TOOL_REQUEST_TOPIC, notification as unknown as Record<string, unknown>);
            LogStatus(`ClientToolRequestManager: published "${toolName}" request (${requestID}) for session ${sessionID}`);
        });
    }

    /**
     * Called by the RespondToClientToolRequest GraphQL mutation.
     * Resolves the pending Promise so the agent loop continues.
     * Fails closed unless the pending request has a registered owner AND `callerUserID` matches;
     * unauthorized or unowned responses are rejected without disturbing the pending request.
     */
    public ReceiveResponse(response: ClientToolResponse, callerUserID?: string): boolean {
        const pending = this.pendingRequests.get(response.RequestID);
        if (!pending) {
            LogError(`ClientToolRequestManager: no pending request for ${response.RequestID}`);
            return false;
        }
        if (!pending.OwnerUserID || !ClientToolOwnersMatch(pending.OwnerUserID, callerUserID)) {
            LogError(`ClientToolRequestManager: rejected unauthorized or unowned response for ${response.RequestID}`);
            return false;
        }
        clearTimeout(pending.Timer);
        this.pendingRequests.delete(response.RequestID);
        pending.Resolve(response);
        LogStatus(`ClientToolRequestManager: received response for ${response.RequestID} (success=${response.Success})`);
        return true;
    }

    /** Return the owner user ID bound to a pending request, if known. */
    public GetRequestOwner(requestID: string): string | undefined {
        return this.pendingRequests.get(requestID)?.OwnerUserID;
    }

    /** Return the owner user ID bound to a session, if known. */
    public GetSessionOwner(sessionID: string): string | undefined {
        return this.sessions.Get(sessionID)?.OwnerKey;
    }

    /**
     * Store enriched tool definitions for a session.
     * Requires a non-empty `ownerUserID` (fails closed otherwise), binds the session owner on
     * first write for a brand-new session, and rejects conflicting writes from a different user.
     */
    public SetSessionTools(sessionID: string, tools: ClientToolMetadata[], ownerUserID?: string): boolean {
        if (!ownerUserID || !ownerUserID.trim()) {
            LogError(`ClientToolRequestManager: rejected SetSessionTools for session ${sessionID} — missing ownerUserID`);
            return false;
        }
        const existingEntry = this.sessions.Get(sessionID);
        if (existingEntry && !ClientToolOwnersMatch(existingEntry.OwnerKey, ownerUserID)) {
            LogError(`ClientToolRequestManager: rejected SetSessionTools for session ${sessionID} — owned by another user`);
            return false;
        }
        this.sessions.Set(sessionID, {
            OwnerKey: existingEntry?.OwnerKey ?? ownerUserID,
            Tools: tools.slice(0, ClientToolRequestManager.MAX_TOOLS_PER_SESSION),
        });
        return true;
    }

    /** Get enriched tool definitions for prompt injection */
    public GetSessionTools(sessionID: string): ClientToolMetadata[] {
        return this.sessions.Get(sessionID)?.Tools ?? [];
    }

    /** Clean up when session ends */
    public ClearSession(sessionID: string): void {
        this.sessions.Delete(sessionID);
    }

    /** Get the number of pending requests (useful for testing/monitoring) */
    public get PendingRequestCount(): number {
        return this.pendingRequests.size;
    }
}
