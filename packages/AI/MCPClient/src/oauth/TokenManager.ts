/**
 * @fileoverview OAuth Token Management
 *
 * Handles token storage, refresh, and validation for OAuth-protected MCP connections.
 * Stores tokens via CredentialEngine for consistent encryption and audit logging.
 *
 * @module @memberjunction/ai-mcp-client/oauth/TokenManager
 */

import { Metadata, RunView, UserInfo, LogError, LogStatus, BaseEntity, CompositeKey, IMetadataProvider } from '@memberjunction/core';
import { CredentialEngine } from '@memberjunction/credentials';
import { DescribeTokenEndpointFailure, UserScopedCacheKey } from '@memberjunction/global';
import type {
    OAuthTokenSet,
    OAuthTokenResponse,
    TokenRefreshResult,
    OAuthClientRegistration
} from './types.js';
import { OAuthErrorMessages } from './ErrorMessages.js';
import { GetOAuthAuditLogger } from './OAuthAuditLogger.js';

/** Entity name for OAuth tokens */
const ENTITY_OAUTH_TOKENS = 'MJ: O Auth Tokens';

/** Credential type name for MCP OAuth tokens */
const CREDENTIAL_TYPE_MCP_OAUTH = 'MCP OAuth Token';

/** Default token expiration threshold in seconds (5 minutes) */
const DEFAULT_EXPIRATION_THRESHOLD_SECONDS = 300;

/**
 * Manages OAuth token storage, validation, and refresh.
 *
 * Features:
 * - Secure token storage via CredentialEngine
 * - Proactive token refresh before expiration
 * - Concurrent refresh protection via mutex pattern
 * - Retry logic with exponential backoff
 *
 * @example
 * ```typescript
 * const tokenManager = new TokenManager();
 *
 * // Store new tokens
 * await tokenManager.storeTokens(connectionId, tokens, contextUser);
 *
 * // Check token validity
 * const isValid = await tokenManager.isTokenValid(connectionId, contextUser);
 *
 * // Get valid token (refreshes if needed)
 * const tokens = await tokenManager.getValidTokens(connectionId, clientReg, contextUser);
 * ```
 */
export class TokenManager {
    /** Expiration threshold in seconds (tokens expiring within this time are considered expired) */
    private readonly expirationThresholdSeconds: number;

    /** Locks for concurrent refresh protection */
    private readonly refreshLocks: Map<string, Promise<TokenRefreshResult>> = new Map();

    /** Monotonic per-connection state epoch incremented on token store and revocation */
    private readonly connectionEpochs: Map<string, number> = new Map();

    /** Monotonic per-connection revocation epoch incremented when credentials are revoked */
    private readonly revocationEpochs: Map<string, number> = new Map();

    /** Count of active revocation operations per connection */
    private readonly activeRevocations: Map<string, number> = new Map();

    /** Wake callbacks for pending retry backoff delays per connection */
    private readonly retryWakeups: Map<string, Set<() => void>> = new Map();

    /**
     * In-memory token cache, keyed by connection and user (see {@link cacheKey}), so a hit for one
     * user never skips another user's own lookup and credential-access audit.
     */
    private readonly tokenCache: Map<string, OAuthTokenSet> = new Map();

    constructor(expirationThresholdSeconds = DEFAULT_EXPIRATION_THRESHOLD_SECONDS) {
        this.expirationThresholdSeconds = expirationThresholdSeconds;
    }

    /**
     * Stores new OAuth tokens for a connection.
     *
     * Creates or updates a credential via CredentialEngine, then stores
     * metadata in the OAuthToken table.
     *
     * @param connectionId - MCP Server Connection ID
     * @param tokens - Token set to store
     * @param contextUser - User context
     */
    public async StoreTokens(
        connectionId: string,
        tokens: OAuthTokenSet,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        const startRevocationEpoch = this.getRevocationEpoch(connectionId);
        try {
            // Ensure CredentialEngine is loaded
            await CredentialEngine.Instance.Config(false, contextUser);

            const md = provider ?? (new Metadata() as unknown as IMetadataProvider);
            const rv = RunView.FromMetadataProvider(md);

            // Check if OAuthToken record already exists
            const existing = await rv.RunView<{ ID: string; CredentialID: string | null }>({
                EntityName: ENTITY_OAUTH_TOKENS,
                ExtraFilter: `MCPServerConnectionID='${connectionId}'`,
                Fields: ['ID', 'CredentialID'],
                ResultType: 'simple'
            }, contextUser);

            let credentialId: string;

            // Prepare credential values
            const credentialValues: Record<string, string> = {
                accessToken: tokens.accessToken
            };
            if (tokens.refreshToken) {
                credentialValues.refreshToken = tokens.refreshToken;
            }

            if (existing.Success && existing.Results && existing.Results.length > 0) {
                const existingRecord = existing.Results[0];

                if (existingRecord.CredentialID) {
                    // Update existing credential
                    await CredentialEngine.Instance.updateCredential(
                        existingRecord.CredentialID,
                        credentialValues,
                        contextUser
                    );
                    credentialId = existingRecord.CredentialID;
                } else {
                    // Create new credential (migrating from old schema)
                    const credential = await CredentialEngine.Instance.storeCredential(
                        CREDENTIAL_TYPE_MCP_OAUTH,
                        `MCP OAuth - ${connectionId.substring(0, 8)}`,
                        credentialValues,
                        {
                            description: `OAuth tokens for MCP server connection ${connectionId}`,
                            isDefault: false
                        },
                        contextUser
                    );
                    credentialId = credential.ID;
                }

                // Update OAuthToken metadata
                const entity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_TOKENS, contextUser);
                const compositeKey = CompositeKey.FromID(existingRecord.ID); // first-pk-ok: ENTITY_OAUTH_TOKENS is the ID-keyed MJ core entity MJ: O Auth Tokens
                await entity.InnerLoad(compositeKey);

                entity.Set('CredentialID', credentialId);
                entity.Set('TokenType', tokens.tokenType);
                entity.Set('ExpiresAt', new Date(tokens.expiresAt * 1000));
                entity.Set('Scope', tokens.scope ?? null);
                entity.Set('IssuerURL', tokens.issuer);
                entity.Set('LastRefreshAt', tokens.lastRefreshAt ? new Date(tokens.lastRefreshAt * 1000) : null);
                entity.Set('RefreshCount', tokens.refreshCount);

                await entity.Save();
            } else {
                // Create new credential
                const credential = await CredentialEngine.Instance.storeCredential(
                    CREDENTIAL_TYPE_MCP_OAUTH,
                    `MCP OAuth - ${connectionId.substring(0, 8)}`,
                    credentialValues,
                    {
                        description: `OAuth tokens for MCP server connection ${connectionId}`,
                        isDefault: false
                    },
                    contextUser
                );
                credentialId = credential.ID;

                // Create new OAuthToken record
                const entity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_TOKENS, contextUser);
                entity.NewRecord();
                entity.Set('MCPServerConnectionID', connectionId);
                entity.Set('CredentialID', credentialId);
                entity.Set('TokenType', tokens.tokenType);
                entity.Set('ExpiresAt', new Date(tokens.expiresAt * 1000));
                entity.Set('Scope', tokens.scope ?? null);
                entity.Set('IssuerURL', tokens.issuer);
                entity.Set('LastRefreshAt', tokens.lastRefreshAt ? new Date(tokens.lastRefreshAt * 1000) : null);
                entity.Set('RefreshCount', tokens.refreshCount);

                await entity.Save();
            }

            // Advance connection epoch and clear cached copies across users
            this.bumpConnectionEpoch(connectionId);
            this.forgetConnection(connectionId);
            if (!this.isRevokedSince(connectionId, startRevocationEpoch)) {
                this.cacheTokens(connectionId, contextUser, tokens);
            }

            LogStatus(`[OAuth] Stored tokens for connection ${connectionId}`);
        } catch (error) {
            LogError(`[OAuth] Failed to store tokens: ${error}`);
            throw error;
        }
    }

    /** @deprecated Use {@link StoreTokens}. */
    public async storeTokens(
        connectionId: string,
        tokens: OAuthTokenSet,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        return this.StoreTokens(connectionId, tokens, contextUser, provider);
    }

    /**
     * Loads tokens for a connection.
     *
     * @param connectionId - MCP Server Connection ID
     * @param contextUser - User context
     * @returns Token set or null if not found
     */
    public async LoadTokens(
        connectionId: string,
        contextUser: UserInfo
    ): Promise<OAuthTokenSet | null> {
        if ((this.activeRevocations.get(connectionId) ?? 0) > 0) {
            return null;
        }

        // Check in-memory cache first
        const key = this.cacheKey(connectionId, contextUser);
        const cached = key ? this.tokenCache.get(key) : undefined;
        if (cached) {
            return cached;
        }

        return this.loadTokensFromDatabase(connectionId, contextUser);
    }

    /**
     * Loads tokens directly from the database and populates the cache if state did not change mid-read.
     */
    private async loadTokensFromDatabase(
        connectionId: string,
        contextUser: UserInfo
    ): Promise<OAuthTokenSet | null> {
        if ((this.activeRevocations.get(connectionId) ?? 0) > 0) {
            return null;
        }

        const startEpoch = this.getConnectionEpoch(connectionId);
        const startRevocationEpoch = this.getRevocationEpoch(connectionId);

        try {
            // Ensure CredentialEngine is loaded
            await CredentialEngine.Instance.Config(false, contextUser);

            const rv = new RunView();

            // Load OAuthToken metadata
            const result = await rv.RunView<{
                CredentialID: string | null;
                TokenType: string;
                ExpiresAt: Date;
                Scope: string | null;
                IssuerURL: string;
                LastRefreshAt: Date | null;
                RefreshCount: number;
            }>({
                EntityName: ENTITY_OAUTH_TOKENS,
                ExtraFilter: `MCPServerConnectionID='${connectionId}'`,
                ResultType: 'simple'
            }, contextUser);

            if (!result.Success || !result.Results || result.Results.length === 0) {
                return null;
            }

            const record = result.Results[0];

            if (!record.CredentialID) {
                // No credential linked - token needs to be re-acquired
                LogStatus(`[OAuth] No credential linked for connection ${connectionId}`);
                return null;
            }

            // Load the credential values via CredentialEngine
            const resolvedCredential = await CredentialEngine.Instance.getCredential<{
                accessToken: string;
                refreshToken?: string;
            }>(
                `MCP OAuth - ${connectionId.substring(0, 8)}`,
                {
                    contextUser,
                    credentialId: record.CredentialID,
                    subsystem: 'MCPClient'
                }
            );

            if (this.isRevokedSince(connectionId, startRevocationEpoch)) {
                return null;
            }

            const tokens: OAuthTokenSet = {
                accessToken: resolvedCredential.values.accessToken,
                tokenType: record.TokenType,
                expiresAt: Math.floor(new Date(record.ExpiresAt).getTime() / 1000),
                refreshToken: resolvedCredential.values.refreshToken,
                scope: record.Scope ?? undefined,
                issuer: record.IssuerURL,
                lastRefreshAt: record.LastRefreshAt
                    ? Math.floor(new Date(record.LastRefreshAt).getTime() / 1000)
                    : undefined,
                refreshCount: record.RefreshCount ?? 0
            };

            // Populate cache only when no store or revocation occurred during the load
            if (this.getConnectionEpoch(connectionId) === startEpoch) {
                this.cacheTokens(connectionId, contextUser, tokens);
            }

            return tokens;
        } catch (error) {
            // Log but don't throw - token might not exist yet
            LogStatus(`[OAuth] No stored tokens found for connection ${connectionId}: ${error}`);
            return null;
        }
    }

    /** @deprecated Use {@link LoadTokens}. */
    public async loadTokens(
        connectionId: string,
        contextUser: UserInfo
    ): Promise<OAuthTokenSet | null> {
        return this.LoadTokens(connectionId, contextUser);
    }

    /**
     * Checks if stored tokens are valid (not expired or expiring soon).
     *
     * @param connectionId - MCP Server Connection ID
     * @param contextUser - User context
     * @returns true if tokens are valid
     */
    public async IsTokenValid(connectionId: string, contextUser: UserInfo): Promise<boolean> {
        const tokens = await this.LoadTokens(connectionId, contextUser);
        if (!tokens) {
            return false;
        }

        return this.IsTokenSetValid(tokens);
    }

    /** @deprecated Use {@link IsTokenValid}. */
    public async isTokenValid(connectionId: string, contextUser: UserInfo): Promise<boolean> {
        return this.IsTokenValid(connectionId, contextUser);
    }

    /**
     * Checks if a token set is valid (not expired or expiring soon).
     *
     * @param tokens - Token set to check
     * @returns true if valid
     */
    public IsTokenSetValid(tokens: OAuthTokenSet): boolean {
        const now = Math.floor(Date.now() / 1000);
        const threshold = now + this.expirationThresholdSeconds;

        return tokens.expiresAt > threshold;
    }

    /** @deprecated Use {@link IsTokenSetValid}. */
    public isTokenSetValid(tokens: OAuthTokenSet): boolean {
        return this.IsTokenSetValid(tokens);
    }

    /**
     * Gets valid tokens for a connection, refreshing if needed.
     *
     * @param connectionId - MCP Server Connection ID
     * @param clientRegistration - Client registration for token refresh
     * @param tokenEndpoint - Token endpoint URL
     * @param contextUser - User context
     * @returns Valid token set
     * @throws Error if tokens cannot be obtained
     */
    public async GetValidTokens(
        connectionId: string,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string,
        contextUser: UserInfo
    ): Promise<OAuthTokenSet> {
        const tokens = await this.LoadTokens(connectionId, contextUser);

        if (!tokens) {
            throw new Error('No tokens stored for this connection. Authorization required.');
        }

        // Check if tokens are still valid
        if (this.IsTokenSetValid(tokens)) {
            return tokens;
        }

        // Check if we have a refresh token
        if (!tokens.refreshToken) {
            throw new Error('Access token expired and no refresh token available. Re-authorization required.');
        }

        // Refresh the tokens
        const refreshResult = await this.RefreshTokens(
            connectionId,
            tokens,
            clientRegistration,
            tokenEndpoint,
            contextUser
        );

        if (!refreshResult.success || !refreshResult.tokens) {
            if (refreshResult.requiresReauthorization) {
                throw new Error(`Token refresh failed: ${refreshResult.errorMessage}. Re-authorization required.`);
            }
            throw new Error(`Token refresh failed: ${refreshResult.errorMessage}`);
        }

        return refreshResult.tokens;
    }

    /** @deprecated Use {@link GetValidTokens}. */
    public async getValidTokens(
        connectionId: string,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string,
        contextUser: UserInfo
    ): Promise<OAuthTokenSet> {
        return this.GetValidTokens(connectionId, clientRegistration, tokenEndpoint, contextUser);
    }

    /**
     * Refreshes tokens using the refresh token.
     *
     * Uses concurrent refresh protection to prevent multiple simultaneous
     * refresh operations for the same connection.
     *
     * @param connectionId - MCP Server Connection ID
     * @param currentTokens - Current token set with refresh token
     * @param clientRegistration - Client registration for authentication
     * @param tokenEndpoint - Token endpoint URL
     * @param contextUser - User context
     * @returns Refresh result
     */
    public async RefreshTokens(
        connectionId: string,
        currentTokens: OAuthTokenSet,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string,
        contextUser: UserInfo
    ): Promise<TokenRefreshResult> {
        if ((this.activeRevocations.get(connectionId) ?? 0) > 0) {
            return this.buildRevokedRefreshResult();
        }

        // Check for existing refresh operation
        const existingRefresh = this.refreshLocks.get(connectionId);
        if (existingRefresh) {
            LogStatus(`[OAuth] Waiting for existing refresh operation for ${connectionId}`);
            return existingRefresh;
        }

        // Start new refresh with lock
        let refreshPromise!: Promise<TokenRefreshResult>;
        refreshPromise = this.performRefresh(
            connectionId,
            clientRegistration,
            tokenEndpoint,
            contextUser
        ).finally(() => {
            if (this.refreshLocks.get(connectionId) === refreshPromise) {
                this.refreshLocks.delete(connectionId);
            }
        });

        this.refreshLocks.set(connectionId, refreshPromise);
        return refreshPromise;
    }

    /** @deprecated Use {@link RefreshTokens}. */
    public async refreshTokens(
        connectionId: string,
        currentTokens: OAuthTokenSet,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string,
        contextUser: UserInfo
    ): Promise<TokenRefreshResult> {
        return this.RefreshTokens(connectionId, currentTokens, clientRegistration, tokenEndpoint, contextUser);
    }

    /**
     * Performs token refresh under the per-connection lock, separating token exchange retries
     * from persistence retries and aborting if credentials are revoked mid-flight.
     */
    private async performRefresh(
        connectionId: string,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string,
        contextUser: UserInfo
    ): Promise<TokenRefreshResult> {
        const startRevocationEpoch = this.getRevocationEpoch(connectionId);

        // Return immediately if this user's cache already holds a valid token set
        const key = this.cacheKey(connectionId, contextUser);
        const cachedTokens = key ? this.tokenCache.get(key) : undefined;
        if (cachedTokens && this.IsTokenSetValid(cachedTokens)) {
            return {
                success: true,
                requiresReauthorization: false,
                tokens: cachedTokens
            };
        }

        // Reload the latest stored tokens under the lock before submitting a refresh token
        const latestTokens = await this.loadTokensFromDatabase(connectionId, contextUser);
        if (this.isRevokedSince(connectionId, startRevocationEpoch)) {
            return this.buildRevokedRefreshResult();
        }

        if (!latestTokens) {
            return {
                success: false,
                errorMessage: 'No stored tokens found for this connection. Re-authorization required.',
                requiresReauthorization: true
            };
        }

        if (this.IsTokenSetValid(latestTokens)) {
            return {
                success: true,
                requiresReauthorization: false,
                tokens: latestTokens
            };
        }

        const tokensToRefresh = latestTokens;
        if (!tokensToRefresh.refreshToken) {
            return {
                success: false,
                errorMessage: 'Access token expired and no refresh token available. Re-authorization required.',
                requiresReauthorization: true
            };
        }

        const maxRetries = 3;
        const baseDelayMs = 1000;

        // Phase 1: Exchange refresh token with retry on transient token endpoint failures
        let newTokens: OAuthTokenResponse | null = null;
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            if (this.isRevokedSince(connectionId, startRevocationEpoch)) {
                return this.buildRevokedRefreshResult();
            }

            try {
                LogStatus(`[OAuth] Refreshing tokens for ${connectionId} (attempt ${attempt}/${maxRetries})`);

                newTokens = await this.exchangeRefreshToken(
                    tokensToRefresh.refreshToken,
                    clientRegistration,
                    tokenEndpoint
                );
                break;
            } catch (error) {
                if (this.isRevokedSince(connectionId, startRevocationEpoch)) {
                    return this.buildRevokedRefreshResult();
                }

                const errorMessage = error instanceof Error ? error.message : String(error);
                LogError(`[OAuth] Token refresh attempt ${attempt} failed: ${errorMessage}`);

                if (!OAuthErrorMessages.isRetryable(errorMessage)) {
                    return this.logAndReturnRefreshFailure(
                        connectionId,
                        tokensToRefresh.issuer,
                        OAuthErrorMessages.getUserMessage(errorMessage),
                        OAuthErrorMessages.requiresReauthorization(errorMessage),
                        contextUser
                    );
                }

                if (attempt < maxRetries) {
                    const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
                    await this.sleepInterruptible(connectionId, delayMs);
                }
            }
        }

        if (!newTokens) {
            return this.logAndReturnRefreshFailure(
                connectionId,
                tokensToRefresh.issuer,
                'Token refresh failed after multiple attempts. Please try reconnecting.',
                true,
                contextUser
            );
        }

        if (this.isRevokedSince(connectionId, startRevocationEpoch)) {
            return this.buildRevokedRefreshResult();
        }

        // Build updated token set from the successful exchange
        const refreshedTokens: OAuthTokenSet = {
            accessToken: newTokens.access_token,
            tokenType: newTokens.token_type ?? 'Bearer',
            expiresAt: this.calculateExpiresAt(newTokens.expires_in),
            refreshToken: newTokens.refresh_token ?? tokensToRefresh.refreshToken,
            scope: newTokens.scope ?? tokensToRefresh.scope,
            issuer: tokensToRefresh.issuer,
            lastRefreshAt: Math.floor(Date.now() / 1000),
            refreshCount: tokensToRefresh.refreshCount + 1
        };

        // Phase 2: Persist the exchanged token set with independent retries
        let stored = false;
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            if (this.isRevokedSince(connectionId, startRevocationEpoch)) {
                return this.buildRevokedRefreshResult();
            }

            try {
                await this.StoreTokens(connectionId, refreshedTokens, contextUser);
                stored = true;
                break;
            } catch (error) {
                if (this.isRevokedSince(connectionId, startRevocationEpoch)) {
                    return this.buildRevokedRefreshResult();
                }

                const errorMessage = error instanceof Error ? error.message : String(error);
                LogError(`[OAuth] Storing refreshed tokens attempt ${attempt} failed: ${errorMessage}`);

                if (!OAuthErrorMessages.isRetryable(errorMessage)) {
                    return this.logAndReturnRefreshFailure(
                        connectionId,
                        tokensToRefresh.issuer,
                        OAuthErrorMessages.getUserMessage(errorMessage),
                        OAuthErrorMessages.requiresReauthorization(errorMessage),
                        contextUser
                    );
                }

                if (attempt < maxRetries) {
                    const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
                    await this.sleepInterruptible(connectionId, delayMs);
                }
            }
        }

        if (!stored) {
            return this.logAndReturnRefreshFailure(
                connectionId,
                tokensToRefresh.issuer,
                'Token refresh failed after multiple attempts. Please try reconnecting.',
                true,
                contextUser
            );
        }

        if (this.isRevokedSince(connectionId, startRevocationEpoch)) {
            return this.buildRevokedRefreshResult();
        }

        LogStatus(`[OAuth] Successfully refreshed tokens for ${connectionId}`);

        // Audit log: Token refreshed (T049)
        const auditLogger = GetOAuthAuditLogger();
        await auditLogger.logTokenRefreshed({
            connectionId,
            issuerUrl: tokensToRefresh.issuer,
            newExpiresAt: new Date(refreshedTokens.expiresAt * 1000),
            refreshCount: refreshedTokens.refreshCount
        }, contextUser);

        return {
            success: true,
            requiresReauthorization: false,
            tokens: refreshedTokens
        };
    }

    private buildRevokedRefreshResult(): TokenRefreshResult {
        return {
            success: false,
            errorMessage: 'Credentials were revoked. Re-authorization required.',
            requiresReauthorization: true
        };
    }

    private async logAndReturnRefreshFailure(
        connectionId: string,
        issuerUrl: string,
        errorMessage: string,
        requiresReauthorization: boolean,
        contextUser: UserInfo
    ): Promise<TokenRefreshResult> {
        const auditLogger = GetOAuthAuditLogger();
        await auditLogger.logTokenRefreshFailed({
            connectionId,
            issuerUrl,
            errorMessage,
            requiresReauthorization
        }, contextUser);

        return {
            success: false,
            errorMessage,
            requiresReauthorization
        };
    }

    /**
     * Exchanges a refresh token for new tokens.
     */
    private async exchangeRefreshToken(
        refreshToken: string,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string
    ): Promise<OAuthTokenResponse> {
        // Build request body
        const body = new URLSearchParams();
        body.set('grant_type', 'refresh_token');
        body.set('refresh_token', refreshToken);
        body.set('client_id', clientRegistration.clientId);

        if (clientRegistration.scope) {
            body.set('scope', clientRegistration.scope);
        }

        // Build headers
        const headers: Record<string, string> = {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Accept': 'application/json'
        };

        // Add client authentication if client secret exists
        if (clientRegistration.clientSecret) {
            const credentials = Buffer.from(
                `${clientRegistration.clientId}:${clientRegistration.clientSecret}`
            ).toString('base64');
            headers['Authorization'] = `Basic ${credentials}`;
        }

        const response = await fetch(tokenEndpoint, {
            method: 'POST',
            headers,
            body: body.toString()
        });

        if (!response.ok) {
            // SECURITY: the previous fallback appended the raw body whenever it failed
            // to parse as JSON. Token endpoints commonly echo the failing request back
            // in their error body, and that request carries `client_secret` and the
            // refresh token — so an unparseable body is exactly the case that must NOT
            // be surfaced. Only the RFC 6749 §5.2 error fields are safe.
            throw new Error(`HTTP ${response.status}${DescribeTokenEndpointFailure(await response.text())}`);
        }

        return await response.json() as OAuthTokenResponse;
    }

    /**
     * Calculates expiration timestamp from expires_in.
     */
    private calculateExpiresAt(expiresIn?: number): number {
        const now = Math.floor(Date.now() / 1000);
        // Default to 1 hour if not specified
        return now + (expiresIn ?? 3600);
    }

    /**
     * Revokes stored credentials for a connection.
     *
     * Deletes both the OAuthToken metadata and the associated credential.
     *
     * @param connectionId - MCP Server Connection ID
     * @param contextUser - User context
     */
    public async RevokeCredentials(connectionId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<void> {
        this.beginRevocation(connectionId);
        try {
            // Wait for any in-flight refresh on this connection to abort or finish before deleting records
            let inFlightRefresh = this.refreshLocks.get(connectionId);
            while (inFlightRefresh) {
                try {
                    await inFlightRefresh;
                } catch {
                    // Proceed with credential deletion even if the in-flight refresh rejected
                }
                const nextRefresh = this.refreshLocks.get(connectionId);
                if (nextRefresh === inFlightRefresh) {
                    break;
                }
                inFlightRefresh = nextRefresh;
            }

            const md = provider ?? (new Metadata() as unknown as IMetadataProvider);
            const rv = RunView.FromMetadataProvider(md);

            const existing = await rv.RunView<{ ID: string; CredentialID: string | null }>({
                EntityName: ENTITY_OAUTH_TOKENS,
                ExtraFilter: `MCPServerConnectionID='${connectionId}'`,
                Fields: ['ID', 'CredentialID'],
                ResultType: 'simple'
            }, contextUser);

            if (existing.Success && existing.Results && existing.Results.length > 0) {
                const record = existing.Results[0];

                // Delete the OAuthToken record first
                const tokenEntity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_TOKENS, contextUser);
                const tokenKey = CompositeKey.FromID(record.ID); // first-pk-ok: ENTITY_OAUTH_TOKENS is the ID-keyed MJ core entity MJ: O Auth Tokens
                const tokenLoaded = await tokenEntity.InnerLoad(tokenKey);
                if (tokenLoaded) {
                    await tokenEntity.Delete();
                }

                // Delete the associated credential if it exists
                if (record.CredentialID) {
                    try {
                        const credEntity = await md.GetEntityObject<BaseEntity>('MJ: Credentials', contextUser);
                        const credKey = CompositeKey.FromID(record.CredentialID);
                        const credLoaded = await credEntity.InnerLoad(credKey);
                        if (credLoaded) {
                            await credEntity.Delete();
                        }
                    } catch (credError) {
                        LogError(`[OAuth] Failed to delete credential: ${credError}`);
                        // Continue anyway - token record is deleted
                    }
                }
            }

            // Clear every user's cached copy
            this.forgetConnection(connectionId);

            LogStatus(`[OAuth] Revoked credentials for connection ${connectionId}`);

            // Audit log: Credentials revoked (T051)
            const auditLogger = GetOAuthAuditLogger();
            await auditLogger.logCredentialsRevoked({
                connectionId,
                revokedBy: contextUser.ID
            }, contextUser);
        } catch (error) {
            LogError(`[OAuth] Failed to revoke credentials: ${error}`);
            throw error;
        } finally {
            this.endRevocation(connectionId);
        }
    }

    /** @deprecated Use {@link RevokeCredentials}. */
    public async revokeCredentials(connectionId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<void> {
        return this.RevokeCredentials(connectionId, contextUser, provider);
    }

    /**
     * Handles a refresh failure by determining if re-authorization is needed.
     *
     * @param errorMessage - The error message from the failed refresh
     * @returns Object indicating whether re-authorization is required
     */
    public HandleRefreshFailure(errorMessage: string): { requiresReauthorization: boolean; userMessage: string } {
        const mapped = OAuthErrorMessages.mapError(errorMessage);
        return {
            requiresReauthorization: mapped.requiresReauthorization,
            userMessage: mapped.userMessage
        };
    }

    /** @deprecated Use {@link HandleRefreshFailure}. */
    public handleRefreshFailure(errorMessage: string): { requiresReauthorization: boolean; userMessage: string } {
        return this.HandleRefreshFailure(errorMessage);
    }

    /** The cache key for `connectionId` as loaded by `contextUser`, or null when there is no user to key on. */
    private cacheKey(connectionId: string, contextUser: UserInfo | undefined): string | null {
        return UserScopedCacheKey(contextUser?.ID, connectionId);
    }

    /** Caches `tokens` for this connection and user; does nothing without a user to key on. */
    private cacheTokens(connectionId: string, contextUser: UserInfo | undefined, tokens: OAuthTokenSet): void {
        const key = this.cacheKey(connectionId, contextUser);
        if (key) {
            this.tokenCache.set(key, tokens);
        }
    }

    /** Drops every user's cached tokens for a connection. */
    private forgetConnection(connectionId: string): void {
        const prefix = `${connectionId}:`;
        for (const key of [...this.tokenCache.keys()]) {
            if (key.startsWith(prefix)) {
                this.tokenCache.delete(key);
            }
        }
    }

    /** Returns the current monotonic state epoch for a connection. */
    private getConnectionEpoch(connectionId: string): number {
        return this.connectionEpochs.get(connectionId) ?? 0;
    }

    /** Advances and returns the monotonic state epoch for a connection. */
    private bumpConnectionEpoch(connectionId: string): number {
        const next = this.getConnectionEpoch(connectionId) + 1;
        this.connectionEpochs.set(connectionId, next);
        return next;
    }

    /** Returns the current revocation epoch for a connection. */
    private getRevocationEpoch(connectionId: string): number {
        return this.revocationEpochs.get(connectionId) ?? 0;
    }

    /** Returns true if credentials were revoked after `startRevocationEpoch` or a revocation is active. */
    private isRevokedSince(connectionId: string, startRevocationEpoch: number): boolean {
        return (
            this.getRevocationEpoch(connectionId) !== startRevocationEpoch ||
            (this.activeRevocations.get(connectionId) ?? 0) > 0
        );
    }

    /** Marks a connection as actively revoking and clears cached tokens and retry delays. */
    private beginRevocation(connectionId: string): void {
        this.revocationEpochs.set(connectionId, this.getRevocationEpoch(connectionId) + 1);
        this.bumpConnectionEpoch(connectionId);
        this.activeRevocations.set(connectionId, (this.activeRevocations.get(connectionId) ?? 0) + 1);
        this.forgetConnection(connectionId);
        this.wakePendingRetries(connectionId);
    }

    /** Finalizes an active revocation, advancing the state epoch and clearing cached tokens. */
    private endRevocation(connectionId: string): void {
        const remaining = (this.activeRevocations.get(connectionId) ?? 1) - 1;
        if (remaining <= 0) {
            this.activeRevocations.delete(connectionId);
        } else {
            this.activeRevocations.set(connectionId, remaining);
        }
        this.bumpConnectionEpoch(connectionId);
        this.forgetConnection(connectionId);
    }

    /**
     * Sleep helper for retry delays that can be woken immediately when credentials are revoked.
     */
    private sleepInterruptible(connectionId: string, ms: number): Promise<void> {
        return new Promise(resolve => {
            let wakeups = this.retryWakeups.get(connectionId);
            if (!wakeups) {
                wakeups = new Set();
                this.retryWakeups.set(connectionId, wakeups);
            }
            const onWake = (): void => {
                clearTimeout(timer);
                wakeups?.delete(onWake);
                if (wakeups && wakeups.size === 0) {
                    this.retryWakeups.delete(connectionId);
                }
                resolve();
            };
            const timer = setTimeout(onWake, ms);
            wakeups.add(onWake);
        });
    }

    /** Wakes any in-flight retry backoff delays for a connection. */
    private wakePendingRetries(connectionId: string): void {
        const wakeups = this.retryWakeups.get(connectionId);
        if (!wakeups) {
            return;
        }
        for (const wake of [...wakeups]) {
            wake();
        }
    }
}
