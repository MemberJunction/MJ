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

/** Maximum valid length of a `MJ: Public Endpoints` `PublicKey` before rejecting pre-DB. */
export const MAX_PUBLIC_ENDPOINT_KEY_LENGTH = 100; // ProtocolLimit: matches MJ: Public Endpoints PublicKey NVARCHAR(100) column

/** Maximum valid length of a `MJ: Public Endpoints` `Slug` before rejecting pre-DB. */
export const MAX_PUBLIC_ENDPOINT_SLUG_LENGTH = 200; // ProtocolLimit: matches MJ: Public Endpoints Slug NVARCHAR(200) column

/** Default maximum positive cached endpoint records held in process memory. */
export const DEFAULT_PUBLIC_ENDPOINT_MAX_CACHE_ENTRIES = 1_000; // ResourceGuard: bounds positive endpoint cache entries in memory

/** Default maximum negative-lookup entries held in process memory so random nonexistent keys cannot OOM V8. */
export const DEFAULT_PUBLIC_ENDPOINT_MAX_NEGATIVE_CACHE_ENTRIES = 500; // ResourceGuard: bounds negative-lookup cache entries so random nonexistent keys cannot OOM V8

const MAX_PORT_NUMBER = 65_535; // ProtocolLimit: maximum valid TCP/UDP port number per RFC 6335
const MIN_WILDCARD_DOMAIN_LABELS = 2; // ProtocolLimit: wildcard frame-ancestors requires at least two non-wildcard labels after *. (rejects *.com)
const SAFE_PRINTABLE_TOKEN_PATTERN = /^[\x21-\x7E]+$/;
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Thrown by {@link PublicEndpointResolver} when endpoint metadata cannot be fetched
 * due to a transient database, provider, or principal configuration failure.
 * Callers must NOT cache this as a negative (not-found) lookup.
 */
export class PublicEndpointLookupError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message);
        this.name = 'PublicEndpointLookupError';
        if (options?.cause !== undefined) {
            (this as { cause?: unknown }).cause = options.cause;
        }
    }
}

/**
 * Validates client-supplied `PublicKey` length (`<= 100` chars) and safe printable
 * non-control characters before querying the database.
 */
export function IsValidPublicEndpointKey(publicKey: string | null | undefined): boolean {
    if (typeof publicKey !== 'string') {
        return false;
    }
    const trimmed = publicKey.trim();
    return trimmed.length > 0 && trimmed.length <= MAX_PUBLIC_ENDPOINT_KEY_LENGTH && SAFE_PRINTABLE_TOKEN_PATTERN.test(trimmed);
}

/**
 * Validates client-supplied `Slug` length (`<= 200` chars) and safe printable
 * non-control characters before querying the database.
 */
export function IsValidPublicEndpointSlug(slug: string | null | undefined): boolean {
    if (typeof slug !== 'string') {
        return false;
    }
    const trimmed = slug.trim();
    return trimmed.length > 0 && trimmed.length <= MAX_PUBLIC_ENDPOINT_SLUG_LENGTH && SAFE_PRINTABLE_TOKEN_PATTERN.test(trimmed);
}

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
    /**
     * Lazy metadata provider factory invoked only on cache miss when `Provider` is omitted.
     * Prevents allocating per-request isolated providers on warm endpoint cache hits.
     */
    ResolveProvider?: () => Promise<IMetadataProvider | null | undefined> | IMetadataProvider | null | undefined;
    /** Internal server read-only lookup principal when invoked outside an authenticated context. */
    ContextUser?: UserInfo;
}

/**
 * Constructor options for {@link PublicEndpointResolver}.
 */
export interface PublicEndpointResolverOptions {
    /** Cache TTL in milliseconds (defaults to `30_000`, `0` disables caching). */
    CacheTtlMs?: number;
    /** Maximum positive cached entries (defaults to `1_000`). */
    MaxCacheEntries?: number;
    /** Maximum negative (not-found) cached entries (defaults to `500`, `0` disables negative caching). */
    MaxNegativeCacheEntries?: number;
    /** Configured lookup principal email/ID (defaults to server configured principal). */
    ContextUserForLookup?: string;
    /**
     * Optional custom loader supplying endpoint rows without the default `MJ: Public Endpoints` query
     * (unit tests, or hosts such as the engagement beacon that bind lookups to a request-scoped provider).
     * Receives the per-lookup options, including the request `Provider` forwarded by {@link PublicEdgeGuard}.
     */
    LoadByPublicKey?: (
        publicKey: string,
        options?: ResolvePublicEndpointOptions,
    ) => Promise<PublicEndpointRowProjection | null>;
    /** Optional custom loader used by unit tests to supply endpoint rows by slug without a DB. */
    LoadBySlug?: (
        slug: string,
        resourceType?: MJPublicEndpointEntity['ResourceType'],
    ) => Promise<PublicEndpointRowProjection | null>;
}

interface CachedEndpointEntry {
    Value: ResolvedPublicEndpoint;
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
    if (domains.includes("'none'")) {
        return ["'none'"];
    }
    return domains;
}

/**
 * Validates and normalizes one CSP `frame-ancestors` source expression.
 * Allows `'self'`, `'none'`, concrete `http(s)://` origins (optionally with subdomain wildcard
 * `https://*.example.com` requiring at least two non-wildcard domain labels),
 * or bare host/wildcard-host patterns (e.g. `partner.example.com`, `*.partner.example.com`).
 * Rejects wildcard ports, bare `*` hosts, multi-wildcard hosts, and single-label wildcards (`*.com`).
 */
export function SanitizeFrameAncestorToken(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '*') {
        return null;
    }
    // Reject CSP header injection characters (semicolons, whitespace, quotes outside 'self'/'none', control chars)
    if (/[;\s\x00-\x1F\x7F]/.test(trimmed)) {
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
        return sanitizeHttpFrameAncestor(lower);
    }
    if (lower.includes('://')) {
        return null;
    }
    return sanitizeBareHostFrameAncestor(lower);
}

function sanitizeHttpFrameAncestor(lower: string): string | null {
    const schemeSep = lower.indexOf('://');
    const scheme = lower.slice(0, schemeSep);
    const authority = lower.slice(schemeSep + 3).replace(/\/+$/, '');
    if (!authority || authority.includes('/') || authority.includes('?') || authority.includes('#') || authority.includes('@')) {
        return null;
    }
    const parsedHostPort = splitAndValidateHostPort(authority);
    if (!parsedHostPort) {
        return null;
    }
    if (parsedHostPort.IsWildcard) {
        return `${scheme}://*.${parsedHostPort.Host}${parsedHostPort.PortSuffix}`;
    }
    try {
        const parsed = new URL(`${scheme}://${parsedHostPort.Host}${parsedHostPort.PortSuffix}`);
        if (
            (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
            !parsed.hostname ||
            parsed.username ||
            parsed.password ||
            parsed.pathname !== '/' ||
            parsed.search ||
            parsed.hash
        ) {
            return null;
        }
        return `${scheme}://${parsed.hostname.toLowerCase()}${parsed.port ? `:${parsed.port}` : ''}`;
    } catch {
        return null;
    }
}

function sanitizeBareHostFrameAncestor(lower: string): string | null {
    if (lower.includes('/') || lower.includes('?') || lower.includes('#') || lower.includes('@')) {
        return null;
    }
    const parsedHostPort = splitAndValidateHostPort(lower);
    if (!parsedHostPort) {
        return null;
    }
    return parsedHostPort.IsWildcard
        ? `*.${parsedHostPort.Host}${parsedHostPort.PortSuffix}`
        : `${parsedHostPort.Host}${parsedHostPort.PortSuffix}`;
}

function splitAndValidateHostPort(authority: string): { Host: string; PortSuffix: string; IsWildcard: boolean } | null {
    if (!authority || authority.startsWith('[') || authority.endsWith(']')) {
        return null;
    }
    const colonCount = (authority.match(/:/g) ?? []).length;
    if (colonCount > 1) {
        return null;
    }
    let rawHost = authority;
    let portSuffix = '';
    if (colonCount === 1) {
        const colonIdx = authority.indexOf(':');
        rawHost = authority.slice(0, colonIdx);
        const rawPort = authority.slice(colonIdx + 1);
        if (!/^\d{1,5}$/.test(rawPort)) {
            return null;
        }
        const portNum = Number(rawPort);
        if (!Number.isInteger(portNum) || portNum < 1 || portNum > MAX_PORT_NUMBER) {
            return null;
        }
        portSuffix = `:${portNum}`;
    }

    if (!rawHost) {
        return null;
    }

    if (rawHost.startsWith('*.')) {
        const domain = rawHost.slice(2);
        if (!domain || domain.includes('*')) {
            return null;
        }
        if (!isValidHostnameLabels(domain, MIN_WILDCARD_DOMAIN_LABELS)) {
            return null;
        }
        return { Host: domain, PortSuffix: portSuffix, IsWildcard: true };
    }

    if (rawHost.includes('*')) {
        return null;
    }
    if (!isValidHostnameLabels(rawHost, 1)) {
        return null;
    }
    return { Host: rawHost, PortSuffix: portSuffix, IsWildcard: false };
}

function isValidHostnameLabels(host: string, minLabels: number): boolean {
    if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
        return false;
    }
    const labels = host.split('.');
    if (labels.length < minLabels) {
        return false;
    }
    return labels.every((label) => DNS_LABEL_PATTERN.test(label));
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
    private readonly positiveCache = new Map<string, CachedEndpointEntry>();
    private readonly negativeCache = new Map<string, number>();
    private readonly cacheTtlMs: number;
    private readonly maxCacheEntries: number;
    private readonly maxNegativeCacheEntries: number;
    private readonly contextUserForLookup?: string;
    private readonly customLoadByPublicKey?: (
        publicKey: string,
        options?: ResolvePublicEndpointOptions,
    ) => Promise<PublicEndpointRowProjection | null>;
    private readonly customLoadBySlug?: (
        slug: string,
        resourceType?: MJPublicEndpointEntity['ResourceType'],
    ) => Promise<PublicEndpointRowProjection | null>;

    constructor(options: PublicEndpointResolverOptions = {}) {
        this.cacheTtlMs = Math.max(0, Math.floor(options.CacheTtlMs ?? DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS));
        this.maxCacheEntries = Math.max(1, Math.floor(options.MaxCacheEntries ?? DEFAULT_PUBLIC_ENDPOINT_MAX_CACHE_ENTRIES));
        this.maxNegativeCacheEntries = Math.max(
            0,
            Math.floor(options.MaxNegativeCacheEntries ?? DEFAULT_PUBLIC_ENDPOINT_MAX_NEGATIVE_CACHE_ENTRIES),
        );
        this.contextUserForLookup = options.ContextUserForLookup;
        this.customLoadByPublicKey = options.LoadByPublicKey;
        this.customLoadBySlug = options.LoadBySlug;
    }

    /** Number of positive endpoint entries currently cached. */
    public get CacheSize(): number {
        return this.positiveCache.size;
    }

    /** Number of negative (not-found) lookup entries currently cached. */
    public get NegativeCacheSize(): number {
        return this.negativeCache.size;
    }

    /**
     * Resolves an endpoint policy record by its publishable `PublicKey` (`pk_live_...`).
     * Validates key length and printable character safety before hitting the cache or database.
     * Throws {@link PublicEndpointLookupError} on transient DB/provider failures without caching `null`.
     */
    public async ResolveByPublicKey(
        publicKey: string,
        options?: ResolvePublicEndpointOptions,
    ): Promise<ResolvedPublicEndpoint | null> {
        if (!IsValidPublicEndpointKey(publicKey)) {
            return null;
        }
        const normalizedKey = publicKey.trim();
        const cacheKey = `pk:${normalizedKey}`;
        if (!options?.BypassCache) {
            const cached = this.getCached(cacheKey);
            if (cached !== undefined) {
                return cached;
            }
        }

        const effectiveOptions = await this.resolveLookupOptionsProvider(options);
        const row = this.customLoadByPublicKey
            ? await this.customLoadByPublicKey(normalizedKey, effectiveOptions)
            : await this.querySingleEndpoint(`PublicKey = '${EscapeSQLString(normalizedKey)}'`, effectiveOptions);

        const resolved = row ? ParsePublicEndpointRecord(row) : null;
        this.setCached(cacheKey, resolved);
        if (resolved?.Slug) {
            this.setCached(this.buildSlugCacheKey(resolved.Slug, resolved.ResourceType), resolved);
        }
        return resolved;
    }

    /**
     * Resolves an endpoint policy record by `Slug` and optional `ResourceType`.
     * Validates slug length and printable character safety before hitting the cache or database.
     * Throws {@link PublicEndpointLookupError} on transient DB/provider failures without caching `null`.
     */
    public async ResolveBySlug(
        slug: string,
        resourceType?: MJPublicEndpointEntity['ResourceType'],
        options?: ResolvePublicEndpointOptions,
    ): Promise<ResolvedPublicEndpoint | null> {
        if (!IsValidPublicEndpointSlug(slug)) {
            return null;
        }
        const normalizedSlug = slug.trim();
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
            const effectiveOptions = await this.resolveLookupOptionsProvider(options);
            const slugFilter = `Slug = '${EscapeSQLString(normalizedSlug)}'`;
            const filter = resourceType
                ? `${slugFilter} AND ResourceType = '${EscapeSQLString(resourceType)}'`
                : slugFilter;
            row = await this.querySingleEndpoint(filter, effectiveOptions);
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
            this.positiveCache.clear();
            this.negativeCache.clear();
            return;
        }
        const trimmed = publicKey.trim();
        const pkKey = `pk:${trimmed}`;
        this.positiveCache.delete(pkKey);
        this.negativeCache.delete(pkKey);
        for (const [k, entry] of this.positiveCache.entries()) {
            if (entry.Value.PublicKey === trimmed) {
                this.positiveCache.delete(k);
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
        const nowMs = Date.now();
        const positive = this.positiveCache.get(cacheKey);
        if (positive) {
            if (nowMs >= positive.ExpiresAtMs) {
                this.positiveCache.delete(cacheKey);
                return undefined;
            }
            return positive.Value;
        }
        const negExpiresAtMs = this.negativeCache.get(cacheKey);
        if (negExpiresAtMs !== undefined) {
            if (nowMs >= negExpiresAtMs) {
                this.negativeCache.delete(cacheKey);
                return undefined;
            }
            return null;
        }
        return undefined;
    }

    private setCached(cacheKey: string, value: ResolvedPublicEndpoint | null): void {
        if (this.cacheTtlMs <= 0) {
            return;
        }
        const nowMs = Date.now();
        const expiresAtMs = nowMs + this.cacheTtlMs;

        if (value === null) {
            this.positiveCache.delete(cacheKey);
            if (this.maxNegativeCacheEntries <= 0) {
                return;
            }
            this.negativeCache.delete(cacheKey);
            this.evictCacheIfFull(this.negativeCache, this.maxNegativeCacheEntries, nowMs, (exp) => exp);
            this.negativeCache.set(cacheKey, expiresAtMs);
            return;
        }

        this.negativeCache.delete(cacheKey);
        this.positiveCache.delete(cacheKey);
        this.evictCacheIfFull(this.positiveCache, this.maxCacheEntries, nowMs, (entry) => entry.ExpiresAtMs);
        this.positiveCache.set(cacheKey, {
            Value: value,
            ExpiresAtMs: expiresAtMs,
        });
    }

    private evictCacheIfFull<T>(
        map: Map<string, T>,
        maxEntries: number,
        nowMs: number,
        getExpiresAtMs: (entry: T) => number,
    ): void {
        if (map.size < maxEntries) {
            return;
        }
        for (const [key, entry] of map.entries()) {
            if (nowMs >= getExpiresAtMs(entry)) {
                map.delete(key);
            }
        }
        while (map.size >= maxEntries) {
            const oldestKey = map.keys().next().value;
            if (oldestKey === undefined) {
                break;
            }
            map.delete(oldestKey);
        }
    }

    private async resolveLookupOptionsProvider(
        options?: ResolvePublicEndpointOptions,
    ): Promise<ResolvePublicEndpointOptions | undefined> {
        if (!options || options.Provider !== undefined || !options.ResolveProvider) {
            return options;
        }
        const resolvedProvider = (await options.ResolveProvider()) ?? undefined;
        return {
            ...options,
            Provider: resolvedProvider,
        };
    }

    private async querySingleEndpoint(
        extraFilter: string,
        options?: ResolvePublicEndpointOptions,
    ): Promise<PublicEndpointRowProjection | null> {
        const contextUser = options?.ContextUser ?? ResolveConfiguredPrincipal(this.contextUserForLookup, 'PublicEdge');
        if (!contextUser) {
            const message = '[PublicEdge] Cannot resolve MJ: Public Endpoints: no internal lookup principal available.';
            LogError(message);
            throw new PublicEndpointLookupError(message);
        }

        const provider = options?.Provider ?? Metadata.Provider; // global-provider-ok: pre-auth edge route fallback when caller has no per-request provider
        if (!isRunViewProvider(provider)) {
            // Never silently fall back to the static RunView provider: a supplied provider without RunView is a wiring bug.
            const message = `[PublicEdge] Cannot resolve ${PUBLIC_ENDPOINT_ENTITY}: the metadata provider does not implement RunView.`;
            LogError(message);
            throw new PublicEndpointLookupError(message);
        }
        const rv = RunView.FromMetadataProvider(provider);
        let result;
        try {
            result = await rv.RunView<PublicEndpointRowProjection>(
                {
                    EntityName: PUBLIC_ENDPOINT_ENTITY,
                    ExtraFilter: extraFilter,
                    Fields: [...PUBLIC_ENDPOINT_FIELDS],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                contextUser,
            );
        } catch (err) {
            const message = `[PublicEdge] Transient error querying ${PUBLIC_ENDPOINT_ENTITY}: ${err instanceof Error ? err.message : String(err)}`;
            LogError(message);
            throw new PublicEndpointLookupError(message, { cause: err });
        }

        if (!result.Success) {
            const message = `[PublicEdge] Failed to query ${PUBLIC_ENDPOINT_ENTITY}: ${result.ErrorMessage ?? 'unknown error'}`;
            LogError(message);
            throw new PublicEndpointLookupError(message);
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
