/**
 * @fileoverview Core `PublicEdgeGuard` orchestrating fail-closed CORS, CSP `frame-ancestors`,
 * trusted proxy IP/geo resolution, atomic Redis/in-memory rate limiting, Turnstile
 * hostname/remoteip verification, signed-timestamp honeypot checks, and scoped
 * public session verification for all public-facing endpoints.
 *
 * @module @memberjunction/server/publicEdge
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { type IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    NormalizePublicRateLimitPolicy,
    type PublicClientIdentity,
    type PublicRateLimitDecision,
    type PublicRateLimitPolicy,
    type PublicTrackingContext,
} from '@memberjunction/global';
import { NormalizeOrigin, ReadRequestOrigin } from '../requestOrigin.js';
import { LooksLikeBot } from '../realtimeWidget/widgetCore.js';
import { InMemoryPublicRateLimiter, type IPublicRateLimiter } from './InMemoryPublicRateLimiter.js';
import {
    PublicClientIdentityResolver,
    ReadRequestHeader,
    type PublicHttpRequestLike,
} from './PublicClientIdentityResolver.js';
import {
    IsValidPublicEndpointKey,
    PublicEndpointResolver,
    type ResolvedPublicEndpoint,
} from './PublicEndpointResolver.js';
import { TurnstileVerifier } from './TurnstileVerifier.js';
import {
    VerifyHoneypot,
    DEFAULT_HONEYPOT_FIELD_NAME,
    InMemoryHoneypotReplayStore,
    IsHoneypotTrapPopulated,
    type HoneypotReplayStore,
} from './HoneypotValidator.js';
import {
    PublicSessionTokenService,
    type PublicSessionClaims,
} from './PublicSessionTokenService.js';

const WRITE_METHODS = new Set<string>(['POST', 'PUT', 'PATCH', 'DELETE']);
const MS_PER_SECOND = 1_000; // Unit conversion: converts ResetAtEpochMs to integer seconds for RateLimit-Reset header
const DEFAULT_PREFLIGHT_MAX_AGE_SECONDS = 86_400; // ProtocolLimit: 24h Access-Control-Max-Age CORS preflight cache duration
const MAX_RATE_LIMIT_KEY_SEGMENT_LENGTH = 128; // ResourceGuard: caps client/proxy-supplied rate-limit bucket key segments
const DEFAULT_CORS_ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const BASE_CORS_ALLOW_HEADERS: readonly string[] = [
    'Content-Type',
    'Authorization',
    'X-MJ-Public-Key',
    'X-Public-Endpoint-Key',
    'X-Turnstile-Token',
    'CF-Turnstile-Response',
    'X-MJ-Honeypot-Token',
];
const SAFE_HTTP_HEADER_NAME_PATTERN = /^[A-Za-z0-9-]+$/;

const PROTECTED_SECURITY_HEADERS = new Set<string>([
    'content-security-policy',
    'x-frame-options',
    'access-control-allow-origin',
    'access-control-allow-credentials',
    'access-control-allow-methods',
    'access-control-allow-headers',
]);

/**
 * Error codes emitted when {@link PublicEdgeGuard} denies or challenges a request.
 */
export type PublicEdgeErrorCode =
    | 'endpoint_not_found'
    | 'endpoint_lookup_unavailable'
    | 'endpoint_inactive'
    | 'cors_origin_denied'
    | 'payload_too_large'
    | 'bot_rejected'
    | 'rate_limited'
    | 'turnstile_failed'
    | 'honeypot_failed'
    | 'session_invalid';

/**
 * Options passed to {@link PublicEdgeGuard.EvaluateRequest} and Express middleware.
 */
export interface PublicEdgeGuardRequestOptions {
    /**
     * Publishable key (`pk_live_...`) if not read from route params/headers/query/body.
     * Prefer supplying this from a URL path segment or query parameter when cross-origin browser
     * `OPTIONS` preflights must resolve per-endpoint CORS policies (browsers omit custom headers
     * and request bodies during preflight).
     */
    EndpointKey?: string;
    /** Optional pre-resolved `ResolvedPublicEndpoint` (skips `EndpointResolver`). */
    Endpoint?: ResolvedPublicEndpoint;
    /** Optional expected Turnstile hostnames (defaults to hostnames derived from `AllowedOrigins` and `ServerOrigin`). */
    ExpectedTurnstileHostnames?: readonly string[];
    /** Explicit canonical origin of MJAPI itself (only matched for same-origin when `AllowSameOrigin` is true). */
    ServerOrigin?: string;
    /** Whether requests whose `Origin` exactly equals `ServerOrigin` are permitted when `AllowedOrigins` is empty. */
    AllowSameOrigin?: boolean;
    /**
     * Optional explicit route-level origin allowlist used ONLY to negotiate browser `OPTIONS`
     * preflights when `EndpointKey` is carried in a custom header (`X-MJ-Public-Key` /
     * `X-Public-Endpoint-Key`) and therefore absent from the preflight request. Non-allowed origins
     * remain strictly denied fail-closed, and the follow-up request is still evaluated against the
     * resolved endpoint's own `AllowedOrigins`.
     */
    PreflightAllowedOrigins?: readonly string[];
    /** Optional explicit CORS `Access-Control-Allow-Methods` list (defaults to `GET, POST, PUT, PATCH, DELETE, OPTIONS`). */
    AllowedMethods?: readonly string[];
    /** Require a valid `PublicSessionTokenService` Bearer/envelope token on the request. */
    RequireSessionToken?: boolean;
    /** Optional required scope inside the public session token (e.g. `'public:submit'`). */
    RequiredScope?: string;
    /** Skip Turnstile and Honeypot write checks (for non-submission reads or custom sub-routes). */
    SkipWriteBotChecks?: boolean;
    /** Explicit HMAC secret used when endpoint enables `Configuration.Honeypot`. */
    HoneypotSecret?: string;
    /** Optional metadata provider forwarded to endpoint resolution and principal lookup. */
    Provider?: IMetadataProvider;
    /**
     * Optional lazy metadata provider factory invoked only on `PublicEndpointResolver` cache miss
     * or when resolving a public session token principal (never on cached requests or `OPTIONS`
     * preflights that do not need a provider).
     */
    ResolveProvider?: () => Promise<IMetadataProvider | null | undefined> | IMetadataProvider | null | undefined;
    /** Override clock (epoch ms) for deterministic tests. */
    NowMs?: number;
}

/**
 * Dependencies and defaults constructing a {@link PublicEdgeGuard}.
 */
export interface PublicEdgeGuardOptions {
    /** Resolver for `MJ: Public Endpoints` records. */
    EndpointResolver?: PublicEndpointResolver;
    /** Rate limiter (`RedisPublicRateLimiter` or `InMemoryPublicRateLimiter`). */
    RateLimiter?: IPublicRateLimiter;
    /** Client identity & proxy resolver. */
    IdentityResolver?: PublicClientIdentityResolver;
    /** Turnstile verifier instance. */
    TurnstileVerifier?: TurnstileVerifier;
    /** Scoped public session token service. */
    SessionTokenService?: PublicSessionTokenService;
    /** HMAC secret for signed-timestamp honeypot verification. */
    HoneypotSecret?: string;
    /** Optional replay store for single-use honeypot nonces (defaults to a bounded in-memory store). */
    HoneypotReplayStore?: HoneypotReplayStore;
    /** Explicit canonical server origin for optional same-origin matching. */
    ServerOrigin?: string;
    /** Default route-level origin allowlist for header-keyed `OPTIONS` preflight negotiation. */
    PreflightAllowedOrigins?: readonly string[];
    /** Default rate-limit policy when an endpoint omits `Configuration.RateLimit`. */
    DefaultRateLimitPolicy?: Partial<PublicRateLimitPolicy>;
    /**
     * Explicit opt-in to trust `RateLimit.CustomHeaderName` even when the immediate peer was NOT
     * resolved through a trusted proxy (`identity.ResolvedFromProxy !== true`). Defaults to `false`.
     */
    TrustUntrustedCustomRateLimitHeader?: boolean;
}

/**
 * Outcome returned by {@link PublicEdgeGuard.EvaluateRequest}.
 */
export interface PublicEdgeGuardResult {
    Allowed: boolean;
    /** HTTP status code (`200`, `204` for CORS preflight, or `403`/`404`/`413`/`429` on denial). */
    StatusCode: number;
    /** True when the guard handled a CORS `OPTIONS` preflight that should immediately reply `204`. */
    PreflightHandled?: boolean;
    /** Response headers (CSP `frame-ancestors`, CORS, rate-limit headers) to emit. */
    Headers: Record<string, string>;
    Endpoint?: ResolvedPublicEndpoint;
    ClientIdentity?: PublicClientIdentity;
    TrackingContext?: PublicTrackingContext;
    RateLimitDecision?: PublicRateLimitDecision;
    SessionClaims?: PublicSessionClaims;
    ScopedPrincipal?: UserInfo;
    ErrorCode?: PublicEdgeErrorCode;
    ErrorMessage?: string;
}

/**
 * Options for deferred post-body write-bot enforcement via
 * {@link PublicEdgeGuard.EvaluatePostBodyWriteBotChecks}.
 */
export interface PublicEdgeWriteBotCheckOptions {
    /** Optional expected Turnstile hostnames (defaults to hostnames derived from `AllowedOrigins` and `ServerOrigin`). */
    ExpectedTurnstileHostnames?: readonly string[];
    /** Explicit canonical origin of MJAPI itself for Turnstile hostname derivation. */
    ServerOrigin?: string;
    /** Explicit HMAC secret used when endpoint enables `Configuration.Honeypot`. */
    HoneypotSecret?: string;
    /** Override clock (epoch ms) for deterministic tests. */
    NowMs?: number;
    /**
     * When `true` and no `HoneypotSecret` (option, guard, or `MJ_PUBLIC_EDGE_HONEYPOT_SECRET`) is configured,
     * still rejects populated traps across all canonical trap locations without requiring a signed timestamp token.
     * Defaults to `false` (fail-closed signed honeypot verification).
     */
    AllowUnsignedTrapOnlyWhenSecretUnset?: boolean;
}

/**
 * Decision returned by {@link PublicEdgeGuard.EvaluatePostBodyWriteBotChecks}.
 */
export interface PublicEdgeWriteBotCheckResult {
    Allowed: boolean;
    StatusCode: number;
    ErrorCode?: Extract<PublicEdgeErrorCode, 'turnstile_failed' | 'honeypot_failed'>;
    ErrorMessage?: string;
}

/**
 * Augments Express `Request` with the verified context attached by {@link PublicEdgeGuard.CreateMiddleware}.
 */
export interface PublicEdgeGuardedRequest extends Request {
    publicEdgeContext?: PublicEdgeGuardResult; // case-violation-ok-legacy-back-compat: Express Request property convention
}

/**
 * Builds the `Content-Security-Policy` `frame-ancestors` directive string from sanitized
 * `AllowedFrameDomains`. Emits `frame-ancestors 'none'` when empty or whenever `'none'` is
 * present alongside any other tokens (fail-closed).
 */
export function BuildFrameAncestorsCsp(allowedFrameDomains: readonly string[]): string {
    if (!allowedFrameDomains || allowedFrameDomains.length === 0) {
        return "frame-ancestors 'none'";
    }
    const normalized = allowedFrameDomains.map((d) => d.trim()).filter((d) => d.length > 0);
    if (normalized.length === 0 || normalized.some((d) => d.toLowerCase() === "'none'")) {
        return "frame-ancestors 'none'";
    }
    return `frame-ancestors ${normalized.join(' ')}`;
}

/**
 * Central public-edge security guard enforcing fail-closed CORS, CSP `frame-ancestors`,
 * trusted proxy IP/geo resolution, atomic sliding-window rate limits, Turnstile,
 * signed-timestamp honeypot checks, and scope-confined public session tokens.
 */
export class PublicEdgeGuard {
    private readonly endpointResolver: PublicEndpointResolver;
    private readonly rateLimiter: IPublicRateLimiter;
    private readonly identityResolver: PublicClientIdentityResolver;
    private readonly turnstileVerifier: TurnstileVerifier;
    private readonly sessionTokenService: PublicSessionTokenService;
    private readonly honeypotSecret: string;
    private readonly honeypotReplayStore: HoneypotReplayStore;
    private readonly serverOrigin?: string;
    private readonly preflightAllowedOrigins: readonly string[];
    private readonly defaultRateLimitPolicy: PublicRateLimitPolicy;
    private readonly trustUntrustedCustomRateLimitHeader: boolean;

    constructor(options: PublicEdgeGuardOptions = {}) {
        this.endpointResolver = options.EndpointResolver ?? new PublicEndpointResolver();
        this.rateLimiter = options.RateLimiter ?? new InMemoryPublicRateLimiter();
        this.identityResolver = options.IdentityResolver ?? new PublicClientIdentityResolver();
        this.turnstileVerifier = options.TurnstileVerifier ?? new TurnstileVerifier();
        this.sessionTokenService = options.SessionTokenService ?? new PublicSessionTokenService();
        this.honeypotSecret = (options.HoneypotSecret ?? process.env['MJ_PUBLIC_EDGE_HONEYPOT_SECRET'] ?? '').trim();
        this.honeypotReplayStore = options.HoneypotReplayStore ?? new InMemoryHoneypotReplayStore();
        this.serverOrigin = options.ServerOrigin ? NormalizeOrigin(options.ServerOrigin) : undefined;
        this.preflightAllowedOrigins = normalizeOriginAllowlist(options.PreflightAllowedOrigins);
        this.defaultRateLimitPolicy = NormalizePublicRateLimitPolicy(options.DefaultRateLimitPolicy);
        this.trustUntrustedCustomRateLimitHeader = options.TrustUntrustedCustomRateLimitHeader ?? false;
    }

    /**
     * Evaluates all public-edge security controls for an incoming request and returns
     * a structured decision with headers and resolved context.
     */
    public async EvaluateRequest(
        req: PublicHttpRequestLike,
        options: PublicEdgeGuardRequestOptions = {},
    ): Promise<PublicEdgeGuardResult> {
        const headers: Record<string, string> = {};
        const method = (req.method ?? 'GET').trim().toUpperCase();

        let endpoint: ResolvedPublicEndpoint | null;
        try {
            endpoint = await this.resolveEndpoint(req, options);
        } catch {
            return {
                Allowed: false,
                StatusCode: 503,
                Headers: { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' },
                ErrorCode: 'endpoint_lookup_unavailable',
                ErrorMessage: 'Public endpoint policy lookup is temporarily unavailable.',
            };
        }

        if (!endpoint) {
            if (method === 'OPTIONS') {
                const routePreflight = this.evaluateUnresolvedKeyPreflight(req, options);
                if (routePreflight) {
                    return routePreflight;
                }
            }
            return {
                Allowed: false,
                StatusCode: 404,
                Headers: { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' },
                ErrorCode: 'endpoint_not_found',
                ErrorMessage: 'Public endpoint was not found.',
            };
        }

        // Always emit CSP frame-ancestors policy immediately (even on 403 rejections)
        const csp = BuildFrameAncestorsCsp(endpoint.AllowedFrameDomains);
        headers['Content-Security-Policy'] = csp;
        if (csp === "frame-ancestors 'none'") {
            headers['X-Frame-Options'] = 'DENY';
        }
        this.applySafeCustomResponseHeaders(headers, endpoint);

        if (endpoint.Status !== 'Active') {
            return {
                Allowed: false,
                StatusCode: 403,
                Headers: headers,
                Endpoint: endpoint,
                ErrorCode: 'endpoint_inactive',
                ErrorMessage: `Public endpoint '${endpoint.PublicKey}' is ${endpoint.Status}.`,
            };
        }

        const clientIdentity = this.identityResolver.Resolve(req);
        const trackingContext = this.identityResolver.ExtractTrackingContext(
            req,
            endpoint.Configuration,
            endpoint.PublicKey,
            clientIdentity,
        );

        // Fail-closed CORS enforcement
        const corsCheck = this.evaluateCors(req, endpoint, options);
        Object.assign(headers, corsCheck.Headers);
        if (!corsCheck.Allowed) {
            return {
                Allowed: false,
                StatusCode: 403,
                Headers: headers,
                Endpoint: endpoint,
                ClientIdentity: clientIdentity,
                TrackingContext: trackingContext,
                ErrorCode: 'cors_origin_denied',
                ErrorMessage: corsCheck.ErrorMessage ?? 'Origin is not permitted by endpoint CORS policy.',
            };
        }

        // Preflight OPTIONS handled cleanly after CORS validation
        if (method === 'OPTIONS') {
            return {
                Allowed: true,
                StatusCode: 204,
                PreflightHandled: true,
                Headers: headers,
                Endpoint: endpoint,
                ClientIdentity: clientIdentity,
                TrackingContext: trackingContext,
            };
        }

        // MaxBodyBytes check
        const maxBodyCheck = this.checkMaxBodyBytes(req, endpoint);
        if (!maxBodyCheck.Allowed) {
            return {
                Allowed: false,
                StatusCode: 413,
                Headers: headers,
                Endpoint: endpoint,
                ClientIdentity: clientIdentity,
                TrackingContext: trackingContext,
                ErrorCode: 'payload_too_large',
                ErrorMessage: maxBodyCheck.ErrorMessage,
            };
        }

        // Coarse known-bot block on writes when configured
        const isWrite = WRITE_METHODS.has(method);
        if (isWrite && endpoint.Configuration.BlockKnownBots && LooksLikeBot(clientIdentity.UserAgent)) {
            return {
                Allowed: false,
                StatusCode: 403,
                Headers: headers,
                Endpoint: endpoint,
                ClientIdentity: clientIdentity,
                TrackingContext: trackingContext,
                ErrorCode: 'bot_rejected',
                ErrorMessage: 'Automated client rejected by endpoint bot policy.',
            };
        }

        // Sliding-window rate limiting
        const rlPolicy = this.resolveRateLimitPolicy(endpoint);
        const rlDecision = await this.evaluateRateLimits(
            req,
            endpoint,
            clientIdentity,
            trackingContext,
            rlPolicy,
            options.NowMs,
        );
        if (rlPolicy.IncludeHeaders !== false) {
            headers['RateLimit-Limit'] = String(rlDecision.Limit);
            headers['RateLimit-Remaining'] = String(rlDecision.Remaining);
            headers['RateLimit-Reset'] = String(Math.ceil(rlDecision.ResetAtEpochMs / MS_PER_SECOND));
        }
        if (!rlDecision.Allowed) {
            headers['Retry-After'] = String(rlDecision.RetryAfterSeconds);
            return {
                Allowed: false,
                StatusCode: 429,
                Headers: headers,
                Endpoint: endpoint,
                ClientIdentity: clientIdentity,
                TrackingContext: trackingContext,
                RateLimitDecision: rlDecision,
                ErrorCode: 'rate_limited',
                ErrorMessage: 'Rate limit exceeded. Try again later.',
            };
        }

        // Write-path Turnstile and signed-timestamp honeypot enforcement
        if (isWrite && !options.SkipWriteBotChecks) {
            const botCheck = await this.evaluateEndpointWriteBotChecks(req, endpoint, clientIdentity, options);
            if (!botCheck.Allowed) {
                return {
                    Allowed: false,
                    StatusCode: botCheck.StatusCode,
                    Headers: headers,
                    Endpoint: endpoint,
                    ClientIdentity: clientIdentity,
                    TrackingContext: trackingContext,
                    RateLimitDecision: rlDecision,
                    ErrorCode: botCheck.ErrorCode,
                    ErrorMessage: botCheck.ErrorMessage,
                };
            }
        }

        // Scoped public session token verification (never falls back to SystemUser)
        const sessionToken = this.extractSessionToken(req);
        let sessionClaims: PublicSessionClaims | undefined;
        let scopedPrincipal: UserInfo | undefined;
        if (sessionToken || options.RequireSessionToken) {
            const verified = this.sessionTokenService.VerifyPublicSession(sessionToken, {
                ExpectedEndpointKey: endpoint.PublicKey,
                ExpectedResourceId: endpoint.ResourceRecordID,
                RequiredScope: options.RequiredScope,
            });
            if (!verified) {
                return {
                    Allowed: false,
                    StatusCode: 403,
                    Headers: headers,
                    Endpoint: endpoint,
                    ClientIdentity: clientIdentity,
                    TrackingContext: trackingContext,
                    RateLimitDecision: rlDecision,
                    ErrorCode: 'session_invalid',
                    ErrorMessage: 'Valid scope-confined public session token is required.',
                };
            }
            const sessionProvider =
                options.Provider ??
                (options.ResolveProvider ? ((await options.ResolveProvider()) ?? undefined) : undefined);
            const principal = this.sessionTokenService.ResolveScopedPrincipal(verified, {
                Provider: sessionProvider,
            });
            if (!principal) {
                return {
                    Allowed: false,
                    StatusCode: 403,
                    Headers: headers,
                    Endpoint: endpoint,
                    ClientIdentity: clientIdentity,
                    TrackingContext: trackingContext,
                    RateLimitDecision: rlDecision,
                    ErrorCode: 'session_invalid',
                    ErrorMessage: 'Scoped Anonymous principal could not be resolved.',
                };
            }
            sessionClaims = verified;
            scopedPrincipal = principal;
        }

        return {
            Allowed: true,
            StatusCode: 200,
            Headers: headers,
            Endpoint: endpoint,
            ClientIdentity: clientIdentity,
            TrackingContext: trackingContext,
            RateLimitDecision: rlDecision,
            SessionClaims: sessionClaims,
            ScopedPrincipal: scopedPrincipal,
        };
    }

    /**
     * Runs Turnstile and honeypot write-bot enforcement after deferred request-body parsing for
     * middleware flows that call {@link EvaluateRequest} with `SkipWriteBotChecks: true` pre-body.
     */
    public async EvaluatePostBodyWriteBotChecks(
        req: PublicHttpRequestLike,
        guardResult: PublicEdgeGuardResult,
        options: PublicEdgeWriteBotCheckOptions = {},
    ): Promise<PublicEdgeWriteBotCheckResult> {
        const method = (req.method ?? 'GET').trim().toUpperCase();
        if (!WRITE_METHODS.has(method) || !guardResult.Endpoint) {
            return { Allowed: true, StatusCode: 200 };
        }
        return this.evaluateEndpointWriteBotChecks(req, guardResult.Endpoint, guardResult.ClientIdentity, options);
    }

    /**
     * Builds an Express middleware enforcing {@link EvaluateRequest} on public routes.
     */
    public CreateMiddleware(
        optionsOrResolver?:
            | PublicEdgeGuardRequestOptions
            | ((req: Request) => PublicEdgeGuardRequestOptions | Promise<PublicEdgeGuardRequestOptions>),
    ): RequestHandler {
        return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
            const resolvedOptions = typeof optionsOrResolver === 'function'
                ? await optionsOrResolver(req)
                : (optionsOrResolver ?? {});

            const result = await this.EvaluateRequest(req as PublicHttpRequestLike, resolvedOptions);
            for (const [headerName, headerVal] of Object.entries(result.Headers)) {
                res.setHeader(headerName, headerVal);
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

            (req as PublicEdgeGuardedRequest).publicEdgeContext = result;
            next();
        };
    }

    private async resolveEndpoint(
        req: PublicHttpRequestLike,
        options: PublicEdgeGuardRequestOptions,
    ): Promise<ResolvedPublicEndpoint | null> {
        if (options.Endpoint) {
            return options.Endpoint;
        }
        const keyFromOptions = options.EndpointKey?.trim();
        const keyFromHeader = ReadRequestHeader(req, 'x-mj-public-key') ?? ReadRequestHeader(req, 'x-public-endpoint-key');
        const keyFromQuery = readStringProperty(req.query, 'endpointKey') ?? readStringProperty(req.query, 'publicKey');
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : undefined;
        const keyFromBody = readStringProperty(body, 'EndpointKey') ?? readStringProperty(body, 'publicKey');

        const endpointKey = keyFromOptions || keyFromHeader || keyFromQuery || keyFromBody;
        if (!endpointKey || !IsValidPublicEndpointKey(endpointKey)) {
            return null;
        }
        return this.endpointResolver.ResolveByPublicKey(endpointKey, {
            Provider: options.Provider,
            ResolveProvider: options.ResolveProvider,
        });
    }

    private evaluateUnresolvedKeyPreflight(
        req: PublicHttpRequestLike,
        options: PublicEdgeGuardRequestOptions,
    ): PublicEdgeGuardResult | null {
        const requestedHeaders = (ReadRequestHeader(req, 'access-control-request-headers') ?? '')
            .split(',')
            .map((h) => h.trim().toLowerCase())
            .filter((h) => h.length > 0);
        const requestsPublicKeyHeader =
            requestedHeaders.includes('x-mj-public-key') || requestedHeaders.includes('x-public-endpoint-key');
        if (!requestsPublicKeyHeader) {
            return null;
        }

        const routeOrigins = options.PreflightAllowedOrigins !== undefined
            ? normalizeOriginAllowlist(options.PreflightAllowedOrigins)
            : this.preflightAllowedOrigins;
        if (routeOrigins.length === 0) {
            return null;
        }

        const baseHeaders: Record<string, string> = {
            'Content-Security-Policy': "frame-ancestors 'none'",
            'X-Frame-Options': 'DENY',
        };
        const rawOrigin = ReadRequestHeader(req, 'origin');
        const normalizedOrigin = ReadRequestOrigin(rawOrigin);
        if (!normalizedOrigin || !routeOrigins.includes(normalizedOrigin)) {
            return {
                Allowed: false,
                StatusCode: 403,
                Headers: baseHeaders,
                ErrorCode: 'cors_origin_denied',
                ErrorMessage: 'Cross-origin preflight denied by route-level fail-closed CORS policy.',
            };
        }

        return {
            Allowed: true,
            StatusCode: 204,
            PreflightHandled: true,
            Headers: {
                ...baseHeaders,
                'Access-Control-Allow-Origin': normalizedOrigin,
                'Vary': 'Origin',
                'Access-Control-Allow-Methods': buildCorsAllowMethods(options.AllowedMethods),
                'Access-Control-Allow-Headers': buildCorsAllowHeaders(this.defaultRateLimitPolicy.CustomHeaderName),
                'Access-Control-Max-Age': String(DEFAULT_PREFLIGHT_MAX_AGE_SECONDS),
            },
        };
    }

    private evaluateCors(
        req: PublicHttpRequestLike,
        endpoint: ResolvedPublicEndpoint,
        options: PublicEdgeGuardRequestOptions,
    ): { Allowed: boolean; Headers: Record<string, string>; ErrorMessage?: string } {
        const rawOrigin = ReadRequestHeader(req, 'origin');
        const corsHeaders: Record<string, string> = {};
        const method = (req.method ?? 'GET').trim().toUpperCase();
        const rlPolicy = this.resolveRateLimitPolicy(endpoint);

        // Preflight OPTIONS always requires a valid origin decision
        if (!rawOrigin) {
            if (method === 'OPTIONS') {
                return {
                    Allowed: false,
                    Headers: corsHeaders,
                    ErrorMessage: 'CORS preflight requires a valid Origin header.',
                };
            }
            // Non-browser / direct GET/POST without Origin header: emit Vary: Origin so caches don't cross-contaminate
            corsHeaders['Vary'] = 'Origin';
            return { Allowed: true, Headers: corsHeaders };
        }

        const normalizedOrigin = ReadRequestOrigin(rawOrigin);
        if (!normalizedOrigin) {
            // Opaque `Origin: null` or malformed non-http(s) Origin is always refused
            return {
                Allowed: false,
                Headers: corsHeaders,
                ErrorMessage: 'Invalid or opaque Origin header rejected.',
            };
        }

        if (endpoint.AllowAnyOrigin) {
            corsHeaders['Access-Control-Allow-Origin'] = '*';
            if (method === 'OPTIONS') {
                corsHeaders['Access-Control-Allow-Methods'] = buildCorsAllowMethods(options.AllowedMethods);
                corsHeaders['Access-Control-Allow-Headers'] = buildCorsAllowHeaders(rlPolicy.CustomHeaderName);
                corsHeaders['Access-Control-Max-Age'] = String(DEFAULT_PREFLIGHT_MAX_AGE_SECONDS);
            }
            return { Allowed: true, Headers: corsHeaders };
        }

        // Fail-closed: AllowAnyOrigin is false
        const effectiveServerOrigin = options.ServerOrigin ? NormalizeOrigin(options.ServerOrigin) : this.serverOrigin;
        const isSameOrigin = Boolean(
            options.AllowSameOrigin &&
            effectiveServerOrigin &&
            normalizedOrigin === effectiveServerOrigin,
        );
        const isInAllowlist = endpoint.AllowedOrigins.includes(normalizedOrigin);

        if (!isSameOrigin && !isInAllowlist) {
            return {
                Allowed: false,
                Headers: corsHeaders,
                ErrorMessage: `Cross-origin request from '${normalizedOrigin}' denied by fail-closed CORS policy.`,
            };
        }

        corsHeaders['Access-Control-Allow-Origin'] = normalizedOrigin;
        corsHeaders['Vary'] = 'Origin';
        if (method === 'OPTIONS') {
            corsHeaders['Access-Control-Allow-Methods'] = buildCorsAllowMethods(options.AllowedMethods);
            corsHeaders['Access-Control-Allow-Headers'] = buildCorsAllowHeaders(rlPolicy.CustomHeaderName);
            corsHeaders['Access-Control-Max-Age'] = String(DEFAULT_PREFLIGHT_MAX_AGE_SECONDS);
        }
        return { Allowed: true, Headers: corsHeaders };
    }

    private applySafeCustomResponseHeaders(headers: Record<string, string>, endpoint: ResolvedPublicEndpoint): void {
        const custom = endpoint.Configuration.ResponseHeaders;
        if (!custom || typeof custom !== 'object') {
            return;
        }
        for (const [k, v] of Object.entries(custom)) {
            if (typeof v !== 'string') {
                continue;
            }
            const cleanKey = k.trim();
            if (!cleanKey || PROTECTED_SECURITY_HEADERS.has(cleanKey.toLowerCase())) {
                continue;
            }
            if (/[\r\n]/.test(cleanKey) || /[\r\n]/.test(v)) {
                continue;
            }
            headers[cleanKey] = v;
        }
    }

    private checkMaxBodyBytes(
        req: PublicHttpRequestLike,
        endpoint: ResolvedPublicEndpoint,
    ): { Allowed: boolean; ErrorMessage?: string } {
        const maxBytes = endpoint.Configuration.MaxBodyBytes;
        if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes <= 0) {
            return { Allowed: true };
        }
        const contentLengthRaw = ReadRequestHeader(req, 'content-length');
        if (contentLengthRaw) {
            const declaredBytes = Number(contentLengthRaw);
            if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
                return { Allowed: false, ErrorMessage: `Payload exceeds maximum allowed size (${maxBytes} bytes).` };
            }
        }
        if (req.body !== undefined && req.body !== null) {
            const actualBytes = typeof req.body === 'string'
                ? Buffer.byteLength(req.body, 'utf8')
                : Buffer.byteLength(JSON.stringify(req.body), 'utf8');
            if (actualBytes > maxBytes) {
                return { Allowed: false, ErrorMessage: `Payload exceeds maximum allowed size (${maxBytes} bytes).` };
            }
        }
        return { Allowed: true };
    }

    private resolveRateLimitPolicy(endpoint: ResolvedPublicEndpoint): PublicRateLimitPolicy {
        const epRule = endpoint.Configuration.RateLimit;
        return NormalizePublicRateLimitPolicy({
            WindowMs: epRule?.WindowMs ?? this.defaultRateLimitPolicy.WindowMs,
            MaxRequests: epRule?.MaxRequests ?? this.defaultRateLimitPolicy.MaxRequests,
            KeyStrategy: epRule?.KeyStrategy ?? this.defaultRateLimitPolicy.KeyStrategy,
            CustomHeaderName: epRule?.CustomHeaderName ?? this.defaultRateLimitPolicy.CustomHeaderName,
            BurstMax: epRule?.BurstMax ?? this.defaultRateLimitPolicy.BurstMax,
            KeyPrefix: this.defaultRateLimitPolicy.KeyPrefix,
            IncludeHeaders: this.defaultRateLimitPolicy.IncludeHeaders,
        });
    }

    private async evaluateRateLimits(
        req: PublicHttpRequestLike,
        endpoint: ResolvedPublicEndpoint,
        identity: PublicClientIdentity,
        tracking: PublicTrackingContext,
        policy: PublicRateLimitPolicy,
        nowMs: number | undefined,
    ): Promise<PublicRateLimitDecision> {
        if (policy.KeyStrategy === 'visitor') {
            const sanitizedVisitor = sanitizeRateLimitSegment(tracking.VisitorKey);
            const ipKey = `ep:${endpoint.PublicKey}:${identity.ClientIp}`;
            if (!sanitizedVisitor) {
                return this.rateLimiter.CheckAndConsume(ipKey, policy, nowMs);
            }
            // Enforce companion IP bucket FIRST so rotating unverified ?visitorKey=<random> cannot bypass IP limits or flood memory
            const ipDecision = await this.rateLimiter.CheckAndConsume(ipKey, policy, nowMs);
            if (!ipDecision.Allowed) {
                return ipDecision;
            }
            const visitorKey = `vis:${endpoint.PublicKey}:${sanitizedVisitor}`;
            const visitorDecision = await this.rateLimiter.CheckAndConsume(visitorKey, policy, nowMs);
            if (!visitorDecision.Allowed) {
                return visitorDecision;
            }
            return {
                ...visitorDecision,
                Remaining: Math.min(ipDecision.Remaining, visitorDecision.Remaining),
                ResetAtEpochMs: Math.max(ipDecision.ResetAtEpochMs, visitorDecision.ResetAtEpochMs),
            };
        }

        const rlKey = this.buildRateLimitKey(req, endpoint, identity, tracking, policy);
        return this.rateLimiter.CheckAndConsume(rlKey, policy, nowMs);
    }

    private buildRateLimitKey(
        req: PublicHttpRequestLike,
        endpoint: ResolvedPublicEndpoint,
        identity: PublicClientIdentity,
        tracking: PublicTrackingContext,
        policy: PublicRateLimitPolicy,
    ): string {
        switch (policy.KeyStrategy) {
            case 'ip':
                return `ip:${identity.ClientIp}`;
            case 'visitor': {
                const sanitizedVisitor = sanitizeRateLimitSegment(tracking.VisitorKey);
                return sanitizedVisitor
                    ? `vis:${endpoint.PublicKey}:${sanitizedVisitor}`
                    : `ep:${endpoint.PublicKey}:${identity.ClientIp}`;
            }
            case 'custom_header': {
                const canTrustHeader = Boolean(identity.ResolvedFromProxy || this.trustUntrustedCustomRateLimitHeader);
                const rawHeaderVal = canTrustHeader && policy.CustomHeaderName
                    ? ReadRequestHeader(req, policy.CustomHeaderName)
                    : undefined;
                const sanitizedHeaderVal = sanitizeRateLimitSegment(rawHeaderVal);
                return sanitizedHeaderVal
                    ? `hdr:${endpoint.PublicKey}:${sanitizedHeaderVal}`
                    : `ep:${endpoint.PublicKey}:${identity.ClientIp}`;
            }
            case 'ip_and_endpoint':
            default:
                return `ep:${endpoint.PublicKey}:${identity.ClientIp}`;
        }
    }

    private async evaluateEndpointWriteBotChecks(
        req: PublicHttpRequestLike,
        endpoint: ResolvedPublicEndpoint,
        clientIdentity: PublicClientIdentity | undefined,
        options: PublicEdgeWriteBotCheckOptions,
    ): Promise<PublicEdgeWriteBotCheckResult> {
        if (endpoint.RequireTurnstile) {
            const turnstileResult = await this.verifyTurnstileForEndpoint(req, endpoint, clientIdentity, options);
            if (!turnstileResult.Allowed) {
                return turnstileResult;
            }
        }
        if (endpoint.Configuration.Honeypot?.Enabled) {
            return this.verifyHoneypotForEndpoint(req, endpoint, options);
        }
        return { Allowed: true, StatusCode: 200 };
    }

    private async verifyTurnstileForEndpoint(
        req: PublicHttpRequestLike,
        endpoint: ResolvedPublicEndpoint,
        clientIdentity: PublicClientIdentity | undefined,
        options: PublicEdgeWriteBotCheckOptions,
    ): Promise<PublicEdgeWriteBotCheckResult> {
        const turnstileToken = this.extractTurnstileToken(req);
        const expectedHostnames = this.resolveExpectedTurnstileHostnames(endpoint, options);
        const tsResult = await this.turnstileVerifier.Verify({
            Token: turnstileToken,
            RemoteIp: clientIdentity?.ClientIp,
            ExpectedHostnames: expectedHostnames,
            NowMs: options.NowMs,
        });
        if (!tsResult.Valid) {
            return {
                Allowed: false,
                StatusCode: 403,
                ErrorCode: 'turnstile_failed',
                ErrorMessage: tsResult.ErrorMessage ?? 'Turnstile verification failed.',
            };
        }
        return { Allowed: true, StatusCode: 200 };
    }

    private async verifyHoneypotForEndpoint(
        req: PublicHttpRequestLike,
        endpoint: ResolvedPublicEndpoint,
        options: PublicEdgeWriteBotCheckOptions,
    ): Promise<PublicEdgeWriteBotCheckResult> {
        const hpPolicy = endpoint.Configuration.Honeypot;
        const hpFieldName = hpPolicy?.FieldName?.trim() || DEFAULT_HONEYPOT_FIELD_NAME;
        const hpInput = this.extractHoneypotInput(req, hpFieldName);
        if (IsHoneypotTrapPopulated(hpInput.TrapValue)) {
            return {
                Allowed: false,
                StatusCode: 403,
                ErrorCode: 'honeypot_failed',
                ErrorMessage: 'Honeypot validation failed (trap_filled).',
            };
        }
        const secret = (options.HoneypotSecret ?? this.honeypotSecret).trim();
        if (!secret && options.AllowUnsignedTrapOnlyWhenSecretUnset) {
            return { Allowed: true, StatusCode: 200 };
        }
        const hpResult = await VerifyHoneypot(hpInput, {
            Secret: secret,
            MinFillDurationMs: hpPolicy?.MinFillDurationMs,
            NowMs: options.NowMs,
            ExpectedEndpointKey: endpoint.PublicKey,
            ReplayStore: this.honeypotReplayStore,
        });
        if (!hpResult.Valid) {
            return {
                Allowed: false,
                StatusCode: 403,
                ErrorCode: 'honeypot_failed',
                ErrorMessage: `Honeypot validation failed (${hpResult.Reason ?? 'invalid'}).`,
            };
        }
        return { Allowed: true, StatusCode: 200 };
    }

    private extractTurnstileToken(req: PublicHttpRequestLike): string | undefined {
        const headerToken = ReadRequestHeader(req, 'x-turnstile-token') ?? ReadRequestHeader(req, 'cf-turnstile-response');
        if (headerToken) {
            return headerToken;
        }
        if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
            const b = req.body as Record<string, unknown>;
            const candidate = b['cf-turnstile-response'] ?? b['TurnstileToken'] ?? b['turnstileToken'];
            if (typeof candidate === 'string' && candidate.trim().length > 0) {
                return candidate.trim();
            }
        }
        return undefined;
    }

    private resolveExpectedTurnstileHostnames(
        endpoint: ResolvedPublicEndpoint,
        options: PublicEdgeGuardRequestOptions,
    ): readonly string[] | undefined {
        if (options.ExpectedTurnstileHostnames && options.ExpectedTurnstileHostnames.length > 0) {
            return options.ExpectedTurnstileHostnames;
        }
        const derived = new Set<string>();
        for (const origin of endpoint.AllowedOrigins) {
            if (origin !== '*') {
                derived.add(origin);
            }
        }
        for (const domain of endpoint.AllowedFrameDomains) {
            if (!domain.startsWith("'")) {
                derived.add(domain);
            }
        }
        const effectiveServerOrigin = options.ServerOrigin ?? this.serverOrigin;
        if (effectiveServerOrigin) {
            derived.add(effectiveServerOrigin);
        }
        return derived.size > 0 ? Array.from(derived) : undefined;
    }

    private extractHoneypotInput(
        req: PublicHttpRequestLike,
        fieldName: string,
    ): { TrapValue?: unknown; TimestampToken?: string; EndpointKey?: string } {
        if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
            return {};
        }
        const body = req.body as Record<string, unknown>;
        const nestedHoneypot = body['Honeypot'] && typeof body['Honeypot'] === 'object' && !Array.isArray(body['Honeypot'])
            ? (body['Honeypot'] as Record<string, unknown>)
            : undefined;
        const nestedPayload = body['Payload'] && typeof body['Payload'] === 'object' && !Array.isArray(body['Payload'])
            ? (body['Payload'] as Record<string, unknown>)
            : undefined;

        // Inspect all trap locations — if ANY is populated, treat the trap as tripped
        const trapCandidates: unknown[] = [
            nestedHoneypot?.['Value'],
            body[fieldName],
            nestedPayload?.[fieldName],
        ];
        const trapValue = trapCandidates.find((candidate) => IsHoneypotTrapPopulated(candidate));

        const timestampToken = nestedHoneypot && typeof nestedHoneypot['TimestampToken'] === 'string'
            ? nestedHoneypot['TimestampToken']
            : typeof body['_mj_hp_ts'] === 'string'
                ? body['_mj_hp_ts']
                : ReadRequestHeader(req, 'x-mj-honeypot-token');

        return {
            TrapValue: trapValue,
            TimestampToken: timestampToken,
        };
    }

    private extractSessionToken(req: PublicHttpRequestLike): string | undefined {
        const auth = ReadRequestHeader(req, 'authorization');
        if (auth) {
            const match = /^Bearer\s+(\S+)$/i.exec(auth);
            if (match?.[1]) {
                return match[1];
            }
        }
        if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
            const b = req.body as Record<string, unknown>;
            if (typeof b['SessionToken'] === 'string' && b['SessionToken'].trim().length > 0) {
                return b['SessionToken'].trim();
            }
        }
        return undefined;
    }
}

function readStringProperty(record: Record<string, unknown> | undefined, key: string): string | undefined {
    if (!record) {
        return undefined;
    }
    const value = record[key];
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function sanitizeRateLimitSegment(raw: string | undefined): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const cleaned = raw.trim().replace(/[\x00-\x1F\x7F\s]+/g, '');
    if (!cleaned) {
        return undefined;
    }
    return cleaned.slice(0, MAX_RATE_LIMIT_KEY_SEGMENT_LENGTH);
}

function normalizeOriginAllowlist(origins: readonly string[] | undefined): string[] {
    if (!origins || origins.length === 0) {
        return [];
    }
    const normalized: string[] = [];
    for (const raw of origins) {
        const clean = NormalizeOrigin(raw);
        if (clean && !normalized.includes(clean)) {
            normalized.push(clean);
        }
    }
    return normalized;
}

function buildCorsAllowMethods(customMethods?: readonly string[]): string {
    if (!customMethods || customMethods.length === 0) {
        return DEFAULT_CORS_ALLOW_METHODS;
    }
    const methods: string[] = [];
    for (const raw of customMethods) {
        const clean = raw.trim().toUpperCase();
        if (clean && /^[A-Z]+$/.test(clean) && !methods.includes(clean)) {
            methods.push(clean);
        }
    }
    if (!methods.includes('OPTIONS')) {
        methods.push('OPTIONS');
    }
    return methods.length > 0 ? methods.join(', ') : DEFAULT_CORS_ALLOW_METHODS;
}

function buildCorsAllowHeaders(customHeaderName?: string): string {
    const headers = [...BASE_CORS_ALLOW_HEADERS];
    const trimmedCustom = customHeaderName?.trim();
    if (trimmedCustom && SAFE_HTTP_HEADER_NAME_PATTERN.test(trimmedCustom)) {
        const lowerCustom = trimmedCustom.toLowerCase();
        if (!headers.some((h) => h.toLowerCase() === lowerCustom)) {
            headers.push(trimmedCustom);
        }
    }
    return headers.join(', ');
}
