/**
 * @fileoverview Framework-agnostic public-edge DTOs and policy helpers shared across
 * browser clients, Node servers, and edge guards with zero framework or server dependencies.
 *
 * @module @memberjunction/global/public
 */

/**
 * Default rate-limit sliding window duration (60 seconds in milliseconds) when an endpoint
 * policy omits `WindowMs`.
 */
export const DEFAULT_PUBLIC_RATE_LIMIT_WINDOW_MS = 60_000; // Standard 1-minute sliding window default when endpoint policy omits WindowMs

/**
 * Default maximum requests permitted per key within `DEFAULT_PUBLIC_RATE_LIMIT_WINDOW_MS`
 * when an endpoint policy omits `MaxRequests`.
 */
export const DEFAULT_PUBLIC_RATE_LIMIT_MAX_REQUESTS = 60; // Conservative 60 req/min public-edge fallback default when unset

/**
 * Supported public surface categories governed by public-edge policies.
 */
export type PublicEndpointResourceKind = 'Checkout' | 'Form' | 'Interview' | 'Other' | 'Page' | 'Widget';

/**
 * Visitor tracking consent state aligned with Visitor.TrackingConsentState.
 */
export type PublicTrackingConsentState = 'Unknown' | 'Granted' | 'Denied';

/**
 * Strategy used to derive rate-limit bucket keys on public endpoints.
 */
export type PublicRateLimitKeyStrategy = 'ip' | 'ip_and_endpoint' | 'visitor' | 'custom_header';

/**
 * Rate-limit policy enforced across distributed Redis and in-memory public-edge limiters.
 */
export interface PublicRateLimitPolicy {
    /** Sliding window duration in milliseconds (must be > 0). */
    WindowMs: number;
    /** Maximum allowed requests inside `WindowMs` per bucket key. */
    MaxRequests: number;
    /** Bucket keying strategy. Defaults to `'ip_and_endpoint'`. */
    KeyStrategy?: PublicRateLimitKeyStrategy;
    /** Trusted header name consulted when `KeyStrategy` is `'custom_header'`. */
    CustomHeaderName?: string;
    /** Optional burst ceiling over a 1-second sub-window inside `WindowMs`. */
    BurstMax?: number;
    /** Optional key namespace prefix (e.g. `'mj:pub:rl'`). */
    KeyPrefix?: string;
    /** Whether standard `RateLimit-*` / `Retry-After` headers should be emitted. Defaults to `true`. */
    IncludeHeaders?: boolean;
}

/**
 * Result produced by evaluating a request against a {@link PublicRateLimitPolicy}.
 */
export interface PublicRateLimitDecision {
    /** True when the request was admitted within the configured budget; false when throttled (HTTP 429). */
    Allowed: boolean;
    /** Effective maximum requests allowed in the window. */
    Limit: number;
    /** Remaining requests available in the current sliding window. */
    Remaining: number;
    /** Epoch timestamp (milliseconds) when the oldest counted request expires from the window. */
    ResetAtEpochMs: number;
    /** Whole seconds the caller should wait before retrying (`0` when `Allowed` is true). */
    RetryAfterSeconds: number;
    /** Backend that executed the decision (`'redis'` or `'memory'`). */
    Backend: 'redis' | 'memory';
    /** True when the primary Redis limiter was unavailable and the in-memory fallback enforced the limit. */
    Degraded?: boolean;
    /** Evaluated rate-limit bucket key (omitting raw secrets). */
    Key?: string;
}

/**
 * Normalized client network and geographic identity resolved from a public HTTP request.
 */
export interface PublicClientIdentity {
    /** Resolved client IP address after walking configured trusted proxy hops. */
    ClientIp: string;
    /** Two-letter ISO-3166-1 alpha-2 country code from a trusted edge header, if available. */
    CountryCode?: string;
    /** Geographic region/subdivision code or name from a trusted edge header, if available. */
    Region?: string;
    /** Geographic city name from a trusted edge header, if available. */
    City?: string;
    /** Sanitized HTTP `User-Agent` string, if supplied. */
    UserAgent?: string;
    /** Primary client locale tag derived from `Accept-Language`, if supplied. */
    Locale?: string;
    /** Number of trusted proxy hops stripped while resolving `ClientIp`. */
    TrustedProxyHops?: number;
    /** True when `ClientIp` was extracted from trusted proxy headers rather than the direct socket peer. */
    ResolvedFromProxy?: boolean;
}

/**
 * Framework-agnostic attribution, consent, and allowlisted tracking metadata carried across
 * public pages, forms, checkouts, interviews, and embeds.
 */
export interface PublicTrackingContext {
    /** Durable first-party visitor anchor key (raw client token before server-side hashing). */
    VisitorKey?: string;
    /** Ephemeral public session identifier from a scoped public session token. */
    SessionId?: string;
    /** Publishable key (`pk_live_...`) of the public endpoint handling the interaction. */
    EndpointKey?: string;
    /** Canonical page URL observed at capture time. */
    PageUrl?: string;
    /** HTTP `Referer` or `document.referrer` value observed at capture time. */
    Referrer?: string;
    /** UTM campaign source parameter. */
    UtmSource?: string;
    /** UTM campaign medium parameter. */
    UtmMedium?: string;
    /** UTM campaign name parameter. */
    UtmCampaign?: string;
    /** UTM paid search term parameter. */
    UtmTerm?: string;
    /** UTM ad content/creative parameter. */
    UtmContent?: string;
    /** Advertising click identifiers (e.g., `gclid`, `fbclid`, `msclkid`, `li_fat_id`). */
    ClickIds?: Record<string, string>;
    /** Allowlisted first-party cookie values permitted by `PublicEndpoint.Configuration.CookieCaptureAllowlist`. */
    CapturedCookies?: Record<string, string>;
    /** Allowlisted hidden query/form field values permitted by `PublicEndpoint.Configuration.HiddenFieldAllowlist`. */
    HiddenFields?: Record<string, string>;
    /** Browser or client `User-Agent` string. */
    UserAgent?: string;
    /** Browser locale (BCP 47 tag, e.g., `'en-US'`). */
    Locale?: string;
    /** IANA timezone identifier (e.g., `'America/Chicago'`). */
    Timezone?: string;
    /** Visitor consent posture governing tracking persistence. */
    ConsentState?: PublicTrackingConsentState;
    /** Server-resolved client IP and geographic identity attached after proxy validation. */
    ClientIdentity?: PublicClientIdentity;
    /** ISO-8601 UTC timestamp when the context was captured. */
    CapturedAtIso?: string;
    /** Additional strongly-typed primitive attribution attributes. */
    Custom?: Record<string, string | number | boolean | null>;
}

/**
 * Anti-bot honeypot trap and signed-timestamp token payload submitted with public write requests.
 */
export interface PublicHoneypotPayload {
    /** Hidden trap field name (defaults to `'_mj_hp'`). */
    FieldName?: string;
    /** Submitted trap value — must remain empty for legitimate human submissions. */
    Value?: string;
    /** Server-issued HMAC-signed timestamp token proving minimum human completion elapsed time. */
    TimestampToken?: string;
}

/**
 * Strongly-typed public write/submission envelope shared between client SDKs/widgets and
 * server public-edge handlers.
 *
 * @typeParam TPayload - Domain-specific payload shape (form fields, checkout intent, event batch).
 */
export interface PublicSubmissionEnvelope<TPayload = Record<string, unknown>> {
    /** Publishable key (`pk_live_...`) identifying the target `MJ: Public Endpoints` record. */
    EndpointKey: string;
    /** Optional URL slug when resolved by `(ResourceType, Slug)` instead of `EndpointKey`. */
    Slug?: string;
    /** Optional resource kind hint associated with `Slug`. */
    ResourceType?: PublicEndpointResourceKind;
    /** Structured submission payload. */
    Payload: TPayload;
    /** Visitor tracking, attribution, consent, and allowlisted cookie/field context. */
    TrackingContext?: PublicTrackingContext;
    /** Cloudflare Turnstile verification token (`cf-turnstile-response`). */
    TurnstileToken?: string;
    /** Honeypot trap value and signed-timestamp challenge token. */
    Honeypot?: PublicHoneypotPayload;
    /** Optional scoped public session JWT bound to this endpoint/resource. */
    SessionToken?: string;
    /** Optional client-generated idempotency key for safe write retries. */
    IdempotencyKey?: string;
    /** ISO-8601 UTC timestamp recorded when the envelope was created by the client. */
    SubmittedAtIso?: string;
    /** Declared request origin when forwarded in an envelope. */
    Origin?: string;
    /** Additional primitive metadata tags attached by the caller. */
    Metadata?: Record<string, string | number | boolean | null>;
}

/**
 * Normalizes a partial {@link PublicRateLimitPolicy}, applying safe positive defaults
 * when optional bounds are omitted or non-positive.
 *
 * @param policy - Partial rate-limit policy configuration.
 * @returns Fully populated {@link PublicRateLimitPolicy} with valid positive `WindowMs` and `MaxRequests`.
 */
export function NormalizePublicRateLimitPolicy(policy?: Partial<PublicRateLimitPolicy>): PublicRateLimitPolicy {
    const rawWindow = policy?.WindowMs;
    const rawMax = policy?.MaxRequests;
    const windowMs = typeof rawWindow === 'number' && Number.isFinite(rawWindow) && rawWindow > 0
        ? Math.floor(rawWindow)
        : DEFAULT_PUBLIC_RATE_LIMIT_WINDOW_MS;
    const maxRequests = typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax >= 0
        ? Math.floor(rawMax)
        : DEFAULT_PUBLIC_RATE_LIMIT_MAX_REQUESTS;
    const burstMax = typeof policy?.BurstMax === 'number' && Number.isFinite(policy.BurstMax) && policy.BurstMax > 0
        ? Math.floor(policy.BurstMax)
        : undefined;

    return {
        WindowMs: windowMs,
        MaxRequests: maxRequests,
        KeyStrategy: policy?.KeyStrategy ?? 'ip_and_endpoint',
        CustomHeaderName: policy?.CustomHeaderName?.trim() || undefined,
        BurstMax: burstMax,
        KeyPrefix: policy?.KeyPrefix?.trim() || undefined,
        IncludeHeaders: policy?.IncludeHeaders ?? true,
    };
}

/**
 * Filters a key-value map (such as parsed cookies or query/hidden fields) strictly against an
 * explicit allowlist, returning `undefined` when no allowlisted keys match.
 *
 * @param source - Candidate raw string map (e.g., request cookies or query parameters).
 * @param allowlist - Explicit allowlist of permitted key names.
 * @param caseSensitive - Whether key comparison is case-sensitive. Defaults to `true`.
 * @returns Filtered map containing only allowlisted string values, or `undefined` if empty.
 */
export function FilterAllowlistedRecord(
    source: Record<string, string | undefined> | null | undefined,
    allowlist: readonly string[] | null | undefined,
    caseSensitive: boolean = true,
): Record<string, string> | undefined {
    if (!source || !allowlist || allowlist.length === 0) {
        return undefined;
    }

    const allowedKeys = new Map<string, string>();
    for (const rawKey of allowlist) {
        const trimmed = rawKey.trim();
        if (trimmed) {
            allowedKeys.set(caseSensitive ? trimmed : trimmed.toLowerCase(), trimmed);
        }
    }
    if (allowedKeys.size === 0) {
        return undefined;
    }

    const filtered: Record<string, string> = {};
    let count = 0;
    for (const [key, value] of Object.entries(source)) {
        if (typeof value !== 'string') {
            continue;
        }
        const canonicalName = allowedKeys.get(caseSensitive ? key : key.toLowerCase());
        if (canonicalName) {
            filtered[canonicalName] = value;
            count++;
        }
    }

    return count > 0 ? filtered : undefined;
}
