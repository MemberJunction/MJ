import cors from 'cors';
import type { RequestHandler } from 'express';
import { LogWarning } from '@memberjunction/core';

const REJECTED_ORIGIN_LOG_THROTTLE_MS = 60_000; // 60s window cooldown to prevent log floods from repeated or varied unauthenticated origins
const MAX_LOGGED_ORIGIN_LENGTH = 200; // Bound logged Origin header length to prevent oversized log entries

interface RejectedOriginWarningState {
    WindowStartMs: number;
    SuppressedCount: number;
}

/** Options controlling connected-account origin validation and CORS enforcement. */
export interface ConnectedAccountOriginOptions {
    /**
     * When `true`, accepts any valid `http:` loopback origin (`localhost`, `127.0.0.1`, `[::1]`, any port),
     * reflecting the exact parsed origin string. Intended ONLY for local single-instance wildcard dev mode
     * (`NODE_ENV !== 'production'`, loopback `publicUrl`, wildcard `cors.allowedOrigins`, and no explicit
     * Explorer URL configured). Always `false` by default.
     */
    AllowAnyLoopbackOrigin?: boolean;
}

function isHttpLoopbackOrigin(parsed: URL): boolean {
    if (parsed.protocol !== 'http:') {
        return false;
    }
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

function sanitizeOriginForLog(rawOrigin: string): string {
    const cleaned = rawOrigin.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim();
    if (cleaned.length <= MAX_LOGGED_ORIGIN_LENGTH) {
        return cleaned;
    }
    return `${cleaned.slice(0, MAX_LOGGED_ORIGIN_LENGTH)}...`;
}

function logRejectedConnectedAccountOrigin(state: RejectedOriginWarningState, rawOrigin: string): void {
    const now = Date.now();
    if (state.WindowStartMs > 0 && now - state.WindowStartMs < REJECTED_ORIGIN_LOG_THROTTLE_MS) {
        state.SuppressedCount += 1;
        return;
    }
    const suppressedSuffix =
        state.SuppressedCount > 0
            ? ` (${state.SuppressedCount} additional rejected cross-origin request(s) suppressed in the previous window)`
            : '';
    state.WindowStartMs = now;
    state.SuppressedCount = 0;
    const safeOrigin = sanitizeOriginForLog(rawOrigin);
    LogWarning(
        `[UserConnectedAccountOAuth] Rejected cross-origin CORS request from '${safeOrigin}'${suppressedSuffix}. ` +
            `To allow this Explorer origin, set MJ_EXPLORER_URL or add it to cors.allowedOrigins in MJAPI configuration.`
    );
}

/**
 * Validates a candidate origin strictly against a configured frontend origin allowlist.
 * Never treats `'*'` as permitting arbitrary origins and rejects non-HTTP(S) schemes.
 * When `options?.AllowAnyLoopbackOrigin` is `true` (local wildcard dev mode only), accepts any
 * valid `http:` loopback origin (`localhost`, `127.0.0.1`, `[::1]`, any port) and returns the exact parsed origin.
 */
export function ResolveAllowedConnectedAccountOrigin(
    candidate: unknown,
    allowedOrigins: readonly string[],
    options?: ConnectedAccountOriginOptions
): string | null {
    if (typeof candidate !== 'string') {
        return null;
    }
    const trimmed = candidate.trim();
    if (!trimmed) {
        return null;
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }
    if (
        (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
        parsed.username !== '' ||
        parsed.password !== ''
    ) {
        return null;
    }
    const normalizedOrigin = parsed.origin;
    if (options?.AllowAnyLoopbackOrigin === true && isHttpLoopbackOrigin(parsed)) {
        return normalizedOrigin;
    }
    const matched = allowedOrigins.some((allowed) => {
        const cleaned = allowed.trim();
        if (!cleaned || cleaned === '*') {
            return false;
        }
        try {
            const allowedParsed = new URL(cleaned);
            return (
                (allowedParsed.protocol === 'http:' || allowedParsed.protocol === 'https:') &&
                allowedParsed.origin.toLowerCase() === normalizedOrigin.toLowerCase()
            );
        } catch {
            return false;
        }
    });
    return matched ? normalizedOrigin : null;
}

/**
 * Builds strict credentialed CORS middleware for `/oauth/connected-accounts/*` so cross-origin
 * Explorer requests with `credentials: 'include'` receive `Access-Control-Allow-Credentials: true`
 * ONLY when `Origin` is explicitly permitted (never `'*'`). Rejected cross-origin preflights are
 * terminated with 403 and no CORS headers so they never fall through to GraphQL's wildcard `cors()`.
 */
export function CreateConnectedAccountCorsMiddleware(
    allowedOrigins: readonly string[],
    options?: ConnectedAccountOriginOptions
): RequestHandler {
    const corsHandler = cors<cors.CorsRequest>({
        origin: (origin, callback) => {
            if (!origin) {
                callback(null, false);
                return;
            }
            const allowed = ResolveAllowedConnectedAccountOrigin(origin, allowedOrigins, options);
            if (allowed) {
                callback(null, allowed);
            } else {
                callback(null, false);
            }
        },
        credentials: true,
        methods: ['GET', 'POST', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization'],
        maxAge: 86400,
    }) as RequestHandler;

    const warningState: RejectedOriginWarningState = {
        WindowStartMs: 0,
        SuppressedCount: 0,
    };

    return (req, res, next) => {
        const rawOrigin = req.headers.origin;
        const origin = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
        if (origin && !ResolveAllowedConnectedAccountOrigin(origin, allowedOrigins, options)) {
            logRejectedConnectedAccountOrigin(warningState, origin);
            if (req.method === 'OPTIONS') {
                res.vary('Origin');
                res.status(403).end();
                return;
            }
        }
        corsHandler(req, res, next);
    };
}
