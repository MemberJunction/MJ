/**
 * @fileoverview OAuth 2.0 Authorization Server Metadata Discovery (RFC 8414)
 *
 * Discovers and caches authorization server metadata from well-known endpoints.
 * Supports both OAuth 2.0 and OpenID Connect discovery endpoints.
 *
 * @module @memberjunction/ai-mcp-client/oauth/AuthServerDiscovery
 */

import { Metadata, RunView, UserInfo, LogError, LogStatus, BaseEntity, CompositeKey, IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import type { AuthServerMetadata, CachedAuthServerMetadata } from './types.js';
import { ResolveOAuthStorageUser, SafeOAuthHttpFetch, ValidateMCPOAuthEndpointUrl } from './SafeOAuthHttpFetch.js';

/** Entity name for OAuth auth server metadata cache */
const ENTITY_OAUTH_METADATA_CACHE = 'MJ: O Auth Auth Server Metadata Cache';

/**
 * Discovers and caches OAuth 2.0 authorization server metadata.
 *
 * Implements RFC 8414 metadata discovery with fallback to OpenID Connect
 * discovery endpoint for maximum compatibility.
 *
 * Features:
 * - Automatic endpoint discovery
 * - Database-backed caching with configurable TTL
 * - Fallback from OAuth to OIDC discovery
 * - Validation of required metadata fields
 *
 * @example
 * ```typescript
 * const discovery = new AuthServerDiscovery();
 *
 * // Get metadata (from cache or fetch)
 * const metadata = await discovery.getMetadata(
 *     'https://auth.example.com',
 *     contextUser,
 *     { cacheTTLMinutes: 1440 } // 24 hours
 * );
 *
 * console.log('Authorization endpoint:', metadata.authorization_endpoint);
 * console.log('Token endpoint:', metadata.token_endpoint);
 * console.log('Supports DCR:', !!metadata.registration_endpoint);
 * ```
 */
export class AuthServerDiscovery {
    /** Default cache TTL in minutes (24 hours) */
    private static readonly DEFAULT_CACHE_TTL_MINUTES = 1440;

    /** In-memory cache for faster repeated access */
    private readonly memoryCache: Map<string, CachedAuthServerMetadata> = new Map();

    /** Monotonic per-issuer invalidation generation counter */
    private readonly invalidationGenerations: Map<string, number> = new Map();

    /** Count of active invalidation operations per issuer */
    private readonly activeInvalidations: Map<string, number> = new Map();

    /** In-flight database cache save promises per issuer */
    private readonly pendingDbSaves: Map<string, Set<Promise<void>>> = new Map();

    /**
     * Gets authorization server metadata for an issuer URL.
     *
     * First checks in-memory cache, then database cache, finally fetches
     * from the authorization server if not cached or expired.
     *
     * @param issuerUrl - The authorization server's issuer URL
     * @param contextUser - User context for database operations
     * @param options - Optional configuration
     * @returns Authorization server metadata
     * @throws Error if metadata cannot be discovered
     */
    public async GetMetadata(
        issuerUrl: string,
        contextUser: UserInfo,
        options?: { cacheTTLMinutes?: number }
    ): Promise<AuthServerMetadata> {
        const cacheTTLMinutes = options?.cacheTTLMinutes ?? AuthServerDiscovery.DEFAULT_CACHE_TTL_MINUTES;

        // Normalize issuer URL (remove trailing slash)
        const normalizedIssuer = issuerUrl.replace(/\/$/, '');

        // Capture invalidation state before checking caches or fetching
        const startGeneration = this.getInvalidationGeneration(normalizedIssuer);
        const invalidationActiveAtStart = this.isInvalidationActive(normalizedIssuer);

        // Check in-memory cache first
        if (!invalidationActiveAtStart) {
            const memoryCached = this.memoryCache.get(normalizedIssuer);
            if (memoryCached && new Date() < memoryCached.expiresAt) {
                LogStatus(`[OAuth] Using in-memory cached metadata for ${normalizedIssuer}`);
                return memoryCached.metadata;
            }
        }

        // Check database cache
        if (!invalidationActiveAtStart && this.canPopulateCache(normalizedIssuer, startGeneration)) {
            const dbCached = await this.loadFromDatabase(normalizedIssuer, contextUser);
            if (dbCached && new Date() < dbCached.expiresAt) {
                if (this.canPopulateCache(normalizedIssuer, startGeneration)) {
                    this.memoryCache.set(normalizedIssuer, dbCached);
                }
                LogStatus(`[OAuth] Using database cached metadata for ${normalizedIssuer}`);
                return dbCached.metadata;
            }
        }

        // Fetch fresh metadata
        const metadata = await this.fetchMetadata(normalizedIssuer);

        // Calculate expiration
        const now = new Date();
        const expiresAt = new Date(now.getTime() + cacheTTLMinutes * 60 * 1000);

        // Persist to database and memory cache only if no invalidation occurred since this lookup started
        if (this.canPopulateCache(normalizedIssuer, startGeneration)) {
            await this.saveToDatabase(normalizedIssuer, metadata, now, expiresAt, contextUser, undefined, startGeneration);

            if (this.canPopulateCache(normalizedIssuer, startGeneration)) {
                const cached: CachedAuthServerMetadata = {
                    metadata,
                    cachedAt: now,
                    expiresAt
                };
                this.memoryCache.set(normalizedIssuer, cached);
            }
        }

        LogStatus(`[OAuth] Fetched and cached metadata for ${normalizedIssuer}`);
        return metadata;
    }

    /** @deprecated Use {@link GetMetadata}. */
    public async getMetadata(
        issuerUrl: string,
        contextUser: UserInfo,
        options?: { cacheTTLMinutes?: number }
    ): Promise<AuthServerMetadata> {
        return this.GetMetadata(issuerUrl, contextUser, options);
    }

    /**
     * Invalidates cached metadata for an issuer.
     *
     * Call this when you need to force a refresh of the metadata,
     * such as after a configuration change or error.
     *
     * @param issuerUrl - The authorization server's issuer URL
     * @param contextUser - User context for database operations
     */
    public async InvalidateCache(issuerUrl: string, contextUser: UserInfo): Promise<void> {
        const normalizedIssuer = issuerUrl.replace(/\/$/, '');

        this.bumpInvalidationGeneration(normalizedIssuer);
        this.activeInvalidations.set(normalizedIssuer, (this.activeInvalidations.get(normalizedIssuer) ?? 0) + 1);

        try {
            // Wait for any in-flight DB cache writes to complete before deleting the DB row
            const inFlightSaves = this.pendingDbSaves.get(normalizedIssuer);
            if (inFlightSaves && inFlightSaves.size > 0) {
                await Promise.allSettled([...inFlightSaves]);
            }

            // Delete from database before clearing memoryCache
            await this.deleteFromDatabase(normalizedIssuer, contextUser);
        } finally {
            // Clear memoryCache after DB deletion and advance generation to block late cache writes
            this.memoryCache.delete(normalizedIssuer);
            this.bumpInvalidationGeneration(normalizedIssuer);

            const remaining = (this.activeInvalidations.get(normalizedIssuer) ?? 1) - 1;
            if (remaining <= 0) {
                this.activeInvalidations.delete(normalizedIssuer);
            } else {
                this.activeInvalidations.set(normalizedIssuer, remaining);
            }
        }

        LogStatus(`[OAuth] Invalidated cached metadata for ${normalizedIssuer}`);
    }

    /** @deprecated Use {@link InvalidateCache}. */
    public async invalidateCache(issuerUrl: string, contextUser: UserInfo): Promise<void> {
        return this.InvalidateCache(issuerUrl, contextUser);
    }

    /**
     * Checks if an authorization server supports DCR.
     *
     * @param issuerUrl - The authorization server's issuer URL
     * @param contextUser - User context for database operations
     * @returns true if DCR is supported
     */
    public async SupportsDCR(issuerUrl: string, contextUser: UserInfo): Promise<boolean> {
        try {
            const metadata = await this.GetMetadata(issuerUrl, contextUser);
            return !!metadata.registration_endpoint;
        } catch {
            return false;
        }
    }

    /** @deprecated Use {@link SupportsDCR}. */
    public async supportsDCR(issuerUrl: string, contextUser: UserInfo): Promise<boolean> {
        return this.SupportsDCR(issuerUrl, contextUser);
    }

    /**
     * Checks if an authorization server supports PKCE with S256.
     *
     * @param issuerUrl - The authorization server's issuer URL
     * @param contextUser - User context for database operations
     * @returns true if S256 PKCE is supported (or if not explicitly listed, assume supported)
     */
    public async SupportsPKCE(issuerUrl: string, contextUser: UserInfo): Promise<boolean> {
        try {
            const metadata = await this.GetMetadata(issuerUrl, contextUser);
            // If code_challenge_methods_supported is not listed, many servers still support PKCE
            // If listed, check for S256
            if (!metadata.code_challenge_methods_supported) {
                return true; // Assume supported if not explicitly listed
            }
            return metadata.code_challenge_methods_supported.includes('S256');
        } catch {
            return false;
        }
    }

    /** @deprecated Use {@link SupportsPKCE}. */
    public async supportsPKCE(issuerUrl: string, contextUser: UserInfo): Promise<boolean> {
        return this.SupportsPKCE(issuerUrl, contextUser);
    }

    /**
     * Fetches metadata from the authorization server.
     *
     * Tries OAuth 2.0 discovery first, then falls back to OIDC discovery.
     *
     * @param issuerUrl - The normalized issuer URL
     * @returns Authorization server metadata
     * @throws Error if metadata cannot be fetched
     */
    private async fetchMetadata(issuerUrl: string): Promise<AuthServerMetadata> {
        // Try OAuth 2.0 discovery endpoint first (RFC 8414)
        const oauthUrl = `${issuerUrl}/.well-known/oauth-authorization-server`;
        try {
            const metadata = await this.fetchFromEndpoint(oauthUrl, issuerUrl);
            if (metadata) {
                return metadata;
            }
        } catch (error) {
            LogStatus(`[OAuth] OAuth discovery failed for ${issuerUrl}, trying OIDC...`);
        }

        // Fallback to OpenID Connect discovery
        const oidcUrl = `${issuerUrl}/.well-known/openid-configuration`;
        try {
            const metadata = await this.fetchFromEndpoint(oidcUrl, issuerUrl);
            if (metadata) {
                return metadata;
            }
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            LogError(`[OAuth] OIDC discovery also failed for ${issuerUrl}: ${errorMsg}`);
        }

        throw new Error(
            `Failed to discover authorization server metadata for ${issuerUrl}. ` +
            `Neither OAuth 2.0 nor OpenID Connect discovery endpoints responded.`
        );
    }

    /**
     * Fetches and validates metadata from a specific endpoint.
     *
     * @param url - The discovery endpoint URL
     * @param expectedIssuer - Normalized issuer URL requested by the client (RFC 8414 §3.3)
     * @returns Validated metadata or null if invalid
     */
    private async fetchFromEndpoint(url: string, expectedIssuer: string): Promise<AuthServerMetadata | null> {
        const response = await SafeOAuthHttpFetch(url, {
            method: 'GET',
            headers: {
                'Accept': 'application/json'
            }
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();

        // Validate required fields and RFC 8414 §3.3 issuer equality
        if (!this.validateMetadata(data, expectedIssuer)) {
            LogError(`[OAuth] Invalid metadata from ${url}: failed required fields or RFC 8414 §3.3 issuer validation`);
            return null;
        }

        return data as AuthServerMetadata;
    }

    /**
     * Validates that metadata contains all required fields and satisfies RFC 8414 §3.3 issuer equality.
     *
     * @param data - The metadata object to validate
     * @param expectedIssuer - Normalized issuer identifier used to construct the well-known URL
     * @returns true if valid
     */
    private validateMetadata(data: Record<string, unknown>, expectedIssuer: string): boolean {
        const required = ['issuer', 'authorization_endpoint', 'token_endpoint', 'response_types_supported'];

        for (const field of required) {
            if (!data[field]) {
                LogError(`[OAuth] Missing required metadata field: ${field}`);
                return false;
            }
        }

        // RFC 8414 §3.3: returned issuer MUST match the issuer identifier used to fetch metadata
        if (typeof data['issuer'] !== 'string') {
            return false;
        }
        const normalizedReturnedIssuer = data['issuer'].replace(/\/$/, '');
        const normalizedExpectedIssuer = expectedIssuer.replace(/\/$/, '');
        if (normalizedReturnedIssuer !== normalizedExpectedIssuer) {
            LogError(`[OAuth] RFC 8414 §3.3 issuer mismatch: expected '${normalizedExpectedIssuer}', received '${normalizedReturnedIssuer}'`);
            return false;
        }

        // Validate endpoints are SSRF-safe URLs
        if (typeof data['authorization_endpoint'] !== 'string' || ValidateMCPOAuthEndpointUrl(data['authorization_endpoint'], 'authorization_endpoint') !== null) {
            return false;
        }
        if (typeof data['token_endpoint'] !== 'string' || ValidateMCPOAuthEndpointUrl(data['token_endpoint'], 'token_endpoint') !== null) {
            return false;
        }
        if (
            data['registration_endpoint'] !== undefined &&
            (typeof data['registration_endpoint'] !== 'string' ||
                ValidateMCPOAuthEndpointUrl(data['registration_endpoint'], 'registration_endpoint') !== null)
        ) {
            return false;
        }

        // Validate response_types_supported is an array
        if (!Array.isArray(data['response_types_supported'])) {
            return false;
        }

        return true;
    }

    /**
     * Loads cached metadata from database.
     *
     * @param issuerUrl - The issuer URL to look up
     * @param contextUser - User context
     * @returns Cached metadata or null if not found
     */
    private async loadFromDatabase(
        issuerUrl: string,
        contextUser: UserInfo
    ): Promise<CachedAuthServerMetadata | null> {
        try {
            const storageUser = await ResolveOAuthStorageUser(undefined, contextUser);
            const rv = new RunView();
            const result = await rv.RunView<{
                MetadataJSON: string;
                CachedAt: Date;
                ExpiresAt: Date;
            }>({
                EntityName: ENTITY_OAUTH_METADATA_CACHE,
                ExtraFilter: `IssuerURL='${EscapeSQLString(issuerUrl)}'`,
                Fields: ['MetadataJSON', 'CachedAt', 'ExpiresAt'],
                ResultType: 'simple'
            }, storageUser);

            if (!result.Success || !result.Results || result.Results.length === 0) {
                return null;
            }

            const record = result.Results[0];
            const metadata = JSON.parse(record.MetadataJSON) as AuthServerMetadata;

            return {
                metadata,
                cachedAt: new Date(record.CachedAt),
                expiresAt: new Date(record.ExpiresAt)
            };
        } catch (error) {
            LogError(`[OAuth] Failed to load cached metadata: ${error}`);
            return null;
        }
    }

    /**
     * Saves metadata to database cache.
     *
     * @param issuerUrl - The issuer URL
     * @param metadata - The metadata to cache
     * @param cachedAt - When the metadata was cached
     * @param expiresAt - When the cache expires
     * @param contextUser - User context
     */
    private async saveToDatabase(
        issuerUrl: string,
        metadata: AuthServerMetadata,
        cachedAt: Date,
        expiresAt: Date,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
        expectedGeneration?: number
    ): Promise<void> {
        const writeTask = (async () => {
            try {
                if (expectedGeneration !== undefined && !this.canPopulateCache(issuerUrl, expectedGeneration)) {
                    return;
                }

                const md = provider ?? (new Metadata() as unknown as IMetadataProvider);
                const storageUser = await ResolveOAuthStorageUser(provider, contextUser);
                const rv = RunView.FromMetadataProvider(md);

                // Check if record exists
                const existing = await rv.RunView<{ ID: string }>({
                    EntityName: ENTITY_OAUTH_METADATA_CACHE,
                    ExtraFilter: `IssuerURL='${EscapeSQLString(issuerUrl)}'`,
                    Fields: ['ID'],
                    ResultType: 'simple'
                }, storageUser);

                if (expectedGeneration !== undefined && !this.canPopulateCache(issuerUrl, expectedGeneration)) {
                    return;
                }

                // Use dynamic entity to work with new entities that might not have generated classes yet
                const entity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_METADATA_CACHE, storageUser);

                if (existing.Success && existing.Results && existing.Results.length > 0) {
                    // Update existing record
                    const compositeKey = CompositeKey.FromID(existing.Results[0].ID); // first-pk-ok: ENTITY_OAUTH_METADATA_CACHE is the ID-keyed MJ core entity MJ: O Auth Auth Server Metadata Cache
                    await entity.InnerLoad(compositeKey);
                } else {
                    // Create new record
                    entity.NewRecord();
                    entity.Set('IssuerURL', issuerUrl);
                }

                if (expectedGeneration !== undefined && !this.canPopulateCache(issuerUrl, expectedGeneration)) {
                    return;
                }

                // Set fields using BaseEntity.Set() method
                entity.Set('AuthorizationEndpoint', metadata.authorization_endpoint);
                entity.Set('TokenEndpoint', metadata.token_endpoint);
                entity.Set('RegistrationEndpoint', metadata.registration_endpoint ?? null);
                entity.Set('RevocationEndpoint', metadata.revocation_endpoint ?? null);
                entity.Set('JwksURI', metadata.jwks_uri ?? null);
                entity.Set('ScopesSupported', metadata.scopes_supported ? JSON.stringify(metadata.scopes_supported) : null);
                entity.Set('ResponseTypesSupported', JSON.stringify(metadata.response_types_supported));
                entity.Set('GrantTypesSupported', metadata.grant_types_supported ? JSON.stringify(metadata.grant_types_supported) : null);
                entity.Set('TokenEndpointAuthMethods', metadata.token_endpoint_auth_methods_supported
                    ? JSON.stringify(metadata.token_endpoint_auth_methods_supported)
                    : null);
                entity.Set('CodeChallengeMethodsSupported', metadata.code_challenge_methods_supported
                    ? JSON.stringify(metadata.code_challenge_methods_supported)
                    : null);
                entity.Set('MetadataJSON', JSON.stringify(metadata));
                entity.Set('CachedAt', cachedAt);
                entity.Set('ExpiresAt', expiresAt);

                await entity.Save();
            } catch (error) {
                // Log but don't throw - caching failure shouldn't break the flow
                LogError(`[OAuth] Failed to cache metadata: ${error}`);
            }
        })();

        let saves = this.pendingDbSaves.get(issuerUrl);
        if (!saves) {
            saves = new Set();
            this.pendingDbSaves.set(issuerUrl, saves);
        }
        saves.add(writeTask);

        try {
            await writeTask;
        } finally {
            saves.delete(writeTask);
            if (saves.size === 0) {
                this.pendingDbSaves.delete(issuerUrl);
            }
        }
    }

    /** Returns the current invalidation generation for a normalized issuer URL. */
    private getInvalidationGeneration(normalizedIssuer: string): number {
        return this.invalidationGenerations.get(normalizedIssuer) ?? 0;
    }

    /** Advances and returns the invalidation generation for a normalized issuer URL. */
    private bumpInvalidationGeneration(normalizedIssuer: string): number {
        const next = this.getInvalidationGeneration(normalizedIssuer) + 1;
        this.invalidationGenerations.set(normalizedIssuer, next);
        return next;
    }

    /** Returns true while an invalidation is in progress for a normalized issuer URL. */
    private isInvalidationActive(normalizedIssuer: string): boolean {
        return (this.activeInvalidations.get(normalizedIssuer) ?? 0) > 0;
    }

    /** Returns true when no invalidation is active and the generation matches `expectedGeneration`. */
    private canPopulateCache(normalizedIssuer: string, expectedGeneration: number): boolean {
        return !this.isInvalidationActive(normalizedIssuer) && this.getInvalidationGeneration(normalizedIssuer) === expectedGeneration;
    }

    /**
     * Deletes cached metadata from database.
     *
     * @param issuerUrl - The issuer URL to delete
     * @param contextUser - User context
     */
    private async deleteFromDatabase(issuerUrl: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<void> {
        try {
            const md = provider ?? (new Metadata() as unknown as IMetadataProvider);
            const storageUser = await ResolveOAuthStorageUser(provider, contextUser);
            const rv = RunView.FromMetadataProvider(md);

            const existing = await rv.RunView<{ ID: string }>({
                EntityName: ENTITY_OAUTH_METADATA_CACHE,
                ExtraFilter: `IssuerURL='${EscapeSQLString(issuerUrl)}'`,
                Fields: ['ID'],
                ResultType: 'simple'
            }, storageUser);

            if (existing.Success && existing.Results && existing.Results.length > 0) {
                const entity = await md.GetEntityObject<BaseEntity>(ENTITY_OAUTH_METADATA_CACHE, storageUser);
                const compositeKey = CompositeKey.FromID(existing.Results[0].ID); // first-pk-ok: ENTITY_OAUTH_METADATA_CACHE is the ID-keyed MJ core entity MJ: O Auth Auth Server Metadata Cache
                const loaded = await entity.InnerLoad(compositeKey);
                if (loaded) {
                    await entity.Delete();
                }
            }
        } catch (error) {
            LogError(`[OAuth] Failed to delete cached metadata: ${error}`);
        }
    }
}
