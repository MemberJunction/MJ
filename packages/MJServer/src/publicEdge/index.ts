/**
 * @fileoverview Barrel exports for MJServer's public-edge security & rate-limiting subsystem.
 * @module @memberjunction/server/publicEdge
 */

export {
    InMemoryPublicRateLimiter,
    DEFAULT_BURST_SUBWINDOW_MS,
    DEFAULT_MAX_RATE_LIMIT_BUCKETS,
    type IPublicRateLimiter,
    type InMemoryPublicRateLimiterOptions,
} from './InMemoryPublicRateLimiter.js';
export {
    RedisPublicRateLimiter,
    SLIDING_WINDOW_ZSET_LUA_SCRIPT,
    DEFAULT_REDIS_RATE_LIMIT_KEY_PREFIX,
    DEFAULT_REDIS_RECOVERY_COOLDOWN_MS,
    type RedisEvalClient,
    type RedisPublicRateLimiterOptions,
} from './RedisPublicRateLimiter.js';
export {
    PublicClientIdentityResolver,
    ReadRequestHeader,
    NormalizeIpAddress,
    IsIpInCidr,
    ParseCookieHeader,
    type PublicHttpRequestLike,
    type PublicClientIdentityConfig,
} from './PublicClientIdentityResolver.js';
export {
    PublicEndpointResolver,
    PublicEndpointLookupError,
    IsValidPublicEndpointKey,
    IsValidPublicEndpointSlug,
    ParseEndpointAllowedOrigins,
    ParseEndpointFrameDomains,
    SanitizeFrameAncestorToken,
    ParsePublicEndpointRecord,
    DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS,
    MAX_PUBLIC_ENDPOINT_KEY_LENGTH,
    MAX_PUBLIC_ENDPOINT_SLUG_LENGTH,
    DEFAULT_PUBLIC_ENDPOINT_MAX_CACHE_ENTRIES,
    DEFAULT_PUBLIC_ENDPOINT_MAX_NEGATIVE_CACHE_ENTRIES,
    type PublicEndpointRowProjection,
    type ResolvedPublicEndpoint,
    type ResolvePublicEndpointOptions,
    type PublicEndpointResolverOptions,
} from './PublicEndpointResolver.js';
export {
    TurnstileVerifier,
    NormalizeHostname,
    DoesTurnstileHostnameMatch,
    CLOUDFLARE_TURNSTILE_SITEVERIFY_URL,
    DEFAULT_TURNSTILE_TIMEOUT_MS,
    type TurnstileSiteverifyResponse,
    type TurnstileFetchFn,
    type TurnstileVerifierOptions,
    type TurnstileVerifyRequest,
    type TurnstileErrorCode,
    type TurnstileVerifyResult,
} from './TurnstileVerifier.js';
export {
    HoneypotValidator,
    InMemoryHoneypotReplayStore,
    CreateHoneypotChallenge,
    VerifyHoneypot,
    IsHoneypotTrapPopulated,
    DEFAULT_HONEYPOT_FIELD_NAME,
    DEFAULT_HONEYPOT_MIN_FILL_MS,
    DEFAULT_HONEYPOT_MAX_AGE_MS,
    DEFAULT_HONEYPOT_MAX_FUTURE_SKEW_MS,
    DEFAULT_HONEYPOT_REPLAY_STORE_MAX_ENTRIES,
    type HoneypotReplayStore,
    type InMemoryHoneypotReplayStoreOptions,
    type HoneypotChallenge,
    type HoneypotVerifyInput,
    type HoneypotVerifyOptions,
    type HoneypotRejectReason,
    type HoneypotVerifyResult,
} from './HoneypotValidator.js';
export {
    PublicSessionTokenService,
    AssertNonSystemPublicPrincipal,
    PUBLIC_ANONYMOUS_USER_ID,
    DEFAULT_PUBLIC_SESSION_TTL_SECONDS,
    MAX_PUBLIC_SESSION_TTL_SECONDS,
    DEFAULT_PUBLIC_SESSION_AUDIENCE,
    DEFAULT_PUBLIC_ANONYMOUS_EMAIL,
    DEFAULT_ALLOWED_PUBLIC_ROLE_NAMES,
    type PublicSessionClaims,
    type PublicSessionTokenServiceOptions,
    type MintPublicSessionInput,
    type MintPublicSessionResult,
    type VerifyPublicSessionOptions,
    type ResolveScopedPrincipalOptions,
} from './PublicSessionTokenService.js';
export {
    PublicEdgeGuard,
    BuildFrameAncestorsCsp,
    type PublicEdgeErrorCode,
    type PublicEdgeGuardRequestOptions,
    type PublicEdgeGuardOptions,
    type PublicEdgeGuardResult,
    type PublicEdgeGuardedRequest,
    type PublicEdgeWriteBotCheckOptions,
    type PublicEdgeWriteBotCheckResult,
} from './PublicEdgeGuard.js';
