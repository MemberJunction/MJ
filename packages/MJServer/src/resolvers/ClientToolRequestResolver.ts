/**
 * @fileoverview GraphQL resolver for client tool request/response communication.
 *
 * Provides:
 * - Subscription: Client subscribes to receive tool requests for a session
 * - Mutation: Client sends tool execution responses back to the server
 * - Mutation: Client sends enriched tool definitions after decoration
 *
 * @module @memberjunction/server
 */

import { GraphQLError } from 'graphql';
import { Resolver, Subscription, Root, ObjectType, Field, Float, Mutation, Arg, Ctx } from 'type-graphql';
import { AppContext } from '../types.js';
import { LogStatus, LogError, type UserInfo } from '@memberjunction/core';
import { ResolverBase } from '../generic/ResolverBase.js';
import {
    ClientToolOwnersMatch,
    ClientToolRequestManager,
    CLIENT_TOOL_REQUEST_TOPIC,
    ClientToolRequestNotificationPayload,
    ResolveClientToolOwnerKey,
} from '@memberjunction/ai-agents';
import { ParseClientToolMedia, type ClientToolMetadata } from '@memberjunction/ai-core-plus';

/** Maximum serialized size of `toolsJson` accepted by UpdateClientToolDefinitions (1 MiB fallback guard against oversized payloads). */
export const MAX_CLIENT_TOOL_DEFINITIONS_JSON_BYTES = 1024 * 1024;

/** Minimal connection/request context shape required by ClientToolRequest auth checks. */
export type ClientToolRequestContext = Pick<AppContext, 'userPayload'>;

/**
 * Extracts the authenticated caller's canonical client-tool owner key from GraphQL context.
 *
 * - Named user → normalized lowercase user ID.
 * - Scoped anonymous magic-link / widget guest (`MagicLinkScope.ResourceID` or
 *   `AnonymousVisitorID`) → `anon:<lower-user-id>:<scope>` so distinct visitors sharing the
 *   Anonymous account are isolated from each other while legitimate same-visitor flows keep working.
 * - Unauthenticated caller or unscoped anonymous guest (missing both `MagicLinkScope.ResourceID`
 *   and `AnonymousVisitorID`) → `null` (fail closed).
 */
export function ResolveClientToolCallerUserID(context: ClientToolRequestContext | undefined): string | null {
    const user = context?.userPayload?.userRecord as
        | (Partial<Pick<UserInfo, 'ID' | 'IsMagicLinkAnonymous' | 'AnonymousVisitorID' | 'MagicLinkScope'>>)
        | undefined;
    return ResolveClientToolOwnerKey(user);
}

/**
 * Filter predicate for the `ClientToolRequest` subscription. Exported for direct unit testing.
 * Fails closed unless:
 *   1. the caller is authenticated with a valid owner key (named user ID or scoped anonymous guest key),
 *   2. `payload.SessionID` matches `args.sessionID` (non-empty), AND
 *   3. a request owner (`payload.OwnerUserID`) or session owner is known AND matches the caller's owner key.
 */
export function ClientToolRequestFilter(data: {
    payload: ClientToolRequestNotificationPayload;
    args: { sessionID: string };
    context: ClientToolRequestContext | undefined;
}): boolean {
    const { payload, args, context } = data;
    if (!args?.sessionID || !payload?.SessionID || payload.SessionID !== args.sessionID) {
        return false;
    }
    const callerOwnerKey = ResolveClientToolCallerUserID(context);
    if (!callerOwnerKey) {
        return false;
    }
    const expectedOwner = payload.OwnerUserID || ClientToolRequestManager.Instance.GetSessionOwner?.(payload.SessionID);
    if (!expectedOwner || !ClientToolOwnersMatch(expectedOwner, callerOwnerKey)) {
        return false;
    }
    return true;
}

function isValidClientToolDefinition(value: unknown): value is ClientToolMetadata {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return typeof record.Name === 'string' && record.Name.trim().length > 0;
}

@ObjectType()
export class ClientToolRequestNotification {
    @Field()
    AgentRunID: string;

    @Field()
    SessionID: string;

    @Field()
    RequestID: string;

    @Field()
    ToolName: string;

    /** JSON-encoded parameters */
    @Field()
    Params: string;

    @Field(() => Float)
    TimeoutMs: number;

    @Field({ nullable: true })
    Description?: string;
}

@Resolver()
export class ClientToolRequestResolver extends ResolverBase {
    /**
     * Subscribe to client tool requests for a specific session.
     * The client listens on this subscription to know when an agent
     * wants to invoke a browser-side tool.
     */
    @Subscription(() => ClientToolRequestNotification, {
        topics: CLIENT_TOOL_REQUEST_TOPIC,
        filter: ({ payload, args, context }: {
            payload: ClientToolRequestNotificationPayload;
            args: { sessionID: string };
            context: ClientToolRequestContext | undefined;
        }) => ClientToolRequestFilter({ payload, args, context }),
    })
    ClientToolRequest(
        @Root() notification: ClientToolRequestNotificationPayload,
        @Arg('sessionID') _sessionID: string
    ): ClientToolRequestNotification {
        // NOTE: OwnerUserID is intentionally NOT returned — it is a server-side filter key only.
        return {
            AgentRunID: notification.AgentRunID,
            SessionID: notification.SessionID,
            RequestID: notification.RequestID,
            ToolName: notification.ToolName,
            Params: notification.Params,
            TimeoutMs: notification.TimeoutMs,
            Description: notification.Description
        };
    }

    /**
     * Client sends the result of executing a client tool back to the server.
     * This resolves the pending Promise in ClientToolRequestManager so the
     * agent loop can continue. `media` is an optional JSON array of images.
     * When `media` fails validation or `result` is not valid JSON, the request
     * resolves as a failed result.
     */
    @Mutation(() => Boolean)
    async RespondToClientToolRequest(
        @Arg('requestID') requestID: string,
        @Arg('success') success: boolean,
        @Arg('result', { nullable: true }) result: string | undefined,
        @Arg('errorMessage', { nullable: true }) errorMessage: string | undefined,
        @Arg('media', { nullable: true }) media: string | undefined,
        @Ctx() context: AppContext = {} as AppContext
    ): Promise<boolean> {
        const callerUserID = ResolveClientToolCallerUserID(context);
        if (!callerUserID) {
            LogError(`RespondToClientToolRequest: rejected unauthenticated or unscoped caller for ${requestID}`);
            throw new GraphQLError('Authentication required to respond to client tool requests.', {
                extensions: { code: 'UNAUTHENTICATED' },
            });
        }

        if (!requestID || !requestID.trim()) {
            LogError('RespondToClientToolRequest: requestID is required');
            return false;
        }

        const expectedOwner = ClientToolRequestManager.Instance.GetRequestOwner?.(requestID);
        if (!expectedOwner || !ClientToolOwnersMatch(expectedOwner, callerUserID)) {
            LogError(`RespondToClientToolRequest: rejected unauthorized or unowned caller for ${requestID}`);
            throw new GraphQLError('Not authorized to respond to this client tool request.', {
                extensions: { code: 'FORBIDDEN' },
            });
        }

        try {
            const parsedMedia = ParseClientToolMedia(media);
            // `=== true` narrows the union; this package compiles without strictNullChecks.
            const found = ClientToolRequestManager.Instance.ReceiveResponse(parsedMedia.ok === true
                ? {
                    RequestID: requestID,
                    Success: success,
                    Result: result ? JSON.parse(result) : undefined,
                    ErrorMessage: errorMessage,
                    Media: parsedMedia.media.length ? parsedMedia.media : undefined
                }
                : {
                    RequestID: requestID,
                    Success: false,
                    ErrorMessage: `Client tool media rejected: ${parsedMedia.error}`
                }, callerUserID);

            if (!found) {
                LogError(`RespondToClientToolRequest: no pending request for ${requestID} (may have timed out)`);
            }
            return found;
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`RespondToClientToolRequest error: ${msg}`);
            ClientToolRequestManager.Instance.ReceiveResponse({
                RequestID: requestID,
                Success: false,
                ErrorMessage: `Client tool response rejected: ${msg}`
            }, callerUserID);
            return false;
        }
    }

    /**
     * Client sends enriched tool definitions after running decorators.
     * The server stores them per session for LLM prompt injection.
     */
    @Mutation(() => Boolean)
    async UpdateClientToolDefinitions(
        @Arg('sessionID') sessionID: string,
        @Arg('tools') toolsJson: string,
        @Ctx() context: AppContext = {} as AppContext
    ): Promise<boolean> {
        const callerUserID = ResolveClientToolCallerUserID(context);
        if (!callerUserID) {
            LogError('UpdateClientToolDefinitions: rejected unauthenticated or unscoped caller');
            throw new GraphQLError('Authentication required to update client tool definitions.', {
                extensions: { code: 'UNAUTHENTICATED' },
            });
        }

        if (!sessionID || !sessionID.trim()) {
            LogError('UpdateClientToolDefinitions: sessionID is required');
            return false;
        }

        if (typeof toolsJson !== 'string' || Buffer.byteLength(toolsJson, 'utf8') > MAX_CLIENT_TOOL_DEFINITIONS_JSON_BYTES) {
            LogError(`UpdateClientToolDefinitions: tools payload exceeds ${MAX_CLIENT_TOOL_DEFINITIONS_JSON_BYTES} bytes`);
            return false;
        }

        const existingOwner = ClientToolRequestManager.Instance.GetSessionOwner?.(sessionID);
        if (existingOwner && !ClientToolOwnersMatch(existingOwner, callerUserID)) {
            LogError(`UpdateClientToolDefinitions: rejected unauthorized write for session ${sessionID}`);
            throw new GraphQLError('Not authorized to update client tool definitions for this session.', {
                extensions: { code: 'FORBIDDEN' },
            });
        }

        let tools: ClientToolMetadata[];
        try {
            const parsed: unknown = JSON.parse(toolsJson);
            if (!Array.isArray(parsed)) {
                LogError('UpdateClientToolDefinitions: tools must be a JSON array');
                return false;
            }
            if (parsed.length > ClientToolRequestManager.MAX_TOOLS_PER_SESSION) {
                LogError(`UpdateClientToolDefinitions: tools count ${parsed.length} exceeds limit ${ClientToolRequestManager.MAX_TOOLS_PER_SESSION}`);
                return false;
            }
            if (!parsed.every(isValidClientToolDefinition)) {
                LogError('UpdateClientToolDefinitions: every tool definition must be an object with a non-empty Name');
                return false;
            }
            tools = parsed;
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`UpdateClientToolDefinitions error: ${msg}`);
            return false;
        }

        const stored = ClientToolRequestManager.Instance.SetSessionTools(sessionID, tools, callerUserID);
        if (stored === false) {
            LogError(`UpdateClientToolDefinitions: rejected write for session ${sessionID}`);
            throw new GraphQLError('Not authorized to update client tool definitions for this session.', {
                extensions: { code: 'FORBIDDEN' },
            });
        }
        LogStatus(`UpdateClientToolDefinitions: stored ${tools.length} tools for session ${sessionID}`);
        return true;
    }
}
