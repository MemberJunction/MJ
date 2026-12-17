/**
 * @fileoverview Public HTTP engagement event beacon router mounted strictly via {@link ApiRoute}
 * and protected by {@link PublicEdgeGuard} (`MJ: Public Endpoints` fail-closed CORS/Origin gate,
 * CSP `frame-ancestors`, rate limiting, max body bytes, and honeypot filtering).
 *
 * Routes (relative to `ApiRoute('/engagement')`):
 * - `POST /events`  — accepts a single event or `{ events: [...] }` batch, classifies machine hits,
 *                     hashes `mj_vid`, buffers into `EngagementEventService` (`engagement.ingest`),
 *                     and answers `202 Accepted` without synchronous DB writes. A new `mj_vid` is minted only
 *                     for human traffic in a permitted jurisdiction (echoed as `visitorKey` only when
 *                     `ReturnVisitorKeyInResponse` is enabled). Each event carries the trusted
 *                     unknown-edge-jurisdiction `RequireOptIn` policy to the worker.
 * - `POST /beacon`  — alias supporting `navigator.sendBeacon()` (`text/plain` or `application/json`).
 * - `POST /consent` — updates `Visitor.TrackingConsentState` and `JurisdictionID`; a first-time explicit
 *                     `Granted` without a key mints one (subject to GPC / category / erasure checks).
 * - `POST /forget`  — executes GDPR `CoreVisitorService.ForgetVisitor` (on a per-request isolated
 *                     provider; writes an erasure tombstone for not-yet-persisted keys) and clears `mj_vid`.
 *
 * @module @memberjunction/server/visitors
 */

import express, {
    type Application,
    type NextFunction,
    type Request,
    type RequestHandler,
    type Response,
    type Router,
} from 'express';
import {
    DatabaseProviderBase,
    LogError,
    Metadata,
    RunView,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJPublicEndpointEntity,
    MJPublicEndpointEntity_IPublicEndpointConfiguration,
    MJVisitorEntity,
    MJVisitorEntity_IVisitorConfiguration,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IsValidUUID,
    type PublicRateLimitDecision,
    type PublicRateLimitPolicy,
} from '@memberjunction/global';
import {
    DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS,
    InMemoryPublicRateLimiter,
    PublicClientIdentityResolver,
    PublicEdgeGuard,
    PublicEndpointResolver,
    ReadRequestHeader,
    PublicEndpointLookupError,
    type IPublicRateLimiter,
    type PublicEdgeGuardResult,
    type PublicEdgeGuardedRequest,
    type PublicEndpointRowProjection,
    type PublicHttpRequestLike,
    type TurnstileVerifier,
} from '../publicEdge/index.js';
import { ReadRequestOrigin } from '../requestOrigin.js';
import {
    BuildVisitorSetCookieHeader,
    CoreVisitorService,
    EvaluateVisitorConsent,
    ExtractVisitorKeyFromCookieHeader,
    GenerateVisitorKey,
    IsOptInTrackingJurisdiction,
    MAX_VISITOR_KEY_LENGTH,
    RegisterOwnedIsolatedProvider,
    ReleaseOwnedIsolatedProvider,
    VISITOR_COOKIE_NAME,
    type ForgetVisitorResult,
    type VisitorConsentDecision,
    type VisitorCookieOptions,
    type VisitorTrackingConsentState,
} from './CoreVisitorService.js';
import {
    ClassifyIngestEngagementEventInput,
    DEFAULT_ENGAGEMENT_MAX_EVENTS_PER_REQUEST,
    EngagementEventService,
    IsValidEngagementChannel,
    IsValidEngagementEventType,
    type EngagementChannel,
    type EngagementEventType,
    type IngestEngagementEventInput,
} from './EngagementEventService.js';

/** Mount path relative to `MJAPI_BASE_PATH` composed through {@link ApiRoute}. */
export const ENGAGEMENT_BEACON_MOUNT_PATH = '/engagement';

/** Header name carrying the publishable endpoint key (`pk_live_*`) for PublicEdgeGuard resolution. */
export const PUBLIC_ENDPOINT_KEY_HEADER = 'x-mj-public-key';

/** Default 64 KB body limit for public engagement beacon requests when endpoint config omits MaxBodyBytes. */
export const DEFAULT_BEACON_MAX_BODY_BYTES = 65_536;

/** Default 60-second rate-limit window (ms) when endpoint config omits RateLimit.WindowSeconds. */
export const DEFAULT_EDGE_RATE_LIMIT_WINDOW_MS = 60_000;

/** Default 120 requests per minute per (publicKey, clientIp) when endpoint config omits RateLimit.MaxRequests. */
export const DEFAULT_EDGE_RATE_LIMIT_MAX_REQUESTS = 120;

/** Maximum number of distinct consent category keys accepted in a single `/consent` request payload. */
const MAX_CONSENT_CATEGORY_KEYS = 32;

/** Maximum character length of a single consent category key name in a `/consent` request payload. */
const MAX_CONSENT_CATEGORY_KEY_LENGTH = 64;

const FORBIDDEN_CONSENT_CATEGORY_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Minimal projection of an `MJ: Public Endpoints` row needed by PublicEdgeGuard. */
export interface PublicEdgePolicyRecord {
    ID: string;
    PublicKey: string;
    Status: MJPublicEndpointEntity['Status'];
    AllowAnyOrigin: boolean;
    AllowedOrigins: string | null;
    AllowedFrameDomains: string | null;
    RequireTurnstile: boolean;
    Configuration: MJPublicEndpointEntity_IPublicEndpointConfiguration | null;
}

/** Evaluated edge context attached to the request/response after {@link PublicEdgeGuard} succeeds. */
export interface PublicEdgeGuardContext {
    Endpoint: PublicEdgePolicyRecord;
    EdgeResult: PublicEdgeGuardResult;
    Origin: string | undefined;
    ClientIP: string;
    CountryCode: string | null;
    GlobalPrivacyControl: boolean;
}

/** Result returned by a sliding-window rate limiter check. */
export interface PublicEdgeRateLimitDecision {
    Allowed: boolean;
    Remaining: number;
    RetryAfterSeconds: number;
}

/** Pluggable rate-limiter contract (Redis ZSET or in-memory sliding window). */
export interface PublicEdgeRateLimiter {
    Consume(key: string, maxRequests: number, windowMs: number): Promise<PublicEdgeRateLimitDecision> | PublicEdgeRateLimitDecision;
}

/** Resolver loading a `PublicEdgePolicyRecord` by publishable key (`pk_live_*`). */
export type PublicEdgeEndpointResolver = (publicKey: string) => Promise<PublicEdgePolicyRecord | null>;

/** Options for {@link CreatePublicEdgeGuardMiddleware} delegating to canonical {@link PublicEdgeGuard}. */
export interface EngagementBeaconGuardOptions {
    /** Optional pre-configured canonical {@link PublicEdgeGuard} instance. */
    Guard?: PublicEdgeGuard;
    /** Resolves an `MJ: Public Endpoints` policy by publishable key. */
    ResolveEndpoint?: PublicEdgeEndpointResolver;
    /**
     * Provider factory used by the default `MJ: Public Endpoints` resolver and the `/consent` / `/forget`
     * handlers. May be async (e.g., `() => CreateIsolatedProvider()`). Invoked AT MOST ONCE per HTTP request;
     * the result is shared by the guard's endpoint lookup and the route handler. Unless
     * {@link EngagementBeaconGuardOptions.ProviderAlreadyIsolated} is set, `/consent` and `/forget` clone a
     * provider exposing `CreateIndependentInstance()` once so their entity transactions never nest into (or
     * swallow writes from) a shared provider.
     */
    ResolveProvider?: () => Promise<IMetadataProvider | null | undefined> | IMetadataProvider | null | undefined;
    /**
     * Declares that `ResolveProvider` already returns a fresh per-request isolated instance (e.g.
     * `() => CreateIsolatedProvider()`), so `/consent` / `/forget` use it directly instead of calling
     * `CreateIndependentInstance()` again. Default `false` (a shared provider is assumed and cloned once).
     */
    ProviderAlreadyIsolated?: boolean;
    /**
     * Optional shared parent provider associated with per-request isolated providers returned when
     * {@link ProviderAlreadyIsolated} is `true`. Forwarded to {@link RegisterOwnedIsolatedProvider}
     * so direct-SQL mutations invalidate the parent provider's `RunView` dedup cache. Defaults to the
     * active process-global `Metadata.Provider` when omitted.
     */
    ParentProvider?: IMetadataProvider | null;
    /** Context user factory used by the default `MJ: Public Endpoints` resolver. */
    ResolveContextUser?: () => Promise<UserInfo | null | undefined> | UserInfo | null | undefined;
    /** Optional custom rate limiter (`IPublicRateLimiter` or {@link PublicEdgeRateLimiter}; defaults to {@link InMemoryPublicRateLimiter}). */
    RateLimiter?: IPublicRateLimiter | PublicEdgeRateLimiter;
    /** Optional pre-configured {@link PublicClientIdentityResolver} for proxy IP/geo extraction. */
    IdentityResolver?: PublicClientIdentityResolver;
    /** Whether to trust reverse-proxy forwarding and non-Cloudflare geo headers (`X-Forwarded-For`, `CloudFront-Viewer-Country`, `X-Vercel-IP-Country`) from 1 upstream proxy hop (default `false`, fail-closed). */
    TrustProxyHeaders?: boolean;
    /** Whether to trust Cloudflare headers (`CF-Connecting-IP` and `CF-IPCountry`) when the peer is a trusted proxy (default `false`, fail-closed). */
    TrustCloudflareHeaders?: boolean;
    /** Optional CIDR/IP allowlist of trusted upstream reverse proxies forwarded to {@link PublicClientIdentityResolver}. */
    TrustedProxyCIDRs?: readonly string[];
    /** Optional explicit number of trusted reverse-proxy hops forwarded to {@link PublicClientIdentityResolver}. */
    TrustedProxyCount?: number;
    /** Endpoint cache TTL in milliseconds (default {@link DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS}). */
    CacheTtlMs?: number;
    /** Optional HMAC secret forwarded to {@link PublicEdgeGuard} for signed honeypot tokens. */
    HoneypotSecret?: string;
    /** Optional Cloudflare Turnstile verifier forwarded to {@link PublicEdgeGuard}. */
    TurnstileVerifier?: TurnstileVerifier;
    /** Optional expected Turnstile hostnames for post-body verification. */
    ExpectedTurnstileHostnames?: readonly string[];
    /**
     * Explicit route-level origin allowlist used ONLY to negotiate browser `OPTIONS` preflights when
     * `X-MJ-Public-Key` / `X-Public-Endpoint-Key` is carried in a header (and therefore omitted by browsers
     * during preflight). Non-allowlisted origins remain strictly fail-closed (`403 cors_origin_denied`).
     */
    PreflightAllowedOrigins?: readonly string[];
    /**
     * When the edge cannot determine the caller's country (`CountryCode` null — no trusted geo header),
     * treat the request as an opt-in jurisdiction: no `mj_vid` is minted on `/events` / `/beacon`, the
     * ingestion worker persists those events (keyed or keyless) only for a visitor with an explicit `Granted`
     * state, and `/consent` reports tracking allowed only for an explicit `Granted` state — regardless of any
     * body-supplied or previously persisted jurisdiction (default `true`, privacy-safe).
     */
    RequireOptInWhenJurisdictionUnknown?: boolean;
}

/** Options for {@link CreateEngagementBeaconRouter} and {@link MountEngagementBeaconRoute}. */
export interface EngagementBeaconRouterOptions extends EngagementBeaconGuardOptions {
    /** Optional pre-built PublicEdgeGuard middleware (for host or external PublicEdgeGuard composition). */
    PublicEdgeGuard?: RequestHandler;
    /** Optional override of `EngagementEventService` instance (defaults to `EngagementEventService.Instance`). */
    EventService?: EngagementEventService;
    /** Optional override of `CoreVisitorService` instance (defaults to `CoreVisitorService.Instance`). */
    VisitorService?: CoreVisitorService;
    /** Maximum events accepted per single beacon request (default {@link DEFAULT_ENGAGEMENT_MAX_EVENTS_PER_REQUEST}). */
    MaxEventsPerRequest?: number;
    /** Whether newly minted `mj_vid` cookies set the `Secure` attribute (default true; forced when `CookieSameSite` is `'None'`). */
    SecureCookies?: boolean;
    /**
     * `SameSite` attribute for the `mj_vid` cookie (default `'Lax'`). Use `'None'` when the beacon is called
     * cross-site (marketing site on a different registrable domain than MJAPI); `'None'` always forces `Secure`.
     */
    CookieSameSite?: VisitorCookieSameSite;
    /** Optional `Domain` attribute for the `mj_vid` cookie (e.g., `.example.com` to share across subdomains). */
    CookieDomain?: string;
    /**
     * Echo a newly minted `mj_vid` as `visitorKey` in the `/events`, `/beacon`, and `/consent` JSON responses
     * (default `false`). The cookie is `HttpOnly`; returning the same value in a readable body defeats that, so
     * enable it only for cross-site deployments whose browsers block the third-party cookie and that resend the
     * key as `VisitorKey`. `navigator.sendBeacon()` cannot read response bodies, so such clients must use
     * `fetch()` for the request that mints the key, and must discard the stored key after `/forget`.
     */
    ReturnVisitorKeyInResponse?: boolean;
}

/** Allowed `SameSite` values for the `mj_vid` cookie. */
export type VisitorCookieSameSite = NonNullable<VisitorCookieOptions['SameSite']>;

/** Minimal contract of a provider that can spawn a per-request instance with its own transaction state. */
interface IndependentInstanceCapableProvider {
    CreateIndependentInstance(): Promise<IMetadataProvider>;
}

interface RawBeaconEventBody {
    EventType?: unknown;
    eventType?: unknown;
    Channel?: unknown;
    channel?: unknown;
    VisitorKey?: unknown;
    visitorKey?: unknown;
    SourceEntityID?: unknown;
    sourceEntityId?: unknown;
    SourceRecordID?: unknown;
    sourceRecordId?: unknown;
    SplitTestID?: unknown;
    splitTestId?: unknown;
    SplitTestVariantID?: unknown;
    splitTestVariantId?: unknown;
    CampaignCode?: unknown;
    campaignCode?: unknown;
    UTMSource?: unknown;
    utmSource?: unknown;
    UTMMedium?: unknown;
    utmMedium?: unknown;
    UTMCampaign?: unknown;
    utmCampaign?: unknown;
    UTMTerm?: unknown;
    utmTerm?: unknown;
    UTMContent?: unknown;
    utmContent?: unknown;
    ClickID?: unknown;
    clickId?: unknown;
    ReferrerHost?: unknown;
    referrerHost?: unknown;
    Referrer?: unknown;
    referrer?: unknown;
    PageURL?: unknown;
    pageUrl?: unknown;
    SessionID?: unknown;
    sessionId?: unknown;
    Properties?: unknown;
    properties?: unknown;
    OccurredAt?: unknown;
    occurredAt?: unknown;
    IsWebDriver?: unknown;
    isWebDriver?: unknown;
}

interface ConsentRequestBody {
    TrackingConsentState?: unknown;
    trackingConsentState?: unknown;
    JurisdictionID?: unknown;
    jurisdictionId?: unknown;
    JurisdictionCode?: unknown;
    jurisdictionCode?: unknown;
    ConsentCategories?: unknown;
    consentCategories?: unknown;
    VisitorKey?: unknown;
    visitorKey?: unknown;
}

interface ForgetRequestBody {
    VisitorKey?: unknown;
    visitorKey?: unknown;
    ApplicationID?: unknown;
    applicationId?: unknown;
}

/** Per-response storage for evaluated PublicEdgeGuard context (GC-collected with the Express response). */
const edgeContextByResponse = new WeakMap<Response, PublicEdgeGuardContext>();

/** Returns the evaluated {@link PublicEdgeGuardContext} attached to `res`, if PublicEdgeGuard passed. */
export function GetPublicEdgeGuardContext(res: Response): PublicEdgeGuardContext | undefined {
    return edgeContextByResponse.get(res);
}

/**
 * In-memory sliding-window rate limiter used as fallback when no external Redis ZSET
 * limiter is injected into PublicEdgeGuard. Deterministically prunes expired timestamps per key.
 */
export class InMemorySlidingWindowRateLimiter implements PublicEdgeRateLimiter {
    private readonly buckets = new Map<string, number[]>();
    private nextSweepAtMs = 0;

    public Consume(key: string, maxRequests: number, windowMs: number): PublicEdgeRateLimitDecision {
        const now = Date.now();
        const cutoff = now - windowMs;
        if (now >= this.nextSweepAtMs) {
            this.pruneExpiredBuckets(cutoff);
            this.nextSweepAtMs = now + windowMs;
        }
        const existing = this.buckets.get(key) ?? [];
        const active = existing.filter((ts) => ts > cutoff);

        if (active.length >= maxRequests) {
            const oldestMs = active[0] ?? now;
            const retryAfterMs = Math.max(1000, oldestMs + windowMs - now);
            this.buckets.set(key, active);
            return {
                Allowed: false,
                Remaining: 0,
                RetryAfterSeconds: Math.ceil(retryAfterMs / 1000),
            };
        }

        active.push(now);
        this.buckets.set(key, active);
        return {
            Allowed: true,
            Remaining: Math.max(0, maxRequests - active.length),
            RetryAfterSeconds: 0,
        };
    }

    /** Clears all sliding-window buckets (for deterministic test resets). */
    public Clear(): void {
        this.buckets.clear();
        this.nextSweepAtMs = 0;
    }

    private pruneExpiredBuckets(cutoff: number): void {
        for (const [bucketKey, timestamps] of this.buckets.entries()) {
            const latest = timestamps[timestamps.length - 1];
            if (latest === undefined || latest <= cutoff) {
                this.buckets.delete(bucketKey);
            }
        }
    }
}

function hasRunViewProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRunViewProvider {
    return (
        typeof provider === 'object' &&
        provider !== null &&
        'RunView' in provider &&
        typeof provider.RunView === 'function'
    );
}

function supportsIndependentInstance(
    provider: IMetadataProvider,
): provider is IMetadataProvider & IndependentInstanceCapableProvider {
    if (typeof provider !== 'object' || provider === null || !('CreateIndependentInstance' in provider)) {
        return false;
    }
    const candidate = provider as IMetadataProvider & Partial<IndependentInstanceCapableProvider>;
    return (
        typeof candidate.CreateIndependentInstance === 'function' &&
        candidate.CreateIndependentInstance !== DatabaseProviderBase.prototype.CreateIndependentInstance
    );
}

/** Resolves the `ResolveProvider` provider for one HTTP request (memoized: at most one factory call per request). */
export type BeaconRequestProviderResolver = (req: Request) => Promise<IMetadataProvider | null>;

interface RequestProviderState {
    RequestProviderPromise?: Promise<IMetadataProvider | null>;
    TransactionalProviderPromise?: Promise<IMetadataProvider | null>;
    OwnedIsolatedProviders: Set<IMetadataProvider>;
    TeardownHookAttached: boolean;
    ActiveHandlerDepth: number;
    ReleasePending: boolean;
    Released: boolean;
}

/**
 * Coordinates lazy per-request provider resolution, memoized single-clone transactional provider
 * isolation, `CoreVisitorService` isolated-provider registration (preventing double-cloning and
 * forwarding parent-provider dedup-cache invalidation), and idempotent teardown.
 */
class BeaconRequestProviderManager {
    private readonly stateByRequest = new WeakMap<Request, RequestProviderState>();
    private readonly resolveProviderFn: EngagementBeaconGuardOptions['ResolveProvider'];
    private readonly providerAlreadyIsolated: boolean;
    private readonly parentProvider: IMetadataProvider | null | undefined;

    public constructor(options: EngagementBeaconGuardOptions) {
        this.resolveProviderFn = options.ResolveProvider;
        this.providerAlreadyIsolated = options.ProviderAlreadyIsolated ?? false;
        this.parentProvider = options.ParentProvider;
    }

    public ResolveRequestProvider(req: Request): Promise<IMetadataProvider | null> {
        const state = this.getOrCreateState(req);
        if (state.Released) {
            return Promise.resolve(null);
        }
        if (!state.RequestProviderPromise) {
            state.RequestProviderPromise = this.materializeRequestProvider(state);
        }
        return state.RequestProviderPromise;
    }

    public ResolveTransactionalProvider(req: Request): Promise<IMetadataProvider | null> {
        const state = this.getOrCreateState(req);
        if (state.Released) {
            return Promise.resolve(null);
        }
        if (!state.TransactionalProviderPromise) {
            state.TransactionalProviderPromise = this.materializeTransactionalProvider(req, state);
        }
        return state.TransactionalProviderPromise;
    }

    public AttachResponseTeardown(req: Request, res: Response): void {
        const state = this.getOrCreateState(req);
        if (state.TeardownHookAttached) {
            return;
        }
        state.TeardownHookAttached = true;
        res.once('close', () => {
            if (state.ActiveHandlerDepth > 0) {
                state.ReleasePending = true;
                return;
            }
            void this.ReleaseRequestProviders(req);
        });
    }

    public BeginHandlerScope(req: Request): void {
        const state = this.getOrCreateState(req);
        state.ActiveHandlerDepth++;
    }

    public EndHandlerScope(req: Request): void {
        const state = this.stateByRequest.get(req);
        if (!state) {
            return;
        }
        state.ActiveHandlerDepth = Math.max(0, state.ActiveHandlerDepth - 1);
        if (state.ActiveHandlerDepth === 0 && state.ReleasePending) {
            void this.ReleaseRequestProviders(req);
        }
    }

    /**
     * Releases every router-owned isolated provider materialized during `req`. Returns `undefined`
     * synchronously when no isolated provider was created (zero async overhead on warm-cache paths).
     */
    public ReleaseRequestProviders(req: Request): Promise<void> | undefined {
        const state = this.stateByRequest.get(req);
        if (!state) {
            return undefined;
        }
        state.Released = true;
        state.ReleasePending = false;
        state.RequestProviderPromise = undefined;
        state.TransactionalProviderPromise = undefined;
        if (state.OwnedIsolatedProviders.size === 0) {
            return undefined;
        }
        const toRelease = Array.from(state.OwnedIsolatedProviders);
        state.OwnedIsolatedProviders.clear();
        return Promise.all(toRelease.map((isolated) => ReleaseOwnedIsolatedProvider(isolated))).then(() => undefined);
    }

    private getOrCreateState(req: Request): RequestProviderState {
        let state = this.stateByRequest.get(req);
        if (!state) {
            state = {
                OwnedIsolatedProviders: new Set<IMetadataProvider>(),
                TeardownHookAttached: false,
                ActiveHandlerDepth: 0,
                ReleasePending: false,
                Released: false,
            };
            this.stateByRequest.set(req, state);
        }
        return state;
    }

    private async materializeRequestProvider(state: RequestProviderState): Promise<IMetadataProvider | null> {
        const provider = (await this.resolveProviderFn?.()) ?? null;
        if (provider && this.providerAlreadyIsolated) {
            if (state.Released) {
                await ReleaseOwnedIsolatedProvider(provider);
                return null;
            }
            const parentProvider =
                this.parentProvider !== undefined
                    ? this.parentProvider
                    : Metadata.Provider; // global-provider-ok: link per-request isolated provider to shared global parent for direct-SQL RunView dedup invalidation
            RegisterOwnedIsolatedProvider(provider, parentProvider);
            state.OwnedIsolatedProviders.add(provider);
        }
        return provider;
    }

    private async materializeTransactionalProvider(
        req: Request,
        state: RequestProviderState,
    ): Promise<IMetadataProvider | null> {
        const provider = await this.ResolveRequestProvider(req);
        if (!provider || this.providerAlreadyIsolated || !supportsIndependentInstance(provider)) {
            return provider;
        }
        const isolated = await provider.CreateIndependentInstance();
        if (state.Released) {
            await ReleaseOwnedIsolatedProvider(isolated);
            return null;
        }
        RegisterOwnedIsolatedProvider(isolated, provider);
        state.OwnedIsolatedProviders.add(isolated);
        return isolated;
    }
}

const providerManagersByResolver = new WeakMap<BeaconRequestProviderResolver, BeaconRequestProviderManager>();

/**
 * Creates the request-scoped provider resolver shared by PublicEdgeGuard (endpoint lookup) and the route
 * handlers. A `WeakMap` keyed by the Express request memoizes the (possibly async) `ResolveProvider` result,
 * so a per-request factory such as `CreateIsolatedProvider()` runs at most once per HTTP request; entries are
 * garbage-collected together with the request.
 */
export function CreateBeaconRequestProviderResolver(options: EngagementBeaconGuardOptions): BeaconRequestProviderResolver {
    const manager = new BeaconRequestProviderManager(options);
    const resolver: BeaconRequestProviderResolver = (req: Request) => manager.ResolveRequestProvider(req);
    providerManagersByResolver.set(resolver, manager);
    return resolver;
}

function getOrCreateProviderManager(
    options: EngagementBeaconGuardOptions,
    resolveRequestProvider: BeaconRequestProviderResolver,
): BeaconRequestProviderManager {
    return providerManagersByResolver.get(resolveRequestProvider) ?? new BeaconRequestProviderManager(options);
}

function isCanonicalRateLimiter(
    limiter: IPublicRateLimiter | PublicEdgeRateLimiter,
): limiter is IPublicRateLimiter {
    return 'CheckAndConsume' in limiter && typeof limiter.CheckAndConsume === 'function';
}

function adaptRateLimiter(
    limiter: IPublicRateLimiter | PublicEdgeRateLimiter | undefined,
): IPublicRateLimiter {
    if (!limiter) {
        return new InMemoryPublicRateLimiter();
    }
    if (isCanonicalRateLimiter(limiter)) {
        return limiter;
    }
    return {
        async CheckAndConsume(
            key: string,
            policy: PublicRateLimitPolicy,
            nowMs: number = Date.now(),
        ): Promise<PublicRateLimitDecision> {
            const decision = await limiter.Consume(key, policy.MaxRequests, policy.WindowMs);
            return {
                Allowed: decision.Allowed,
                Limit: policy.MaxRequests,
                Remaining: decision.Remaining,
                ResetAtEpochMs: nowMs + policy.WindowMs,
                RetryAfterSeconds: decision.RetryAfterSeconds,
                Backend: 'memory',
                Key: key,
            };
        },
    };
}

function toRowProjectionFromPolicy(record: PublicEdgePolicyRecord): PublicEndpointRowProjection {
    return {
        ID: record.ID,
        PublicKey: record.PublicKey,
        Slug: null,
        ResourceType: 'Page',
        ResourceTypeDetails: null,
        ResourceEntityID: '',
        ResourceRecordID: '',
        Status: record.Status,
        AllowAnyOrigin: record.AllowAnyOrigin,
        AllowedOrigins: record.AllowedOrigins,
        AllowedFrameDomains: record.AllowedFrameDomains,
        RequireTurnstile: record.RequireTurnstile,
        Configuration: record.Configuration ? JSON.stringify(record.Configuration) : null,
    };
}

function toPolicyRecordFromGuardResult(result: PublicEdgeGuardResult): PublicEdgePolicyRecord {
    const endpoint = result.Endpoint;
    return {
        ID: endpoint?.ID ?? '',
        PublicKey: endpoint?.PublicKey ?? '',
        Status: endpoint?.Status ?? 'Active',
        AllowAnyOrigin: Boolean(endpoint?.AllowAnyOrigin),
        AllowedOrigins: endpoint && endpoint.AllowedOrigins.length > 0 ? JSON.stringify(endpoint.AllowedOrigins) : null,
        AllowedFrameDomains:
            endpoint && endpoint.AllowedFrameDomains.length > 0
                ? JSON.stringify(endpoint.AllowedFrameDomains)
                : null,
        RequireTurnstile: Boolean(endpoint?.RequireTurnstile),
        Configuration: endpoint?.Configuration ?? null,
    };
}

function toRowProjectionFromEntity(entity: MJPublicEndpointEntity): PublicEndpointRowProjection {
    return {
        ID: entity.ID,
        PublicKey: entity.PublicKey,
        Slug: entity.Slug,
        ResourceType: entity.ResourceType,
        ResourceTypeDetails: entity.ResourceTypeDetails,
        ResourceEntityID: entity.ResourceEntityID,
        ResourceRecordID: entity.ResourceRecordID,
        Status: entity.Status,
        AllowAnyOrigin: Boolean(entity.AllowAnyOrigin),
        AllowedOrigins: entity.AllowedOrigins,
        AllowedFrameDomains: entity.AllowedFrameDomains,
        RequireTurnstile: Boolean(entity.RequireTurnstile),
        Configuration: entity.Configuration,
    };
}

/**
 * Loads one `MJ: Public Endpoints` row through the request-scoped provider. Throws (never caches a miss) when the
 * provider cannot run views or the query fails, instead of silently falling back to the global provider.
 */
async function loadEndpointRowFromProvider(
    publicKey: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<PublicEndpointRowProjection | null> {
    if (!hasRunViewProvider(provider)) {
        throw new PublicEndpointLookupError('[EngagementBeaconRouter] The request provider does not implement RunView.');
    }
    const result = await RunView.FromMetadataProvider(provider).RunView<MJPublicEndpointEntity>(
        {
            EntityName: 'MJ: Public Endpoints',
            ExtraFilter: `PublicKey = '${EscapeSQLString(publicKey)}'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'entity_object',
        },
        contextUser,
    );
    if (!result.Success) {
        throw new PublicEndpointLookupError(
            `[EngagementBeaconRouter] Failed to query MJ: Public Endpoints: ${result.ErrorMessage ?? 'unknown error'}`,
        );
    }
    const entity = result.Results?.[0];
    return entity ? toRowProjectionFromEntity(entity) : null;
}

function createBeaconEndpointResolver(options: EngagementBeaconGuardOptions): PublicEndpointResolver {
    const cacheTtlMs = options.CacheTtlMs ?? DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS;
    if (options.ResolveEndpoint) {
        const resolveCustom = options.ResolveEndpoint;
        return new PublicEndpointResolver({
            CacheTtlMs: cacheTtlMs,
            LoadByPublicKey: async (publicKey: string): Promise<PublicEndpointRowProjection | null> => {
                const record = await resolveCustom(publicKey);
                return record ? toRowProjectionFromPolicy(record) : null;
            },
        });
    }
    if (options.ResolveProvider || options.ResolveContextUser) {
        return new PublicEndpointResolver({
            CacheTtlMs: cacheTtlMs,
            // Uses the request-scoped provider PublicEdgeGuard forwards (`lookupOptions.Provider`), never a
            // second `ResolveProvider()` call or the process-global provider.
            LoadByPublicKey: async (publicKey, lookupOptions): Promise<PublicEndpointRowProjection | null> => {
                const provider = lookupOptions?.Provider;
                const contextUser = await options.ResolveContextUser?.();
                if (!provider || !contextUser) {
                    return null;
                }
                return loadEndpointRowFromProvider(publicKey, provider, contextUser);
            },
        });
    }
    return new PublicEndpointResolver({ CacheTtlMs: cacheTtlMs });
}

function buildBeaconPublicEdgeGuard(options: EngagementBeaconGuardOptions): PublicEdgeGuard {
    if (options.Guard) {
        return options.Guard;
    }
    const trustedProxyCount =
        options.TrustedProxyCount !== undefined
            ? options.TrustedProxyCount
            : options.TrustProxyHeaders === true
              ? 1
              : 0;
    const trustCloudflare = options.TrustCloudflareHeaders === true;
    return new PublicEdgeGuard({
        EndpointResolver: createBeaconEndpointResolver(options),
        RateLimiter: adaptRateLimiter(options.RateLimiter),
        IdentityResolver:
            options.IdentityResolver ??
            new PublicClientIdentityResolver({
                TrustedProxyCIDRs: options.TrustedProxyCIDRs,
                TrustedProxyCount: trustedProxyCount,
                TrustCloudflareHeaders: trustCloudflare,
            }),
        TurnstileVerifier: options.TurnstileVerifier,
        HoneypotSecret: options.HoneypotSecret,
        PreflightAllowedOrigins: options.PreflightAllowedOrigins,
        DefaultRateLimitPolicy: {
            WindowMs: DEFAULT_EDGE_RATE_LIMIT_WINDOW_MS,
            MaxRequests: DEFAULT_EDGE_RATE_LIMIT_MAX_REQUESTS,
        },
    });
}

/**
 * Creates a fail-closed {@link PublicEdgeGuard} Express middleware backed by `MJ: Public Endpoints`:
 * publishable key verification, `Status === 'Active'`, fail-closed Origin/CORS allowlist,
 * `Content-Security-Policy: frame-ancestors`, max body bytes, sliding-window rate limiting,
 * bot blocking, Turnstile and honeypot defense, and trusted `Sec-GPC` / country extraction.
 *
 * `resolveRequestProvider` lets {@link CreateEngagementBeaconRouter} share one request-scoped provider between
 * the guard's endpoint lookup and the route handlers (defaults to a guard-private memoizing resolver).
 */
export function CreatePublicEdgeGuardMiddleware(
    options: EngagementBeaconGuardOptions = {},
    resolveRequestProvider: BeaconRequestProviderResolver = CreateBeaconRequestProviderResolver(options),
): RequestHandler {
    const guard = buildBeaconPublicEdgeGuard(options);
    const providerManager = getOrCreateProviderManager(options, resolveRequestProvider);

    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        providerManager.AttachResponseTeardown(req, res);
        providerManager.BeginHandlerScope(req);
        let admitted = false;
        try {
            const result = await guard.EvaluateRequest(req as PublicHttpRequestLike, {
                AllowedMethods: ['POST', 'OPTIONS'],
                SkipWriteBotChecks: true,
                ...(options.PreflightAllowedOrigins !== undefined
                    ? { PreflightAllowedOrigins: options.PreflightAllowedOrigins }
                    : {}),
                ResolveProvider: () => resolveRequestProvider(req),
            });
            applyGuardResultHeaders(res, result);
            admitted = await admitGuardedRequest(req, res, guard, result, options, providerManager);
            if (!admitted) {
                return;
            }
            (req as PublicEdgeGuardedRequest).publicEdgeContext = result;
            edgeContextByResponse.set(res, buildEdgeGuardContext(req, result));
        } catch (err) {
            LogError(`[PublicEdgeGuard] Failed evaluating edge policy: ${err instanceof Error ? err.message : String(err)}`);
            providerManager.EndHandlerScope(req);
            await providerManager.ReleaseRequestProviders(req);
            res.status(500).json({ success: false, errorCode: 'edge_guard_error', error: 'Edge guard evaluation failed.' });
            return;
        } finally {
            if (admitted) {
                providerManager.EndHandlerScope(req);
            }
        }
        next();
    };
}

/** Copies the guard's CORS / CSP headers and enables credentials for explicitly allow-listed origins. */
function applyGuardResultHeaders(res: Response, result: PublicEdgeGuardResult): void {
    for (const [headerName, headerVal] of Object.entries(result.Headers)) {
        res.setHeader(headerName, headerVal);
    }
    const allowOrigin = result.Headers['Access-Control-Allow-Origin'];
    if (result.Allowed && allowOrigin && allowOrigin !== '*' && !result.Endpoint?.AllowAnyOrigin) {
        res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
}

/**
 * Answers preflight / rejected / oversized / malformed / Turnstile / honeypot requests itself and returns
 * `false` for them; returns `true` only when the request may proceed to the route handler (body already parsed).
 */
async function admitGuardedRequest(
    req: Request,
    res: Response,
    guard: PublicEdgeGuard,
    result: PublicEdgeGuardResult,
    options: EngagementBeaconGuardOptions,
    providerManager: BeaconRequestProviderManager,
): Promise<boolean> {
    if (result.PreflightHandled) {
        providerManager.EndHandlerScope(req);
        await providerManager.ReleaseRequestProviders(req);
        res.status(204).end();
        return false;
    }
    if (!result.Allowed) {
        providerManager.EndHandlerScope(req);
        await providerManager.ReleaseRequestProviders(req);
        res.status(result.StatusCode).json({ success: false, errorCode: result.ErrorCode, error: result.ErrorMessage });
        return false;
    }
    const maxBodyBytes = resolveEffectiveMaxBodyBytes(result.Endpoint?.Configuration.MaxBodyBytes);
    if (!(await runBeaconBodyParser(req, res, maxBodyBytes))) {
        providerManager.EndHandlerScope(req);
        await providerManager.ReleaseRequestProviders(req);
        return false;
    }
    const writeBotCheck = await guard.EvaluatePostBodyWriteBotChecks(req as PublicHttpRequestLike, result, {
        HoneypotSecret: options.HoneypotSecret,
        ExpectedTurnstileHostnames: options.ExpectedTurnstileHostnames,
        AllowUnsignedTrapOnlyWhenSecretUnset: true,
    });
    if (!writeBotCheck.Allowed) {
        providerManager.EndHandlerScope(req);
        await providerManager.ReleaseRequestProviders(req);
        res.status(writeBotCheck.StatusCode).json({
            success: false,
            errorCode: writeBotCheck.ErrorCode,
            error: writeBotCheck.ErrorMessage,
        });
        return false;
    }
    return true;
}

/** Builds the evaluated edge context (endpoint, client IP, trusted country, `Sec-GPC`) for downstream handlers. */
function buildEdgeGuardContext(req: Request, result: PublicEdgeGuardResult): PublicEdgeGuardContext {
    return {
        Endpoint: toPolicyRecordFromGuardResult(result),
        EdgeResult: result,
        Origin: ReadRequestOrigin(req.headers.origin),
        ClientIP: result.ClientIdentity?.ClientIp ?? req.ip ?? req.socket?.remoteAddress ?? 'unknown',
        CountryCode: result.ClientIdentity?.CountryCode ?? null,
        GlobalPrivacyControl: ReadRequestHeader(req as PublicHttpRequestLike, 'sec-gpc') === '1',
    };
}

function readStringField(primary: unknown, fallback?: unknown): string | null {
    if (typeof primary === 'string' && primary.trim()) {
        return primary.trim();
    }
    if (typeof fallback === 'string' && fallback.trim()) {
        return fallback.trim();
    }
    return null;
}

/** Validates an optional UUID request field: absent/null/empty yields `null`; non-strings or non-UUIDs fail validation. */
function parseOptionalUuidField(
    primary: unknown,
    fallback?: unknown,
): { Valid: true; Value: string | null } | { Valid: false } {
    const raw = primary ?? fallback;
    if (raw === undefined || raw === null) {
        return { Valid: true, Value: null };
    }
    if (typeof raw !== 'string') {
        return { Valid: false };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return { Valid: true, Value: null };
    }
    return IsValidUUID(trimmed) ? { Valid: true, Value: trimmed } : { Valid: false };
}

function resolveEffectiveMaxBodyBytes(configuredMaxBodyBytes: number | undefined): number {
    if (
        typeof configuredMaxBodyBytes === 'number' &&
        Number.isFinite(configuredMaxBodyBytes) &&
        configuredMaxBodyBytes > 0
    ) {
        return Math.floor(configuredMaxBodyBytes);
    }
    return DEFAULT_BEACON_MAX_BODY_BYTES;
}

/** Error codes emitted while reading a beacon request body. */
type BeaconBodyErrorCode = 'payload_too_large' | 'invalid_body' | 'invalid_json';

const BEACON_BODY_ERROR_MESSAGES: Readonly<Record<BeaconBodyErrorCode, string>> = {
    payload_too_large: 'Beacon payload exceeds body limit.',
    invalid_body: 'Failed reading beacon text payload.',
    invalid_json: 'Beacon payload must be valid JSON.',
};

function sendBodyParseError(res: Response, status: number, errorCode: BeaconBodyErrorCode): void {
    res.status(status).json({ success: false, errorCode, error: BEACON_BODY_ERROR_MESSAGES[errorCode] });
}

function isPayloadTooLargeError(err: unknown): boolean {
    return typeof err === 'object' && err !== null && 'status' in err && err.status === 413;
}

/** True when the declared `Content-Length` already exceeds the endpoint body limit (rejected before reading). */
function isDeclaredBodyTooLarge(req: Request, maxBodyBytes: number): boolean {
    const contentLengthRaw = ReadRequestHeader(req as PublicHttpRequestLike, 'content-length');
    if (!contentLengthRaw) {
        return false;
    }
    const declaredBytes = Number(contentLengthRaw);
    return Number.isFinite(declaredBytes) && declaredBytes > maxBodyBytes;
}

/**
 * Parses the beacon body (JSON, or `text/plain` JSON from `navigator.sendBeacon()`) within `maxBodyBytes`.
 * Sends the error response itself and resolves `false` when the body is oversized or malformed.
 */
function runBeaconBodyParser(req: Request, res: Response, maxBodyBytes: number): Promise<boolean> {
    if (req.body !== undefined) {
        return Promise.resolve(true);
    }
    if (isDeclaredBodyTooLarge(req, maxBodyBytes)) {
        sendBodyParseError(res, 413, 'payload_too_large');
        return Promise.resolve(false);
    }
    const contentType = (req.headers['content-type'] ?? '').toLowerCase();
    return contentType.startsWith('text/plain')
        ? runTextBeaconParser(req, res, maxBodyBytes)
        : runJsonBeaconParser(req, res, maxBodyBytes);
}

function runTextBeaconParser(req: Request, res: Response, maxBodyBytes: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        express.text({ type: 'text/plain', limit: maxBodyBytes })(req, res, (err?: unknown) => {
            if (err) {
                const tooLarge = isPayloadTooLargeError(err);
                sendBodyParseError(res, tooLarge ? 413 : 400, tooLarge ? 'payload_too_large' : 'invalid_body');
                resolve(false);
                return;
            }
            resolve(parseTextBeaconJson(req, res));
        });
    });
}

/** Parses a `text/plain` (sendBeacon) body as JSON in place; an empty body becomes `{}`. */
function parseTextBeaconJson(req: Request, res: Response): boolean {
    if (typeof req.body !== 'string' || !req.body.trim()) {
        req.body = {};
        return true;
    }
    try {
        req.body = JSON.parse(req.body);
        return true;
    } catch {
        sendBodyParseError(res, 400, 'invalid_json');
        return false;
    }
}

function runJsonBeaconParser(req: Request, res: Response, maxBodyBytes: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        express.json({ limit: maxBodyBytes })(req, res, (err?: unknown) => {
            if (err) {
                const tooLarge = isPayloadTooLargeError(err);
                sendBodyParseError(res, tooLarge ? 413 : 400, tooLarge ? 'payload_too_large' : 'invalid_json');
                resolve(false);
                return;
            }
            resolve(true);
        });
    });
}

/** Source / split-test / campaign / UTM / referrer / page / session fields read from a raw beacon item. */
type BeaconContentFields = Pick<
    IngestEngagementEventInput,
    | 'SourceEntityID'
    | 'SourceRecordID'
    | 'SplitTestID'
    | 'SplitTestVariantID'
    | 'CampaignCode'
    | 'UTMSource'
    | 'UTMMedium'
    | 'UTMCampaign'
    | 'UTMTerm'
    | 'UTMContent'
    | 'ClickID'
    | 'ReferrerHost'
    | 'PageURL'
    | 'SessionID'
>;

function readBeaconContentFields(raw: RawBeaconEventBody, req: Request): BeaconContentFields {
    const referrerHeader = typeof req.headers.referer === 'string' ? req.headers.referer : undefined;
    return {
        SourceEntityID: readStringField(raw.SourceEntityID, raw.sourceEntityId),
        SourceRecordID: readStringField(raw.SourceRecordID, raw.sourceRecordId),
        SplitTestID: readStringField(raw.SplitTestID, raw.splitTestId),
        SplitTestVariantID: readStringField(raw.SplitTestVariantID, raw.splitTestVariantId),
        CampaignCode: readStringField(raw.CampaignCode, raw.campaignCode),
        UTMSource: readStringField(raw.UTMSource, raw.utmSource),
        UTMMedium: readStringField(raw.UTMMedium, raw.utmMedium),
        UTMCampaign: readStringField(raw.UTMCampaign, raw.utmCampaign),
        UTMTerm: readStringField(raw.UTMTerm, raw.utmTerm),
        UTMContent: readStringField(raw.UTMContent, raw.utmContent),
        ClickID: readStringField(raw.ClickID, raw.clickId),
        ReferrerHost: readStringField(raw.ReferrerHost, raw.referrerHost) ?? readStringField(raw.Referrer, raw.referrer) ?? referrerHeader ?? null,
        PageURL: readStringField(raw.PageURL, raw.pageUrl),
        SessionID: readStringField(raw.SessionID, raw.sessionId),
    };
}

function readBeaconProperties(raw: RawBeaconEventBody): Record<string, unknown> | string | null {
    const rawProperties = raw.Properties ?? raw.properties;
    return typeof rawProperties === 'string' || (typeof rawProperties === 'object' && rawProperties !== null && !Array.isArray(rawProperties))
        ? (rawProperties as Record<string, unknown> | string)
        : null;
}

function readBeaconBotSignals(req: Request, raw: RawBeaconEventBody): IngestEngagementEventInput['BotSignals'] {
    const header = (name: string): string | null => {
        const value = req.headers[name];
        return typeof value === 'string' ? value : null;
    };
    return {
        UserAgent: header('user-agent'),
        PurposeHeader: header('sec-purpose') ?? header('purpose'),
        XPurposeHeader: header('x-purpose'),
        IsWebDriver: raw.IsWebDriver === true || raw.isWebDriver === true,
    };
}

/**
 * Maps one raw beacon item to an ingest input (or `null` for an invalid type/channel). `requireOptIn` is the
 * trusted unknown-edge-jurisdiction policy carried through to the worker's consent evaluation.
 */
function mapRawBeaconItemToInput(
    raw: RawBeaconEventBody,
    req: Request,
    edgeContext: PublicEdgeGuardContext | undefined,
    resolvedRawVisitorKey: string | undefined,
    requireOptIn: boolean,
): IngestEngagementEventInput | null {
    const rawEventType = readStringField(raw.EventType, raw.eventType);
    const rawChannel = readStringField(raw.Channel, raw.channel) ?? 'Web';
    if (!IsValidEngagementEventType(rawEventType) || !IsValidEngagementChannel(rawChannel)) {
        return null;
    }
    // The first-party mj_vid cookie (and request-level key) always takes precedence over any
    // per-event VisitorKey so individual event payloads cannot override the cookie identity.
    const itemVisitorKey = resolvedRawVisitorKey ?? readStringField(raw.VisitorKey, raw.visitorKey);
    return {
        EventType: rawEventType as EngagementEventType,
        Channel: rawChannel as EngagementChannel,
        // Public beacon never trusts client-supplied VisitorID or pre-hashed VisitorKeyHash;
        // identity comes exclusively from the first-party mj_vid cookie or an explicit raw VisitorKey.
        VisitorID: null,
        VisitorKeyHash: null,
        RawVisitorKey: itemVisitorKey ?? null,
        ...readBeaconContentFields(raw, req),
        Properties: readBeaconProperties(raw),
        OccurredAt: readStringField(raw.OccurredAt, raw.occurredAt) ?? undefined,
        JurisdictionCode: edgeContext?.CountryCode ?? null,
        GlobalPrivacyControl: edgeContext?.GlobalPrivacyControl ?? false,
        RequireOptIn: requireOptIn,
        BotSignals: readBeaconBotSignals(req, raw),
    };
}

function extractRawEventsFromBody(body: unknown): RawBeaconEventBody[] {
    if (!body || typeof body !== 'object') {
        return [];
    }
    const obj = body as Record<string, unknown>;
    const list = obj.events ?? obj.Events;
    if (Array.isArray(list)) {
        return list.filter((item): item is RawBeaconEventBody => typeof item === 'object' && item !== null);
    }
    return [obj as RawBeaconEventBody];
}

function isValidConsentState(value: unknown): value is VisitorTrackingConsentState {
    return value === 'Unknown' || value === 'Granted' || value === 'Denied';
}

interface ResolvedConsentJurisdiction {
    JurisdictionID: string | null;
    JurisdictionCode: string | null;
}

/** An `MJ: Jurisdictions` row (`Status = 'Active'`) matched from a client-supplied `JurisdictionID`. */
interface ActiveBodyJurisdiction {
    ID: string;
    Code: string | null;
}

async function findActiveBodyJurisdiction(
    bodyJurisdictionID: string | null,
    visitorService: CoreVisitorService,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ActiveBodyJurisdiction | null> {
    if (!bodyJurisdictionID) {
        return null;
    }
    const matched = await visitorService.FindActiveJurisdiction(bodyJurisdictionID, null, contextUser, provider);
    return matched ? { ID: matched.ID, Code: matched.Code?.trim().toUpperCase() || null } : null;
}

/** With a trusted (non-opt-in) edge country, a client value is accepted only when it is a stricter opt-in jurisdiction. */
function resolveWithEdgeCountry(
    normalizedEdge: string,
    activeBodyJurisdiction: ActiveBodyJurisdiction | null,
    normalizedBodyCode: string | null,
): ResolvedConsentJurisdiction {
    if (activeBodyJurisdiction && IsOptInTrackingJurisdiction(activeBodyJurisdiction.Code)) {
        return { JurisdictionID: activeBodyJurisdiction.ID, JurisdictionCode: activeBodyJurisdiction.Code };
    }
    if (normalizedBodyCode && IsOptInTrackingJurisdiction(normalizedBodyCode)) {
        return { JurisdictionID: null, JurisdictionCode: normalizedBodyCode };
    }
    return { JurisdictionID: null, JurisdictionCode: normalizedEdge };
}

/**
 * Resolves the jurisdiction PERSISTED by `/consent`:
 * - Edge-detected `CountryCode` takes precedence over request-body jurisdiction fields so clients
 *   cannot spoof a permissive region to unlock tracking/enrichment in opt-in regions (e.g., EU/DE).
 * - Client-supplied `JurisdictionID` or `JurisdictionCode` is accepted only when the edge supplies
 *   no country, or when the client value is strictly stricter (an opt-in jurisdiction).
 * - Any client-supplied `JurisdictionID` is verified against `MJ: Jurisdictions` with `Status = 'Active'`.
 *
 * The unknown-edge opt-in POLICY is decided separately from the edge country alone (see
 * {@link isUnknownJurisdictionOptInRequired}); a body fallback here can never relax it.
 */
async function resolveConsentJurisdiction(
    edgeCountryCode: string | null | undefined,
    bodyJurisdictionID: string | null,
    bodyJurisdictionCode: string | null,
    visitorService: CoreVisitorService,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedConsentJurisdiction> {
    const normalizedEdge = edgeCountryCode?.trim().toUpperCase() || null;
    const normalizedBodyCode = bodyJurisdictionCode?.trim().toUpperCase() || null;
    if (normalizedEdge && IsOptInTrackingJurisdiction(normalizedEdge)) {
        return { JurisdictionID: null, JurisdictionCode: normalizedEdge };
    }
    const activeBody = await findActiveBodyJurisdiction(bodyJurisdictionID, visitorService, contextUser, provider);
    if (normalizedEdge) {
        return resolveWithEdgeCountry(normalizedEdge, activeBody, normalizedBodyCode);
    }
    if (activeBody) {
        return { JurisdictionID: activeBody.ID, JurisdictionCode: activeBody.Code ?? normalizedBodyCode };
    }
    return { JurisdictionID: null, JurisdictionCode: normalizedBodyCode };
}

/** Resolved per-router settings shared by every beacon route handler. */
interface BeaconRouteContext {
    EventService: EngagementEventService;
    VisitorService: CoreVisitorService;
    MaxEventsPerRequest: number;
    RequireOptInWhenJurisdictionUnknown: boolean;
    ReturnVisitorKeyInResponse: boolean;
    CookieOptions: VisitorCookieOptions;
    ResolveContextUser: EngagementBeaconGuardOptions['ResolveContextUser'];
    /** Per-request provider manager coordinating memoized isolation and deterministic teardown. */
    ProviderManager: BeaconRequestProviderManager;
}

/** Visitor-key sources read from a beacon request before any event mapping. */
interface BeaconRequestVisitorKeys {
    /** `mj_vid` cookie value, or the top-level body `VisitorKey` when no cookie is present. */
    RawVisitorKey: string | undefined;
    /** True when no request-level key exists but at least one event carries its own `VisitorKey`. */
    HasPerEventVisitorKey: boolean;
    /** True when any supplied key exceeds {@link MAX_VISITOR_KEY_LENGTH} (request must be rejected). */
    KeyTooLong: boolean;
}

/** Shared cookie attributes (`Secure`, `SameSite`, `Domain`) for minting and clearing `mj_vid`. */
function buildBeaconCookieOptions(options: EngagementBeaconRouterOptions): VisitorCookieOptions {
    return {
        Secure: options.SecureCookies ?? true,
        SameSite: options.CookieSameSite ?? 'Lax',
        Domain: options.CookieDomain?.trim() || undefined,
    };
}

function isVisitorKeyTooLong(key: string | null | undefined): boolean {
    return typeof key === 'string' && key.length > MAX_VISITOR_KEY_LENGTH;
}

/** Reads the cookie / top-level body / per-event visitor keys (cookie always wins). */
function readBeaconRequestVisitorKeys(req: Request, rawItems: RawBeaconEventBody[]): BeaconRequestVisitorKeys {
    let rawVisitorKey = ExtractVisitorKeyFromCookieHeader(req.headers.cookie, VISITOR_COOKIE_NAME);
    if (!rawVisitorKey && req.body && typeof req.body === 'object') {
        const topBody = req.body as Record<string, unknown>;
        const bodyKey = readStringField(topBody.VisitorKey, topBody.visitorKey);
        if (isVisitorKeyTooLong(bodyKey)) {
            return { RawVisitorKey: undefined, HasPerEventVisitorKey: false, KeyTooLong: true };
        }
        rawVisitorKey = bodyKey ?? undefined;
    }
    if (rawVisitorKey) {
        return { RawVisitorKey: rawVisitorKey, HasPerEventVisitorKey: false, KeyTooLong: false };
    }
    let hasPerEventVisitorKey = false;
    for (const item of rawItems) {
        const itemKey = readStringField(item.VisitorKey, item.visitorKey);
        if (isVisitorKeyTooLong(itemKey)) {
            return { RawVisitorKey: undefined, HasPerEventVisitorKey: false, KeyTooLong: true };
        }
        hasPerEventVisitorKey ||= Boolean(itemKey);
    }
    return { RawVisitorKey: undefined, HasPerEventVisitorKey: hasPerEventVisitorKey, KeyTooLong: false };
}

/** Maps raw beacon items into ingest inputs, counting items rejected for invalid type/channel. */
function mapRawBeaconItems(
    rawItems: RawBeaconEventBody[],
    req: Request,
    edgeContext: PublicEdgeGuardContext | undefined,
    rawVisitorKey: string | undefined,
    requireOptIn: boolean,
): { Inputs: IngestEngagementEventInput[]; InvalidCount: number } {
    const inputs: IngestEngagementEventInput[] = [];
    let invalidCount = 0;
    for (const item of rawItems) {
        const mapped = mapRawBeaconItemToInput(item, req, edgeContext, rawVisitorKey, requireOptIn);
        if (mapped) {
            inputs.push(mapped);
        } else {
            invalidCount++;
        }
    }
    return { Inputs: inputs, InvalidCount: invalidCount };
}

/**
 * The trusted unknown-jurisdiction policy: true when the EDGE could not determine the caller's country and
 * the router treats that as an opt-in jurisdiction. Decided from the edge country only — body or persisted
 * jurisdiction codes are never consulted, so they can never relax it.
 */
function isUnknownJurisdictionOptInRequired(
    edgeContext: PublicEdgeGuardContext | undefined,
    requireOptInWhenUnknown: boolean,
): boolean {
    return requireOptInWhenUnknown && !edgeContext?.CountryCode;
}

/**
 * Whether a cookie-less, key-less request may receive a freshly minted `mj_vid`: tracking must be allowed
 * for an `Unknown` consent state in the edge jurisdiction, and an undetectable jurisdiction is treated as
 * opt-in when `requireOptInWhenUnknown` is set.
 */
function isVisitorKeyMintPermitted(
    edgeContext: PublicEdgeGuardContext | undefined,
    requireOptInWhenUnknown: boolean,
): boolean {
    return EvaluateVisitorConsent({
        TrackingConsentState: 'Unknown',
        JurisdictionCode: edgeContext?.CountryCode ?? null,
        RequireOptIn: isUnknownJurisdictionOptInRequired(edgeContext, requireOptInWhenUnknown),
        GlobalPrivacyControl: edgeContext?.GlobalPrivacyControl ?? false,
        IsErased: false,
    }).TrackingAllowed;
}

/**
 * Mints a new raw `mj_vid` only when at least one valid input is human (non-machine) traffic, and attaches
 * it to those human inputs. Bot/crawler/scanner-only batches get no key (returns `undefined`).
 */
function mintVisitorKeyForHumanInputs(inputs: IngestEngagementEventInput[]): string | undefined {
    const humanInputs = inputs.filter((input) => !ClassifyIngestEngagementEventInput(input).IsMachineEvent);
    if (humanInputs.length === 0) {
        return undefined;
    }
    const mintedKey = GenerateVisitorKey();
    for (const input of humanInputs) {
        input.RawVisitorKey = mintedKey;
    }
    return mintedKey;
}

/** Mints (and `Set-Cookie`s) a key for a key-less human request in a permitted jurisdiction; else `undefined`. */
function mintBeaconVisitorKeyIfPermitted(
    res: Response,
    inputs: IngestEngagementEventInput[],
    keys: BeaconRequestVisitorKeys,
    edgeContext: PublicEdgeGuardContext | undefined,
    ctx: BeaconRouteContext,
): string | undefined {
    if (
        keys.RawVisitorKey ||
        keys.HasPerEventVisitorKey ||
        !isVisitorKeyMintPermitted(edgeContext, ctx.RequireOptInWhenJurisdictionUnknown)
    ) {
        return undefined;
    }
    const mintedVisitorKey = mintVisitorKeyForHumanInputs(inputs);
    if (mintedVisitorKey) {
        res.setHeader('Set-Cookie', BuildVisitorSetCookieHeader(mintedVisitorKey, ctx.CookieOptions));
    }
    return mintedVisitorKey;
}

/**
 * JSON `visitorKey` field for a newly minted key. Emitted only when the deployment opts in via
 * `ReturnVisitorKeyInResponse`: otherwise the HttpOnly cookie value is never readable from script.
 */
function buildVisitorKeyResponseField(
    mintedVisitorKey: string | undefined,
    returnVisitorKeyInResponse: boolean,
): { visitorKey?: string } {
    return mintedVisitorKey && returnVisitorKeyInResponse ? { visitorKey: mintedVisitorKey } : {};
}

function sendInvalidVisitorKey(res: Response): void {
    res.status(400).json({
        success: false,
        errorCode: 'invalid_visitor_key',
        error: `Visitor key exceeds maximum length of ${MAX_VISITOR_KEY_LENGTH} characters.`,
    });
}

function sendMissingVisitorKey(res: Response): void {
    res.status(400).json({ success: false, errorCode: 'missing_visitor_key', error: 'mj_vid cookie or visitorKey is required.' });
}

function sendServiceUnavailable(res: Response): void {
    res.status(503).json({ success: false, errorCode: 'service_unavailable', error: 'Visitor service provider unavailable.' });
}

/** Returns an error response body when the batch is empty or exceeds `maxEventsPerRequest`. */
function validateBeaconBatchSize(
    rawItems: RawBeaconEventBody[],
    maxEventsPerRequest: number,
): { errorCode: string; error: string } | null {
    if (rawItems.length === 0) {
        return { errorCode: 'empty_events', error: 'At least one event is required.' };
    }
    if (rawItems.length > maxEventsPerRequest) {
        return {
            errorCode: 'batch_limit_exceeded',
            error: `At most ${maxEventsPerRequest} events are allowed per beacon request.`,
        };
    }
    return null;
}

/**
 * Builds the `/events` + `/beacon` handler. Raw items are mapped and bot-classified BEFORE any `mj_vid`
 * is minted, so machine-only traffic never receives a `Set-Cookie`. Every input carries the trusted
 * unknown-edge-jurisdiction `RequireOptIn` policy to the worker. A newly minted key is echoed as `visitorKey`
 * only when `ReturnVisitorKeyInResponse` is enabled (cross-site deployments whose cookies are blocked).
 */
function finishBeaconIngestResponse(
    req: Request,
    res: Response,
    ctx: BeaconRouteContext,
    sendResponse: () => void,
): void {
    const releasePromise = ctx.ProviderManager.ReleaseRequestProviders(req);
    if (releasePromise) {
        void releasePromise.finally(sendResponse);
        return;
    }
    sendResponse();
}

function createBeaconIngestHandler(ctx: BeaconRouteContext): (req: Request, res: Response) => void {
    return (req: Request, res: Response): void => {
        const edgeContext = GetPublicEdgeGuardContext(res);
        const rawItems = extractRawEventsFromBody(req.body);
        const batchError = validateBeaconBatchSize(rawItems, ctx.MaxEventsPerRequest);
        if (batchError) {
            finishBeaconIngestResponse(req, res, ctx, () => {
                res.status(400).json({ success: false, ...batchError });
            });
            return;
        }
        const keys = readBeaconRequestVisitorKeys(req, rawItems);
        if (keys.KeyTooLong) {
            finishBeaconIngestResponse(req, res, ctx, () => sendInvalidVisitorKey(res));
            return;
        }
        const requireOptIn = isUnknownJurisdictionOptInRequired(edgeContext, ctx.RequireOptInWhenJurisdictionUnknown);
        const { Inputs: inputs, InvalidCount: invalidCount } = mapRawBeaconItems(rawItems, req, edgeContext, keys.RawVisitorKey, requireOptIn);
        const mintedVisitorKey = mintBeaconVisitorKeyIfPermitted(res, inputs, keys, edgeContext, ctx);
        const batchResult = ctx.EventService.EnqueueBatch(inputs);
        finishBeaconIngestResponse(req, res, ctx, () => {
            res.status(202).json({
                success: true,
                accepted: batchResult.AcceptedCount,
                rejected: batchResult.RejectedCount + invalidCount,
                machineEvents: batchResult.MachineEventCount,
                overflowDropped: batchResult.OverflowDroppedCount,
                ...buildVisitorKeyResponseField(mintedVisitorKey, ctx.ReturnVisitorKeyInResponse),
            });
        });
    };
}

/** Provider + context user a transactional handler runs with. */
interface BeaconHandlerDependencies {
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
}

async function resolveHandlerDependencies(req: Request, ctx: BeaconRouteContext): Promise<BeaconHandlerDependencies | null> {
    const provider = await ctx.ProviderManager.ResolveTransactionalProvider(req);
    const contextUser = await ctx.ResolveContextUser?.();
    return provider && contextUser ? { Provider: provider, ContextUser: contextUser } : null;
}

/** Cookie-or-body visitor key shared by `/consent` and `/forget` (cookie always wins). */
interface CookieOrBodyVisitorKey {
    RawVisitorKey: string | undefined;
    TooLong: boolean;
}

function readCookieOrBodyVisitorKey(req: Request, body: { VisitorKey?: unknown; visitorKey?: unknown }): CookieOrBodyVisitorKey {
    const rawVisitorKey =
        ExtractVisitorKeyFromCookieHeader(req.headers.cookie, VISITOR_COOKIE_NAME) ??
        readStringField(body.VisitorKey, body.visitorKey) ??
        undefined;
    return { RawVisitorKey: rawVisitorKey, TooLong: isVisitorKeyTooLong(rawVisitorKey) };
}

/** Validated `/consent` request. */
interface ParsedConsentRequest {
    ConsentState: VisitorTrackingConsentState;
    /** Existing cookie / body key; `undefined` only for a first-time explicit `Granted` (key bootstrap). */
    RawVisitorKey: string | undefined;
    BodyJurisdictionID: string | null;
    BodyJurisdictionCode: string | null;
    Categories: Record<string, boolean> | undefined;
}

function parseConsentCategories(
    body: ConsentRequestBody,
): { Valid: true; Categories: Record<string, boolean> | undefined } | { Valid: false } {
    const rawCategories = body.ConsentCategories ?? body.consentCategories;
    if (rawCategories === undefined || rawCategories === null) {
        return { Valid: true, Categories: undefined };
    }
    if (typeof rawCategories !== 'object' || Array.isArray(rawCategories)) {
        return { Valid: false };
    }
    const proto = Object.getPrototypeOf(rawCategories);
    if (proto !== Object.prototype && proto !== null) {
        return { Valid: false };
    }
    const keys = Object.keys(rawCategories);
    if (keys.length > MAX_CONSENT_CATEGORY_KEYS) {
        return { Valid: false };
    }
    const source = rawCategories as Record<string, unknown>;
    const validated: Record<string, boolean> = {};
    for (const key of keys) {
        const trimmed = key.trim();
        if (
            !trimmed ||
            trimmed !== key ||
            key.length > MAX_CONSENT_CATEGORY_KEY_LENGTH ||
            FORBIDDEN_CONSENT_CATEGORY_KEYS.has(key)
        ) {
            return { Valid: false };
        }
        const value = source[key];
        if (typeof value !== 'boolean') {
            return { Valid: false };
        }
        validated[key] = value;
    }
    return { Valid: true, Categories: validated };
}

/** Validates the `/consent` body; sends the 400 response itself and returns `null` when invalid. */
function parseConsentRequest(req: Request, res: Response): ParsedConsentRequest | null {
    const body = (req.body ?? {}) as ConsentRequestBody;
    const consentState = body.TrackingConsentState ?? body.trackingConsentState;
    if (!isValidConsentState(consentState)) {
        res.status(400).json({ success: false, errorCode: 'invalid_consent_state', error: "TrackingConsentState must be 'Unknown', 'Granted', or 'Denied'." });
        return null;
    }
    const key = readCookieOrBodyVisitorKey(req, body);
    if (key.TooLong) {
        sendInvalidVisitorKey(res);
        return null;
    }
    // Only an explicit grant may bootstrap a brand-new key; `Unknown` / `Denied` still require an existing key.
    if (!key.RawVisitorKey && consentState !== 'Granted') {
        sendMissingVisitorKey(res);
        return null;
    }
    const parsedJurisdictionID = parseOptionalUuidField(body.JurisdictionID, body.jurisdictionId);
    if (!parsedJurisdictionID.Valid) {
        res.status(400).json({
            success: false,
            errorCode: 'invalid_jurisdiction_id',
            error: 'JurisdictionID must be a valid UUID.',
        });
        return null;
    }
    const parsedCategories = parseConsentCategories(body);
    if (!parsedCategories.Valid) {
        res.status(400).json({
            success: false,
            errorCode: 'invalid_consent_categories',
            error: 'ConsentCategories must be an object mapping category names to boolean values.',
        });
        return null;
    }
    return {
        ConsentState: consentState,
        RawVisitorKey: key.RawVisitorKey,
        BodyJurisdictionID: parsedJurisdictionID.Value,
        BodyJurisdictionCode: readStringField(body.JurisdictionCode, body.jurisdictionCode),
        Categories: parsedCategories.Categories,
    };
}

/** Everything a `/consent` request has resolved before persistence. */
interface ConsentRequestContext {
    Request: ParsedConsentRequest;
    Jurisdiction: ResolvedConsentJurisdiction;
    /** Trusted unknown-edge-jurisdiction policy (edge country only; never relaxed by body/persisted jurisdiction). */
    RequireOptIn: boolean;
    GlobalPrivacyControl: boolean;
    Dependencies: BeaconHandlerDependencies;
}

/** Consent decision for the request as submitted (used to gate first-time key bootstrap). */
function evaluateRequestedConsent(consent: ConsentRequestContext): VisitorConsentDecision {
    return EvaluateVisitorConsent({
        TrackingConsentState: consent.Request.ConsentState,
        JurisdictionCode: consent.Jurisdiction.JurisdictionCode,
        RequireOptIn: consent.RequireOptIn,
        GlobalPrivacyControl: consent.GlobalPrivacyControl,
        IsErased: false,
        ConsentCategories: consent.Request.Categories ?? null,
    });
}

/** Persisted visitor after a `/consent` upsert. */
interface PersistedConsentVisitor {
    Visitor: MJVisitorEntity;
    IsErased: boolean;
}

/** Checks whether `visitor` already reflects a stricter reconciled opt-out AND every incoming state/category change. */
function persistedRowHasStricterOptOut(visitor: MJVisitorEntity, consent: ConsentRequestContext): boolean {
    if (visitor.IsErased) {
        return true;
    }
    const cfg = readPersistedConfiguration(visitor);
    if (consent.Request.ConsentState !== 'Granted' && visitor.TrackingConsentState !== consent.Request.ConsentState) {
        return false;
    }
    if (consent.GlobalPrivacyControl && cfg?.GlobalPrivacyControl !== true) {
        return false;
    }
    if (consent.Request.Categories) {
        for (const [category, requestedAllowed] of Object.entries(consent.Request.Categories)) {
            if (requestedAllowed === false && cfg?.ConsentCategories?.[category] !== false) {
                return false;
            }
            if (requestedAllowed === true && cfg?.ConsentCategories?.[category] === undefined) {
                return false;
            }
        }
    }
    if (
        (visitor.TrackingConsentState === 'Denied' || visitor.TrackingConsentState === 'Unknown') &&
        consent.Request.ConsentState === 'Granted'
    ) {
        return true;
    }
    if (cfg?.GlobalPrivacyControl === true && !consent.GlobalPrivacyControl) {
        return true;
    }
    if (consent.Request.Categories && cfg?.ConsentCategories) {
        for (const [category, requestedAllowed] of Object.entries(consent.Request.Categories)) {
            if (requestedAllowed === true && cfg.ConsentCategories[category] === false) {
                return true;
            }
        }
    }
    return false;
}

/** Upserts the visitor for `rawVisitorKey` and updates consent without letting a second write undo a concurrent opt-out. */
async function persistVisitorConsent(
    rawVisitorKey: string,
    consent: ConsentRequestContext,
    visitorService: CoreVisitorService,
): Promise<PersistedConsentVisitor> {
    const { Request: request, Jurisdiction: jurisdiction, Dependencies: deps } = consent;
    const existingOrNew = await visitorService.GetOrCreateVisitor(
        {
            RawVisitorKey: rawVisitorKey,
            JurisdictionID: jurisdiction.JurisdictionID,
            JurisdictionCode: jurisdiction.JurisdictionCode,
            TrackingConsentState: request.ConsentState,
            GlobalPrivacyControl: consent.GlobalPrivacyControl,
            RequireOptIn: consent.RequireOptIn,
            Configuration: request.Categories ? { ConsentCategories: request.Categories } : undefined,
        },
        deps.ContextUser,
        deps.Provider,
    );
    if (
        existingOrNew.Created ||
        existingOrNew.IsErased ||
        persistedRowHasStricterOptOut(existingOrNew.Visitor, consent)
    ) {
        return { Visitor: existingOrNew.Visitor, IsErased: existingOrNew.IsErased };
    }
    const updatedVisitor = await visitorService.UpdateConsentState(
        {
            VisitorID: existingOrNew.Visitor.ID,
            TrackingConsentState: request.ConsentState,
            JurisdictionID: jurisdiction.JurisdictionID ?? undefined,
            JurisdictionCode: jurisdiction.JurisdictionCode,
            GlobalPrivacyControl: consent.GlobalPrivacyControl,
            ConsentCategories: request.Categories,
            PreserveConcurrentOptOut: true,
        },
        deps.ContextUser,
        deps.Provider,
    );
    const effectiveVisitor = updatedVisitor ?? existingOrNew.Visitor;
    return { Visitor: effectiveVisitor, IsErased: Boolean(effectiveVisitor.IsErased || existingOrNew.IsErased) };
}

/** Parsed `Visitor.Configuration` (typed accessor first, JSON fallback) or `null`. */
function readPersistedConfiguration(visitor: MJVisitorEntity): MJVisitorEntity_IVisitorConfiguration | null {
    if (visitor.ConfigurationObject) {
        return visitor.ConfigurationObject;
    }
    if (typeof visitor.Configuration !== 'string' || !visitor.Configuration.trim()) {
        return null;
    }
    try {
        return JSON.parse(visitor.Configuration) as MJVisitorEntity_IVisitorConfiguration;
    } catch {
        return null;
    }
}

/**
 * Final `/consent` decision evaluated against the persisted visitor row so reconciled concurrent opt-outs or
 * erasure take precedence over the caller's request values.
 */
async function evaluateEffectiveConsent(
    persisted: PersistedConsentVisitor,
    consent: ConsentRequestContext,
    visitorService: CoreVisitorService,
): Promise<{ ConsentState: VisitorTrackingConsentState; Decision: VisitorConsentDecision }> {
    let jurisdictionCode = consent.Jurisdiction.JurisdictionCode;
    if (!jurisdictionCode && persisted.Visitor.JurisdictionID) {
        const { ContextUser: contextUser, Provider: provider } = consent.Dependencies;
        const persistedJurisdiction = await visitorService.FindActiveJurisdiction(persisted.Visitor.JurisdictionID, null, contextUser, provider);
        jurisdictionCode = persistedJurisdiction?.Code?.trim().toUpperCase() ?? null;
    }
    const persistedCfg = readPersistedConfiguration(persisted.Visitor);
    const effectiveConsentState: VisitorTrackingConsentState = persisted.IsErased
        ? 'Denied'
        : persisted.Visitor.TrackingConsentState ?? consent.Request.ConsentState;
    const effectiveGpc = persistedCfg?.GlobalPrivacyControl === true || consent.GlobalPrivacyControl;
    const decision = EvaluateVisitorConsent({
        TrackingConsentState: effectiveConsentState,
        JurisdictionCode: jurisdictionCode,
        RequireOptIn: consent.RequireOptIn,
        GlobalPrivacyControl: effectiveGpc,
        IsErased: persisted.IsErased,
        ConsentCategories: persistedCfg?.ConsentCategories ?? consent.Request.Categories ?? null,
    });
    return { ConsentState: effectiveConsentState, Decision: decision };
}

function sendConsentDecision(
    res: Response,
    consentState: VisitorTrackingConsentState,
    decision: VisitorConsentDecision,
    extra: { visitorKey?: string } = {},
): void {
    res.status(200).json({
        success: true,
        trackingConsentState: consentState,
        trackingAllowed: decision.TrackingAllowed,
        enrichmentAllowed: decision.EnrichmentAllowed,
        ...extra,
    });
}

/**
 * Resolves the key `/consent` persists under: the existing cookie/body key, or — for a first-time explicit
 * `Granted` that GPC / denied categories / erasure do not override — a freshly minted key. Returns `undefined`
 * when a keyless grant is overridden (nothing is persisted and no key is minted).
 */
function resolveConsentVisitorKey(consent: ConsentRequestContext): { RawVisitorKey?: string; Minted: boolean } {
    if (consent.Request.RawVisitorKey) {
        return { RawVisitorKey: consent.Request.RawVisitorKey, Minted: false };
    }
    if (!evaluateRequestedConsent(consent).TrackingAllowed) {
        return { Minted: false };
    }
    return { RawVisitorKey: GenerateVisitorKey(), Minted: true };
}

interface CompletedConsentOutcome {
    ConsentState: VisitorTrackingConsentState;
    Decision: VisitorConsentDecision;
    MintedVisitorKey?: string;
}

/** Persists consent and evaluates the effective decision against the saved row without writing the HTTP response. */
async function executeConsent(consent: ConsentRequestContext, ctx: BeaconRouteContext): Promise<CompletedConsentOutcome> {
    const key = resolveConsentVisitorKey(consent);
    if (!key.RawVisitorKey) {
        return { ConsentState: consent.Request.ConsentState, Decision: evaluateRequestedConsent(consent) };
    }
    const persisted = await persistVisitorConsent(key.RawVisitorKey, consent, ctx.VisitorService);
    const evaluated = await evaluateEffectiveConsent(persisted, consent, ctx.VisitorService);
    const mintedVisitorKey = key.Minted && evaluated.Decision.TrackingAllowed ? key.RawVisitorKey : undefined;
    return {
        ConsentState: evaluated.ConsentState,
        Decision: evaluated.Decision,
        MintedVisitorKey: mintedVisitorKey,
    };
}

/**
 * Builds the `/consent` handler: validates the request, decides the unknown-edge opt-in policy from the EDGE
 * country BEFORE any jurisdiction fallback, resolves the persisted jurisdiction, persists, releases any
 * router-owned isolated provider, and then writes the HTTP response.
 */
function createConsentHandler(ctx: BeaconRouteContext): (req: Request, res: Response) => Promise<void> {
    return async (req: Request, res: Response): Promise<void> => {
        try {
            const request = parseConsentRequest(req, res);
            if (!request) {
                await ctx.ProviderManager.ReleaseRequestProviders(req);
                return;
            }
            const outcome = await runConsentTransactionalWork(req, res, request, ctx);
            if (!outcome) {
                sendServiceUnavailable(res);
                return;
            }
            if (outcome.MintedVisitorKey) {
                res.setHeader('Set-Cookie', BuildVisitorSetCookieHeader(outcome.MintedVisitorKey, ctx.CookieOptions));
            }
            sendConsentDecision(
                res,
                outcome.ConsentState,
                outcome.Decision,
                buildVisitorKeyResponseField(outcome.MintedVisitorKey, ctx.ReturnVisitorKeyInResponse),
            );
        } catch (err) {
            LogError(`[EngagementBeaconRouter] /consent failed: ${err instanceof Error ? err.message : String(err)}`);
            await ctx.ProviderManager.ReleaseRequestProviders(req);
            res.status(500).json({ success: false, errorCode: 'consent_update_failed', error: 'Failed updating consent state.' });
        }
    };
}

async function runConsentTransactionalWork(
    req: Request,
    res: Response,
    request: ParsedConsentRequest,
    ctx: BeaconRouteContext,
): Promise<CompletedConsentOutcome | null> {
    ctx.ProviderManager.BeginHandlerScope(req);
    try {
        const deps = await resolveHandlerDependencies(req, ctx);
        if (!deps) {
            return null;
        }
        const edgeContext = GetPublicEdgeGuardContext(res);
        const requireOptIn = isUnknownJurisdictionOptInRequired(edgeContext, ctx.RequireOptInWhenJurisdictionUnknown);
        const jurisdiction = await resolveConsentJurisdiction(
            edgeContext?.CountryCode,
            request.BodyJurisdictionID,
            request.BodyJurisdictionCode,
            ctx.VisitorService,
            deps.ContextUser,
            deps.Provider,
        );
        const globalPrivacyControl = edgeContext?.GlobalPrivacyControl ?? false;
        return await executeConsent(
            { Request: request, Jurisdiction: jurisdiction, RequireOptIn: requireOptIn, GlobalPrivacyControl: globalPrivacyControl, Dependencies: deps },
            ctx,
        );
    } finally {
        ctx.ProviderManager.EndHandlerScope(req);
        await ctx.ProviderManager.ReleaseRequestProviders(req);
    }
}

function sendForgetFailure(res: Response): void {
    res.status(500).json({ success: false, errorCode: 'forget_failed', error: 'Failed erasing visitor.' });
}

/** Clears `mj_vid` (matching attributes) only after a durable, successful erasure. */
function sendForgetResult(res: Response, result: ForgetVisitorResult, cookieOptions: VisitorCookieOptions): void {
    if (!result.Success) {
        LogError(`[EngagementBeaconRouter] /forget failed: ${result.Errors.join('; ') || 'visitor erasure unsuccessful'}`);
        sendForgetFailure(res);
        return;
    }
    res.setHeader('Set-Cookie', BuildVisitorSetCookieHeader('', { ...cookieOptions, MaxAgeSeconds: 0 }));
    res.status(200).json({
        success: true,
        visitorsErased: result.VisitorsErased,
        eventsAnonymized: result.EventsAnonymized,
        notesArchived: result.NotesArchived,
        conversationsCleared: result.ConversationsCleared,
    });
}

/** Builds the `/forget` handler: GDPR erasure (with a durable tombstone for not-yet-persisted keys). */
function createForgetHandler(ctx: BeaconRouteContext): (req: Request, res: Response) => Promise<void> {
    return async (req: Request, res: Response): Promise<void> => {
        try {
            const body = (req.body ?? {}) as ForgetRequestBody;
            const key = readCookieOrBodyVisitorKey(req, body);
            if (key.TooLong) {
                await ctx.ProviderManager.ReleaseRequestProviders(req);
                sendInvalidVisitorKey(res);
                return;
            }
            if (!key.RawVisitorKey) {
                await ctx.ProviderManager.ReleaseRequestProviders(req);
                sendMissingVisitorKey(res);
                return;
            }
            const parsedApplicationID = parseOptionalUuidField(body.ApplicationID, body.applicationId);
            if (!parsedApplicationID.Valid) {
                await ctx.ProviderManager.ReleaseRequestProviders(req);
                res.status(400).json({
                    success: false,
                    errorCode: 'invalid_application_id',
                    error: 'ApplicationID must be a valid UUID.',
                });
                return;
            }
            const result = await runForgetTransactionalWork(req, key.RawVisitorKey, parsedApplicationID.Value ?? undefined, ctx);
            if (!result) {
                sendServiceUnavailable(res);
                return;
            }
            sendForgetResult(res, result, ctx.CookieOptions);
        } catch (err) {
            LogError(`[EngagementBeaconRouter] /forget failed: ${err instanceof Error ? err.message : String(err)}`);
            await ctx.ProviderManager.ReleaseRequestProviders(req);
            sendForgetFailure(res);
        }
    };
}

async function runForgetTransactionalWork(
    req: Request,
    rawVisitorKey: string,
    applicationID: string | undefined,
    ctx: BeaconRouteContext,
): Promise<ForgetVisitorResult | null> {
    ctx.ProviderManager.BeginHandlerScope(req);
    try {
        const deps = await resolveHandlerDependencies(req, ctx);
        if (!deps) {
            return null;
        }
        return await ctx.VisitorService.ForgetVisitor(
            { RawVisitorKey: rawVisitorKey, ApplicationID: applicationID },
            deps.ContextUser,
            deps.Provider,
        );
    } finally {
        ctx.ProviderManager.EndHandlerScope(req);
        await ctx.ProviderManager.ReleaseRequestProviders(req);
    }
}

/** Parses the body (within the endpoint's MaxBodyBytes) when an externally supplied guard did not. */
function createDeferredBodyParserMiddleware(providerManager: BeaconRequestProviderManager): RequestHandler {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (req.body !== undefined) {
            next();
            return;
        }
        const edgeContext = GetPublicEdgeGuardContext(res);
        const maxBodyBytes = resolveEffectiveMaxBodyBytes(edgeContext?.Endpoint.Configuration?.MaxBodyBytes);
        if (await runBeaconBodyParser(req, res, maxBodyBytes)) {
            next();
            return;
        }
        await providerManager.ReleaseRequestProviders(req);
    };
}

function buildBeaconRouteContext(
    options: EngagementBeaconRouterOptions,
    providerManager: BeaconRequestProviderManager,
): BeaconRouteContext {
    return {
        EventService: options.EventService ?? EngagementEventService.Instance,
        VisitorService: options.VisitorService ?? CoreVisitorService.Instance,
        MaxEventsPerRequest: Math.max(1, options.MaxEventsPerRequest ?? DEFAULT_ENGAGEMENT_MAX_EVENTS_PER_REQUEST),
        RequireOptInWhenJurisdictionUnknown: options.RequireOptInWhenJurisdictionUnknown ?? true,
        ReturnVisitorKeyInResponse: options.ReturnVisitorKeyInResponse ?? false,
        CookieOptions: buildBeaconCookieOptions(options),
        ResolveContextUser: options.ResolveContextUser,
        ProviderManager: providerManager,
    };
}

/**
 * Creates the public engagement beacon Express router protected by {@link PublicEdgeGuard}.
 * Mount exclusively through {@link MountEngagementBeaconRoute} (or `app.use(ApiRoute(...), ...)`).
 * One request-scoped provider (at most one `ResolveProvider()` call per request, allocated lazily only
 * on endpoint cache miss, session token resolution, or `/consent` / `/forget`) is shared by the guard
 * and route handlers, registered with {@link CoreVisitorService} to prevent double-cloning and preserve
 * parent-provider dedup invalidation, and deterministically torn down when the request finishes.
 */
export function CreateEngagementBeaconRouter(options: EngagementBeaconRouterOptions = {}): Router {
    const router = express.Router();
    const resolveRequestProvider = CreateBeaconRequestProviderResolver(options);
    const providerManager = getOrCreateProviderManager(options, resolveRequestProvider);
    const ctx = buildBeaconRouteContext(options, providerManager);

    router.use((req: Request, res: Response, next: NextFunction) => {
        providerManager.AttachResponseTeardown(req, res);
        next();
    });

    // Evaluate PublicEdgeGuard BEFORE parsing the request body so missing/unknown keys,
    // inactive endpoints, disallowed origins, oversized Content-Length headers, and rate-limited
    // callers are rejected without reading or JSON-parsing untrusted payloads.
    router.use(options.PublicEdgeGuard ?? CreatePublicEdgeGuardMiddleware(options, resolveRequestProvider));
    router.use(createDeferredBodyParserMiddleware(providerManager));

    const handleBeaconIngest = createBeaconIngestHandler(ctx);
    router.post('/events', handleBeaconIngest);
    router.post('/beacon', handleBeaconIngest);
    router.post('/consent', createConsentHandler(ctx));
    router.post('/forget', createForgetHandler(ctx));
    return router;
}

/**
 * Mounts the PublicEdgeGuard-protected engagement event beacon router on `app` using a
 * caller-supplied `ApiRoute`-compatible path composer (keeps this module importable without
 * triggering `config.ts` database validation). Production callers use {@link MountEngagementBeaconRoute}.
 */
export function MountEngagementBeaconWithResolver(
    app: Application,
    resolveRoute: (subpath: string) => string,
    options: EngagementBeaconRouterOptions = {},
): string {
    const mountPath = resolveRoute(ENGAGEMENT_BEACON_MOUNT_PATH);
    app.use(mountPath, CreateEngagementBeaconRouter(options));
    return mountPath;
}

/**
 * High-level router facade for the PublicEdgeGuard-protected engagement beacon endpoints
 * (`/events`, `/beacon`, `/consent`, `/forget`), mounted strictly via `ApiRoute()`.
 */
export class EngagementBeaconRouter {
    /** Relative mount path composed under `MJAPI_BASE_PATH` via `ApiRoute()`. */
    public static readonly MountPath = ENGAGEMENT_BEACON_MOUNT_PATH;

    private readonly router: Router;

    public constructor(options: EngagementBeaconRouterOptions = {}) {
        this.router = CreateEngagementBeaconRouter(options);
    }

    /** Underlying Express router protected by {@link CreatePublicEdgeGuardMiddleware}. */
    public get Router(): Router {
        return this.router;
    }

    /** Mounts this router on `app` through a caller-supplied `ApiRoute`-compatible composer. */
    public Mount(app: Application, resolveRoute: (subpath: string) => string): string {
        const mountPath = resolveRoute(EngagementBeaconRouter.MountPath);
        app.use(mountPath, this.router);
        return mountPath;
    }

    /** Creates a standalone Express router protected by PublicEdgeGuard. */
    public static CreateRouter(options: EngagementBeaconRouterOptions = {}): Router {
        return CreateEngagementBeaconRouter(options);
    }

    /** Creates the fail-closed PublicEdgeGuard middleware backed by `MJ: Public Endpoints`. */
    public static CreatePublicEdgeGuard(options: EngagementBeaconGuardOptions = {}): RequestHandler {
        return CreatePublicEdgeGuardMiddleware(options);
    }

    /** Mounts a new beacon router on `app` using an `ApiRoute`-compatible resolver. */
    public static MountWithResolver(
        app: Application,
        resolveRoute: (subpath: string) => string,
        options: EngagementBeaconRouterOptions = {},
    ): string {
        return MountEngagementBeaconWithResolver(app, resolveRoute, options);
    }
}
