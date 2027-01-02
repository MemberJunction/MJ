/**
 * @fileoverview OAuth Manager - Main orchestrator for OAuth flows
 *
 * Coordinates OAuth 2.1 authorization code flow with PKCE, including
 * metadata discovery, client registration, authorization initiation,
 * token exchange, and refresh.
 *
 * @module @memberjunction/ai-mcp-client/oauth/OAuthManager
 */

import { Metadata, RunView, UserInfo, LogError, LogStatus, BaseEntity, CompositeKey, IMetadataProvider, IsOwnerOrSystemUser, ImpersonationEntityPolicy } from '@memberjunction/core';
import { DescribeTokenEndpointFailure, EscapeSQLString, GetGlobalObjectStore, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { AuthServerDiscovery } from './AuthServerDiscovery.js';
import { ClientRegistration } from './ClientRegistration.js';
import { TokenManager } from './TokenManager.js';
import { PKCEGenerator } from './PKCEGenerator.js';
import { OAuthErrorMessages } from './ErrorMessages.js';
import {
    CONSUMED_PKCE_VERIFIER_SENTINEL,
    IsAllowedMCPOAuthRedirectUrl,
    MCP_OAUTH_COOKIE_BOUND_STATE_PREFIX,
    ResolveOAuthStorageUser,
    SafeOAuthHttpFetch,
    SealPKCECodeVerifier,
    UnsealPKCECodeVerifier,
    ValidateMCPOAuthEndpointUrl,
} from './SafeOAuthHttpFetch.js';
import type {
    OAuthTokenSet,
    OAuthAuthorizationState,
    OAuthAuthorizationStatus,
    InitiateAuthorizationResult,
    CompleteAuthorizationResult,
    OAuthConnectionStatus,
    MCPServerOAuthConfig,
    OAuthTokenResponse
} from './types.js';
import {
    OAuthAuthorizationRequiredError,
    OAuthReauthorizationRequiredError
} from './types.js';
import { GetOAuthAuditLogger } from './OAuthAuditLogger.js';

/** Entity name for OAuth authorization states */
const ENTITY_OAUTH_AUTHORIZATION_STATES = 'MJ: O Auth Authorization States';

/** Default authorization timeout in minutes */
const DEFAULT_AUTH_TIMEOUT_MINUTES = 5; // 5-minute OAuth authorization code flow lifetime

/** Maximum accepted length for an OAuth state parameter matching nvarchar(128) + margin. */
const MAX_STATE_PARAMETER_LENGTH = 256; // Bounded length guard before SQL escaping

/** Global object store key tracking in-flight / consumed MCP OAuth state IDs against TOCTOU races. */
const CONSUMING_STATES_STORE_KEY = '___MCP_OAUTH_CONSUMED_STATES';

function assertValidUuid(value: string, argName: string): string {
    if (typeof value !== 'string' || !IsValidUUID(value)) {
        throw new Error(`${argName} must be a valid UUID`);
    }
    return EscapeSQLString(value);
}

function getConsumedStatesMap(): Map<string, number> {
    const store = GetGlobalObjectStore();
    if (!store[CONSUMING_STATES_STORE_KEY]) {
        store[CONSUMING_STATES_STORE_KEY] = new Map<string, number>();
    }
    return store[CONSUMING_STATES_STORE_KEY] as Map<string, number>;
}

/**
 * Atomically reserves a state ID in memory before any async DB/network step so concurrent
 * callbacks with the same state parameter cannot race past the `Pending` check (TOCTOU).
 */
function tryClaimStateInMemory(stateId: string, expiresAtMs: number): boolean {
    const map = getConsumedStatesMap();
    const now = Date.now();
    for (const [key, exp] of map.entries()) {
        if (exp <= now) {
            map.delete(key);
        }
    }
    const normalized = stateId.trim().toLowerCase();
    if (map.has(normalized)) {
        return false;
    }
    // Keep reservation at least through flow expiry + 60s clock-skew buffer
    const retentionBufferMs = 60_000; // 60s clock-skew margin past state expiry
    map.set(normalized, Math.max(expiresAtMs, now) + retentionBufferMs);
    return true;
}

/**
 * Main orchestrator for OAuth 2.1 flows in MCP connections.
 *
 * Coordinates all OAuth operations including:
 * - Authorization server metadata discovery
 * - Dynamic client registration (DCR)
 * - Authorization code flow with PKCE
 * - Token storage and refresh
 *
 * @example
 * ```typescript
 * const oauth = new OAuthManager();
 *
 * // Try to get an access token (may throw OAuthAuthorizationRequiredError)
 * try {
 *     const accessToken = await oauth.getAccessToken(connectionId, serverConfig, contextUser);
 *     // Use access token for API calls
 * } catch (error) {
 *     if (error instanceof OAuthAuthorizationRequiredError) {
 *         // Redirect user to error.authorizationUrl
 *     }
 * }
 * ```
 */
export class OAuthManager {
    /** Discovery service for authorization server metadata */
    private readonly discovery: AuthServerDiscovery;

    /** Client registration service */
    private readonly registration: ClientRegistration;

    /** Token management service */
    private readonly tokenManager: TokenManager;

    /** PKCE generator */
    private readonly pkceGenerator: PKCEGenerator;

    constructor() {
        this.discovery = new AuthServerDiscovery();
        this.registration = new ClientRegistration();
        this.tokenManager = new TokenManager();
        this.pkceGenerator = new PKCEGenerator();
    }

    /**
     * Gets a valid access token for an OAuth-protected connection.
     *
     * If valid tokens exist, returns the access token.
     * If tokens are expired but refresh token is valid, refreshes and returns.
     * If no valid tokens, throws OAuthAuthorizationRequiredError with authorization URL.
     *
     * @param connectionId - MCP Server Connection ID
     * @param serverId - MCP Server ID
     * @param oauthConfig - OAuth configuration from MCP Server
     * @param publicUrl - MJAPI public URL for callbacks
     * @param contextUser - User context
     * @returns Valid access token
     * @throws OAuthAuthorizationRequiredError if user authorization is needed
     * @throws OAuthReauthorizationRequiredError if refresh failed and re-auth is needed
     */
    public async GetAccessToken(
        connectionId: string,
        serverId: string,
        oauthConfig: MCPServerOAuthConfig,
        publicUrl: string,
        contextUser: UserInfo
    ): Promise<string> {
        if (!oauthConfig.OAuthIssuerURL) {
            throw new Error('OAuth issuer URL not configured');
        }

        // Check for existing valid tokens
        const existingTokens = await this.tokenManager.loadTokens(connectionId, contextUser);

        if (existingTokens) {
            // Check if access token is still valid
            if (this.tokenManager.isTokenSetValid(existingTokens)) {
                return existingTokens.accessToken;
            }

            // Try to refresh if we have a refresh token
            if (existingTokens.refreshToken) {
                try {
                    const metadata = await this.discovery.getMetadata(
                        oauthConfig.OAuthIssuerURL,
                        contextUser,
                        { cacheTTLMinutes: oauthConfig.OAuthMetadataCacheTTLMinutes }
                    );

                    const clientReg = await this.registration.getOrRegisterClient(
                        connectionId,
                        serverId,
                        metadata,
                        {
                            redirectUri: this.buildRedirectUri(publicUrl),
                            scopes: oauthConfig.OAuthScopes,
                            preConfiguredClientId: oauthConfig.OAuthClientID,
                            preConfiguredClientSecret: oauthConfig.OAuthClientSecretEncrypted
                        },
                        contextUser
                    );

                    const refreshResult = await this.tokenManager.refreshTokens(
                        connectionId,
                        existingTokens,
                        clientReg,
                        metadata.token_endpoint,
                        contextUser
                    );

                    if (refreshResult.success && refreshResult.tokens) {
                        return refreshResult.tokens.accessToken;
                    }

                    if (refreshResult.requiresReauthorization) {
                        // Initiate a new auth flow for re-authorization
                        const reAuthResult = await this.InitiateAuthorizationFlow(
                            connectionId,
                            serverId,
                            oauthConfig,
                            publicUrl,
                            contextUser
                        );

                        throw new OAuthReauthorizationRequiredError(
                            refreshResult.errorMessage ?? 'Token refresh failed, re-authorization required',
                            refreshResult.errorMessage ?? 'Token refresh failed',
                            refreshResult.errorMessage,
                            reAuthResult.authorizationUrl,
                            reAuthResult.stateParameter
                        );
                    }
                } catch (error) {
                    if (error instanceof OAuthReauthorizationRequiredError) {
                        throw error;
                    }
                    LogError(`[OAuth] Token refresh failed: ${error}`);
                }
            }
        }

        // Need user authorization - initiate the flow
        const result = await this.InitiateAuthorizationFlow(
            connectionId,
            serverId,
            oauthConfig,
            publicUrl,
            contextUser
        );

        if (!result.success || !result.authorizationUrl || !result.stateParameter || !result.expiresAt) {
            throw new Error(`Failed to initiate OAuth flow: ${result.errorMessage}`);
        }

        throw new OAuthAuthorizationRequiredError(
            'OAuth authorization required. Please complete the authorization flow.',
            result.authorizationUrl,
            result.stateParameter,
            result.expiresAt
        );
    }

    /** @deprecated Use {@link GetAccessToken}. */
    public async getAccessToken(
        connectionId: string,
        serverId: string,
        oauthConfig: MCPServerOAuthConfig,
        publicUrl: string,
        contextUser: UserInfo
    ): Promise<string> {
        return this.GetAccessToken(connectionId, serverId, oauthConfig, publicUrl, contextUser);
    }

    /**
     * Initiates an OAuth authorization flow.
     *
     * Creates authorization URL with PKCE and stores state in database.
     * The user should be redirected to the returned URL to complete consent.
     *
     * @param connectionId - MCP Server Connection ID
     * @param serverId - MCP Server ID
     * @param oauthConfig - OAuth configuration
     * @param publicUrl - MJAPI public URL for callbacks
     * @param contextUser - User context
     * @param options - Additional options
     * @param options.frontendReturnUrl - URL to redirect to after OAuth completion
     * @param options.frontendCallbackUrl - URL to use as redirect_uri (frontend handles the callback)
     * @returns Authorization initiation result with URL
     */
    public async InitiateAuthorizationFlow(
        connectionId: string,
        serverId: string,
        oauthConfig: MCPServerOAuthConfig,
        publicUrl: string,
        contextUser: UserInfo,
        options?: {
            frontendReturnUrl?: string;
            frontendCallbackUrl?: string;
            allowedOrigins?: readonly string[];
            allowAnyLoopbackOrigin?: boolean;
            cookieBound?: boolean;
        }
    ): Promise<InitiateAuthorizationResult> {
        try {
            assertValidUuid(connectionId, 'connectionId');
            assertValidUuid(serverId, 'serverId');

            if (!oauthConfig.OAuthIssuerURL) {
                return {
                    success: false,
                    errorMessage: 'OAuth issuer URL not configured'
                };
            }

            if (options?.frontendCallbackUrl !== undefined) {
                if (
                    !IsAllowedMCPOAuthRedirectUrl(options.frontendCallbackUrl, options.allowedOrigins, {
                        AllowAnyLoopbackOrigin: options.allowAnyLoopbackOrigin,
                    })
                ) {
                    return {
                        success: false,
                        errorMessage: 'FrontendCallbackUrl is not an allowed redirect target'
                    };
                }
            }

            if (options?.frontendReturnUrl !== undefined) {
                if (
                    !IsAllowedMCPOAuthRedirectUrl(options.frontendReturnUrl, options.allowedOrigins, {
                        AllowAnyLoopbackOrigin: options.allowAnyLoopbackOrigin,
                    })
                ) {
                    return {
                        success: false,
                        errorMessage: 'frontendReturnUrl is not an allowed redirect target'
                    };
                }
            }

            // Discover authorization server metadata
            const metadata = await this.discovery.getMetadata(
                oauthConfig.OAuthIssuerURL,
                contextUser,
                { cacheTTLMinutes: oauthConfig.OAuthMetadataCacheTTLMinutes }
            );

            const authEndpointError = ValidateMCPOAuthEndpointUrl(
                metadata.authorization_endpoint,
                'authorization_endpoint'
            );
            if (authEndpointError) {
                return {
                    success: false,
                    errorMessage: `Unsafe authorization endpoint: ${authEndpointError}`
                };
            }

            // Get or register client
            // Use frontend callback URL if provided, otherwise use server callback URL
            const redirectUri = options?.frontendCallbackUrl || this.buildRedirectUri(publicUrl);
            if (!IsAllowedMCPOAuthRedirectUrl(redirectUri)) {
                return {
                    success: false,
                    errorMessage: 'redirect_uri must be a valid HTTP(S) URL'
                };
            }
            const clientReg = await this.registration.getOrRegisterClient(
                connectionId,
                serverId,
                metadata,
                {
                    redirectUri,
                    scopes: oauthConfig.OAuthScopes,
                    preConfiguredClientId: oauthConfig.OAuthClientID,
                    preConfiguredClientSecret: oauthConfig.OAuthClientSecretEncrypted
                },
                contextUser
            );

            // Generate PKCE challenge
            const pkce = this.pkceGenerator.generate();

            // Generate state parameter (stamped with cb1. marker when initiated via cookie-bound REST /oauth/initiate)
            const rawState = this.pkceGenerator.generateState();
            const stateParameter = options?.cookieBound === true
                ? `${MCP_OAUTH_COOKIE_BOUND_STATE_PREFIX}${rawState}`
                : rawState;

            // Build authorization URL
            const authUrl = new URL(metadata.authorization_endpoint);
            authUrl.searchParams.set('response_type', 'code');
            authUrl.searchParams.set('client_id', clientReg.clientId);
            authUrl.searchParams.set('redirect_uri', redirectUri);
            authUrl.searchParams.set('state', stateParameter);
            authUrl.searchParams.set('code_challenge', pkce.codeChallenge);
            authUrl.searchParams.set('code_challenge_method', pkce.codeChallengeMethod);

            if (oauthConfig.OAuthScopes) {
                authUrl.searchParams.set('scope', oauthConfig.OAuthScopes);
            }

            const authorizationUrl = authUrl.toString();

            // Calculate expiration
            const now = new Date();
            const expiresAt = new Date(now.getTime() + DEFAULT_AUTH_TIMEOUT_MINUTES * 60 * 1000);

            // Create authorization state record
            const state: OAuthAuthorizationState = {
                connectionId,
                userId: contextUser.ID,
                stateParameter,
                pkce,
                redirectUri,
                requestedScopes: oauthConfig.OAuthScopes,
                status: 'Pending',
                authorizationUrl,
                initiatedAt: now,
                expiresAt,
                frontendReturnUrl: options?.frontendReturnUrl
            };

            await this.saveAuthorizationState(state, contextUser);

            LogStatus(`[OAuth] Initiated authorization flow for connection ${connectionId}`);

            // Audit log: Authorization initiated (T047)
            const auditLogger = GetOAuthAuditLogger();
            await auditLogger.logAuthorizationInitiated({
                connectionId,
                serverId,
                issuerUrl: oauthConfig.OAuthIssuerURL!,
                requestedScopes: oauthConfig.OAuthScopes,
                usedDynamicRegistration: !oauthConfig.OAuthClientID,
                stateParameter
            }, contextUser);

            return {
                success: true,
                authorizationUrl,
                stateParameter,
                expiresAt,
                usedDynamicRegistration: !oauthConfig.OAuthClientID
            };

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            LogError(`[OAuth] Failed to initiate authorization: ${errorMessage}`);
            return {
                success: false,
                errorMessage: OAuthErrorMessages.getUserMessage(errorMessage)
            };
        }
    }

    /** @deprecated Use {@link InitiateAuthorizationFlow}. */
    public async initiateAuthorizationFlow(
        connectionId: string,
        serverId: string,
        oauthConfig: MCPServerOAuthConfig,
        publicUrl: string,
        contextUser: UserInfo,
        options?: {
            frontendReturnUrl?: string;
            frontendCallbackUrl?: string;
            allowedOrigins?: readonly string[];
            allowAnyLoopbackOrigin?: boolean;
            cookieBound?: boolean;
        }
    ): Promise<InitiateAuthorizationResult> {
        return this.InitiateAuthorizationFlow(connectionId, serverId, oauthConfig, publicUrl, contextUser, options);
    }

    /**
     * Completes an OAuth authorization flow by exchanging the code for tokens.
     *
     * Called by the OAuth callback handler after user consent.
     *
     * @param stateParameter - The state parameter from the callback
     * @param code - The authorization code
     * @param contextUser - User context
     * @returns Completion result
     */
    public async CompleteAuthorizationFlow(
        stateParameter: string,
        code: string,
        contextUser: UserInfo
    ): Promise<CompleteAuthorizationResult> {
        let claimedStateId: string | null = null;
        let claimedConnectionId: string | null = null;
        try {
            if (!stateParameter || typeof stateParameter !== 'string' || stateParameter.length > MAX_STATE_PARAMETER_LENGTH) {
                return {
                    success: false,
                    errorMessage: 'Authorization state not found or expired',
                    errorCode: 'state_mismatch',
                    isRetryable: true
                };
            }
            if (!contextUser?.ID) {
                return {
                    success: false,
                    errorMessage: 'Authentication required to complete authorization flow',
                    errorCode: 'unauthorized',
                    isRetryable: false
                };
            }

            // Load authorization state
            const state = await this.loadAuthorizationState(stateParameter, contextUser);
            if (!state || !state.id) {
                return {
                    success: false,
                    errorMessage: 'Authorization state not found or expired',
                    errorCode: 'state_mismatch',
                    isRetryable: true
                };
            }

            // Enforce owner binding so one user cannot complete another user's pending state
            if (!UUIDsEqual(state.userId, contextUser.ID)) {
                return {
                    success: false,
                    errorMessage: 'Authorization state does not belong to the current user',
                    errorCode: 'state_mismatch',
                    isRetryable: false
                };
            }

            // Single-use enforcement: reject any state that is no longer Pending
            if (state.status !== 'Pending') {
                return {
                    success: false,
                    errorMessage: 'Authorization state has already been consumed or is no longer valid. Please try again.',
                    errorCode: 'state_already_used',
                    isRetryable: true
                };
            }

            // Check state hasn't expired
            if (new Date() >= state.expiresAt) {
                await this.updateAuthorizationState(state.id, 'Expired', contextUser, undefined, undefined, undefined, true);
                return {
                    success: false,
                    errorMessage: 'Authorization flow has expired. Please try again.',
                    errorCode: 'authorization_timeout',
                    isRetryable: true
                };
            }

            // Atomic in-process reservation prevents concurrent callbacks with the same state from racing (TOCTOU)
            if (!tryClaimStateInMemory(state.id, state.expiresAt.getTime())) {
                return {
                    success: false,
                    errorMessage: 'Authorization state is already being processed or has been consumed.',
                    errorCode: 'state_already_used',
                    isRetryable: true
                };
            }

            // Unseal and verify PKCE CodeVerifier against stored CodeChallenge BEFORE mutating the DB row
            const verifiedCodeVerifier = UnsealPKCECodeVerifier(
                state.pkce.codeVerifier,
                state.pkce.codeChallenge,
                {
                    UserId: state.userId,
                    ConnectionId: state.connectionId,
                    StateParameter: state.stateParameter,
                }
            );
            if (!verifiedCodeVerifier) {
                await this.updateAuthorizationState(state.id, 'Failed', contextUser, 'pkce_verification_failed', 'PKCE verification failed', undefined, true);
                return {
                    success: false,
                    errorMessage: OAuthErrorMessages.getUserMessage('pkce_verification_failed'),
                    errorCode: 'pkce_verification_failed',
                    isRetryable: true
                };
            }

            // Atomically consume Pending state in DB BEFORE exchanging the code so cross-replica replays fail closed.
            // Uses 'Failed' + ErrorCode='in_progress' to satisfy the DB CHECK constraint (Completed|Expired|Failed|Pending)
            // and overwrites CodeVerifier with the consumed sentinel immediately.
            const claimedInDb = await this.claimPendingAuthorizationState(state.id, contextUser);
            if (!claimedInDb) {
                return {
                    success: false,
                    errorMessage: 'Authorization state has already been consumed or expired. Please try again.',
                    errorCode: 'state_already_used',
                    isRetryable: true
                };
            }
            claimedStateId = state.id;
            claimedConnectionId = state.connectionId;

            // Load server config to get OAuth settings
            const serverConfig = await this.loadServerConfig(state.connectionId, contextUser);
            if (!serverConfig || !serverConfig.OAuthIssuerURL) {
                await this.updateAuthorizationState(state.id, 'Failed', contextUser, 'invalid_client', 'OAuth configuration not found', undefined, true);
                return {
                    success: false,
                    errorMessage: 'OAuth configuration not found',
                    errorCode: 'invalid_client',
                    isRetryable: false
                };
            }

            // Get metadata and client registration
            const metadata = await this.discovery.getMetadata(serverConfig.OAuthIssuerURL, contextUser);

            const clientReg = await this.registration.getOrRegisterClient(
                state.connectionId,
                serverConfig.MCPServerID,
                metadata,
                {
                    redirectUri: state.redirectUri,
                    scopes: state.requestedScopes,
                    preConfiguredClientId: serverConfig.OAuthClientID,
                    preConfiguredClientSecret: serverConfig.OAuthClientSecretEncrypted
                },
                contextUser
            );

            // Exchange code for tokens using the verified PKCE verifier
            const tokenResponse = await this.exchangeCodeForTokens(
                code,
                verifiedCodeVerifier,
                state.redirectUri,
                clientReg.clientId,
                clientReg.clientSecret,
                metadata.token_endpoint
            );

            // Build token set
            const tokens: OAuthTokenSet = {
                accessToken: tokenResponse.access_token,
                tokenType: tokenResponse.token_type ?? 'Bearer',
                expiresAt: this.calculateExpiresAt(tokenResponse.expires_in),
                refreshToken: tokenResponse.refresh_token,
                scope: tokenResponse.scope ?? state.requestedScopes,
                issuer: serverConfig.OAuthIssuerURL,
                lastRefreshAt: Math.floor(Date.now() / 1000),
                refreshCount: 0
            };

            // Store tokens (owner-bound to contextUser)
            await this.tokenManager.storeTokens(state.connectionId, tokens, contextUser);

            // Finalize authorization state as Completed (clearing transient in_progress error fields)
            await this.updateAuthorizationState(state.id, 'Completed', contextUser, '', '', undefined, true);

            LogStatus(`[OAuth] Completed authorization flow for connection ${state.connectionId}`);

            // Audit log: Authorization completed (T048)
            const auditLogger = GetOAuthAuditLogger();
            await auditLogger.logAuthorizationCompleted({
                connectionId: state.connectionId,
                issuerUrl: serverConfig.OAuthIssuerURL!,
                grantedScopes: tokens.scope,
                tokenExpiresAt: new Date(tokens.expiresAt * 1000),
                hasRefreshToken: !!tokens.refreshToken
            }, contextUser);

            return {
                success: true,
                isRetryable: false,
                tokens
            };

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            const mapped = OAuthErrorMessages.mapError(errorMessage);
            const safeErrorCode = this.extractSafeErrorCode(errorMessage);

            LogError(`[OAuth] Failed to complete authorization: ${safeErrorCode}`);

            if (claimedStateId) {
                await this.updateAuthorizationState(
                    claimedStateId,
                    'Failed',
                    contextUser,
                    safeErrorCode,
                    mapped.userMessage,
                    undefined,
                    true
                );
            }

            // Audit log: Authorization failed (part of T048) — never log raw stateParameter as connectionId
            try {
                const auditLogger = GetOAuthAuditLogger();
                await auditLogger.logAuthorizationFailed({
                    connectionId: claimedConnectionId ?? 'unknown',
                    errorCode: safeErrorCode,
                    errorDescription: mapped.userMessage,
                    isRetryable: mapped.isRetryable
                }, contextUser);
            } catch {
                // Ignore audit logging errors
            }

            return {
                success: false,
                errorMessage: mapped.userMessage,
                errorCode: safeErrorCode,
                isRetryable: mapped.isRetryable
            };
        }
    }

    /** @deprecated Use {@link CompleteAuthorizationFlow}. */
    public async completeAuthorizationFlow(
        stateParameter: string,
        code: string,
        contextUser: UserInfo
    ): Promise<CompleteAuthorizationResult> {
        return this.CompleteAuthorizationFlow(stateParameter, code, contextUser);
    }

    /**
     * Handles an OAuth callback error.
     *
     * @param stateParameter - The state parameter
     * @param errorCode - OAuth error code
     * @param errorDescription - Error description
     * @param contextUser - User context
     */
    public async HandleAuthorizationError(
        stateParameter: string,
        errorCode: string,
        errorDescription: string | undefined,
        contextUser: UserInfo
    ): Promise<void> {
        try {
            const state = await this.loadAuthorizationState(stateParameter, contextUser);
            if (state?.id && state.status === 'Pending' && UUIDsEqual(state.userId, contextUser.ID)) {
                await this.updateAuthorizationState(
                    state.id,
                    'Failed',
                    contextUser,
                    this.extractSafeErrorCode(errorCode),
                    OAuthErrorMessages.getUserMessage(errorCode),
                    undefined,
                    true
                );
            }
        } catch (error) {
            LogError(`[OAuth] Failed to handle authorization error: ${error}`);
        }
    }

    /** @deprecated Use {@link HandleAuthorizationError}. */
    public async handleAuthorizationError(
        stateParameter: string,
        errorCode: string,
        errorDescription: string | undefined,
        contextUser: UserInfo
    ): Promise<void> {
        return this.HandleAuthorizationError(stateParameter, errorCode, errorDescription, contextUser);
    }

    /**
     * Gets the OAuth connection status.
     *
     * @param connectionId - MCP Server Connection ID
     * @param oauthConfig - OAuth configuration
     * @param contextUser - User context
     * @returns Connection status
     */
    public async GetConnectionStatus(
        connectionId: string,
        oauthConfig: MCPServerOAuthConfig,
        contextUser: UserInfo
    ): Promise<OAuthConnectionStatus> {
        const status: OAuthConnectionStatus = {
            connectionId,
            isOAuthEnabled: !!oauthConfig.OAuthIssuerURL,
            hasValidTokens: false,
            requiresReauthorization: false,
            issuerUrl: oauthConfig.OAuthIssuerURL
        };

        if (!oauthConfig.OAuthIssuerURL) {
            return status;
        }

        const tokens = await this.tokenManager.loadTokens(connectionId, contextUser);
        if (tokens) {
            status.hasValidTokens = this.tokenManager.isTokenSetValid(tokens);
            status.isAccessTokenExpired = !status.hasValidTokens;
            status.tokenExpiresAt = new Date(tokens.expiresAt * 1000);
            status.hasRefreshToken = !!tokens.refreshToken;
            status.grantedScopes = tokens.scope;

            if (!status.hasValidTokens && !tokens.refreshToken) {
                status.requiresReauthorization = true;
                status.reauthorizationReason = 'Access token expired and no refresh token available';
            }
        } else {
            status.requiresReauthorization = true;
            status.reauthorizationReason = 'No stored credentials';
        }

        return status;
    }

    /** @deprecated Use {@link GetConnectionStatus}. */
    public async getConnectionStatus(
        connectionId: string,
        oauthConfig: MCPServerOAuthConfig,
        contextUser: UserInfo
    ): Promise<OAuthConnectionStatus> {
        return this.GetConnectionStatus(connectionId, oauthConfig, contextUser);
    }

    /**
     * Validates OAuth configuration for an MCP server.
     *
     * @param oauthConfig - OAuth configuration to validate
     * @param contextUser - User context
     * @returns Validation result
     */
    public async ValidateOAuthConfiguration(
        oauthConfig: MCPServerOAuthConfig,
        contextUser: UserInfo
    ): Promise<{ valid: boolean; error?: string }> {
        if (!oauthConfig.OAuthIssuerURL) {
            return { valid: false, error: 'OAuth issuer URL is required' };
        }

        try {
            // Try to discover metadata
            const metadata = await this.discovery.getMetadata(oauthConfig.OAuthIssuerURL, contextUser);

            // Check if DCR is available or pre-configured credentials are provided
            if (!metadata.registration_endpoint && !oauthConfig.OAuthClientID) {
                return {
                    valid: false,
                    error: 'Authorization server does not support DCR and no pre-configured client credentials are provided'
                };
            }

            // Check PKCE support if required
            if (oauthConfig.OAuthRequirePKCE !== false) {
                const supportsPKCE = await this.discovery.supportsPKCE(oauthConfig.OAuthIssuerURL, contextUser);
                if (!supportsPKCE) {
                    return {
                        valid: false,
                        error: 'Authorization server does not support PKCE with S256 method'
                    };
                }
            }

            return { valid: true };

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            return {
                valid: false,
                error: `Failed to validate OAuth configuration: ${errorMessage}`
            };
        }
    }

    /** @deprecated Use {@link ValidateOAuthConfiguration}. */
    public async validateOAuthConfiguration(
        oauthConfig: MCPServerOAuthConfig,
        contextUser: UserInfo
    ): Promise<{ valid: boolean; error?: string }> {
        return this.ValidateOAuthConfiguration(oauthConfig, contextUser);
    }

    /**
     * Marks a connection as requiring re-authorization.
     *
     * Clears stored tokens and returns a message for the user.
     *
     * @param connectionId - MCP Server Connection ID
     * @param reason - Reason for re-authorization
     * @param contextUser - User context
     */
    public async MarkRequiresReauthorization(
        connectionId: string,
        reason: string,
        contextUser: UserInfo
    ): Promise<void> {
        try {
            await this.tokenManager.revokeCredentials(connectionId, contextUser);
            LogStatus(`[OAuth] Marked connection ${connectionId} as requiring re-authorization: ${reason}`);
        } catch (error) {
            LogError(`[OAuth] Failed to mark requires reauthorization: ${error}`);
        }
    }

    /** @deprecated Use {@link MarkRequiresReauthorization}. */
    public async markRequiresReauthorization(
        connectionId: string,
        reason: string,
        contextUser: UserInfo
    ): Promise<void> {
        return this.MarkRequiresReauthorization(connectionId, reason, contextUser);
    }

    /**
     * Clears expired authorization states for cleanup.
     *
     * @param contextUser - User context
     * @returns Number of states cleared
     */
    public async ClearExpiredAuthorizationStates(contextUser: UserInfo, provider?: IMetadataProvider): Promise<number> {
        if (
            !contextUser ||
            !IsOwnerOrSystemUser(contextUser) ||
            Boolean(contextUser.ImpersonationContext) ||
            ImpersonationEntityPolicy.Instance.IsImpersonated(contextUser)
        ) {
            throw new Error('Permission denied: Owner or System user context is required to clear expired OAuth authorization states.');
        }

        try {
            const md = provider ?? (new Metadata() as unknown as IMetadataProvider);
            const storageUser = await ResolveOAuthStorageUser(provider, contextUser);
            const rv = RunView.FromMetadataProvider(md);
            const now = new Date().toISOString();

            const expired = await rv.RunView<{ ID: string }>({
                EntityName: ENTITY_OAUTH_AUTHORIZATION_STATES,
                ExtraFilter: `Status='Pending' AND ExpiresAt < '${now}'`,
                Fields: ['ID'],
                ResultType: 'simple'
            }, storageUser);

            if (!expired.Success || !expired.Results) {
                return 0;
            }

            let cleared = 0;

            for (const record of expired.Results) {
                try {
                    const entity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_AUTHORIZATION_STATES, storageUser);
                    const compositeKey = CompositeKey.FromID(record.ID); // first-pk-ok: ENTITY_OAUTH_AUTHORIZATION_STATES is the ID-keyed MJ core entity MJ: O Auth Authorization States
                    const loaded = await entity.InnerLoad(compositeKey);
                    if (loaded) {
                        entity.Set('Status', 'Expired');
                        if (await entity.Save()) {
                            cleared++;
                        }
                    }
                } catch (e) {
                    LogError(`[OAuth] Failed to expire authorization state ${record.ID}: ${e}`);
                }
            }

            if (cleared > 0) {
                LogStatus(`[OAuth] Cleared ${cleared} expired authorization states`);
            }

            return cleared;

        } catch (error) {
            LogError(`[OAuth] Failed to clear expired states: ${error}`);
            return 0;
        }
    }

    /** @deprecated Use {@link ClearExpiredAuthorizationStates}. */
    public async clearExpiredAuthorizationStates(contextUser: UserInfo, provider?: IMetadataProvider): Promise<number> {
        return this.ClearExpiredAuthorizationStates(contextUser, provider);
    }

    // ========================================
    // Private Helper Methods
    // ========================================

    /**
     * Builds the OAuth callback redirect URI.
     * OAuth routes are registered at /oauth (not under /api/v1)
     */
    private buildRedirectUri(publicUrl: string): string {
        const base = publicUrl.replace(/\/$/, '');
        return `${base}/oauth/callback`;
    }

    /**
     * Exchanges an authorization code for tokens.
     */
    private async exchangeCodeForTokens(
        code: string,
        codeVerifier: string,
        redirectUri: string,
        clientId: string,
        clientSecret: string | undefined,
        tokenEndpoint: string
    ): Promise<OAuthTokenResponse> {
        const body = new URLSearchParams();
        body.set('grant_type', 'authorization_code');
        body.set('code', code);
        body.set('redirect_uri', redirectUri);
        body.set('client_id', clientId);
        body.set('code_verifier', codeVerifier);

        const headers: Record<string, string> = {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Accept': 'application/json'
        };

        if (clientSecret) {
            const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
            headers['Authorization'] = `Basic ${credentials}`;
        }

        const response = await SafeOAuthHttpFetch(tokenEndpoint, {
            method: 'POST',
            headers,
            body: body.toString()
        });

        if (!response.ok) {
            // SECURITY: never echo raw upstream error bodies (which may reflect client_secret,
            // code_verifier, or internal upstream stack traces). Surface only RFC 6749 §5.2 error code.
            const failureDetail = DescribeTokenEndpointFailure(await response.text());
            throw new Error(`HTTP ${response.status}${failureDetail}`);
        }

        return await response.json() as OAuthTokenResponse;
    }

    /** Extracts a safe, bounded error code without leaking raw upstream response text. */
    private extractSafeErrorCode(rawError: string): string {
        const lower = rawError.toLowerCase();
        const knownCodes = [
            'invalid_grant',
            'invalid_client',
            'invalid_request',
            'unauthorized_client',
            'unsupported_grant_type',
            'invalid_scope',
            'access_denied',
            'server_error',
            'temporarily_unavailable',
            'pkce_verification_failed',
            'state_mismatch',
            'state_already_used',
            'authorization_timeout',
        ];
        for (const code of knownCodes) {
            if (lower.includes(code)) {
                return code;
            }
        }
        const httpMatch = rawError.match(/HTTP\s+(\d{3})/);
        if (httpMatch) {
            return `http_${httpMatch[1]}`;
        }
        if (lower.includes('blocked unsafe oauth') || lower.includes('private or loopback') || lower.includes('redirects are blocked')) {
            return 'unsafe_endpoint';
        }
        return 'authorization_failed';
    }

    /**
     * Atomically verifies the persisted authorization state is still `Pending` and transitions it out
     * of `Pending` (wiping `CodeVerifier`) before the upstream token exchange runs.
     */
    private async claimPendingAuthorizationState(
        stateId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<boolean> {
        try {
            const md = provider ?? (new Metadata() as unknown as IMetadataProvider);
            const storageUser = await ResolveOAuthStorageUser(provider, contextUser);
            const entity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_AUTHORIZATION_STATES, storageUser);
            const compositeKey = CompositeKey.FromID(stateId); // first-pk-ok: ENTITY_OAUTH_AUTHORIZATION_STATES is the ID-keyed MJ core entity MJ: O Auth Authorization States
            const loaded = await entity.InnerLoad(compositeKey);
            if (!loaded) {
                return false;
            }
            const currentStatus = entity.Get('Status');
            const currentOwner = entity.Get('UserID');
            // Explicit ownership check against acting user before mutating under System storage user (P0-2)
            if (currentStatus !== 'Pending' || !UUIDsEqual(String(currentOwner ?? ''), contextUser.ID)) {
                return false;
            }
            entity.Set('Status', 'Failed');
            entity.Set('ErrorCode', 'in_progress');
            entity.Set('ErrorDescription', 'Authorization exchange in progress');
            entity.Set('CodeVerifier', CONSUMED_PKCE_VERIFIER_SENTINEL);
            return await entity.Save();
        } catch (error) {
            LogError(`[OAuth] Failed to claim pending authorization state: ${error}`);
            return false;
        }
    }

    /**
     * Calculates expiration timestamp from expires_in.
     */
    private calculateExpiresAt(expiresIn?: number): number {
        const now = Math.floor(Date.now() / 1000);
        return now + (expiresIn ?? 3600);
    }

    /**
     * Saves authorization state to database under System storage user while binding UserID to acting user (P0-2).
     */
    private async saveAuthorizationState(
        state: OAuthAuthorizationState,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        try {
            const md = provider ?? (new Metadata() as unknown as IMetadataProvider);
            const storageUser = await ResolveOAuthStorageUser(provider, contextUser);
            const entity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_AUTHORIZATION_STATES, storageUser);

            const sealedCodeVerifier = SealPKCECodeVerifier(state.pkce.codeVerifier, {
                UserId: state.userId,
                ConnectionId: state.connectionId,
                StateParameter: state.stateParameter,
            });

            entity.NewRecord();
            entity.Set('MCPServerConnectionID', state.connectionId);
            entity.Set('UserID', state.userId);
            entity.Set('StateParameter', state.stateParameter);
            entity.Set('CodeVerifier', sealedCodeVerifier);
            entity.Set('CodeChallenge', state.pkce.codeChallenge);
            entity.Set('RedirectURI', state.redirectUri);
            entity.Set('RequestedScopes', state.requestedScopes ?? null);
            entity.Set('Status', state.status);
            entity.Set('AuthorizationURL', state.authorizationUrl);
            entity.Set('InitiatedAt', state.initiatedAt);
            entity.Set('ExpiresAt', state.expiresAt);
            entity.Set('FrontendReturnURL', state.frontendReturnUrl ?? null);

            const saved = await entity.Save();
            if (!saved) {
                throw new Error(`Failed to persist OAuth authorization state: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            state.id = entity.Get('ID');
        } catch (error) {
            LogError(`[OAuth] Failed to save authorization state: ${error}`);
            throw error;
        }
    }

    /**
     * Loads authorization state from database under System storage user (P0-2).
     * Callers MUST verify `UUIDsEqual(state.userId, contextUser.ID)` immediately after loading.
     */
    private async loadAuthorizationState(
        stateParameter: string,
        contextUser: UserInfo
    ): Promise<OAuthAuthorizationState | null> {
        try {
            const storageUser = await ResolveOAuthStorageUser(undefined, contextUser);
            const rv = new RunView();
            const result = await rv.RunView<{
                ID: string;
                MCPServerConnectionID: string;
                UserID: string;
                StateParameter: string;
                CodeVerifier: string;
                CodeChallenge: string;
                RedirectURI: string;
                RequestedScopes: string | null;
                Status: OAuthAuthorizationStatus;
                AuthorizationURL: string;
                ErrorCode: string | null;
                ErrorDescription: string | null;
                InitiatedAt: Date;
                ExpiresAt: Date;
                CompletedAt: Date | null;
                FrontendReturnURL: string | null;
            }>({
                EntityName: ENTITY_OAUTH_AUTHORIZATION_STATES,
                ExtraFilter: `StateParameter='${EscapeSQLString(stateParameter)}'`,
                ResultType: 'simple'
            }, storageUser);

            if (!result.Success || !result.Results || result.Results.length === 0) {
                return null;
            }

            const record = result.Results[0];
            return {
                id: record.ID,
                connectionId: record.MCPServerConnectionID,
                userId: record.UserID,
                stateParameter: record.StateParameter,
                pkce: {
                    codeVerifier: record.CodeVerifier,
                    codeChallenge: record.CodeChallenge,
                    codeChallengeMethod: 'S256'
                },
                redirectUri: record.RedirectURI,
                requestedScopes: record.RequestedScopes ?? undefined,
                status: record.Status,
                authorizationUrl: record.AuthorizationURL,
                errorCode: record.ErrorCode ?? undefined,
                errorDescription: record.ErrorDescription ?? undefined,
                initiatedAt: new Date(record.InitiatedAt),
                expiresAt: new Date(record.ExpiresAt),
                completedAt: record.CompletedAt ? new Date(record.CompletedAt) : undefined,
                frontendReturnUrl: record.FrontendReturnURL ?? undefined
            };
        } catch (error) {
            LogError(`[OAuth] Failed to load authorization state: ${error}`);
            return null;
        }
    }

    /**
     * Updates authorization state in database under System storage user (after ownership check).
     */
    private async updateAuthorizationState(
        stateId: string,
        status: OAuthAuthorizationStatus,
        contextUser: UserInfo,
        errorCode?: string,
        errorDescription?: string,
        provider?: IMetadataProvider,
        wipeCodeVerifier = false
    ): Promise<void> {
        try {
            const md = provider ?? (new Metadata() as unknown as IMetadataProvider);
            const storageUser = await ResolveOAuthStorageUser(provider, contextUser);
            const entity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_AUTHORIZATION_STATES, storageUser);

            const compositeKey = CompositeKey.FromID(stateId); // first-pk-ok: ENTITY_OAUTH_AUTHORIZATION_STATES is the ID-keyed MJ core entity MJ: O Auth Authorization States
            const loaded = await entity.InnerLoad(compositeKey);
            if (loaded) {
                const currentOwner = entity.Get('UserID');
                const ownerId = typeof currentOwner === 'string' ? currentOwner.trim() : '';
                if (!ownerId || !contextUser?.ID || !UUIDsEqual(ownerId, contextUser.ID)) {
                    LogError(`[OAuth] Refused cross-user or unowned authorization state update for state ${stateId}`);
                    return;
                }
                entity.Set('Status', status);
                if (status === 'Completed' || status === 'Failed' || status === 'Expired') {
                    entity.Set('CompletedAt', new Date());
                }
                if (wipeCodeVerifier) {
                    entity.Set('CodeVerifier', CONSUMED_PKCE_VERIFIER_SENTINEL);
                }
                if (errorCode !== undefined) {
                    entity.Set('ErrorCode', errorCode || null);
                }
                if (errorDescription !== undefined) {
                    entity.Set('ErrorDescription', errorDescription || null);
                }
                await entity.Save();
            }
        } catch (error) {
            LogError(`[OAuth] Failed to update authorization state: ${error}`);
        }
    }

    /**
     * Loads MCP Server connection config with OAuth settings under System storage user
     * (called only after authorization state ownership has been verified against acting user).
     */
    private async loadServerConfig(
        connectionId: string,
        contextUser: UserInfo
    ): Promise<{
        MCPServerID: string;
        OAuthIssuerURL?: string;
        OAuthScopes?: string;
        OAuthClientID?: string;
        OAuthClientSecretEncrypted?: string;
    } | null> {
        try {
            const safeConnectionId = assertValidUuid(connectionId, 'connectionId');
            const storageUser = await ResolveOAuthStorageUser(undefined, contextUser);
            const rv = new RunView();

            // First get connection to get server ID
            const connResult = await rv.RunView<{ MCPServerID: string }>({
                EntityName: 'MJ: MCP Server Connections',
                ExtraFilter: `ID='${safeConnectionId}'`,
                Fields: ['MCPServerID'],
                ResultType: 'simple'
            }, storageUser);

            if (!connResult.Success || !connResult.Results || connResult.Results.length === 0) {
                return null;
            }

            const serverId = connResult.Results[0].MCPServerID;
            const safeServerId = assertValidUuid(serverId, 'serverId');

            // Then get server OAuth config
            const serverResult = await rv.RunView<{
                OAuthIssuerURL: string | null;
                OAuthScopes: string | null;
                OAuthClientID: string | null;
                OAuthClientSecretEncrypted: string | null;
            }>({
                EntityName: 'MJ: MCP Servers',
                ExtraFilter: `ID='${safeServerId}'`,
                Fields: ['OAuthIssuerURL', 'OAuthScopes', 'OAuthClientID', 'OAuthClientSecretEncrypted'],
                ResultType: 'simple'
            }, storageUser);

            if (!serverResult.Success || !serverResult.Results || serverResult.Results.length === 0) {
                return null;
            }

            const server = serverResult.Results[0];
            return {
                MCPServerID: serverId,
                OAuthIssuerURL: server.OAuthIssuerURL ?? undefined,
                OAuthScopes: server.OAuthScopes ?? undefined,
                OAuthClientID: server.OAuthClientID ?? undefined,
                OAuthClientSecretEncrypted: server.OAuthClientSecretEncrypted ?? undefined
            };
        } catch (error) {
            LogError(`[OAuth] Failed to load server config: ${error}`);
            return null;
        }
    }
}
