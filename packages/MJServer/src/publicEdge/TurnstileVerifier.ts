function trimTrailingDots(value: string): string {
    let end = value.length;
    while (end > 0 && value[end - 1] === '.') {
        end--;
    }
    return value.slice(0, end);
}

/**
 * @fileoverview Hardened Cloudflare Turnstile server-side verification client.
 * Always forwards `remoteip` when known, enforces strict `expectedHostnames`
 * verification, and fails closed on network, timeout, or upstream errors.
 *
 * @module @memberjunction/server/publicEdge
 */

import { LogError } from '@memberjunction/core';

/** Official Cloudflare Turnstile siteverify endpoint. */
export const CLOUDFLARE_TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Default HTTP timeout (ms) when calling Cloudflare siteverify. */
export const DEFAULT_TURNSTILE_TIMEOUT_MS = 5_000; // Tuning: 5s outbound verification timeout prevents hanging public request threads

/**
 * Expected JSON payload returned by Cloudflare Turnstile's `/siteverify` endpoint.
 */
export interface TurnstileSiteverifyResponse {
    /** Whether Cloudflare accepted the challenge response. */
    success: boolean; // case-violation-ok-legacy-back-compat: matches Cloudflare Turnstile wire JSON
    /** ISO-8601 challenge timestamp from Cloudflare. */
    challenge_ts?: string; // case-violation-ok-legacy-back-compat: matches Cloudflare Turnstile wire JSON
    /** Hostname where the Turnstile widget was solved. */
    hostname?: string; // case-violation-ok-legacy-back-compat: matches Cloudflare Turnstile wire JSON
    /** Optional action string attached to the Turnstile widget. */
    action?: string; // case-violation-ok-legacy-back-compat: matches Cloudflare Turnstile wire JSON
    /** Optional custom data string. */
    cdata?: string; // case-violation-ok-legacy-back-compat: matches Cloudflare Turnstile wire JSON
    /** Cloudflare error code list when `success` is false. */
    'error-codes'?: string[]; // case-violation-ok-legacy-back-compat: matches Cloudflare Turnstile wire JSON
}

/**
 * Minimal fetch function signature accepted by {@link TurnstileVerifier} for HTTP transport or test injection.
 */
export type TurnstileFetchFn = (
    input: string,
    init?: {
        method?: string; // case-violation-ok-legacy-back-compat: mirrors Fetch API RequestInit
        headers?: Record<string, string>; // case-violation-ok-legacy-back-compat: mirrors Fetch API RequestInit
        body?: string; // case-violation-ok-legacy-back-compat: mirrors Fetch API RequestInit
        signal?: AbortSignal; // case-violation-ok-legacy-back-compat: mirrors Fetch API RequestInit
    },
) => Promise<{
    ok: boolean; // case-violation-ok-legacy-back-compat: mirrors Fetch API Response
    status: number; // case-violation-ok-legacy-back-compat: mirrors Fetch API Response
    json(): Promise<unknown>; // case-violation-ok-legacy-back-compat: mirrors Fetch API Response
}>;

/**
 * Construction options for {@link TurnstileVerifier}.
 */
export interface TurnstileVerifierOptions {
    /** Cloudflare Turnstile secret key (defaults to `process.env.MJ_TURNSTILE_SECRET_KEY`). */
    SecretKey?: string;
    /** Siteverify endpoint URL override (defaults to Cloudflare's production endpoint). */
    VerifyUrl?: string;
    /** Default expected widget hostnames enforced when a request omits `ExpectedHostnames`. */
    ExpectedHostnames?: readonly string[];
    /** Request timeout in milliseconds (defaults to `5_000`). */
    TimeoutMs?: number;
    /** Optional maximum challenge age in milliseconds (`challenge_ts` freshness bound). */
    MaxTokenAgeMs?: number;
    /** Injectable `fetch` implementation for deterministic unit/integration testing. */
    FetchFn?: TurnstileFetchFn;
}

/**
 * Per-verification input passed to {@link TurnstileVerifier.Verify}.
 */
export interface TurnstileVerifyRequest {
    /** Client `cf-turnstile-response` token. */
    Token: string | null | undefined;
    /** Resolved client IP address forwarded to Cloudflare `siteverify` as `remoteip`. */
    RemoteIp?: string;
    /** Expected hostnames (or origins) allowed to solve the challenge. */
    ExpectedHostnames?: readonly string[];
    /** Optional expected Turnstile widget `action` name. */
    ExpectedAction?: string;
    /** Optional idempotency key forwarded to Cloudflare. */
    IdempotencyKey?: string;
    /** Optional per-call secret key override. */
    SecretKey?: string;
    /** Optional reference clock (epoch ms) for `MaxTokenAgeMs` checks. */
    NowMs?: number;
}

/**
 * Reason codes returned when Turnstile verification fails closed.
 */
export type TurnstileErrorCode =
    | 'missing_token'
    | 'not_configured'
    | 'verification_failed'
    | 'hostname_mismatch'
    | 'action_mismatch'
    | 'stale_token'
    | 'verification_unavailable';

/**
 * Outcome returned by {@link TurnstileVerifier.Verify}.
 */
export interface TurnstileVerifyResult {
    Valid: boolean;
    ErrorCode?: TurnstileErrorCode;
    ErrorMessage?: string;
    Hostname?: string;
    Action?: string;
    ChallengeTimestamp?: string;
    UpstreamErrorCodes?: string[];
}

/**
 * Normalizes a hostname or URL/origin string into a lowercased hostname without port or trailing dot.
 */
export function NormalizeHostname(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed || trimmed === '*') {
        return null;
    }
    if (trimmed.includes('://')) {
        try {
            return trimTrailingDots(new URL(trimmed).hostname.toLowerCase()) || null;
        } catch {
            return null;
        }
    }
    // Strip optional port on bare `host:port` (skipping IPv6 literals)
    const colonIdx = trimmed.indexOf(':');
    const hostOnly = colonIdx > 0 && !trimmed.includes(']') ? trimmed.slice(0, colonIdx) : trimmed;
    const cleaned = trimTrailingDots(hostOnly);
    return cleaned || null;
}

/**
 * Checks whether a Turnstile response `hostname` matches at least one expected hostname
 * (exact match or explicit `*.example.com` subdomain wildcard; bare `'*'` is always ignored).
 */
export function DoesTurnstileHostnameMatch(
    actualHostname: string | null | undefined,
    expectedHostnames: readonly string[],
): boolean {
    const normalizedActual = NormalizeHostname(actualHostname);
    if (!normalizedActual) {
        return false;
    }
    for (const rawExpected of expectedHostnames) {
        const normalizedExpected = NormalizeHostname(rawExpected);
        if (!normalizedExpected) {
            continue;
        }
        if (normalizedExpected.startsWith('*.')) {
            const suffix = normalizedExpected.slice(1); // `.example.com`
            if (suffix.length > 1 && normalizedActual.endsWith(suffix) && normalizedActual.length > suffix.length) {
                return true;
            }
            continue;
        }
        if (normalizedActual === normalizedExpected) {
            return true;
        }
    }
    return false;
}

/**
 * Fail-closed Cloudflare Turnstile verifier that forwards `remoteip` and rejects
 * any response whose solved `hostname` mismatches `expectedHostnames`.
 */
export class TurnstileVerifier {
    private readonly secretKey: string;
    private readonly verifyUrl: string;
    private readonly defaultExpectedHostnames: readonly string[];
    private readonly timeoutMs: number;
    private readonly maxTokenAgeMs?: number;
    private readonly fetchFn: TurnstileFetchFn;

    constructor(options: TurnstileVerifierOptions = {}) {
        this.secretKey = (options.SecretKey ?? process.env['MJ_TURNSTILE_SECRET_KEY'] ?? '').trim();
        this.verifyUrl = options.VerifyUrl?.trim() || CLOUDFLARE_TURNSTILE_SITEVERIFY_URL;
        this.defaultExpectedHostnames = options.ExpectedHostnames ?? [];
        this.timeoutMs = Math.max(100, Math.floor(options.TimeoutMs ?? DEFAULT_TURNSTILE_TIMEOUT_MS));
        this.maxTokenAgeMs = options.MaxTokenAgeMs;
        this.fetchFn = options.FetchFn ?? ((url, init) => fetch(url, init));
    }

    /**
     * Verifies a client Turnstile token with Cloudflare's `/siteverify` API.
     */
    public async Verify(request: TurnstileVerifyRequest): Promise<TurnstileVerifyResult> {
        const token = typeof request.Token === 'string' ? request.Token.trim() : '';
        if (!token) {
            return {
                Valid: false,
                ErrorCode: 'missing_token',
                ErrorMessage: 'Turnstile verification token is required.',
            };
        }

        const effectiveSecret = (request.SecretKey ?? this.secretKey).trim();
        if (!effectiveSecret) {
            return {
                Valid: false,
                ErrorCode: 'not_configured',
                ErrorMessage: 'Turnstile secret key is not configured on the server.',
            };
        }

        const expectedHostnames = request.ExpectedHostnames ?? this.defaultExpectedHostnames;
        const bodyPayload: Record<string, string> = {
            secret: effectiveSecret,
            response: token,
        };
        if (request.RemoteIp?.trim()) {
            bodyPayload.remoteip = request.RemoteIp.trim();
        }
        if (request.IdempotencyKey?.trim()) {
            bodyPayload.idempotency_key = request.IdempotencyKey.trim();
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);

        try {
            const response = await this.fetchFn(this.verifyUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(bodyPayload),
                signal: controller.signal,
            });

            if (!response.ok) {
                return {
                    Valid: false,
                    ErrorCode: 'verification_unavailable',
                    ErrorMessage: `Turnstile verification endpoint returned HTTP ${response.status}.`,
                };
            }

            const rawData = await response.json();
            if (!rawData || typeof rawData !== 'object') {
                return {
                    Valid: false,
                    ErrorCode: 'verification_unavailable',
                    ErrorMessage: 'Turnstile verification endpoint returned a non-object response.',
                };
            }

            const data = rawData as TurnstileSiteverifyResponse;
            if (data.success !== true) {
                return {
                    Valid: false,
                    ErrorCode: 'verification_failed',
                    ErrorMessage: 'Turnstile challenge verification failed.',
                    Hostname: data.hostname,
                    Action: data.action,
                    ChallengeTimestamp: data.challenge_ts,
                    UpstreamErrorCodes: Array.isArray(data['error-codes']) ? data['error-codes'] : undefined,
                };
            }

            // Hostname spoofing / cross-site token reuse guard
            if (expectedHostnames.length > 0 && !DoesTurnstileHostnameMatch(data.hostname, expectedHostnames)) {
                return {
                    Valid: false,
                    ErrorCode: 'hostname_mismatch',
                    ErrorMessage: `Turnstile token hostname '${data.hostname ?? ''}' does not match allowed hostnames.`,
                    Hostname: data.hostname,
                    Action: data.action,
                    ChallengeTimestamp: data.challenge_ts,
                };
            }

            if (request.ExpectedAction && data.action !== request.ExpectedAction) {
                return {
                    Valid: false,
                    ErrorCode: 'action_mismatch',
                    ErrorMessage: `Turnstile token action '${data.action ?? ''}' does not match expected '${request.ExpectedAction}'.`,
                    Hostname: data.hostname,
                    Action: data.action,
                    ChallengeTimestamp: data.challenge_ts,
                };
            }

            if (this.maxTokenAgeMs != null && this.maxTokenAgeMs > 0 && data.challenge_ts) {
                const nowMs = request.NowMs ?? Date.now();
                const challengeMs = Date.parse(data.challenge_ts);
                if (!Number.isFinite(challengeMs) || nowMs - challengeMs > this.maxTokenAgeMs) {
                    return {
                        Valid: false,
                        ErrorCode: 'stale_token',
                        ErrorMessage: 'Turnstile challenge token has expired.',
                        Hostname: data.hostname,
                        Action: data.action,
                        ChallengeTimestamp: data.challenge_ts,
                    };
                }
            }

            return {
                Valid: true,
                Hostname: data.hostname,
                Action: data.action,
                ChallengeTimestamp: data.challenge_ts,
            };
        } catch (err) {
            LogError(`[PublicEdge] Turnstile verification request failed: ${err instanceof Error ? err.message : String(err)}`);
            return {
                Valid: false,
                ErrorCode: 'verification_unavailable',
                ErrorMessage: 'Turnstile verification service could not be reached.',
            };
        } finally {
            clearTimeout(timer);
        }
    }
}
