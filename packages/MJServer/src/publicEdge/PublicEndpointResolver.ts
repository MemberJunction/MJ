/**
 * @fileoverview Cached lookup and fail-closed policy parser for `MJ: Public Endpoints`
 * (`PublicEndpoint`) records keyed by `PublicKey` or `(ResourceType, Slug)`.
 *
 * @module @memberjunction/server/publicEdge
 */

import {
    LogError,
    Metadata,
    RunView,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse } from '@memberjunction/global';
import type {
    MJPublicEndpointEntity,
    MJPublicEndpointEntity_IPublicEndpointConfiguration,
} from '@memberjunction/core-entities';
import { ResolveConfiguredPrincipal } from '../auth/principals.js';
import { NormalizeOrigin } from '../requestOrigin.js';

const PUBLIC_ENDPOINT_ENTITY = 'MJ: Public Endpoints';
const PUBLIC_ENDPOINT_FIELDS = [
    'ID',
    'PublicKey',
    'Slug',
    'ResourceType',
    'ResourceTypeDetails',
    'ResourceEntityID',
    'ResourceRecordID',
    'Status',
    'AllowAnyOrigin',
    'AllowedOrigins',
    'AllowedFrameDomains',
    'RequireTurnstile',
    'Configuration',
] as const;

/** Default cache TTL (ms) for resolved `MJ: Public Endpoints` metadata. */
export const DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS = 30_000; // Tuning: 30s TTL keeps edge checks fast while picking up Paused/Archived changes promptly

/**
 * Raw row projection returned when querying `MJ: Public Endpoints`.
 */
export interface PublicEndpointRowProjection {
    ID: string;
    PublicKey: string;
    Slug: string | null;
    ResourceType: MJPublicEndpointEntity['ResourceType'];
    ResourceTypeDetails: string | null;
    ResourceEntityID: string;
    ResourceRecordID: string;
    Status: MJPublicEndpointEntity['Status'];
    AllowAnyOrigin: boolean | number;
    AllowedOrigins: string | null;
    AllowedFrameDomains: string | null;
    RequireTurnstile: boolean | number;
    Configuration: string | null;
}

/**
 * Normalized, parsed representation of a `MJ: Public Endpoints` record ready for
 * synchronous evaluation by {@link PublicEdgeGuard}.
 */
export interface ResolvedPublicEndpoint {
    ID: string;
    PublicKey: string;
    Slug: string | null;
    ResourceType: MJPublicEndpointEntity['ResourceType'];
    ResourceTypeDetails: string | null;
    ResourceEntityID: string;
    ResourceRecordID: string;
    Status: MJPublicEndpointEntity['Status'];
    AllowAnyOrigin: boolean;
    /** Normalized explicit CORS origins (`'*'` stripped whenever `AllowAnyOrigin` is false). */
    AllowedOrigins: string[];
    /** Sanitized CSP `frame-ancestors` source expressions. */
    AllowedFrameDomains: string[];
    RequireTurnstile: boolean;
    Configuration: MJPublicEndpointEntity_IPublicEndpointConfiguration;
}

/**
 * Options passed to {@link PublicEndpointResolver} lookups.
 */
export interface ResolvePublicEndpointOptions {
    /** Bypass the in-memory TTL cache and read fresh database state. */
    BypassCache?: boolean;
    /** Request metadata provider (falls back to global default when omitted). */
    Provider?: IMetadataProvider;
    /** Internal server read-only lookup principal when invoked outside an authenticated context. */
    ContextUser?: UserInfo;
}

/**
 * Constructor options for {@link PublicEndpointResolver}.
 */
export interface PublicEndpointResolverOptions {
    /** Cache TTL in milliseconds (defaults to `30_000`, `0` disables caching). */
    CacheTtlMs?: number;
    /** Configured lookup principal email/ID (defaults to server configured principal). */
    ContextUserForLookup?: string;
    /** Optional custom loader used by unit tests to supply endpoint rows without a DB. */
    LoadByPublicKey?: (publicKey: string) => Promise<PublicEndpointRowProjection | null>;
    /** Optional custom loader used by unit tests to supply endpoint rows by slug without a DB. */
    LoadBySlug?: (
        slug: string,
        resourceType?: MJPublicEndpointEntity['ResourceType'],
    ) => Promise<PublicEndpointRowProjection | null>;
}

interface CachedEndpointEntry {
    Value: ResolvedPublicEndpoint | null;
    ExpiresAtMs: number;
}

/**
 * Parses `PublicEndpoint.AllowedOrigins` into normalized origins.
 * When `allowAnyOrigin` is false, wildcard `'*'` entries are stripped so CORS
 * remains strictly fail-closed unless `AllowAnyOrigin` is explicitly true.
 */
export function ParseEndpointAllowedOrigins(
    raw: string | null | undefined,
    allowAnyOrigin: boolean,
): string[] {
    const items = parseStringList(raw);
    const origins: string[] = [];
    for (const item of items) {
        const trimmed = item.trim();
        if (!trimmed) {
            continue;
        }
        if (trimmed === '*') {
            if (allowAnyOrigin) {
                origins.push('*');
            }
            continue;
        }
        const normalized = NormalizeOrigin(trimmed);
        if (normalized && !origins.includes(normalized)) {
            origins.push(normalized);
        }
    }
    return origins;
}

/**
 * Parses `PublicEndpoint.AllowedFrameDomains` into safe CSP `frame-ancestors`
 * source tokens, rejecting directive-injection characters (`;`, whitespace, control chars)
 * and wildcards (`*`).
 */
export function ParseEndpointFrameDomains(raw: string | null | undefined): string[] {
    const items = parseStringList(raw);
    const domains: string[] = [];
    for (const item of items) {
        const sanitized = SanitizeFrameAncestorToken(item);
        if (sanitized && !domains.includes(sanitized)) {
            domains.push(sanitized);
        }
    }
    return domains;
}

/**
 * Validates and normalizes one CSP `frame-ancestors` source expression.
 * Allows `'self'`, `'none'`, concrete `http(s)://` origins (optionally with subdomain wildcard `https://*.example.com`),
 * or bare host/wildcard-host patterns (e.g. `partner.example.com`, `*.partner.example.com`).
 */
export function SanitizeFrameAncestorToken(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '*') {
        return null;
    }
    // Reject CSP header injection characters (semicolons, whitespace, quotes outside 'self'/'none', CR/LF)
    if (/[;\r\n\t\s]/.test(trimmed)) {
        return null;
    }
    const lower = trimmed.toLowerCase();
    if (lower === "'self'" || lower === "'none'") {
        return lower;
    }
    if (lower.includes("'")) {
        return null;
    }
    if (lower.startsWith('http://') || lower.startsWith('https://')) {
        // Support wildcard subdomain after scheme: `https://*.example.com`
        const schemeEnd = lower.indexOf('://') + 3;
        const authority = lower.slice(schemeEnd).replace(/\/+$/, '');
        if (!authority || authority === '*' || authority.includes('/') || authority.includes('?') || authority.includes('#')) {
            return null;
        }
        return `${lower.slice(0, schemeEnd)}${authority}`;
    }
    // Bare host or `*.example.com`
    if (/^(\*\.)?[a-z0-9.-]+(:\d+)?$/i.test(lower) && !lower.startsWith('.') && !lower.endsWith('.')) {
        return lower;
    }
    return null;
}

/**
 * Parses a raw `MJ: Public Endpoints` row projection into a normalized {@link ResolvedPublicEndpoint}.
 */
export function ParsePublicEndpointRecord(row: PublicEndpointRowProjection): ResolvedPublicEndpoint {
    const allowAnyOrigin = Boolean(row.AllowAnyOrigin);
    const parsedConfig = row.Configuration
        ? SafeJSONParse<MJPublicEndpointEntity_IPublicEndpointConfiguration>(row.Configuration, false)
        : null;

    return {
        ID: row.ID,
        PublicKey: row.PublicKey,
        Slug: row.Slug ?? null,
        ResourceType: row.ResourceType,
        ResourceTypeDetails: row.ResourceTypeDetails ?? null,
        ResourceEntityID: row.ResourceEntityID,
        ResourceRecordID: row.ResourceRecordID,
        Status: row.Status,
        AllowAnyOrigin: allowAnyOrigin,
        AllowedOrigins: ParseEndpointAllowedOrigins(row.AllowedOrigins, allowAnyOrigin),
        AllowedFrameDomains: ParseEndpointFrameDomains(row.AllowedFrameDomains),
        RequireTurnstile: Boolean(row.RequireTurnstile),
        Configuration: parsedConfig && typeof parsedConfig === 'object' ? parsedConfig : {},
    };
}

/**
 * Cached resolver for `MJ: Public Endpoints` records by `PublicKey` or `(ResourceType, Slug)`.
 */
export class PublicEndpointResolver {
    private readonly cache = new Map<string, CachedEndpointEntry>();
    private readonly cacheTtlMs: number;
    private readonly contextUserForLookup?: string;
    private readonly customLoadByPublicKey?: (publicKey: string) => Promise<PublicEndpointRowProjection | null>;
    private readonly customLoadBySlug?: (
        slug: string,
        resourceType?: MJPublicEndpointEntity['ResourceType'],
    ) => Promise<PublicEndpointRowProjection | null>;

    constructor(options: PublicEndpointResolverOptions = {}) {
        this.cacheTtlMs = Math.max(0, Math.floor(options.CacheTtlMs ?? DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS));
        this.contextUserForLookup = options.ContextUserForLookup;
        this.customLoadByPublicKey = options.LoadByPublicKey;
        this.customLoadBySlug = options.LoadBySlug;
    }

    /**
     * Resolves an endpoint policy record by its publishable `PublicKey` (`pk_live_...`).
     */
    public async ResolveByPublicKey(
        publicKey: string,
        options?: ResolvePublicEndpointOptions,
    ): Promise<ResolvedPublicEndpoint | null> {
        const normalizedKey = publicKey?.trim();
        if (!normalizedKey) {
            return null;
        }
        const cacheKey = `pk:${normalizedKey}`;
        if (!options?.BypassCache) {
            const cached = this.getCached(cacheKey);
            if (cached !== undefined) {
                return cached;
            }
        }

        const row = this.customLoadByPublicKey
            ? await this.customLoadByPublicKey(normalizedKey)
            : await this.querySingleEndpoint(`PublicKey = '${EscapeSQLString(normalizedKey)}'`, options);

        const resolved = row ? ParsePublicEndpointRecord(row) : null;
        this.setCached(cacheKey, resolved);
        if (resolved?.Slug) {
            this.setCached(this.buildSlugCacheKey(resolved.Slug, resolved.ResourceType), resolved);
        }
        return resolved;
    }

    /**
     * Resolves an endpoint policy record by `Slug` and optional `ResourceType`.
     */
    public async ResolveBySlug(
        slug: string,
        resourceType?: MJPublicEndpointEntity['ResourceType'],
        options?: ResolvePublicEndpointOptions,
    ): Promise<ResolvedPublicEndpoint | null> {
        const normalizedSlug = slug?.trim();
        if (!normalizedSlug) {
            return null;
        }
        const cacheKey = this.buildSlugCacheKey(normalizedSlug, resourceType);
        if (!options?.BypassCache) {
            const cached = this.getCached(cacheKey);
            if (cached !== undefined) {
                return cached;
            }
        }

        let row: PublicEndpointRowProjection | null;
        if (this.customLoadBySlug) {
            row = await this.customLoadBySlug(normalizedSlug, resourceType);
        } else {
            const slugFilter = `Slug = '${EscapeSQLString(normalizedSlug)}'`;
            const filter = resourceType
                ? `${slugFilter} AND ResourceType = '${EscapeSQLString(resourceType)}'`
                : slugFilter;
            row = await this.querySingleEndpoint(filter, options);
        }

        const resolved = row ? ParsePublicEndpointRecord(row) : null;
        this.setCached(cacheKey, resolved);
        if (resolved) {
            this.setCached(`pk:${resolved.PublicKey}`, resolved);
        }
        return resolved;
    }

    /**
     * Invalidates a specific cached entry by `PublicKey` or clears the entire cache.
     */
    public InvalidateCache(publicKey?: string): void {
        if (!publicKey) {
            this.cache.clear();
            return;
        }
        const trimmed = publicKey.trim();
        this.cache.delete(`pk:${trimmed}`);
        for (const [k, entry] of this.cache.entries()) {
            if (entry.Value?.PublicKey === trimmed) {
                this.cache.delete(k);
            }
        }
    }

    private buildSlugCacheKey(slug: string, resourceType?: MJPublicEndpointEntity['ResourceType']): string {
        return `slug:${resourceType ?? '*'}:${slug.toLowerCase()}`;
    }

    private getCached(cacheKey: string): ResolvedPublicEndpoint | null | undefined {
        if (this.cacheTtlMs <= 0) {
            return undefined;
        }
        const entry = this.cache.get(cacheKey);
        if (!entry) {
            return undefined;
        }
        if (Date.now() >= entry.ExpiresAtMs) {
            this.cache.delete(cacheKey);
            return undefined;
        }
        return entry.Value;
    }

    private setCached(cacheKey: string, value: ResolvedPublicEndpoint | null): void {
        if (this.cacheTtlMs <= 0) {
            return;
        }
        this.cache.set(cacheKey, {
            Value: value,
            ExpiresAtMs: Date.now() + this.cacheTtlMs,
        });
    }

    private async querySingleEndpoint(
        extraFilter: string,
        options?: ResolvePublicEndpointOptions,
    ): Promise<PublicEndpointRowProjection | null> {
        const contextUser = options?.ContextUser ?? ResolveConfiguredPrincipal(this.contextUserForLookup, 'PublicEdge');
        if (!contextUser) {
            LogError('[PublicEdge] Cannot resolve MJ: Public Endpoints: no internal lookup principal available.');
            return null;
        }

        const provider = options?.Provider ?? Metadata.Provider; // global-provider-ok: pre-auth edge route fallback when caller has no per-request provider
        const rv = isRunViewProvider(provider) ? new RunView(provider) : new RunView();
        const result = await rv.RunView<PublicEndpointRowProjection>(
            {
                EntityName: PUBLIC_ENDPOINT_ENTITY,
                ExtraFilter: extraFilter,
                Fields: [...PUBLIC_ENDPOINT_FIELDS],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );

        if (!result.Success) {
            LogError(`[PublicEdge] Failed to query ${PUBLIC_ENDPOINT_ENTITY}: ${result.ErrorMessage ?? 'unknown error'}`);
            return null;
        }
        return result.Results?.[0] ?? null;
    }
}

function isRunViewProvider(provider: IMetadataProvider | undefined): provider is IMetadataProvider & IRunViewProvider {
    return provider != null && 'RunView' in provider && typeof (provider as Partial<IRunViewProvider>).RunView === 'function';
}

function parseStringList(raw: string | null | undefined): string[] {
    const trimmed = raw?.trim();
    if (!trimmed) {
        return [];
    }
    if (trimmed.startsWith('[')) {
        const parsed = SafeJSONParse<unknown>(trimmed, false);
        if (Array.isArray(parsed)) {
            return parsed.filter((item): item is string => typeof item === 'string');
        }
        return [];
    }
    return trimmed.split(',');
}
