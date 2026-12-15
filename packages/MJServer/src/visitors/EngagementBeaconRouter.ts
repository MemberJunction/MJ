/**
 * @fileoverview Public HTTP engagement event beacon router mounted strictly via {@link ApiRoute}
 * and protected by {@link PublicEdgeGuard} (`MJ: Public Endpoints` fail-closed CORS/Origin gate,
 * CSP `frame-ancestors`, rate limiting, max body bytes, and honeypot filtering).
 *
 * Routes (relative to `ApiRoute('/engagement')`):
 * - `POST /events`  — accepts a single event or `{ events: [...] }` batch, classifies machine hits,
 *                     hashes `mj_vid`, buffers into `EngagementEventService` (`engagement.ingest`),
 *                     and answers `202 Accepted` without synchronous DB writes.
 * - `POST /beacon`  — alias supporting `navigator.sendBeacon()` (`text/plain` or `application/json`).
 * - `POST /consent` — updates `Visitor.TrackingConsentState` and `JurisdictionID`.
 * - `POST /forget`  — executes GDPR `CoreVisitorService.ForgetVisitor` and clears `mj_vid`.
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
    LogError,
    RunView,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJPublicEndpointEntity,
    MJPublicEndpointEntity_IPublicEndpointConfiguration,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    type PublicRateLimitDecision,
    type PublicRateLimitPolicy,
} from '@memberjunction/global';
import {
    DEFAULT_HONEYPOT_FIELD_NAME,
    DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS,
    InMemoryPublicRateLimiter,
    IsHoneypotTrapPopulated,
    PublicClientIdentityResolver,
    PublicEdgeGuard,
    PublicEndpointResolver,
    ReadRequestHeader,
    type IPublicRateLimiter,
    type PublicEdgeGuardResult,
    type PublicEdgeGuardedRequest,
    type PublicEndpointRowProjection,
    type PublicHttpRequestLike,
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
    VISITOR_COOKIE_NAME,
    type VisitorTrackingConsentState,
} from './CoreVisitorService.js';
import {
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
    /** Provider factory used by the default `MJ: Public Endpoints` resolver. */
    ResolveProvider?: () => IMetadataProvider | null | undefined;
    /** Context user factory used by the default `MJ: Public Endpoints` resolver. */
    ResolveContextUser?: () => Promise<UserInfo | null | undefined> | UserInfo | null | undefined;
    /** Optional custom rate limiter (`IPublicRateLimiter` or {@link PublicEdgeRateLimiter}; defaults to {@link InMemoryPublicRateLimiter}). */
    RateLimiter?: IPublicRateLimiter | PublicEdgeRateLimiter;
    /** Optional pre-configured {@link PublicClientIdentityResolver} for proxy IP/geo extraction. */
    IdentityResolver?: PublicClientIdentityResolver;
    /** Whether to trust reverse-proxy forwarding and geo headers (`X-Forwarded-For`, `CF-IPCountry`) when determining client IP and country (default true). */
    TrustProxyHeaders?: boolean;
    /** Endpoint cache TTL in milliseconds (default {@link DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS}). */
    CacheTtlMs?: number;
    /** Optional HMAC secret forwarded to {@link PublicEdgeGuard} for signed honeypot tokens. */
    HoneypotSecret?: string;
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
    /** Whether newly minted `mj_vid` cookies set the `Secure` attribute (default true). */
    SecureCookies?: boolean;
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
            LoadByPublicKey: async (publicKey: string): Promise<PublicEndpointRowProjection | null> => {
                const provider = options.ResolveProvider?.();
                const contextUser = await options.ResolveContextUser?.();
                if (!provider || !contextUser) {
                    return null;
                }
                const rv =
                    typeof RunView.FromMetadataProvider === 'function' && hasRunViewProvider(provider)
                        ? RunView.FromMetadataProvider(provider)
                        : new RunView();
                const result = await rv.RunView<MJPublicEndpointEntity>(
                    {
                        EntityName: 'MJ: Public Endpoints',
                        ExtraFilter: `PublicKey = '${EscapeSQLString(publicKey)}'`,
                        MaxRows: 1,
                        SkipTotalRowCount: true,
                        ResultType: 'entity_object',
                    },
                    contextUser,
                );
                const entity = result.Success && result.Results && result.Results.length > 0 ? result.Results[0] : null;
                if (!entity) {
                    return null;
                }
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
            },
        });
    }
    return new PublicEndpointResolver({ CacheTtlMs: cacheTtlMs });
}

function readFallbackCountryCode(req: Request): string | null {
    const raw = ReadRequestHeader(req as PublicHttpRequestLike, 'x-mj-country');
    if (!raw) {
        return null;
    }
    const code = raw.trim().toUpperCase();
    return /^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(code) && code !== 'XX' && code !== 'T1' ? code : null;
}

function isBeaconHoneypotTripped(req: Request, result: PublicEdgeGuardResult): boolean {
    const honeypot = result.Endpoint?.Configuration.Honeypot;
    if (!honeypot?.Enabled || !req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return false;
    }
    const fieldName = honeypot.FieldName?.trim() || DEFAULT_HONEYPOT_FIELD_NAME;
    return IsHoneypotTrapPopulated((req.body as Record<string, unknown>)[fieldName]);
}

function buildBeaconPublicEdgeGuard(options: EngagementBeaconGuardOptions): PublicEdgeGuard {
    if (options.Guard) {
        return options.Guard;
    }
    const trustProxy = options.TrustProxyHeaders ?? true;
    return new PublicEdgeGuard({
        EndpointResolver: createBeaconEndpointResolver(options),
        RateLimiter: adaptRateLimiter(options.RateLimiter),
        IdentityResolver:
            options.IdentityResolver ??
            new PublicClientIdentityResolver({
                TrustedProxyCount: trustProxy ? 1 : 0,
                TrustCloudflareHeaders: trustProxy,
            }),
        HoneypotSecret: options.HoneypotSecret,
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
 * bot blocking, honeypot trap defense, and trusted `Sec-GPC` / country extraction.
 */
export function CreatePublicEdgeGuardMiddleware(options: EngagementBeaconGuardOptions = {}): RequestHandler {
    const guard = buildBeaconPublicEdgeGuard(options);
    const trustProxy = options.TrustProxyHeaders ?? true;

    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const result = await guard.EvaluateRequest(req as PublicHttpRequestLike, {
                AllowedMethods: ['POST', 'OPTIONS'],
                SkipWriteBotChecks: true,
                Provider: options.ResolveProvider?.() ?? undefined,
            });

            for (const [headerName, headerVal] of Object.entries(result.Headers)) {
                res.setHeader(headerName, headerVal);
            }
            const allowOrigin = result.Headers['Access-Control-Allow-Origin'];
            if (result.Allowed && result.Endpoint && !result.Endpoint.AllowAnyOrigin && allowOrigin && allowOrigin !== '*') {
                res.setHeader('Access-Control-Allow-Credentials', 'true');
            }

            if (result.PreflightHandled) {
                res.status(204).end();
                return;
            }
            if (!result.Allowed) {
                res.status(result.StatusCode).json({
                    success: false,
                    errorCode: result.ErrorCode,
                    error: result.ErrorMessage,
                });
                return;
            }

            const effectiveMaxBodyBytes = resolveEffectiveMaxBodyBytes(result.Endpoint?.Configuration.MaxBodyBytes);
            const bodyParsed = await runBeaconBodyParser(req, res, effectiveMaxBodyBytes);
            if (!bodyParsed) {
                return;
            }

            if (isBeaconHoneypotTripped(req, result)) {
                res.status(403).json({
                    success: false,
                    errorCode: 'honeypot_failed',
                    error: 'Request rejected by edge protection.',
                });
                return;
            }

            const gpcValue = ReadRequestHeader(req as PublicHttpRequestLike, 'sec-gpc');
            const edgeContext: PublicEdgeGuardContext = {
                Endpoint: toPolicyRecordFromGuardResult(result),
                EdgeResult: result,
                Origin: ReadRequestOrigin(req.headers.origin),
                ClientIP: result.ClientIdentity?.ClientIp ?? req.ip ?? req.socket?.remoteAddress ?? 'unknown',
                CountryCode: result.ClientIdentity?.CountryCode ?? (trustProxy ? readFallbackCountryCode(req) : null),
                GlobalPrivacyControl: gpcValue === '1',
            };
            (req as PublicEdgeGuardedRequest).publicEdgeContext = result;
            edgeContextByResponse.set(res, edgeContext);
            next();
        } catch (err) {
            LogError(`[PublicEdgeGuard] Failed evaluating edge policy: ${err instanceof Error ? err.message : String(err)}`);
            res.status(500).json({ success: false, errorCode: 'edge_guard_error', error: 'Edge guard evaluation failed.' });
        }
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

function runBeaconBodyParser(req: Request, res: Response, maxBodyBytes: number): Promise<boolean> {
    if (req.body !== undefined) {
        return Promise.resolve(true);
    }
    const contentLengthRaw = ReadRequestHeader(req as PublicHttpRequestLike, 'content-length');
    if (contentLengthRaw) {
        const declaredBytes = Number(contentLengthRaw);
        if (Number.isFinite(declaredBytes) && declaredBytes > maxBodyBytes) {
            res.status(413).json({
                success: false,
                errorCode: 'payload_too_large',
                error: 'Beacon payload exceeds body limit.',
            });
            return Promise.resolve(false);
        }
    }

    const contentType = (req.headers['content-type'] ?? '').toLowerCase();
    return new Promise<boolean>((resolve) => {
        if (contentType.startsWith('text/plain')) {
            const textParser = express.text({ type: 'text/plain', limit: maxBodyBytes });
            textParser(req, res, (err?: unknown) => {
                if (err) {
                    const status =
                        typeof err === 'object' && err !== null && 'status' in err && (err as { status: unknown }).status === 413
                            ? 413
                            : 400;
                    res.status(status).json({
                        success: false,
                        errorCode: status === 413 ? 'payload_too_large' : 'invalid_body',
                        error:
                            status === 413
                                ? 'Beacon payload exceeds body limit.'
                                : 'Failed reading beacon text payload.',
                    });
                    resolve(false);
                    return;
                }
                if (typeof req.body === 'string' && req.body.trim()) {
                    try {
                        req.body = JSON.parse(req.body);
                    } catch {
                        res.status(400).json({
                            success: false,
                            errorCode: 'invalid_json',
                            error: 'Beacon payload must be valid JSON.',
                        });
                        resolve(false);
                        return;
                    }
                } else {
                    req.body = {};
                }
                resolve(true);
            });
            return;
        }

        const jsonParser = express.json({ limit: maxBodyBytes });
        jsonParser(req, res, (err?: unknown) => {
            if (err) {
                const status =
                    typeof err === 'object' && err !== null && 'status' in err && (err as { status: unknown }).status === 413
                        ? 413
                        : 400;
                res.status(status).json({
                    success: false,
                    errorCode: status === 413 ? 'payload_too_large' : 'invalid_json',
                    error:
                        status === 413
                            ? 'Beacon payload exceeds body limit.'
                            : 'Beacon payload must be valid JSON.',
                });
                resolve(false);
                return;
            }
            resolve(true);
        });
    });
}

function mapRawBeaconItemToInput(
    raw: RawBeaconEventBody,
    req: Request,
    edgeContext: PublicEdgeGuardContext | undefined,
    resolvedRawVisitorKey: string | undefined,
): IngestEngagementEventInput | null {
    const rawEventType = readStringField(raw.EventType, raw.eventType);
    if (!IsValidEngagementEventType(rawEventType)) {
        return null;
    }
    const rawChannel = readStringField(raw.Channel, raw.channel) ?? 'Web';
    if (!IsValidEngagementChannel(rawChannel)) {
        return null;
    }
    // The first-party mj_vid cookie (and request-level key) always takes precedence over any
    // per-event VisitorKey so individual event payloads cannot override the cookie identity.
    const itemVisitorKey = resolvedRawVisitorKey ?? readStringField(raw.VisitorKey, raw.visitorKey);
    const rawProperties = raw.Properties ?? raw.properties;
    const properties: Record<string, unknown> | string | null =
        typeof rawProperties === 'string' || (typeof rawProperties === 'object' && rawProperties !== null && !Array.isArray(rawProperties))
            ? (rawProperties as Record<string, unknown> | string)
            : null;
    const rawOccurredAt = readStringField(raw.OccurredAt, raw.occurredAt);
    const referrerHeader = typeof req.headers.referer === 'string' ? req.headers.referer : undefined;

    return {
        EventType: rawEventType as EngagementEventType,
        Channel: rawChannel as EngagementChannel,
        // Public beacon never trusts client-supplied VisitorID or pre-hashed VisitorKeyHash;
        // identity comes exclusively from the first-party mj_vid cookie or an explicit raw VisitorKey.
        VisitorID: null,
        VisitorKeyHash: null,
        RawVisitorKey: itemVisitorKey ?? null,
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
        Properties: properties,
        OccurredAt: rawOccurredAt ?? undefined,
        JurisdictionCode: edgeContext?.CountryCode ?? null,
        GlobalPrivacyControl: edgeContext?.GlobalPrivacyControl ?? false,
        BotSignals: {
            UserAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
            PurposeHeader: typeof req.headers['sec-purpose'] === 'string' ? req.headers['sec-purpose'] : typeof req.headers.purpose === 'string' ? req.headers.purpose : null,
            XPurposeHeader: typeof req.headers['x-purpose'] === 'string' ? req.headers['x-purpose'] : null,
            IsWebDriver: raw.IsWebDriver === true || raw.isWebDriver === true,
        },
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

/**
 * Resolves the effective jurisdiction for `/consent`:
 * - Edge-detected `CountryCode` takes precedence over request-body jurisdiction fields so clients
 *   cannot spoof a permissive region to unlock tracking/enrichment in opt-in regions (e.g., EU/DE).
 * - Client-supplied `JurisdictionID` or `JurisdictionCode` is accepted only when the edge supplies
 *   no country, or when the client value is strictly stricter (an opt-in jurisdiction).
 * - Any client-supplied `JurisdictionID` is verified against `MJ: Jurisdictions` with `Status = 'Active'`.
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

    let activeBodyJurisdiction: { ID: string; Code: string | null } | null = null;
    if (bodyJurisdictionID) {
        const matched = await visitorService.FindActiveJurisdiction(
            bodyJurisdictionID,
            null,
            contextUser,
            provider,
        );
        if (matched) {
            activeBodyJurisdiction = {
                ID: matched.ID,
                Code: matched.Code?.trim().toUpperCase() || null,
            };
        }
    }

    if (normalizedEdge) {
        if (activeBodyJurisdiction && IsOptInTrackingJurisdiction(activeBodyJurisdiction.Code)) {
            return {
                JurisdictionID: activeBodyJurisdiction.ID,
                JurisdictionCode: activeBodyJurisdiction.Code,
            };
        }
        if (normalizedBodyCode && IsOptInTrackingJurisdiction(normalizedBodyCode)) {
            return { JurisdictionID: null, JurisdictionCode: normalizedBodyCode };
        }
        return { JurisdictionID: null, JurisdictionCode: normalizedEdge };
    }

    if (activeBodyJurisdiction) {
        return {
            JurisdictionID: activeBodyJurisdiction.ID,
            JurisdictionCode: activeBodyJurisdiction.Code ?? normalizedBodyCode,
        };
    }
    return { JurisdictionID: null, JurisdictionCode: normalizedBodyCode };
}

/**
 * Creates the public engagement beacon Express router protected by {@link PublicEdgeGuard}.
 * Mount exclusively through {@link MountEngagementBeaconRoute} (or `app.use(ApiRoute(...), ...)`).
 */
export function CreateEngagementBeaconRouter(options: EngagementBeaconRouterOptions = {}): Router {
    const router = express.Router();
    const eventService = options.EventService ?? EngagementEventService.Instance;
    const visitorService = options.VisitorService ?? CoreVisitorService.Instance;
    const maxEventsPerRequest = Math.max(1, options.MaxEventsPerRequest ?? DEFAULT_ENGAGEMENT_MAX_EVENTS_PER_REQUEST);
    const secureCookies = options.SecureCookies ?? true;
    const guardMiddleware = options.PublicEdgeGuard ?? CreatePublicEdgeGuardMiddleware(options);

    // Evaluate PublicEdgeGuard BEFORE parsing the request body so missing/unknown keys,
    // inactive endpoints, disallowed origins, oversized Content-Length headers, and rate-limited
    // callers are rejected without reading or JSON-parsing untrusted payloads.
    router.use(guardMiddleware);
    router.use(async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (req.body !== undefined) {
            next();
            return;
        }
        const edgeContext = GetPublicEdgeGuardContext(res);
        const maxBodyBytes = resolveEffectiveMaxBodyBytes(edgeContext?.Endpoint.Configuration?.MaxBodyBytes);
        const parsed = await runBeaconBodyParser(req, res, maxBodyBytes);
        if (parsed) {
            next();
        }
    });

    const handleBeaconIngest = (req: Request, res: Response): void => {
        const edgeContext = GetPublicEdgeGuardContext(res);
        const rawItems = extractRawEventsFromBody(req.body);
        if (rawItems.length === 0) {
            res.status(400).json({ success: false, errorCode: 'empty_events', error: 'At least one event is required.' });
            return;
        }
        if (rawItems.length > maxEventsPerRequest) {
            res.status(400).json({
                success: false,
                errorCode: 'batch_limit_exceeded',
                error: `At most ${maxEventsPerRequest} events are allowed per beacon request.`,
            });
            return;
        }

        let rawVisitorKey = ExtractVisitorKeyFromCookieHeader(req.headers.cookie, VISITOR_COOKIE_NAME);
        if (!rawVisitorKey && req.body && typeof req.body === 'object') {
            const topBody = req.body as Record<string, unknown>;
            const bodyKey = readStringField(topBody.VisitorKey, topBody.visitorKey);
            if (bodyKey && bodyKey.length > MAX_VISITOR_KEY_LENGTH) {
                res.status(400).json({
                    success: false,
                    errorCode: 'invalid_visitor_key',
                    error: `Visitor key exceeds maximum length of ${MAX_VISITOR_KEY_LENGTH} characters.`,
                });
                return;
            }
            rawVisitorKey = bodyKey ?? undefined;
        }

        let hasPerEventVisitorKey = false;
        if (!rawVisitorKey) {
            for (const item of rawItems) {
                const itemKey = readStringField(item.VisitorKey, item.visitorKey);
                if (itemKey) {
                    if (itemKey.length > MAX_VISITOR_KEY_LENGTH) {
                        res.status(400).json({
                            success: false,
                            errorCode: 'invalid_visitor_key',
                            error: `Visitor key exceeds maximum length of ${MAX_VISITOR_KEY_LENGTH} characters.`,
                        });
                        return;
                    }
                    hasPerEventVisitorKey = true;
                }
            }
        }

        const initialConsent = EvaluateVisitorConsent({
            TrackingConsentState: 'Unknown',
            JurisdictionCode: edgeContext?.CountryCode ?? null,
            GlobalPrivacyControl: edgeContext?.GlobalPrivacyControl ?? false,
            IsErased: false,
        });
        if (!rawVisitorKey && !hasPerEventVisitorKey && initialConsent.TrackingAllowed) {
            rawVisitorKey = GenerateVisitorKey();
            res.setHeader(
                'Set-Cookie',
                BuildVisitorSetCookieHeader(rawVisitorKey, { Secure: secureCookies }),
            );
        }

        const inputs: IngestEngagementEventInput[] = [];
        let invalidCount = 0;
        for (const item of rawItems) {
            const mapped = mapRawBeaconItemToInput(item, req, edgeContext, rawVisitorKey);
            if (mapped) {
                inputs.push(mapped);
            } else {
                invalidCount++;
            }
        }

        const batchResult = eventService.EnqueueBatch(inputs);
        res.status(202).json({
            success: true,
            accepted: batchResult.AcceptedCount,
            rejected: batchResult.RejectedCount + invalidCount,
            machineEvents: batchResult.MachineEventCount,
            overflowDropped: batchResult.OverflowDroppedCount,
        });
    };

    router.post('/events', handleBeaconIngest);
    router.post('/beacon', handleBeaconIngest);

    router.post('/consent', async (req: Request, res: Response): Promise<void> => {
        try {
            const provider = options.ResolveProvider?.();
            const contextUser = await options.ResolveContextUser?.();
            if (!provider || !contextUser) {
                res.status(503).json({ success: false, errorCode: 'service_unavailable', error: 'Visitor service provider unavailable.' });
                return;
            }
            const body = (req.body ?? {}) as ConsentRequestBody;
            const consentState = body.TrackingConsentState ?? body.trackingConsentState;
            if (!isValidConsentState(consentState)) {
                res.status(400).json({ success: false, errorCode: 'invalid_consent_state', error: "TrackingConsentState must be 'Unknown', 'Granted', or 'Denied'." });
                return;
            }
            const rawVisitorKey =
                ExtractVisitorKeyFromCookieHeader(req.headers.cookie, VISITOR_COOKIE_NAME) ??
                readStringField(body.VisitorKey, body.visitorKey) ??
                undefined;
            if (!rawVisitorKey) {
                res.status(400).json({ success: false, errorCode: 'missing_visitor_key', error: 'mj_vid cookie or visitorKey is required.' });
                return;
            }
            if (rawVisitorKey.length > MAX_VISITOR_KEY_LENGTH) {
                res.status(400).json({
                    success: false,
                    errorCode: 'invalid_visitor_key',
                    error: `Visitor key exceeds maximum length of ${MAX_VISITOR_KEY_LENGTH} characters.`,
                });
                return;
            }

            const edgeContext = GetPublicEdgeGuardContext(res);
            const bodyJurisdictionID = readStringField(body.JurisdictionID, body.jurisdictionId);
            const bodyJurisdictionCode = readStringField(body.JurisdictionCode, body.jurisdictionCode);
            const resolvedJurisdiction = await resolveConsentJurisdiction(
                edgeContext?.CountryCode,
                bodyJurisdictionID,
                bodyJurisdictionCode,
                visitorService,
                contextUser,
                provider,
            );
            const rawCategories = body.ConsentCategories ?? body.consentCategories;
            const categories =
                typeof rawCategories === 'object' && rawCategories !== null && !Array.isArray(rawCategories)
                    ? (rawCategories as Record<string, boolean>)
                    : undefined;

            const existingOrNew = await visitorService.GetOrCreateVisitor(
                {
                    RawVisitorKey: rawVisitorKey,
                    JurisdictionID: resolvedJurisdiction.JurisdictionID,
                    JurisdictionCode: resolvedJurisdiction.JurisdictionCode,
                    TrackingConsentState: consentState,
                    GlobalPrivacyControl: edgeContext?.GlobalPrivacyControl ?? false,
                    Configuration: categories ? { ConsentCategories: categories } : undefined,
                },
                contextUser,
                provider,
            );
            let persistedVisitor = existingOrNew.Visitor;
            if (!existingOrNew.Created && !existingOrNew.IsErased) {
                const updatedVisitor = await visitorService.UpdateConsentState(
                    {
                        VisitorID: existingOrNew.Visitor.ID,
                        TrackingConsentState: consentState,
                        JurisdictionID: resolvedJurisdiction.JurisdictionID ?? undefined,
                        JurisdictionCode: resolvedJurisdiction.JurisdictionCode,
                        GlobalPrivacyControl: edgeContext?.GlobalPrivacyControl ?? false,
                        ConsentCategories: categories,
                    },
                    contextUser,
                    provider,
                );
                if (updatedVisitor) {
                    persistedVisitor = updatedVisitor;
                }
            }
            let effectiveJurisdictionCode = resolvedJurisdiction.JurisdictionCode;
            if (!effectiveJurisdictionCode && persistedVisitor.JurisdictionID) {
                const persistedJurisdiction = await visitorService.FindActiveJurisdiction(
                    persistedVisitor.JurisdictionID,
                    null,
                    contextUser,
                    provider,
                );
                effectiveJurisdictionCode = persistedJurisdiction?.Code?.trim().toUpperCase() ?? null;
            }
            let effectiveCategories: Record<string, boolean> | null = categories ?? null;
            if (persistedVisitor.ConfigurationObject?.ConsentCategories) {
                effectiveCategories = persistedVisitor.ConfigurationObject.ConsentCategories;
            } else if (typeof persistedVisitor.Configuration === 'string' && persistedVisitor.Configuration.trim()) {
                try {
                    const parsedCfg = JSON.parse(persistedVisitor.Configuration) as { ConsentCategories?: Record<string, boolean> };
                    if (parsedCfg?.ConsentCategories) {
                        effectiveCategories = parsedCfg.ConsentCategories;
                    }
                } catch {
                    // fall back to request categories
                }
            }
            const decision = EvaluateVisitorConsent({
                TrackingConsentState: consentState,
                JurisdictionCode: effectiveJurisdictionCode,
                GlobalPrivacyControl: edgeContext?.GlobalPrivacyControl ?? false,
                IsErased: existingOrNew.IsErased,
                ConsentCategories: effectiveCategories,
            });
            res.status(200).json({
                success: true,
                trackingConsentState: consentState,
                trackingAllowed: decision.TrackingAllowed,
                enrichmentAllowed: decision.EnrichmentAllowed,
            });
        } catch (err) {
            LogError(`[EngagementBeaconRouter] /consent failed: ${err instanceof Error ? err.message : String(err)}`);
            res.status(500).json({ success: false, errorCode: 'consent_update_failed', error: 'Failed updating consent state.' });
        }
    });

    router.post('/forget', async (req: Request, res: Response): Promise<void> => {
        try {
            const provider = options.ResolveProvider?.();
            const contextUser = await options.ResolveContextUser?.();
            if (!provider || !contextUser) {
                res.status(503).json({ success: false, errorCode: 'service_unavailable', error: 'Visitor service provider unavailable.' });
                return;
            }
            const body = (req.body ?? {}) as ForgetRequestBody;
            const rawVisitorKey =
                ExtractVisitorKeyFromCookieHeader(req.headers.cookie, VISITOR_COOKIE_NAME) ??
                readStringField(body.VisitorKey, body.visitorKey) ??
                undefined;
            if (!rawVisitorKey) {
                res.status(400).json({ success: false, errorCode: 'missing_visitor_key', error: 'mj_vid cookie or visitorKey is required.' });
                return;
            }
            if (rawVisitorKey.length > MAX_VISITOR_KEY_LENGTH) {
                res.status(400).json({
                    success: false,
                    errorCode: 'invalid_visitor_key',
                    error: `Visitor key exceeds maximum length of ${MAX_VISITOR_KEY_LENGTH} characters.`,
                });
                return;
            }
            const applicationID = readStringField(body.ApplicationID, body.applicationId) ?? undefined;

            const result = await visitorService.ForgetVisitor(
                {
                    RawVisitorKey: rawVisitorKey,
                    ApplicationID: applicationID,
                },
                contextUser,
                provider,
            );
            if (!result.Success) {
                LogError(
                    `[EngagementBeaconRouter] /forget failed: ${result.Errors.join('; ') || 'visitor erasure unsuccessful'}`,
                );
                res.status(500).json({
                    success: false,
                    errorCode: 'forget_failed',
                    error: 'Failed erasing visitor.',
                });
                return;
            }
            res.setHeader(
                'Set-Cookie',
                BuildVisitorSetCookieHeader('', { MaxAgeSeconds: 0, Secure: secureCookies }),
            );
            res.status(200).json({
                success: true,
                visitorsErased: result.VisitorsErased,
                eventsAnonymized: result.EventsAnonymized,
                notesArchived: result.NotesArchived,
                conversationsCleared: result.ConversationsCleared,
            });
        } catch (err) {
            LogError(`[EngagementBeaconRouter] /forget failed: ${err instanceof Error ? err.message : String(err)}`);
            res.status(500).json({ success: false, errorCode: 'forget_failed', error: 'Failed erasing visitor.' });
        }
    });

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
