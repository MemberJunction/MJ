/**
 * @fileoverview MCP Client Manager for MemberJunction
 *
 * Provides a singleton manager for connecting to and interacting with
 * external MCP servers. Supports multiple transport types, authentication
 * methods, rate limiting, and execution logging.
 *
 * @module @memberjunction/ai-mcp-client/MCPClientManager
 */

import * as crypto from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WebSocketClientTransport } from '@modelcontextprotocol/sdk/client/websocket.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

import { Metadata, RunView, UserInfo, LogError, LogStatus, IMetadataProvider, WellKnownUserSource, IsAnonymousPrincipal, IsOwnerOrSystemUser } from '@memberjunction/core';
import { UUIDsEqual, UUIDSet, BaseSingleton, IsValidUUID, EscapeSQLString, NormalizeUUID } from '@memberjunction/global';
import { CredentialEngine } from '@memberjunction/credentials';
import {
    MJMCPServerEntity,
    MJMCPServerConnectionEntity,
    MJMCPServerToolEntity,
    MJActionEntity,
    MJActionCategoryEntity,
    MJActionParamEntity,
    MJActionResultCodeEntity
} from '@memberjunction/core-entities';

import { RateLimiterRegistry, RateLimiter } from './RateLimiter.js';
import { ExecutionLogger } from './ExecutionLogger.js';
import { OAuthManager } from './oauth/OAuthManager.js';
import { SafeOAuthHttpFetch } from './oauth/SafeOAuthHttpFetch.js';
import { OAuthAuthorizationRequiredError, OAuthReauthorizationRequiredError } from './oauth/types.js';
import type { MCPServerOAuthConfig } from './oauth/types.js';
import type {
    MCPServerConfig,
    MCPConnectionConfig,
    MCPToolDefinition,
    MCPConnectionToolConfig,
    MCPConnectionPermission,
    MCPCredentialData,
    MCPCallToolOptions,
    MCPToolCallResult,
    MCPListToolsResult,
    MCPToolInfo,
    MCPSyncToolsResult,
    MCPSyncActionsResult,
    MCPTestConnectionResult,
    MCPServerCapabilities,
    MCPActiveConnection,
    MCPTransportType,
    MCPAuthType,
    MCPLoggingConfig,
    MCPClientOptions,
    MCPConnectOptions,
    MCPDisconnectOptions,
    MCPClientEvent,
    MCPClientEventListener,
    MCPClientEventType,
    MCPContentBlock,
    JSONSchemaProperties,
    JSONSchemaProperty
} from './types.js';

/**
 * MCPClientManager is a singleton that manages connections to external MCP servers.
 *
 * Features:
 * - Support for all MCP transport types (StreamableHTTP, SSE, Stdio, WebSocket)
 * - Multiple authentication methods (None, Bearer, APIKey, OAuth2, Basic, Custom)
 * - Integration with MJ CredentialEngine for secure credential storage
 * - Rate limiting with request queuing
 * - Comprehensive execution logging
 * - Permission-based access control
 *
 * @example
 * ```typescript
 * const manager = MCPClientManager.Instance;
 *
 * // Connect to an MCP server
 * await manager.connect('connection-id', { contextUser });
 *
 * // Call a tool
 * const result = await manager.callTool('connection-id', 'tool-name', {
 *     arguments: { param1: 'value1' }
 * }, { contextUser });
 *
 * // Disconnect
 * await manager.disconnect('connection-id', { contextUser });
 * ```
 */
export class MCPClientManager extends BaseSingleton<MCPClientManager> {
    /** Active connections — keyed by `connectionId` for shared connections or `${connectionId}::user:${normalizedUserId}` for OAuth2/user-delegated connections */
    private readonly connections: Map<string, MCPActiveConnection> = new Map();

    /** Normalized connection IDs known to be user-scoped (OAuth2 / UserOAuth3LO) so lookups never fall back to shared entries */
    private readonly userScopedConnections: Set<string> = new Set();

    /** Per-connection serialized operation queue preventing concurrent connect/replace races */
    private readonly connectionQueues: Map<string, Promise<void>> = new Map();

    /** Tracks the base (default) SubstrateActorTarget from persisted config per active connection key */
    private readonly connectionDefaultTargets: Map<string, string | undefined> = new Map();

    /** Rate limiters per connection */
    private readonly rateLimiters: RateLimiterRegistry = new RateLimiterRegistry();

    /** Execution logger */
    private readonly logger: ExecutionLogger = new ExecutionLogger();

    /** Event listeners */
    private readonly eventListeners: Map<MCPClientEventType, Set<MCPClientEventListener>> = new Map();

    /** OAuth manager for OAuth2 authentication */
    private readonly oauthManager: OAuthManager = new OAuthManager();

    /** Whether the manager has been initialized */
    private initialized = false;

    /** Public URL for OAuth callbacks (set during initialization) */
    private publicUrl: string = '';

    /** Client name for MCP handshake */
    private static readonly CLIENT_NAME = 'MemberJunction';

    /** Client version for MCP handshake */
    private static readonly CLIENT_VERSION = '3.3.0';

    /** Default connection timeout */
    private static readonly DEFAULT_CONNECTION_TIMEOUT = 30000;

    /** Default request timeout */
    private static readonly DEFAULT_REQUEST_TIMEOUT = 60000;

    /** Entity names */
    private static readonly ENTITY_MCP_SERVERS = 'MJ: MCP Servers';
    private static readonly ENTITY_MCP_CONNECTIONS = 'MJ: MCP Server Connections';
    private static readonly ENTITY_MCP_TOOLS = 'MJ: MCP Server Tools';
    private static readonly ENTITY_MCP_CONNECTION_TOOLS = 'MJ: MCP Server Connection Tools';
    private static readonly ENTITY_MCP_PERMISSIONS = 'MJ: MCP Server Connection Permissions';

    public constructor() {
        super();
        // Initialize event listener maps
        const eventTypes: MCPClientEventType[] = [
            'connected', 'disconnected', 'toolCalled', 'toolCallCompleted',
            'toolsSynced', 'connectionError', 'rateLimitExceeded',
            'authorizationRequired',
            'authorizationCompleted',
            'tokenRefreshed',
            'tokenRefreshFailed'
        ];
        for (const eventType of eventTypes) {
            this.eventListeners.set(eventType, new Set());
        }
    }

    /**
     * Gets the singleton instance of MCPClientManager
     */
    public static get Instance(): MCPClientManager {
        return MCPClientManager.getInstance<MCPClientManager>();
    }

    /**
     * Initializes the manager. Should be called once at application startup.
     *
     * @param contextUser - User context for initialization
     * @param options - Optional initialization options
     */
    public async initialize(
        contextUser: UserInfo,
        options?: { publicUrl?: string }
    ): Promise<void> {
        if (this.initialized) {
            return;
        }

        try {
            // Ensure CredentialEngine is configured
            await CredentialEngine.Instance.Config(false, contextUser);

            // Store public URL for OAuth callbacks
            if (options?.publicUrl) {
                this.publicUrl = options.publicUrl;
            }

            this.initialized = true;
            LogStatus('[MCPClient] Manager initialized');
        } catch (error) {
            LogError(`[MCPClient] Failed to initialize: ${error}`);
            throw error;
        }
    }

    /**
     * Sets the public URL for OAuth callbacks.
     *
     * @param publicUrl - The public URL (e.g., https://api.example.com)
     */
    public SetPublicUrl(publicUrl: string): void {
        this.publicUrl = publicUrl;
    }

    /** @deprecated Use {@link SetPublicUrl}. */
    public setPublicUrl(publicUrl: string): void {
        return this.SetPublicUrl(publicUrl);
    }

    /**
     * Checks if a connection is currently active (scoped to `contextUser` for OAuth2 / user-delegated connections).
     *
     * @param connectionId - Connection ID to check
     * @param contextUser - Optional user context (required to inspect per-user OAuth2 connections)
     * @returns true if connected
     */
    public IsConnected(connectionId: string, contextUser?: UserInfo): boolean {
        return this.resolveActiveConnection(connectionId, contextUser) !== null;
    }

    /** @deprecated Use {@link IsConnected}. */
    public isConnected(connectionId: string, contextUser?: UserInfo): boolean {
        return this.IsConnected(connectionId, contextUser);
    }

    /**
     * Gets the list of active connection IDs. When `contextUser` is provided, includes shared connections
     * plus user-scoped OAuth2 connections belonging ONLY to `contextUser`.
     *
     * @param contextUser - Optional user context to scope user-delegated entries
     * @returns Array of active base connection IDs
     */
    public GetActiveConnections(contextUser?: UserInfo): string[] {
        const result = new Set<string>();
        const userSuffix = contextUser?.ID?.trim() ? `::user:${NormalizeUUID(contextUser.ID)}` : null;
        for (const [key, conn] of this.connections.entries()) {
            const isUserKey = key.includes('::user:');
            if (!isUserKey) {
                result.add(conn.connectionId);
            } else if (!contextUser || (userSuffix !== null && key.endsWith(userSuffix))) {
                result.add(conn.connectionId);
            }
        }
        return Array.from(result);
    }

    /** @deprecated Use {@link GetActiveConnections}. */
    public getActiveConnections(contextUser?: UserInfo): string[] {
        return this.GetActiveConnections(contextUser);
    }

    /** Builds the composite per-user cache key for OAuth2 / user-delegated MCP connections (P0-1). */
    private buildUserConnectionKey(connectionId: string, contextUser: UserInfo): string {
        const userId = contextUser?.ID?.trim();
        if (!userId) {
            throw new Error('A valid user context with an ID is required for user-delegated MCP connections.');
        }
        return `${NormalizeUUID(connectionId)}::user:${NormalizeUUID(userId)}`;
    }

    /**
     * Returns true when a connection requires per-user transport isolation (OAuth2/OAuth auth type,
     * OAuth issuer configuration, or a `UserOAuth3LO:*` delegated credential).
     *
     * Note: `CredentialEngine.getCredentialById` intentionally hides `UserOAuth3LO:*` credentials
     * (returning `undefined`), so this checks server/connection auth type, `OAuthIssuerURL`,
     * joined `Credential` name on `vwMCPServerConnections`, and fails closed when a loaded
     * `CredentialEngine` hides a configured `CredentialID`.
     */
    private isUserScopedConnection(serverConfig: MCPServerConfig, connectionConfig: MCPConnectionConfig): boolean {
        const extendedConn = connectionConfig as MCPConnectionConfig & {
            AuthType?: string | null;
            Credential?: string | null;
        };
        const serverAuthType = serverConfig.DefaultAuthType?.trim().toLowerCase();
        const connectionAuthType = extendedConn.AuthType?.trim().toLowerCase();
        if (
            serverAuthType === 'oauth2' ||
            serverAuthType === 'oauth' ||
            connectionAuthType === 'oauth2' ||
            connectionAuthType === 'oauth' ||
            Boolean(serverConfig.OAuthIssuerURL?.trim())
        ) {
            return true;
        }

        const joinedCredentialName = extendedConn.Credential?.trim().toLowerCase();
        if (joinedCredentialName?.startsWith('useroauth3lo:')) {
            return true;
        }

        if (connectionConfig.CredentialID) {
            try {
                const engine = CredentialEngine.Instance;
                const cred = engine.getCredentialById(connectionConfig.CredentialID);
                if (cred?.Name?.trim().toLowerCase().startsWith('useroauth3lo:')) {
                    return true;
                }
                // `CredentialEngine.getCredentialById` returns `undefined` for `UserOAuth3LO:*`
                // credentials. When the engine is loaded and the credential is absent from the
                // shared-credentials lookup, fail closed and isolate per user.
                if (!cred && engine.Loaded === true) {
                    return true;
                }
            } catch {
                // Ignore uninitialized CredentialEngine during unit tests
            }
        }
        return false;
    }

    /**
     * Checks whether `contextUser` holds the specified permission (`execute`, `modify`, or
     * `viewCredentials`) on `connectionId` using the manager's default-deny permission rules.
     */
    public async CheckConnectionPermission(
        connectionId: string,
        contextUser: UserInfo,
        permission: 'execute' | 'modify' | 'viewCredentials',
        provider?: IMetadataProvider
    ): Promise<boolean> {
        return this.checkPermission(connectionId, contextUser, permission, provider);
    }

    /**
     * Resolves an active connection entry for `(connectionId, contextUser)`. For user-scoped
     * connections (OAuth2 / UserOAuth3LO), NEVER falls back to another user's or shared entry.
     */
    private resolveActiveConnection(
        connectionId: string,
        contextUser?: UserInfo
    ): { key: string; connection: MCPActiveConnection } | null {
        if (contextUser?.ID?.trim()) {
            const userKey = this.buildUserConnectionKey(connectionId, contextUser);
            const userConn = this.connections.get(userKey);
            if (userConn) {
                return { key: userKey, connection: userConn };
            }
        }
        if (this.userScopedConnections.has(NormalizeUUID(connectionId))) {
            return null;
        }
        const sharedConn = this.connections.get(connectionId);
        if (sharedConn) {
            return { key: connectionId, connection: sharedConn };
        }
        return null;
    }

    /** Returns true if any active transport remains registered for `connectionId` across all users. */
    private hasAnyActiveConnectionForId(connectionId: string): boolean {
        const normalizedTarget = NormalizeUUID(connectionId);
        for (const conn of this.connections.values()) {
            if (NormalizeUUID(conn.connectionId) === normalizedTarget) {
                return true;
            }
        }
        return false;
    }

    // ========================================
    // Connection Management
    // ========================================

    /**
     * Connects to an MCP server using a configured connection
     *
     * @param connectionId - The connection ID to use
     * @param options - Connection options
     * @returns Connection info on success
     */
    public async connect(
        connectionId: string,
        options: MCPConnectOptions
    ): Promise<MCPActiveConnection> {
        if (!IsValidUUID(connectionId)) {
            throw new Error('Connection ID must be a UUID');
        }
        const queueKey = this.resolveOperationQueueKey(connectionId, options.contextUser);
        return this.enqueueConnectionOperation(queueKey, () => this.connectSerialized(connectionId, options));
    }

    private resolveOperationQueueKey(connectionId: string, contextUser?: UserInfo): string {
        if (contextUser?.ID?.trim() && this.userScopedConnections.has(NormalizeUUID(connectionId))) {
            return this.buildUserConnectionKey(connectionId, contextUser);
        }
        return connectionId;
    }

    /** Serializes connect/replacement operations for a given connection key so competing callers never leak transports. */
    private enqueueConnectionOperation<T>(queueKey: string, operation: () => Promise<T>): Promise<T> {
        const previous = this.connectionQueues.get(queueKey) ?? Promise.resolve();
        const resultPromise = previous.catch(() => undefined).then(operation);
        const tail = resultPromise.then(
            () => undefined,
            () => undefined
        );
        this.connectionQueues.set(queueKey, tail);
        void tail.finally(() => {
            if (this.connectionQueues.get(queueKey) === tail) {
                this.connectionQueues.delete(queueKey);
            }
        });
        return resultPromise;
    }

    private async connectSerialized(
        connectionId: string,
        options: MCPConnectOptions
    ): Promise<MCPActiveConnection> {
        const { contextUser, forceReconnect = false, skipAutoSync = false } = options;

        const hasExplicitRuntimeTarget = options.SubstrateActorTarget !== undefined;
        const explicitRuntimeTarget = options.SubstrateActorTarget?.trim() || undefined;
        const resolvedExisting = this.resolveActiveConnection(connectionId, contextUser);
        const existingConnection = resolvedExisting?.connection;
        const existingKey = resolvedExisting?.key;
        const existingDefaultTarget = existingKey ? this.connectionDefaultTargets.get(existingKey) : undefined;
        const desiredTargetForExisting = hasExplicitRuntimeTarget ? explicitRuntimeTarget : existingDefaultTarget;
        const substrateTargetChanged =
            existingConnection !== undefined &&
            existingConnection.connectionConfig.SubstrateActorTarget !== desiredTargetForExisting;

        // Always enforce execute permission BEFORE reusing or replacing an existing cached transport (P1-9).
        if (existingConnection && !options.skipPermissionCheck) {
            const hasPermission = await this.checkPermission(connectionId, contextUser, 'execute', options.provider);
            if (!hasPermission) {
                throw new Error(`Permission denied for connection: ${connectionId}`);
            }
        }

        // Reuse existing connection only when neither forced nor changing the effective Substrate target
        if (existingConnection && !forceReconnect && !substrateTargetChanged) {
            return existingConnection;
        }

        // Disconnect existing if forcing reconnect or switching effective Substrate actor target
        if (existingConnection && (forceReconnect || substrateTargetChanged)) {
            await this.disconnectInternal(connectionId, { contextUser, force: true });
        }

        // Held outside the try so the catch can release them if registration fails after connect
        let pendingTransport: Transport | undefined;
        let pendingClient: Client | undefined;
        let storageKey = connectionId;
        try {
            const opened = await this.openClientConnection(connectionId, options);
            pendingTransport = opened.transport;
            pendingClient = opened.client;

            const { serverConfig, connectionConfig, baseDefaultTarget, client, transport, capabilities } = opened;
            const userScoped = this.isUserScopedConnection(serverConfig, connectionConfig);
            if (userScoped) {
                this.userScopedConnections.add(NormalizeUUID(connectionId));
                storageKey = this.buildUserConnectionKey(connectionId, contextUser);
            }

            // Create active connection record
            const activeConnection: MCPActiveConnection = {
                connectionId,
                serverConfig,
                connectionConfig,
                client,
                transport,
                connectedAt: new Date(),
                lastActivityAt: new Date(),
                capabilities
            };

            // Store connection under shared or per-user composite key (P0-1)
            this.connections.set(storageKey, activeConnection);
            this.connectionDefaultTargets.set(storageKey, baseDefaultTarget);

            // Set up rate limiter keyed to the active connection slot
            this.rateLimiters.getOrCreate(storageKey, {
                perMinute: serverConfig.RateLimitPerMinute,
                perHour: serverConfig.RateLimitPerHour
            });

            // Update connection status in database
            await this.updateConnectionStatus(connectionId, 'Active', contextUser);

            // Emit connected event
            this.emitEvent({
                type: 'connected',
                connectionId,
                timestamp: new Date(),
                data: { serverName: serverConfig.Name }
            });

            // Auto-sync tools if enabled
            if (connectionConfig.AutoSyncTools && !skipAutoSync) {
                try {
                    await this.SyncTools(connectionId, { contextUser });
                } catch (syncError) {
                    // Don't fail connection for sync errors
                    LogError(`[MCPClient] Auto-sync failed for ${connectionId}: ${syncError}`);
                }
            }

            LogStatus(`[MCPClient] Connected to ${serverConfig.Name} via ${serverConfig.TransportType}`);
            return activeConnection;

        } catch (error) {
            // A failed connect would otherwise orphan the stdio child process / open SSE-HTTP stream
            await this.releaseUnregisteredTransport(storageKey, pendingClient, pendingTransport);

            await this.recordConnectFailure(connectionId, error, contextUser);
            throw error;
        }
    }

    /**
     * Disconnects from an MCP server (scoped to `options.contextUser` for OAuth2 / user-delegated connections).
     *
     * @param connectionId - The connection ID to disconnect
     * @param options - Disconnect options
     */
    public async disconnect(
        connectionId: string,
        options: MCPDisconnectOptions
    ): Promise<void> {
        const queueKey = this.resolveOperationQueueKey(connectionId, options.contextUser);
        return this.enqueueConnectionOperation(queueKey, () =>
            this.disconnectInternal(connectionId, options)
        );
    }

    private async disconnectInternal(
        connectionId: string,
        options: MCPDisconnectOptions
    ): Promise<void> {
        const resolved = this.resolveActiveConnection(connectionId, options.contextUser);
        if (!resolved) {
            return; // Already disconnected
        }
        const { key: storageKey, connection } = resolved;

        try {
            // Close the transport
            const transport = connection.transport as Transport;
            await transport.close();

            // Remove only this slot from active connections
            this.connections.delete(storageKey);
            this.connectionDefaultTargets.delete(storageKey);

            // Clean up rate limiter for this slot
            this.rateLimiters.remove(storageKey);

            // Only clear userScopedConnections marker & set DB status Inactive when no other user slots remain
            if (!this.hasAnyActiveConnectionForId(connectionId)) {
                this.userScopedConnections.delete(NormalizeUUID(connectionId));
                await this.updateConnectionStatus(connectionId, 'Inactive', options.contextUser);
            }

            // Emit disconnected event
            this.emitEvent({
                type: 'disconnected',
                connectionId,
                timestamp: new Date()
            });

            LogStatus(`[MCPClient] Disconnected from ${connection.serverConfig.Name}`);

        } catch (error) {
            if (options.force) {
                // Force remove even on error
                this.connections.delete(storageKey);
                this.connectionDefaultTargets.delete(storageKey);
                this.rateLimiters.remove(storageKey);
                if (!this.hasAnyActiveConnectionForId(connectionId)) {
                    this.userScopedConnections.delete(NormalizeUUID(connectionId));
                }
            }
            throw error;
        }
    }

    // ========================================
    // Tool Operations
    // ========================================

    /**
     * Calls a tool on an MCP server
     *
     * @param connectionId - The connection ID to use
     * @param toolName - Name of the tool to call
     * @param toolOptions - Tool call options including arguments
     * @param options - Client options
     * @returns Tool call result
     */
    public async CallTool(
        connectionId: string,
        toolName: string,
        toolOptions: MCPCallToolOptions,
        options: MCPClientOptions
    ): Promise<MCPToolCallResult> {
        const startTime = Date.now();
        const { contextUser } = options;

        LogStatus(`[MCPClient] callTool started for ${toolName} on connection ${connectionId}`);

        // Get active connection (strictly user-scoped for OAuth2 / UserOAuth3LO connections)
        const resolved = this.resolveActiveConnection(connectionId, contextUser);
        if (!resolved) {
            LogError(`[MCPClient] Not connected: ${connectionId}`);
            throw new Error(`Not connected: ${connectionId}`);
        }
        const { key: storageKey, connection } = resolved;
        LogStatus(`[MCPClient] [${toolName}] Got connection (${Date.now() - startTime}ms)`);

        // Check permissions
        if (!options.skipPermissionCheck) {
            LogStatus(`[MCPClient] [${toolName}] Checking permissions...`);
            const hasPermission = await this.checkPermission(connectionId, contextUser, 'execute');
            if (!hasPermission) {
                LogError(`[MCPClient] [${toolName}] Permission denied`);
                throw new Error(`Permission denied for connection: ${connectionId}`);
            }
            LogStatus(`[MCPClient] [${toolName}] Permission check passed (${Date.now() - startTime}ms)`);
        }

        // Get logging config
        const loggingConfig = this.getLoggingConfig(connection.connectionConfig);
        LogStatus(`[MCPClient] [${toolName}] Got logging config (${Date.now() - startTime}ms)`);

        // Get tool ID for logging
        LogStatus(`[MCPClient] [${toolName}] Getting tool ID...`);
        const toolId = await this.getToolId(connection.serverConfig.ID, toolName, contextUser);
        LogStatus(`[MCPClient] [${toolName}] Got tool ID: ${toolId} (${Date.now() - startTime}ms)`);

        // Start logging
        LogStatus(`[MCPClient] [${toolName}] Starting execution log...`);
        const logId = await this.logger.startLog(
            connectionId,
            toolId,
            toolName,
            toolOptions.arguments,
            loggingConfig,
            contextUser
        );
        LogStatus(`[MCPClient] [${toolName}] Execution log started: ${logId} (${Date.now() - startTime}ms)`);

        // Emit tool called event
        this.emitEvent({
            type: 'toolCalled',
            connectionId,
            timestamp: new Date(),
            data: { toolName }
        });

        try {
            // Acquire rate limit slot
            const rateLimiter = this.rateLimiters.get(storageKey);
            if (rateLimiter) {
                LogStatus(`[MCPClient] [${toolName}] Acquiring rate limit slot...`);
                try {
                    await rateLimiter.acquire();
                    LogStatus(`[MCPClient] [${toolName}] Rate limit slot acquired (${Date.now() - startTime}ms)`);
                } catch (rateLimitError) {
                    LogError(`[MCPClient] [${toolName}] Rate limit exceeded: ${rateLimitError}`);
                    this.emitEvent({
                        type: 'rateLimitExceeded',
                        connectionId,
                        timestamp: new Date(),
                        data: { toolName, error: rateLimitError instanceof Error ? rateLimitError.message : String(rateLimitError) }
                    });
                    throw rateLimitError;
                }
            }

            // Update last activity time
            connection.lastActivityAt = new Date();

            // Call the tool
            const client = connection.client as Client;
            const timeout = toolOptions.timeout ?? connection.serverConfig.RequestTimeoutMs ?? MCPClientManager.DEFAULT_REQUEST_TIMEOUT;
            LogStatus(`[MCPClient] [${toolName}] Calling MCP tool with timeout ${timeout}ms...`);
            LogStatus(`[MCPClient] [${toolName}] Arguments: ${JSON.stringify(toolOptions.arguments).substring(0, 200)}`);

            const mcpResult = await client.callTool({
                name: toolName,
                arguments: toolOptions.arguments
            }, undefined, {
                timeout,
                signal: toolOptions.signal,
                onprogress: toolOptions.onProgress ? (progress) => {
                    LogStatus(`[MCPClient] [${toolName}] Progress: ${progress.progress}/${progress.total}`);
                    toolOptions.onProgress?.({
                        progress: progress.progress,
                        total: progress.total
                    });
                } : undefined
            }) as CallToolResult;

            LogStatus(`[MCPClient] [${toolName}] MCP tool call returned (${Date.now() - startTime}ms)`);
            LogStatus(`[MCPClient] [${toolName}] Result isError: ${mcpResult.isError}, content length: ${mcpResult.content?.length || 0}`);

            // Map result
            const result = this.mapToolCallResult(mcpResult, Date.now() - startTime);
            LogStatus(`[MCPClient] [${toolName}] Result mapped (${Date.now() - startTime}ms)`);

            // Complete logging
            LogStatus(`[MCPClient] [${toolName}] Completing execution log...`);
            await this.logger.completeLog(logId, result, loggingConfig, contextUser);
            LogStatus(`[MCPClient] [${toolName}] Execution log completed (${Date.now() - startTime}ms)`);

            // Emit completion event
            this.emitEvent({
                type: 'toolCallCompleted',
                connectionId,
                timestamp: new Date(),
                data: { toolName, success: result.success, durationMs: result.durationMs }
            });

            LogStatus(`[MCPClient] [${toolName}] callTool completed successfully (${Date.now() - startTime}ms)`);
            return result;

        } catch (error) {
            const durationMs = Date.now() - startTime;
            const errorMsg = error instanceof Error ? error.message : String(error);
            const stack = error instanceof Error ? error.stack : '';
            LogError(`[MCPClient] [${toolName}] Error after ${durationMs}ms: ${errorMsg}`);
            LogError(`[MCPClient] [${toolName}] Stack: ${stack}`);

            // Fail logging
            await this.logger.failLog(logId, error instanceof Error ? error : String(error), durationMs, contextUser);

            // Emit completion event with error
            this.emitEvent({
                type: 'toolCallCompleted',
                connectionId,
                timestamp: new Date(),
                data: { toolName, success: false, durationMs, error: errorMsg }
            });

            return {
                success: false,
                content: [],
                error: errorMsg,
                durationMs,
                isToolError: false
            };
        }
    }

    /** @deprecated Use {@link CallTool}. */
    public async callTool(
        connectionId: string,
        toolName: string,
        toolOptions: MCPCallToolOptions,
        options: MCPClientOptions
    ): Promise<MCPToolCallResult> {
        return this.CallTool(connectionId, toolName, toolOptions, options);
    }

    /**
     * Lists available tools from an MCP server
     *
     * @param connectionId - The connection ID to use
     * @param options - Client options
     * @returns List of available tools
     */
    public async ListTools(
        connectionId: string,
        options: MCPClientOptions
    ): Promise<MCPListToolsResult> {
        const { contextUser } = options;

        // Get active connection (strictly user-scoped for OAuth2 / UserOAuth3LO connections)
        const resolved = this.resolveActiveConnection(connectionId, contextUser);
        if (!resolved) {
            throw new Error(`Not connected: ${connectionId}`);
        }
        const connection = resolved.connection;

        // Check permissions
        if (!options.skipPermissionCheck) {
            const hasPermission = await this.checkPermission(connectionId, contextUser, 'execute');
            if (!hasPermission) {
                throw new Error(`Permission denied for connection: ${connectionId}`);
            }
        }

        try {
            const client = connection.client as Client;
            const result = await client.listTools();

            const tools: MCPToolInfo[] = (result.tools || []).map((tool: Tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema as Record<string, unknown>,
                outputSchema: tool.outputSchema as Record<string, unknown> | undefined,
                annotations: tool.annotations ? {
                    title: tool.annotations.title,
                    readOnlyHint: tool.annotations.readOnlyHint,
                    destructiveHint: tool.annotations.destructiveHint,
                    idempotentHint: tool.annotations.idempotentHint,
                    openWorldHint: tool.annotations.openWorldHint
                } : undefined
            }));

            return {
                success: true,
                tools
            };

        } catch (error) {
            return {
                success: false,
                tools: [],
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }

    /** @deprecated Use {@link ListTools}. */
    public async listTools(
        connectionId: string,
        options: MCPClientOptions
    ): Promise<MCPListToolsResult> {
        return this.ListTools(connectionId, options);
    }

    /**
     * Syncs tool definitions from the MCP server to the database
     *
     * @param connectionId - The connection ID to use
     * @param options - Client options
     * @returns Sync result
     */
    public async SyncTools(
        connectionId: string,
        options: MCPClientOptions
    ): Promise<MCPSyncToolsResult> {
        const { contextUser } = options;

        // Get active connection (strictly user-scoped for OAuth2 / UserOAuth3LO connections)
        const resolved = this.resolveActiveConnection(connectionId, contextUser);
        if (!resolved) {
            throw new Error(`Not connected: ${connectionId}`);
        }
        const connection = resolved.connection;

        try {
            // List tools from server
            const listResult = await this.ListTools(connectionId, options);
            if (!listResult.success) {
                return {
                    success: false,
                    added: 0,
                    updated: 0,
                    deprecated: 0,
                    total: 0,
                    error: listResult.error
                };
            }

            // Load existing tools from database
            const existingTools = await this.loadServerTools(connection.serverConfig.ID, contextUser);
            const existingToolMap = new Map(existingTools.map(t => [t.ToolName, t]));

            let added = 0;
            let updated = 0;
            const seenToolNames = new Set<string>();

            const md = options.provider ?? new Metadata();

            // Process each tool from server
            for (const tool of listResult.tools) {
                seenToolNames.add(tool.name);
                const existing = existingToolMap.get(tool.name);

                if (existing) {
                    // Update existing tool
                    const toolEntity = await md.GetEntityObject<MJMCPServerToolEntity>(
                        MCPClientManager.ENTITY_MCP_TOOLS,
                        contextUser
                    );
                    const loaded = await toolEntity.Load(existing.ID);
                    if (loaded) {
                        toolEntity.ToolTitle = tool.annotations?.title ?? tool.name;
                        toolEntity.ToolDescription = tool.description ?? null;
                        toolEntity.InputSchema = JSON.stringify(tool.inputSchema);
                        toolEntity.OutputSchema = tool.outputSchema ? JSON.stringify(tool.outputSchema) : null;
                        toolEntity.Annotations = tool.annotations ? JSON.stringify(tool.annotations) : null;
                        toolEntity.Status = 'Active';
                        toolEntity.LastSeenAt = new Date();
                        await toolEntity.Save();
                        updated++;
                    }
                } else {
                    // Add new tool
                    const toolEntity = await md.GetEntityObject<MJMCPServerToolEntity>(
                        MCPClientManager.ENTITY_MCP_TOOLS,
                        contextUser
                    );
                    toolEntity.NewRecord();
                    toolEntity.MCPServerID = connection.serverConfig.ID;
                    toolEntity.ToolName = tool.name;
                    toolEntity.ToolTitle = tool.annotations?.title ?? tool.name;
                    toolEntity.ToolDescription = tool.description ?? null;
                    toolEntity.InputSchema = JSON.stringify(tool.inputSchema);
                    toolEntity.OutputSchema = tool.outputSchema ? JSON.stringify(tool.outputSchema) : null;
                    toolEntity.Annotations = tool.annotations ? JSON.stringify(tool.annotations) : null;
                    toolEntity.Status = 'Active';
                    toolEntity.DiscoveredAt = new Date();
                    toolEntity.LastSeenAt = new Date();
                    await toolEntity.Save();
                    added++;
                }
            }

            // Mark tools not seen as deprecated
            let deprecated = 0;
            for (const existing of existingTools) {
                if (!seenToolNames.has(existing.ToolName) && existing.Status === 'Active') {
                    const toolEntity = await md.GetEntityObject<MJMCPServerToolEntity>(
                        MCPClientManager.ENTITY_MCP_TOOLS,
                        contextUser
                    );
                    const loaded = await toolEntity.Load(existing.ID);
                    if (loaded) {
                        toolEntity.Status = 'Deprecated';
                        await toolEntity.Save();
                        deprecated++;
                    }
                }
            }

            // Update server LastSyncAt
            await this.updateServerLastSync(connection.serverConfig.ID, contextUser);

            // Sync Actions for the tools (creates Actions in System/MCP/{ServerName})
            const actionsResult = await this.SyncActionsForServer(connection.serverConfig.ID, contextUser);
            if (!actionsResult.success) {
                LogError(`Warning: Tool sync succeeded but Actions sync failed: ${actionsResult.error}`);
            }

            // Emit sync event
            this.emitEvent({
                type: 'toolsSynced',
                connectionId,
                timestamp: new Date(),
                data: { added, updated, deprecated, total: listResult.tools.length }
            });

            return {
                success: true,
                added,
                updated,
                deprecated,
                total: listResult.tools.length
            };

        } catch (error) {
            return {
                success: false,
                added: 0,
                updated: 0,
                deprecated: 0,
                total: 0,
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }

    /** @deprecated Use {@link SyncTools}. */
    public async syncTools(
        connectionId: string,
        options: MCPClientOptions
    ): Promise<MCPSyncToolsResult> {
        return this.SyncTools(connectionId, options);
    }

    /**
     * Syncs MCP Server Tools to MJ Actions.
     * Creates the category hierarchy System/MCP/{ServerName} and an Action for each tool.
     *
     * @param serverId - The MCP Server ID to sync actions for
     * @param contextUser - The user context for database operations
     * @returns Sync result with counts of created/updated actions and params
     */
    public async SyncActionsForServer(
        serverId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<MCPSyncActionsResult> {
        try {
            const rv = RunView.FromMetadataProvider(provider);

            // Load the server
            const serverResult = await rv.RunView<MJMCPServerEntity>({
                EntityName: MCPClientManager.ENTITY_MCP_SERVERS,
                ExtraFilter: `ID='${serverId}'`,
                ResultType: 'entity_object'
            }, contextUser);

            if (!serverResult.Success || serverResult.Results.length === 0) {
                return {
                    success: false,
                    actionsCreated: 0,
                    actionsUpdated: 0,
                    paramsCreated: 0,
                    paramsUpdated: 0,
                    paramsDeleted: 0,
                    error: `Server not found: ${serverId}`
                };
            }

            const server = serverResult.Results[0];

            // Get or create the server's category under System/MCP/{ServerName}
            const serverCategoryId = await this.getOrCreateServerCategory(server.Name, contextUser, provider);
            if (!serverCategoryId) {
                return {
                    success: false,
                    actionsCreated: 0,
                    actionsUpdated: 0,
                    paramsCreated: 0,
                    paramsUpdated: 0,
                    paramsDeleted: 0,
                    error: 'Failed to create server category'
                };
            }

            // Load all tools for this server
            const toolsResult = await rv.RunView<MJMCPServerToolEntity>({
                EntityName: MCPClientManager.ENTITY_MCP_TOOLS,
                ExtraFilter: `MCPServerID='${serverId}' AND Status='Active'`,
                ResultType: 'entity_object'
            }, contextUser);

            if (!toolsResult.Success) {
                return {
                    success: false,
                    actionsCreated: 0,
                    actionsUpdated: 0,
                    paramsCreated: 0,
                    paramsUpdated: 0,
                    paramsDeleted: 0,
                    error: `Failed to load tools: ${toolsResult.ErrorMessage}`
                };
            }

            let actionsCreated = 0;
            let actionsUpdated = 0;
            let paramsCreated = 0;
            let paramsUpdated = 0;
            let paramsDeleted = 0;

            // Process each tool
            for (const tool of toolsResult.Results) {
                const result = await this.syncActionForTool(tool, serverCategoryId, contextUser, provider);
                if (result.created) {
                    actionsCreated++;
                } else {
                    actionsUpdated++;
                }
                paramsCreated += result.paramsCreated;
                paramsUpdated += result.paramsUpdated;
                paramsDeleted += result.paramsDeleted;
            }

            LogStatus(`Synced actions for MCP Server '${server.Name}': ${actionsCreated} created, ${actionsUpdated} updated`);

            return {
                success: true,
                actionsCreated,
                actionsUpdated,
                paramsCreated,
                paramsUpdated,
                paramsDeleted,
                serverCategoryId
            };

        } catch (error) {
            LogError(`Error syncing actions for server ${serverId}: ${error}`);
            return {
                success: false,
                actionsCreated: 0,
                actionsUpdated: 0,
                paramsCreated: 0,
                paramsUpdated: 0,
                paramsDeleted: 0,
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }

    /** @deprecated Use {@link SyncActionsForServer}. */
    public async syncActionsForServer(
        serverId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<MCPSyncActionsResult> {
        return this.SyncActionsForServer(serverId, contextUser, provider);
    }

    /**
     * Gets or creates the category hierarchy: System/MCP/{ServerName}
     *
     * @param serverName - The MCP Server name to create category for
     * @param contextUser - The user context
     * @returns The server category ID or null if failed
     */
    private async getOrCreateServerCategory(
        serverName: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<string | null> {
        try {
            // Step 1: Find or create "System" category (root)
            const systemCategoryId = await this.findOrCreateCategory(
                'System',
                null,
                'Core system actions and utilities',
                contextUser,
                provider
            );
            if (!systemCategoryId) {
                LogError('Failed to find or create System category');
                return null;
            }

            // Step 2: Find or create "MCP" category under System
            const mcpCategoryId = await this.findOrCreateCategory(
                'MCP',
                systemCategoryId,
                'Model Context Protocol (MCP) server tools exposed as Actions',
                contextUser,
                provider
            );
            if (!mcpCategoryId) {
                LogError('Failed to find or create MCP category');
                return null;
            }

            // Step 3: Find or create server-specific category under MCP
            const serverCategoryId = await this.findOrCreateCategory(
                serverName,
                mcpCategoryId,
                `Tools from MCP Server: ${serverName}`,
                contextUser,
                provider
            );
            if (!serverCategoryId) {
                LogError(`Failed to find or create category for server: ${serverName}`);
                return null;
            }

            return serverCategoryId;

        } catch (error) {
            LogError(`Error creating category hierarchy for server ${serverName}: ${error}`);
            return null;
        }
    }

    /**
     * Finds or creates an ActionCategory with the given name and parent.
     *
     * @param name - Category name
     * @param parentId - Parent category ID (null for root)
     * @param description - Category description
     * @param contextUser - User context
     * @returns The category ID or null if failed
     */
    private async findOrCreateCategory(
        name: string,
        parentId: string | null,
        description: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<string | null> {
        const md = provider ?? new Metadata();
        const rv = RunView.FromMetadataProvider(provider);

        // Build filter based on parent
        const parentFilter = parentId
            ? `ParentID='${parentId}'`
            : 'ParentID IS NULL';

        // Try to find existing category
        const existingResult = await rv.RunView<MJActionCategoryEntity>({
            EntityName: 'MJ: Action Categories',
            ExtraFilter: `Name='${EscapeSQLString(name)}' AND ${parentFilter}`,
            ResultType: 'entity_object'
        }, contextUser);

        if (existingResult.Success && existingResult.Results.length > 0) {
            return existingResult.Results[0].ID;
        }

        // Create new category
        const category = await md.GetEntityObject<MJActionCategoryEntity>('MJ: Action Categories', contextUser);
        category.NewRecord();
        category.Name = name;
        category.Description = description;
        category.ParentID = parentId;
        category.Status = 'Active';

        const saved = await category.Save();
        if (!saved) {
            LogError(`Failed to create category '${name}': ${category.LatestResult?.Message}`);
            return null;
        }

        LogStatus(`Created Action Category: ${name}`);
        return category.ID;
    }

    /**
     * Syncs a single MCP Server Tool to an Action.
     *
     * @param tool - The MCPServerTool entity
     * @param categoryId - The server category ID
     * @param contextUser - User context
     * @returns Result with created flag and param counts
     */
    private async syncActionForTool(
        tool: MJMCPServerToolEntity,
        categoryId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<{ created: boolean; paramsCreated: number; paramsUpdated: number; paramsDeleted: number }> {
        const md = provider ?? new Metadata();
        const rv = RunView.FromMetadataProvider(provider);

        let action: MJActionEntity;
        let created = false;

        // Check if tool already has a linked action
        if (tool.GeneratedActionID) {
            const actionEntity = await md.GetEntityObject<MJActionEntity>('MJ: Actions', contextUser);
            const loaded = await actionEntity.Load(tool.GeneratedActionID);
            if (loaded) {
                action = actionEntity;
            } else {
                // Action was deleted, create new one
                action = await this.createActionForTool(tool, categoryId, contextUser, provider);
                created = true;
            }
        } else {
            // Check if an action with this name already exists in the category
            const existingResult = await rv.RunView<MJActionEntity>({
                EntityName: 'MJ: Actions',
                ExtraFilter: `Name='${EscapeSQLString(tool.ToolName)}' AND CategoryID='${categoryId}'`,
                ResultType: 'entity_object'
            }, contextUser);

            if (existingResult.Success && existingResult.Results.length > 0) {
                action = existingResult.Results[0];
            } else {
                action = await this.createActionForTool(tool, categoryId, contextUser, provider);
                created = true;
            }
        }

        // Update action properties
        action.Description = tool.ToolDescription || `MCP Tool: ${tool.ToolName}`;
        action.CategoryID = categoryId;

        // Save action if dirty
        if (action.Dirty) {
            await action.Save();
        }

        // Update the tool's GeneratedActionID and GeneratedActionCategoryID if needed
        if (!UUIDsEqual(tool.GeneratedActionID, action.ID) || !UUIDsEqual(tool.GeneratedActionCategoryID, categoryId)) {
            const toolEntity = await md.GetEntityObject<MJMCPServerToolEntity>(
                MCPClientManager.ENTITY_MCP_TOOLS,
                contextUser
            );
            await toolEntity.Load(tool.ID);
            toolEntity.GeneratedActionID = action.ID;
            toolEntity.GeneratedActionCategoryID = categoryId;
            await toolEntity.Save();
        }

        // Sync action params from tool's InputSchema (input params)
        const paramResult = await this.syncActionParamsFromSchema(action.ID, tool.InputSchema, contextUser, provider);

        // Sync standard output params for MCP tools
        const outputParamResult = await this.syncMCPOutputParams(action.ID, contextUser, provider);

        // Sync standard result codes for MCP tools
        await this.syncMCPResultCodes(action.ID, contextUser, provider);

        return {
            created,
            paramsCreated: paramResult.created + outputParamResult.created,
            paramsUpdated: paramResult.updated + outputParamResult.updated,
            paramsDeleted: paramResult.deleted
        };
    }

    /**
     * Creates a new Action for an MCP Server Tool.
     *
     * @param tool - The MCPServerTool entity
     * @param categoryId - The category ID
     * @param contextUser - User context
     * @returns The created Action entity
     */
    private async createActionForTool(
        tool: MJMCPServerToolEntity,
        categoryId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<MJActionEntity> {
        const md = provider ?? new Metadata();

        const action = await md.GetEntityObject<MJActionEntity>('MJ: Actions', contextUser);
        action.NewRecord();
        action.Name = tool.ToolName;
        action.Description = tool.ToolDescription || `MCP Tool: ${tool.ToolName}`;
        action.CategoryID = categoryId;
        action.Type = 'Custom';
        action.DriverClass = 'MCPToolAction';  // Special driver class for MCP tools
        action.Status = 'Active';
        action.CodeApprovalStatus = 'Approved';  // MCP tools are pre-approved
        action.CodeLocked = true;  // Prevent code generation

        await action.Save();
        LogStatus(`Created Action for MCP Tool: ${tool.ToolName}`);

        return action;
    }

    /**
     * Syncs ActionParams from a tool's InputSchema JSON Schema.
     *
     * @param actionId - The Action ID
     * @param inputSchemaJson - The JSON Schema string for input parameters
     * @param contextUser - User context
     * @returns Counts of created, updated, and deleted params
     */
    private async syncActionParamsFromSchema(
        actionId: string,
        inputSchemaJson: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<{ created: number; updated: number; deleted: number }> {
        const md = provider ?? new Metadata();
        const rv = RunView.FromMetadataProvider(provider);

        let created = 0;
        let updated = 0;
        let deleted = 0;

        // Parse the input schema
        let schema: JSONSchemaProperties;
        try {
            schema = JSON.parse(inputSchemaJson);
        } catch {
            LogError(`Failed to parse InputSchema for action ${actionId}`);
            return { created, updated, deleted };
        }

        // Get existing params for this action
        const existingResult = await rv.RunView<MJActionParamEntity>({
            EntityName: 'MJ: Action Params',
            ExtraFilter: `ActionID='${actionId}'`,
            ResultType: 'entity_object'
        }, contextUser);

        const existingParams = existingResult.Success ? existingResult.Results : [];
        const existingParamMap = new Map(existingParams.map(p => [p.Name, p]));
        const seenParamNames = new Set<string>();

        // Process schema properties
        const properties = schema.properties || {};
        const required = new Set(schema.required || []);

        for (const [paramName, paramDef] of Object.entries(properties)) {
            seenParamNames.add(paramName);
            const existing = existingParamMap.get(paramName);
            const paramDefinition = paramDef as JSONSchemaProperty;

            if (existing) {
                // Update existing param
                existing.Description = paramDefinition.description || null;
                existing.IsRequired = required.has(paramName);
                existing.ValueType = this.mapJsonSchemaTypeToValueType(paramDefinition.type);
                existing.IsArray = paramDefinition.type === 'array';
                existing.DefaultValue = paramDefinition.default !== undefined
                    ? JSON.stringify(paramDefinition.default)
                    : null;

                if (existing.Dirty) {
                    await existing.Save();
                    updated++;
                }
            } else {
                // Create new param
                const param = await md.GetEntityObject<MJActionParamEntity>('MJ: Action Params', contextUser);
                param.NewRecord();
                param.ActionID = actionId;
                param.Name = paramName;
                param.Description = paramDefinition.description || null;
                param.Type = 'Input';
                param.IsRequired = required.has(paramName);
                param.ValueType = this.mapJsonSchemaTypeToValueType(paramDefinition.type);
                param.IsArray = paramDefinition.type === 'array';
                param.DefaultValue = paramDefinition.default !== undefined
                    ? JSON.stringify(paramDefinition.default)
                    : null;

                await param.Save();
                created++;
            }
        }

        // Delete params that no longer exist in schema
        for (const existing of existingParams) {
            if (!seenParamNames.has(existing.Name)) {
                await existing.Delete();
                deleted++;
            }
        }

        return { created, updated, deleted };
    }

    /**
     * Maps JSON Schema type to ActionParam ValueType.
     *
     * @param jsonType - The JSON Schema type
     * @returns The corresponding ActionParam ValueType
     */
    private mapJsonSchemaTypeToValueType(
        jsonType: string | string[] | undefined
    ): 'Scalar' | 'Simple Object' | 'Other' {
        const type = Array.isArray(jsonType) ? jsonType[0] : jsonType;

        switch (type) {
            case 'string':
            case 'number':
            case 'integer':
            case 'boolean':
                return 'Scalar';
            case 'object':
                return 'Simple Object';
            case 'array':
                return 'Scalar';  // Array flag is set separately
            default:
                return 'Other';
        }
    }

    /**
     * Standard output parameters for all MCP tool actions.
     */
    private static readonly MCP_OUTPUT_PARAMS = [
        { Name: 'ToolOutput', ValueType: 'Other' as const, IsArray: false, Description: 'Raw output content from the MCP tool' },
        { Name: 'StructuredOutput', ValueType: 'Simple Object' as const, IsArray: false, Description: 'Parsed/structured output if available' },
        { Name: 'DurationMs', ValueType: 'Scalar' as const, IsArray: false, Description: 'Tool execution duration in milliseconds' },
        { Name: 'IsToolError', ValueType: 'Scalar' as const, IsArray: false, Description: 'Whether the tool returned an error response' }
    ];

    /**
     * Standard result codes for all MCP tool actions.
     */
    private static readonly MCP_RESULT_CODES = [
        { ResultCode: 'SUCCESS', IsSuccess: true, Description: 'Tool executed successfully' },
        { ResultCode: 'TOOL_NOT_FOUND', IsSuccess: false, Description: 'No MCP Server Tool linked to this action' },
        { ResultCode: 'NO_CONNECTION', IsSuccess: false, Description: 'No active connection available for the MCP server' },
        { ResultCode: 'TOOL_ERROR', IsSuccess: false, Description: 'Tool executed but returned an error response' },
        { ResultCode: 'EXECUTION_FAILED', IsSuccess: false, Description: 'Protocol or transport error during tool execution' },
        { ResultCode: 'UNEXPECTED_ERROR', IsSuccess: false, Description: 'Unhandled exception during action execution' }
    ];

    /**
     * Syncs standard output parameters for MCP tool actions.
     *
     * @param actionId - The Action ID
     * @param contextUser - User context
     * @returns Counts of created and updated params
     */
    private async syncMCPOutputParams(
        actionId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<{ created: number; updated: number }> {
        const md = provider ?? new Metadata();
        const rv = RunView.FromMetadataProvider(provider);

        let created = 0;
        let updated = 0;

        // Get existing output params for this action
        const existingResult = await rv.RunView<MJActionParamEntity>({
            EntityName: 'MJ: Action Params',
            ExtraFilter: `ActionID='${actionId}' AND Type='Output'`,
            ResultType: 'entity_object'
        }, contextUser);

        const existingParams = existingResult.Success ? existingResult.Results : [];
        const existingParamMap = new Map(existingParams.map(p => [p.Name, p]));

        // Process standard MCP output params
        for (const paramDef of MCPClientManager.MCP_OUTPUT_PARAMS) {
            const existing = existingParamMap.get(paramDef.Name);

            if (existing) {
                // Update existing param if needed
                let dirty = false;
                if (existing.Description !== paramDef.Description) {
                    existing.Description = paramDef.Description;
                    dirty = true;
                }
                if (existing.ValueType !== paramDef.ValueType) {
                    existing.ValueType = paramDef.ValueType;
                    dirty = true;
                }
                if (existing.IsArray !== paramDef.IsArray) {
                    existing.IsArray = paramDef.IsArray;
                    dirty = true;
                }
                if (dirty) {
                    await existing.Save();
                    updated++;
                }
            } else {
                // Create new output param
                const param = await md.GetEntityObject<MJActionParamEntity>('MJ: Action Params', contextUser);
                param.NewRecord();
                param.ActionID = actionId;
                param.Name = paramDef.Name;
                param.Type = 'Output';
                param.ValueType = paramDef.ValueType;
                param.IsArray = paramDef.IsArray;
                param.IsRequired = false;
                param.Description = paramDef.Description;

                await param.Save();
                created++;
            }
        }

        return { created, updated };
    }

    /**
     * Syncs standard result codes for MCP tool actions.
     *
     * @param actionId - The Action ID
     * @param contextUser - User context
     */
    private async syncMCPResultCodes(
        actionId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        const md = provider ?? new Metadata();
        const rv = RunView.FromMetadataProvider(provider);

        // Get existing result codes for this action
        const existingResult = await rv.RunView<MJActionResultCodeEntity>({
            EntityName: 'MJ: Action Result Codes',
            ExtraFilter: `ActionID='${actionId}'`,
            ResultType: 'entity_object'
        }, contextUser);

        const existingCodes = existingResult.Success ? existingResult.Results : [];
        const existingCodeMap = new Map(existingCodes.map(c => [c.ResultCode, c]));

        // Process standard MCP result codes
        for (const codeDef of MCPClientManager.MCP_RESULT_CODES) {
            const existing = existingCodeMap.get(codeDef.ResultCode);

            if (existing) {
                // Update existing code if needed
                let dirty = false;
                if (existing.IsSuccess !== codeDef.IsSuccess) {
                    existing.IsSuccess = codeDef.IsSuccess;
                    dirty = true;
                }
                if (existing.Description !== codeDef.Description) {
                    existing.Description = codeDef.Description;
                    dirty = true;
                }
                if (dirty) {
                    await existing.Save();
                }
            } else {
                // Create new result code
                const code = await md.GetEntityObject<MJActionResultCodeEntity>('MJ: Action Result Codes', contextUser);
                code.NewRecord();
                code.ActionID = actionId;
                code.ResultCode = codeDef.ResultCode;
                code.IsSuccess = codeDef.IsSuccess;
                code.Description = codeDef.Description;

                await code.Save();
            }
        }
    }

    /**
     * Opens and handshakes an MCP client/transport pair without registering it in `this.connections`.
     * Releases any created transport if an error occurs before returning.
     */
    private async openClientConnection(
        connectionId: string,
        options: MCPConnectOptions
    ): Promise<{
        client: Client;
        transport: Transport;
        serverConfig: MCPServerConfig;
        connectionConfig: MCPConnectionConfig;
        baseDefaultTarget: string | undefined;
        capabilities: MCPServerCapabilities | undefined;
    }> {
        const { contextUser } = options;
        const hasExplicitRuntimeTarget = options.SubstrateActorTarget !== undefined;
        const explicitRuntimeTarget = options.SubstrateActorTarget?.trim() || undefined;

        let pendingTransport: Transport | undefined;
        let pendingClient: Client | undefined;
        try {
            const loadedConfig = await this.loadConnectionConfig(connectionId, contextUser);
            if (!loadedConfig) {
                throw new Error(`Connection not found: ${connectionId}`);
            }
            const baseDefaultTarget = loadedConfig.SubstrateActorTarget?.trim() || undefined;
            const effectiveTarget = hasExplicitRuntimeTarget ? explicitRuntimeTarget : baseDefaultTarget;
            const connectionConfig: MCPConnectionConfig = {
                ...loadedConfig,
                SubstrateActorTarget: effectiveTarget
            };

            if (!options.skipPermissionCheck) {
                const hasPermission = await this.checkPermission(connectionId, contextUser, 'execute', options.provider);
                if (!hasPermission) {
                    throw new Error(`Permission denied for connection: ${connectionId}`);
                }
            }

            const serverConfig = await this.loadServerConfig(connectionConfig.MCPServerID, contextUser);
            if (!serverConfig) {
                throw new Error(`Server not found for connection: ${connectionId}`);
            }

            let credentials: MCPCredentialData | undefined;
            const authType = serverConfig.DefaultAuthType as MCPAuthType;

            if (authType === 'OAuth2') {
                credentials = await this.getOAuth2Credentials(connectionId, serverConfig, contextUser);
            } else if (connectionConfig.CredentialID && authType !== 'None') {
                try {
                    credentials = await this.getCredentials(connectionConfig.CredentialID, contextUser);
                } catch {
                    LogStatus(`[MCPClient] Warning: Could not load credentials for connection ${connectionId}. Proceeding without authentication.`);
                }
            }

            const transport = await this.createTransport(
                serverConfig,
                connectionConfig,
                credentials
            );
            pendingTransport = transport;

            const client = new Client({
                name: MCPClientManager.CLIENT_NAME,
                version: MCPClientManager.CLIENT_VERSION
            });
            pendingClient = client;

            await client.connect(transport);
            const capabilities = this.mapServerCapabilities(client.getServerCapabilities());

            return {
                client,
                transport,
                serverConfig,
                connectionConfig,
                baseDefaultTarget,
                capabilities
            };
        } catch (error) {
            await this.releaseUnregisteredTransport(connectionId, pendingClient, pendingTransport);
            throw error;
        }
    }

    /**
     * Tests a connection to an MCP server.
     * Serializes against per-connection lifecycle operations; reuses an active connection without
     * disconnecting it, or probes via an isolated ephemeral client/transport when disconnected.
     * A probe saves its outcome on the connection record, and a failed one emits the same events as a failed connect.
     *
     * @param connectionId - The connection ID to test
     * @param options - Client options
     * @returns Test result
     */
    public async TestConnection(
        connectionId: string,
        options: MCPClientOptions
    ): Promise<MCPTestConnectionResult> {
        const startTime = Date.now();

        try {
            if (!IsValidUUID(connectionId)) {
                throw new Error('Connection ID must be a UUID');
            }

            const queueKey = this.resolveOperationQueueKey(connectionId, options.contextUser);
            return await this.enqueueConnectionOperation(queueKey, async () => {
                const existingConnection = this.resolveActiveConnection(connectionId, options.contextUser)?.connection;
                if (existingConnection) {
                    if (!options.skipPermissionCheck) {
                        const hasPermission = await this.checkPermission(connectionId, options.contextUser, 'execute', options.provider);
                        if (!hasPermission) {
                            throw new Error(`Permission denied for connection: ${connectionId}`);
                        }
                    }
                    const client = existingConnection.client as Client;
                    const serverInfo = client.getServerVersion();
                    return {
                        success: true,
                        serverName: serverInfo?.name,
                        serverVersion: serverInfo?.version,
                        capabilities: existingConnection.capabilities,
                        latencyMs: Date.now() - startTime
                    };
                }

                let probeClient: Client | undefined;
                let probeTransport: Transport | undefined;
                try {
                    const opened = await this.openClientConnection(connectionId, { ...options, skipAutoSync: true });
                    probeClient = opened.client;
                    probeTransport = opened.transport;
                    await this.recordTestSuccess(connectionId, options.contextUser, options.provider);

                    const serverInfo = probeClient.getServerVersion();
                    return {
                        success: true,
                        serverName: serverInfo?.name,
                        serverVersion: serverInfo?.version,
                        capabilities: opened.capabilities,
                        latencyMs: Date.now() - startTime
                    };
                } catch (error) {
                    await this.recordConnectFailure(connectionId, error, options.contextUser, options.provider);
                    throw error;
                } finally {
                    await this.releaseUnregisteredTransport(connectionId, probeClient, probeTransport);
                }
            });
        } catch (error) {
            return {
                success: false,
                error: error instanceof Error ? error.message : String(error),
                latencyMs: Date.now() - startTime
            };
        }
    }

    /** @deprecated Use {@link TestConnection}. */
    public async testConnection(
        connectionId: string,
        options: MCPClientOptions
    ): Promise<MCPTestConnectionResult> {
        return this.TestConnection(connectionId, options);
    }

    // ========================================
    // Event Handling
    // ========================================

    /**
     * Adds an event listener
     *
     * @param eventType - Event type to listen for
     * @param listener - Listener function
     */
    public AddEventListener(eventType: MCPClientEventType, listener: MCPClientEventListener): void {
        const listeners = this.eventListeners.get(eventType);
        if (listeners) {
            listeners.add(listener);
        }
    }

    /** @deprecated Use {@link AddEventListener}. */
    public addEventListener(eventType: MCPClientEventType, listener: MCPClientEventListener): void {
        return this.AddEventListener(eventType, listener);
    }

    /**
     * Removes an event listener
     *
     * @param eventType - Event type
     * @param listener - Listener function to remove
     */
    public RemoveEventListener(eventType: MCPClientEventType, listener: MCPClientEventListener): void {
        const listeners = this.eventListeners.get(eventType);
        if (listeners) {
            listeners.delete(listener);
        }
    }

    /** @deprecated Use {@link RemoveEventListener}. */
    public removeEventListener(eventType: MCPClientEventType, listener: MCPClientEventListener): void {
        return this.RemoveEventListener(eventType, listener);
    }

    /**
     * Gets the execution logger for accessing log data
     */
    public get ExecutionLogger(): ExecutionLogger {
        return this.logger;
    }

    /**
     * Gets information about an active connection
     *
     * @param connectionId - Connection ID
     * @param contextUser - Optional user context (required to inspect per-user OAuth2 connections)
     * @returns Connection info or null if not connected
     */
    public GetConnectionInfo(connectionId: string, contextUser?: UserInfo): { serverName: string; connectionName: string; connectedAt: Date } | null {
        const connection = this.resolveActiveConnection(connectionId, contextUser)?.connection;
        if (!connection) {
            return null;
        }
        return {
            serverName: connection.serverConfig.Name,
            connectionName: connection.connectionConfig.Name,
            connectedAt: connection.connectedAt
        };
    }

    /** @deprecated Use {@link GetConnectionInfo}. */
    public getConnectionInfo(connectionId: string, contextUser?: UserInfo): { serverName: string; connectionName: string; connectedAt: Date } | null {
        return this.GetConnectionInfo(connectionId, contextUser);
    }

    // ========================================
    // OAuth Event Notification Methods
    // ========================================

    /**
     * Notifies listeners that OAuth authorization has completed successfully.
     * Called by OAuth callback handler after code exchange succeeds.
     *
     * @param connectionId - The connection ID that was authorized
     * @param data - Optional additional data (token info, etc.)
     */
    public NotifyOAuthAuthorizationCompleted(connectionId: string, data?: Record<string, unknown>): void {
        this.emitEvent({
            type: 'authorizationCompleted',
            connectionId,
            timestamp: new Date(),
            data
        });
    }

    /** @deprecated Use {@link NotifyOAuthAuthorizationCompleted}. */
    public notifyOAuthAuthorizationCompleted(connectionId: string, data?: Record<string, unknown>): void {
        return this.NotifyOAuthAuthorizationCompleted(connectionId, data);
    }

    /**
     * Notifies listeners that an OAuth token was successfully refreshed.
     * Called by TokenManager after successful token refresh.
     *
     * @param connectionId - The connection ID whose token was refreshed
     * @param data - Optional additional data (new expiration, etc.)
     */
    public NotifyOAuthTokenRefreshed(connectionId: string, data?: Record<string, unknown>): void {
        this.emitEvent({
            type: 'tokenRefreshed',
            connectionId,
            timestamp: new Date(),
            data
        });
    }

    /** @deprecated Use {@link NotifyOAuthTokenRefreshed}. */
    public notifyOAuthTokenRefreshed(connectionId: string, data?: Record<string, unknown>): void {
        return this.NotifyOAuthTokenRefreshed(connectionId, data);
    }

    /**
     * Notifies listeners that OAuth token refresh failed.
     * Called by TokenManager when refresh fails.
     *
     * @param connectionId - The connection ID whose token refresh failed
     * @param data - Error details and whether re-authorization is required
     */
    public NotifyOAuthTokenRefreshFailed(connectionId: string, data: {
        error: string;
        requiresReauthorization: boolean;
        authorizationUrl?: string;
        stateParameter?: string;
    }): void {
        this.emitEvent({
            type: 'tokenRefreshFailed',
            connectionId,
            timestamp: new Date(),
            data
        });
    }

    /** @deprecated Use {@link NotifyOAuthTokenRefreshFailed}. */
    public notifyOAuthTokenRefreshFailed(connectionId: string, data: {
        error: string;
        requiresReauthorization: boolean;
        authorizationUrl?: string;
        stateParameter?: string;
    }): void {
        return this.NotifyOAuthTokenRefreshFailed(connectionId, data);
    }

    // ========================================
    // Private Helper Methods
    // ========================================

    /**
     * Loads connection configuration from database
     */
    private async loadConnectionConfig(connectionId: string, contextUser: UserInfo): Promise<MCPConnectionConfig | null> {
        if (!IsValidUUID(connectionId)) {
            return null;
        }
        try {
            const rv = new RunView();
            const result = await rv.RunView<MCPConnectionConfig>({
                EntityName: MCPClientManager.ENTITY_MCP_CONNECTIONS,
                ExtraFilter: `ID = '${connectionId}'`,
                ResultType: 'simple'
            }, contextUser);

            if (!result.Success || !result.Results || result.Results.length === 0) {
                return null;
            }

            return result.Results[0];
        } catch (error) {
            LogError(`[MCPClient] Failed to load connection config: ${error}`);
            return null;
        }
    }

    /**
     * Loads server configuration from database
     */
    private async loadServerConfig(serverId: string, contextUser: UserInfo): Promise<MCPServerConfig | null> {
        try {
            const rv = new RunView();
            const result = await rv.RunView<MCPServerConfig>({
                EntityName: MCPClientManager.ENTITY_MCP_SERVERS,
                ExtraFilter: `ID = '${serverId}'`,
                ResultType: 'simple'
            }, contextUser);

            if (!result.Success || !result.Results || result.Results.length === 0) {
                return null;
            }

            return result.Results[0];
        } catch (error) {
            LogError(`[MCPClient] Failed to load server config: ${error}`);
            return null;
        }
    }

    /**
     * Loads tools for a server from database
     */
    private async loadServerTools(serverId: string, contextUser: UserInfo): Promise<MCPToolDefinition[]> {
        try {
            const rv = new RunView();
            const result = await rv.RunView<MCPToolDefinition>({
                EntityName: MCPClientManager.ENTITY_MCP_TOOLS,
                ExtraFilter: `MCPServerID = '${serverId}'`,
                ResultType: 'simple'
            }, contextUser);

            if (!result.Success) {
                return [];
            }

            return result.Results ?? [];
        } catch (error) {
            LogError(`[MCPClient] Failed to load server tools: ${error}`);
            return [];
        }
    }

    /**
     * Gets tool ID by server ID and tool name
     */
    private async getToolId(serverId: string, toolName: string, contextUser: UserInfo): Promise<string | undefined> {
        try {
            const rv = new RunView();
            const result = await rv.RunView<{ ID: string }>({
                EntityName: MCPClientManager.ENTITY_MCP_TOOLS,
                ExtraFilter: `MCPServerID = '${serverId}' AND ToolName = '${EscapeSQLString(toolName)}'`,
                ResultType: 'simple',
                Fields: ['ID']
            }, contextUser);

            if (!result.Success || !result.Results || result.Results.length === 0) {
                return undefined;
            }

            return result.Results[0].ID;
        } catch {
            return undefined;
        }
    }

    /**
     * Gets credentials from CredentialEngine
     */
    private async getCredentials(credentialId: string, contextUser: UserInfo): Promise<MCPCredentialData> {
        try {
            let credential = CredentialEngine.Instance.getCredentialById(credentialId);
            if (!credential) {
                // Credential not in cache — it may have been created after server startup; force a refresh
                LogStatus(`[MCPClient] Credential ${credentialId} not in cache, refreshing CredentialEngine...`);
                await CredentialEngine.Instance.Config(true, contextUser);
                credential = CredentialEngine.Instance.getCredentialById(credentialId);
            }
            if (!credential) {
                throw new Error(`Credential not found: ${credentialId}`);
            }

            // Get decrypted values
            const resolved = await CredentialEngine.Instance.getCredential(credential.Name, {
                contextUser,
                credentialId,
                subsystem: 'MCPClient'
            });

            const rawValues = resolved.values as Record<string, string | undefined>;
            if (rawValues.appId && rawValues.installationId && rawValues.privateKey) {
                const mintedToken = await this.mintGitHubAppInstallationToken(
                    rawValues.appId,
                    rawValues.installationId,
                    rawValues.privateKey,
                    rawValues.apiBaseUrl
                );
                return {
                    ...rawValues,
                    apiKey: mintedToken,
                } as MCPCredentialData;
            }

            if (!rawValues.apiKey && (rawValues.token || rawValues.accessToken || rawValues.personalAccessToken)) {
                return {
                    ...rawValues,
                    apiKey: rawValues.token || rawValues.accessToken || rawValues.personalAccessToken,
                } as MCPCredentialData;
            }

            return rawValues as MCPCredentialData;
        } catch (error) {
            LogError(`[MCPClient] Failed to get credentials: ${error}`);
            throw error;
        }
    }

    /**
     * Mints a short-lived 1-hour GitHub App installation access token for MCP server authentication.
     * Routed through {@link SafeOAuthHttpFetch} to enforce HTTPS-only, SSRF/DNS-pinning, and no-redirect
     * controls (P1-9), without echoing raw upstream response bodies in error messages.
     */
    private async mintGitHubAppInstallationToken(
        appId: string,
        installationId: string,
        privateKey: string,
        apiBaseUrl?: string
    ): Promise<string> {
        const nowSeconds = Math.floor(Date.now() / 1000);
        const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(
            JSON.stringify({
                iat: nowSeconds - 60,
                exp: nowSeconds + 540,
                iss: appId.trim(),
            })
        ).toString('base64url');

        const normalizedPem = privateKey.includes('\\n')
            ? privateKey.replace(/\\n/g, '\n').trim()
            : privateKey.trim();

        const signer = crypto.createSign('RSA-SHA256');
        signer.update(`${header}.${payload}`);
        signer.end();
        const signature = signer.sign(normalizedPem, 'base64url');
        const jwt = `${header}.${payload}.${signature}`;

        const rawBase = apiBaseUrl ?? 'https://api.github.com';
        let baseEnd = rawBase.length;
        while (baseEnd > 0 && rawBase.charCodeAt(baseEnd - 1) === 47) {
            baseEnd--;
        }
        const base = baseEnd === rawBase.length ? rawBase : rawBase.slice(0, baseEnd);
        const tokenUrl = `${base}/app/installations/${encodeURIComponent(installationId.trim())}/access_tokens`;
        const response = await SafeOAuthHttpFetch(
            tokenUrl,
            {
                method: 'POST',
                headers: {
                    Accept: 'application/vnd.github+json',
                    Authorization: `Bearer ${jwt}`,
                    'X-GitHub-Api-Version': '2022-11-28',
                    'User-Agent': 'MemberJunction-MCPClient/1.0',
                },
            },
            { AllowLocalhostDev: false }
        );

        if (!response.ok) {
            // SECURITY: never echo raw upstream response bodies in error messages
            throw new Error(`Failed to mint GitHub App installation token for MCP (HTTP ${response.status}).`);
        }
        const body = (await response.json()) as { token?: string };
        if (!body.token) {
            throw new Error('GitHub App installation token response for MCP did not include a token.');
        }
        return body.token;
    }

    /**
     * Gets OAuth2 access token for an MCP server connection.
     *
     * Uses OAuthManager to get a valid access token, refreshing if needed.
     * If authorization is required, throws OAuthAuthorizationRequiredError.
     *
     * @param connectionId - MCP Server Connection ID
     * @param serverConfig - Server configuration with OAuth settings
     * @param contextUser - User context
     * @returns Credential data with the access token
     * @throws OAuthAuthorizationRequiredError if user authorization is needed
     * @throws OAuthReauthorizationRequiredError if re-authorization is needed
     */
    private async getOAuth2Credentials(
        connectionId: string,
        serverConfig: MCPServerConfig,
        contextUser: UserInfo
    ): Promise<MCPCredentialData> {
        if (!this.publicUrl) {
            throw new Error(
                'Public URL not configured. Call MCPClientManager.Instance.setPublicUrl() or ' +
                'initialize with publicUrl option before using OAuth2 authentication.'
            );
        }

        // Build OAuth config from server settings
        const oauthConfig: MCPServerOAuthConfig = {
            OAuthIssuerURL: serverConfig.OAuthIssuerURL,
            OAuthScopes: serverConfig.OAuthScopes,
            OAuthMetadataCacheTTLMinutes: serverConfig.OAuthMetadataCacheTTLMinutes,
            OAuthClientID: serverConfig.OAuthClientID,
            OAuthClientSecretEncrypted: serverConfig.OAuthClientSecretEncrypted,
            OAuthRequirePKCE: serverConfig.OAuthRequirePKCE
        };

        // Get a valid access token (may throw OAuthAuthorizationRequiredError)
        const accessToken = await this.oauthManager.getAccessToken(
            connectionId,
            serverConfig.ID,
            oauthConfig,
            this.publicUrl,
            contextUser
        );

        // Return credentials in the expected format
        return {
            apiKey: accessToken  // OAuth2 uses Bearer token in Authorization header
        };
    }

    /**
     * Gets the OAuth connection status for a connection.
     *
     * @param connectionId - MCP Server Connection ID
     * @param contextUser - User context
     * @returns OAuth connection status or null if not an OAuth2 connection
     */
    public async GetOAuthConnectionStatus(
        connectionId: string,
        contextUser: UserInfo
    ): Promise<{
        isOAuthEnabled: boolean;
        hasValidTokens: boolean;
        requiresReauthorization: boolean;
        reauthorizationReason?: string;
        tokenExpiresAt?: Date;
    } | null> {
        try {
            // Load connection and server config
            const connectionConfig = await this.loadConnectionConfig(connectionId, contextUser);
            if (!connectionConfig) {
                return null;
            }

            const serverConfig = await this.loadServerConfig(connectionConfig.MCPServerID, contextUser);
            if (!serverConfig || serverConfig.DefaultAuthType !== 'OAuth2') {
                return { isOAuthEnabled: false, hasValidTokens: false, requiresReauthorization: false };
            }

            const oauthConfig: MCPServerOAuthConfig = {
                OAuthIssuerURL: serverConfig.OAuthIssuerURL,
                OAuthScopes: serverConfig.OAuthScopes,
                OAuthMetadataCacheTTLMinutes: serverConfig.OAuthMetadataCacheTTLMinutes,
                OAuthClientID: serverConfig.OAuthClientID,
                OAuthClientSecretEncrypted: serverConfig.OAuthClientSecretEncrypted,
                OAuthRequirePKCE: serverConfig.OAuthRequirePKCE
            };

            const status = await this.oauthManager.getConnectionStatus(connectionId, oauthConfig, contextUser);
            return {
                isOAuthEnabled: status.isOAuthEnabled,
                hasValidTokens: status.hasValidTokens,
                requiresReauthorization: status.requiresReauthorization,
                reauthorizationReason: status.reauthorizationReason,
                tokenExpiresAt: status.tokenExpiresAt
            };
        } catch (error) {
            LogError(`[MCPClient] Failed to get OAuth status: ${error}`);
            return null;
        }
    }

    /** @deprecated Use {@link GetOAuthConnectionStatus}. */
    public async getOAuthConnectionStatus(
        connectionId: string,
        contextUser: UserInfo
    ): Promise<{
        isOAuthEnabled: boolean;
        hasValidTokens: boolean;
        requiresReauthorization: boolean;
        reauthorizationReason?: string;
        tokenExpiresAt?: Date;
    } | null> {
        return this.GetOAuthConnectionStatus(connectionId, contextUser);
    }

    /**
     * Closes a client/transport pair whose connection attempt failed before it was registered in
     * `connections`. A connection that is registered is owned by `disconnect()` and left alone.
     * Close errors are swallowed: the original connect failure is what the caller needs to see.
     */
    private async releaseUnregisteredTransport(
        connectionId: string,
        client: Client | undefined,
        transport: Transport | undefined
    ): Promise<void> {
        if (!transport || this.connections.get(connectionId)?.transport === transport) {
            return;
        }
        try {
            // Client.close() delegates to this._transport?.close(), which is a no-op if connect()
            // failed before attaching a transport or if Protocol._onclose() already cleared it.
            // Fall back to transport.close() directly whenever the client has no transport attached.
            const clientHasTransport = Boolean(client && (!('transport' in client) || client.transport));
            await (clientHasTransport && client ? client.close() : transport.close());
        } catch (closeError) {
            LogError(`[MCPClient] Failed to release transport for ${connectionId}: ${closeError}`);
        }
    }

    /**
     * Creates the appropriate transport based on configuration
     */
    private async createTransport(
        serverConfig: MCPServerConfig,
        connectionConfig: MCPConnectionConfig,
        credentials?: MCPCredentialData
    ): Promise<Transport> {
        const transportType = serverConfig.TransportType as MCPTransportType;
        const authType = serverConfig.DefaultAuthType as MCPAuthType;

        switch (transportType) {
            case 'StreamableHTTP':
                return this.createStreamableHTTPTransport(serverConfig, connectionConfig, authType, credentials);

            case 'SSE':
                return this.createSSETransport(serverConfig, connectionConfig, authType, credentials);

            case 'Stdio':
                return this.createStdioTransport(serverConfig, connectionConfig, credentials);

            case 'WebSocket':
                return this.createWebSocketTransport(serverConfig, connectionConfig, authType, credentials);

            default:
                throw new Error(`Unsupported transport type: ${transportType}`);
        }
    }

    /**
     * Creates a StreamableHTTP transport
     */
    private createStreamableHTTPTransport(
        serverConfig: MCPServerConfig,
        connectionConfig: MCPConnectionConfig,
        authType: MCPAuthType,
        credentials?: MCPCredentialData
    ): Transport {
        if (!serverConfig.ServerURL) {
            throw new Error('ServerURL is required for StreamableHTTP transport');
        }

        const headers = this.buildAuthHeaders(authType, credentials, connectionConfig.CustomHeaderName) ?? {};
        const substrateActorTarget = connectionConfig.SubstrateActorTarget?.trim();
        if (substrateActorTarget) {
            headers['ate-target-actor'] = substrateActorTarget;
        }

        return new StreamableHTTPClientTransport(new URL(serverConfig.ServerURL), {
            requestInit: Object.keys(headers).length > 0 ? { headers } : undefined
        });
    }

    /**
     * Creates an SSE transport
     */
    private createSSETransport(
        serverConfig: MCPServerConfig,
        connectionConfig: MCPConnectionConfig,
        authType: MCPAuthType,
        credentials?: MCPCredentialData
    ): Transport {
        if (!serverConfig.ServerURL) {
            throw new Error('ServerURL is required for SSE transport');
        }

        const authHeaders = this.buildAuthHeaders(authType, credentials, connectionConfig.CustomHeaderName);
        const headers: Record<string, string> = { ...(authHeaders ?? {}) };
        if (connectionConfig.SubstrateActorTarget?.trim()) {
            headers['ate-target-actor'] = connectionConfig.SubstrateActorTarget.trim();
        }

        return new SSEClientTransport(new URL(serverConfig.ServerURL), {
            requestInit: Object.keys(headers).length > 0 ? { headers } : undefined
        });
    }

    /**
     * Creates a Stdio transport
     */
    private createStdioTransport(
        serverConfig: MCPServerConfig,
        connectionConfig: MCPConnectionConfig,
        credentials?: MCPCredentialData
    ): Transport {
        if (connectionConfig.SubstrateActorTarget?.trim()) {
            throw new Error('SubstrateActorTarget routing is only supported for StreamableHTTP and SSE transports (not Stdio)');
        }
        if (!serverConfig.Command) {
            throw new Error('Command is required for Stdio transport');
        }

        let args: string[] = [];
        if (serverConfig.CommandArgs) {
            try {
                args = JSON.parse(serverConfig.CommandArgs);
            } catch {
                LogError('[MCPClient] Failed to parse command args');
            }
        }

        let env: Record<string, string> = { ...process.env } as Record<string, string>;
        if (connectionConfig.EnvironmentVars) {
            try {
                const customEnv = JSON.parse(connectionConfig.EnvironmentVars);
                env = { ...env, ...customEnv };
            } catch {
                LogError('[MCPClient] Failed to parse environment vars');
            }
        }

        if (credentials?.apiKey) {
            const isGitHubServer =
                /github/i.test(serverConfig.Name) ||
                /github/i.test(serverConfig.Command ?? '') ||
                /github/i.test(serverConfig.CommandArgs ?? '');
            if (isGitHubServer) {
                if (!env.GITHUB_PERSONAL_ACCESS_TOKEN) {
                    env.GITHUB_PERSONAL_ACCESS_TOKEN = credentials.apiKey;
                }
                if (!env.GITHUB_TOKEN) {
                    env.GITHUB_TOKEN = credentials.apiKey;
                }
            }
        }

        return new StdioClientTransport({
            command: serverConfig.Command,
            args,
            env
        });
    }

    /**
     * Creates a WebSocket transport
     */
    private createWebSocketTransport(
        serverConfig: MCPServerConfig,
        _connectionConfig: MCPConnectionConfig,
        authType: MCPAuthType,
        credentials?: MCPCredentialData
    ): Transport {
        if (!serverConfig.ServerURL) {
            throw new Error('ServerURL is required for WebSocket transport');
        }

        // For WebSocket, credentials are typically passed in the URL or via protocol headers
        let wsUrl = serverConfig.ServerURL;

        // Add auth to URL if using Bearer or APIKey
        if (authType === 'Bearer' && credentials?.apiKey) {
            const url = new URL(wsUrl);
            url.searchParams.set('token', credentials.apiKey);
            wsUrl = url.toString();
        } else if (authType === 'APIKey' && credentials?.apiKey) {
            const url = new URL(wsUrl);
            url.searchParams.set('api_key', credentials.apiKey);
            wsUrl = url.toString();
        }

        return new WebSocketClientTransport(new URL(wsUrl));
    }

    /**
     * Builds authentication headers based on auth type
     */
    private buildAuthHeaders(
        authType: MCPAuthType,
        credentials?: MCPCredentialData,
        customHeaderName?: string
    ): Record<string, string> | undefined {
        if (authType === 'None' || !credentials) {
            return undefined;
        }

        const headers: Record<string, string> = {};

        switch (authType) {
            case 'Bearer':
                if (credentials.apiKey) {
                    headers['Authorization'] = `Bearer ${credentials.apiKey}`;
                }
                break;

            case 'APIKey':
                if (credentials.apiKey) {
                    const headerName = customHeaderName || 'X-API-Key';
                    headers[headerName] = credentials.apiKey;
                }
                break;

            case 'Basic':
                if (credentials.username && credentials.password) {
                    const encoded = Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64');
                    headers['Authorization'] = `Basic ${encoded}`;
                }
                break;

            case 'Custom':
                if (credentials.apiKey && customHeaderName) {
                    headers[customHeaderName] = credentials.apiKey;
                }
                break;

            case 'OAuth2':
                // OAuth2 would typically use a token obtained from the token endpoint
                // For now, use the apiKey field as the access token
                if (credentials.apiKey) {
                    headers['Authorization'] = `Bearer ${credentials.apiKey}`;
                }
                break;
        }

        return Object.keys(headers).length > 0 ? headers : undefined;
    }

    /**
     * Maps MCP server capabilities to our interface
     */
    private mapServerCapabilities(capabilities: ReturnType<Client['getServerCapabilities']>): MCPServerCapabilities | undefined {
        if (!capabilities) {
            return undefined;
        }

        return {
            logging: !!capabilities.logging,
            completions: !!capabilities.completions,
            prompts: capabilities.prompts ? {
                listChanged: !!capabilities.prompts.listChanged
            } : undefined,
            resources: capabilities.resources ? {
                subscribe: !!capabilities.resources.subscribe,
                listChanged: !!capabilities.resources.listChanged
            } : undefined,
            tools: capabilities.tools ? {
                listChanged: !!capabilities.tools.listChanged
            } : undefined
        };
    }

    /**
     * Maps MCP tool call result to our interface
     */
    private mapToolCallResult(result: CallToolResult, durationMs: number): MCPToolCallResult {
        const content: MCPContentBlock[] = (result.content || []).map(block => {
            if (block.type === 'text') {
                return { type: 'text' as const, text: block.text };
            } else if (block.type === 'image') {
                return {
                    type: 'image' as const,
                    mimeType: block.mimeType,
                    data: block.data
                };
            } else if (block.type === 'audio') {
                return {
                    type: 'audio' as const,
                    mimeType: block.mimeType,
                    data: block.data
                };
            } else if (block.type === 'resource') {
                return {
                    type: 'resource' as const,
                    uri: block.resource?.uri
                };
            }
            return { type: 'text' as const, text: JSON.stringify(block) };
        });

        return {
            success: !result.isError,
            content,
            structuredContent: result.structuredContent as Record<string, unknown> | undefined,
            isToolError: !!result.isError,
            durationMs
        };
    }

    /**
     * Gets logging configuration from connection config
     */
    private getLoggingConfig(connectionConfig: MCPConnectionConfig): MCPLoggingConfig {
        return {
            logToolCalls: connectionConfig.LogToolCalls,
            logInputParameters: connectionConfig.LogInputParameters,
            logOutputContent: connectionConfig.LogOutputContent,
            maxOutputLogSize: connectionConfig.MaxOutputLogSize ?? 102400
        };
    }

    /**
     * Checks if user has permission for a connection (default-deny).
     *
     * Permission logic:
     * 1. Owners and the MJ System user (`IsOwnerOrSystemUser`) always have access.
     * 2. Loads all permission rows for the connection in a single query as the MJ System user;
     *    fails closed (`false`) if the system user is unavailable, the query fails, or zero rows exist.
     * 3. Matches `Type = 'Everyone'` (excluding anonymous principals), `UserID`, or `RoleID` in memory.
     *    Role grants are matched against the user's roles, read from `MJ: User Roles` when the
     *    `UserInfo` carries none (see {@link resolveCallerRoleIds}).
     */
    private async checkPermission(
        connectionId: string,
        contextUser: UserInfo,
        permission: 'execute' | 'modify' | 'viewCredentials',
        provider?: IMetadataProvider
    ): Promise<boolean> {
        if (!IsValidUUID(connectionId) || !contextUser) {
            return false;
        }
        try {
            if (IsOwnerOrSystemUser(contextUser)) {
                return true;
            }

            const md = provider ?? Metadata.Provider;
            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
            if (!systemUser) {
                LogError('[MCPClient] Permission check denied: unable to resolve MJ system user');
                return false;
            }

            const rv = RunView.FromMetadataProvider(md);
            const allPermissions = await rv.RunView<MCPConnectionPermission>({
                EntityName: MCPClientManager.ENTITY_MCP_PERMISSIONS,
                ExtraFilter: `MCPServerConnectionID = '${EscapeSQLString(connectionId)}'`,
                IgnoreMaxRows: true,
                ResultType: 'simple'
            }, systemUser);

            if (!allPermissions.Success || !allPermissions.Results || allPermissions.Results.length === 0) {
                return false;
            }

            const isAnon = IsAnonymousPrincipal(contextUser);
            const hasRoleGrants = allPermissions.Results.some(p => p.RoleID != null);
            const userRoleIds = hasRoleGrants ? await this.resolveCallerRoleIds(contextUser, rv, systemUser) : new UUIDSet();

            for (const perm of allPermissions.Results) {
                const permType = (perm as MCPConnectionPermission & { Type?: string | null }).Type;
                const matches =
                    (permType === 'Everyone' && !isAnon) ||
                    (perm.UserID != null && UUIDsEqual(perm.UserID, contextUser.ID)) ||
                    (perm.RoleID != null && userRoleIds.Has(perm.RoleID));
                if (!matches) {
                    continue;
                }
                switch (permission) {
                    case 'execute':
                        if (perm.CanExecute) return true;
                        break;
                    case 'modify':
                        if (perm.CanModify) return true;
                        break;
                    case 'viewCredentials':
                        if (perm.CanViewCredentials) return true;
                        break;
                }
            }

            return false;
        } catch (error) {
            LogError(`[MCPClient] Permission check failed: ${error}`);
            return false;
        }
    }

    /**
     * The role IDs to match role grants against. A `UserInfo` built by hand or for an API key may
     * arrive without its `UserRoles` loaded; for those the roles are read from `MJ: User Roles`
     * (as the system user, since a user may not be able to read role assignments), so role grants
     * still apply. When that read fails no role grant matches.
     */
    private async resolveCallerRoleIds(contextUser: UserInfo, rv: RunView, systemUser: UserInfo): Promise<UUIDSet> {
        const loadedRoleIds = (contextUser.UserRoles ?? [])
            .map(r => r.RoleID)
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
        if (loadedRoleIds.length > 0 || IsAnonymousPrincipal(contextUser)) {
            return new UUIDSet(loadedRoleIds);
        }
        const roles = await rv.RunView<{ RoleID: string }>({
            EntityName: 'MJ: User Roles',
            ExtraFilter: `UserID = '${EscapeSQLString(contextUser.ID)}'`,
            Fields: ['RoleID'],
            IgnoreMaxRows: true,
            ResultType: 'simple'
        }, systemUser);
        if (!roles.Success || !Array.isArray(roles.Results)) {
            LogError(`[MCPClient] Could not read role assignments for user ${contextUser.ID}; role grants are not applied: ${roles.ErrorMessage ?? 'no result'}`);
            return new UUIDSet();
        }
        return new UUIDSet(roles.Results.map(r => r.RoleID).filter((id): id is string => typeof id === 'string' && id.trim().length > 0));
    }

    /**
     * Emits the event for a failed connect or test. An error that is not an OAuth authorization request is also
     * saved on the connection record.
     */
    private async recordConnectFailure(
        connectionId: string,
        error: unknown,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        const timestamp = new Date();
        if (error instanceof OAuthAuthorizationRequiredError) {
            this.emitEvent({
                type: 'authorizationRequired',
                connectionId,
                timestamp,
                data: {
                    authorizationUrl: error.authorizationUrl,
                    stateParameter: error.stateParameter,
                    expiresAt: error.expiresAt.toISOString()
                }
            });
            return;
        }
        if (error instanceof OAuthReauthorizationRequiredError) {
            this.emitEvent({
                type: 'tokenRefreshFailed',
                connectionId,
                timestamp,
                data: {
                    reason: error.reason,
                    requiresReauthorization: true,
                    authorizationUrl: error.authorizationUrl,
                    stateParameter: error.stateParameter
                }
            });
            return;
        }
        await this.updateConnectionStatus(connectionId, 'Error', contextUser, error, provider);
        this.emitEvent({
            type: 'connectionError',
            connectionId,
            timestamp: new Date(),
            data: { error: error instanceof Error ? error.message : String(error) }
        });
    }

    /**
     * Saves a passed test on the connection record: the time, no error, and status Active when it was Error.
     */
    private async recordTestSuccess(
        connectionId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        try {
            const md = provider ?? new Metadata();
            const entity = await md.GetEntityObject<MJMCPServerConnectionEntity>(
                MCPClientManager.ENTITY_MCP_CONNECTIONS,
                contextUser
            );
            if (!(await entity.Load(connectionId))) {
                return;
            }
            if (entity.Status === 'Error') {
                entity.Status = 'Active';
            }
            entity.LastConnectedAt = new Date();
            entity.LastErrorMessage = null;
            if (!(await entity.Save())) {
                LogError(`[MCPClient] Failed to save test result: ${entity.LatestResult?.CompleteMessage}`);
            }
        } catch (e) {
            LogError(`[MCPClient] Failed to save test result: ${e}`);
        }
    }

    /**
     * Updates connection status in database
     */
    private async updateConnectionStatus(
        connectionId: string,
        status: 'Active' | 'Inactive' | 'Error',
        contextUser: UserInfo,
        error?: unknown,
        provider?: IMetadataProvider
    ): Promise<void> {
        try {
            const md = provider ?? new Metadata();
            const entity = await md.GetEntityObject<MJMCPServerConnectionEntity>(
                MCPClientManager.ENTITY_MCP_CONNECTIONS,
                contextUser
            );
            const loaded = await entity.Load(connectionId);
            if (loaded) {
                entity.Status = status;
                if (status === 'Active') {
                    entity.LastConnectedAt = new Date();
                    entity.LastErrorMessage = null;
                } else if (status === 'Error' && error) {
                    entity.LastErrorMessage = error instanceof Error ? error.message : String(error);
                }
                await entity.Save();
            }
        } catch (e) {
            LogError(`[MCPClient] Failed to update connection status: ${e}`);
        }
    }

    /**
     * Updates server LastSyncAt in database
     */
    private async updateServerLastSync(serverId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<void> {
        try {
            const md = provider ?? new Metadata();
            const systemProvider = provider ?? Metadata.Provider; // global-provider-ok: fallback when caller does not supply a per-request provider
            let bookkeepingUser = contextUser;
            try {
                const systemUser = await WellKnownUserSource.Instance.GetSystemUser(systemProvider);
                if (systemUser?.IsActive) {
                    bookkeepingUser = systemUser;
                }
            } catch {
                // Fall back to caller in unit tests without a hydrated system user cache.
            }
            const entity = await md.GetEntityObject<MJMCPServerEntity>(
                MCPClientManager.ENTITY_MCP_SERVERS,
                bookkeepingUser
            );
            const loaded = await entity.Load(serverId);
            if (loaded) {
                entity.LastSyncAt = new Date();
                await entity.Save();
            }
        } catch (e) {
            LogError(`[MCPClient] Failed to update server last sync: ${e}`);
        }
    }

    /**
     * Emits an event to all listeners
     */
    private emitEvent(event: MCPClientEvent): void {
        const listeners = this.eventListeners.get(event.type);
        if (listeners) {
            for (const listener of listeners) {
                try {
                    listener(event);
                } catch (e) {
                    LogError(`[MCPClient] Event listener error: ${e}`);
                }
            }
        }
    }
}
