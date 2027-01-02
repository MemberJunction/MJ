/**
 * @fileoverview MCP GraphQL Resolver
 *
 * Provides GraphQL mutations for MCP (Model Context Protocol) operations
 * including tool synchronization with progress streaming and OAuth management.
 */

import { Resolver, Mutation, Query, Subscription, Arg, Ctx, Root, Field, Int, ObjectType, InputType, PubSub, registerEnumType } from 'type-graphql';
import { PubSubEngine } from 'type-graphql';
import { LogError, LogStatus, LogStatusEx, UserInfo, Metadata, RunView } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    IsAllowedMCPOAuthRedirectUrl,
    MCPClientManager,
    MCPSyncToolsResult,
    MCPToolCallResult,
    OAuthAuthorizationRequiredError,
    OAuthReauthorizationRequiredError,
    OAuthManager,
    TokenManager
} from '@memberjunction/ai-mcp-client';
import { AppContext } from '../types.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { PublishStatusUpdate, StatusUpdateOwnerKey } from '../generic/PushStatusResolver.js';
import { GraphQLJSONObject } from 'graphql-type-json';
import { configInfo } from '../config.js';
import { RefuseImpersonationSessions, RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { GetImpersonationSession } from '../auth/impersonationGuard.js';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';
import { IsNonLoopbackPublicUrl } from '../oauth/connectedAccountStateCrypto.js';

/**
 * Validates that a caller-supplied record id is a UUID before it is interpolated into a SQL
 * filter, and returns it escaped. A validated UUID cannot carry SQL.
 */
function sqlUuid(value: string, argName: string): string {
    if (typeof value !== 'string' || !IsValidUUID(value)) {
        throw new Error(`${argName} must be a UUID`);
    }
    return EscapeSQLString(value);
}

/**
 * Input type for syncing MCP tools
 */
@InputType()
export class SyncMCPToolsInput {
    /**
     * The ID of the MCP server connection to sync tools for
     */
    @Field()
    ConnectionID: string;

    /**
     * Optional flag to force a full sync even if recently synced
     */
    @Field({ nullable: true })
    ForceSync?: boolean;
}

/**
 * Output type for MCP tool sync results
 */
@ObjectType()
export class SyncMCPToolsResult {
    /**
     * Whether the sync operation succeeded
     */
    @Field()
    Success: boolean;

    /**
     * Error message if the operation failed
     */
    @Field({ nullable: true })
    ErrorMessage?: string;

    /**
     * Number of tools newly added
     */
    @Field()
    Added: number;

    /**
     * Number of tools updated
     */
    @Field()
    Updated: number;

    /**
     * Number of tools marked as deprecated
     */
    @Field()
    Deprecated: number;

    /**
     * Total number of tools after sync
     */
    @Field()
    Total: number;

    /**
     * Name of the MCP server that was synced
     */
    @Field({ nullable: true })
    ServerName?: string;

    /**
     * Connection name that was synced
     */
    @Field({ nullable: true })
    ConnectionName?: string;

    /**
     * Whether OAuth authorization is required before connecting
     */
    @Field({ nullable: true })
    RequiresOAuth?: boolean;

    /**
     * OAuth authorization URL if authorization is required
     */
    @Field({ nullable: true })
    AuthorizationUrl?: string;

    /**
     * OAuth state parameter for tracking the authorization flow
     */
    @Field({ nullable: true })
    StateParameter?: string;

    /**
     * Whether OAuth re-authorization is required
     */
    @Field({ nullable: true })
    RequiresReauthorization?: boolean;

    /**
     * Reason for re-authorization if required
     */
    @Field({ nullable: true })
    ReauthorizationReason?: string;
}

/**
 * Input type for executing an MCP tool
 */
@InputType()
export class ExecuteMCPToolInput {
    /**
     * The ID of the MCP server connection to use
     */
    @Field()
    ConnectionID: string;

    /**
     * The ID of the tool to execute (from MCP Server Tools entity)
     */
    @Field()
    ToolID: string;

    /**
     * The name of the tool to execute
     */
    @Field()
    ToolName: string;

    /**
     * JSON string of input arguments to pass to the tool
     */
    @Field({ nullable: true })
    InputArgs?: string;
}

/**
 * Output type for MCP tool execution results
 */
@ObjectType()
export class ExecuteMCPToolResult {
    /**
     * Whether the tool execution succeeded
     */
    @Field()
    Success: boolean;

    /**
     * Error message if the execution failed
     */
    @Field({ nullable: true })
    ErrorMessage?: string;

    /**
     * The result returned by the tool (JSON)
     */
    @Field(() => GraphQLJSONObject, { nullable: true })
    Result?: Record<string, unknown> | null;

    /**
     * Execution duration in milliseconds
     */
    @Field({ nullable: true })
    DurationMs?: number;
}

/**
 * Progress message type for sync status updates
 */
interface SyncProgressMessage {
    resolver: string;
    type: string;
    status: 'ok' | 'error';
    connectionId: string;
    phase: 'connecting' | 'listing' | 'syncing' | 'complete' | 'error';
    message: string;
    progress?: {
        current?: number;
        total?: number;
        percentage?: number;
    };
    result?: {
        added: number;
        updated: number;
        deprecated: number;
        total: number;
    };
}

// ============================================================================
// OAuth GraphQL Types
// ============================================================================

/**
 * OAuth authorization status enum
 */
enum MCPOAuthStatus {
    PENDING = 'PENDING',
    COMPLETED = 'COMPLETED',
    FAILED = 'FAILED',
    EXPIRED = 'EXPIRED'
}

// Register the enum with TypeGraphQL
registerEnumType(MCPOAuthStatus, {
    name: 'MCPOAuthStatus',
    description: 'Status of an OAuth authorization flow'
});

/**
 * Input for initiating OAuth authorization
 */
@InputType()
export class InitiateMCPOAuthInput {
    @Field()
    ConnectionID: string;

    @Field({ nullable: true })
    AdditionalScopes?: string;

    @Field({ nullable: true, description: 'Frontend URL to use as redirect_uri. When provided, the frontend handles the OAuth callback instead of the API server.' })
    FrontendCallbackUrl?: string;
}

/**
 * Input for checking OAuth status
 */
@InputType()
export class GetMCPOAuthStatusInput {
    @Field()
    StateParameter: string;
}

/**
 * Input for revoking OAuth credentials
 */
@InputType()
export class RevokeMCPOAuthInput {
    @Field()
    ConnectionID: string;

    @Field({ nullable: true })
    Reason?: string;
}

/**
 * Input for refreshing OAuth tokens
 */
@InputType()
export class RefreshMCPOAuthTokenInput {
    @Field()
    ConnectionID: string;
}

/**
 * Result from initiating OAuth authorization
 */
@ObjectType()
export class InitiateMCPOAuthResult {
    @Field()
    Success: boolean;

    @Field({ nullable: true })
    ErrorMessage?: string;

    @Field({ nullable: true })
    AuthorizationUrl?: string;

    @Field({ nullable: true })
    StateParameter?: string;

    @Field({ nullable: true })
    ExpiresAt?: Date;

    @Field({ nullable: true })
    UsedDynamicRegistration?: boolean;
}

/**
 * Result from checking OAuth status
 */
@ObjectType()
export class MCPOAuthStatusResult {
    @Field()
    Success: boolean;

    @Field({ nullable: true })
    ErrorMessage?: string;

    @Field(() => MCPOAuthStatus, { nullable: true })
    Status?: MCPOAuthStatus;

    @Field({ nullable: true })
    ConnectionID?: string;

    @Field({ nullable: true })
    InitiatedAt?: Date;

    @Field({ nullable: true })
    CompletedAt?: Date;

    @Field({ nullable: true })
    AuthErrorCode?: string;

    @Field({ nullable: true })
    AuthErrorDescription?: string;

    @Field({ nullable: true })
    IsRetryable?: boolean;
}

/**
 * Result from revoking OAuth credentials
 */
@ObjectType()
export class RevokeMCPOAuthResult {
    @Field()
    Success: boolean;

    @Field({ nullable: true })
    ErrorMessage?: string;

    @Field({ nullable: true })
    ConnectionID?: string;
}

/**
 * Result from refreshing OAuth tokens
 */
@ObjectType()
export class RefreshMCPOAuthTokenResult {
    @Field()
    Success: boolean;

    @Field({ nullable: true })
    ErrorMessage?: string;

    @Field({ nullable: true })
    ExpiresAt?: Date;

    @Field({ nullable: true })
    RequiresReauthorization?: boolean;
}

/**
 * OAuth connection status information
 */
@ObjectType()
export class MCPOAuthConnectionStatus {
    @Field()
    ConnectionID: string;

    @Field()
    IsOAuthEnabled: boolean;

    @Field()
    HasValidTokens: boolean;

    @Field({ nullable: true })
    IsAccessTokenExpired?: boolean;

    @Field({ nullable: true })
    TokenExpiresAt?: Date;

    @Field({ nullable: true })
    HasRefreshToken?: boolean;

    @Field()
    RequiresReauthorization: boolean;

    @Field({ nullable: true })
    ReauthorizationReason?: string;

    @Field({ nullable: true })
    IssuerUrl?: string;

    @Field({ nullable: true })
    GrantedScopes?: string;
}

// ========================================
// Subscription Topics and Types
// ========================================

/** PubSub topic for MCP OAuth events */
export const MCP_OAUTH_EVENTS_TOPIC = 'MCP_OAUTH_EVENTS';

/**
 * OAuth event types for subscriptions
 */
export type MCPOAuthEventType =
    | 'authorizationRequired'
    | 'authorizationCompleted'
    | 'tokenRefreshed'
    | 'tokenRefreshFailed';

/**
 * Payload interface for OAuth subscription events.
 * `ownerKey` is a server-side principal filter key (never exposed on the GraphQL schema).
 */
export interface MCPOAuthEventPayload {
    eventType: MCPOAuthEventType;
    connectionId: string;
    timestamp: string;
    /** Authenticated owner principal key used strictly by {@link MCPOAuthEventFilter}. Never serialized to GraphQL. */
    ownerKey: string;
    authorizationUrl?: string;
    stateParameter?: string;
    errorMessage?: string;
    requiresReauthorization?: boolean;
}

/**
 * Fail-closed subscription filter for `onMCPOAuthEvent` (F-12).
 * Delivers an MCP OAuth event ONLY to the authenticated, non-scope-limited, non-impersonated
 * subscriber whose principal key matches `payload.ownerKey`.
 */
export function MCPOAuthEventFilter({
    payload,
    context,
}: {
    payload: MCPOAuthEventPayload;
    context?: AppContext;
}): boolean {
    const subscriberUser = context?.userPayload?.userRecord as UserInfo | undefined;
    if (
        !subscriberUser ||
        IsScopeLimitedPrincipal(subscriberUser) ||
        GetImpersonationSession(context?.userPayload) !== null ||
        GetImpersonationSession(subscriberUser) !== null
    ) {
        return false;
    }
    const subscriberKey = StatusUpdateOwnerKey(subscriberUser);
    const payloadKey = payload?.ownerKey;
    if (!subscriberKey || !payloadKey) {
        return false; // fail closed — missing principal key on either side never delivers
    }
    return UUIDsEqual(payloadKey, subscriberKey);
}

/**
 * Notification type for OAuth events
 */
@ObjectType()
export class MCPOAuthEventNotification {
    @Field()
    EventType: string;

    @Field()
    ConnectionID: string;

    @Field()
    Timestamp: Date;

    @Field({ nullable: true })
    AuthorizationUrl?: string;

    @Field({ nullable: true })
    StateParameter?: string;

    @Field({ nullable: true })
    ErrorMessage?: string;

    @Field({ nullable: true })
    RequiresReauthorization?: boolean;
}

/**
 * Summary of an MCP Server Tool record — only the fields needed for
 * paginated card/list display. Heavy fields (InputSchema, OutputSchema,
 * Annotations) are intentionally excluded to keep responses small.
 */
@ObjectType()
export class MCPToolSummary {
    @Field()
    ID: string;

    @Field()
    MCPServerID: string;

    @Field()
    ToolName: string;

    @Field({ nullable: true })
    ToolTitle?: string;

    @Field({ nullable: true })
    ToolDescription?: string;

    @Field()
    Status: string;

    /**
     * MCP Server display name (from the vwMCPServerTools view — column name is "MCPServer").
     */
    @Field({ nullable: true })
    ServerName?: string;
}

/**
 * Paginated result for MCPToolSummary listings.
 */
@ObjectType()
export class MCPToolPageResult {
    @Field(() => [MCPToolSummary])
    items: MCPToolSummary[];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => Int)
    totalCount: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    hasMore: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

/**
 * Count-per-server aggregate.
 */
@ObjectType()
export class MCPToolServerCount {
    @Field()
    serverID: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    serverName: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => Int)
    count: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

/**
 * Count-per-category aggregate. Category is derived from the ToolName
 * prefix (substring before first underscore).
 */
@ObjectType()
export class MCPToolCategoryCount {
    @Field()
    category: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => Int)
    count: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

/**
 * Top-level counts payload for MCP tool group/badge displays.
 */
@ObjectType()
export class MCPToolCountsResult {
    @Field(() => Int)
    totalCount: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => [MCPToolServerCount])
    countByServer: MCPToolServerCount[];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => [MCPToolCategoryCount])
    countByCategory: MCPToolCategoryCount[];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

/**
 * MCP Resolver for GraphQL operations
 */
@RefuseScopeLimitedPrincipals()
@Resolver()
export class MCPResolver extends ResolverBase {
    /**
     * Syncs tools from an MCP server connection to the database.
     * Publishes progress updates via the statusUpdates subscription.
     *
     * @param input The sync input parameters
     * @param ctx The GraphQL context
     * @param pubSub PubSub engine for progress updates
     * @returns The sync result
     */
    @Mutation(() => SyncMCPToolsResult)
    async SyncMCPTools(
        @Arg('input') input: SyncMCPToolsInput,
        @Ctx() ctx: AppContext,
        @PubSub() pubSub: PubSubEngine
    ): Promise<SyncMCPToolsResult> {
        const user = ctx.userPayload.userRecord;
        if (!user) {
            return this.createErrorResult('User is not authenticated');
        }

        const { ConnectionID } = input;
        const sessionId = ctx.userPayload.sessionId;

        try {
            // Check API key scope authorization
            await this.CheckAPIKeyScopeAuthorization('mcp:sync', ConnectionID, ctx.userPayload);

            // Get the MCP client manager instance and ensure it's initialized
            const manager = MCPClientManager.Instance;
            const publicUrl = this.getPublicUrl();
            await manager.initialize(user, { publicUrl });

            // Publish initial progress
            this.publishProgress(pubSub, sessionId, user.ID, ConnectionID, 'connecting', 'Connecting to MCP server...');

            // Connect if not already connected (per-user for OAuth2 / user-delegated connections)
            const isConnected = manager.isConnected(ConnectionID, user);
            if (!isConnected) {
                LogStatus(`MCPResolver: Connecting to MCP server for connection ${ConnectionID}`);
                try {
                    await manager.connect(ConnectionID, { contextUser: user });
                } catch (connectError) {
                    // Check for OAuth authorization required
                    if (connectError instanceof OAuthAuthorizationRequiredError) {
                        const authError = connectError as OAuthAuthorizationRequiredError;
                        this.publishProgress(pubSub, sessionId, user.ID, ConnectionID, 'error',
                            `OAuth authorization required. Please authorize at: ${authError.authorizationUrl}`);
                        return this.createOAuthRequiredResult(authError.authorizationUrl, authError.stateParameter);
                    }
                    if (connectError instanceof OAuthReauthorizationRequiredError) {
                        const reAuthError = connectError as OAuthReauthorizationRequiredError;
                        this.publishProgress(pubSub, sessionId, user.ID, ConnectionID, 'error',
                            `OAuth re-authorization required: ${reAuthError.reason}`);
                        return this.createOAuthReauthorizationResult(reAuthError.reason, reAuthError.authorizationUrl, reAuthError.stateParameter);
                    }
                    const connectErrorMsg = connectError instanceof Error ? connectError.message : String(connectError);
                    this.publishProgress(pubSub, sessionId, user.ID, ConnectionID, 'error', `Connection failed: ${connectErrorMsg}`);
                    return this.createErrorResult(`Failed to connect to MCP server: ${connectErrorMsg}`);
                }
            }

            // Get connection info for the result
            const connectionInfo = manager.getConnectionInfo(ConnectionID, user);
            const serverName = connectionInfo?.serverName || 'Unknown Server';
            const connectionName = connectionInfo?.connectionName || 'Unknown Connection';

            // Publish listing progress
            this.publishProgress(pubSub, sessionId, user.ID, ConnectionID, 'listing', 'Discovering tools from MCP server...');

            // Perform the sync with event listening for granular progress
            LogStatus(`MCPResolver: Starting tool sync for connection ${ConnectionID}`);

            // Subscribe to manager events for this sync
            const eventHandler = (event: { type: string; data?: Record<string, unknown> }) => {
                if (event.type === 'toolsSynced') {
                    const data = event.data as { added: number; updated: number; deprecated: number; total: number } | undefined;
                    this.publishProgress(pubSub, sessionId, user.ID, ConnectionID, 'complete', 'Tool sync complete', {
                        added: data?.added || 0,
                        updated: data?.updated || 0,
                        deprecated: data?.deprecated || 0,
                        total: data?.total || 0
                    });
                }
            };
            manager.addEventListener('toolsSynced', eventHandler);

            // Publish syncing progress
            this.publishProgress(pubSub, sessionId, user.ID, ConnectionID, 'syncing', 'Synchronizing tools to database...');

            // Perform the sync; always detach the listener, even if syncTools throws, so failed
            // syncs don't stack handlers on the shared manager.
            let syncResult: MCPSyncToolsResult;
            try {
                syncResult = await manager.syncTools(ConnectionID, { contextUser: user });
            } finally {
                manager.removeEventListener('toolsSynced', eventHandler);
            }

            if (!syncResult.success) {
                this.publishProgress(pubSub, sessionId, user.ID, ConnectionID, 'error', `Sync failed: ${syncResult.error}`);
                return this.createErrorResult(syncResult.error || 'Tool sync failed');
            }

            // Publish final completion
            this.publishProgress(pubSub, sessionId, user.ID, ConnectionID, 'complete',
                `Sync complete: ${syncResult.added} added, ${syncResult.updated} updated, ${syncResult.deprecated} deprecated`,
                {
                    added: syncResult.added,
                    updated: syncResult.updated,
                    deprecated: syncResult.deprecated,
                    total: syncResult.total
                }
            );

            LogStatus(`MCPResolver: Tool sync complete for ${ConnectionID} - Added: ${syncResult.added}, Updated: ${syncResult.updated}, Deprecated: ${syncResult.deprecated}, Total: ${syncResult.total}`);

            return {
                Success: true,
                Added: syncResult.added,
                Updated: syncResult.updated,
                Deprecated: syncResult.deprecated,
                Total: syncResult.total,
                ServerName: serverName,
                ConnectionName: connectionName
            };
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            LogError(`MCPResolver: Error syncing tools for ${ConnectionID}: ${errorMsg}`);
            this.publishProgress(pubSub, sessionId, user.ID, ConnectionID, 'error', `Error: ${errorMsg}`);
            return this.createErrorResult(errorMsg);
        }
    }

    /**
     * Executes an MCP tool and returns the result.
     *
     * @param input The execution input parameters
     * @param ctx The GraphQL context
     * @returns The execution result
     */
    @Mutation(() => ExecuteMCPToolResult)
    async ExecuteMCPTool(
        @Arg('input') input: ExecuteMCPToolInput,
        @Ctx() ctx: AppContext
    ): Promise<ExecuteMCPToolResult> {
        const user = ctx.userPayload.userRecord;
        if (!user) {
            return {
                Success: false,
                ErrorMessage: 'User is not authenticated'
            };
        }

        const { ConnectionID, ToolID, ToolName, InputArgs } = input;
        const startTime = Date.now();

        try {
            // Check API key scope authorization
            LogStatusEx({ message: `MCPResolver: [${ToolName}] Step 1 - Checking API key authorization...`, verboseOnly: true });
            await this.CheckAPIKeyScopeAuthorization('mcp:execute', ConnectionID, ctx.userPayload);
            LogStatusEx({ message: `MCPResolver: [${ToolName}] Step 1 complete - Authorization passed (${Date.now() - startTime}ms)`, verboseOnly: true });

            // Get the MCP client manager instance and ensure it's initialized
            LogStatusEx({ message: `MCPResolver: [${ToolName}] Step 2 - Initializing MCP client manager...`, verboseOnly: true });
            const manager = MCPClientManager.Instance;
            const publicUrl = this.getPublicUrl();
            await manager.initialize(user, { publicUrl });
            LogStatusEx({ message: `MCPResolver: [${ToolName}] Step 2 complete - Manager initialized (${Date.now() - startTime}ms)`, verboseOnly: true });

            // Connect if not already connected (per-user for OAuth2 / user-delegated connections)
            const isConnected = manager.isConnected(ConnectionID, user);
            LogStatusEx({ message: `MCPResolver: [${ToolName}] Step 3 - Connection status: ${isConnected ? 'already connected' : 'needs connection'}`, verboseOnly: true });
            if (!isConnected) {
                LogStatus(`MCPResolver: [${ToolName}] Connecting to MCP server for connection ${ConnectionID}...`);
                try {
                    await manager.connect(ConnectionID, { contextUser: user });
                    LogStatusEx({ message: `MCPResolver: [${ToolName}] Step 3 complete - Connected (${Date.now() - startTime}ms)`, verboseOnly: true });
                } catch (connectError) {
                    // Check for OAuth authorization required
                    if (connectError instanceof OAuthAuthorizationRequiredError) {
                        const authError = connectError as OAuthAuthorizationRequiredError;
                        LogError(`MCPResolver: [${ToolName}] OAuth authorization required`);
                        return {
                            Success: false,
                            ErrorMessage: `OAuth authorization required. Please authorize at: ${authError.authorizationUrl}`,
                            Result: {
                                requiresOAuth: true,
                                authorizationUrl: authError.authorizationUrl,
                                stateParameter: authError.stateParameter
                            }
                        };
                    }
                    if (connectError instanceof OAuthReauthorizationRequiredError) {
                        const reAuthError = connectError as OAuthReauthorizationRequiredError;
                        LogError(`MCPResolver: [${ToolName}] OAuth re-authorization required: ${reAuthError.reason}`);
                        return {
                            Success: false,
                            ErrorMessage: `OAuth re-authorization required: ${reAuthError.reason}`,
                            Result: {
                                requiresReauthorization: true,
                                reason: reAuthError.reason,
                                authorizationUrl: reAuthError.authorizationUrl,
                                stateParameter: reAuthError.stateParameter
                            }
                        };
                    }
                    const connectErrorMsg = connectError instanceof Error ? connectError.message : String(connectError);
                    LogError(`MCPResolver: [${ToolName}] Connection failed: ${connectErrorMsg}`);
                    return {
                        Success: false,
                        ErrorMessage: `Failed to connect to MCP server: ${connectErrorMsg}`
                    };
                }
            }

            // Parse input arguments
            LogStatusEx({ message: `MCPResolver: [${ToolName}] Step 4 - Parsing input arguments...`, verboseOnly: true });
            let parsedArgs: Record<string, unknown> = {};
            if (InputArgs) {
                try {
                    parsedArgs = JSON.parse(InputArgs);
                    if (configInfo.loggingSettings.graphql.logVariables) {
                        LogStatus(`MCPResolver: [${ToolName}] Parsed args: ${JSON.stringify(parsedArgs)}`);
                    } else {
                        LogStatus(`MCPResolver: [${ToolName}] tool invoked`);
                    }
                } catch (parseError) {
                    LogError(`MCPResolver: [${ToolName}] Failed to parse InputArgs: ${parseError}`);
                    return {
                        Success: false,
                        ErrorMessage: 'Invalid JSON in InputArgs'
                    };
                }
            }
            LogStatusEx({ message: `MCPResolver: [${ToolName}] Step 4 complete - Args parsed (${Date.now() - startTime}ms)`, verboseOnly: true });

            // Call the tool
            LogStatusEx({ message: `MCPResolver: [${ToolName}] Step 5 - Calling tool on connection ${ConnectionID}...`, verboseOnly: true });
            LogStatusEx({ message: `MCPResolver: [${ToolName}] Tool ID: ${ToolID}`, verboseOnly: true });
            const result: MCPToolCallResult = await manager.callTool(
                ConnectionID,
                ToolName,
                { arguments: parsedArgs },
                { contextUser: user }
            );
            LogStatusEx({ message: `MCPResolver: [${ToolName}] Step 5 complete - Tool call returned (${Date.now() - startTime}ms)`, verboseOnly: true });

            // Format the result for the response - wrap in object for GraphQLJSONObject
            let formattedResult: Record<string, unknown> | null = null;
            if (result.content && result.content.length > 0) {
                // If there's only one text content block, try to parse as JSON object
                if (result.content.length === 1 && result.content[0].type === 'text') {
                    const textContent = result.content[0].text;
                    // Try to parse as JSON object
                    if (textContent && (textContent.startsWith('{') || textContent.startsWith('['))) {
                        try {
                            const parsed = JSON.parse(textContent);
                            // Wrap arrays in an object
                            if (Array.isArray(parsed)) {
                                formattedResult = { items: parsed };
                            } else if (typeof parsed === 'object' && parsed !== null) {
                                formattedResult = parsed as Record<string, unknown>;
                            } else {
                                formattedResult = { value: parsed };
                            }
                        } catch {
                            // Keep as wrapped string if not valid JSON
                            formattedResult = { text: textContent };
                        }
                    } else {
                        // Wrap plain text in object
                        formattedResult = { text: textContent };
                    }
                } else {
                    // Return all content blocks wrapped in object
                    formattedResult = { content: result.content };
                }
            }

            // Use structuredContent if available (already an object)
            if (result.structuredContent) {
                formattedResult = result.structuredContent as Record<string, unknown>;
            }

            LogStatusEx({ message: `MCPResolver: [${ToolName}] Step 6 complete - Result formatted (${Date.now() - startTime}ms)`, verboseOnly: true });
            LogStatus(`MCPResolver: [${ToolName}] Tool execution complete - Success: ${result.success}, Duration: ${result.durationMs}ms, Total time: ${Date.now() - startTime}ms`);

            return {
                Success: result.success,
                ErrorMessage: result.error,
                Result: formattedResult,
                DurationMs: result.durationMs
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            const stack = error instanceof Error ? error.stack : '';
            LogError(`MCPResolver: [${ToolName}] Error after ${Date.now() - startTime}ms: ${errorMsg}`);
            LogError(`MCPResolver: [${ToolName}] Stack: ${stack}`);
            return {
                Success: false,
                ErrorMessage: errorMsg
            };
        }
    }

    // ========================================================================
    // OAuth Operations
    // ========================================================================

    /**
     * Gets OAuth connection status for an MCP connection.
     *
     * @param connectionId - The MCP Server Connection ID
     * @param ctx - GraphQL context
     * @returns OAuth connection status
     */
    @RefuseImpersonationSessions()
    @Query(() => MCPOAuthConnectionStatus)
    async GetMCPOAuthConnectionStatus(
        @Arg('ConnectionID') connectionId: string,
        @Ctx() ctx: AppContext
    ): Promise<MCPOAuthConnectionStatus> {
        const user = ctx.userPayload?.userRecord as UserInfo | undefined;
        const refusal = this.getOAuthSessionRefusalReason(ctx, user);
        if (refusal || !user) {
            return {
                ConnectionID: connectionId,
                IsOAuthEnabled: false,
                HasValidTokens: false,
                RequiresReauthorization: false,
                ReauthorizationReason: refusal ?? 'User is not authenticated'
            };
        }

        try {
            // Load connection and server config
            const config = await this.loadConnectionOAuthConfig(connectionId, user);

            if (!config) {
                return {
                    ConnectionID: connectionId,
                    IsOAuthEnabled: false,
                    HasValidTokens: false,
                    RequiresReauthorization: false,
                    ReauthorizationReason: 'Connection not found'
                };
            }

            if (!config.OAuthIssuerURL) {
                return {
                    ConnectionID: connectionId,
                    IsOAuthEnabled: false,
                    HasValidTokens: false,
                    RequiresReauthorization: false
                };
            }

            // Get status from OAuthManager
            const oauthManager = new OAuthManager();
            const status = await oauthManager.getConnectionStatus(connectionId, config, user);

            return {
                ConnectionID: status.connectionId,
                IsOAuthEnabled: status.isOAuthEnabled,
                HasValidTokens: status.hasValidTokens,
                IsAccessTokenExpired: status.isAccessTokenExpired,
                TokenExpiresAt: status.tokenExpiresAt,
                HasRefreshToken: status.hasRefreshToken,
                RequiresReauthorization: status.requiresReauthorization,
                ReauthorizationReason: status.reauthorizationReason,
                IssuerUrl: status.issuerUrl,
                GrantedScopes: status.grantedScopes
            };
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            LogError(`MCPResolver: GetMCPOAuthConnectionStatus failed: ${errorMsg}`);
            return {
                ConnectionID: connectionId,
                IsOAuthEnabled: false,
                HasValidTokens: false,
                RequiresReauthorization: true,
                ReauthorizationReason: errorMsg
            };
        }
    }

    /**
     * Gets OAuth authorization flow status by state parameter.
     *
     * @param input - Input containing state parameter
     * @param ctx - GraphQL context
     * @returns OAuth status result
     */
    @RefuseImpersonationSessions()
    @Query(() => MCPOAuthStatusResult)
    async GetMCPOAuthStatus(
        @Arg('input') input: GetMCPOAuthStatusInput,
        @Ctx() ctx: AppContext
    ): Promise<MCPOAuthStatusResult> {
        const user = ctx.userPayload?.userRecord as UserInfo | undefined;
        const refusal = this.getOAuthSessionRefusalReason(ctx, user);
        if (refusal || !user) {
            return {
                Success: false,
                ErrorMessage: refusal ?? 'User is not authenticated'
            };
        }

        try {
            const rv = new RunView();
            const lookupUser = this.tryGetSystemUser() ?? user;
            const result = await rv.RunView<{
                ID: string;
                MCPServerConnectionID: string;
                UserID: string;
                Status: string;
                InitiatedAt: Date;
                CompletedAt: Date | null;
                ErrorCode: string | null;
                ErrorDescription: string | null;
            }>({
                EntityName: 'MJ: O Auth Authorization States',
                ExtraFilter: `StateParameter='${EscapeSQLString(input.StateParameter)}'`,
                Fields: ['ID', 'MCPServerConnectionID', 'UserID', 'Status', 'InitiatedAt', 'CompletedAt', 'ErrorCode', 'ErrorDescription'],
                ResultType: 'simple'
            }, lookupUser);

            if (!result.Success || !result.Results || result.Results.length === 0) {
                return {
                    Success: false,
                    ErrorMessage: 'Authorization state not found',
                    IsRetryable: true
                };
            }

            const state = result.Results[0];
            if (!UUIDsEqual(state.UserID, user.ID)) {
                return {
                    Success: false,
                    ErrorMessage: 'Authorization state not found',
                    IsRetryable: false
                };
            }

            const statusMap: Record<string, MCPOAuthStatus> = {
                'Pending': MCPOAuthStatus.PENDING,
                'Completed': MCPOAuthStatus.COMPLETED,
                'Failed': MCPOAuthStatus.FAILED,
                'Expired': MCPOAuthStatus.EXPIRED
            };

            return {
                Success: true,
                Status: statusMap[state.Status] ?? MCPOAuthStatus.PENDING,
                ConnectionID: state.MCPServerConnectionID,
                InitiatedAt: new Date(state.InitiatedAt),
                CompletedAt: state.CompletedAt ? new Date(state.CompletedAt) : undefined,
                AuthErrorCode: state.ErrorCode ?? undefined,
                AuthErrorDescription: state.ErrorDescription ?? undefined,
                IsRetryable: state.Status === 'Failed' || state.Status === 'Expired'
            };
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            LogError(`MCPResolver: GetMCPOAuthStatus failed: ${errorMsg}`);
            return {
                Success: false,
                ErrorMessage: errorMsg
            };
        }
    }

    /**
     * Initiates an OAuth authorization flow for an MCP connection.
     *
     * @param input - Input containing connection ID and optional scopes
     * @param ctx - GraphQL context
     * @returns Initiation result with authorization URL
     */
    @RefuseImpersonationSessions()
    @Mutation(() => InitiateMCPOAuthResult)
    async InitiateMCPOAuth(
        @Arg('input') input: InitiateMCPOAuthInput,
        @Ctx() ctx: AppContext
    ): Promise<InitiateMCPOAuthResult> {
        const user = ctx.userPayload?.userRecord as UserInfo | undefined;
        const refusal = this.getOAuthSessionRefusalReason(ctx, user);
        if (refusal || !user) {
            return {
                Success: false,
                ErrorMessage: refusal ?? 'User is not authenticated'
            };
        }

        if (!IsValidUUID(input.ConnectionID)) {
            return {
                Success: false,
                ErrorMessage: 'ConnectionID must be a valid UUID'
            };
        }

        try {
            // Check API key scope authorization
            await this.CheckAPIKeyScopeAuthorization('mcp:oauth', input.ConnectionID, ctx.userPayload);

            // Validate FrontendCallbackUrl against explicit allowlisted origins (never javascript:, never '*' wildcard)
            const publicUrl = this.getPublicUrl();
            const originPolicy = this.resolveAllowedOAuthOrigins(publicUrl);
            if (input.FrontendCallbackUrl !== undefined && input.FrontendCallbackUrl !== null && input.FrontendCallbackUrl !== '') {
                if (
                    !IsAllowedMCPOAuthRedirectUrl(input.FrontendCallbackUrl, originPolicy.AllowedOrigins, {
                        AllowAnyLoopbackOrigin: originPolicy.AllowAnyLoopbackOrigin,
                    })
                ) {
                    return {
                        Success: false,
                        ErrorMessage: 'FrontendCallbackUrl is not an allowed redirect target'
                    };
                }
            }

            // Load connection and server config
            const config = await this.loadConnectionOAuthConfig(input.ConnectionID, user);

            if (!config) {
                return {
                    Success: false,
                    ErrorMessage: 'Connection not found'
                };
            }

            if (!config.OAuthIssuerURL) {
                return {
                    Success: false,
                    ErrorMessage: 'OAuth is not configured for this connection'
                };
            }

            // Merge additional scopes if provided
            let scopes = config.OAuthScopes;
            if (input.AdditionalScopes) {
                scopes = scopes
                    ? `${scopes} ${input.AdditionalScopes}`
                    : input.AdditionalScopes;
            }

            const oauthConfig = {
                ...config,
                OAuthScopes: scopes
            };

            // Initiate the OAuth flow
            const oauthManager = new OAuthManager();

            // Build options for the OAuth flow
            const oauthOptions: {
                frontendReturnUrl?: string;
                frontendCallbackUrl?: string;
                allowedOrigins?: readonly string[];
                allowAnyLoopbackOrigin?: boolean;
            } = {};
            if (input.FrontendCallbackUrl) {
                oauthOptions.frontendCallbackUrl = input.FrontendCallbackUrl;
                oauthOptions.allowedOrigins = originPolicy.AllowedOrigins;
                oauthOptions.allowAnyLoopbackOrigin = originPolicy.AllowAnyLoopbackOrigin;
            }

            const result = await oauthManager.initiateAuthorizationFlow(
                input.ConnectionID,
                config.MCPServerID,
                oauthConfig,
                publicUrl,
                user,
                Object.keys(oauthOptions).length > 0 ? oauthOptions : undefined
            );

            LogStatus(`MCPResolver: Initiated OAuth flow for connection ${input.ConnectionID}`);

            return {
                Success: result.success,
                ErrorMessage: result.errorMessage,
                AuthorizationUrl: result.authorizationUrl,
                StateParameter: result.stateParameter,
                ExpiresAt: result.expiresAt,
                UsedDynamicRegistration: result.usedDynamicRegistration
            };
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            LogError(`MCPResolver: InitiateMCPOAuth failed: ${errorMsg}`);
            return {
                Success: false,
                ErrorMessage: errorMsg
            };
        }
    }

    /**
     * Revokes OAuth credentials for an MCP connection.
     *
     * @param input - Input containing connection ID and optional reason
     * @param ctx - GraphQL context
     * @returns Revocation result
     */
    @RefuseImpersonationSessions()
    @Mutation(() => RevokeMCPOAuthResult)
    async RevokeMCPOAuth(
        @Arg('input') input: RevokeMCPOAuthInput,
        @Ctx() ctx: AppContext
    ): Promise<RevokeMCPOAuthResult> {
        const user = ctx.userPayload?.userRecord as UserInfo | undefined;
        const refusal = this.getOAuthSessionRefusalReason(ctx, user);
        if (refusal || !user) {
            return {
                Success: false,
                ErrorMessage: refusal ?? 'User is not authenticated'
            };
        }

        if (!IsValidUUID(input.ConnectionID)) {
            return {
                Success: false,
                ErrorMessage: 'ConnectionID must be a valid UUID',
                ConnectionID: input.ConnectionID
            };
        }

        try {
            // Check API key scope authorization
            await this.CheckAPIKeyScopeAuthorization('mcp:oauth', input.ConnectionID, ctx.userPayload);

            // Verify caller has read access and execute permission on the connection (P1-9)
            const config = await this.loadConnectionOAuthConfig(input.ConnectionID, user);
            if (!config) {
                return {
                    Success: false,
                    ErrorMessage: 'Connection not found or access denied',
                    ConnectionID: input.ConnectionID
                };
            }
            const hasExecutePermission = await MCPClientManager.Instance.CheckConnectionPermission(
                input.ConnectionID,
                user,
                'execute'
            );
            if (!hasExecutePermission) {
                return {
                    Success: false,
                    ErrorMessage: 'Permission denied for connection',
                    ConnectionID: input.ConnectionID
                };
            }

            // Revoke the caller's stored credentials
            const tokenManager = new TokenManager();
            await tokenManager.revokeCredentials(input.ConnectionID, user);

            // Immediately evict this user's cached OAuth2 transport from MCPClientManager (P1-9)
            try {
                await MCPClientManager.Instance.disconnect(input.ConnectionID, { contextUser: user, force: true });
            } catch (disconnectError) {
                LogError(`MCPResolver: Failed to close cached transport during OAuth revocation for ${input.ConnectionID}: ${disconnectError}`);
            }

            LogStatus(`MCPResolver: Revoked OAuth credentials for connection ${input.ConnectionID}${input.Reason ? ` (reason: ${input.Reason})` : ''}`);

            return {
                Success: true,
                ConnectionID: input.ConnectionID
            };
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            LogError(`MCPResolver: RevokeMCPOAuth failed: ${errorMsg}`);
            return {
                Success: false,
                ErrorMessage: errorMsg,
                ConnectionID: input.ConnectionID
            };
        }
    }

    /**
     * Manually refreshes OAuth tokens for an MCP connection.
     *
     * @param input - Input containing connection ID
     * @param ctx - GraphQL context
     * @returns Refresh result
     */
    @RefuseImpersonationSessions()
    @Mutation(() => RefreshMCPOAuthTokenResult)
    async RefreshMCPOAuthToken(
        @Arg('input') input: RefreshMCPOAuthTokenInput,
        @Ctx() ctx: AppContext
    ): Promise<RefreshMCPOAuthTokenResult> {
        const user = ctx.userPayload?.userRecord as UserInfo | undefined;
        const refusal = this.getOAuthSessionRefusalReason(ctx, user);
        if (refusal || !user) {
            return {
                Success: false,
                ErrorMessage: refusal ?? 'User is not authenticated'
            };
        }

        if (!IsValidUUID(input.ConnectionID)) {
            return {
                Success: false,
                ErrorMessage: 'ConnectionID must be a valid UUID'
            };
        }

        try {
            // Check API key scope authorization
            await this.CheckAPIKeyScopeAuthorization('mcp:oauth', input.ConnectionID, ctx.userPayload);

            // Load connection config
            const config = await this.loadConnectionOAuthConfig(input.ConnectionID, user);

            if (!config) {
                return {
                    Success: false,
                    ErrorMessage: 'Connection not found'
                };
            }

            if (!config.OAuthIssuerURL) {
                return {
                    Success: false,
                    ErrorMessage: 'OAuth is not configured for this connection'
                };
            }

            // Get the MCP client manager instance
            const manager = MCPClientManager.Instance;
            const publicUrl = this.getPublicUrl();
            await manager.initialize(user, { publicUrl });

            // Try to get access token (will refresh if needed)
            const oauthManager = new OAuthManager();
            try {
                await oauthManager.getAccessToken(
                    input.ConnectionID,
                    config.MCPServerID,
                    config,
                    publicUrl,
                    user
                );

                // Get updated status
                const status = await oauthManager.getConnectionStatus(input.ConnectionID, config, user);

                LogStatus(`MCPResolver: Refreshed OAuth tokens for connection ${input.ConnectionID}`);

                return {
                    Success: true,
                    ExpiresAt: status.tokenExpiresAt,
                    RequiresReauthorization: false
                };
            } catch (error) {
                if (error instanceof OAuthAuthorizationRequiredError ||
                    error instanceof OAuthReauthorizationRequiredError) {
                    return {
                        Success: false,
                        ErrorMessage: error.message,
                        RequiresReauthorization: true
                    };
                }
                throw error;
            }
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            LogError(`MCPResolver: RefreshMCPOAuthToken failed: ${errorMsg}`);
            return {
                Success: false,
                ErrorMessage: errorMsg
            };
        }
    }

    // ========================================================================
    // Subscriptions
    // ========================================================================

    /**
     * Subscribes to OAuth events for MCP connections.
     * Scoped strictly to the authenticated subscriber's principal key via {@link MCPOAuthEventFilter} (F-12).
     *
     * @param payload - The OAuth event payload
     * @returns OAuth event notification
     */
    @RefuseImpersonationSessions()
    @Subscription(() => MCPOAuthEventNotification, {
        topics: MCP_OAUTH_EVENTS_TOPIC,
        filter: MCPOAuthEventFilter,
    })
    onMCPOAuthEvent(  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
        @Root() payload: MCPOAuthEventPayload
    ): MCPOAuthEventNotification {
        // Explicitly project only public GraphQL fields so internal ownerKey is never exposed
        return {
            EventType: payload.eventType,
            ConnectionID: payload.connectionId,
            Timestamp: new Date(payload.timestamp),
            AuthorizationUrl: payload.authorizationUrl,
            StateParameter: payload.stateParameter,
            ErrorMessage: payload.errorMessage,
            RequiresReauthorization: payload.requiresReauthorization
        };
    }

    /**
     * Returns an error message when the caller is unauthenticated, scope-limited, or impersonating;
     * returns null when a full user session is present.
     */
    private getOAuthSessionRefusalReason(ctx: AppContext, user: UserInfo | undefined): string | null {
        if (!user || !user.ID?.trim()) {
            return 'User is not authenticated';
        }
        if (IsScopeLimitedPrincipal(user)) {
            return 'MCP OAuth operations are not permitted for scope-limited sessions';
        }
        if (GetImpersonationSession(ctx.userPayload) !== null || GetImpersonationSession(user) !== null) {
            return 'MCP OAuth operations are prohibited during user impersonation sessions';
        }
        return null;
    }

    /** Collects explicit non-wildcard frontend origins permitted for MCP OAuth redirects. */
    private resolveAllowedOAuthOrigins(publicUrl: string): { AllowedOrigins: string[]; AllowAnyLoopbackOrigin: boolean } {
        const corsOrigins = configInfo?.cors?.allowedOrigins ?? [];
        const origins = new Set<string>();
        let hasWildcard = false;
        for (const entry of corsOrigins) {
            const trimmed = typeof entry === 'string' ? entry.trim() : '';
            if (!trimmed) continue;
            if (trimmed === '*') {
                hasWildcard = true;
                continue;
            }
            try {
                const parsed = new URL(trimmed);
                if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                    origins.add(parsed.origin);
                }
            } catch {
                // Ignore unparseable config entry
            }
        }
        const candidateUrls = [
            configInfo?.magicLink?.explorerUrl,
            process.env['MJ_MAGIC_LINK_EXPLORER_URL'],
            process.env['MJ_EXPLORER_URL'],
            process.env['MJ_EXPLORER_PUBLIC_URL'],
            publicUrl,
        ];
        for (const candidate of candidateUrls) {
            const trimmed = candidate?.trim();
            if (!trimmed) continue;
            try {
                const parsed = new URL(trimmed);
                if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                    origins.add(parsed.origin);
                }
            } catch {
                // Ignore unparseable URL entry
            }
        }
        const isLocalDev =
            process.env['NODE_ENV']?.trim().toLowerCase() !== 'production' &&
            !IsNonLoopbackPublicUrl(publicUrl);
        return {
            AllowedOrigins: Array.from(origins),
            AllowAnyLoopbackOrigin: isLocalDev && hasWildcard,
        };
    }

    private tryGetSystemUser(): UserInfo | null {
        try {
            return UserCache.Instance.GetSystemUser();
        } catch {
            return null;
        }
    }

    // ========================================================================
    // Private Helper Methods
    // ========================================================================

    /**
     * Loads OAuth configuration for a connection
     */
    private async loadConnectionOAuthConfig(
        connectionId: string,
        contextUser: UserInfo
    ): Promise<{
        MCPServerID: string;
        OAuthIssuerURL?: string;
        OAuthScopes?: string;
        OAuthMetadataCacheTTLMinutes?: number;
        OAuthClientID?: string;
        OAuthClientSecretEncrypted?: string;
        OAuthRequirePKCE?: boolean;
    } | null> {
        try {
            const rv = new RunView();

            // First get connection to get server ID
            const connResult = await rv.RunView<{ MCPServerID: string }>({
                EntityName: 'MJ: MCP Server Connections',
                ExtraFilter: `ID='${sqlUuid(connectionId, 'connectionId')}'`,
                Fields: ['MCPServerID'],
                ResultType: 'simple'
            }, contextUser);

            if (!connResult.Success || !connResult.Results || connResult.Results.length === 0) {
                return null;
            }

            const serverId = connResult.Results[0].MCPServerID;

            // Then get server OAuth config
            const serverResult = await rv.RunView<{
                OAuthIssuerURL: string | null;
                OAuthScopes: string | null;
                OAuthMetadataCacheTTLMinutes: number | null;
                OAuthClientID: string | null;
                OAuthClientSecretEncrypted: string | null;
                OAuthRequirePKCE: boolean | null;
            }>({
                EntityName: 'MJ: MCP Servers',
                ExtraFilter: `ID='${sqlUuid(serverId, 'serverId')}'`,
                Fields: [
                    'OAuthIssuerURL',
                    'OAuthScopes',
                    'OAuthMetadataCacheTTLMinutes',
                    'OAuthClientID',
                    'OAuthClientSecretEncrypted',
                    'OAuthRequirePKCE'
                ],
                ResultType: 'simple'
            }, contextUser);

            if (!serverResult.Success || !serverResult.Results || serverResult.Results.length === 0) {
                return null;
            }

            const server = serverResult.Results[0];
            return {
                MCPServerID: serverId,
                OAuthIssuerURL: server.OAuthIssuerURL ?? undefined,
                OAuthScopes: server.OAuthScopes ?? undefined,
                OAuthMetadataCacheTTLMinutes: server.OAuthMetadataCacheTTLMinutes ?? undefined,
                OAuthClientID: server.OAuthClientID ?? undefined,
                OAuthClientSecretEncrypted: server.OAuthClientSecretEncrypted ?? undefined,
                OAuthRequirePKCE: server.OAuthRequirePKCE ?? undefined
            };
        } catch (error) {
            LogError(`MCPResolver: Failed to load connection OAuth config: ${error}`);
            return null;
        }
    }

    /**
     * Publishes a progress update to the statusUpdates subscription
     */
    private publishProgress(
        pubSub: PubSubEngine,
        sessionId: string,
        ownerUserId: string,
        connectionId: string,
        phase: SyncProgressMessage['phase'],
        message: string,
        result?: { added: number; updated: number; deprecated: number; total: number }
    ): void {
        const progressMessage: SyncProgressMessage = {
            resolver: 'MCPResolver',
            type: 'MCPToolSyncProgress',
            status: phase === 'error' ? 'error' : 'ok',
            connectionId,
            phase,
            message,
            result
        };

        PublishStatusUpdate(pubSub, { sessionId, ownerUserId, message: JSON.stringify(progressMessage) });
    }

    /**
     * Creates an error result with default values
     */
    private createErrorResult(errorMessage: string): SyncMCPToolsResult {
        return {
            Success: false,
            ErrorMessage: errorMessage,
            Added: 0,
            Updated: 0,
            Deprecated: 0,
            Total: 0
        };
    }

    /**
     * Creates a result indicating OAuth authorization is required
     */
    private createOAuthRequiredResult(authorizationUrl: string, stateParameter: string): SyncMCPToolsResult {
        return {
            Success: false,
            ErrorMessage: 'OAuth authorization required',
            Added: 0,
            Updated: 0,
            Deprecated: 0,
            Total: 0,
            RequiresOAuth: true,
            AuthorizationUrl: authorizationUrl,
            StateParameter: stateParameter
        };
    }

    /**
     * Creates a result indicating OAuth re-authorization is required
     */
    private createOAuthReauthorizationResult(
        reason: string,
        authorizationUrl?: string,
        stateParameter?: string
    ): SyncMCPToolsResult {
        return {
            Success: false,
            ErrorMessage: `OAuth re-authorization required: ${reason}`,
            Added: 0,
            Updated: 0,
            Deprecated: 0,
            Total: 0,
            RequiresReauthorization: true,
            ReauthorizationReason: reason,
            AuthorizationUrl: authorizationUrl,
            StateParameter: stateParameter
        };
    }

    /**
     * Returns a paginated list of MCP tool summaries filtered by optional
     * server, category, and free-text search. Uses narrow Fields + simple
     * ResultType to keep payload sizes manageable at thousands of tools.
     *
     * @param skip Number of rows to skip (for pagination)
     * @param take Page size
     * @param searchText Free-text filter against ToolName, ToolTitle, ToolDescription
     * @param serverID Optional MCPServerID filter
     * @param category Optional category filter (ToolName prefix before first underscore)
     * @param ctx GraphQL context
     */
    @Query(() => MCPToolPageResult)
    async GetMCPToolsPage(
        @Arg('skip', () => Int) skip: number,
        @Arg('take', () => Int) take: number,
        @Arg('searchText', { nullable: true }) searchText: string | null,
        @Arg('serverID', { nullable: true }) serverID: string | null,
        @Arg('category', { nullable: true }) category: string | null,
        @Ctx() ctx: AppContext
    ): Promise<MCPToolPageResult> {
        const user = ctx.userPayload.userRecord;
        if (!user) {
            return { items: [], totalCount: 0, hasMore: false };
        }

        try {
            const extraFilter = this.buildMCPToolsFilter(searchText, serverID, category);
            const rv = new RunView();

            const result = await rv.RunView<{
                ID: string;
                MCPServerID: string;
                ToolName: string;
                ToolTitle: string | null;
                ToolDescription: string | null;
                Status: string;
                MCPServer: string | null;
            }>({
                EntityName: 'MJ: MCP Server Tools',
                ExtraFilter: extraFilter,
                OrderBy: 'ToolName ASC',
                Fields: ['ID', 'MCPServerID', 'ToolName', 'ToolTitle', 'ToolDescription', 'Status', 'MCPServer'],
                StartRow: skip,
                MaxRows: take,
                IgnoreMaxRows: false,
                ResultType: 'simple'
            }, user);

            if (!result.Success) {
                LogError(`MCPResolver: GetMCPToolsPage failed: ${result.ErrorMessage}`);
                return { items: [], totalCount: 0, hasMore: false };
            }

            const rows = result.Results || [];
            // RunView's TotalRowCount can be capped when MaxRows is applied. Do an explicit
            // count query (ignoring MaxRows) so the client sees the true filtered match total.
            let totalCount = result.TotalRowCount ?? rows.length;
            try {
                const countResult = await rv.RunView<{ ID: string }>({
                    EntityName: 'MJ: MCP Server Tools',
                    ExtraFilter: extraFilter,
                    Fields: ['ID'],
                    IgnoreMaxRows: true,
                    ResultType: 'simple'
                }, user);
                if (countResult.Success) {
                    totalCount = countResult.Results.length;
                }
            } catch {
                // fall back to the initial totalCount on any error
            }
            const items: MCPToolSummary[] = rows.map(r => ({
                ID: r.ID,
                MCPServerID: r.MCPServerID,
                ToolName: r.ToolName,
                ToolTitle: r.ToolTitle ?? undefined,
                ToolDescription: r.ToolDescription ?? undefined,
                Status: r.Status,
                ServerName: r.MCPServer ?? undefined
            }));

            return {
                items,
                totalCount,
                hasMore: skip + items.length < totalCount
            };
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            LogError(`MCPResolver: GetMCPToolsPage exception: ${errorMsg}`);
            return { items: [], totalCount: 0, hasMore: false };
        }
    }

    /**
     * Returns aggregate counts for MCP tools — total, per-server, and per-category
     * (category = ToolName prefix before the first underscore). Used to render
     * group headers with badges like "Zapier (1,247 tools)".
     *
     * @param serverID Optional MCPServerID filter (counts scoped to that server)
     * @param searchText Optional free-text filter (same semantics as GetMCPToolsPage)
     * @param ctx GraphQL context
     */
    @Query(() => MCPToolCountsResult)
    async GetMCPToolCounts(
        @Arg('serverID', { nullable: true }) serverID: string | null,
        @Arg('searchText', { nullable: true }) searchText: string | null,
        @Ctx() ctx: AppContext
    ): Promise<MCPToolCountsResult> {
        const user = ctx.userPayload.userRecord;
        if (!user) {
            return { totalCount: 0, countByServer: [], countByCategory: [] };
        }

        try {
            // Build filter WITHOUT the category constraint — counts need the full
            // matching set so we can bucket by server and by category ourselves.
            const extraFilter = this.buildMCPToolsFilter(searchText, serverID, null);
            const rv = new RunView();

            // Fetch minimal fields for ALL matching rows. IgnoreMaxRows so we
            // don't silently truncate at entity caps when counting.
            const result = await rv.RunView<{
                MCPServerID: string;
                ToolName: string;
                MCPServer: string | null;
            }>({
                EntityName: 'MJ: MCP Server Tools',
                ExtraFilter: extraFilter,
                Fields: ['MCPServerID', 'ToolName', 'MCPServer'],
                IgnoreMaxRows: true,
                ResultType: 'simple'
            }, user);

            if (!result.Success) {
                LogError(`MCPResolver: GetMCPToolCounts failed: ${result.ErrorMessage}`);
                return { totalCount: 0, countByServer: [], countByCategory: [] };
            }

            const rows = result.Results || [];
            const totalCount = rows.length;

            // Bucket by server
            const serverMap = new Map<string, { serverID: string; serverName: string; count: number }>();
            // Bucket by category (ToolName prefix before first underscore)
            const categoryMap = new Map<string, number>();

            for (const r of rows) {
                const sid = r.MCPServerID;
                const sname = r.MCPServer ?? '';
                const existing = serverMap.get(sid);
                if (existing) {
                    existing.count++;
                } else {
                    serverMap.set(sid, { serverID: sid, serverName: sname, count: 1 });
                }

                const underscore = r.ToolName.indexOf('_');
                const cat = underscore > 0 ? r.ToolName.substring(0, underscore) : r.ToolName;
                categoryMap.set(cat, (categoryMap.get(cat) ?? 0) + 1);
            }

            const countByServer = Array.from(serverMap.values()).sort((a, b) => b.count - a.count);
            const countByCategory = Array.from(categoryMap.entries())
                .map(([category, count]) => ({ category, count }))
                .sort((a, b) => b.count - a.count);

            return { totalCount, countByServer, countByCategory };
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            LogError(`MCPResolver: GetMCPToolCounts exception: ${errorMsg}`);
            return { totalCount: 0, countByServer: [], countByCategory: [] };
        }
    }

    /**
     * Builds the ExtraFilter string for MCP Server Tools queries. All user
     * inputs are single-quote-escaped to prevent SQL injection.
     */
    private buildMCPToolsFilter(
        searchText: string | null | undefined,
        serverID: string | null | undefined,
        category: string | null | undefined
    ): string {
        const clauses: string[] = [];

        if (serverID && serverID.trim().length > 0) {
            const safe = serverID.replace(/'/g, "''");
            clauses.push(`MCPServerID='${safe}'`);
        }

        if (category && category.trim().length > 0) {
            const safe = category.replace(/'/g, "''");
            clauses.push(`ToolName LIKE '${safe}\\_%' ESCAPE '\\'`);
        }

        if (searchText && searchText.trim().length > 0) {
            const safe = searchText.replace(/'/g, "''");
            clauses.push(
                `(ToolName LIKE '%${safe}%' OR ToolTitle LIKE '%${safe}%' OR ToolDescription LIKE '%${safe}%')`
            );
        }

        return clauses.join(' AND ');
    }

    /**
     * Gets the public URL for OAuth callbacks
     */
    private getPublicUrl(): string {
        // Use publicUrl from config, falling back to constructed URL
        if (configInfo.publicUrl) {
            return configInfo.publicUrl;
        }

        // Construct from baseUrl and graphqlPort
        const baseUrl = configInfo.baseUrl || 'http://localhost';
        const port = configInfo.graphqlPort || 4000;
        const rootPath = configInfo.graphqlRootPath || '/';

        // Construct full URL
        let url = `${baseUrl}:${port}`;
        if (rootPath && rootPath !== '/') {
            url += rootPath;
        }

        return url;
    }
}
/**
 * Publishes an OAuth event to the subscription topic.
 * Can be called from other resolvers or handlers to notify clients of OAuth events.
 *
 * @param pubSub - PubSub engine
 * @param event - OAuth event details
 */
export async function PublishMCPOAuthEvent(
    pubSub: PubSubEngine,
    event: {
        eventType: MCPOAuthEventType;
        connectionId: string;
        ownerKey?: string;
        ownerUserId?: string;
        authorizationUrl?: string;
        stateParameter?: string;
        errorMessage?: string;
        requiresReauthorization?: boolean;
    }
): Promise<void> {
    const resolvedOwnerKey = (event.ownerKey ?? event.ownerUserId ?? '').trim();
    if (!resolvedOwnerKey) {
        // Fail closed: never broadcast an unowned MCP OAuth event onto the subscription topic
        return;
    }
    const payload: MCPOAuthEventPayload = {
        eventType: event.eventType,
        connectionId: event.connectionId,
        ownerKey: resolvedOwnerKey,
        timestamp: new Date().toISOString(),
        authorizationUrl: event.authorizationUrl,
        stateParameter: event.stateParameter,
        errorMessage: event.errorMessage,
        requiresReauthorization: event.requiresReauthorization
    };

    await pubSub.publish(MCP_OAUTH_EVENTS_TOPIC, payload);
}

/** @deprecated Use {@link PublishMCPOAuthEvent}. */
export async function publishMCPOAuthEvent(
    pubSub: PubSubEngine,
    event: {
        eventType: MCPOAuthEventType;
        connectionId: string;
        ownerKey?: string;
        ownerUserId?: string;
        authorizationUrl?: string;
        stateParameter?: string;
        errorMessage?: string;
        requiresReauthorization?: boolean;
    }
): Promise<void> {
    return PublishMCPOAuthEvent(pubSub, event);
}
