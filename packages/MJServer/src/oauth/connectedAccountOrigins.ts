import cors from 'cors';
import type { RequestHandler } from 'express';

/**
 * Validates a candidate origin strictly against a configured frontend origin allowlist.
 * Never treats `'*'` as permitting arbitrary origins and rejects non-HTTP(S) schemes.
 */
export function ResolveAllowedConnectedAccountOrigin(
    candidate: unknown,
    allowedOrigins: readonly string[]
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
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
    }
    const normalizedOrigin = parsed.origin;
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
 * ONLY when `Origin` is explicitly present in `allowedOrigins` (never `'*'`).
 */
export function CreateConnectedAccountCorsMiddleware(allowedOrigins: readonly string[]): RequestHandler {
    return cors<cors.CorsRequest>({
        origin: (origin, callback) => {
            if (!origin) {
                callback(null, false);
                return;
            }
            const allowed = ResolveAllowedConnectedAccountOrigin(origin, allowedOrigins);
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
}
