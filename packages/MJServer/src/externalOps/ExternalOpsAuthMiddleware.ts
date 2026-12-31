/**
 * @fileoverview Optional-authentication and origin-validation middleware for the isolated
 * external Remote Operations surfaces (`/graphql/ops` and `/api/v1/ops`).
 *
 * Security invariants:
 *  - Requests carrying NO authentication headers are stamped strictly as `AuthMethod: 'PublicAnonymous'`
 *    with `userRecord: undefined`. The central Remote Operation dispatcher then refuses every
 *    operation whose effective exposure tier is not `PublicAnonymous`.
 *  - Requests carrying ANY authentication credential (`Authorization`, `x-api-key`, `x-mj-api-key`)
 *    MUST authenticate cleanly — an invalid or expired credential ALWAYS returns HTTP 401 and is
 *    NEVER silently downgraded to `PublicAnonymous`.
 *  - Impersonation sessions are unconditionally refused with HTTP 403.
 *  - Disallowed cross-origin `Origin` headers are refused with HTTP 403 when origin checking is enabled.
 *
 * @module @memberjunction/server
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { IsValidTimeZone, LogError, RLSSessionContext, TIME_ZONE_HEADER } from '@memberjunction/core';
import { RunWithServerRequestCache } from '@memberjunction/generic-database-provider';
import { TokenExpiredError } from '@memberjunction/auth-providers';
import { AuthenticationError, AuthorizationError } from 'type-graphql';
import type { DataSourceInfo, UserPayload } from '../types.js';
import { GetUserPayload } from '../context.js';
import { ReadRequestOrigin } from '../requestOrigin.js';
import { RunWithRequestSessionId } from '../requestSessionContext.js';
import { RunWithImpersonationSession } from '../auth/impersonationGuard.js';
import { IsInviteOnlyAuthenticationError } from '../auth/inviteOnlyAuthError.js';
import type { ExternalOpsSurfaceOptions } from './ExternalOpsConstants.js';

/** True when the HTTP request carries any authentication credential header. */
export function RequestHasAuthCredentials(req: Request): boolean {
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
    const userApiKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
    const systemApiKey = typeof req.headers['x-mj-api-key'] === 'string' ? req.headers['x-mj-api-key'].trim() : '';
    return auth.length > 0 || userApiKey.length > 0 || systemApiKey.length > 0;
}

/** True when the HTTP request carries any authentication credential OR session cookie header. */
export function RequestHasAuthOrCookieHeaders(req: Request): boolean {
    const cookie = typeof req.headers.cookie === 'string' ? req.headers.cookie.trim() : '';
    return RequestHasAuthCredentials(req) || cookie.length > 0;
}

/**
 * Validates the request `Origin` header (when present) against `AllowedOrigins` or same-origin `Host`.
 * Returns `{ Allowed: true }` when permitted, or `{ Allowed: false, Reason }` when refused.
 */
export function ValidateExternalOpsOrigin(
    req: Request,
    options?: Pick<ExternalOpsSurfaceOptions, 'AllowedOrigins' | 'EnforceOriginCheck' | 'PublicUrl'>,
): { Allowed: boolean; Reason?: string } {
    if (options?.EnforceOriginCheck === false) {
        return { Allowed: true };
    }
    const rawOrigin = req.headers.origin;
    if (typeof rawOrigin !== 'string' || rawOrigin.trim().length === 0) {
        // Non-browser API-key / server clients legitimately omit `Origin`.
        // Cookie-authenticated browser POSTs without `Origin` are checked via `Referer` when present.
        const rawReferer = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';
        if (!rawReferer) {
            return { Allowed: true };
        }
        const normalizedRefererOrigin = ReadRequestOrigin(rawReferer);
        if (!normalizedRefererOrigin) {
            return { Allowed: false, Reason: 'Invalid Referer origin header.' };
        }
        return checkOriginAllowed(normalizedRefererOrigin, req, options?.AllowedOrigins, options?.PublicUrl);
    }

    const normalizedOrigin = ReadRequestOrigin(rawOrigin);
    if (!normalizedOrigin) {
        return { Allowed: false, Reason: 'Malformed Origin header.' };
    }
    return checkOriginAllowed(normalizedOrigin, req, options?.AllowedOrigins, options?.PublicUrl);
}

/**
 * Canonicalizes a `Host` header against a scheme (`http:` / `https:`) via `new URL` so explicit
 * default ports (`portal.example:443` for `https:` or `portal.example:80` for `http:`) match
 * canonical browser `Origin` values (`https://portal.example` / `http://portal.example`).
 */
function canonicalizeOriginFromHost(protocol: string, hostHeader: string): string | null {
    const scheme = protocol === 'http:' || protocol === 'https:' ? protocol : 'https:';
    try {
        return new URL(`${scheme}//${hostHeader}`).origin.toLowerCase();
    } catch {
        return null;
    }
}

function checkOriginAllowed(
    normalizedOrigin: string,
    req: Request,
    allowedOrigins?: ReadonlyArray<string>,
    publicUrl?: string,
): { Allowed: boolean; Reason?: string } {
    const canonicalOrigin = normalizedOrigin.toLowerCase();
    const configured = (allowedOrigins ?? [])
        .map((o) => ReadRequestOrigin(o)?.toLowerCase())
        .filter((o): o is string => Boolean(o));

    if (configured.length > 0) {
        if (configured.includes(canonicalOrigin)) {
            return { Allowed: true };
        }
        return { Allowed: false, Reason: `Origin '${normalizedOrigin}' is not allowed on external operation surfaces.` };
    }

    // Check configured trusted publicUrl origin first when available (publicUrl may include a path or default port).
    let canonicalPublicOrigin: string | null = null;
    if (publicUrl && publicUrl.trim().length > 0) {
        try {
            const parsedPublic = new URL(publicUrl.trim());
            if (parsedPublic.protocol === 'http:' || parsedPublic.protocol === 'https:') {
                canonicalPublicOrigin = parsedPublic.origin.toLowerCase();
            }
        } catch {
            canonicalPublicOrigin = null;
        }
    }
    if (canonicalPublicOrigin && canonicalPublicOrigin === canonicalOrigin) {
        return { Allowed: true };
    }

    // Default when no explicit allowlist is configured: permit strictly same-origin requests matching Host
    // with canonical URL port normalization (stripping explicit default :443 / :80).
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
    if (!hostHeader) {
        return { Allowed: false, Reason: 'Origin validation failed: request Host header is missing.' };
    }
    try {
        const originUrl = new URL(normalizedOrigin);
        const canonicalHostOrigin = canonicalizeOriginFromHost(originUrl.protocol, hostHeader);
        if (canonicalHostOrigin && canonicalHostOrigin === originUrl.origin.toLowerCase()) {
            return { Allowed: true };
        }
    } catch {
        return { Allowed: false, Reason: 'Malformed Origin header.' };
    }
    return {
        Allowed: false,
        Reason: `Cross-origin request from '${normalizedOrigin}' is not permitted; configure externalOpsSurface.allowedOrigins.`,
    };
}

/**
 * Distinguishes recognized credential/authentication rejections (HTTP 401) from unexpected
 * backend/infrastructure failures (HTTP 503) so temporary DB/IdP outages do not force clients
 * to discard valid sessions.
 */
function isRecognizedAuthenticationFailure(error: unknown): boolean {
    if (
        error instanceof TokenExpiredError ||
        error instanceof AuthenticationError ||
        error instanceof AuthorizationError ||
        (error instanceof Error && IsInviteOnlyAuthenticationError(error))
    ) {
        return true;
    }
    if (error && typeof error === 'object') {
        const rec = error as {
            name?: unknown;
            extensions?: { code?: unknown };
            statusCode?: unknown;
            status?: unknown;
        };
        const name = typeof rec.name === 'string' ? rec.name : '';
        if (
            name === 'AuthenticationError' ||
            name === 'AuthorizationError' ||
            name === 'TokenExpiredError' ||
            name === 'JsonWebTokenError' ||
            name === 'NotBeforeError' ||
            name === 'JWTExpired' ||
            name === 'JWSSignatureVerificationFailed' ||
            name === 'JWTInvalid'
        ) {
            return true;
        }
        const extCode = typeof rec.extensions?.code === 'string' ? rec.extensions.code.toUpperCase() : '';
        if (
            extCode === 'UNAUTHENTICATED' ||
            extCode === 'JWT_EXPIRED' ||
            extCode === 'INVALID_TOKEN' ||
            extCode === 'FORBIDDEN'
        ) {
            return true;
        }
        if (rec.statusCode === 401 || rec.status === 401) {
            return true;
        }
    }
    return false;
}

/**
 * Creates optional-authentication middleware for external Remote Operation surfaces.
 * Validates supplied credentials (failing closed with 401 on invalid/expired credentials and
 * 403 on impersonation sessions) and stamps `AuthMethod: 'PublicAnonymous'` when unauthenticated.
 */
export function CreateExternalOpsAuthMiddleware(
    dataSources: DataSourceInfo[],
    options?: {
        ResolvePayload?: typeof GetUserPayload;
    },
): RequestHandler {
    const resolvePayload = options?.ResolvePayload ?? GetUserPayload;

    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            if (!RequestHasAuthCredentials(req)) {
                const anonPayload: UserPayload = {
                    email: '',
                    userRecord: undefined,
                    sessionId: `ext-anon-${uuidv4()}`,
                    AuthMethod: 'PublicAnonymous',
                };
                req.userPayload = anonPayload;
                const proceedAnon = (): void => {
                    if (typeof RunWithRequestSessionId === 'function') {
                        RunWithRequestSessionId(anonPayload.sessionId, () => next());
                    } else {
                        next();
                    }
                };
                if (typeof RunWithServerRequestCache === 'function') {
                    RunWithServerRequestCache(proceedAnon);
                } else {
                    proceedAnon();
                }
                return;
            }

            const bearerToken = String(req.headers.authorization ?? '');
            const sessionId = String(req.headers['x-session-id'] ?? `ext-${uuidv4()}`);
            const systemApiKey = req.headers['x-mj-api-key'] ? String(req.headers['x-mj-api-key']) : undefined;
            const userApiKey = req.headers['x-api-key'] ? String(req.headers['x-api-key']) : undefined;
            const requestDomain = typeof req.headers.host === 'string' ? req.headers.host : undefined;

            const userPayload = await resolvePayload(
                bearerToken,
                sessionId,
                dataSources,
                requestDomain,
                systemApiKey,
                userApiKey,
                {
                    endpoint: req.originalUrl || req.path,
                    method: req.method,
                    ipAddress: req.ip,
                    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
                },
                req,
            );

            if (!userPayload) {
                res.status(401).json({ success: false, resultCode: 'UNAUTHENTICATED', errorMessage: 'Invalid credentials.' });
                return;
            }

            if (userPayload.impersonationSession) {
                res.status(403).json({
                    success: false,
                    resultCode: 'FORBIDDEN',
                    errorMessage: 'Impersonation sessions are not permitted on external operation surfaces.',
                });
                return;
            }

            const rawTz = req.headers[TIME_ZONE_HEADER];
            const tzCandidate = typeof rawTz === 'string' ? rawTz.trim() : undefined;
            if (tzCandidate && IsValidTimeZone(tzCandidate)) {
                userPayload.TimeZone = tzCandidate;
            }

            req.userPayload = userPayload;
            (req as unknown as Record<string, unknown>)['user'] = userPayload;
            (req as unknown as Record<string, unknown>)['mjUser'] = userPayload.userRecord;

            const proceed = (): void => {
                const invokeNext = (): void => {
                    if (typeof RunWithRequestSessionId === 'function') {
                        RunWithRequestSessionId(userPayload.sessionId, () => next());
                    } else {
                        next();
                    }
                };
                RLSSessionContext.Instance.RunWithUser(userPayload.userRecord, () =>
                    typeof RunWithServerRequestCache === 'function'
                        ? RunWithServerRequestCache(invokeNext)
                        : invokeNext(),
                );
            };
            RunWithImpersonationSession(undefined, proceed);
        } catch (error) {
            if (error instanceof TokenExpiredError) {
                res.status(401).json({
                    success: false,
                    resultCode: 'TOKEN_EXPIRED',
                    errorMessage: 'Authentication token expired.',
                });
                return;
            }
            if (isRecognizedAuthenticationFailure(error)) {
                res.status(401).json({
                    success: false,
                    resultCode: 'UNAUTHENTICATED',
                    errorMessage: 'Authentication failed.',
                });
                return;
            }
            LogError(
                `ExternalOpsAuthMiddleware: infrastructure error while authenticating request: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
            res.status(503).json({
                success: false,
                resultCode: 'SERVICE_UNAVAILABLE',
                errorMessage: 'Authentication service is temporarily unavailable.',
            });
        }
    };
}
