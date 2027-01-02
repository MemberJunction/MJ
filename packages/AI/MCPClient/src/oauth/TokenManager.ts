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
import { DescribeTokenEndpointFailure, EscapeSQLString, IsValidUUID, UserScopedCacheKey, UUIDsEqual } from '@memberjunction/global';
import type {
    OAuthTokenSet,
    OAuthTokenResponse,
    TokenRefreshResult,
    OAuthClientRegistration
} from './types.js';
import { OAuthErrorMessages } from './ErrorMessages.js';
import { GetOAuthAuditLogger } from './OAuthAuditLogger.js';
import { SafeOAuthHttpFetch } from './SafeOAuthHttpFetch.js';
import { TokenManagerState } from './TokenManagerState.js';

/** Name prefix marking per-user delegated OAuth (3LO) credentials enforced by CredentialEngine. */
const USER_DELEGATED_CREDENTIAL_PREFIX = 'UserOAuth3LO:';

function assertValidUuid(value: string, argName: string): string {
    if (typeof value !== 'string' || !IsValidUUID(value)) {
        throw new Error(`${argName} must be a valid UUID`);
    }
    return EscapeSQLString(value);
}

/** Entity name for OAuth tokens */
const ENTITY_OAUTH_TOKENS = 'MJ: O Auth Tokens';

/** Credential type name for MCP OAuth tokens */
const CREDENTIAL_TYPE_MCP_OAUTH = 'MCP OAuth Token';

/** Default token expiration threshold in seconds (5 minutes) */
const DEFAULT_EXPIRATION_THRESHOLD_SECONDS = 300;

/**
 * Time limit of one token endpoint request. Equal to the MCP client's default connection timeout; a revocation waits
 * for a running request, so it also bounds that wait.
 */
const TOKEN_ENDPOINT_TIMEOUT_MS = 30_000;

/** Tries per refresh step. With the delays between them they bridge an outage of about 3 seconds. */
const MAX_REFRESH_ATTEMPTS = 3;

/** Wait before the second try of a refresh step; it doubles before each further try. */
const REFRESH_RETRY_BASE_DELAY_MS = 1000;

/** Result of reading the stored tokens: `Tokens` is null when there are none, and also when `ReadFailed` is true. */
interface StoredTokenRead {
    Tokens: OAuthTokenSet | null;
    ReadFailed: boolean;
}

/** What every step of one refresh needs to know about it. */
interface RefreshContext {
    ConnectionId: string;
    StateKey: string;
    StartRevocationEpoch: number;
    /** The tokens that the refresh replaces */
    OldTokens: OAuthTokenSet & { refreshToken: string };
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
}

/** The value of a refresh step, or the result that ends the refresh. */
type RefreshStepOutcome<T> = { Value: T; Failure: null } | { Value: null; Failure: TokenRefreshResult };

/**
 * Manages OAuth token storage, validation, and refresh.
 *
 * Features:
 * - Secure token storage via CredentialEngine
 * - Proactive token refresh before expiration
 * - Concurrent refresh protection via mutex pattern
 * - Retry logic with exponential backoff
 *
 * All instances in a process share their locks, revocations and token cache per database and connection, so a
 * revocation through one instance reaches all of them. Other server processes are not covered: a token cached there
 * stays in use until it expires.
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

    /** Locks, epochs and token cache shared with every other TokenManager in this process */
    private readonly state = TokenManagerState.Instance;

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
     * @param provider - Provider of the database that holds the connection; defaults to the process-wide one
     * @throws Error if the tokens could not be stored
     */
    public async StoreTokens(
        connectionId: string,
        tokens: OAuthTokenSet,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        const safeConnectionId = assertValidUuid(connectionId, 'connectionId');
        const safeUserId = assertValidUuid(contextUser?.ID ?? '', 'userId');
        const stateKey = this.stateKey(connectionId, provider);
        const startRevocationEpoch = this.getRevocationEpoch(stateKey);
        try {
            // Ensure CredentialEngine is loaded
            await CredentialEngine.Instance.Config(false, contextUser);

            const md = provider ?? (new Metadata() as unknown as IMetadataProvider);
            const rv = RunView.FromMetadataProvider(md);

            // Check if OAuthToken record already exists
            const existing = await rv.RunView<{ ID: string; CredentialID: string | null }>({
                EntityName: ENTITY_OAUTH_TOKENS,
                ExtraFilter: `MCPServerConnectionID='${safeConnectionId}'`,
                Fields: ['ID', 'CredentialID'],
                ResultType: 'simple'
            }, contextUser);

            if (!existing.Success) {
                throw new Error(`Failed to read the stored OAuth token: ${existing.ErrorMessage}`);
            }

            // Stamp UserOAuth3LO: name and ownerUserId inside encrypted credential Values so
            // CredentialEngine enforces strict owner isolation and blocks cross-user reuse (F-05 / F-11).
            const ownerBoundCredentialName = this.buildOwnerBoundCredentialName(connectionId, safeUserId);
            const credentialValues: Record<string, string> = {
                accessToken: tokens.accessToken,
                ownerUserId: safeUserId,
            };
            if (tokens.refreshToken) {
                credentialValues.refreshToken = tokens.refreshToken;
            }

            const existingRecord = existing.Results && existing.Results.length > 0 ? existing.Results[0] : null;
            const credentialId = await this.persistOwnerBoundCredential(
                connectionId,
                ownerBoundCredentialName,
                credentialValues,
                tokens,
                existingRecord?.CredentialID ?? null,
                contextUser,
                provider
            );

            if (existingRecord) {
                // Update OAuthToken metadata
                const entity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_TOKENS, contextUser);
                const compositeKey = CompositeKey.FromID(existingRecord.ID); // first-pk-ok: ENTITY_OAUTH_TOKENS is the ID-keyed MJ core entity MJ: O Auth Tokens
                if (!(await entity.InnerLoad(compositeKey))) {
                    throw new Error(`Failed to load OAuth token record ${existingRecord.ID}`);
                }

                entity.Set('CredentialID', credentialId);
                entity.Set('TokenType', tokens.tokenType);
                entity.Set('ExpiresAt', new Date(tokens.expiresAt * 1000));
                entity.Set('Scope', tokens.scope ?? null);
                entity.Set('IssuerURL', tokens.issuer);
                entity.Set('LastRefreshAt', tokens.lastRefreshAt ? new Date(tokens.lastRefreshAt * 1000) : null);
                entity.Set('RefreshCount', tokens.refreshCount);

                await this.saveTokenRecord(entity);
            } else {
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

                await this.saveTokenRecord(entity);
            }

            // Advance connection epoch and clear cached copies across users
            this.bumpConnectionEpoch(stateKey);
            this.forgetConnection(stateKey);
            if (!this.isRevokedSince(stateKey, startRevocationEpoch)) {
                this.cacheTokens(stateKey, contextUser, tokens);
            }

            LogStatus(`[OAuth] Stored tokens for connection ${connectionId}`);
        } catch (error) {
            LogError(`[OAuth] Failed to store tokens: ${error}`);
            throw error;
        }
    }

    /** Builds the canonical UserOAuth3LO: credential name binding an MCP OAuth token to its owning user. */
    private buildOwnerBoundCredentialName(connectionId: string, ownerUserId?: string): string {
        const normalizedConn = connectionId.trim().toLowerCase();
        const normalizedOwner = ownerUserId?.trim().toLowerCase();
        if (normalizedOwner) {
            return `${USER_DELEGATED_CREDENTIAL_PREFIX}MCP:${normalizedConn}:${normalizedOwner}`;
        }
        return `${USER_DELEGATED_CREDENTIAL_PREFIX}MCP:${normalizedConn}`;
    }

    /**
     * Persists the MCP OAuth token as an owner-bound `UserOAuth3LO:` credential via `CredentialEngine`.
     * Uses `StoreUserDelegatedCredential` on the default provider when available (enforcing owner
     * isolation and storing `ownerUserId` inside encrypted `Values`), and falls back to
     * `updateCredential` / `storeCredential` with the `UserOAuth3LO:` name and `ownerUserId` payload.
     */
    private async persistOwnerBoundCredential(
        connectionId: string,
        ownerBoundCredentialName: string,
        credentialValues: Record<string, string>,
        tokens: OAuthTokenSet,
        existingCredentialId: string | null,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<string> {
        const engine = CredentialEngine.Instance;
        if (!provider && typeof engine.StoreUserDelegatedCredential === 'function') {
            const stored = await engine.StoreUserDelegatedCredential(
                {
                    ownerUserId: contextUser.ID,
                    principalEmail: contextUser.Email ?? '',
                    providerName: `MCP:${connectionId.trim().toLowerCase()}`,
                    accessToken: tokens.accessToken,
                    refreshToken: tokens.refreshToken,
                    tokenType: tokens.tokenType,
                    scope: tokens.scope,
                    expiresAt: new Date(tokens.expiresAt * 1000),
                    credentialTypeName: CREDENTIAL_TYPE_MCP_OAUTH,
                },
                contextUser
            );
            return stored.ID;
        }

        if (existingCredentialId) {
            await engine.updateCredential(
                existingCredentialId,
                credentialValues,
                contextUser
            );
            return existingCredentialId;
        }

        const credential = await engine.storeCredential(
            CREDENTIAL_TYPE_MCP_OAUTH,
            ownerBoundCredentialName,
            credentialValues,
            {
                description: `Per-user OAuth tokens for MCP server connection ${connectionId}`,
                isDefault: false,
                ...(provider ? { provider } : {}),
            },
            contextUser
        );
        return credential.ID;
    }

    /** Saves an OAuthToken record; throws when it was not saved. */
    private async saveTokenRecord(entity: BaseEntity): Promise<void> {
        if (!(await entity.Save())) {
            throw new Error(`Failed to save the OAuth token record: ${entity.LatestResult?.CompleteMessage}`);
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
     * @param provider - Provider of the database that holds the connection; defaults to the process-wide one
     * @returns Token set, or null if there is none or it could not be read
     */
    public async LoadTokens(
        connectionId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<OAuthTokenSet | null> {
        const stateKey = this.stateKey(connectionId, provider);
        if ((this.state.ActiveRevocations.get(stateKey) ?? 0) > 0) {
            return null;
        }

        // Check in-memory cache first
        const key = this.cacheKey(stateKey, contextUser);
        const cached = key ? this.state.TokenCache.get(key) : undefined;
        if (cached) {
            return cached;
        }

        return (await this.loadTokensFromDatabase(connectionId, contextUser, provider)).Tokens;
    }

    /**
     * Loads tokens directly from the database and populates the cache if state did not change mid-read.
     */
    private async loadTokensFromDatabase(
        connectionId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<StoredTokenRead> {
        const safeConnectionId = assertValidUuid(connectionId, 'connectionId');
        const stateKey = this.stateKey(connectionId, provider);
        if ((this.state.ActiveRevocations.get(stateKey) ?? 0) > 0) {
            return { Tokens: null, ReadFailed: false };
        }

        const startEpoch = this.getConnectionEpoch(stateKey);
        const startRevocationEpoch = this.getRevocationEpoch(stateKey);

        try {
            // Ensure CredentialEngine is loaded
            await CredentialEngine.Instance.Config(false, contextUser);

            const rv = RunView.FromMetadataProvider(provider ?? Metadata.Provider);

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
                ExtraFilter: `MCPServerConnectionID='${safeConnectionId}'`,
                ResultType: 'simple'
            }, contextUser);

            if (!result.Success) {
                throw new Error(result.ErrorMessage);
            }
            if (!result.Results || result.Results.length === 0) {
                return { Tokens: null, ReadFailed: false };
            }

            const record = result.Results[0];

            if (!record.CredentialID) {
                // No credential linked - token needs to be re-acquired
                LogStatus(`[OAuth] No credential linked for connection ${connectionId}`);
                return { Tokens: null, ReadFailed: false };
            }

            // Load the credential values via CredentialEngine
            const resolvedCredential = await CredentialEngine.Instance.getCredential<{
                accessToken: string;
                refreshToken?: string;
                ownerUserId?: string;
            }>(
                this.buildOwnerBoundCredentialName(connectionId, contextUser?.ID),
                {
                    contextUser,
                    credentialId: record.CredentialID,
                    subsystem: 'MCPClient'
                }
            );

            // Defense-in-depth owner verification: never release another user's owner-bound token
            if (
                resolvedCredential.values.ownerUserId &&
                (!contextUser?.ID || !UUIDsEqual(resolvedCredential.values.ownerUserId, contextUser.ID))
            ) {
                LogError(`[OAuth] Refused cross-user token access for connection ${connectionId}`);
                return { Tokens: null, ReadFailed: false };
            }

            if (this.isRevokedSince(stateKey, startRevocationEpoch)) {
                return { Tokens: null, ReadFailed: false };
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
            if (this.getConnectionEpoch(stateKey) === startEpoch) {
                this.cacheTokens(stateKey, contextUser, tokens);
            }

            return { Tokens: tokens, ReadFailed: false };
        } catch (error) {
            LogError(`[OAuth] Failed to read the stored tokens for connection ${connectionId}: ${error}`);
            return { Tokens: null, ReadFailed: true };
        }
    }

    /** @deprecated Use {@link LoadTokens}. */
    public async loadTokens(
        connectionId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<OAuthTokenSet | null> {
        return this.LoadTokens(connectionId, contextUser, provider);
    }

    /**
     * Checks if stored tokens are valid (not expired or expiring soon).
     *
     * @param connectionId - MCP Server Connection ID
     * @param contextUser - User context
     * @param provider - Provider of the database that holds the connection; defaults to the process-wide one
     * @returns true if tokens are valid
     */
    public async IsTokenValid(connectionId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<boolean> {
        const tokens = await this.LoadTokens(connectionId, contextUser, provider);
        if (!tokens) {
            return false;
        }

        return this.IsTokenSetValid(tokens);
    }

    /** @deprecated Use {@link IsTokenValid}. */
    public async isTokenValid(connectionId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<boolean> {
        return this.IsTokenValid(connectionId, contextUser, provider);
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
     * @param provider - Provider of the database that holds the connection; defaults to the process-wide one
     * @returns Valid token set
     * @throws Error if tokens cannot be obtained
     */
    public async GetValidTokens(
        connectionId: string,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<OAuthTokenSet> {
        const tokens = await this.LoadTokens(connectionId, contextUser, provider);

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
            contextUser,
            provider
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
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<OAuthTokenSet> {
        return this.GetValidTokens(connectionId, clientRegistration, tokenEndpoint, contextUser, provider);
    }

    /**
     * Refreshes tokens using the refresh token.
     *
     * Uses concurrent refresh protection to prevent multiple simultaneous
     * refresh operations for the same connection.
     *
     * @param connectionId - MCP Server Connection ID
     * @param currentTokens - Current token set with refresh token; used when the stored tokens cannot be read
     * @param clientRegistration - Client registration for authentication
     * @param tokenEndpoint - Token endpoint URL
     * @param contextUser - User context
     * @param provider - Provider of the database that holds the connection; defaults to the process-wide one
     * @returns Refresh result
     */
    public async RefreshTokens(
        connectionId: string,
        currentTokens: OAuthTokenSet,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<TokenRefreshResult> {
        const stateKey = this.stateKey(connectionId, provider);
        if ((this.state.ActiveRevocations.get(stateKey) ?? 0) > 0) {
            return this.buildRevokedRefreshResult();
        }

        // Check for existing refresh operation
        const existingRefresh = this.state.RefreshLocks.get(stateKey);
        if (existingRefresh) {
            LogStatus(`[OAuth] Waiting for existing refresh operation for ${connectionId}`);
            return existingRefresh;
        }

        // Start new refresh with lock
        let refreshPromise!: Promise<TokenRefreshResult>;
        refreshPromise = this.performRefresh(
            connectionId,
            currentTokens,
            clientRegistration,
            tokenEndpoint,
            contextUser,
            provider
        ).finally(() => {
            if (this.state.RefreshLocks.get(stateKey) === refreshPromise) {
                this.state.RefreshLocks.delete(stateKey);
            }
        });

        this.state.RefreshLocks.set(stateKey, refreshPromise);
        return refreshPromise;
    }

    /** @deprecated Use {@link RefreshTokens}. */
    public async refreshTokens(
        connectionId: string,
        currentTokens: OAuthTokenSet,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<TokenRefreshResult> {
        return this.RefreshTokens(connectionId, currentTokens, clientRegistration, tokenEndpoint, contextUser, provider);
    }

    /** Performs token refresh under the per-connection lock. A revocation ends the refresh at once. */
    private async performRefresh(
        connectionId: string,
        currentTokens: OAuthTokenSet,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<TokenRefreshResult> {
        const stateKey = this.stateKey(connectionId, provider);
        const startRevocationEpoch = this.getRevocationEpoch(stateKey);

        // Return immediately if this user's cache already holds a valid token set
        const key = this.cacheKey(stateKey, contextUser);
        const cachedTokens = key ? this.state.TokenCache.get(key) : undefined;
        if (cachedTokens && this.IsTokenSetValid(cachedTokens)) {
            return this.buildRefreshedResult(cachedTokens);
        }

        // Reload the latest stored tokens under the lock before submitting a refresh token
        const stored = await this.loadTokensFromDatabase(connectionId, contextUser, provider);
        const latestTokens = stored.ReadFailed ? currentTokens : stored.Tokens;
        if (this.isRevokedSince(stateKey, startRevocationEpoch)) {
            return this.buildRevokedRefreshResult();
        }
        if (!latestTokens) {
            return this.buildReauthorizationResult('No stored tokens found for this connection. Re-authorization required.');
        }
        if (this.IsTokenSetValid(latestTokens)) {
            return this.buildRefreshedResult(latestTokens);
        }
        const refreshToken = latestTokens.refreshToken;
        if (!refreshToken) {
            return this.buildReauthorizationResult('Access token expired and no refresh token available. Re-authorization required.');
        }

        return this.exchangeAndStoreTokens({
            ConnectionId: connectionId,
            StateKey: stateKey,
            StartRevocationEpoch: startRevocationEpoch,
            OldTokens: { ...latestTokens, refreshToken },
            ContextUser: contextUser,
            Provider: provider
        }, clientRegistration, tokenEndpoint);
    }

    /** Exchanges the refresh token and stores the new tokens, each step with its own tries. */
    private async exchangeAndStoreTokens(
        refresh: RefreshContext,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string
    ): Promise<TokenRefreshResult> {
        const exchange = await this.runRefreshStep(refresh, 'Token refresh', () =>
            this.exchangeRefreshToken(refresh.OldTokens.refreshToken, clientRegistration, tokenEndpoint)
        );
        if (exchange.Failure) {
            return exchange.Failure;
        }

        const newTokens = this.buildRefreshedTokens(refresh.OldTokens, exchange.Value);
        const storing = await this.runRefreshStep(refresh, 'Storing refreshed tokens', () =>
            this.StoreTokens(refresh.ConnectionId, newTokens, refresh.ContextUser, refresh.Provider)
        );
        if (storing.Failure) {
            return storing.Failure;
        }

        await this.logRefreshed(refresh, newTokens);
        return this.buildRefreshedResult(newTokens);
    }

    /**
     * Runs one step of a refresh and tries it again after a retryable error. The refresh ends when the credentials
     * are revoked, when the error is not retryable, and when the last try fails.
     */
    private async runRefreshStep<T>(
        refresh: RefreshContext,
        stepName: string,
        step: () => Promise<T>
    ): Promise<RefreshStepOutcome<T>> {
        for (let attempt = 1; attempt <= MAX_REFRESH_ATTEMPTS && !this.isRefreshRevoked(refresh); attempt++) {
            try {
                LogStatus(`[OAuth] ${stepName} for ${refresh.ConnectionId} (attempt ${attempt}/${MAX_REFRESH_ATTEMPTS})`);
                const value = await step();
                if (!this.isRefreshRevoked(refresh)) {
                    return { Value: value, Failure: null };
                }
            } catch (error) {
                if (this.isRefreshRevoked(refresh)) {
                    break;
                }
                const errorMessage = error instanceof Error ? error.message : String(error);
                LogError(`[OAuth] ${stepName} attempt ${attempt} failed: ${errorMessage}`);
                if (!OAuthErrorMessages.isRetryable(errorMessage)) {
                    return { Value: null, Failure: await this.logAndReturnRefreshFailure(
                        refresh,
                        OAuthErrorMessages.getUserMessage(errorMessage),
                        OAuthErrorMessages.requiresReauthorization(errorMessage)
                    ) };
                }
                if (attempt < MAX_REFRESH_ATTEMPTS) {
                    await this.sleepInterruptible(refresh.StateKey, REFRESH_RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1));
                }
            }
        }
        if (this.isRefreshRevoked(refresh)) {
            return { Value: null, Failure: this.buildRevokedRefreshResult() };
        }
        return { Value: null, Failure: await this.logAndReturnRefreshFailure(
            refresh,
            'Token refresh failed after multiple attempts. Please try reconnecting.',
            true
        ) };
    }

    private isRefreshRevoked(refresh: RefreshContext): boolean {
        return this.isRevokedSince(refresh.StateKey, refresh.StartRevocationEpoch);
    }

    /** The token set after an exchange; values that the server left out stay as they were. */
    private buildRefreshedTokens(previous: OAuthTokenSet, response: OAuthTokenResponse): OAuthTokenSet {
        return {
            accessToken: response.access_token,
            tokenType: response.token_type ?? 'Bearer',
            expiresAt: this.calculateExpiresAt(response.expires_in),
            refreshToken: response.refresh_token ?? previous.refreshToken,
            scope: response.scope ?? previous.scope,
            issuer: previous.issuer,
            lastRefreshAt: Math.floor(Date.now() / 1000),
            refreshCount: previous.refreshCount + 1
        };
    }

    private buildRefreshedResult(tokens: OAuthTokenSet): TokenRefreshResult {
        return { success: true, requiresReauthorization: false, tokens };
    }

    private buildReauthorizationResult(errorMessage: string): TokenRefreshResult {
        return { success: false, errorMessage, requiresReauthorization: true };
    }

    private buildRevokedRefreshResult(): TokenRefreshResult {
        return this.buildReauthorizationResult('Credentials were revoked. Re-authorization required.');
    }

    /** Audit log: Token refreshed (T049) */
    private async logRefreshed(refresh: RefreshContext, tokens: OAuthTokenSet): Promise<void> {
        LogStatus(`[OAuth] Successfully refreshed tokens for ${refresh.ConnectionId}`);
        await GetOAuthAuditLogger().logTokenRefreshed({
            connectionId: refresh.ConnectionId,
            issuerUrl: refresh.OldTokens.issuer,
            newExpiresAt: new Date(tokens.expiresAt * 1000),
            refreshCount: tokens.refreshCount
        }, refresh.ContextUser);
    }

    private async logAndReturnRefreshFailure(
        refresh: RefreshContext,
        errorMessage: string,
        requiresReauthorization: boolean
    ): Promise<TokenRefreshResult> {
        await GetOAuthAuditLogger().logTokenRefreshFailed({
            connectionId: refresh.ConnectionId,
            issuerUrl: refresh.OldTokens.issuer,
            errorMessage,
            requiresReauthorization
        }, refresh.ContextUser);

        return { success: false, errorMessage, requiresReauthorization };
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

        const response = await SafeOAuthHttpFetch(
            tokenEndpoint,
            {
                method: 'POST',
                headers,
                body: body.toString(),
                signal: AbortSignal.timeout(TOKEN_ENDPOINT_TIMEOUT_MS)
            },
            { TimeoutMs: TOKEN_ENDPOINT_TIMEOUT_MS }
        );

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
     * Deletes both the OAuthToken metadata and the associated credential. Waits for a refresh that runs in any
     * TokenManager of this process; other server processes keep their cached token until it expires.
     *
     * @param connectionId - MCP Server Connection ID
     * @param contextUser - User context
     * @param provider - Provider of the database that holds the connection; defaults to the process-wide one
     * @throws Error if a stored record could not be read or deleted
     */
    public async RevokeCredentials(connectionId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const safeConnectionId = assertValidUuid(connectionId, 'connectionId');
        const stateKey = this.stateKey(connectionId, provider);
        this.beginRevocation(stateKey);
        try {
            // Wait for any in-flight refresh on this connection to abort or finish before deleting records
            let inFlightRefresh = this.state.RefreshLocks.get(stateKey);
            while (inFlightRefresh) {
                try {
                    await inFlightRefresh;
                } catch {
                    // Proceed with credential deletion even if the in-flight refresh rejected
                }
                const nextRefresh = this.state.RefreshLocks.get(stateKey);
                if (nextRefresh === inFlightRefresh) {
                    break;
                }
                inFlightRefresh = nextRefresh;
            }

            const md = provider ?? (new Metadata() as unknown as IMetadataProvider);
            const rv = RunView.FromMetadataProvider(md);

            const existing = await rv.RunView<{ ID: string; CredentialID: string | null }>({
                EntityName: ENTITY_OAUTH_TOKENS,
                ExtraFilter: `MCPServerConnectionID='${safeConnectionId}'`,
                Fields: ['ID', 'CredentialID'],
                ResultType: 'simple'
            }, contextUser);

            if (!existing.Success) {
                throw new Error(`Failed to read the stored OAuth token: ${existing.ErrorMessage}`);
            }
            if (existing.Results && existing.Results.length > 0) {
                const record = existing.Results[0];

                // The token record refers to the credential, so it goes first
                await this.deleteRecord(md, ENTITY_OAUTH_TOKENS, record.ID, contextUser);
                if (record.CredentialID) {
                    await this.deleteRecord(md, 'MJ: Credentials', record.CredentialID, contextUser);
                }
            }

            // Clear every user's cached copy
            this.forgetConnection(stateKey);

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
            this.endRevocation(stateKey);
        }
    }

    /** Deletes one record by ID; throws when it was not deleted. */
    private async deleteRecord(md: IMetadataProvider, entityName: string, id: string, contextUser: UserInfo): Promise<void> {
        const entity = await md.GetEntityObject<BaseEntity>(entityName, contextUser);
        const loaded = await entity.InnerLoad(CompositeKey.FromID(id)); // first-pk-ok: both callers pass ID-keyed MJ core entities
        if (!loaded || !(await entity.Delete())) {
            throw new Error(`Failed to delete ${entityName} record ${id}: ${entity.LatestResult?.CompleteMessage ?? 'not loaded'}`);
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

    /** The key of a connection in the shared state; `provider` defaults to the process-wide one. */
    private stateKey(connectionId: string, provider?: IMetadataProvider): string {
        return this.state.StateKey(connectionId, provider ?? Metadata.Provider);
    }

    /** The cache key for a connection as loaded by `contextUser`, or null when there is no user to key on. */
    private cacheKey(stateKey: string, contextUser: UserInfo | undefined): string | null {
        return UserScopedCacheKey(contextUser?.ID, stateKey);
    }

    /** Caches `tokens` for this connection and user; does nothing without a user to key on. */
    private cacheTokens(stateKey: string, contextUser: UserInfo | undefined, tokens: OAuthTokenSet): void {
        const key = this.cacheKey(stateKey, contextUser);
        if (key) {
            this.state.TokenCache.set(key, tokens);
        }
    }

    /** Drops every user's cached tokens for a connection. */
    private forgetConnection(stateKey: string): void {
        const prefix = `${stateKey}:`;
        for (const key of [...this.state.TokenCache.keys()]) {
            if (key.startsWith(prefix)) {
                this.state.TokenCache.delete(key);
            }
        }
    }

    /** Returns the current monotonic state epoch for a connection. */
    private getConnectionEpoch(stateKey: string): number {
        return this.state.ConnectionEpochs.get(stateKey) ?? 0;
    }

    /** Advances and returns the monotonic state epoch for a connection. */
    private bumpConnectionEpoch(stateKey: string): number {
        const next = this.getConnectionEpoch(stateKey) + 1;
        this.state.ConnectionEpochs.set(stateKey, next);
        return next;
    }

    /** Returns the current revocation epoch for a connection. */
    private getRevocationEpoch(stateKey: string): number {
        return this.state.RevocationEpochs.get(stateKey) ?? 0;
    }

    /** Returns true if credentials were revoked after `startRevocationEpoch` or a revocation is active. */
    private isRevokedSince(stateKey: string, startRevocationEpoch: number): boolean {
        return (
            this.getRevocationEpoch(stateKey) !== startRevocationEpoch ||
            (this.state.ActiveRevocations.get(stateKey) ?? 0) > 0
        );
    }

    /** Marks a connection as actively revoking and clears cached tokens and retry delays. */
    private beginRevocation(stateKey: string): void {
        this.state.RevocationEpochs.set(stateKey, this.getRevocationEpoch(stateKey) + 1);
        this.bumpConnectionEpoch(stateKey);
        this.state.ActiveRevocations.set(stateKey, (this.state.ActiveRevocations.get(stateKey) ?? 0) + 1);
        this.forgetConnection(stateKey);
        this.wakePendingRetries(stateKey);
    }

    /** Finalizes an active revocation, advancing the state epoch and clearing cached tokens. */
    private endRevocation(stateKey: string): void {
        const remaining = (this.state.ActiveRevocations.get(stateKey) ?? 1) - 1;
        if (remaining <= 0) {
            this.state.ActiveRevocations.delete(stateKey);
        } else {
            this.state.ActiveRevocations.set(stateKey, remaining);
        }
        this.bumpConnectionEpoch(stateKey);
        this.forgetConnection(stateKey);
    }

    /**
     * Sleep helper for retry delays that can be woken immediately when credentials are revoked.
     */
    private sleepInterruptible(stateKey: string, ms: number): Promise<void> {
        return new Promise(resolve => {
            let wakeups = this.state.RetryWakeups.get(stateKey);
            if (!wakeups) {
                wakeups = new Set();
                this.state.RetryWakeups.set(stateKey, wakeups);
            }
            const onWake = (): void => {
                clearTimeout(timer);
                wakeups?.delete(onWake);
                if (wakeups && wakeups.size === 0) {
                    this.state.RetryWakeups.delete(stateKey);
                }
                resolve();
            };
            const timer = setTimeout(onWake, ms);
            wakeups.add(onWake);
        });
    }

    /** Wakes any in-flight retry backoff delays for a connection. */
    private wakePendingRetries(stateKey: string): void {
        const wakeups = this.state.RetryWakeups.get(stateKey);
        if (!wakeups) {
            return;
        }
        for (const wake of [...wakeups]) {
            wake();
        }
    }
}
