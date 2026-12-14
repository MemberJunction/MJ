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
import { EscapeSQLString } from '@memberjunction/global';
import { NormalizeOrigin, ReadRequestOrigin } from '../requestOrigin.js';
import {
    BuildVisitorSetCookieHeader,
    CoreVisitorService,
    EvaluateVisitorConsent,
    ExtractVisitorKeyFromCookieHeader,
    GenerateVisitorKey,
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
import { BotEventClassifier } from './BotEventClassifier.js';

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

/** 30s endpoint-policy cache TTL so Active/Paused/AllowedOrigins changes propagate promptly without per-request DB hits. */
export const DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS = 30_000;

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

/** Evaluated edge context attached to `res.locals.publicEdgeContext` after PublicEdgeGuard succeeds. */
export interface PublicEdgeGuardContext {
    Endpoint: PublicEdgePolicyRecord;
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

/** Options for {@link CreatePublicEdgeGuardMiddleware}. */
export interface PublicEdgeGuardOptions {
    /** Resolves an `MJ: Public Endpoints` policy by publishable key. */
    ResolveEndpoint?: PublicEdgeEndpointResolver;
    /** Provider factory used by the default `MJ: Public Endpoints` resolver. */
    ResolveProvider?: () => IMetadataProvider | null | undefined;
    /** Context user factory used by the default `MJ: Public Endpoints` resolver. */
    ResolveContextUser?: () => Promise<UserInfo | null | undefined> | UserInfo | null | undefined;
    /** Optional custom rate limiter (defaults to an in-memory sliding-window limiter). */
    RateLimiter?: PublicEdgeRateLimiter;
    /** Whether to trust `X-Forwarded-For` when determining client IP (default true). */
    TrustProxyHeaders?: boolean;
    /** Endpoint cache TTL in milliseconds (default {@link DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS}). */
    CacheTtlMs?: number;
}

/** Options for {@link CreateEngagementBeaconRouter} and {@link MountEngagementBeaconRoute}. */
export interface EngagementBeaconRouterOptions extends PublicEdgeGuardOptions {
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
    VisitorID?: unknown;
    visitorId?: unknown;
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

function parseJsonStringArray(raw: string | null | undefined): string[] {
    const trimmed = raw?.trim();
    if (!trimmed) {
        return [];
    }
    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
            return parsed.filter((v): v is string => typeof v === 'string').map((s) => s.trim()).filter(Boolean);
        }
    } catch {
        return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
    }
    return [];
}

function parseAllowedOriginsList(raw: string | null | undefined): string[] {
    return parseJsonStringArray(raw).map((entry) => NormalizeOrigin(entry)).filter(Boolean);
}

function buildFrameAncestorsHeader(allowedFrameDomains: string | null | undefined): string {
    const domains = parseJsonStringArray(allowedFrameDomains).filter(
        (d) => !/[\r\n;]/.test(d),
    );
    if (domains.length === 0) {
        return "frame-ancestors 'none'";
    }
    return `frame-ancestors ${domains.join(' ')}`;
}

function extractClientIP(req: Request, trustProxy: boolean): string {
    if (trustProxy) {
        const forwarded = req.headers['x-forwarded-for'];
        const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
        if (typeof raw === 'string' && raw.trim()) {
            const first = raw.split(',')[0]?.trim();
            if (first) {
                return first;
            }
        }
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
}

function extractCountryCode(req: Request): string | null {
    const candidates = [
        req.headers['cf-ipcountry'],
        req.headers['x-vercel-ip-country'],
        req.headers['x-mj-country'],
    ];
    for (const raw of candidates) {
        const val = Array.isArray(raw) ? raw[0] : raw;
        if (typeof val === 'string') {
            const code = val.trim().toUpperCase();
            if (/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(code) && code !== 'XX' && code !== 'T1') {
                return code;
            }
        }
    }
    return null;
}

function readPublicKeyFromRequest(req: Request): string | null {
    const headerVal = req.headers[PUBLIC_ENDPOINT_KEY_HEADER];
    const fromHeader = Array.isArray(headerVal) ? headerVal[0] : headerVal;
    if (typeof fromHeader === 'string' && fromHeader.trim()) {
        return fromHeader.trim();
    }
    const queryVal = req.query?.publicKey;
    if (typeof queryVal === 'string' && queryVal.trim()) {
        return queryVal.trim();
    }
    if (req.body && typeof req.body === 'object') {
        const bodyRecord = req.body as Record<string, unknown>;
        const fromBody = bodyRecord.publicKey ?? bodyRecord.PublicKey;
        if (typeof fromBody === 'string' && fromBody.trim()) {
            return fromBody.trim();
        }
    }
    return null;
}

function parseEndpointConfiguration(
    entity: MJPublicEndpointEntity,
): MJPublicEndpointEntity_IPublicEndpointConfiguration | null {
    if (entity.ConfigurationObject) {
        return entity.ConfigurationObject;
    }
    if (!entity.Configuration) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(entity.Configuration);
        return typeof parsed === 'object' && parsed !== null
            ? (parsed as MJPublicEndpointEntity_IPublicEndpointConfiguration)
            : null;
    } catch {
        return null;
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

function createDefaultEndpointResolver(options: PublicEdgeGuardOptions): PublicEdgeEndpointResolver {
    const ttlMs = options.CacheTtlMs ?? DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS;
    const cache = new Map<string, { Record: PublicEdgePolicyRecord | null; ExpiresAtMs: number }>();
    let nextSweepAtMs = 0;

    return async (publicKey: string): Promise<PublicEdgePolicyRecord | null> => {
        const now = Date.now();
        if (now >= nextSweepAtMs) {
            for (const [key, entry] of cache.entries()) {
                if (entry.ExpiresAtMs <= now) {
                    cache.delete(key);
                }
            }
            nextSweepAtMs = now + ttlMs;
        }
        const cached = cache.get(publicKey);
        if (cached && cached.ExpiresAtMs > now) {
            return cached.Record;
        }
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
        const record: PublicEdgePolicyRecord | null = entity
            ? {
                ID: entity.ID,
                PublicKey: entity.PublicKey,
                Status: entity.Status,
                AllowAnyOrigin: Boolean(entity.AllowAnyOrigin),
                AllowedOrigins: entity.AllowedOrigins,
                AllowedFrameDomains: entity.AllowedFrameDomains,
                RequireTurnstile: Boolean(entity.RequireTurnstile),
                Configuration: parseEndpointConfiguration(entity),
            }
            : null;
        cache.set(publicKey, { Record: record, ExpiresAtMs: now + ttlMs });
        return record;
    };
}

function applyCorsAndCspHeaders(
    res: Response,
    endpoint: PublicEdgePolicyRecord,
    origin: string | undefined,
): void {
    res.setHeader('Content-Security-Policy', buildFrameAncestorsHeader(endpoint.AllowedFrameDomains));
    res.setHeader('Vary', 'Origin');
    if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
    } else if (endpoint.AllowAnyOrigin) {
        res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-MJ-Public-Key');
}

function isHoneypotTriggered(req: Request, endpoint: PublicEdgePolicyRecord): boolean {
    const honeypot = endpoint.Configuration?.Honeypot;
    if (!honeypot?.Enabled || !req.body || typeof req.body !== 'object') {
        return false;
    }
    const fieldName = honeypot.FieldName?.trim() || '_mj_hp';
    const value = (req.body as Record<string, unknown>)[fieldName];
    return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Creates a fail-closed PublicEdgeGuard Express middleware enforcing `MJ: Public Endpoints`
 * policy: publishable key verification, `Status === 'Active'`, fail-closed Origin/CORS allowlist,
 * `Content-Security-Policy: frame-ancestors`, max body bytes, sliding-window rate limiting,
 * honeypot defense, and `Sec-GPC` / country extraction.
 */
export function CreatePublicEdgeGuardMiddleware(options: PublicEdgeGuardOptions = {}): RequestHandler {
    const resolveEndpoint = options.ResolveEndpoint ?? createDefaultEndpointResolver(options);
    const rateLimiter = options.RateLimiter ?? new InMemorySlidingWindowRateLimiter();
    const trustProxy = options.TrustProxyHeaders ?? true;

    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const publicKey = readPublicKeyFromRequest(req);
            if (!publicKey) {
                res.status(403).json({ success: false, errorCode: 'missing_public_key', error: 'A valid public endpoint key is required.' });
                return;
            }

            const endpoint = await resolveEndpoint(publicKey);
            if (!endpoint) {
                res.status(403).json({ success: false, errorCode: 'invalid_public_key', error: 'Unknown public endpoint key.' });
                return;
            }
            if (endpoint.Status !== 'Active') {
                res.status(403).json({ success: false, errorCode: 'endpoint_inactive', error: 'Public endpoint is not active.' });
                return;
            }

            const origin = ReadRequestOrigin(req.headers.origin);
            if (!endpoint.AllowAnyOrigin) {
                const allowedOrigins = parseAllowedOriginsList(endpoint.AllowedOrigins);
                if (!origin || allowedOrigins.length === 0 || !allowedOrigins.includes(origin)) {
                    res.status(403).json({ success: false, errorCode: 'origin_not_allowed', error: 'Origin is not permitted for this public endpoint.' });
                    return;
                }
            }

            applyCorsAndCspHeaders(res, endpoint, origin);

            if (req.method.toUpperCase() === 'OPTIONS') {
                res.status(204).end();
                return;
            }

            const maxBodyBytes = endpoint.Configuration?.MaxBodyBytes ?? DEFAULT_BEACON_MAX_BODY_BYTES;
            const contentLengthHeader = req.headers['content-length'];
            const contentLength = typeof contentLengthHeader === 'string' ? Number.parseInt(contentLengthHeader, 10) : 0;
            const estimatedBodyBytes =
                Number.isFinite(contentLength) && contentLength > 0
                    ? contentLength
                    : req.body !== undefined
                        ? Buffer.byteLength(typeof req.body === 'string' ? req.body : JSON.stringify(req.body), 'utf8')
                        : 0;
            if (estimatedBodyBytes > maxBodyBytes) {
                res.status(413).json({ success: false, errorCode: 'payload_too_large', error: `Payload exceeds maximum size of ${maxBodyBytes} bytes.` });
                return;
            }

            const clientIP = extractClientIP(req, trustProxy);
            const ratePolicy = endpoint.Configuration?.RateLimit;
            const windowMs = ratePolicy?.WindowMs ?? DEFAULT_EDGE_RATE_LIMIT_WINDOW_MS;
            const maxRequests = ratePolicy?.MaxRequests ?? DEFAULT_EDGE_RATE_LIMIT_MAX_REQUESTS;
            const limitDecision = await rateLimiter.Consume(`${endpoint.PublicKey}:${clientIP}`, maxRequests, windowMs);
            if (!limitDecision.Allowed) {
                res.setHeader('Retry-After', String(limitDecision.RetryAfterSeconds));
                res.status(429).json({ success: false, errorCode: 'rate_limited', error: 'Too many requests.' });
                return;
            }

            if (isHoneypotTriggered(req, endpoint)) {
                res.status(403).json({ success: false, errorCode: 'honeypot_rejected', error: 'Request rejected by edge protection.' });
                return;
            }

            if (endpoint.Configuration?.BlockKnownBots === true) {
                const botResult = BotEventClassifier.Classify({
                    UserAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
                });
                if (botResult.IsMachineEvent) {
                    res.status(403).json({ success: false, errorCode: 'bot_blocked', error: 'Automated traffic is not permitted on this endpoint.' });
                    return;
                }
            }

            const gpcHeader = req.headers['sec-gpc'];
            const gpcValue = Array.isArray(gpcHeader) ? gpcHeader[0] : gpcHeader;
            const edgeContext: PublicEdgeGuardContext = {
                Endpoint: endpoint,
                Origin: origin,
                ClientIP: clientIP,
                CountryCode: extractCountryCode(req),
                GlobalPrivacyControl: gpcValue?.trim() === '1',
            };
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

function parseBeaconBodyMiddleware(maxBodyBytes: number): RequestHandler {
    const jsonParser = express.json({ limit: maxBodyBytes });
    const textParser = express.text({ type: 'text/plain', limit: maxBodyBytes });

    return (req: Request, res: Response, next: NextFunction): void => {
        const contentType = (req.headers['content-type'] ?? '').toLowerCase();
        if (contentType.startsWith('text/plain')) {
            textParser(req, res, (err?: unknown) => {
                if (err) {
                    res.status(400).json({ success: false, errorCode: 'invalid_body', error: 'Failed reading beacon text payload.' });
                    return;
                }
                if (typeof req.body === 'string' && req.body.trim()) {
                    try {
                        req.body = JSON.parse(req.body);
                    } catch {
                        res.status(400).json({ success: false, errorCode: 'invalid_json', error: 'Beacon payload must be valid JSON.' });
                        return;
                    }
                } else {
                    req.body = {};
                }
                next();
            });
            return;
        }
        jsonParser(req, res, (err?: unknown) => {
            if (err) {
                const status = typeof err === 'object' && err !== null && 'status' in err && (err as { status: unknown }).status === 413 ? 413 : 400;
                res.status(status).json({
                    success: false,
                    errorCode: status === 413 ? 'payload_too_large' : 'invalid_json',
                    error: status === 413 ? 'Beacon payload exceeds body limit.' : 'Beacon payload must be valid JSON.',
                });
                return;
            }
            next();
        });
    };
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
    const itemVisitorKey = readStringField(raw.VisitorKey, raw.visitorKey) ?? resolvedRawVisitorKey;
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
        VisitorID: readStringField(raw.VisitorID, raw.visitorId),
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

    // Parse body before PublicEdgeGuard so body.publicKey and honeypot fields can be inspected.
    router.use(parseBeaconBodyMiddleware(DEFAULT_BEACON_MAX_BODY_BYTES));
    router.use(guardMiddleware);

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

        const initialConsent = EvaluateVisitorConsent({
            TrackingConsentState: 'Unknown',
            JurisdictionCode: edgeContext?.CountryCode ?? null,
            GlobalPrivacyControl: edgeContext?.GlobalPrivacyControl ?? false,
            IsErased: false,
        });
        if (!rawVisitorKey && initialConsent.TrackingAllowed) {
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
        const jurisdictionID = readStringField(body.JurisdictionID, body.jurisdictionId);
        const jurisdictionCode = readStringField(body.JurisdictionCode, body.jurisdictionCode) ?? edgeContext?.CountryCode ?? null;
        const rawCategories = body.ConsentCategories ?? body.consentCategories;
        const categories =
            typeof rawCategories === 'object' && rawCategories !== null && !Array.isArray(rawCategories)
                ? (rawCategories as Record<string, boolean>)
                : undefined;

        try {
            const existingOrNew = await visitorService.GetOrCreateVisitor(
                {
                    RawVisitorKey: rawVisitorKey,
                    JurisdictionID: jurisdictionID,
                    JurisdictionCode: jurisdictionCode,
                    TrackingConsentState: consentState,
                    GlobalPrivacyControl: edgeContext?.GlobalPrivacyControl ?? false,
                    Configuration: categories ? { ConsentCategories: categories } : undefined,
                },
                contextUser,
                provider,
            );
            if (!existingOrNew.Created && !existingOrNew.IsErased) {
                await visitorService.UpdateConsentState(
                    {
                        VisitorID: existingOrNew.Visitor.ID,
                        TrackingConsentState: consentState,
                        JurisdictionID: jurisdictionID ?? undefined,
                        JurisdictionCode: jurisdictionCode,
                        GlobalPrivacyControl: edgeContext?.GlobalPrivacyControl ?? false,
                        ConsentCategories: categories,
                    },
                    contextUser,
                    provider,
                );
            }
            const decision = EvaluateVisitorConsent({
                TrackingConsentState: consentState,
                JurisdictionCode: jurisdictionCode,
                GlobalPrivacyControl: edgeContext?.GlobalPrivacyControl ?? false,
                IsErased: existingOrNew.IsErased,
                ConsentCategories: categories ?? null,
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
        res.setHeader(
            'Set-Cookie',
            BuildVisitorSetCookieHeader('', { MaxAgeSeconds: 0, Secure: secureCookies }),
        );
        res.status(200).json({
            success: true,
            visitorsErased: result.VisitorsErased,
            notesArchived: result.NotesArchived,
            conversationsCleared: result.ConversationsCleared,
        });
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
    public static CreatePublicEdgeGuard(options: PublicEdgeGuardOptions = {}): RequestHandler {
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
