/**
 * @fileoverview OAuth Token Management
 *
 * Handles token storage, refresh, and validation for OAuth-protected MCP connections.
 * Stores tokens via CredentialEngine for consistent encryption and audit logging.
 *
 * @module @memberjunction/ai-mcp-client/oauth/TokenManager
 */

import { Metadata, RunView, UserInfo, LogError, LogStatus, BaseEntity, CompositeKey, IMetadataProvider, IsSystemUserIdentity, IsOwnerOrSystemUser, IsAnonymousPrincipal, ImpersonationEntityPolicy } from '@memberjunction/core';
import { CredentialEngine } from '@memberjunction/credentials';
import { DescribeTokenEndpointFailure, EscapeSQLString, IsValidUUID, NormalizeUUID, UserScopedCacheKey, UUIDsEqual } from '@memberjunction/global';
import type {
    OAuthTokenSet,
    OAuthTokenResponse,
    TokenRefreshResult,
    OAuthClientRegistration
} from './types.js';
import { OAuthErrorMessages } from './ErrorMessages.js';
import { GetOAuthAuditLogger } from './OAuthAuditLogger.js';
import { ResolveOAuthStorageUser, SafeOAuthHttpFetch } from './SafeOAuthHttpFetch.js';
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
        const stateKey = this.stateKey(connectionId, provider, contextUser);
        const startRevocationEpoch = this.getRevocationEpoch(stateKey);
        try {
            const md = provider ?? (new Metadata() as unknown as IMetadataProvider);
            // System-only OAuth tables require server-resolved System user for CRUD while ownership
            // remains strictly bound to `contextUser.ID` (P0-2).
            const storageUser = await ResolveOAuthStorageUser(provider, contextUser);

            // Ensure CredentialEngine is loaded
            await CredentialEngine.Instance.Config(false, storageUser);

            const rv = RunView.FromMetadataProvider(md);

            // Check if OAuthToken record already exists
            const existing = await rv.RunView<{ ID: string; CredentialID: string | null }>({
                EntityName: ENTITY_OAUTH_TOKENS,
                ExtraFilter: `MCPServerConnectionID='${safeConnectionId}'`,
                Fields: ['ID', 'CredentialID'],
                ResultType: 'simple'
            }, storageUser);

            if (!existing.Success) {
                throw new Error(`Failed to read the stored OAuth token: ${existing.ErrorMessage}`);
            }

            // Stamp UserOAuth3LO: name and ownerUserId inside encrypted credential Values so
            // CredentialEngine enforces strict owner isolation and blocks cross-user reuse (F-05 / F-11 / P0-1).
            const ownerBoundCredentialName = this.buildOwnerBoundCredentialName(connectionId, safeUserId);
            const credentialValues: Record<string, string> = {
                accessToken: tokens.accessToken,
                ownerUserId: safeUserId,
                expiresAt: String(tokens.expiresAt),
                tokenType: tokens.tokenType || 'Bearer',
            };
            if (tokens.refreshToken) {
                credentialValues.refreshToken = tokens.refreshToken;
            }
            if (tokens.scope) {
                credentialValues.scope = tokens.scope;
            }

            const existingRecord = existing.Results && existing.Results.length > 0 ? existing.Results[0] : null;
            const credentialId = await this.persistOwnerBoundCredential(
                connectionId,
                ownerBoundCredentialName,
                credentialValues,
                tokens,
                existingRecord?.CredentialID ?? null,
                contextUser,
                storageUser,
                md,
                provider
            );

            if (existingRecord) {
                // Only update the shared MJ: O Auth Tokens row when it is unlinked or already points
                // to this caller's own credential. Never overwrite another user's CredentialID or
                // expiry metadata on a shared connection — LoadTokens resolves each caller's own
                // UserOAuth3LO:MCP:<conn>:<user> credential first (P1-9).
                const canUpdateSharedRow =
                    !existingRecord.CredentialID || UUIDsEqual(existingRecord.CredentialID, credentialId);
                if (canUpdateSharedRow) {
                    const entity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_TOKENS, storageUser);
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
                }
            } else {
                // Create new OAuthToken record
                const entity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_TOKENS, storageUser);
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

            // Advance this user's connection epoch and clear this user's cached copy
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
     * Uses `StoreUserDelegatedCredential` on the default provider when available (falling back to
     * `storageUser`-backed `updateCredential`/`storeCredential` if the acting UI user lacks direct
     * write permissions on `MJ: Credentials`), and NEVER overwrites another user's existing credential.
     */
    private async persistOwnerBoundCredential(
        connectionId: string,
        ownerBoundCredentialName: string,
        credentialValues: Record<string, string>,
        tokens: OAuthTokenSet,
        existingCredentialId: string | null,
        contextUser: UserInfo,
        storageUser: UserInfo,
        md: IMetadataProvider,
        provider?: IMetadataProvider
    ): Promise<string> {
        if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser) || this.isImpersonated(contextUser)) {
            throw new Error('Authenticated, non-anonymous, non-impersonated user context is required to store MCP OAuth credentials.');
        }

        const engine = CredentialEngine.Instance;
        if (!provider && typeof engine.StoreUserDelegatedCredential === 'function') {
            try {
                // P0-B: Do NOT stamp short-lived access-token `expiresAt` as `MJ: Credentials.ExpiresAt`
                // (which causes CredentialEngine to hard-block reads after first access-token expiry and
                // brick refresh_token loading). Token expiry is tracked in OAuthToken.ExpiresAt and
                // enforced by TokenManager.IsTokenSetValid.
                const stored = await engine.StoreUserDelegatedCredential(
                    {
                        ownerUserId: contextUser.ID,
                        principalEmail: contextUser.Email ?? '',
                        providerName: `MCP:${connectionId.trim().toLowerCase()}`,
                        accessToken: tokens.accessToken,
                        refreshToken: tokens.refreshToken,
                        tokenType: tokens.tokenType,
                        scope: tokens.scope,
                        tokenExpiresAt: String(tokens.expiresAt),
                        credentialTypeName: CREDENTIAL_TYPE_MCP_OAUTH,
                    },
                    contextUser
                );
                return stored.ID;
            } catch (error) {
                if (this.isSecurityRefusalError(error) || storageUser === contextUser) {
                    throw error;
                }
                // Non-owner/UI user may lack direct DB write permission on MJ: Credentials; fall back
                // to persisting the exact same owner-bound UserOAuth3LO credential under System user.
            }
        }

        const ownExistingId = await this.resolveOwnExistingCredentialId(
            ownerBoundCredentialName,
            existingCredentialId,
            contextUser,
            storageUser,
            md
        );
        if (ownExistingId) {
            if (typeof engine.UpdateCredential === 'function') {
                await engine.UpdateCredential(
                    ownExistingId,
                    credentialValues,
                    storageUser,
                    provider ? { provider } : undefined
                );
            } else {
                await engine.updateCredential(
                    ownExistingId,
                    credentialValues,
                    storageUser
                );
            }
            await this.clearCredentialExpiresAt(md, ownExistingId, storageUser, provider);
            return ownExistingId;
        }

        // P0-B: Leave ExpiresAt null/omitted on the credential entity so refresh tokens stay decryptable.
        const credential = await engine.storeCredential(
            CREDENTIAL_TYPE_MCP_OAUTH,
            ownerBoundCredentialName,
            credentialValues,
            {
                description: `Per-user OAuth tokens for MCP server connection ${connectionId}`,
                isDefault: false,
                ...(provider ? { provider } : {}),
            },
            storageUser
        );
        return credential.ID;
    }

    /** Returns true when `contextUser` is operating under an impersonation session. */
    private isImpersonated(contextUser: UserInfo | null | undefined): boolean {
        if (!contextUser) {
            return false;
        }
        return Boolean(contextUser.ImpersonationContext) || ImpersonationEntityPolicy.Instance.IsImpersonated(contextUser);
    }

    /**
     * Identifies security refusal errors from CredentialEngine (owner mismatch, access denied,
     * anonymous or impersonated caller) that MUST NEVER be swallowed into a System-user fallback.
     */
    private isSecurityRefusalError(error: unknown): boolean {
        if (!(error instanceof Error)) {
            return false;
        }
        if (
            error.name === 'CredentialOwnerMismatchError' ||
            error.name === 'CredentialAccessDeniedError'
        ) {
            return true;
        }
        return /impersonat|anonymous/i.test(error.message);
    }

    /**
     * Clears any legacy short-lived `ExpiresAt` previously stamped on an existing owner-bound
     * `MJ: Credentials` row so CredentialEngine never hard-blocks refresh-token reads (P0-B).
     */
    private async clearCredentialExpiresAt(
        md: IMetadataProvider,
        credentialId: string,
        storageUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        try {
            const entity = await md.GetEntityObject<BaseEntity>('MJ: Credentials', storageUser);
            const loaded = await entity.InnerLoad(CompositeKey.FromID(credentialId)); // first-pk-ok: MJ: Credentials is an ID-keyed MJ core entity
            if (!loaded) {
                return;
            }
            const currentExpiresAt = typeof entity.Get === 'function' ? entity.Get('ExpiresAt') : undefined;
            if (currentExpiresAt === null || currentExpiresAt === undefined) {
                return;
            }
            entity.Set('ExpiresAt', null);
            const saved = await entity.Save();
            if (saved && !provider && typeof CredentialEngine.Instance.Config === 'function') {
                await CredentialEngine.Instance.Config(true, storageUser);
            }
        } catch {
            // Best-effort legacy ExpiresAt cleanup; resolveCallerCredential also passes expirationPolicy: 'warn'.
        }
    }

    /**
     * Resolves an existing credential ID ONLY if it is owned by `contextUser` — preventing User B
     * from overwriting User A's credential when both users authorize the same MCP connection.
     */
    private async resolveOwnExistingCredentialId(
        ownerBoundCredentialName: string,
        existingRecordCredentialId: string | null,
        contextUser: UserInfo,
        storageUser: UserInfo,
        md: IMetadataProvider
    ): Promise<string | null> {
        const rv = RunView.FromMetadataProvider(md);
        const byName = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Credentials',
            ExtraFilter: `Name='${EscapeSQLString(ownerBoundCredentialName)}'`,
            Fields: ['ID'],
            ResultType: 'simple',
        }, storageUser);
        if (byName.Success && byName.Results && byName.Results.length > 0) {
            return byName.Results[0].ID;
        }

        if (!existingRecordCredentialId) {
            return null;
        }

        try {
            const resolved = await CredentialEngine.Instance.getCredential<{ ownerUserId?: string }>(
                ownerBoundCredentialName,
                {
                    contextUser,
                    credentialId: existingRecordCredentialId,
                    subsystem: 'MCPClient',
                    expirationPolicy: 'warn',
                }
            );
            const storedOwner = resolved.values.ownerUserId?.trim();
            if (storedOwner && UUIDsEqual(storedOwner, contextUser.ID)) {
                return existingRecordCredentialId;
            }
            if (!storedOwner && IsSystemUserIdentity(contextUser)) {
                return existingRecordCredentialId;
            }
        } catch {
            // Credential belongs to a different user or cannot be read by contextUser — create a new per-user row.
        }
        return null;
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
        const stateKey = this.stateKey(connectionId, provider, contextUser);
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
        const stateKey = this.stateKey(connectionId, provider, contextUser);
        if ((this.state.ActiveRevocations.get(stateKey) ?? 0) > 0) {
            return { Tokens: null, ReadFailed: false };
        }

        const startEpoch = this.getConnectionEpoch(stateKey);
        const startRevocationEpoch = this.getRevocationEpoch(stateKey);

        try {
            const md = provider ?? Metadata.Provider;
            const storageUser = await ResolveOAuthStorageUser(provider, contextUser);

            // Ensure CredentialEngine is loaded under System storage user
            await CredentialEngine.Instance.Config(false, storageUser);

            const rv = RunView.FromMetadataProvider(md);

            // Load OAuthToken metadata under System storage user (UI role has no direct read on MJ: O Auth Tokens)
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
            }, storageUser);

            if (!result.Success) {
                throw new Error(result.ErrorMessage);
            }

            const record = result.Results && result.Results.length > 0 ? result.Results[0] : null;
            const ownerBoundName = this.buildOwnerBoundCredentialName(connectionId, contextUser?.ID);

            const resolvedCredential = await this.resolveCallerCredential(
                ownerBoundName,
                record?.CredentialID ?? null,
                contextUser
            );
            if (!resolvedCredential) {
                if (!record?.CredentialID) {
                    LogStatus(`[OAuth] No credential linked for connection ${connectionId}`);
                }
                return { Tokens: null, ReadFailed: false };
            }

            // Fail-closed owner verification (P0-1): non-system users MUST have an explicit ownerUserId
            // matching contextUser.ID; any mismatched ownerUserId is refused for all callers.
            const ownerUserId = resolvedCredential.values.ownerUserId?.trim();
            const isSystem = IsSystemUserIdentity(contextUser);
            if (!ownerUserId) {
                if (!isSystem) {
                    LogError(`[OAuth] Refused token access missing ownerUserId binding for connection ${connectionId}`);
                    return { Tokens: null, ReadFailed: false };
                }
            } else if (!contextUser?.ID || !UUIDsEqual(ownerUserId, contextUser.ID)) {
                LogError(`[OAuth] Refused cross-user token access for connection ${connectionId}`);
                return { Tokens: null, ReadFailed: false };
            }

            if (IsAnonymousPrincipal(contextUser) || this.isImpersonated(contextUser)) {
                LogError(`[OAuth] Refused token access for anonymous or impersonated principal on connection ${connectionId}`);
                return { Tokens: null, ReadFailed: false };
            }

            if (this.isRevokedSince(stateKey, startRevocationEpoch)) {
                return { Tokens: null, ReadFailed: false };
            }

            const resolvedCredId = resolvedCredential.credential?.ID;
            const matchesTokenRow = Boolean(
                record && (!resolvedCredId || !record.CredentialID || UUIDsEqual(resolvedCredId, record.CredentialID))
            );
            const valuesExpiresAt = this.parseOptionalExpiry(resolvedCredential.values.expiresAt);
            const resolvedExpiresAt = matchesTokenRow && record?.ExpiresAt
                ? new Date(record.ExpiresAt)
                : valuesExpiresAt
                    ?? (resolvedCredential.expiresAt ? new Date(resolvedCredential.expiresAt) : new Date(0));

            const tokens: OAuthTokenSet = {
                accessToken: resolvedCredential.values.accessToken,
                tokenType: (matchesTokenRow ? record?.TokenType : resolvedCredential.values.tokenType) ?? 'Bearer',
                expiresAt: Math.floor(resolvedExpiresAt.getTime() / 1000),
                refreshToken: resolvedCredential.values.refreshToken || undefined,
                scope: (matchesTokenRow ? record?.Scope : resolvedCredential.values.scope) || undefined,
                issuer: record?.IssuerURL ?? '',
                lastRefreshAt: matchesTokenRow && record?.LastRefreshAt
                    ? Math.floor(new Date(record.LastRefreshAt).getTime() / 1000)
                    : undefined,
                refreshCount: matchesTokenRow ? (record?.RefreshCount ?? 0) : 0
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

    /** Parses an optional expiresAt string stored inside credential Values (Unix seconds, ms, or ISO). */
    private parseOptionalExpiry(raw: string | undefined): Date | null {
        if (!raw) {
            return null;
        }
        const numeric = Number(raw);
        if (Number.isFinite(numeric) && numeric > 0) {
            const msThreshold = 1_000_000_000_000; // Epoch ms threshold (~year 2001) distinguishing seconds vs ms
            return new Date(numeric < msThreshold ? numeric * 1000 : numeric);
        }
        const parsed = new Date(raw);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }

    /**
     * Resolves the caller's own owner-bound credential from CredentialEngine. Prefers lookup by
     * owner-scoped name (`UserOAuth3LO:MCP:<conn>:<userId>`) so multi-user connections never break
     * when another user updates the single `OAuthToken` row; falls back to `recordCredentialId`
     * when name lookup misses (e.g., mocked tests keyed by credentialId). Passes
     * `expirationPolicy: 'warn'` so an expired access token still decrypts `refreshToken` for
     * refresh (while TokenManager enforces `tokens.expiresAt` itself). Returns `null` on missing
     * credentials or cross-user ownership mismatches (never surfacing them as transient DB errors).
     */
    private async resolveCallerCredential(
        ownerBoundName: string,
        recordCredentialId: string | null,
        contextUser: UserInfo
    ): Promise<{
        credential?: { ID: string } | null;
        expiresAt?: Date | null;
        values: {
            accessToken: string;
            refreshToken?: string;
            ownerUserId?: string;
            tokenType?: string;
            scope?: string;
            expiresAt?: string;
        };
    } | null> {
        const isNotFoundOrOwnershipError = (err: unknown): boolean => {
            if (!(err instanceof Error)) {
                return false;
            }
            return (
                err.name === 'CredentialNotFoundError' ||
                err.name === 'CredentialOwnerMismatchError' ||
                err.name === 'CredentialAccessDeniedError' ||
                /not found|owner mismatch/i.test(err.message)
            );
        };

        try {
            return await CredentialEngine.Instance.getCredential<{
                accessToken: string;
                refreshToken?: string;
                ownerUserId?: string;
                tokenType?: string;
                scope?: string;
                expiresAt?: string;
            }>(ownerBoundName, {
                contextUser,
                subsystem: 'MCPClient',
                expirationPolicy: 'warn',
            });
        } catch (err) {
            if (!isNotFoundOrOwnershipError(err)) {
                throw err;
            }
        }

        if (!recordCredentialId) {
            return null;
        }

        try {
            return await CredentialEngine.Instance.getCredential<{
                accessToken: string;
                refreshToken?: string;
                ownerUserId?: string;
                tokenType?: string;
                scope?: string;
                expiresAt?: string;
            }>(ownerBoundName, {
                contextUser,
                credentialId: recordCredentialId,
                subsystem: 'MCPClient',
                expirationPolicy: 'warn',
            });
        } catch (err) {
            if (isNotFoundOrOwnershipError(err)) {
                return null;
            }
            throw err;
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
        const stateKey = this.stateKey(connectionId, provider, contextUser);
        if ((this.state.ActiveRevocations.get(stateKey) ?? 0) > 0) {
            return this.buildRevokedRefreshResult();
        }

        // Check for existing refresh operation (isolated per user via stateKey)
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

    /** Performs token refresh under the per-user connection lock. A revocation ends the refresh at once. */
    private async performRefresh(
        connectionId: string,
        currentTokens: OAuthTokenSet,
        clientRegistration: OAuthClientRegistration,
        tokenEndpoint: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<TokenRefreshResult> {
        const stateKey = this.stateKey(connectionId, provider, contextUser);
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
        const stateKey = this.stateKey(connectionId, provider, contextUser);
        this.beginRevocation(stateKey);
        try {
            // Wait for any in-flight refresh for this user+connection to abort or finish before deleting records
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
            const storageUser = await ResolveOAuthStorageUser(provider, contextUser);
            const rv = RunView.FromMetadataProvider(md);

            const existing = await rv.RunView<{ ID: string; CredentialID: string | null }>({
                EntityName: ENTITY_OAUTH_TOKENS,
                ExtraFilter: `MCPServerConnectionID='${safeConnectionId}'`,
                Fields: ['ID', 'CredentialID'],
                ResultType: 'simple'
            }, storageUser);

            if (!existing.Success) {
                throw new Error(`Failed to read the stored OAuth token: ${existing.ErrorMessage}`);
            }

            const ownerBoundCredentialName = this.buildOwnerBoundCredentialName(connectionId, contextUser?.ID);
            const record = existing.Results && existing.Results.length > 0 ? existing.Results[0] : null;
            const ownExistingId = await this.resolveOwnExistingCredentialId(
                ownerBoundCredentialName,
                record?.CredentialID ?? null,
                contextUser,
                storageUser,
                md
            );

            const ownsSharedTokenRow = Boolean(
                record?.CredentialID && ownExistingId && UUIDsEqual(record.CredentialID, ownExistingId)
            );
            const canDeleteUnlinkedSharedRow = Boolean(
                record && !record.CredentialID && IsOwnerOrSystemUser(contextUser) && !this.isImpersonated(contextUser)
            );

            if (record && (ownsSharedTokenRow || canDeleteUnlinkedSharedRow)) {
                // The shared OAuthToken row points to this caller's own credential (or is unlinked and caller
                // is Owner/System): delete the token row first to satisfy the FK to MJ: Credentials.
                await this.deleteRecord(md, ENTITY_OAUTH_TOKENS, record.ID, storageUser);
            }
            if (ownExistingId) {
                // ALWAYS delete the caller's own per-user credential, even when the shared token row
                // belongs to another user or is unlinked (P1-9).
                await this.deleteRecord(md, 'MJ: Credentials', ownExistingId, storageUser);
            }

            // Clear this user's cached copy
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

    /**
     * The per-user key of a connection in shared process state (`RefreshLocks`, epochs, cache).
     * Incorporates normalized `contextUser.ID` (or `'__system__'` ONLY for explicit System identity)
     * so concurrent refreshes or revocations for User A NEVER collide with or leak to User B (P0-1).
     */
    private stateKey(connectionId: string, provider?: IMetadataProvider, contextUser?: UserInfo): string {
        const baseKey = this.state.StateKey(connectionId, provider ?? Metadata.Provider);
        const rawUserId = contextUser?.ID?.trim();
        if (rawUserId) {
            return `${baseKey}|user:${NormalizeUUID(rawUserId)}`;
        }
        if (contextUser && IsSystemUserIdentity(contextUser)) {
            return `${baseKey}|user:__system__`;
        }
        throw new Error('User context with a valid ID is required for MCP OAuth token operations.');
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
