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
    PublicEndpointResolver,
    type ResolvedPublicEndpoint,
} from './PublicEndpointResolver.js';
import { TurnstileVerifier } from './TurnstileVerifier.js';
import { VerifyHoneypot, DEFAULT_HONEYPOT_FIELD_NAME, type HoneypotReplayStore } from './HoneypotValidator.js';
import {
    PublicSessionTokenService,
    type PublicSessionClaims,
} from './PublicSessionTokenService.js';

const WRITE_METHODS = new Set<string>(['POST', 'PUT', 'PATCH', 'DELETE']);
const MS_PER_SECOND = 1_000; // Unit conversion: converts ResetAtEpochMs to integer seconds for RateLimit-Reset header
const DEFAULT_PREFLIGHT_MAX_AGE_SECONDS = 86_400; // ProtocolLimit: 24h Access-Control-Max-Age CORS preflight cache duration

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
    /** Publishable key (`pk_live_...`) if not read from route params/headers/body. */
    EndpointKey?: string;
    /** Optional pre-resolved `ResolvedPublicEndpoint` (skips `EndpointResolver`). */
    Endpoint?: ResolvedPublicEndpoint;
    /** Optional expected Turnstile hostnames (defaults to hostnames derived from `AllowedOrigins` and `ServerOrigin`). */
    ExpectedTurnstileHostnames?: readonly string[];
    /** Explicit canonical origin of MJAPI itself (only matched for same-origin when `AllowSameOrigin` is true). */
    ServerOrigin?: string;
    /** Whether requests whose `Origin` exactly equals `ServerOrigin` are permitted when `AllowedOrigins` is empty. */
    AllowSameOrigin?: boolean;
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
    /** Optional replay store for single-use honeypot nonces. */
    HoneypotReplayStore?: HoneypotReplayStore;
    /** Explicit canonical server origin for optional same-origin matching. */
    ServerOrigin?: string;
    /** Default rate-limit policy when an endpoint omits `Configuration.RateLimit`. */
    DefaultRateLimitPolicy?: Partial<PublicRateLimitPolicy>;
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
 * Augments Express `Request` with the verified context attached by {@link PublicEdgeGuard.CreateMiddleware}.
 */
export interface PublicEdgeGuardedRequest extends Request {
    publicEdgeContext?: PublicEdgeGuardResult; // case-violation-ok-legacy-back-compat: Express Request property convention
}

/**
 * Builds the `Content-Security-Policy` `frame-ancestors` directive string from sanitized
 * `AllowedFrameDomains`. Emits `frame-ancestors 'none'` when empty (fail-closed).
 */
export function BuildFrameAncestorsCsp(allowedFrameDomains: readonly string[]): string {
    if (!allowedFrameDomains || allowedFrameDomains.length === 0) {
        return "frame-ancestors 'none'";
    }
    return `frame-ancestors ${allowedFrameDomains.join(' ')}`;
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
    private readonly honeypotReplayStore?: HoneypotReplayStore;
    private readonly serverOrigin?: string;
    private readonly defaultRateLimitPolicy: PublicRateLimitPolicy;

    constructor(options: PublicEdgeGuardOptions = {}) {
        this.endpointResolver = options.EndpointResolver ?? new PublicEndpointResolver();
        this.rateLimiter = options.RateLimiter ?? new InMemoryPublicRateLimiter();
        this.identityResolver = options.IdentityResolver ?? new PublicClientIdentityResolver();
        this.turnstileVerifier = options.TurnstileVerifier ?? new TurnstileVerifier();
        this.sessionTokenService = options.SessionTokenService ?? new PublicSessionTokenService();
        this.honeypotSecret = (options.HoneypotSecret ?? process.env['MJ_PUBLIC_EDGE_HONEYPOT_SECRET'] ?? '').trim();
        this.honeypotReplayStore = options.HoneypotReplayStore;
        this.serverOrigin = options.ServerOrigin ? NormalizeOrigin(options.ServerOrigin) : undefined;
        this.defaultRateLimitPolicy = NormalizePublicRateLimitPolicy(options.DefaultRateLimitPolicy);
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
        const endpoint = await this.resolveEndpoint(req, options);
        if (!endpoint) {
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
        if (endpoint.AllowedFrameDomains.length === 0) {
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
        const method = (req.method ?? 'GET').trim().toUpperCase();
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
        const rlKey = this.buildRateLimitKey(req, endpoint, clientIdentity, trackingContext, rlPolicy);
        const rlDecision = await this.rateLimiter.CheckAndConsume(rlKey, rlPolicy, options.NowMs);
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
            if (endpoint.RequireTurnstile) {
                const turnstileToken = this.extractTurnstileToken(req);
                const expectedHostnames = this.resolveExpectedTurnstileHostnames(endpoint, options);
                const tsResult = await this.turnstileVerifier.Verify({
                    Token: turnstileToken,
                    RemoteIp: clientIdentity.ClientIp,
                    ExpectedHostnames: expectedHostnames,
                    NowMs: options.NowMs,
                });
                if (!tsResult.Valid) {
                    return {
                        Allowed: false,
                        StatusCode: 403,
                        Headers: headers,
                        Endpoint: endpoint,
                        ClientIdentity: clientIdentity,
                        TrackingContext: trackingContext,
                        RateLimitDecision: rlDecision,
                        ErrorCode: 'turnstile_failed',
                        ErrorMessage: tsResult.ErrorMessage ?? 'Turnstile verification failed.',
                    };
                }
            }

            if (endpoint.Configuration.Honeypot?.Enabled) {
                const hpPolicy = endpoint.Configuration.Honeypot;
                const hpFieldName = hpPolicy.FieldName?.trim() || DEFAULT_HONEYPOT_FIELD_NAME;
                const hpInput = this.extractHoneypotInput(req, hpFieldName);
                const secret = (options.HoneypotSecret ?? this.honeypotSecret).trim();
                const hpResult = await VerifyHoneypot(hpInput, {
                    Secret: secret,
                    MinFillDurationMs: hpPolicy.MinFillDurationMs,
                    NowMs: options.NowMs,
                    ExpectedEndpointKey: endpoint.PublicKey,
                    ReplayStore: this.honeypotReplayStore,
                });
                if (!hpResult.Valid) {
                    return {
                        Allowed: false,
                        StatusCode: 403,
                        Headers: headers,
                        Endpoint: endpoint,
                        ClientIdentity: clientIdentity,
                        TrackingContext: trackingContext,
                        RateLimitDecision: rlDecision,
                        ErrorCode: 'honeypot_failed',
                        ErrorMessage: `Honeypot validation failed (${hpResult.Reason ?? 'invalid'}).`,
                    };
                }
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
            const principal = this.sessionTokenService.ResolveScopedPrincipal(verified, {
                Provider: options.Provider,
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
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : undefined;
        const keyFromBody = typeof body?.EndpointKey === 'string'
            ? body.EndpointKey.trim()
            : typeof body?.publicKey === 'string'
                ? body.publicKey.trim()
                : undefined;

        const endpointKey = keyFromOptions || keyFromHeader || keyFromBody;
        if (!endpointKey) {
            return null;
        }
        return this.endpointResolver.ResolveByPublicKey(endpointKey, {
            Provider: options.Provider,
        });
    }

    private evaluateCors(
        req: PublicHttpRequestLike,
        endpoint: ResolvedPublicEndpoint,
        options: PublicEdgeGuardRequestOptions,
    ): { Allowed: boolean; Headers: Record<string, string>; ErrorMessage?: string } {
        const rawOrigin = ReadRequestHeader(req, 'origin');
        const corsHeaders: Record<string, string> = {};
        const method = (req.method ?? 'GET').trim().toUpperCase();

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
                corsHeaders['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
                corsHeaders['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-MJ-Public-Key, X-Turnstile-Token';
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
            corsHeaders['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
            corsHeaders['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-MJ-Public-Key, X-Turnstile-Token';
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
            case 'visitor':
                return `vis:${endpoint.PublicKey}:${tracking.VisitorKey || identity.ClientIp}`;
            case 'custom_header': {
                const headerVal = policy.CustomHeaderName ? ReadRequestHeader(req, policy.CustomHeaderName) : undefined;
                return `hdr:${endpoint.PublicKey}:${headerVal || identity.ClientIp}`;
            }
            case 'ip_and_endpoint':
            default:
                return `ep:${endpoint.PublicKey}:${identity.ClientIp}`;
        }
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

        const trapValue = nestedHoneypot ? nestedHoneypot['Value'] : body[fieldName];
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
