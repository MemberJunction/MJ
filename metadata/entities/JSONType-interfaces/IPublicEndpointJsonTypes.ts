/**
 * JSON shapes for `MJ: Public Endpoints` (`PublicEndpoint.Configuration`).
 *
 * This file is the JSONType source. EntityField.JSONTypeDefinition stores it
 * verbatim, and CodeGen emits it inline, so it cannot import another file.
 */

/** Rate-limit policy enforced by Core PublicEdgeGuard's Redis ZSET limiter. */
export interface IPublicEndpointRateLimitPolicy {
    /** Sliding window length in milliseconds. */
    WindowMs?: number;
    /** Maximum requests allowed within WindowMs per key. */
    MaxRequests?: number;
    /** Keying strategy for rate-limit buckets. */
    KeyStrategy?: 'ip' | 'ip_and_endpoint' | 'visitor' | 'custom_header';
    /** Optional trusted header name when KeyStrategy is custom_header. */
    CustomHeaderName?: string;
    /** Optional burst limit over a short sub-window. */
    BurstMax?: number;
}

/** Signed honeypot anti-bot verification policy. */
export interface IPublicEndpointHoneypotPolicy {
    /** Whether signed honeypot validation is enabled on writes. */
    Enabled?: boolean;
    /** Hidden field name expected to remain empty (defaults to _mj_hp). */
    FieldName?: string;
    /** Minimum human completion duration in milliseconds before accepting a submission. */
    MinFillDurationMs?: number;
}

/** `PublicEndpoint.Configuration` — rate limiting, cookie capture, bot defense, and edge policy options. */
export interface IPublicEndpointConfiguration {
    /** Per-endpoint sliding-window rate-limit override. */
    RateLimit?: IPublicEndpointRateLimitPolicy;
    /** Allowlist of first-party cookie names permitted for capture into PublicTrackingContext. */
    CookieCaptureAllowlist?: string[];
    /** Allowlist of hidden query/form field names permitted for attribution capture. */
    HiddenFieldAllowlist?: string[];
    /** Maximum HTTP request body size in bytes accepted by this endpoint. */
    MaxBodyBytes?: number;
    /** Signed honeypot validation configuration. */
    Honeypot?: IPublicEndpointHoneypotPolicy;
    /** Short-lived public session token TTL in seconds. */
    SessionTokenTTLSeconds?: number;
    /** Whether to reject known automated scanner / headless user agents on write routes. */
    BlockKnownBots?: boolean;
    /** Optional custom response headers emitted on HTML/embed responses. */
    ResponseHeaders?: Record<string, string>;
    /** Extensible public-edge policy settings. */
    Custom?: Record<string, unknown>;
}
