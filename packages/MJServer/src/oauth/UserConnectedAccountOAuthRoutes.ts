import cors from 'cors';
import express, { type Request, type Response, type Router } from 'express';
import { LogError, type UserInfo } from '@memberjunction/core';
import { CreateRouteRateLimiter } from '../rest/routeRateLimit.js';
import type { RouteRateLimitSettings } from '../routeRateLimitConfigUnits.js';
import { ConnectedAccountOAuthError } from './UserConnectedAccountOAuthHelpers.js';
import { UserConnectedAccountOAuthService } from './UserConnectedAccountOAuthService.js';

/** HttpOnly cookie name binding an OAuth `/start` browser session to its `/callback` (prevents login-CSRF). */
export const OAUTH_SESSION_BIND_COOKIE_NAME = 'mj_oauth_bind';
/** 10-minute cookie Max-Age matching the OAuth PKCE/state TTL (600 seconds). */
const OAUTH_BIND_COOKIE_MAX_AGE_SECONDS = 600;
/** Default CORS preflight cache lifetime in seconds (24 hours, matching MJServer global CORS). */
const DEFAULT_OAUTH_CORS_MAX_AGE_SECONDS = 86400;
const LOOPBACK_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/**
 * Credentialed CORS middleware specifically for `/oauth` routes (which issue and read the
 * `HttpOnly; SameSite=Lax` OAuth browser-session binding cookie on `/connected-accounts/:code/start`).
 *
 * Security invariant:
 * - When `allowedOrigins` lists explicit origins (production), reflects ONLY listed origins with
 *   `Access-Control-Allow-Credentials: true`.
 * - Under the wildcard dev default (`['*']`), reflects ONLY loopback origins (`localhost`,
 *   `127.0.0.1`, `[::1]`) with `credentials: true` so local Explorer (`:4201`) -> MJAPI (`:4000`)
 *   works seamlessly while arbitrary public origins NEVER receive credentialed CORS.
 */
export function CreateOAuthCredentialedCorsMiddleware(
    allowedOrigins: readonly string[],
    maxAgeSeconds: number = DEFAULT_OAUTH_CORS_MAX_AGE_SECONDS,
    allowCredentials: boolean = true
): express.RequestHandler {
    const normalizedAllowed = allowedOrigins.map((o) => o.trim()).filter(Boolean);
    const hasWildcard = normalizedAllowed.includes('*');
    const explicitSet = new Set(
        normalizedAllowed
            .filter((o) => o !== '*')
            .map((o) => {
                try {
                    return new URL(o).origin.toLowerCase();
                } catch {
                    return o.toLowerCase();
                }
            })
    );
    const warnedOrigins = new Set<string>();

    const credentialedCors = cors<cors.CorsRequest>({
        origin: (origin, callback) => {
            if (!origin) {
                callback(null, true);
                return;
            }
            const lower = origin.trim().toLowerCase();
            if (explicitSet.has(lower) || (hasWildcard && LOOPBACK_ORIGIN_REGEX.test(lower))) {
                callback(null, true);
                return;
            }
            callback(null, false);
        },
        credentials: allowCredentials,
        maxAge: maxAgeSeconds,
    });

    const nonCredentialedWildcardCors = cors<cors.CorsRequest>({
        origin: true,
        credentials: false,
        maxAge: maxAgeSeconds,
    });

    return (req, res, next) => {
        const origin = (req.headers.origin ?? '').trim().toLowerCase();
        const isCredentialedOrigin =
            allowCredentials &&
            Boolean(origin) &&
            (explicitSet.has(origin) || (hasWildcard && LOOPBACK_ORIGIN_REGEX.test(origin)));
        if (isCredentialedOrigin || !hasWildcard) {
            credentialedCors(req, res, next);
            return;
        }
        if (origin && hasWildcard && !LOOPBACK_ORIGIN_REGEX.test(origin) && !warnedOrigins.has(origin)) {
            warnedOrigins.add(origin);
            LogError(
                `[UserConnectedAccountOAuth] Cross-origin request from '${origin}' cannot use credentialed OAuth cookies while cors.allowedOrigins includes '*'. Configure explicit cors.allowedOrigins in MJAPI.`
            );
        }
        nonCredentialedWildcardCors(req, res, next);
    };
}

/** Configuration options for {@link CreateUserConnectedAccountOAuthRouters}. */
export interface UserConnectedAccountOAuthRoutesOptions {
    Service?: UserConnectedAccountOAuthService;
    ResolveRedirectUri?: (typeCode: string) => string;
    AllowedFrontendOrigins: readonly string[];
    RateLimits?: {
        Callback?: Partial<RouteRateLimitSettings>;
        Authenticated?: Partial<RouteRateLimitSettings>;
    };
}

/** Public (callback) and authenticated Express routers for per-user connected accounts. */
export interface UserConnectedAccountOAuthRouters {
    PublicRouter: Router;
    AuthenticatedRouter: Router;
    Service: UserConnectedAccountOAuthService;
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function readCookieValue(req: Request, cookieName: string): string | null {
    const rawHeader = req.headers.cookie;
    if (!rawHeader) {
        return null;
    }
    for (const part of rawHeader.split(';')) {
        const eqIdx = part.indexOf('=');
        if (eqIdx <= 0) {
            continue;
        }
        const key = part.slice(0, eqIdx).trim();
        if (key === cookieName) {
            return decodeURIComponent(part.slice(eqIdx + 1).trim()) || null;
        }
    }
    return null;
}

function isSecureRequest(req: Request): boolean {
    if (req.secure) {
        return true;
    }
    const proto = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    return proto === 'https';
}

function isCrossOriginRequest(req: Request): boolean {
    const originHeader = req.get('origin')?.trim();
    if (!originHeader) {
        return false;
    }
    try {
        const parsedOrigin = new URL(originHeader);
        const apiHost = (req.get('x-forwarded-host')?.split(',')[0]?.trim() || req.get('host') || '').toLowerCase();
        return Boolean(apiHost) && parsedOrigin.host.toLowerCase() !== apiHost;
    } catch {
        return false;
    }
}

function isOriginEligibleForCredentials(req: Request, allowedOrigins: readonly string[]): boolean {
    const originHeader = req.get('origin')?.trim();
    if (!originHeader || !isCrossOriginRequest(req)) {
        return true;
    }
    const lower = originHeader.toLowerCase();
    const hasWildcard = allowedOrigins.includes('*');
    if (hasWildcard && LOOPBACK_ORIGIN_REGEX.test(lower)) {
        return true;
    }
    return allowedOrigins.some((allowed) => {
        if (allowed.trim() === '*') {
            return false;
        }
        try {
            return new URL(allowed).origin.toLowerCase() === lower;
        } catch {
            return allowed.trim().toLowerCase() === lower;
        }
    });
}

function formatBindCookieHeader(
    value: string,
    maxAgeSeconds: number,
    secure: boolean,
    crossOrigin: boolean
): string {
    // Use SameSite=None; Secure on HTTPS cross-origin deployments (e.g. separate Explorer & MJAPI
    // registrable domains) so the browser stores the HttpOnly bind cookie across the OAuth redirect;
    // keep SameSite=Lax on same-origin or local HTTP loopback dev (localhost:4201 <-> localhost:4000).
    const sameSite = secure && crossOrigin ? 'SameSite=None' : 'SameSite=Lax';
    const parts = [
        `${OAUTH_SESSION_BIND_COOKIE_NAME}=${encodeURIComponent(value)}`,
        `Max-Age=${maxAgeSeconds}`,
        'Path=/',
        'HttpOnly',
        sameSite,
    ];
    if (secure) {
        parts.push('Secure');
    }
    return parts.join('; ');
}

function resolveAllowedOrigin(
    candidate: string | null | undefined,
    allowedOrigins: readonly string[]
): string | null {
    const trimmed = (candidate ?? '').trim();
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
    if (allowedOrigins.includes('*')) {
        return normalizedOrigin;
    }
    const matched = allowedOrigins.some((allowed) => {
        try {
            return new URL(allowed).origin.toLowerCase() === normalizedOrigin.toLowerCase();
        } catch {
            return allowed.trim().toLowerCase() === normalizedOrigin.toLowerCase();
        }
    });
    return matched ? normalizedOrigin : null;
}

function renderPopupCompletionHtml(params: {
    Status: 'connected' | 'error';
    TypeName: string;
    TypeCode: string;
    TypeId?: string;
    ConnectedAccountId?: string;
    ExternalEmail?: string | null;
    ErrorCode?: string;
    ErrorMessage?: string;
    TargetOrigin: string | null;
}): string {
    const title = params.Status === 'connected' ? 'Account Connected' : 'Connection Failed';
    const heading =
        params.Status === 'connected'
            ? `${escapeHtml(params.TypeName)} Connected`
            : `Unable to Connect ${escapeHtml(params.TypeName)}`;
    const bodyText =
        params.Status === 'connected'
            ? `Your ${escapeHtml(params.TypeName)} account${params.ExternalEmail ? ` (${escapeHtml(params.ExternalEmail)})` : ''} is connected. You can close this window.`
            : escapeHtml(
                  params.ErrorMessage || 'Authorization could not be completed. Please close this window and try again.'
              );

    const payloadJson = JSON.stringify({
        type: 'mj-connected-account-oauth-complete',
        typeId: params.TypeId ?? null,
        provider: params.TypeName,
        slug: params.TypeCode,
        typeCode: params.TypeCode,
        connectedAccountId: params.ConnectedAccountId ?? null,
        status: params.Status,
        externalEmail: params.ExternalEmail ?? null,
        errorCode: params.ErrorCode ?? null,
        error: params.ErrorMessage ?? null,
    }).replace(/</g, '\\u003c');

    const targetOriginJson = JSON.stringify(params.TargetOrigin ?? null).replace(/</g, '\\u003c');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f8fafc; color: #0f172a; }
    .card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px 32px; max-width: 420px; text-align: center; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08); }
    h1 { margin: 0 0 10px; font-size: 18px; }
    p { margin: 0; font-size: 14px; color: #475569; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${heading}</h1>
    <p>${bodyText}</p>
  </div>
  <script>
    (function () {
      var payload = ${payloadJson};
      var targetOrigin = ${targetOriginJson};
      try {
        if (targetOrigin && window.opener && typeof window.opener.postMessage === 'function') {
          window.opener.postMessage(payload, targetOrigin);
          window.close();
        }
      } catch (_err) {
        // Fallback: user can close the window manually.
      }
    })();
  </script>
</body>
</html>`;
}

function getAuthenticatedUser(req: Request): UserInfo | null {
    const user = (req as Request & { mjUser?: UserInfo }).mjUser;
    return user && user.ID ? user : null;
}

function handleRouteError(
    res: Response,
    error: unknown,
    fallbackCode: string,
    fallbackMessage: string,
    logPrefix: string
): void {
    if (error instanceof ConnectedAccountOAuthError) {
        res.status(error.HttpStatus).json({
            success: false,
            errorCode: error.ErrorCode,
            errorMessage: error.message,
        });
        return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[UserConnectedAccountOAuth] ${logPrefix}: ${msg}`);
    res.status(500).json({
        success: false,
        errorCode: fallbackCode,
        errorMessage: fallbackMessage,
    });
}

/**
 * Creates the public callback router and authenticated management router for
 * `/oauth/connected-accounts/*` routes (mounted under `ApiRoute('/oauth')`).
 */
export function CreateUserConnectedAccountOAuthRouters(
    options: UserConnectedAccountOAuthRoutesOptions
): UserConnectedAccountOAuthRouters {
    const service =
        options.Service ??
        new UserConnectedAccountOAuthService({
            ResolveRedirectUri: options.ResolveRedirectUri,
        });
    const publicRouter = express.Router();
    const authenticatedRouter = express.Router();

    const callbackLimiter = CreateRouteRateLimiter('oauthCallback', options.RateLimits?.Callback);
    const authenticatedLimiter = CreateRouteRateLimiter('oauthAuthenticated', options.RateLimits?.Authenticated);

    // GET /oauth/connected-accounts/providers (authenticated; metadata-driven catalog + readiness)
    authenticatedRouter.get('/providers', ...authenticatedLimiter, async (req: Request, res: Response) => {
        const user = getAuthenticatedUser(req);
        if (!user) {
            res.status(401).json({ success: false, errorCode: 'unauthorized', errorMessage: 'Authentication required.' });
            return;
        }
        try {
            const availability = await service.ListProviderAvailability();
            res.status(200).json({
                providers: availability.map((item) => ({
                    typeId: item.TypeId,
                    provider: item.Name,
                    name: item.Name,
                    slug: item.Code,
                    code: item.Code,
                    category: item.Category,
                    description: item.Description,
                    iconClass: item.IconClass,
                    logoUrl: item.LogoURL,
                    authFlow: item.AuthFlow,
                    allowMultiplePerUser: item.AllowMultiplePerUser,
                    enabledForOrg: item.EnabledForOrg,
                    configured: item.Configured,
                    available: item.Available,
                    fieldSchema: item.FieldSchema,
                    availableScopes: item.AvailableScopes,
                })),
            });
        } catch (error) {
            handleRouteError(
                res,
                error,
                'server_error',
                'Failed to check connected account provider availability.',
                'Failed to list connected account types'
            );
        }
    });

    // POST /oauth/connected-accounts/:typeCode/start (authenticated; OAuth2 / OAuth2 PKCE)
    authenticatedRouter.post('/:typeCode/start', ...authenticatedLimiter, async (req: Request, res: Response) => {
        const user = getAuthenticatedUser(req);
        if (!user) {
            res.status(401).json({ success: false, errorCode: 'unauthorized', errorMessage: 'Authentication required.' });
            return;
        }
        const typeCode = String(req.params['typeCode'] ?? '').trim();
        if (!typeCode) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'Connected account type code is required.',
            });
            return;
        }
        try {
            if (!isOriginEligibleForCredentials(req, options.AllowedFrontendOrigins)) {
                res.status(400).json({
                    success: false,
                    errorCode: 'cors_credentials_origin_not_configured',
                    errorMessage:
                        'Cross-origin OAuth sign-in requires configuring explicit cors.allowedOrigins for your Explorer origin in MJAPI.',
                });
                return;
            }
            const body = (req.body ?? {}) as {
                origin?: string;
                label?: string;
                accountId?: string;
                scopes?: string;
            };
            const requestedOrigin = body.origin || req.get('origin') || null;
            const validatedOrigin = resolveAllowedOrigin(requestedOrigin, options.AllowedFrontendOrigins);
            const started = await service.StartConnectFlow(typeCode, user, {
                Origin: validatedOrigin,
                Label: body.label ?? null,
                AccountId: body.accountId ?? null,
                Scopes: body.scopes ?? null,
            });
            // H3: Bind callback to the initiating browser session via HttpOnly cookie
            // (SameSite=None; Secure for HTTPS cross-origin deployments; SameSite=Lax otherwise).
            res.setHeader(
                'Set-Cookie',
                formatBindCookieHeader(
                    started.BrowserSessionNonce,
                    OAUTH_BIND_COOKIE_MAX_AGE_SECONDS,
                    isSecureRequest(req),
                    isCrossOriginRequest(req)
                )
            );
            res.status(200).json({
                authorizeUrl: started.AuthorizeUrl,
                typeId: started.TypeId,
                provider: started.TypeName,
                slug: started.TypeCode,
                typeCode: started.TypeCode,
                expiresAt: started.ExpiresAt.toISOString(),
            });
        } catch (error) {
            handleRouteError(
                res,
                error,
                'start_failed',
                'Failed to start OAuth connection flow.',
                `Failed to start flow for ${typeCode}`
            );
        }
    });

    // POST /oauth/connected-accounts/:typeCode/connect-secret (authenticated; API Key / Personal Access Token)
    authenticatedRouter.post(
        '/:typeCode/connect-secret',
        ...authenticatedLimiter,
        async (req: Request, res: Response) => {
            const user = getAuthenticatedUser(req);
            if (!user) {
                res.status(401).json({
                    success: false,
                    errorCode: 'unauthorized',
                    errorMessage: 'Authentication required.',
                });
                return;
            }
            const typeCode = String(req.params['typeCode'] ?? '').trim();
            if (!typeCode) {
                res.status(400).json({
                    success: false,
                    errorCode: 'invalid_request',
                    errorMessage: 'Connected account type code is required.',
                });
                return;
            }
            try {
                const body = (req.body ?? {}) as {
                    fields?: Record<string, string>;
                    label?: string;
                    accountId?: string;
                    grantedScopes?: string;
                };
                if (!body.fields || typeof body.fields !== 'object' || Array.isArray(body.fields)) {
                    res.status(400).json({
                        success: false,
                        errorCode: 'invalid_request',
                        errorMessage: 'A fields object is required.',
                    });
                    return;
                }
                const connected = await service.ConnectSecretAccount(typeCode, user, {
                    Fields: body.fields,
                    Label: body.label ?? null,
                    AccountId: body.accountId ?? null,
                    GrantedScopes: body.grantedScopes ?? null,
                });
                // NEVER echo submitted secret values back in HTTP responses.
                res.status(200).json({
                    success: connected.Success,
                    typeId: connected.TypeId,
                    provider: connected.TypeName,
                    typeCode: connected.TypeCode,
                    connectedAccountId: connected.ConnectedAccountId,
                    externalAccountId: connected.ExternalAccountId,
                    externalEmail: connected.ExternalEmail,
                    displayName: connected.DisplayName,
                    label: connected.Label,
                });
            } catch (error) {
                handleRouteError(
                    res,
                    error,
                    'connect_failed',
                    'Failed to save connected account credentials.',
                    `Secret connect failed for ${typeCode}`
                );
            }
        }
    );

    // POST /oauth/connected-accounts/:typeCode/disconnect (authenticated)
    authenticatedRouter.post('/:typeCode/disconnect', ...authenticatedLimiter, async (req: Request, res: Response) => {
        const user = getAuthenticatedUser(req);
        if (!user) {
            res.status(401).json({ success: false, errorCode: 'unauthorized', errorMessage: 'Authentication required.' });
            return;
        }
        const typeCode = String(req.params['typeCode'] ?? '').trim();
        if (!typeCode) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'Connected account type code is required.',
            });
            return;
        }
        try {
            const body = (req.body ?? {}) as { accountId?: string };
            const disconnected = await service.DisconnectAccount(typeCode, user, {
                AccountId: body.accountId ?? null,
            });
            res.status(200).json({
                success: disconnected.Success,
                typeId: disconnected.TypeId,
                provider: disconnected.TypeName,
                typeCode: disconnected.TypeCode,
                disconnectedCount: disconnected.DisconnectedCount,
                purgedTokenCount: disconnected.PurgedTokenCount,
            });
        } catch (error) {
            handleRouteError(
                res,
                error,
                'disconnect_failed',
                'Failed to disconnect account.',
                `Disconnect failed for ${typeCode}`
            );
        }
    });

    // GET /oauth/connected-accounts/:typeCode/callback (unauthenticated; verified via HMAC-signed state + HttpOnly session-bind cookie)
    publicRouter.get('/:typeCode/callback', ...callbackLimiter, async (req: Request, res: Response) => {
        const typeCode = String(req.params['typeCode'] ?? '').trim();
        const cookieNonce = readCookieValue(req, OAUTH_SESSION_BIND_COOKIE_NAME);
        // Clear the single-use browser-session binding cookie immediately.
        const secure = isSecureRequest(req);
        res.setHeader('Set-Cookie', formatBindCookieHeader('', 0, secure, secure));

        const queryError = typeof req.query['error'] === 'string' ? req.query['error'] : null;
        if (queryError) {
            res.status(400)
                .type('html')
                .send(
                    renderPopupCompletionHtml({
                        Status: 'error',
                        TypeName: typeCode,
                        TypeCode: typeCode,
                        ErrorCode: queryError,
                        ErrorMessage: 'Authorization was declined by the user or provider.',
                        TargetOrigin: null,
                    })
                );
            return;
        }

        const code = typeof req.query['code'] === 'string' ? req.query['code'] : '';
        const state = typeof req.query['state'] === 'string' ? req.query['state'] : '';
        if (!code || !state) {
            res.status(400)
                .type('html')
                .send(
                    renderPopupCompletionHtml({
                        Status: 'error',
                        TypeName: typeCode,
                        TypeCode: typeCode,
                        ErrorCode: 'invalid_request',
                        ErrorMessage: 'Missing required OAuth code or state parameter.',
                        TargetOrigin: null,
                    })
                );
            return;
        }

        const result = await service.HandleCallback(typeCode, code, state, cookieNonce);
        const safeOrigin = resolveAllowedOrigin(result.TargetOrigin, options.AllowedFrontendOrigins);
        res.status(result.Success ? 200 : 400)
            .type('html')
            .send(
                renderPopupCompletionHtml({
                    Status: result.Success ? 'connected' : 'error',
                    TypeId: result.TypeId,
                    TypeName: result.TypeName,
                    TypeCode: result.TypeCode,
                    ConnectedAccountId: result.ConnectedAccountId,
                    ExternalEmail: result.ExternalEmail,
                    ErrorCode: result.ErrorCode,
                    ErrorMessage: result.ErrorMessage,
                    TargetOrigin: safeOrigin,
                })
            );
    });

    return {
        PublicRouter: publicRouter,
        AuthenticatedRouter: authenticatedRouter,
        Service: service,
    };
}
